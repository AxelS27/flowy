# Flowy Documentation

Welcome to the technical documentation for **Flowy Desktop** (v1.0.2), a Windows desktop voice automation app built with Electron, React, TypeScript, and a native C# Windows helper.

## End-to-End Flow

Every voice command in Flowy follows a five-stage pipeline:

```text
[1. Speech-to-Text]     Mic (AudioWorklet 16 kHz PCM16 + 7-band FFT)
                        -> Deepgram WebSocket (Nova-3, language=id)
                        -> Live transcript + pause/resume + latency metrics
         |
         v
[2. AI Routing]         Final transcript + enabled routine summaries
                        -> Gemini (gemini-2.5-flash) with Groq fallback
                        -> Strict allowlist validation (match / ambiguous / no_match)
         |
         v
[3. Action Blocks]      27 everyday Windows blocks (Audio, Apps, Web, Files,
                        Clipboard, Timing, Computer, PowerShell) + preflight safety
         |
         v
[4. Windows Backend]    ExecutionEngine (single-run, AbortSignal, idempotency)
                        -> Electron/Node APIs + Flowy.Windows.exe native helper
                        -> Settings persistence & GitHub Releases auto-updater
         |
         v
[5. Dynamic Island]     Always-on-top / desktop-only OLED notch overlay
                        -> Real-time mic waveform, smooth pause, idle clock
                        -> Pre-warmed 3.0s green edge glow synced with fanfare.wav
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
