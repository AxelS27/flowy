import { useCallback, useEffect, useRef, useState } from "react";
import type {
  SttElectronAPI,
  SttErrorCode,
  SttStreamUpdate,
  SttTrigger,
} from "../../types/stt";
import { STT_LIMITS } from "../../types/stt";
import { MIC_DISCONNECTED_MESSAGE, StreamingAudioCapture } from "./StreamingAudioCapture";

/** Mic audio queued while the session id is unknown: 5 s of 16 kHz PCM16 mono. */
const MAX_QUEUED_AUDIO_BYTES = 160_000;

export type SttStreamStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "paused"
  | "stopping"
  | "error";

export interface UseStreamingSpeechOptions {
  onAutoStopped?: (text: string) => void;
  onAudioLevels?: (levels: number[]) => void;
  deviceId?: string;
}

export interface UseStreamingSpeechResult {
  status: SttStreamStatus;
  finalText: string;
  interimText: string;
  latencyMs: number | null;
  elapsedMs: number;
  error: string | null;
  errorCode: SttErrorCode | null;
  start: (trigger: SttTrigger, routineNames: string[]) => Promise<void>;
  /**
   * Resolves the final text. Resolves null when there was no session, it was cancelled, or the stop
   * failed; on failure status becomes "error" and the kept text stays in `finalText`, so nothing is
   * routed unless the user picks "Use this text".
   */
  stop: () => Promise<string | null>;
  cancel: () => void;
}

function getSttApi(): Partial<SttElectronAPI> | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { electronAPI?: Partial<SttElectronAPI> }).electronAPI;
}

