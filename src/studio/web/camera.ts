import { t } from "./i18n.js";

export type CameraFacingMode = "user" | "environment";
export type CameraPermissionState = "granted" | "denied" | "prompt" | "unknown";

export interface PermissionStatusLike {
  readonly state?: unknown;
  onchange?: (() => void) | null;
}

export interface CameraPermissionsNavigatorLike {
  readonly permissions?: {
    query?: (descriptor: { name: string }) => Promise<PermissionStatusLike>;
  };
  readonly mediaDevices?: {
    enumerateDevices?: () => Promise<
      ReadonlyArray<{ readonly kind?: unknown; readonly label?: unknown }>
    >;
  };
}

export interface CameraPermissionQueryResult {
  readonly state: CameraPermissionState;
  readonly status: PermissionStatusLike | null;
}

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
  useToySdk?: boolean;
}

interface ToyCameraSdk {
  requestCamera(options: { facingMode: CameraFacingMode }): Promise<MediaStream>;
  stopMedia(stream: MediaStream): Promise<void>;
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
  readonly permissionDenied: boolean;

  constructor(message: string, permissionDenied = false) {
    super(message);
    this.name = "CameraStartError";
    this.permissionDenied = permissionDenied;
  }
}

export function normalizeCameraPermissionState(
  state: unknown,
): CameraPermissionState {
  if (state === "granted" || state === "denied" || state === "prompt") {
    return state;
  }
  return "unknown";
}

export function isCameraPermissionDeniedError(error: unknown): boolean {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  return name === "NotAllowedError" || name === "PermissionDeniedError";
}

export async function queryCameraPermissionState(
  nav: CameraPermissionsNavigatorLike | null | undefined =
    typeof navigator !== "undefined"
      ? (navigator as unknown as CameraPermissionsNavigatorLike)
      : null,
): Promise<CameraPermissionQueryResult> {
  try {
    const query = nav?.permissions?.query;
    if (typeof query === "function") {
      const status = await query.call(nav?.permissions, { name: "camera" });
      const state = normalizeCameraPermissionState(status?.state);
      if (state !== "unknown") {
        return { state, status: status ?? null };
      }
    }
  } catch {
    // Fall back to device-label heuristic on browsers without camera Permissions API.
  }

  try {
    const enumerateDevices = nav?.mediaDevices?.enumerateDevices;
    if (typeof enumerateDevices === "function") {
      const devices = await enumerateDevices.call(nav?.mediaDevices);
      const hasLabeledCamera = devices.some(
        (device) =>
          device?.kind === "videoinput" &&
          typeof device.label === "string" &&
          device.label.trim().length > 0,
      );
      if (hasLabeledCamera) {
        return { state: "granted", status: null };
      }
    }
  } catch {
    // Ignore device enumeration failures.
  }

  return { state: "unknown", status: null };
}

export function shouldAutoStartOnExerciseSelect(options: {
  viewState: "idle" | "preparing" | "active" | "completed" | "error" | "paused";
  cameraPermissionGranted: boolean;
  isSameExercise: boolean;
}): boolean {
  if (
    options.isSameExercise ||
    options.viewState === "preparing" ||
    options.viewState === "active"
  ) {
    return false;
  }
  return options.cameraPermissionGranted || options.viewState === "completed";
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
    return t("camera.insecure");
  }

  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return t("camera.denied");
    case "NotFoundError":
    case "DevicesNotFoundError":
      return t("camera.notFound");
    case "NotReadableError":
    case "TrackStartError":
      return t("camera.inUse");
    default:
      return t("camera.generic");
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
  const {
    video,
    isCancelled,
    onTrackEnded,
    signal,
    facingMode = "user",
    useToySdk = false,
  } = options;

  if (isCancelled() || signal?.aborted || document.hidden) {
    throw new CameraCancelledError();
  }

  // The cross-origin Toy frame cannot capture directly. Its SDK asks the host
  // to acquire a video-only stream and relays it within the browser.
  const toy = useToySdk
    ? (window as Window & { toy?: ToyCameraSdk }).toy
    : undefined;
  if (
    useToySdk &&
    (typeof toy?.requestCamera !== "function" || typeof toy.stopMedia !== "function")
  ) {
    throw new CameraStartError(t("camera.toyUnavailable"));
  }

  let stream: MediaStream;
  try {
    stream = toy
      ? await toy.requestCamera({ facingMode })
      : await requestVideoStream(facingMode);
  } catch (error: unknown) {
    if (isCancelled() || signal?.aborted || document.hidden) {
      throw new CameraCancelledError();
    }
    if (toy) {
      const denied =
        isCameraPermissionDeniedError(error) ||
        (error !== null &&
          typeof error === "object" &&
          "type" in error &&
          error.type === "user_denied");
      throw new CameraStartError(
        t(denied ? "camera.toyDenied" : "camera.toyUnavailable"),
        denied,
      );
    }
    throw new CameraStartError(
      mapCameraError(error),
      isCameraPermissionDeniedError(error),
    );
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
    try {
      void toy?.stopMedia(stream).catch(() => undefined);
    } catch {
      // Always stop the received tracks, even if the host bridge has closed.
    }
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
    throw new CameraStartError(t("camera.playFailed"));
  }

  if (isCancelled() || signal?.aborted || document.hidden) {
    stop();
    throw new CameraCancelledError();
  }

  return { stream, stop };
}
