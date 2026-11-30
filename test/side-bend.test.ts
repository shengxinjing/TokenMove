import assert from "node:assert/strict";
import test from "node:test";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import { SideBendTracker } from "../src/studio/web/exercises/side-bend.js";
import {
  formatSessionGuidance,
  resolveExerciseVisualTone,
} from "../src/studio/web/hud.js";
import { makePoseFrame, type LandmarkOverrides } from "./support/pose.js";

function sideBendFrame(
  timestampMs: number,
  angleDeg: number,
  options: {
    raiseScreenLeft?: boolean;
    raiseScreenRight?: boolean;
    wristYOverride?: number;
    elbowFallbackOnly?: boolean;
    swapShoulders?: boolean;
    neckOnlyTiltDeg?: number;
  } = {},
) {
  const rad = (angleDeg * Math.PI) / 180;
  const shoulderMidSx = 0.5;
  const shoulderMidSy = 0.25;
  const halfShoulder = 0.1;
  const neckLen = 0.12;

  const screenLeftShoulderSx = shoulderMidSx - halfShoulder * Math.cos(rad);
  const screenLeftShoulderSy = shoulderMidSy - halfShoulder * Math.sin(rad);
  const screenRightShoulderSx = shoulderMidSx + halfShoulder * Math.cos(rad);
  const screenRightShoulderSy = shoulderMidSy + halfShoulder * Math.sin(rad);

  const spineRad =
    options.neckOnlyTiltDeg !== undefined
      ? (options.neckOnlyTiltDeg * Math.PI) / 180
      : rad;
  const headSx = shoulderMidSx + neckLen * Math.sin(spineRad);
  const headSy = shoulderMidSy - neckLen * Math.cos(spineRad);

  // Under mirrored sx = 1 - x: x = 1 - sx.
  // Default test/support/pose.ts puts LEFT_SHOULDER at x=0.4 (sx=0.6 = screenRight)
  // and RIGHT_SHOULDER at x=0.6 (sx=0.4 = screenLeft).
  const leftShoulder = options.swapShoulders
    ? { x: 1 - screenLeftShoulderSx, y: screenLeftShoulderSy }
    : { x: 1 - screenRightShoulderSx, y: screenRightShoulderSy };
  const rightShoulder = options.swapShoulders
    ? { x: 1 - screenRightShoulderSx, y: screenRightShoulderSy }
    : { x: 1 - screenLeftShoulderSx, y: screenLeftShoulderSy };

  const screenLeftWristY = options.raiseScreenLeft
    ? (options.wristYOverride ?? 0.08)
    : 0.45;
  const screenLeftElbowY = options.raiseScreenLeft ? 0.18 : 0.36;
  const screenRightWristY = options.raiseScreenRight
    ? (options.wristYOverride ?? 0.08)
    : 0.45;
  const screenRightElbowY = options.raiseScreenRight ? 0.18 : 0.36;

  const leftIsScreenLeft = Boolean(options.swapShoulders);
  const leftWrist = {
    x: leftShoulder.x,
    y: leftIsScreenLeft ? screenLeftWristY : screenRightWristY,
    visibility: options.elbowFallbackOnly ? 0.1 : 0.99,
  };
  const leftElbow = {
    x: leftShoulder.x,
    y: leftIsScreenLeft ? screenLeftElbowY : screenRightElbowY,
  };
  const rightWrist = {
    x: rightShoulder.x,
    y: leftIsScreenLeft ? screenRightWristY : screenLeftWristY,
    visibility: options.elbowFallbackOnly ? 0.1 : 0.99,
  };
  const rightElbow = {
    x: rightShoulder.x,
    y: leftIsScreenLeft ? screenRightElbowY : screenLeftElbowY,
  };

  const headX = 1 - headSx;
  const overrides: LandmarkOverrides = {
    [POSE_INDEX.NOSE]: { x: headX, y: headSy + 0.02 },
    [POSE_INDEX.LEFT_EYE]: { x: headX - 0.03, y: headSy },
    [POSE_INDEX.RIGHT_EYE]: { x: headX + 0.03, y: headSy },
    [POSE_INDEX.LEFT_SHOULDER]: leftShoulder,
    [POSE_INDEX.RIGHT_SHOULDER]: rightShoulder,
    [POSE_INDEX.LEFT_ELBOW]: leftElbow,
    [POSE_INDEX.RIGHT_ELBOW]: rightElbow,
    [POSE_INDEX.LEFT_WRIST]: leftWrist,
    [POSE_INDEX.RIGHT_WRIST]: rightWrist,
  };

  return makePoseFrame(timestampMs, overrides);
}

function calibrate(tracker: SideBendTracker, startMs = 0, swapShoulders = false): number {
  const first = tracker.update(sideBendFrame(startMs, 0, { swapShoulders }));
  assert.equal(first.phase, "calibrating");
  assert.equal(first.gateOk, false);
  assert.equal(first.guidance, "side-bend-ready");

  const ready = tracker.update(sideBendFrame(startMs + 400, 0, { swapShoulders }));
  assert.equal(ready.phase, "ready");
  assert.equal(ready.gateOk, true);
  assert.equal(ready.guidance, "side-bend-left");
  assert.equal(ready.metrics["targetSide"], -1);
  return startMs + 400;
}

