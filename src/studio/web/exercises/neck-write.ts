import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  aspectDistance,
  getHeadReference,
  isLandmarkVisibleInFrame,
  midpoint,
} from "./pose-math.js";
import type { ExerciseTracker, GuidanceCode, PoseFrame, TrackerOutput } from "./types.js";

type NeckPhase = "calibrating" | "centering" | "writing";

type Sector = "R" | "UR" | "U" | "UL" | "L" | "DL" | "D" | "DR";

const SECTOR_COUNT = 8;
const CALIBRATION_HOLD_MS = 400;
const CALIBRATION_STABILITY = 0.2;
const SECTOR_RADIUS = 0.45;
const CENTER_RADIUS = 0.18;
const CENTER_DWELL_MS = 300;
const MIN_HEAD_SCALE = 0.04;

/**
 * Recognizes one "米" traced with the nose/chin. It is forgiving about stroke
 * order: one rep means the nose has reached all eight compass sectors around a
 * calibrated neutral center. After a rep the user must recenter before the
 * next one starts, which also re-anchors the center to absorb drift.
 */
export class NeckWriteTracker implements ExerciseTracker {
  readonly id = "neck-write" as const;

  private phase: NeckPhase = "calibrating";
  private reps = 0;
  private calibrated = false;
  private calibratedHeadSource: "eyes" | "ears" | null = null;
  private calibratingSinceMs: number | null = null;
  private calibrationAnchorRel: { x: number; y: number } | null = null;
  private calibrationAnchorShoulderMid: { x: number; y: number } | null = null;
  private restRelX = 0;
  private restRelY = 0;
  private sectors = new Set<Sector>();
  private needsCenter = false;
  private centerSinceMs: number | null = null;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "calibrating";
    this.reps = 0;
    this.calibrated = false;
    this.calibratedHeadSource = null;
    this.calibratingSinceMs = null;
    this.calibrationAnchorRel = null;
    this.calibrationAnchorShoulderMid = null;
    this.restRelX = 0;
    this.restRelY = 0;
    this.sectors.clear();
    this.needsCenter = false;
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

    const nose = landmarks[POSE_INDEX.NOSE];
    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const headRef = getHeadReference(landmarks, frame.aspectRatio, 0.4);

