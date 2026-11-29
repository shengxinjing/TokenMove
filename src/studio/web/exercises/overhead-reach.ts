import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  aspectDistance,
  clamp,
  isLandmarkVisibleInFrame,
  midpoint,
} from "./pose-math.js";
import type { ExerciseTracker, GuidanceCode, PoseFrame, TrackerOutput } from "./types.js";

type InternalPhase = "awaiting-rest" | "ready" | "raising" | "holding" | "lowering";

const MIN_SHOULDER_SCALE = 0.04;
const INITIAL_REST_HOLD_MS = 250;
const HOLD_DURATION_MS = 900;
const REP_REST_HOLD_MS = 100;

export class OverheadReachTracker implements ExerciseTracker {
  readonly id = "overhead-reach" as const;

  private internalPhase: InternalPhase = "awaiting-rest";
  private reps = 0;
  private qualified = false;
  private restSinceMs: number | null = null;
  private holdStartedAtMs: number | null = null;
  private lastTimestampMs: number | null = null;

  reset(): void {
    this.internalPhase = "awaiting-rest";
    this.reps = 0;
    this.qualified = false;
    this.restSinceMs = null;
    this.holdStartedAtMs = null;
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
    const leftElbow = landmarks[POSE_INDEX.LEFT_ELBOW];
    const rightElbow = landmarks[POSE_INDEX.RIGHT_ELBOW];
    const leftWrist = landmarks[POSE_INDEX.LEFT_WRIST];
    const rightWrist = landmarks[POSE_INDEX.RIGHT_WRIST];

    const shouldersOk =
      isLandmarkVisibleInFrame(leftShoulder, 0.6) &&
      isLandmarkVisibleInFrame(rightShoulder, 0.6);
    const elbowsOk =
      isLandmarkVisibleInFrame(leftElbow, 0.35) &&
      isLandmarkVisibleInFrame(rightElbow, 0.35);

    const scale =
      leftShoulder && rightShoulder
        ? aspectDistance(leftShoulder, rightShoulder, frame.aspectRatio)
        : 0;

    if (!shouldersOk || !elbowsOk || scale < MIN_SHOULDER_SCALE) {
      this.onGateFailure();
      return {
        reps: this.reps,
        repCompleted: false,
        phase: "framing",
        guidance: "frame-shoulders",
        progress: 0,
        gateOk: false,
        metrics: { scale },
      };
    }

    const wristsOk =
      isLandmarkVisibleInFrame(leftWrist, 0.5) &&
      isLandmarkVisibleInFrame(rightWrist, 0.5);

    if (!wristsOk) {
      this.onGateFailure();
      return {
        reps: this.reps,
        repCompleted: false,
        phase: "framing",
        guidance: "frame-wrists",
        progress: 0,
        gateOk: false,
        metrics: { scale },
      };
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const leftEar = landmarks[POSE_INDEX.LEFT_EAR];
    const rightEar = landmarks[POSE_INDEX.RIGHT_EAR];
    const earsOk =
      isLandmarkVisibleInFrame(leftEar, 0.5) &&
      isLandmarkVisibleInFrame(rightEar, 0.5);
    const leftEye = landmarks[POSE_INDEX.LEFT_EYE];
    const rightEye = landmarks[POSE_INDEX.RIGHT_EYE];
    const eyesOk =
      isLandmarkVisibleInFrame(leftEye, 0.5) &&
      isLandmarkVisibleInFrame(rightEye, 0.5);
    const nose = landmarks[POSE_INDEX.NOSE];
    const noseOk = isLandmarkVisibleInFrame(nose, 0.5);

    const restLineY = shoulderMid.y + 0.05 * scale;
    let upLineY: number;
    if (earsOk) {
      upLineY = midpoint(leftEar, rightEar).y;
    } else if (eyesOk) {
      upLineY = midpoint(leftEye, rightEye).y;
    } else if (noseOk && nose) {
      upLineY = nose.y;
    } else {
      const rawFallbackY = shoulderMid.y - 0.5 * scale;
      if (rawFallbackY < 0.04) {
        this.onGateFailure();
        return {
          reps: this.reps,
          repCompleted: false,
          phase: "framing",
          guidance: "frame-shoulders",
          progress: 0,
          gateOk: false,
          metrics: { scale, shoulderMidY: shoulderMid.y },
        };
      }
      upLineY = Math.max(0.12, rawFallbackY);
    }

    const holdExitY = upLineY + 0.18 * scale;
    if (upLineY >= shoulderMid.y - 0.15 * scale || holdExitY >= restLineY) {
      this.onGateFailure();
      return {
        reps: this.reps,
        repCompleted: false,
        phase: "framing",
        guidance: "frame-shoulders",
        progress: 0,
        gateOk: false,
        metrics: { scale, upLineY, shoulderMidY: shoulderMid.y },
      };
    }

    const wristMidY = (leftWrist.y + rightWrist.y) / 2;
    const isUp =
      leftWrist.y <= upLineY + 0.02 * scale &&
      rightWrist.y <= upLineY + 0.02 * scale;
    const exitHoldBand = leftWrist.y > holdExitY || rightWrist.y > holdExitY;
    const isRest =
      leftWrist.y >= restLineY &&
      rightWrist.y >= restLineY;

    let repCompleted = false;
    let progress = 0;

    switch (this.internalPhase) {
      case "awaiting-rest": {
        if (isRest) {
          if (this.restSinceMs === null) {
            this.restSinceMs = t;
          }
          if (t - this.restSinceMs >= INITIAL_REST_HOLD_MS) {
            this.internalPhase = "ready";
            this.restSinceMs = null;
          }
        } else {
          this.restSinceMs = null;
        }
        break;
      }

      case "ready": {
        if (isUp) {
          this.internalPhase = "holding";
          this.holdStartedAtMs = t;
          this.qualified = false;
        } else if (!isRest) {
          this.internalPhase = "raising";
        }
        break;
      }

      case "raising": {
        if (isUp) {
          this.internalPhase = "holding";
          this.holdStartedAtMs = t;
          this.qualified = false;
        } else if (isRest) {
          this.internalPhase = "ready";
        }
        break;
      }

      case "holding": {
        if (exitHoldBand) {
          this.internalPhase = "lowering";
          this.holdStartedAtMs = null;
          this.qualified = false;
          this.restSinceMs = null;
          if (isRest) {
            this.restSinceMs = t;
          }
        } else {
          if (this.holdStartedAtMs === null) {
            this.holdStartedAtMs = t;
          }
          const holdElapsed = Math.max(0, t - this.holdStartedAtMs);
          progress = clamp(holdElapsed / HOLD_DURATION_MS, 0, 1);
          if (progress >= 1) {
            this.qualified = true;
            progress = 1;
            this.internalPhase = "lowering";
            this.holdStartedAtMs = null;
            this.restSinceMs = null;
          }
        }
        break;
      }

      case "lowering": {
        if (this.qualified) {
          progress = 1;
          if (isRest) {
            if (this.restSinceMs === null) {
              this.restSinceMs = t;
            }
            if (t - this.restSinceMs >= REP_REST_HOLD_MS) {
              this.reps += 1;
              repCompleted = true;
              this.qualified = false;
              this.restSinceMs = null;
              this.internalPhase = "ready";
              progress = 0;
            }
          } else {
            this.restSinceMs = null;
          }
        } else {
          if (isUp) {
            this.internalPhase = "holding";
            this.holdStartedAtMs = t;
            this.restSinceMs = null;
          } else if (isRest) {
            if (this.restSinceMs === null) {
              this.restSinceMs = t;
            }
            if (t - this.restSinceMs >= REP_REST_HOLD_MS) {
              this.restSinceMs = null;
              this.internalPhase = "ready";
            }
          } else {
            this.restSinceMs = null;
          }
        }
        break;
      }
    }

    const holdElapsedMs =
      this.internalPhase === "holding" && this.holdStartedAtMs !== null
        ? Math.max(0, t - this.holdStartedAtMs)
        : 0;

    return {
      reps: this.reps,
      repCompleted,
      phase: this.internalPhase,
      guidance: this.getGuidance(),
      progress,
      gateOk: true,
      metrics: {
        scale,
        upLineY,
        shoulderMidY: shoulderMid.y,
        wristMidY,
        holdElapsedMs,
        qualified: this.qualified ? 1 : 0,
      },
    };
  }

  private onGateFailure(): void {
    this.restSinceMs = null;
    this.holdStartedAtMs = null;
    if (this.internalPhase === "holding") {
      this.internalPhase = "raising";
    }
  }

  private getGuidance(): GuidanceCode {
    switch (this.internalPhase) {
      case "awaiting-rest":
        return "start-rest";
      case "ready":
      case "raising":
        return "raise-arms";
      case "holding":
        return "hold";
      case "lowering":
        return this.qualified ? "lower-arms" : "raise-arms";
    }
  }
}
