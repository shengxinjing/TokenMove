import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VOICE_CLIP_RELATIVE_PATHS } from "./web/voice-clips.js";

export interface BreakCompleteResult {
  kind: "completed" | "already-completed" | "inactive";
  completedAt?: string;
  activeBreakId?: string | null;
  phase?: string;
  resetCycle?: boolean;
}

export interface StudioStatusPayload {
  ok: true;
  mode: "standalone" | "daemon";
  phase?: string;
  virtualTokens?: number;
  thresholdTokens?: number;
  percent?: number;
  activeBreakId: string | null;
  cycleStartedAtMs?: number;
  cycleGeneration?: number;
  dueSinceMs?: number | null;
  snoozedUntilMs?: number | null;
  snoozeMinutes?: number;
  cooldownUntilMs?: number | null;
  activeWindowUntilMs?: number | null;
  lastNotifiedAtMs?: number | null;
  originPolicy?: string;
  triggerMode?: "token" | "interval" | "hybrid";
  intervalMinutes?: number | null;
  intervalElapsedMs?: number;
  intervalRemainingMs?: number | null;
  magpieHealthy?: boolean;
  lastPollAtMs?: number | null;
  presenceMode?: "native" | "manual-fallback";
  presenceReason?: string | null;
  coverageGaps?: ReadonlyArray<{ atMs: number; reason: string }>;
  stats?: { completedCount: number; snoozedCount: number; notifiedCount: number };
}

export interface StudioSettingsUpdate {
  triggerMode?: "token" | "interval" | "hybrid";
  intervalMinutes?: number | null;
}

export interface StudioBreakBridge {
  readonly mode: "standalone" | "daemon";
  getStatus(): Promise<StudioStatusPayload> | StudioStatusPayload;
  startBreak(
    breakId: string,
    attemptId?: string,
    expectedSnoozeCount?: number,
  ):
    | Promise<{
        ok: boolean;
        activeBreakId: string | null;
        attemptId?: string | null;
      }>
    | {
        ok: boolean;
        activeBreakId: string | null;
        attemptId?: string | null;
      };
  cancelBreak(
    breakId: string,
    attemptId?: string,
  ):
    | Promise<{ ok: boolean; activeBreakId: string | null }>
    | { ok: boolean; activeBreakId: string | null };
  completeBreak(
    breakId: string,
  ): Promise<BreakCompleteResult> | BreakCompleteResult;
  snooze(
    minutes?: number,
    breakId?: string,
    attemptId?: string,
  ):
    | Promise<{
        ok: boolean;
        snoozedUntilMs: number | null;
        phase?: string;
        snoozedCount?: number;
        inactive?: boolean;
        activeBreakId?: string | null;
        error?: string;
      }>
    | {
        ok: boolean;
        snoozedUntilMs: number | null;
        phase?: string;
        snoozedCount?: number;
        inactive?: boolean;
        activeBreakId?: string | null;
        error?: string;
      };
  recordTaskStart?(
    source: string,
  ): Promise<{ ok: boolean; notified: boolean }> | { ok: boolean; notified: boolean };
  triggerBreak?(
    notify?: boolean,
  ):
    | Promise<{
        ok: boolean;
        breakId?: string;
        phase?: string;
        created?: boolean;
        notified?: boolean;
        studioUrl?: string;
        error?: string;
      }>
    | {
        ok: boolean;
        breakId?: string;
        phase?: string;
        created?: boolean;
        notified?: boolean;
        studioUrl?: string;
        error?: string;
      };
  completeManualBreak?(
    breakId: string,
    expectedCycleStartedAtMs?: number | null,
    expectedCycleGeneration?: number | null,
  ): Promise<BreakCompleteResult> | BreakCompleteResult;
  updateSettings?(
    patch: StudioSettingsUpdate,
  ):
    | Promise<{
        ok: boolean;
        status?: StudioStatusPayload;
        error?: string;
        validationError?: boolean;
        statusCode?: number;
      }>
    | {
        ok: boolean;
        status?: StudioStatusPayload;
        error?: string;
        validationError?: boolean;
        statusCode?: number;
      };
}

export interface StudioServerOptions {
  port?: number;
  host?: string;
  bridge?: StudioBreakBridge;
  authToken?: string;
  initialActiveBreakId?: string | null;
}

export interface StartedStudioServer {
  server: http.Server;
  host: string;
  port: number;
  url: string;
}

export interface CanonicalAuthority {
  origin: string;
  url: string;
  acceptedHosts: ReadonlySet<string>;
}

