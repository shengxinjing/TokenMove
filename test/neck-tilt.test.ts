import assert from "node:assert/strict";
import test from "node:test";
import { NeckTiltTracker } from "../src/studio/web/exercises/neck-tilt.js";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import {
  formatSessionGuidance,
  resolveExerciseVisualTone,
} from "../src/studio/web/hud.js";
import { makePoseFrame, type LandmarkOverrides } from "./support/pose.js";

function neckTiltFrame(
  timestampMs: number,
  headRollDeg: number,
  options: {
    shoulderRollDeg?: number;
    eyeVisibility?: number;
    earVisibility?: number;
    swapLeftRight?: boolean;
  } = {},
) {
  const headRad = (headRollDeg * Math.PI) / 180;
  const shoulderRad = ((options.shoulderRollDeg ?? 0) * Math.PI) / 180;

  const screenLeftEyeSx = 0.5 - 0.03 * Math.cos(headRad);
  const screenLeftEyeSy = 0.16 - 0.03 * Math.sin(headRad);
  const screenRightEyeSx = 0.5 + 0.03 * Math.cos(headRad);
  const screenRightEyeSy = 0.16 + 0.03 * Math.sin(headRad);

  const screenLeftEarSx = 0.5 - 0.04 * Math.cos(headRad);
  const screenLeftEarSy = 0.16 - 0.04 * Math.sin(headRad);
  const screenRightEarSx = 0.5 + 0.04 * Math.cos(headRad);
  const screenRightEarSy = 0.16 + 0.04 * Math.sin(headRad);

  const screenLeftShoulderSx = 0.5 - 0.1 * Math.cos(shoulderRad);
  const screenLeftShoulderSy = 0.25 - 0.1 * Math.sin(shoulderRad);
  const screenRightShoulderSx = 0.5 + 0.1 * Math.cos(shoulderRad);
  const screenRightShoulderSy = 0.25 + 0.1 * Math.sin(shoulderRad);

  const eyeVis = options.eyeVisibility ?? 0.99;
  const earVis = options.earVisibility ?? 0.99;
  const swap = Boolean(options.swapLeftRight);

  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_EYE]: {
      x: 1 - (swap ? screenLeftEyeSx : screenRightEyeSx),
      y: swap ? screenLeftEyeSy : screenRightEyeSy,
      visibility: eyeVis,
    },
    [POSE_INDEX.RIGHT_EYE]: {
      x: 1 - (swap ? screenRightEyeSx : screenLeftEyeSx),
      y: swap ? screenRightEyeSy : screenLeftEyeSy,
      visibility: eyeVis,
    },
    [POSE_INDEX.LEFT_EAR]: {
      x: 1 - (swap ? screenLeftEarSx : screenRightEarSx),
      y: swap ? screenLeftEarSy : screenRightEarSy,
      visibility: earVis,
    },
    [POSE_INDEX.RIGHT_EAR]: {
      x: 1 - (swap ? screenRightEarSx : screenLeftEarSx),
      y: swap ? screenRightEarSy : screenLeftEarSy,
      visibility: earVis,
    },
    [POSE_INDEX.LEFT_SHOULDER]: {
      x: 1 - (swap ? screenLeftShoulderSx : screenRightShoulderSx),
      y: swap ? screenLeftShoulderSy : screenRightShoulderSy,
    },
    [POSE_INDEX.RIGHT_SHOULDER]: {
      x: 1 - (swap ? screenRightShoulderSx : screenLeftShoulderSx),
      y: swap ? screenRightShoulderSy : screenLeftShoulderSy,
    },
  };

  return makePoseFrame(timestampMs, overrides);
}

function calibrate(
  tracker: NeckTiltTracker,
  startMs = 0,
  options: { eyeVisibility?: number; swapLeftRight?: boolean } = {},
): number {
  const first = tracker.update(neckTiltFrame(startMs, 0, options));
  assert.equal(first.phase, "calibrating");
  assert.equal(first.gateOk, false);
  assert.equal(first.guidance, "neck-tilt-ready");

  const ready = tracker.update(neckTiltFrame(startMs + 400, 0, options));
  assert.equal(ready.phase, "ready");
  assert.equal(ready.gateOk, true);
  assert.equal(ready.guidance, "neck-tilt-left");
  assert.equal(ready.metrics["targetSide"], -1);
  return startMs + 400;
}

