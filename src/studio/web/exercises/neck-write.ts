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
  NeckSector,
  NeckStrokeId,
  NeckWriteVisualState,
  PoseFrame,
  TrackerOutput,
} from "./types.js";

type NeckPhase = "calibrating" | "centering" | "writing";

export interface NeckStrokeSpec {
  readonly id: NeckStrokeId;
  readonly label: string;
  readonly sectors: readonly [NeckSector, NeckSector];
}

export const NECK_STROKES: readonly NeckStrokeSpec[] = [
  { id: "heng", label: "横", sectors: ["L", "R"] },
  { id: "shu", label: "竖", sectors: ["U", "D"] },
  { id: "pie", label: "撇", sectors: ["UR", "DL"] },
  { id: "na", label: "捺", sectors: ["UL", "DR"] },
];

export const NECK_GUIDED_SECTOR_ORDER: readonly NeckSector[] = [
  "L",
  "R",
  "U",
  "D",
  "UR",
  "DL",
  "UL",
  "DR",
];

const SECTOR_COUNT = 8;
const CALIBRATION_HOLD_MS = 400;
const CALIBRATION_STABILITY = 0.25;
const CALIBRATION_SCALE_DRIFT = 0.28;
const CENTER_DWELL_MS = 300;
const MIN_HEAD_SCALE = 0.025;
const MIN_NOSE_VISIBILITY = 0.5;
const MIN_SHOULDER_VISIBILITY = 0.3;
const MIN_HEAD_REF_VISIBILITY = 0.3;
const EAR_TO_EYE_SCALE_RATIO = 0.6;
const SHOULDER_TO_HEAD_SCALE_RATIO = 0.22;
const MIN_FALLBACK_SHOULDER_WIDTH = 0.12;

// Comfortable chin/nose displacement in frozen neutral head-scale units.
// Vertical reach is slightly gentler so users can look up/down while still reading the screen.
const REACH_X = 0.3;
const REACH_Y = 0.22;
const HIT_RADIUS = 1.0;
const CENTER_RADIUS = 0.45;
const CURSOR_VISUAL_CLAMP = 1.35;

/**
 * Recognizes one "米" traced with the chin/nose relative to the torso.
 *
 * Key real-webcam safeguards:
 * - Freezes neutral head scale at calibration so turning the head horizontally
 *   does not shrink live inter-eye distance and inject a fake vertical jump.
 * - Does not require live eye/ear visibility once calibrated, so side turns
 *   that occlude one eye never wipe calibration or stroke progress.
 * - Tracks all 8 mirrored screen-space rays and 4 strokes (横/竖/撇/捺) step
 *   by step while remaining forgiving about stroke order.
 */
export class NeckWriteTracker implements ExerciseTracker {
  readonly id = "neck-write" as const;

