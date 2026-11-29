import type { Landmark } from "@mediapipe/tasks-vision";
import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  angle3D,
  clamp,
  isLandmarkVisibleInFrame,
  isWorldLandmarkVisible,
  midpoint,
} from "./pose-math.js";
import type { ExerciseTracker, GuidanceCode, PoseFrame, TrackerOutput } from "./types.js";

type ActivePhase = "standing" | "descending" | "bottom" | "ascending";

const CALIBRATION_HOLD_MS = 500;
const MIN_ANKLE_HIP_DISTANCE_Y = 0.05;
const MIN_CALIBRATION_ANKLE_HIP_DISTANCE_Y = 0.15;
const MIN_CALIBRATION_KNEE_ANGLE = 150;
const DESCEND_HOLD_MS = 120;
const STANDING_HOLD_MS = 80;
const STANDING_DEPTH = 0.08;
const ASCEND_DEPTH = 0.2;

export class SquatTracker implements ExerciseTracker {
  readonly id = "squat" as const;

  private calibrated = false;
  private calibratingSinceMs: number | null = null;
  private baselineHipMidY = 0;
  private baselineAnkleHipDistanceY = 0;

  private activePhase: ActivePhase = "standing";
  private reps = 0;
  private reachedBottom = false;
  private descendingSinceMs: number | null = null;
  private standingSinceMs: number | null = null;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.calibrated = false;
    this.calibratingSinceMs = null;
    this.baselineHipMidY = 0;
    this.baselineAnkleHipDistanceY = 0;
    this.activePhase = "standing";
    this.reps = 0;
    this.reachedBottom = false;
    this.descendingSinceMs = null;
    this.standingSinceMs = null;
    this.lastTimestampMs = null;
  }

  update(frame: PoseFrame): TrackerOutput {
    const t = frame.timestampMs;
    if (
      this.lastTimestampMs !== null &&
      (t < this.lastTimestampMs || t - this.lastTimestampMs > MAX_FRAME_GAP_MS)
    ) {
      this.onGateFailure();
    }
    this.lastTimestampMs = t;

    const landmarks = frame.landmarks;
    if (!landmarks || landmarks.length <= POSE_INDEX.RIGHT_ANKLE) {
      this.onGateFailure();
      return {
        reps: this.reps,
        repCompleted: false,
        phase: "framing",
        guidance: "no-pose",
        progress: 0,
        gateOk: false,
        metrics: {},
      };
    }

    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const leftHip = landmarks[POSE_INDEX.LEFT_HIP];
    const rightHip = landmarks[POSE_INDEX.RIGHT_HIP];
    const leftKnee = landmarks[POSE_INDEX.LEFT_KNEE];
    const rightKnee = landmarks[POSE_INDEX.RIGHT_KNEE];
    const leftAnkle = landmarks[POSE_INDEX.LEFT_ANKLE];
    const rightAnkle = landmarks[POSE_INDEX.RIGHT_ANKLE];

    const shouldersOk =
      isLandmarkVisibleInFrame(leftShoulder, 0.5) &&
      isLandmarkVisibleInFrame(rightShoulder, 0.5);
    const hipsOk =
      isLandmarkVisibleInFrame(leftHip, 0.55) &&
      isLandmarkVisibleInFrame(rightHip, 0.55);
    const kneesOk =
      isLandmarkVisibleInFrame(leftKnee, 0.55) &&
      isLandmarkVisibleInFrame(rightKnee, 0.55);
    const anklesOk =
      isLandmarkVisibleInFrame(leftAnkle, 0.55) &&
      isLandmarkVisibleInFrame(rightAnkle, 0.55);

    if (!shouldersOk || !hipsOk || !kneesOk || !anklesOk) {
      this.onGateFailure();
      return {
        reps: this.reps,
        repCompleted: false,
        phase: "framing",
        guidance: "frame-legs",
        progress: 0,
        gateOk: false,
        metrics: {
          depth: 0,
        },
      };
    }

    const hipMidY = midpoint(leftHip, rightHip).y;
    const ankleMidY = midpoint(leftAnkle, rightAnkle).y;
    const ankleHipDistanceY = ankleMidY - hipMidY;
    const worldKnees = computeWorldKneeAngles(frame.worldLandmarks);

    if (!this.calibrated) {
      const legsExtendedEnough =
        ankleHipDistanceY >= MIN_CALIBRATION_ANKLE_HIP_DISTANCE_Y;
      const standingAngleOk = areVisibleKneesStraight(worldKnees);

      if (!legsExtendedEnough || !standingAngleOk) {
        this.calibratingSinceMs = null;
      } else {
        if (this.calibratingSinceMs === null) {
          this.calibratingSinceMs = t;
        }
        if (t - this.calibratingSinceMs >= CALIBRATION_HOLD_MS) {
          this.calibrated = true;
          this.baselineHipMidY = hipMidY;
          this.baselineAnkleHipDistanceY = ankleHipDistanceY;
          this.activePhase = "standing";
          this.reachedBottom = false;
          this.descendingSinceMs = null;
          this.standingSinceMs = null;
        }
      }

      if (!this.calibrated) {
        return {
          reps: this.reps,
          repCompleted: false,
          phase: "calibrating",
          guidance: "start-stand",
          progress: 0,
          gateOk: false,
          metrics: {
            ankleHipDistanceY,
          },
        };
      }
    }

    // If the user stands taller/straighter than the captured baseline, update
    // the baseline leg span so depth is measured from a real standing pose.
    if (
      ankleHipDistanceY > this.baselineAnkleHipDistanceY &&
      areVisibleKneesStraight(worldKnees)
    ) {
      this.baselineHipMidY = hipMidY;
      this.baselineAnkleHipDistanceY = Math.max(
        MIN_ANKLE_HIP_DISTANCE_Y,
        ankleHipDistanceY,
      );
    }

    const depth = clamp(
      (this.baselineAnkleHipDistanceY - ankleHipDistanceY) /
        this.baselineAnkleHipDistanceY,
      0,
      1,
    );

    const kneesContradictSquat =
      worldKnees !== null && worldKnees.maxVisible >= MIN_CALIBRATION_KNEE_ANGLE;
    const isDescend =
      !kneesContradictSquat &&
      (depth >= 0.1 ||
        (worldKnees !== null &&
          worldKnees.bothVisible &&
          worldKnees.maxVisible <= 125));
    const isBottom =
      !kneesContradictSquat &&
      (depth >= 0.22 ||
        (worldKnees !== null &&
          worldKnees.bothVisible &&
          worldKnees.maxVisible <= 110));
    const isAscend =
      !isBottom &&
      (depth <= ASCEND_DEPTH ||
        (worldKnees !== null &&
          worldKnees.bothVisible &&
          worldKnees.minVisible >= 125));
    const isStanding =
      depth <= STANDING_DEPTH && areVisibleKneesStraight(worldKnees);

    let repCompleted = false;

    switch (this.activePhase) {
      case "standing": {
        this.standingSinceMs = null;
        if (isDescend) {
          if (this.descendingSinceMs === null) {
            this.descendingSinceMs = t;
          }
          if (t - this.descendingSinceMs >= DESCEND_HOLD_MS) {
            this.activePhase = "descending";
            this.descendingSinceMs = null;
            if (isBottom) {
              this.activePhase = "bottom";
              this.reachedBottom = true;
            }
          }
        } else {
          this.descendingSinceMs = null;
        }
        break;
      }

      case "descending": {
        if (isBottom) {
          this.activePhase = "bottom";
          this.reachedBottom = true;
          this.standingSinceMs = null;
        } else if (isStanding) {
          if (this.standingSinceMs === null) {
            this.standingSinceMs = t;
          }
          if (t - this.standingSinceMs >= STANDING_HOLD_MS) {
            this.activePhase = "standing";
            this.reachedBottom = false;
            this.standingSinceMs = null;
            this.descendingSinceMs = null;
          }
        } else {
          this.standingSinceMs = null;
        }
        break;
      }

      case "bottom": {
        this.standingSinceMs = null;
        if (isAscend) {
          this.activePhase = "ascending";
        }
        break;
      }

      case "ascending": {
        if (isBottom) {
          this.activePhase = "bottom";
          this.standingSinceMs = null;
        } else if (isStanding) {
          if (this.standingSinceMs === null) {
            this.standingSinceMs = t;
          }
          if (t - this.standingSinceMs >= STANDING_HOLD_MS) {
            if (this.reachedBottom) {
              this.reps += 1;
              repCompleted = true;
            }
            this.activePhase = "standing";
            this.reachedBottom = false;
            this.standingSinceMs = null;
            this.descendingSinceMs = null;
          }
        } else {
          this.standingSinceMs = null;
        }
        break;
      }
    }

    const metrics: Record<string, number> = {
      depth,
      baselineHipMidY: this.baselineHipMidY,
      baselineAnkleHipDistanceY: this.baselineAnkleHipDistanceY,
      reachedBottom: this.reachedBottom ? 1 : 0,
    };
    if (worldKnees !== null) {
      metrics.worldKneeAngle = worldKnees.avgVisible;
      metrics.worldKneeMax = worldKnees.maxVisible;
    }

    return {
      reps: this.reps,
      repCompleted,
      phase: this.activePhase,
      guidance: this.getGuidance(),
      progress: depth,
      gateOk: true,
      metrics,
    };
  }

  private onGateFailure(): void {
    if (!this.calibrated) {
      this.calibratingSinceMs = null;
    }
    this.descendingSinceMs = null;
    this.standingSinceMs = null;
  }

  private getGuidance(): GuidanceCode {
    switch (this.activePhase) {
      case "standing":
        return "squat-down";
      case "descending":
        return "squat-deeper";
      case "bottom":
        return "stand-up";
      case "ascending":
        return "stand-tall";
    }
  }
}

