import type { Landmark, NormalizedLandmark } from "@mediapipe/tasks-vision";
import { POSE_INDEX } from "../../src/studio/web/exercises/pose-math.js";
import type { PoseFrame } from "../../src/studio/web/exercises/types.js";

export type LandmarkOverrides = Partial<Record<number, Partial<NormalizedLandmark>>>;
export type WorldLandmarkOverrides = Partial<Record<number, Partial<Landmark>>>;

export function createDefaultLandmarks(
  overrides: LandmarkOverrides = {},
): NormalizedLandmark[] {
  const points: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 0.99,
  }));

  const defaults: Record<number, NormalizedLandmark> = {
    [POSE_INDEX.NOSE]: { x: 0.5, y: 0.16, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_EYE]: { x: 0.47, y: 0.16, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_EYE]: { x: 0.53, y: 0.16, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_EAR]: { x: 0.46, y: 0.16, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_EAR]: { x: 0.54, y: 0.16, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.4, y: 0.25, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.6, y: 0.25, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_ELBOW]: { x: 0.36, y: 0.36, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_ELBOW]: { x: 0.64, y: 0.36, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_WRIST]: { x: 0.36, y: 0.45, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_WRIST]: { x: 0.64, y: 0.45, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_HIP]: { x: 0.43, y: 0.5, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_HIP]: { x: 0.57, y: 0.5, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_KNEE]: { x: 0.43, y: 0.72, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_KNEE]: { x: 0.57, y: 0.72, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_ANKLE]: { x: 0.43, y: 0.95, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_ANKLE]: { x: 0.57, y: 0.95, z: 0, visibility: 0.99 },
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

export function createStandingWorldLandmarks(
  overrides: WorldLandmarkOverrides = {},
): Landmark[] {
  const points: Landmark[] = Array.from({ length: 33 }, () => ({
    x: 0,
    y: 0,
    z: 0,
    visibility: 0.99,
  }));

  const defaults: Record<number, Landmark> = {
    [POSE_INDEX.LEFT_SHOULDER]: { x: -0.2, y: -0.5, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.2, y: -0.5, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_HIP]: { x: -0.1, y: 0, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_HIP]: { x: 0.1, y: 0, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_KNEE]: { x: -0.1, y: 0.45, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_KNEE]: { x: 0.1, y: 0.45, z: 0, visibility: 0.99 },
    [POSE_INDEX.LEFT_ANKLE]: { x: -0.1, y: 0.9, z: 0, visibility: 0.99 },
    [POSE_INDEX.RIGHT_ANKLE]: { x: 0.1, y: 0.9, z: 0, visibility: 0.99 },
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

export function createWorldLandmarksForKneeAngle(angleDeg: number): Landmark[] {
  // Hip above knee along -Y; ankle along unit vector rotated from +Y by (180 - angleDeg).
  const bendRad = ((180 - angleDeg) * Math.PI) / 180;
  const shinLen = 0.45;
  const dy = Math.cos(bendRad) * shinLen;
  const dz = Math.sin(bendRad) * shinLen;

  return createStandingWorldLandmarks({
    [POSE_INDEX.LEFT_HIP]: { x: -0.1, y: 0, z: 0 },
    [POSE_INDEX.LEFT_KNEE]: { x: -0.1, y: 0.45, z: 0 },
    [POSE_INDEX.LEFT_ANKLE]: { x: -0.1, y: 0.45 + dy, z: dz },
    [POSE_INDEX.RIGHT_HIP]: { x: 0.1, y: 0, z: 0 },
    [POSE_INDEX.RIGHT_KNEE]: { x: 0.1, y: 0.45, z: 0 },
    [POSE_INDEX.RIGHT_ANKLE]: { x: 0.1, y: 0.45 + dy, z: dz },
  });
}

export function makePoseFrame(
  timestampMs: number,
  overrides: LandmarkOverrides = {},
  options: {
    worldLandmarks?: Landmark[] | null;
    aspectRatio?: number;
  } = {},
): PoseFrame {
  return {
    landmarks: createDefaultLandmarks(overrides),
    worldLandmarks: options.worldLandmarks ?? null,
    timestampMs,
    aspectRatio: options.aspectRatio ?? 1,
  };
}
