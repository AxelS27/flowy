import { BrowserWindow, screen } from "electron";
import path from "node:path";
import { isDev, restrictRendererNavigation, safeSend } from "./windowManager";

let window: BrowserWindow | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let isReady = false;
let pendingShow = false;

const CELEBRATION_DURATION_MS = 3100;

export function getCelebrationWindow(): BrowserWindow | null { return window; }

export function closeCelebrationWindow(): void {
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = null;
  isReady = false;
  pendingShow = false;
  if (window && !window.isDestroyed()) window.close();
}

export function startCelebration(): void {
  const current = window;
  if (!current || current.isDestroyed()) return;
  pendingShow = false;
  const { bounds } = screen.getPrimaryDisplay();
  current.setBounds(bounds);
  current.showInactive();
  safeSend(current, "celebration:start");
  if (hideTimer) clearTimeout(hideTimer);
  // Hide (not destroy) right after the 3.0s fanfare + glow completes so future celebrations start with 0ms delay.
  hideTimer = setTimeout(() => {
    hideTimer = null;
    if (window && !window.isDestroyed()) window.hide();
  }, CELEBRATION_DURATION_MS);
}

export function markCelebrationReady(): void {
  isReady = true;
  if (pendingShow) {
    startCelebration();
  }
}

function ensureCelebrationWindow(): void {
  if (window && !window.isDestroyed()) return;
  isReady = false;
  const current = new BrowserWindow({
    ...screen.getPrimaryDisplay().bounds,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "../preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window = current;
  restrictRendererNavigation(current);
  current.setAlwaysOnTop(true, "screen-saver");
  current.setIgnoreMouseEvents(true); // The entire desktop overlay is click-through.
  current.on("closed", () => {
    if (window === current) {
      window = null;
      isReady = false;
      pendingShow = false;
    }
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
  });
  current.webContents.once("did-fail-load", closeCelebrationWindow);
  const load = isDev
    ? current.loadURL(`${process.env.VITE_DEV_SERVER_URL!}#/celebration`)
    : current.loadFile(path.join(__dirname, "../../dist/index.html"), { hash: "celebration" });
  void load.catch(() => closeCelebrationWindow());
}

/** Pre-create the hidden overlay window on startup so the green glow starts in lockstep with fanfare.wav. */
export function prewarmCelebrationWindow(): void {
  ensureCelebrationWindow();
}

export function showCelebrationWindow(): void {
  if (window && !window.isDestroyed() && isReady) {
    startCelebration();
    return;
  }
  pendingShow = true;
  ensureCelebrationWindow();
}
