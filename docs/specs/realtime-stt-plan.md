# Real-time Streaming STT Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Flowy's record → upload → transcribe voice flow with Deepgram streaming. The Dynamic Island (and a mirror under the landing page's "Talk to Flowy" button) shows words live, auto-pauses after 2 s of silence, auto-continues on speech, and finishes only on Stop.

**Architecture:**
- The renderer captures 16 kHz PCM16 frames with an AudioWorklet and sends them over IPC to Electron main.
- In main, an Electron-free `SttStreamManager` drives a `DeepgramStreamingProvider` WebSocket.
- A pure `TranscriptTracker` turns provider events into final/partial text, pause state, and latency. The manager pushes updates back to the renderer.
- `MainAppView` is the only consumer. It mirrors state to the Island via the existing `island:sync`, and on Stop routes the text through the existing AI router.

**Tech Stack:** Electron 34 (Node 20), React 18, TypeScript, `ws` (new dependency), `node:test` for tests.

**Spec:** `docs/superpowers/specs/2026-12-04-realtime-streaming-stt-design.md`

## Global Constraints

- Engine: Deepgram, model from `FLOWY_DEEPGRAM_MODEL` (default `nova-3`), `language=id`, key from `FLOWY_DEEPGRAM_API_KEY`.
- The key lives only in Electron main. Never in the renderer, `VITE_*`, logs, or git.
- Audio: 16 kHz, mono, PCM16 little-endian (`encoding=linear16`), frames of about 100 ms (3,200 bytes).
- `PAUSE_AFTER_MS = 2000`, `MAX_SESSION_MS = 300_000` (5 min), `MAX_TRANSCRIPT_CHARS = 2000`.
- Only Stop (or the 5-min cap) finishes a session. Pause never routes or runs anything.
- An error keeps the captured text visible. Routing happens only via **Use this text**. Starting a new session always begins with empty text.
- Ask Flowy (`WorkspaceChat`) stays unrendered.
- Groq **router** fallback (`electron/backend/ai/*`, `FLOWY_GROQ_API_KEY` used there) is untouched. Only Groq **STT** is removed.
- Session log: `<userData>/stt-sessions.jsonl`. Transcript text is logged only when `FLOWY_STT_LOG_TRANSCRIPTS=1`.
- Main-side code under `electron/backend/stt/` must not import `electron`, so `scripts/eval-stt.cjs` can reuse it from `dist-electron`.
- Tests are `node:test` specs in `tests/*.spec.cjs` against compiled `dist-electron`. Run with `npm run test:stt`.

## Review Focus

1. **Speech before the socket opens.** Users start talking the instant they press the hotkey. Frames received while `connecting` must be buffered (up to 5 s) and flushed on open, not dropped → test in Task 4.
2. **Stop pressed while still connecting, or twice quickly.** `stop` must resolve once with whatever text exists (possibly empty) and not hang or throw → test in Task 4.
3. **Partial words never finalized before Stop.** If Deepgram doesn't send a final before the flush timeout, the trailing partial text must still be included in the returned text → tests in Task 1 and Task 4.
4. **Main window closed or reloaded mid-session.** The socket must close and the session be discarded, so no orphaned billing connection remains → test via `cancelAll`/`cancel(ownerId)` in Task 4, wired in Task 5.
5. **Silence before the first word.** The user presses Start and says nothing. It must stay "Listening… Speak your command" and must **not** flip to Paused with empty text → test in Task 1.

---

## File Structure

| File | Responsibility |
|---|---|
| `electron/backend/stt/streamTypes.ts` (new) | Shared main-side types for streaming (events, updates, requests, responses). |
| `electron/backend/stt/transcriptTracker.ts` (new) | Pure: final/partial text, pause detection, latency samples, pause log. |
| `electron/backend/stt/keyterms.ts` (new) | Pure: build the key-term list from routine names plus built-in app names. |
| `electron/backend/stt/wer.ts` (new) | Pure: normalization and word-level WER with S/D/I counts. |
| `electron/backend/stt/providers/deepgramStreaming.ts` (new) | URL builder, message parser, and WebSocket connection. |
| `electron/backend/stt/sessionLogger.ts` (new) | Appends JSONL session records. |
| `electron/backend/stt/sttStreamManager.ts` (new) | Session lifecycle per owner: buffering, cap, stop flush, updates, logging. |
| `electron/backend/stt/types.ts` (modify) | Keep `STT_LIMITS` (updated), `SttErrorCode`, `SttConfiguration`. Delete transcribe/upload types. |
| `electron/ipc/sttIpc.ts` (rewrite) | `stt:configuration`, `stt:stream:*` channels, trust checks, cleanup. |
| `electron/preload.ts`, `electron/types.ts`, `src/types/stt.ts`, `src/types/electron.d.ts` (modify) | Bridge plus renderer types. |
| `src/components/stt/pcmCaptureWorklet.js` (new) | AudioWorklet: Float32 → Int16 frames of 1,600 samples. |
| `src/components/stt/StreamingAudioCapture.ts` (new) | Mic plus AudioContext(16 kHz) plus worklet. |
| `src/components/stt/useStreamingSpeech.ts` (new) | React hook over the bridge. |
| `src/views/MainAppView.tsx`, `src/components/landing/LandingPage.tsx` (modify) | Voice flow plus landing mirror. |
| `src/types/island.ts`, `src/components/island/{DynamicIsland,IslandSurface,LiveTranscript}.tsx`, `island.css`, `src/views/IslandOverlayView.tsx` (modify/new) | Island live text, paused scroll, voice-error. |
| Deleted | `electron/backend/stt/sttManager.ts`, `providers/whisperStt.ts`, `src/components/stt/{AudioRecorder.ts,useSpeechToText.ts,VoiceTrigger.tsx}`. |
| `scripts/eval-stt.cjs` (new) | Offline WER/latency evaluation. |
| `docs/STT.md` (rewrite), `README.md` (env note) | Docs. |

