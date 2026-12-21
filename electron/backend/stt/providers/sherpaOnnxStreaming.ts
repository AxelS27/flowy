import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { StreamingProviderEvent, SttWord } from "../streamTypes";
import { STT_LIMITS } from "../types";
import {
  StreamingConnectError,
  type StreamingConnection,
  type StreamingConnectOptions,
  type StreamingSttProvider,
} from "./deepgramStreaming";
import type {
  SherpaWorkerCommand,
  SherpaWorkerInitConfig,
  SherpaWorkerMessage,
} from "./sherpaOnnxWorker";

export const DEFAULT_SHERPA_MODEL_DIR_NAME = "sherpa-onnx-streaming-zipformer2-id";

export interface SherpaModelFiles {
  dir: string;
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
}

export interface SherpaOnnxProviderOptions {
  /** Explicit directory containing encoder/decoder/joiner ONNX files and tokens.txt. */
  modelDir?: string;
  /** Additional directories to search (e.g. Electron userData/models or resources/models). */
  searchDirs?: string[];
  /** Override CPU threads (defaults to 1..2 to stay light on low-end laptops). */
  numThreads?: number;
  /** Optional custom worker script path (primarily for tests). */
  workerPath?: string;
  /** Optional override for whether sherpa-onnx-node is available (primarily for tests). */
  addonAvailable?: () => boolean;
}

function pickOnnxFile(files: string[], role: "encoder" | "decoder" | "joiner"): string | null {
  const onnx = files.filter((f) => f.toLowerCase().endsWith(".onnx"));
  const matching = onnx.filter((f) => f.toLowerCase().includes(role));
  if (matching.length === 0) return null;
  // Prefer INT8 quantized weights for lower RAM and faster CPU decoding on modest laptops.
  const int8 = matching.find((f) => f.toLowerCase().includes(".int8."));
  if (int8) return int8;
  const fp16 = matching.find((f) => f.toLowerCase().includes(".fp16."));
  if (fp16) return fp16;
  return matching.sort()[0];
}

function inspectModelDir(dir: string): SherpaModelFiles | null {
  if (!dir || !existsSync(dir)) return null;
  let stat;
  try {
    stat = statSync(dir);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return null;

  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }

  const encoder = pickOnnxFile(entries, "encoder");
  const decoder = pickOnnxFile(entries, "decoder");
  const joiner = pickOnnxFile(entries, "joiner");
  const tokens = entries.find((f) => f.toLowerCase() === "tokens.txt") ?? null;

  if (!encoder || !decoder || !joiner || !tokens) return null;
  return {
    dir,
    encoder: path.join(dir, encoder),
    decoder: path.join(dir, decoder),
    joiner: path.join(dir, joiner),
    tokens: path.join(dir, tokens),
  };
}

/**
 * Searches candidate directories for a streaming transducer model (Zipformer/Zipformer2).
 * Checks each candidate directly and also checks `<candidate>/sherpa-onnx-streaming-zipformer2-id`
 * and any immediate subdirectory so dropping a new model folder into `models/` is auto-detected.
 */
export function resolveSherpaModelFiles(candidateDirs: string[] = []): SherpaModelFiles | null {
  const seen = new Set<string>();
  const queue: string[] = [];

  const enqueue = (dir: string | undefined) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    queue.push(resolved);
  };

  for (const dir of candidateDirs) {
    enqueue(dir);
    enqueue(path.join(dir, DEFAULT_SHERPA_MODEL_DIR_NAME));
  }

  for (const dir of queue) {
    const direct = inspectModelDir(dir);
    if (direct) return direct;
  }

  // Fallback scan: check immediate subdirectories of candidate roots (e.g. models/<custom-zipformer>).
  for (const dir of candidateDirs) {
    const resolved = path.resolve(dir);
    if (!existsSync(resolved)) continue;
    try {
      const subdirs = readdirSync(resolved, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(resolved, d.name))
        .sort();
      for (const sub of subdirs) {
        if (seen.has(sub)) continue;
        seen.add(sub);
        const found = inspectModelDir(sub);
        if (found) return found;
      }
    } catch {
      // Ignore unreadable dirs
    }
  }

  return null;
}

