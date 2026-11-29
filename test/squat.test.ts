import assert from "node:assert/strict";
import test from "node:test";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import { SquatTracker } from "../src/studio/web/exercises/squat.js";
import {
  createStandingWorldLandmarks,
  createWorldLandmarksForKneeAngle,
  makePoseFrame,
} from "./support/pose.js";

function squatFrame(
  timestampMs: number,
  hipY: number,
  options: {
    worldKneeAngle?: number;
    overrides?: Parameters<typeof makePoseFrame>[1];
  } = {},
) {
  return makePoseFrame(
    timestampMs,
    {
      [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: hipY },
      [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: hipY },
      ...(options.overrides ?? {}),
    },
    options.worldKneeAngle !== undefined
      ? { worldLandmarks: createWorldLandmarksForKneeAngle(options.worldKneeAngle) }
      : {},
  );
}

function calibrate(tracker: SquatTracker, startMs = 0): number {
  // Baseline hipMidY = 0.50, ankleMidY = 0.95 => ankleHipDistanceY = 0.45.
  const first = tracker.update(squatFrame(startMs, 0.5));
  assert.equal(first.phase, "calibrating");
  assert.equal(first.gateOk, false);
  assert.equal(first.guidance, "start-stand");

  const mid = tracker.update(squatFrame(startMs + 250, 0.5));
  assert.equal(mid.phase, "calibrating");

  const done = tracker.update(squatFrame(startMs + 500, 0.5));
  assert.equal(done.phase, "standing");
  assert.equal(done.gateOk, true);
  assert.equal(done.guidance, "squat-down");
  return startMs + 500;
}

test("SquatTracker does not count before baseline calibration completes", () => {
  const tracker = new SquatTracker();
  let t = 0;
  let out = tracker.update(squatFrame(t, 0.5));
  assert.equal(out.phase, "calibrating");

  // Move hip deep before 500ms calibration completes: still calibrating, no count.
  out = tracker.update(squatFrame((t += 300), 0.7));
  assert.equal(out.phase, "calibrating");
  assert.equal(out.reps, 0);
});

test("SquatTracker counts a full rep and ignores shallow dips", () => {
  const tracker = new SquatTracker();
  let t = calibrate(tracker, 0);

  // Shallow dip: depth = (0.56 - 0.50) / 0.45 = 0.133 (enters descending, never bottom >= 0.22).
  tracker.update(squatFrame((t += 100), 0.56));
  const desc = tracker.update(squatFrame((t += 120), 0.56));
  assert.equal(desc.phase, "descending");
  assert.equal(desc.guidance, "squat-deeper");

  tracker.update(squatFrame((t += 100), 0.51));
  const backUp = tracker.update(squatFrame((t += 100), 0.51));
  assert.equal(backUp.phase, "standing");
  assert.equal(backUp.reps, 0);

  // Full squat: depth = (0.62 - 0.50) / 0.45 = 0.267 >= 0.22.
  tracker.update(squatFrame((t += 100), 0.56));
  tracker.update(squatFrame((t += 120), 0.56));
  const bottom = tracker.update(squatFrame((t += 100), 0.62));
  assert.equal(bottom.phase, "bottom");
  assert.equal(bottom.guidance, "stand-up");

  const asc = tracker.update(squatFrame((t += 100), 0.56));
  assert.equal(asc.phase, "ascending");
  assert.equal(asc.guidance, "stand-tall");

  tracker.update(squatFrame((t += 100), 0.51));
  const completed = tracker.update(squatFrame((t += 80), 0.51));
  assert.equal(completed.phase, "standing");
  assert.equal(completed.reps, 1);
  assert.equal(completed.repCompleted, true);
});

test("SquatTracker freezes counting with frame-legs when ankles are missing", () => {
  const tracker = new SquatTracker();
  let t = calibrate(tracker, 0);

  tracker.update(squatFrame((t += 100), 0.56));
  tracker.update(squatFrame((t += 120), 0.56));
  tracker.update(squatFrame((t += 100), 0.62));

  const gated = tracker.update(
    squatFrame((t += 100), 0.5, {
      overrides: {
        [POSE_INDEX.LEFT_ANKLE]: { visibility: 0.2 },
        [POSE_INDEX.RIGHT_ANKLE]: { visibility: 0.2 },
      },
    }),
  );
  assert.equal(gated.phase, "framing");
  assert.equal(gated.gateOk, false);
  assert.equal(gated.guidance, "frame-legs");
  assert.equal(gated.reps, 0);
});

