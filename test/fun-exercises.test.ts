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
// 2. Iron Shoulder ("铁山靠": shoulders pop UP then strike SCREEN RIGHT)
// ---------------------------------------------------------------------------

interface IronShoulderFrameParams {
  screenDx?: number;
  screenLeftDy?: number;
  screenRightDy?: number;
  hideFace?: boolean;
  mirrored?: boolean;
}

function ironShoulderFrame(
  timestampMs: number,
  params: IronShoulderFrameParams = {},
) {
  const {
    screenDx = 0,
    screenLeftDy = 0,
    screenRightDy = screenLeftDy,
    hideFace = false,
    mirrored = true,
  } = params;

  // Under mirrored front camera (default), raw x=0.4 maps to screen-right (0.6)
  // and raw x=0.6 maps to screen-left (0.4); moving screen-right decreases raw x.
  const rawDx = mirrored ? -screenDx : screenDx;
  const leftShoulderDy = mirrored ? screenRightDy : screenLeftDy;
  const rightShoulderDy = mirrored ? screenLeftDy : screenRightDy;

  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: {
      x: 0.4 + rawDx,
      y: 0.25 + leftShoulderDy,
      visibility: 0.95,
    },
    [POSE_INDEX.RIGHT_SHOULDER]: {
      x: 0.6 + rawDx,
      y: 0.25 + rightShoulderDy,
      visibility: 0.95,
    },
  };
  if (hideFace) {
    overrides[POSE_INDEX.NOSE] = { x: 0.5, y: 0.16, visibility: 0.05 };
    overrides[POSE_INDEX.LEFT_EAR] = { x: 0.46, y: 0.16, visibility: 0.05 };
    overrides[POSE_INDEX.RIGHT_EAR] = { x: 0.54, y: 0.16, visibility: 0.05 };
    overrides[POSE_INDEX.LEFT_EYE] = { x: 0.48, y: 0.15, visibility: 0.05 };
    overrides[POSE_INDEX.RIGHT_EYE] = { x: 0.52, y: 0.15, visibility: 0.05 };
  }
  return {
    ...makePoseFrame(timestampMs, overrides),
    mirrored,
  };
}

function calibrateIronShoulder(
  tracker: IronShoulderTracker,
  startMs = 0,
  options: { hideFace?: boolean; mirrored?: boolean } = {},
): number {
  let t = startMs;
  for (let i = 0; i <= 6; i += 1) {
    const out = tracker.update(ironShoulderFrame(t, options));
    if (out.phase === "ready") {
      return t;
    }
    t += 65;
  }
  throw new Error("IronShoulderTracker did not finish calibration");
}

