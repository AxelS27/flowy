# Real-time streaming speech-to-text — design

Date: 2026-12-04 · Branch: `feat-realtime-streaming-stt`

## Intent and why

Flowy's voice input today is record → stop → upload the whole clip to Groq Whisper → wait → text.
The user sees nothing of what they said until they press stop.

This change makes transcription live: words appear while the user is still speaking ("apple" shows
"apple" with almost no wait), in the Dynamic Island and under the landing page's "Talk to Flowy"
button.

There is one voice flow, owned by `MainAppView`, started from the hotkey (Ctrl+Space), the Island,
or the landing page's "Talk to Flowy" button. The Ask Flowy chat box (`WorkspaceChat`) was removed
from the landing page in `82644fe` and **stays removed**. It is not a surface in this work.

It is also the user's final project for COMP6822001 Speech Recognition (BINUS, 2026/2027). That brief
defines real-time as: audio is streamed continuously, inference runs while speech is ongoing,
partial transcripts appear and are updated as more speech arrives, and no complete recording is
needed before transcription starts. The report must explain latency, and must include WER
experiments (a baseline and at least one harder condition), error analysis, and testing with at
least 5 real target users. The target users are Indonesian-speaking Windows users who launch
Flowy routines by voice.

## Goals

- Live transcript while speaking. Partial (still-changing) words are shown faded and final
  (settled) words solid, in the Island and under "Talk to Flowy". The newest word is always
  visible (see Island behavior below).
- Session control is **Start → (auto Pause ⇄ auto Continue) → Stop**:
  - **Start**: the user clicks start (or presses the hotkey). Live transcription begins.
  - **Pause (automatic)**: after **2 s** of no speech, status shows "Paused". All text stays on
    screen. Nothing is routed or run.
  - **Continue (automatic)**: when the user speaks again, new words are appended to the existing
    text. There is no button.
  - **Stop (manual only)**: the Island Stop button, the "Talk to Flowy" button, or the hotkey.
    It ends the session and sends the full transcript to the existing AI router. Downstream
    behavior is unchanged: match → run, ambiguous → choose, no-match → message.
- Indonesian with English mixed in ("buka Spotify terus start work mode"). Routine names and
  common app names are sent to the speech service as **key terms**.
- A visible live latency readout (e.g. `~0.3 s`) during a session.
- Per-session metrics logged locally (latency samples, pause count and durations, session length)
  so the report has real numbers.
- An offline evaluation script that streams recorded test clips through the same engine. It
  reports WER and latency per condition, including key terms on vs off.

## Non-goals

- Running the speech model locally. The lecturer approved an external API for this project. The
  user will keep that approval in writing and cite it in the report's scope.
- Wake word ("Hey Flowy"), multilingual auto-detection, or speaker diarization.
- Bringing back Ask Flowy, or a second voice entry point.
- Editing the transcript inside the Island. It is read-only; to fix a word, say it again.
- Changing the AI router, the confirmation flow, or the ExecutionEngine.
- Writing the technical report, recording test clips, or running user tests. The user does those.
  The tooling only measures.

## Anti-goals (failure even if it "works")

- Text shows up only after Stop, or with multi-second lag. That fails the assignment's real-time
  definition.
- A pause ends the session, routes the command, or runs a routine. Only Stop finishes a session.
- The first word after a pause is lost.
- Any Deepgram key reaching the renderer, `VITE_*`, git, or logs.
- Any fabricated metrics. Every number in the logs and eval output must come from real runs.

## Constraints

- Electron 34 (Node 20), React 18, TypeScript. Main, preload, and renderer are context-isolated.
  Existing IPC trust checks (`isEventAuthorized` in `electron/ipc/sttIpc.ts`) must apply to the new
  channels.
- Engine: **Deepgram Nova-3 streaming**, `language=id`, over WebSocket from **Electron main**. Key:
  `FLOWY_DEEPGRAM_API_KEY`, loaded the same way as the current env keys (`electron/main.ts` `.env`
  loader). Optional `FLOWY_DEEPGRAM_MODEL` defaults to `nova-3`.
- Budget: Deepgram's $200 free credit (about $0.29/hour streaming). Expected use is around 10 hours,
  so cost is not a design driver.
- Deepgram closes idle sockets (around 10 s with no audio). Audio keeps streaming during Pause, so
  this is not an issue, and resuming has no reconnect delay.
- Safety cap: **5 minutes** per session, which then stops as if the user pressed Stop. This replaces
  the 30 s `MAX_DURATION_MS`.
- **Known risk to flag, not fix here:** `package.json` bundles `.env` into the release installer.
  A Deepgram key put there would ship to anyone who downloads a GitHub release. For the project
  demo, set the key as an environment variable on the demo machine, or leave `.env` out of
  published builds.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Deepgram streaming WebSocket. Partial and final results arrive in about 0.3 s. | Needs a new key. Cloud service (lecturer approved). Indonesian quality must be measured. |