test("SquatTracker world knee angle path counts a rep when depth is borderline", () => {
  const tracker = new SquatTracker();
  let t = calibrate(tracker, 0);

  // Borderline depth 0.14 (< 0.22), but knee angle 105 deg (<= 110) reaches bottom.
  tracker.update(squatFrame((t += 100), 0.56, { worldKneeAngle: 120 }));
  const desc = tracker.update(
    squatFrame((t += 120), 0.56, { worldKneeAngle: 120 }),
  );
  assert.equal(desc.phase, "descending");

  const bottom = tracker.update(
    squatFrame((t += 100), 0.56, { worldKneeAngle: 105 }),
  );
  assert.equal(bottom.phase, "bottom");

  const asc = tracker.update(
    squatFrame((t += 100), 0.54, { worldKneeAngle: 135 }),
  );
  assert.equal(asc.phase, "ascending");

  tracker.update(squatFrame((t += 100), 0.51, { worldKneeAngle: 165 }));
  const counted = tracker.update(
    squatFrame((t += 80), 0.51, { worldKneeAngle: 165 }),
  );
  assert.equal(counted.reps, 1);
  assert.equal(counted.repCompleted, true);
});

test("SquatTracker avoids double counting under threshold jitter and counts 3 reps", () => {
  const tracker = new SquatTracker();
  let t = calibrate(tracker, 0);

  // Jitter near standing/descending threshold (depth 0.09..0.11) without holding 120ms.
  tracker.update(squatFrame((t += 50), 0.545)); // depth 0.10
  tracker.update(squatFrame((t += 50), 0.53)); // depth 0.067
  tracker.update(squatFrame((t += 50), 0.545));
  const stillStanding = tracker.update(squatFrame((t += 50), 0.5));
  assert.equal(stillStanding.phase, "standing");
  assert.equal(stillStanding.reps, 0);

  for (let rep = 1; rep <= 3; rep += 1) {
    tracker.update(squatFrame((t += 100), 0.56));
    tracker.update(squatFrame((t += 120), 0.56));
    tracker.update(squatFrame((t += 100), 0.63));
    // Jitter at bottom/ascending boundary (0.20 <-> 0.23) before standing up.
    tracker.update(squatFrame((t += 50), 0.59)); // 0.20 -> ascending? wait 0.20 > 0.18 stays bottom
    tracker.update(squatFrame((t += 50), 0.575)); // 0.167 -> ascending
    tracker.update(squatFrame((t += 50), 0.61)); // 0.244 -> back to bottom
    tracker.update(squatFrame((t += 50), 0.57)); // 0.155 -> ascending
    tracker.update(squatFrame((t += 100), 0.51)); // standing hold start
    const done = tracker.update(squatFrame((t += 80), 0.51));
    assert.equal(done.reps, rep);
    assert.equal(done.repCompleted, true);
  }
});

test("SquatTracker refuses to calibrate from a squatting pose", () => {
  const tracker = new SquatTracker();

  let out = tracker.update(squatFrame(0, 0.62, { worldKneeAngle: 100 }));
  assert.equal(out.phase, "calibrating");

  out = tracker.update(squatFrame(350, 0.62, { worldKneeAngle: 100 }));
  assert.equal(out.phase, "calibrating");
  out = tracker.update(squatFrame(700, 0.62, { worldKneeAngle: 100 }));
  assert.equal(out.phase, "calibrating");
  assert.equal(out.gateOk, false);

  tracker.update(squatFrame(800, 0.5, { worldKneeAngle: 175 }));
  tracker.update(squatFrame(1100, 0.5, { worldKneeAngle: 175 }));
  out = tracker.update(squatFrame(1400, 0.5, { worldKneeAngle: 175 }));
  assert.equal(out.phase, "standing");
  assert.equal(out.gateOk, true);
});

test("SquatTracker raises the baseline when the user stands taller than calibration", () => {
  const tracker = new SquatTracker();
  const t = calibrate(tracker, 0);

  const taller = tracker.update(squatFrame(t + 100, 0.45));
  assert.equal(taller.phase, "standing");
  assert.equal(taller.metrics["baselineHipMidY"], 0.45);
  assert.equal(taller.progress, 0);
});