---

### Task 1: Streaming types and TranscriptTracker

**Files:**
- Create: `electron/backend/stt/streamTypes.ts`
- Create: `electron/backend/stt/transcriptTracker.ts`
- Create: `tests/stt-tracker.spec.cjs`
- Modify: `package.json` (`test:stt` script → `node --test tests/stt*.spec.cjs`)

**Interfaces:**
- Produces (in `streamTypes.ts`):
  ```ts
  export interface SttWord { word: string; start: number; end: number } // seconds, audio timeline
  export type StreamingProviderEvent =
    | { type: "transcript"; text: string; isFinal: boolean; start: number; duration: number; words: SttWord[] }
    | { type: "speech-started"; timestamp: number }
    | { type: "utterance-end"; lastWordEnd: number }
    | { type: "error"; code: SttErrorCode; message: string }
    | { type: "closed" };
  export type SttStreamState = "connecting" | "listening" | "paused" | "stopping" | "stopped" | "error";
  export type SttTrigger = "hotkey" | "island" | "landing-button";
  export type SttEndReason = "stop" | "cap" | "error" | "cancel";
  export interface SttStreamUpdate {
    sessionId: string; state: SttStreamState; finalText: string; interimText: string;
    latencyMs: number | null; elapsedMs: number; endReason?: SttEndReason; code?: SttErrorCode; error?: string;
  }
  export interface SttPause { startSec: number; endSec: number | null }
  ```
- Produces (in `transcriptTracker.ts`):
  ```ts
  export class TranscriptTracker {
    constructor(opts: { pauseAfterMs: number; maxChars: number; audioStartWallMs: number });
    applyTranscript(e: Extract<StreamingProviderEvent, { type: "transcript" }>, receivedAtMs: number): void;
    applySpeechStarted(timestampSec: number): void;
    onAudioProgress(audioSentSec: number): void;
    get paused(): boolean;
    snapshot(): { finalText: string; interimText: string; paused: boolean; latencyMs: number | null };
    finalizeText(): string; // finalText + " " + leftover interimText, whitespace-collapsed, trimmed, capped at maxChars
    metrics(): { partialLatencyMs: number[]; finalLatencyMs: number[]; pauses: SttPause[] };
  }
  ```

Rules the tests pin:
- Final segments are appended to `finalText`, space-joined. A final clears `interimText`. A non-final replaces `interimText`.
- **Latency** of a result = `receivedAtMs − (audioStartWallMs + (start + duration) * 1000)`. Push it to the partial or final list. `snapshot().latencyMs` is the median of the last 10 **partial** samples, or `null` if there are none.
- `lastWordEnd` = max `word.end` seen (partial or final).
- **Pause** only after at least one word has been seen, when `audioSentSec − lastWordEnd ≥ pauseAfterMs/1000`. This records `{ startSec: lastWordEnd, endSec: null }`.
- **Resume** on a transcript whose words include one with `start > pause.startSec`, or on `applySpeechStarted(ts)` with `ts > pause.startSec`. This sets `endSec` to that word's start (or `ts`) and `paused = false`.
- `finalText` is capped at `maxChars` (keep the first `maxChars`).

- [ ] **Step 1: Write failing tests** in `tests/stt-tracker.spec.cjs` (require `../dist-electron/backend/stt/transcriptTracker.js`). Helper `t(text, isFinal, start, duration, words)`:
  - `appends finals and replaces partials`: partial "buka" → snapshot `{finalText:"", interimText:"buka"}`; final "buka spotify" → `{finalText:"buka spotify", interimText:""}`; partial "terus" → `interimText:"terus"`; final "terus start" → `finalText:"buka spotify terus start"`.
  - `computes latency from audio timeline`: `audioStartWallMs:1000`, partial `start:1.0,duration:0.5` received at `2800` → `snapshot().latencyMs === 300`, `metrics().partialLatencyMs` deep-equals `[300]`.
  - `latency readout is median of last 10 partials`: partial latencies 100…1200 (12 samples) → `latencyMs === 750` (median of 300..1200 = (700+800)/2).
  - `does not pause before the first word`: `onAudioProgress(5.0)` with no transcripts → `paused === false`.
  - `pauses after 2 s of silence after last word`: word end `1.2`; `onAudioProgress(3.1)` → false; `onAudioProgress(3.2)` → true; `metrics().pauses` deep-equals `[{startSec:1.2,endSec:null}]`.
  - `resumes on new word and records pause`: continuing, partial with word `{start:4.0,end:4.3}` → `paused === false`; pauses `[{startSec:1.2,endSec:4.0}]`.
  - `resumes on speech-started`: paused at 1.2, `applySpeechStarted(3.9)` → `paused === false`, `endSec === 3.9`.
  - `finalizeText includes trailing partial`: final "buka spotify", partial "terus start" → `finalizeText() === "buka spotify terus start"`.
  - `caps final text`: `maxChars:10`, final "abcdefghijklmno" → `finalizeText().length === 10`.
