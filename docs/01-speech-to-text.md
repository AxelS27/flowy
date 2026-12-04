> Navigation: [Docs Home](README.md) | [02 AI Routing ->](02-ai-routing.md)

# 01 - Speech-to-Text (STT)

Flowy's voice input is live. Words appear while you are still speaking, in the Dynamic Island and under the landing page's **Talk to Flowy** button, alongside a real-time 7-band FFT microphone waveform. Audio is streamed to Deepgram (Nova-3, `language=id`) over a WebSocket opened from Electron main.

Speech recognition is done by an external API (Deepgram) under the lecturer's approval. Cite this in the report's scope.

Voice input only produces text. When you press Stop, the text goes to the [AI Router](02-ai-routing.md) (Gemini with Groq fallback), then executes or asks you to disambiguate. A pause never routes or runs anything.

## Keys and environment

| Variable | Required | Meaning |
|---|---|---|
| `FLOWY_DEEPGRAM_API_KEY` | yes | Deepgram API key. Read only in Electron main. |
| `FLOWY_DEEPGRAM_MODEL` | no | Deepgram model. Default `nova-3`. Use `nova-2` as the fallback if Deepgram rejects `nova-3` with `language=id` and `keyterm` (HTTP 400). |
| `FLOWY_STT_LOG_TRANSCRIPTS` | no | Set to `1` to also write transcript text to the session log. Default off. |

Never put the key in a `VITE_*` variable, renderer code, git, or screenshots. Restart Flowy after changing variables.

Easiest for local development: copy `.env.example` to `.env` in the project root and paste your keys there. Voice commands also need `FLOWY_GEMINI_API_KEY`, because the router matches the spoken text to a routine. `.env` is gitignored but bundled into release installers, so don't keep real keys in it for a published build.

```powershell
Copy-Item .env.example .env
```

Or set them for the current terminal only. PowerShell:

```powershell
$env:FLOWY_DEEPGRAM_API_KEY = "paste-your-key-here"
$env:FLOWY_DEEPGRAM_MODEL = "nova-3"            # optional
$env:FLOWY_STT_LOG_TRANSCRIPTS = "1"            # optional
npm run electron:dev
```

Windows Command Prompt:

```bat
set FLOWY_DEEPGRAM_API_KEY=paste-your-key-here
set FLOWY_DEEPGRAM_MODEL=nova-3
set FLOWY_STT_LOG_TRANSCRIPTS=1
npm run electron:dev
```

### Warning: `.env` is bundled into release builds

`package.json` lists `.env` under the electron-builder `files`, so it ships inside the installer. Do not put the Deepgram key in `.env` for a published build; anyone who downloads the release could read it. For the demo, set the key as an environment variable on the demo machine, or leave `.env` out of published builds.

## User flow

