import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  aspectDistance,
  clamp,
  isLandmarkVisibleInFrame,
} from "./pose-math.js";
import type { ExerciseTracker, GuidanceCode, PoseFrame, TrackerOutput } from "./types.js";

type NeckTiltPhase = "calibrating" | "ready" | "tilting" | "holding" | "returning";
type TiltSide = "left" | "right";
type FaceSource = "eyes" | "ears";

const MIN_SHOULDER_SCALE = 0.04;
const CALIBRATION_HOLD_MS = 400;
const CALIBRATION_ANGLE_DRIFT_DEG = 3;
const CALIBRATION_SCALE_DRIFT = 0.15;
const SHOULDER_LEVEL_LIMIT_DEG = 11;

const TILT_ENTER_DEG = 15;
const TILT_EXIT_DEG = 10;
const CENTER_RETURN_DEG = 6;
const HOLD_DURATION_MS = 650;
const CENTER_DWELL_MS = 120;

interface FacePair {
  readonly a: NormalizedLandmark;
  readonly b: NormalizedLandmark;
  readonly source: FaceSource;
}

/**
 * Counts gentle alternating ear-to-shoulder neck lateral tilts in mirrored
 * screen space while verifying shoulders stay level.
 */
export class NeckTiltTracker implements ExerciseTracker {
  readonly id = "neck-tilt" as const;

  private phase: NeckTiltPhase = "calibrating";
  private targetSide: TiltSide = "left";
  private reps = 0;
  private calibrated = false;
  private calibratedSource: FaceSource | null = null;
  private calibratingSinceMs: number | null = null;
  private anchorNeckRollDeg = 0;
  private anchorShoulderRollDeg = 0;
  private anchorScale = 0;
  private calibSampleCount = 0;
  private calibNeckRollSum = 0;
  private calibShoulderRollSum = 0;
  private baselineNeckRollDeg = 0;
  private baselineShoulderRollDeg = 0;
  private holdSinceMs: number | null = null;
  private centerSinceMs: number | null = null;
  private qualified = false;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "calibrating";
    this.targetSide = "left";
    this.reps = 0;
    this.calibrated = false;
    this.calibratedSource = null;
    this.clearCalibrationWindow();
    this.baselineNeckRollDeg = 0;
    this.baselineShoulderRollDeg = 0;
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
    if (!landmarks || landmarks.length <= POSE_INDEX.RIGHT_SHOULDER) {
      this.onGateFailure();
      return this.makeOutput("framing", "no-pose", 0, false, {});
    }

    const safeAspect =
      Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0 ? frame.aspectRatio : 1;

    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const shouldersOk =
      isLandmarkVisibleInFrame(leftShoulder, 0.55) &&
      isLandmarkVisibleInFrame(rightShoulder, 0.55);
    const shoulderScale =
      leftShoulder && rightShoulder
        ? aspectDistance(leftShoulder, rightShoulder, safeAspect)
        : 0;

    const facePair = this.selectFacePair(landmarks, safeAspect);