test("IronShoulderTracker scores up-then-right strikes, rejects leftward strikes, and resists false triggers", () => {
  const tracker = new IronShoulderTracker();
  let t = calibrateIronShoulder(tracker, 0);

  // Anti-cheat 1: striking straight RIGHT without popping UP first must NOT count
  for (let i = 0; i < 4; i += 1) {
    t += 50;
    const rightOnly = tracker.update(
      ironShoulderFrame(t, { screenDx: 0.038, screenLeftDy: -0.004, screenRightDy: 0.01 }),
    );
    assert.equal(rightOnly.repCompleted, false);
    assert.equal(rightOnly.reps, 0);
    assert.equal(rightOnly.phase, "ready");
  }

  // Return to neutral, then Rep 1: both shoulders pop UP (dy = -0.024 -> lift +0.12)
  t += 50;
  tracker.update(ironShoulderFrame(t));
  t += 50;
  const upStart = tracker.update(
    ironShoulderFrame(t, { screenLeftDy: -0.024, screenRightDy: -0.024 }),
  );
  assert.equal(upStart.phase, "pop-up");
  assert.equal(upStart.repCompleted, false);

  t += 50;
  const peaked = tracker.update(
    ironShoulderFrame(t, { screenLeftDy: -0.024, screenRightDy: -0.024 }),
  );
  assert.equal(peaked.phase, "strike-right");
  assert.equal(peaked.guidance, "iron-shoulder-right");
  assert.equal(peaked.repCompleted, false);

  // Anti-cheat 2: holding at the UP peak must NOT count
  for (let i = 0; i < 3; i += 1) {
    t += 60;
    const holdUp = tracker.update(
      ironShoulderFrame(t, { screenLeftDy: -0.024, screenRightDy: -0.024 }),
    );
    assert.equal(holdUp.repCompleted, false);
    assert.equal(holdUp.reps, 0);
    assert.equal(holdUp.phase, "strike-right");
  }

  // Anti-cheat 3: dropping straight DOWN vertically with zero rightward drive must NOT count
  for (let i = 0; i < 3; i += 1) {
    t += 50;
    const dropStraight = tracker.update(
      ironShoulderFrame(t, { screenDx: 0, screenLeftDy: 0.012, screenRightDy: 0.012 }),
    );
    assert.equal(dropStraight.repCompleted, false);
    assert.equal(dropStraight.reps, 0);
    assert.equal(dropStraight.phase, "strike-right");
  }

  // Anti-cheat 4: thrusting LEFT (wrong side!) must NOT count and must emit wrong-side guidance
  t += 50;
  const wrongLeft1 = tracker.update(
    ironShoulderFrame(t, { screenDx: -0.036, screenLeftDy: 0.01, screenRightDy: -0.006 }),
  );
  assert.equal(wrongLeft1.repCompleted, false);
  assert.equal(wrongLeft1.reps, 0);
  assert.equal(wrongLeft1.phase, "strike-right");
  assert.equal(wrongLeft1.guidance, "iron-shoulder-wrong-side");
  assert.equal(wrongLeft1.metrics.wrongSide, 1);

  t += 50;
  const wrongLeft2 = tracker.update(
    ironShoulderFrame(t, { screenDx: -0.038, screenLeftDy: 0.012, screenRightDy: -0.008 }),
  );
  assert.equal(wrongLeft2.repCompleted, false);
  assert.equal(wrongLeft2.reps, 0);
  assert.equal(wrongLeft2.guidance, "iron-shoulder-wrong-side");

  // Now strike SCREEN RIGHT with natural seated/standing posture (no forced slouch!) -> +1!
  t += 50;
  tracker.update(
    ironShoulderFrame(t, { screenDx: 0.034, screenLeftDy: -0.004, screenRightDy: 0.008 }),
  );
  t += 50;
  const rep1 = tracker.update(
    ironShoulderFrame(t, { screenDx: 0.034, screenLeftDy: -0.004, screenRightDy: 0.008 }),
  );
  assert.equal(rep1.repCompleted, true);
  assert.equal(rep1.reps, 1);
  assert.equal(rep1.metrics.combo, 1);
  assert.equal(rep1.phase, "ready");

  // Anti-cheat 5: holding that static right-leaning pose (left shoulder high, right shoulder low)
  // must NOT double-count and must NOT re-arm into pop-up/strike-right
  for (let i = 0; i < 5; i += 1) {
    t += 70;
    const heldRight = tracker.update(
      ironShoulderFrame(t, { screenDx: 0.034, screenLeftDy: -0.028, screenRightDy: 0.012 }),
    );
    assert.equal(heldRight.repCompleted, false);
    assert.equal(heldRight.reps, 1);
    assert.equal(heldRight.phase, "ready");
  }

  // Return to neutral, then Rep 2: right-shoulder pop UP followed by clockwise right-down strike
  t += 120;
  tracker.update(ironShoulderFrame(t));
  t += 50;
  tracker.update(ironShoulderFrame(t, { screenLeftDy: 0, screenRightDy: -0.026 }));
  t += 50;
  const singlePeak = tracker.update(
    ironShoulderFrame(t, { screenLeftDy: 0, screenRightDy: -0.026 }),
  );
  assert.equal(singlePeak.phase, "strike-right");
  assert.equal(singlePeak.repCompleted, false);

  t += 50;
  tracker.update(
    ironShoulderFrame(t, { screenDx: 0.024, screenLeftDy: -0.008, screenRightDy: 0.012 }),
  );
  t += 50;
  const rep2 = tracker.update(
    ironShoulderFrame(t, { screenDx: 0.024, screenLeftDy: -0.008, screenRightDy: 0.012 }),
  );
  assert.equal(rep2.repCompleted, true);
  assert.equal(rep2.reps, 2);
  assert.equal(rep2.metrics.combo, 2);
});