export function buildCanonicalAuthority(port: number): CanonicalAuthority {
  const parsed = new URL(`http://${DEFAULT_HOST}:${port}`);
  const origin = parsed.origin;
  const acceptedHosts = new Set<string>([parsed.host]);
  if (port === 80) {
    acceptedHosts.add(`${DEFAULT_HOST}:80`);
  }
  return {
    origin,
    url: origin,
    acceptedHosts,
  };
}

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4193;
const MAX_COMPLETION_BODY_BYTES = 8 * 1024;
const MIN_SNOOZE_MINUTES = 1;
const MAX_SNOOZE_MINUTES = 180;
const MIN_INTERVAL_MINUTES = 1;
const MAX_INTERVAL_MINUTES = 240;
const MAX_ATTEMPT_ID_LENGTH = 128;
const BREAK_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const WASM_ALLOWLIST: Readonly<Record<string, { contentType: string; cacheControl: string }>> = {
  "vision_wasm_internal.js": {
    contentType: "text/javascript; charset=utf-8",
    cacheControl: "no-cache",
  },
  "vision_wasm_internal.wasm": {
    contentType: "application/wasm",
    cacheControl: "public, max-age=3600",
  },
  "vision_wasm_nosimd_internal.js": {
    contentType: "text/javascript; charset=utf-8",
    cacheControl: "no-cache",
  },
  "vision_wasm_nosimd_internal.wasm": {
    contentType: "application/wasm",
    cacheControl: "public, max-age=3600",
  },
};

interface StudioPaths {
  publicDir: string;
  webDir: string;
  assetsDir: string;
}

function resolveStudioPaths(): StudioPaths {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = path.resolve(currentDir, "../../..");
  return {
    publicDir: path.join(projectRoot, "src/studio/public"),
    webDir: path.join(projectRoot, "dist/src/studio/web"),
    assetsDir: path.join(projectRoot, "assets"),
  };
}

function resolveMediaPipeDir(): string | null {
  try {
    const require = createRequire(import.meta.url);
    const entryPath = require.resolve("@mediapipe/tasks-vision");
    return path.dirname(entryPath);
  } catch {
    return null;
  }
}

function createStandaloneBridge(
  initialActiveBreakId: string | null = null,
): StudioBreakBridge {
  let activeBreakId = initialActiveBreakId;
  const completedBreaks = new Map<string, string>();

  return {
    mode: "standalone",
    getStatus() {
      return {
        ok: true,
        mode: "standalone",
        phase: activeBreakId ? "DUE" : "IDLE",
        activeBreakId,
      };
    },
    startBreak(
      breakId: string,
      attemptId?: string,
      _expectedSnoozeCount?: number,
    ) {
      if (activeBreakId !== null && breakId === activeBreakId) {
        return {
          ok: true,
          activeBreakId,
          ...(attemptId !== undefined ? { attemptId } : {}),
        };
      }
      return { ok: false, activeBreakId };
    },
    cancelBreak(breakId: string, _attemptId?: string) {
      if (activeBreakId !== null && breakId === activeBreakId) {
        return { ok: true, activeBreakId };
      }
      return { ok: false, activeBreakId };
    },
    completeBreak(breakId: string): BreakCompleteResult {
      const existingCompletedAt = completedBreaks.get(breakId);
      if (existingCompletedAt !== undefined) {
        return {
          kind: "already-completed",
          completedAt: existingCompletedAt,
          activeBreakId,
        };
      }
      if (activeBreakId !== null && breakId === activeBreakId) {
        const completedAt = new Date().toISOString();
        completedBreaks.set(breakId, completedAt);
        activeBreakId = null;
        return {
          kind: "completed",
          completedAt,
          activeBreakId: null,
        };
      }
      return {
        kind: "inactive",
        activeBreakId,
      };
    },
    snooze(_minutes?: number, breakId?: string, _attemptId?: string) {
      if (breakId !== undefined && breakId !== activeBreakId) {
        return {
          ok: false,
          snoozedUntilMs: null,
          inactive: true,
          activeBreakId,
          phase: activeBreakId ? "DUE" : "IDLE",
          error: "Break ID is not active",
        };
      }
      return {
        ok: false,
        snoozedUntilMs: null,
        phase: activeBreakId ? "DUE" : "IDLE",
        error: "Snooze is only available in daemon mode",
      };
    },
    completeManualBreak(
      breakId: string,
      _expectedCycleStartedAtMs?: number | null,
      _expectedCycleGeneration?: number | null,
    ): BreakCompleteResult {
      const existingCompletedAt = completedBreaks.get(breakId);
      if (existingCompletedAt !== undefined) {
        return {
          kind: "already-completed",
          completedAt: existingCompletedAt,
          activeBreakId,
          phase: activeBreakId ? "DUE" : "IDLE",
        };
      }
      const completedAt = new Date().toISOString();
      completedBreaks.set(breakId, completedAt);
      if (activeBreakId !== null && activeBreakId !== breakId) {
        completedBreaks.set(activeBreakId, completedAt);
      }
      activeBreakId = null;
      return {
        kind: "completed",
        completedAt,
        activeBreakId: null,
        phase: "IDLE",
        resetCycle: true,
      };
    },
    triggerBreak() {
      return {
        ok: false,
        error: "Manual trigger is only available in daemon mode",
      };
    },
    updateSettings() {
      return {
        ok: false,
        error: "Settings can only be updated in daemon mode",
      };
    },
  };
}

