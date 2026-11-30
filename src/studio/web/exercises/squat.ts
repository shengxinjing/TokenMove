import type { Landmark, NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  IN_FRAME_MAX,
  IN_FRAME_MIN,
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  angle3D,
  aspectDistance,
  clamp,
  getVisibility,
  isLandmarkVisibleInFrame,
  isWorldLandmarkVisible,
  midpoint,
} from "./pose-math.js";
import type { ExerciseTracker, GuidanceCode, PoseFrame, TrackerOutput } from "./types.js";

type ActivePhase = "standing" | "descending" | "bottom" | "ascending";

const CALIBRATION_HOLD_MS = 500;
const CALIBRATION_MAX_REL_DRIFT = 0.25;
const MIN_BODY_SCALE = 0.04;
const MIN_THIGH_DISTANCE_Y = 0.04;
const MIN_CALIBRATION_THIGH_DISTANCE_Y = 0.07;
const MIN_ANKLE_HIP_DISTANCE_Y = 0.05;
const MIN_CALIBRATION_ANKLE_HIP_DISTANCE_Y = 0.12;
const MIN_CALIBRATION_KNEE_ANGLE = 138;
const CONTRADICT_SQUAT_KNEE_ANGLE = 166;
const WORLD_KNEE_DESCEND_MAX = 135;
const WORLD_KNEE_BOTTOM_MAX = 115;
const WORLD_KNEE_ASCEND_MIN = 130;
const DESCEND_DEPTH = 0.1;
const BOTTOM_DEPTH = 0.22;
const ASCEND_DEPTH = 0.2;
const STANDING_DEPTH = 0.08;
const DESCEND_HOLD_MS = 120;
const STANDING_HOLD_MS = 80;
const MAX_UPWARD_SPIKE_FACTOR = 1.35;
const STANDING_EXPAND_EMA_ALPHA = 0.08;
const STANDING_EMA_ALPHA = 0.03;
const MIN_THIGH_RATIO = 0.15;
const MIN_ANKLE_HIP_RATIO = 0.3;
const KNEE_FRAME_Y_MAX = 1.08;

export class SquatTracker implements ExerciseTracker {
  readonly id = "squat" as const;

  private calibrated = false;
  private calibratingSinceMs: number | null = null;
  private calibAnchorThighRatio = 0;
  private calibAnchorAnkleHipRatio: number | null = null;
  private calibSampleCount = 0;
  private calibHipMidYSum = 0;
  private calibThighDistanceYSum = 0;
  private calibThighRatioSum = 0;
  private calibAnkleSampleCount = 0;
  private calibAnkleHipDistanceYSum = 0;
  private calibAnkleHipRatioSum = 0;

  private baselineHipMidY = 0;
  private baselineThighDistanceY = 0;
  private baselineThighRatio = 0;
  private baselineAnkleHipDistanceY: number | null = null;
  private baselineAnkleHipRatio: number | null = null;

  private activePhase: ActivePhase = "standing";
  private reps = 0;
  private reachedBottom = false;
  private descendingSinceMs: number | null = null;
  private standingSinceMs: number | null = null;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.calibrated = false;
    this.clearCalibrationWindow();
    this.baselineHipMidY = 0;
    this.baselineThighDistanceY = 0;
    this.baselineThighRatio = 0;
    this.baselineAnkleHipDistanceY = null;
    this.baselineAnkleHipRatio = null;
    this.activePhase = "standing";
    this.reps = 0;
    this.reachedBottom = false;
    this.descendingSinceMs = null;
    this.standingSinceMs = null;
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
    if (!landmarks || landmarks.length <= POSE_INDEX.RIGHT_KNEE) {
      this.onGateFailure();
      return {
        reps: this.reps,
        repCompleted: false,
        phase: "framing",
        guidance: "no-pose",
        progress: 0,
        gateOk: false,
        metrics: {},
      };
    }

    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const leftHip = landmarks[POSE_INDEX.LEFT_HIP];
    const rightHip = landmarks[POSE_INDEX.RIGHT_HIP];
    const leftKnee = landmarks[POSE_INDEX.LEFT_KNEE];
    const rightKnee = landmarks[POSE_INDEX.RIGHT_KNEE];
    const leftAnkle = landmarks[POSE_INDEX.LEFT_ANKLE];
    const rightAnkle = landmarks[POSE_INDEX.RIGHT_ANKLE];

