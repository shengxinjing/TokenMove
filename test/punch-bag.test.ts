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

    // Pull fist back out of bag retract halo, hold guard briefly, and clear per-hand cooldown.
    tracker.update(seatedGuardPose((t += 200)));
    tracker.update(seatedGuardPose((t += 65)));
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

  // 3. Per-hand cooldown & retraction dwell block immediate re-trigger on a brief flash out & back.
  seated.update(seatedGuardPose((s += 30)));
  seated.update(seatedGuardPose((s += 60)));
  seated.update(seatedBagHitPose((s += 30), "left"));
  const hit2 = seated.update(seatedBagHitPose((s += 35), "left"));
  assert.equal(hit2.reps, 2);

  // Flash out for 30ms and immediately back in (< 250ms cooldown & < 50ms retract hold).
  seated.update(seatedGuardPose((s += 30)));
  seated.update(seatedBagHitPose((s += 30), "left"));
  const duringCooldown = seated.update(seatedBagHitPose((s += 35), "left"));
  assert.equal(duringCooldown.reps, 2);
  assert.equal(duringCooldown.repCompleted, false);

  // Single-frame guard glitch even AFTER cooldown expires (< 50ms retract hold) cannot re-arm.
  seated.update(seatedGuardPose((s += 260)));
  seated.update(seatedBagHitPose((s += 30), "left"));
  const singleFrameGlitch = seated.update(seatedBagHitPose((s += 35), "left"));
  assert.equal(singleFrameGlitch.reps, 2);
  assert.equal(singleFrameGlitch.repCompleted, false);

  // 4. Frame gap (> 450ms) resets strike debounce so stale onset cannot trigger on resume.
  seated.update(seatedGuardPose((s += 200)));
  seated.update(seatedGuardPose((s += 65)));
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

test("PunchBagTracker never double-counts a single punch across 2D and 3D modes", () => {
  // Case A: 2D hit while fist remains inside bag, followed by 3D forward extension / Z jitter.
  const trackerA = new PunchBagTracker();
  let t = 0;
  trackerA.update(standingGuardPose(t, { use3D: true }));
  trackerA.update(standingGuardPose((t += 100), { use3D: true }));

  const hit2DFrame = (ts: number, wristZ: number, elbowX = -0.22) =>
    makePoseFrame(
      ts,
      {
        [POSE_INDEX.LEFT_SHOULDER]: { x: 0.4, y: 0.25 },
        [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.6, y: 0.25 },
        [POSE_INDEX.LEFT_WRIST]: { x: 0.49, y: 0.23 },
        [POSE_INDEX.RIGHT_WRIST]: { x: 0.63, y: 0.3 },
      },
      {
        worldLandmarks: makeWorldArms({
          [POSE_INDEX.LEFT_ELBOW]: { x: elbowX, y: 0.04, z: wristZ * 0.5 },
          [POSE_INDEX.LEFT_WRIST]: { x: -0.05, y: 0.0, z: wristZ },
        }),
      },
    );

  // Land 2D hit with shallow Z (forwardRatio = 0.30).
  trackerA.update(hit2DFrame((t += 40), -0.12));
  const hit1 = trackerA.update(hit2DFrame((t += 35), -0.12));
  assert.equal(hit1.reps, 1);
  assert.equal(hit1.metrics["hitMode"], 1);

  // Fist stays inside bag while cooldown passes and arm finishes extending forward in Z.
  trackerA.update(hit2DFrame((t += 180), -0.12));
  trackerA.update(hit2DFrame((t += 40), -0.28, -0.13));
  const followThrough = trackerA.update(hit2DFrame((t += 40), -0.3, -0.12));
  assert.equal(followThrough.reps, 1);
  assert.equal(followThrough.repCompleted, false);

  // Case B: 3D jab peaks at forwardRatio=0.85, dips by 0.17 to 0.68 (still extended!), then bounces to 0.86.
  const trackerB = new PunchBagTracker();
  let s = 0;
  trackerB.update(standingGuardPose(s, { use3D: true }));
  trackerB.update(standingGuardPose((s += 100), { use3D: true }));

  const jab3DAtZ = (ts: number, wristZ: number, wristX = 0.39) =>
    makePoseFrame(
      ts,
      {
        [POSE_INDEX.LEFT_SHOULDER]: { x: 0.4, y: 0.25 },
        [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.6, y: 0.25 },
        [POSE_INDEX.LEFT_WRIST]: { x: wristX, y: 0.29 },
        [POSE_INDEX.RIGHT_WRIST]: { x: 0.64, y: 0.29 },
      },
      {
        worldLandmarks: makeWorldArms({
          [POSE_INDEX.LEFT_ELBOW]: { x: -0.2, y: 0.12, z: -0.1, visibility: 0.1 },
          [POSE_INDEX.LEFT_WRIST]: { x: -0.14, y: 0.02, z: wristZ },
        }),
      },
    );

  trackerB.update(jab3DAtZ((s += 40), -0.34));
  const hit3D = trackerB.update(jab3DAtZ((s += 35), -0.34)); // forwardRatio = 0.85
  assert.equal(hit3D.reps, 1);
  assert.equal(hit3D.metrics["hitMode"], 2);

  // Z jitters down to 0.68 (-0.272) while still extended, then bounces back to 0.86 (-0.344).
  trackerB.update(jab3DAtZ((s += 200), -0.272));
  trackerB.update(jab3DAtZ((s += 60), -0.272));
  trackerB.update(jab3DAtZ((s += 40), -0.344));
  const jitterBounce = trackerB.update(jab3DAtZ((s += 40), -0.344));
  assert.equal(jitterBounce.reps, 1);
  assert.equal(jitterBounce.repCompleted, false);

  // Drifting into 2D hitBox while still extended in Z also cannot score a second time.
  trackerB.update(jab3DAtZ((s += 40), -0.272, 0.5));
  const drift2D = trackerB.update(jab3DAtZ((s += 40), -0.272, 0.5));
  assert.equal(drift2D.reps, 1);
  assert.equal(drift2D.repCompleted, false);
});