    if (!shouldersOk || shoulderScale < MIN_SHOULDER_SCALE || !facePair) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-head", 0, false, { shoulderScale });
    }

    const sx = (p: Pick<NormalizedLandmark, "x">): number => (1 - p.x) * safeAspect;
    const sy = (p: Pick<NormalizedLandmark, "y">): number => p.y;

    const faceFirstIsLeft = sx(facePair.a) <= sx(facePair.b);
    const screenLeftFace = faceFirstIsLeft ? facePair.a : facePair.b;
    const screenRightFace = faceFirstIsLeft ? facePair.b : facePair.a;

    const shoulderLeftIsScreenLeft = sx(leftShoulder) <= sx(rightShoulder);
    const screenLeftShoulder = shoulderLeftIsScreenLeft ? leftShoulder : rightShoulder;
    const screenRightShoulder = shoulderLeftIsScreenLeft ? rightShoulder : leftShoulder;

    const headRollDeg =
      (Math.atan2(
        sy(screenRightFace) - sy(screenLeftFace),
        Math.max(1e-5, sx(screenRightFace) - sx(screenLeftFace)),
      ) *
        180) /
      Math.PI;

    const shoulderRollDeg =
      (Math.atan2(
        sy(screenRightShoulder) - sy(screenLeftShoulder),
        Math.max(1e-5, sx(screenRightShoulder) - sx(screenLeftShoulder)),
      ) *
        180) /
      Math.PI;

    const relativeNeckRollDeg = headRollDeg - shoulderRollDeg;

    if (!this.calibrated) {
      const isLevel =
        Math.abs(headRollDeg) <= 10 &&
        Math.abs(relativeNeckRollDeg) <= 10 &&
        Math.abs(shoulderRollDeg) <= 10;
      let calibrationProgress = 0;

      if (!isLevel) {
        this.calibratedSource = facePair.source;
        this.clearCalibrationWindow();
      } else if (
        this.calibratingSinceMs === null ||
        this.calibratedSource !== facePair.source ||
        this.anchorScale < MIN_SHOULDER_SCALE
      ) {
        this.calibratedSource = facePair.source;
        this.startCalibrationWindow(
          t,
          relativeNeckRollDeg,
          shoulderRollDeg,
          shoulderScale,
        );
      } else {
        const neckDrift = Math.abs(relativeNeckRollDeg - this.anchorNeckRollDeg);
        const shoulderDrift = Math.abs(shoulderRollDeg - this.anchorShoulderRollDeg);
        const scaleDrift =
          Math.abs(shoulderScale - this.anchorScale) / this.anchorScale;

        if (
          neckDrift > CALIBRATION_ANGLE_DRIFT_DEG ||
          shoulderDrift > CALIBRATION_ANGLE_DRIFT_DEG ||
          scaleDrift > CALIBRATION_SCALE_DRIFT
        ) {
          this.startCalibrationWindow(
            t,
            relativeNeckRollDeg,
            shoulderRollDeg,
            shoulderScale,
          );
        } else {
          this.calibSampleCount += 1;
          this.calibNeckRollSum += relativeNeckRollDeg;
          this.calibShoulderRollSum += shoulderRollDeg;
          calibrationProgress = clamp(
            (t - this.calibratingSinceMs) / CALIBRATION_HOLD_MS,
            0,
            1,
          );
          if (t - this.calibratingSinceMs >= CALIBRATION_HOLD_MS) {
            this.calibrated = true;
            this.baselineNeckRollDeg =
              this.calibSampleCount > 0
                ? this.calibNeckRollSum / this.calibSampleCount
                : relativeNeckRollDeg;
            this.baselineShoulderRollDeg =
              this.calibSampleCount > 0
                ? this.calibShoulderRollSum / this.calibSampleCount
                : shoulderRollDeg;
            this.clearCalibrationWindow();
            this.phase = "ready";
          }
        }
      }

      if (!this.calibrated) {
        return this.makeOutput("calibrating", "neck-tilt-ready", 0, false, {
          targetSide: this.targetSide === "left" ? -1 : 1,
          neckRollDeg: 0,
          towardTargetRoll: 0,
          targetRollDeg: TILT_ENTER_DEG,
          shoulderRollDrift: 0,
          wrongSide: 0,
          holdProgress: 0,
          qualified: 0,
          calibrationProgress,
          shoulderScale,
        });
      }
    }

    const shoulderRollDrift = Math.abs(shoulderRollDeg - this.baselineShoulderRollDeg);
    const neckRollDeg = relativeNeckRollDeg - this.baselineNeckRollDeg;
    const dir = this.targetSide === "left" ? -1 : 1;
    const towardTargetRoll = neckRollDeg * dir;
    const isWrongSide = -towardTargetRoll >= 10;

    if (shoulderRollDrift > SHOULDER_LEVEL_LIMIT_DEG) {
      this.onGateFailure();
      return this.makeOutput("framing", "neck-tilt-keep-shoulders", 0, false, {
        targetSide: this.targetSide === "left" ? -1 : 1,
        neckRollDeg,
        towardTargetRoll,
        targetRollDeg: TILT_ENTER_DEG,
        shoulderRollDrift,
        wrongSide: isWrongSide ? 1 : 0,
        holdProgress: 0,
        qualified: this.qualified ? 1 : 0,
        calibrationProgress: 1,
        shoulderScale,
      });
    }

    const isTiltedToTarget = towardTargetRoll >= TILT_ENTER_DEG;
    const exitTilt = towardTargetRoll < TILT_EXIT_DEG;
    const isCentered = Math.abs(neckRollDeg) <= CENTER_RETURN_DEG;

    let repCompleted = false;

    switch (this.phase) {
      case "ready":
      case "tilting": {
        if (isTiltedToTarget) {
          this.phase = "holding";
          this.holdSinceMs = t;
          this.qualified = false;
        } else if (towardTargetRoll >= 5) {
          this.phase = "tilting";
        } else if (isCentered) {
          this.phase = "ready";
        }
        break;
      }

      case "holding": {
        if (exitTilt) {
          if (this.qualified) {
            this.phase = "returning";
            this.holdSinceMs = null;
            this.centerSinceMs = isCentered ? t : null;
          } else {
            this.phase = isCentered ? "ready" : "tilting";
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
          : clamp(towardTargetRoll / TILT_ENTER_DEG, 0, 1);

    return this.makeOutput(
      this.phase,
      this.getGuidance(isWrongSide),
      progress,
      true,
      {
        targetSide: this.targetSide === "left" ? -1 : 1,
        neckRollDeg,
        towardTargetRoll,
        targetRollDeg: TILT_ENTER_DEG,
        shoulderRollDrift,
        wrongSide: isWrongSide ? 1 : 0,
        holdProgress,
        qualified: this.qualified ? 1 : 0,
        calibrationProgress: 1,
        shoulderScale,
      },
      repCompleted,
    );
  }

  private selectFacePair(
    landmarks: readonly NormalizedLandmark[],
    safeAspect: number,
  ): FacePair | null {
    const leftEye = landmarks[POSE_INDEX.LEFT_EYE];
    const rightEye = landmarks[POSE_INDEX.RIGHT_EYE];
    const eyesPair: FacePair | null =
      leftEye &&
      rightEye &&
      isLandmarkVisibleInFrame(leftEye, 0.5) &&
      isLandmarkVisibleInFrame(rightEye, 0.5) &&
      aspectDistance(leftEye, rightEye, safeAspect) >= 0.02
        ? { a: leftEye, b: rightEye, source: "eyes" }
        : null;

    const leftEar = landmarks[POSE_INDEX.LEFT_EAR];
    const rightEar = landmarks[POSE_INDEX.RIGHT_EAR];
    const earsPair: FacePair | null =
      leftEar &&
      rightEar &&
      isLandmarkVisibleInFrame(leftEar, 0.5) &&
      isLandmarkVisibleInFrame(rightEar, 0.5) &&
      aspectDistance(leftEar, rightEar, safeAspect) >= 0.03
        ? { a: leftEar, b: rightEar, source: "ears" }
        : null;

    if (this.calibrated && this.calibratedSource === "ears") {
      return earsPair ?? eyesPair;
    }
    return eyesPair ?? earsPair;
  }

  private clearCalibrationWindow(): void {
    this.calibratingSinceMs = null;
    this.anchorNeckRollDeg = 0;
    this.anchorShoulderRollDeg = 0;
    this.anchorScale = 0;
    this.calibSampleCount = 0;
    this.calibNeckRollSum = 0;
    this.calibShoulderRollSum = 0;
  }

  private startCalibrationWindow(
    t: number,
    neckRollDeg: number,
    shoulderRollDeg: number,
    shoulderScale: number,
  ): void {
    this.calibratingSinceMs = t;
    this.anchorNeckRollDeg = neckRollDeg;
    this.anchorShoulderRollDeg = shoulderRollDeg;
    this.anchorScale = shoulderScale;
    this.calibSampleCount = 1;
    this.calibNeckRollSum = neckRollDeg;
    this.calibShoulderRollSum = shoulderRollDeg;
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

  private getGuidance(isWrongSide: boolean): GuidanceCode {
    switch (this.phase) {
      case "calibrating":
        return "neck-tilt-ready";
      case "ready":
      case "tilting":
        if (isWrongSide) {
          return "neck-tilt-wrong-side";
        }
        return this.targetSide === "left" ? "neck-tilt-left" : "neck-tilt-right";
      case "holding":
        return this.qualified ? "neck-tilt-center" : "neck-tilt-hold";
      case "returning":
        return "neck-tilt-center";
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
