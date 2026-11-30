import assert from "node:assert/strict";
import test from "node:test";
import type { Landmark } from "@mediapipe/tasks-vision";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import {
  PunchBagTracker,
  computePunchBagBox,
  resolvePunchFistPoint,
} from "../src/studio/web/exercises/punch-bag.js";
import {
  formatSessionGuidance,
  resolveExerciseVisualTone,
} from "../src/studio/web/hud.js";
import {
  createDefaultLandmarks,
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

/**
 * Simulates a real seated desk laptop webcam (4:3): close shoulders near lower frame,
 * elbows cropped completely below the bottom edge (y = 1.15, low visibility),
 * fists raised in front of chest/chin.
 */
function seatedGuardPose(
  timestampMs: number,
  options: { mirrored?: boolean; oneHandOnly?: boolean } = {},
) {
  const side = options.mirrored ? 1 : -1;
  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.5 + side * 0.22, y: 0.78, visibility: 0.85 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.5 - side * 0.22, y: 0.78, visibility: 0.85 },
    [POSE_INDEX.LEFT_ELBOW]: { x: 0.5 + side * 0.28, y: 1.15, visibility: 0.12 },
    [POSE_INDEX.RIGHT_ELBOW]: { x: 0.5 - side * 0.28, y: 1.15, visibility: 0.1 },
    [POSE_INDEX.LEFT_WRIST]: { x: 0.5 + side * 0.22, y: 0.68, visibility: 0.9 },
    [POSE_INDEX.LEFT_INDEX]: { x: 0.5 + side * 0.2, y: 0.62, visibility: 0.88 },
    [POSE_INDEX.LEFT_PINKY]: { x: 0.5 + side * 0.22, y: 0.63, visibility: 0.86 },
    [POSE_INDEX.RIGHT_WRIST]: options.oneHandOnly
      ? { x: 0.5 - side * 0.3, y: 1.18, visibility: 0.05 }
      : { x: 0.5 - side * 0.22, y: 0.68, visibility: 0.9 },
    [POSE_INDEX.RIGHT_INDEX]: options.oneHandOnly
      ? { x: 0.5 - side * 0.3, y: 1.18, visibility: 0.05 }
      : { x: 0.5 - side * 0.2, y: 0.62, visibility: 0.88 },
    [POSE_INDEX.RIGHT_PINKY]: options.oneHandOnly
      ? { x: 0.5 - side * 0.3, y: 1.18, visibility: 0.05 }
      : { x: 0.5 - side * 0.22, y: 0.63, visibility: 0.86 },
  };
  return makePoseFrame(timestampMs, overrides, { aspectRatio: 4 / 3 });
}

function seatedBagHitPose(
  timestampMs: number,
  hand: "left" | "right",
  options: { mirrored?: boolean; keepOtherInBag?: boolean } = {},
) {
  const side = options.mirrored ? 1 : -1;
  const leftHits = hand === "left" || Boolean(options.keepOtherInBag);
  const rightHits = hand === "right" || Boolean(options.keepOtherInBag);

  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.5 + side * 0.22, y: 0.78, visibility: 0.85 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.5 - side * 0.22, y: 0.78, visibility: 0.85 },
    [POSE_INDEX.LEFT_ELBOW]: { x: 0.5 + side * 0.26, y: 1.14, visibility: 0.1 },
    [POSE_INDEX.RIGHT_ELBOW]: { x: 0.5 - side * 0.26, y: 1.14, visibility: 0.1 },
    [POSE_INDEX.LEFT_WRIST]: leftHits
      ? { x: 0.5 + side * 0.04, y: 0.63, visibility: 0.9 }
      : { x: 0.5 + side * 0.22, y: 0.68, visibility: 0.9 },
    [POSE_INDEX.LEFT_INDEX]: leftHits
      ? { x: 0.5 + side * 0.02, y: 0.58, visibility: 0.9 }
      : { x: 0.5 + side * 0.2, y: 0.62, visibility: 0.88 },
    [POSE_INDEX.LEFT_PINKY]: leftHits
      ? { x: 0.5 + side * 0.03, y: 0.59, visibility: 0.88 }
      : { x: 0.5 + side * 0.22, y: 0.63, visibility: 0.86 },
    [POSE_INDEX.RIGHT_WRIST]: rightHits
      ? { x: 0.5 - side * 0.04, y: 0.63, visibility: 0.9 }
      : { x: 0.5 - side * 0.22, y: 0.68, visibility: 0.9 },
    [POSE_INDEX.RIGHT_INDEX]: rightHits
      ? { x: 0.5 - side * 0.02, y: 0.58, visibility: 0.9 }
      : { x: 0.5 - side * 0.2, y: 0.62, visibility: 0.88 },
    [POSE_INDEX.RIGHT_PINKY]: rightHits
      ? { x: 0.5 - side * 0.03, y: 0.59, visibility: 0.88 }
      : { x: 0.5 - side * 0.22, y: 0.63, visibility: 0.86 },
  };
  return makePoseFrame(timestampMs, overrides, { aspectRatio: 4 / 3 });
}

