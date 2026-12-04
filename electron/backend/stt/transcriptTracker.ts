import type { StreamingProviderEvent, SttPause } from "./streamTypes";

type TranscriptEvent = Extract<StreamingProviderEvent, { type: "transcript" }>;

const LATENCY_WINDOW = 10;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export class TranscriptTracker {
  private readonly pauseAfterMs: number;
  private readonly maxChars: number;
  private readonly audioStartWallMs: number;

  private finalText = "";
  private interimText = "";
  private lastWordEnd: number | null = null;
  private isPaused = false;
  private partialLatencyMs: number[] = [];
  private finalLatencyMs: number[] = [];
  private pauses: SttPause[] = [];

  constructor(opts: { pauseAfterMs: number; maxChars: number; audioStartWallMs: number }) {
    this.pauseAfterMs = opts.pauseAfterMs;
    this.maxChars = opts.maxChars;
    this.audioStartWallMs = opts.audioStartWallMs;
  }

  applyTranscript(e: TranscriptEvent, receivedAtMs: number): void {
    const text = e.text.trim();
    // Empty Results (silence) carry no words, so they are not latency samples.
    if (text) {
      const latency = receivedAtMs - (this.audioStartWallMs + (e.start + e.duration) * 1000);
      (e.isFinal ? this.finalLatencyMs : this.partialLatencyMs).push(latency);
    }

    if (e.isFinal) {
      if (text) {
        this.finalText = this.cap(this.finalText ? `${this.finalText} ${text}` : text);
      }
      this.interimText = "";
    } else {
      this.interimText = text;
    }

    const current = this.openPause();
    for (const w of e.words) {
      if (this.lastWordEnd === null || w.end > this.lastWordEnd) this.lastWordEnd = w.end;
      if (current && this.isPaused && w.start > current.startSec) {
        current.endSec = w.start;
        this.isPaused = false;
      }
    }
  }

  applySpeechStarted(timestampSec: number): void {
    const current = this.openPause();
    if (current && this.isPaused && timestampSec > current.startSec) {
      current.endSec = timestampSec;
      this.isPaused = false;
      // Measure the next silence window from the resume point, not the stale last word.
      this.lastWordEnd = Math.max(this.lastWordEnd ?? timestampSec, timestampSec);
    }
  }

  onAudioProgress(audioSentSec: number): void {
    if (this.isPaused || this.lastWordEnd === null) return;
    // lastWordEnd can come from an interim that was later retracted: never show an empty "Paused".
    if (!this.finalText && !this.interimText) return;
    if (Math.round(audioSentSec * 1000) - Math.round(this.lastWordEnd * 1000) >= this.pauseAfterMs) {
      this.pauses.push({ startSec: this.lastWordEnd, endSec: null });
      this.isPaused = true;
    }
  }

  get paused(): boolean {
    return this.isPaused;
  }

  snapshot(): { finalText: string; interimText: string; paused: boolean; latencyMs: number | null } {
    const recent = this.partialLatencyMs.slice(-LATENCY_WINDOW);
    return {
      finalText: this.finalText,
      interimText: this.interimText,
      paused: this.isPaused,
      latencyMs: recent.length ? median(recent) : null,
    };
  }

  finalizeText(): string {
    const joined = `${this.finalText} ${this.interimText}`.replace(/\s+/g, " ").trim();
    return joined.slice(0, this.maxChars);
  }

  metrics(): { partialLatencyMs: number[]; finalLatencyMs: number[]; pauses: SttPause[] } {
    return {
      partialLatencyMs: [...this.partialLatencyMs],
      finalLatencyMs: [...this.finalLatencyMs],
      pauses: this.pauses.map((p) => ({ ...p })),
    };
  }

  private openPause(): SttPause | undefined {
    const last = this.pauses[this.pauses.length - 1];
    return last && last.endSec === null ? last : undefined;
  }

  private cap(text: string): string {
    return text.slice(0, this.maxChars);
  }
}
