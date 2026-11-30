import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  aspectDistance,
  clamp,
  getHeadReference,
  isLandmarkVisibleInFrame,
  midpoint,
} from "./pose-math.js";
import type {
  ExerciseTracker,
  GuidanceCode,
  PoseFrame,
  TrackerOutput,
} from "./types.js";

type IronShoulderPhase = "calibrating" | "ready" | "bumping" | "returning";
type BumpDir = -1 | 1;

const MIN_SHOULDER_SCALE = 0.04;
const SHOULDER_MIN_VISIBILITY = 0.5;
const HEAD_MIN_VISIBILITY = 0.4;

const CALIBRATION_HOLD_MS = 350;
const CALIBRATION_X_DRIFT_RATIO = 0.1;
const CALIBRATION_TILT_DRIFT_DEG = 5.5;
const CALIBRATION_SCALE_DRIFT = 0.18;

// Normalized against shoulder width so camera distance does not skew detection.
const BUMP_SHIFT_ENTER = 0.22;
const BUMP_POP_SHIFT_MIN = 0.12;
const BUMP_POP_TILT_DEG = 9.5;
const CENTER_SHIFT_RESET = 0.09;

const BUMP_DEBOUNCE_MS = 45;
const CENTER_DWELL_MS = 60;
const BUMP_COOLDOWN_MS = 220;
const COMBO_WINDOW_MS = 3200;

/**
 * Seated-friendly Iron Shoulder Bump ("铁山靠") tracker.
 *
 * Tracks rhythmic lateral shoulder thrusts in mirrored screen space so
 * left/right visual cues always match the user's preview. Supports both:
 *   - Flowing left-right-left-right groove (bumping one side immediately arms
 *     the opposite side after cooldown), and
 *   - Single-side bumps after returning to center.
 * Hovering or jittering on the same side never double-counts.
 */
export class IronShoulderTracker implements ExerciseTracker {
  readonly id = "iron-shoulder" as const;

  private phase: IronShoulderPhase = "calibrating";
  private reps = 0;
  private combo = 0;
  private calibrated = false;
  private calibratingSinceMs: number | null = null;
  private anchorMidX = 0;
  private anchorTiltDeg = 0;
  private anchorScale = 0;
  private calibSampleCount = 0;
  private calibMidXSum = 0;
  private calibMidRawXSum = 0;
  private calibTiltSum = 0;
  private baselineMidX = 0;
  private baselineMidRawX = 0.5;
  private baselineTiltDeg = 0;

  private armedLeft = true;
  private armedRight = true;
  private targetSide: BumpDir = -1;
  private lastBumpDir: BumpDir = 1;
  private lastBumpAtMs = -1;
  private cooldownUntilMs = 0;
  private bumpSinceMs: number | null = null;
  private bumpCandidateDir: BumpDir | null = null;
  private centerSinceMs: number | null = null;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "calibrating";
    this.reps = 0;
    this.combo = 0;
    this.calibrated = false;
    this.clearCalibrationWindow();
    this.baselineMidX = 0;
    this.baselineMidRawX = 0.5;
    this.baselineTiltDeg = 0;
    this.armedLeft = true;
    this.armedRight = true;
    this.targetSide = -1;
    this.lastBumpDir = 1;
    this.lastBumpAtMs = -1;
    this.cooldownUntilMs = 0;
    this.bumpSinceMs = null;
    this.bumpCandidateDir = null;
    this.centerSinceMs = null;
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
    const headRef = getHeadReference(landmarks, safeAspect, HEAD_MIN_VISIBILITY);
    const scale =
      leftShoulder && rightShoulder
        ? aspectDistance(leftShoulder, rightShoulder, safeAspect)
        : 0;