interface StudioRequestContext {
  server: http.Server;
  paths: StudioPaths;
  mediapipeDir: string | null;
  bridge: StudioBreakBridge;
  authToken: string | undefined;
}

export function createStudioServer(options: StudioServerOptions = {}): http.Server {
  const paths = resolveStudioPaths();
  const mediapipeDir = resolveMediaPipeDir();
  const bridge =
    options.bridge ?? createStandaloneBridge(options.initialActiveBreakId ?? null);

  const server = http.createServer((req, res) => {
    const context: StudioRequestContext = {
      server,
      paths,
      mediapipeDir,
      bridge,
      authToken: options.authToken,
    };
    void handleRequest(req, res, context).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Unexpected error";
      process.stderr.write(`[tokenmove-studio] Request error: ${message}\n`);
      if (!res.headersSent) {
        sendText(res, 500, "Internal server error", "no-cache");
      } else {
        res.destroy();
      }
    });
  });

  return server;
}

export function startStudioServer(options: StudioServerOptions = {}): Promise<StartedStudioServer> {
  const host = options.host ?? DEFAULT_HOST;
  if (host !== DEFAULT_HOST) {
    return Promise.reject(
      new Error(
        `Refusing to bind non-loopback host "${host}". Studio server only allows ${DEFAULT_HOST}.`,
      ),
    );
  }

  const port = options.port ?? DEFAULT_PORT;
  const server = createStudioServer(options);

  return new Promise<StartedStudioServer>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      const address = server.address();
      const actualPort =
        address && typeof address === "object" ? address.port : port;
      const authority = buildCanonicalAuthority(actualPort);
      resolve({
        server,
        host,
        port: actualPort,
        url: authority.url,
      });
    };

    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function hasTraversalSegment(rawPath: string): boolean {
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawPath)) {
    return true;
  }
  try {
    const decoded = decodeURIComponent(rawPath);
    if (decoded.includes("\0") || decoded.includes("\\")) {
      return true;
    }
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(decoded)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  context: StudioRequestContext,
): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();
  const rawUrl = req.url ?? "/";
  const rawPath = rawUrl.split("?")[0] ?? "/";

  if (rawPath.includes("\0")) {
    sendText(res, 400, "Invalid request URL", "no-cache");
    return;
  }

  if (hasTraversalSegment(rawPath)) {
    sendText(res, 403, "Forbidden", "no-cache");
    return;
  }

  let pathname: string;
  try {
    pathname = new URL(rawUrl, "http://127.0.0.1").pathname;
  } catch {
    sendText(res, 400, "Invalid request URL", "no-cache");
    return;
  }

  const isApiRequest = pathname.startsWith("/api/");
  const listeningPort = resolveListeningPort(req, context.server);
  if (listeningPort === null) {
    if (isApiRequest) {
      sendJson(
        res,
        403,
        { ok: false, error: "Forbidden: invalid authority" },
        method === "HEAD",
      );
    } else {
      sendText(
        res,
        403,
        "Forbidden: invalid authority",
        "no-cache",
        method === "HEAD",
      );
    }
    return;
  }

  const authority = buildCanonicalAuthority(listeningPort);
  const hostHeader = req.headers.host;
  if (typeof hostHeader !== "string" || !authority.acceptedHosts.has(hostHeader)) {
    if (isApiRequest) {
      sendJson(
        res,
        403,
        { ok: false, error: "Forbidden: invalid Host header" },
        method === "HEAD",
      );
    } else {
      sendText(
        res,
        403,
        "Forbidden: invalid Host header",
        "no-cache",
        method === "HEAD",
      );
    }
    return;
  }

  if (isApiRequest) {
    await handleApiRequest(req, res, method, pathname, context, authority);
    return;
  }

  const { paths, mediapipeDir } = context;

  if (method !== "GET" && method !== "HEAD") {
    sendText(res, 405, "Method not allowed", "no-cache");
    return;
  }

  const headOnly = method === "HEAD";

  if (pathname === "/" || pathname === "/index.html") {
    await serveFile(res, path.join(paths.publicDir, "index.html"), {
      contentType: "text/html; charset=utf-8",
      cacheControl: "no-cache",
      csp: HTML_CSP,
      headOnly,
      requiredAsset: true,
    });
    return;
  }

  if (pathname === "/styles.css") {
    await serveFile(res, path.join(paths.publicDir, "styles.css"), {
      contentType: "text/css; charset=utf-8",
      cacheControl: "no-cache",
      headOnly,
      requiredAsset: true,
    });
    return;
  }

  if (pathname === "/manifest.webmanifest") {
    await serveFile(res, path.join(paths.publicDir, "manifest.webmanifest"), {
      contentType: "application/manifest+json; charset=utf-8",
      cacheControl: "public, max-age=3600",
      headOnly,
      requiredAsset: true,
    });
    return;
  }

  if (pathname === "/logo.svg") {
    await serveFile(res, path.join(paths.assetsDir, "jige-icon.svg"), {
      contentType: "image/svg+xml; charset=utf-8",
      cacheControl: "no-cache",
      headOnly,
      requiredAsset: true,
    });
    return;
  }

  if (pathname === "/favicon.png") {
    await serveFile(res, path.join(paths.assetsDir, "bilibili-toy-icon.png"), {
      contentType: "image/png",
      cacheControl: "no-cache",
      headOnly,
      requiredAsset: true,
    });
    return;
  }

  if (pathname === "/images/author-douyin-qr.png") {
    await serveFile(
      res,
      path.join(paths.publicDir, "images/author-douyin-qr.png"),
      {
        contentType: "image/png",
        cacheControl: "public, max-age=3600",
        headOnly,
        requiredAsset: true,
      },
    );
    return;
  }

  if (pathname === "/images/iron-shoulder-demo.gif") {
    await serveFile(
      res,
      path.join(paths.publicDir, "images/iron-shoulder-demo.gif"),
      {
        contentType: "image/gif",
        cacheControl: "public, max-age=3600",
        headOnly,
        requiredAsset: true,
      },
    );
    return;
  }

  if (pathname === "/models/pose_landmarker_lite.task") {
    await serveFile(
      res,
      path.join(paths.publicDir, "models/pose_landmarker_lite.task"),
      {
        contentType: "application/octet-stream",
        cacheControl: "public, max-age=3600",
        headOnly,
        requiredAsset: true,
      },
    );
    return;
  }

  if (pathname.startsWith("/audio/")) {
    const relativeAudioPath = pathname.slice("/audio/".length);
    if (!VOICE_CLIP_RELATIVE_PATHS.has(relativeAudioPath)) {
      sendText(res, 404, "Not found", "no-cache", headOnly);
      return;
    }
    await serveFile(res, path.join(paths.publicDir, "audio", relativeAudioPath), {
      contentType: "audio/mpeg",
      cacheControl: "public, max-age=3600",
      headOnly,
      requiredAsset: false,
    });
    return;
  }

  if (pathname === "/vendor/mediapipe/vision_bundle.mjs") {
    if (!mediapipeDir) {
      process.stderr.write("[tokenmove-studio] Missing @mediapipe/tasks-vision package\n");
      sendText(
        res,
        500,
        "Required studio asset missing: @mediapipe/tasks-vision is not installed. Run npm install.",
        "no-cache",
        headOnly,
      );
      return;
    }
    await serveFile(res, path.join(mediapipeDir, "vision_bundle.mjs"), {
      contentType: "text/javascript; charset=utf-8",
      cacheControl: "no-cache",
      headOnly,
      requiredAsset: true,
    });
    return;
  }

  if (pathname.startsWith("/vendor/mediapipe/wasm/")) {
    const fileName = pathname.slice("/vendor/mediapipe/wasm/".length);
    const meta = WASM_ALLOWLIST[fileName];
    if (!meta) {
      sendText(res, 404, "Not found", "no-cache", headOnly);
      return;
    }
    if (!mediapipeDir) {
      process.stderr.write("[tokenmove-studio] Missing @mediapipe/tasks-vision wasm directory\n");
      sendText(
        res,
        500,
        "Required studio asset missing: @mediapipe/tasks-vision is not installed. Run npm install.",
        "no-cache",
        headOnly,
      );
      return;
    }
    await serveFile(res, path.join(mediapipeDir, "wasm", fileName), {
      contentType: meta.contentType,
      cacheControl: meta.cacheControl,
      headOnly,
      requiredAsset: true,
    });
    return;
  }

  if (pathname.startsWith("/app/")) {
    await serveAppAsset(res, paths.webDir, pathname.slice("/app/".length), headOnly);
    return;
  }

  sendText(res, 404, "Not found", "no-cache", headOnly);
}