- [ ] **Step 2: Run, expect fail.** `npm run test:stt` → FAIL (module not found).
- [ ] **Step 3: Implement** `streamTypes.ts` and `TranscriptTracker` per the interfaces and rules above. Import `SttErrorCode` from `./types`.
- [ ] **Step 4: Run, expect pass.** `npm run test:stt` → all `stt-tracker` tests PASS (the old `stt.spec.cjs` still passes too).
- [ ] **Step 5: Commit** `feat(stt): transcript tracker with pause detection and latency`.

---

### Task 2: Key terms and WER utilities

**Files:**
- Create: `electron/backend/stt/keyterms.ts`, `electron/backend/stt/wer.ts`
- Create: `tests/stt-utils.spec.cjs`

**Interfaces:**
- Produces:
  ```ts
  export const BUILTIN_APP_KEYTERMS: readonly string[]; // ["Spotify","Chrome","Discord","VS Code","Word","Excel","Zoom","Teams","WhatsApp","YouTube"]
  export const MAX_KEYTERMS = 50;
  export function buildKeyterms(routineNames: unknown): string[];
  export function normalizeForWer(text: string): string[];
  export function computeWer(reference: string, hypothesis: string): { wer: number; substitutions: number; deletions: number; insertions: number; refWords: number };
  ```
- Rules:
  - `buildKeyterms`: accepts only an array of strings (anything else → treated as `[]`). Each entry is trimmed, whitespace collapsed, and dropped if empty or longer than 50 chars. Routine names come first, then built-ins. Dedupe case-insensitively, keeping the first spelling. Cap at `MAX_KEYTERMS`.
  - `normalizeForWer`: lowercase, replace any char that isn't a Unicode letter/number/space with a space (`/[^\p{L}\p{N}\s]/gu`), collapse whitespace, split on spaces (empty → `[]`).
  - `computeWer`: word-level Levenshtein with backtrace for S/D/I. `wer = (S+D+I)/refWords`. If `refWords === 0`, `wer = hypothesis words > 0 ? 1 : 0`.

- [ ] **Step 1: Write failing tests:**
  - `buildKeyterms(["Start Work", " start  work ", "Tidur", 42])` → `["Start Work","Tidur", ...BUILTIN_APP_KEYTERMS]`. `buildKeyterms(null)` → built-ins only. 60 unique names → length 50.
  - WER: `("speech recognition","speech recognition")` → `wer 0`. `("artificial intelligence","artificial intelligent")` → `{wer:0.5, substitutions:1, deletions:0, insertions:0}`. `("natural language processing","natural processing")` → `deletions:1`, `wer ≈ 1/3`. `("buka Spotify!","buka spotify")` → `wer 0`. `("a b","a x b")` → `insertions:1`. `("","")` → `wer 0`.
- [ ] **Step 2: Run, expect fail.** `npm run test:stt` → FAIL.
- [ ] **Step 3: Implement** both files.
- [ ] **Step 4: Run, expect pass.**
- [ ] **Step 5: Commit** `feat(stt): key-term builder and WER`.

---

### Task 3: Deepgram streaming provider (plus key-term gate)

**Files:**
- Create: `electron/backend/stt/providers/deepgramStreaming.ts`
- Create: `scripts/deepgram-smoke.cjs`
- Test: `tests/stt-deepgram.spec.cjs`
- Modify: `package.json` (add dependency `ws`, devDependency `@types/ws`)

**Interfaces:**
- Consumes: `StreamingProviderEvent`, `SttWord` (Task 1).
- Produces:
  ```ts
  export interface StreamingConnectOptions { language: string; sampleRate: number; keyterms: string[] }
  export interface StreamingConnection { sendAudio(frame: Buffer): void; finish(timeoutMs: number): Promise<void>; abort(): void }
  export interface StreamingSttProvider {
    readonly name: string;
    isConfigured(): boolean;
    connect(opts: StreamingConnectOptions, onEvent: (e: StreamingProviderEvent) => void): Promise<StreamingConnection>;
  }
  export function buildDeepgramListenUrl(opts: StreamingConnectOptions & { model: string }): string;
  export function parseDeepgramMessage(raw: string): StreamingProviderEvent | null;
  export class DeepgramStreamingProvider implements StreamingSttProvider {
    constructor(env?: { apiKey?: string; model?: string }); // defaults read process.env.FLOWY_DEEPGRAM_API_KEY / FLOWY_DEEPGRAM_MODEL ?? "nova-3"
  }
  ```