    const shouldersOk =
      isLandmarkVisibleInFrame(leftShoulder, 0.45) &&
      isLandmarkVisibleInFrame(rightShoulder, 0.45);
    const hipsOk =
      isLandmarkVisibleInFrame(leftHip, 0.45) &&
      isLandmarkVisibleInFrame(rightHip, 0.45);

    const bothKneesOk =
      isKneeVisible(leftKnee, 0.35) && isKneeVisible(rightKnee, 0.35);
    const leftKneeSingleOk = isKneeVisible(leftKnee, 0.45);
    const rightKneeSingleOk = isKneeVisible(rightKnee, 0.45);
    const kneesOk = bothKneesOk || leftKneeSingleOk || rightKneeSingleOk;

    if (!shouldersOk || !hipsOk || !kneesOk) {
      this.onGateFailure();
      return {
        reps: this.reps,
        repCompleted: false,
        phase: "framing",
        guidance: "frame-legs",
        progress: 0,
        gateOk: false,
        metrics: {
          depth: 0,
          missingHips: hipsOk ? 0 : 1,
          missingKnees: kneesOk ? 0 : 1,
        },
      };
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const hipMid = midpoint(leftHip, rightHip);
    const shoulderWidth = aspectDistance(
      leftShoulder,
      rightShoulder,
      frame.aspectRatio,
    );
    const torsoLen = aspectDistance(shoulderMid, hipMid, frame.aspectRatio);
    const scale = Math.max(shoulderWidth, 0.35 * torsoLen);

    if (scale < MIN_BODY_SCALE) {
      this.onGateFailure();
      return {
        reps: this.reps,
        repCompleted: false,
        phase: "framing",
        guidance: "frame-legs",
        progress: 0,
        gateOk: false,
        metrics: {
          depth: 0,
          missingHips: 0,
          missingKnees: 0,
        },
      };
    }

    const kneeMidY = bothKneesOk
      ? midpoint(leftKnee, rightKnee).y
      : leftKneeSingleOk
        ? leftKnee.y
        : rightKnee!.y;

    const hipMidY = hipMid.y;
    const thighDistanceY = kneeMidY - hipMidY;
    const thighRatio = thighDistanceY / scale;

    const anklesOk =
      isLandmarkVisibleInFrame(leftAnkle, 0.45) &&
      isLandmarkVisibleInFrame(rightAnkle, 0.45);
    const ankleMidY = anklesOk ? midpoint(leftAnkle, rightAnkle).y : null;
    const ankleHipDistanceY = ankleMidY !== null ? ankleMidY - hipMidY : null;
    const ankleHipRatio =
      ankleHipDistanceY !== null ? ankleHipDistanceY / scale : null;
    const worldKnees = anklesOk
      ? computeWorldKneeAngles(frame.worldLandmarks)
      : null;

    if (!this.calibrated) {
      const torsoSpanY = Math.max(0.08, hipMidY - shoulderMid.y);
      const thighStandingOk =
        thighDistanceY >= MIN_CALIBRATION_THIGH_DISTANCE_Y &&
        thighDistanceY >= 0.32 * torsoSpanY;
      const ankleStandingOk =
        !anklesOk ||
        (ankleHipDistanceY !== null &&
          ankleHipDistanceY >= MIN_CALIBRATION_ANKLE_HIP_DISTANCE_Y &&
          areVisibleKneesStraight(worldKnees));

      if (!thighStandingOk || !ankleStandingOk) {
        this.clearCalibrationWindow();
      } else {
        if (this.calibratingSinceMs === null) {
          this.startCalibrationWindow(
            t,
            hipMidY,
            thighDistanceY,
            thighRatio,
            ankleHipDistanceY,
            ankleHipRatio,
          );
        } else {
          const thighDrift =
            Math.abs(thighRatio - this.calibAnchorThighRatio) /
            Math.max(0.05, this.calibAnchorThighRatio);
          if (
            this.calibAnchorAnkleHipRatio === null &&
            anklesOk &&
            ankleHipRatio !== null
          ) {
            this.calibAnchorAnkleHipRatio = ankleHipRatio;
          }
          const ankleDrift =
            anklesOk &&
            ankleHipRatio !== null &&
            this.calibAnchorAnkleHipRatio !== null
              ? Math.abs(ankleHipRatio - this.calibAnchorAnkleHipRatio) /
                Math.max(0.05, this.calibAnchorAnkleHipRatio)
              : 0;

          if (
            thighDrift > CALIBRATION_MAX_REL_DRIFT ||
            ankleDrift > CALIBRATION_MAX_REL_DRIFT
          ) {
            this.startCalibrationWindow(
              t,
              hipMidY,
              thighDistanceY,
              thighRatio,
              ankleHipDistanceY,
              ankleHipRatio,
            );
          } else {
            this.calibSampleCount += 1;
            this.calibHipMidYSum += hipMidY;
            this.calibThighDistanceYSum += thighDistanceY;
            this.calibThighRatioSum += thighRatio;
            if (anklesOk && ankleHipDistanceY !== null && ankleHipRatio !== null) {
              this.calibAnkleSampleCount += 1;
              this.calibAnkleHipDistanceYSum += ankleHipDistanceY;
              this.calibAnkleHipRatioSum += ankleHipRatio;
            }
          }
        }

        if (
          this.calibratingSinceMs !== null &&
          t - this.calibratingSinceMs >= CALIBRATION_HOLD_MS
        ) {
          const count = Math.max(1, this.calibSampleCount);
          this.calibrated = true;
          this.baselineHipMidY = this.calibHipMidYSum / count;
          this.baselineThighDistanceY = Math.max(
            MIN_THIGH_DISTANCE_Y,
            this.calibThighDistanceYSum / count,
          );
          this.baselineThighRatio = Math.max(
            MIN_THIGH_RATIO,
            this.calibThighRatioSum / count,
          );
          if (anklesOk && this.calibAnkleSampleCount > 0) {
            this.baselineAnkleHipDistanceY = Math.max(
              MIN_ANKLE_HIP_DISTANCE_Y,
              this.calibAnkleHipDistanceYSum / this.calibAnkleSampleCount,
            );
            this.baselineAnkleHipRatio = Math.max(
              MIN_ANKLE_HIP_RATIO,
              this.calibAnkleHipRatioSum / this.calibAnkleSampleCount,
            );
          } else {
            this.baselineAnkleHipDistanceY = null;
            this.baselineAnkleHipRatio = null;
          }
          this.clearCalibrationWindow();
          this.activePhase = "standing";
          this.reachedBottom = false;
          this.descendingSinceMs = null;
          this.standingSinceMs = null;
        }
      }

      if (!this.calibrated) {
        const calibrationProgress =
          this.calibratingSinceMs === null
            ? 0
            : clamp((t - this.calibratingSinceMs) / CALIBRATION_HOLD_MS, 0, 1);
        const calibMetrics: Record<string, number> = {
          calibrationProgress,
          thighDistanceY,
        };
        if (ankleHipDistanceY !== null) {
          calibMetrics.ankleHipDistanceY = ankleHipDistanceY;
        }
        return {
          reps: this.reps,
          repCompleted: false,
          phase: "calibrating",
          guidance: "start-stand",
          progress: 0,
          gateOk: false,
          metrics: calibMetrics,
        };
      }
    }

    const useAnkleMode =
      anklesOk &&
      ankleHipRatio !== null &&
      ankleHipDistanceY !== null &&
      this.baselineAnkleHipRatio !== null &&
      this.baselineAnkleHipDistanceY !== null;

    const computeDepth = (): number => {
      if (useAnkleMode) {
        return clamp(
          (this.baselineAnkleHipRatio! - ankleHipRatio!) /
            this.baselineAnkleHipRatio!,
          0,
          1,
        );
      }
      return clamp(
        (this.baselineThighRatio - thighRatio) / (2 * this.baselineThighRatio),
        0,
        1,
      );
    };

    // Adapt baseline gently in standing phase when knees are straight, rejecting
    // single-frame upward outliers and smoothing moderate expansion via EMA so
    // transient jitter never ratchets the baseline.
    if (
      this.activePhase === "standing" &&
      areVisibleKneesStraight(worldKnees)
    ) {
      const prelimDepth = computeDepth();
      if (useAnkleMode) {
        const ratioFactor = ankleHipRatio! / this.baselineAnkleHipRatio!;
        if (ratioFactor > 1 && ratioFactor <= MAX_UPWARD_SPIKE_FACTOR) {
          this.baselineHipMidY =
            this.baselineHipMidY * (1 - STANDING_EXPAND_EMA_ALPHA) +
            hipMidY * STANDING_EXPAND_EMA_ALPHA;
          this.baselineAnkleHipRatio = Math.max(
            MIN_ANKLE_HIP_RATIO,
            this.baselineAnkleHipRatio! * (1 - STANDING_EXPAND_EMA_ALPHA) +
              ankleHipRatio! * STANDING_EXPAND_EMA_ALPHA,
          );
          this.baselineAnkleHipDistanceY = Math.max(
            MIN_ANKLE_HIP_DISTANCE_Y,
            this.baselineAnkleHipDistanceY! * (1 - STANDING_EXPAND_EMA_ALPHA) +
              ankleHipDistanceY! * STANDING_EXPAND_EMA_ALPHA,
          );
          if (thighRatio <= this.baselineThighRatio * MAX_UPWARD_SPIKE_FACTOR) {
            this.baselineThighRatio = Math.max(
              MIN_THIGH_RATIO,
              this.baselineThighRatio * (1 - STANDING_EXPAND_EMA_ALPHA) +
                thighRatio * STANDING_EXPAND_EMA_ALPHA,
            );
            this.baselineThighDistanceY = Math.max(
              MIN_THIGH_DISTANCE_Y,
              this.baselineThighDistanceY * (1 - STANDING_EXPAND_EMA_ALPHA) +
                thighDistanceY * STANDING_EXPAND_EMA_ALPHA,
            );
          }
        } else if (prelimDepth > 0 && prelimDepth <= STANDING_DEPTH * 0.75) {
          this.baselineAnkleHipRatio = Math.max(
            MIN_ANKLE_HIP_RATIO,
            this.baselineAnkleHipRatio! * (1 - STANDING_EMA_ALPHA) +
              ankleHipRatio! * STANDING_EMA_ALPHA,
          );
          this.baselineAnkleHipDistanceY = Math.max(
            MIN_ANKLE_HIP_DISTANCE_Y,
            this.baselineAnkleHipDistanceY! * (1 - STANDING_EMA_ALPHA) +
              ankleHipDistanceY! * STANDING_EMA_ALPHA,
          );
          this.baselineHipMidY =
            this.baselineHipMidY * (1 - STANDING_EMA_ALPHA) +
            hipMidY * STANDING_EMA_ALPHA;
          if (thighRatio <= this.baselineThighRatio * MAX_UPWARD_SPIKE_FACTOR) {
            this.baselineThighRatio = Math.max(
              MIN_THIGH_RATIO,
              this.baselineThighRatio * (1 - STANDING_EMA_ALPHA) +
                thighRatio * STANDING_EMA_ALPHA,
            );
            this.baselineThighDistanceY = Math.max(
              MIN_THIGH_DISTANCE_Y,
              this.baselineThighDistanceY * (1 - STANDING_EMA_ALPHA) +
                thighDistanceY * STANDING_EMA_ALPHA,
            );
          }
        }
      } else {
        const ratioFactor = thighRatio / this.baselineThighRatio;
        if (ratioFactor > 1 && ratioFactor <= MAX_UPWARD_SPIKE_FACTOR) {
          this.baselineHipMidY =
            this.baselineHipMidY * (1 - STANDING_EXPAND_EMA_ALPHA) +
            hipMidY * STANDING_EXPAND_EMA_ALPHA;
          this.baselineThighRatio = Math.max(
            MIN_THIGH_RATIO,
            this.baselineThighRatio * (1 - STANDING_EXPAND_EMA_ALPHA) +
              thighRatio * STANDING_EXPAND_EMA_ALPHA,
          );
          this.baselineThighDistanceY = Math.max(
            MIN_THIGH_DISTANCE_Y,
            this.baselineThighDistanceY * (1 - STANDING_EXPAND_EMA_ALPHA) +
              thighDistanceY * STANDING_EXPAND_EMA_ALPHA,
          );
        } else if (prelimDepth > 0 && prelimDepth <= STANDING_DEPTH * 0.75) {
          this.baselineThighRatio = Math.max(
            MIN_THIGH_RATIO,
            this.baselineThighRatio * (1 - STANDING_EMA_ALPHA) +
              thighRatio * STANDING_EMA_ALPHA,
          );
          this.baselineThighDistanceY = Math.max(
            MIN_THIGH_DISTANCE_Y,
            this.baselineThighDistanceY * (1 - STANDING_EMA_ALPHA) +
              thighDistanceY * STANDING_EMA_ALPHA,
          );
          this.baselineHipMidY =
            this.baselineHipMidY * (1 - STANDING_EMA_ALPHA) +
            hipMidY * STANDING_EMA_ALPHA;
        }
      }
    }

    const depth = computeDepth();

    const kneesContradictSquat =
      worldKnees !== null && worldKnees.maxVisible >= CONTRADICT_SQUAT_KNEE_ANGLE;
    const isDescend =
      !kneesContradictSquat &&
      (depth >= DESCEND_DEPTH ||
        (worldKnees !== null &&
          worldKnees.bothVisible &&
          worldKnees.maxVisible <= WORLD_KNEE_DESCEND_MAX));
    const isBottom =
      !kneesContradictSquat &&
      (depth >= BOTTOM_DEPTH ||
        (worldKnees !== null &&
          worldKnees.bothVisible &&
          worldKnees.maxVisible <= WORLD_KNEE_BOTTOM_MAX));
    const isAscend =
      !isBottom &&
      (depth <= ASCEND_DEPTH ||
        (worldKnees !== null &&
          worldKnees.bothVisible &&
          worldKnees.minVisible >= WORLD_KNEE_ASCEND_MIN));
    const isStanding =
      depth <= STANDING_DEPTH && areVisibleKneesStraight(worldKnees);

    let repCompleted = false;

    switch (this.activePhase) {
      case "standing": {
        this.standingSinceMs = null;
        if (isDescend) {
          if (this.descendingSinceMs === null) {
            this.descendingSinceMs = t;
          }
          if (t - this.descendingSinceMs >= DESCEND_HOLD_MS) {
            this.activePhase = "descending";
            this.descendingSinceMs = null;
            if (isBottom) {
              this.activePhase = "bottom";
              this.reachedBottom = true;
            }
          }
        } else {
          this.descendingSinceMs = null;
        }
        break;
      }

      case "descending": {
        if (isBottom) {
          this.activePhase = "bottom";
          this.reachedBottom = true;
          this.standingSinceMs = null;
        } else if (isStanding) {
          if (this.standingSinceMs === null) {
            this.standingSinceMs = t;
          }
          if (t - this.standingSinceMs >= STANDING_HOLD_MS) {
            this.activePhase = "standing";
            this.reachedBottom = false;
            this.standingSinceMs = null;
            this.descendingSinceMs = null;
          }
        } else {
          this.standingSinceMs = null;
        }
        break;
      }

      case "bottom": {
        this.standingSinceMs = null;
        if (isAscend) {
          this.activePhase = "ascending";
        }
        break;
      }

      case "ascending": {
        if (isBottom) {
          this.activePhase = "bottom";
          this.standingSinceMs = null;
        } else if (isStanding) {
          if (this.standingSinceMs === null) {
            this.standingSinceMs = t;
          }
          if (t - this.standingSinceMs >= STANDING_HOLD_MS) {
            if (this.reachedBottom) {
              this.reps += 1;
              repCompleted = true;
            }
            this.activePhase = "standing";
            this.reachedBottom = false;
            this.standingSinceMs = null;
            this.descendingSinceMs = null;
          }
        } else {
          this.standingSinceMs = null;
        }
        break;
      }
    }

    const depthRatio = clamp(depth / BOTTOM_DEPTH, 0, 1);
    const progress = this.activePhase === "bottom" ? 1 : depthRatio;
    const targetHipY = useAnkleMode
      ? ankleMidY! - this.baselineAnkleHipRatio! * scale * (1 - BOTTOM_DEPTH)
      : kneeMidY - this.baselineThighRatio * scale * (1 - 2 * BOTTOM_DEPTH);
    const standHipY = useAnkleMode
      ? ankleMidY! - this.baselineAnkleHipRatio! * scale * (1 - STANDING_DEPTH)
      : kneeMidY - this.baselineThighRatio * scale * (1 - 2 * STANDING_DEPTH);

    const metrics: Record<string, number> = {
      depth,
      depthRatio,
      hipMidY,
      targetHipY,
      standHipY,
      ankleMode: useAnkleMode ? 1 : 0,
      calibrationProgress: 1,
      baselineHipMidY: this.baselineHipMidY,
      baselineAnkleHipDistanceY:
        this.baselineAnkleHipDistanceY ?? this.baselineThighDistanceY * 2,
      reachedBottom: this.reachedBottom ? 1 : 0,
    };
    if (worldKnees !== null) {
      metrics.worldKneeAngle = worldKnees.avgVisible;
      metrics.worldKneeMax = worldKnees.maxVisible;
    }

    return {
      reps: this.reps,
      repCompleted,
      phase: this.activePhase,
      guidance: this.getGuidance(),
      progress,
      gateOk: true,
      metrics,
    };
  }