function resolveListeningPort(req: IncomingMessage, server: http.Server): number | null {
  const address = server.address();
  if (address && typeof address === "object" && address.port > 0) {
    return address.port;
  }
  const localPort = req.socket.localPort;
  return typeof localPort === "number" && localPort > 0 ? localPort : null;
}

function isAllowedSecFetchSite(header: string | string[] | undefined): boolean {
  if (header === undefined) {
    return true;
  }
  return header === "same-origin" || header === "none";
}

function tokensMatch(expected: string, provided: string | string[] | undefined): boolean {
  if (typeof provided !== "string" || provided.length === 0) {
    return false;
  }
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.byteLength !== providedBuf.byteLength) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

function parseOptionalJsonObject(
  raw: Buffer,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const text = raw.toString("utf8").trim();
  if (text.length === 0) {
    return { ok: true, value: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "Invalid JSON body" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

function parseOptionalAttemptId(
  body: Record<string, unknown>,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  if (body.attemptId === undefined) {
    return { ok: true, value: undefined };
  }
  const rawAttemptId = body.attemptId;
  if (
    typeof rawAttemptId !== "string" ||
    rawAttemptId.trim().length === 0 ||
    rawAttemptId.length > MAX_ATTEMPT_ID_LENGTH
  ) {
    return {
      ok: false,
      error: `Invalid attemptId: must be a string between 1 and ${MAX_ATTEMPT_ID_LENGTH} characters`,
    };
  }
  return { ok: true, value: rawAttemptId };
}

function isSameOriginBrowser(
  req: IncomingMessage,
  expectedOrigin: string,
): boolean {
  const originHeader = req.headers.origin;
  const secFetchSite = req.headers["sec-fetch-site"];
  return (
    typeof originHeader === "string" &&
    originHeader === expectedOrigin &&
    isAllowedSecFetchSite(secFetchSite)
  );
}

function isDualAuthorized(
  req: IncomingMessage,
  expectedOrigin: string,
  authToken: string | undefined,
): boolean {
  if (isSameOriginBrowser(req, expectedOrigin)) {
    return true;
  }
  const originHeader = req.headers.origin;
  const secFetchSite = req.headers["sec-fetch-site"];
  return (
    originHeader === undefined &&
    secFetchSite === undefined &&
    typeof authToken === "string" &&
    authToken.length > 0 &&
    tokensMatch(authToken, req.headers["x-tokenmove-token"])
  );
}

async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  context: StudioRequestContext,
  authority: CanonicalAuthority,
): Promise<void> {
  const { bridge, authToken } = context;
  const expectedOrigin = authority.origin;

  if (pathname === "/api/health") {
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" }, method === "HEAD");
      return;
    }
    sendJson(
      res,
      200,
      {
        ok: true,
        name: bridge.mode === "daemon" ? "tokenmove-daemon" : "tokenmove-studio",
        mode: bridge.mode,
      },
      method === "HEAD",
    );
    return;
  }

  if (pathname === "/api/status") {
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" }, method === "HEAD");
      return;
    }
    const statusPayload = await bridge.getStatus();
    sendJson(res, 200, statusPayload, method === "HEAD");
    return;
  }

  if (pathname === "/api/snooze") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (!isDualAuthorized(req, expectedOrigin, authToken)) {
      sendJson(res, 403, { ok: false, error: "Forbidden: authorization required" });
      return;
    }

    const bodyResult = await readBodyUpToLimit(req, MAX_COMPLETION_BODY_BYTES);
    if (!bodyResult.withinLimit) {
      sendJson(res, 413, { ok: false, error: "Payload too large" });
      return;
    }

    const parsedBody = parseOptionalJsonObject(bodyResult.body);
    if (!parsedBody.ok) {
      sendJson(res, 400, { ok: false, error: parsedBody.error });
      return;
    }

    let minutes: number | undefined;
    if (parsedBody.value.minutes !== undefined) {
      const rawMinutes = parsedBody.value.minutes;
      if (
        typeof rawMinutes !== "number" ||
        !Number.isInteger(rawMinutes) ||
        rawMinutes < MIN_SNOOZE_MINUTES ||
        rawMinutes > MAX_SNOOZE_MINUTES
      ) {
        sendJson(res, 400, {
          ok: false,
          error: `Invalid minutes: must be an integer between ${MIN_SNOOZE_MINUTES} and ${MAX_SNOOZE_MINUTES}`,
        });
        return;
      }
      minutes = rawMinutes;
    }

    let breakId: string | undefined;
    if (parsedBody.value.breakId !== undefined) {
      const rawBreakId = parsedBody.value.breakId;
      if (typeof rawBreakId !== "string" || !BREAK_ID_PATTERN.test(rawBreakId)) {
        sendJson(res, 400, {
          ok: false,
          error: "Invalid breakId",
        });
        return;
      }
      breakId = rawBreakId;
    }

    const parsedAttemptId = parseOptionalAttemptId(parsedBody.value);
    if (!parsedAttemptId.ok) {
      sendJson(res, 400, { ok: false, error: parsedAttemptId.error });
      return;
    }
    const attemptId = parsedAttemptId.value;

    const result = await bridge.snooze(minutes, breakId, attemptId);
    if (result.inactive === true) {
      sendJson(res, 409, {
        ok: false,
        error: result.error ?? "Break ID is not active",
        activeBreakId: result.activeBreakId ?? null,
      });
      return;
    }
    sendJson(res, result.ok ? 200 : 409, result);
    return;
  }

  if (pathname === "/api/signals/task-start") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    const originHeader = req.headers.origin;
    const secFetchSite = req.headers["sec-fetch-site"];
    const tokenOk =
      typeof authToken === "string" && authToken.length > 0
        ? tokensMatch(authToken, req.headers["x-tokenmove-token"])
        : true;

    if (originHeader !== undefined || secFetchSite !== undefined || !tokenOk) {
      sendJson(res, 403, { ok: false, error: "Forbidden: local CLI signal only" });
      return;
    }

    if (!bridge.recordTaskStart) {
      sendJson(res, 404, { ok: false, error: "Not found" });
      return;
    }

    const bodyResult = await readBodyUpToLimit(req, MAX_COMPLETION_BODY_BYTES);
    if (!bodyResult.withinLimit) {
      sendJson(res, 413, { ok: false, error: "Payload too large" });
      return;
    }

    const parsedBody = parseOptionalJsonObject(bodyResult.body);
    if (!parsedBody.ok) {
      sendJson(res, 400, { ok: false, error: parsedBody.error });
      return;
    }

    const rawSource = parsedBody.value.source;
    if (rawSource !== undefined && typeof rawSource !== "string") {
      sendJson(res, 400, { ok: false, error: "Invalid source" });
      return;
    }
    const source =
      typeof rawSource === "string" && rawSource.trim().length > 0
        ? rawSource.trim().slice(0, 64)
        : "unknown";

    const result = await bridge.recordTaskStart(source);
    sendJson(res, 200, result);
    return;
  }

  if (pathname === "/api/breaks/trigger") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (!isDualAuthorized(req, expectedOrigin, authToken)) {
      sendJson(res, 403, { ok: false, error: "Forbidden: authorization required" });
      return;
    }

    if (!bridge.triggerBreak) {
      sendJson(res, 404, { ok: false, error: "Not found" });
      return;
    }

    const bodyResult = await readBodyUpToLimit(req, MAX_COMPLETION_BODY_BYTES);
    if (!bodyResult.withinLimit) {
      sendJson(res, 413, { ok: false, error: "Payload too large" });
      return;
    }

    const parsedBody = parseOptionalJsonObject(bodyResult.body);
    if (!parsedBody.ok) {
      sendJson(res, 400, { ok: false, error: parsedBody.error });
      return;
    }

    let notify = false;
    if (parsedBody.value.notify !== undefined) {
      if (typeof parsedBody.value.notify !== "boolean") {
        sendJson(res, 400, {
          ok: false,
          error: "Invalid notify: must be a boolean",
        });
        return;
      }
      notify = parsedBody.value.notify;
    }

    const result = await bridge.triggerBreak(notify);
    sendJson(res, result.ok ? 200 : 409, result);
    return;
  }

  if (pathname === "/api/breaks/manual-complete") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (!isSameOriginBrowser(req, expectedOrigin)) {
      sendJson(res, 403, { ok: false, error: "Forbidden: same-origin required" });
      return;
    }

    if (!bridge.completeManualBreak) {
      sendJson(res, 404, { ok: false, error: "Not found" });
      return;
    }

    const bodyResult = await readBodyUpToLimit(req, MAX_COMPLETION_BODY_BYTES);
    if (!bodyResult.withinLimit) {
      sendJson(res, 413, { ok: false, error: "Payload too large" });
      return;
    }

    const parsedBody = parseOptionalJsonObject(bodyResult.body);
    if (!parsedBody.ok) {
      sendJson(res, 400, { ok: false, error: parsedBody.error });
      return;
    }

    const rawBreakId = parsedBody.value.breakId;
    if (typeof rawBreakId !== "string" || !BREAK_ID_PATTERN.test(rawBreakId)) {
      sendJson(res, 400, { ok: false, error: "Invalid breakId" });
      return;
    }

    let expectedCycleStartedAtMs: number | null | undefined;
    if (parsedBody.value.expectedCycleStartedAtMs !== undefined) {
      const rawExpected = parsedBody.value.expectedCycleStartedAtMs;
      if (rawExpected === null) {
        expectedCycleStartedAtMs = null;
      } else if (
        typeof rawExpected === "number" &&
        Number.isFinite(rawExpected) &&
        rawExpected >= 0
      ) {
        expectedCycleStartedAtMs = rawExpected;
      } else {
        sendJson(res, 400, {
          ok: false,
          error:
            "Invalid expectedCycleStartedAtMs: must be null or a non-negative finite number",
        });
        return;
      }
    }

    let expectedCycleGeneration: number | null | undefined;
    if (parsedBody.value.expectedCycleGeneration !== undefined) {
      const rawExpectedGen = parsedBody.value.expectedCycleGeneration;
      if (rawExpectedGen === null) {
        expectedCycleGeneration = null;
      } else if (
        typeof rawExpectedGen === "number" &&
        Number.isSafeInteger(rawExpectedGen) &&
        rawExpectedGen >= 0
      ) {
        expectedCycleGeneration = rawExpectedGen;
      } else {
        sendJson(res, 400, {
          ok: false,
          error:
            "Invalid expectedCycleGeneration: must be null or a non-negative safe integer",
        });
        return;
      }
    }

    const result = await bridge.completeManualBreak(
      rawBreakId,
      expectedCycleStartedAtMs,
      expectedCycleGeneration,
    );
    sendJson(res, 200, {
      ok: true,
      alreadyCompleted: result.kind === "already-completed",
      ...(result.completedAt !== undefined ? { completedAt: result.completedAt } : {}),
      ...(result.phase !== undefined ? { phase: result.phase } : {}),
      ...(result.resetCycle !== undefined ? { resetCycle: result.resetCycle } : {}),
    });
    return;
  }

  if (pathname === "/api/settings") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (!isDualAuthorized(req, expectedOrigin, authToken)) {
      sendJson(res, 403, { ok: false, error: "Forbidden: authorization required" });
      return;
    }

    if (!bridge.updateSettings) {
      sendJson(res, 404, { ok: false, error: "Not found" });
      return;
    }

    const bodyResult = await readBodyUpToLimit(req, MAX_COMPLETION_BODY_BYTES);
    if (!bodyResult.withinLimit) {
      sendJson(res, 413, { ok: false, error: "Payload too large" });
      return;
    }

    const parsedBody = parseOptionalJsonObject(bodyResult.body);
    if (!parsedBody.ok) {
      sendJson(res, 400, { ok: false, error: parsedBody.error });
      return;
    }

    const rawTriggerMode = parsedBody.value.triggerMode;
    const rawIntervalMinutes = parsedBody.value.intervalMinutes;

    if (rawTriggerMode === undefined && rawIntervalMinutes === undefined) {
      sendJson(res, 400, {
        ok: false,
        error: "At least one of triggerMode or intervalMinutes is required",
      });
      return;
    }

    let triggerMode: "token" | "interval" | "hybrid" | undefined;
    if (rawTriggerMode !== undefined) {
      if (
        rawTriggerMode !== "token" &&
        rawTriggerMode !== "interval" &&
        rawTriggerMode !== "hybrid"
      ) {
        sendJson(res, 400, {
          ok: false,
          error: "Invalid triggerMode: must be token, interval, or hybrid",
        });
        return;
      }
      triggerMode = rawTriggerMode;
    }

    let intervalMinutes: number | null | undefined;
    if (rawIntervalMinutes !== undefined) {
      if (rawIntervalMinutes === null) {
        intervalMinutes = null;
      } else if (
        typeof rawIntervalMinutes === "number" &&
        Number.isInteger(rawIntervalMinutes) &&
        rawIntervalMinutes >= MIN_INTERVAL_MINUTES &&
        rawIntervalMinutes <= MAX_INTERVAL_MINUTES
      ) {
        intervalMinutes = rawIntervalMinutes;
      } else {
        sendJson(res, 400, {
          ok: false,
          error: `Invalid intervalMinutes: must be null or an integer between ${MIN_INTERVAL_MINUTES} and ${MAX_INTERVAL_MINUTES}`,
        });
        return;
      }
    }

    const patch: StudioSettingsUpdate = {
      ...(triggerMode !== undefined ? { triggerMode } : {}),
      ...(intervalMinutes !== undefined ? { intervalMinutes } : {}),
    };
    const result = await bridge.updateSettings(patch);
    if (!result.ok) {
      const code =
        result.statusCode === 400 || result.validationError === true ? 400 : 409;
      sendJson(res, code, {
        ok: false,
        error: result.error ?? "Failed to update settings",
      });
      return;
    }

    sendJson(res, 200, {
      ok: true,
      triggerMode: result.status?.triggerMode,
      intervalMinutes: result.status?.intervalMinutes,
      intervalElapsedMs: result.status?.intervalElapsedMs,
      intervalRemainingMs: result.status?.intervalRemainingMs,
      phase: result.status?.phase,
      percent: result.status?.percent,
      activeBreakId: result.status?.activeBreakId,
      status: result.status,
    });
    return;
  }

  const breakMatch = /^\/api\/breaks\/([^/]+)\/(complete|start|cancel)$/.exec(pathname);
  if (breakMatch) {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (!isSameOriginBrowser(req, expectedOrigin)) {
      sendJson(res, 403, { ok: false, error: "Forbidden: same-origin required" });
      return;
    }

    const rawBreakId = breakMatch[1] ?? "";
    const action = breakMatch[2];
    let breakId: string;
    try {
      breakId = decodeURIComponent(rawBreakId);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid breakId" });
      return;
    }

    if (!BREAK_ID_PATTERN.test(breakId)) {
      sendJson(res, 400, { ok: false, error: "Invalid breakId" });
      return;
    }

    const bodyResult = await readBodyUpToLimit(req, MAX_COMPLETION_BODY_BYTES);
    if (!bodyResult.withinLimit) {
      sendJson(res, 413, { ok: false, error: "Payload too large" });
      return;
    }

    if (action === "start" || action === "cancel") {
      const parsedBody = parseOptionalJsonObject(bodyResult.body);
      if (!parsedBody.ok) {
        sendJson(res, 400, { ok: false, error: parsedBody.error });
        return;
      }

      const parsedAttemptId = parseOptionalAttemptId(parsedBody.value);
      if (!parsedAttemptId.ok) {
        sendJson(res, 400, { ok: false, error: parsedAttemptId.error });
        return;
      }
      const attemptId = parsedAttemptId.value;

      if (action === "start") {
        let expectedSnoozeCount: number | undefined;
        if (parsedBody.value.expectedSnoozeCount !== undefined) {
          const rawExpectedSnoozeCount = parsedBody.value.expectedSnoozeCount;
          if (
            typeof rawExpectedSnoozeCount !== "number" ||
            !Number.isSafeInteger(rawExpectedSnoozeCount) ||
            rawExpectedSnoozeCount < 0
          ) {
            sendJson(res, 400, {
              ok: false,
              error: "Invalid expectedSnoozeCount: must be a non-negative integer",
            });
            return;
          }
          expectedSnoozeCount = rawExpectedSnoozeCount;
        }

        const result = await bridge.startBreak(
          breakId,
          attemptId,
          expectedSnoozeCount,
        );
        sendJson(res, result.ok ? 200 : 409, result);
        return;
      }

      const result = await bridge.cancelBreak(breakId, attemptId);
      sendJson(res, result.ok ? 200 : 409, result);
      return;
    }

    const result = await bridge.completeBreak(breakId);
    if (result.kind === "inactive") {
      sendJson(res, 409, {
        ok: false,
        error: "Break is not active",
        activeBreakId: result.activeBreakId ?? null,
        ...(result.phase !== undefined ? { phase: result.phase } : {}),
      });
      return;
    }

    sendJson(res, 200, {
      ok: true,
      alreadyCompleted: result.kind === "already-completed",
      ...(result.completedAt !== undefined ? { completedAt: result.completedAt } : {}),
      ...(result.phase !== undefined ? { phase: result.phase } : {}),
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: "Not found" }, method === "HEAD");
}

