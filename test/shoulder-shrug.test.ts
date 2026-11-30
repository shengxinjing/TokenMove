import assert from "node:assert/strict";
import test from "node:test";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import { ShoulderShrugTracker } from "../src/studio/web/exercises/shoulder-shrug.js";
import {
  formatSessionGuidance,
  resolveExerciseVisualTone,
} from "../src/studio/web/hud.js";
import {
  makePoseFrame,
  type LandmarkOverrides,
} from "./support/pose.js";

function shrugFrame(
  timestampMs: number,
  shoulderY: number,
  options: {
    wristY?: number;
    noseY?: number;
    headVisibility?: number;
  } = {},
) {
  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.4, y: shoulderY },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.6, y: shoulderY },
  };

  if (options.wristY !== undefined) {
    overrides[POSE_INDEX.LEFT_WRIST] = { x: 0.36, y: options.wristY };
    overrides[POSE_INDEX.RIGHT_WRIST] = { x: 0.64, y: options.wristY };
  }

  if (options.noseY !== undefined) {
    overrides[POSE_INDEX.NOSE] = { x: 0.5, y: options.noseY };
  }

  if (options.headVisibility !== undefined) {
    overrides[POSE_INDEX.LEFT_EYE] = { visibility: options.headVisibility };
    overrides[POSE_INDEX.RIGHT_EYE] = { visibility: options.headVisibility };
    overrides[POSE_INDEX.LEFT_EAR] = { visibility: options.headVisibility };
    overrides[POSE_INDEX.RIGHT_EAR] = { visibility: options.headVisibility };
  }

  return makePoseFrame(timestampMs, overrides);
}

function calibrate(tracker: ShoulderShrugTracker, startMs = 0): number {
  // Eyes at y=0.16, shoulders at y=0.25, shoulder width 0.2 => rest gap 0.09.
  const first = tracker.update(shrugFrame(startMs, 0.25));
  assert.equal(first.phase, "calibrating");
  assert.equal(first.gateOk, false);
  assert.equal(first.guidance, "shrug-ready");

  const ready = tracker.update(shrugFrame(startMs + 400, 0.25));
  assert.equal(ready.phase, "ready");
  assert.equal(ready.gateOk, true);
  assert.equal(ready.guidance, "shrug-up");
  return startMs + 400;
}

test("ShoulderShrugTracker counts one full shrug after a qualified top hold", () => {
  const tracker = new ShoulderShrugTracker();
  let t = calibrate(tracker, 0);

  // Shoulders rise 0.015 => shrink = 0.015 / 0.2 = 0.075 >= 0.07.
  let out = tracker.update(shrugFrame((t += 100), 0.235));
  assert.equal(out.phase, "up");
  assert.equal(out.guidance, "shrug-hold");
  assert.equal(out.metrics["qualified"], 0);

  out = tracker.update(shrugFrame((t += 150), 0.235));
  assert.equal(out.phase, "up");
  assert.equal(out.guidance, "shrug-down");
  assert.equal(out.metrics["qualified"], 1);

  out = tracker.update(shrugFrame((t += 100), 0.25));
  assert.equal(out.phase, "down");
  assert.equal(out.reps, 0);

  out = tracker.update(shrugFrame((t += 100), 0.25));
  assert.equal(out.phase, "ready");
  assert.equal(out.reps, 1);
  assert.equal(out.repCompleted, true);
});

test("ShoulderShrugTracker ignores a too-brief shrug", () => {
  const tracker = new ShoulderShrugTracker();
  let t = calibrate(tracker, 0);

  tracker.update(shrugFrame((t += 100), 0.235));

  // Return to rest after only 60ms at the top: never qualified.
  let out = tracker.update(shrugFrame((t += 60), 0.25));
  assert.equal(out.phase, "ready");
  assert.equal(out.reps, 0);

  out = tracker.update(shrugFrame((t += 100), 0.25));
  assert.equal(out.reps, 0);
  assert.equal(out.repCompleted, false);
});