  private startCalibrationWindow(
    timestampMs: number,
    hipMidY: number,
    thighDistanceY: number,
    thighRatio: number,
    ankleHipDistanceY: number | null,
    ankleHipRatio: number | null,
  ): void {
    this.calibratingSinceMs = timestampMs;
    this.calibAnchorThighRatio = thighRatio;
    this.calibAnchorAnkleHipRatio = ankleHipRatio;
    this.calibSampleCount = 1;
    this.calibHipMidYSum = hipMidY;
    this.calibThighDistanceYSum = thighDistanceY;
    this.calibThighRatioSum = thighRatio;
    if (ankleHipDistanceY !== null && ankleHipRatio !== null) {
      this.calibAnkleSampleCount = 1;
      this.calibAnkleHipDistanceYSum = ankleHipDistanceY;
      this.calibAnkleHipRatioSum = ankleHipRatio;
    } else {
      this.calibAnkleSampleCount = 0;
      this.calibAnkleHipDistanceYSum = 0;
      this.calibAnkleHipRatioSum = 0;
    }
  }

  private clearCalibrationWindow(): void {
    this.calibratingSinceMs = null;
    this.calibAnchorThighRatio = 0;
    this.calibAnchorAnkleHipRatio = null;
    this.calibSampleCount = 0;
    this.calibHipMidYSum = 0;
    this.calibThighDistanceYSum = 0;
    this.calibThighRatioSum = 0;
    this.calibAnkleSampleCount = 0;
    this.calibAnkleHipDistanceYSum = 0;
    this.calibAnkleHipRatioSum = 0;
  }

