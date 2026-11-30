import assert from "node:assert/strict";
import test from "node:test";
import { OverheadReachTracker } from "../src/studio/web/exercises/overhead-reach.js";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import { SquatTracker } from "../src/studio/web/exercises/squat.js";
import { ExerciseSession } from "../src/studio/web/session.js";
import { makePoseFrame } from "./support/pose.js";

function performOneReachRep(session: ExerciseSession, startMs: number): number {
  let t = startMs;
  if (t === 0) {
    session.update(makePoseFrame(t));
    session.update(makePoseFrame((t += 250)));
  }
  session.update(
    makePoseFrame((t += 100), {
      [POSE_INDEX.LEFT_WRIST]: { x: 0.42, y: 0.14 },
      [POSE_INDEX.RIGHT_WRIST]: { x: 0.58, y: 0.14 },
    }),
  );
  for (let step = 0; step < 3; step += 1) {
    session.update(
      makePoseFrame((t += 300), {
        [POSE_INDEX.LEFT_WRIST]: { x: 0.42, y: 0.14 },
        [POSE_INDEX.RIGHT_WRIST]: { x: 0.58, y: 0.14 },
      }),
    );
  }
  session.update(makePoseFrame((t += 100)));
  session.update(makePoseFrame((t += 100)));
  return t;
}

test("ExerciseSession completes at targetReps and becomes final", () => {
  const session = new ExerciseSession(new OverheadReachTracker(), {
    targetReps: 2,
    startedAtMs: 0,
  });

  let t = performOneReachRep(session, 0);
  assert.equal(session.getSnapshot().status, "active");
  assert.equal(session.getSnapshot().reps, 1);

  t = performOneReachRep(session, t);
  const completed = session.getSnapshot();
  assert.equal(completed.status, "completed");
  assert.equal(completed.reps, 2);
  assert.equal(completed.elapsedMs, t);

  // Subsequent updates, ticks, or aborts do not alter final state.
  const afterUpdate = session.update(makePoseFrame(t + 5000));
  assert.equal(afterUpdate.status, "completed");
  assert.equal(afterUpdate.reps, 2);
  assert.equal(afterUpdate.elapsedMs, t);

  const afterAbort = session.abort(t + 6000);
  assert.equal(afterAbort.status, "completed");
});

test("ExerciseSession triggers inactivity timeout via tick", () => {
  const session = new ExerciseSession(new OverheadReachTracker(), {
    targetReps: 5,
    inactivityMs: 5000,
    maxDurationMs: 20000,
    startedAtMs: 1000,
  });

  const active = session.tick(5999);
  assert.equal(active.status, "active");
  assert.equal(active.elapsedMs, 4999);

  const timedOut = session.tick(6000);
  assert.equal(timedOut.status, "timed-out");
  assert.equal(timedOut.elapsedMs, 5000);

  // Finality check after timeout.
  const after = session.update(makePoseFrame(7000));
  assert.equal(after.status, "timed-out");
  assert.equal(after.elapsedMs, 5000);
});

test("ExerciseSession triggers maxDurationMs timeout even with recent progress", () => {
  const session = new ExerciseSession(new OverheadReachTracker(), {
    targetReps: 10,
    inactivityMs: 120_000,
    maxDurationMs: 10_000,
    startedAtMs: 0,
  });

  const t = performOneReachRep(session, 0);
  assert.equal(session.getSnapshot().status, "active");
  assert.ok(t < 10_000);

  const timedOut = session.tick(10_000);
  assert.equal(timedOut.status, "timed-out");
  assert.equal(timedOut.elapsedMs, 10_000);
});

test("ExerciseSession abort is final", () => {
  const session = new ExerciseSession(new OverheadReachTracker(), {
    targetReps: 5,
    startedAtMs: 100,
  });

  const aborted = session.abort(450);
  assert.equal(aborted.status, "aborted");
  assert.equal(aborted.elapsedMs, 350);

  const afterTick = session.tick(999_999);
  assert.equal(afterTick.status, "aborted");
  assert.equal(afterTick.elapsedMs, 350);
});

