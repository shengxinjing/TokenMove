import assert from "node:assert/strict";
import test from "node:test";
import type { Landmark } from "@mediapipe/tasks-vision";
import { AirShotTracker } from "../src/studio/web/exercises/air-shot.js";
import {
  EXERCISE_CATALOG,
  getExerciseDefinition,
} from "../src/studio/web/exercises/catalog.js";
import { IronShoulderTracker } from "../src/studio/web/exercises/iron-shoulder.js";
import { KamehamehaTracker } from "../src/studio/web/exercises/kamehameha.js";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import { UltramanBeamTracker } from "../src/studio/web/exercises/ultraman-beam.js";
import {
  formatSessionGuidance,
  resolveExerciseVisualTone,
} from "../src/studio/web/hud.js";
import {
  makePoseFrame,
  type LandmarkOverrides,
  type WorldLandmarkOverrides,
} from "./support/pose.js";

function makeWorldHands(overrides: WorldLandmarkOverrides = {}): Landmark[] {
  const points: Landmark[] = Array.from({ length: 33 }, () => ({
    x: 0,
    y: 0,
    z: 0,
    visibility: 0.99,
  }));
  const defaults: Record<number, Landmark> = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: -0.2, y: 0, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.2, y: 0, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_WRIST]: { x: -0.1, y: 0.08, z: -0.05, visibility: 0.99 },
    [POSE_INDEX.RIGHT_WRIST]: { x: -0.06, y: 0.08, z: -0.05, visibility: 0.99 },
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

// ---------------------------------------------------------------------------
// 1. Air Jump Shot ("空气投篮")
// ---------------------------------------------------------------------------

function airShotPocketFrame(
  timestampMs: number,
  options: { croppedElbows?: boolean } = {},
) {
  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_WRIST]: { x: 0.45, y: 0.27, visibility: 0.95 },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.55, y: 0.27, visibility: 0.95 },
    ...(options.croppedElbows
      ? {
          [POSE_INDEX.LEFT_ELBOW]: { x: 0.36, y: 1.12, visibility: 0.1 },
          [POSE_INDEX.RIGHT_ELBOW]: { x: 0.64, y: 1.12, visibility: 0.1 },
        }
      : {
          [POSE_INDEX.LEFT_ELBOW]: { x: 0.4, y: 0.36, visibility: 0.95 },
          [POSE_INDEX.RIGHT_ELBOW]: { x: 0.6, y: 0.36, visibility: 0.95 },
        }),
  };
  return makePoseFrame(timestampMs, overrides);
}

function airShotReleaseFrame(
  timestampMs: number,
  hand: "left" | "right" | "both",
  options: { croppedElbows?: boolean } = {},
) {
  const leftUp = hand === "left" || hand === "both";
  const rightUp = hand === "right" || hand === "both";
  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_WRIST]: leftUp
      ? { x: 0.46, y: 0.06, visibility: 0.95 }
      : { x: 0.44, y: 0.27, visibility: 0.95 },
    [POSE_INDEX.RIGHT_WRIST]: rightUp
      ? { x: 0.54, y: 0.06, visibility: 0.95 }
      : { x: 0.56, y: 0.27, visibility: 0.95 },
    [POSE_INDEX.LEFT_ELBOW]: options.croppedElbows
      ? { x: 0.36, y: 1.12, visibility: 0.1 }
      : leftUp
        ? { x: 0.43, y: 0.19, visibility: 0.95 }
        : { x: 0.4, y: 0.36, visibility: 0.95 },
    [POSE_INDEX.RIGHT_ELBOW]: options.croppedElbows
      ? { x: 0.64, y: 1.12, visibility: 0.1 }
      : rightUp
        ? { x: 0.57, y: 0.19, visibility: 0.95 }
        : { x: 0.6, y: 0.36, visibility: 0.95 },
  };
  return makePoseFrame(timestampMs, overrides);
}

