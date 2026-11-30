import assert from "node:assert/strict";
import test from "node:test";
import type { Landmark } from "@mediapipe/tasks-vision";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import { PunchBagTracker } from "../src/studio/web/exercises/punch-bag.js";
import {
  formatSessionGuidance,
  resolveExerciseVisualTone,
} from "../src/studio/web/hud.js";
import {
  makePoseFrame,
  type LandmarkOverrides,
  type WorldLandmarkOverrides,
} from "./support/pose.js";

function makeWorldArms(overrides: WorldLandmarkOverrides = {}): Landmark[] {
  const points: Landmark[] = Array.from({ length: 33 }, () => ({
    x: 0,
    y: 0,
    z: 0,
    visibility: 0.99,
  }));

  const defaults: Record<number, Landmark> = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: -0.2, y: 0, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.2, y: 0, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_ELBOW]: { x: -0.24, y: 0.14, z: -0.05, visibility: 0.99 },
    [POSE_INDEX.RIGHT_ELBOW]: { x: 0.24, y: 0.14, z: -0.05, visibility: 0.99 },
    [POSE_INDEX.LEFT_WRIST]: { x: -0.18, y: 0.04, z: -0.1, visibility: 0.99 },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.18, y: 0.04, z: -0.1, visibility: 0.99 },
  };

  for (const [idxStr, lm] of Object.entries(defaults)) {
    points[Number(idxStr)] = lm;
  }
  for (const [idxStr, patch] of Object.entries(overrides)) {
    const idx = Number(idxStr);
    const base = points[idx];
    if (base && patch) {
      points[idx] = { ...base, ...patch };
    }
  }
  return points;
}

function guardPose(
  timestampMs: number,
  options: {
    use3D?: boolean;
    mirrored?: boolean;
  } = {},
) {
  const side = options.mirrored ? 1 : -1;
  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.5 + side * 0.1, y: 0.25 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.5 - side * 0.1, y: 0.25 },
    [POSE_INDEX.LEFT_ELBOW]: { x: 0.5 + side * 0.14, y: 0.36 },
    [POSE_INDEX.RIGHT_ELBOW]: { x: 0.5 - side * 0.14, y: 0.36 },
    [POSE_INDEX.LEFT_WRIST]: { x: 0.5 + side * 0.12, y: 0.3 },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.5 - side * 0.12, y: 0.3 },
  };
  return makePoseFrame(timestampMs, overrides, {
    worldLandmarks: options.use3D ? makeWorldArms() : null,
  });
}

function strikePose3D(
  timestampMs: number,
  hand: "left" | "right",
  options: { mirrored?: boolean; otherExtended?: boolean } = {},
) {
  const side = options.mirrored ? 1 : -1;
  const leftExtended = hand === "left" || Boolean(options.otherExtended);
  const rightExtended = hand === "right" || Boolean(options.otherExtended);

  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.5 + side * 0.1, y: 0.25 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.5 - side * 0.1, y: 0.25 },
    [POSE_INDEX.LEFT_ELBOW]: {
      x: 0.5 + side * (leftExtended ? 0.06 : 0.14),
      y: leftExtended ? 0.27 : 0.36,
    },
    [POSE_INDEX.RIGHT_ELBOW]: {
      x: 0.5 - side * (rightExtended ? 0.06 : 0.14),
      y: rightExtended ? 0.27 : 0.36,
    },
    [POSE_INDEX.LEFT_WRIST]: {
      x: 0.5 + side * (leftExtended ? 0.02 : 0.12),
      y: leftExtended ? 0.25 : 0.3,
    },
    [POSE_INDEX.RIGHT_WRIST]: {
      x: 0.5 - side * (rightExtended ? 0.02 : 0.12),
      y: rightExtended ? 0.25 : 0.3,
    },
  };

  const world = makeWorldArms({
    ...(leftExtended
      ? {
          [POSE_INDEX.LEFT_ELBOW]: { x: -0.14, y: 0.02, z: -0.2 },
          [POSE_INDEX.LEFT_WRIST]: { x: -0.06, y: 0.0, z: -0.38 },
        }
      : {}),
    ...(rightExtended
      ? {
          [POSE_INDEX.RIGHT_ELBOW]: { x: 0.14, y: 0.02, z: -0.2 },
          [POSE_INDEX.RIGHT_WRIST]: { x: 0.06, y: 0.0, z: -0.38 },
        }
      : {}),
  });

  return makePoseFrame(timestampMs, overrides, { worldLandmarks: world });
}