test("PunchBagTracker never double-counts cross-punch far-side or top overshoot on pullback", () => {
  for (const mirrored of [false, true]) {
    const side = mirrored ? 1 : -1;
    const tracker = new PunchBagTracker();
    let t = passSeatedSetup(tracker, 0, { mirrored });

    // Punch left hand into bag center -> counts once.
    tracker.update(seatedBagHitPose((t += 40), "left", { mirrored }));
    const hit = tracker.update(seatedBagHitPose((t += 35), "left", { mirrored }));
    assert.equal(hit.reps, 1);

    // Follow-through overshoots past the FAR side of the bag (toward right shoulder).
    const farOvershoot = (ts: number) =>
      makePoseFrame(
        ts,
        {
          [POSE_INDEX.LEFT_SHOULDER]: { x: 0.5 + side * 0.22, y: 0.78, visibility: 0.85 },
          [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.5 - side * 0.22, y: 0.78, visibility: 0.85 },
          [POSE_INDEX.LEFT_WRIST]: { x: 0.5 - side * 0.16, y: 0.62, visibility: 0.9 },
          [POSE_INDEX.LEFT_INDEX]: { x: 0.5 - side * 0.18, y: 0.59, visibility: 0.9 },
          [POSE_INDEX.LEFT_PINKY]: { x: 0.5 - side * 0.17, y: 0.6, visibility: 0.88 },
          [POSE_INDEX.RIGHT_WRIST]: { x: 0.5 - side * 0.22, y: 0.68, visibility: 0.9 },
          [POSE_INDEX.RIGHT_INDEX]: { x: 0.5 - side * 0.2, y: 0.62, visibility: 0.88 },
          [POSE_INDEX.RIGHT_PINKY]: { x: 0.5 - side * 0.22, y: 0.63, visibility: 0.86 },
        },
        { aspectRatio: 4 / 3 },
      );

    tracker.update(farOvershoot((t += 220)));
    tracker.update(farOvershoot((t += 80)));

    // Pull fist back through the bag on the return trip to guard -> must NOT count again.
    tracker.update(seatedBagHitPose((t += 40), "left", { mirrored }));
    const pullback = tracker.update(
      seatedBagHitPose((t += 40), "left", { mirrored }),
    );
    assert.equal(pullback.reps, 1);
    assert.equal(pullback.repCompleted, false);

    // High overshoot above top of bag and drop back through bag -> must NOT count again.
    const topOvershoot = (ts: number) =>
      makePoseFrame(
        ts,
        {
          [POSE_INDEX.LEFT_SHOULDER]: { x: 0.5 + side * 0.22, y: 0.78, visibility: 0.85 },
          [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.5 - side * 0.22, y: 0.78, visibility: 0.85 },
          [POSE_INDEX.LEFT_WRIST]: { x: 0.5, y: 0.3, visibility: 0.9 },
          [POSE_INDEX.LEFT_INDEX]: { x: 0.5, y: 0.28, visibility: 0.9 },
          [POSE_INDEX.LEFT_PINKY]: { x: 0.51, y: 0.29, visibility: 0.88 },
          [POSE_INDEX.RIGHT_WRIST]: { x: 0.5 - side * 0.22, y: 0.68, visibility: 0.9 },
          [POSE_INDEX.RIGHT_INDEX]: { x: 0.5 - side * 0.2, y: 0.62, visibility: 0.88 },
          [POSE_INDEX.RIGHT_PINKY]: { x: 0.5 - side * 0.22, y: 0.63, visibility: 0.86 },
        },
        { aspectRatio: 4 / 3 },
      );

    tracker.update(topOvershoot((t += 220)));
    tracker.update(topOvershoot((t += 80)));
    tracker.update(seatedBagHitPose((t += 40), "left", { mirrored }));
    const dropBack = tracker.update(
      seatedBagHitPose((t += 40), "left", { mirrored }),
    );
    assert.equal(dropBack.reps, 1);
    assert.equal(dropBack.repCompleted, false);

    // Properly pulling back to own-side guard and holding re-arms for Punch #2.
    tracker.update(seatedGuardPose((t += 220), { mirrored }));
    tracker.update(seatedGuardPose((t += 70), { mirrored }));
    tracker.update(seatedBagHitPose((t += 40), "left", { mirrored }));
    const hit2 = tracker.update(seatedBagHitPose((t += 35), "left", { mirrored }));
    assert.equal(hit2.reps, 2);
    assert.equal(hit2.repCompleted, true);
  }
});