test("AirShotTracker counts one-hand and two-hand jump shots without double-counting and tracks streak", () => {
  const tracker = new AirShotTracker();

  // Initial load in chest pocket
  const load1 = tracker.update(airShotPocketFrame(0));
  assert.equal(load1.phase, "awaiting-load");
  assert.equal(load1.gateOk, true);

  const ready = tracker.update(airShotPocketFrame(90));
  assert.equal(ready.phase, "ready");
  assert.equal(ready.reps, 0);

  // Shot 1: two-handed jump shot must count exactly +1 (never +2)
  const shootStart = tracker.update(airShotReleaseFrame(180, "both"));
  assert.equal(shootStart.phase, "shooting");
  assert.equal(shootStart.repCompleted, false);

  const shot1 = tracker.update(airShotReleaseFrame(270, "both"));
  assert.equal(shot1.repCompleted, true);
  assert.equal(shot1.reps, 1);
  assert.equal(shot1.metrics.streak, 1);
  assert.equal(shot1.phase, "reloading");

  // Holding hands overhead after release must NOT re-trigger
  for (let t = 350; t <= 950; t += 100) {
    const hold = tracker.update(airShotReleaseFrame(t, "both"));
    assert.equal(hold.repCompleted, false);
    assert.equal(hold.reps, 1);
    assert.equal(hold.phase, "reloading");
  }

  // Reload to pocket -> ready -> left-handed shot with cropped elbows
  tracker.update(airShotPocketFrame(1050, { croppedElbows: true }));
  const reloaded = tracker.update(airShotPocketFrame(1150, { croppedElbows: true }));
  assert.equal(reloaded.phase, "ready");

  tracker.update(airShotReleaseFrame(1250, "left", { croppedElbows: true }));
  const shot2 = tracker.update(airShotReleaseFrame(1340, "left", { croppedElbows: true }));
  assert.equal(shot2.repCompleted, true);
  assert.equal(shot2.reps, 2);
  assert.equal(shot2.metrics.streak, 2);

  // Streak expires after >4.5s idle pause before shot 3
  tracker.update(airShotPocketFrame(1800));
  tracker.update(airShotPocketFrame(1900));
  tracker.update(airShotPocketFrame(6000));
  tracker.update(airShotPocketFrame(6100));
  tracker.update(airShotReleaseFrame(6200, "right"));
  const shot3 = tracker.update(airShotReleaseFrame(6290, "right"));
  assert.equal(shot3.repCompleted, true);
  assert.equal(shot3.reps, 3);
  assert.equal(shot3.metrics.streak, 1);
});

test("AirShotTracker rejects shallow lifts below head height and handles gate failures", () => {
  const tracker = new AirShotTracker();
  tracker.update(airShotPocketFrame(0));
  tracker.update(airShotPocketFrame(90));

  // Wrist lifted to shoulder/chin level (y = 0.18, below head y = 0.16)
  for (let t = 180; t <= 480; t += 60) {
    const out = tracker.update(
      makePoseFrame(t, {
        [POSE_INDEX.RIGHT_WRIST]: { x: 0.54, y: 0.18, visibility: 0.95 },
        [POSE_INDEX.LEFT_WRIST]: { x: 0.45, y: 0.27, visibility: 0.95 },
      }),
    );
    assert.equal(out.repCompleted, false);
    assert.equal(out.reps, 0);
  }

  // Missing pose fails gate cleanly
  const noPose = tracker.update({
    landmarks: null,
    worldLandmarks: null,
    timestampMs: 560,
    aspectRatio: 1,
  });
  assert.equal(noPose.gateOk, false);
  assert.equal(noPose.guidance, "no-pose");
});

// ---------------------------------------------------------------------------
// 2. Iron Shoulder Pop ("铁山靠": shoulders pop UP then drive DOWN)
// ---------------------------------------------------------------------------

function ironShoulderFrame(
  timestampMs: number,
  leftDy = 0,
  rightDy = leftDy,
  options: { hideFace?: boolean } = {},
) {
  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.4, y: 0.25 + leftDy, visibility: 0.95 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.6, y: 0.25 + rightDy, visibility: 0.95 },
  };
  if (options.hideFace) {
    overrides[POSE_INDEX.NOSE] = { x: 0.5, y: 0.16, visibility: 0.05 };
    overrides[POSE_INDEX.LEFT_EAR] = { x: 0.46, y: 0.16, visibility: 0.05 };
    overrides[POSE_INDEX.RIGHT_EAR] = { x: 0.54, y: 0.16, visibility: 0.05 };
    overrides[POSE_INDEX.LEFT_EYE] = { x: 0.48, y: 0.15, visibility: 0.05 };
    overrides[POSE_INDEX.RIGHT_EYE] = { x: 0.52, y: 0.15, visibility: 0.05 };
  }
  return makePoseFrame(timestampMs, overrides);
}

