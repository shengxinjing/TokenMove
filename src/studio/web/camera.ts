export interface CameraSessionHandle {
  readonly stream: MediaStream;
  stop(): void;
}

export interface StartCameraOptions {
  video: HTMLVideoElement;
  isCancelled: () => boolean;
  onTrackEnded: () => void;
  signal?: AbortSignal;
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

export function mapCameraError(error: unknown): string {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";

  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "摄像头权限被拒绝，请在浏览器站点设置中允许摄像头后重试";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "没有找到可用摄像头，当前原型可先跳过（Phase 2 会提供稍后 30 分钟）";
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

async function requestVideoStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("getUserMedia is not available in this browser context");
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: "user",
      },
      audio: false,
    });
  } catch (error: unknown) {
    const name =
      error && typeof error === "object" && "name" in error
        ? String((error as { name?: unknown }).name ?? "")
        : "";
    if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") {
      return await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
    }
    throw error;
  }
}

export async function startCamera(
  options: StartCameraOptions,
): Promise<CameraSessionHandle> {
  const { video, isCancelled, onTrackEnded, signal } = options;

  if (isCancelled() || signal?.aborted || document.hidden) {
    throw new CameraCancelledError();
  }

  let stream: MediaStream;
  try {
    stream = await requestVideoStream();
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