test("IronShoulderTracker supports unmirrored rear camera and angled/back-turned stance", () => {
  // 1. Rear camera (mirrored: false)
  const rearTracker = new IronShoulderTracker();
  let t = calibrateIronShoulder(rearTracker, 0, { mirrored: false });

  t += 50;
  rearTracker.update(
    ironShoulderFrame(t, { mirrored: false, screenLeftDy: -0.024, screenRightDy: -0.024 }),
  );
  t += 50;
  const rearUp = rearTracker.update(
    ironShoulderFrame(t, { mirrored: false, screenLeftDy: -0.024, screenRightDy: -0.024 }),
  );
  assert.equal(rearUp.phase, "strike-right");

  // Leftward shift in rear camera triggers wrong-side warning
  t += 50;
  const rearWrong = rearTracker.update(
    ironShoulderFrame(t, {
      mirrored: false,
      screenDx: -0.036,
      screenLeftDy: 0.01,
      screenRightDy: -0.006,
    }),
  );
  assert.equal(rearWrong.repCompleted, false);
  assert.equal(rearWrong.guidance, "iron-shoulder-wrong-side");

  // Rightward strike in rear camera scores +1
  t += 50;
  rearTracker.update(
    ironShoulderFrame(t, {
      mirrored: false,
      screenDx: 0.034,
      screenLeftDy: -0.004,
      screenRightDy: 0.008,
    }),
  );
  t += 50;
  const rearRep = rearTracker.update(
    ironShoulderFrame(t, {
      mirrored: false,
      screenDx: 0.034,
      screenLeftDy: -0.004,
      screenRightDy: 0.008,
    }),
  );
  assert.equal(rearRep.repCompleted, true);
  assert.equal(rearRep.reps, 1);

  // 2. Angled / back-turned stance without frontal face landmarks
  const backTracker = new IronShoulderTracker();
  t = calibrateIronShoulder(backTracker, 0, { hideFace: true });

  t += 50;
  backTracker.update(
    ironShoulderFrame(t, { hideFace: true, screenLeftDy: -0.024, screenRightDy: -0.024 }),
  );
  t += 50;
  const up = backTracker.update(
    ironShoulderFrame(t, { hideFace: true, screenLeftDy: -0.024, screenRightDy: -0.024 }),
  );
  assert.equal(up.gateOk, true);
  assert.equal(up.phase, "strike-right");

  t += 50;
  backTracker.update(
    ironShoulderFrame(t, {
      hideFace: true,
      screenDx: 0.034,
      screenLeftDy: -0.004,
      screenRightDy: 0.008,
    }),
  );
  t += 50;
  const rep = backTracker.update(
    ironShoulderFrame(t, {
      hideFace: true,
      screenDx: 0.034,
      screenLeftDy: -0.004,
      screenRightDy: 0.008,
    }),
  );
  assert.equal(rep.repCompleted, true);
  assert.equal(rep.reps, 1);
});

function ironShoulderScreenFrame(
  timestampMs: number,
  screenLeft: { x: number; y: number },
  screenRight: { x: number; y: number },
  options: { aspectRatio?: number; mirrored?: boolean } = {},
) {
  const aspectRatio = options.aspectRatio ?? 1.385;
  const mirrored = options.mirrored ?? true;
  const toRawX = (screenX: number) => (mirrored ? 1 - screenX : screenX);
  const overrides: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: {
      x: toRawX(mirrored ? screenRight.x : screenLeft.x),
      y: mirrored ? screenRight.y : screenLeft.y,
      visibility: 0.99,
    },
    [POSE_INDEX.RIGHT_SHOULDER]: {
      x: toRawX(mirrored ? screenLeft.x : screenRight.x),
      y: mirrored ? screenLeft.y : screenRight.y,
      visibility: 0.99,
    },
  };
  return {
    ...makePoseFrame(timestampMs, overrides, { aspectRatio }),
    mirrored,
  };
}