function standingGuardPose(
  timestampMs: number,
  options: { use3D?: boolean; mirrored?: boolean } = {},
) {
  const side = options.mirrored ? 1 : -1;
  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.5 + side * 0.1, y: 0.25 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.5 - side * 0.1, y: 0.25 },
    [POSE_INDEX.LEFT_ELBOW]: { x: 0.5 + side * 0.14, y: 0.36 },
    [POSE_INDEX.RIGHT_ELBOW]: { x: 0.5 - side * 0.14, y: 0.36 },
    [POSE_INDEX.LEFT_WRIST]: { x: 0.5 + side * 0.13, y: 0.3 },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.5 - side * 0.13, y: 0.3 },
  };
  return makePoseFrame(timestampMs, overrides, {
    worldLandmarks: options.use3D ? makeWorldArms() : null,
  });
}

/**
 * Straight-at-camera 3D depth jab: fist stays slightly to the side of the 2D bag box
 * (outside hitHalfW) while thrusting forward in Z with a comfortable seated bend.
 */
function straightForward3DJabPose(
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
    [POSE_INDEX.LEFT_ELBOW]: { x: 0.5 + side * 0.14, y: 0.36, visibility: 0.1 },
    [POSE_INDEX.RIGHT_ELBOW]: { x: 0.5 - side * 0.14, y: 0.36, visibility: 0.1 },
    [POSE_INDEX.LEFT_WRIST]: {
      x: 0.5 + side * (leftExtended ? 0.11 : 0.14),
      y: 0.29,
    },
    [POSE_INDEX.RIGHT_WRIST]: {
      x: 0.5 - side * (rightExtended ? 0.11 : 0.14),
      y: 0.29,
    },
  };

  const world = makeWorldArms({
    [POSE_INDEX.LEFT_ELBOW]: { x: -0.2, y: 0.12, z: -0.1, visibility: 0.1 },
    [POSE_INDEX.RIGHT_ELBOW]: { x: 0.2, y: 0.12, z: -0.1, visibility: 0.1 },
    ...(leftExtended
      ? { [POSE_INDEX.LEFT_WRIST]: { x: -0.14, y: 0.02, z: -0.27 } }
      : {}),
    ...(rightExtended
      ? { [POSE_INDEX.RIGHT_WRIST]: { x: 0.14, y: 0.02, z: -0.27 } }
      : {}),
  });

  return makePoseFrame(timestampMs, overrides, { worldLandmarks: world });
}

function passSeatedSetup(
  tracker: PunchBagTracker,
  startMs = 0,
  options: { mirrored?: boolean; oneHandOnly?: boolean } = {},
): number {
  let t = startMs;
  const first = tracker.update(seatedGuardPose(t, options));
  assert.equal(first.phase, "awaiting-guard");
  assert.equal(first.gateOk, true);
  t += 100;
  const ready = tracker.update(seatedGuardPose(t, options));
  assert.equal(ready.phase, "ready");
  assert.equal(ready.gateOk, true);
  return t;
}

test("PunchBagTracker works seated with cropped off-screen elbows and scores WYSIWYG bag punches", () => {
  const tracker = new PunchBagTracker();
  let t = passSeatedSetup(tracker, 0);

  // Free-hand sequence: right first, then left, then right, then right again (jab-jab)!
  const sequence: Array<"left" | "right"> = ["right", "left", "right", "right"];
  for (let i = 0; i < sequence.length; i += 1) {
    const hand = sequence[i]!;
    const onset = tracker.update(seatedBagHitPose((t += 40), hand));
    assert.equal(onset.reps, i);
    assert.equal(onset.phase, "punching");
    assert.equal(onset.metrics["wrongHand"], 0);

    const hit = tracker.update(seatedBagHitPose((t += 35), hand));
    assert.equal(hit.reps, i + 1);
    assert.equal(hit.repCompleted, true);
    assert.equal(hit.metrics["lastHitHand"], hand === "left" ? -1 : 1);
    assert.equal(hit.metrics["combo"], i + 1);
    assert.equal(hit.metrics["hitMode"], 1);

    // Pull fist back out of bag retract halo and clear per-hand cooldown.
    tracker.update(seatedGuardPose((t += 180)));
  }
});

