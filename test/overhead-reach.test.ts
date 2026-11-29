import assert from "node:assert/strict";
import test from "node:test";
import { OverheadReachTracker } from "../src/studio/web/exercises/overhead-reach.js";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import { makePoseFrame } from "./support/pose.js";

function restFrame(timestampMs: number) {
  // Shoulders at y=0.25, ears at y=0.16, wrists at y=0.45 (>= 0.25 + 0.05*0.2 = 0.26).
  return makePoseFrame(timestampMs, {
    [POSE_INDEX.LEFT_WRIST]: { x: 0.36, y: 0.45 },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.64, y: 0.45 },
  });
}

function upFrame(timestampMs: number, wristY = 0.14) {
  return makePoseFrame(timestampMs, {
    [POSE_INDEX.LEFT_WRIST]: { x: 0.42, y: wristY },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.58, y: wristY },
  });
}

function establishReady(tracker: OverheadReachTracker, startMs = 0): number {
  const first = tracker.update(restFrame(startMs));
  assert.equal(first.phase, "awaiting-rest");
  assert.equal(first.guidance, "start-rest");

  const ready = tracker.update(restFrame(startMs + 250));
  assert.equal(ready.phase, "ready");
  assert.equal(ready.guidance, "raise-arms");
  return startMs + 250;
}

function advanceUpHold(
  tracker: OverheadReachTracker,
  startMs: number,
  durationMs: number,
  wristY = 0.14,
  stepMs = 300,
) {
  let t = startMs;
  let last = tracker.update(upFrame(t, wristY));
  const endMs = startMs + durationMs;
  while (t < endMs) {
    t = Math.min(endMs, t + stepMs);
    last = tracker.update(upFrame(t, wristY));
  }
  return { timeMs: t, out: last };
}

test("OverheadReachTracker ignores holds shorter than 900ms", () => {
  const tracker = new OverheadReachTracker();
  let t = establishReady(tracker, 0);

  let out = tracker.update(upFrame((t += 100)));
  assert.equal(out.phase, "holding");
  assert.equal(out.guidance, "hold");

  ({ timeMs: t, out } = advanceUpHold(tracker, t, 850));
  assert.equal(out.phase, "holding");
  assert.ok(out.progress < 1);

  // Drop arms early before 900ms completes.
  out = tracker.update(restFrame(t + 40));
  assert.equal(out.phase, "lowering");
  assert.equal(out.guidance, "raise-arms");
  assert.equal(out.reps, 0);

  out = tracker.update(restFrame(t + 150));
  assert.equal(out.phase, "ready");
  assert.equal(out.reps, 0);
  assert.equal(out.repCompleted, false);
});

test("OverheadReachTracker counts one rep after >=900ms hold and >=100ms rest", () => {
  const tracker = new OverheadReachTracker();
  let t = establishReady(tracker, 1000);

  let out = tracker.update(upFrame((t += 100)));
  assert.equal(out.phase, "holding");

  ({ timeMs: t, out } = advanceUpHold(tracker, t, 900));
  assert.equal(out.phase, "lowering");
  assert.equal(out.guidance, "lower-arms");
  assert.equal(out.reps, 0);

  // Stay up while qualified: must not double-trigger or re-enter holding.
  out = tracker.update(upFrame((t += 200)));
  assert.equal(out.phase, "lowering");
  assert.equal(out.reps, 0);

  out = tracker.update(restFrame((t += 100)));
  assert.equal(out.reps, 0);

  out = tracker.update(restFrame((t += 100)));
  assert.equal(out.reps, 1);
  assert.equal(out.repCompleted, true);
  assert.equal(out.phase, "ready");
});

test("OverheadReachTracker keeps hold when wrist dips inside hysteresis band", () => {
  const tracker = new OverheadReachTracker();
  let t = establishReady(tracker, 0);

  // Scale is 0.2, upLineY is 0.16.
  // isUp <= 0.164, exitHoldBand > 0.16 + 0.18*0.2 = 0.196.
  tracker.update(upFrame((t += 100), 0.14));

  // Dip slightly below isUp (0.18 > 0.164) but still inside hold band (0.18 <= 0.196).
  tracker.update(upFrame((t += 250), 0.18));
  const midHold = tracker.update(upFrame((t += 250), 0.18));
  assert.equal(midHold.phase, "holding");
  assert.ok(midHold.progress > 0.5);

  tracker.update(upFrame((t += 200), 0.18));
  const doneHold = tracker.update(upFrame((t += 200), 0.18));
  assert.equal(doneHold.phase, "lowering");
  assert.equal(doneHold.guidance, "lower-arms");

  tracker.update(restFrame((t += 100)));
  const counted = tracker.update(restFrame((t += 100)));
  assert.equal(counted.reps, 1);
});

