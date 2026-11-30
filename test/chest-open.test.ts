import assert from "node:assert/strict";
import test from "node:test";
import { ChestOpenTracker } from "../src/studio/web/exercises/chest-open.js";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import {
  formatSessionGuidance,
  resolveExerciseVisualTone,
} from "../src/studio/web/hud.js";
import { makePoseFrame, type LandmarkOverrides } from "./support/pose.js";

function chestFrame(
  timestampMs: number,
  options: {
    leftWrist?: { x: number; y: number; visibility?: number };
    rightWrist?: { x: number; y: number; visibility?: number };
    leftElbow?: { x: number; y: number; visibility?: number };
    rightElbow?: { x: number; y: number; visibility?: number };
    swapShoulders?: boolean;
  } = {},
) {
  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: options.swapShoulders ? 0.6 : 0.4, y: 0.25 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: options.swapShoulders ? 0.4 : 0.6, y: 0.25 },
    [POSE_INDEX.LEFT_ELBOW]: options.leftElbow ?? { x: 0.36, y: 0.34 },
    [POSE_INDEX.RIGHT_ELBOW]: options.rightElbow ?? { x: 0.64, y: 0.34 },
    [POSE_INDEX.LEFT_WRIST]: options.leftWrist ?? { x: 0.42, y: 0.26 },
    [POSE_INDEX.RIGHT_WRIST]: options.rightWrist ?? { x: 0.58, y: 0.26 },
  };
  return makePoseFrame(timestampMs, overrides);
}

function openPose(timestampMs: number, swapOrder = false) {
  const leftSide = swapOrder ? 1 : -1;
  return chestFrame(timestampMs, {
    swapShoulders: swapOrder,
    leftElbow: { x: 0.5 + leftSide * 0.17, y: 0.32 },
    rightElbow: { x: 0.5 - leftSide * 0.17, y: 0.32 },
    leftWrist: { x: 0.5 + leftSide * 0.22, y: 0.2 },
    rightWrist: { x: 0.5 - leftSide * 0.22, y: 0.2 },
  });
}

function closedPose(timestampMs: number, swapOrder = false) {
  const leftSide = swapOrder ? 1 : -1;
  return chestFrame(timestampMs, {
    swapShoulders: swapOrder,
    leftElbow: { x: 0.5 + leftSide * 0.14, y: 0.34 },
    rightElbow: { x: 0.5 - leftSide * 0.14, y: 0.34 },
    leftWrist: { x: 0.5 + leftSide * 0.08, y: 0.26 },
    rightWrist: { x: 0.5 - leftSide * 0.08, y: 0.26 },
  });
}

function passInitialClose(tracker: ChestOpenTracker, startMs = 0, swapOrder = false): number {
  const first = tracker.update(closedPose(startMs, swapOrder));
  assert.equal(first.phase, "awaiting-close");
  assert.equal(first.gateOk, true);
  assert.equal(first.guidance, "chest-start");
  assert.equal(
    resolveExerciseVisualTone("chest-open", first.phase, first.gateOk, first.metrics),
    "calibrating",
  );

  const ready = tracker.update(closedPose(startMs + 250, swapOrder));
  assert.equal(ready.phase, "ready");
  assert.equal(ready.gateOk, true);
  assert.equal(ready.guidance, "chest-open");
  return startMs + 250;
}

test("ChestOpenTracker counts 3 full W-chest-open reps with hysteresis", () => {
  const tracker = new ChestOpenTracker();
  let t = passInitialClose(tracker, 0);

  for (let rep = 1; rep <= 3; rep += 1) {
    const opening = tracker.update(
      chestFrame((t += 80), {
        leftElbow: { x: 0.35, y: 0.33 },
        rightElbow: { x: 0.65, y: 0.33 },
        leftWrist: { x: 0.36, y: 0.22 },
        rightWrist: { x: 0.64, y: 0.22 },
      }),
    );
    assert.equal(opening.phase, "opening");

    const openEnter = tracker.update(openPose((t += 80)));
    assert.equal(openEnter.phase, "open");
    assert.equal(openEnter.guidance, "chest-hold");
    assert.equal(openEnter.metrics["qualified"], 0);
    assert.equal(
      resolveExerciseVisualTone(
        "chest-open",
        openEnter.phase,
        openEnter.gateOk,
        openEnter.metrics,
      ),
      "success",
    );

    const openHold = tracker.update(openPose((t += 220)));
    assert.equal(openHold.phase, "open");
    assert.equal(openHold.guidance, "chest-close");
    assert.equal(openHold.metrics["qualified"], 1);
    assert.equal(
      resolveExerciseVisualTone(
        "chest-open",
        openHold.phase,
        openHold.gateOk,
        openHold.metrics,
      ),
      "return",
    );

    // Inside hysteresis band (wristSpanRatio=1.60 >= 1.55, elbowSpanRatio=1.50 >= 1.35): stay in open.
    const hysteresis = tracker.update(
      chestFrame((t += 80), {
        leftElbow: { x: 0.35, y: 0.32 },
        rightElbow: { x: 0.65, y: 0.32 },
        leftWrist: { x: 0.34, y: 0.2 },
        rightWrist: { x: 0.66, y: 0.2 },
      }),
    );
    assert.equal(hysteresis.phase, "open");

    const closing = tracker.update(closedPose((t += 80)));
    assert.equal(closing.phase, "closing");
    assert.equal(closing.reps, rep - 1);

    const done = tracker.update(closedPose((t += 80)));
    assert.equal(done.phase, "ready");
    assert.equal(done.reps, rep);
    assert.equal(done.repCompleted, true);
  }
});

