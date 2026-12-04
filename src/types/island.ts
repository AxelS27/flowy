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

export interface IslandDimensions {
  width: number;
  height: number;
  borderRadius: number;
}