function calibrateIronShoulder(
  tracker: IronShoulderTracker,
  startMs = 0,
  options: { hideFace?: boolean } = {},
): number {
  let t = startMs;
  for (let i = 0; i <= 6; i += 1) {
    const out = tracker.update(ironShoulderFrame(t, 0, 0, options));
    if (out.phase === "ready") {
      return t;
    }
    t += 65;
  }
  throw new Error("IronShoulderTracker did not finish calibration");
}

test("IronShoulderTracker scores up-then-down pops (double and single shoulder) and resists false triggers", () => {
  const tracker = new IronShoulderTracker();
  let t = calibrateIronShoulder(tracker, 0);

  // Anti-cheat 1: dropping straight DOWN without popping UP first must NOT count
  for (let i = 0; i < 4; i += 1) {
    t += 50;
    const dropOnly = tracker.update(ironShoulderFrame(t, 0.025, 0.025));
    assert.equal(dropOnly.repCompleted, false);
    assert.equal(dropOnly.reps, 0);
    assert.equal(dropOnly.phase, "ready");
  }

  // Return to neutral, then Rep 1: both shoulders pop UP (dy = -0.028 -> lift +0.14)
  t += 50;
  tracker.update(ironShoulderFrame(t, 0, 0));
  t += 50;
  const upStart = tracker.update(ironShoulderFrame(t, -0.028, -0.028));
  assert.equal(upStart.phase, "pop-up");
  assert.equal(upStart.repCompleted, false);

  t += 50;
  const peaked = tracker.update(ironShoulderFrame(t, -0.028, -0.028));
  assert.equal(peaked.phase, "drop-down");
  assert.equal(peaked.guidance, "iron-shoulder-down");
  assert.equal(peaked.repCompleted, false);

  // Holding at the UP peak without dropping down must NOT count
  for (let i = 0; i < 4; i += 1) {
    t += 60;
    const holdUp = tracker.update(ironShoulderFrame(t, -0.028, -0.028));
    assert.equal(holdUp.repCompleted, false);
    assert.equal(holdUp.reps, 0);
    assert.equal(holdUp.phase, "drop-down");
  }

  // Drive both shoulders DOWN past baseline (dy = +0.015 -> downDepth 0.075, travel 0.215) -> +1!
  t += 50;
  tracker.update(ironShoulderFrame(t, 0.015, 0.015));
  t += 50;
  const rep1 = tracker.update(ironShoulderFrame(t, 0.015, 0.015));
  assert.equal(rep1.repCompleted, true);
  assert.equal(rep1.reps, 1);
  assert.equal(rep1.metrics.combo, 1);
  assert.equal(rep1.phase, "ready");

  // Staying slumped at the bottom must NOT double-count
  for (let i = 0; i < 5; i += 1) {
    t += 70;
    const slumped = tracker.update(ironShoulderFrame(t, 0.018, 0.018));
    assert.equal(slumped.repCompleted, false);
    assert.equal(slumped.reps, 1);
  }

  // Rep 2: single-shoulder tilted pop (right shoulder pops UP high while left dips slightly)
  t += 120;
  tracker.update(ironShoulderFrame(t, 0.008, -0.034));
  t += 50;
  const singlePeak = tracker.update(ironShoulderFrame(t, 0.008, -0.034));
  assert.equal(singlePeak.phase, "drop-down");
  assert.equal(singlePeak.repCompleted, false);

  // Anti-cheat 2: holding that static tilted pose (right UP, left DOWN) must NOT score DOWN!
  for (let i = 0; i < 4; i += 1) {
    t += 60;
    const staticTilt = tracker.update(ironShoulderFrame(t, 0.016, -0.034));
    assert.equal(staticTilt.repCompleted, false);
    assert.equal(staticTilt.reps, 1);
    assert.equal(staticTilt.phase, "drop-down");
  }

  // Now slam that right shoulder DOWN (dy = +0.014) -> scores Rep 2 + combo x2!
  t += 50;
  tracker.update(ironShoulderFrame(t, 0.002, 0.014));
  t += 50;
  const rep2 = tracker.update(ironShoulderFrame(t, 0.002, 0.014));
  assert.equal(rep2.repCompleted, true);
  assert.equal(rep2.reps, 2);
  assert.equal(rep2.metrics.combo, 2);
});

