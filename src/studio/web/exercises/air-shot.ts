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
import type {
  ExerciseTracker,
  GuidanceCode,
  PoseFrame,
  TrackerOutput,
} from "./types.js";

type AirShotPhase =
  | "awaiting-load"
  | "ready"
  | "shooting"
  | "reloading";

type ShootHand = "left" | "right";

const MIN_SHOULDER_SCALE = 0.04;
const SHOULDER_MIN_VISIBILITY = 0.45;
const WRIST_MIN_VISIBILITY = 0.35;
const ELBOW_MIN_VISIBILITY = 0.3;

const LOAD_MAX_WRIST_LIFT = 0.34;
const LOAD_MIN_WRIST_LIFT = -0.95;
const RELOAD_CEILING_LIFT = 0.42;

const RELEASE_WRIST_LIFT = 0.78;
const RELEASE_ABOVE_HEAD = 0.16;
const RELEASE_MIN_DELTA = 0.42;
const RELEASE_MIN_FOREARM_RISE = 0.12;

const INITIAL_LOAD_HOLD_MS = 80;
const RELEASE_HOLD_MS = 85;
const RELOAD_DWELL_MS = 80;
const SHOT_COOLDOWN_MS = 320;
const STREAK_WINDOW_MS = 4500;

interface HandShotMetrics {
  readonly hand: ShootHand;
  readonly wrist: NormalizedLandmark;
  readonly wristLift: number;
  readonly aboveHead: number;
  readonly forearmRiseOk: boolean;
}

function isLooseHandInFrame(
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
    lm.y >= -0.1 &&
    lm.y <= 1.08
  );
}

/**
 * Seated-friendly Air Jump Shot ("空气投篮") tracker.
 *
 * Detects a natural basketball shooting cycle with either hand (or two-handed
 * form without double-counting):
 *   1. Load in shooting pocket (chest / chin height)
 *   2. Flick upward above head height into a gooseneck follow-through
 *   3. Counts +1 immediately on confirmed release, then requires returning
 *      visible wrists below the reload ceiling before the next shot.
 */
export class AirShotTracker implements ExerciseTracker {
  readonly id = "air-shot" as const;

  private phase: AirShotPhase = "awaiting-load";
  private reps = 0;
  private streak = 0;
  private lastShotAtMs = -1;
  private lastShotHand: ShootHand = "right";
  private loadCalibrated = false;
  private loadSinceMs: number | null = null;
  private minLoadedLift = 0;
  private releaseSinceMs: number | null = null;
  private reloadSinceMs: number | null = null;
  private cooldownUntilMs = 0;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "awaiting-load";
    this.reps = 0;
    this.streak = 0;
    this.lastShotAtMs = -1;
    this.lastShotHand = "right";
    this.loadCalibrated = false;
    this.loadSinceMs = null;
    this.minLoadedLift = 0;
    this.releaseSinceMs = null;
    this.reloadSinceMs = null;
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

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const headRef = getHeadReference(landmarks, safeAspect, 0.35);
    const nose = landmarks[POSE_INDEX.NOSE];
    const headY = headRef
      ? headRef.y
      : nose && isLandmarkVisibleInFrame(nose, 0.35)
        ? nose.y
        : shoulderMid.y - scale * 0.55;

    const visibleHands: HandShotMetrics[] = [];
    for (const hand of ["left", "right"] as const) {
      const wristIdx =
        hand === "left" ? POSE_INDEX.LEFT_WRIST : POSE_INDEX.RIGHT_WRIST;
      const elbowIdx =
        hand === "left" ? POSE_INDEX.LEFT_ELBOW : POSE_INDEX.RIGHT_ELBOW;
      const wrist = landmarks[wristIdx];
      if (!isLooseHandInFrame(wrist, WRIST_MIN_VISIBILITY)) {
        continue;
      }
      const elbow = landmarks[elbowIdx];
      const wristLift = (shoulderMid.y - wrist.y) / scale;
      const aboveHead = (headY - wrist.y) / scale;
      const forearmRiseOk =
        !elbow || !isLooseHandInFrame(elbow, ELBOW_MIN_VISIBILITY)
          ? true
          : (elbow.y - wrist.y) / scale >= RELEASE_MIN_FOREARM_RISE;

      visibleHands.push({
        hand,
        wrist,
        wristLift,
        aboveHead,
        forearmRiseOk,
      });
    }