export function useStreamingSpeech(
  opts: UseStreamingSpeechOptions = {},
): UseStreamingSpeechResult {
  const [status, setStatus] = useState<SttStreamStatus>("idle");
  const [finalText, setFinalText] = useState("");
  const [interimText, setInterimText] = useState("");
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<SttErrorCode | null>(null);

  const captureRef = useRef<StreamingAudioCapture | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const startPendingRef = useRef(false);
  const bufferedRef = useRef<SttStreamUpdate[]>([]);
  const stopRequestedRef = useRef(false);
  const finalTextRef = useRef("");
  const interimTextRef = useRef("");
  const startTokenRef = useRef(0);
  const startPromiseRef = useRef<Promise<void> | null>(null);
  const stopRef = useRef<{ sessionId: string; promise: Promise<string | null> } | null>(null);
  const onAutoStoppedRef = useRef(opts.onAutoStopped);
  onAutoStoppedRef.current = opts.onAutoStopped;
  const onAudioLevelsRef = useRef(opts.onAudioLevels);
  onAudioLevelsRef.current = opts.onAudioLevels;
  const deviceIdRef = useRef(opts.deviceId);
  deviceIdRef.current = opts.deviceId;

  const applyUpdate = useCallback((u: SttStreamUpdate) => {
    finalTextRef.current = u.finalText;
    interimTextRef.current = u.interimText;
    setFinalText(u.finalText);
    setInterimText(u.interimText);
    setLatencyMs(u.latencyMs);
    setElapsedMs(u.elapsedMs);

    if (u.state === "stopped") {
      sessionIdRef.current = null;
      captureRef.current?.stop();
      setStatus("idle");
      if (u.endReason === "cap" && !stopRequestedRef.current) {
        onAutoStoppedRef.current?.(u.finalText);
      }
    } else if (u.state === "error") {
      sessionIdRef.current = null;
      captureRef.current?.stop();
      setError(u.error ?? "Terjadi kesalahan pada input suara.");
      setErrorCode(u.code ?? null);
      setStatus("error");
    } else {
      setStatus(u.state);
    }
  }, []);

  useEffect(() => {
    const api = getSttApi();
    if (!api?.onSpeechStreamUpdate) return;
    return api.onSpeechStreamUpdate((u) => {
      if (sessionIdRef.current === null) {
        // start() is in flight: the sessionId is not known yet. Hold on to it.
        if (startPendingRef.current) bufferedRef.current.push(u);
        return;
      }
      if (u.sessionId !== sessionIdRef.current) return;
      applyUpdate(u);
    });
  }, [applyUpdate]);

  const cancel = useCallback(() => {
    startTokenRef.current++;
    const sessionId = sessionIdRef.current;
    sessionIdRef.current = null;
    startPendingRef.current = false;
    bufferedRef.current = [];
    stopRequestedRef.current = false;
    stopRef.current = null;
    captureRef.current?.stop();
    if (sessionId) getSttApi()?.cancelSpeechStream?.(sessionId);
    finalTextRef.current = "";
    interimTextRef.current = "";
    setFinalText("");
    setInterimText("");
    setLatencyMs(null);
    setElapsedMs(0);
    setError(null);
    setErrorCode(null);
    setStatus("idle");
  }, []);

  const startImpl = useCallback(
    async (trigger: SttTrigger, routineNames: string[]) => {
      if (startPendingRef.current || sessionIdRef.current) return;
      const api = getSttApi();
      if (!api?.startSpeechStream || !api.sendSpeechAudio) {
        setError("Input suara memerlukan aplikasi desktop Electron.");
        setErrorCode(null);
        setStatus("error");
        return;
      }

      const token = ++startTokenRef.current;
      finalTextRef.current = "";
      interimTextRef.current = "";
      stopRequestedRef.current = false;
      bufferedRef.current = [];
      setFinalText("");
      setInterimText("");
      setLatencyMs(null);
      setElapsedMs(0);
      setError(null);
      setErrorCode(null);
      setStatus("connecting");
      startPendingRef.current = true;

      // Start the mic now, alongside the connect, so speech right after the hotkey is kept.
      // Frames are queued here until the sessionId is known, then flushed in order.
      // One capture instance per session, so a late stop() of an old session can't touch a new one.
      const capture = new StreamingAudioCapture();
      captureRef.current = capture;
      const queued: ArrayBuffer[] = [];
      let queuedBytes = 0;
      let liveSessionId: string | null = null;
      let micLost = false;

      const failWithMicError = (sessionId: string, message: string) => {
        sessionIdRef.current = null;
        capture.stop();
        api.cancelSpeechStream?.(sessionId);
        // Keep what was heard (trailing partial included) for "Use this text".
        const kept = `${finalTextRef.current} ${interimTextRef.current}`
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, STT_LIMITS.MAX_TRANSCRIPT_CHARS);
        finalTextRef.current = kept;
        interimTextRef.current = "";
        setFinalText(kept);
        setInterimText("");
        setError(message);
        setErrorCode(null);
        setStatus("error");
      };

      const onFrame = (frame: ArrayBuffer) => {
        if (liveSessionId !== null) {
          if (sessionIdRef.current === liveSessionId) api.sendSpeechAudio?.(liveSessionId, frame);
          return;
        }
        queued.push(frame);
        queuedBytes += frame.byteLength;
        while (queuedBytes > MAX_QUEUED_AUDIO_BYTES && queued.length > 0) {
          queuedBytes -= queued.shift()!.byteLength;
        }
      };

      const onMicLost = () => {
        // A stop in progress already has the audio it needs; a stale session is not ours.
        if (token !== startTokenRef.current || stopRequestedRef.current) return;
        micLost = true;
        if (liveSessionId !== null && sessionIdRef.current === liveSessionId) {
          failWithMicError(liveSessionId, MIC_DISCONNECTED_MESSAGE);
        }
        // Otherwise the start is still pending and checks micLost once the sessionId is known.
      };

      // Never rejects: resolves the start error, or null once capture runs.
      const captureStarted: Promise<unknown> = capture
        .start(
          onFrame,
          onMicLost,
          (levels) => {
            if (token === startTokenRef.current && !stopRequestedRef.current) {
              onAudioLevelsRef.current?.(levels);
            }
          },
          deviceIdRef.current || undefined,
        )
        .then(
          () => null,
          (err: unknown) => err ?? new Error("Gagal memulai mikrofon."),
        );

      let sessionId: string;
      try {
        const res = await api.startSpeechStream({ trigger, routineNames });
        if (token !== startTokenRef.current) {
          capture.stop();
          if (res.ok) api.cancelSpeechStream?.(res.sessionId);
          return;
        }
        if (!res.ok) {
          capture.stop();
          startPendingRef.current = false;
          bufferedRef.current = [];
          setError(res.error);
          setErrorCode(res.code);
          setStatus("error");
          return;
        }
        sessionId = res.sessionId;
      } catch (err) {
        capture.stop();
        if (token !== startTokenRef.current) return;
        startPendingRef.current = false;
        bufferedRef.current = [];
        setError(err instanceof Error ? err.message : "Gagal memulai input suara.");
        setErrorCode(null);
        setStatus("error");
        return;
      }

      sessionIdRef.current = sessionId;
      startPendingRef.current = false;
      const buffered = bufferedRef.current;
      bufferedRef.current = [];
      for (const u of buffered) {
        if (u.sessionId === sessionId) applyUpdate(u);
      }

      // The replayed updates may already have ended the session (error/stopped).
      if (sessionIdRef.current !== sessionId) {
        capture.stop();
        return;
      }

      if (micLost) {
        failWithMicError(sessionId, MIC_DISCONNECTED_MESSAGE);
        return;
      }

      for (const frame of queued) api.sendSpeechAudio(sessionId, frame);
      queued.length = 0;
      queuedBytes = 0;
      liveSessionId = sessionId;

      const captureError = await captureStarted;
      // Cancelled, replaced, or already ended (error/mic lost) meanwhile: leave it be.
      if (token !== startTokenRef.current || sessionIdRef.current !== sessionId) return;
      if (captureError) {
        failWithMicError(
          sessionId,
          captureError instanceof Error ? captureError.message : "Gagal memulai mikrofon.",
        );
      }
    },
    [applyUpdate],
  );

  const start = useCallback(
    (trigger: SttTrigger, routineNames: string[]): Promise<void> => {
      const promise = startImpl(trigger, routineNames).finally(() => {
        if (startPromiseRef.current === promise) startPromiseRef.current = null;
      });
      startPromiseRef.current = promise;
      return promise;
    },
    [startImpl],
  );

  const stop = useCallback(async (): Promise<string | null> => {
    // Stop while still connecting: let start settle, then stop the resulting session.
    const pendingStart = startPromiseRef.current;
    if (pendingStart) await pendingStart;

    if (stopRef.current) return stopRef.current.promise;

    const sessionId = sessionIdRef.current;
    const api = getSttApi();
    if (!sessionId || !api?.stopSpeechStream) return null;

    const token = startTokenRef.current;
    const capture = captureRef.current;
    stopRequestedRef.current = true;
    setStatus("stopping");

    const promise = (async (): Promise<string | null> => {
      try {
        const res = await api.stopSpeechStream!(sessionId);
        // Cancelled or replaced while stopping: do not touch the newer session.
        if (token !== startTokenRef.current) return null;
        // Capture is stopped only now so trailing audio reaches the session first.
        capture?.stop();
        if (!res.ok) {
          setError(res.error);
          setErrorCode(res.code);
          setStatus("error");
          return null;
        }
        return res.text;
      } catch (err) {
        if (token !== startTokenRef.current) return null;
        capture?.stop();
        setError(err instanceof Error ? err.message : "Gagal menghentikan input suara.");
        setErrorCode(null);
        setStatus("error");
        return null;
      } finally {
        if (stopRef.current?.sessionId === sessionId) stopRef.current = null;
      }
    })();
    stopRef.current = { sessionId, promise };
    return promise;
  }, []);

  useEffect(() => cancel, [cancel]);

  return {
    status,
    finalText,
    interimText,
    latencyMs,
    elapsedMs,
    error,
    errorCode,
    start,
    stop,
    cancel,
  };
}
