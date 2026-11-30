import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  aspectDistance,
  clamp,
  isLandmarkVisibleInFrame,
  midpoint,
} from "./pose-math.js";
import type { ExerciseTracker, GuidanceCode, PoseFrame, TrackerOutput } from "./types.js";

type ChestOpenPhase = "awaiting-close" | "ready" | "opening" | "open" | "closing";

const MIN_SHOULDER_SCALE = 0.04;

const CLOSED_WRIST_SPAN = 1.15;
const CLOSED_ELBOW_SPAN = 1.65;

const OPEN_WRIST_SPAN = 1.8;
const OPEN_MIN_WRIST_OUT = 0.82;
const OPEN_ELBOW_SPAN = 1.5;
const OPEN_MIN_ELBOW_OUT = 0.7;

const EXIT_OPEN_WRIST_SPAN = 1.55;
const EXIT_OPEN_MIN_WRIST_OUT = 0.7;
const EXIT_OPEN_ELBOW_SPAN = 1.35;
const EXIT_OPEN_MIN_ELBOW_OUT = 0.6;

const INITIAL_CLOSE_HOLD_MS = 250;
const OPEN_HOLD_MS = 220;
const CLOSE_DWELL_MS = 80;

/**
 * Counts bilateral W-shape / cactus chest-open reps at a desk.
 * Uses mirror-invariant outward spreads normalized by shoulder scale so raw
 * webcam and mirrored test landmark orderings behave identically.
 */
export class ChestOpenTracker implements ExerciseTracker {
  readonly id = "chest-open" as const;

  private phase: ChestOpenPhase = "awaiting-close";
  private reps = 0;
  private qualified = false;
  private openSinceMs: number | null = null;
  private closeSinceMs: number | null = null;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "awaiting-close";
    this.reps = 0;
    this.qualified = false;
    this.openSinceMs = null;
    this.closeSinceMs = null;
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
    if (!landmarks || landmarks.length <= POSE_INDEX.RIGHT_WRIST) {
      this.onGateFailure();
      return this.makeOutput("framing", "no-pose", 0, false, {});
    }

    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const leftElbow = landmarks[POSE_INDEX.LEFT_ELBOW];
    const rightElbow = landmarks[POSE_INDEX.RIGHT_ELBOW];
    const leftWrist = landmarks[POSE_INDEX.LEFT_WRIST];
    const rightWrist = landmarks[POSE_INDEX.RIGHT_WRIST];

    const safeAspect =
      Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0 ? frame.aspectRatio : 1;

    const shouldersOk =
      isLandmarkVisibleInFrame(leftShoulder, 0.6) &&
      isLandmarkVisibleInFrame(rightShoulder, 0.6);
    const elbowsOk =
      isLandmarkVisibleInFrame(leftElbow, 0.4) &&
      isLandmarkVisibleInFrame(rightElbow, 0.4);
    const scale =
      leftShoulder && rightShoulder
        ? aspectDistance(leftShoulder, rightShoulder, safeAspect)
        : 0;

