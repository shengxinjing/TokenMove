import type { PoseLandmarker, PoseLandmarkerResult } from "@mediapipe/tasks-vision";

type VisionBundle = typeof import("@mediapipe/tasks-vision");

export interface LoadedPoseLandmarker {
  landmarker: PoseLandmarker;
  delegate: "GPU" | "CPU";
}

export type PosePreloadStage = "engine" | "model" | "init" | "ready";

export interface PosePreloadProgress {
  stage: PosePreloadStage;
  progress: number;
  loadedBytes?: number;
  totalBytes?: number;
}

const EXPECTED_MODEL_BYTES = 5_777_746;
const EXPECTED_WASM_BYTES = 9_574_032;

let cachedPromise: Promise<LoadedPoseLandmarker> | null = null;
let visionBundlePromise: Promise<VisionBundle> | null = null;
let landmarkerReady = false;
let latestProgress: PosePreloadProgress | null = null;
let loadGeneration = 0;
const progressListeners = new Set<(progress: PosePreloadProgress) => void>();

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

export async function readResponseBytesWithProgress(
  response: Response,
  options: {
    fallbackTotalBytes: number;
    collectBytes: boolean;
    onProgress?: (loadedBytes: number, totalBytes: number) => void;
  },
): Promise<Uint8Array> {
  const headerLen = response.headers.get("content-length");
  const parsedLen = headerLen ? Number.parseInt(headerLen, 10) : Number.NaN;
  const expectedTotal =
    Number.isFinite(parsedLen) && parsedLen > 0
      ? parsedLen
      : Math.max(1, options.fallbackTotalBytes);

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value && value.byteLength > 0) {
          loaded += value.byteLength;
          if (options.collectBytes) {
            chunks.push(value);
          }
          options.onProgress?.(loaded, Math.max(expectedTotal, loaded));
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (!options.collectBytes) {
      return new Uint8Array(0);
    }
    if (chunks.length === 1) {
      return chunks[0]!;
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }

  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  options.onProgress?.(bytes.byteLength, Math.max(expectedTotal, bytes.byteLength));
  return options.collectBytes ? bytes : new Uint8Array(0);
}

function notifyProgress(progress: PosePreloadProgress): void {
  latestProgress = progress;
  for (const listener of progressListeners) {
    try {
      listener(progress);
    } catch {
      // Never allow a UI listener failure to interrupt model initialization.
    }
  }
}

export function isPoseLandmarkerReady(): boolean {
  return landmarkerReady;
}

export function getPosePreloadProgress(): PosePreloadProgress | null {
  return latestProgress;
}

export function onPosePreloadProgress(
  listener: (progress: PosePreloadProgress) => void,
): () => void {
  progressListeners.add(listener);
  if (latestProgress) {
    listener(latestProgress);
  }
  return () => {
    progressListeners.delete(listener);
  };
}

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

async function createPoseLandmarker(
  generation: number,
): Promise<LoadedPoseLandmarker> {
  let maxProgress = 0;
  const emit = (
    stage: PosePreloadStage,
    rawProgress: number,
    loadedBytes?: number,
    totalBytes?: number,
  ): void => {
    if (generation !== loadGeneration) {
      return;
    }
    const clamped =
      stage === "ready"
        ? 1
        : Math.max(maxProgress, Math.min(0.99, rawProgress));
    maxProgress = clamped;
    notifyProgress({
      stage,
      progress: clamped,
      ...(loadedBytes !== undefined ? { loadedBytes } : {}),
      ...(totalBytes !== undefined ? { totalBytes } : {}),
    });
  };

  emit("engine", 0.04);
  const vision = await getVisionBundle();
  const fileset = await vision.FilesetResolver.forVisionTasks(WASM_DIR_URL);
  emit("model", 0.1);

  let wasmLoaded = 0;
  let wasmTotal = EXPECTED_WASM_BYTES;
  let modelLoaded = 0;
  let modelTotal = EXPECTED_MODEL_BYTES;

  const emitAssetProgress = () => {
    const loaded = wasmLoaded + modelLoaded;
    const total = Math.max(1, wasmTotal + modelTotal);
    const ratio = Math.min(1, loaded / total);
    emit("model", 0.1 + ratio * 0.74, loaded, total);
  };

  // Download the WASM binary (into browser HTTP cache without retaining in JS RAM)
  // and the pose model buffer in parallel so cold starts are faster and report
  // true byte-level download progress.
  const warmWasmPromise = (async () => {
    try {
      const response = await fetch(fileset.wasmBinaryPath, {
        cache: "force-cache",
      });
      if (!response.ok) {
        return;
      }
      await readResponseBytesWithProgress(response, {
        fallbackTotalBytes: EXPECTED_WASM_BYTES,
        collectBytes: false,
        onProgress: (loaded, total) => {
          wasmLoaded = loaded;
          wasmTotal = total;
          emitAssetProgress();
        },
      });
    } catch {
      // Soft prefetch only; MediaPipe will still surface any real WASM load error.
    }
  })();

  const fetchModelPromise = (async (): Promise<Uint8Array> => {
    const response = await fetch(POSE_MODEL_URL, {
      cache: "force-cache",
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch pose model: HTTP ${response.status}`);
    }
    return readResponseBytesWithProgress(response, {
      fallbackTotalBytes: EXPECTED_MODEL_BYTES,
      collectBytes: true,
      onProgress: (loaded, total) => {
        modelLoaded = loaded;
        modelTotal = total;
        emitAssetProgress();
      },
    });
  })();

  const [modelBytes] = await Promise.all([fetchModelPromise, warmWasmPromise]);
  emit("init", 0.86);

  try {
    // Pass a copied buffer on GPU attempt so CPU fallback still has an intact buffer
    // if the WebGL path detaches or consumes the input Uint8Array.
    const landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetBuffer: modelBytes.slice(),
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputSegmentationMasks: false,
    });
    if (generation === loadGeneration) {
      landmarkerReady = true;
      emit("ready", 1);
    }
    return { landmarker, delegate: "GPU" };
  } catch {
    emit("init", 0.92);
    const landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetBuffer: modelBytes,
        delegate: "CPU",
      },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputSegmentationMasks: false,
    });
    if (generation === loadGeneration) {
      landmarkerReady = true;
      emit("ready", 1);
    }
    return { landmarker, delegate: "CPU" };
  }
}

export async function getPoseLandmarker(): Promise<LoadedPoseLandmarker> {
  if (!cachedPromise) {
    const generation = ++loadGeneration;
    landmarkerReady = false;
    cachedPromise = createPoseLandmarker(generation).catch((error: unknown) => {
      if (generation === loadGeneration) {
        cachedPromise = null;
        landmarkerReady = false;
        latestProgress = null;
      }
      throw error;
    });
  }
  return cachedPromise;
}

export async function preloadPoseLandmarker(
  onProgress?: (progress: PosePreloadProgress) => void,
): Promise<LoadedPoseLandmarker> {
  const unsubscribe = onProgress ? onPosePreloadProgress(onProgress) : null;
  try {
    return await getPoseLandmarker();
  } finally {
    unsubscribe?.();
  }
}

export function detectPoseForVideo(
  landmarker: PoseLandmarker,
  video: HTMLVideoElement,
  timestampMs: number,
): PoseLandmarkerResult {
  return landmarker.detectForVideo(video, timestampMs);
}

export async function closeCachedPoseLandmarker(): Promise<void> {
  loadGeneration += 1;
  landmarkerReady = false;
  latestProgress = null;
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
