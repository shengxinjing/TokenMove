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
const CALIBRATION_STABILITY = 0.14;
const CALIBRATION_TRANSLATION_STABILITY = 0.35;
const CALIBRATION_SCALE_DRIFT = 0.22;
const CALIBRATION_MAX_YAW_SYMMETRY = 0.22;
const CALIBRATION_MAX_PITCH_RATIO = 0.75;
const CENTER_DWELL_MS = 200;
const RECENTER_REBASE_RADIUS = 0.22;
const MIN_HEAD_SCALE = 0.025;
const MIN_NOSE_VISIBILITY = 0.5;
const MIN_EAR_VISIBILITY = 0.35;
const MIN_SHOULDER_VISIBILITY = 0.3;
const MIN_HEAD_REF_VISIBILITY = 0.3;
const EAR_TO_EYE_SCALE_RATIO = 0.6;
const SHOULDER_TO_HEAD_SCALE_RATIO = 0.22;
const MIN_FALLBACK_SHOULDER_WIDTH = 0.12;
const SHOULDER_RELIABLE_MAX_Y = 0.8;
const SHOULDER_EDGE_MAX_Y = 0.88;
const SHOULDER_RELIABLE_MIN_X = 0.08;
const SHOULDER_EDGE_MIN_X = 0.04;
const SHOULDER_RELIABLE_MIN_VIS = 0.75;
const SHOULDER_EDGE_MIN_VIS = 0.55;

// Comfortable chin/nose displacement in frozen neutral head-scale units.
// Vertical reach is slightly gentler so users can look up/down while still reading the screen.
const REACH_X = 0.34;
const REACH_Y = 0.26;
const HIT_RADIUS = 1.0;
const CENTER_RADIUS = 0.55;
const CURSOR_VISUAL_CLAMP = 1.35;

/**
 * Recognizes one "米" traced with the chin/nose.
 *
 * Key real-webcam safeguards:
 * - Decomposes displacement into head rotation (nose - earMid) plus
 *   edge-weighted neck tilt (earMid - shoulderMid). When shoulders sit cleanly
 *   inside the frame (w = 1), this equals (nose - shoulderMid) identically;
 *   when shoulders are clipped near the bottom edge of a close laptop webcam
 *   (w = 0), noisy shoulder drift is completely ignored.
 * - Requires a forward-facing neutral head pose during calibration so glancing
 *   at the right-hand Start button cannot lock a crooked zero point.
 * - Freezes neutral head scale at calibration so turning the head horizontally
 *   does not shrink live inter-eye distance and inject a fake vertical jump.
 * - Falls back to torso-relative tracking if ears are briefly occluded while
 *   reliable shoulders are visible, preserving calibration and stroke progress.
 */
export class NeckWriteTracker implements ExerciseTracker {
  readonly id = "neck-write" as const;

  private phase: NeckPhase = "calibrating";
  private reps = 0;
  private calibrated = false;
  private calibratedScale = 0;
  private calibratingSinceMs: number | null = null;
  private calibrationAnchorScale = 0;
  private calibrationAnchorHeadRel: { x: number; y: number } | null = null;
  private calibrationAnchorNeckRel: { x: number; y: number } | null = null;
  private calibrationAnchorTorsoRel: { x: number; y: number } | null = null;
  private calibrationAnchorHeadCenter: { x: number; y: number } | null = null;
  private calibrationAnchorShoulderMid: { x: number; y: number } | null = null;
  private calibrationAnchorShoulderWeight = 0;
  private calibSampleCount = 0;
  private calibScaleSum = 0;
  private calibHeadDxSum = 0;
  private calibHeadDySum = 0;
  private calibHeadCount = 0;
  private calibNeckDxSum = 0;
  private calibNeckDySum = 0;
  private calibNeckCount = 0;
  private calibTorsoDxSum = 0;
  private calibTorsoDySum = 0;
  private calibTorsoCount = 0;
  private calibMinShoulderWeight = 1;
  private hasRestHead = false;
  private restHeadX = 0;
  private restHeadY = 0;
  private hasRestNeck = false;
  private restNeckX = 0;
  private restNeckY = 0;
  private hasRestTorso = false;
  private restTorsoX = 0;
  private restTorsoY = 0;
  private restShoulderWeight = 0;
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
    this.clearCalibrationWindow();
    this.hasRestHead = false;
    this.restHeadX = 0;
    this.restHeadY = 0;
    this.hasRestNeck = false;
    this.restNeckX = 0;
    this.restNeckY = 0;
    this.hasRestTorso = false;
    this.restTorsoX = 0;
    this.restTorsoY = 0;
    this.restShoulderWeight = 0;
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
    const leftEar = landmarks[POSE_INDEX.LEFT_EAR];
    const rightEar = landmarks[POSE_INDEX.RIGHT_EAR];
    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const safeAspect =
      Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0
        ? frame.aspectRatio
        : 1;