test("IronShoulderTracker works in angled/back-turned stance without frontal face landmarks", () => {
  const tracker = new IronShoulderTracker();
  let t = calibrateIronShoulder(tracker, 0, { hideFace: true });

  t += 50;
  tracker.update(ironShoulderFrame(t, -0.028, -0.028, { hideFace: true }));
  t += 50;
  const up = tracker.update(ironShoulderFrame(t, -0.028, -0.028, { hideFace: true }));
  assert.equal(up.gateOk, true);
  assert.equal(up.phase, "drop-down");

  t += 50;
  tracker.update(ironShoulderFrame(t, 0.014, 0.014, { hideFace: true }));
  t += 50;
  const rep = tracker.update(ironShoulderFrame(t, 0.014, 0.014, { hideFace: true }));
  assert.equal(rep.repCompleted, true);
  assert.equal(rep.reps, 1);
});

// ---------------------------------------------------------------------------
// 3. Kamehameha ("龟派气功")
// ---------------------------------------------------------------------------

function kamehamehaHandsFrame(
  timestampMs: number,
  leftWrist: { x: number; y: number },
  rightWrist: { x: number; y: number },
  worldLandmarks: Landmark[] | null = null,
) {
  return makePoseFrame(
    timestampMs,
    {
      [POSE_INDEX.LEFT_WRIST]: { ...leftWrist, visibility: 0.95 },
      [POSE_INDEX.RIGHT_WRIST]: { ...rightWrist, visibility: 0.95 },
    },
    { worldLandmarks },
  );
}

test("KamehamehaTracker charges on either side and blasts via 2D sweep or 3D forward thrust", () => {
  const tracker = new KamehamehaTracker();

  // Anti-cheat: hands cupped in dead center do not charge
  const centerOut = tracker.update(
    kamehamehaHandsFrame(0, { x: 0.49, y: 0.34 }, { x: 0.51, y: 0.34 }),
  );
  assert.equal(centerOut.phase, "ready");

  // 1. Charge on screen-left (raw X ~ 0.59 -> mirrored screen offset -0.45)
  const c1 = tracker.update(
    kamehamehaHandsFrame(100, { x: 0.58, y: 0.34 }, { x: 0.6, y: 0.34 }),
  );
  assert.equal(c1.phase, "charging");
  const charged = tracker.update(
    kamehamehaHandsFrame(360, { x: 0.58, y: 0.34 }, { x: 0.6, y: 0.34 }),
  );
  assert.equal(charged.phase, "charged");
  assert.equal(charged.metrics.chargeSide, -1);

  // 2D sweep blast across toward screen-right (raw X ~ 0.44 -> screen offset +0.30)
  tracker.update(
    kamehamehaHandsFrame(420, { x: 0.42, y: 0.3 }, { x: 0.46, y: 0.3 }),
  );
  const blast1 = tracker.update(
    kamehamehaHandsFrame(470, { x: 0.42, y: 0.3 }, { x: 0.46, y: 0.3 }),
  );
  assert.equal(blast1.repCompleted, true);
  assert.equal(blast1.reps, 1);
  assert.equal(blast1.phase, "firing");

  // Staying extended through cooldown must NOT double-count
  for (let t = 550; t <= 1100; t += 100) {
    const after = tracker.update(
      kamehamehaHandsFrame(t, { x: 0.42, y: 0.3 }, { x: 0.46, y: 0.3 }),
    );
    assert.equal(after.repCompleted, false);
    assert.equal(after.reps, 1);
  }

  // 2. Charge on screen-right with 3D world landmarks -> thrust straight at camera!
  const worldBack = makeWorldHands({
    [POSE_INDEX.LEFT_WRIST]: { x: 0.08, y: 0.08, z: -0.04 },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.12, y: 0.08, z: -0.04 },
  });
  tracker.update(
    kamehamehaHandsFrame(1200, { x: 0.4, y: 0.34 }, { x: 0.42, y: 0.34 }, worldBack),
  );
  const charged2 = tracker.update(
    kamehamehaHandsFrame(1460, { x: 0.4, y: 0.34 }, { x: 0.42, y: 0.34 }, worldBack),
  );
  assert.equal(charged2.phase, "charged");
  assert.equal(charged2.metrics.chargeSide, 1);

  // Small 2D inward shift (delta = 0.20, below 2D 0.36) + strong 3D forward Z thrust
  const worldThrust = makeWorldHands({
    [POSE_INDEX.LEFT_WRIST]: { x: 0.02, y: 0.05, z: -0.26 },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.06, y: 0.05, z: -0.26 },
  });
  tracker.update(
    kamehamehaHandsFrame(1520, { x: 0.44, y: 0.31 }, { x: 0.46, y: 0.31 }, worldThrust),
  );
  const blast2 = tracker.update(
    kamehamehaHandsFrame(1570, { x: 0.44, y: 0.31 }, { x: 0.46, y: 0.31 }, worldThrust),
  );
  assert.equal(blast2.repCompleted, true);
  assert.equal(blast2.reps, 2);
});