test("IronShoulderTracker re-anchors after standing up / stepping back and counts diagonal up-right + down-right reps across stance drift", () => {
  const tracker = new IronShoulderTracker();
  let t = 0;

  // 1. Calibrate while seated close to the laptop camera (large shoulder span, lower Y, shifted right).
  for (let i = 0; i < 6; i += 1) {
    t += 80;
    tracker.update(
      ironShoulderScreenFrame(t, { x: 0.41, y: 0.78 }, { x: 0.83, y: 0.80 }),
    );
  }

  // 2. Stand up and step back to a smaller standing silhouette further left and higher in frame.
  let lastStandOut = tracker.update(
    ironShoulderScreenFrame(t + 80, { x: 0.25, y: 0.598 }, { x: 0.524, y: 0.607 }),
  );
  t += 80;
  for (let i = 0; i < 6; i += 1) {
    t += 80;
    lastStandOut = tracker.update(
      ironShoulderScreenFrame(t, { x: 0.25, y: 0.598 }, { x: 0.524, y: 0.607 }),
    );
  }
  assert.equal(lastStandOut.phase, "ready");
  assert.equal(lastStandOut.metrics.wrongSide, 0);
  assert.ok(
    (lastStandOut.metrics.baselineMidY ?? 1) < 0.65,
    "expected baselineMidY to auto re-anchor to standing shoulder height",
  );

  // 3. Perform 3 authentic 2-beat diagonal Iron Shoulder reps (UP-RIGHT pop -> retract -> DOWN-RIGHT slam)
  // while the user's standing rest position naturally drifts right by +0.035 per rep.
  for (let repIdx = 0; repIdx < 3; repIdx += 1) {
    const driftX = repIdx * 0.035;
    const restLeft = { x: 0.25 + driftX, y: 0.598 };
    const restRight = { x: 0.524 + driftX, y: 0.607 };

    // Beat 1: Diagonal UP-RIGHT shoulder pop (must enter strike-right, NOT fire rep prematurely).
    let beat1Out = lastStandOut;
    for (let i = 0; i < 3; i += 1) {
      t += 60;
      beat1Out = tracker.update(
        ironShoulderScreenFrame(
          t,
          { x: restLeft.x + 0.18, y: 0.601 },
          { x: restRight.x + 0.175, y: 0.572 },
        ),
      );
      assert.equal(beat1Out.repCompleted, false);
    }
    assert.equal(beat1Out.phase, "strike-right");

    // Retract back toward center between Beat 1 and Beat 2 (must stay armed, NOT misfire!).
    for (let i = 0; i < 3; i += 1) {
      t += 60;
      const retractOut = tracker.update(
        ironShoulderScreenFrame(
          t,
          { x: restLeft.x + 0.03, y: 0.596 },
          { x: restRight.x + 0.03, y: 0.599 },
        ),
      );
      assert.equal(retractOut.repCompleted, false);
      assert.equal(retractOut.phase, "strike-right");
    }

    // Beat 2: Decisive DOWN-RIGHT Iron Shoulder slam -> +1 rep!
    let completed = false;
    let finalOut = beat1Out;
    for (let i = 0; i < 3; i += 1) {
      t += 60;
      finalOut = tracker.update(
        ironShoulderScreenFrame(
          t,
          { x: restLeft.x + 0.22, y: 0.672 },
          { x: restRight.x + 0.21, y: 0.713 },
        ),
      );
      if (finalOut.repCompleted) {
        completed = true;
        break;
      }
    }
    assert.equal(completed, true, `rep ${repIdx + 1} should complete on Beat 2`);
    assert.equal(finalOut.reps, repIdx + 1);
    assert.equal(finalOut.metrics.combo, repIdx + 1);

    // Return to new drifted standing valley for next rep.
    const nextDrift = (repIdx + 1) * 0.035;
    for (let i = 0; i < 4; i += 1) {
      t += 60;
      const settle = tracker.update(
        ironShoulderScreenFrame(
          t,
          { x: 0.25 + nextDrift, y: 0.598 },
          { x: 0.524 + nextDrift, y: 0.607 },
        ),
      );
      assert.equal(settle.repCompleted, false);
      assert.equal(settle.metrics.wrongSide, 0);
    }
  }
});

