import type { Landmark, NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  angle3D,
  aspectDistance,
  clamp,
  isLandmarkVisibleInFrame,
  isWorldLandmarkVisible,
  midpoint,
} from "./pose-math.js";
import type {
  ExerciseTracker,
  GuidanceCode,
  PoseFrame,
  TrackerOutput,
} from "./types.js";

type PunchHand = "left" | "right";
type ActivePunchPhase = "awaiting-guard" | "ready" | "punching" | "retracting";

const MIN_SHOULDER_SCALE = 0.04;
const INITIAL_GUARD_HOLD_MS = 180;
const STRIKE_DEBOUNCE_MS = 40;

const GUARD_TOP_OFFSET = 0.82;
const GUARD_BOTTOM_OFFSET = 0.62;
const GUARD_DROP_OFFSET = 0.65;

const WORLD_MIN_VISIBILITY = 0.4;
const WORLD_MIN_SCALE = 0.18;
const WORLD_RETRACT_MAX_FORWARD = 0.62;
const WORLD_RETRACT_MAX_ELBOW_DEG = 124;
const WORLD_RETRACT_WIDE_WRIST_OUT = 0.5;
const WORLD_RETRACT_WIDE_MAX_FORWARD = 0.72;

const BAG_AIM_MAX_X_RATIO = 0.85;
const WORLD_STRIKE_FORWARD = 0.84;
const WORLD_STRIKE_COMBO_ELBOW_DEG = 134;
const WORLD_STRIKE_COMBO_FORWARD = 0.54;
const WORLD_STRIKE_CROSS_ELBOW_DEG = 142;
const WORLD_STRIKE_CROSS_MAX_WRIST_OUT = 0.46;

const FALLBACK_RETRACT_WRIST_OUT = 0.48;
const FALLBACK_STRIKE_MAX_WRIST_OUT = 0.38;
const FALLBACK_STRIKE_MIN_ELBOW_DEG = 122;
const FALLBACK_STRIKE_MIN_REACH = 0.68;

interface ArmEvaluation {
  readonly isRetracted: boolean;
  readonly isExtendedStrike: boolean;
  readonly ratio: number;
}

