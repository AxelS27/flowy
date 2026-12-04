# Flowy

Flowy is a Windows desktop app that turns everyday tasks into voice-driven routines. Switch between work, study, meetings, or gaming with a single hotkey or spoken command instead of repeating the same clicks.

For example, say **"start work"** and Flowy opens your apps, launches your websites, and adjusts your audio automatically while showing live progress in a macOS-inspired Dynamic Island at the top of your screen.

## Quick Start

1. Install dependencies:
   ```powershell
   npm install
   ```
2. Copy `.env.example` to `.env` in the project root and fill in your API keys:
   ```powershell
   Copy-Item .env.example .env
   ```
   - `FLOWY_DEEPGRAM_API_KEY` (required for live voice input) - from [Deepgram Console](https://console.deepgram.com)
   - `FLOWY_GEMINI_API_KEY` (required for AI routine routing) - from [Google AI Studio](https://aistudio.google.com/app/apikey)
   - `FLOWY_GROQ_API_KEY` (optional fallback AI router when Gemini is rate-limited) - from [Groq Console](https://console.groq.com/keys)
   - `FLOWY_DEEPGRAM_MODEL` (optional, default `nova-3`, fallback `nova-2`)
   - `FLOWY_GEMINI_MODEL` (optional, default `gemini-2.5-flash`)
3. Launch Flowy in development mode:
   ```powershell
   npm run dev
   ```

> **Security note:** Never place API keys in `VITE_*` variables or commit `.env`. Because `package.json` bundles `.env` into release installers for local demos, remove real keys from `.env` before publishing public GitHub Releases.

## How to Use

1. Open Flowy from the system tray and choose **New routine** to build a workflow from 27 Windows action blocks.
2. Configure your preferred microphone (with live level test), global hotkey (default `Ctrl + Space`), and Dynamic Island visibility mode in **Settings**.
3. Trigger voice input anytime via **`Ctrl + Space`**, by clicking the **Dynamic Island** notch at the top of your screen, or via **Talk to Flowy** on the home screen.
4. Watch your words stream live with real-time mic waveform feedback, then press **Stop** (or `Ctrl + Space` again) to match and run the routine.

## Documentation

Full architecture guides are organized in pipeline order in [docs/README.md](docs/README.md):

1. [Speech-to-Text](docs/01-speech-to-text.md) - Deepgram live streaming, mic selector & test, latency, and WER evaluation
2. [AI Routing](docs/02-ai-routing.md) - Gemini + Groq fallback routine matching and allowlist safety
3. [Action Blocks](docs/03-action-blocks.md) - 27 Windows action blocks and preflight validation rules
4. [Windows Backend](docs/04-windows-backend.md) - `ExecutionEngine`, native `Flowy.Windows.exe` helper, settings, and auto-updater
5. [Dynamic Island](docs/05-dynamic-island.md) - Notch states, real-time FFT waveform, smooth pause, idle clock, and synced celebration glow