  private phase: NeckPhase = "calibrating";
  private reps = 0;
  private calibrated = false;
  private calibratedScale = 0;
  private calibratingSinceMs: number | null = null;
  private calibrationAnchorScale = 0;
  private calibrationAnchorRel: { x: number; y: number } | null = null;
  private calibrationAnchorShoulderMid: { x: number; y: number } | null = null;
  private restRelX = 0;
  private restRelY = 0;
  private sectors = new Set<NeckSector>();
  private completedStrokeSet = new Set<NeckStrokeId>();
  private needsCenter = false;
  private centerSinceMs: number | null = null;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.phase = "calibrating";
    this.reps = 0;
    this.calibrated = false;
    this.calibratedScale = 0;
    this.calibratingSinceMs = null;
    this.calibrationAnchorScale = 0;
    this.calibrationAnchorRel = null;
    this.calibrationAnchorShoulderMid = null;
    this.restRelX = 0;
    this.restRelY = 0;
    this.sectors.clear();
    this.completedStrokeSet.clear();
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
      return this.makeOutput(
        "framing",
        "no-pose",
        this.frozenProgress(),
        false,
        {
          sectorsVisited: this.sectors.size,
          strokesCompleted: this.completedStrokeSet.size,
        },
        this.makeVisualState("framing", 0, 0, false, 0, null, null, null),
      );
    }

    const nose = landmarks[POSE_INDEX.NOSE];
    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const safeAspect =
      Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0
        ? frame.aspectRatio
        : 1;

    const liveScale = resolveCalibrationScale(
      landmarks,
      leftShoulder,
      rightShoulder,
      safeAspect,
    );

    if (
      !nose ||
      !isLandmarkVisibleInFrame(nose, MIN_NOSE_VISIBILITY) ||
      !isShoulderTracked(leftShoulder) ||
      !isShoulderTracked(rightShoulder) ||
      (!this.calibrated && liveScale < MIN_HEAD_SCALE)
    ) {
      this.onGateFailure();
      return this.makeOutput(
        "framing",
        "frame-head",
        this.frozenProgress(),
        false,
        {
          sectorsVisited: this.sectors.size,
          strokesCompleted: this.completedStrokeSet.size,
          headScale: this.calibrated ? this.calibratedScale : liveScale,
        },
        this.makeVisualState("framing", 0, 0, false, 0, null, null, null),
      );
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);

    if (!this.calibrated) {
      let holdProgress = 0;
      let cursorX = 0;
      let cursorY = 0;

      if (
        this.calibratingSinceMs === null ||
        this.calibrationAnchorRel === null ||
        this.calibrationAnchorShoulderMid === null ||
        this.calibrationAnchorScale < MIN_HEAD_SCALE
      ) {
        this.calibratingSinceMs = t;
        this.calibrationAnchorScale = liveScale;
        this.calibrationAnchorRel = {
          x: ((nose.x - shoulderMid.x) * safeAspect) / liveScale,
          y: (nose.y - shoulderMid.y) / liveScale,
        };
        this.calibrationAnchorShoulderMid = shoulderMid;
      } else {
        const anchorScale = this.calibrationAnchorScale;
        const relX = ((nose.x - shoulderMid.x) * safeAspect) / anchorScale;
        const relY = (nose.y - shoulderMid.y) / anchorScale;
        const relDrift = Math.hypot(
          relX - this.calibrationAnchorRel.x,
          relY - this.calibrationAnchorRel.y,
        );
        const shoulderDrift =
          aspectDistance(shoulderMid, this.calibrationAnchorShoulderMid, safeAspect) /
          anchorScale;
        const scaleDrift = Math.abs(liveScale - anchorScale) / anchorScale;

        cursorX = clamp(-(relX - this.calibrationAnchorRel.x) / REACH_X, -CURSOR_VISUAL_CLAMP, CURSOR_VISUAL_CLAMP);
        cursorY = clamp((relY - this.calibrationAnchorRel.y) / REACH_Y, -CURSOR_VISUAL_CLAMP, CURSOR_VISUAL_CLAMP);

        if (
          relDrift > CALIBRATION_STABILITY ||
          shoulderDrift > CALIBRATION_STABILITY ||
          scaleDrift > CALIBRATION_SCALE_DRIFT
        ) {
          this.calibratingSinceMs = t;
          this.calibrationAnchorScale = liveScale;
          this.calibrationAnchorRel = {
            x: ((nose.x - shoulderMid.x) * safeAspect) / liveScale,
            y: (nose.y - shoulderMid.y) / liveScale,
          };
          this.calibrationAnchorShoulderMid = shoulderMid;
          cursorX = 0;
          cursorY = 0;
        } else {
          holdProgress = clamp((t - this.calibratingSinceMs) / CALIBRATION_HOLD_MS, 0, 1);
          if (t - this.calibratingSinceMs >= CALIBRATION_HOLD_MS) {
            this.calibrated = true;
            this.calibratedScale = liveScale;
            this.calibratingSinceMs = null;
            this.calibrationAnchorScale = 0;
            this.calibrationAnchorRel = null;
            this.calibrationAnchorShoulderMid = null;
            this.restRelX = ((nose.x - shoulderMid.x) * safeAspect) / this.calibratedScale;
            this.restRelY = (nose.y - shoulderMid.y) / this.calibratedScale;
            this.phase = "writing";
          }
        }
      }

      if (!this.calibrated) {
        return this.makeOutput(
          "calibrating",
          "neck-center",
          0,
          false,
          {
            sectorsVisited: 0,
            strokesCompleted: 0,
            headScale: liveScale,
          },
          this.makeVisualState(
            "calibrating",
            cursorX,
            cursorY,
            true,
            holdProgress,
            null,
            null,
            null,
          ),
        );
      }
    }

    const activeScale = this.calibratedScale;
    const relX = ((nose.x - shoulderMid.x) * safeAspect) / activeScale;
    const relY = (nose.y - shoulderMid.y) / activeScale;

    // Mirrored screen-space displacement: +screenDx is right on screen, +screenDy is down.
    const screenDx = -(relX - this.restRelX);
    const screenDy = relY - this.restRelY;
    const rawRadius = Math.hypot(screenDx, screenDy);

    const normX = screenDx / REACH_X;
    const normY = screenDy / REACH_Y;
    const normRadius = Math.hypot(normX, normY);

    let repCompleted = false;
    let progress = this.sectors.size / SECTOR_COUNT;
    let holdProgress = 0;
    let newlyRecognizedSector: NeckSector | null = null;
    let newlyCompletedStroke: NeckStrokeId | null = null;
    let activeSector: NeckSector | null = null;

    if (this.needsCenter) {
      progress = 1;
      if (normRadius <= CENTER_RADIUS) {
        if (this.centerSinceMs === null) {
          this.centerSinceMs = t;
        }
        holdProgress = clamp((t - this.centerSinceMs) / CENTER_DWELL_MS, 0, 1);
        if (t - this.centerSinceMs >= CENTER_DWELL_MS) {
          this.sectors.clear();
          this.completedStrokeSet.clear();
          this.needsCenter = false;
          this.centerSinceMs = null;
          if (liveScale >= MIN_HEAD_SCALE) {
            this.calibratedScale = liveScale;
          }
          this.restRelX = ((nose.x - shoulderMid.x) * safeAspect) / this.calibratedScale;
          this.restRelY = (nose.y - shoulderMid.y) / this.calibratedScale;
          this.phase = "writing";
          progress = 0;
          holdProgress = 0;
        }
      } else {
        this.centerSinceMs = null;
      }
    } else {
      this.phase = "writing";
      if (normRadius >= HIT_RADIUS) {
        const angleDeg = (Math.atan2(-normY, normX) * 180) / Math.PI;
        const sector = sectorForAngle(angleDeg);
        activeSector = sector;

        if (!this.sectors.has(sector)) {
          this.sectors.add(sector);
          newlyRecognizedSector = sector;

          for (const stroke of NECK_STROKES) {
            if (
              !this.completedStrokeSet.has(stroke.id) &&
              this.sectors.has(stroke.sectors[0]) &&
              this.sectors.has(stroke.sectors[1])
            ) {
              this.completedStrokeSet.add(stroke.id);
              newlyCompletedStroke = stroke.id;
            }
          }
        }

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
      } else if (normRadius > CENTER_RADIUS) {
        const angleDeg = (Math.atan2(-normY, normX) * 180) / Math.PI;
        activeSector = sectorForAngle(angleDeg);
      }
    }

    const cursorX = clamp(normX, -CURSOR_VISUAL_CLAMP, CURSOR_VISUAL_CLAMP);
    const cursorY = clamp(normY, -CURSOR_VISUAL_CLAMP, CURSOR_VISUAL_CLAMP);

    return this.makeOutput(
      this.phase,
      this.getGuidance(),
      progress,
      true,
      {
        radius: rawRadius,
        normRadius,
        cursorX,
        cursorY,
        sectorsVisited: this.sectors.size,
        strokesCompleted: this.completedStrokeSet.size,
        headScale: this.calibratedScale,
        restRelX: this.restRelX,
        restRelY: this.restRelY,
      },
      this.makeVisualState(
        this.phase,
        cursorX,
        cursorY,
        true,
        holdProgress,
        newlyRecognizedSector,
        activeSector,
        newlyCompletedStroke,
      ),
      repCompleted,
    );
  }

  private onGateFailure(): void {
    if (!this.calibrated) {
      this.calibratingSinceMs = null;
      this.calibrationAnchorScale = 0;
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

  private pickNextSector(): NeckSector | null {
    if (this.needsCenter || this.sectors.size >= SECTOR_COUNT) {
      return null;
    }

    // If the user already started one half of a stroke, guide them to finish its partner first.
    for (const stroke of NECK_STROKES) {
      const [first, second] = stroke.sectors;
      const hasFirst = this.sectors.has(first);
      const hasSecond = this.sectors.has(second);
      if (hasFirst && !hasSecond) {
        return second;
      }
      if (!hasFirst && hasSecond) {
        return first;
      }
    }

    for (const sector of NECK_GUIDED_SECTOR_ORDER) {
      if (!this.sectors.has(sector)) {
        return sector;
      }
    }

    return null;
  }

  private makeVisualState(
    phase: NeckWriteVisualState["phase"],
    cursorX: number,
    cursorY: number,
    cursorValid: boolean,
    holdProgress: number,
    newlyRecognizedSector: NeckSector | null,
    activeSector: NeckSector | null,
    newlyCompletedStroke: NeckStrokeId | null,
  ): NeckWriteVisualState {
    return {
      phase,
      cursorX,
      cursorY,
      cursorValid,
      holdProgress,
      visitedSectors: NECK_GUIDED_SECTOR_ORDER.filter((s) => this.sectors.has(s)),
      newlyRecognizedSector,
      activeSector,
      nextSector: phase === "writing" ? this.pickNextSector() : null,
      completedStrokes: NECK_STROKES.filter((s) => this.completedStrokeSet.has(s.id)).map(
        (s) => s.id,
      ),
      newlyCompletedStroke,
      centerRadius: CENTER_RADIUS,
    };
  }

  private makeOutput(
    phase: string,
    guidance: GuidanceCode,
    progress: number,
    gateOk: boolean,
    metrics: Record<string, number>,
    neckWrite: NeckWriteVisualState,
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
      neckWrite,
    };
  }
}