test("NeckTiltTracker counts alternating left -> right -> left reps with hysteresis", () => {
  const tracker = new NeckTiltTracker();
  let t = calibrate(tracker, 0);

  // Rep 1: screen-left tilt (-18 deg >= 15 deg).
  let out = tracker.update(neckTiltFrame((t += 100), -18));
  assert.equal(out.phase, "holding");
  assert.equal(out.guidance, "neck-tilt-hold");
  assert.equal(
    resolveExerciseVisualTone("neck-tilt", out.phase, out.gateOk, out.metrics),
    "success",
  );

  // Hysteresis inside 10..15 deg band keeps holding.
  out = tracker.update(neckTiltFrame((t += 300), -12));
  assert.equal(out.phase, "holding");

  out = tracker.update(neckTiltFrame((t += 350), -12));
  assert.equal(out.phase, "holding");
  assert.equal(out.guidance, "neck-tilt-center");
  assert.equal(out.metrics["qualified"], 1);
  assert.equal(
    resolveExerciseVisualTone("neck-tilt", out.phase, out.gateOk, out.metrics),
    "return",
  );

  out = tracker.update(neckTiltFrame((t += 100), 0));
  assert.equal(out.phase, "returning");
  out = tracker.update(neckTiltFrame((t += 120), 0));
  assert.equal(out.reps, 1);
  assert.equal(out.repCompleted, true);
  assert.equal(out.phase, "ready");
  assert.equal(out.guidance, "neck-tilt-right");
  assert.equal(out.metrics["targetSide"], 1);

  // Rep 2: screen-right tilt (+18 deg).
  out = tracker.update(neckTiltFrame((t += 100), 18));
  assert.equal(out.phase, "holding");
  tracker.update(neckTiltFrame((t += 350), 18));
  tracker.update(neckTiltFrame((t += 300), 18));
  tracker.update(neckTiltFrame((t += 100), 0));
  out = tracker.update(neckTiltFrame((t += 120), 0));
  assert.equal(out.reps, 2);
  assert.equal(out.metrics["targetSide"], -1);

  // Rep 3: screen-left again.
  tracker.update(neckTiltFrame((t += 100), -18));
  tracker.update(neckTiltFrame((t += 350), -18));
  tracker.update(neckTiltFrame((t += 300), -18));
  tracker.update(neckTiltFrame((t += 100), 0));
  out = tracker.update(neckTiltFrame((t += 120), 0));
  assert.equal(out.reps, 3);
});

test("NeckTiltTracker blocks shoulder tilt anti-cheat, wrong-side tilt, and too-brief hold", () => {
  const tracker = new NeckTiltTracker();
  let t = calibrate(tracker, 0);

  // Too-brief hold (200ms < 650ms).
  tracker.update(neckTiltFrame((t += 100), -18));
  const briefReturn = tracker.update(neckTiltFrame((t += 200), 0));
  assert.equal(briefReturn.phase, "ready");
  assert.equal(briefReturn.reps, 0);

  // Enter holding, then lean shoulders > 11 deg: triggers neck-tilt-keep-shoulders and cancels hold.
  tracker.update(neckTiltFrame((t += 100), -18));
  const shoulderCheat = tracker.update(
    neckTiltFrame((t += 200), -28, { shoulderRollDeg: -14 }),
  );
  assert.equal(shoulderCheat.phase, "framing");
  assert.equal(shoulderCheat.gateOk, false);
  assert.equal(shoulderCheat.guidance, "neck-tilt-keep-shoulders");
  assert.equal(
    resolveExerciseVisualTone(
      "neck-tilt",
      shoulderCheat.phase,
      shoulderCheat.gateOk,
      shoulderCheat.metrics,
    ),
    "warning",
  );
  assert.match(
    formatSessionGuidance(shoulderCheat.guidance, undefined, shoulderCheat.reps, {
      exerciseId: "neck-tilt",
      phase: shoulderCheat.phase,
      gateOk: shoulderCheat.gateOk,
      progress: shoulderCheat.progress,
      metrics: shoulderCheat.metrics,
    }),
    /双肩保持水平/,
  );

  // Level shoulders again -> calibration preserved (back in ready, not calibrating).
  const leveled = tracker.update(neckTiltFrame((t += 100), 0));
  assert.equal(leveled.phase, "ready");

  // Wrong-side tilt (+15 deg when target is left).
  const wrongSide = tracker.update(neckTiltFrame((t += 100), 15));
  assert.equal(wrongSide.guidance, "neck-tilt-wrong-side");
  assert.equal(wrongSide.metrics["wrongSide"], 1);
  assert.equal(wrongSide.reps, 0);
  assert.match(
    formatSessionGuidance(wrongSide.guidance, undefined, wrongSide.reps, {
      exerciseId: "neck-tilt",
      phase: wrongSide.phase,
      gateOk: wrongSide.gateOk,
      progress: wrongSide.progress,
      metrics: wrongSide.metrics,
    }),
    /方向反啦/,
  );
});

test("NeckTiltTracker falls back to ears when eyes are unavailable and handles swapped x-ordering", () => {
  const tracker = new NeckTiltTracker();
  let t = calibrate(tracker, 0, { eyeVisibility: 0.1, swapLeftRight: true });

  let out = tracker.update(
    neckTiltFrame((t += 100), -18, { eyeVisibility: 0.1, swapLeftRight: true }),
  );
  assert.equal(out.phase, "holding");

  tracker.update(
    neckTiltFrame((t += 350), -18, { eyeVisibility: 0.1, swapLeftRight: true }),
  );
  tracker.update(
    neckTiltFrame((t += 300), -18, { eyeVisibility: 0.1, swapLeftRight: true }),
  );
  tracker.update(neckTiltFrame((t += 100), 0, { eyeVisibility: 0.1, swapLeftRight: true }));
  out = tracker.update(
    neckTiltFrame((t += 120), 0, { eyeVisibility: 0.1, swapLeftRight: true }),
  );
  assert.equal(out.reps, 1);
  assert.equal(out.repCompleted, true);
});
