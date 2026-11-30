import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  aspectDistance,
  clamp,
  getVisibility,
  isLandmarkVisibleInFrame,
  midpoint,
} from "./pose-math.js";
import type {
  ExerciseTracker,
  GuidanceCode,
  PoseFrame,
  TrackerOutput,
} from "./types.js";

type UltramanPhase = "ready" | "charging" | "charged" | "crossing" | "cooldown";

const MIN_SHOULDER_SCALE = 0.04;
const SHOULDER_MIN_VISIBILITY = 0.45;
const ARM_MIN_VISIBILITY = 0.35;

// Step 1: Spread arms wide to charge chest Color Timer.
const SPREAD_SPAN_ENTER = 1.15;
const SPREAD_SPAN_KEEP = 0.98;
const SPREAD_Y_MIN_REL = -0.65;
const SPREAD_Y_MAX_REL = 0.78;
const SPREAD_HOLD_MS = 130;

// Step 2: Form the iconic Ultraman "+" L-cross with forearms in front of chest/face.
const VERTICAL_RISE_MIN = 0.2; // (elbow.y - wrist.y) / scale
const VERTICAL_MAX_TILT_DEG = 40; // angle from straight up
const HORIZ_SPAN_MIN = 0.14; // |wrist.x - elbow.x| * aspect / scale
const HORIZ_MAX_SLOPE_DEG = 42; // angle from horizontal
const CROSS_MIN_ANGLE_DEG = 48;
const CROSS_MAX_ANGLE_DEG = 138;
const CROSS_MAX_CONTACT_DIST = 0.5; // horizontal wrist distance to vertical forearm segment / scale
const CROSS_MIN_WRIST_HEIGHT_DIFF = 0.14; // horizWrist.y - vertWrist.y >= 0.14 * scale

const BEAM_HOLD_MS = 140;
const BEAM_COOLDOWN_MS = 350;

interface CrossEvaluation {
  readonly isCross: boolean;
  readonly crossScore: number;
  readonly verticalSide: -1 | 1; // -1 = left arm vertical, 1 = right arm vertical
  readonly crossAngleDeg: number;
  readonly beamX: number;
  readonly beamY: number;
}

function isArmPointVisible(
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
    lm.x >= -0.08 &&
    lm.x <= 1.08 &&
    lm.y >= -0.08 &&
    lm.y <= 1.08
  );
}

