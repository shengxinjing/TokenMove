import type { ExerciseTracker, PoseFrame, TrackerOutput } from "./exercises/types.js";

export type SessionStatus = "active" | "completed" | "timed-out" | "aborted";

export interface ExerciseSessionOptions {
  targetReps: number;
  inactivityMs?: number;
  maxDurationMs?: number;
  startedAtMs: number;
}

export interface SessionSnapshot extends TrackerOutput {
  status: SessionStatus;
  targetReps: number;
  elapsedMs: number;
}

const DEFAULT_INACTIVITY_MS = 120_000;
const DEFAULT_MAX_DURATION_MS = 300_000;

export class ExerciseSession {
  private tracker: ExerciseTracker;
  private targetReps: number;
  private readonly inactivityMs: number;
  private readonly maxDurationMs: number;
  private readonly startedAtMs: number;

  private status: SessionStatus = "active";
  private lastProgressAtMs: number;
  private snapshot: SessionSnapshot;

  constructor(tracker: ExerciseTracker, options: ExerciseSessionOptions) {
    this.tracker = tracker;
    this.targetReps = options.targetReps;
    this.inactivityMs = options.inactivityMs ?? DEFAULT_INACTIVITY_MS;
    this.maxDurationMs = options.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;
    this.startedAtMs = options.startedAtMs;
    this.lastProgressAtMs = options.startedAtMs;

    this.snapshot = {
      reps: 0,
      repCompleted: false,
      phase: "ready",
      guidance: null,
      progress: 0,
      gateOk: false,
      metrics: {},
      status: "active",
      targetReps: this.targetReps,
      elapsedMs: 0,
    };
  }

  update(frame: PoseFrame): SessionSnapshot {
    if (this.status !== "active") {
      return {
        ...this.snapshot,
        repCompleted: false,
      };
    }

    const nowMs = Math.max(this.startedAtMs, frame.timestampMs);
    const elapsedMs = nowMs - this.startedAtMs;

    if (this.isTimedOutAt(nowMs)) {
      this.status = "timed-out";
      this.snapshot = {
        ...this.snapshot,
        repCompleted: false,
        status: "timed-out",
        elapsedMs,
      };
      return this.snapshot;
    }

    const output = this.tracker.update(frame);
    if (output.repCompleted) {
      this.lastProgressAtMs = nowMs;
    }

    if (output.reps >= this.targetReps) {
      this.status = "completed";
    }

    this.snapshot = {
      ...output,
      status: this.status,
      targetReps: this.targetReps,
      elapsedMs,
    };
    return this.snapshot;
  }

  tick(nowMs: number): SessionSnapshot {
    if (this.status !== "active") {
      return {
        ...this.snapshot,
        repCompleted: false,
      };
    }

    const safeNowMs = Math.max(this.startedAtMs, nowMs);
    const elapsedMs = safeNowMs - this.startedAtMs;

    if (this.isTimedOutAt(safeNowMs)) {
      this.status = "timed-out";
    }

    this.snapshot = {
      ...this.snapshot,
      repCompleted: false,
      status: this.status,
      elapsedMs,
    };
    return this.snapshot;
  }

  abort(nowMs?: number): SessionSnapshot {
    if (this.status !== "active") {
      return {
        ...this.snapshot,
        repCompleted: false,
      };
    }

    const elapsedMs =
      nowMs !== undefined ? Math.max(0, nowMs - this.startedAtMs) : this.snapshot.elapsedMs;

    this.status = "aborted";
    this.snapshot = {
      ...this.snapshot,
      repCompleted: false,
      status: "aborted",
      elapsedMs,
    };
    return this.snapshot;
  }

  switchExercise(
    tracker: ExerciseTracker,
    options: { targetReps: number; nowMs: number },
  ): SessionSnapshot {
    if (this.status !== "active") {
      return {
        ...this.snapshot,
        repCompleted: false,
      };
    }

    const safeNowMs = Math.max(this.startedAtMs, options.nowMs);
    this.tracker = tracker;
    this.targetReps = options.targetReps;
    this.lastProgressAtMs = safeNowMs;

    this.snapshot = {
      reps: 0,
      repCompleted: false,
      phase: "ready",
      guidance: null,
      progress: 0,
      gateOk: false,
      metrics: {},
      status: "active",
      targetReps: this.targetReps,
      elapsedMs: safeNowMs - this.startedAtMs,
    };
    return this.snapshot;
  }

  getSnapshot(): SessionSnapshot {
    return this.snapshot;
  }

  private isTimedOutAt(nowMs: number): boolean {
    return (
      nowMs - this.lastProgressAtMs >= this.inactivityMs ||
      nowMs - this.startedAtMs >= this.maxDurationMs
    );
  }
}
