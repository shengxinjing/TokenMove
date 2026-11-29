import assert from "node:assert/strict";
import test from "node:test";
import { NeckWriteTracker } from "../src/studio/web/exercises/neck-write.js";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import type { NeckSector, TrackerOutput } from "../src/studio/web/exercises/types.js";
import { formatSessionGuidance } from "../src/studio/web/hud.js";
import {
  createDefaultLandmarks,
  makePoseFrame,
  type LandmarkOverrides,
} from "./support/pose.js";

const CENTER_X = 0.5;
const CENTER_Y = 0.17;

// Eyes 0.47/0.53 and ears 0.46/0.54 make headScale = 0.08.
// SECTOR_RADIUS 0.45 * 0.08 = 0.036, so 0.06 offsets are clearly inside.
const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0.06, 0],
  [0.0424, -0.0424],
  [0, -0.06],
  [-0.0424, -0.0424],
  [-0.06, 0],
  [-0.0424, 0.0424],
  [0, 0.06],
  [0.0424, 0.0424],
];

const AXES: ReadonlyArray<readonly [number, number]> = [
  [0.06, 0],
  [0, -0.06],
  [-0.06, 0],
  [0, 0.06],
];

function neckFrame(
  timestampMs: number,
  noseX: number,
  noseY: number,
  overrides: LandmarkOverrides = {},
) {
  return makePoseFrame(timestampMs, {
    [POSE_INDEX.NOSE]: { x: noseX, y: noseY },
    ...overrides,
  });
}

function calibrate(tracker: NeckWriteTracker, startMs = 0): number {
  const first = tracker.update(neckFrame(startMs, CENTER_X, CENTER_Y));
  assert.equal(first.phase, "calibrating");
  assert.equal(first.gateOk, false);
  assert.equal(first.guidance, "neck-center");

  const ready = tracker.update(
    neckFrame(startMs + 400, CENTER_X, CENTER_Y),
  );
  assert.equal(ready.phase, "writing");
  assert.equal(ready.gateOk, true);
  assert.equal(ready.guidance, "neck-write");
  return startMs + 400;
}

interface MiTrace {
  timeMs: number;
  last: TrackerOutput;
  completed: boolean;
}

function traceMi(
  tracker: NeckWriteTracker,
  startMs: number,
  directions: ReadonlyArray<readonly [number, number]> = DIRECTIONS,
): MiTrace {
  let t = startMs;
  let last = tracker.update(neckFrame(t, CENTER_X, CENTER_Y));
  let completed = false;

  for (const [dx, dy] of directions) {
    t += 100;
    last = tracker.update(neckFrame(t, CENTER_X + dx, CENTER_Y + dy));
    if (last.repCompleted) {
      completed = true;
    }
    t += 50;
    last = tracker.update(neckFrame(t, CENTER_X, CENTER_Y));
  }

  return { timeMs: t, last, completed };
}

function recenter(
  tracker: NeckWriteTracker,
  startMs: number,
  dwellFrames = 4,
): number {
  let t = startMs;
  for (let i = 0; i < dwellFrames; i += 1) {
    t += 100;
    tracker.update(neckFrame(t, CENTER_X, CENTER_Y));
  }
  return t;
}

test("NeckWriteTracker requires 400ms of stable center before writing", () => {
  const tracker = new NeckWriteTracker();

  let out = tracker.update(neckFrame(0, CENTER_X, CENTER_Y));
  assert.equal(out.phase, "calibrating");

  // 0.1 drift / 0.08 headScale = 1.25, well above the stability gate.
  out = tracker.update(neckFrame(300, CENTER_X + 0.1, CENTER_Y));
  assert.equal(out.phase, "calibrating");

  out = tracker.update(neckFrame(600, CENTER_X + 0.1, CENTER_Y));
  assert.equal(out.phase, "calibrating");

  out = tracker.update(neckFrame(700, CENTER_X + 0.1, CENTER_Y));
  assert.equal(out.phase, "writing");
  assert.equal(out.gateOk, true);
});