test("ShoulderShrugTracker keeps the top state inside the hysteresis band", () => {
  const tracker = new ShoulderShrugTracker();
  let t = calibrate(tracker, 0);

  tracker.update(shrugFrame((t += 100), 0.235));
  tracker.update(shrugFrame((t += 150), 0.235));

  // shrink = 0.008 / 0.2 = 0.04: above DOWN_SHRINK, below UP_SHRINK.
  let out = tracker.update(shrugFrame((t += 50), 0.242));
  assert.equal(out.phase, "up");

  out = tracker.update(shrugFrame((t += 100), 0.242));
  assert.equal(out.phase, "up");

  out = tracker.update(shrugFrame((t += 100), 0.25));
  assert.equal(out.phase, "down");

  out = tracker.update(shrugFrame((t += 80), 0.25));
  assert.equal(out.reps, 1);

  out = tracker.update(shrugFrame((t += 100), 0.25));
  assert.equal(out.reps, 1);
  assert.equal(out.repCompleted, false);
});

test("ShoulderShrugTracker freezes when the wrists are raised", () => {
  const tracker = new ShoulderShrugTracker();
  const t = calibrate(tracker, 0);

  const out = tracker.update(shrugFrame(t + 100, 0.25, { wristY: 0.2 }));
  assert.equal(out.phase, "framing");
  assert.equal(out.gateOk, false);
  assert.equal(out.guidance, "relax-arms");
  assert.equal(out.reps, 0);
});

test("ShoulderShrugTracker freezes when the head pitches down", () => {
  const tracker = new ShoulderShrugTracker();
  const t = calibrate(tracker, 0);

  const out = tracker.update(shrugFrame(t + 100, 0.25, { noseY: 0.21 }));
  assert.equal(out.phase, "framing");
  assert.equal(out.gateOk, false);
  assert.equal(out.guidance, "keep-head");
  assert.equal(out.reps, 0);
});

test("ShoulderShrugTracker freezes when eyes and ears are missing", () => {
  const tracker = new ShoulderShrugTracker();
  const t = calibrate(tracker, 0);

  const out = tracker.update(
    shrugFrame(t + 100, 0.25, { headVisibility: 0.2 }),
  );
  assert.equal(out.phase, "framing");
  assert.equal(out.gateOk, false);
  assert.equal(out.guidance, "frame-head");
  assert.equal(out.reps, 0);
});

test("ShoulderShrugTracker counts three full reps", () => {
  const tracker = new ShoulderShrugTracker();
  let t = calibrate(tracker, 0);

  for (let rep = 1; rep <= 3; rep += 1) {
    tracker.update(shrugFrame((t += 100), 0.235));
    tracker.update(shrugFrame((t += 150), 0.235));
    tracker.update(shrugFrame((t += 100), 0.25));
    const done = tracker.update(shrugFrame((t += 100), 0.25));
    assert.equal(done.reps, rep);
    assert.equal(done.repCompleted, true);
    assert.equal(done.phase, "ready");
  }
});

test("ShoulderShrugTracker recalibrates and scores 0 reps when head source switches eyes to ears", () => {
  const tracker = new ShoulderShrugTracker();
  let t = 0;

  // Calibrate with eyes at y=0.14 while ears are lower at y=0.17.
  const baseOverrides = (eyeVisibility: number): LandmarkOverrides => ({
    [POSE_INDEX.LEFT_EYE]: { x: 0.47, y: 0.14, visibility: eyeVisibility },
    [POSE_INDEX.RIGHT_EYE]: { x: 0.53, y: 0.14, visibility: eyeVisibility },
    [POSE_INDEX.LEFT_EAR]: { x: 0.46, y: 0.17, visibility: 0.99 },
    [POSE_INDEX.RIGHT_EAR]: { x: 0.54, y: 0.17, visibility: 0.99 },
    [POSE_INDEX.NOSE]: { x: 0.5, y: 0.16, visibility: 0.99 },
  });

  tracker.update(makePoseFrame(t, baseOverrides(0.99)));
  const ready = tracker.update(makePoseFrame((t += 400), baseOverrides(0.99)));
  assert.equal(ready.phase, "ready");

  // Drop eye visibility so headRef switches to ears (neckGap shrinks without shoulder movement).
  const switched = tracker.update(makePoseFrame((t += 100), baseOverrides(0.1)));
  assert.equal(switched.phase, "calibrating");
  assert.equal(switched.gateOk, false);
  assert.equal(switched.reps, 0);

  // Even after holding and restoring eyes, no false rep is counted.
  tracker.update(makePoseFrame((t += 200), baseOverrides(0.1)));
  const earReady = tracker.update(makePoseFrame((t += 200), baseOverrides(0.1)));
  assert.equal(earReady.phase, "ready");
  assert.equal(earReady.reps, 0);

  const backToEyes = tracker.update(makePoseFrame((t += 100), baseOverrides(0.99)));
  assert.equal(backToEyes.phase, "calibrating");
  assert.equal(backToEyes.reps, 0);
});