  private onGateFailure(): void {
    if (!this.calibrated) {
      this.clearCalibrationWindow();
    }
    this.descendingSinceMs = null;
    this.standingSinceMs = null;
  }

  private getGuidance(): GuidanceCode {
    switch (this.activePhase) {
      case "standing":
        return "squat-down";
      case "descending":
        return "squat-deeper";
      case "bottom":
        return "stand-up";
      case "ascending":
        return "stand-tall";
    }
  }
}

interface WorldKneeAngles {
  left: number | null;
  right: number | null;
  maxVisible: number;
  minVisible: number;
  avgVisible: number;
  bothVisible: boolean;
}

function isKneeVisible(
  landmark: NormalizedLandmark | undefined,
  minVisibility: number,
): landmark is NormalizedLandmark {
  if (!landmark) {
    return false;
  }
  return (
    getVisibility(landmark) >= minVisibility &&
    Number.isFinite(landmark.x) &&
    Number.isFinite(landmark.y) &&
    landmark.x >= IN_FRAME_MIN &&
    landmark.x <= IN_FRAME_MAX &&
    landmark.y >= IN_FRAME_MIN &&
    landmark.y <= KNEE_FRAME_Y_MAX
  );
}

function areVisibleKneesStraight(worldKnees: WorldKneeAngles | null): boolean {
  return (
    worldKnees === null ||
    worldKnees.minVisible >= MIN_CALIBRATION_KNEE_ANGLE
  );
}

