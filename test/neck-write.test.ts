import assert from "node:assert/strict";
import test from "node:test";
import { NeckWriteTracker } from "../src/studio/web/exercises/neck-write.js";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import type { TrackerOutput } from "../src/studio/web/exercises/types.js";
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
