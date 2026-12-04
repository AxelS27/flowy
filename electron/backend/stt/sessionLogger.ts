import { promises as fs } from "fs";
import * as path from "path";
import type { SttEndReason, SttPause, SttTrigger } from "./streamTypes";
import type { SttErrorCode } from "./types";

export interface SttSessionRecord {
  sessionId: string;
  trigger: SttTrigger;
  startedAt: string;
  durationMs: number;
  endReason: SttEndReason;
  keytermCount: number;
  partialLatencyMs: number[];
  finalLatencyMs: number[];
  pauses: SttPause[];
  transcript?: string;
  /** Only written when endReason is "error". */
  errorCode?: SttErrorCode;
  errorMessage?: string;
}

/** Appends one JSON line per finished session. Logging must never break a session. */
export class SttSessionLogger {
  readonly filePath: string;
  private readonly includeTranscript: boolean;

  constructor(filePath: string, opts: { includeTranscript?: boolean } = {}) {
    this.filePath = filePath;
    this.includeTranscript = opts.includeTranscript === true;
  }

  async append(record: SttSessionRecord): Promise<void> {
    try {
      const { transcript, errorCode, errorMessage, ...rest } = record;
      const line: Record<string, unknown> = { ...rest };
      if (record.endReason === "error") {
        if (errorCode !== undefined) line.errorCode = errorCode;
        if (errorMessage !== undefined) line.errorMessage = errorMessage;
      }
      if (this.includeTranscript && transcript !== undefined) line.transcript = transcript;
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.appendFile(this.filePath, `${JSON.stringify(line)}\n`, "utf8");
    } catch {
      // Swallowed on purpose: a failed log write must not affect speech-to-text.
    }
  }
}