- URL: `wss://api.deepgram.com/v1/listen?model=…&language=…&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&smart_format=true&vad_events=true&utterance_end_ms=1000` plus one `keyterm=<urlencoded>` per term. Auth header: `Authorization: Token <key>`.
- Parsing:
  - `Results` → `transcript`, using `channel.alternatives[0].transcript`, `is_final`, `start`, `duration`, and `words[].{word: punctuated_word ?? word, start, end}`.
  - `SpeechStarted` → `speech-started` (`timestamp`).
  - `UtteranceEnd` → `utterance-end` (`last_word_end`).
  - `Metadata` and unknown types → `null`. Invalid JSON → `null`.
- Connection:
  - `connect` resolves on socket `open` and rejects with a code-carrying error. Map: upgrade 401/403 → `AUTHENTICATION`, 429 → `RATE_LIMITED`, DNS/refused → `OFFLINE`, no open within 10 s → `TIMEOUT`, else `PROVIDER_ERROR`.
  - `finish(timeoutMs)` sends `{"type":"CloseStream"}` and resolves on close or timeout.
  - An unexpected close after open emits `{type:"error", code:"PROVIDER_ERROR"}` then `{type:"closed"}`.

- [ ] **Step 1: Write failing tests:**
  - URL contains `model=nova-3`, `language=id`, `encoding=linear16`, `sample_rate=16000`, `interim_results=true`, `vad_events=true`, `utterance_end_ms=1000`, and both `keyterm=Start%20Work` and `keyterm=VS%20Code`.
  - A parsed `Results` fixture (is_final false, words with `punctuated_word`) deep-equals the expected `transcript` event.
  - `SpeechStarted` and `UtteranceEnd` fixtures map correctly. `{"type":"Metadata"}` → `null`. `"not json"` → `null`.
  - `new DeepgramStreamingProvider({apiKey:""}).isConfigured() === false`.
- [ ] **Step 2: Run, expect fail.**
- [ ] **Step 3: `npm install ws && npm install -D @types/ws`, then implement the file.**
- [ ] **Step 4: Run, expect pass.**
- [ ] **Step 5: Write `scripts/deepgram-smoke.cjs`.**
  - It connects with `language:"id"` and `keyterms:["Start Work","Spotify"]`, streams `process.argv[2]` (16 kHz mono PCM16 WAV; skip the 44-byte header) in 3,200-byte frames every 100 ms, and prints each event.
  - **Gate:** run it with a real key and a short Indonesian clip. Expected: transcript events arrive.
  - If the connection is rejected because of `keyterm` (HTTP 400), **stop and report to the user** before choosing a fallback. The spec requires this check.
- [ ] **Step 6: Commit** `feat(stt): Deepgram streaming provider`.

---

### Task 4: Session logger and SttStreamManager

**Files:**
- Create: `electron/backend/stt/sessionLogger.ts`, `electron/backend/stt/sttStreamManager.ts`
- Modify: `electron/backend/stt/types.ts`
  - `STT_LIMITS` becomes `{ MAX_SESSION_MS: 300_000, PAUSE_AFTER_MS: 2000, MAX_TRANSCRIPT_CHARS: 2000, MAX_FRAME_BYTES: 16_000, PRECONNECT_BUFFER_MS: 5000, FLUSH_TIMEOUT_MS: 2000 }`.
  - `SttConfiguration` becomes `{ configured: boolean; provider: string; maxSessionMs: number }`.
  - Keep the old transcribe types until Task 7 deletes them.
- Test: `tests/stt-manager.spec.cjs`

**Interfaces:**
- Consumes: Tasks 1-3.
- Produces:
  ```ts
  export interface SttSessionRecord {
    sessionId: string; trigger: SttTrigger; startedAt: string; durationMs: number; endReason: SttEndReason;
    keytermCount: number; partialLatencyMs: number[]; finalLatencyMs: number[]; pauses: SttPause[]; transcript?: string;
  }
  export class SttSessionLogger {
    constructor(filePath: string, opts?: { includeTranscript?: boolean }); // includeTranscript default false
    append(record: SttSessionRecord): Promise<void>; // strips `transcript` unless includeTranscript; never throws
  }
  export interface SttStreamStartRequest { trigger: SttTrigger; routineNames: string[] }
  export type SttStreamStartResponse = { ok: true; sessionId: string } | { ok: false; code: SttErrorCode; error: string };
  export type SttStreamStopResponse = { ok: true; sessionId: string; text: string } | { ok: false; sessionId: string; code: SttErrorCode; error: string };
  export class SttStreamManager {
    constructor(deps: { provider: StreamingSttProvider; logger?: SttSessionLogger; now?: () => number; limits?: Partial<typeof STT_LIMITS>; language?: string });
    getConfiguration(): SttConfiguration;
    start(ownerId: number, req: SttStreamStartRequest, onUpdate: (u: SttStreamUpdate) => void): SttStreamStartResponse;
    pushAudio(ownerId: number, sessionId: string, frame: unknown): void;
    stop(ownerId: number, sessionId: string): Promise<SttStreamStopResponse>;
    cancel(ownerId: number, sessionId?: string): void;
    cancelAll(): void;
  }
  ```
