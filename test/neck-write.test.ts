import assert from "node:assert/strict";
import test from "node:test";
import { NeckWriteTracker } from "../src/studio/web/exercises/neck-write.js";
import { POSE_INDEX } from "../src/studio/web/exercises/pose-math.js";
import type { NeckSector, TrackerOutput } from "../src/studio/web/exercises/types.js";
import { formatSessionGuidance } from "../src/studio/web/hud.js";
import {
  createNeckWriteOverlayVisualState,
  updateNeckWriteOverlayVisualState,
} from "../src/studio/web/overlay.js";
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
  const shiftedHead: LandmarkOverrides = {
    [POSE_INDEX.LEFT_EYE]: { x: 0.57, y: 0.16 },
    [POSE_INDEX.RIGHT_EYE]: { x: 0.63, y: 0.16 },
    [POSE_INDEX.LEFT_EAR]: { x: 0.56, y: 0.16 },
    [POSE_INDEX.RIGHT_EAR]: { x: 0.64, y: 0.16 },
  };

  let out = tracker.update(neckFrame(0, CENTER_X, CENTER_Y));
  assert.equal(out.phase, "calibrating");

  // Shifting the head 0.1 across the frame resets the 400ms stability hold.
  out = tracker.update(neckFrame(300, CENTER_X + 0.1, CENTER_Y, shiftedHead));
  assert.equal(out.phase, "calibrating");

  out = tracker.update(neckFrame(600, CENTER_X + 0.1, CENTER_Y, shiftedHead));
  assert.equal(out.phase, "calibrating");

  out = tracker.update(neckFrame(700, CENTER_X + 0.1, CENTER_Y, shiftedHead));
  assert.equal(out.phase, "writing");
  assert.equal(out.gateOk, true);
});

test("NeckWriteTracker counts one 米 after all eight sectors and resets stroke prompt immediately", () => {
  const tracker = new NeckWriteTracker();
  const start = calibrate(tracker);
  const result = traceMi(tracker, start);

  assert.equal(result.completed, true);
  assert.equal(result.last.reps, 1);
  assert.equal(result.last.phase, "centering");
  assert.equal(result.last.guidance, "neck-done");
  assert.equal(result.last.progress, 0);
  assert.deepEqual(result.last.neckWrite?.visitedSectors, []);
  assert.deepEqual(result.last.neckWrite?.completedStrokes, []);

  const frozen = tracker.update(
    neckFrame(result.timeMs + 100, CENTER_X + 0.06, CENTER_Y),
  );
  assert.equal(frozen.reps, 1);
  assert.equal(frozen.phase, "centering");
  assert.equal(frozen.progress, 0);
  assert.deepEqual(frozen.neckWrite?.visitedSectors, []);
  assert.deepEqual(frozen.neckWrite?.completedStrokes, []);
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
  assert.equal(last.progress, 0);
  assert.deepEqual(last.neckWrite?.visitedSectors, []);
  assert.deepEqual(last.neckWrite?.completedStrokes, []);
  assert.equal(last.neckWrite?.newlyRecognizedSector, "DR");
  assert.equal(last.neckWrite?.newlyCompletedStroke, "na");
  assert.equal(last.neckWrite?.nextSector, null);
  assert.match(formatSessionGuidance(last.guidance, last.neckWrite), /这个「米」写完了/);
  assert.match(
    formatSessionGuidance(last.guidance, last.neckWrite, last.reps),
    /第 1 个「米」写完了.*笔画已重置.*第 2 个/,
  );

  // Overlay visual state resets trail and sector flash immediately upon rep completion.
  const visual = createNeckWriteOverlayVisualState();
  updateNeckWriteOverlayVisualState(visual, step1.neckWrite!, false, 1000);
  assert.ok(visual.trail.length > 0);
  assert.ok(visual.sectorFlashAtMs.R !== undefined);
  updateNeckWriteOverlayVisualState(visual, last.neckWrite!, true, 1600);
  assert.equal(visual.trail.length, 0);
  assert.deepEqual(visual.sectorFlashAtMs, {});
  assert.equal(visual.toastText, "完成一个「米」!");

  // Recenter for 200ms -> enters rep 2 cleanly with nextSector = "L" and 0/8 guidance.
  t = recenter(tracker, t, 3);
  const rep2Start = tracker.update(neckFrame((t += 10), CENTER_X, CENTER_Y));
  assert.equal(rep2Start.phase, "writing");
  assert.equal(rep2Start.reps, 1);
  assert.deepEqual(rep2Start.neckWrite?.visitedSectors, []);
  assert.deepEqual(rep2Start.neckWrite?.completedStrokes, []);
  assert.equal(rep2Start.neckWrite?.nextSector, "L");
  assert.match(
    formatSessionGuidance(rep2Start.guidance, rep2Start.neckWrite, rep2Start.reps),
    /第 2 个「米」已就绪.*向左写「横」（0\/8）/,
  );

  // First stroke of rep 2 lights up cleanly from 1/8.
  const rep2Step1 = tracker.update(neckFrame((t += 100), CENTER_X + 0.04, CENTER_Y));
  assert.equal(rep2Step1.neckWrite?.newlyRecognizedSector, "L");
  assert.deepEqual(rep2Step1.neckWrite?.visitedSectors, ["L"]);
  assert.equal(rep2Step1.neckWrite?.nextSector, "R");
  assert.match(
    formatSessionGuidance(rep2Step1.guidance, rep2Step1.neckWrite, rep2Step1.reps),
    /第 2 个「米」· 已识别 1\/8 步.*向右写「横」/,
  );
});

