import { FC, KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { Check, Cloud, Cpu, Download, ExternalLink, Keyboard, Layers, Loader2, Mic, Monitor, Power, RefreshCw, Sparkles, Square } from "lucide-react";
import { AppSettingsData, IslandIdleMode, UpdaterStatusData } from "../../types/electron";
import type { SttConfiguration, SttProviderMode } from "../../types/stt";
import { sound } from "../../utils/soundEffects";
import { startMicLevelTest } from "../stt/StreamingAudioCapture";

interface SettingsTabProps {
  settings: AppSettingsData;
  onUpdate: (patch: Partial<AppSettingsData>) => Promise<{ ok: boolean; error?: string }>;
}

const HOTKEY_PRESETS = [
  { label: "Ctrl + Space", value: "CommandOrControl+Space" },
  { label: "Alt + Space", value: "Alt+Space" },
  { label: "Ctrl + Shift + Space", value: "CommandOrControl+Shift+Space" },
  { label: "Alt + V", value: "Alt+V" },
];

export function formatHotkeyLabel(accelerator: string): string {
  return accelerator
    .replace(/CommandOrControl/g, "Ctrl")
    .replace(/\+/g, " + ");
}

function keyEventToAccelerator(event: KeyboardEvent<HTMLButtonElement>): string | null {
  const ignored = ["Control", "Shift", "Alt", "Meta", "OS"];
  if (ignored.includes(event.key)) return null;

  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("CommandOrControl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (parts.length === 0) return null;

  let key = event.key;
  if (key === " ") key = "Space";
  else if (key.length === 1) key = key.toUpperCase();
  parts.push(key);
  return parts.join("+");
}

export const SettingsTab: FC<SettingsTabProps> = ({ settings, onUpdate }) => {
  const [recordingKey, setRecordingKey] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "error"; text: string } | null>(null);
  const [updater, setUpdater] = useState<UpdaterStatusData | null>(null);
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [testingMic, setTestingMic] = useState(false);
  const [micLevels, setMicLevels] = useState<number[]>([0, 0, 0, 0, 0, 0, 0]);
  const [micError, setMicError] = useState<string | null>(null);
  const [sttConfig, setSttConfig] = useState<SttConfiguration | null>(null);
  const stopMicTestRef = useRef<(() => void) | null>(null);
  const selectedMicId = settings.micDeviceId ?? "";
  const selectedSttMode: SttProviderMode = settings.sttProviderMode ?? "auto";

  const refreshSttConfig = useCallback(async () => {
    const api = window.electronAPI;
    if (!api?.getSttConfiguration) return;
    try {
      const cfg = await api.getSttConfiguration();
      setSttConfig(cfg);
    } catch {
      // Ignore configuration fetch errors
    }
  }, []);

  useEffect(() => {
    void refreshSttConfig();
  }, [refreshSttConfig, selectedSttMode]);

  const refreshMicDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter(
        (d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications",
      );
      setMicDevices(inputs);
    } catch {
      // Ignore enumeration errors
    }
  }, []);

  useEffect(() => {
    void refreshMicDevices();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => void refreshMicDevices();
    md.addEventListener("devicechange", onChange);
    return () => md.removeEventListener("devicechange", onChange);
  }, [refreshMicDevices]);

  const stopMicTest = useCallback(() => {
    stopMicTestRef.current?.();
    stopMicTestRef.current = null;
    setTestingMic(false);
    setMicLevels([0, 0, 0, 0, 0, 0, 0]);
  }, []);

  const beginMicTest = useCallback(
    async (deviceId: string) => {
      stopMicTest();
      setMicError(null);
      try {
        const stop = await startMicLevelTest(deviceId || undefined, setMicLevels);
        stopMicTestRef.current = stop;
        setTestingMic(true);
        // Permission is now granted, so device labels become readable.
        void refreshMicDevices();
      } catch (err) {
        setMicError(err instanceof Error ? err.message : "Could not access microphone.");
        setTestingMic(false);
      }
    },
    [stopMicTest, refreshMicDevices],
  );

  useEffect(() => () => stopMicTest(), [stopMicTest]);

  const handleMicChange = async (deviceId: string) => {
    sound.playPop(520);
    setMicError(null);
    await onUpdate({ micDeviceId: deviceId });
    if (testingMic) {
      void beginMicTest(deviceId);
    }
  };

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.getUpdaterStatus) return;
    api.getUpdaterStatus().then(setUpdater).catch(() => {});
    return api.onUpdaterStatus(setUpdater);
  }, []);

  const handleModeChange = async (mode: IslandIdleMode) => {
    sound.playPop(520);
    setFeedback(null);
    const res = await onUpdate({ islandIdleMode: mode });
    if (!res.ok && res.error) {
      setFeedback({ type: "error", text: res.error });
    }
  };

  const handleSttModeChange = async (mode: SttProviderMode) => {
    sound.playPop(520);
    await onUpdate({ sttProviderMode: mode });
    void refreshSttConfig();
  };

  const handleHotkeySelect = async (accelerator: string) => {
    sound.playPop(540);
    setRecordingKey(false);
    setFeedback(null);
    const res = await onUpdate({ masterHotkey: accelerator });
    if (res.ok) {
      setFeedback({ type: "ok", text: `Master hotkey updated to ${formatHotkeyLabel(accelerator)}.` });
    } else {
      setFeedback({ type: "error", text: res.error || "Could not update hotkey." });
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recordingKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      setRecordingKey(false);
      return;
    }
    const accel = keyEventToAccelerator(event);
    if (accel) {
      void handleHotkeySelect(accel);
    }
  };

  return (
    <div className="space-y-5">
      {/* 1. Dynamic Island Idle Visibility */}
      <section className="rounded-3xl border-2 border-cream-border bg-white p-5 shadow-tactile-card">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-blueberry-light text-blueberry-dark">
            <Layers size={20} />
          </span>
          <div>
            <h3 className="text-base font-black text-ink">Dynamic Island Idle Visibility</h3>
            <p className="text-xs font-semibold text-ink-muted">
              Choose how the idle &ldquo;Flowy&rdquo; notch behaves when you aren&apos;t running a voice command.
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => void handleModeChange("always-on-top")}
            className={[
              "flex items-start gap-3 rounded-2xl border-2 p-4 text-left transition-all",
              settings.islandIdleMode === "always-on-top"
                ? "border-blueberry-dark bg-blueberry-light/70"
                : "border-cream-border bg-cream hover:border-blueberry-dark/40",
            ].join(" ")}
          >
            <Monitor size={18} className="mt-0.5 shrink-0 text-blueberry-dark" />
            <div className="flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-black text-ink">Always on top</span>
                {settings.islandIdleMode === "always-on-top" && (
                  <Check size={16} className="text-blueberry-dark" />
                )}
              </div>
              <p className="mt-1 text-xs font-semibold text-ink-muted">
                Stays visible at the top edge above all apps.
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => void handleModeChange("desktop-only")}
            className={[
              "flex items-start gap-3 rounded-2xl border-2 p-4 text-left transition-all",
              settings.islandIdleMode === "desktop-only"
                ? "border-blueberry-dark bg-blueberry-light/70"
                : "border-cream-border bg-cream hover:border-blueberry-dark/40",
            ].join(" ")}
          >
            <Layers size={18} className="mt-0.5 shrink-0 text-blueberry-dark" />
            <div className="flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-black text-ink">Desktop only (non-intrusive)</span>
                {settings.islandIdleMode === "desktop-only" && (
                  <Check size={16} className="text-blueberry-dark" />
                )}
              </div>
              <p className="mt-1 text-xs font-semibold text-ink-muted">
                Sits behind other app windows when idle so it won&apos;t block browser tabs. Pops on top when active.
              </p>
            </div>
          </button>
        </div>
      </section>

      {/* 2. Master Global Hotkey */}
      <section className="rounded-3xl border-2 border-cream-border bg-white p-5 shadow-tactile-card">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-grape-light text-purple-800">
            <Keyboard size={20} />
          </span>
          <div>
            <h3 className="text-base font-black text-ink">Master Voice Hotkey</h3>
            <p className="text-xs font-semibold text-ink-muted">
              Global shortcut to start, stop, or cancel Flowy from anywhere on Windows.
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {HOTKEY_PRESETS.map((preset) => {
            const active = settings.masterHotkey === preset.value;
            return (
              <button
                key={preset.value}
                type="button"
                onClick={() => void handleHotkeySelect(preset.value)}
                className={[
                  "rounded-2xl border-2 px-3.5 py-2 text-xs font-extrabold transition-all",
                  active
                    ? "border-grape bg-grape text-white shadow-sm"
                    : "border-cream-border bg-cream text-ink hover:border-grape/50",
                ].join(" ")}
              >
                {preset.label}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setRecordingKey((prev) => !prev)}
            onKeyDown={handleKeyDown}
            onBlur={() => setRecordingKey(false)}
            className={[
              "rounded-2xl border-2 px-3.5 py-2 text-xs font-extrabold transition-all",
              recordingKey
                ? "border-strawberry bg-strawberry text-white animate-pulse"
                : "border-dashed border-ink-muted/50 bg-white text-ink hover:border-grape",
            ].join(" ")}
          >
            {recordingKey
              ? "Press shortcut (e.g. Ctrl+Shift+F)..."
              : `Custom (${formatHotkeyLabel(settings.masterHotkey)})`}
          </button>
        </div>

        {feedback && (
          <p
            className={[
              "mt-3 text-xs font-bold",
              feedback.type === "error" ? "text-strawberry" : "text-mint-dark",
            ].join(" ")}
          >
            {feedback.text}
          </p>
        )}
      </section>

      {/* 3. Microphone & Live Test */}
      <section className="rounded-3xl border-2 border-cream-border bg-white p-5 shadow-tactile-card">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-strawberry-light text-strawberry-dark">
            <Mic size={20} />
          </span>
          <div className="flex-1">
            <h3 className="text-base font-black text-ink">Microphone Input</h3>
            <p className="text-xs font-semibold text-ink-muted">
              Choose which microphone Flowy listens to and test your live audio level.
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex flex-1 items-center gap-2 min-w-0">
            <select
              aria-label="Microphone device"
              value={selectedMicId}
              onChange={(e) => void handleMicChange(e.target.value)}
              className="flex-1 min-w-0 rounded-2xl border-2 border-cream-border bg-cream px-3.5 py-2.5 text-xs font-extrabold text-ink outline-none transition focus:border-strawberry-dark"
            >
              <option value="">System Default Microphone</option>
              {micDevices.map((device, index) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label || `Microphone ${index + 1}`}
                </option>
              ))}
              {selectedMicId && !micDevices.some((d) => d.deviceId === selectedMicId) && (
                <option value={selectedMicId}>Saved Microphone (disconnected)</option>
              )}
            </select>

            <button
              type="button"
              onClick={() => {
                sound.playPop(500);
                void refreshMicDevices();
              }}
              title="Refresh microphone list"
              aria-label="Refresh microphone list"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border-2 border-cream-border bg-cream text-ink-muted transition hover:border-strawberry-dark/50 hover:text-ink"
            >
              <RefreshCw size={14} />
            </button>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                sound.playPop(540);
                if (testingMic) stopMicTest();
                else void beginMicTest(selectedMicId);
              }}
              className={[
                "inline-flex items-center gap-2 rounded-2xl border-2 px-3.5 py-2 text-xs font-black transition-all active:translate-y-0.5",
                testingMic
                  ? "border-strawberry-dark bg-strawberry text-white shadow-sm"
                  : "border-cream-border bg-cream text-ink hover:border-strawberry-dark/50 hover:bg-strawberry-light/50",
              ].join(" ")}
            >
              {testingMic ? <Square size={12} fill="currentColor" /> : <Mic size={14} />}
              <span>{testingMic ? "Stop test" : "Test mic"}</span>
            </button>

            <div
              className="flex h-9 items-center gap-1 rounded-2xl border-2 border-cream-border bg-cream px-3"
              aria-label="Microphone live level"
            >
              {micLevels.map((level, index) => {
                const barHeight = Math.round(4 + Math.max(0, Math.min(1, level)) * 18);
                return (
                  <span
                    key={index}
                    className={[
                      "w-1 rounded-full transition-[height,background-color] duration-75 ease-out",
                      testingMic && level > 0.05 ? "bg-strawberry" : "bg-ink-muted/30",
                    ].join(" ")}
                    style={{ height: barHeight }}
                  />
                );
              })}
            </div>
          </div>
        </div>

        {testingMic && !micError && (
          <p className="mt-2.5 text-xs font-bold text-mint-dark">
            Listening locally - speak to check your microphone bars.
          </p>
        )}
        {micError && (
          <p className="mt-2.5 text-xs font-bold text-strawberry">{micError}</p>
        )}
      </section>

      {/* 4. Speech-to-Text Engine */}
      {window.electronAPI && (
        <section className="rounded-3xl border-2 border-cream-border bg-white p-5 shadow-tactile-card">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-blueberry-light text-blueberry-dark">
                <Cpu size={20} />
              </span>
              <div>
                <h3 className="text-base font-black text-ink">Speech-to-Text Engine</h3>
                <p className="text-xs font-semibold text-ink-muted">
                  Choose between cloud streaming, fully offline local Zipformer2 (Sherpa-ONNX), or automatic fallback.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                sound.playPop(500);
                void refreshSttConfig();
              }}
              title="Refresh STT status"
              aria-label="Refresh STT status"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl border-2 border-cream-border bg-cream text-ink-muted transition hover:border-blueberry-dark/50 hover:text-ink"
            >
              <RefreshCw size={14} />
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => void handleSttModeChange("auto")}
              className={[
                "flex items-start gap-2.5 rounded-2xl border-2 p-3.5 text-left transition-all",
                selectedSttMode === "auto"
                  ? "border-blueberry-dark bg-blueberry-light/70"
                  : "border-cream-border bg-cream hover:border-blueberry-dark/40",
              ].join(" ")}
            >
              <Sparkles size={17} className="mt-0.5 shrink-0 text-blueberry-dark" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-black text-ink">Auto (Fallback)</span>
                  {selectedSttMode === "auto" && <Check size={15} className="text-blueberry-dark shrink-0" />}
                </div>
                <p className="mt-1 text-[11px] font-semibold text-ink-muted">
                  Uses Deepgram online, automatically switches to local Zipformer2 if offline.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => void handleSttModeChange("sherpa-local")}
              className={[
                "flex items-start gap-2.5 rounded-2xl border-2 p-3.5 text-left transition-all",
                selectedSttMode === "sherpa-local"
                  ? "border-mint-dark bg-mint-light/70"
                  : "border-cream-border bg-cream hover:border-mint-dark/40",
              ].join(" ")}
            >
              <Cpu size={17} className="mt-0.5 shrink-0 text-mint-dark" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-black text-ink">Local Zipformer2</span>
                  {selectedSttMode === "sherpa-local" && <Check size={15} className="text-mint-dark shrink-0" />}
                </div>
                <p className="mt-1 text-[11px] font-semibold text-ink-muted">
                  100% offline streaming on CPU via Sherpa-ONNX (INT8). No API key needed.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => void handleSttModeChange("deepgram")}
              className={[
                "flex items-start gap-2.5 rounded-2xl border-2 p-3.5 text-left transition-all",
                selectedSttMode === "deepgram"
                  ? "border-grape bg-grape-light/70"
                  : "border-cream-border bg-cream hover:border-grape/40",
              ].join(" ")}
            >
              <Cloud size={17} className="mt-0.5 shrink-0 text-purple-800" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-black text-ink">Deepgram Cloud</span>
                  {selectedSttMode === "deepgram" && <Check size={15} className="text-purple-800 shrink-0" />}
                </div>
                <p className="mt-1 text-[11px] font-semibold text-ink-muted">
                  Cloud Nova-3 streaming with keyterm boosting. Requires internet &amp; API key.
                </p>
              </div>
            </button>
          </div>

          {sttConfig && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] font-bold">
              <span
                className={[
                  "rounded-full border px-2.5 py-0.5",
                  sttConfig.localModelConfigured
                    ? "border-mint-dark/30 bg-mint-light text-mint-dark"
                    : "border-cream-border bg-cream text-ink-muted",
                ].join(" ")}
              >
                Local Zipformer2: {sttConfig.localModelConfigured ? "Ready" : "Not downloaded"}
              </span>
              <span
                className={[
                  "rounded-full border px-2.5 py-0.5",
                  sttConfig.deepgramConfigured
                    ? "border-blueberry-dark/30 bg-blueberry-light text-blueberry-dark"
                    : "border-cream-border bg-cream text-ink-muted",
                ].join(" ")}
              >
                Deepgram API: {sttConfig.deepgramConfigured ? "Configured" : "No API key"}
              </span>
            </div>
          )}
        </section>
      )}

      {/* 5. Launch at Windows Startup */}
      <section className="rounded-3xl border-2 border-cream-border bg-white p-5 shadow-tactile-card">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
              <Power size={19} />
            </span>
            <div>
              <h3 className="text-base font-black text-ink">Launch at Windows Startup</h3>
              <p className="text-xs font-semibold text-ink-muted">
                Start Flowy quietly in the system tray when you sign in to Windows.
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={settings.launchAtStartup !== false}
            aria-label="Launch at Windows Startup"
            onClick={() => {
              sound.playPop(540);
              const nextValue = settings.launchAtStartup === false;
              void onUpdate({ launchAtStartup: nextValue });
            }}
            className={[
              "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 transition-colors",
              settings.launchAtStartup !== false
                ? "border-mint-dark bg-mint"
                : "border-cream-border bg-cream",
            ].join(" ")}
          >
            <span
              className={[
                "inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform",
                settings.launchAtStartup !== false ? "translate-x-5" : "translate-x-0.5",
              ].join(" ")}
            />
          </button>
        </div>
      </section>

      {/* 5. App Version & Updates */}
      {window.electronAPI && (
        <section className="rounded-3xl border-2 border-cream-border bg-white p-5 shadow-tactile-card">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-mint-light text-mint-dark">
                <RefreshCw size={19} />
              </span>
              <div>
                <h3 className="text-base font-black text-ink">
                  Flowy Desktop <span className="text-ink-muted font-bold">v{updater?.currentVersion || "1.0.0"}</span>
                </h3>
                <p className="text-xs font-semibold text-ink-muted">
                  {updater?.message || "Check GitHub Releases for new updates or download manually."}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {updater?.state === "available" ? (
                <button
                  type="button"
                  onClick={() => void window.electronAPI?.downloadUpdate()}
                  className="inline-flex items-center gap-1.5 rounded-2xl bg-mint px-3.5 py-2 text-xs font-black text-white shadow-sm hover:brightness-105"
                >
                  <Download size={14} />
                  <span>Download v{updater.latestVersion}</span>
                </button>
              ) : updater?.state === "downloading" ? (
                <span className="inline-flex items-center gap-1.5 rounded-2xl border-2 border-cream-border bg-cream px-3.5 py-2 text-xs font-bold text-blueberry-dark">
                  <Loader2 size={14} className="animate-spin" />
                  <span>Downloading {updater.downloadPercent ?? 0}%</span>
                </span>
              ) : updater?.state === "downloaded" ? (
                <button
                  type="button"
                  onClick={() => window.electronAPI?.installUpdate()}
                  className="inline-flex items-center gap-1.5 rounded-2xl bg-strawberry px-3.5 py-2 text-xs font-black text-white shadow-sm hover:brightness-105"
                >
                  <span>Restart &amp; Update</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void window.electronAPI?.checkForUpdates()}
                  disabled={updater?.state === "checking"}
                  className="inline-flex items-center gap-1.5 rounded-2xl border-2 border-cream-border bg-cream px-3.5 py-2 text-xs font-extrabold text-ink hover:bg-mint-light disabled:opacity-60"
                >
                  <RefreshCw size={13} className={updater?.state === "checking" ? "animate-spin" : ""} />
                  <span>{updater?.state === "checking" ? "Checking..." : "Check for updates"}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => window.electronAPI?.openReleasesPage()}
                className="inline-flex items-center gap-1.5 rounded-2xl border-2 border-cream-border bg-white px-3 py-2 text-xs font-extrabold text-ink-muted hover:text-ink"
              >
                <ExternalLink size={13} />
                <span>Manual download</span>
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