function computeSideWorldKneeAngle(
  hip: Landmark | undefined,
  knee: Landmark | undefined,
  ankle: Landmark | undefined,
): number | null {
  if (
    !isWorldLandmarkVisible(hip, 0.4) ||
    !isWorldLandmarkVisible(knee, 0.4) ||
    !isWorldLandmarkVisible(ankle, 0.4)
  ) {
    return null;
  }
  return angle3D(hip, knee, ankle);
}

function computeWorldKneeAngles(
  worldLandmarks: readonly Landmark[] | null,
): WorldKneeAngles | null {
  if (!worldLandmarks || worldLandmarks.length === 0) {
    return null;
  }

  const left = computeSideWorldKneeAngle(
    worldLandmarks[POSE_INDEX.LEFT_HIP],
    worldLandmarks[POSE_INDEX.LEFT_KNEE],
    worldLandmarks[POSE_INDEX.LEFT_ANKLE],
  );
  const right = computeSideWorldKneeAngle(
    worldLandmarks[POSE_INDEX.RIGHT_HIP],
    worldLandmarks[POSE_INDEX.RIGHT_KNEE],
    worldLandmarks[POSE_INDEX.RIGHT_ANKLE],
  );

  const visible: number[] = [];
  if (left !== null) {
    visible.push(left);
  }
  if (right !== null) {
    visible.push(right);
  }
  if (visible.length === 0) {
    return null;
  }

  const maxVisible = Math.max(...visible);
  const minVisible = Math.min(...visible);
  const avgVisible =
    visible.reduce((sum, angle) => sum + angle, 0) / visible.length;

  return {
    left,
    right,
    maxVisible,
    minVisible,
    avgVisible,
    bothVisible: left !== null && right !== null,
  };
}