function isShoulderTracked(
  landmark: NormalizedLandmark | undefined,
): landmark is NormalizedLandmark {
  if (!landmark) {
    return false;
  }
  return (
    getVisibility(landmark) >= MIN_SHOULDER_VISIBILITY &&
    Number.isFinite(landmark.x) &&
    Number.isFinite(landmark.y) &&
    landmark.x >= -0.1 &&
    landmark.x <= 1.1 &&
    landmark.y >= -0.05 &&
    landmark.y <= 1.18
  );
}

function resolveCalibrationScale(
  landmarks: readonly NormalizedLandmark[],
  leftShoulder: NormalizedLandmark | undefined,
  rightShoulder: NormalizedLandmark | undefined,
  aspectRatio: number,
): number {
  const headRef = getHeadReference(landmarks, aspectRatio, MIN_HEAD_REF_VISIBILITY);
  if (headRef && headRef.scale >= MIN_HEAD_SCALE) {
    return headRef.source === "ears"
      ? headRef.scale * EAR_TO_EYE_SCALE_RATIO
      : headRef.scale;
  }

  if (isShoulderTracked(leftShoulder) && isShoulderTracked(rightShoulder)) {
    const shoulderWidth = aspectDistance(leftShoulder, rightShoulder, aspectRatio);
    if (shoulderWidth >= MIN_FALLBACK_SHOULDER_WIDTH) {
      return shoulderWidth * SHOULDER_TO_HEAD_SCALE_RATIO;
    }
  }

  return 0;
}

function sectorForAngle(angleDeg: number): NeckSector {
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