test("NeckWriteTracker counts one 米 after all eight sectors", () => {
  const tracker = new NeckWriteTracker();
  const start = calibrate(tracker);
  const result = traceMi(tracker, start);

  assert.equal(result.completed, true);
  assert.equal(result.last.reps, 1);
  assert.equal(result.last.phase, "centering");
  assert.equal(result.last.guidance, "neck-done");
  assert.equal(result.last.progress, 1);

  const frozen = tracker.update(
    neckFrame(result.timeMs + 100, CENTER_X + 0.06, CENTER_Y),
  );
  assert.equal(frozen.reps, 1);
  assert.equal(frozen.progress, 1);
});

test("NeckWriteTracker does not count horizontal plus vertical strokes alone", () => {
  const tracker = new NeckWriteTracker();
  const start = calibrate(tracker);
  const result = traceMi(tracker, start, AXES);

  assert.equal(result.completed, false);
  assert.equal(result.last.reps, 0);
  assert.equal(result.last.progress, 0.5);
});

test("NeckWriteTracker requires recentering before the next 米", () => {
  const tracker = new NeckWriteTracker();
  let t = calibrate(tracker);

  const first = traceMi(tracker, t);
  assert.equal(first.last.reps, 1);
  t = first.timeMs;

  t = recenter(tracker, t);
  const fresh = tracker.update(neckFrame((t += 10), CENTER_X, CENTER_Y));
  assert.equal(fresh.reps, 1);
  assert.equal(fresh.progress, 0);

  const second = traceMi(tracker, t);
  assert.equal(second.last.reps, 2);
});

test("NeckWriteTracker freezes on low nose visibility", () => {
  const tracker = new NeckWriteTracker();
  const t = calibrate(tracker);

  const out = tracker.update(
    neckFrame(t + 100, CENTER_X, CENTER_Y, {
      [POSE_INDEX.NOSE]: {
        x: CENTER_X,
        y: CENTER_Y,
        visibility: 0.2,
      },
    }),
  );
  assert.equal(out.phase, "framing");
  assert.equal(out.gateOk, false);
  assert.equal(out.guidance, "frame-head");
  assert.equal(out.reps, 0);
});

test("NeckWriteTracker counts three 米 with recentering between each", () => {
  const tracker = new NeckWriteTracker();
  let t = calibrate(tracker);

  for (let rep = 1; rep <= 3; rep += 1) {
    const result = traceMi(tracker, t);
    assert.equal(result.last.reps, rep);
    assert.equal(result.completed, true);
    t = recenter(tracker, result.timeMs);
  }
});

test("NeckWriteTracker scores 0 reps on rigid translation of all landmarks through all 8 sectors", () => {
  const tracker = new NeckWriteTracker();
  let t = calibrate(tracker);

  for (const [dx, dy] of DIRECTIONS) {
    t += 100;
    const translated = createDefaultLandmarks({
      [POSE_INDEX.NOSE]: { x: CENTER_X, y: CENTER_Y },
    }).map((lm) => ({
      ...lm,
      x: lm.x + dx,
      y: lm.y + dy,
    }));
    const out = tracker.update({
      landmarks: translated,
      worldLandmarks: null,
      timestampMs: t,
      aspectRatio: 1,
    });
    assert.equal(out.reps, 0);
    assert.equal(out.metrics["sectorsVisited"], 0);
    assert.ok((out.metrics["radius"] ?? 0) < 1e-6);
  }
});

test("NeckWriteTracker resets calibration and centering dwell on frame gap > MAX_FRAME_GAP_MS", () => {
  const tracker = new NeckWriteTracker();
  tracker.update(neckFrame(0, CENTER_X, CENTER_Y));
  tracker.update(neckFrame(300, CENTER_X, CENTER_Y));
  // 600ms gap resets calibration timer.
  const afterCalibGap = tracker.update(neckFrame(900, CENTER_X, CENTER_Y));
  assert.equal(afterCalibGap.phase, "calibrating");

  tracker.update(neckFrame(1150, CENTER_X, CENTER_Y));
  const writing = tracker.update(neckFrame(1400, CENTER_X, CENTER_Y));
  assert.equal(writing.phase, "writing");

  // Complete 1 rep to enter centering (traceMi ends 50ms into center dwell).
  const first = traceMi(tracker, 1400);
  assert.equal(first.last.phase, "centering");
  let t = first.timeMs;

  // Dwell 100ms at center (total 100ms < 300ms), then hit > 450ms gap: must reset centerSinceMs and stay centering.
  const midCenter = tracker.update(neckFrame((t += 100), CENTER_X, CENTER_Y));
  assert.equal(midCenter.phase, "centering");
  const afterCenterGap = tracker.update(neckFrame((t += 600), CENTER_X, CENTER_Y));
  assert.equal(afterCenterGap.phase, "centering");
  assert.equal(afterCenterGap.reps, 1);
});