test("SideBendTracker counts alternating left -> right -> left reps (unilateral and bilateral)", () => {
  const tracker = new SideBendTracker();
  let t = calibrate(tracker, 0);

  // Rep 1: screen-left bend with screen-right arm raised.
  let out = tracker.update(sideBendFrame((t += 100), -16, { raiseScreenRight: true }));
  assert.equal(out.phase, "holding");
  assert.equal(out.guidance, "side-bend-hold");
  assert.equal(
    resolveExerciseVisualTone("side-bend", out.phase, out.gateOk, out.metrics),
    "success",
  );

  tracker.update(sideBendFrame((t += 350), -16, { raiseScreenRight: true }));
  out = tracker.update(sideBendFrame((t += 300), -16, { raiseScreenRight: true }));
  assert.equal(out.phase, "holding");
  assert.equal(out.guidance, "side-bend-center");
  assert.equal(out.metrics["qualified"], 1);
  assert.equal(
    resolveExerciseVisualTone("side-bend", out.phase, out.gateOk, out.metrics),
    "return",
  );

  out = tracker.update(sideBendFrame((t += 100), 0));
  assert.equal(out.phase, "returning");
  out = tracker.update(sideBendFrame((t += 120), 0));
  assert.equal(out.reps, 1);
  assert.equal(out.repCompleted, true);
  assert.equal(out.phase, "ready");
  assert.equal(out.guidance, "side-bend-right");
  assert.equal(out.metrics["targetSide"], 1);

  // Rep 2: screen-right bend with BOTH arms raised overhead + wrist near top border.
  out = tracker.update(
    sideBendFrame((t += 100), 16, {
      raiseScreenLeft: true,
      raiseScreenRight: true,
      wristYOverride: -0.02,
    }),
  );
  assert.equal(out.phase, "holding");
  tracker.update(
    sideBendFrame((t += 350), 16, {
      raiseScreenLeft: true,
      raiseScreenRight: true,
      wristYOverride: -0.02,
    }),
  );
  tracker.update(
    sideBendFrame((t += 300), 16, {
      raiseScreenLeft: true,
      raiseScreenRight: true,
      wristYOverride: -0.02,
    }),
  );
  tracker.update(sideBendFrame((t += 100), 0));
  out = tracker.update(sideBendFrame((t += 120), 0));
  assert.equal(out.reps, 2);
  assert.equal(out.repCompleted, true);
  assert.equal(out.metrics["targetSide"], -1);

  // Rep 3: screen-left bend with elbow fallback when wrist is clipped/occluded.
  out = tracker.update(
    sideBendFrame((t += 100), -16, {
      raiseScreenRight: true,
      elbowFallbackOnly: true,
    }),
  );
  assert.equal(out.phase, "holding");
  tracker.update(
    sideBendFrame((t += 350), -16, {
      raiseScreenRight: true,
      elbowFallbackOnly: true,
    }),
  );
  tracker.update(
    sideBendFrame((t += 300), -16, {
      raiseScreenRight: true,
      elbowFallbackOnly: true,
    }),
  );
  tracker.update(sideBendFrame((t += 100), 0));
  out = tracker.update(sideBendFrame((t += 120), 0));
  assert.equal(out.reps, 3);
});

test("SideBendTracker blocks missing raised arm, wrong-side bend, and neck-only tilt", () => {
  const tracker = new SideBendTracker();
  let t = calibrate(tracker, 0);

  // Missing raised outer arm while leaning left.
  const noArm = tracker.update(sideBendFrame((t += 100), -16));
  assert.equal(noArm.phase, "bending");
  assert.equal(noArm.guidance, "side-bend-raise-arm");
  assert.equal(noArm.reps, 0);
  assert.match(
    formatSessionGuidance(noArm.guidance, undefined, noArm.reps, {
      exerciseId: "side-bend",
      phase: noArm.phase,
      gateOk: noArm.gateOk,
      progress: noArm.progress,
      metrics: noArm.metrics,
    }),
    /举起右侧手臂/,
  );

  // Wrong-side bend (target is left, user bends right).
  const wrongSide = tracker.update(
    sideBendFrame((t += 100), 15, { raiseScreenLeft: true }),
  );
  assert.equal(wrongSide.guidance, "side-bend-wrong-side");
  assert.equal(wrongSide.metrics["wrongSide"], 1);
  assert.equal(wrongSide.reps, 0);
  assert.match(
    formatSessionGuidance(wrongSide.guidance, undefined, wrongSide.reps, {
      exerciseId: "side-bend",
      phase: wrongSide.phase,
      gateOk: wrongSide.gateOk,
      progress: wrongSide.progress,
      metrics: wrongSide.metrics,
    }),
    /方向反啦/,
  );

  // Neck-only tilt: head tilts -22 deg while shoulders stay flat (0 deg).
  const neckOnly = tracker.update(
    sideBendFrame((t += 100), 0, {
      raiseScreenRight: true,
      neckOnlyTiltDeg: -22,
    }),
  );
  assert.notEqual(neckOnly.phase, "holding");
  assert.equal(neckOnly.reps, 0);
});

test("SideBendTracker is invariant to raw vs mirrored landmark x-ordering", () => {
  const tracker = new SideBendTracker();
  let t = calibrate(tracker, 0, true);

  let out = tracker.update(
    sideBendFrame((t += 100), -16, { raiseScreenRight: true, swapShoulders: true }),
  );
  assert.equal(out.phase, "holding");
  tracker.update(
    sideBendFrame((t += 350), -16, { raiseScreenRight: true, swapShoulders: true }),
  );
  tracker.update(
    sideBendFrame((t += 300), -16, { raiseScreenRight: true, swapShoulders: true }),
  );
  tracker.update(sideBendFrame((t += 100), 0, { swapShoulders: true }));
  out = tracker.update(sideBendFrame((t += 120), 0, { swapShoulders: true }));
  assert.equal(out.reps, 1);
  assert.equal(out.repCompleted, true);
  assert.equal(out.metrics["targetSide"], 1);
});
