export interface BilibiliSafeArea {
  readonly top?: number;
  readonly right?: number;
  readonly bottom?: number;
  readonly left?: number;
}

export interface BilibiliContainerState {
  readonly deviceType?: "phone" | "tablet" | "desktop" | "unknown" | string;
  readonly viewport?: {
    readonly width?: number;
    readonly height?: number;
  };
  readonly safeArea?: BilibiliSafeArea;
  readonly orientation?: "portrait" | "landscape" | string;
  readonly immersive?: boolean;
  readonly changedFields?: readonly string[];
}

export interface BilibiliToySdkLike {
  readonly isSupport?: (ability: string) => Promise<boolean> | boolean;
  readonly getContainerState?: () => Promise<BilibiliContainerState>;
  readonly onContainerChange?: (
    listener: (state: BilibiliContainerState) => void,
  ) => (() => void) | void;
}

export interface ResolvedBilibiliSafeInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const DESKTOP_BILIBILI_TOOLBAR_CLEARANCE_PX = 76;
export const MOBILE_BILIBILI_TOOLBAR_CLEARANCE_PX = 96;
export const APP_NON_IMMERSIVE_CLEARANCE_PX = 56;
export const APP_BILIBILI_CAPSULE_CLEARANCE_PX = 48;
export const FULL_TOPBAR_SDK_THRESHOLD_PX = 72;
export const MIN_BILIBILI_BOTTOM_INSET_PX = 16;
const MAX_SAFE_INSET_PX = 240;

function sanitizeInset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(MAX_SAFE_INSET_PX, value);
}

/**
 * Computes safe viewport insets for Bilibili Toy across Web (PC), the Bilibili
 * Toy mobile simulator, and Bilibili App (immersive & non-immersive).
 *
 * Official toy-sdk.js notes:
 * - On Web and in Bilibili's web previewer, container APIs are unsupported, yet
 *   Bilibili overlays a status bar (~44-47px) plus floating Follow / Capsule
 *   buttons (~36-40px) reaching ~84-88px from the top on mobile.
 * - In Bilibili App WebView, CSS env(safe-area-inset-*) often reports 0.
 * - safeArea.top covers the system status bar in immersive mode (typically 0 in
 *   non-immersive mode) and excludes the floating top-left/top-right capsules.
 */
export function computeBilibiliSafeInsets(
  state: BilibiliContainerState | null | undefined,
  viewportWidth: number,
): ResolvedBilibiliSafeInsets {
  const deviceType = state?.deviceType;
  const isCompact =
    deviceType === "phone" ||
    deviceType === "tablet" ||
    (deviceType !== "desktop" && viewportWidth <= 900);

  const fallbackTop = isCompact
    ? MOBILE_BILIBILI_TOOLBAR_CLEARANCE_PX
    : DESKTOP_BILIBILI_TOOLBAR_CLEARANCE_PX;

  const rawTop = sanitizeInset(state?.safeArea?.top);
  let top: number;
  if (rawTop <= 0) {
    if (
      isCompact &&
      (state?.immersive === false || state?.orientation === "landscape")
    ) {
      // Non-immersive portrait (container offsets status bar) or landscape
      // (no top status bar): keep clearance for floating capsules only.
      top = APP_NON_IMMERSIVE_CLEARANCE_PX;
    } else {
      top = fallbackTop;
    }
  } else if (rawTop < FULL_TOPBAR_SDK_THRESHOLD_PX) {
    // Status-bar-only inset reported by App SDK: add floating capsule clearance.
    const minCapsuleTop = isCompact
      ? APP_NON_IMMERSIVE_CLEARANCE_PX
      : DESKTOP_BILIBILI_TOOLBAR_CLEARANCE_PX;
    top = Math.max(
      minCapsuleTop,
      Math.round(rawTop + APP_BILIBILI_CAPSULE_CLEARANCE_PX),
    );
  } else {
    // Host already included full top bar height: add modest breathing room only.
    top = Math.round(rawTop + 10);
  }

  const right = Math.round(sanitizeInset(state?.safeArea?.right));
  const left = Math.round(sanitizeInset(state?.safeArea?.left));
  const rawBottom = sanitizeInset(state?.safeArea?.bottom);
  const bottom = Math.round(
    Math.max(MIN_BILIBILI_BOTTOM_INSET_PX, rawBottom + 12),
  );

  return { top, right, bottom, left };
}

export interface StyleTargetLike {
  readonly style: {
    setProperty(name: string, value: string): void;
  };
  readonly dataset?: Record<string, string | undefined>;
}