function strikePose2D(
  timestampMs: number,
  hand: "left" | "right",
  options: { mirrored?: boolean; otherExtended?: boolean } = {},
) {
  const side = options.mirrored ? 1 : -1;
  const leftExtended = hand === "left" || Boolean(options.otherExtended);
  const rightExtended = hand === "right" || Boolean(options.otherExtended);

  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.5 + side * 0.1, y: 0.25 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.5 - side * 0.1, y: 0.25 },
    [POSE_INDEX.LEFT_ELBOW]: {
      x: 0.5 + side * (leftExtended ? 0.05 : 0.14),
      y: leftExtended ? 0.26 : 0.36,
    },
    [POSE_INDEX.RIGHT_ELBOW]: {
      x: 0.5 - side * (rightExtended ? 0.05 : 0.14),
      y: rightExtended ? 0.26 : 0.36,
    },
    [POSE_INDEX.LEFT_WRIST]: {
      x: 0.5 + side * (leftExtended ? 0.01 : 0.12),
      y: leftExtended ? 0.25 : 0.3,
    },
    [POSE_INDEX.RIGHT_WRIST]: {
      x: 0.5 - side * (rightExtended ? 0.01 : 0.12),
      y: rightExtended ? 0.25 : 0.3,
    },
  };

  return makePoseFrame(timestampMs, overrides, { worldLandmarks: null });
}

function passGuardSetup(
  tracker: PunchBagTracker,
  startMs = 0,
  options: { use3D?: boolean; mirrored?: boolean } = {},
): number {
  const first = tracker.update(guardPose(startMs, options));
  assert.equal(first.phase, "awaiting-guard");
  assert.equal(first.gateOk, true);
  assert.equal(first.guidance, "punch-ready");
  assert.equal(
    resolveExerciseVisualTone("punch-bag", first.phase, first.gateOk, first.metrics),
    "calibrating",
  );

  const ready = tracker.update(guardPose(startMs + 180, options));
  assert.equal(ready.phase, "ready");
  assert.equal(ready.gateOk, true);
  assert.equal(ready.guidance, "punch-left");
  assert.equal(ready.metrics["targetHand"], -1);
  return startMs + 180;
}

test("PunchBagTracker counts 4 alternating L -> R -> L -> R punches using 3D worldLandmarks", () => {
  const tracker = new PunchBagTracker();
  let t = passGuardSetup(tracker, 0, { use3D: true });

  const sequence: Array<"left" | "right"> = ["left", "right", "left", "right"];
  for (let i = 0; i < sequence.length; i += 1) {
    const hand = sequence[i]!;
    const expectedNum = hand === "left" ? -1 : 1;

    const startPunch = tracker.update(strikePose3D((t += 30), hand));
    assert.equal(startPunch.phase, "punching");
    assert.equal(startPunch.repCompleted, false);
    assert.equal(startPunch.reps, i);

    const hit = tracker.update(strikePose3D((t += 45), hand));
    assert.equal(hit.repCompleted, true);
    assert.equal(hit.reps, i + 1);
    assert.equal(hit.metrics["lastHitHand"], expectedNum);
    assert.equal(hit.metrics["targetHand"], -expectedNum);
    assert.equal(hit.phase, "ready");

    // Return to guard between combos so the punching hand re-arms cleanly.
    const guard = tracker.update(guardPose((t += 60), { use3D: true }));
    assert.equal(guard.phase, "ready");
    assert.equal(guard.metrics["armed"], 1);
  }
});

test("PunchBagTracker counts 4 alternating punches using 2D fallback (worldLandmarks: null)", () => {
  const tracker = new PunchBagTracker();
  let t = passGuardSetup(tracker, 0, { use3D: false });

  const sequence: Array<"left" | "right"> = ["left", "right", "left", "right"];
  for (let i = 0; i < sequence.length; i += 1) {
    const hand = sequence[i]!;
    const startPunch = tracker.update(strikePose2D((t += 30), hand));
    assert.equal(startPunch.phase, "punching");
    assert.equal(startPunch.reps, i);

    const hit = tracker.update(strikePose2D((t += 45), hand));
    assert.equal(hit.repCompleted, true);
    assert.equal(hit.reps, i + 1);

    tracker.update(guardPose((t += 60), { use3D: false }));
  }
});