export function pcm16ToFloat32(pcm: Buffer | Uint8Array): Float32Array {
  const sampleCount = Math.floor(pcm.byteLength / 2);
  const view = new DataView(pcm.buffer, pcm.byteOffset, sampleCount * 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    const int16 = view.getInt16(i * 2, true);
    out[i] = int16 < 0 ? int16 / 32768 : int16 / 32767;
  }
  return out;
}

export function normalizeSherpaText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().toLowerCase();
}

export function buildWordsFromSherpaTokens(
  tokens: string[],
  timestamps: number[],
  baseSec: number,
  maxSec: number,
): SttWord[] {
  if (!tokens.length || tokens.length !== timestamps.length) return [];

  const words: SttWord[] = [];
  let currentWord = "";
  let currentStart = 0;
  let currentEnd = 0;

  const flush = () => {
    const cleaned = currentWord.trim().toLowerCase();
    if (cleaned) {
      const start = Math.max(0, Math.min(maxSec, currentStart));
      const end = Math.max(start, Math.min(maxSec, currentEnd));
      words.push({ word: cleaned, start, end });
    }
    currentWord = "";
  };

  for (let i = 0; i < tokens.length; i++) {
    const rawTok = tokens[i] ?? "";
    const ts = baseSec + (Number.isFinite(timestamps[i]) ? timestamps[i] : 0);
    const startsNewWord = rawTok.startsWith(" ") || rawTok.startsWith("\u2581");
    const piece = rawTok.replace(/^\u2581/, " ").trim();

    if (startsNewWord && currentWord) flush();
    if (!piece) continue;

    if (!currentWord) {
      currentWord = piece;
      currentStart = ts;
      currentEnd = ts;
    } else {
      currentWord += piece;
      currentEnd = ts;
    }
  }
  if (currentWord) flush();

  return words;
}

function defaultAddonAvailable(): boolean {
  try {
    require.resolve("sherpa-onnx-node");
    return true;
  } catch {
    return false;
  }
}

function defaultNumThreads(): number {
  const envVal = Number(process.env.FLOWY_SHERPA_NUM_THREADS);
  if (Number.isInteger(envVal) && envVal >= 1 && envVal <= 8) return envVal;
  // Cap at 2 threads by default so modest laptops stay responsive for UI/OS tasks.
  const cores = Math.max(1, os.cpus().length);
  return Math.max(1, Math.min(2, cores - 1));
}

function resolvePackagedWorkerPath(defaultPath: string): string {
  const unpacked = defaultPath.replace(/app\.asar([/\\])/i, "app.asar.unpacked$1");
  if (unpacked !== defaultPath && existsSync(unpacked)) {
    return unpacked;
  }
  return defaultPath;
}

export class SherpaOnnxStreamingProvider implements StreamingSttProvider {
  readonly name = "sherpa-onnx";

  private readonly explicitModelDir?: string;
  private readonly extraSearchDirs: string[];
  private readonly numThreads: number;
  private readonly workerPath: string;
  private readonly checkAddonAvailable: () => boolean;

  private worker: Worker | null = null;
  private workerReady: Promise<Worker> | null = null;
  private loadedModelDir: string | null = null;
  private listeners = new Map<string, (msg: SherpaWorkerMessage) => void>();

  constructor(opts: SherpaOnnxProviderOptions = {}) {
    this.explicitModelDir = opts.modelDir;
    this.extraSearchDirs = opts.searchDirs ?? [];
    this.numThreads = opts.numThreads ?? defaultNumThreads();
    this.workerPath = resolvePackagedWorkerPath(
      opts.workerPath ?? path.join(__dirname, "sherpaOnnxWorker.js"),
    );
    this.checkAddonAvailable = opts.addonAvailable ?? defaultAddonAvailable;
  }