export function applyBilibiliSafeInsets(
  target: StyleTargetLike,
  insets: ResolvedBilibiliSafeInsets,
  state?: BilibiliContainerState | null,
): void {
  target.style.setProperty("--bili-top-inset", `${insets.top}px`);
  target.style.setProperty("--bili-right-inset", `${insets.right}px`);
  target.style.setProperty("--bili-bottom-inset", `${insets.bottom}px`);
  target.style.setProperty("--bili-left-inset", `${insets.left}px`);

  if (target.dataset) {
    if (typeof state?.immersive === "boolean") {
      target.dataset.biliImmersive = state.immersive ? "true" : "false";
    }
    if (typeof state?.deviceType === "string" && state.deviceType.length > 0) {
      target.dataset.biliDevice = state.deviceType;
    }
  }
}

async function isSdkAbilitySupported(
  sdk: BilibiliToySdkLike,
  ability: string,
): Promise<boolean> {
  if (typeof sdk.isSupport !== "function") {
    return false;
  }
  try {
    return Boolean(await sdk.isSupport(ability));
  } catch {
    return false;
  }
}

export interface InitBilibiliContainerOptions {
  readonly target?: StyleTargetLike;
  readonly getSdk?: () => BilibiliToySdkLike | undefined;
  readonly getViewportWidth?: () => number;
  readonly sdkScriptElement?: EventTarget | null;
  readonly resizeTarget?: EventTarget | null;
}

export function initBilibiliContainerInsets(
  options: InitBilibiliContainerOptions = {},
): () => void {
  const target: StyleTargetLike | undefined =
    options.target ??
    (typeof document !== "undefined" ? document.documentElement : undefined);
  if (!target) {
    return () => {};
  }

  const getViewportWidth =
    options.getViewportWidth ??
    (() => (typeof window !== "undefined" ? window.innerWidth : 1280));
  const getSdk =
    options.getSdk ??
    (() =>
      typeof window !== "undefined"
        ? (window as unknown as { toy?: BilibiliToySdkLike }).toy
        : undefined);
  const sdkScriptElement =
    options.sdkScriptElement !== undefined
      ? options.sdkScriptElement
      : typeof document !== "undefined"
        ? document.getElementById("bilibili-toy-sdk")
        : null;
  const resizeTarget =
    options.resizeTarget !== undefined
      ? options.resizeTarget
      : typeof window !== "undefined"
        ? window
        : null;

  let disposed = false;
  let sdkBound = false;
  let latestState: BilibiliContainerState | null = null;
  let unsubscribeContainer: (() => void) | null = null;

  const sync = (state: BilibiliContainerState | null): void => {
    if (disposed) {
      return;
    }
    if (state) {
      latestState = state;
    }
    const width =
      typeof state?.viewport?.width === "number" &&
      Number.isFinite(state.viewport.width) &&
      state.viewport.width > 0
        ? state.viewport.width
        : getViewportWidth();
    const insets = computeBilibiliSafeInsets(latestState, width);
    applyBilibiliSafeInsets(target, insets, latestState);
  };

  // Apply safe fallback immediately so first paint clears Bilibili's top toolbar.
  sync(null);

  const handleResize = (): void => {
    sync(latestState);
  };
  resizeTarget?.addEventListener("resize", handleResize);

  const bindSdk = async (sdk: BilibiliToySdkLike | undefined): Promise<void> => {
    if (disposed || sdkBound || !sdk) {
      return;
    }
    sdkBound = true;

    const canGet =
      typeof sdk.getContainerState === "function" &&
      (await isSdkAbilitySupported(sdk, "getContainerState"));
    if (canGet && !disposed) {
      try {
        const state = await sdk.getContainerState?.();
        if (state && !disposed) {
          sync(state);
        }
      } catch {
        // Unsupported on Web or older App versions; keep fallback insets.
      }
    }

    const canSubscribe =
      typeof sdk.onContainerChange === "function" &&
      (await isSdkAbilitySupported(sdk, "onContainerChange"));
    if (canSubscribe && !disposed) {
      try {
        const unsub = sdk.onContainerChange?.((nextState) => {
          sync(nextState);
        });
        if (typeof unsub === "function") {
          if (disposed) {
            unsub();
          } else {
            unsubscribeContainer = unsub;
          }
        }
      } catch {
        // onContainerChange throws synchronously on unsupported Web hosts.
      }
    }
  };

  const handleSdkLoad = (): void => {
    void bindSdk(getSdk());
  };

  const immediateSdk = getSdk();
  if (immediateSdk) {
    void bindSdk(immediateSdk);
  } else if (sdkScriptElement) {
    sdkScriptElement.addEventListener("load", handleSdkLoad);
  }

  return () => {
    disposed = true;
    resizeTarget?.removeEventListener("resize", handleResize);
    sdkScriptElement?.removeEventListener("load", handleSdkLoad);
    if (unsubscribeContainer) {
      try {
        unsubscribeContainer();
      } catch {
        // Best-effort cleanup on page exit.
      }
      unsubscribeContainer = null;
    }
  };
}
