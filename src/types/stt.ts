export const STT_LIMITS = {
  MAX_AUDIO_BYTES: 5 * 1024 * 1024,
  MAX_DURATION_MS: 30_000,
  PROVIDER_TIMEOUT_MS: 15_000,
  MAX_TRANSCRIPT_CHARS: 2_000,
} as const;

export const STT_ALLOWED_MIME_TYPES = [
  "audio/webm",
  "audio/webm;codecs=opus",
  "audio/ogg",
  "audio/ogg;codecs=opus",
  "audio/wav",
  "audio/mp4",
] as const;

export type SttAllowedMimeType = (typeof STT_ALLOWED_MIME_TYPES)[number];

export type SttErrorCode =
  | "NOT_CONFIGURED"
  | "INVALID_REQUEST"
  | "AUTHENTICATION"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "OFFLINE"
  | "INVALID_RESPONSE"
  | "CANCELLED"
  | "PROVIDER_ERROR";

export interface SttConfiguration {
  configured: boolean;
  provider: string;
  maxDurationMs: number;
  maxAudioBytes: number;
  maxSessionMs: number;
}

export interface SttTranscribeRequest {
  requestId: string;
  audioBase64: string;
  mimeType: string;
  language?: string;
}

export type SttTranscribeResponse =
  | {
      ok: true;
      requestId: string;
      text: string;
    }
  | {
      ok: false;
      requestId: string;
      code: SttErrorCode;
      error: string;
    };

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
  transcribeSpeech: (request: SttTranscribeRequest) => Promise<SttTranscribeResponse>;
  cancelSpeechTranscribe: (requestId: string) => void;

  // Live streaming. Note: the manager emits the first "connecting" update synchronously
  // inside start(), so it can reach onSpeechStreamUpdate BEFORE startSpeechStream resolves with
  // its sessionId; listeners must accept an update whose sessionId they have not stored yet.
  startSpeechStream: (req: SttStreamStartRequest) => Promise<SttStreamStartResponse>;
  sendSpeechAudio: (sessionId: string, frame: ArrayBuffer) => void;
  stopSpeechStream: (sessionId: string) => Promise<SttStreamStopResponse>;
  cancelSpeechStream: (sessionId: string) => void;
  onSpeechStreamUpdate: (cb: (u: SttStreamUpdate) => void) => () => void;
}

export type SttUiStatus =
  | "idle"
  | "requesting-permission"
  | "recording"
  | "transcribing"
  | "error";