- Behavior:
  - `start`
    - Not configured → `NOT_CONFIGURED`, with an error naming `FLOWY_DEEPGRAM_API_KEY`.
    - Otherwise cancels any existing session for that owner, returns `{ok:true, sessionId}` immediately (UUID), emits `state:"connecting"`, and calls `provider.connect` with `buildKeyterms(req.routineNames)`.
    - On open: flush the buffered frames, emit `listening`.
    - On connect failure: `state:"error"` with code.
  - `pushAudio`
    - Ignores the wrong owner/session, non-`Uint8Array`/`ArrayBuffer` input, empty or odd-length frames, and frames over `MAX_FRAME_BYTES`.
    - While connecting it buffers up to `PRECONNECT_BUFFER_MS` of audio (32 bytes/ms) and drops the oldest beyond that.
    - Tracks `audioSentSec = totalBytes / 32000` (counting from the first accepted frame; its `now()` is `audioStartWallMs`) and calls `tracker.onAudioProgress`.
    - Emits an update when the paused state flips.
    - When `audioSentSec*1000 ≥ MAX_SESSION_MS`, it auto-stops with `endReason:"cap"`.
  - Provider events go to the tracker, then an update is emitted (`state` is `paused` or `listening` from the tracker).
    - An `error` event sets `state:"error"`, `endReason:"error"`, and keeps the text in the update (`finalText` = `tracker.finalizeText()`, `interimText:""`). The session ends: connection aborted, record logged.
  - `stop`
    - Emits `stopping`, then `await connection.finish(FLUSH_TIMEOUT_MS)` (skip if never opened), then returns `{ok:true, text: tracker.finalizeText()}`.
    - Then emits `stopped` with `endReason:"stop"` (or `"cap"`) and logs the record.
    - A second `stop` for the same session returns the same result. A stop for an unknown session → `INVALID_REQUEST`.
  - `cancel`: abort the connection, emit nothing, log with `endReason:"cancel"`.
  - `elapsedMs` in updates is `audioSentSec*1000`.

- [ ] **Step 1: Write failing tests** with a `FakeProvider`:
  - `connect` returns a deferred you resolve manually.
  - The connection records `sent` frames and `finished`, and `finish` resolves immediately.
  - The test can call `emit(event)`.
  - `now` is a controllable clock.
  - The logger writes to `fs.mkdtempSync` dir.

  Tests:
  - `returns NOT_CONFIGURED when provider not configured`.
  - `buffers audio while connecting and flushes on open in order` (push 3 frames → resolve connect → `sent` equals those 3 frames; first update `connecting`, then `listening`). *(Review Focus 1)*
  - `drops frames from other owners, wrong session, odd length, and oversize`.
  - `emits paused after 2 s of audio past last word and listening on resume`. Push frames totalling 1 s, emit a partial with a word ending at 0.5, push to 2.6 s → last update `paused`; emit a partial with a word starting at 2.8 → `listening`.
  - `stop returns final text plus trailing partial`. Final "buka spotify", partial "terus" → `text === "buka spotify terus"`, `finished === true`. *(Review Focus 3)*
  - `stop while still connecting resolves with empty text and does not hang`, and a second `stop` returns the same response. *(Review Focus 2)*
  - `provider error keeps text and ends session`. Final "buka spotify", then emit error `PROVIDER_ERROR` → last update `{state:"error", code:"PROVIDER_ERROR", finalText:"buka spotify"}`; later `pushAudio` is ignored.
  - `auto-stops at session cap`. `limits:{MAX_SESSION_MS:1000}`, push 1.1 s → updates end with `{state:"stopped", endReason:"cap"}`.
  - `cancelAll aborts open connections`. *(Review Focus 4)*
  - `logger writes one JSONL record without transcript by default and with it when enabled`. Parse the line and assert `endReason`, `pauses`, and the `transcript` presence/absence.
- [ ] **Step 2: Run, expect fail.**
- [ ] **Step 3: Implement** `sessionLogger.ts` (async `fs.promises.appendFile`, `mkdir` recursive, swallow errors) and `sttStreamManager.ts`.
- [ ] **Step 4: Run, expect pass.** `npm run test:stt`.
- [ ] **Step 5: Commit** `feat(stt): streaming session manager and session log`.

---

### Task 5: IPC, preload, and bridge types

**Files:**
- Rewrite: `electron/ipc/sttIpc.ts`
- Modify: `electron/ipc/index.ts` (if registration options change), `electron/preload.ts`, `electron/types.ts`, `src/types/stt.ts`, `src/types/electron.d.ts`

**Interfaces:**
- Consumes: `SttStreamManager` (Task 4).
- Produces: renderer bridge (in `SttElectronAPI`, both `electron/types.ts` and `src/types/stt.ts`; renderer types mirror the main types by copy, as the existing pattern does):
  ```ts
  getSttConfiguration(): Promise<SttConfiguration>;
  startSpeechStream(req: SttStreamStartRequest): Promise<SttStreamStartResponse>;   // invoke "stt:stream:start"
  sendSpeechAudio(sessionId: string, frame: ArrayBuffer): void;                      // send "stt:stream:audio"
  stopSpeechStream(sessionId: string): Promise<SttStreamStopResponse>;              // invoke "stt:stream:stop"
  cancelSpeechStream(sessionId: string): void;                                      // send "stt:stream:cancel"
  onSpeechStreamUpdate(cb: (u: SttStreamUpdate) => void): () => void;              // on "stt:stream:update"
  ```
  Keep `transcribeSpeech` / `cancelSpeechTranscribe` in the bridge until Task 7 removes them.