test("SquatTracker scores 0 reps on rigid downward+upward translation with straight 180 deg knees", () => {
  const tracker = new SquatTracker();
  let t = 0;
  tracker.update(squatFrame(t, 0.35, { worldKneeAngle: 180, overrides: { [POSE_INDEX.LEFT_ANKLE]: { y: 0.8 }, [POSE_INDEX.RIGHT_ANKLE]: { y: 0.8 } } }));
  tracker.update(squatFrame((t += 250), 0.35, { worldKneeAngle: 180, overrides: { [POSE_INDEX.LEFT_ANKLE]: { y: 0.8 }, [POSE_INDEX.RIGHT_ANKLE]: { y: 0.8 } } }));
  const ready = tracker.update(squatFrame((t += 250), 0.35, { worldKneeAngle: 180, overrides: { [POSE_INDEX.LEFT_ANKLE]: { y: 0.8 }, [POSE_INDEX.RIGHT_ANKLE]: { y: 0.8 } } }));
  assert.equal(ready.phase, "standing");

  // Translate whole body down by +0.18 while keeping ankles fixed or shifted, with straight 180 deg knees.
  for (const offset of [0.08, 0.18, 0.18, 0.08, 0]) {
    const out = tracker.update(
      squatFrame((t += 150), 0.35 + offset, {
        worldKneeAngle: 180,
        overrides: {
          [POSE_INDEX.LEFT_ANKLE]: { y: 0.8 + offset },
          [POSE_INDEX.RIGHT_ANKLE]: { y: 0.8 + offset },
        },
      }),
    );
    assert.equal(out.phase, "standing");
    assert.equal(out.reps, 0);
  }

  // Even if ankles stay put and only hips drop in 2D while world knees remain 180 deg, no rep triggers.
  for (const hipOffset of [0.1, 0.18, 0.18, 0.05, 0]) {
    const out = tracker.update(
      squatFrame((t += 150), 0.35 + hipOffset, {
        worldKneeAngle: 180,
        overrides: {
          [POSE_INDEX.LEFT_ANKLE]: { y: 0.8 },
          [POSE_INDEX.RIGHT_ANKLE]: { y: 0.8 },
        },
      }),
    );
    assert.equal(out.phase, "standing");
    assert.equal(out.reps, 0);
  }
});

test("SquatTracker resets calibration and descend dwell on frame gaps > MAX_FRAME_GAP_MS", () => {
  const tracker = new SquatTracker();
  tracker.update(squatFrame(0, 0.5));
  tracker.update(squatFrame(300, 0.5));
  // Gap of 600ms (> 450ms) resets calibration timer.
  const afterCalibGap = tracker.update(squatFrame(900, 0.5));
  assert.equal(afterCalibGap.phase, "calibrating");

  tracker.update(squatFrame(1200, 0.5));
  const ready = tracker.update(squatFrame(1450, 0.5));
  assert.equal(ready.phase, "standing");

  // Start descending, then hit a > 450ms gap: must reset descendingSinceMs and stay standing.
  tracker.update(squatFrame(1550, 0.56));
  const afterDescendGap = tracker.update(squatFrame(2100, 0.56));
  assert.equal(afterDescendGap.phase, "standing");
  assert.equal(afterDescendGap.reps, 0);
});

test("SquatTracker scores 0 reps when one knee bends to 80 deg while the other stays straight at 180 deg", () => {
  const tracker = new SquatTracker();
  let t = 0;

  const standingWorld = createWorldLandmarksForKneeAngle(180);
  tracker.update(
    makePoseFrame(t, {
      [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.5 },
      [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.5 },
    }, { worldLandmarks: standingWorld }),
  );
  tracker.update(
    makePoseFrame((t += 250), {
      [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.5 },
      [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.5 },
    }, { worldLandmarks: standingWorld }),
  );
  const ready = tracker.update(
    makePoseFrame((t += 250), {
      [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.5 },
      [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.5 },
    }, { worldLandmarks: standingWorld }),
  );
  assert.equal(ready.phase, "standing");

  // Left knee bent to 80 deg while right knee stays straight at 180 deg (avg = 130 deg).
  const bendRad = ((180 - 80) * Math.PI) / 180;
  const shinLen = 0.45;
  const oneBentWorld = createStandingWorldLandmarks({
    [POSE_INDEX.LEFT_ANKLE]: {
      x: -0.1,
      y: 0.45 + Math.cos(bendRad) * shinLen,
      z: Math.sin(bendRad) * shinLen,
    },
    [POSE_INDEX.RIGHT_ANKLE]: { x: 0.1, y: 0.9, z: 0 },
  });

  for (const hipY of [0.56, 0.62, 0.62, 0.56, 0.5]) {
    const out = tracker.update(
      makePoseFrame((t += 150), {
        [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: hipY },
        [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: hipY },
      }, { worldLandmarks: oneBentWorld }),
    );
    assert.equal(out.phase, "standing");
    assert.equal(out.reps, 0);
    assert.equal(out.repCompleted, false);
  }
});