test("NeckWriteTracker ignores bottom-edge noisy shoulder drift in close laptop framing", () => {
  const tracker = new NeckWriteTracker();
  const makeCloseLaptopFrame = (
    timestampMs: number,
    noseX: number,
    noseY: number,
    leftShoulder: { x: number; y: number; visibility: number },
    rightShoulder: { x: number; y: number; visibility: number },
  ) =>
    makePoseFrame(
      timestampMs,
      {
        [POSE_INDEX.NOSE]: { x: noseX, y: noseY },
        [POSE_INDEX.LEFT_EYE]: { x: 0.445, y: 0.51 },
        [POSE_INDEX.RIGHT_EYE]: { x: 0.555, y: 0.51 },
        [POSE_INDEX.LEFT_EAR]: { x: 0.395, y: 0.535 },
        [POSE_INDEX.RIGHT_EAR]: { x: 0.605, y: 0.535 },
        [POSE_INDEX.LEFT_SHOULDER]: leftShoulder,
        [POSE_INDEX.RIGHT_SHOULDER]: rightShoulder,
      },
      { aspectRatio: 4 / 3 },
    );

  // Calibrate facing straight ahead with shoulders near the bottom edge (y = 0.94).
  assert.equal(
    tracker.update(
      makeCloseLaptopFrame(
        0,
        0.5,
        0.58,
        { x: 0.22, y: 0.94, visibility: 0.62 },
        { x: 0.78, y: 0.94, visibility: 0.62 },
      ),
    ).phase,
    "calibrating",
  );
  const ready = tracker.update(
    makeCloseLaptopFrame(
      400,
      0.5,
      0.58,
      { x: 0.22, y: 0.94, visibility: 0.62 },
      { x: 0.78, y: 0.94, visibility: 0.62 },
    ),
  );
  assert.equal(ready.phase, "writing");
  assert.equal(ready.metrics["shoulderWeight"], 0);

  // Simulate heavy bottom-edge MediaPipe shoulder drift (shifting down + sideways)
  // while user keeps looking straight ahead. Previously this falsely hit U / UL.
  const drifted = tracker.update(
    makeCloseLaptopFrame(
      500,
      0.5,
      0.58,
      { x: 0.16, y: 1.03, visibility: 0.42 },
      { x: 0.74, y: 1.01, visibility: 0.45 },
    ),
  );
  assert.equal(drifted.phase, "writing");
  assert.deepEqual(drifted.neckWrite?.visitedSectors, []);
  assert.ok(Math.abs(drifted.neckWrite?.cursorX ?? 1) < 1e-6);
  assert.ok(Math.abs(drifted.neckWrite?.cursorY ?? 1) < 1e-6);

  // Real chin turn left (raw nose.x increases relative to ears) still hits L cleanly.
  const turnLeft = tracker.update(
    makeCloseLaptopFrame(
      600,
      0.555,
      0.58,
      { x: 0.16, y: 1.03, visibility: 0.42 },
      { x: 0.74, y: 1.01, visibility: 0.45 },
    ),
  );
  assert.equal(turnLeft.neckWrite?.newlyRecognizedSector, "L");
});