- Behavior:
  - One `SttStreamManager` is built with `new DeepgramStreamingProvider()` and `new SttSessionLogger(path.join(app.getPath("userData"), "stt-sessions.jsonl"), { includeTranscript: process.env.FLOWY_STT_LOG_TRANSCRIPTS === "1" })`.
  - Owner = `event.sender.id`. Every handler runs the existing `isEventAuthorized` check.
  - Updates go to `sender.send("stt:stream:update", u)` only if `!sender.isDestroyed()`.
  - Reuse `attachRendererLifecycleCleanup` so `destroyed` and main-frame navigation call `manager.cancel(ownerId)`, and `before-quit` calls `manager.cancelAll()`.
  - For `stt:stream:audio`, pass the received `ArrayBuffer`/`Uint8Array` through as `Buffer.from(...)` and let the manager validate.

- [ ] **Step 1: Implement** the IPC, preload, and types.
- [ ] **Step 2: Verify.** `npm run typecheck` → no errors; `npm run test:stt` → PASS.
- [ ] **Step 3: Commit** `feat(stt): streaming IPC bridge`.

---

### Task 6: Renderer capture and hook

**Files:**
- Create: `src/components/stt/pcmCaptureWorklet.js`, `src/components/stt/StreamingAudioCapture.ts`, `src/components/stt/useStreamingSpeech.ts`

**Interfaces:**
- Consumes: the bridge (Task 5).
- Produces:
  ```ts
  export class StreamingAudioCapture {
    start(onFrame: (pcm16: ArrayBuffer) => void): Promise<void>; // throws Error with existing mapMediaErrorMessage texts
    stop(): void; // stops tracks, disconnects nodes, closes AudioContext; idempotent
  }
  export type SttStreamStatus = "idle" | "connecting" | "listening" | "paused" | "stopping" | "error";
  export function useStreamingSpeech(opts?: { onAutoStopped?: (text: string) => void }): {
    status: SttStreamStatus; finalText: string; interimText: string; latencyMs: number | null; elapsedMs: number;
    error: string | null; errorCode: SttErrorCode | null;
    start(trigger: SttTrigger, routineNames: string[]): Promise<void>;
    stop(): Promise<string | null>;   // resolves final text, or null if no session
    cancel(): void;                   // also clears kept text (used by Discard)
  };
  ```
- Capture:
  - `getUserMedia` with the same constraints as the old `AudioRecorder` (copy `mapMediaErrorMessage` over before Task 7 deletes the old file).
  - `new AudioContext({ sampleRate: 16000 })`. Chromium resamples, so the worklet does no downsampling.
  - Worklet module via `import workletUrl from "./pcmCaptureWorklet.js?url"`. The worklet clamps Float32 → Int16 and posts an `ArrayBuffer` every 1,600 samples (transferable).
- Hook:
  - `start` resets text, calls `startSpeechStream`, then starts capture forwarding frames with `sendSpeechAudio`.
  - It subscribes to `onSpeechStreamUpdate`, filtered by the current `sessionId`, and maps `state` to `status`: `stopped` → `idle`, keeping text until the next `start`.
  - On `error` it stops capture and keeps `finalText`.
  - On `stopped` with `endReason:"cap"` and no pending `stop()` call, it calls `opts.onAutoStopped(finalText)`.
  - `stop()` stops capture **after** `stopSpeechStream` resolves, so trailing audio isn't lost.
  - Unmount → `cancel()`.

- [ ] **Step 1: Implement** the three files.
- [ ] **Step 2: Verify.** `npm run typecheck` → no errors.
- [ ] **Step 3: Commit** `feat(stt): renderer PCM capture and streaming hook`.

---

### Task 7: Wire MainAppView and landing; remove the Groq STT path

**Files:**
- Modify: `src/views/MainAppView.tsx`, `src/components/landing/LandingPage.tsx`, `src/components/chat/WorkspaceChat.tsx` (remove `VoiceTrigger` usage/import only)
- Delete: `electron/backend/stt/sttManager.ts`, `electron/backend/stt/providers/whisperStt.ts`, `src/components/stt/AudioRecorder.ts`, `src/components/stt/useSpeechToText.ts`, `src/components/stt/VoiceTrigger.tsx`
- Modify: `electron/backend/stt/types.ts`, `src/types/stt.ts`, `electron/types.ts`, `electron/preload.ts`, `src/types/electron.d.ts` (drop `STT_ALLOWED_MIME_TYPES`, `SttTranscribe*`, `SttProvider*`, `transcribeSpeech`, `cancelSpeechTranscribe`)
- Rewrite: `tests/stt.spec.cjs` (delete its Groq/SttManager tests; keep the file only if it still has tests, otherwise delete it)

