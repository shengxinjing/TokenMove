import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  aspectDistance,
  clamp,
  getHeadReference,
  getVisibility,
  isLandmarkVisibleInFrame,
  midpoint,
} from "./pose-math.js";
import type { ExerciseTracker, GuidanceCode, PoseFrame, TrackerOutput } from "./types.js";

type SideBendPhase = "calibrating" | "ready" | "bending" | "holding" | "returning";
type BendSide = "left" | "right";

const MIN_SHOULDER_SCALE = 0.04;
const CALIBRATION_HOLD_MS = 400;
const CALIBRATION_SHOULDER_DRIFT_DEG = 3.5;
const CALIBRATION_SPINE_DRIFT_DEG = 4.5;
const CALIBRATION_SCALE_DRIFT = 0.15;

const BEND_ENTER_DEG = 12;
const MIN_SHOULDER_TILT_DEG = 8.5;
const MIN_SPINE_TILT_DEG = 10;

const BEND_EXIT_DEG = 8;
const EXIT_SHOULDER_TILT_DEG = 5.5;
const EXIT_SPINE_TILT_DEG = 6.5;

const CENTER_SHOULDER_DEG = 6;
const CENTER_SPINE_DEG = 7.5;

const HOLD_DURATION_MS = 650;
const CENTER_DWELL_MS = 120;

/**
 * Counts seated alternating left/right overhead side bends in mirrored screen
 * space so visual cues match the user's preview regardless of raw/mirrored
 * landmark x-ordering.
 */
export class SideBendTracker implements ExerciseTracker {
  readonly id = "side-bend" as const;

  private phase: SideBendPhase = "calibrating";
  private targetSide: BendSide = "left";
  private reps = 0;
  private calibrated = false;
  private calibratingSinceMs: number | null = null;
  private anchorShoulderTiltDeg = 0;
  private anchorSpineAngleDeg = 0;
  private anchorScale = 0;
  private calibSampleCount = 0;
  private calibShoulderTiltSum = 0;
  private calibSpineAngleSum = 0;
  private baselineShoulderTiltDeg = 0;
  private baselineSpineAngleDeg = 0;
  private holdSinceMs: number | null = null;
  private centerSinceMs: number | null = null;
  private qualified = false;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "calibrating";
    this.targetSide = "left";
    this.reps = 0;
    this.calibrated = false;
    this.clearCalibrationWindow();
    this.baselineShoulderTiltDeg = 0;
    this.baselineSpineAngleDeg = 0;
    this.holdSinceMs = null;
    this.centerSinceMs = null;
    this.qualified = false;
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

    const safeAspect =
      Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0 ? frame.aspectRatio : 1;

    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const shouldersOk =
      isLandmarkVisibleInFrame(leftShoulder, 0.6) &&
      isLandmarkVisibleInFrame(rightShoulder, 0.6);
    const headRef = getHeadReference(landmarks, safeAspect, 0.45);
    const shoulderScale =
      leftShoulder && rightShoulder
        ? aspectDistance(leftShoulder, rightShoulder, safeAspect)
        : 0;

