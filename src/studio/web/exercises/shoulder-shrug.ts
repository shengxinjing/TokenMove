import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  aspectDistance,
  clamp,
  getHeadReference,
  isLandmarkVisibleInFrame,
  midpoint,
} from "./pose-math.js";
import type { ExerciseTracker, GuidanceCode, PoseFrame, TrackerOutput } from "./types.js";

type ShrugPhase = "calibrating" | "ready" | "up" | "down";

const CALIBRATION_HOLD_MS = 400;
const CALIBRATION_NECK_DRIFT = 0.035;
const CALIBRATION_SCALE_DRIFT = 0.15;
const UP_SHRINK = 0.07;
const DOWN_SHRINK = 0.03;
const UP_HOLD_MS = 120;
const DOWN_DWELL_MS = 80;
const MIN_SHOULDER_SCALE = 0.04;
const HEAD_PITCH_LIMIT = 0.08;
const REST_RELAX_EMA_ALPHA = 0.08;
const REST_IDLE_EMA_ALPHA = 0.03;

/**
 * Counts shoulder shrugs by watching how much the scale-normalized neck gap
 * ((shoulderMid.y - headRef.y) / shoulderScale) shrinks as shoulders rise
 * toward the ears. Normalizing by shoulderScale cancels both whole-body
 * translation and leaning closer/farther from the camera. Calibration checks
 * stability and averages the rest window; resting baseline adapts gently
 * without a one-way ratchet so single-frame spikes never trap the user in "up".
 */
export class ShoulderShrugTracker implements ExerciseTracker {
  readonly id = "shoulder-shrug" as const;

  private phase: ShrugPhase = "calibrating";
  private reps = 0;
  private calibrated = false;
  private calibratingSinceMs: number | null = null;
  private calibrationAnchorNeckRatio = 0;
  private calibrationAnchorScale = 0;
  private calibSampleCount = 0;
  private calibNeckRatioSum = 0;
  private calibNoseOffsetRatioSum = 0;
  private restNeckRatio = 0;
  private restNoseOffsetRatio = 0;
  private upSinceMs: number | null = null;
  private downSinceMs: number | null = null;
  private qualified = false;
  private calibratedHeadSource: "eyes" | "ears" | null = null;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "calibrating";
    this.reps = 0;
    this.calibrated = false;
    this.clearCalibrationWindow();
    this.restNeckRatio = 0;
    this.restNoseOffsetRatio = 0;
    this.upSinceMs = null;
    this.downSinceMs = null;
    this.qualified = false;
    this.calibratedHeadSource = null;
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

