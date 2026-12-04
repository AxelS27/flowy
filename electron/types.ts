import { SttConfiguration, SttTranscribeRequest, SttTranscribeResponse } from "./backend/stt/types";
import type { SttStreamUpdate } from "./backend/stt/streamTypes";
import type { SttStreamStartRequest, SttStreamStartResponse, SttStreamStopResponse } from "./backend/stt/sttStreamManager";

export type ActionType = "audio" | "app" | "web" | "powershell" | "focus" | "file" | "clipboard" | "utility" | "system";
export type RoutineColor = "strawberry" | "mint" | "sunny" | "blueberry" | "grape";
export type RoutineCategory = "work" | "gaming" | "study" | "chill" | "system";

export interface RoutineStep {
  id: string;
  type: ActionType;
  title: string;
  subtitle?: string;
  param: string;
  /** Stable action identifier. Older routines are resolved by type/title. */
  action?: string;
  secondaryParam?: string;
  proScript?: string;
  delayMs?: number;
}

export interface Routine {
  id: string;
  name: string;
  category?: RoutineCategory;
  icon: string;
  color: RoutineColor;
  description?: string;
  triggers: string[];
  steps: RoutineStep[];
  enabled: boolean;
  streakCount?: number;
  lastRun?: string;
}

export interface IslandStatusData {
  isBusy: boolean;
  routine?: Routine;
}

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