test("ChestOpenTracker ignores too-brief open hold and blocks single-arm or elbows-glued cheats", () => {
  const tracker = new ChestOpenTracker();
  let t = passInitialClose(tracker, 0);

  // Too-brief open (100ms < 220ms).
  tracker.update(openPose((t += 80)));
  const aborted = tracker.update(closedPose((t += 100)));
  assert.equal(aborted.phase, "ready");
  assert.equal(aborted.reps, 0);

  // Single-arm cheat: only right arm opens wide, left stays near center.
  const singleArm = tracker.update(
    chestFrame((t += 100), {
      leftElbow: { x: 0.42, y: 0.34 },
      rightElbow: { x: 0.68, y: 0.32 },
      leftWrist: { x: 0.46, y: 0.26 },
      rightWrist: { x: 0.78, y: 0.2 },
    }),
  );
  assert.notEqual(singleArm.phase, "open");
  assert.equal(singleArm.reps, 0);

  // Elbows-glued-to-ribs cheat: wrists flare wide, elbows stay tucked inside 0.70*scale.
  const gluedElbows = tracker.update(
    chestFrame((t += 100), {
      leftElbow: { x: 0.42, y: 0.35 },
      rightElbow: { x: 0.58, y: 0.35 },
      leftWrist: { x: 0.28, y: 0.2 },
      rightWrist: { x: 0.72, y: 0.2 },
    }),
  );
  assert.notEqual(gluedElbows.phase, "open");
  assert.equal(gluedElbows.reps, 0);
});

test("ChestOpenTracker warns chest-lift-arms when hands drop below chest band and handles frame gap", () => {
  const tracker = new ChestOpenTracker();
  let t = passInitialClose(tracker, 0);

  // Enter open hold (not yet qualified), then drop wrists below chest band.
  tracker.update(openPose((t += 80)));
  const dropped = tracker.update(
    chestFrame((t += 100), {
      leftWrist: { x: 0.38, y: 0.48 },
      rightWrist: { x: 0.62, y: 0.48 },
    }),
  );
  assert.equal(dropped.phase, "framing");
  assert.equal(dropped.gateOk, false);
  assert.equal(dropped.guidance, "chest-lift-arms");
  assert.equal(
    resolveExerciseVisualTone("chest-open", dropped.phase, dropped.gateOk, dropped.metrics),
    "warning",
  );
  assert.match(
    formatSessionGuidance(dropped.guidance, undefined, dropped.reps, {
      exerciseId: "chest-open",
      phase: dropped.phase,
      gateOk: dropped.gateOk,
      progress: dropped.progress,
      metrics: dropped.metrics,
    }),
    /抬至胸肩高度/,
  );

  // Recover into closed then open, then trigger > MAX_FRAME_GAP_MS.
  tracker.update(closedPose((t += 100)));
  tracker.update(openPose((t += 100)));
  const afterGap = tracker.update(openPose((t += 600)));
  assert.equal(afterGap.phase, "open");
  assert.equal(afterGap.metrics["qualified"], 0);
});

test("ChestOpenTracker is invariant to raw vs mirrored shoulder x-ordering", () => {
  const tracker = new ChestOpenTracker();
  let t = passInitialClose(tracker, 0, true);

  tracker.update(openPose((t += 80), true));
  const held = tracker.update(openPose((t += 220), true));
  assert.equal(held.phase, "open");
  assert.equal(held.metrics["qualified"], 1);

  tracker.update(closedPose((t += 80), true));
  const done = tracker.update(closedPose((t += 80), true));
  assert.equal(done.reps, 1);
  assert.equal(done.repCompleted, true);
});
