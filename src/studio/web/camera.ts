export type CameraFacingMode = "user" | "environment";

export interface CameraSessionHandle {
  readonly stream: MediaStream;
  stop(): void;
}

export interface StartCameraOptions {
  video: HTMLVideoElement;
  isCancelled: () => boolean;
  onTrackEnded: () => void;
  signal?: AbortSignal;
  facingMode?: CameraFacingMode;
}

export interface CameraGlobalLike {
  isSecureContext?: unknown;
  location?: {
    protocol?: unknown;
    hostname?: unknown;
  };
}

export class CameraCancelledError extends Error {
  constructor() {
    super("Camera startup cancelled");
    this.name = "CameraCancelledError";
  }
}

export class CameraStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CameraStartError";
  }
}

export function isCameraSecureContext(
  globalObj: CameraGlobalLike = globalThis as CameraGlobalLike,
): boolean {
  if (typeof globalObj.isSecureContext === "boolean") {
    return globalObj.isSecureContext;
  }
  const loc = globalObj.location;
  if (loc && typeof loc === "object") {
    const protocol = typeof loc.protocol === "string" ? loc.protocol : "";
    const hostname = typeof loc.hostname === "string" ? loc.hostname : "";
    if (protocol === "https:") {
      return true;
    }
    if (
      hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "::1" ||
      hostname === "[::1]"
    ) {
      return true;
    }
    if (protocol === "http:") {
      return false;
    }
  }
  return true;
}

export function resolveEffectiveFacingMode(
  stream: MediaStream | null | undefined,
  requested: CameraFacingMode,
): CameraFacingMode {
  try {
    const track = stream?.getVideoTracks?.()[0];
    const actual = track?.getSettings?.()?.facingMode;
    if (actual === "user" || actual === "environment") {
      return actual;
    }
  } catch {
    // Fall back to requested mode when track settings are unavailable.
  }
  return requested;
}

export function buildCameraConstraintCandidates(
  facingMode: CameraFacingMode,
  isPortrait: boolean,
): MediaStreamConstraints[] {
  return [
    {
      video: {
        width: { ideal: isPortrait ? 480 : 640 },
        height: { ideal: isPortrait ? 640 : 480 },
        facingMode,
      },
      audio: false,
    },
    {
      video: { facingMode },
      audio: false,
    },
    {
      video: true,
      audio: false,
    },
  ];
}

export function mapCameraError(
  error: unknown,
  globalObj: CameraGlobalLike = globalThis as CameraGlobalLike,
): string {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : "";

  if (
    !isCameraSecureContext(globalObj) ||
    name === "SecurityError" ||
    name === "NotSupportedError" ||
    message.includes("getUserMedia")
  ) {
    return "当前浏览器无法启用摄像头：手机端需要通过 HTTPS（https://）或本机 127.0.0.1 访问才能授权摄像头";
  }

  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "摄像头权限被拒绝，请在浏览器站点设置中允许摄像头后重试";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "没有找到可用摄像头，请检查设备连接或切换前置/后置镜头";
    case "NotReadableError":
    case "TrackStartError":
      return "摄像头被其他应用占用，关闭后重试";
    default:
      return "无法打开摄像头，请检查设备状态或浏览器权限后重试";
  }
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore individual track stop errors during cleanup.
    }
  }
}

export function clearVideoElement(
  video: HTMLVideoElement,
  expectedStream?: MediaStream | null,
): void {
  if (expectedStream && video.srcObject !== expectedStream) {
    return;
  }
  try {
    video.pause();
  } catch {
    // Ignore pause errors.
  }
  video.srcObject = null;
}

function racePlayWithAbort(
  playPromise: Promise<void>,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!signal) {
    return playPromise;
  }
  if (signal.aborted) {
    return Promise.reject(new CameraCancelledError());
  }
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new CameraCancelledError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    playPromise.then(
      () => {
        cleanup();
        resolve();
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function isPortraitViewport(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(orientation: portrait)").matches;
  }
  return window.innerHeight > window.innerWidth;
}

async function requestVideoStream(
  facingMode: CameraFacingMode = "user",
): Promise<MediaStream> {
  if (!isCameraSecureContext() || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("getUserMedia is not available in this browser context");
  }

  const candidates = buildCameraConstraintCandidates(
    facingMode,
    isPortraitViewport(),
  );

  let lastError: unknown = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    if (!candidate) {
      continue;
    }
    try {
      return await navigator.mediaDevices.getUserMedia(candidate);
    } catch (error: unknown) {
      lastError = error;
      const name =
        error && typeof error === "object" && "name" in error
          ? String((error as { name?: unknown }).name ?? "")
          : "";
      const isConstraintError =
        name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError";
      const isEnvNotFoundFallback =
        facingMode === "environment" &&
        (name === "NotFoundError" || name === "DevicesNotFoundError");
      if ((isConstraintError || isEnvNotFoundFallback) && i < candidates.length - 1) {
        continue;
      }
      throw error;
    }
  }
  throw lastError ?? new Error("Unable to acquire video stream");
}

export async function startCamera(
  options: StartCameraOptions,
): Promise<CameraSessionHandle> {
  const { video, isCancelled, onTrackEnded, signal, facingMode = "user" } = options;

  if (isCancelled() || signal?.aborted || document.hidden) {
    throw new CameraCancelledError();
  }

  let stream: MediaStream;
  try {
    stream = await requestVideoStream(facingMode);
  } catch (error: unknown) {
    if (isCancelled() || signal?.aborted) {
      throw new CameraCancelledError();
    }
    throw new CameraStartError(mapCameraError(error));
  }

  let stopped = false;
  const trackCleanups: Array<() => void> = [];

  const onAbort = () => {
    stop();
  };

  const stop = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    signal?.removeEventListener("abort", onAbort);
    for (const cleanup of trackCleanups) {
      cleanup();
    }
    trackCleanups.length = 0;
    stopMediaStream(stream);
    clearVideoElement(video, stream);
  };

  signal?.addEventListener("abort", onAbort, { once: true });

  // Handle late permission resolution after cancel, tab hide, or page exit.
  if (isCancelled() || signal?.aborted || document.hidden) {
    stop();
    throw new CameraCancelledError();
  }

  for (const track of stream.getTracks()) {
    const handleEnded = () => {
      if (stopped) {
        return;
      }
      stop();
      onTrackEnded();
    };
    track.addEventListener("ended", handleEnded);
    trackCleanups.push(() => {
      track.removeEventListener("ended", handleEnded);
    });
  }

  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;

  try {
    await racePlayWithAbort(video.play(), signal);
  } catch (error: unknown) {
    stop();
    if (error instanceof CameraCancelledError || isCancelled() || signal?.aborted) {
      throw new CameraCancelledError();
    }
    throw new CameraStartError(
      "摄像头画面无法播放，请检查浏览器权限或设备状态后重试",
    );
  }

  if (isCancelled() || signal?.aborted || document.hidden) {
    stop();
    throw new CameraCancelledError();
  }

  return { stream, stop };
}