test("SquatTracker scores 0 reps when one world ankle loses visibility while the other knee stays straight at 180 deg", () => {
  const tracker = new SquatTracker();
  let t = 0;

  const standingWorld = createWorldLandmarksForKneeAngle(180);
  tracker.update(
    makePoseFrame(t, {
      [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.5 },
      [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.5 },
    }, { worldLandmarks: standingWorld }),
  );
  tracker.update(
    makePoseFrame((t += 250), {
      [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.5 },
      [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.5 },
    }, { worldLandmarks: standingWorld }),
  );
  const ready = tracker.update(
    makePoseFrame((t += 250), {
      [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.5 },
      [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.5 },
    }, { worldLandmarks: standingWorld }),
  );
  assert.equal(ready.phase, "standing");

  // Left world ankle loses visibility while right world leg stays straight at 180 deg.
  const oneSideOccludedWorld = createStandingWorldLandmarks({
    [POSE_INDEX.LEFT_ANKLE]: { visibility: 0.1 },
    [POSE_INDEX.RIGHT_ANKLE]: { x: 0.1, y: 0.9, z: 0, visibility: 0.99 },
  });

  for (const hipY of [0.56, 0.56, 0.62, 0.62, 0.56, 0.5, 0.5]) {
    const out = tracker.update(
      makePoseFrame((t += 150), {
        [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: hipY },
        [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: hipY },
      }, { worldLandmarks: oneSideOccludedWorld }),
    );
    assert.equal(out.phase, "standing");
    assert.equal(out.reps, 0);
    assert.equal(out.repCompleted, false);
    assert.equal(out.metrics["worldKneeMax"], 180);
    assert.equal(out.metrics["worldKneeAngle"], 180);
  }
});

test("SquatTracker scores 0 reps when worldLandmarks is truncated before RIGHT_ANKLE while left leg is straight at 180 deg", () => {
  const tracker = new SquatTracker();
  let t = 0;

  const standingWorld = createWorldLandmarksForKneeAngle(180);
  tracker.update(
    makePoseFrame(t, {
      [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.5 },
      [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.5 },
    }, { worldLandmarks: standingWorld }),
  );
  tracker.update(
    makePoseFrame((t += 250), {
      [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.5 },
      [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.5 },
    }, { worldLandmarks: standingWorld }),
  );
  const ready = tracker.update(
    makePoseFrame((t += 250), {
      [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.5 },
      [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.5 },
    }, { worldLandmarks: standingWorld }),
  );
  assert.equal(ready.phase, "standing");

  // Truncated worldLandmarks ending at POSE_INDEX.LEFT_ANKLE (length 28): right ankle omitted.
  const truncatedStraightLeftWorld = createWorldLandmarksForKneeAngle(180).slice(
    0,
    POSE_INDEX.LEFT_ANKLE + 1,
  );
  assert.equal(truncatedStraightLeftWorld.length, 28);

  for (const hipY of [0.56, 0.56, 0.62, 0.62, 0.56, 0.5, 0.5]) {
    const out = tracker.update(
      makePoseFrame((t += 150), {
        [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: hipY },
        [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: hipY },
      }, { worldLandmarks: truncatedStraightLeftWorld }),
    );
    assert.equal(out.phase, "standing");
    assert.equal(out.reps, 0);
    assert.equal(out.repCompleted, false);
    assert.equal(out.metrics["worldKneeMax"], 180);
    assert.equal(out.metrics["worldKneeAngle"], 180);
  }
});
