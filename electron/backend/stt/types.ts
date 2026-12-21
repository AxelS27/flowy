export const STT_LIMITS = {
  MAX_TRANSCRIPT_CHARS: 2_000,
  MAX_SESSION_MS: 300_000,
  PAUSE_AFTER_MS: 2000,
  MAX_FRAME_BYTES: 16_000,
  PRECONNECT_BUFFER_MS: 5000,
  FLUSH_TIMEOUT_MS: 2000,
  CONNECT_TIMEOUT_MS: 10_000,
} as const;

export type SttErrorCode =
  | "NOT_CONFIGURED"
  | "INVALID_REQUEST"
  | "AUTHENTICATION"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "OFFLINE"
  | "INVALID_RESPONSE"
  | "CANCELLED"
  | "CONNECTION_LOST"
  | "PROVIDER_ERROR";

export type SttProviderMode = "auto" | "deepgram" | "sherpa-local";

export interface SttConfiguration {
  configured: boolean;
  provider: string;
  maxSessionMs: number;
  mode?: SttProviderMode;
  deepgramConfigured?: boolean;
  localModelConfigured?: boolean;
  localModelDir?: string;
}