test("PunchBagTracker works with only a single visible hand in frame", () => {
  const tracker = new PunchBagTracker();
  let t = passSeatedSetup(tracker, 0, { oneHandOnly: true });

  tracker.update(seatedBagHitPose((t += 40), "left"));
  const hit = tracker.update(seatedBagHitPose((t += 35), "left"));
  assert.equal(hit.reps, 1);
  assert.equal(hit.repCompleted, true);
  assert.equal(hit.gateOk, true);
});

test("resolvePunchFistPoint prefers coherent knuckles over wrist so glove tip hits register", () => {
  const landmarks = createDefaultLandmarks({
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.28, y: 0.78 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.72, y: 0.78 },
    [POSE_INDEX.LEFT_WRIST]: { x: 0.37, y: 0.62 },
    [POSE_INDEX.LEFT_INDEX]: { x: 0.43, y: 0.59 },
    [POSE_INDEX.LEFT_PINKY]: { x: 0.43, y: 0.62 },
  });
  const scale = 0.44 * (4 / 3);
  const fist = resolvePunchFistPoint(landmarks, "left", scale, 4 / 3);
  assert.ok(fist);
  assert.equal(fist.source, "knuckles");
  assert.ok(Math.abs(fist.x - 0.43) < 0.001);

  const box = computePunchBagBox({ x: 0.5, y: 0.78 }, scale, 4 / 3);
  // Knuckles (0.43) are inside hitBox while wrist (0.37) is still outside!
  assert.ok(Math.abs(fist.x - box.centerX) <= box.hitHalfW);
  assert.ok(Math.abs(0.37 - box.centerX) > box.hitHalfW);
});

test("PunchBagTracker accepts straight-at-camera 3D depth jabs without visible elbows", () => {
  const tracker = new PunchBagTracker();
  let t = 0;
  tracker.update(standingGuardPose(t, { use3D: true }));
  const ready = tracker.update(standingGuardPose((t += 100), { use3D: true }));
  assert.equal(ready.phase, "ready");

  // Left straight jab at camera (forwardRatio: 0.25 -> 0.675, delta = 0.425).
  tracker.update(straightForward3DJabPose((t += 40), "left"));
  const hit1 = tracker.update(straightForward3DJabPose((t += 35), "left"));
  assert.equal(hit1.reps, 1);
  assert.equal(hit1.repCompleted, true);
  assert.equal(hit1.metrics["hitMode"], 2);

  // Holding left extended straight forward cannot trigger a second hit.
  const held = tracker.update(straightForward3DJabPose((t += 200), "left"));
  assert.equal(held.reps, 1);
  assert.equal(held.repCompleted, false);

  // Right hand can still jab immediately while left is extended!
  tracker.update(
    straightForward3DJabPose((t += 35), "right", { otherExtended: true }),
  );
  const hit2 = tracker.update(
    straightForward3DJabPose((t += 35), "right", { otherExtended: true }),
  );
  assert.equal(hit2.reps, 2);
  assert.equal(hit2.repCompleted, true);

  // Now both hands are extended -> retracting phase until pulled back.
  const bothExtended = tracker.update(
    straightForward3DJabPose((t += 60), "left", { otherExtended: true }),
  );
  assert.equal(bothExtended.reps, 2);
  assert.equal(bothExtended.phase, "retracting");
  assert.equal(bothExtended.guidance, "punch-retract");
  assert.equal(
    resolveExerciseVisualTone(
      "punch-bag",
      bothExtended.phase,
      bothExtended.gateOk,
      bothExtended.metrics,
    ),
    "return",
  );
});