async function serveAppAsset(
  res: ServerResponse,
  webDir: string,
  rawSubpath: string,
  headOnly: boolean,
): Promise<void> {
  if (!rawSubpath || rawSubpath.includes("\0")) {
    sendText(res, 400, "Invalid path", "no-cache", headOnly);
    return;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSubpath);
  } catch {
    sendText(res, 400, "Invalid path encoding", "no-cache", headOnly);
    return;
  }

  if (decoded.includes("\0") || decoded.includes("\\")) {
    sendText(res, 403, "Forbidden", "no-cache", headOnly);
    return;
  }

  let contentType: string | null = null;
  if (decoded.endsWith(".js")) {
    contentType = "text/javascript; charset=utf-8";
  } else if (decoded.endsWith(".js.map")) {
    contentType = "application/json; charset=utf-8";
  }

  if (!contentType) {
    sendText(res, 404, "Not found", "no-cache", headOnly);
    return;
  }

  const resolvedWebDir = path.resolve(webDir);
  const candidate = path.resolve(resolvedWebDir, decoded);
  const relative = path.relative(resolvedWebDir, candidate);

  if (
    relative === "" ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    sendText(res, 403, "Forbidden", "no-cache", headOnly);
    return;
  }

  await serveFile(res, candidate, {
    contentType,
    cacheControl: "no-cache",
    headOnly,
    requiredAsset: false,
  });
}

