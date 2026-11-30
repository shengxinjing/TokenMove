import type { Landmark, NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  angle3D,
  aspectDistance,
  clamp,
  getVisibility,
  isWorldLandmarkVisible,
  midpoint,
} from "./pose-math.js";
import type {
  ExerciseTracker,
  GuidanceCode,
  PoseFrame,
  TrackerOutput,
} from "./types.js";

export type PunchHand = "left" | "right";
type ActivePunchPhase = "awaiting-guard" | "ready" | "punching" | "retracting";

export interface PunchBagBox {
  readonly centerX: number;
  readonly centerY: number;
  readonly halfW: number;
  readonly halfH: number;
  readonly hitHalfW: number;
  readonly hitHalfH: number;
  readonly retractHalfW: number;
  readonly retractHalfH: number;
}

export interface PunchFistPoint {
  readonly x: number;
  readonly y: number;
  readonly source: "knuckles" | "wrist";
}

const MIN_SHOULDER_SCALE = 0.04;
const SHOULDER_MIN_VISIBILITY = 0.35;
const HAND_MIN_VISIBILITY = 0.28;
const LOOSE_FRAME_MIN_X = -0.1;
const LOOSE_FRAME_MAX_X = 1.1;
const LOOSE_FRAME_MIN_Y = -0.06;
const LOOSE_FRAME_MAX_Y = 1.1;

const INITIAL_GUARD_HOLD_MS = 80;
const STRIKE_DEBOUNCE_MS = 25;
const RETRACT_HOLD_MS = 50;
const PER_HAND_COOLDOWN_MS = 250;
const GLOBAL_HIT_COOLDOWN_MS = 140;
const COMBO_WINDOW_MS = 2800;

const WORLD_MIN_VISIBILITY = 0.35;
const WORLD_MIN_SCALE = 0.16;
const WORLD_RETRACT_MAX_FORWARD = 0.44;
const WORLD_RETRACT_DROP_DELTA = 0.18;
const WORLD_STRIKE_FORWARD = 0.62;
const WORLD_STRIKE_MIN_DELTA = 0.2;
const WORLD_STRIKE_ELBOW_DEG = 132;
const WORLD_STRIKE_ELBOW_FORWARD = 0.52;
const WORLD_STRIKE_ELBOW_DELTA = 0.18;

interface HandRuntimeState {
  armed2D: boolean;
  armed3D: boolean;
  minRetractForward: number;
  lastStrikeForward: number;
  lastHitMode: 0 | 1 | 2;
  lastHitFistSource: "knuckles" | "wrist" | null;
  retract2DSinceMs: number | null;
  retract3DSinceMs: number | null;
  strikeSinceMs: number | null;
  cooldownUntilMs: number;
}

interface HandEvaluation {
  readonly fist: PunchFistPoint | null;
  readonly inGuardBand: boolean;
  readonly insideHitBox: boolean;
  readonly outsideRetractBox: boolean;
  readonly forwardRatio: number | null;
  readonly isStrike2D: boolean;
  readonly isStrike3D: boolean;
  readonly isStrike: boolean;
  readonly strikeMode: 0 | 1 | 2;
  readonly progress: number;
}

function isLooseInFrame(
  lm: NormalizedLandmark | undefined,
  minVisibility: number,
): lm is NormalizedLandmark {
  if (!lm) {
    return false;
  }
  return (
    getVisibility(lm) >= minVisibility &&
    Number.isFinite(lm.x) &&
    Number.isFinite(lm.y) &&
    lm.x >= LOOSE_FRAME_MIN_X &&
    lm.x <= LOOSE_FRAME_MAX_X &&
    lm.y >= LOOSE_FRAME_MIN_Y &&
    lm.y <= LOOSE_FRAME_MAX_Y
  );
}

/**
 * Shared normalized punching-bag geometry used by both collision detection
 * and the Canvas overlay so the visual bag and hitbox match pixel-for-pixel
 * across desktop webcams, portrait phones, and mirrored/unmirrored cameras.
 */
