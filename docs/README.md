# Flowy Documentation

Welcome to the technical documentation for **Flowy Desktop** (v1.0.2), a Windows desktop voice automation app built with Electron, React, TypeScript, and a native C# Windows helper.

## End-to-End Flow

Every voice command in Flowy follows a five-stage pipeline:

```mermaid
flowchart TD
    STT["1. Speech-to-Text\nMic AudioWorklet (16 kHz PCM16 + 7-band FFT)\nDeepgram WebSocket (Nova-3, language=id)"]
    AI["2. AI Routing\nGemini (gemini-2.5-flash) + Groq fallback\nStrict allowlist validation (match / ambiguous / no_match)"]
    BLK["3. Action Blocks\n27 Windows blocks (Audio, Apps, Web, Files, Clipboard, System)\nPreflight safety & confirmation checks"]
    BE["4. Windows Backend\nExecutionEngine (single-run, AbortSignal, idempotency)\nElectron/Node APIs + Flowy.Windows.exe + Settings & Updater"]
    UI["5. Dynamic Island\nReal-time mic waveform, smooth pause, idle clock\nPre-warmed 3.0s green glow synced with fanfare.wav"]

    STT --> AI --> BLK --> BE --> UI
```

## Architecture Guides (Read in Order)

| # | Guide | What it covers |
|---|---|---|
| 01 | [Speech-to-Text](01-speech-to-text.md) | Deepgram live streaming STT, AudioWorklet capture, Mic Selector & live test, key terms, latency, session logs, and WER evaluation |
| 02 | [AI Routing](02-ai-routing.md) | Gemini primary router, Groq fallback, structured JSON allowlist validation, privacy boundaries, and troubleshooting |
| 03 | [Action Blocks](03-action-blocks.md) | Complete catalog of 27 Windows action blocks, Focus Assist behavior, and preflight safety guardrails |
| 04 | [Windows Backend](04-windows-backend.md) | `ExecutionEngine` lifecycle, native `Flowy.Windows.exe` protocol, trusted IPC, app settings, and auto-updater |
| 05 | [Dynamic Island](05-dynamic-island.md) | Notch states, 7-band live FFT waveform, anti-flicker pause/resume, idle clock, celebration overlay sync, and `React.lazy` window splitting |

## Product & Academic Specifications

Background product documents, course specifications, and design records live in `docs/specs/`:

- [Product Requirements Document (PRD)](specs/prd.md)
- [Windows Desktop PRD](specs/prd-windows.md)
- [Speech Recognition Course Spec (COMP6822001)](specs/speech-recognition-spec.md)
- [Deep Learning Course Spec](specs/deep-learning-spec.md)
- [Real-Time Streaming STT Design](specs/realtime-stt-design.md)
- [Real-Time Streaming STT Implementation Plan](specs/realtime-stt-plan.md)

## Quick Commands

```powershell
npm run dev            # Start Vite + Electron in development mode
npm run typecheck      # Check renderer and Electron TypeScript
npm run test:stt       # Run 56 streaming STT unit tests
npm run test:ai-router # Run AI router unit tests
npm run eval:stt       # Run offline WER & latency evaluation
npm run dist:win       # Build local Windows NSIS installer
npm run release:win    # Build and publish Windows release to GitHub
```

---

Start reading: [01 - Speech-to-Text ->](01-speech-to-text.md) | [Back to Project README](../README.md)