**Interfaces:**
- Consumes: `useStreamingSpeech` (Task 6).
- Produces (for Task 8):
  - Extended `syncIslandState` payload: `{ state; subtitle?; error?; candidates?; routine?; transcript?: { finalText: string; interimText: string }; latencyMs?: number | null; elapsedMs?: number }`.
  - New Island actions `"use-captured-text"` and `"discard-captured-text"`.
  - New `IslandState` members `"paused" | "voice-error"` (add them in `src/types/island.ts` here; Task 8 renders them).
- MainAppView behavior:
  - `voicePhase` gains `"paused"`.
  - Extract the existing routing (from `routeIntent` to the match/ambiguous/no-match handling in `stopAndRouteVoice`) into `routeTranscript(transcript: string)`, unchanged in behavior. That includes the existing empty-text "No speech detected. Please try again." error and the "No enabled routines available." check.
  - `startVoiceCommand(trigger)`:
    - while `listening`/`paused`, it means Stop;
    - while `voice-error`, it discards, then starts fresh;
    - otherwise it calls `speech.start(trigger, enabledRoutines.map(r => r.name))`.
    - Triggers: hotkey → `"hotkey"`, Island `start-voice` → `"island"`, landing button → `"landing-button"`.
  - Stop: `const text = await speech.stop()` → `routeTranscript(text)`. `onAutoStopped` → `routeTranscript`.
  - On every hook change, map to the Island:
    - `connecting`/`listening` → `listening`;
    - `paused` → `paused`;
    - `stopping` → `thinking`, with the subtitle set to the last 80 chars of the text;
    - `error` → `voice-error`, with `error` set to the message.
    - Always include `transcript`, `latencyMs`, and `elapsedMs`.
    - Do **not** start `autoResetTimerRef` for `voice-error`.
  - Actions:
    - `use-captured-text` → `routeTranscript(finalText)` (the kept text);
    - `discard-captured-text` and `cancel-voice` → `speech.cancel()`, Island `idle`.
    - `stop-listening` → Stop.
    - Escape-cancel stays active for `paused` and `voice-error` too.
    - Mascot: `paused` → `"listening"`, `voice-error` → `"upset"`.
- LandingPage:
  - The `voicePhase` prop gains `"paused"`, plus new props `liveTranscript?: { finalText: string; interimText: string }` and `latencyMs?: number | null`.
  - The button label is "Listening… Click to run" while listening and "Paused · speak to continue" while paused.
  - Below it, final text in normal ink and partial text muted. The container is 2 lines tall, bottom-aligned (`flex flex-col justify-end overflow-hidden`), so the newest words stay visible. Show `~{latency} s` when it isn't null.

- [ ] **Step 1: Implement** the MainAppView and LandingPage changes, then delete the old files and types.
- [ ] **Step 2: Verify.** `npm run typecheck` → no errors. `npm run test:stt` → PASS. `rg "transcribeSpeech|AudioRecorder|GroqWhisper|useSpeechToText|VoiceTrigger" src electron` → no matches.
- [ ] **Step 3: Manual check.** `$env:FLOWY_DEEPGRAM_API_KEY="…"; npm run dev`. Click "Talk to Flowy" and say "buka spotify". Words should appear under the button while you're still speaking; stay silent for 2 s → the label shows Paused; speak again → words are appended; click → the routine is matched.
- [ ] **Step 4: Commit** `feat(stt): live streaming voice flow; remove Groq STT`.

---

### Task 8: Island live transcript, paused scroll, voice-error

**Files:**
- Create: `src/components/island/LiveTranscript.tsx`
- Modify: `src/components/island/DynamicIsland.tsx`, `src/components/island/IslandSurface.tsx`, `src/components/island/island.css`, `src/views/IslandOverlayView.tsx`

**Interfaces:**
- Consumes: the payload, actions, and `IslandState` members from Task 7.
- Produces:
  ```ts
  export function LiveTranscript(props: { finalText: string; interimText: string; mode: "follow" | "scroll"; lines: 2 | 4 }): JSX.Element;
  ```
- Dimensions (`stateDimensions` plus a text-aware override in `DynamicIsland`):
  - `listening` with no text → `300×56` (unchanged);
  - `listening` with text → `420×96`;
  - `paused` → `420×150`;
  - `voice-error` → `420×130`.
  - Radius 24 for the new sizes.
- `LiveTranscript`:
  - Final text white, partial `rgba(255,255,255,0.45)`.
  - **follow**: fixed height of `lines` lines, `overflow:hidden`, content bottom-aligned so the newest word is always visible. When `scrollHeight > clientHeight`, show a leading "…" overlay at the top-left with a fade.
  - **scroll**: `overflow-y:auto`, class `island-scroll`; on entering scroll mode, set `scrollTop = scrollHeight`.
- `island.css` `.island-scroll`:
  - `::-webkit-scrollbar { width: 4px }`, transparent track, thumb `border-radius: 4px; background: transparent`;
  - `.island-scroll:hover::-webkit-scrollbar-thumb, .island-scroll.is-scrolling::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.35) }`;
  - `is-scrolling` is toggled on `scroll` events and removed 800 ms after the last one.