export function computePunchBagBox(
  shoulderMid: { readonly x: number; readonly y: number },
  scale: number,
  aspectRatio: number,
): PunchBagBox {
  const safeAspect =
    Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const safeScale =
    Number.isFinite(scale) && scale > 0 ? scale : 0.35;

  const bagH = clamp(safeScale * 0.66, 0.26, 0.36);
  const halfH = bagH / 2;
  const visualWidthH = clamp(safeScale * 0.32, 0.12, 0.19);
  const halfW = Math.min(0.11, visualWidthH / (2 * safeAspect));

  const centerX = clamp(shoulderMid.x, 0.32, 0.68);
  const centerY = clamp(
    shoulderMid.y - bagH * 0.12,
    0.16 + halfH,
    0.8 - halfH,
  );

  // Hit padding matches the rendered boxing-glove contact halo.
  const hitPadH = 0.028;
  const hitPadW = Math.min(0.032, hitPadH / safeAspect);
  // Retract padding adds hysteresis outside hitBox so edge jitter never double-counts.
  const retractPadH = 0.064;
  const retractPadW = Math.min(0.064, retractPadH / safeAspect);

  return {
    centerX,
    centerY,
    halfW,
    halfH,
    hitHalfW: halfW + hitPadW,
    hitHalfH: halfH + hitPadH,
    retractHalfW: halfW + retractPadW,
    retractHalfH: halfH + retractPadH,
  };
}

/**
 * Resolves the fist/knuckle point for a hand. Prefers the midpoint of
 * INDEX + PINKY when coherent with the wrist so hits register on the actual
 * knuckles/glove instead of the wrist cuff, and falls back safely to WRIST
 * if finger landmarks glitch or are occluded.
 */
export function resolvePunchFistPoint(
  landmarks: readonly NormalizedLandmark[],
  hand: PunchHand,
  scale: number,
  aspectRatio: number,
): PunchFistPoint | null {
  const safeAspect =
    Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const safeScale =
    Number.isFinite(scale) && scale > 0 ? scale : 0.35;

  const wrist =
    landmarks[hand === "left" ? POSE_INDEX.LEFT_WRIST : POSE_INDEX.RIGHT_WRIST];
  const index =
    landmarks[hand === "left" ? POSE_INDEX.LEFT_INDEX : POSE_INDEX.RIGHT_INDEX];
  const pinky =
    landmarks[hand === "left" ? POSE_INDEX.LEFT_PINKY : POSE_INDEX.RIGHT_PINKY];

  const wristOk = isLooseInFrame(wrist, HAND_MIN_VISIBILITY);
  const indexOk = isLooseInFrame(index, HAND_MIN_VISIBILITY);
  const pinkyOk = isLooseInFrame(pinky, HAND_MIN_VISIBILITY);

  const maxKnuckleWristDist = clamp(safeScale * 0.48, 0.08, 0.24);
  const maxFingerSpread = clamp(safeScale * 0.35, 0.06, 0.16);

  if (indexOk && pinkyOk) {
    const knuckle = midpoint(index, pinky);
    const spread = aspectDistance(index, pinky, safeAspect);
    if (spread <= maxFingerSpread) {
      if (!wristOk) {
        return { x: knuckle.x, y: knuckle.y, source: "knuckles" };
      }
      if (aspectDistance(knuckle, wrist, safeAspect) <= maxKnuckleWristDist) {
        return { x: knuckle.x, y: knuckle.y, source: "knuckles" };
      }
    }
  }

  if (wristOk) {
    const singleFinger = indexOk ? index : pinkyOk ? pinky : null;
    if (
      singleFinger &&
      aspectDistance(singleFinger, wrist, safeAspect) <= maxKnuckleWristDist
    ) {
      return {
        x: singleFinger.x * 0.65 + wrist.x * 0.35,
        y: singleFinger.y * 0.65 + wrist.y * 0.35,
        source: "knuckles",
      };
    }
    return { x: wrist.x, y: wrist.y, source: "wrist" };
  }

  return null;
}

function isInsideBox(
  point: { readonly x: number; readonly y: number },
  centerX: number,
  centerY: number,
  halfW: number,
  halfH: number,
): boolean {
  return (
    Math.abs(point.x - centerX) <= halfW &&
    Math.abs(point.y - centerY) <= halfH
  );
}