    if (
      !leftShoulder ||
      !rightShoulder ||
      !isLandmarkVisibleInFrame(leftShoulder, 0.6) ||
      !isLandmarkVisibleInFrame(rightShoulder, 0.6)
    ) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-head", 0, false, {});
    }

    const shoulderScale = aspectDistance(leftShoulder, rightShoulder, frame.aspectRatio);
    const headRef = getHeadReference(landmarks, frame.aspectRatio, 0.5);

    if (!headRef || shoulderScale < MIN_SHOULDER_SCALE) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-head", 0, false, {
        shoulderScale,
      });
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const leftWrist = landmarks[POSE_INDEX.LEFT_WRIST];
    const rightWrist = landmarks[POSE_INDEX.RIGHT_WRIST];
    const leftElbow = landmarks[POSE_INDEX.LEFT_ELBOW];
    const rightElbow = landmarks[POSE_INDEX.RIGHT_ELBOW];

    const leftWristRaised =
      leftWrist !== undefined &&
      isLandmarkVisibleInFrame(leftWrist, 0.4) &&
      leftWrist.y < shoulderMid.y;
    const rightWristRaised =
      rightWrist !== undefined &&
      isLandmarkVisibleInFrame(rightWrist, 0.4) &&
      rightWrist.y < shoulderMid.y;
    const leftElbowRaised =
      leftElbow !== undefined &&
      isLandmarkVisibleInFrame(leftElbow, 0.4) &&
      leftElbow.y < shoulderMid.y + 0.08 * shoulderScale;
    const rightElbowRaised =
      rightElbow !== undefined &&
      isLandmarkVisibleInFrame(rightElbow, 0.4) &&
      rightElbow.y < shoulderMid.y + 0.08 * shoulderScale;

    if (leftWristRaised || rightWristRaised || leftElbowRaised || rightElbowRaised) {
      this.onGateFailure();
      return this.makeOutput("framing", "relax-arms", 0, false, {
        shoulderScale,
        shoulderMidY: shoulderMid.y,
        headRefY: headRef.y,
      });
    }

    const nose = landmarks[POSE_INDEX.NOSE];
    if (!nose || !isLandmarkVisibleInFrame(nose, 0.4)) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-head", 0, false, {
        shoulderScale,
      });
    }
    const noseOffset = nose.y - headRef.y;
    const noseOffsetRatio = noseOffset / shoulderScale;

    if (
      this.calibrated &&
      this.calibratedHeadSource === headRef.source &&
      noseOffsetRatio - this.restNoseOffsetRatio > HEAD_PITCH_LIMIT
    ) {
      this.onGateFailure();
      return this.makeOutput("framing", "keep-head", 0, false, {
        shoulderScale,
        shoulderMidY: shoulderMid.y,
        headRefY: headRef.y,
      });
    }

    const neckGap = shoulderMid.y - headRef.y;
    const neckRatio = neckGap / shoulderScale;

    if (this.calibrated && headRef.source !== this.calibratedHeadSource) {
      this.calibrated = false;
      this.calibratedHeadSource = headRef.source;
      this.upSinceMs = null;
      this.downSinceMs = null;
      this.qualified = false;
      this.phase = "calibrating";
      this.startCalibrationWindow(t, neckRatio, noseOffsetRatio, shoulderScale);
      return this.makeOutput("calibrating", "shrug-ready", 0, false, {
        neckGap,
        neckRatio,
        shoulderScale,
        shoulderMidY: shoulderMid.y,
        headRefY: headRef.y,
        calibrationProgress: 0,
      });
    }

    if (!this.calibrated) {
      let calibrationProgress = 0;
      if (
        this.calibratingSinceMs === null ||
        this.calibratedHeadSource !== headRef.source ||
        this.calibrationAnchorScale < MIN_SHOULDER_SCALE
      ) {
        this.calibratedHeadSource = headRef.source;
        this.startCalibrationWindow(t, neckRatio, noseOffsetRatio, shoulderScale);
      } else {
        const neckDrift = Math.abs(neckRatio - this.calibrationAnchorNeckRatio);
        const scaleDrift =
          Math.abs(shoulderScale - this.calibrationAnchorScale) /
          this.calibrationAnchorScale;

        if (
          neckDrift > CALIBRATION_NECK_DRIFT ||
          scaleDrift > CALIBRATION_SCALE_DRIFT
        ) {
          this.startCalibrationWindow(t, neckRatio, noseOffsetRatio, shoulderScale);
        } else {
          this.calibSampleCount += 1;
          this.calibNeckRatioSum += neckRatio;
          this.calibNoseOffsetRatioSum += noseOffsetRatio;
          calibrationProgress = clamp(
            (t - this.calibratingSinceMs) / CALIBRATION_HOLD_MS,
            0,
            1,
          );
          if (t - this.calibratingSinceMs >= CALIBRATION_HOLD_MS) {
            this.calibrated = true;
            this.restNeckRatio =
              this.calibSampleCount > 0
                ? this.calibNeckRatioSum / this.calibSampleCount
                : neckRatio;
            this.restNoseOffsetRatio =
              this.calibSampleCount > 0
                ? this.calibNoseOffsetRatioSum / this.calibSampleCount
                : noseOffsetRatio;
            this.clearCalibrationWindow();
            this.phase = "ready";
          }
        }
      }

      if (!this.calibrated) {
        return this.makeOutput("calibrating", "shrug-ready", 0, false, {
          neckGap,
          neckRatio,
          shoulderScale,
          shoulderMidY: shoulderMid.y,
          headRefY: headRef.y,
          calibrationProgress,
        });
      }
    }

    const shrink = this.restNeckRatio - neckRatio;
    let repCompleted = false;

    switch (this.phase) {
      case "ready": {
        if (shrink >= UP_SHRINK) {
          this.phase = "up";
          this.upSinceMs = t;
          this.qualified = false;
        } else if (neckRatio > this.restNeckRatio) {
          // Smoothly relax baseline if user drops shoulders lower after calibration,
          // without latching single-frame upward spikes via a one-way Math.max ratchet.
          this.restNeckRatio =
            this.restNeckRatio * (1 - REST_RELAX_EMA_ALPHA) +
            neckRatio * REST_RELAX_EMA_ALPHA;
          this.restNoseOffsetRatio =
            this.restNoseOffsetRatio * 0.98 + noseOffsetRatio * 0.02;
        } else if (shrink <= DOWN_SHRINK * 0.7) {
          this.restNeckRatio =
            this.restNeckRatio * (1 - REST_IDLE_EMA_ALPHA) +
            neckRatio * REST_IDLE_EMA_ALPHA;
          this.restNoseOffsetRatio =
            this.restNoseOffsetRatio * 0.98 + noseOffsetRatio * 0.02;
        }
        break;
      }

      case "up": {
        if (shrink <= DOWN_SHRINK) {
          if (this.qualified) {
            this.phase = "down";
            this.downSinceMs = t;
          } else {
            this.phase = "ready";
            this.upSinceMs = null;
            this.qualified = false;
          }
        } else if (
          !this.qualified &&
          this.upSinceMs !== null &&
          t - this.upSinceMs >= UP_HOLD_MS
        ) {
          this.qualified = true;
        }
        break;
      }

      case "down": {
        if (shrink >= UP_SHRINK) {
          this.phase = "up";
          this.upSinceMs = t;
          this.downSinceMs = null;
          this.qualified = false;
        } else if (shrink > DOWN_SHRINK) {
          this.downSinceMs = null;
        } else if (this.downSinceMs === null) {
          this.downSinceMs = t;
        } else if (t - this.downSinceMs >= DOWN_DWELL_MS) {
          this.reps += 1;
          repCompleted = true;
          this.phase = "ready";
          this.upSinceMs = null;
          this.downSinceMs = null;
          this.qualified = false;
        }
        break;
      }

      case "calibrating": {
        break;
      }
    }

    const progress =
      this.phase === "up" || this.phase === "ready"
        ? clamp(shrink / UP_SHRINK, 0, 1)
        : 0;
    const holdProgress =
      this.phase === "up"
        ? this.qualified
          ? 1
          : this.upSinceMs !== null
            ? clamp((t - this.upSinceMs) / UP_HOLD_MS, 0, 1)
            : 0
        : 0;
    const baselineLineY = headRef.y + this.restNeckRatio * shoulderScale;
    const restLineY = headRef.y + (this.restNeckRatio - DOWN_SHRINK) * shoulderScale;
    const targetLineY = headRef.y + (this.restNeckRatio - UP_SHRINK) * shoulderScale;

    return this.makeOutput(
      this.phase,
      this.getGuidance(),
      progress,
      true,
      {
        shrink,
        shrinkRatio: clamp(shrink / UP_SHRINK, 0, 1.35),
        neckGap,
        neckRatio,
        restNeckGap: this.restNeckRatio * shoulderScale,
        restNeckRatio: this.restNeckRatio,
        shoulderScale,
        shoulderMidY: shoulderMid.y,
        headRefY: headRef.y,
        baselineLineY,
        restLineY,
        targetLineY,
        holdProgress,
        calibrationProgress: 1,
        qualified: this.qualified ? 1 : 0,
      },
      repCompleted,
    );
  }

  private clearCalibrationWindow(): void {
    this.calibratingSinceMs = null;
    this.calibrationAnchorNeckRatio = 0;
    this.calibrationAnchorScale = 0;
    this.calibSampleCount = 0;
    this.calibNeckRatioSum = 0;
    this.calibNoseOffsetRatioSum = 0;
  }

  private startCalibrationWindow(
    t: number,
    neckRatio: number,
    noseOffsetRatio: number,
    shoulderScale: number,
  ): void {
    this.calibratingSinceMs = t;
    this.calibrationAnchorNeckRatio = neckRatio;
    this.calibrationAnchorScale = shoulderScale;
    this.calibSampleCount = 1;
    this.calibNeckRatioSum = neckRatio;
    this.calibNoseOffsetRatioSum = noseOffsetRatio;
  }

  private onGateFailure(): void {
    this.upSinceMs = null;
    this.downSinceMs = null;
    this.qualified = false;
    if (!this.calibrated) {
      this.clearCalibrationWindow();
      this.phase = "calibrating";
    } else if (this.phase === "up" || this.phase === "down") {
      this.phase = "ready";
    }
  }

  private getGuidance(): GuidanceCode {
    switch (this.phase) {
      case "calibrating":
        return "shrug-ready";
      case "ready":
        return "shrug-up";
      case "up":
        return this.qualified ? "shrug-down" : "shrug-hold";
      case "down":
        return "shrug-down";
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
