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

export const MAX_BILIBILI_SAFE_INSET_PX = 240;

/**
 * Floating capsule bar height below the system status bar in Bilibili's
 * immersive Toy detail view (top: 55px, height: 32px -> bottom: 87px in
 * Bilibili's own 375x810 MobileDetailPreview shell).
 *
 * Official Toy SDK safe-area docs (2026-11-17) explicitly state:
 * - safeArea.top covers the system status bar in immersive mode (0 in
 *   non-immersive mode where the container already offsets top chrome).
 * - Host floating capsule buttons are NOT included in safeArea; interactive
 *   header controls must reserve extra clearance unless the host already
 *   reports a combined top inset >= BILIBILI_FULL_TOPBAR_THRESHOLD_PX.
 */
export const BILIBILI_CAPSULE_CLEARANCE_PX = 44;
export const BILIBILI_FULL_TOPBAR_THRESHOLD_PX = 84;
export const BILIBILI_IMMERSIVE_PORTRAIT_MIN_TOP_PX = 88;
export const BILIBILI_IMMERSIVE_PREVIEW_MIN_ASPECT = 1.8;

export interface BilibiliViewportContext {
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly locationSearch?: string;
}

function sanitizeInset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(MAX_BILIBILI_SAFE_INSET_PX, Math.round(value));
}

export function isBilibiliMobilePreviewSearch(
  search: string | undefined,
): boolean {
  if (!search) {
    return false;
  }
  const params = new URLSearchParams(search);
  return params.get("preview") === "1" && params.get("mobile") === "1";
}

/**
 * Resolves safe viewport insets across all Bilibili Toy host environments:
 *
 * 1. Bilibili App non-immersive mode (legacy header): host offsets top chrome
 *    outside the WebView and reports immersive=false, safeArea.top=0 -> 0px.
 * 2. Bilibili App immersive mode (default for newly published Toys): host
 *    overlays status bar (reported in safeArea.top) AND floating capsules
 *    (explicitly excluded from safeArea per official docs) -> add capsule
 *    clearance unless safeArea.top already covers the combined header (>= 84px).
 * 3. Bilibili creator mobile previewer (?preview=1&mobile=1): runs in desktop
 *    Web where SDK container APIs throw unsupported. Legacy Toys get a 100px
 *    outer header (375x632 iframe, aspect ~1.69 -> 0px); immersive Toys overlay
 *    status bar + capsules inside the full 375x732 iframe (aspect ~1.95 -> 88px).
 * 4. PC Web / external browsers -> 0px.
 */
export function computeBilibiliSafeInsets(
  state: BilibiliContainerState | null | undefined,
  context?: number | BilibiliViewportContext,
): ResolvedBilibiliSafeInsets {
  const ctx: BilibiliViewportContext =
    typeof context === "number" ? { viewportWidth: context } : (context ?? {});

  if (!state) {
    const width = ctx.viewportWidth ?? 0;
    const height = ctx.viewportHeight ?? 0;
    if (
      isBilibiliMobilePreviewSearch(ctx.locationSearch) &&
      width > 0 &&
      height > 0 &&
      height / width >= BILIBILI_IMMERSIVE_PREVIEW_MIN_ASPECT
    ) {
      return {
        top: BILIBILI_IMMERSIVE_PORTRAIT_MIN_TOP_PX,
        right: 0,
        bottom: 0,
        left: 0,
      };
    }
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }

  const rawTop = sanitizeInset(state.safeArea?.top);
  const right = sanitizeInset(state.safeArea?.right);
  const bottom = sanitizeInset(state.safeArea?.bottom);
  const left = sanitizeInset(state.safeArea?.left);

  if (state.immersive === false && rawTop === 0) {
    return { top: 0, right, bottom, left };
  }

  const isImmersive = state.immersive === true || rawTop > 0;
  if (!isImmersive) {
    return { top: 0, right, bottom, left };
  }

  const vpWidth =
    typeof state.viewport?.width === "number" && state.viewport.width > 0
      ? state.viewport.width
      : (ctx.viewportWidth ?? 0);
  const vpHeight =
    typeof state.viewport?.height === "number" && state.viewport.height > 0
      ? state.viewport.height
      : (ctx.viewportHeight ?? 0);
  const isLandscape =
    state.orientation === "landscape" ||
    (state.orientation !== "portrait" &&
      vpWidth > 0 &&
      vpHeight > 0 &&
      vpWidth > vpHeight);

  let top = rawTop;
  if (rawTop < BILIBILI_FULL_TOPBAR_THRESHOLD_PX) {
    top = isLandscape
      ? Math.max(
          rawTop + BILIBILI_CAPSULE_CLEARANCE_PX,
          BILIBILI_CAPSULE_CLEARANCE_PX,
        )
      : Math.max(
          rawTop + BILIBILI_CAPSULE_CLEARANCE_PX,
          BILIBILI_IMMERSIVE_PORTRAIT_MIN_TOP_PX,
        );
  }

  return {
    top: Math.min(MAX_BILIBILI_SAFE_INSET_PX, top),
    right,
    bottom,
    left,
  };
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
  readonly getViewportHeight?: () => number;
  readonly getLocationSearch?: () => string;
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
  const getViewportHeight =
    options.getViewportHeight ??
    (() => (typeof window !== "undefined" ? window.innerHeight : 720));
  const getLocationSearch =
    options.getLocationSearch ??
    (() => (typeof window !== "undefined" ? window.location.search : ""));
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
    const height =
      typeof state?.viewport?.height === "number" &&
      Number.isFinite(state.viewport.height) &&
      state.viewport.height > 0
        ? state.viewport.height
        : getViewportHeight();
    const insets = computeBilibiliSafeInsets(latestState, {
      viewportWidth: width,
      viewportHeight: height,
      locationSearch: getLocationSearch(),
    });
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
