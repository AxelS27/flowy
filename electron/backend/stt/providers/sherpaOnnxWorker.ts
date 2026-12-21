import { parentPort } from "node:worker_threads";
import type { SttWord } from "../streamTypes";

export interface SherpaWorkerInitConfig {
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
  numThreads: number;
  sampleRate: number;
  featureDim: number;
  rule1MinTrailingSilence: number;
  rule2MinTrailingSilence: number;
  rule3MinUtteranceLength: number;
}

export type SherpaWorkerCommand =
  | { type: "init"; config: SherpaWorkerInitConfig }
  | { type: "start-session"; sessionId: string; sampleRate: number }
  | { type: "audio"; sessionId: string; pcm16: Uint8Array }
  | { type: "finish"; sessionId: string }
  | { type: "abort"; sessionId: string }
  | { type: "shutdown" };

export type SherpaWorkerMessage =
  | { type: "ready" }
  | { type: "init-error"; message: string }
  | { type: "session-started"; sessionId: string }
  | {
      type: "transcript";
      sessionId: string;
      text: string;
      isFinal: boolean;
      start: number;
      duration: number;
      words: SttWord[];
    }
  | { type: "finished"; sessionId: string }
  | { type: "error"; sessionId?: string; message: string };

interface SherpaOnlineStream {
  acceptWaveform(obj: { sampleRate: number; samples: Float32Array }): void;
  inputFinished(): void;
}

interface SherpaOnlineResult {
  text?: string;
  tokens?: string[];
  timestamps?: number[];
  start_time?: number;
}

interface SherpaOnlineRecognizer {
  createStream(): SherpaOnlineStream;
  isReady(stream: SherpaOnlineStream): boolean;
  decode(stream: SherpaOnlineStream): void;
  isEndpoint(stream: SherpaOnlineStream): boolean;
  reset(stream: SherpaOnlineStream): void;
  getResult(stream: SherpaOnlineStream): SherpaOnlineResult;
}

interface ActiveSession {
  id: string;
  sampleRate: number;
  stream: SherpaOnlineStream;
  totalSamples: number;
  segmentOffsetSec: number;
  lastEmittedText: string;
}

function pcm16BytesToFloat32(bytes: Uint8Array): Float32Array {
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    const int16 = view.getInt16(i * 2, true);
    out[i] = int16 < 0 ? int16 / 32768 : int16 / 32767;
  }
  return out;
}

function normalizeText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().toLowerCase();
}

function buildWords(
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

    if (startsNewWord && currentWord) {
      flush();
    }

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

function post(msg: SherpaWorkerMessage): void {
  parentPort?.postMessage(msg);
}

let recognizer: SherpaOnlineRecognizer | null = null;
let session: ActiveSession | null = null;

function emitResult(active: ActiveSession, res: SherpaOnlineResult, isFinal: boolean): void {
  const text = normalizeText(res.text ?? "");
  if (!text) return;
  if (!isFinal && text === active.lastEmittedText) return;

  const totalSec = active.totalSamples / active.sampleRate;
  const baseSec =
    typeof res.start_time === "number" && Number.isFinite(res.start_time) && res.start_time >= active.segmentOffsetSec
      ? res.start_time
      : active.segmentOffsetSec;

  const words = buildWords(res.tokens ?? [], res.timestamps ?? [], baseSec, totalSec);
  const start = words.length > 0 ? words[0].start : Math.min(baseSec, totalSec);
  const end = words.length > 0 ? words[words.length - 1].end : totalSec;
  const duration = Math.max(0, end - start);

  active.lastEmittedText = isFinal ? "" : text;
  post({
    type: "transcript",
    sessionId: active.id,
    text,
    isFinal,
    start,
    duration,
    words,
  });
}

function handleCommand(cmd: SherpaWorkerCommand): void {
  switch (cmd.type) {
    case "init": {
      if (recognizer) {
        post({ type: "ready" });
        return;
      }
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const sherpaOnnx = require("sherpa-onnx-node") as {
          OnlineRecognizer: new (cfg: unknown) => SherpaOnlineRecognizer;
        };
        recognizer = new sherpaOnnx.OnlineRecognizer({
          featConfig: {
            sampleRate: cmd.config.sampleRate,
            featureDim: cmd.config.featureDim,
          },
          modelConfig: {
            transducer: {
              encoder: cmd.config.encoder,
              decoder: cmd.config.decoder,
              joiner: cmd.config.joiner,
            },
            tokens: cmd.config.tokens,
            numThreads: cmd.config.numThreads,
            provider: "cpu",
            debug: 0,
          },
          decodingMethod: "greedy_search",
          enableEndpoint: 1,
          rule1MinTrailingSilence: cmd.config.rule1MinTrailingSilence,
          rule2MinTrailingSilence: cmd.config.rule2MinTrailingSilence,
          rule3MinUtteranceLength: cmd.config.rule3MinUtteranceLength,
        });
        post({ type: "ready" });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        post({ type: "init-error", message });
      }
      return;
    }

    case "start-session": {
      if (!recognizer) {
        post({ type: "error", sessionId: cmd.sessionId, message: "Recognizer lokal belum siap." });
        return;
      }
      session = {
        id: cmd.sessionId,
        sampleRate: cmd.sampleRate,
        stream: recognizer.createStream(),
        totalSamples: 0,
        segmentOffsetSec: 0,
        lastEmittedText: "",
      };
      post({ type: "session-started", sessionId: cmd.sessionId });
      return;
    }

    case "audio": {
      if (!recognizer || !session || session.id !== cmd.sessionId) return;
      try {
        const samples = pcm16BytesToFloat32(cmd.pcm16);
        if (samples.length === 0) return;
        session.totalSamples += samples.length;
        session.stream.acceptWaveform({ sampleRate: session.sampleRate, samples });
        while (recognizer.isReady(session.stream)) {
          recognizer.decode(session.stream);
        }
        const res = recognizer.getResult(session.stream);
        if (recognizer.isEndpoint(session.stream)) {
          emitResult(session, res, true);
          session.segmentOffsetSec = session.totalSamples / session.sampleRate;
          session.lastEmittedText = "";
          recognizer.reset(session.stream);
        } else {
          emitResult(session, res, false);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        post({ type: "error", sessionId: cmd.sessionId, message });
      }
      return;
    }

    case "finish": {
      if (!recognizer || !session || session.id !== cmd.sessionId) {
        post({ type: "finished", sessionId: cmd.sessionId });
        return;
      }
      try {
        // Tail padding lets Zipformer flush the last frames cleanly on Stop.
        const tailPad = new Float32Array(Math.round(session.sampleRate * 0.4));
        session.stream.acceptWaveform({ sampleRate: session.sampleRate, samples: tailPad });
        session.stream.inputFinished();
        while (recognizer.isReady(session.stream)) {
          recognizer.decode(session.stream);
        }
        const res = recognizer.getResult(session.stream);
        emitResult(session, res, true);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        post({ type: "error", sessionId: cmd.sessionId, message });
      } finally {
        session = null;
        post({ type: "finished", sessionId: cmd.sessionId });
      }
      return;
    }

    case "abort": {
      if (session && session.id === cmd.sessionId) {
        session = null;
      }
      return;
    }

    case "shutdown": {
      session = null;
      recognizer = null;
      process.exit(0);
    }
  }
}

parentPort?.on("message", (cmd: SherpaWorkerCommand) => {
  handleCommand(cmd);
});