test("NeckWriteTracker refuses crooked Start-button calibration until user faces forward", () => {
  const tracker = new NeckWriteTracker();
  const makeFrame = (timestampMs: number, noseX: number, noseY: number) =>
    makePoseFrame(
      timestampMs,
      {
        [POSE_INDEX.NOSE]: { x: noseX, y: noseY },
        [POSE_INDEX.LEFT_EYE]: { x: 0.445, y: 0.51 },
        [POSE_INDEX.RIGHT_EYE]: { x: 0.555, y: 0.51 },
        [POSE_INDEX.LEFT_EAR]: { x: 0.395, y: 0.535 },
        [POSE_INDEX.RIGHT_EAR]: { x: 0.605, y: 0.535 },
        [POSE_INDEX.LEFT_SHOULDER]: { x: 0.22, y: 0.94, visibility: 0.6 },
        [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.78, y: 0.94, visibility: 0.6 },
      },
      { aspectRatio: 4 / 3 },
    );

  // User is still looking right/down-right toward the right-hand Start button for 600ms.
  let out = tracker.update(makeFrame(0, 0.43, 0.63));
  assert.equal(out.phase, "calibrating");
  assert.equal(out.neckWrite?.holdProgress, 0);
  assert.match(formatSessionGuidance(out.guidance, out.neckWrite), /转回正对镜头/);

  out = tracker.update(makeFrame(300, 0.43, 0.63));
  assert.equal(out.phase, "calibrating");
  assert.equal(out.neckWrite?.holdProgress, 0);

  out = tracker.update(makeFrame(600, 0.43, 0.63));
  assert.equal(out.phase, "calibrating");
  assert.equal(out.gateOk, false);

  // User turns back to face the camera straight ahead -> calibrates cleanly in 400ms.
  const centeredStart = tracker.update(makeFrame(700, 0.5, 0.58));
  assert.equal(centeredStart.phase, "calibrating");

  const ready = tracker.update(makeFrame(1100, 0.5, 0.58));
  assert.equal(ready.phase, "writing");
  assert.equal(ready.gateOk, true);
  assert.deepEqual(ready.neckWrite?.visitedSectors, []);
  assert.ok(Math.abs(ready.neckWrite?.cursorX ?? 1) < 1e-6);
  assert.ok(Math.abs(ready.neckWrite?.cursorY ?? 1) < 1e-6);
});

test("NeckWriteTracker calibrates and completes a full 米 even when shoulders are out of frame", () => {
  const tracker = new NeckWriteTracker();
  const offscreenShoulders: LandmarkOverrides = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.2, y: 1.32, visibility: 0.05 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.8, y: 1.32, visibility: 0.05 },
  };

  assert.equal(
    tracker.update(neckFrame(0, CENTER_X, CENTER_Y, offscreenShoulders)).phase,
    "calibrating",
  );
  const ready = tracker.update(
    neckFrame(400, CENTER_X, CENTER_Y, offscreenShoulders),
  );
  assert.equal(ready.phase, "writing");
  assert.equal(ready.gateOk, true);

  let t = 400;
  let completed = false;
  let last = ready;
  for (const [dx, dy] of DIRECTIONS) {
    t += 100;
    last = tracker.update(
      neckFrame(t, CENTER_X + dx, CENTER_Y + dy, offscreenShoulders),
    );
    if (last.repCompleted) {
      completed = true;
    }
    t += 50;
    last = tracker.update(neckFrame(t, CENTER_X, CENTER_Y, offscreenShoulders));
  }

  assert.equal(completed, true);
  assert.equal(last.reps, 1);
  assert.equal(last.phase, "centering");
});

test("NeckWriteTracker does not shift neutral center when recentering near outer CENTER_RADIUS", () => {
  const tracker = new NeckWriteTracker();
  let t = calibrate(tracker);
  const first = traceMi(tracker, t);
  assert.equal(first.last.reps, 1);
  assert.equal(first.last.phase, "centering");
  t = first.timeMs;

  // Hold near outer edge of CENTER_RADIUS (~0.40 normX) for 200ms -> unlocks rep 2
  // without overwriting the neutral zero point.
  const slightOffsetX = 0.008;
  tracker.update(neckFrame((t += 100), CENTER_X + slightOffsetX, CENTER_Y));
  const unlocked = tracker.update(
    neckFrame((t += 200), CENTER_X + slightOffsetX, CENTER_Y),
  );
  assert.equal(unlocked.phase, "writing");

  // Returning to true neutral center sits cleanly at (0, 0).
  const atTrueCenter = tracker.update(neckFrame((t += 50), CENTER_X, CENTER_Y));
  assert.ok(Math.abs(atTrueCenter.neckWrite?.cursorX ?? 1) < 1e-6);
  assert.ok(Math.abs(atTrueCenter.neckWrite?.cursorY ?? 1) < 1e-6);
});