test("ExerciseSession.switchExercise resets reps/targetReps, keeps session active, and completes new exercise", () => {
  const session = new ExerciseSession(new OverheadReachTracker(), {
    targetReps: 8,
    startedAtMs: 0,
  });

  let t = performOneReachRep(session, 0);
  assert.equal(session.getSnapshot().status, "active");
  assert.equal(session.getSnapshot().reps, 1);

  const switched = session.switchExercise(new SquatTracker(), {
    targetReps: 2,
    nowMs: (t += 100),
  });
  assert.equal(switched.status, "active");
  assert.equal(switched.reps, 0);
  assert.equal(switched.targetReps, 2);
  assert.equal(switched.elapsedMs, t);

  // Calibrate squat (500ms) and perform 2 reps to complete session.
  session.update(makePoseFrame((t += 100)));
  session.update(makePoseFrame((t += 250)));
  const calibrated = session.update(makePoseFrame((t += 250)));
  assert.equal(calibrated.phase, "standing");

  for (let rep = 1; rep <= 2; rep += 1) {
    session.update(
      makePoseFrame((t += 100), {
        [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.56 },
        [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.56 },
      }),
    );
    session.update(
      makePoseFrame((t += 120), {
        [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.56 },
        [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.56 },
      }),
    );
    session.update(
      makePoseFrame((t += 100), {
        [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.62 },
        [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.62 },
      }),
    );
    session.update(
      makePoseFrame((t += 100), {
        [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.56 },
        [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.56 },
      }),
    );
    session.update(
      makePoseFrame((t += 100), {
        [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.51 },
        [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.51 },
      }),
    );
    const done = session.update(
      makePoseFrame((t += 80), {
        [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.51 },
        [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.51 },
      }),
    );
    assert.equal(done.reps, rep);
  }

  assert.equal(session.getSnapshot().status, "completed");
  assert.equal(session.getSnapshot().targetReps, 2);
});

test("ExerciseSession.switchExercise resets inactivity timer while keeping maxDurationMs anchored to startedAtMs", () => {
  const session = new ExerciseSession(new OverheadReachTracker(), {
    targetReps: 5,
    inactivityMs: 5_000,
    maxDurationMs: 10_000,
    startedAtMs: 0,
  });

  // At t=4000, switch exercise: inactivity resets from 4000 (expires at 9000).
  session.switchExercise(new SquatTracker(), {
    targetReps: 3,
    nowMs: 4_000,
  });
  assert.equal(session.tick(8_999).status, "active");
  assert.equal(session.tick(9_000).status, "timed-out");

  // Also check maxDurationMs remains anchored to startedAtMs when progress/switches keep inactivity alive.
  const session2 = new ExerciseSession(new OverheadReachTracker(), {
    targetReps: 5,
    inactivityMs: 5_000,
    maxDurationMs: 10_000,
    startedAtMs: 0,
  });
  session2.switchExercise(new SquatTracker(), { targetReps: 3, nowMs: 4_000 });
  session2.switchExercise(new OverheadReachTracker(), { targetReps: 3, nowMs: 8_000 });
  assert.equal(session2.tick(9_999).status, "active");
  assert.equal(session2.tick(10_000).status, "timed-out");
});

test("ExerciseSession.switchExercise is a no-op after completed or aborted", () => {
  const completedSession = new ExerciseSession(new OverheadReachTracker(), {
    targetReps: 1,
    startedAtMs: 0,
  });
  const t = performOneReachRep(completedSession, 0);
  assert.equal(completedSession.getSnapshot().status, "completed");

  const afterCompleted = completedSession.switchExercise(new SquatTracker(), {
    targetReps: 10,
    nowMs: t + 1_000,
  });
  assert.equal(afterCompleted.status, "completed");
  assert.equal(afterCompleted.reps, 1);
  assert.equal(afterCompleted.targetReps, 1);

  const abortedSession = new ExerciseSession(new OverheadReachTracker(), {
    targetReps: 5,
    startedAtMs: 100,
  });
  abortedSession.abort(450);
  assert.equal(abortedSession.getSnapshot().status, "aborted");

  const afterAborted = abortedSession.switchExercise(new SquatTracker(), {
    targetReps: 10,
    nowMs: 1_000,
  });
  assert.equal(afterAborted.status, "aborted");
  assert.equal(afterAborted.targetReps, 5);
  assert.equal(afterAborted.elapsedMs, 350);
});
