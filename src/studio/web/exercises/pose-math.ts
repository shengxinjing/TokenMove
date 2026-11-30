import type { Landmark, NormalizedLandmark } from "@mediapipe/tasks-vision";

export const POSE_INDEX = {
  NOSE: 0,
  LEFT_EYE: 2,
  RIGHT_EYE: 5,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_PINKY: 17,
  RIGHT_PINKY: 18,
  LEFT_INDEX: 19,
  RIGHT_INDEX: 20,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
} as const;

export const IN_FRAME_MIN = -0.03;
export const IN_FRAME_MAX = 1.03;
export const MAX_FRAME_GAP_MS = 450;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

export function inFrame(point: Pick<NormalizedLandmark, "x" | "y">): boolean {
  return (
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    point.x >= IN_FRAME_MIN &&
    point.x <= IN_FRAME_MAX &&
    point.y >= IN_FRAME_MIN &&
    point.y <= IN_FRAME_MAX
  );
}

export function getVisibility(
  landmark: Pick<NormalizedLandmark, "visibility"> | undefined,
): number {
  if (!landmark || typeof landmark.visibility !== "number" || !Number.isFinite(landmark.visibility)) {
    return 0;
  }
  return landmark.visibility;
}

export function isLandmarkVisibleInFrame(
  landmark: NormalizedLandmark | undefined,
  minVisibility: number,
): landmark is NormalizedLandmark {
  if (!landmark) {
    return false;
  }
  return getVisibility(landmark) >= minVisibility && inFrame(landmark);
}

export function isWorldLandmarkVisible(
  landmark: Landmark | undefined,
  minVisibility: number,
): landmark is Landmark {
  if (!landmark) {
    return false;
  }
  return (
    Number.isFinite(landmark.x) &&
    Number.isFinite(landmark.y) &&
    Number.isFinite(landmark.z) &&
    getVisibility(landmark) >= minVisibility
  );
}

export function aspectDistance(
  a: Pick<NormalizedLandmark, "x" | "y">,
  b: Pick<NormalizedLandmark, "x" | "y">,
  aspectRatio: number,
): number {
  const safeAspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const dx = (a.x - b.x) * safeAspect;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

export function midpoint(
  a: Pick<NormalizedLandmark, "x" | "y">,
  b: Pick<NormalizedLandmark, "x" | "y">,
): { x: number; y: number } {
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  };
}

export interface HeadReference {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly source: "eyes" | "ears";
}

/**
 * Returns a stable head anchor for neck/shoulder tracking. Prefer the eye
 * midpoint (visible in most desk shots), fall back to ears when eyes are
 * occluded. The scale is the largest available facial width, used to make
 * displacement thresholds independent of camera distance.
 */
export function getHeadReference(
  landmarks: readonly NormalizedLandmark[],
  aspectRatio: number,
  minVisibility: number,
): HeadReference | null {
  const leftEye = landmarks[POSE_INDEX.LEFT_EYE];
  const rightEye = landmarks[POSE_INDEX.RIGHT_EYE];
  const leftEar = landmarks[POSE_INDEX.LEFT_EAR];
  const rightEar = landmarks[POSE_INDEX.RIGHT_EAR];

  let eyeMid: { x: number; y: number } | null = null;
  let eyeScale = 0;
  if (
    leftEye &&
    rightEye &&
    isLandmarkVisibleInFrame(leftEye, minVisibility) &&
    isLandmarkVisibleInFrame(rightEye, minVisibility)
  ) {
    eyeMid = midpoint(leftEye, rightEye);
    eyeScale = aspectDistance(leftEye, rightEye, aspectRatio);
  }

  let earMid: { x: number; y: number } | null = null;
  let earScale = 0;
  if (
    leftEar &&
    rightEar &&
    isLandmarkVisibleInFrame(leftEar, minVisibility) &&
    isLandmarkVisibleInFrame(rightEar, minVisibility)
  ) {
    earMid = midpoint(leftEar, rightEar);
    earScale = aspectDistance(leftEar, rightEar, aspectRatio);
  }

  if (eyeMid) {
    return { x: eyeMid.x, y: eyeMid.y, scale: eyeScale, source: "eyes" };
  }
  if (earMid) {
    return { x: earMid.x, y: earMid.y, scale: earScale, source: "ears" };
  }
  return null;
}

export function angle3D(
  a: Pick<Landmark, "x" | "y" | "z">,
  b: Pick<Landmark, "x" | "y" | "z">,
  c: Pick<Landmark, "x" | "y" | "z">,
): number | null {
  const bax = a.x - b.x;
  const bay = a.y - b.y;
  const baz = a.z - b.z;

  const bcx = c.x - b.x;
  const bcy = c.y - b.y;
  const bcz = c.z - b.z;

  const magBA = Math.hypot(bax, bay, baz);
  const magBC = Math.hypot(bcx, bcy, bcz);
  if (!Number.isFinite(magBA) || !Number.isFinite(magBC) || magBA < 1e-6 || magBC < 1e-6) {
    return null;
  }

  const dot = bax * bcx + bay * bcy + baz * bcz;
  const cosTheta = clamp(dot / (magBA * magBC), -1, 1);
  return (Math.acos(cosTheta) * 180) / Math.PI;
}