test("ShoulderShrugTracker freezes with relax-arms when elbows are raised and wrists are out of frame", () => {
  const tracker = new ShoulderShrugTracker();
  const t = calibrate(tracker, 0);

  const out = tracker.update(
    makePoseFrame(t + 100, {
      [POSE_INDEX.LEFT_ELBOW]: { x: 0.32, y: 0.25, visibility: 0.9 },
      [POSE_INDEX.RIGHT_ELBOW]: { x: 0.68, y: 0.36, visibility: 0.9 },
      [POSE_INDEX.LEFT_WRIST]: { x: 0.32, y: -0.1, visibility: 0.1 },
      [POSE_INDEX.RIGHT_WRIST]: { x: 0.68, y: 0.45, visibility: 0.9 },
    }),
  );
  assert.equal(out.phase, "framing");
  assert.equal(out.gateOk, false);
  assert.equal(out.guidance, "relax-arms");
  assert.equal(out.reps, 0);
});

test("ShoulderShrugTracker freezes with frame-head when nose visibility drops", () => {
  const tracker = new ShoulderShrugTracker();
  const t = calibrate(tracker, 0);

  const out = tracker.update(
    makePoseFrame(t + 100, {
      [POSE_INDEX.NOSE]: { x: 0.5, y: 0.25, visibility: 0.2 },
    }),
  );
  assert.equal(out.phase, "framing");
  assert.equal(out.gateOk, false);
  assert.equal(out.guidance, "frame-head");
  assert.equal(out.reps, 0);
});

test("ShoulderShrugTracker resets top hold on frame gap > MAX_FRAME_GAP_MS", () => {
  const tracker = new ShoulderShrugTracker();
  let t = calibrate(tracker, 0);

  const up = tracker.update(shrugFrame((t += 100), 0.235));
  assert.equal(up.phase, "up");

  // 600ms gap resets up -> ready, then re-enters up with qualified=0.
  const afterGap = tracker.update(shrugFrame((t += 600), 0.235));
  assert.equal(afterGap.phase, "up");
  assert.equal(afterGap.metrics["qualified"], 0);

  const lowered = tracker.update(shrugFrame((t += 100), 0.25));
  assert.equal(lowered.phase, "ready");
  assert.equal(lowered.reps, 0);
});

test("ShoulderShrugTracker stays relaxed when user leans back from camera after clicking Start", () => {
  const tracker = new ShoulderShrugTracker();

  // Calibrate sitting slightly closer (shoulderScale = 0.60, neckGap = 0.24 => neckRatio = 0.40).
  const closePose = (timestampMs: number) =>
    makePoseFrame(
      timestampMs,
      {
        [POSE_INDEX.NOSE]: { x: 0.5, y: 0.41 },
        [POSE_INDEX.LEFT_EYE]: { x: 0.44, y: 0.35 },
        [POSE_INDEX.RIGHT_EYE]: { x: 0.56, y: 0.35 },
        [POSE_INDEX.LEFT_SHOULDER]: { x: 0.275, y: 0.59 },
        [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.725, y: 0.59 },
        [POSE_INDEX.LEFT_ELBOW]: { x: 0.22, y: 0.85 },
        [POSE_INDEX.RIGHT_ELBOW]: { x: 0.78, y: 0.85 },
        [POSE_INDEX.LEFT_WRIST]: { x: 0.22, y: 0.95 },
        [POSE_INDEX.RIGHT_WRIST]: { x: 0.78, y: 0.95 },
      },
      { aspectRatio: 4 / 3 },
    );

  assert.equal(tracker.update(closePose(0)).phase, "calibrating");
  const ready = tracker.update(closePose(400));
  assert.equal(ready.phase, "ready");

  // User sits 20% farther back into their chair (scale 0.48, neckGap 0.192, SAME neckRatio = 0.40).
  // Previously raw (restNeckGap - neckGap) / shoulderScale jumped to +0.10 and trapped user in "up".
  const leanedBack = tracker.update(
    makePoseFrame(
      550,
      {
        [POSE_INDEX.NOSE]: { x: 0.5, y: 0.398 },
        [POSE_INDEX.LEFT_EYE]: { x: 0.452, y: 0.35 },
        [POSE_INDEX.RIGHT_EYE]: { x: 0.548, y: 0.35 },
        [POSE_INDEX.LEFT_SHOULDER]: { x: 0.32, y: 0.542 },
        [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.68, y: 0.542 },
        [POSE_INDEX.LEFT_ELBOW]: { x: 0.28, y: 0.78 },
        [POSE_INDEX.RIGHT_ELBOW]: { x: 0.72, y: 0.78 },
        [POSE_INDEX.LEFT_WRIST]: { x: 0.28, y: 0.9 },
        [POSE_INDEX.RIGHT_WRIST]: { x: 0.72, y: 0.9 },
      },
      { aspectRatio: 4 / 3 },
    ),
  );
  assert.equal(leanedBack.phase, "ready");
  assert.ok(Math.abs(leanedBack.metrics["shrink"] ?? 1) < 1e-6);
  assert.equal(leanedBack.progress, 0);
});