    const earsTracked = isEarTracked(leftEar) && isEarTracked(rightEar);
    const shouldersTracked =
      isShoulderTracked(leftShoulder) && isShoulderTracked(rightShoulder);
    const liveShoulderWeight = shouldersTracked
      ? computeShoulderWeight(leftShoulder, rightShoulder)
      : 0;

    const liveScale = resolveCalibrationScale(
      landmarks,
      leftShoulder,
      rightShoulder,
      safeAspect,
    );

    const earMid = earsTracked ? midpoint(leftEar, rightEar) : null;
    const shoulderMid = shouldersTracked
      ? midpoint(leftShoulder, rightShoulder)
      : null;

    const hasCalibrationAnchor = earsTracked || liveShoulderWeight > 0;
    const effectiveShoulderWeight =
      this.calibrated && shouldersTracked && this.hasRestTorso
        ? Math.min(liveShoulderWeight, this.restShoulderWeight)
        : 0;
    const hasTrackingAnchor =
      (earsTracked && this.hasRestHead) ||
      (shouldersTracked && this.hasRestTorso && effectiveShoulderWeight > 0);

    if (
      !nose ||
      !isLandmarkVisibleInFrame(nose, MIN_NOSE_VISIBILITY) ||
      (!this.calibrated && (!hasCalibrationAnchor || liveScale < MIN_HEAD_SCALE)) ||
      (this.calibrated && !hasTrackingAnchor)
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
          shoulderWeight: liveShoulderWeight,
        },
        this.makeVisualState("framing", 0, 0, false, 0, null, null, null),
      );
    }

    const earWidth =
      earsTracked && leftEar && rightEar
        ? aspectDistance(leftEar, rightEar, safeAspect)
        : 0;
    const facingForward = isFacingForwardNeutral(
      nose,
      earMid,
      earWidth,
      liveScale >= MIN_HEAD_SCALE ? liveScale : this.calibratedScale,
      safeAspect,
    );

    if (!this.calibrated) {
      let holdProgress = 0;
      let cursorX = 0;
      let cursorY = 0;

      if (!facingForward) {
        this.clearCalibrationWindow();
        if (earMid) {
          cursorX = clamp(
            -(((nose.x - earMid.x) * safeAspect) / liveScale) / REACH_X,
            -CURSOR_VISUAL_CLAMP,
            CURSOR_VISUAL_CLAMP,
          );
          cursorY = clamp(
            ((nose.y - earMid.y) / liveScale) / REACH_Y,
            -CURSOR_VISUAL_CLAMP,
            CURSOR_VISUAL_CLAMP,
          );
        }
      } else {
        const headCenter = earMid ?? shoulderMid!;
        const anchorMissing =
          this.calibratingSinceMs === null ||
          this.calibrationAnchorScale < MIN_HEAD_SCALE ||
          this.calibrationAnchorHeadCenter === null ||
          (earsTracked && this.calibrationAnchorHeadRel === null) ||
          (!earsTracked && this.calibrationAnchorTorsoRel === null);

        if (anchorMissing) {
          this.startCalibrationWindow(
            t,
            nose,
            earMid,
            shoulderMid,
            liveScale,
            liveShoulderWeight,
            safeAspect,
          );
        } else {
          const anchorScale = this.calibrationAnchorScale;
          const wCal =
            shoulderMid && this.calibrationAnchorShoulderMid
              ? Math.min(liveShoulderWeight, this.calibrationAnchorShoulderWeight)
              : 0;

          let relDrift = 0;
          let driftDx = 0;
          let driftDy = 0;
          if (earsTracked && earMid && this.calibrationAnchorHeadRel) {
            const headRelX = ((nose.x - earMid.x) * safeAspect) / anchorScale;
            const headRelY = (nose.y - earMid.y) / anchorScale;
            driftDx = headRelX - this.calibrationAnchorHeadRel.x;
            driftDy = headRelY - this.calibrationAnchorHeadRel.y;

            if (wCal > 0 && shoulderMid && this.calibrationAnchorNeckRel) {
              const neckRelX = ((earMid.x - shoulderMid.x) * safeAspect) / anchorScale;
              const neckRelY = (earMid.y - shoulderMid.y) / anchorScale;
              driftDx += wCal * (neckRelX - this.calibrationAnchorNeckRel.x);
              driftDy += wCal * (neckRelY - this.calibrationAnchorNeckRel.y);
            }
            relDrift = Math.hypot(driftDx, driftDy);
          } else if (shoulderMid && this.calibrationAnchorTorsoRel) {
            const torsoRelX = ((nose.x - shoulderMid.x) * safeAspect) / anchorScale;
            const torsoRelY = (nose.y - shoulderMid.y) / anchorScale;
            driftDx = torsoRelX - this.calibrationAnchorTorsoRel.x;
            driftDy = torsoRelY - this.calibrationAnchorTorsoRel.y;
            relDrift = Math.hypot(driftDx, driftDy);
          }

          const headCenterDrift =
            aspectDistance(headCenter, this.calibrationAnchorHeadCenter!, safeAspect) /
            anchorScale;
          const shoulderDrift =
            wCal > 0 && shoulderMid && this.calibrationAnchorShoulderMid
              ? (aspectDistance(
                  shoulderMid,
                  this.calibrationAnchorShoulderMid,
                  safeAspect,
                ) /
                  anchorScale) *
                wCal
              : 0;
          const scaleDrift = Math.abs(liveScale - anchorScale) / anchorScale;

          cursorX = clamp(
            -driftDx / REACH_X,
            -CURSOR_VISUAL_CLAMP,
            CURSOR_VISUAL_CLAMP,
          );
          cursorY = clamp(
            driftDy / REACH_Y,
            -CURSOR_VISUAL_CLAMP,
            CURSOR_VISUAL_CLAMP,
          );

          if (
            relDrift > CALIBRATION_STABILITY ||
            headCenterDrift > CALIBRATION_TRANSLATION_STABILITY ||
            shoulderDrift > CALIBRATION_STABILITY * 2 ||
            scaleDrift > CALIBRATION_SCALE_DRIFT
          ) {
            this.startCalibrationWindow(
              t,
              nose,
              earMid,
              shoulderMid,
              liveScale,
              liveShoulderWeight,
              safeAspect,
            );
            cursorX = 0;
            cursorY = 0;
          } else {
            this.addCalibrationSample(
              nose,
              earMid,
              shoulderMid,
              liveScale,
              liveShoulderWeight,
              safeAspect,
            );
            holdProgress = clamp(
              (t - this.calibratingSinceMs!) / CALIBRATION_HOLD_MS,
              0,
              1,
            );
            if (t - this.calibratingSinceMs! >= CALIBRATION_HOLD_MS) {
              this.commitCalibration();
            }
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
            shoulderWeight: liveShoulderWeight,
            facingForward: facingForward ? 1 : 0,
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
    const liveShoulderW =
      shouldersTracked && this.hasRestTorso
        ? Math.min(liveShoulderWeight, this.restShoulderWeight)
        : 0;

    let deltaX: number;
    let deltaY: number;
    if (earsTracked && earMid && this.hasRestHead) {
      const headRelX = ((nose.x - earMid.x) * safeAspect) / activeScale;
      const headRelY = (nose.y - earMid.y) / activeScale;
      const dHeadX = headRelX - this.restHeadX;
      const dHeadY = headRelY - this.restHeadY;

      if (liveShoulderW > 0 && shoulderMid && this.hasRestNeck) {
        const neckRelX = ((earMid.x - shoulderMid.x) * safeAspect) / activeScale;
        const neckRelY = (earMid.y - shoulderMid.y) / activeScale;
        deltaX = dHeadX + liveShoulderW * (neckRelX - this.restNeckX);
        deltaY = dHeadY + liveShoulderW * (neckRelY - this.restNeckY);
      } else {
        deltaX = dHeadX;
        deltaY = dHeadY;
      }
    } else {
      const torsoRelX = ((nose.x - shoulderMid!.x) * safeAspect) / activeScale;
      const torsoRelY = (nose.y - shoulderMid!.y) / activeScale;
      deltaX = torsoRelX - this.restTorsoX;
      deltaY = torsoRelY - this.restTorsoY;
    }

    // Mirrored screen-space displacement: +screenDx is right on screen, +screenDy is down.
    const screenDx = -deltaX;
    const screenDy = deltaY;
    const rawRadius = Math.hypot(screenDx, screenDy);

    const normX = screenDx / REACH_X;
    const normY = screenDy / REACH_Y;
    const normRadius = Math.hypot(normX, normY);

    let repCompleted = false;
    let rebasedNow = false;
    let progress = this.sectors.size / SECTOR_COUNT;
    let holdProgress = 0;
    let newlyRecognizedSector: NeckSector | null = null;
    let newlyCompletedStroke: NeckStrokeId | null = null;
    let activeSector: NeckSector | null = null;

    if (this.needsCenter) {
      progress = 0;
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
          // Only rebase neutral origin if user is genuinely near true center and facing forward;
          // unlocking near the outer edge of CENTER_RADIUS must not shift the calibrated zero point.
          if (normRadius <= RECENTER_REBASE_RADIUS && facingForward) {
            if (liveScale >= MIN_HEAD_SCALE) {
              this.calibratedScale = liveScale;
            }
            this.rebaseRestFromCurrent(
              nose,
              earMid,
              shoulderMid,
              liveShoulderWeight,
              safeAspect,
            );
            rebasedNow = true;
          }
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
          this.sectors.clear();
          this.completedStrokeSet.clear();
          this.needsCenter = true;
          this.centerSinceMs = null;
          this.phase = "centering";
          progress = 0;
        } else {
          progress = this.sectors.size / SECTOR_COUNT;
        }
      } else if (normRadius > CENTER_RADIUS) {
        const angleDeg = (Math.atan2(-normY, normX) * 180) / Math.PI;
        activeSector = sectorForAngle(angleDeg);
      }
    }

    const cursorX = rebasedNow
      ? 0
      : clamp(normX, -CURSOR_VISUAL_CLAMP, CURSOR_VISUAL_CLAMP);
    const cursorY = rebasedNow
      ? 0
      : clamp(normY, -CURSOR_VISUAL_CLAMP, CURSOR_VISUAL_CLAMP);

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
        shoulderWeight: liveShoulderW,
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

  private clearCalibrationWindow(): void {
    this.calibratingSinceMs = null;
    this.calibrationAnchorScale = 0;
    this.calibrationAnchorHeadRel = null;
    this.calibrationAnchorNeckRel = null;
    this.calibrationAnchorTorsoRel = null;
    this.calibrationAnchorHeadCenter = null;
    this.calibrationAnchorShoulderMid = null;
    this.calibrationAnchorShoulderWeight = 0;
    this.calibSampleCount = 0;
    this.calibScaleSum = 0;
    this.calibHeadDxSum = 0;
    this.calibHeadDySum = 0;
    this.calibHeadCount = 0;
    this.calibNeckDxSum = 0;
    this.calibNeckDySum = 0;
    this.calibNeckCount = 0;
    this.calibTorsoDxSum = 0;
    this.calibTorsoDySum = 0;
    this.calibTorsoCount = 0;
    this.calibMinShoulderWeight = 1;
  }

  private startCalibrationWindow(
    t: number,
    nose: NormalizedLandmark,
    earMid: { x: number; y: number } | null,
    shoulderMid: { x: number; y: number } | null,
    liveScale: number,
    liveShoulderWeight: number,
    safeAspect: number,
  ): void {
    this.clearCalibrationWindow();
    this.calibratingSinceMs = t;
    this.calibrationAnchorScale = liveScale;
    this.calibrationAnchorHeadCenter = earMid ?? shoulderMid;
    this.calibrationAnchorShoulderMid = shoulderMid;
    this.calibrationAnchorShoulderWeight = liveShoulderWeight;
    this.calibrationAnchorHeadRel = earMid
      ? {
          x: ((nose.x - earMid.x) * safeAspect) / liveScale,
          y: (nose.y - earMid.y) / liveScale,
        }
      : null;
    this.calibrationAnchorNeckRel =
      earMid && shoulderMid && liveShoulderWeight > 0
        ? {
            x: ((earMid.x - shoulderMid.x) * safeAspect) / liveScale,
            y: (earMid.y - shoulderMid.y) / liveScale,
          }
        : null;
    this.calibrationAnchorTorsoRel =
      shoulderMid && liveShoulderWeight > 0
        ? {
            x: ((nose.x - shoulderMid.x) * safeAspect) / liveScale,
            y: (nose.y - shoulderMid.y) / liveScale,
          }
        : null;
    this.addCalibrationSample(
      nose,
      earMid,
      shoulderMid,
      liveScale,
      liveShoulderWeight,
      safeAspect,
    );
  }

  private addCalibrationSample(
    nose: NormalizedLandmark,
    earMid: { x: number; y: number } | null,
    shoulderMid: { x: number; y: number } | null,
    liveScale: number,
    liveShoulderWeight: number,
    safeAspect: number,
  ): void {
    this.calibSampleCount += 1;
    this.calibScaleSum += liveScale;
    this.calibMinShoulderWeight = Math.min(
      this.calibMinShoulderWeight,
      liveShoulderWeight,
    );

    if (earMid) {
      this.calibHeadDxSum += (nose.x - earMid.x) * safeAspect;
      this.calibHeadDySum += nose.y - earMid.y;
      this.calibHeadCount += 1;
    }
    if (shoulderMid && liveShoulderWeight > 0) {
      this.calibTorsoDxSum += (nose.x - shoulderMid.x) * safeAspect;
      this.calibTorsoDySum += nose.y - shoulderMid.y;
      this.calibTorsoCount += 1;
      if (earMid) {
        this.calibNeckDxSum += (earMid.x - shoulderMid.x) * safeAspect;
        this.calibNeckDySum += earMid.y - shoulderMid.y;
        this.calibNeckCount += 1;
      }
    }
  }

  private commitCalibration(): void {
    const scale =
      this.calibSampleCount > 0
        ? this.calibScaleSum / this.calibSampleCount
        : this.calibrationAnchorScale;
    this.calibrated = true;
    this.calibratedScale = scale;

    if (this.calibHeadCount > 0) {
      this.hasRestHead = true;
      this.restHeadX = this.calibHeadDxSum / this.calibHeadCount / scale;
      this.restHeadY = this.calibHeadDySum / this.calibHeadCount / scale;
    } else {
      this.hasRestHead = false;
      this.restHeadX = 0;
      this.restHeadY = 0;
    }

    const consistentShoulders =
      this.calibSampleCount > 0 &&
      this.calibTorsoCount === this.calibSampleCount &&
      this.calibMinShoulderWeight > 0;
    if (consistentShoulders) {
      this.hasRestTorso = true;
      this.restTorsoX = this.calibTorsoDxSum / this.calibTorsoCount / scale;
      this.restTorsoY = this.calibTorsoDySum / this.calibTorsoCount / scale;
      this.restShoulderWeight = this.calibMinShoulderWeight;
      if (this.calibNeckCount === this.calibSampleCount) {
        this.hasRestNeck = true;
        this.restNeckX = this.calibNeckDxSum / this.calibNeckCount / scale;
        this.restNeckY = this.calibNeckDySum / this.calibNeckCount / scale;
      } else {
        this.hasRestNeck = false;
        this.restNeckX = 0;
        this.restNeckY = 0;
      }
    } else {
      this.hasRestTorso = false;
      this.restTorsoX = 0;
      this.restTorsoY = 0;
      this.hasRestNeck = false;
      this.restNeckX = 0;
      this.restNeckY = 0;
      this.restShoulderWeight = 0;
    }

    this.clearCalibrationWindow();
    this.phase = "writing";
  }

  private rebaseRestFromCurrent(
    nose: NormalizedLandmark,
    earMid: { x: number; y: number } | null,
    shoulderMid: { x: number; y: number } | null,
    liveShoulderWeight: number,
    safeAspect: number,
  ): void {
    const scale = this.calibratedScale;
    if (earMid) {
      this.hasRestHead = true;
      this.restHeadX = ((nose.x - earMid.x) * safeAspect) / scale;
      this.restHeadY = (nose.y - earMid.y) / scale;
    }
    if (shoulderMid && liveShoulderWeight > 0) {
      this.hasRestTorso = true;
      this.restTorsoX = ((nose.x - shoulderMid.x) * safeAspect) / scale;
      this.restTorsoY = (nose.y - shoulderMid.y) / scale;
      this.restShoulderWeight = liveShoulderWeight;
      if (earMid) {
        this.hasRestNeck = true;
        this.restNeckX = ((earMid.x - shoulderMid.x) * safeAspect) / scale;
        this.restNeckY = (earMid.y - shoulderMid.y) / scale;
      }
    } else if (earMid) {
      this.hasRestTorso = false;
      this.hasRestNeck = false;
      this.restShoulderWeight = 0;
    }
  }

  private onGateFailure(): void {
    if (!this.calibrated) {
      this.clearCalibrationWindow();
    }
    this.centerSinceMs = null;
  }

  private frozenProgress(): number {
    return this.needsCenter ? 0 : this.sectors.size / SECTOR_COUNT;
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

function isEarTracked(
  landmark: NormalizedLandmark | undefined,
): landmark is NormalizedLandmark {
  return isLandmarkVisibleInFrame(landmark, MIN_EAR_VISIBILITY);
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

function computeShoulderWeight(
  leftShoulder: NormalizedLandmark,
  rightShoulder: NormalizedLandmark,
): number {
  const maxY = Math.max(leftShoulder.y, rightShoulder.y);
  const minX = Math.min(leftShoulder.x, rightShoulder.x);
  const maxX = Math.max(leftShoulder.x, rightShoulder.x);
  const minVis = Math.min(
    getVisibility(leftShoulder),
    getVisibility(rightShoulder),
  );

  const yWeight = clamp(
    (SHOULDER_EDGE_MAX_Y - maxY) /
      (SHOULDER_EDGE_MAX_Y - SHOULDER_RELIABLE_MAX_Y),
    0,
    1,
  );
  const leftEdgeWeight = clamp(
    (minX - SHOULDER_EDGE_MIN_X) /
      (SHOULDER_RELIABLE_MIN_X - SHOULDER_EDGE_MIN_X),
    0,
    1,
  );
  const rightEdgeWeight = clamp(
    (1 - SHOULDER_EDGE_MIN_X - maxX) /
      (SHOULDER_RELIABLE_MIN_X - SHOULDER_EDGE_MIN_X),
    0,
    1,
  );
  const visWeight = clamp(
    (minVis - SHOULDER_EDGE_MIN_VIS) /
      (SHOULDER_RELIABLE_MIN_VIS - SHOULDER_EDGE_MIN_VIS),
    0,
    1,
  );

  return Math.min(yWeight, leftEdgeWeight, rightEdgeWeight, visWeight);
}

function isFacingForwardNeutral(
  nose: NormalizedLandmark,
  earMid: { x: number; y: number } | null,
  earWidth: number,
  scale: number,
  safeAspect: number,
): boolean {
  if (!earMid || scale < MIN_HEAD_SCALE) {
    return true;
  }
  const yawSymmetry =
    earWidth >= MIN_HEAD_SCALE
      ? Math.abs(((nose.x - earMid.x) * safeAspect) / earWidth)
      : 0;
  const pitchRatio = Math.abs((nose.y - earMid.y) / scale);
  return (
    yawSymmetry <= CALIBRATION_MAX_YAW_SYMMETRY &&
    pitchRatio <= CALIBRATION_MAX_PITCH_RATIO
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