function isValid2DRetraction(
  fist: PunchFistPoint,
  bag: PunchBagBox,
  ownSideSign: -1 | 0 | 1,
  extraHalfW: number,
  extraHalfH: number,
): boolean {
  const retractHalfW = bag.retractHalfW + extraHalfW;
  const retractHalfH = bag.retractHalfH + extraHalfH;
  if (ownSideSign === 0) {
    return !isInsideBox(
      fist,
      bag.centerX,
      bag.centerY,
      retractHalfW,
      retractHalfH,
    );
  }
  const signedDx = (fist.x - bag.centerX) * ownSideSign;
  const retractedOwnSide = signedDx > retractHalfW;
  const retractedBelow =
    fist.y > bag.centerY + retractHalfH && signedDx >= -bag.halfW;
  return retractedOwnSide || retractedBelow;
}

function createHandRuntimeState(): HandRuntimeState {
  return {
    armed2D: false,
    armed3D: false,
    minRetractForward: 0,
    lastStrikeForward: 0,
    lastHitMode: 0,
    lastHitFistSource: null,
    retract2DSinceMs: null,
    retract3DSinceMs: null,
    strikeSinceMs: null,
    cooldownUntilMs: 0,
  };
}

/**
 * Seated-friendly virtual punching bag tracker.
 * - Requires only visible shoulders + at least one raised fist (elbows never required).
 * - Uses shared WYSIWYG bag geometry so punching the rendered heavy bag in 2D always counts,
 *   and also accepts straight-at-camera 3D depth jabs without having to straighten arms into a screen.
 * - Supports free-hand combos with per-hand retract hysteresis and cooldown anti-cheat.
 */
export class PunchBagTracker implements ExerciseTracker {
  readonly id = "punch-bag" as const;

  private phase: ActivePunchPhase = "awaiting-guard";
  private guardCalibrated = false;
  private guardSinceMs: number | null = null;
  private suggestedHand: PunchHand = "left";
  private lastHitHand: PunchHand | null = null;
  private lastHitAtMs: number | null = null;
  private globalCooldownUntilMs = 0;
  private combo = 0;
  private leftState: HandRuntimeState = createHandRuntimeState();
  private rightState: HandRuntimeState = createHandRuntimeState();
  private reps = 0;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "awaiting-guard";
    this.guardCalibrated = false;
    this.guardSinceMs = null;
    this.suggestedHand = "left";
    this.lastHitHand = null;
    this.lastHitAtMs = null;
    this.globalCooldownUntilMs = 0;
    this.combo = 0;
    this.leftState = createHandRuntimeState();
    this.rightState = createHandRuntimeState();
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
    const safeAspect =
      Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0
        ? frame.aspectRatio
        : 1;

    const shouldersOk =
      isLooseInFrame(leftShoulder, SHOULDER_MIN_VISIBILITY) &&
      isLooseInFrame(rightShoulder, SHOULDER_MIN_VISIBILITY);