test("OverheadReachTracker breaks the hold when one wrist leaves the band", () => {
  const tracker = new OverheadReachTracker();
  let t = establishReady(tracker, 0);

  tracker.update(upFrame((t += 100)));
  const { timeMs, out: midway } = advanceUpHold(tracker, t, 500);
  t = timeMs;
  assert.equal(midway.phase, "holding");
  assert.ok(midway.progress > 0.5);

  // Left wrist drops below the exit line (0.196) while the right wrist stays up.
  const broken = tracker.update(
    makePoseFrame((t += 100), {
      [POSE_INDEX.LEFT_WRIST]: { x: 0.42, y: 0.3 },
      [POSE_INDEX.RIGHT_WRIST]: { x: 0.58, y: 0.14 },
    }),
  );
  assert.equal(broken.phase, "lowering");
  assert.equal(broken.guidance, "raise-arms");
  assert.equal(broken.metrics["qualified"], 0);

  tracker.update(restFrame((t += 100)));
  const noRep = tracker.update(restFrame((t += 100)));
  assert.equal(noRep.reps, 0);
  assert.equal(noRep.phase, "ready");
});

test("OverheadReachTracker freezes and resets hold on missing/out-of-frame wrists", () => {
  const tracker = new OverheadReachTracker();
  let t = establishReady(tracker, 0);

  tracker.update(upFrame((t += 100)));
  const { timeMs, out: halfway } = advanceUpHold(tracker, t, 600);
  t = timeMs;
  assert.equal(halfway.phase, "holding");
  assert.ok(halfway.progress > 0.6);

  // Wrists drop out of frame / low visibility.
  const gated = tracker.update(
    makePoseFrame((t += 100), {
      [POSE_INDEX.LEFT_WRIST]: { x: 0.4, y: -0.08, visibility: 0.2 },
      [POSE_INDEX.RIGHT_WRIST]: { x: 0.6, y: 0.14, visibility: 0.9 },
    }),
  );
  assert.equal(gated.phase, "framing");
  assert.equal(gated.gateOk, false);
  assert.equal(gated.guidance, "frame-wrists");
  assert.equal(gated.progress, 0);

  // Returning up after gate failure must restart 900ms hold from 0, not resume at 600ms.
  const resumed = tracker.update(upFrame((t += 100)));
  assert.equal(resumed.phase, "holding");
  assert.equal(resumed.progress, 0);

  const after400 = advanceUpHold(tracker, t, 400);
  t = after400.timeMs;
  assert.equal(after400.out.phase, "holding");
  assert.ok(after400.out.progress < 0.6);

  const after900 = advanceUpHold(tracker, t, 500);
  assert.equal(after900.out.phase, "lowering");
});

test("OverheadReachTracker counts three full reps and does not add reps while resting", () => {
  const tracker = new OverheadReachTracker();
  let t = establishReady(tracker, 0);

  // Staying at rest adds zero reps.
  for (let i = 0; i < 5; i += 1) {
    const idleOut = tracker.update(restFrame((t += 300)));
    assert.equal(idleOut.reps, 0);
    assert.equal(idleOut.repCompleted, false);
  }

  for (let rep = 1; rep <= 3; rep += 1) {
    const held = advanceUpHold(tracker, (t += 100), 900);
    t = held.timeMs;
    tracker.update(restFrame((t += 100)));
    const done = tracker.update(restFrame((t += 100)));
    assert.equal(done.reps, rep);
    assert.equal(done.repCompleted, true);
  }

  const extraRest = tracker.update(restFrame((t += 300)));
  assert.equal(extraRest.reps, 3);
  assert.equal(extraRest.repCompleted, false);
});

