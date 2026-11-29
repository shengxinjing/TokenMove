import assert from "node:assert/strict";
import test from "node:test";
import { OverheadReachTracker } from "../src/studio/web/exercises/overhead-reach.js";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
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