    if (!shouldersOk || !leftShoulder || !rightShoulder) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-shoulders", 0, false, {});
    }

    const scale = aspectDistance(leftShoulder, rightShoulder, safeAspect);
    if (!Number.isFinite(scale) || scale < MIN_SHOULDER_SCALE) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-shoulders", 0, false, { scale });
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const bag = computePunchBagBox(shoulderMid, scale, safeAspect);

    const leftFist = resolvePunchFistPoint(landmarks, "left", scale, safeAspect);
    const rightFist = resolvePunchFistPoint(
      landmarks,
      "right",
      scale,
      safeAspect,
    );

    if (!leftFist && !rightFist) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-wrists", 0, false, {
        scale,
        bagCenterX: bag.centerX,
        bagCenterY: bag.centerY,
      });
    }

    const guardTop = bag.centerY - bag.halfH - Math.max(0.22, scale * 0.65);
    const guardDropY = Math.min(
      1.02,
      Math.max(shoulderMid.y + scale * 0.95, bag.centerY + bag.halfH + 0.16),
    );

    const leftInBand =
      leftFist !== null && leftFist.y >= guardTop && leftFist.y <= guardDropY;
    const rightInBand =
      rightFist !== null &&
      rightFist.y >= guardTop &&
      rightFist.y <= guardDropY;

    if (!leftInBand && !rightInBand) {
      this.onGateFailure();
      this.leftState.armed2D = false;
      this.leftState.armed3D = false;
      this.rightState.armed2D = false;
      this.rightState.armed3D = false;
      return this.makeOutput("framing", "punch-guard-up", 0, false, {
        scale,
        bagCenterX: bag.centerX,
        bagCenterY: bag.centerY,
      });
    }

    // Optional 3D world landmarks for straight-at-camera depth jabs.
    const world = frame.worldLandmarks;
    const wLeftShoulder = world?.[POSE_INDEX.LEFT_SHOULDER];
    const wRightShoulder = world?.[POSE_INDEX.RIGHT_SHOULDER];
    let worldScale = 0;
    if (
      isWorldLandmarkVisible(wLeftShoulder, WORLD_MIN_VISIBILITY) &&
      isWorldLandmarkVisible(wRightShoulder, WORLD_MIN_VISIBILITY)
    ) {
      const dist = Math.hypot(
        wLeftShoulder.x - wRightShoulder.x,
        wLeftShoulder.y - wRightShoulder.y,
        wLeftShoulder.z - wRightShoulder.z,
      );
      if (Number.isFinite(dist) && dist >= WORLD_MIN_SCALE) {
        worldScale = dist;
      }
    }

    const shoulderSpanX = Math.abs(leftShoulder.x - rightShoulder.x);
    const leftSideSign: -1 | 0 | 1 =
      shoulderSpanX >= 0.01
        ? leftShoulder.x >= rightShoulder.x
          ? 1
          : -1
        : 0;
    const rightSideSign: -1 | 0 | 1 = (leftSideSign * -1) as -1 | 0 | 1;

    const leftEval = this.evaluateAndUpdateHand({
      hand: "left",
      state: this.leftState,
      fist: leftFist,
      inGuardBand: leftInBand,
      ownSideSign: leftSideSign,
      bag,
      scale,
      safeAspect,
      t,
      wShoulder: worldScale > 0 ? wLeftShoulder : undefined,
      wElbow: world?.[POSE_INDEX.LEFT_ELBOW],
      wWrist: world?.[POSE_INDEX.LEFT_WRIST],
      worldScale,
    });

    const rightEval = this.evaluateAndUpdateHand({
      hand: "right",
      state: this.rightState,
      fist: rightFist,
      inGuardBand: rightInBand,
      ownSideSign: rightSideSign,
      bag,
      scale,
      safeAspect,
      t,
      wShoulder: worldScale > 0 ? wRightShoulder : undefined,
      wElbow: world?.[POSE_INDEX.RIGHT_ELBOW],
      wWrist: world?.[POSE_INDEX.RIGHT_WRIST],
      worldScale,
    });

    const leftReady =
      leftEval.inGuardBand &&
      (this.leftState.armed2D || this.leftState.armed3D);
    const rightReady =
      rightEval.inGuardBand &&
      (this.rightState.armed2D || this.rightState.armed3D);

    // Quick initial guard activation (at least one raised fist for 80ms).
    if (!this.guardCalibrated) {
      this.phase = "awaiting-guard";
      if (this.guardSinceMs === null) {
        this.guardSinceMs = t;
      }
      const holdMs = Math.max(0, t - this.guardSinceMs);
      const calibrationProgress = clamp(holdMs / INITIAL_GUARD_HOLD_MS, 0, 1);

      if (holdMs < INITIAL_GUARD_HOLD_MS) {
        return this.makeOutput(
          "awaiting-guard",
          "punch-ready",
          calibrationProgress,
          true,
          {
            calibrationProgress,
            targetHand: this.suggestedHand === "left" ? -1 : 1,
            lastHitHand: 0,
            leftArmed: leftReady ? 1 : 0,
            rightArmed: rightReady ? 1 : 0,
            armed: leftReady || rightReady ? 1 : 0,
            wrongHand: 0,
            combo: this.combo,
            punchProgress: 0,
            scale,
            bagCenterX: bag.centerX,
            bagCenterY: bag.centerY,
            bagHalfW: bag.halfW,
            bagHalfH: bag.halfH,
          },
        );
      }

      this.guardCalibrated = true;
      this.guardSinceMs = null;
      this.phase = leftReady || rightReady ? "ready" : "retracting";
    }

    // Expire combo counter cleanly after inactivity.
    if (
      this.lastHitAtMs !== null &&
      t - this.lastHitAtMs > COMBO_WINDOW_MS
    ) {
      this.combo = 0;
    }

    // Evaluate per-hand strike onset & debounce; either armed hand can score
    // outside the short global inter-hand refractory window.
    const globalCooldownActive = t < this.globalCooldownUntilMs;
    if (globalCooldownActive) {
      this.leftState.strikeSinceMs = null;
      this.rightState.strikeSinceMs = null;
    }
    const leftTriggered = globalCooldownActive
      ? false
      : this.updateStrikeDebounce(this.leftState, leftEval, t);
    const rightTriggered = globalCooldownActive
      ? false
      : this.updateStrikeDebounce(this.rightState, rightEval, t);

    let hitHand: PunchHand | null = null;
    let hitMode: 0 | 1 | 2 = 0;
    if (leftTriggered && rightTriggered) {
      hitHand =
        leftEval.progress === rightEval.progress
          ? this.suggestedHand
          : leftEval.progress > rightEval.progress
            ? "left"
            : "right";
      hitMode =
        hitHand === "left" ? leftEval.strikeMode : rightEval.strikeMode;
    } else if (leftTriggered) {
      hitHand = "left";
      hitMode = leftEval.strikeMode;
    } else if (rightTriggered) {
      hitHand = "right";
      hitMode = rightEval.strikeMode;
    }

    let repCompleted = false;
    if (hitHand !== null) {
      const hitState = hitHand === "left" ? this.leftState : this.rightState;
      const hitEval = hitHand === "left" ? leftEval : rightEval;
      const otherState = hitHand === "left" ? this.rightState : this.leftState;
      const otherEval = hitHand === "left" ? rightEval : leftEval;

      this.reps += 1;
      repCompleted = true;
      this.lastHitHand = hitHand;
      this.suggestedHand = hitHand === "left" ? "right" : "left";
      this.combo =
        this.lastHitAtMs !== null && t - this.lastHitAtMs <= COMBO_WINDOW_MS
          ? this.combo + 1
          : 1;
      this.lastHitAtMs = t;
      this.globalCooldownUntilMs = t + GLOBAL_HIT_COOLDOWN_MS;

      hitState.armed2D = false;
      hitState.armed3D = false;
      hitState.lastHitMode = hitMode;
      hitState.lastHitFistSource = hitEval.fist?.source ?? null;
      hitState.retract2DSinceMs = null;
      hitState.retract3DSinceMs = null;
      hitState.strikeSinceMs = null;
      hitState.cooldownUntilMs = t + PER_HAND_COOLDOWN_MS;
      hitState.lastStrikeForward =
        hitMode === 2 ? (hitEval.forwardRatio ?? 0) : 0;

      // Co-disarm the opposite hand if it is simultaneously striking, parked in the bag,
      // or collapsed onto the punching fist so a single impact never scores twice.
      const collapseThreshold = clamp(scale * 0.16, 0.045, 0.09);
      const handsCollapsed =
        hitEval.fist !== null &&
        otherEval.fist !== null &&
        aspectDistance(hitEval.fist, otherEval.fist, safeAspect) <=
          collapseThreshold;
      if (otherEval.isStrike || otherEval.insideHitBox || handsCollapsed) {
        const otherHitMode: 0 | 1 | 2 =
          otherEval.strikeMode ||
          (otherEval.insideHitBox || handsCollapsed ? 1 : hitMode);
        otherState.armed2D = false;
        otherState.armed3D = false;
        otherState.lastHitMode = otherHitMode;
        otherState.lastHitFistSource = otherEval.fist?.source ?? null;
        otherState.retract2DSinceMs = null;
        otherState.retract3DSinceMs = null;
        otherState.strikeSinceMs = null;
        otherState.cooldownUntilMs = Math.max(
          otherState.cooldownUntilMs,
          t + PER_HAND_COOLDOWN_MS,
        );
        otherState.lastStrikeForward =
          otherHitMode === 2
            ? Math.max(otherState.lastStrikeForward, otherEval.forwardRatio ?? 0)
            : 0;
      }
    }

    const leftArmedAfter =
      leftEval.inGuardBand &&
      (this.leftState.armed2D || this.leftState.armed3D);
    const rightArmedAfter =
      rightEval.inGuardBand &&
      (this.rightState.armed2D || this.rightState.armed3D);
    const anyArmedAfter = leftArmedAfter || rightArmedAfter;

    const punchProgress = repCompleted
      ? 1
      : Math.max(
          leftArmedAfter ? leftEval.progress : 0,
          rightArmedAfter ? rightEval.progress : 0,
        );

    let guidance: GuidanceCode;
    if (repCompleted) {
      this.phase = "punching";
      guidance = this.suggestedHand === "left" ? "punch-left" : "punch-right";
    } else if (!anyArmedAfter) {
      this.phase = "retracting";
      guidance = "punch-retract";
    } else if (
      this.leftState.strikeSinceMs !== null ||
      this.rightState.strikeSinceMs !== null ||
      punchProgress >= 0.5
    ) {
      this.phase = "punching";
      guidance = this.suggestedHand === "left" ? "punch-left" : "punch-right";
    } else {
      this.phase = "ready";
      guidance = this.suggestedHand === "left" ? "punch-left" : "punch-right";
    }

    return this.makeOutput(
      this.phase,
      guidance,
      clamp(punchProgress, 0, 1),
      true,
      {
        punchProgress: clamp(punchProgress, 0, 1),
        leftRatio: leftEval.progress,
        rightRatio: rightEval.progress,
        targetHand: this.suggestedHand === "left" ? -1 : 1,
        lastHitHand:
          this.lastHitHand === null ? 0 : this.lastHitHand === "left" ? -1 : 1,
        leftArmed: leftArmedAfter ? 1 : 0,
        rightArmed: rightArmedAfter ? 1 : 0,
        armed: anyArmedAfter ? 1 : 0,
        wrongHand: 0,
        combo: this.combo,
        hitMode,
        calibrationProgress: 1,
        scale,
        bagCenterX: bag.centerX,
        bagCenterY: bag.centerY,
        bagHalfW: bag.halfW,
        bagHalfH: bag.halfH,
      },
      repCompleted,
    );
  }

  private evaluateAndUpdateHand(input: {
    hand: PunchHand;
    state: HandRuntimeState;
    fist: PunchFistPoint | null;
    inGuardBand: boolean;
    ownSideSign: -1 | 0 | 1;
    bag: PunchBagBox;
    scale: number;
    safeAspect: number;
    t: number;
    wShoulder: Landmark | undefined;
    wElbow: Landmark | undefined;
    wWrist: Landmark | undefined;
    worldScale: number;
  }): HandEvaluation {
    const {
      state,
      fist,
      inGuardBand,
      ownSideSign,
      bag,
      scale,
      safeAspect,
      t,
      wShoulder,
      wElbow,
      wWrist,
      worldScale,
    } = input;

    if (!fist || !inGuardBand) {
      state.armed2D = false;
      state.armed3D = false;
      state.strikeSinceMs = null;
      state.retract2DSinceMs = null;
      state.retract3DSinceMs = null;
      return {
        fist,
        inGuardBand: false,
        insideHitBox: false,
        outsideRetractBox: false,
        forwardRatio: null,
        isStrike2D: false,
        isStrike3D: false,
        isStrike: false,
        strikeMode: 0,
        progress: 0,
      };
    }

    const insideHitBox = isInsideBox(
      fist,
      bag.centerX,
      bag.centerY,
      bag.hitHalfW,
      bag.hitHalfH,
    );
    const outsideRetractBox = !isInsideBox(
      fist,
      bag.centerX,
      bag.centerY,
      bag.retractHalfW,
      bag.retractHalfH,
    );

    const needsWristCuffMargin =
      !state.armed2D &&
      state.lastHitFistSource === "knuckles" &&
      fist.source === "wrist";
    const cuffExtraH = needsWristCuffMargin
      ? clamp(scale * 0.14, 0.028, 0.06)
      : 0;
    const cuffExtraW = cuffExtraH / safeAspect;

    const retracted2DNow = isValid2DRetraction(
      fist,
      bag,
      ownSideSign,
      cuffExtraW,
      cuffExtraH,
    );
    if (retracted2DNow) {
      if (state.retract2DSinceMs === null) {
        state.retract2DSinceMs = t;
      }
    } else {
      state.retract2DSinceMs = null;
    }
    const retract2DHeld =
      state.retract2DSinceMs !== null &&
      t - state.retract2DSinceMs >= RETRACT_HOLD_MS;

    const cooldownActive = t < state.cooldownUntilMs;

    // Optional 3D depth evaluation (elbow is optional bonus, never required).
    let forwardRatio: number | null = null;
    let elbowAngle: number | null = null;
    let worldRetractedNow = false;
    let retract3DHeld = false;
    if (
      wShoulder &&
      worldScale > 0 &&
      isWorldLandmarkVisible(wWrist, WORLD_MIN_VISIBILITY)
    ) {
      forwardRatio = (wShoulder.z - wWrist.z) / worldScale;
      if (isWorldLandmarkVisible(wElbow, WORLD_MIN_VISIBILITY)) {
        elbowAngle = angle3D(wShoulder, wElbow, wWrist);
      }

      if (!state.armed3D && state.lastHitMode === 2) {
        state.lastStrikeForward = Math.max(
          state.lastStrikeForward,
          forwardRatio,
        );
      }

      const retractCeiling =
        state.lastStrikeForward > 0
          ? Math.min(
              WORLD_RETRACT_MAX_FORWARD,
              state.lastStrikeForward - WORLD_RETRACT_DROP_DELTA,
            )
          : WORLD_RETRACT_MAX_FORWARD;
      worldRetractedNow = forwardRatio <= retractCeiling;

      if (worldRetractedNow) {
        if (state.retract3DSinceMs === null) {
          state.retract3DSinceMs = t;
        }
      } else {
        state.retract3DSinceMs = null;
      }
      retract3DHeld =
        state.retract3DSinceMs !== null &&
        t - state.retract3DSinceMs >= RETRACT_HOLD_MS;
    } else {
      state.armed3D = false;
      state.retract3DSinceMs = null;
    }

    // Unified cross-mode re-arming:
    // - After a 2D bag hit (lastHitMode === 1), require sustained own-side/below-bag 2D retraction
    //   before EITHER armed2D or armed3D can re-arm.
    // - After a 3D straight-at-camera jab (lastHitMode === 2), require sustained 3D retraction
    //   (or 2D retraction if world landmarks disappear) before EITHER armed3D or armed2D can re-arm.
    if (!cooldownActive) {
      if (state.lastHitMode === 1) {
        if (retract2DHeld) {
          state.armed2D = true;
          state.lastHitMode = 0;
          state.lastHitFistSource = null;
          state.lastStrikeForward = 0;
        }
      } else if (state.lastHitMode === 2) {
        if (worldScale > 0 ? retract3DHeld : retract2DHeld) {
          state.lastHitMode = 0;
          state.lastHitFistSource = null;
          state.lastStrikeForward = 0;
          if (forwardRatio !== null) {
            state.armed3D = true;
            state.minRetractForward = forwardRatio;
          }
          if (retract2DHeld) {
            state.armed2D = true;
          }
        }
      }

      if (state.lastHitMode === 0) {
        if (retract2DHeld) {
          state.armed2D = true;
        }
        if (forwardRatio !== null && worldRetractedNow) {
          if (state.armed3D) {
            state.minRetractForward = Math.min(
              state.minRetractForward,
              forwardRatio,
            );
          } else if (retract3DHeld) {
            state.armed3D = true;
            state.minRetractForward = forwardRatio;
          }
        }
      }
    }

    const isStrike2D = !cooldownActive && state.armed2D && insideHitBox;

    // 3D straight-at-camera jab zone (allows punching straight forward even slightly beside bag center).
    const aimHalfW = Math.max(
      bag.hitHalfW * 1.9,
      (scale * 0.72) / safeAspect,
    );
    const aimHalfH = bag.hitHalfH + 0.1;
    const inAimZone3D = isInsideBox(
      fist,
      bag.centerX,
      bag.centerY,
      aimHalfW,
      aimHalfH,
    );

    let isStrike3D = false;
    let progress3D = 0;
    if (forwardRatio !== null && state.armed3D && inAimZone3D) {
      const delta = forwardRatio - state.minRetractForward;
      const depthStrike =
        forwardRatio >= WORLD_STRIKE_FORWARD &&
        delta >= WORLD_STRIKE_MIN_DELTA;
      const elbowBonusStrike =
        elbowAngle !== null &&
        elbowAngle >= WORLD_STRIKE_ELBOW_DEG &&
        forwardRatio >= WORLD_STRIKE_ELBOW_FORWARD &&
        delta >= WORLD_STRIKE_ELBOW_DELTA;

      isStrike3D = !cooldownActive && (depthStrike || elbowBonusStrike);
      progress3D = clamp(
        Math.min(
          forwardRatio / WORLD_STRIKE_FORWARD,
          delta / WORLD_STRIKE_MIN_DELTA,
        ),
        0,
        1,
      );
    }

    // Smooth 2D proximity progress: stays <= 0.35 in resting guard outside retractBox,
    // then ramps 0.45..0.95 as the fist lunges through the retract halo into hitBox.
    const dxOutsideHit = Math.max(
      0,
      (Math.abs(fist.x - bag.centerX) - bag.hitHalfW) * safeAspect,
    );
    const dyOutsideHit = Math.max(
      0,
      Math.abs(fist.y - bag.centerY) - bag.hitHalfH,
    );
    const distToHitBox = Math.hypot(dxOutsideHit, dyOutsideHit);
    let progress2D = 0;
    if (state.armed2D) {
      if (insideHitBox) {
        progress2D = 1;
      } else if (!outsideRetractBox) {
        const haloSpan = Math.max(0.015, bag.retractHalfH - bag.hitHalfH);
        const insideHaloFrac = clamp(1 - distToHitBox / haloSpan, 0, 1);
        progress2D = 0.45 + insideHaloFrac * 0.5;
      } else {
        const dxOutsideRetract = Math.max(
          0,
          (Math.abs(fist.x - bag.centerX) - bag.retractHalfW) * safeAspect,
        );
        const dyOutsideRetract = Math.max(
          0,
          Math.abs(fist.y - bag.centerY) - bag.retractHalfH,
        );
        const distToRetract = Math.hypot(dxOutsideRetract, dyOutsideRetract);
        const guardApproachRange = Math.max(0.14, scale * 0.4);
        progress2D = clamp(1 - distToRetract / guardApproachRange, 0, 1) * 0.35;
      }
    }

    const isStrike = isStrike2D || isStrike3D;
    const strikeMode: 0 | 1 | 2 = isStrike2D ? 1 : isStrike3D ? 2 : 0;
    const progress = isStrike ? 1 : Math.max(progress2D, progress3D);

    return {
      fist,
      inGuardBand: true,
      insideHitBox,
      outsideRetractBox,
      forwardRatio,
      isStrike2D,
      isStrike3D,
      isStrike,
      strikeMode,
      progress,
    };
  }

  private updateStrikeDebounce(
    state: HandRuntimeState,
    evaluation: HandEvaluation,
    t: number,
  ): boolean {
    if (!evaluation.isStrike) {
      state.strikeSinceMs = null;
      return false;
    }
    if (state.strikeSinceMs === null) {
      state.strikeSinceMs = t;
      return false;
    }
    return t - state.strikeSinceMs >= STRIKE_DEBOUNCE_MS;
  }

  private onGateFailure(): void {
    this.guardSinceMs = null;
    this.leftState.strikeSinceMs = null;
    this.rightState.strikeSinceMs = null;
    this.leftState.retract2DSinceMs = null;
    this.leftState.retract3DSinceMs = null;
    this.rightState.retract2DSinceMs = null;
    this.rightState.retract3DSinceMs = null;
    if (!this.guardCalibrated) {
      this.phase = "awaiting-guard";
    } else if (this.phase === "punching") {
      const anyArmed =
        this.leftState.armed2D ||
        this.leftState.armed3D ||
        this.rightState.armed2D ||
        this.rightState.armed3D;
      this.phase = anyArmed ? "ready" : "retracting";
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
