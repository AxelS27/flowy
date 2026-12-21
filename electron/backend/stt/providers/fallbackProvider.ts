import type { StreamingProviderEvent } from "../streamTypes";
import type { SttErrorCode, SttProviderMode } from "../types";
import {
  StreamingConnectError,
  type StreamingConnection,
  type StreamingConnectOptions,
  type StreamingSttProvider,
} from "./deepgramStreaming";

const FALLBACK_ELIGIBLE_CODES: ReadonlySet<SttErrorCode> = new Set([
  "NOT_CONFIGURED",
  "OFFLINE",
  "TIMEOUT",
  "RATE_LIMITED",
]);

export function parseSttProviderMode(value: unknown, fallback: SttProviderMode = "auto"): SttProviderMode {
  if (value === "auto" || value === "deepgram" || value === "sherpa-local") {
    return value;
  }
  return fallback;
}

export interface FallbackSttProviderOptions {
  primary: StreamingSttProvider;
  fallback: StreamingSttProvider;
  getMode: () => SttProviderMode;
  onFallback?: (reason: string) => void;
}

/**
 * Modular STT provider router supporting:
 * - "auto": uses Deepgram when configured & reachable, transparently falling back to local Sherpa-ONNX
 *           when offline, timed out, rate-limited, or when no Deepgram API key is set.
 * - "deepgram": strictly uses Deepgram cloud streaming.
 * - "sherpa-local": strictly uses local offline Sherpa-ONNX Zipformer2 streaming.
 */
export class FallbackSttProvider implements StreamingSttProvider {
  private readonly primary: StreamingSttProvider;
  private readonly fallback: StreamingSttProvider;
  private readonly getMode: () => SttProviderMode;
  private readonly onFallback?: (reason: string) => void;
  private lastActiveProvider: string | null = null;

  constructor(opts: FallbackSttProviderOptions) {
    this.primary = opts.primary;
    this.fallback = opts.fallback;
    this.getMode = opts.getMode;
    this.onFallback = opts.onFallback;
  }

  get name(): string {
    const mode = this.getMode();
    if (mode === "deepgram") return this.primary.name;
    if (mode === "sherpa-local") return this.fallback.name;
    if (this.lastActiveProvider) return this.lastActiveProvider;
    if (this.primary.isConfigured()) return this.primary.name;
    if (this.fallback.isConfigured()) return this.fallback.name;
    return this.primary.name;
  }

  getModeValue(): SttProviderMode {
    return this.getMode();
  }

  isConfigured(): boolean {
    const mode = this.getMode();
    if (mode === "deepgram") return this.primary.isConfigured();
    if (mode === "sherpa-local") return this.fallback.isConfigured();
    return this.primary.isConfigured() || this.fallback.isConfigured();
  }

  async connect(
    opts: StreamingConnectOptions,
    onEvent: (e: StreamingProviderEvent) => void,
  ): Promise<StreamingConnection> {
    const mode = this.getMode();

    if (mode === "deepgram") {
      this.lastActiveProvider = this.primary.name;
      return this.primary.connect(opts, onEvent);
    }

    if (mode === "sherpa-local") {
      this.lastActiveProvider = this.fallback.name;
      return this.fallback.connect(opts, onEvent);
    }

    // Mode "auto": prefer primary if configured; otherwise go straight to local fallback.
    if (!this.primary.isConfigured()) {
      if (this.fallback.isConfigured()) {
        this.lastActiveProvider = this.fallback.name;
        this.onFallback?.("primary not configured");
        return this.fallback.connect(opts, onEvent);
      }
      return this.primary.connect(opts, onEvent);
    }

    try {
      const conn = await this.primary.connect(opts, onEvent);
      this.lastActiveProvider = this.primary.name;
      return conn;
    } catch (err) {
      const canFallback =
        this.fallback.isConfigured() &&
        err instanceof StreamingConnectError &&
        FALLBACK_ELIGIBLE_CODES.has(err.code);

      if (!canFallback) {
        throw err;
      }

      this.onFallback?.(`${err.code}: ${err.message}`);
      const conn = await this.fallback.connect(opts, onEvent);
      this.lastActiveProvider = this.fallback.name;
      return conn;
    }
  }
}