function pointToSegmentDistAspect(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  aspectRatio: number,
): number {
  const sax = ax * aspectRatio;
  const sbx = bx * aspectRatio;
  const spx = px * aspectRatio;
  const dx = sbx - sax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) {
    return Math.hypot(spx - sax, py - ay);
  }
  const t = clamp(((spx - sax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  const cx = sax + dx * t;
  const cy = ay + dy * t;
  return Math.hypot(spx - cx, py - cy);
}

function evaluateOneWayCross(
  vElbow: NormalizedLandmark,
  vWrist: NormalizedLandmark,
  hElbow: NormalizedLandmark,
  hWrist: NormalizedLandmark,
  scale: number,
  safeAspect: number,
  verticalSide: -1 | 1,
): CrossEvaluation {
  const vdx = (vWrist.x - vElbow.x) * safeAspect;
  const vdy = vWrist.y - vElbow.y; // negative when wrist is above elbow
  const vLen = Math.hypot(vdx, vdy);

  const hdx = (hWrist.x - hElbow.x) * safeAspect;
  const hdy = hWrist.y - hElbow.y;
  const hLen = Math.hypot(hdx, hdy);

  if (vLen < 1e-5 || hLen < 1e-5) {
    return {
      isCross: false,
      crossScore: 0,
      verticalSide,
      crossAngleDeg: 0,
      beamX: vWrist.x,
      beamY: vWrist.y,
    };
  }

  const verticalRise = -vdy / scale;
  const verticalTiltDeg =
    (Math.atan2(Math.abs(vdx), Math.max(1e-5, -vdy)) * 180) / Math.PI;

  const horizSpan = Math.abs(hdx) / scale;
  const horizSlopeDeg =
    (Math.atan2(Math.abs(hdy), Math.max(1e-5, Math.abs(hdx))) * 180) / Math.PI;

  const dot = vdx * hdx + vdy * hdy;
  const cosAngle = clamp(dot / (vLen * hLen), -1, 1);
  const crossAngleDeg = (Math.acos(cosAngle) * 180) / Math.PI;

  // Distance from horizontal wrist to the vertical forearm segment (elbow -> wrist).
  const contactDist =
    pointToSegmentDistAspect(
      hWrist.x,
      hWrist.y,
      vElbow.x,
      vElbow.y,
      vWrist.x,
      vWrist.y,
      safeAspect,
    ) / scale;

  const wristHeightDiff = (hWrist.y - vWrist.y) / scale;

  const verticalOk =
    verticalRise >= VERTICAL_RISE_MIN && verticalTiltDeg <= VERTICAL_MAX_TILT_DEG;
  const horizOk =
    horizSpan >= HORIZ_SPAN_MIN && horizSlopeDeg <= HORIZ_MAX_SLOPE_DEG;
  const angleOk =
    crossAngleDeg >= CROSS_MIN_ANGLE_DEG && crossAngleDeg <= CROSS_MAX_ANGLE_DEG;
  const contactOk = contactDist <= CROSS_MAX_CONTACT_DIST;
  const heightDiffOk = wristHeightDiff >= CROSS_MIN_WRIST_HEIGHT_DIFF;

  const isCross =
    verticalOk && horizOk && angleOk && contactOk && heightDiffOk;

  const vScore = clamp(verticalRise / VERTICAL_RISE_MIN, 0, 1);
  const hScore = clamp(horizSpan / HORIZ_SPAN_MIN, 0, 1);
  const angleScore = clamp(
    1 - Math.abs(crossAngleDeg - 90) / 55,
    0,
    1,
  );
  const contactScore = clamp(
    1 - Math.max(0, contactDist - CROSS_MAX_CONTACT_DIST * 0.45) / 0.7,
    0,
    1,
  );
  const crossScore = isCross
    ? 1
    : clamp(vScore * 0.28 + hScore * 0.22 + angleScore * 0.25 + contactScore * 0.25, 0, 0.95);

  return {
    isCross,
    crossScore,
    verticalSide,
    crossAngleDeg,
    beamX: (vWrist.x + vElbow.x) / 2,
    beamY: (vWrist.y + vElbow.y) / 2,
  };
}

/**
 * Seated-friendly Ultraman Spacium Beam ("奥特曼光线") tracker.
 *
 * Step 1 (Charge): Spread both arms wide open to charge the chest Color Timer
 *   (doubles as a quick chest-opener!).
 * Step 2 (Spacium Cross): Form the iconic perpendicular "+" forearm cross in
 *   front of chest/face (either arm vertical, mirror-invariant) and hold 140ms
 *   to fire the Spacium Beam!
 */
export class UltramanBeamTracker implements ExerciseTracker {
  readonly id = "ultraman-beam" as const;

  private phase: UltramanPhase = "ready";
  private reps = 0;
  private spreadSinceMs: number | null = null;
  private crossSinceMs: number | null = null;
  private cooldownUntilMs = 0;
  private lastVerticalSide: -1 | 1 = 1;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "ready";
    this.reps = 0;
    this.spreadSinceMs = null;
    this.crossSinceMs = null;
    this.cooldownUntilMs = 0;
    this.lastVerticalSide = 1;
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
      Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0
        ? frame.aspectRatio
        : 1;

    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const leftElbow = landmarks[POSE_INDEX.LEFT_ELBOW];
    const rightElbow = landmarks[POSE_INDEX.RIGHT_ELBOW];
    const leftWrist = landmarks[POSE_INDEX.LEFT_WRIST];
    const rightWrist = landmarks[POSE_INDEX.RIGHT_WRIST];

    const shouldersOk =
      isLandmarkVisibleInFrame(leftShoulder, SHOULDER_MIN_VISIBILITY) &&
      isLandmarkVisibleInFrame(rightShoulder, SHOULDER_MIN_VISIBILITY);
    const scale =
      leftShoulder && rightShoulder
        ? aspectDistance(leftShoulder, rightShoulder, safeAspect)
        : 0;

    if (!shouldersOk || !leftShoulder || !rightShoulder || scale < MIN_SHOULDER_SCALE) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-shoulders", 0, false, {
        shoulderScale: scale,
      });
    }

    if (
      !isArmPointVisible(leftElbow, ARM_MIN_VISIBILITY) ||
      !isArmPointVisible(rightElbow, ARM_MIN_VISIBILITY) ||
      !isArmPointVisible(leftWrist, ARM_MIN_VISIBILITY) ||
      !isArmPointVisible(rightWrist, ARM_MIN_VISIBILITY)
    ) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-wrists", 0, false, {
        shoulderScale: scale,
      });
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const wristSpanNorm = aspectDistance(leftWrist, rightWrist, safeAspect) / scale;
    const leftYRel = (leftWrist.y - shoulderMid.y) / scale;
    const rightYRel = (rightWrist.y - shoulderMid.y) / scale;
    const inSpreadY =
      leftYRel >= SPREAD_Y_MIN_REL &&
      leftYRel <= SPREAD_Y_MAX_REL &&
      rightYRel >= SPREAD_Y_MIN_REL &&
      rightYRel <= SPREAD_Y_MAX_REL;

    const spreadActive =
      inSpreadY &&
      wristSpanNorm >=
        (this.phase === "charging" ? SPREAD_SPAN_KEEP : SPREAD_SPAN_ENTER);

    // Evaluate both handedness variants of the "+" forearm cross.
    const leftVertEval = evaluateOneWayCross(
      leftElbow,
      leftWrist,
      rightElbow,
      rightWrist,
      scale,
      safeAspect,
      -1,
    );
    const rightVertEval = evaluateOneWayCross(
      rightElbow,
      rightWrist,
      leftElbow,
      leftWrist,
      scale,
      safeAspect,
      1,
    );
    const bestCross =
      leftVertEval.isCross && !rightVertEval.isCross
        ? leftVertEval
        : rightVertEval.isCross && !leftVertEval.isCross
          ? rightVertEval
          : leftVertEval.crossScore >= rightVertEval.crossScore
            ? leftVertEval
            : rightVertEval;

    const buildMetrics = (
      chargeProgress: number,
      crossProgress: number,
      holdProgress: number,
    ): Record<string, number> => ({
      wristSpanNorm,
      crossAngleDeg: bestCross.crossAngleDeg,
      chargeProgress,
      crossProgress,
      holdProgress,
      beamOriginX: bestCross.beamX,
      beamOriginY: bestCross.beamY,
      verticalSide: bestCross.verticalSide,
      lastVerticalSide: this.lastVerticalSide,
      shoulderScale: scale,
    });

    // Phase: Cooldown after firing beam.
    if (this.phase === "cooldown") {
      if (t >= this.cooldownUntilMs) {
        this.phase = "ready";
      } else {
        const coolProg = clamp(
          1 - (this.cooldownUntilMs - t) / BEAM_COOLDOWN_MS,
          0,
          1,
        );
        return this.makeOutput(
          "cooldown",
          "ultraman-spread",
          coolProg,
          true,
          buildMetrics(0, 0, 0),
        );
      }
    }

    // Phase: Charged (or Crossing) - form the "+" Spacium Beam pose!
    if (this.phase === "charged" || this.phase === "crossing") {
      if (bestCross.isCross) {
        if (this.crossSinceMs === null) {
          this.crossSinceMs = t;
        }
        const holdProgress = clamp(
          (t - this.crossSinceMs) / BEAM_HOLD_MS,
          0,
          1,
        );
        if (t - this.crossSinceMs >= BEAM_HOLD_MS) {
          this.reps += 1;
          this.lastVerticalSide = bestCross.verticalSide;
          this.phase = "cooldown";
          this.cooldownUntilMs = t + BEAM_COOLDOWN_MS;
          this.spreadSinceMs = null;
          this.crossSinceMs = null;
          return this.makeOutput(
            "firing",
            "ultraman-fired",
            1,
            true,
            buildMetrics(1, 1, 1),
            true,
          );
        }

        this.phase = "crossing";
        return this.makeOutput(
          "crossing",
          "ultraman-hold",
          0.5 + holdProgress * 0.5,
          true,
          buildMetrics(1, 1, holdProgress),
        );
      }

      this.crossSinceMs = null;
      this.phase = "charged";
      return this.makeOutput(
        "charged",
        "ultraman-cross",
        0.5 + bestCross.crossScore * 0.4,
        true,
        buildMetrics(1, bestCross.crossScore, 0),
      );
    }

    // Phase: Ready or Charging - spread arms wide to charge the Color Timer!
    if (spreadActive) {
      if (this.spreadSinceMs === null) {
        this.spreadSinceMs = t;
      }
      const chargeProgress = clamp(
        (t - this.spreadSinceMs) / SPREAD_HOLD_MS,
        0,
        1,
      );
      if (t - this.spreadSinceMs >= SPREAD_HOLD_MS) {
        this.phase = "charged";
        this.spreadSinceMs = null;
        this.crossSinceMs = null;
        return this.makeOutput(
          "charged",
          "ultraman-cross",
          0.5,
          true,
          buildMetrics(1, bestCross.crossScore, 0),
        );
      }

      this.phase = "charging";
      return this.makeOutput(
        "charging",
        "ultraman-spread",
        chargeProgress * 0.5,
        true,
        buildMetrics(chargeProgress, 0, chargeProgress),
      );
    }

    this.spreadSinceMs = null;
    this.phase = "ready";
    const spreadProg = clamp(wristSpanNorm / SPREAD_SPAN_ENTER, 0, 0.95) * 0.45;
    return this.makeOutput(
      "ready",
      "ultraman-spread",
      spreadProg,
      true,
      buildMetrics(spreadProg, 0, 0),
    );
  }

  private onGateFailure(): void {
    this.spreadSinceMs = null;
    this.crossSinceMs = null;
    if (this.phase === "charging") {
      this.phase = "ready";
    } else if (this.phase === "crossing") {
      this.phase = "charged";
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
