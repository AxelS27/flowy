import { randomUUID } from "crypto";
import { buildKeyterms } from "./keyterms";
import {
  StreamingConnectError,
  type StreamingConnection,
  type StreamingSttProvider,
} from "./providers/deepgramStreaming";
import type { SttSessionLogger } from "./sessionLogger";
import type {
  StreamingProviderEvent,
  SttEndReason,
  SttStreamState,
  SttStreamUpdate,
  SttTrigger,
} from "./streamTypes";
import { TranscriptTracker } from "./transcriptTracker";
import { STT_LIMITS, type SttConfiguration, type SttErrorCode } from "./types";

const SAMPLE_RATE = 16_000;
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000; // PCM16 mono: 32 bytes per ms
const DEFAULT_LANGUAGE = "id";

export type SttStreamLimits = { [K in keyof typeof STT_LIMITS]: number };

export interface SttStreamStartRequest {
  trigger: SttTrigger;
  routineNames: string[];
}

export type SttStreamStartResponse =
  | { ok: true; sessionId: string }
  | { ok: false; code: SttErrorCode; error: string };

export type SttStreamStopResponse =
  | { ok: true; sessionId: string; text: string }
  | { ok: false; sessionId: string; code: SttErrorCode; error: string };

type Phase = "connecting" | "open" | "stopping" | "ended";

interface Session {
  id: string;
  trigger: SttTrigger;
  startedAtMs: number;
  keytermCount: number;
  onUpdate: (u: SttStreamUpdate) => void;
  phase: Phase;
  connection: StreamingConnection | null;
  pending: Buffer[];
  pendingBytes: number;
  totalBytes: number;
  tracker: TranscriptTracker | null;
  failure: { code: SttErrorCode; error: string } | null;
  stopResult: Promise<SttStreamStopResponse> | null;
}

/** Accepts only non-empty, even-length (whole PCM16 samples) frames up to maxBytes; copies them. */
function toFrame(frame: unknown, maxBytes: number): Buffer | null {
  let bytes: Uint8Array;
  if (frame instanceof Uint8Array) bytes = frame;
  else if (frame instanceof ArrayBuffer) bytes = new Uint8Array(frame);
  else return null;
  const n = bytes.byteLength;
  if (n === 0 || n % 2 !== 0 || n > maxBytes) return null;
  return Buffer.from(bytes);
}

export class SttStreamManager {
  private readonly provider: StreamingSttProvider;
  private readonly logger?: SttSessionLogger;
  private readonly now: () => number;
  private readonly limits: SttStreamLimits;
  private readonly language: string;
  private readonly sessions = new Map<number, Session>();

  constructor(deps: {
    provider: StreamingSttProvider;
    logger?: SttSessionLogger;
    now?: () => number;
    limits?: Partial<SttStreamLimits>;
    language?: string;
  }) {
    this.provider = deps.provider;
    this.logger = deps.logger;
    this.now = deps.now ?? Date.now;
    this.limits = { ...STT_LIMITS, ...deps.limits };
    this.language = deps.language ?? DEFAULT_LANGUAGE;
  }

  getConfiguration(): SttConfiguration {
    return {
      configured: this.provider.isConfigured(),
      provider: this.provider.name,
      maxSessionMs: this.limits.MAX_SESSION_MS,
      maxDurationMs: this.limits.MAX_SESSION_MS,
      maxAudioBytes: STT_LIMITS.MAX_AUDIO_BYTES,
    };
  }