  private candidateDirs(): string[] {
    const dirs: string[] = [];
    const envDir = (process.env.FLOWY_SHERPA_MODEL_DIR ?? "").trim();
    if (this.explicitModelDir) dirs.push(this.explicitModelDir);
    if (envDir) dirs.push(envDir);
    dirs.push(path.join(process.cwd(), "models"));
    dirs.push(...this.extraSearchDirs);
    return dirs;
  }

  getModelFiles(): SherpaModelFiles | null {
    return resolveSherpaModelFiles(this.candidateDirs());
  }

  isConfigured(): boolean {
    return this.checkAddonAvailable() && this.getModelFiles() !== null;
  }

  /** Preloads the ONNX model in the worker thread so the first clip has no cold-start delay. */
  async warmup(sampleRate = 16_000): Promise<void> {
    if (!this.checkAddonAvailable()) return;
    const model = this.getModelFiles();
    if (!model) return;
    await this.ensureWorker(model, sampleRate);
  }

  private ensureWorker(model: SherpaModelFiles, sampleRate: number): Promise<Worker> {
    if (this.worker && this.workerReady && this.loadedModelDir === model.dir) {
      return this.workerReady;
    }
    this.dispose();

    const config: SherpaWorkerInitConfig = {
      encoder: model.encoder,
      decoder: model.decoder,
      joiner: model.joiner,
      tokens: model.tokens,
      numThreads: this.numThreads,
      sampleRate,
      featureDim: 80,
      rule1MinTrailingSilence: 2.4,
      rule2MinTrailingSilence: 1.2,
      rule3MinUtteranceLength: 20,
    };

    const worker = new Worker(this.workerPath);
    this.worker = worker;
    this.loadedModelDir = model.dir;

    const readyPromise = new Promise<Worker>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.dispose();
        reject(
          new StreamingConnectError(
            "TIMEOUT",
            "Inisialisasi model STT lokal (Sherpa-ONNX) melebihi batas waktu.",
          ),
        );
      }, STT_LIMITS.CONNECT_TIMEOUT_MS);

      const onInitialMessage = (msg: SherpaWorkerMessage) => {
        if (msg.type === "ready") {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          worker.off("message", onInitialMessage);
          resolve(worker);
        } else if (msg.type === "init-error") {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.dispose();
          reject(
            new StreamingConnectError(
              "PROVIDER_ERROR",
              `Gagal memuat model Sherpa-ONNX lokal: ${msg.message}`,
            ),
          );
        }
      };

      worker.on("message", onInitialMessage);
      worker.on("message", (msg: SherpaWorkerMessage) => {
        if ("sessionId" in msg && msg.sessionId) {
          this.listeners.get(msg.sessionId)?.(msg);
        }
      });

      worker.on("error", (err) => {
        const message = err instanceof Error ? err.message : String(err);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.dispose();
          reject(new StreamingConnectError("PROVIDER_ERROR", `Worker Sherpa-ONNX error: ${message}`));
          return;
        }
        for (const listener of this.listeners.values()) {
          listener({ type: "error", message });
        }
        this.dispose();
      });

      worker.on("exit", (code) => {
        if (this.worker === worker) {
          this.worker = null;
          this.workerReady = null;
          this.loadedModelDir = null;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(
            new StreamingConnectError(
              "PROVIDER_ERROR",
              `Worker Sherpa-ONNX berhenti tidak terduga (kode ${code}).`,
            ),
          );
          return;
        }
        if (code !== 0) {
          for (const listener of this.listeners.values()) {
            listener({ type: "error", message: `Worker Sherpa-ONNX berhenti (kode ${code}).` });
          }
          this.listeners.clear();
        }
      });

      const initCmd: SherpaWorkerCommand = { type: "init", config };
      worker.postMessage(initCmd);
    });

    this.workerReady = readyPromise;
    return readyPromise;
  }

  async connect(
    opts: StreamingConnectOptions,
    onEvent: (e: StreamingProviderEvent) => void,
  ): Promise<StreamingConnection> {
    if (!this.checkAddonAvailable()) {
      throw new StreamingConnectError(
        "NOT_CONFIGURED",
        "Paket sherpa-onnx-node tidak ditemukan. Jalankan npm install untuk menggunakan STT lokal.",
      );
    }

    const model = this.getModelFiles();
    if (!model) {
      throw new StreamingConnectError(
        "NOT_CONFIGURED",
        "Model lokal Zipformer2 belum tersedia. Jalankan `npm run download:stt-model` terlebih dahulu.",
      );
    }

    const worker = await this.ensureWorker(model, opts.sampleRate);
    const sessionId = randomUUID();

    return new Promise<StreamingConnection>((resolve, reject) => {
      let started = false;
      let closed = false;
      let finishResolver: (() => void) | null = null;

      const cleanup = () => {
        closed = true;
        this.listeners.delete(sessionId);
      };

      const startTimer = setTimeout(() => {
        if (started) return;
        cleanup();
        reject(new StreamingConnectError("TIMEOUT", "Sesi STT lokal tidak merespons."));
      }, STT_LIMITS.CONNECT_TIMEOUT_MS);

      this.listeners.set(sessionId, (msg) => {
        if (msg.type === "session-started" && !started) {
          started = true;
          clearTimeout(startTimer);
          resolve({
            sendAudio(frame: Buffer) {
              if (closed) return;
              // Copy frame into an owned Uint8Array so transferring/cloning to worker is safe.
              const copy = new Uint8Array(frame.byteLength);
              copy.set(frame);
              const cmd: SherpaWorkerCommand = { type: "audio", sessionId, pcm16: copy };
              worker.postMessage(cmd, [copy.buffer]);
            },
            finish(timeoutMs: number) {
              if (closed) return Promise.resolve();
              return new Promise<void>((done) => {
                const timer = setTimeout(() => {
                  finishResolver = null;
                  cleanup();
                  done();
                }, timeoutMs);
                finishResolver = () => {
                  clearTimeout(timer);
                  finishResolver = null;
                  cleanup();
                  done();
                };
                const cmd: SherpaWorkerCommand = { type: "finish", sessionId };
                worker.postMessage(cmd);
              });
            },
            abort() {
              if (closed) return;
              cleanup();
              try {
                const cmd: SherpaWorkerCommand = { type: "abort", sessionId };
                worker.postMessage(cmd);
              } catch {
                // Worker may already be terminating.
              }
            },
          });
          return;
        }

        if (msg.type === "transcript") {
          onEvent({
            type: "transcript",
            text: msg.text,
            isFinal: msg.isFinal,
            start: msg.start,
            duration: msg.duration,
            words: msg.words,
          });
          return;
        }

        if (msg.type === "finished") {
          onEvent({ type: "closed" });
          finishResolver?.();
          return;
        }

        if (msg.type === "error") {
          if (!started) {
            clearTimeout(startTimer);
            cleanup();
            reject(new StreamingConnectError("PROVIDER_ERROR", msg.message));
            return;
          }
          cleanup();
          onEvent({ type: "error", code: "PROVIDER_ERROR", message: msg.message });
          finishResolver?.();
        }
      });

      const startCmd: SherpaWorkerCommand = {
        type: "start-session",
        sessionId,
        sampleRate: opts.sampleRate,
      };
      worker.postMessage(startCmd);
    });
  }

  dispose(): void {
    const worker = this.worker;
    this.worker = null;
    this.workerReady = null;
    this.loadedModelDir = null;
    this.listeners.clear();
    if (!worker) return;
    try {
      const cmd: SherpaWorkerCommand = { type: "shutdown" };
      worker.postMessage(cmd);
    } catch {
      // Ignore postMessage failures during shutdown.
    }
    void worker.terminate().catch(() => undefined);
  }
}