test("IronShoulderTracker re-anchors on same-distance stand-up and still blocks crouch, horizontal sway, and leftward 2-beat thrusts", () => {
  // 1. Same-distance stand-up (height-only shift without scale change) re-anchors and counts a rep.
  const standTracker = new IronShoulderTracker();
  let t = 0;
  for (let i = 0; i < 6; i += 1) {
    t += 80;
    standTracker.update(
      ironShoulderScreenFrame(t, { x: 0.356, y: 0.75 }, { x: 0.644, y: 0.75 }),
    );
  }
  let standing = standTracker.update(
    ironShoulderScreenFrame(t + 80, { x: 0.356, y: 0.55 }, { x: 0.644, y: 0.55 }),
  );
  t += 80;
  for (let i = 0; i < 8; i += 1) {
    t += 80;
    standing = standTracker.update(
      ironShoulderScreenFrame(t, { x: 0.356, y: 0.55 }, { x: 0.644, y: 0.55 }),
    );
  }
  assert.equal(standing.phase, "ready");
  assert.ok((standing.metrics.baselineMidY ?? 1) < 0.6);

  for (let i = 0; i < 3; i += 1) {
    t += 60;
    standTracker.update(
      ironShoulderScreenFrame(t, { x: 0.45, y: 0.55 }, { x: 0.74, y: 0.515 }),
    );
  }
  for (let i = 0; i < 3; i += 1) {
    t += 60;
    standTracker.update(
      ironShoulderScreenFrame(t, { x: 0.356, y: 0.55 }, { x: 0.644, y: 0.55 }),
    );
  }
  let standRep = false;
  for (let i = 0; i < 3; i += 1) {
    t += 60;
    if (
      standTracker.update(
        ironShoulderScreenFrame(t, { x: 0.47, y: 0.59 }, { x: 0.76, y: 0.63 }),
      ).repCompleted
    ) {
      standRep = true;
    }
  }
  assert.equal(standRep, true);

  // 2. Anti-cheat: level crouch + stand back up + lean right must score 0.
  const cheatTracker = new IronShoulderTracker();
  t = 0;
  for (let i = 0; i < 6; i += 1) {
    t += 80;
    cheatTracker.update(
      ironShoulderScreenFrame(t, { x: 0.356, y: 0.55 }, { x: 0.644, y: 0.55 }),
    );
  }
  for (let c = 0; c < 3; c += 1) {
    for (let i = 0; i < 3; i += 1) {
      t += 60;
      const out = cheatTracker.update(
        ironShoulderScreenFrame(t, { x: 0.356, y: 0.63 }, { x: 0.644, y: 0.63 }),
      );
      assert.equal(out.reps, 0);
    }
    for (let i = 0; i < 3; i += 1) {
      t += 60;
      const out = cheatTracker.update(
        ironShoulderScreenFrame(t, { x: 0.356, y: 0.55 }, { x: 0.644, y: 0.55 }),
      );
      assert.equal(out.reps, 0);
    }
    for (let i = 0; i < 3; i += 1) {
      t += 60;
      const out = cheatTracker.update(
        ironShoulderScreenFrame(t, { x: 0.47, y: 0.55 }, { x: 0.76, y: 0.57 }),
      );
      assert.equal(out.reps, 0);
    }
  }

  // 3. Anti-cheat: pure horizontal sway and reversed leftward 2-beat thrusts must score 0.
  for (let c = 0; c < 3; c += 1) {
    for (let i = 0; i < 3; i += 1) {
      t += 60;
      const leftUp = cheatTracker.update(
        ironShoulderScreenFrame(t, { x: 0.20, y: 0.515 }, { x: 0.48, y: 0.55 }),
      );
      assert.equal(leftUp.reps, 0);
      assert.equal(leftUp.guidance, "iron-shoulder-wrong-side");
    }
    for (let i = 0; i < 3; i += 1) {
      t += 60;
      const leftDown = cheatTracker.update(
        ironShoulderScreenFrame(t, { x: 0.18, y: 0.63 }, { x: 0.46, y: 0.59 }),
      );
      assert.equal(leftDown.reps, 0);
      assert.equal(leftDown.guidance, "iron-shoulder-wrong-side");
    }
  }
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
  assert.equal(
    resolveExerciseVisualTone("iron-shoulder", "strike-right", true, { rightProgress: 0.3 }),
    "return",
  );
  assert.equal(
    resolveExerciseVisualTone("iron-shoulder", "strike-right", true, { rightProgress: 0.9 }),
    "success",
  );
  assert.equal(
    resolveExerciseVisualTone("iron-shoulder", "strike-right", true, { wrongSide: 1 }),
    "warning",
  );

  const zhWrongIron = formatSessionGuidance(
    "iron-shoulder-wrong-side",
    undefined,
    0,
    {
      exerciseId: "iron-shoulder",
      phase: "strike-right",
      gateOk: true,
      progress: 0.5,
      metrics: { wrongSide: 1 },
    },
    "zh",
  );
  assert.match(zhWrongIron, /往右/);

  const enWrongIron = formatSessionGuidance(
    "iron-shoulder-wrong-side",
    undefined,
    0,
    {
      exerciseId: "iron-shoulder",
      phase: "strike-right",
      gateOk: true,
      progress: 0.5,
      metrics: { wrongSide: 1 },
    },
    "en",
  );
  assert.match(enWrongIron, /RIGHT/);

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