    if (!shouldersOk || !leftShoulder || !rightShoulder || !headRef || scale < MIN_SHOULDER_SCALE) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-head", 0, false, {
        shoulderScale: scale,
      });
    }

    // Mirrored screen space: moving user's body toward screen-left lowers sx.
    const sx = (p: Pick<NormalizedLandmark, "x">): number =>
      (1 - p.x) * safeAspect;
    const sy = (p: Pick<NormalizedLandmark, "y">): number => p.y;

    const leftIsScreenLeft = sx(leftShoulder) <= sx(rightShoulder);
    const screenLeft = leftIsScreenLeft ? leftShoulder : rightShoulder;
    const screenRight = leftIsScreenLeft ? rightShoulder : leftShoulder;

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const midX = sx(shoulderMid);
    const tiltDeg =
      (Math.atan2(
        sy(screenRight) - sy(screenLeft),
        Math.max(1e-5, sx(screenRight) - sx(screenLeft)),
      ) *
        180) /
      Math.PI;

    // Phase 0: Calibrate centered sitting posture.
    if (!this.calibrated) {
      const drifted =
        this.calibratingSinceMs !== null &&
        (Math.abs(midX - this.anchorMidX) > scale * CALIBRATION_X_DRIFT_RATIO ||
          Math.abs(tiltDeg - this.anchorTiltDeg) > CALIBRATION_TILT_DRIFT_DEG ||
          Math.abs(scale - this.anchorScale) / Math.max(1e-5, this.anchorScale) >
            CALIBRATION_SCALE_DRIFT);

      if (this.calibratingSinceMs === null || drifted) {
        this.calibratingSinceMs = t;
        this.anchorMidX = midX;
        this.anchorTiltDeg = tiltDeg;
        this.anchorScale = scale;
        this.calibSampleCount = 1;
        this.calibMidXSum = midX;
        this.calibMidRawXSum = shoulderMid.x;
        this.calibTiltSum = tiltDeg;
      } else {
        this.calibSampleCount += 1;
        this.calibMidXSum += midX;
        this.calibMidRawXSum += shoulderMid.x;
        this.calibTiltSum += tiltDeg;
      }

      const calibProgress = clamp(
        (t - this.calibratingSinceMs) / CALIBRATION_HOLD_MS,
        0,
        1,
      );
      if (t - this.calibratingSinceMs >= CALIBRATION_HOLD_MS) {
        const count = Math.max(1, this.calibSampleCount);
        this.baselineMidX = this.calibMidXSum / count;
        this.baselineMidRawX = this.calibMidRawXSum / count;
        this.baselineTiltDeg = this.calibTiltSum / count;
        this.calibrated = true;
        this.phase = "ready";
        this.clearCalibrationWindow();
      } else {
        return this.makeOutput("calibrating", "iron-shoulder-ready", calibProgress, true, {
          calibrationProgress: calibProgress,
          lateralShift: 0,
          tiltDeltaDeg: 0,
          bumpThreshold: BUMP_SHIFT_ENTER,
          targetSide: this.targetSide,
          lastBumpDir: this.lastBumpDir,
          combo: this.combo,
          baselineMidRawX: shoulderMid.x,
          shoulderScale: scale,
        });
      }
    }

    if (this.lastBumpAtMs >= 0 && t - this.lastBumpAtMs > COMBO_WINDOW_MS) {
      this.combo = 0;
    }

    const lateralShift = (midX - this.baselineMidX) / scale;
    const tiltDeltaDeg = tiltDeg - this.baselineTiltDeg;
    const absShift = Math.abs(lateralShift);
    const absTilt = Math.abs(tiltDeltaDeg);

    // Returning near center re-arms both sides.
    if (absShift <= CENTER_SHIFT_RESET) {
      if (this.centerSinceMs === null) {
        this.centerSinceMs = t;
      }
      if (t - this.centerSinceMs >= CENTER_DWELL_MS) {
        this.armedLeft = true;
        this.armedRight = true;
      }
    } else {
      this.centerSinceMs = null;
    }

    const dir: BumpDir = lateralShift < 0 ? -1 : 1;
    const meetsPureShift = absShift >= BUMP_SHIFT_ENTER;
    const meetsPopBump =
      absShift >= BUMP_POP_SHIFT_MIN && absTilt >= BUMP_POP_TILT_DEG;
    const inBumpZone = meetsPureShift || meetsPopBump;
    const dirArmed = dir < 0 ? this.armedLeft : this.armedRight;
    const cooldownDone = t >= this.cooldownUntilMs;

    const shiftProg = clamp(absShift / BUMP_SHIFT_ENTER, 0, 1);
    const popProg =
      absShift >= BUMP_POP_SHIFT_MIN * 0.6
        ? clamp(
            Math.min(
              absShift / BUMP_POP_SHIFT_MIN,
              absTilt / BUMP_POP_TILT_DEG,
            ),
            0,
            1,
          )
        : 0;
    const bumpProgress = dirArmed ? Math.max(shiftProg, popProg) : 0;

    const metrics: Record<string, number> = {
      lateralShift,
      tiltDeltaDeg,
      bumpThreshold: BUMP_SHIFT_ENTER,
      bumpProgress,
      targetSide: this.targetSide,
      lastBumpDir: this.lastBumpDir,
      combo: this.combo,
      calibrationProgress: 1,
      baselineMidRawX: this.baselineMidRawX,
      armedLeft: this.armedLeft ? 1 : 0,
      armedRight: this.armedRight ? 1 : 0,
      shoulderScale: scale,
    };

    if (inBumpZone && dirArmed && cooldownDone) {
      if (this.bumpCandidateDir !== dir || this.bumpSinceMs === null) {
        this.bumpCandidateDir = dir;
        this.bumpSinceMs = t;
      }
      if (t - this.bumpSinceMs >= BUMP_DEBOUNCE_MS) {
        this.reps += 1;
        this.combo =
          this.lastBumpAtMs >= 0 && t - this.lastBumpAtMs <= COMBO_WINDOW_MS
            ? this.combo + 1
            : 1;
        this.lastBumpDir = dir;
        this.lastBumpAtMs = t;
        this.cooldownUntilMs = t + BUMP_COOLDOWN_MS;
        this.bumpSinceMs = null;
        this.bumpCandidateDir = null;
        this.centerSinceMs = null;

        // Disarm the side just bumped; immediately arm the opposite side for smooth rhythm!
        if (dir < 0) {
          this.armedLeft = false;
          this.armedRight = true;
          this.targetSide = 1;
        } else {
          this.armedRight = false;
          this.armedLeft = true;
          this.targetSide = -1;
        }
        this.phase = "returning";

        return this.makeOutput(
          "returning",
          this.targetSide < 0 ? "iron-shoulder-left" : "iron-shoulder-right",
          1,
          true,
          {
            ...metrics,
            bumpProgress: 1,
            targetSide: this.targetSide,
            lastBumpDir: this.lastBumpDir,
            combo: this.combo,
            armedLeft: this.armedLeft ? 1 : 0,
            armedRight: this.armedRight ? 1 : 0,
          },
          true,
        );
      }

      this.phase = "bumping";
      return this.makeOutput(
        "bumping",
        dir < 0 ? "iron-shoulder-left" : "iron-shoulder-right",
        bumpProgress,
        true,
        metrics,
      );
    }

    this.bumpSinceMs = null;
    this.bumpCandidateDir = null;

    if (!dirArmed && inBumpZone) {
      this.phase = "returning";
      return this.makeOutput(
        "returning",
        "iron-shoulder-switch",
        0,
        true,
        metrics,
      );
    }

    if (bumpProgress >= 0.4) {
      this.phase = "bumping";
      return this.makeOutput(
        "bumping",
        this.targetSide < 0 ? "iron-shoulder-left" : "iron-shoulder-right",
        bumpProgress,
        true,
        metrics,
      );
    }

    this.phase = "ready";
    return this.makeOutput(
      "ready",
      this.targetSide < 0 ? "iron-shoulder-left" : "iron-shoulder-right",
      bumpProgress,
      true,
      metrics,
    );
  }

  private clearCalibrationWindow(): void {
    this.calibratingSinceMs = null;
    this.anchorMidX = 0;
    this.anchorTiltDeg = 0;
    this.anchorScale = 0;
    this.calibSampleCount = 0;
    this.calibMidXSum = 0;
    this.calibMidRawXSum = 0;
    this.calibTiltSum = 0;
  }

  private onGateFailure(): void {
    this.clearCalibrationWindow();
    this.bumpSinceMs = null;
    this.bumpCandidateDir = null;
    this.centerSinceMs = null;
    if (!this.calibrated) {
      this.phase = "calibrating";
    } else if (this.phase === "bumping") {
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
