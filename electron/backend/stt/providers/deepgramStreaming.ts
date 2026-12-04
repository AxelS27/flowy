import WebSocket from "ws";
import type { StreamingProviderEvent, SttWord } from "../streamTypes";
import { STT_LIMITS, type SttErrorCode } from "../types";

export interface StreamingConnectOptions {
  language: string;
  sampleRate: number;
  keyterms: string[];
}

export interface StreamingConnection {
  sendAudio(frame: Buffer): void;
  finish(timeoutMs: number): Promise<void>;
  abort(): void;
}

export interface StreamingSttProvider {
  readonly name: string;
  isConfigured(): boolean;
  connect(
    opts: StreamingConnectOptions,
    onEvent: (e: StreamingProviderEvent) => void,
  ): Promise<StreamingConnection>;
}

export class StreamingConnectError extends Error {
  constructor(
    public readonly code: SttErrorCode,
    message: string,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = "StreamingConnectError";
  }
}

const DEEPGRAM_LISTEN_URL = "wss://api.deepgram.com/v1/listen";
const DEFAULT_DEEPGRAM_MODEL = "nova-3";
const CONNECT_TIMEOUT_MS = STT_LIMITS.CONNECT_TIMEOUT_MS;

/**
 * Nova-3 takes `keyterm=<term>`; older models (e.g. the nova-2 fallback) reject it and take
 * `keywords=<term>:<boost>` instead.
 */
export function buildDeepgramListenUrl(
  opts: StreamingConnectOptions & { model: string; baseUrl?: string },
): string {
  const enc = encodeURIComponent;
  const termParams = opts.model.startsWith("nova-3")
    ? opts.keyterms.map((term) => `keyterm=${enc(term)}`)
    : opts.keyterms.map((term) => `keywords=${enc(term)}:2`);
  const params = [
    `model=${enc(opts.model)}`,
    `language=${enc(opts.language)}`,
    "encoding=linear16",
    `sample_rate=${opts.sampleRate}`,
    "channels=1",
    "interim_results=true",
    "smart_format=true",
    "vad_events=true",
    "utterance_end_ms=1000",
    ...termParams,
  ];
  return `${opts.baseUrl ?? DEEPGRAM_LISTEN_URL}?${params.join("&")}`;
}

export function parseDeepgramMessage(raw: string): StreamingProviderEvent | null {
  let msg: any;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object") return null;

  switch (msg.type) {
    case "Results": {
      const alt = msg.channel?.alternatives?.[0];
      const words: SttWord[] = Array.isArray(alt?.words)
        ? alt.words.map((w: any) => ({
            word: String(w.punctuated_word ?? w.word ?? ""),
            start: Number(w.start),
            end: Number(w.end),
          }))
        : [];
      return {
        type: "transcript",
        text: typeof alt?.transcript === "string" ? alt.transcript : "",
        isFinal: msg.is_final === true,
        start: Number(msg.start ?? 0),
        duration: Number(msg.duration ?? 0),
        words,
      };
    }
    case "SpeechStarted":
      return { type: "speech-started", timestamp: Number(msg.timestamp ?? 0) };
    case "UtteranceEnd":
      return { type: "utterance-end", lastWordEnd: Number(msg.last_word_end ?? 0) };
    default:
      return null;
  }
}

export function mapConnectError(
  err: unknown,
  statusCode?: number,
  detailText?: string,
): StreamingConnectError {
  if (statusCode === 401 || statusCode === 403) {
    return new StreamingConnectError(
      "AUTHENTICATION",
      "API key Deepgram tidak valid atau ditolak. Periksa FLOWY_DEEPGRAM_API_KEY.",
      statusCode,
    );
  }
  if (statusCode === 429) {
    return new StreamingConnectError(
      "RATE_LIMITED",
      "Kuota permintaan Deepgram sedang penuh. Coba beberapa saat lagi.",
      statusCode,
    );
  }
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "ECONNREFUSED" ||
    code === "ENETUNREACH" ||
    code === "ECONNRESET"
  ) {
    return new StreamingConnectError(
      "OFFLINE",
      "Tidak dapat terhubung ke Deepgram. Periksa koneksi internet.",
    );
  }
  if (statusCode !== undefined) {
    const extra = detailText ? `: ${detailText}` : "";
    return new StreamingConnectError(
      "PROVIDER_ERROR",
      `Koneksi Deepgram gagal (HTTP ${statusCode})${extra}`,
      statusCode,
    );
  }
  const detail = err instanceof Error ? err.message : String(err);
  return new StreamingConnectError("PROVIDER_ERROR", `Koneksi Deepgram gagal: ${detail}`);
}

/** Message for a socket error after the connection opened (e.g. "read ECONNRESET"). */
export function describeSocketDrop(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err ?? "");
  return detail ? `Koneksi Deepgram terputus: ${detail}` : "Koneksi Deepgram terputus.";
}

