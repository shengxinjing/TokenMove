import type { Landmark, NormalizedLandmark } from "@mediapipe/tasks-vision";

export type ExerciseId = "overhead-reach" | "squat" | "shoulder-shrug" | "neck-write";

export type GuidanceCode =
  | "no-pose"
  | "frame-shoulders"
  | "frame-wrists"
  | "frame-legs"
  | "frame-head"
  | "relax-arms"
  | "keep-head"
  | "start-rest"
  | "start-stand"
  | "raise-arms"
  | "hold"
  | "lower-arms"
  | "squat-down"
  | "squat-deeper"
  | "stand-up"
  | "stand-tall"
  | "shrug-ready"
  | "shrug-up"
  | "shrug-hold"
  | "shrug-down"
  | "neck-center"
  | "neck-write"
  | "neck-done";

export interface PoseFrame {
  landmarks: readonly NormalizedLandmark[] | null;
  worldLandmarks: readonly Landmark[] | null;
  timestampMs: number;
  aspectRatio: number;
}

export interface TrackerOutput {
  reps: number;
  repCompleted: boolean;
  phase: string;
  guidance: GuidanceCode | null;
  progress: number;
  gateOk: boolean;
  metrics: Readonly<Record<string, number>>;
}

export interface ExerciseTracker {
  readonly id: ExerciseId;
  update(frame: PoseFrame): TrackerOutput;
  reset(): void;
}
