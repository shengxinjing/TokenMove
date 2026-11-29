import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_FRAME_GAP_MS,
  POSE_INDEX,
  angle3D,
  aspectDistance,
  getHeadReference,
  inFrame,
  midpoint,
} from "../src/studio/web/exercises/pose-math.js";
import { createDefaultLandmarks } from "./support/pose.js";

test("angle3D computes right angle (90 deg) and straight angle (180 deg)", () => {
  const right = angle3D(
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
  );
  assert.ok(right !== null);
  assert.ok(Math.abs(right - 90) < 1e-6);

  const straight = angle3D(
    { x: 0, y: -1, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
  );
  assert.ok(straight !== null);
  assert.ok(Math.abs(straight - 180) < 1e-6);

  const degenerate = angle3D(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
  );
  assert.equal(degenerate, null);
});

test("aspectDistance scales horizontal delta by aspectRatio", () => {
  const dist1 = aspectDistance({ x: 0.2, y: 0.5 }, { x: 0.4, y: 0.5 }, 1);
  assert.ok(Math.abs(dist1 - 0.2) < 1e-9);

  const distWide = aspectDistance({ x: 0.2, y: 0.5 }, { x: 0.4, y: 0.5 }, 4 / 3);
  assert.ok(Math.abs(distWide - (0.2 * 4) / 3) < 1e-9);

  const diag = aspectDistance({ x: 0, y: 0 }, { x: 0.3, y: 0.4 }, 1);
  assert.ok(Math.abs(diag - 0.5) < 1e-9);
});

test("midpoint and inFrame boundaries behave deterministically", () => {
  const mid = midpoint({ x: 0.2, y: 0.4 }, { x: 0.6, y: 0.8 });
  assert.ok(Math.abs(mid.x - 0.4) < 1e-9);
  assert.ok(Math.abs(mid.y - 0.6) < 1e-9);
  assert.equal(inFrame({ x: -0.03, y: 1.03 }), true);
  assert.equal(inFrame({ x: -0.031, y: 0.5 }), false);
  assert.equal(inFrame({ x: 0.5, y: 1.031 }), false);
  assert.equal(MAX_FRAME_GAP_MS, 450);
});

test("getHeadReference returns source-specific scale without mixing eyes and ears", () => {
  const withBoth = createDefaultLandmarks({
    [POSE_INDEX.LEFT_EYE]: { x: 0.47, y: 0.16, visibility: 0.95 },
    [POSE_INDEX.RIGHT_EYE]: { x: 0.53, y: 0.16, visibility: 0.95 },
    [POSE_INDEX.LEFT_EAR]: { x: 0.44, y: 0.16, visibility: 0.95 },
    [POSE_INDEX.RIGHT_EAR]: { x: 0.56, y: 0.16, visibility: 0.95 },
  });
  const eyeRef = getHeadReference(withBoth, 1, 0.5);
  assert.ok(eyeRef !== null);
  assert.equal(eyeRef.source, "eyes");
  assert.ok(Math.abs(eyeRef.scale - 0.06) < 1e-9);

  const earsOnly = createDefaultLandmarks({
    [POSE_INDEX.LEFT_EYE]: { x: 0.47, y: 0.16, visibility: 0.1 },
    [POSE_INDEX.RIGHT_EYE]: { x: 0.53, y: 0.16, visibility: 0.1 },
    [POSE_INDEX.LEFT_EAR]: { x: 0.44, y: 0.16, visibility: 0.95 },
    [POSE_INDEX.RIGHT_EAR]: { x: 0.56, y: 0.16, visibility: 0.95 },
  });
  const earRef = getHeadReference(earsOnly, 1, 0.5);
  assert.ok(earRef !== null);
  assert.equal(earRef.source, "ears");
  assert.ok(Math.abs(earRef.scale - 0.12) < 1e-9);
});