interface ServeFileOptions {
  contentType: string;
  cacheControl: string;
  csp?: string;
  headOnly: boolean;
  requiredAsset: boolean;
}

async function serveFile(
  res: ServerResponse,
  filePath: string,
  options: ServeFileOptions,
): Promise<void> {
  let content: Buffer;
  try {
    content = await readFile(filePath);
  } catch (error: unknown) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "ENOENT" || code === "EISDIR") {
      if (options.requiredAsset) {
        process.stderr.write(
          `[tokenmove-studio] Missing required asset: ${path.basename(filePath)}\n`,
        );
        sendText(
          res,
          500,
          `Required studio asset missing (${path.basename(filePath)}). Run npm install and verify model download.`,
          "no-cache",
          options.headOnly,
        );
        return;
      }
      sendText(res, 404, "Not found", "no-cache", options.headOnly);
      return;
    }
    throw error;
  }

  const headers: Record<string, string | number> = {
    "Content-Type": options.contentType,
    "Content-Length": content.byteLength,
    "Cache-Control": options.cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (options.csp) {
    headers["Content-Security-Policy"] = options.csp;
  }

  res.writeHead(200, headers);
  res.end(options.headOnly ? undefined : content);
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  headOnly = false,
): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.byteLength,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  res.end(headOnly ? undefined : body);
}

function sendText(
  res: ServerResponse,
  statusCode: number,
  message: string,
  cacheControl: string,
  headOnly = false,
): void {
  const body = Buffer.from(message, "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": body.byteLength,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  res.end(headOnly ? undefined : body);
}

function readBodyUpToLimit(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ withinLimit: boolean; body: Buffer }> {
  return new Promise<{ withinLimit: boolean; body: Buffer }>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    };

    const onData = (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        cleanup();
        req.resume();
        resolve({ withinLimit: false, body: Buffer.alloc(0) });
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve({ withinLimit: true, body: Buffer.concat(chunks) });
    };

    const onError = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}