/**
 * Message for an unexpected close after the connection opened. Deepgram puts its error id
 * (e.g. DATA-0000, NET-0001) in the close reason.
 */
export function describeSocketClose(code?: number, reason?: Buffer | string): string {
  const reasonText = (Buffer.isBuffer(reason) ? reason.toString("utf8") : reason ?? "").trim();
  const detail = [code, reasonText].filter(Boolean).join(" ");
  return detail ? `Koneksi Deepgram terputus (${detail}).` : "Koneksi Deepgram terputus.";
}

export class DeepgramStreamingProvider implements StreamingSttProvider {
  readonly name = "deepgram";
  private readonly apiKey: string;
  private readonly model: string;
  private readonly listenUrl?: string;

  /** `listenUrl` overrides the Deepgram endpoint; tests use it to point at a local server. */
  constructor(env: { apiKey?: string; model?: string; listenUrl?: string } = {}) {
    this.listenUrl = env.listenUrl;
    this.apiKey = (env.apiKey ?? process.env.FLOWY_DEEPGRAM_API_KEY ?? "").trim();
    this.model =
      (env.model ?? process.env.FLOWY_DEEPGRAM_MODEL ?? "").trim() || DEFAULT_DEEPGRAM_MODEL;
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  connect(
    opts: StreamingConnectOptions,
    onEvent: (e: StreamingProviderEvent) => void,
  ): Promise<StreamingConnection> {
    if (!this.isConfigured()) {
      return Promise.reject(
        new StreamingConnectError("NOT_CONFIGURED", "FLOWY_DEEPGRAM_API_KEY belum diatur."),
      );
    }
    const url = buildDeepgramListenUrl({ ...opts, model: this.model, baseUrl: this.listenUrl });

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, {
        headers: { Authorization: `Token ${this.apiKey}` },
      });
      let opened = false;
      let settled = false;
      let closed = false;
      let finishing = false;
      let aborted = false;
      const closeWaiters: Array<() => void> = [];

      const fail = (e: StreamingConnectError) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
        reject(e);
      };

      const connectTimer = setTimeout(() => {
        fail(new StreamingConnectError("TIMEOUT", "Koneksi ke Deepgram melebihi batas waktu."));
      }, CONNECT_TIMEOUT_MS);

      ws.on("unexpected-response", (_req, res) => {
        const header = res.headers["dg-error"];
        const headerText = Array.isArray(header) ? header.join(" ") : header;
        let body = "";
        let reported = false;
        const report = () => {
          if (reported) return;
          reported = true;
          const detail = [headerText, body.trim().slice(0, 300)].filter(Boolean).join(" | ");
          fail(mapConnectError(undefined, res.statusCode, detail || undefined));
        };
        res.on("data", (chunk: Buffer) => {
          if (body.length < 300) body += chunk.toString();
        });
        res.on("end", report);
        res.on("error", report);
        res.on("close", report);
      });

      ws.on("error", (err) => {
        if (!opened) {
          fail(mapConnectError(err));
          return;
        }
        if (!finishing && !aborted) {
          onEvent({ type: "error", code: "CONNECTION_LOST", message: describeSocketDrop(err) });
        }
      });

      ws.on("message", (data, isBinary) => {
        if (isBinary) return;
        const event = parseDeepgramMessage(data.toString());
        if (event) onEvent(event);
      });

      ws.on("close", (closeCode: number, closeReason: Buffer) => {
        if (closed) return;
        closed = true;
        if (!opened) {
          fail(new StreamingConnectError("PROVIDER_ERROR", "Koneksi Deepgram ditutup."));
          return;
        }
        if (!finishing && !aborted) {
          onEvent({
            type: "error",
            code: "CONNECTION_LOST",
            message: describeSocketClose(closeCode, closeReason),
          });
        }
        if (!aborted) onEvent({ type: "closed" });
        for (const w of closeWaiters.splice(0)) w();
      });

      ws.on("open", () => {
        if (settled) return;
        opened = true;
        settled = true;
        clearTimeout(connectTimer);
        resolve({
          sendAudio(frame: Buffer) {
            if (ws.readyState === WebSocket.OPEN) ws.send(frame);
          },
          finish(timeoutMs: number) {
            if (closed) return Promise.resolve();
            finishing = true;
            return new Promise<void>((done) => {
              const timer = setTimeout(() => {
                try {
                  ws.terminate();
                } catch {
                  /* ignore */
                }
                done();
              }, timeoutMs);
              closeWaiters.push(() => {
                clearTimeout(timer);
                done();
              });
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "CloseStream" }));
              }
            });
          },
          abort() {
            aborted = true;
            try {
              ws.terminate();
            } catch {
              /* ignore */
            }
          },
        });
      });
    });
  }
}