// ---------------------------------------------------------------------------
// 4. Ultraman Spacium Beam ("奥特曼光线")
// ---------------------------------------------------------------------------

function ultramanSpreadFrame(timestampMs: number) {
  return makePoseFrame(timestampMs, {
    [POSE_INDEX.LEFT_ELBOW]: { x: 0.32, y: 0.28, visibility: 0.95 },
    [POSE_INDEX.LEFT_WRIST]: { x: 0.22, y: 0.26, visibility: 0.95 },
    [POSE_INDEX.RIGHT_ELBOW]: { x: 0.68, y: 0.28, visibility: 0.95 },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.78, y: 0.26, visibility: 0.95 },
  });
}

function ultramanCrossFrame(
  timestampMs: number,
  verticalArm: "right" | "left",
) {
  if (verticalArm === "right") {
    return makePoseFrame(timestampMs, {
      [POSE_INDEX.RIGHT_ELBOW]: { x: 0.52, y: 0.36, visibility: 0.95 },
      [POSE_INDEX.RIGHT_WRIST]: { x: 0.52, y: 0.2, visibility: 0.95 },
      [POSE_INDEX.LEFT_ELBOW]: { x: 0.4, y: 0.3, visibility: 0.95 },
      [POSE_INDEX.LEFT_WRIST]: { x: 0.51, y: 0.3, visibility: 0.95 },
    });
  }
  return makePoseFrame(timestampMs, {
    [POSE_INDEX.LEFT_ELBOW]: { x: 0.48, y: 0.36, visibility: 0.95 },
    [POSE_INDEX.LEFT_WRIST]: { x: 0.48, y: 0.2, visibility: 0.95 },
    [POSE_INDEX.RIGHT_ELBOW]: { x: 0.6, y: 0.3, visibility: 0.95 },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.49, y: 0.3, visibility: 0.95 },
  });
}

