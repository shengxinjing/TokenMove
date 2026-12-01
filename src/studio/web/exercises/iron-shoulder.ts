import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  aspectDistance,
  clamp,
  isLandmarkVisibleInFrame,
  midpoint,
} from "./pose-math.js";
import type {
  ExerciseTracker,
  GuidanceCode,
  PoseFrame,
  TrackerOutput,
} from "./types.js";

type IronShoulderPhase = "calibrating" | "ready" | "pop-up" | "drop-down";
type PeakMode = "both" | "left" | "right";

const MIN_SHOULDER_SCALE = 0.04;
const MIN_EFFECTIVE_SCALE = 0.12;
const SHOULDER_MIN_VISIBILITY = 0.5;

const CALIBRATION_HOLD_MS = 350;
const CALIBRATION_Y_DRIFT_RATIO = 0.1;
const CALIBRATION_TILT_Y_DRIFT = 0.12;
const CALIBRATION_SCALE_DRIFT = 0.2;

// Normalized against calibrated shoulder span so camera distance does not skew detection.
const UP_ENTER = 0.11;
const DOWN_ENTER = 0.045;
const MIN_STROKE_TRAVEL = 0.16;
const SINGLE_SHOULDER_WEIGHT = 0.85;

const UP_DEBOUNCE_MS = 40;
const DOWN_DEBOUNCE_MS = 40;
const CYCLE_COOLDOWN_MS = 160;
const COMBO_WINDOW_MS = 3200;

/**
 * Rhythmic Iron Shoulder ("铁山靠") tracker.
 *
 * Tracks the signature vertical shoulder pop cycle:
 *   1. Pop shoulder(s) UP above the calibrated baseline ("先往上顶"), then
 *   2. Drive shoulder(s) sharply DOWN past baseline ("再往下顶") -> +1 rep.
 *
 * Supports both front-facing (seated or standing) and 3/4 sideways stances
 * (only shoulder landmarks are required, no frontal face lock), and handles
 * both double-shoulder bounces and single-shoulder tilted pops while blocking
 * static tilted holds, shallow jitter, or staying slumped at the bottom.
 */
export class IronShoulderTracker implements ExerciseTracker {
  readonly id = "iron-shoulder" as const;

  private phase: IronShoulderPhase = "calibrating";
  private reps = 0;
  private combo = 0;
  private calibrated = false;
  private calibratingSinceMs: number | null = null;
  private anchorMidY = 0;
  private anchorTiltY = 0;
  private anchorScale = 0;
  private calibSampleCount = 0;
  private calibLeftYSum = 0;
  private calibRightYSum = 0;
  private calibScaleSum = 0;

  private baselineLeftY = 0.3;
  private baselineRightY = 0.3;
  private baselineMidY = 0.3;
  private baselineScale = 0.2;

  private peakMode: PeakMode | null = null;
  private peakLift = 0;
  private upSinceMs: number | null = null;
  private downSinceMs: number | null = null;
  private lastRepAtMs = -1;
  private cooldownUntilMs = 0;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "calibrating";
    this.reps = 0;
    this.combo = 0;
    this.calibrated = false;
    this.clearCalibrationWindow();
    this.baselineLeftY = 0.3;
    this.baselineRightY = 0.3;
    this.baselineMidY = 0.3;
    this.baselineScale = 0.2;
    this.peakMode = null;
    this.peakLift = 0;
    this.upSinceMs = null;
    this.downSinceMs = null;
    this.lastRepAtMs = -1;
    this.cooldownUntilMs = 0;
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
      Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0
        ? frame.aspectRatio
        : 1;

    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const shouldersOk =
      isLandmarkVisibleInFrame(leftShoulder, SHOULDER_MIN_VISIBILITY) &&
      isLandmarkVisibleInFrame(rightShoulder, SHOULDER_MIN_VISIBILITY);
    const scale =
      leftShoulder && rightShoulder
        ? aspectDistance(leftShoulder, rightShoulder, safeAspect)
        : 0;