interface WorldKneeAngles {
  left: number | null;
  right: number | null;
  maxVisible: number;
  minVisible: number;
  avgVisible: number;
  bothVisible: boolean;
}

function areVisibleKneesStraight(worldKnees: WorldKneeAngles | null): boolean {
  return (
    worldKnees === null ||
    worldKnees.minVisible >= MIN_CALIBRATION_KNEE_ANGLE
  );
}

function computeSideWorldKneeAngle(
  hip: Landmark | undefined,
  knee: Landmark | undefined,
  ankle: Landmark | undefined,
): number | null {
  if (
    !isWorldLandmarkVisible(hip, 0.4) ||
    !isWorldLandmarkVisible(knee, 0.4) ||
    !isWorldLandmarkVisible(ankle, 0.4)
  ) {
    return null;
  }
  return angle3D(hip, knee, ankle);
}

function computeWorldKneeAngles(
  worldLandmarks: readonly Landmark[] | null,
): WorldKneeAngles | null {
  if (!worldLandmarks || worldLandmarks.length === 0) {
    return null;
  }

  const left = computeSideWorldKneeAngle(
    worldLandmarks[POSE_INDEX.LEFT_HIP],
    worldLandmarks[POSE_INDEX.LEFT_KNEE],
    worldLandmarks[POSE_INDEX.LEFT_ANKLE],
  );
  const right = computeSideWorldKneeAngle(
    worldLandmarks[POSE_INDEX.RIGHT_HIP],
    worldLandmarks[POSE_INDEX.RIGHT_KNEE],
    worldLandmarks[POSE_INDEX.RIGHT_ANKLE],
  );

  const visible: number[] = [];
  if (left !== null) {
    visible.push(left);
  }
  if (right !== null) {
    visible.push(right);
  }
  if (visible.length === 0) {
    return null;
  }

  const maxVisible = Math.max(...visible);
  const minVisible = Math.min(...visible);
  const avgVisible =
    visible.reduce((sum, angle) => sum + angle, 0) / visible.length;

  return {
    left,
    right,
    maxVisible,
    minVisible,
    avgVisible,
    bothVisible: left !== null && right !== null,
  };
}
