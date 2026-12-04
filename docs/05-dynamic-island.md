> Navigation: [<- 04 Windows Backend](04-windows-backend.md) | [Docs Home](README.md)

# 05 - Dynamic Island

Flowy's Dynamic Island is a macOS-notch-inspired Windows overlay anchored to the top-center edge of the primary display. It uses a neutral OLED black system palette while the main Control Panel keeps its playful pastel theme.

## Visual Design & States

- **Anchor & Geometry**: Positioned at the primary display's full top-center bounds (zero top gap, using display origin coordinates rather than `workArea`), with inverse top shoulders, rounded lower corners, and a soft shadow. Automatically repositions when display topology or scaling changes.
- **Click-through Margins**: Transparent margins forward mouse events to underlying apps; only the visible notch activates interactivity on hover.
- **Idle Visibility Modes** (configurable in Settings):
  - `always-on-top`: stays above all windows.
  - `desktop-only`: sits behind active app windows while idle so it never blocks browser tabs, then pops on top when triggered.
- **Idle State (`210x32px`)**: Displays the green status indicator, `Flowy`, and a live 24-hour local clock (`HH:MM` with `tabular-nums`). Clicking the notch starts voice input.
- **Live Speech (`listening` & `paused`, `420x102px`)**:
  - `listening` starts compact (`300x56px`) and expands to `420x102px` once words arrive.
  - Both `listening` (with text) and `paused` share a single React container (`key="live-speech"`), identical `420x102px` dimensions, and top-aligned transcript layout (`gap: 12px`) so pausing and resuming never causes flicker or vertical text jumps.
  - Shows an elapsed timer (`m:ss`), a **real-time 7-band FFT mic waveform** driven from the AudioWorklet thread (25 fps, deduplicated to 0 IPC/sec during silence), and a `Stop` pill.
  - In `paused` state, the icon transitions smoothly from blue `Mic` to amber `Pause`, the title reads `Paused · speak to continue`, and the transcript box becomes scrollable.
- **Voice Error (`420x152px`)**: Keeps captured text on screen and offers `Use this text` and `Discard` actions, with error-code-specific titles (`Connection lost`, `Speech service error`, `Voice input error`).
- **Thinking (`320x56px`) & Ambiguous (`400x118px`)**: Shows a spinner with the tail of the spoken transcript while the AI router responds, or selectable routine pills when multiple routines match.
- **Executing (`390px` wide, dynamic height)**: Shows a circular SVG progress ring, step checklist with per-step marimba audio, `Skipped` status for Focus Assist, and a `Stop` button. After the final block finishes, a brief `350ms` settle beat (`FINISH_SETTLE_DELAY_MS`) lets the final checkmark and marimba note land before transitioning to `completed`.
- **Completed (`320x56px`, `3000ms` dwell)**: Plays `fanfare.wav` (`3.000s`) and fires the full-desktop green ambient edge glow in lockstep.

## Synced Celebration Overlay

- Runs in a dedicated transparent, always-on-top, non-focusable, click-through window (`electron/windows/celebrationWindow.ts` + `src/views/CelebrationOverlayView.tsx`).
- **Pre-warmed on startup**: Created hidden when Flowy boots and hidden (not destroyed) after each run, eliminating cold-start window creation lag so the green edge glow starts at `0ms` alongside `fanfare.wav`.
- **3.0s Fade Curve**: Matches `fanfare.wav` (`3.000s`) and `COMPLETION_VISIBLE_MS` (`3000ms`), respecting `prefers-reduced-motion`. Cannot render over Windows secure-desktop / UAC prompts.

## Architecture & Performance

- `src/views/IslandOverlayView.tsx` receives state over `island:sync` and live mic levels over a dedicated lightweight `island:audio-levels` IPC channel (never triggering window-mode updates).
- `src/components/island/DynamicIsland.tsx` owns execution and state lifecycle; `src/components/island/IslandSurface.tsx` owns pure presentation; `src/components/island/LiveTranscript.tsx` handles top-aligned follow/scroll transcript rendering.
- **Window Code-Splitting**: `src/App.tsx` lazy-loads `CelebrationOverlayView` (`~1.3 kB`), `IslandOverlayView` (`~2.1 kB`), and `MainAppView` (`~127 kB`) with `React.lazy`, keeping overlay memory footprint minimal.

---

Navigation: [<- 04 Windows Backend](04-windows-backend.md) | [Docs Home](README.md) | [Project README](../README.md)
