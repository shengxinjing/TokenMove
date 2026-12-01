import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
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

type IronShoulderPhase = "calibrating" | "ready" | "pop-up" | "strike-right";

const MIN_SHOULDER_SCALE = 0.04;
const MIN_EFFECTIVE_SCALE = 0.12;
const SHOULDER_MIN_VISIBILITY = 0.5;

const CALIBRATION_HOLD_MS = 350;
const CALIBRATION_X_DRIFT_RATIO = 0.1;
const CALIBRATION_Y_DRIFT_RATIO = 0.1;
const CALIBRATION_TILT_Y_DRIFT = 0.12;
const CALIBRATION_SCALE_DRIFT = 0.2;

// Normalized against calibrated shoulder span so camera distance does not skew detection.
const UP_ENTER = 0.085;
const RIGHT_ENTER = 0.135;
const MIN_DOWN_DROP = 0.08;
const MAX_STRIKE_MID_LIFT = 0.035;
const MAX_STRIKE_RIGHT_LIFT = 0.0;
const RIGHT_REARM_X = 0.11;
const RIGHT_REARM_TILT = 0.12;
const LEFT_WRONG_SHIFT = 0.08;
const LEFT_WRONG_DRIVE = 0.12;
const SINGLE_SHOULDER_WEIGHT = 0.85;

const UP_DEBOUNCE_MS = 35;
const STRIKE_DEBOUNCE_MS = 35;
const CYCLE_COOLDOWN_MS = 150;
const COMBO_WINDOW_MS = 3200;

/**
 * Rhythmic Iron Shoulder ("铁山靠") tracker.
 *
 * Tracks the authentic two-beat rightward Iron Shoulder cadence in screen space
 * (matching the user's mirrored preview by default, or unmirrored rear camera):
 *   1. Pop shoulder(s) UP above calibrated baseline ("先往上顶"), then
 *   2. Drive the right shoulder / upper torso decisively to SCREEN RIGHT and
 *      down off the peak ("再往右顶 / 往右下靠") -> +1 rep.
 *
 * Rejects leftward thrusts with explicit wrong-side guidance, works naturally
 * seated or standing without forcing an awkward slump below resting posture,
 * supports front-facing and angled/back-turned stances (shoulder-only framing),
 * and blocks static holds or straight vertical drops without rightward drive.
 */
export class IronShoulderTracker implements ExerciseTracker {
  readonly id = "iron-shoulder" as const;

  private phase: IronShoulderPhase = "calibrating";
  private reps = 0;
  private combo = 0;
  private calibrated = false;
  private calibratingSinceMs: number | null = null;
  private anchorMidScreenX = 0;
  private anchorMidY = 0;
  private anchorTiltY = 0;
  private anchorScale = 0;
  private calibSampleCount = 0;
  private calibMidScreenXSum = 0;
  private calibRightEdgeXSum = 0;
  private calibScreenLeftYSum = 0;
  private calibScreenRightYSum = 0;
  private calibScaleSum = 0;

  private baselineMidScreenX = 0.5;
  private baselineRightEdgeX = 0.6;
  private baselineScreenLeftY = 0.3;
  private baselineScreenRightY = 0.3;
  private baselineMidY = 0.3;
  private baselineTiltDiff = 0;
  private baselineScale = 0.2;

  private peakLift = 0;
  private peakRightLift = 0;
  private upSinceMs: number | null = null;
  private strikeSinceMs: number | null = null;
  private lastRepAtMs = -1;
  private cooldownUntilMs = 0;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "calibrating";
    this.reps = 0;
    this.combo = 0;
    this.calibrated = false;
    this.clearCalibrationWindow();
    this.baselineMidScreenX = 0.5;
    this.baselineRightEdgeX = 0.6;
    this.baselineScreenLeftY = 0.3;
    this.baselineScreenRightY = 0.3;
    this.baselineMidY = 0.3;
    this.baselineTiltDiff = 0;
    this.baselineScale = 0.2;
    this.peakLift = 0;
    this.peakRightLift = 0;
    this.upSinceMs = null;
    this.strikeSinceMs = null;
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
    const mirrored = frame.mirrored !== false;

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

