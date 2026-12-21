export const STT_LIMITS = {
  MAX_TRANSCRIPT_CHARS: 2_000,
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

export type SttTrigger = "hotkey" | "island" | "landing-button";
export type SttStreamState = "connecting" | "listening" | "paused" | "stopping" | "stopped" | "error";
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

export interface SttElectronAPI {
  getSttConfiguration: () => Promise<SttConfiguration>;

  // Live streaming. Note: the manager emits the first "connecting" update synchronously
  // inside start(), so it can reach onSpeechStreamUpdate BEFORE startSpeechStream resolves with
  // its sessionId; listeners must accept an update whose sessionId they have not stored yet.
  startSpeechStream: (req: SttStreamStartRequest) => Promise<SttStreamStartResponse>;
  sendSpeechAudio: (sessionId: string, frame: ArrayBuffer) => void;
  stopSpeechStream: (sessionId: string) => Promise<SttStreamStopResponse>;
  cancelSpeechStream: (sessionId: string) => void;
  onSpeechStreamUpdate: (cb: (u: SttStreamUpdate) => void) => () => void;
}