test("ShoulderShrugTracker ignores single-frame downward shoulder spike without ratcheting into stuck up state", () => {
  const tracker = new ShoulderShrugTracker();
  let t = calibrate(tracker, 0);

  // Single-frame noisy spike where shoulderMid drops from 0.25 to 0.29 (+0.20 neckRatio).
  const spike = tracker.update(shrugFrame((t += 100), 0.29));
  assert.equal(spike.phase, "ready");

  // Next frame returns to normal relaxed shoulderY = 0.25: must stay in ready, NOT falsely lock into up.
  const backToNormal = tracker.update(shrugFrame((t += 100), 0.25));
  assert.equal(backToNormal.phase, "ready");
  assert.ok((backToNormal.metrics["shrink"] ?? 1) < 0.03);
});

test("ShoulderShrugTracker requires stable posture during calibration and emits target lines and tones", () => {
  const tracker = new ShoulderShrugTracker();

  const first = tracker.update(shrugFrame(0, 0.25));
  assert.equal(first.phase, "calibrating");
  assert.equal(
    resolveExerciseVisualTone("shoulder-shrug", first.phase, first.gateOk, first.metrics),
    "calibrating",
  );

  // Moving shoulders mid-calibration resets the 400ms timer.
  const moved = tracker.update(shrugFrame(250, 0.235));
  assert.equal(moved.phase, "calibrating");
  const notYet = tracker.update(shrugFrame(500, 0.235));
  assert.equal(notYet.phase, "calibrating");
  const ready = tracker.update(shrugFrame(650, 0.235));
  assert.equal(ready.phase, "ready");
  assert.ok(typeof ready.metrics["targetLineY"] === "number");
  assert.ok(typeof ready.metrics["restLineY"] === "number");
  assert.ok(ready.metrics["targetLineY"]! < ready.metrics["restLineY"]!);
  assert.equal(
    resolveExerciseVisualTone("shoulder-shrug", ready.phase, ready.gateOk, ready.metrics),
    "active",
  );

  // Mid-shrug gives explicit intermediate progress guidance; peak switches tone to success then return.
  const mid = tracker.update(shrugFrame(750, 0.228));
  assert.equal(mid.phase, "ready");
  assert.match(
    formatSessionGuidance(mid.guidance, undefined, mid.reps, {
      exerciseId: "shoulder-shrug",
      phase: mid.phase,
      gateOk: mid.gateOk,
      progress: mid.progress,
      metrics: mid.metrics,
    }),
    /继续向上耸肩/,
  );

  const upHold = tracker.update(shrugFrame(850, 0.219));
  assert.equal(upHold.phase, "up");
  assert.equal(
    resolveExerciseVisualTone("shoulder-shrug", upHold.phase, upHold.gateOk, upHold.metrics),
    "success",
  );

  const upQualified = tracker.update(shrugFrame(1000, 0.219));
  assert.equal(upQualified.phase, "up");
  assert.equal(upQualified.metrics["qualified"], 1);
  assert.equal(
    resolveExerciseVisualTone(
      "shoulder-shrug",
      upQualified.phase,
      upQualified.gateOk,
      upQualified.metrics,
    ),
    "return",
  );

  const framingWarn = tracker.update(shrugFrame(1100, 0.235, { wristY: 0.15 }));
  assert.equal(
    resolveExerciseVisualTone(
      "shoulder-shrug",
      framingWarn.phase,
      framingWarn.gateOk,
      framingWarn.metrics,
    ),
    "warning",
  );
});
