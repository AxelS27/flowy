import { useCallback, useEffect, useRef, useState } from "react";
import type {
  SttElectronAPI,
  SttErrorCode,
  SttStreamUpdate,
  SttTrigger,
} from "../../types/stt";
import { StreamingAudioCapture } from "./StreamingAudioCapture";

export type SttStreamStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "paused"
  | "stopping"
  | "error";

export interface UseStreamingSpeechOptions {
  onAutoStopped?: (text: string) => void;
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
  const startTokenRef = useRef(0);
  const onAutoStoppedRef = useRef(opts.onAutoStopped);
  onAutoStoppedRef.current = opts.onAutoStopped;

  const applyUpdate = useCallback((u: SttStreamUpdate) => {
    finalTextRef.current = u.finalText;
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
    captureRef.current?.stop();
    if (sessionId) getSttApi()?.cancelSpeechStream?.(sessionId);
    finalTextRef.current = "";
    setFinalText("");
    setInterimText("");
    setLatencyMs(null);
    setElapsedMs(0);
    setError(null);
    setErrorCode(null);
    setStatus("idle");
  }, []);

  const start = useCallback(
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

      let sessionId: string;
      try {
        const res = await api.startSpeechStream({ trigger, routineNames });
        if (token !== startTokenRef.current) {
          if (res.ok) api.cancelSpeechStream?.(res.sessionId);
          return;
        }
        if (!res.ok) {
          startPendingRef.current = false;
          bufferedRef.current = [];
          setError(res.error);
          setErrorCode(res.code);
          setStatus("error");
          return;
        }
        sessionId = res.sessionId;
      } catch (err) {
        if (token !== startTokenRef.current) return;
        startPendingRef.current = false;
        bufferedRef.current = [];
        setError(err instanceof Error ? err.message : "Gagal memulai input suara.");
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

      const capture = (captureRef.current ??= new StreamingAudioCapture());
      try {
        await capture.start((frame) => {
          if (sessionIdRef.current === sessionId) api.sendSpeechAudio?.(sessionId, frame);
        });
      } catch (err) {
        if (token !== startTokenRef.current) return;
        sessionIdRef.current = null;
        api.cancelSpeechStream?.(sessionId);
        setError(err instanceof Error ? err.message : "Gagal memulai mikrofon.");
        setErrorCode(null);
        setStatus("error");
      }
    },
    [applyUpdate],
  );

  const stop = useCallback(async (): Promise<string | null> => {
    const sessionId = sessionIdRef.current;
    const api = getSttApi();
    if (!sessionId || !api?.stopSpeechStream) return null;

    stopRequestedRef.current = true;
    setStatus("stopping");
    try {
      const res = await api.stopSpeechStream(sessionId);
      // Capture is stopped only now so trailing audio reaches the session first.
      captureRef.current?.stop();
      if (!res.ok) {
        if (sessionIdRef.current === sessionId) {
          setError(res.error);
          setErrorCode(res.code);
          setStatus("error");
        }
        return finalTextRef.current;
      }
      return res.text;
    } catch (err) {
      captureRef.current?.stop();
      setError(err instanceof Error ? err.message : "Gagal menghentikan input suara.");
      setStatus("error");
      return finalTextRef.current;
    }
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