  start(
    ownerId: number,
    req: SttStreamStartRequest,
    onUpdate: (u: SttStreamUpdate) => void,
  ): SttStreamStartResponse {
    if (!this.provider.isConfigured()) {
      return {
        ok: false,
        code: "NOT_CONFIGURED",
        error: "FLOWY_DEEPGRAM_API_KEY belum diatur. Tambahkan API key Deepgram untuk memakai speech-to-text.",
      };
    }
    this.cancel(ownerId);

    const keyterms = buildKeyterms(req?.routineNames);
    const session: Session = {
      id: randomUUID(),
      trigger: req?.trigger,
      startedAtMs: this.now(),
      keytermCount: keyterms.length,
      onUpdate,
      phase: "connecting",
      connection: null,
      pending: [],
      pendingBytes: 0,
      totalBytes: 0,
      tracker: null,
      failure: null,
      stopResult: null,
    };
    this.sessions.set(ownerId, session);
    this.emit(session, "connecting");

    let connecting: Promise<StreamingConnection>;
    try {
      connecting = this.provider.connect(
        { language: this.language, sampleRate: SAMPLE_RATE, keyterms },
        (e) => this.onProviderEvent(session, e),
      );
    } catch (err) {
      connecting = Promise.reject(err);
    }
    connecting.then(
      (conn) => this.onOpen(session, conn),
      (err) => this.onConnectFailed(session, err),
    );

    return { ok: true, sessionId: session.id };
  }

  pushAudio(ownerId: number, sessionId: string, frame: unknown): void {
    const s = this.sessions.get(ownerId);
    if (!s || s.id !== sessionId) return;
    if (s.phase !== "connecting" && s.phase !== "open") return;
    const buf = toFrame(frame, this.limits.MAX_FRAME_BYTES);
    if (!buf) return;

    const tracker = this.trackerOf(s);
    s.totalBytes += buf.length;
    if (s.connection) {
      s.connection.sendAudio(buf);
    } else {
      s.pending.push(buf);
      s.pendingBytes += buf.length;
      const maxPending = this.limits.PRECONNECT_BUFFER_MS * BYTES_PER_MS;
      while (s.pendingBytes > maxPending && s.pending.length > 0) {
        s.pendingBytes -= s.pending.shift()!.length;
      }
    }

    const wasPaused = tracker.paused;
    tracker.onAudioProgress(s.totalBytes / (SAMPLE_RATE * 2));
    if (tracker.paused !== wasPaused) this.emit(s, this.liveState(s));

    if (this.elapsedMs(s) >= this.limits.MAX_SESSION_MS) void this.finish(s, "cap");
  }

  stop(ownerId: number, sessionId: string): Promise<SttStreamStopResponse> {
    const s = this.sessions.get(ownerId);
    if (!s || s.id !== sessionId) {
      return Promise.resolve({
        ok: false,
        sessionId,
        code: "INVALID_REQUEST",
        error: "Sesi speech-to-text tidak ditemukan.",
      });
    }
    return this.finish(s, "stop");
  }

  cancel(ownerId: number, sessionId?: string): void {
    const s = this.sessions.get(ownerId);
    if (!s || (sessionId !== undefined && s.id !== sessionId)) return;
    this.sessions.delete(ownerId);
    if (s.phase === "ended") return;
    s.phase = "ended";
    s.pending = [];
    s.connection?.abort();
    this.log(s, "cancel");
  }

  cancelAll(): void {
    for (const ownerId of [...this.sessions.keys()]) this.cancel(ownerId);
  }

  private onOpen(s: Session, conn: StreamingConnection): void {
    if (s.phase !== "connecting") {
      // Stopped, cancelled or failed while connecting: nobody wants this connection.
      conn.abort();
      return;
    }
    s.connection = conn;
    s.phase = "open";
    for (const frame of s.pending) conn.sendAudio(frame);
    s.pending = [];
    s.pendingBytes = 0;
    this.emit(s, this.liveState(s));
  }

  private onConnectFailed(s: Session, err: unknown): void {
    if (s.phase !== "connecting") return;
    if (err instanceof StreamingConnectError) {
      this.fail(s, err.code, err.message);
    } else {
      const detail = err instanceof Error ? err.message : String(err);
      this.fail(s, "PROVIDER_ERROR", `Koneksi speech-to-text gagal: ${detail}`);
    }
  }