| B | Keep Groq Whisper and re-send the growing buffer every ~1 s. | No new key, but 1–2 s lag, text that jumps around, and many requests that hit free-tier rate limits during user tests. |
| C | Hybrid: stream live with A, then re-transcribe with Groq on Stop. | Keeps the Whisper tuning but adds a wait after Stop and a second engine to explain. Not needed now that WER is measured on Deepgram itself. |
| — | Local model (faster-whisper / wav2vec2 / sherpa-onnx). | Was required by the brief until the lecturer allowed external APIs. Heavier packaging and weaker streaming quality for Indonesian. |

The user picked A.

## Design

### Data flow

```
Mic ─► renderer: StreamingAudioCapture (AudioWorklet → 16 kHz mono PCM16, ~100 ms frames)
     ─► preload ─► IPC "stt:stream:audio" (ArrayBuffer, fire-and-forget)
     ─► main: SttStreamManager (one session per renderer) ─► DeepgramStreamingProvider (WebSocket)
     ◄─ Deepgram Results / SpeechStarted / UtteranceEnd
     ◄─ main computes transcript state + latency + pause state
     ◄─ IPC event "stt:stream:update" to the owning renderer
renderer: MainAppView ─► Island (via island:sync) + landing "Talk to Flowy" render final + faded partial text
```

### Main process

- **`DeepgramStreamingProvider`** (new, `electron/backend/stt/providers/deepgramStreaming.ts`).
  - Opens `wss://api.deepgram.com/v1/listen` with: `model`, `language=id`, `encoding=linear16`,
    `sample_rate=16000`, `channels=1`, `interim_results=true`, `smart_format=true`,
    `vad_events=true`, `utterance_end_ms` (≥1000), and one `keyterm` per term.
  - Sends audio frames. On close it sends `{"type":"CloseStream"}` and waits for the last finals,
    with a short timeout.
  - Must be usable from plain Node (no Electron imports) so the eval script reuses it unchanged.
- **`SttStreamManager`** (new) owns the session state machine:
  `connecting → listening ⇄ paused → stopping → stopped` (plus `error`).
  - Keeps `finalText` (concatenated `is_final` segments) and `interimText` (the latest non-final
    segment).
  - **Pause** when no new words have arrived for `PAUSE_AFTER_MS = 2000`, measured from the end of
    the last word. Use Deepgram's word timings and `UtteranceEnd` events; a local timer is the
    backstop.
  - **Continue** on `SpeechStarted` or any new non-empty result.
  - Enforces the 5-minute cap and the 2,000-character transcript cap (existing
    `MAX_TRANSCRIPT_CHARS`, applied to the final text).
- **Latency definition** (used in the UI, the logs, and the report):
  `latency = receiptWallClock − (sessionAudioStartWallClock + result.start + result.duration)`.
  This is how long after the user spoke a piece of audio its transcript arrived. It is computed for
  partial and final results separately. The UI shows a rolling median of partial latency.
- **Session log**: one JSON line per session, appended to `<userData>/stt-sessions.jsonl`, with
  timestamps, trigger (hotkey / island / landing-button), latency samples (partial and final), pause count and
  durations, session duration, key-term count, and end reason (stop / cap / error). Transcript text
  is logged **only if** a setting/env flag is on (default off), because the user-testing sessions
  involve real people.
- **IPC** (in `sttIpc.ts`, same trust checks, one active session per renderer, cleanup on
  renderer destroy/navigate and on app quit):
  - `stt:stream:start` (invoke) → `{ ok, sessionId }` or an error code. The request carries the
    trigger and key terms.
  - `stt:stream:audio` (send) carries frames. Frames for an unknown or other renderer's session are
    dropped. A per-frame size cap applies.
  - `stt:stream:stop` (invoke) → `{ ok, text }` once the last finals have arrived.
  - `stt:stream:cancel` (send).
  - `stt:stream:update` (main → renderer event):
    `{ sessionId, state, finalText, interimText, latencyMs, pausedForMs? }`.
  - `stt:configuration` stays, reporting `provider: "deepgram"`.

### Renderer

- **`StreamingAudioCapture`** (replaces `AudioRecorder` for voice). It uses getUserMedia with the
  current constraints (echo cancellation, noise suppression, auto gain), plus an AudioWorklet that
  downsamples to 16 kHz PCM16 and posts ~100 ms frames. It stops the mic tracks on stop or cancel.
- **`useStreamingSpeech`** hook. It replaces the `AudioRecorder` + `transcribeSpeech` path in
  `MainAppView` (`startVoiceCommand` / `stopAndRouteVoice`).
  - Exposes `status` (`idle | connecting | listening | paused | stopping | error`), `finalText`,
    `interimText`, `latencyMs`, `start()`, `stop()`, `cancel()`.
  - `MainAppView` is the only consumer. It feeds the Island (via `island:sync`) and the landing
    page's "Talk to Flowy" area.
- **Key terms**: enabled routine names plus a short built-in list of common app names (e.g.
  Spotify, Chrome, Discord, VS Code, Word, Excel, Zoom, Teams). They are deduped and trimmed, with
  a modest cap on count.
