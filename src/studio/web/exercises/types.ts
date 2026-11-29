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

export type NeckSector = "L" | "R" | "U" | "D" | "UL" | "UR" | "DL" | "DR";

export type NeckStrokeId = "heng" | "shu" | "pie" | "na";

export interface NeckWriteVisualState {
  readonly phase: "framing" | "calibrating" | "writing" | "centering";
  readonly cursorX: number;
  readonly cursorY: number;
  readonly cursorValid: boolean;
  readonly holdProgress: number;
  readonly visitedSectors: readonly NeckSector[];
  readonly newlyRecognizedSector: NeckSector | null;
  readonly activeSector: NeckSector | null;
  readonly nextSector: NeckSector | null;
  readonly completedStrokes: readonly NeckStrokeId[];
  readonly newlyCompletedStroke: NeckStrokeId | null;
  readonly centerRadius: number;
}

export interface TrackerOutput {
  reps: number;
  repCompleted: boolean;
  phase: string;
  guidance: GuidanceCode | null;
  progress: number;
  gateOk: boolean;
  metrics: Readonly<Record<string, number>>;
  neckWrite?: NeckWriteVisualState;
}

export interface ExerciseTracker {
  readonly id: ExerciseId;
  update(frame: PoseFrame): TrackerOutput;
  reset(): void;
}