    if (
      !nose ||
      !isLandmarkVisibleInFrame(nose, 0.5) ||
      !leftShoulder ||
      !isLandmarkVisibleInFrame(leftShoulder, 0.5) ||
      !rightShoulder ||
      !isLandmarkVisibleInFrame(rightShoulder, 0.5) ||
      !headRef ||
      headRef.scale < MIN_HEAD_SCALE
    ) {
      this.onGateFailure();
      return this.makeOutput("framing", "frame-head", this.frozenProgress(), false, {
        sectorsVisited: this.sectors.size,
        headScale: headRef?.scale ?? 0,
      });
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const safeAspect =
      Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0
        ? frame.aspectRatio
        : 1;
    const relX = ((nose.x - shoulderMid.x) * safeAspect) / headRef.scale;
    const relY = (nose.y - shoulderMid.y) / headRef.scale;

    if (this.calibrated && headRef.source !== this.calibratedHeadSource) {
      this.calibrated = false;
      this.calibratedHeadSource = headRef.source;
      this.calibratingSinceMs = t;
      this.calibrationAnchorRel = { x: relX, y: relY };
      this.calibrationAnchorShoulderMid = shoulderMid;
      this.sectors.clear();
      this.needsCenter = false;
      this.centerSinceMs = null;
      this.phase = "calibrating";
      return this.makeOutput("calibrating", "neck-center", 0, false, {
        sectorsVisited: 0,
        headScale: headRef.scale,
      });
    }

    if (!this.calibrated) {
      if (
        this.calibratingSinceMs === null ||
        this.calibrationAnchorRel === null ||
        this.calibrationAnchorShoulderMid === null ||
        this.calibratedHeadSource !== headRef.source
      ) {
        this.calibratingSinceMs = t;
        this.calibrationAnchorRel = { x: relX, y: relY };
        this.calibrationAnchorShoulderMid = shoulderMid;
        this.calibratedHeadSource = headRef.source;
      } else {
        const relDrift = Math.hypot(
          relX - this.calibrationAnchorRel.x,
          relY - this.calibrationAnchorRel.y,
        );
        const shoulderDrift =
          aspectDistance(shoulderMid, this.calibrationAnchorShoulderMid, safeAspect) /
          headRef.scale;
        if (relDrift > CALIBRATION_STABILITY || shoulderDrift > CALIBRATION_STABILITY) {
          this.calibratingSinceMs = t;
          this.calibrationAnchorRel = { x: relX, y: relY };
          this.calibrationAnchorShoulderMid = shoulderMid;
        } else if (t - this.calibratingSinceMs >= CALIBRATION_HOLD_MS) {
          this.calibrated = true;
          this.calibratingSinceMs = null;
          this.calibrationAnchorRel = null;
          this.calibrationAnchorShoulderMid = null;
          this.restRelX = relX;
          this.restRelY = relY;
          this.phase = "writing";
        }
      }

      if (!this.calibrated) {
        return this.makeOutput("calibrating", "neck-center", 0, false, {
          sectorsVisited: 0,
          headScale: headRef.scale,
        });
      }
    }

    const dx = relX - this.restRelX;
    const dy = relY - this.restRelY;
    const radius = Math.hypot(dx, dy);

    let repCompleted = false;
    let progress = this.sectors.size / SECTOR_COUNT;

    if (this.needsCenter) {
      progress = 1;
      if (radius <= CENTER_RADIUS) {
        if (this.centerSinceMs === null) {
          this.centerSinceMs = t;
        }
        if (t - this.centerSinceMs >= CENTER_DWELL_MS) {
          this.sectors.clear();
          this.needsCenter = false;
          this.centerSinceMs = null;
          this.restRelX = relX;
          this.restRelY = relY;
          this.phase = "writing";
          progress = 0;
        }
      } else {
        this.centerSinceMs = null;
      }
    } else {
      this.phase = "writing";
      if (radius >= SECTOR_RADIUS) {
        const angleDeg = (Math.atan2(-dy, dx) * 180) / Math.PI;
        this.sectors.add(sectorForAngle(angleDeg));

        if (this.sectors.size >= SECTOR_COUNT) {
          this.reps += 1;
          repCompleted = true;
          this.needsCenter = true;
          this.centerSinceMs = null;
          this.phase = "centering";
          progress = 1;
        } else {
          progress = this.sectors.size / SECTOR_COUNT;
        }
      }
    }

    return this.makeOutput(
      this.phase,
      this.getGuidance(),
      progress,
      true,
      {
        radius,
        sectorsVisited: this.sectors.size,
        headScale: headRef.scale,
        restRelX: this.restRelX,
        restRelY: this.restRelY,
      },
      repCompleted,
    );
  }

  private onGateFailure(): void {
    if (!this.calibrated) {
      this.calibratingSinceMs = null;
      this.calibrationAnchorRel = null;
      this.calibrationAnchorShoulderMid = null;
    }
    this.centerSinceMs = null;
  }

  private frozenProgress(): number {
    return this.needsCenter ? 1 : this.sectors.size / SECTOR_COUNT;
  }

  private getGuidance(): GuidanceCode {
    switch (this.phase) {
      case "calibrating":
        return "neck-center";
      case "centering":
        return "neck-done";
      case "writing":
        return "neck-write";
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

function sectorForAngle(angleDeg: number): Sector {
  const a = ((angleDeg + 540) % 360) - 180;

  if (a >= -22.5 && a < 22.5) {
    return "R";
  }
  if (a >= 22.5 && a < 67.5) {
    return "UR";
  }
  if (a >= 67.5 && a < 112.5) {
    return "U";
  }
  if (a >= 112.5 && a < 157.5) {
    return "UL";
  }
  if (a >= 157.5 || a < -157.5) {
    return "L";
  }
  if (a >= -157.5 && a < -112.5) {
    return "DL";
  }
  if (a >= -112.5 && a < -67.5) {
    return "D";
  }
  return "DR";
}