- **Island** (`IslandSurface.tsx`, `DynamicIsland.tsx`). It keeps the existing black-pill look,
  icons, wave, and motion. The `island:sync` payload is extended with `finalText`, `interimText`,
  `latencyMs`, `elapsedMs`, and a paused/error flag. The hotkey and the Island `stop-listening`
  action both mean Stop.
  - **Listening, no words yet:** today's compact pill (about 300×56): "Listening… / Speak your
    command", plus elapsed time and the latency readout.
  - **Listening, words arriving:** the pill grows to about 420×96. It shows up to **2 lines** of
    transcript, final words in white and partial words in grey, with a Stop button.
    - Text flows left to right. **The newest word is always visible.** Once 2 lines are full, the
      oldest words scroll off the top and an ellipsis appears at the **start** ("…terus start
      work mode"). The end of the text is never truncated.
    - No user scrolling while listening; the view always follows the newest word.
  - **Paused:** amber pause icon, "Paused · speak to continue", the wave goes flat, all text
    stays.
    - The pill grows to about **4 lines** and becomes **scrollable**: mouse wheel or drag, opening
      at the end of the text. The Island window is made interactive while paused
      (`setIslandInteractive`).
    - **The scrollbar is custom-styled to match the Island**, not the default Windows scrollbar:
      thin (about 4 px), rounded, translucent white thumb on a transparent track, visible on
      hover or while scrolling.
    - When speech resumes, it jumps back to the newest words and returns to the 2-line live view.
  - **Stop:** the existing "Thinking…" pill, with the end of the full transcript as its caption.
    Then the existing match/ambiguous/no-match flow.
  - **Connection lost / provider error:** a red/warning pill showing the text captured so far,
    with **[Use this text]** and **[Discard]**.
    - It stays until the user acts; this state skips the 2.8 s `autoResetTimerRef` reset.
    - *Use this text* sends the captured text to the router exactly as Stop would.
    - *Discard* returns to idle.
    - Starting a new session always begins with empty text.
- **Landing "Talk to Flowy"** (`LandingPage.tsx`): while a session runs, the button shows
  Listening/Paused. Beneath it, the same live text (final solid, partial faded) follows the same
  newest-word-visible rule, plus the latency readout. No scrolling is needed here; it's just a
  mirror for when the main window is open.

### Removed

- `GroqWhisperProvider`, `stt:transcribe`, the base64 WAV upload path, and the Groq
  speech-to-text env vars, from code and docs. `docs/STT.md` is rewritten for the streaming
  design.
  - Groq used as the AI router's LLM fallback is **not** speech-to-text and stays.
- `AudioRecorder`, `useSpeechToText`, and `VoiceTrigger` (my call). After this change nothing
  reachable uses them. The mic button is also removed from the unrendered `WorkspaceChat`, so it
  still compiles; the component itself is left as is.

### Errors (my calls)

- No key → the existing NOT_CONFIGURED pattern, message names `FLOWY_DEEPGRAM_API_KEY`.
- Auth failure, network drop, or socket close mid-session → the session ends in `error`, and
  **text captured so far stays visible**. Nothing is routed unless the user picks *Use this text*
  (see the Island section).
- Mic permission errors → the existing `mapMediaErrorMessage` messages.
- Stop with an empty transcript → the existing "No speech detected" message.

### Evaluation tooling

- `scripts/eval-stt.cjs` (runs against compiled `dist-electron`), inputs:
  - a folder of 16 kHz mono WAV clips, each with a `.txt` reference;
  - subfolders as conditions (e.g. `clean/`, `noise/`, `fast/`, `speaker-2/`);
  - a `--keyterms on|off` flag and a key-term list file.
- It streams each clip at real-time pace in ~100 ms frames through `DeepgramStreamingProvider`.
- Outputs a CSV (clip, condition, keyterms, reference, hypothesis, WER, S/D/I counts, median and
  p95 partial latency, final latency, real-time factor) plus a per-condition summary.
- WER uses word-level Levenshtein after normalization (lowercase, strip punctuation, collapse
  spaces). The same normalization is used for every condition and documented in the script
  header.
- Note for the report: the app's mic constraints (noise suppression and so on) don't apply to
  file-based eval. That difference should be stated.

### Tests

- Node `node:test` specs in `tests/stt.spec.cjs`, rewritten in the existing style with a fake
  provider/socket:
  - state-machine transitions (listening → paused after 2 s of silence, paused → listening on new
    words);
  - final/interim concatenation;
  - latency math;
  - the 5-minute cap;
  - error keeps the text;
  - stop flushes the last finals;
  - frames from untrusted senders are dropped.
- WER function unit tests (known S/D/I examples).

## Left to the builder

- Using `ws` vs the `@deepgram/sdk` package. Either is fine if the provider stays Electron-free.
- AudioWorklet details, frame size within 50–200 ms, and IPC throttling of updates (target ≥10
  updates/s, no UI jank).
- **Verify early:** that `keyterm` is accepted for Nova-3 with `language=id` in streaming. If it
  isn't, report back before choosing a fallback, since the key-terms experiment depends on it.
- Exact pixel sizes, colors, and animation of the grown Island states, the faded partial text, and
  the scrollbar, within the existing Island look and the rules above.
- File and folder names beyond those named above.
