import path from "path";
import { app, ipcMain, IpcMainInvokeEvent, WebContents } from "electron";
import { SttStreamManager, SttStreamStartResponse, SttStreamStopResponse } from "../backend/stt/sttStreamManager";
import { SttSessionLogger } from "../backend/stt/sessionLogger";
import { DeepgramStreamingProvider } from "../backend/stt/providers/deepgramStreaming";
import { SherpaOnnxStreamingProvider } from "../backend/stt/providers/sherpaOnnxStreaming";
import { FallbackSttProvider } from "../backend/stt/providers/fallbackProvider";
import type { SttTrigger } from "../backend/stt/streamTypes";
import { loadSettings } from "../settings";

export interface RegisterSttIpcOptions {
  isTrustedSender?: (sender: WebContents) => boolean;
}

const VALID_TRIGGERS: readonly SttTrigger[] = ["hotkey", "island", "landing-button"];
const MAX_ROUTINE_NAMES = 200;

const observedRenderers = new Set<number>();

function attachRendererLifecycleCleanup(sender: WebContents, onRendererGone: (rendererId: number) => void): void {
  const rendererId = sender.id;
  if (observedRenderers.has(rendererId)) return;
  observedRenderers.add(rendererId);

  sender.once("destroyed", () => {
    onRendererGone(rendererId);
    observedRenderers.delete(rendererId);
  });

  sender.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    // In-place navigation (hash change, pushState) keeps the page alive: keep the session.
    if (isMainFrame && !isInPlace) {
      onRendererGone(rendererId);
    }
  });
}

function isEventAuthorized(
  event: IpcMainInvokeEvent,
  isTrustedSender?: (sender: WebContents) => boolean,
): boolean {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    return false;
  }
  if (isTrustedSender && !isTrustedSender(event.sender)) {
    return false;
  }
  return true;
}

export function registerSttIpc(options: RegisterSttIpcOptions = {}): void {
  const deepgramProvider = new DeepgramStreamingProvider();
  const localProvider = new SherpaOnnxStreamingProvider({
    searchDirs: [
      path.join(app.getPath("userData"), "models"),
      path.join(process.resourcesPath, "models"),
    ],
  });
  const provider = new FallbackSttProvider({
    primary: deepgramProvider,
    fallback: localProvider,
    getMode: () => loadSettings().sttProviderMode,
    onFallback: (reason) => {
      console.warn(`[Flowy STT] Falling back to local Sherpa-ONNX Zipformer2 (${reason})`);
    },
  });

  const streams = new SttStreamManager({
    provider,
    logger: new SttSessionLogger(path.join(app.getPath("userData"), "stt-sessions.jsonl"), {
      includeTranscript: process.env.FLOWY_STT_LOG_TRANSCRIPTS === "1",
    }),
  });
  const { isTrustedSender } = options;
  const cancelStream = (rendererId: number) => streams.cancel(rendererId);

  ipcMain.removeHandler("stt:configuration");
  ipcMain.removeHandler("stt:stream:start");
  ipcMain.removeHandler("stt:stream:stop");
  ipcMain.removeAllListeners("stt:stream:audio");
  ipcMain.removeAllListeners("stt:stream:cancel");

  ipcMain.handle("stt:configuration", (event) => {
    if (!isEventAuthorized(event, isTrustedSender)) {
      return {
        configured: false,
        provider: "none",
        maxSessionMs: 0,
      };
    }
    const base = streams.getConfiguration();
    const localModel = localProvider.getModelFiles();
    return {
      ...base,
      mode: provider.getModeValue(),
      deepgramConfigured: deepgramProvider.isConfigured(),
      localModelConfigured: localProvider.isConfigured(),
      localModelDir: localModel?.dir,
    };
  });

  ipcMain.handle(
    "stt:stream:start",
    (event, request: unknown): SttStreamStartResponse => {
      if (!isEventAuthorized(event, isTrustedSender)) {
        return {
          ok: false,
          code: "INVALID_REQUEST",
          error: "Jendela ini tidak diizinkan mengakses layanan STT.",
        };
      }
      const req = request as { trigger?: unknown; routineNames?: unknown } | null | undefined;
      const trigger = req?.trigger;
      if (typeof trigger !== "string" || !VALID_TRIGGERS.includes(trigger as SttTrigger)) {
        return { ok: false, code: "INVALID_REQUEST", error: "Pemicu speech-to-text tidak valid." };
      }
      const routineNames = Array.isArray(req?.routineNames)
        ? (req.routineNames as unknown[])
            .filter((n): n is string => typeof n === "string")
            .slice(0, MAX_ROUTINE_NAMES)
        : [];

      const sender = event.sender;
      attachRendererLifecycleCleanup(sender, cancelStream);
      // The first "connecting" update is emitted synchronously inside start(),
      // i.e. before the sessionId reaches the renderer; updates are forwarded as they come.
      return streams.start(sender.id, { trigger: trigger as SttTrigger, routineNames }, (u) => {
        if (!sender.isDestroyed()) sender.send("stt:stream:update", u);
      });
    },
  );

  ipcMain.on("stt:stream:audio", (event, sessionId: unknown, frame: unknown) => {
    if (!isEventAuthorized(event, isTrustedSender)) return;
    if (typeof sessionId !== "string") return;
    // Structured clone delivers ArrayBuffer/Uint8Array; the manager validates size and alignment.
    streams.pushAudio(event.sender.id, sessionId, frame);
  });

  ipcMain.handle(
    "stt:stream:stop",
    (event, sessionId: unknown): Promise<SttStreamStopResponse> | SttStreamStopResponse => {
      const id = typeof sessionId === "string" ? sessionId : "";
      if (!isEventAuthorized(event, isTrustedSender)) {
        return {
          ok: false,
          sessionId: id,
          code: "INVALID_REQUEST",
          error: "Jendela ini tidak diizinkan mengakses layanan STT.",
        };
      }
      return streams.stop(event.sender.id, id);
    },
  );

  ipcMain.on("stt:stream:cancel", (event, sessionId: unknown) => {
    if (!isEventAuthorized(event, isTrustedSender)) return;
    if (typeof sessionId !== "string") return;
    streams.cancel(event.sender.id, sessionId);
  });

  app.once("before-quit", () => {
    streams.cancelAll();
    localProvider.dispose();
  });
}