test("NeckWriteTracker resists yaw foreshortening in realistic desk webcam geometry", () => {
  // Realistic MacBook 4:3 desk framing: nose at y=0.42, shoulders at y=0.78, eyeScale=0.10.
  // Previously dividing (nose.y - shoulderMid.y) = -0.36 by shrinking live eyeScale during yaw
  // injected a huge fake upward jump (-0.56) that made DL/DR/D unreachable.
  const tracker = new NeckWriteTracker();
  const deskFrame = (
    timestampMs: number,
    noseX: number,
    noseY: number,
    eyeHalfWidth: number,
  ) =>
    makePoseFrame(
      timestampMs,
      {
        [POSE_INDEX.NOSE]: { x: noseX, y: noseY },
        [POSE_INDEX.LEFT_EYE]: { x: noseX - eyeHalfWidth, y: noseY - 0.03 },
        [POSE_INDEX.RIGHT_EYE]: { x: noseX + eyeHalfWidth, y: noseY - 0.03 },
        [POSE_INDEX.LEFT_EAR]: { x: noseX - eyeHalfWidth * 2, y: noseY - 0.02 },
        [POSE_INDEX.RIGHT_EAR]: { x: noseX + eyeHalfWidth * 2, y: noseY - 0.02 },
        [POSE_INDEX.LEFT_SHOULDER]: { x: 0.25, y: 0.78 },
        [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.75, y: 0.78 },
      },
      { aspectRatio: 4 / 3 },
    );

  // Calibrate at neutral with eyeHalfWidth = 0.0375 -> eyeScale = 0.075 * 4/3 = 0.10.
  assert.equal(tracker.update(deskFrame(0, 0.5, 0.42, 0.0375)).phase, "calibrating");
  const ready = tracker.update(deskFrame(400, 0.5, 0.42, 0.0375));
  assert.equal(ready.phase, "writing");

  // Turn head to visual RIGHT (raw nose.x decreases) with 25% yaw foreshortening of eye width.
  const rightTurn = tracker.update(deskFrame(500, 0.465, 0.42, 0.028));
  assert.equal(rightTurn.neckWrite?.newlyRecognizedSector, "R");
  assert.ok(Math.abs(rightTurn.neckWrite?.cursorY ?? 1) < 1e-6);

  // Chin moves down-left (raw nose.x increases, nose.y increases) while eyes are foreshortened 25%.
  const downLeft = tracker.update(deskFrame(600, 0.528, 0.442, 0.028));
  assert.equal(downLeft.neckWrite?.newlyRecognizedSector, "DL");
  assert.ok((downLeft.neckWrite?.cursorX ?? 0) < -0.8);
  assert.ok((downLeft.neckWrite?.cursorY ?? 0) > 0.8);

  // Chin moves down-right (raw nose.x decreases, nose.y increases) while eyes are foreshortened 25%.
  const downRight = tracker.update(deskFrame(700, 0.472, 0.442, 0.028));
  assert.equal(downRight.neckWrite?.newlyRecognizedSector, "DR");
});

test("NeckWriteTracker preserves calibration and progress when eyes or ears are occluded mid-turn", () => {
  const tracker = new NeckWriteTracker();
  let t = calibrate(tracker);

  // Hit L first (mirrored: raw nose.x increases -> screen left).
  const first = tracker.update(neckFrame((t += 100), CENTER_X + 0.04, CENTER_Y));
  assert.equal(first.neckWrite?.newlyRecognizedSector, "L");
  assert.deepEqual(first.neckWrite?.visitedSectors, ["L"]);

  // Occlude one eye (forces getHeadReference to switch to ears) while hitting R.
  const eyeOccluded = tracker.update(
    neckFrame((t += 100), CENTER_X - 0.04, CENTER_Y, {
      [POSE_INDEX.LEFT_EYE]: { visibility: 0.1 },
    }),
  );
  assert.equal(eyeOccluded.phase, "writing");
  assert.equal(eyeOccluded.neckWrite?.newlyRecognizedSector, "R");
  assert.equal(eyeOccluded.neckWrite?.newlyCompletedStroke, "heng");
  assert.deepEqual(eyeOccluded.neckWrite?.completedStrokes, ["heng"]);

  // Occlude BOTH eyes and ears (headRef becomes null) while hitting U.
  const headRefLost = tracker.update(
    neckFrame((t += 100), CENTER_X, CENTER_Y - 0.03, {
      [POSE_INDEX.LEFT_EYE]: { visibility: 0.1 },
      [POSE_INDEX.RIGHT_EYE]: { visibility: 0.1 },
      [POSE_INDEX.LEFT_EAR]: { visibility: 0.1 },
      [POSE_INDEX.RIGHT_EAR]: { visibility: 0.1 },
    }),
  );
  assert.equal(headRefLost.phase, "writing");
  assert.equal(headRefLost.neckWrite?.newlyRecognizedSector, "U");
  assert.equal(headRefLost.neckWrite?.visitedSectors.length, 3);
});