test("OverheadReachTracker keeps upLineY reachable at 16:9 when ears and head are occluded", () => {
  const tracker = new OverheadReachTracker();
  const makeWideFrame = (timestampMs: number, wristY: number) =>
    makePoseFrame(
      timestampMs,
      {
        [POSE_INDEX.LEFT_EAR]: { visibility: 0.1 },
        [POSE_INDEX.RIGHT_EAR]: { visibility: 0.1 },
        [POSE_INDEX.LEFT_EYE]: { visibility: 0.1 },
        [POSE_INDEX.RIGHT_EYE]: { visibility: 0.1 },
        [POSE_INDEX.NOSE]: { visibility: 0.1 },
        [POSE_INDEX.LEFT_SHOULDER]: { x: 0.35, y: 0.32 },
        [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.65, y: 0.32 },
        [POSE_INDEX.LEFT_WRIST]: { x: 0.4, y: wristY },
        [POSE_INDEX.RIGHT_WRIST]: { x: 0.6, y: wristY },
      },
      { aspectRatio: 16 / 9 },
    );

  tracker.update(makeWideFrame(0, 0.55));
  const ready = tracker.update(makeWideFrame(250, 0.55));
  assert.equal(ready.phase, "ready");
  // scale = 0.3 * 16/9 = 0.533; fallback upLineY = max(0.12, 0.32 - 0.5*0.533) = 0.12.
  assert.ok(ready.metrics["upLineY"] !== undefined);
  assert.ok(ready.metrics["upLineY"] >= 0.12);

  let t = 350;
  let out = tracker.update(makeWideFrame(t, 0.11));
  assert.equal(out.phase, "holding");
  for (let i = 0; i < 3; i += 1) {
    t += 300;
    out = tracker.update(makeWideFrame(t, 0.11));
  }
  assert.equal(out.phase, "lowering");
  assert.equal(out.guidance, "lower-arms");

  tracker.update(makeWideFrame((t += 100), 0.55));
  const done = tracker.update(makeWideFrame((t += 100), 0.55));
  assert.equal(done.reps, 1);
});

test("OverheadReachTracker resets hold timer on frame gap exceeding MAX_FRAME_GAP_MS", () => {
  const tracker = new OverheadReachTracker();
  let t = establishReady(tracker, 0);

  tracker.update(upFrame((t += 100)));
  const midway = tracker.update(upFrame((t += 300)));
  assert.equal(midway.phase, "holding");
  assert.ok(midway.progress > 0.3);

  // Stalled feed (> 450ms gap) must reset holding back to 0 instead of completing hold.
  const afterGap = tracker.update(upFrame((t += 700)));
  assert.equal(afterGap.phase, "holding");
  assert.equal(afterGap.progress, 0);
  assert.equal(afterGap.reps, 0);
});

test("OverheadReachTracker gates out high-framed shoulders with occluded head and scores 0 reps for stationary wrists", () => {
  const tracker = new OverheadReachTracker();
  const makeHighShoulderFrame = (timestampMs: number, wristY: number) =>
    makePoseFrame(timestampMs, {
      [POSE_INDEX.LEFT_EAR]: { visibility: 0.1 },
      [POSE_INDEX.RIGHT_EAR]: { visibility: 0.1 },
      [POSE_INDEX.LEFT_EYE]: { visibility: 0.1 },
      [POSE_INDEX.RIGHT_EYE]: { visibility: 0.1 },
      [POSE_INDEX.NOSE]: { visibility: 0.1 },
      [POSE_INDEX.LEFT_SHOULDER]: { x: 0.4, y: 0.1 },
      [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.6, y: 0.1 },
      [POSE_INDEX.LEFT_ELBOW]: { x: 0.36, y: 0.2 },
      [POSE_INDEX.RIGHT_ELBOW]: { x: 0.64, y: 0.2 },
      [POSE_INDEX.LEFT_WRIST]: { x: 0.36, y: wristY },
      [POSE_INDEX.RIGHT_WRIST]: { x: 0.64, y: wristY },
    });

  // Stationary wrists below shoulders (y=0.115) must never complete a rep.
  for (let t = 0; t <= 1600; t += 250) {
    const out = tracker.update(makeHighShoulderFrame(t, 0.115));
    assert.equal(out.gateOk, false);
    assert.equal(out.phase, "framing");
    assert.equal(out.guidance, "frame-shoulders");
    assert.equal(out.reps, 0);
    assert.equal(out.repCompleted, false);
  }
});

test("OverheadReachTracker enforces disjoint up/rest bands when head landmarks drop near shoulders", () => {
  const tracker = new OverheadReachTracker();
  // Shoulders at y=0.25, scale=0.2 => restLineY=0.26, min separation requires upLineY < 0.22.
  // Ears at y=0.24 violates strict band separation and must fail framing gate.
  const out = tracker.update(
    makePoseFrame(0, {
      [POSE_INDEX.LEFT_EAR]: { x: 0.46, y: 0.24 },
      [POSE_INDEX.RIGHT_EAR]: { x: 0.54, y: 0.24 },
      [POSE_INDEX.LEFT_WRIST]: { x: 0.36, y: 0.255 },
      [POSE_INDEX.RIGHT_WRIST]: { x: 0.64, y: 0.255 },
    }),
  );
  assert.equal(out.gateOk, false);
  assert.equal(out.phase, "framing");
  assert.equal(out.guidance, "frame-shoulders");
  assert.equal(out.reps, 0);
});