test("PunchBagTracker ignores motion-blur knuckle-to-wrist fallback jumps while fist stays near bag", () => {
  const tracker = new PunchBagTracker();
  let t = passSeatedSetup(tracker, 0);

  const knuckleHit = (ts: number, fingersVisible: boolean) =>
    makePoseFrame(
      ts,
      {
        [POSE_INDEX.LEFT_SHOULDER]: { x: 0.28, y: 0.78, visibility: 0.85 },
        [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.72, y: 0.78, visibility: 0.85 },
        // Wrist is outside retractBox (0.37) while knuckles are inside hitBox (0.43).
        [POSE_INDEX.LEFT_WRIST]: { x: 0.37, y: 0.62, visibility: 0.9 },
        [POSE_INDEX.LEFT_INDEX]: {
          x: 0.43,
          y: 0.59,
          visibility: fingersVisible ? 0.9 : 0.05,
        },
        [POSE_INDEX.LEFT_PINKY]: {
          x: 0.43,
          y: 0.62,
          visibility: fingersVisible ? 0.88 : 0.05,
        },
        [POSE_INDEX.RIGHT_WRIST]: { x: 0.72, y: 0.68, visibility: 0.9 },
        [POSE_INDEX.RIGHT_INDEX]: { x: 0.7, y: 0.62, visibility: 0.88 },
        [POSE_INDEX.RIGHT_PINKY]: { x: 0.72, y: 0.63, visibility: 0.86 },
      },
      { aspectRatio: 4 / 3 },
    );

  tracker.update(knuckleHit((t += 40), true));
  const hit1 = tracker.update(knuckleHit((t += 35), true));
  assert.equal(hit1.reps, 1);

  // Motion blur hides fingers for 2 frames after cooldown, falling back to wrist cuff (0.37).
  tracker.update(knuckleHit((t += 220), false));
  tracker.update(knuckleHit((t += 80), false));

  // Fingers reappear inside hitBox -> must NOT count a second hit from the same punch.
  tracker.update(knuckleHit((t += 35), true));
  const afterBlur = tracker.update(knuckleHit((t += 35), true));
  assert.equal(afterBlur.reps, 1);
  assert.equal(afterBlur.repCompleted, false);
});

test("PunchBagTracker prevents simultaneous dual-hand and L/R-swap double counts while keeping fast 1-2 combos responsive", () => {
  // Case A: Both hands hit bag simultaneously -> counts ONCE, not twice across consecutive frames.
  const trackerA = new PunchBagTracker();
  let t = passSeatedSetup(trackerA, 0);

  trackerA.update(seatedBagHitPose((t += 40), "left", { keepOtherInBag: true }));
  const dualHit = trackerA.update(
    seatedBagHitPose((t += 35), "left", { keepOtherInBag: true }),
  );
  assert.equal(dualHit.reps, 1);
  const nextFrame = trackerA.update(
    seatedBagHitPose((t += 33), "left", { keepOtherInBag: true }),
  );
  assert.equal(nextFrame.reps, 1);
  assert.equal(nextFrame.repCompleted, false);

  // Case B: MediaPipe briefly swaps L/R hands right after left lands.
  const trackerB = new PunchBagTracker();
  let s = passSeatedSetup(trackerB, 0);

  trackerB.update(seatedBagHitPose((s += 40), "left"));
  const leftHit = trackerB.update(seatedBagHitPose((s += 35), "left"));
  assert.equal(leftHit.reps, 1);

  // 33ms & 66ms later, MediaPipe mistakenly labels the extended punch as RIGHT hand.
  trackerB.update(seatedBagHitPose((s += 33), "right"));
  const swapGlitch = trackerB.update(seatedBagHitPose((s += 33), "right"));
  assert.equal(swapGlitch.reps, 1);
  assert.equal(swapGlitch.repCompleted, false);

  // Case C: Real fast alternating 1-2-1-2 combo (~180ms between impacts at ~30fps) scores cleanly.
  const trackerC = new PunchBagTracker();
  let u = passSeatedSetup(trackerC, 0);
  const combo: Array<"left" | "right"> = ["left", "right", "left", "right"];
  for (let i = 0; i < combo.length; i += 1) {
    const hand = combo[i]!;
    // Intermediate guard frame as previous hand returns and next hand launches.
    trackerC.update(seatedGuardPose((u += 80)));
    trackerC.update(seatedBagHitPose((u += 65), hand));
    const landed = trackerC.update(seatedBagHitPose((u += 35), hand));
    assert.equal(landed.reps, i + 1);
    assert.equal(landed.repCompleted, true);
  }
});