test("PunchBagTracker enforces anti-cheat gates: dropped hands, no repeat without retract, wrong hand, and frame gap reset", () => {
  const tracker = new PunchBagTracker();
  let t = passGuardSetup(tracker, 0, { use3D: true });

  // 1. Hands dropped below chest guard band -> framing / punch-guard-up.
  const dropped = tracker.update(
    makePoseFrame((t += 50), {
      [POSE_INDEX.LEFT_WRIST]: { x: 0.36, y: 0.46 },
      [POSE_INDEX.RIGHT_WRIST]: { x: 0.64, y: 0.46 },
    }),
  );
  assert.equal(dropped.phase, "framing");
  assert.equal(dropped.gateOk, false);
  assert.equal(dropped.guidance, "punch-guard-up");
  assert.equal(
    resolveExerciseVisualTone("punch-bag", dropped.phase, dropped.gateOk, dropped.metrics),
    "warning",
  );
  assert.match(
    formatSessionGuidance(dropped.guidance, undefined, dropped.reps, {
      exerciseId: "punch-bag",
      phase: dropped.phase,
      gateOk: dropped.gateOk,
      progress: dropped.progress,
      metrics: dropped.metrics,
    }),
    /护架高度/,
  );

  // Recover back to guard.
  tracker.update(guardPose((t += 60), { use3D: true }));

  // 2. Wrong-hand punch (target is left, but right punches).
  const wrongHand = tracker.update(strikePose3D((t += 50), "right"));
  assert.equal(wrongHand.reps, 0);
  assert.equal(wrongHand.guidance, "punch-wrong-hand");
  assert.equal(wrongHand.metrics["wrongHand"], 1);
  assert.equal(
    resolveExerciseVisualTone("punch-bag", wrongHand.phase, wrongHand.gateOk, wrongHand.metrics),
    "warning",
  );
  assert.match(
    formatSessionGuidance(wrongHand.guidance, undefined, wrongHand.reps, {
      exerciseId: "punch-bag",
      phase: wrongHand.phase,
      gateOk: wrongHand.gateOk,
      progress: wrongHand.progress,
      metrics: wrongHand.metrics,
    }),
    /左拳/,
  );

  tracker.update(guardPose((t += 60), { use3D: true }));

  // 3. Holding arms straight forward: left scores rep 1, stays extended; right scores rep 2;
  // target flips back to left, which is NOT re-armed -> phase = "retracting" and cannot count rep 3.
  tracker.update(strikePose3D((t += 30), "left"));
  const hit1 = tracker.update(strikePose3D((t += 45), "left"));
  assert.equal(hit1.reps, 1);

  tracker.update(strikePose3D((t += 30), "right", { otherExtended: true }));
  const hit2 = tracker.update(strikePose3D((t += 45), "right", { otherExtended: true }));
  assert.equal(hit2.reps, 2);
  assert.equal(hit2.phase, "retracting");
  assert.equal(hit2.guidance, "punch-retract");
  assert.equal(
    resolveExerciseVisualTone("punch-bag", hit2.phase, hit2.gateOk, hit2.metrics),
    "return",
  );

  // Keeping left extended yields 0 extra reps until left retracts.
  const heldForward = tracker.update(strikePose3D((t += 100), "left"));
  assert.equal(heldForward.reps, 2);
  assert.equal(heldForward.phase, "retracting");
  assert.equal(heldForward.guidance, "punch-retract");

  // Retracting re-arms left -> ready.
  const reArmed = tracker.update(guardPose((t += 60), { use3D: true }));
  assert.equal(reArmed.phase, "ready");
  assert.equal(reArmed.guidance, "punch-left");

  // 4. Frame gap (> 450ms) resets strike debounce window so stale onset cannot trigger on resume.
  const preGap = tracker.update(strikePose3D((t += 30), "left"));
  assert.equal(preGap.phase, "punching");
  assert.equal(preGap.reps, 2);

  const postGap = tracker.update(strikePose3D((t += 600), "left"));
  assert.equal(postGap.reps, 2);
  assert.equal(postGap.repCompleted, false);
});

test("PunchBagTracker is invariant to mirrored vs unmirrored landmark x-ordering", () => {
  const tracker = new PunchBagTracker();
  let t = passGuardSetup(tracker, 0, { use3D: false, mirrored: true });

  const sequence: Array<"left" | "right"> = ["left", "right", "left", "right"];
  for (let i = 0; i < sequence.length; i += 1) {
    const hand = sequence[i]!;
    tracker.update(strikePose2D((t += 30), hand, { mirrored: true }));
    const hit = tracker.update(strikePose2D((t += 45), hand, { mirrored: true }));
    assert.equal(hit.reps, i + 1);
    assert.equal(hit.repCompleted, true);
    tracker.update(guardPose((t += 60), { use3D: false, mirrored: true }));
  }
});

test("PunchBag HUD tone and Chinese guidance reflect active strike progress", () => {
  assert.equal(
    resolveExerciseVisualTone("punch-bag", "punching", true, {
      punchProgress: 0.85,
      wrongHand: 0,
    }),
    "success",
  );
  assert.equal(
    resolveExerciseVisualTone("punch-bag", "ready", true, {
      punchProgress: 0.1,
      wrongHand: 0,
    }),
    "active",
  );
  assert.match(
    formatSessionGuidance("punch-right", undefined, 3, {
      exerciseId: "punch-bag",
      phase: "ready",
      gateOk: true,
      progress: 0.1,
      metrics: { targetHand: 1, punchProgress: 0.1, wrongHand: 0 },
    }),
    /右拳/,
  );
});