function angle2DAspect(
  a: Pick<NormalizedLandmark, "x" | "y">,
  b: Pick<NormalizedLandmark, "x" | "y">,
  c: Pick<NormalizedLandmark, "x" | "y">,
  safeAspect: number,
): number | null {
  const bax = (a.x - b.x) * safeAspect;
  const bay = a.y - b.y;
  const bcx = (c.x - b.x) * safeAspect;
  const bcy = c.y - b.y;

  const magBA = Math.hypot(bax, bay);
  const magBC = Math.hypot(bcx, bcy);
  if (
    !Number.isFinite(magBA) ||
    !Number.isFinite(magBC) ||
    magBA < 1e-6 ||
    magBC < 1e-6
  ) {
    return null;
  }

  const dot = bax * bcx + bay * bcy;
  const cosTheta = clamp(dot / (magBA * magBC), -1, 1);
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

/**
 * Counts alternating left/right straight punches against a virtual punching bag.
 * Uses 3D world-landmark forward depth when available and falls back smoothly to
 * aspect-corrected 2D inward-cross + arm-extension geometry when 3D is absent.
 */
export class PunchBagTracker implements ExerciseTracker {
  readonly id = "punch-bag" as const;

  private phase: ActivePunchPhase = "awaiting-guard";
  private guardCalibrated = false;
  private guardSinceMs: number | null = null;
  private targetHand: PunchHand = "left";
  private lastHitHand: PunchHand | null = null;
  private leftArmed = false;
  private rightArmed = false;
  private strikeSinceMs: number | null = null;
  private reps = 0;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "awaiting-guard";
    this.guardCalibrated = false;
    this.guardSinceMs = null;
    this.targetHand = "left";
    this.lastHitHand = null;
    this.leftArmed = false;
    this.rightArmed = false;
    this.strikeSinceMs = null;
    this.reps = 0;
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
      Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0
        ? frame.aspectRatio
        : 1;

    const shouldersOk =
      isLandmarkVisibleInFrame(leftShoulder, 0.55) &&
      isLandmarkVisibleInFrame(rightShoulder, 0.55);
    const elbowsOk =
      isLandmarkVisibleInFrame(leftElbow, 0.35) &&
      isLandmarkVisibleInFrame(rightElbow, 0.35);
    const scale =
      leftShoulder && rightShoulder
        ? aspectDistance(leftShoulder, rightShoulder, safeAspect)
        : 0;

    if (!shouldersOk || !elbowsOk || scale < MIN_SHOULDER_SCALE) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-shoulders", 0, false, { scale });
    }

    const wristsOk =
      isLandmarkVisibleInFrame(leftWrist, 0.4) &&
      isLandmarkVisibleInFrame(rightWrist, 0.4);
    if (!wristsOk) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-wrists", 0, false, { scale });
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const leftSign = Math.sign(leftShoulder.x - shoulderMid.x) || -1;
    const rightSign = Math.sign(rightShoulder.x - shoulderMid.x) || 1;

    const guardTop = shoulderMid.y - GUARD_TOP_OFFSET * scale;
    const guardBottom = shoulderMid.y + GUARD_BOTTOM_OFFSET * scale;
    const guardDropY = shoulderMid.y + GUARD_DROP_OFFSET * scale;

    if (leftWrist.y > guardDropY && rightWrist.y > guardDropY) {
      this.onGateFailure();
      return this.makeOutput("framing", "punch-guard-up", 0, false, {
        targetHand: this.targetHand === "left" ? -1 : 1,
        lastHitHand:
          this.lastHitHand === "left" ? -1 : this.lastHitHand === "right" ? 1 : 0,
        punchProgress: 0,
        leftRatio: 0,
        rightRatio: 0,
        armed: this.isTargetArmed() ? 1 : 0,
        wrongHand: 0,
        calibrationProgress: this.guardCalibrated ? 1 : 0,
        scale,
      });
    }

    const worldLandmarks = frame.worldLandmarks;
    const wLS = worldLandmarks?.[POSE_INDEX.LEFT_SHOULDER];
    const wRS = worldLandmarks?.[POSE_INDEX.RIGHT_SHOULDER];
    const worldShouldersOk =
      isWorldLandmarkVisible(wLS, WORLD_MIN_VISIBILITY) &&
      isWorldLandmarkVisible(wRS, WORLD_MIN_VISIBILITY);
    const worldScale = worldShouldersOk
      ? Math.max(
          WORLD_MIN_SCALE,
          Math.hypot(wLS.x - wRS.x, wLS.y - wRS.y, wLS.z - wRS.z),
        )
      : 0;

    const leftArm = this.evaluateArm({
      shoulder: leftShoulder,
      elbow: leftElbow,
      wrist: leftWrist,
      sideSign: leftSign,
      shoulderMid,
      scale,
      safeAspect,
      guardTop,
      guardBottom,
      wShoulder: worldShouldersOk ? wLS : undefined,
      wElbow: worldLandmarks?.[POSE_INDEX.LEFT_ELBOW],
      wWrist: worldLandmarks?.[POSE_INDEX.LEFT_WRIST],
      worldScale,
    });

    const rightArm = this.evaluateArm({
      shoulder: rightShoulder,
      elbow: rightElbow,
      wrist: rightWrist,
      sideSign: rightSign,
      shoulderMid,
      scale,
      safeAspect,
      guardTop,
      guardBottom,
      wShoulder: worldShouldersOk ? wRS : undefined,
      wElbow: worldLandmarks?.[POSE_INDEX.RIGHT_ELBOW],
      wWrist: worldLandmarks?.[POSE_INDEX.RIGHT_WRIST],
      worldScale,
    });

    if (!this.guardCalibrated) {
      const bothInGuardBand =
        leftWrist.y >= guardTop &&
        leftWrist.y <= guardBottom &&
        rightWrist.y >= guardTop &&
        rightWrist.y <= guardBottom;
      const oneRetracted = leftArm.isRetracted || rightArm.isRetracted;

      if (bothInGuardBand && oneRetracted) {
        if (this.guardSinceMs === null) {
          this.guardSinceMs = t;
        }
        if (t - this.guardSinceMs >= INITIAL_GUARD_HOLD_MS) {
          this.guardCalibrated = true;
          this.guardSinceMs = null;
          this.targetHand = "left";
          this.leftArmed = leftArm.isRetracted;
          this.rightArmed = rightArm.isRetracted;
          this.phase = this.leftArmed ? "ready" : "retracting";
        }
      } else {
        this.guardSinceMs = null;
      }

      if (!this.guardCalibrated) {
        const calibrationProgress =
          this.guardSinceMs !== null
            ? clamp((t - this.guardSinceMs) / INITIAL_GUARD_HOLD_MS, 0, 1)
            : 0;
        return this.makeOutput("awaiting-guard", "punch-ready", 0, true, {
          targetHand: -1,
          lastHitHand: 0,
          punchProgress: 0,
          leftRatio: leftArm.ratio,
          rightRatio: rightArm.ratio,
          armed: 0,
          wrongHand: 0,
          calibrationProgress,
          scale,
        });
      }
    }

    if (leftArm.isRetracted) {
      this.leftArmed = true;
    }
    if (rightArm.isRetracted) {
      this.rightArmed = true;
    }

    const targetArm = this.targetHand === "left" ? leftArm : rightArm;
    const otherHand: PunchHand = this.targetHand === "left" ? "right" : "left";
    const otherArm = otherHand === "left" ? leftArm : rightArm;
    const targetArmed = this.isTargetArmed();
    const otherArmed = otherHand === "left" ? this.leftArmed : this.rightArmed;

    let repCompleted = false;

    if (!targetArmed) {
      this.strikeSinceMs = null;
      this.phase = "retracting";
    } else if (targetArm.isExtendedStrike) {
      if (this.strikeSinceMs === null) {
        this.strikeSinceMs = t;
      }
      if (t - this.strikeSinceMs >= STRIKE_DEBOUNCE_MS) {
        this.reps += 1;
        repCompleted = true;
        this.lastHitHand = this.targetHand;
        if (this.targetHand === "left") {
          this.leftArmed = false;
        } else {
          this.rightArmed = false;
        }
        this.strikeSinceMs = null;
        this.targetHand = this.targetHand === "left" ? "right" : "left";
        this.phase = this.isTargetArmed() ? "ready" : "retracting";
      } else {
        this.phase = "punching";
      }
    } else {
      this.strikeSinceMs = null;
      this.phase = targetArm.ratio >= 0.45 ? "punching" : "ready";
    }

    const currentTargetArm = this.targetHand === "left" ? leftArm : rightArm;
    const wrongHand =
      !repCompleted &&
      !targetArm.isExtendedStrike &&
      otherArm.isExtendedStrike &&
      (otherHand !== this.lastHitHand || otherArmed);

    const punchProgress = repCompleted
      ? 1
      : this.phase === "retracting"
        ? 0
        : clamp(currentTargetArm.ratio, 0, 1);

    const guidance: GuidanceCode = wrongHand
      ? "punch-wrong-hand"
      : this.phase === "retracting"
        ? "punch-retract"
        : this.targetHand === "left"
          ? "punch-left"
          : "punch-right";

    return this.makeOutput(
      this.phase,
      guidance,
      punchProgress,
      true,
      {
        targetHand: this.targetHand === "left" ? -1 : 1,
        lastHitHand:
          this.lastHitHand === "left" ? -1 : this.lastHitHand === "right" ? 1 : 0,
        punchProgress,
        leftRatio: leftArm.ratio,
        rightRatio: rightArm.ratio,
        armed: this.isTargetArmed() ? 1 : 0,
        wrongHand: wrongHand ? 1 : 0,
        calibrationProgress: 1,
        scale,
      },
      repCompleted,
    );
  }

  private evaluateArm(input: {
    shoulder: NormalizedLandmark;
    elbow: NormalizedLandmark;
    wrist: NormalizedLandmark;
    sideSign: number;
    shoulderMid: { x: number; y: number };
    scale: number;
    safeAspect: number;
    guardTop: number;
    guardBottom: number;
    wShoulder: Landmark | undefined;
    wElbow: Landmark | undefined;
    wWrist: Landmark | undefined;
    worldScale: number;
  }): ArmEvaluation {
    const {
      shoulder,
      elbow,
      wrist,
      sideSign,
      shoulderMid,
      scale,
      safeAspect,
      guardTop,
      guardBottom,
      wShoulder,
      wElbow,
      wWrist,
      worldScale,
    } = input;

    const wristOut =
      ((wrist.x - shoulderMid.x) * sideSign * safeAspect) / scale;
    const inGuardBand = wrist.y >= guardTop && wrist.y <= guardBottom;
    const isAimedAtBag =
      Math.abs((wrist.x - shoulderMid.x) * safeAspect) / scale <=
        BAG_AIM_MAX_X_RATIO && inGuardBand;

    if (
      wShoulder &&
      worldScale > 0 &&
      isWorldLandmarkVisible(wElbow, WORLD_MIN_VISIBILITY) &&
      isWorldLandmarkVisible(wWrist, WORLD_MIN_VISIBILITY)
    ) {
      const forwardRatio = (wShoulder.z - wWrist.z) / worldScale;
      const elbowAngle = angle3D(wShoulder, wElbow, wWrist);

      const isRetracted =
        (forwardRatio <= WORLD_RETRACT_MAX_FORWARD &&
          (elbowAngle === null || elbowAngle <= WORLD_RETRACT_MAX_ELBOW_DEG)) ||
        (wristOut >= WORLD_RETRACT_WIDE_WRIST_OUT &&
          forwardRatio <= WORLD_RETRACT_WIDE_MAX_FORWARD);

      const isExtendedStrike =
        isAimedAtBag &&
        (forwardRatio >= WORLD_STRIKE_FORWARD ||
          (elbowAngle !== null &&
            elbowAngle >= WORLD_STRIKE_COMBO_ELBOW_DEG &&
            forwardRatio >= WORLD_STRIKE_COMBO_FORWARD) ||
          (elbowAngle !== null &&
            elbowAngle >= WORLD_STRIKE_CROSS_ELBOW_DEG &&
            wristOut <= WORLD_STRIKE_CROSS_MAX_WRIST_OUT));

      const forwardProg = forwardRatio / WORLD_STRIKE_FORWARD;
      const comboProg =
        elbowAngle !== null && forwardRatio >= WORLD_STRIKE_COMBO_FORWARD
          ? Math.min(
              forwardRatio / WORLD_STRIKE_COMBO_FORWARD,
              (elbowAngle - 90) / (WORLD_STRIKE_COMBO_ELBOW_DEG - 90),
            )
          : 0;
      const crossProg =
        elbowAngle !== null && wristOut <= WORLD_STRIKE_CROSS_MAX_WRIST_OUT
          ? (elbowAngle - 90) / (WORLD_STRIKE_CROSS_ELBOW_DEG - 90)
          : 0;

      const ratio = isAimedAtBag
        ? clamp(Math.max(forwardProg, comboProg, crossProg, 0), 0, 1.35)
        : clamp(forwardProg * 0.5, 0, 0.65);

      return { isRetracted, isExtendedStrike, ratio };
    }

    const elbowAngle2D = angle2DAspect(shoulder, elbow, wrist, safeAspect);
    const reach2D = aspectDistance(wrist, shoulder, safeAspect) / scale;

    const isRetracted = wristOut >= FALLBACK_RETRACT_WRIST_OUT && inGuardBand;
    const isExtendedStrike =
      wristOut <= FALLBACK_STRIKE_MAX_WRIST_OUT &&
      inGuardBand &&
      ((elbowAngle2D !== null &&
        elbowAngle2D >= FALLBACK_STRIKE_MIN_ELBOW_DEG) ||
        reach2D >= FALLBACK_STRIKE_MIN_REACH);

    const inwardProg =
      (0.55 - wristOut) / (0.55 - FALLBACK_STRIKE_MAX_WRIST_OUT);
    const ratio = inGuardBand
      ? clamp(Math.max(inwardProg, isExtendedStrike ? 1 : 0), 0, 1.35)
      : 0;

    return { isRetracted, isExtendedStrike, ratio };
  }

  private isTargetArmed(): boolean {
    return this.targetHand === "left" ? this.leftArmed : this.rightArmed;
  }

  private onGateFailure(): void {
    this.guardSinceMs = null;
    this.strikeSinceMs = null;
    if (!this.guardCalibrated) {
      this.phase = "awaiting-guard";
    } else if (this.phase === "punching") {
      this.phase = this.isTargetArmed() ? "ready" : "retracting";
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