test("NeckWriteTracker tolerates close laptop shoulders near bottom frame edge", () => {
  const tracker = new NeckWriteTracker();
  const closeShoulders: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.25, y: 1.08, visibility: 0.35 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.75, y: 1.08, visibility: 0.35 },
  };

  assert.equal(
    tracker.update(neckFrame(0, CENTER_X, CENTER_Y, closeShoulders)).phase,
    "calibrating",
  );
  const ready = tracker.update(neckFrame(400, CENTER_X, CENTER_Y, closeShoulders));
  assert.equal(ready.phase, "writing");
  assert.equal(ready.gateOk, true);

  const hit = tracker.update(neckFrame(500, CENTER_X + 0.04, CENTER_Y, closeShoulders));
  assert.equal(hit.neckWrite?.newlyRecognizedSector, "L");
});

test("NeckWriteTracker emits step-by-step strokes, adaptive nextSector, and mirrored cursor", () => {
  const tracker = new NeckWriteTracker();
  let t = calibrate(tracker);

  // User starts with visual RIGHT (raw nose.x < CENTER_X) instead of default LEFT.
  const step1 = tracker.update(neckFrame((t += 100), CENTER_X - 0.04, CENTER_Y));
  assert.equal(step1.neckWrite?.newlyRecognizedSector, "R");
  assert.ok((step1.neckWrite?.cursorX ?? 0) > 0.9);
  assert.equal(step1.neckWrite?.nextSector, "L");
  assert.equal(step1.neckWrite?.newlyCompletedStroke, null);
  assert.match(formatSessionGuidance(step1.guidance, step1.neckWrite), /已识别 1\/8 步.*向左写「横」/);

  // Completing L finishes the "横" stroke and moves guidance to "上" (竖).
  const step2 = tracker.update(neckFrame((t += 100), CENTER_X + 0.04, CENTER_Y));
  assert.equal(step2.neckWrite?.newlyRecognizedSector, "L");
  assert.equal(step2.neckWrite?.newlyCompletedStroke, "heng");
  assert.deepEqual(step2.neckWrite?.completedStrokes, ["heng"]);
  assert.equal(step2.neckWrite?.nextSector, "U");
  assert.match(formatSessionGuidance(step2.guidance, step2.neckWrite), /已完成：横.*向上抬头写「竖」/);

  // Trace remaining 6 sectors in mirrored coordinates to verify every sector and stroke.
  const remaining: ReadonlyArray<readonly [number, number, NeckSector]> = [
    [0, -0.03, "U"],
    [0, 0.03, "D"],
    [-0.03, -0.025, "UR"],
    [0.03, 0.025, "DL"],
    [0.03, -0.025, "UL"],
    [-0.03, 0.025, "DR"],
  ];

  let last = step2;
  for (const [dx, dy, expected] of remaining) {
    last = tracker.update(neckFrame((t += 100), CENTER_X + dx, CENTER_Y + dy));
    assert.equal(last.neckWrite?.newlyRecognizedSector, expected);
  }

  assert.equal(last.reps, 1);
  assert.equal(last.repCompleted, true);
  assert.equal(last.phase, "centering");
  assert.deepEqual(last.neckWrite?.completedStrokes, ["heng", "shu", "pie", "na"]);
  assert.equal(last.neckWrite?.nextSector, null);
  assert.match(formatSessionGuidance(last.guidance, last.neckWrite), /这个「米」写完了/);
});