    if (!shouldersOk || !elbowsOk || scale < MIN_SHOULDER_SCALE) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-shoulders", 0, false, { scale });
    }

    const wristsOk =
      isLandmarkVisibleInFrame(leftWrist, 0.45) &&
      isLandmarkVisibleInFrame(rightWrist, 0.45);
    if (!wristsOk) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-wrists", 0, false, { scale });
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const leftSign = Math.sign(leftShoulder.x - shoulderMid.x) || -1;
    const rightSign = Math.sign(rightShoulder.x - shoulderMid.x) || 1;

    const leftWristOut = ((leftWrist.x - shoulderMid.x) * leftSign * safeAspect) / scale;
    const rightWristOut = ((rightWrist.x - shoulderMid.x) * rightSign * safeAspect) / scale;
    const leftElbowOut = ((leftElbow.x - shoulderMid.x) * leftSign * safeAspect) / scale;
    const rightElbowOut = ((rightElbow.x - shoulderMid.x) * rightSign * safeAspect) / scale;

    const minWristOut = Math.min(leftWristOut, rightWristOut);
    const minElbowOut = Math.min(leftElbowOut, rightElbowOut);
    const wristSpanRatio = aspectDistance(leftWrist, rightWrist, safeAspect) / scale;
    const elbowSpanRatio = aspectDistance(leftElbow, rightElbow, safeAspect) / scale;
    const openRatio = clamp(
      (wristSpanRatio - CLOSED_WRIST_SPAN) / (OPEN_WRIST_SPAN - CLOSED_WRIST_SPAN),
      0,
      1.35,
    );

    const wristTop = shoulderMid.y - 1.05 * scale;
    const wristBottom = shoulderMid.y + 0.75 * scale;
    const elbowTop = shoulderMid.y - 0.45 * scale;
    const elbowBottom = shoulderMid.y + 0.95 * scale;

    const wristsInBand =
      leftWrist.y >= wristTop &&
      leftWrist.y <= wristBottom &&
      rightWrist.y >= wristTop &&
      rightWrist.y <= wristBottom;
    const elbowsInBand =
      leftElbow.y >= elbowTop &&
      leftElbow.y <= elbowBottom &&
      rightElbow.y >= elbowTop &&
      rightElbow.y <= elbowBottom;
    const armsInBand = wristsInBand && elbowsInBand;

    const isClosed =
      armsInBand &&
      wristSpanRatio <= CLOSED_WRIST_SPAN &&
      elbowSpanRatio <= CLOSED_ELBOW_SPAN;
    const isOpen =
      armsInBand &&
      wristSpanRatio >= OPEN_WRIST_SPAN &&
      minWristOut >= OPEN_MIN_WRIST_OUT &&
      elbowSpanRatio >= OPEN_ELBOW_SPAN &&
      minElbowOut >= OPEN_MIN_ELBOW_OUT;
    const exitOpen =
      !armsInBand ||
      wristSpanRatio < EXIT_OPEN_WRIST_SPAN ||
      minWristOut < EXIT_OPEN_MIN_WRIST_OUT ||
      elbowSpanRatio < EXIT_OPEN_ELBOW_SPAN ||
      minElbowOut < EXIT_OPEN_MIN_ELBOW_OUT;

    if (this.phase !== "awaiting-close" && !armsInBand) {
      this.openSinceMs = null;
      this.closeSinceMs = null;
      if (this.phase === "open") {
        this.phase = this.qualified ? "closing" : "ready";
      }
      return this.makeOutput("framing", "chest-lift-arms", 0, false, {
        scale,
        wristSpanRatio,
        elbowSpanRatio,
        minWristOut,
        minElbowOut,
        openRatio,
        targetOutRatio: 0.9,
        closeOutRatio: 0.55,
        holdProgress: 0,
        calibrationProgress: 1,
        qualified: this.qualified ? 1 : 0,
      });
    }

    let repCompleted = false;

    switch (this.phase) {
      case "awaiting-close": {
        if (isClosed) {
          if (this.closeSinceMs === null) {
            this.closeSinceMs = t;
          }
          if (t - this.closeSinceMs >= INITIAL_CLOSE_HOLD_MS) {
            this.phase = "ready";
            this.closeSinceMs = null;
          }
        } else {
          this.closeSinceMs = null;
        }
        break;
      }

      case "ready": {
        if (isOpen) {
          this.phase = "open";
          this.openSinceMs = t;
          this.qualified = false;
        } else if (!isClosed) {
          this.phase = "opening";
        }
        break;
      }

      case "opening": {
        if (isOpen) {
          this.phase = "open";
          this.openSinceMs = t;
          this.qualified = false;
        } else if (isClosed) {
          this.phase = "ready";
        }
        break;
      }

      case "open": {
        if (exitOpen) {
          if (this.qualified) {
            this.phase = "closing";
            this.closeSinceMs = isClosed ? t : null;
          } else {
            this.phase = isClosed ? "ready" : "opening";
            this.openSinceMs = null;
          }
        } else if (
          !this.qualified &&
          this.openSinceMs !== null &&
          t - this.openSinceMs >= OPEN_HOLD_MS
        ) {
          this.qualified = true;
        }
        break;
      }

      case "closing": {
        if (isOpen) {
          this.phase = "open";
          this.openSinceMs = t;
          this.closeSinceMs = null;
          this.qualified = false;
        } else if (isClosed) {
          if (this.closeSinceMs === null) {
            this.closeSinceMs = t;
          }
          if (t - this.closeSinceMs >= CLOSE_DWELL_MS) {
            this.reps += 1;
            repCompleted = true;
            this.qualified = false;
            this.openSinceMs = null;
            this.closeSinceMs = null;
            this.phase = "ready";
          }
        } else {
          this.closeSinceMs = null;
        }
        break;
      }
    }

    const calibrationProgress =
      this.phase === "awaiting-close"
        ? this.closeSinceMs !== null
          ? clamp((t - this.closeSinceMs) / INITIAL_CLOSE_HOLD_MS, 0, 1)
          : 0
        : 1;

    const holdProgress =
      this.phase === "open"
        ? this.qualified
          ? 1
          : this.openSinceMs !== null
            ? clamp((t - this.openSinceMs) / OPEN_HOLD_MS, 0, 1)
            : 0
        : 0;

    const progress =
      this.phase === "awaiting-close" || this.phase === "closing"
        ? 0
        : this.phase === "open"
          ? 1
          : clamp(openRatio, 0, 1);

    return this.makeOutput(
      this.phase,
      this.getGuidance(),
      progress,
      true,
      {
        scale,
        wristSpanRatio,
        elbowSpanRatio,
        minWristOut,
        minElbowOut,
        openRatio,
        targetOutRatio: 0.9,
        closeOutRatio: 0.55,
        holdProgress,
        calibrationProgress,
        qualified: this.qualified ? 1 : 0,
      },
      repCompleted,
    );
  }

  private onGateFailure(): void {
    this.openSinceMs = null;
    this.closeSinceMs = null;
    if (this.phase === "open") {
      this.phase = this.qualified ? "closing" : "ready";
    }
  }

  private getGuidance(): GuidanceCode {
    switch (this.phase) {
      case "awaiting-close":
        return "chest-start";
      case "ready":
      case "opening":
        return "chest-open";
      case "open":
        return this.qualified ? "chest-close" : "chest-hold";
      case "closing":
        return "chest-close";
    }
  }

  private makeOutput(
    phase: string,
    guidance: GuidanceCode,
    progress: number,
    gateOk: boolean,
    metrics: Record<string, number>,
    repCompleted = false,
  ): TrackerOutput {
    return {
      reps: this.reps,
      repCompleted,
      phase,
      guidance,
      progress,
      gateOk,
      metrics,
    };
  }
}
