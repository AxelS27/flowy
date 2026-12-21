import { app } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SttProviderMode } from "./backend/stt/types";
import { parseSttProviderMode } from "./backend/stt/providers/fallbackProvider";

export type IslandIdleMode = "always-on-top" | "desktop-only";

export interface AppSettings {
  islandIdleMode: IslandIdleMode;
  masterHotkey: string;
  micDeviceId: string;
  launchAtStartup: boolean;
  sttProviderMode: SttProviderMode;
}

export const DEFAULT_SETTINGS: AppSettings = {
  islandIdleMode: "always-on-top",
  masterHotkey: "CommandOrControl+Space",
  micDeviceId: "",
  launchAtStartup: true,
  sttProviderMode: "auto",
};

function defaultSttProviderMode(): SttProviderMode {
  return parseSttProviderMode(process.env.FLOWY_STT_PROVIDER, DEFAULT_SETTINGS.sttProviderMode);
}

function settingsPath(): string {
  return path.join(app.getPath("userData"), "flowy-settings.json");
}

let cachedSettings: AppSettings | null = null;

export function loadSettings(): AppSettings {
  if (cachedSettings) return cachedSettings;
  const fallbackSttMode = defaultSttProviderMode();
  try {
    const file = settingsPath();
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<AppSettings>;
      cachedSettings = {
        islandIdleMode:
          parsed.islandIdleMode === "desktop-only" ? "desktop-only" : "always-on-top",
        masterHotkey:
          typeof parsed.masterHotkey === "string" && parsed.masterHotkey.trim()
            ? parsed.masterHotkey.trim()
            : DEFAULT_SETTINGS.masterHotkey,
        micDeviceId:
          typeof parsed.micDeviceId === "string" ? parsed.micDeviceId.trim() : "",
        launchAtStartup:
          typeof parsed.launchAtStartup === "boolean"
            ? parsed.launchAtStartup
            : DEFAULT_SETTINGS.launchAtStartup,
        sttProviderMode: parseSttProviderMode(parsed.sttProviderMode, fallbackSttMode),
      };
      return cachedSettings;
    }
  } catch {
    // Fallback to defaults if file is malformed
  }
  cachedSettings = { ...DEFAULT_SETTINGS, sttProviderMode: fallbackSttMode };
  return cachedSettings;
}

export function saveSettings(next: AppSettings): AppSettings {
  cachedSettings = {
    islandIdleMode:
      next.islandIdleMode === "desktop-only" ? "desktop-only" : "always-on-top",
    masterHotkey: next.masterHotkey.trim() || DEFAULT_SETTINGS.masterHotkey,
    micDeviceId: typeof next.micDeviceId === "string" ? next.micDeviceId.trim() : "",
    launchAtStartup:
      typeof next.launchAtStartup === "boolean"
        ? next.launchAtStartup
        : DEFAULT_SETTINGS.launchAtStartup,
    sttProviderMode: parseSttProviderMode(next.sttProviderMode, DEFAULT_SETTINGS.sttProviderMode),
  };
  try {
    writeFileSync(settingsPath(), JSON.stringify(cachedSettings, null, 2), "utf8");
  } catch {
    // Ignore write failure
  }
  return cachedSettings;
}

/**
 * Syncs Windows auto-startup registration with the user's setting.
 * Skipped in dev mode so electron.exe is never registered as a Windows login item.
 */
export function applyLaunchAtStartup(enabled: boolean): void {
  if (!app.isPackaged) return;
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: process.execPath,
    });
  } catch {
    // Ignore OS permission errors
  }
}
