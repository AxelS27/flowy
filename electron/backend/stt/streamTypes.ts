import type { SttErrorCode } from "./types";

export interface SttWord {
  word: string;
  start: number; // seconds, audio timeline
  end: number;
}

export type StreamingProviderEvent =
  | { type: "transcript"; text: string; isFinal: boolean; start: number; duration: number; words: SttWord[] }
  | { type: "speech-started"; timestamp: number }
  | { type: "utterance-end"; lastWordEnd: number }
  | { type: "error"; code: SttErrorCode; message: string }
  | { type: "closed" };

export type SttStreamState = "connecting" | "listening" | "paused" | "stopping" | "stopped" | "error";
export type SttTrigger = "hotkey" | "island" | "landing-button";
export type SttEndReason = "stop" | "cap" | "error" | "cancel";

export interface SttStreamUpdate {
  sessionId: string;
  state: SttStreamState;
  finalText: string;
  interimText: string;
  latencyMs: number | null;
  elapsedMs: number;
  endReason?: SttEndReason;
  code?: SttErrorCode;
  error?: string;
}

export interface SttPause {
  startSec: number;
  endSec: number | null;
}
