import type { Landmark, NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  aspectDistance,
  clamp,
  getVisibility,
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

type KamehamehaPhase = "ready" | "charging" | "charged" | "cooldown";
type ChargeSide = -1 | 1; // -1 = screen-left, +1 = screen-right

const MIN_SHOULDER_SCALE = 0.04;
const SHOULDER_MIN_VISIBILITY = 0.45;
const WRIST_MIN_VISIBILITY = 0.35;
const WORLD_MIN_VISIBILITY = 0.35;
const WORLD_MIN_SCALE = 0.16;

// Cup both hands close on left or right side of body to charge energy orb.
const CHARGE_WRIST_MAX_DIST = 0.58;
const CHARGE_WRIST_KEEP_DIST = 0.72;
const CHARGE_SIDE_OFFSET_MIN = 0.18;
const CHARGE_MIN_Y_REL = -0.35; // above shoulder mid
const CHARGE_MAX_Y_REL = 1.05; // below shoulder mid

const CHARGE_HOLD_MS = 240;
const CHARGE_EXPIRE_MS = 2800;

// Blast: sweep both hands across toward opposite side OR thrust straight forward in 3D.
const BLAST_WRIST_MAX_DIST = 0.88;
const BLAST_SWEEP_MIN_DELTA = 0.36;
const BLAST_WORLD_FORWARD_MIN = 0.5;
const BLAST_WORLD_FORWARD_DELTA = 0.16;
const BLAST_WORLD_MIN_SHIFT = 0.12;
const BLAST_MIN_Y_REL = -0.55;
const BLAST_MAX_Y_REL = 0.9;

const BLAST_DEBOUNCE_MS = 40;
const BLAST_COOLDOWN_MS = 420;

function isLoosePointInFrame(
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

function computeAvgForwardRatio(
  worldLandmarks: readonly Landmark[] | null,
): number | null {
  if (!worldLandmarks || worldLandmarks.length <= POSE_INDEX.RIGHT_WRIST) {
    return null;
  }
  const ls = worldLandmarks[POSE_INDEX.LEFT_SHOULDER];
  const rs = worldLandmarks[POSE_INDEX.RIGHT_SHOULDER];
  const lw = worldLandmarks[POSE_INDEX.LEFT_WRIST];
  const rw = worldLandmarks[POSE_INDEX.RIGHT_WRIST];
  if (
    !isWorldLandmarkVisible(ls, WORLD_MIN_VISIBILITY) ||
    !isWorldLandmarkVisible(rs, WORLD_MIN_VISIBILITY) ||
    !isWorldLandmarkVisible(lw, WORLD_MIN_VISIBILITY) ||
    !isWorldLandmarkVisible(rw, WORLD_MIN_VISIBILITY)
  ) {
    return null;
  }
  const wScale = Math.hypot(ls.x - rs.x, ls.y - rs.y, ls.z - rs.z);
  if (!Number.isFinite(wScale) || wScale < WORLD_MIN_SCALE) {
    return null;
  }
  const shoulderZ = (ls.z + rs.z) / 2;
  const wristZ = (lw.z + rw.z) / 2;
  return (shoulderZ - wristZ) / wScale;
}

/**
 * Seated-friendly Kamehameha ("龟派气功") tracker.
 *
 * Step 1 (Charge): Cup both wrists close together on either left or right side
 *   of torso for 240ms to build a glowing energy orb.
 * Step 2 (Blast): Thrust both hands across to center/opposite side (2D sweep)
 *   or straight toward the camera (3D world Z thrust) to fire!
 */
export class KamehamehaTracker implements ExerciseTracker {
  readonly id = "kamehameha" as const;

  private phase: KamehamehaPhase = "ready";
  private reps = 0;
  private chargeSinceMs: number | null = null;
  private chargeReadyAtMs: number | null = null;
  private chargeSide: ChargeSide = -1;
  private chargeOffsetNorm = 0;
  private chargeForwardRatio: number | null = null;
  private blastSinceMs: number | null = null;
  private cooldownUntilMs = 0;
  private lastBlastDir: ChargeSide = 1;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "ready";
    this.reps = 0;
    this.chargeSinceMs = null;
    this.chargeReadyAtMs = null;
    this.chargeSide = -1;
    this.chargeOffsetNorm = 0;
    this.chargeForwardRatio = null;
    this.blastSinceMs = null;
    this.cooldownUntilMs = 0;
    this.lastBlastDir = 1;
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
      !isLoosePointInFrame(leftWrist, WRIST_MIN_VISIBILITY) ||
      !isLoosePointInFrame(rightWrist, WRIST_MIN_VISIBILITY)
    ) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-wrists", 0, false, {
        shoulderScale: scale,
      });
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const handMid = midpoint(leftWrist, rightWrist);

    // Mirrored screen X: left of torso is negative, right of torso is positive.
    const sx = (p: Pick<NormalizedLandmark, "x">): number =>
      (1 - p.x) * safeAspect;

    const wristDistNorm = aspectDistance(leftWrist, rightWrist, safeAspect) / scale;
    const handOffsetNorm = (sx(handMid) - sx(shoulderMid)) / scale;
    const handYRel = (handMid.y - shoulderMid.y) / scale;
    const forwardRatio = computeAvgForwardRatio(frame.worldLandmarks);

    const inChargeBand =
      handYRel >= CHARGE_MIN_Y_REL && handYRel <= CHARGE_MAX_Y_REL;
    const inChargePose =
      inChargeBand &&
      wristDistNorm <= CHARGE_WRIST_MAX_DIST &&
      Math.abs(handOffsetNorm) >= CHARGE_SIDE_OFFSET_MIN;
    const keepChargePose =
      inChargeBand &&
      wristDistNorm <= CHARGE_WRIST_KEEP_DIST &&
      Math.abs(handOffsetNorm) >= CHARGE_SIDE_OFFSET_MIN * 0.72;

    const buildMetrics = (
      chargeProgress: number,
      blastProgress: number,
    ): Record<string, number> => ({
      wristDistNorm,
      handOffsetNorm,
      handMidX: handMid.x,
      handMidY: handMid.y,
      chargeProgress,
      blastProgress,
      chargeSide: this.chargeSide,
      lastBlastDir: this.lastBlastDir,
      shoulderScale: scale,
    });

    // Phase: Cooldown after firing a blast.
    if (this.phase === "cooldown") {
      if (t >= this.cooldownUntilMs) {
        this.phase = "ready";
      } else {
        const coolProg = clamp(
          1 - (this.cooldownUntilMs - t) / BLAST_COOLDOWN_MS,
          0,
          1,
        );
        return this.makeOutput(
          "cooldown",
          "kamehameha-charge",
          coolProg,
          true,
          buildMetrics(0, 0),
        );
      }
    }

    // Phase: Charged - waiting for player to thrust hands forward / across!
    if (this.phase === "charged") {
      const elapsedSinceCharge =
        this.chargeReadyAtMs !== null ? t - this.chargeReadyAtMs : 0;
      if (elapsedSinceCharge > CHARGE_EXPIRE_MS) {
        this.phase = "ready";
        this.chargeSinceMs = null;
        this.chargeReadyAtMs = null;
        this.blastSinceMs = null;
        return this.makeOutput(
          "ready",
          "kamehameha-charge",
          0,
          true,
          buildMetrics(0, 0),
        );
      }

      // While still holding deeper on the charge side, update reference point.
      const movingFurtherBack =
        this.chargeSide < 0
          ? handOffsetNorm < this.chargeOffsetNorm
          : handOffsetNorm > this.chargeOffsetNorm;
      if (inChargePose && movingFurtherBack) {
        this.chargeOffsetNorm = handOffsetNorm;
      }
      if (
        inChargePose &&
        forwardRatio !== null &&
        (this.chargeForwardRatio === null || forwardRatio < this.chargeForwardRatio)
      ) {
        this.chargeForwardRatio = forwardRatio;
      }

      const blastDir: ChargeSide = this.chargeSide < 0 ? 1 : -1;
      const sweepDelta = (handOffsetNorm - this.chargeOffsetNorm) * blastDir;
      const handsTogether = wristDistNorm <= BLAST_WRIST_MAX_DIST;
      const inBlastY =
        handYRel >= BLAST_MIN_Y_REL && handYRel <= BLAST_MAX_Y_REL;

      const isSweepBlast =
        handsTogether && inBlastY && sweepDelta >= BLAST_SWEEP_MIN_DELTA;

      const forwardDelta =
        forwardRatio !== null && this.chargeForwardRatio !== null
          ? forwardRatio - this.chargeForwardRatio
          : 0;
      const isForwardBlast =
        handsTogether &&
        inBlastY &&
        forwardRatio !== null &&
        forwardRatio >= BLAST_WORLD_FORWARD_MIN &&
        forwardDelta >= BLAST_WORLD_FORWARD_DELTA &&
        sweepDelta >= BLAST_WORLD_MIN_SHIFT;

      const sweepProg = clamp(sweepDelta / BLAST_SWEEP_MIN_DELTA, 0, 1);
      const forwardProg =
        forwardRatio !== null
          ? clamp(
              Math.min(
                forwardRatio / BLAST_WORLD_FORWARD_MIN,
                forwardDelta / BLAST_WORLD_FORWARD_DELTA,
              ),
              0,
              1,
            )
          : 0;
      const blastProgress =
        isSweepBlast || isForwardBlast ? 1 : Math.max(sweepProg, forwardProg);

      if (isSweepBlast || isForwardBlast) {
        if (this.blastSinceMs === null) {
          this.blastSinceMs = t;
        }
        if (t - this.blastSinceMs >= BLAST_DEBOUNCE_MS) {
          this.reps += 1;
          this.lastBlastDir = blastDir;
          this.phase = "cooldown";
          this.cooldownUntilMs = t + BLAST_COOLDOWN_MS;
          this.chargeSinceMs = null;
          this.chargeReadyAtMs = null;
          this.blastSinceMs = null;
          return this.makeOutput(
            "firing",
            "kamehameha-fired",
            1,
            true,
            buildMetrics(1, 1),
            true,
          );
        }
      } else {
        this.blastSinceMs = null;
      }

      return this.makeOutput(
        "charged",
        "kamehameha-blast",
        Math.max(0.5, 0.5 + blastProgress * 0.5),
        true,
        buildMetrics(1, blastProgress),
      );
    }

    // Phase: Ready or Charging energy orb at waist/side.
    const chargingActive =
      this.phase === "charging" ? keepChargePose : inChargePose;

    if (chargingActive) {
      const side: ChargeSide = handOffsetNorm < 0 ? -1 : 1;
      if (this.chargeSinceMs === null || (this.phase === "charging" && side !== this.chargeSide)) {
        this.chargeSinceMs = t;
        this.chargeSide = side;
        this.chargeOffsetNorm = handOffsetNorm;
        this.chargeForwardRatio = forwardRatio;
      } else {
        if (side < 0) {
          this.chargeOffsetNorm = Math.min(this.chargeOffsetNorm, handOffsetNorm);
        } else {
          this.chargeOffsetNorm = Math.max(this.chargeOffsetNorm, handOffsetNorm);
        }
        if (forwardRatio !== null) {
          this.chargeForwardRatio =
            this.chargeForwardRatio === null
              ? forwardRatio
              : Math.min(this.chargeForwardRatio, forwardRatio);
        }
      }

      const chargeProgress = clamp(
        (t - this.chargeSinceMs) / CHARGE_HOLD_MS,
        0,
        1,
      );
      if (t - this.chargeSinceMs >= CHARGE_HOLD_MS) {
        this.phase = "charged";
        this.chargeReadyAtMs = t;
        this.blastSinceMs = null;
        return this.makeOutput(
          "charged",
          "kamehameha-blast",
          0.55,
          true,
          buildMetrics(1, 0),
        );
      }

      this.phase = "charging";
      return this.makeOutput(
        "charging",
        "kamehameha-charging",
        chargeProgress * 0.5,
        true,
        {
          ...buildMetrics(chargeProgress, 0),
          holdProgress: chargeProgress,
        },
      );
    }

    this.chargeSinceMs = null;
    this.phase = "ready";

    const closenessProg = clamp(
      1 - Math.max(0, wristDistNorm - CHARGE_WRIST_MAX_DIST) / 0.8,
      0,
      1,
    );
    const sideProg = clamp(
      Math.abs(handOffsetNorm) / CHARGE_SIDE_OFFSET_MIN,
      0,
      1,
    );
    const prepProgress = closenessProg * sideProg * 0.25;

    return this.makeOutput(
      "ready",
      "kamehameha-charge",
      prepProgress,
      true,
      buildMetrics(prepProgress, 0),
    );
  }

  private onGateFailure(): void {
    this.chargeSinceMs = null;
    this.chargeReadyAtMs = null;
    this.blastSinceMs = null;
    if (this.phase === "charging" || this.phase === "charged") {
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