    const toScreenX = (p: Pick<NormalizedLandmark, "x">): number =>
      (mirrored ? 1 - p.x : p.x) * safeAspect;

    const leftScreenX = toScreenX(leftShoulder);
    const rightScreenX = toScreenX(rightShoulder);
    const leftIsScreenLeft = leftScreenX <= rightScreenX;
    const screenLeftShoulder = leftIsScreenLeft ? leftShoulder : rightShoulder;
    const screenRightShoulder = leftIsScreenLeft ? rightShoulder : leftShoulder;
    const screenMidX = (leftScreenX + rightScreenX) * 0.5;
    const screenRightEdgeX = Math.max(leftScreenX, rightScreenX);
    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const tiltDiff = screenRightShoulder.y - screenLeftShoulder.y;

    if (!this.calibrated) {
      const anchorScale = Math.max(this.anchorScale, MIN_EFFECTIVE_SCALE);
      const stable =
        this.calibratingSinceMs !== null &&
        Math.abs(screenMidX - this.anchorMidScreenX) / anchorScale <=
          CALIBRATION_X_DRIFT_RATIO &&
        Math.abs(shoulderMid.y - this.anchorMidY) / anchorScale <=
          CALIBRATION_Y_DRIFT_RATIO &&
        Math.abs(tiltDiff - this.anchorTiltY) / anchorScale <=
          CALIBRATION_TILT_Y_DRIFT &&
        Math.abs(scale - this.anchorScale) / Math.max(this.anchorScale, 0.04) <=
          CALIBRATION_SCALE_DRIFT;

      if (!stable) {
        this.calibratingSinceMs = t;
        this.anchorMidScreenX = screenMidX;
        this.anchorMidY = shoulderMid.y;
        this.anchorTiltY = tiltDiff;
        this.anchorScale = scale;
        this.calibSampleCount = 1;
        this.calibMidScreenXSum = screenMidX;
        this.calibRightEdgeXSum = screenRightEdgeX;
        this.calibScreenLeftYSum = screenLeftShoulder.y;
        this.calibScreenRightYSum = screenRightShoulder.y;
        this.calibScaleSum = scale;
      } else {
        this.calibSampleCount += 1;
        this.calibMidScreenXSum += screenMidX;
        this.calibRightEdgeXSum += screenRightEdgeX;
        this.calibScreenLeftYSum += screenLeftShoulder.y;
        this.calibScreenRightYSum += screenRightShoulder.y;
        this.calibScaleSum += scale;
      }

      const calibElapsed = t - (this.calibratingSinceMs ?? t);
      const calibProgress = clamp(calibElapsed / CALIBRATION_HOLD_MS, 0, 1);

      if (calibElapsed >= CALIBRATION_HOLD_MS) {
        const count = Math.max(1, this.calibSampleCount);
        this.baselineMidScreenX = this.calibMidScreenXSum / count;
        this.baselineRightEdgeX = this.calibRightEdgeXSum / count;
        this.baselineScreenLeftY = this.calibScreenLeftYSum / count;
        this.baselineScreenRightY = this.calibScreenRightYSum / count;
        this.baselineMidY =
          (this.baselineScreenLeftY + this.baselineScreenRightY) * 0.5;
        this.baselineTiltDiff =
          this.baselineScreenRightY - this.baselineScreenLeftY;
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
            effectiveScale: previewScale,
            baselineMidY: shoulderMid.y,
            baselineMidScreenNormX: screenMidX / safeAspect,
            baselineRightEdgeNormX: screenRightEdgeX / safeAspect,
            upTargetY: shoulderMid.y - UP_ENTER * previewScale,
            rightTargetScreenNormX:
              (screenRightEdgeX + RIGHT_ENTER * previewScale) / safeAspect,
            upProgress: 0,
            rightProgress: 0,
            bumpProgress: 0,
            wrongSide: 0,
            stage: 0,
            combo: this.combo,
          },
        );
      }
    }

    const effectiveScale = Math.max(this.baselineScale, MIN_EFFECTIVE_SCALE);
    const screenLeftLift =
      (this.baselineScreenLeftY - screenLeftShoulder.y) / effectiveScale;
    const screenRightLift =
      (this.baselineScreenRightY - screenRightShoulder.y) / effectiveScale;
    const midLift = (this.baselineMidY - shoulderMid.y) / effectiveScale;

    const rightShift = (screenMidX - this.baselineMidScreenX) / effectiveScale;
    const rightEdgePush =
      (screenRightEdgeX - this.baselineRightEdgeX) / effectiveScale;
    const rightTilt = (tiltDiff - this.baselineTiltDiff) / effectiveScale;

    // Positive rightDrive = driving right shoulder / upper torso to SCREEN RIGHT.
    // Any clear leftward shift zeroes out rightDrive so leftward sway never counts.
    const rightPush = Math.max(rightShift, rightEdgePush * 0.9);
    const rightDrive =
      rightShift < -0.04 || (rightEdgePush < -0.04 && rightShift <= 0)
        ? 0
        : Math.max(
            rightPush,
            rightPush * 0.72 + Math.max(0, rightTilt) * 0.55,
          );

    // Detect clear wrong-way leftward thrust ("而且是往右顶 不是往左").
    const leftShift = -rightShift;
    const leftTilt = -rightTilt;
    const leftWrongDrive = Math.max(
      leftShift,
      leftShift * 0.72 + Math.max(0, leftTilt) * 0.55,
    );
    const isWrongLeft =
      leftShift >= LEFT_WRONG_SHIFT ||
      (leftWrongDrive >= LEFT_WRONG_DRIVE && rightDrive < RIGHT_ENTER * 0.5);

    // Prevent a static right-leaning pose (left shoulder high, right shoulder sunk)
    // from falsely triggering the UP wind-up beat.
    const allowLeftSoloLift =
      screenRightLift >= -0.025 && rightShift <= RIGHT_REARM_X;
    const bestSingleLift = allowLeftSoloLift
      ? Math.max(screenLeftLift, screenRightLift)
      : screenRightLift;
    const upMetric = Math.max(
      midLift,
      bestSingleLift * SINGLE_SHOULDER_WEIGHT,
    );

    const upTargetY = this.baselineMidY - UP_ENTER * effectiveScale;
    const rightTargetScreenNormX =
      (this.baselineRightEdgeX + RIGHT_ENTER * effectiveScale) / safeAspect;

    if (this.lastRepAtMs >= 0 && t - this.lastRepAtMs > COMBO_WINDOW_MS) {
      this.combo = 0;
    }

    const baseMetrics = {
      shoulderScale: scale,
      effectiveScale,
      baselineMidY: this.baselineMidY,
      baselineMidScreenNormX: this.baselineMidScreenX / safeAspect,
      baselineRightEdgeNormX: this.baselineRightEdgeX / safeAspect,
      upTargetY,
      rightTargetScreenNormX,
      screenLeftLift,
      screenRightLift,
      midLift,
      upMetric,
      rightShift,
      rightEdgePush,
      rightTilt,
      rightDrive,
      shoulderTiltNorm: rightTilt,
      upThreshold: UP_ENTER,
      rightThreshold: RIGHT_ENTER,
      wrongSide: isWrongLeft ? 1 : 0,
      combo: this.combo,
    };

    // Stage 2: Already popped UP -> wait for decisive rightward Iron Shoulder strike ("再往右顶").
    if (this.phase === "strike-right") {
      // Keep tracking true peak if the user rises slightly higher before striking right.
      this.peakLift = Math.max(
        this.peakLift,
        midLift,
        screenRightLift * SINGLE_SHOULDER_WEIGHT,
      );
      this.peakRightLift = Math.max(this.peakRightLift, screenRightLift);

      const midDrop = Math.max(0, this.peakLift - midLift);
      const rightShoulderDrop = Math.max(
        0,
        this.peakRightLift - screenRightLift,
      );
      const strokeDrop = Math.max(midDrop, rightShoulderDrop * 0.9);
      const releasedDown =
        midLift <= MAX_STRIKE_MID_LIFT ||
        screenRightLift <= MAX_STRIKE_RIGHT_LIFT;

      const rightDriveProgress = clamp(rightDrive / RIGHT_ENTER, 0, 1);
      const dropProgress = releasedDown
        ? clamp(strokeDrop / MIN_DOWN_DROP, 0, 1)
        : clamp(strokeDrop / MIN_DOWN_DROP, 0, 0.75);
      const rightProgress = Math.min(rightDriveProgress, dropProgress);
      const bumpProgress = 0.5 + rightProgress * 0.5;

      const metrics = {
        ...baseMetrics,
        strokeDrop,
        upProgress: 1,
        rightProgress,
        bumpProgress,
        stage: 1,
      };

      const inStrikeZone =
        !isWrongLeft &&
        rightDrive >= RIGHT_ENTER &&
        releasedDown &&
        strokeDrop >= MIN_DOWN_DROP;

      if (inStrikeZone) {
        if (this.strikeSinceMs === null) {
          this.strikeSinceMs = t;
        }
        if (t - this.strikeSinceMs >= STRIKE_DEBOUNCE_MS) {
          this.reps += 1;
          this.combo =
            this.lastRepAtMs >= 0 && t - this.lastRepAtMs <= COMBO_WINDOW_MS
              ? this.combo + 1
              : 1;
          this.lastRepAtMs = t;
          this.cooldownUntilMs = t + CYCLE_COOLDOWN_MS;
          this.peakLift = 0;
          this.peakRightLift = 0;
          this.upSinceMs = null;
          this.strikeSinceMs = null;
          this.phase = "ready";

          return this.makeOutput(
            "ready",
            "iron-shoulder-combo",
            1,
            true,
            {
              ...metrics,
              upProgress: 1,
              rightProgress: 1,
              bumpProgress: 1,
              combo: this.combo,
              stage: 0,
            },
            true,
          );
        }
      } else {
        this.strikeSinceMs = null;
      }

      return this.makeOutput(
        "strike-right",
        isWrongLeft ? "iron-shoulder-wrong-side" : "iron-shoulder-right",
        bumpProgress,
        true,
        metrics,
      );
    }

    // Stage 1: Waiting for upward shoulder pop ("先往上顶").
    const cooldownDone = t >= this.cooldownUntilMs;
    const rearmed =
      rightShift <= RIGHT_REARM_X && rightTilt <= RIGHT_REARM_TILT;
    const upProgress = rearmed ? clamp(upMetric / UP_ENTER, 0, 1) : 0;
    const bumpProgress = upProgress * 0.5;
    const metrics = {
      ...baseMetrics,
      strokeDrop: 0,
      upProgress,
      rightProgress: 0,
      bumpProgress,
      stage: 0,
    };

    if (upMetric >= UP_ENTER && rearmed && cooldownDone) {
      if (this.upSinceMs === null) {
        this.upSinceMs = t;
      }
      if (t - this.upSinceMs >= UP_DEBOUNCE_MS) {
        this.peakLift = Math.max(
          midLift,
          screenRightLift * SINGLE_SHOULDER_WEIGHT,
          UP_ENTER,
        );
        this.peakRightLift = Math.max(screenRightLift, midLift);
        this.upSinceMs = null;
        this.strikeSinceMs = null;
        this.phase = "strike-right";

        return this.makeOutput(
          "strike-right",
          "iron-shoulder-right",
          0.5,
          true,
          {
            ...metrics,
            upProgress: 1,
            rightProgress: 0,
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
      isWrongLeft
        ? "iron-shoulder-wrong-side"
        : this.combo >= 3
          ? "iron-shoulder-combo"
          : "iron-shoulder-up",
      bumpProgress,
      true,
      metrics,
    );
  }

  private clearCalibrationWindow(): void {
    this.calibratingSinceMs = null;
    this.anchorMidScreenX = 0;
    this.anchorMidY = 0;
    this.anchorTiltY = 0;
    this.anchorScale = 0;
    this.calibSampleCount = 0;
    this.calibMidScreenXSum = 0;
    this.calibRightEdgeXSum = 0;
    this.calibScreenLeftYSum = 0;
    this.calibScreenRightYSum = 0;
    this.calibScaleSum = 0;
  }

  private onGateFailure(): void {
    this.clearCalibrationWindow();
    this.upSinceMs = null;
    this.strikeSinceMs = null;
    this.peakLift = 0;
    this.peakRightLift = 0;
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