1. **Start.** Click the Island, click **Talk to Flowy**, or press the hotkey (Ctrl+Space). Live transcription begins. Each new session starts with empty text. The microphone starts at the same time as the Deepgram connection; audio captured before the session is ready (up to 5 s) is queued and sent first, so the first word is not lost.
2. **Live text.** Settled words are shown solid and still-changing words faded. The newest word is always visible. A latency readout (for example `~0.3 s`) is shown during the session.
3. **Auto-pause.** After 2 seconds without speech the status becomes "Paused · speak to continue". All text stays on screen and the Island becomes scrollable. Nothing is routed.
4. **Auto-continue.** When you speak again, new words are appended to the existing text. There is no button.
5. **Stop.** Only Stop (Island Stop button, **Talk to Flowy** button, or the hotkey) ends the session, or the 5-minute cap, which behaves like Stop. The full transcript goes to the AI router: match runs, ambiguous asks you to choose, no match shows a message. An empty transcript shows "No speech detected".
6. **Errors.** On an error the Island keeps the text captured so far, shows the error message as a caption, and offers two buttons. **Use this text** routes it exactly like Stop. **Discard** returns to idle. The pill stays until you choose. The title depends on the error code:
   * "Connection lost" for `OFFLINE`, `TIMEOUT`, and `CONNECTION_LOST` (the socket dropped or closed after it opened; the caption includes Deepgram's close code and reason, for example `1011 NET-0001`).
   * "Speech service error" for any other code, for example HTTP 400 when Deepgram rejects the model, language, or key terms, or a rejected key.
   * "Voice input error" for local failures with no code, for example "Mikrofon terputus." when the microphone is unplugged mid-session.

   Stop pressed while still connecting waits for the connection (up to the 10 s connect timeout) and sends the buffered audio, so the words are not lost. If the connection fails, the result is "No speech detected".

Limits: `PAUSE_AFTER_MS = 2000`, `MAX_SESSION_MS = 300000` (5 min), `MAX_TRANSCRIPT_CHARS = 2000`, `MAX_FRAME_BYTES = 16000` (see `electron/backend/stt/types.ts`).

## Architecture

```mermaid
flowchart TD
    MIC["Microphone Input"]
    CAP["Renderer: StreamingAudioCapture\nAudioWorklet (16 kHz PCM16, 100 ms frames) + 7-band FFT"]
    IPC_A["Preload -> IPC stt:stream:audio (ArrayBuffer)"]
    IPC_L["Preload -> IPC island:audio-levels (7 floats, 0 IPC on silence)"]
    MGR["Main: SttStreamManager + TranscriptTracker\nState machine, latency median, 2s auto-pause"]
    DG["DeepgramStreamingProvider (WebSocket Nova-3)"]
    IPC_U["IPC stt:stream:update -> MainAppView"]
    UI["Dynamic Island & Landing Page\nLive final + interim transcript & waveform"]

    MIC --> CAP
    CAP --> IPC_A --> MGR --> DG
    DG --> MGR --> IPC_U --> UI
    CAP --> IPC_L --> UI
```

Audio is 16 kHz, mono, PCM16 little-endian (`encoding=linear16`), in frames of about 100 ms (3,200 bytes). Audio keeps streaming during a pause, so the socket does not idle out and resuming has no reconnect delay.

Main side (`electron/backend/stt/`; none of these import `electron`, so the eval script can reuse them from `dist-electron`):

* `providers/deepgramStreaming.ts`: Deepgram WebSocket adapter. Model from `FLOWY_DEEPGRAM_MODEL`, `language=id`, one `keyterm` per key term for `nova-3*` models, or one `keywords=<term>:2` per key term for other models (e.g. `nova-2`), which reject `keyterm`.
* `sttStreamManager.ts`: session state machine (`connecting`, `listening`, `paused`, `stopping`, `stopped`, `error`), 5-minute cap, frame size cap.
* `transcriptTracker.ts`: final and interim text, pause detection, latency samples. The UI latency is the median of the last 10 partial samples.
* `keyterms.ts`: builds key terms.
* `sessionLogger.ts`: session log writer.
* `streamTypes.ts`, `types.ts`: shared contracts and limits.
* `wer.ts`: WER used by the eval script.

IPC (`electron/ipc/sttIpc.ts`, main-frame sender checks, one active session per renderer, cleanup when the renderer closes):

* `stt:configuration` reports `provider: "deepgram"` and whether a key is set.
* `stt:stream:start` (invoke) takes the trigger (`hotkey`, `island`, `landing-button`) and routine names, returns the session id or an error.
* `stt:stream:audio` (send) carries frames. Frames for an unknown session or another renderer are dropped.
* `stt:stream:stop` (invoke) returns the final text once the last finals arrive.
* `stt:stream:cancel` (send).
* `stt:stream:update` (event to the renderer): `sessionId`, `state`, `finalText`, `interimText`, `latencyMs`, `elapsedMs`, and on end `endReason`, `code`, `error`.

Renderer:

* `src/components/stt/StreamingAudioCapture.ts` and `pcmCaptureWorklet.js`: mic capture (respecting the selected `micDeviceId` from Settings with automatic fallback to System Default), downsampling to 16 kHz PCM16, 7-band voice FFT analysis at 25 fps (deduplicated to 0 IPC/sec during silence), `startMicLevelTest` for the Settings mic test, mic track cleanup, and disconnect detection when a mic is unplugged mid-session.
* `src/components/stt/useStreamingSpeech.ts`: hook used by `MainAppView`, the only consumer.
* `src/components/island/`: `IslandSurface.tsx`, `DynamicIsland.tsx`, `LiveTranscript.tsx`, `island.css` render the live, paused, thinking, and voice-error states with a single anti-flicker container for `listening`/`paused` and real-time waveform bars. The voice-error title comes from the error code carried in the `island:sync` payload (`errorCode`).
* `src/components/settings/SettingsTab.tsx`: microphone device selector (auto-refreshes on device plug/unplug) and local 7-bar live mic test.

### Key terms

Enabled routine names plus a built-in list of app names (Spotify, Chrome, Discord, VS Code, Word, Excel, Zoom, Teams, WhatsApp, YouTube) are sent to Deepgram as `keyterm` parameters (`nova-3*` models) or `keywords=<term>:2` (other models). They are trimmed, de-duplicated case-insensitively, limited to 50 characters each and 50 terms total.

## Latency

Latency is how long after you spoke a piece of audio its transcript arrived:

```text
latency = receiptWallClock - (sessionAudioStartWallClock + result.start + result.duration)
sessionAudioStartWallClock = arrivalOfFirstFrame - firstFrameBytes / 32
```

`sessionAudioStartWallClock` is when the first frame's audio began, not when the frame reached main: a frame is sent only once it is complete, so its audio started one frame (about 100 ms, 32 bytes per ms) earlier. Capture-to-main IPC delay is not subtracted, so the figure is still slightly low by that delay.

It is computed separately for partial and final results. Empty results (silence, no words) are not counted. The UI shows a rolling median of partial latency and updates the elapsed clock every second, including during silence. The session log keeps every sample.

## Session log

One JSON line per finished session is appended to `<userData>/stt-sessions.jsonl` (on Windows, `%APPDATA%\<app name>\stt-sessions.jsonl`). A failed write never affects voice input.

Fields:

* `sessionId`
* `trigger`: `hotkey`, `island`, or `landing-button`
* `startedAt`: ISO timestamp
* `durationMs`
* `endReason`: `stop`, `cap`, `error`, or `cancel`
* `keytermCount`
* `partialLatencyMs`: array of samples
* `finalLatencyMs`: array of samples
* `pauses`: array of `{ startSec, endSec }` (`endSec` is null if the session ended while paused)
* `errorCode`, `errorMessage`: only when `endReason` is `error` (for example `PROVIDER_ERROR` with `Koneksi Deepgram gagal (HTTP 400): ...`, or `CONNECTION_LOST`)
* `transcript`: only when `FLOWY_STT_LOG_TRANSCRIPTS=1`

Transcript text is off by default because user-testing sessions involve real people.

## Evaluation (WER and latency)

`scripts/eval-stt.cjs` streams recorded clips through the same session manager and Deepgram provider the app uses, then reports WER and latency per condition.

Folder layout, one subfolder per condition:

```text
data/
  clean/    clip1.wav  clip1.txt  ...
  noise/    clip2.wav  clip2.txt  ...
  fast/     ...
```

Each `.wav` must be RIFF PCM, 16-bit, mono, 16 kHz. Others are skipped with an ffmpeg hint: `ffmpeg -i in -ac 1 -ar 16000 -sample_fmt s16 out.wav`. Each `.txt` is the reference transcript. Clips without a `.txt` are skipped.

Run (compiles `dist-electron` first):

```powershell
$env:FLOWY_DEEPGRAM_API_KEY = "paste-your-key-here"
npm run eval:stt -- --data data
npm run eval:stt -- --data data --keyterms off
npm run eval:stt -- --data data --keyterm-file keyterms.txt --out results-on.csv
```

```bat
set FLOWY_DEEPGRAM_API_KEY=paste-your-key-here
npm run eval:stt -- --data data
```

Options:

* `--data <dir>`: required.
* `--keyterms on|off`: default `on`. `off` sends no key terms at all, built-in app names included.
* `--keyterm-file <txt>`: one key term (for example a routine name) per line. Used when key terms are on.
* `--out <csv>`: default `eval-stt-results.csv`.
* `--dry-run`: see below.

CSV columns: `condition`, `clip`, `keyterms`, `reference`, `hypothesis`, `wer`, `substitutions`, `deletions`, `insertions`, `refWords`, `partialLatencyMedianMs`, `partialLatencyP95Ms`, `finalLatencyMedianMs`, `audioSec`, `wallSec`, `rtf`. The console also prints a per-condition summary with clip count, mean WER, pooled WER (total errors over total reference words), and median partial latency.

WER is word-level Levenshtein after normalization: lowercase, every character that is not a letter or digit becomes a space, whitespace collapsed. Punctuation and casing never count as errors. Digits versus spelled-out numbers do. Reference and hypothesis use the same rule in every condition.

Latency uses the definition above. Audio is sent in real time (100 ms every 100 ms), so `rtf` is `wallSec / audioSec` and is about 1 by construction. It does not measure how fast the recognizer is. `wallSec` is measured from the first frame to the end of Stop and excludes connect time.

Caveat for the report: file-based evaluation bypasses the app's microphone processing (noise suppression, auto gain), so results describe the recognizer on the recorded audio, not the full in-app capture chain.

### Dry run

`--dry-run` is a self-test of the script only. It uses a fake provider that echoes the reference text with fixed latencies, with no network and no key. The output file is named `eval-stt-DRY-RUN.csv` (a custom `--out` must contain `DRY-RUN`), every hypothesis is prefixed `[DRY RUN]`, and a banner is printed. Never report dry-run output as results.

## Smoke test

`scripts/deepgram-smoke.cjs` streams one clip through the provider and prints each event. Build first (`npm run build:electron`).

```powershell
$env:FLOWY_DEEPGRAM_API_KEY = "paste-your-key-here"
node scripts/deepgram-smoke.cjs path\to\clip.wav
```

The clip must be 16 kHz mono PCM16 WAV with a 44-byte header. It sends the key terms `Start Work` and `Spotify`.

## Tests

```bash
npm run test:stt
```

Compiles `dist-electron` and runs `tests/stt*.spec.cjs` with `node:test`.

## Troubleshooting

* **Voice start fails, message names `FLOWY_DEEPGRAM_API_KEY`**: set the variable in the same terminal that launches Electron, then restart.
* **Key invalid or rejected**: check the key in the Deepgram console and that no quotes or spaces were included.
* **Connection lost**: check internet access to `api.deepgram.com`. Use **Use this text** to keep what was captured.
* **Speech service error with HTTP 400**: Deepgram rejected the request parameters. Try `FLOWY_DEEPGRAM_MODEL=nova-2` (key terms are then sent as `keywords`). The `errorMessage` in the session log has the details.
* **Microphone permission denied**: enable microphone access for desktop apps in Windows Privacy & Security, and make sure no other app holds exclusive control.
* **Browser preview**: voice input needs the Electron app, because the key and the WebSocket live in the main process.

## Verification Notes

- Live Deepgram handshake (`nova-3`, `language=id`, `keyterm`) has been verified with a real API key.
- Unit tests (`npm run test:stt`) cover 56 test cases across provider URL/message parsing, session state machine, transcript tracker, pause detection, latency calculation, key terms, and WER.
- For academic WER benchmarking, record real test clips and run `npm run eval:stt` (without `--dry-run`).

---

Navigation: [Docs Home](README.md) | [02 AI Routing ->](02-ai-routing.md)