    if (!shouldersOk || !headRef || shoulderScale < MIN_SHOULDER_SCALE) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-head", 0, false, { shoulderScale });
    }

    const sx = (p: Pick<NormalizedLandmark, "x">): number => (1 - p.x) * safeAspect;
    const sy = (p: Pick<NormalizedLandmark, "y">): number => p.y;

    const leftIsScreenLeft = sx(leftShoulder) <= sx(rightShoulder);
    const screenLeftShoulder = leftIsScreenLeft ? leftShoulder : rightShoulder;
    const screenRightShoulder = leftIsScreenLeft ? rightShoulder : leftShoulder;

    const shoulderTiltDeg =
      (Math.atan2(
        sy(screenRightShoulder) - sy(screenLeftShoulder),
        Math.max(1e-5, sx(screenRightShoulder) - sx(screenLeftShoulder)),
      ) *
        180) /
      Math.PI;

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const upperSpineAngleDeg =
      (Math.atan2(
        sx(headRef) - sx(shoulderMid),
        Math.max(0.02, sy(shoulderMid) - sy(headRef)),
      ) *
        180) /
      Math.PI;

    const screenLeftElbow = leftIsScreenLeft
      ? landmarks[POSE_INDEX.LEFT_ELBOW]
      : landmarks[POSE_INDEX.RIGHT_ELBOW];
    const screenLeftWrist = leftIsScreenLeft
      ? landmarks[POSE_INDEX.LEFT_WRIST]
      : landmarks[POSE_INDEX.RIGHT_WRIST];
    const screenRightElbow = leftIsScreenLeft
      ? landmarks[POSE_INDEX.RIGHT_ELBOW]
      : landmarks[POSE_INDEX.LEFT_ELBOW];
    const screenRightWrist = leftIsScreenLeft
      ? landmarks[POSE_INDEX.RIGHT_WRIST]
      : landmarks[POSE_INDEX.LEFT_WRIST];

    const isArmRaised = (
      elbow: NormalizedLandmark | undefined,
      wrist: NormalizedLandmark | undefined,
    ): boolean => {
      const wristRaised =
        wrist !== undefined &&
        getVisibility(wrist) >= 0.35 &&
        Number.isFinite(wrist.x) &&
        Number.isFinite(wrist.y) &&
        wrist.x >= -0.05 &&
        wrist.x <= 1.05 &&
        wrist.y >= -0.08 &&
        wrist.y <= 1.03 &&
        wrist.y <= shoulderMid.y - 0.1 * shoulderScale;
      if (wristRaised) {
        return true;
      }
      return (
        elbow !== undefined &&
        isLandmarkVisibleInFrame(elbow, 0.4) &&
        elbow.y <= shoulderMid.y + 0.06 * shoulderScale
      );
    };

    const outerArmRaised =
      this.targetSide === "left"
        ? isArmRaised(screenRightElbow, screenRightWrist)
        : isArmRaised(screenLeftElbow, screenLeftWrist);

    if (!this.calibrated) {
      const isUpright =
        Math.abs(shoulderTiltDeg) <= 10 && Math.abs(upperSpineAngleDeg) <= 12;
      let calibrationProgress = 0;

      if (!isUpright) {
        this.clearCalibrationWindow();
      } else if (
        this.calibratingSinceMs === null ||
        this.anchorScale < MIN_SHOULDER_SCALE
      ) {
        this.startCalibrationWindow(t, shoulderTiltDeg, upperSpineAngleDeg, shoulderScale);
      } else {
        const shoulderDrift = Math.abs(shoulderTiltDeg - this.anchorShoulderTiltDeg);
        const spineDrift = Math.abs(upperSpineAngleDeg - this.anchorSpineAngleDeg);
        const scaleDrift =
          Math.abs(shoulderScale - this.anchorScale) / this.anchorScale;

        if (
          shoulderDrift > CALIBRATION_SHOULDER_DRIFT_DEG ||
          spineDrift > CALIBRATION_SPINE_DRIFT_DEG ||
          scaleDrift > CALIBRATION_SCALE_DRIFT
        ) {
          this.startCalibrationWindow(t, shoulderTiltDeg, upperSpineAngleDeg, shoulderScale);
        } else {
          this.calibSampleCount += 1;
          this.calibShoulderTiltSum += shoulderTiltDeg;
          this.calibSpineAngleSum += upperSpineAngleDeg;
          calibrationProgress = clamp(
            (t - this.calibratingSinceMs) / CALIBRATION_HOLD_MS,
            0,
            1,
          );
          if (t - this.calibratingSinceMs >= CALIBRATION_HOLD_MS) {
            this.calibrated = true;
            this.baselineShoulderTiltDeg =
              this.calibSampleCount > 0
                ? this.calibShoulderTiltSum / this.calibSampleCount
                : shoulderTiltDeg;
            this.baselineSpineAngleDeg =
              this.calibSampleCount > 0
                ? this.calibSpineAngleSum / this.calibSampleCount
                : upperSpineAngleDeg;
            this.clearCalibrationWindow();
            this.phase = "ready";
          }
        }
      }

      if (!this.calibrated) {
        return this.makeOutput("calibrating", "side-bend-ready", 0, false, {
          targetSide: this.targetSide === "left" ? -1 : 1,
          bendDeg: 0,
          towardTargetBend: 0,
          targetBendDeg: BEND_ENTER_DEG,
          deltaShoulderTilt: 0,
          deltaSpineAngle: 0,
          armRaised: outerArmRaised ? 1 : 0,
          wrongSide: 0,
          holdProgress: 0,
          qualified: 0,
          calibrationProgress,
          shoulderScale,
        });
      }
    }

    const deltaShoulderTilt = shoulderTiltDeg - this.baselineShoulderTiltDeg;
    const deltaSpineAngle = upperSpineAngleDeg - this.baselineSpineAngleDeg;
    const bendDeg = 0.55 * deltaShoulderTilt + 0.45 * deltaSpineAngle;
    const dir = this.targetSide === "left" ? -1 : 1;
    const towardTargetBend = bendDeg * dir;
    const towardTargetShoulder = deltaShoulderTilt * dir;
    const towardTargetSpine = deltaSpineAngle * dir;

    const isBentToTarget =
      outerArmRaised &&
      towardTargetBend >= BEND_ENTER_DEG &&
      towardTargetShoulder >= MIN_SHOULDER_TILT_DEG &&
      towardTargetSpine >= MIN_SPINE_TILT_DEG;
    const exitBend =
      !outerArmRaised ||
      towardTargetBend < BEND_EXIT_DEG ||
      towardTargetShoulder < EXIT_SHOULDER_TILT_DEG ||
      towardTargetSpine < EXIT_SPINE_TILT_DEG;
    const isCentered =
      Math.abs(deltaShoulderTilt) <= CENTER_SHOULDER_DEG &&
      Math.abs(deltaSpineAngle) <= CENTER_SPINE_DEG;
    const isWrongSide = -towardTargetBend >= 10 && -towardTargetShoulder >= 7;
    const missingArmWhileBending =
      !outerArmRaised && towardTargetBend >= 9 && towardTargetShoulder >= 6.5;

    let repCompleted = false;

    switch (this.phase) {
      case "ready":
      case "bending": {
        if (isBentToTarget) {
          this.phase = "holding";
          this.holdSinceMs = t;
          this.qualified = false;
        } else if (towardTargetBend >= 5 || outerArmRaised) {
          this.phase = "bending";
        } else if (isCentered) {
          this.phase = "ready";
        }
        break;
      }

      case "holding": {
        if (exitBend) {
          if (this.qualified) {
            this.phase = "returning";
            this.holdSinceMs = null;
            this.centerSinceMs = isCentered ? t : null;
          } else {
            this.phase = isCentered ? "ready" : "bending";
            this.holdSinceMs = null;
          }
        } else if (
          !this.qualified &&
          this.holdSinceMs !== null &&
          t - this.holdSinceMs >= HOLD_DURATION_MS
        ) {
          this.qualified = true;
        }
        break;
      }

      case "returning": {
        if (isCentered) {
          if (this.centerSinceMs === null) {
            this.centerSinceMs = t;
          }
          if (t - this.centerSinceMs >= CENTER_DWELL_MS) {
            this.reps += 1;
            repCompleted = true;
            this.targetSide = this.targetSide === "left" ? "right" : "left";
            this.qualified = false;
            this.holdSinceMs = null;
            this.centerSinceMs = null;
            this.phase = "ready";
          }
        } else {
          this.centerSinceMs = null;
        }
        break;
      }

      case "calibrating": {
        break;
      }
    }

    const holdProgress =
      this.phase === "holding"
        ? this.qualified
          ? 1
          : this.holdSinceMs !== null
            ? clamp((t - this.holdSinceMs) / HOLD_DURATION_MS, 0, 1)
            : 0
        : 0;

    const progress =
      this.phase === "returning"
        ? 0
        : this.phase === "holding"
          ? 1
          : clamp(towardTargetBend / BEND_ENTER_DEG, 0, 1);

    return this.makeOutput(
      this.phase,
      this.getGuidance(isWrongSide, missingArmWhileBending),
      progress,
      true,
      {
        targetSide: this.targetSide === "left" ? -1 : 1,
        bendDeg,
        towardTargetBend,
        targetBendDeg: BEND_ENTER_DEG,
        deltaShoulderTilt,
        deltaSpineAngle,
        armRaised: outerArmRaised ? 1 : 0,
        wrongSide: isWrongSide ? 1 : 0,
        holdProgress,
        qualified: this.qualified ? 1 : 0,
        calibrationProgress: 1,
        shoulderScale,
      },
      repCompleted,
    );
  }

  private clearCalibrationWindow(): void {
    this.calibratingSinceMs = null;
    this.anchorShoulderTiltDeg = 0;
    this.anchorSpineAngleDeg = 0;
    this.anchorScale = 0;
    this.calibSampleCount = 0;
    this.calibShoulderTiltSum = 0;
    this.calibSpineAngleSum = 0;
  }

  private startCalibrationWindow(
    t: number,
    shoulderTiltDeg: number,
    spineAngleDeg: number,
    shoulderScale: number,
  ): void {
    this.calibratingSinceMs = t;
    this.anchorShoulderTiltDeg = shoulderTiltDeg;
    this.anchorSpineAngleDeg = spineAngleDeg;
    this.anchorScale = shoulderScale;
    this.calibSampleCount = 1;
    this.calibShoulderTiltSum = shoulderTiltDeg;
    this.calibSpineAngleSum = spineAngleDeg;
  }

  private onGateFailure(): void {
    this.holdSinceMs = null;
    this.centerSinceMs = null;
    if (!this.calibrated) {
      this.clearCalibrationWindow();
      this.phase = "calibrating";
      this.qualified = false;
    } else if (this.phase === "holding") {
      this.phase = this.qualified ? "returning" : "ready";
    }
  }

  private getGuidance(isWrongSide: boolean, missingArmWhileBending: boolean): GuidanceCode {
    switch (this.phase) {
      case "calibrating":
        return "side-bend-ready";
      case "ready":
      case "bending":
        if (isWrongSide) {
          return "side-bend-wrong-side";
        }
        if (missingArmWhileBending) {
          return "side-bend-raise-arm";
        }
        return this.targetSide === "left" ? "side-bend-left" : "side-bend-right";
      case "holding":
        return this.qualified ? "side-bend-center" : "side-bend-hold";
      case "returning":
        return "side-bend-center";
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