  private onProviderEvent(s: Session, e: StreamingProviderEvent): void {
    // Late or duplicate events (e.g. error + close after a drop) must not touch an ended session.
    if (s.phase === "ended") return;
    switch (e.type) {
      case "transcript":
        this.trackerOf(s).applyTranscript(e, this.now());
        break;
      case "speech-started":
        this.trackerOf(s).applySpeechStarted(e.timestamp);
        break;
      case "error":
        // While stopping, finish() settles the session; the text gathered so far is returned.
        if (s.phase !== "stopping") this.fail(s, e.code, e.message);
        return;
      default:
        return;
    }
    this.emit(s, this.liveState(s));
  }

  private finish(s: Session, reason: "stop" | "cap"): Promise<SttStreamStopResponse> {
    if (s.stopResult) return s.stopResult;
    if (s.phase === "ended") {
      return Promise.resolve({
        ok: false,
        sessionId: s.id,
        code: s.failure?.code ?? "CANCELLED",
        error: s.failure?.error ?? "Sesi speech-to-text sudah berakhir.",
      });
    }
    s.stopResult = this.runStop(s, reason);
    return s.stopResult;
  }

  private async runStop(s: Session, reason: "stop" | "cap"): Promise<SttStreamStopResponse> {
    const conn = s.connection;
    s.phase = "stopping";
    s.pending = [];
    this.emit(s, "stopping");
    if (conn) {
      try {
        await conn.finish(this.limits.FLUSH_TIMEOUT_MS);
      } catch {
        // finish() is best effort; keep whatever text has arrived.
      }
    }
    const text = this.trackerOf(s).finalizeText();
    if (s.phase === "stopping") {
      s.phase = "ended";
      this.emit(s, "stopped", { finalText: text, interimText: "", endReason: reason });
      this.log(s, reason);
    }
    return { ok: true, sessionId: s.id, text };
  }

  private fail(s: Session, code: SttErrorCode, error: string): void {
    s.phase = "ended";
    s.pending = [];
    s.failure = { code, error };
    s.connection?.abort();
    this.emit(s, "error", {
      finalText: this.trackerOf(s).finalizeText(),
      interimText: "",
      endReason: "error",
      code,
      error,
    });
    this.log(s, "error");
  }

  /** The tracker's audio clock starts at the first accepted frame. */
  private trackerOf(s: Session): TranscriptTracker {
    if (!s.tracker) {
      s.tracker = new TranscriptTracker({
        pauseAfterMs: this.limits.PAUSE_AFTER_MS,
        maxChars: this.limits.MAX_TRANSCRIPT_CHARS,
        audioStartWallMs: this.now(),
      });
    }
    return s.tracker;
  }

  private liveState(s: Session): SttStreamState {
    if (s.phase === "connecting") return "connecting";
    if (s.phase === "stopping") return "stopping";
    return s.tracker?.paused ? "paused" : "listening";
  }

  private elapsedMs(s: Session): number {
    return s.totalBytes / BYTES_PER_MS;
  }

  private emit(s: Session, state: SttStreamState, extra: Partial<SttStreamUpdate> = {}): void {
    const snap = s.tracker?.snapshot();
    const update: SttStreamUpdate = {
      sessionId: s.id,
      state,
      finalText: snap?.finalText ?? "",
      interimText: snap?.interimText ?? "",
      latencyMs: snap?.latencyMs ?? null,
      elapsedMs: this.elapsedMs(s),
      ...extra,
    };
    try {
      s.onUpdate(update);
    } catch {
      // A failing listener (e.g. a closed window) must not corrupt session state.
    }
  }

  private log(s: Session, endReason: SttEndReason): void {
    if (!this.logger) return;
    const metrics = s.tracker?.metrics() ?? { partialLatencyMs: [], finalLatencyMs: [], pauses: [] };
    void this.logger.append({
      sessionId: s.id,
      trigger: s.trigger,
      startedAt: new Date(s.startedAtMs).toISOString(),
      durationMs: this.now() - s.startedAtMs,
      endReason,
      keytermCount: s.keytermCount,
      ...metrics,
      transcript: s.tracker?.finalizeText() ?? "",
    });
  }
}