    if (
      !shouldersOk ||
      !leftShoulder ||
      !rightShoulder ||
      scale < MIN_SHOULDER_SCALE
    ) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-shoulders", 0, false, {
        shoulderScale: scale,
      });
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const tiltY = leftShoulder.y - rightShoulder.y;

    if (!this.calibrated) {
      const anchorScale = Math.max(this.anchorScale, MIN_EFFECTIVE_SCALE);
      const stable =
        this.calibratingSinceMs !== null &&
        Math.abs(shoulderMid.y - this.anchorMidY) / anchorScale <=
          CALIBRATION_Y_DRIFT_RATIO &&
        Math.abs(tiltY - this.anchorTiltY) / anchorScale <=
          CALIBRATION_TILT_Y_DRIFT &&
        Math.abs(scale - this.anchorScale) / Math.max(this.anchorScale, 0.04) <=
          CALIBRATION_SCALE_DRIFT;

      if (!stable) {
        this.calibratingSinceMs = t;
        this.anchorMidY = shoulderMid.y;
        this.anchorTiltY = tiltY;
        this.anchorScale = scale;
        this.calibSampleCount = 1;
        this.calibLeftYSum = leftShoulder.y;
        this.calibRightYSum = rightShoulder.y;
        this.calibScaleSum = scale;
      } else {
        this.calibSampleCount += 1;
        this.calibLeftYSum += leftShoulder.y;
        this.calibRightYSum += rightShoulder.y;
        this.calibScaleSum += scale;
      }

      const calibElapsed = t - (this.calibratingSinceMs ?? t);
      const calibProgress = clamp(calibElapsed / CALIBRATION_HOLD_MS, 0, 1);

      if (calibElapsed >= CALIBRATION_HOLD_MS) {
        const count = Math.max(1, this.calibSampleCount);
        this.baselineLeftY = this.calibLeftYSum / count;
        this.baselineRightY = this.calibRightYSum / count;
        this.baselineMidY = (this.baselineLeftY + this.baselineRightY) * 0.5;
        this.baselineScale = Math.max(
          MIN_SHOULDER_SCALE,
          this.calibScaleSum / count,
        );
        this.calibrated = true;
        this.phase = "ready";
        this.clearCalibrationWindow();
      } else {
        this.phase = "calibrating";
        const previewScale = Math.max(scale, MIN_EFFECTIVE_SCALE);
        return this.makeOutput(
          "calibrating",
          "iron-shoulder-ready",
          calibProgress,
          true,
          {
            calibrationProgress: calibProgress,
            shoulderScale: scale,
            baselineMidY: shoulderMid.y,
            upTargetY: shoulderMid.y - UP_ENTER * previewScale,
            downTargetY: shoulderMid.y + DOWN_ENTER * previewScale,
            upProgress: 0,
            downProgress: 0,
            bumpProgress: 0,
            stage: 0,
            combo: this.combo,
          },
        );
      }
    }

    const effectiveScale = Math.max(this.baselineScale, MIN_EFFECTIVE_SCALE);
    const leftLift = (this.baselineLeftY - leftShoulder.y) / effectiveScale;
    const rightLift = (this.baselineRightY - rightShoulder.y) / effectiveScale;
    const midLift = (this.baselineMidY - shoulderMid.y) / effectiveScale;
    const maxSingleLift = Math.max(leftLift, rightLift);
    const upMetric = Math.max(midLift, maxSingleLift * SINGLE_SHOULDER_WEIGHT);

    const upTargetY = this.baselineMidY - UP_ENTER * effectiveScale;
    const downTargetY = this.baselineMidY + DOWN_ENTER * effectiveScale;

    if (this.lastRepAtMs >= 0 && t - this.lastRepAtMs > COMBO_WINDOW_MS) {
      this.combo = 0;
    }

    const baseMetrics = {
      shoulderScale: scale,
      effectiveScale,
      baselineMidY: this.baselineMidY,
      upTargetY,
      downTargetY,
      leftLift,
      rightLift,
      midLift,
      upMetric,
      shoulderTiltNorm: leftLift - rightLift,
      upThreshold: UP_ENTER,
      downThreshold: DOWN_ENTER,
      combo: this.combo,
    };

    // Stage 2: Already popped UP -> wait for decisive downward shoulder drive ("再往下顶").
    if (this.phase === "drop-down" && this.peakMode !== null) {
      // Track true peak if user continues rising slightly before snapping down.
      if (this.peakMode === "both") {
        this.peakLift = Math.max(this.peakLift, midLift);
      } else if (this.peakMode === "left") {
        if (midLift >= UP_ENTER && midLift >= this.peakLift) {
          this.peakMode = "both";
          this.peakLift = midLift;
        } else {
          this.peakLift = Math.max(this.peakLift, leftLift);
        }
      } else {
        if (midLift >= UP_ENTER && midLift >= this.peakLift) {
          this.peakMode = "both";
          this.peakLift = midLift;
        } else {
          this.peakLift = Math.max(this.peakLift, rightLift);
        }
      }

      // Require the same popped shoulder (or whole shoulder midline) to drop down,
      // preventing a static tilted shoulder hold from triggering both UP and DOWN.
      let downDepth: number;
      let currentLiftForTravel: number;
      if (this.peakMode === "both") {
        downDepth = Math.max(-midLift, -Math.min(leftLift, rightLift) * 0.75);
        currentLiftForTravel = midLift;
      } else if (this.peakMode === "left") {
        downDepth = Math.max(-midLift, -leftLift * SINGLE_SHOULDER_WEIGHT);
        currentLiftForTravel = Math.min(midLift, leftLift);
      } else {
        downDepth = Math.max(-midLift, -rightLift * SINGLE_SHOULDER_WEIGHT);
        currentLiftForTravel = Math.min(midLift, rightLift);
      }

      const strokeTravel = Math.max(0, this.peakLift - currentLiftForTravel);
      const downDepthProgress = clamp(downDepth / DOWN_ENTER, 0, 1);
      const travelProgress = clamp(strokeTravel / MIN_STROKE_TRAVEL, 0, 1);
      const downProgress = Math.min(downDepthProgress, travelProgress);
      const bumpProgress = 0.5 + downProgress * 0.5;

      const metrics = {
        ...baseMetrics,
        downDepth,
        strokeTravel,
        upProgress: 1,
        downProgress,
        bumpProgress,
        stage: 1,
      };

      const inDownZone =
        downDepth >= DOWN_ENTER && strokeTravel >= MIN_STROKE_TRAVEL;

      if (inDownZone) {
        if (this.downSinceMs === null) {
          this.downSinceMs = t;
        }
        if (t - this.downSinceMs >= DOWN_DEBOUNCE_MS) {
          this.reps += 1;
          this.combo =
            this.lastRepAtMs >= 0 && t - this.lastRepAtMs <= COMBO_WINDOW_MS
              ? this.combo + 1
              : 1;
          this.lastRepAtMs = t;
          this.cooldownUntilMs = t + CYCLE_COOLDOWN_MS;
          this.peakMode = null;
          this.peakLift = 0;
          this.upSinceMs = null;
          this.downSinceMs = null;
          this.phase = "ready";

          return this.makeOutput(
            "ready",
            "iron-shoulder-combo",
            1,
            true,
            {
              ...metrics,
              upProgress: 1,
              downProgress: 1,
              bumpProgress: 1,
              combo: this.combo,
              stage: 0,
            },
            true,
          );
        }
      } else {
        this.downSinceMs = null;
      }

      return this.makeOutput(
        "drop-down",
        "iron-shoulder-down",
        bumpProgress,
        true,
        metrics,
      );
    }

    // Stage 1: Waiting for shoulder pop UP ("先往上顶").
    const cooldownDone = t >= this.cooldownUntilMs;
    const upProgress = clamp(upMetric / UP_ENTER, 0, 1);
    const bumpProgress = upProgress * 0.5;
    const metrics = {
      ...baseMetrics,
      downDepth: 0,
      strokeTravel: 0,
      upProgress,
      downProgress: 0,
      bumpProgress,
      stage: 0,
    };

    if (upMetric >= UP_ENTER && cooldownDone) {
      if (this.upSinceMs === null) {
        this.upSinceMs = t;
      }
      if (t - this.upSinceMs >= UP_DEBOUNCE_MS) {
        if (midLift >= UP_ENTER) {
          this.peakMode = "both";
          this.peakLift = midLift;
        } else if (leftLift >= rightLift) {
          this.peakMode = "left";
          this.peakLift = leftLift;
        } else {
          this.peakMode = "right";
          this.peakLift = rightLift;
        }
        this.upSinceMs = null;
        this.downSinceMs = null;
        this.phase = "drop-down";

        return this.makeOutput(
          "drop-down",
          "iron-shoulder-down",
          0.5,
          true,
          {
            ...metrics,
            upProgress: 1,
            downProgress: 0,
            bumpProgress: 0.5,
            stage: 1,
          },
        );
      }

      this.phase = "pop-up";
      return this.makeOutput(
        "pop-up",
        "iron-shoulder-up",
        bumpProgress,
        true,
        metrics,
      );
    }

    this.upSinceMs = null;

    if (upProgress >= 0.4) {
      this.phase = "pop-up";
      return this.makeOutput(
        "pop-up",
        "iron-shoulder-up",
        bumpProgress,
        true,
        metrics,
      );
    }

    this.phase = "ready";
    return this.makeOutput(
      "ready",
      this.combo >= 3 ? "iron-shoulder-combo" : "iron-shoulder-up",
      bumpProgress,
      true,
      metrics,
    );
  }

  private clearCalibrationWindow(): void {
    this.calibratingSinceMs = null;
    this.anchorMidY = 0;
    this.anchorTiltY = 0;
    this.anchorScale = 0;
    this.calibSampleCount = 0;
    this.calibLeftYSum = 0;
    this.calibRightYSum = 0;
    this.calibScaleSum = 0;
  }

  private onGateFailure(): void {
    this.clearCalibrationWindow();
    this.upSinceMs = null;
    this.downSinceMs = null;
    this.peakMode = null;
    this.peakLift = 0;
    if (!this.calibrated) {
      this.phase = "calibrating";
    } else {
      this.phase = "ready";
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
