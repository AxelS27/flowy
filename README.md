# Flowy

**One tap or a quiet word for the little things you do every day.**

Flowy is a playful Windows desktop assistant that turns your daily setups (coding, studying, chilling, gaming, or winding down) into effortless voice-activated routines. Instead of opening five apps, ten tabs, and adjusting your volume every time you switch tasks, just tell Flowy what you want to do and let it handle the rest.

![Flowy Home Screen](docs/assets/home-screen.jpg)

---

## How Flowy Works

Flowy stays quietly tucked at the top of your screen as a sleek Dynamic Island notch.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>1. Always Ready at the Top</strong><br />
      Sits unobtrusively at the top edge showing the current time. Click it or press <code>Ctrl + Space</code> from any app to wake it up.<br /><br />
      <img src="docs/assets/island-idle.png" alt="Flowy Dynamic Island Idle" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>2. Speak Naturally</strong><br />
      Talk in natural Indonesian or English. Your words appear live with a real-time mic waveform. Press <strong>Stop</strong> when done.<br /><br />
      <img src="docs/assets/island-listening.jpg" alt="Flowy Live Voice Listening" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>3. Smart Matching</strong><br />
      Flowy figures out which routine you mean. If multiple routines are similar, it asks you to pick before running anything.<br /><br />
      <img src="docs/assets/island-disambiguate.png" alt="Flowy Disambiguation" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>4. Watch It Run Live</strong><br />
      Follow each step on the live checklist at the top of your screen, with a soft chime and subtle green glow when finished.<br /><br />
      <img src="docs/assets/island-executing.jpg" alt="Flowy Executing Routine" width="100%" />
    </td>
  </tr>
</table>

---

## Build & Organize Your Routines

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Visual Routine Builder</strong><br />
      Snap together everyday blocks to launch apps, open websites, adjust volume, manage files, copy text, or show reminders.<br /><br />
      <img src="docs/assets/routine-builder.jpg" alt="Flowy Visual Routine Builder" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>All Your Routines in One Place</strong><br />
      Filter by category (<code>Work &amp; Code</code>, <code>Gaming</code>, <code>Chill &amp; Media</code>), toggle routines on or off, edit steps, or run in one click.<br /><br />
      <img src="docs/assets/my-routines.jpg" alt="Flowy My Routines" width="100%" />
    </td>
  </tr>
</table>

---

## Key Features

- **Natural Voice Control** - Speak naturally in Indonesian or English and watch your words appear in real time.
- **Dynamic Island Overlay** - Sleek top-edge notch with live waveform, step-by-step progress, and *Always on top* or *Desktop only* modes.
- **27 Everyday Action Blocks** - Control audio, apps, websites, files, clipboard, reminders, and computer power actions.
- **Built-in Safety** - Sensitive actions (deleting files, locking your PC, or scheduling shutdowns) always ask for confirmation first, and deleted files go safely to the Recycle Bin.
- **Personalize Your Setup** - Pick your preferred microphone with a built-in live mic test, customize your global shortcut, toggle relaxing background music, and get automatic updates.

---

## Getting Started

1. Download the latest Windows installer from **[GitHub Releases](https://github.com/AxelS27/flowy/releases)** and run it.
2. Open Flowy from your desktop or system tray and click **New routine** to build your first workflow.
3. Press **`Ctrl + Space`** (or click the Flowy notch at the top of your screen), say what you want to do, and hit **Stop** to run it.

---

## Documentation

Want to explore how Flowy works under the hood, set up local development, or read the project specs?

- **[Documentation Hub](docs/README.md)** - Full overview and end-to-end architecture map
- **[01 - Speech-to-Text](docs/01-speech-to-text.md)** - Live voice streaming, mic selector, latency, and evaluation
- **[02 - AI Routing](docs/02-ai-routing.md)** - Routine matching, fallback routing, and safety boundaries
- **[03 - Action Blocks](docs/03-action-blocks.md)** - All 27 Windows action blocks and preflight rules
- **[04 - Windows Backend](docs/04-windows-backend.md)** - Routine execution engine, native helper, settings, and auto-updater
- **[05 - Dynamic Island](docs/05-dynamic-island.md)** - Notch states, live waveform, idle clock, and celebration overlay
- **[Product & Academic Specs](docs/README.md#product--academic-specifications)** - PRD, course specs, and STT design docs