test("PunchBagTracker enforces anti-cheat: dropped hands, holding in bag, cooldown, and frame gap", () => {
  const tracker = new PunchBagTracker();
  let t = 0;
  tracker.update(standingGuardPose(t, { use3D: false }));
  tracker.update(standingGuardPose((t += 100), { use3D: false }));

  // 1. Both hands dropped down to thighs -> framing / punch-guard-up.
  const dropped = tracker.update(
    makePoseFrame((t += 50), {
      [POSE_INDEX.LEFT_SHOULDER]: { x: 0.4, y: 0.25 },
      [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.6, y: 0.25 },
      [POSE_INDEX.LEFT_WRIST]: { x: 0.36, y: 0.72 },
      [POSE_INDEX.RIGHT_WRIST]: { x: 0.64, y: 0.72 },
    }),
  );
  assert.equal(dropped.phase, "framing");
  assert.equal(dropped.gateOk, false);
  assert.equal(dropped.guidance, "punch-guard-up");
  assert.equal(
    resolveExerciseVisualTone(
      "punch-bag",
      dropped.phase,
      dropped.gateOk,
      dropped.metrics,
    ),
    "warning",
  );

  // 2. Holding both fists parked inside the bag counts at most once per hand until retracted.
  const seated = new PunchBagTracker();
  let s = passSeatedSetup(seated, 0);
  seated.update(seatedBagHitPose((s += 40), "left"));
  const hit1 = seated.update(seatedBagHitPose((s += 35), "left"));
  assert.equal(hit1.reps, 1);

  // Keep left inside bag for 500ms -> zero extra hits.
  for (let k = 0; k < 5; k += 1) {
    const parked = seated.update(seatedBagHitPose((s += 100), "left"));
    assert.equal(parked.reps, 1);
    assert.equal(parked.repCompleted, false);
  }

  // 3. Per-hand cooldown blocks immediate re-trigger within 160ms even if hand flashes out & back.
  seated.update(seatedGuardPose((s += 30)));
  seated.update(seatedBagHitPose((s += 30), "left"));
  const hit2 = seated.update(seatedBagHitPose((s += 35), "left"));
  assert.equal(hit2.reps, 2);

  // Flash out for 30ms and immediately back in (< 160ms cooldown).
  seated.update(seatedGuardPose((s += 30)));
  seated.update(seatedBagHitPose((s += 30), "left"));
  const duringCooldown = seated.update(seatedBagHitPose((s += 35), "left"));
  assert.equal(duringCooldown.reps, 2);
  assert.equal(duringCooldown.repCompleted, false);

  // 4. Frame gap (> 450ms) resets strike debounce so stale onset cannot trigger on resume.
  seated.update(seatedGuardPose((s += 200)));
  const preGap = seated.update(seatedBagHitPose((s += 30), "left"));
  assert.equal(preGap.phase, "punching");
  assert.equal(preGap.reps, 2);

  const postGap = seated.update(seatedBagHitPose((s += 600), "left"));
  assert.equal(postGap.reps, 2);
  assert.equal(postGap.repCompleted, false);
});

test("PunchBagTracker is invariant to mirrored vs unmirrored landmark x-ordering", () => {
  const tracker = new PunchBagTracker();
  let t = passSeatedSetup(tracker, 0, { mirrored: true });

  const sequence: Array<"left" | "right"> = ["left", "right", "left", "right"];
  for (let i = 0; i < sequence.length; i += 1) {
    const hand = sequence[i]!;
    tracker.update(seatedBagHitPose((t += 40), hand, { mirrored: true }));
    const hit = tracker.update(
      seatedBagHitPose((t += 35), hand, { mirrored: true }),
    );
    assert.equal(hit.reps, i + 1);
    assert.equal(hit.repCompleted, true);
    tracker.update(seatedGuardPose((t += 180), { mirrored: true }));
  }
});

test("PunchBag HUD framing guidance never contradicts framing status", () => {
  const missingShoulders = formatSessionGuidance("frame-shoulders", undefined, 0, {
    exerciseId: "punch-bag",
    phase: "framing",
    gateOk: false,
    progress: 0,
    metrics: {},
  });
  assert.match(missingShoulders, /双肩/);
  assert.doesNotMatch(missingShoulders, /左拳/);

  const missingHands = formatSessionGuidance("frame-wrists", undefined, 0, {
    exerciseId: "punch-bag",
    phase: "framing",
    gateOk: false,
    progress: 0,
    metrics: {},
  });
  assert.match(missingHands, /拳头/);
  assert.doesNotMatch(missingHands, /目标左拳/);

  const guardLow = formatSessionGuidance("punch-guard-up", undefined, 0, {
    exerciseId: "punch-bag",
    phase: "framing",
    gateOk: false,
    progress: 0,
    metrics: {},
  });
  assert.match(guardLow, /胸前/);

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
});