test("UltramanBeamTracker requires arm spread charge before '+' cross and accepts both handednesses", () => {
  const tracker = new UltramanBeamTracker();

  // Anti-cheat: forming "+" cross immediately without spreading arms first must NOT fire
  for (let t = 0; t <= 300; t += 75) {
    const uncharged = tracker.update(ultramanCrossFrame(t, "right"));
    assert.equal(uncharged.repCompleted, false);
    assert.equal(uncharged.reps, 0);
    assert.equal(uncharged.phase, "ready");
  }

  // Step 1: Spread arms wide to charge
  const charging = tracker.update(ultramanSpreadFrame(400));
  assert.equal(charging.phase, "charging");
  const charged = tracker.update(ultramanSpreadFrame(540));
  assert.equal(charged.phase, "charged");

  // Anti-cheat: parallel vertical forearms (not a "+" cross) must NOT fire
  const parallel = tracker.update(
    makePoseFrame(620, {
      [POSE_INDEX.LEFT_ELBOW]: { x: 0.44, y: 0.36 },
      [POSE_INDEX.LEFT_WRIST]: { x: 0.44, y: 0.2 },
      [POSE_INDEX.RIGHT_ELBOW]: { x: 0.56, y: 0.36 },
      [POSE_INDEX.RIGHT_WRIST]: { x: 0.56, y: 0.2 },
    }),
  );
  assert.equal(parallel.phase, "charged");
  assert.equal(parallel.repCompleted, false);

  // Step 2: Right-vertical "+" cross fires Beam #1
  const crossing1 = tracker.update(ultramanCrossFrame(700, "right"));
  assert.equal(crossing1.phase, "crossing");
  const fire1 = tracker.update(ultramanCrossFrame(850, "right"));
  assert.equal(fire1.repCompleted, true);
  assert.equal(fire1.reps, 1);
  assert.equal(fire1.phase, "firing");

  // Holding cross pose through and past cooldown must NOT re-fire without re-spreading
  for (let t = 950; t <= 1450; t += 100) {
    const hold = tracker.update(ultramanCrossFrame(t, "right"));
    assert.equal(hold.repCompleted, false);
    assert.equal(hold.reps, 1);
  }

  // Beam #2 using opposite handedness (left-vertical "+" cross)
  tracker.update(ultramanSpreadFrame(1550));
  const charged2 = tracker.update(ultramanSpreadFrame(1690));
  assert.equal(charged2.phase, "charged");

  tracker.update(ultramanCrossFrame(1780, "left"));
  const fire2 = tracker.update(ultramanCrossFrame(1930, "left"));
  assert.equal(fire2.repCompleted, true);
  assert.equal(fire2.reps, 2);
});

// ---------------------------------------------------------------------------
// 5. Catalog, HUD tones & dynamic guidance integration
// ---------------------------------------------------------------------------

test("Active fun exercises are registered under category 'fun' with HUD tones and guidance", () => {
  const activeFunIds = ["air-shot", "iron-shoulder"] as const;

  const funCatalog = EXERCISE_CATALOG.filter((ex) => ex.category === "fun");
  assert.deepEqual(
    funCatalog.map((ex) => ex.id),
    [...activeFunIds],
  );

  for (const id of activeFunIds) {
    const def = getExerciseDefinition(id);
    assert.equal(def.category, "fun");
    const tracker = def.createTracker();
    assert.equal(tracker.id, id);
  }

  assert.equal(
    EXERCISE_CATALOG.some((ex) => ex.id === "kamehameha" || ex.id === "ultraman-beam"),
    false,
  );

  assert.equal(resolveExerciseVisualTone("air-shot", "awaiting-load", true), "calibrating");
  assert.equal(
    resolveExerciseVisualTone("air-shot", "shooting", true, { shotProgress: 0.92 }),
    "success",
  );
  assert.equal(resolveExerciseVisualTone("air-shot", "reloading", true), "return");

  assert.equal(resolveExerciseVisualTone("iron-shoulder", "calibrating", true), "calibrating");
  assert.equal(
    resolveExerciseVisualTone("iron-shoulder", "pop-up", true, { upProgress: 0.85 }),
    "success",
  );
  assert.equal(resolveExerciseVisualTone("iron-shoulder", "drop-down", true), "return");

  assert.equal(resolveExerciseVisualTone("kamehameha", "charging", true), "calibrating");
  assert.equal(resolveExerciseVisualTone("kamehameha", "charged", true), "success");
  assert.equal(resolveExerciseVisualTone("kamehameha", "cooldown", true), "return");

  assert.equal(resolveExerciseVisualTone("ultraman-beam", "charging", true), "calibrating");
  assert.equal(resolveExerciseVisualTone("ultraman-beam", "crossing", true), "success");
  assert.equal(resolveExerciseVisualTone("ultraman-beam", "cooldown", true), "return");

  const zhShot = formatSessionGuidance(
    "air-shot-shoot",
    undefined,
    3,
    {
      exerciseId: "air-shot",
      phase: "ready",
      gateOk: true,
      progress: 0.1,
      metrics: { streak: 3 },
    },
    "zh",
  );
  assert.match(zhShot, /3/);

  const enKame = formatSessionGuidance(
    "kamehameha-blast",
    undefined,
    1,
    {
      exerciseId: "kamehameha",
      phase: "charged",
      gateOk: true,
      progress: 0.6,
      metrics: { chargeSide: -1 },
    },
    "en",
  );
  assert.match(enKame, /right/i);
});
