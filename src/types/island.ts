export type IslandState =
  | "idle"
  | "listening"
  | "thinking"
  | "ambiguous"
  | "executing"
  | "completed"
  | "failed"
  | "paused"
  | "voice-error";

/** Live speech text shown in the Island: settled words plus the still-changing partial. */
export interface IslandTranscript {
  finalText: string;
  interimText: string;
}

export interface IslandDimensions {
  width: number;
  height: number;
  borderRadius: number;
}
