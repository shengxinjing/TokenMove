import type { PoseLandmarker, PoseLandmarkerResult } from "@mediapipe/tasks-vision";

type VisionBundle = typeof import("@mediapipe/tasks-vision");

export interface LoadedPoseLandmarker {
  landmarker: PoseLandmarker;
  delegate: "GPU" | "CPU";
}

let cachedPromise: Promise<LoadedPoseLandmarker> | null = null;
let visionBundlePromise: Promise<VisionBundle> | null = null;

const VISION_BUNDLE_URL = new URL(
  "../vendor/mediapipe/vision_bundle.mjs",
  import.meta.url,
).toString();
const WASM_DIR_URL = new URL(
  "../vendor/mediapipe/wasm",
  import.meta.url,
)
  .toString()
  .replace(/\/+$/, "");
const POSE_MODEL_URL = new URL(
  "../models/pose_landmarker_lite.task",
  import.meta.url,
).toString();

function loadVisionBundle(): Promise<VisionBundle> {
  // Dynamic import avoids a bare-specifier import map, which strict CSP blocks
  // for inline import maps. The bundle is still served from the same origin.
  return import(VISION_BUNDLE_URL) as Promise<VisionBundle>;
}

async function getVisionBundle(): Promise<VisionBundle> {
  if (!visionBundlePromise) {
    visionBundlePromise = loadVisionBundle().catch((error: unknown) => {
      visionBundlePromise = null;
      throw error;
    });
  }
  return visionBundlePromise;
}

async function createPoseLandmarker(): Promise<LoadedPoseLandmarker> {
  const vision = await getVisionBundle();
  const fileset = await vision.FilesetResolver.forVisionTasks(WASM_DIR_URL);

  try {
    const landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: POSE_MODEL_URL,
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputSegmentationMasks: false,
    });
    return { landmarker, delegate: "GPU" };
  } catch {
    const landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: POSE_MODEL_URL,
        delegate: "CPU",
      },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputSegmentationMasks: false,
    });
    return { landmarker, delegate: "CPU" };
  }
}

export async function getPoseLandmarker(): Promise<LoadedPoseLandmarker> {
  if (!cachedPromise) {
    cachedPromise = createPoseLandmarker().catch((error: unknown) => {
      cachedPromise = null;
      throw error;
    });
  }
  return cachedPromise;
}

export function detectPoseForVideo(
  landmarker: PoseLandmarker,
  video: HTMLVideoElement,
  timestampMs: number,
): PoseLandmarkerResult {
  return landmarker.detectForVideo(video, timestampMs);
}

export async function closeCachedPoseLandmarker(): Promise<void> {
  if (!cachedPromise) {
    return;
  }
  const current = cachedPromise;
  cachedPromise = null;
  try {
    const { landmarker } = await current;
    landmarker.close();
  } catch {
    // Ignore cleanup errors on page exit.
  }
}