    if (visibleHands.length === 0) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-wrists", 0, false, {
        shoulderScale: scale,
      });
    }

    // Pick the highest visible wrist as the active shooting hand.
    const topHand = visibleHands.reduce((best, cur) =>
      cur.wristLift > best.wristLift ? cur : best,
    );
    const allBelowReloadCeiling = visibleHands.every(
      (h) => h.wristLift <= RELOAD_CEILING_LIFT,
    );
    const inLoadPocket =
      allBelowReloadCeiling &&
      visibleHands.some(
        (h) =>
          h.wristLift <= LOAD_MAX_WRIST_LIFT &&
          h.wristLift >= LOAD_MIN_WRIST_LIFT,
      );

    const releaseLineY = Math.min(
      shoulderMid.y - RELEASE_WRIST_LIFT * scale,
      headY - RELEASE_ABOVE_HEAD * scale,
    );
    const loadLineY = shoulderMid.y - LOAD_MAX_WRIST_LIFT * scale;

    const buildMetrics = (
      shotProgress: number,
      calibrationProgress: number,
    ): Record<string, number> => ({
      wristLift: topHand.wristLift,
      aboveHead: topHand.aboveHead,
      minLoadedLift: this.minLoadedLift,
      releaseLineY,
      loadLineY,
      shotProgress,
      calibrationProgress,
      streak: this.streak,
      lastShotHand: this.lastShotHand === "left" ? -1 : 1,
      activeWristX: topHand.wrist.x,
      activeWristY: topHand.wrist.y,
      shoulderScale: scale,
    });

    // Phase 0: quick initial shooting-pocket activation.
    if (!this.loadCalibrated) {
      if (!inLoadPocket) {
        this.loadSinceMs = null;
        return this.makeOutput(
          "awaiting-load",
          "air-shot-ready",
          0,
          true,
          buildMetrics(0, 0),
        );
      }
      if (this.loadSinceMs === null) {
        this.loadSinceMs = t;
      }
      const calibProgress = clamp(
        (t - this.loadSinceMs) / INITIAL_LOAD_HOLD_MS,
        0,
        1,
      );
      if (t - this.loadSinceMs >= INITIAL_LOAD_HOLD_MS) {
        this.loadCalibrated = true;
        this.loadSinceMs = null;
        this.minLoadedLift = topHand.wristLift;
        this.phase = "ready";
      } else {
        return this.makeOutput(
          "awaiting-load",
          "air-shot-ready",
          calibProgress,
          true,
          buildMetrics(0, calibProgress),
        );
      }
    }

    // Expire streak cleanly if player pauses between shots.
    if (this.lastShotAtMs >= 0 && t - this.lastShotAtMs > STREAK_WINDOW_MS) {
      this.streak = 0;
    }

    // Phase: Reloading after a counted shot.
    if (this.phase === "reloading") {
      const cooldownDone = t >= this.cooldownUntilMs;
      if (inLoadPocket) {
        if (this.reloadSinceMs === null) {
          this.reloadSinceMs = t;
        }
        if (cooldownDone && t - this.reloadSinceMs >= RELOAD_DWELL_MS) {
          this.phase = "ready";
          this.reloadSinceMs = null;
          this.releaseSinceMs = null;
          this.minLoadedLift = topHand.wristLift;
          return this.makeOutput(
            "ready",
            "air-shot-shoot",
            0,
            true,
            buildMetrics(0, 1),
          );
        }
      } else {
        this.reloadSinceMs = null;
      }

      const reloadProg = clamp(
        (RELEASE_WRIST_LIFT - topHand.wristLift) /
          (RELEASE_WRIST_LIFT - LOAD_MAX_WRIST_LIFT),
        0,
        1,
      );
      return this.makeOutput(
        "reloading",
        "air-shot-reload",
        reloadProg,
        true,
        buildMetrics(0, 1),
      );
    }

    // Track lowest wrist elevation while loaded so we require real upward travel.
    if (inLoadPocket) {
      this.minLoadedLift = Math.min(this.minLoadedLift, topHand.wristLift);
    }

    const liftDelta = topHand.wristLift - this.minLoadedLift;
    const isReleasePose =
      topHand.wristLift >= RELEASE_WRIST_LIFT &&
      topHand.aboveHead >= RELEASE_ABOVE_HEAD &&
      liftDelta >= RELEASE_MIN_DELTA &&
      topHand.forearmRiseOk;

    const liftProg = clamp(
      (topHand.wristLift - LOAD_MAX_WRIST_LIFT) /
        (RELEASE_WRIST_LIFT - LOAD_MAX_WRIST_LIFT),
      0,
      1,
    );
    const headProg = clamp(
      (topHand.aboveHead + 0.35) / (RELEASE_ABOVE_HEAD + 0.35),
      0,
      1,
    );
    const shotProgress = isReleasePose ? 1 : Math.min(liftProg, headProg);

    if (isReleasePose) {
      if (this.releaseSinceMs === null) {
        this.releaseSinceMs = t;
      }
      const holdProgress = clamp(
        (t - this.releaseSinceMs) / RELEASE_HOLD_MS,
        0,
        1,
      );
      if (t - this.releaseSinceMs >= RELEASE_HOLD_MS) {
        this.reps += 1;
        this.streak =
          this.lastShotAtMs >= 0 && t - this.lastShotAtMs <= STREAK_WINDOW_MS
            ? this.streak + 1
            : 1;
        this.lastShotAtMs = t;
        this.lastShotHand = topHand.hand;
        this.releaseSinceMs = null;
        this.reloadSinceMs = null;
        this.cooldownUntilMs = t + SHOT_COOLDOWN_MS;
        this.phase = "reloading";
        return this.makeOutput(
          "reloading",
          "air-shot-reload",
          1,
          true,
          buildMetrics(1, 1),
          true,
        );
      }

      this.phase = "shooting";
      return this.makeOutput(
        "shooting",
        "air-shot-follow",
        Math.max(shotProgress, holdProgress),
        true,
        {
          ...buildMetrics(shotProgress, 1),
          holdProgress,
        },
      );
    }

    this.releaseSinceMs = null;
    if (shotProgress >= 0.35) {
      this.phase = "shooting";
      return this.makeOutput(
        "shooting",
        "air-shot-shoot",
        shotProgress,
        true,
        buildMetrics(shotProgress, 1),
      );
    }

    this.phase = "ready";
    return this.makeOutput(
      "ready",
      "air-shot-shoot",
      shotProgress,
      true,
      buildMetrics(shotProgress, 1),
    );
  }

  private onGateFailure(): void {
    this.loadSinceMs = null;
    this.releaseSinceMs = null;
    this.reloadSinceMs = null;
    if (!this.loadCalibrated) {
      this.phase = "awaiting-load";
    } else if (this.phase === "shooting") {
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