- IslandSurface:
  - **listening**: existing mic icon, title "Listening…", wave, and the right-hand meta `m:ss · 0.3s` (from `elapsedMs`/`latencyMs`; hide the latency when null).
    - No text → caption "Speak your command".
    - With text → `LiveTranscript mode="follow" lines={2}` plus a **Stop** pill (`onStopListening`).
  - **paused**: amber pause icon, title "Paused · speak to continue", flat wave (no animation), meta, `LiveTranscript mode="scroll" lines={4}`, and a Stop pill.
  - **voice-error**: `AlertCircle` icon, title "Connection lost" (or the `error` text when it isn't a connection error), `LiveTranscript mode="follow" lines={2}`, and two pills:
    - **Use this text** → `sendIslandAction("use-captured-text")`, disabled when the text is empty;
    - **Discard** → `sendIslandAction("discard-captured-text")`.
  - The existing hover-based `setIslandInteractive` already makes buttons and scrolling clickable. Keep it.
- IslandOverlayView: store `transcript`, `latencyMs`, and `elapsedMs` from the sync payload and pass them through `DynamicIsland` to `IslandSurface`.

- [ ] **Step 1: Implement.**
- [ ] **Step 2: Verify.** `npm run typecheck` → no errors.
- [ ] **Step 3: Manual check** with `npm run dev` and the key set. Press Ctrl+Space and say a long sentence. Check each item:
  - (a) text grows, and the newest word stays visible with "…" at the start once it overflows;
  - (b) 2 s of silence → amber Paused, the pill grows, the mouse wheel scrolls through all the text, and the scrollbar is thin/translucent, not the Windows default;
  - (c) speak → it jumps back to the newest words in 2 lines;
  - (d) Stop → "Thinking…" with the end of the sentence, then the routine runs;
  - (e) disconnect the network mid-session → "Connection lost" with the text kept and no auto-reset; **Use this text** routes it; **Discard** returns to idle.
  - Take screenshots for the report.
- [ ] **Step 4: Commit** `feat(island): live transcript, paused scroll, voice error`.

---

### Task 9: Offline evaluation script

**Files:**
- Create: `scripts/eval-stt.cjs`
- Modify: `package.json` (script `"eval:stt": "tsc -p tsconfig.electron.json && node scripts/eval-stt.cjs"`)

**Interfaces:**
- Consumes: `DeepgramStreamingProvider` (Task 3), `SttStreamManager` (Task 4), `computeWer` (Task 2), all from `dist-electron/backend/stt/*`.
- CLI: `npm run eval:stt -- --data <dir> [--keyterms on|off] [--keyterm-file <txt, one per line>] [--out <csv>]`.
  - `<dir>/<condition>/<clip>.wav` + `<clip>.txt`.
  - WAV must be RIFF PCM 16-bit mono 16 kHz. Otherwise print `skip <file>: convert with ffmpeg -i in -ac 1 -ar 16000 -sample_fmt s16 out.wav`.
- Per clip:
  - Run an `SttStreamManager` session (owner 0, no logger, `routineNames` = the key-term file lines or `[]` when `--keyterms off`).
    - With `--keyterms off`, built-in app names must also be skipped. Wrap the provider so `connect` is called with `keyterms: []`.
  - Push the data in 3,200-byte frames every 100 ms of wall time, then `stop`.
  - Collect latencies by passing a logger stub `{ append: async (r) => { captured = r } }` and reading `captured.partialLatencyMs`/`finalLatencyMs`.
- Output:
  - CSV columns: `condition,clip,keyterms,reference,hypothesis,wer,substitutions,deletions,insertions,refWords,partialLatencyMedianMs,partialLatencyP95Ms,finalLatencyMedianMs,audioSec,wallSec,rtf`;
  - a per-condition summary to stdout: mean WER, pooled WER = ΣErrors/ΣrefWords, median partial latency.
- Header comment: the normalization rule (Task 2), and that the app's mic processing (noise suppression, AGC) doesn't apply to file-based evaluation.

- [ ] **Step 1: Implement.**
- [ ] **Step 2: Verify.** Run with one real clip in `clean/` → the CSV row has a non-empty hypothesis, a WER in [0, 1+], and latency values > 0. A non-16 kHz WAV prints the skip message.
- [ ] **Step 3: Commit** `feat(stt): offline WER and latency evaluation script`.

---

### Task 10: Docs

**Files:**
- Rewrite: `docs/STT.md`
- Modify: `README.md` (env var line)

Content:
- **Keys and env:** `FLOWY_DEEPGRAM_API_KEY` (with PowerShell/cmd examples), optional `FLOWY_DEEPGRAM_MODEL`, `FLOWY_STT_LOG_TRANSCRIPTS`.
- **The `.env` warning:** `.env` is bundled into release builds, so don't put the Deepgram key there for published installers.
- **User flow:** Start / auto-pause / auto-continue / Stop / connection lost.
- **Architecture:** the data-flow diagram from the spec.
- **Latency:** definition and formula.
- **Session log:** location and fields.
- **Evaluation:** how to run `npm run eval:stt` and the folder layout.
- **Note:** speech recognition is done by an external API under the lecturer's approval; cite it in the report.

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Verify.** `rg "GROQ_WHISPER|whisper-large" docs README.md` → no matches.
- [ ] **Step 3: Commit** `docs(stt): streaming STT setup, latency, evaluation`.
