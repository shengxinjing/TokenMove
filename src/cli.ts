#!/usr/bin/env node
import { spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_INTERVAL_MS,
  MAX_INTERVAL_MINUTES,
  MIN_INTERVAL_MINUTES,
  loadConfig,
  loadDaemonPortAsync,
  resolveTokenMoveHome,
  saveConfigPatch,
} from "./daemon/config.js";
import { startTokenMoveDaemon } from "./daemon/daemon.js";
import { TokenMoveEngine, createInitialState } from "./daemon/engine.js";
import {
  buildHookCommand,
  buildHookEntry,
  installClientHook,
  sendTaskStartSignal,
  uninstallClientHook,
  type HookClient,
} from "./daemon/hooks.js";
import {
  authorizeMacOsNotifierApp,
  buildMacOsNotifierApp,
} from "./daemon/notifier.js";
import {
  DaemonLockError,
  type DaemonLockHandle,
  TokenMoveStore,
  parsePersistedState,
} from "./daemon/store.js";
import type {
  PersistedState,
  TokenMoveConfig,
  TriggerMode,
} from "./daemon/types.js";
import {
  startStudioServer,
  type StudioSettingsUpdate,
  type StudioStatusPayload,
} from "./studio/server.js";

const DEFAULT_PORT = 4193;
const CLI_HTTP_TIMEOUT_MS = 1_500;

function printHelp(): void {
  process.stdout.write(
    [
      "TokenMove CLI",
      "",
      "Usage:",
      "  tokenmove [--port <number>] [--no-open]   Start Pose Studio and open in browser (default)",
      "  tokenmove daemon [--port <number>] [--magpie <url>] [--interval <1-240>] [--mode token|interval|hybrid]",
      "  tokenmove studio [--port <number>] [--open] [--no-open]",
      "  tokenmove status [--port <number>] [--json]",
      "  tokenmove move [--port <number>] [--no-open] [--notify]",
      "  tokenmove interval [<1-240>|off] [--mode token|interval|hybrid] [--port <number>]",
      "  tokenmove open [--port <number>]",
      "  tokenmove snooze [--minutes <1-180>] [--port <number>]",
      "  tokenmove hook signal [--source <name>] [--port <number>]",
      "  tokenmove hook snippet [--client claude|codex] [--port <number>]",
      "  tokenmove hook install --client claude|codex [--port <number>] [--target <path>]",
      "  tokenmove hook uninstall --client claude|codex [--target <path>]",
      "  tokenmove notifier build                Build macOS notification helper app (macOS only)",
      "  tokenmove notifier authorize            Authorize macOS notification helper (macOS only)",
      "  tokenmove --help",
      "",
      "Options:",
      `  --port <number>      Local port on 127.0.0.1 (default: ${DEFAULT_PORT})`,
      "  --magpie <url>       Magpie base URL override for daemon",
      "  --interval <1-240>   Exercise reminder interval in active minutes (default: 30)",
      "  --mode <mode>        Trigger mode: interval (default), token, or hybrid",
      "  --open               Open Studio URL in default browser",
      "  --no-open            Print Studio URL without opening browser",
      "  --notify             Also send desktop notification when triggering break",
      "  --json               Print JSON status output",
      "  --minutes <1-180>    Snooze duration in minutes",
      "  --client <name>      Hook client: claude or codex",
      "  --target <path>      Override hook config file path",
      "  --source <name>      Signal source label for hook signal",
      "  -h, --help           Show this help message",
      "",
    ].join("\n"),
  );
}

function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid port: ${raw}`);
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error(`Port must be between 1 and 65535: ${raw}`);
  }
  return parsed;
}

function parseMinutes(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid minutes: ${raw}`);
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 180) {
    throw new Error(`Minutes must be an integer between 1 and 180: ${raw}`);
  }
  return parsed;
}

function parseIntervalMinutes(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid interval minutes: ${raw}`);
  }
  const parsed = Number(raw);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_INTERVAL_MINUTES ||
    parsed > MAX_INTERVAL_MINUTES
  ) {
    throw new Error(
      `Interval must be an integer between ${MIN_INTERVAL_MINUTES} and ${MAX_INTERVAL_MINUTES}: ${raw}`,
    );
  }
  return parsed;
}

function parseTriggerMode(raw: string): TriggerMode {
  if (raw === "token" || raw === "interval" || raw === "hybrid") {
    return raw;
  }
  throw new Error(
    `Invalid mode "${raw}": expected token, interval, or hybrid`,
  );
}

function parseMagpieUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Magpie URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Magpie URL must use http or https: ${raw}`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

function parseHookClient(raw: string): HookClient {
  if (raw === "claude" || raw === "codex") {
    return raw;
  }
  throw new Error(`Invalid client "${raw}": expected claude or codex`);
}

function readFlagValue(
  argv: readonly string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } {
  const arg = argv[index] ?? "";
  if (arg.startsWith(`${flag}=`)) {
    const value = arg.slice(flag.length + 1);
    if (value.length === 0) {
      throw new Error(`Missing value for ${flag}`);
    }
    return { value, nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined) {
    throw new Error(`Missing value for ${flag}`);
  }
  return { value: next, nextIndex: index + 1 };
}

function matchesFlag(arg: string, flag: string): boolean {
  return arg === flag || arg.startsWith(`${flag}=`);
}

async function handleHookSignalFastPath(argv: readonly string[]): Promise<void> {
  const HARD_DEADLINE_MS = 450;
  const deadlineAtMs = Date.now() + HARD_DEADLINE_MS;
  const timer = setTimeout(() => {
    process.exit(0);
  }, HARD_DEADLINE_MS);
  timer.unref();

  try {
    let source = "unknown";
    let explicitPort: number | undefined;

    for (let i = 2; i < argv.length; i += 1) {
      const arg = argv[i] ?? "";
      if (matchesFlag(arg, "--source")) {
        const { value, nextIndex } = readFlagValue(argv, i, "--source");
        if (value.trim().length > 0) {
          source = value.trim().slice(0, 64);
        }
        i = nextIndex;
        continue;
      }
      if (matchesFlag(arg, "--port")) {
        const { value, nextIndex } = readFlagValue(argv, i, "--port");
        explicitPort = parsePort(value);
        i = nextIndex;
      }
    }

    const homeDir = resolveTokenMoveHome();
    const port = explicitPort ?? (await loadDaemonPortAsync(homeDir));
    const remainingMs = Math.max(10, deadlineAtMs - Date.now());
    await sendTaskStartSignal({
      port,
      homeDir,
      source,
      timeoutMs: remainingMs,
    });
  } catch {
    // Ultra-fast silent fail-open path: zero stdout/stderr, always exit 0.
  } finally {
    clearTimeout(timer);
    process.exit(0);
  }
}

export interface BrowserOpenCommand {
  command: string;
  args: string[];
  windowsHide?: boolean;
}

export function buildBrowserOpenCommand(
  rawUrl: string,
  platform: NodeJS.Platform = process.platform,
): BrowserOpenCommand | null {
  if (typeof rawUrl !== "string") {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || /[\0\r\n]/.test(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  const safeUrl = parsed.toString();
  if (platform === "darwin") {
    return { command: "open", args: [safeUrl] };
  }
  if (platform === "win32") {
    return {
      command: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", safeUrl],
      windowsHide: true,
    };
  }
  return { command: "xdg-open", args: [safeUrl] };
}

function openUrlInBrowser(url: string): void {
  if (process.env.TOKENMOVE_NO_OPEN === "1") {
    return;
  }
  try {
    const spec = buildBrowserOpenCommand(url);
    if (!spec) {
      return;
    }
    const child = spawn(spec.command, spec.args, {
      stdio: "ignore",
      detached: true,
      ...(spec.windowsHide ? { windowsHide: true } : {}),
    });
    child.on("error", () => {
      // Ignore browser launch failures so CLI stays non-blocking.
    });
    child.unref();
  } catch {
    // Ignore browser launch failures.
  }
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: controller.signal,
    });
    const text = await response.text();
    let body: unknown = null;
    if (text.trim().length > 0) {
      body = JSON.parse(text) as unknown;
    }
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function renderProgressBar(percent: number): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const width = 20;
  const filled = Math.round((clamped / 100) * width);
  return `[${"#".repeat(filled)}${".".repeat(width - filled)}] ${clamped}%`;
}

function formatDurationMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes > 0 && seconds > 0) {
    return `${minutes}m ${seconds}s`;
  }
  if (minutes > 0) {
    return `${minutes}m`;
  }
  return `${seconds}s`;
}

async function readOfflineState(homeDir: string): Promise<PersistedState | null> {
  try {
    const raw = await fs.readFile(path.join(homeDir, "state.json"), "utf8");
    return parsePersistedState(raw);
  } catch {
    return null;
  }
}

function reconcileOfflineStateForDisplay(
  config: TokenMoveConfig,
  saved: PersistedState | null,
  nowMs: number,
): {
  state: PersistedState;
  percent: number;
  intervalMinutes: number | null;
  intervalRemainingMs: number | null;
} {
  const engine = new TokenMoveEngine({
    config,
    state: saved ?? createInitialState(nowMs, config.originPolicy),
  });
  engine.reconcileScheduleAtStartup(nowMs);
  engine.onTick(nowMs);
  return {
    state: engine.getState(),
    percent: engine.getPercent(),
    intervalMinutes: engine.getIntervalMinutes(),
    intervalRemainingMs: engine.getIntervalRemainingMs(),
  };
}

function formatHumanStatus(
  payload: StudioStatusPayload,
  offline: boolean,
): string {
  const lines: string[] = [];
  if (offline) {
    lines.push("TokenMove daemon: offline (showing saved local state)");
  } else {
    lines.push(`TokenMove daemon: online (${payload.mode})`);
  }

  const phase = payload.phase ?? "UNKNOWN";
  const percent = payload.percent ?? 0;
  const virtualTokens = payload.virtualTokens ?? 0;
  const thresholdTokens = payload.thresholdTokens ?? 0;

  if (payload.triggerMode !== undefined) {
    lines.push(`Mode:    ${payload.triggerMode}`);
  }
  lines.push(`Phase:   ${phase}`);
  if (payload.triggerMode === "interval") {
    lines.push(`Meter:   ${renderProgressBar(percent)}`);
  } else {
    lines.push(
      `Meter:   ${renderProgressBar(percent)} (${virtualTokens}/${thresholdTokens} tokens)`,
    );
  }
  if (
    (payload.triggerMode === "interval" || payload.triggerMode === "hybrid") &&
    payload.intervalMinutes !== undefined &&
    payload.intervalMinutes !== null
  ) {
    const elapsedStr = formatDurationMs(payload.intervalElapsedMs ?? 0);
    const remainingStr =
      payload.intervalRemainingMs !== undefined &&
      payload.intervalRemainingMs !== null
        ? formatDurationMs(payload.intervalRemainingMs)
        : "0s";
    lines.push(
      `Timer:   ${elapsedStr} / ${payload.intervalMinutes}m (${remainingStr} left)`,
    );
  }

  if (payload.activeBreakId) {
    lines.push(`Break:   ${payload.activeBreakId}`);
  }
  if (payload.snoozedUntilMs !== undefined && payload.snoozedUntilMs !== null) {
    lines.push(
      `Snoozed: until ${new Date(payload.snoozedUntilMs).toISOString()}`,
    );
  }
  if (
    payload.cooldownUntilMs !== undefined &&
    payload.cooldownUntilMs !== null
  ) {
    lines.push(
      `Cooldown: until ${new Date(payload.cooldownUntilMs).toISOString()}`,
    );
  }
  if (!offline && payload.magpieHealthy !== undefined) {
    lines.push(`Magpie:  ${payload.magpieHealthy ? "healthy" : "unreachable"}`);
  }
  if (payload.presenceMode === "manual-fallback") {
    lines.push(
      `Presence: manual-fallback (${payload.presenceReason ?? "auto-presence unavailable"})`,
    );
  }
  if (payload.stats) {
    lines.push(
      `Stats:   completed=${payload.stats.completedCount} snoozed=${payload.stats.snoozedCount} notified=${payload.stats.notifiedCount}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

async function runDaemonCommand(argv: readonly string[]): Promise<void> {
  const homeDir = resolveTokenMoveHome();
  let port: number | undefined;
  let magpieBaseUrl: string | undefined;
  let intervalMinutes: number | undefined;
  let triggerMode: TriggerMode | undefined;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return;
    }
    if (matchesFlag(arg, "--port")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--port");
      port = parsePort(value);
      i = nextIndex;
      continue;
    }
    if (matchesFlag(arg, "--magpie")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--magpie");
      magpieBaseUrl = parseMagpieUrl(value);
      i = nextIndex;
      continue;
    }
    if (matchesFlag(arg, "--interval")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--interval");
      intervalMinutes = parseIntervalMinutes(value);
      i = nextIndex;
      continue;
    }
    if (matchesFlag(arg, "--mode")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--mode");
      triggerMode = parseTriggerMode(value);
      i = nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  if (intervalMinutes !== undefined && triggerMode === "token") {
    throw new Error("Cannot combine --interval with --mode token");
  }

  const configOverrides: Partial<TokenMoveConfig> = {};
  if (port !== undefined) {
    configOverrides.daemonPort = port;
  }
  if (magpieBaseUrl !== undefined) {
    configOverrides.magpieBaseUrl = magpieBaseUrl;
  }
  if (triggerMode !== undefined) {
    configOverrides.triggerMode = triggerMode;
  }
  if (intervalMinutes !== undefined) {
    configOverrides.intervalMs = intervalMinutes * 60_000;
  }

  try {
    const daemon = await startTokenMoveDaemon({
      homeDir,
      config: configOverrides,
    });

    process.stdout.write(
      `TokenMove daemon listening at ${daemon.url} (home: ${daemon.homeDir}, magpie: ${daemon.config.magpieBaseUrl})\n`,
    );

    let shuttingDown = false;
    const shutdown = () => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      void daemon.stop().then(
        () => {
          process.exit(0);
        },
        () => {
          process.exit(1);
        },
      );
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (error instanceof DaemonLockError || err?.code === "ELOCKED") {
      process.stderr.write(`Error: ${err.message}\n`);
    } else if (err?.code === "EADDRINUSE") {
      const effectivePort = port ?? loadConfig(homeDir).daemonPort;
      process.stderr.write(
        `Error: Port ${effectivePort} on 127.0.0.1 is already in use.\n`,
      );
    } else {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Error: Failed to start daemon: ${message}\n`);
    }
    process.exitCode = 1;
  }
}

async function resolveRunningStudioUrl(port: number): Promise<string | null> {
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const health = await fetchJsonWithTimeout(
      `${baseUrl}/api/health`,
      { method: "GET", headers: { Accept: "application/json" } },
      CLI_HTTP_TIMEOUT_MS,
    );
    if (
      health.status !== 200 ||
      health.body === null ||
      typeof health.body !== "object"
    ) {
      return null;
    }
    const obj = health.body as { ok?: unknown; name?: unknown };
    if (
      obj.ok !== true ||
      (obj.name !== "tokenmove-daemon" && obj.name !== "tokenmove-studio")
    ) {
      return null;
    }

    try {
      const status = await fetchJsonWithTimeout(
        `${baseUrl}/api/status`,
        { method: "GET", headers: { Accept: "application/json" } },
        CLI_HTTP_TIMEOUT_MS,
      );
      if (
        status.status === 200 &&
        status.body !== null &&
        typeof status.body === "object"
      ) {
        const activeBreakId = (status.body as { activeBreakId?: unknown })
          .activeBreakId;
        if (typeof activeBreakId === "string" && activeBreakId.length > 0) {
          return `${baseUrl}/?breakId=${encodeURIComponent(activeBreakId)}`;
        }
      }
    } catch {
      // Fall back to baseUrl if /api/status is slow.
    }
    return baseUrl;
  } catch {
    return null;
  }
}

async function runStudioCommand(
  argv: readonly string[],
  options: { defaultOpen?: boolean } = {},
): Promise<void> {
  const homeDir = resolveTokenMoveHome();
  let port = loadConfig(homeDir).daemonPort;
  let openBrowser = options.defaultOpen ?? false;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return;
    }
    if (arg === "--open") {
      openBrowser = true;
      continue;
    }
    if (arg === "--no-open") {
      openBrowser = false;
      continue;
    }
    if (matchesFlag(arg, "--port")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--port");
      port = parsePort(value);
      i = nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  try {
    const started = await startStudioServer({
      host: "127.0.0.1",
      port,
    });

    process.stdout.write(`TokenMove Pose Studio listening at ${started.url}\n`);

    if (openBrowser) {
      openUrlInBrowser(started.url);
    }

    const shutdown = () => {
      started.server.close(() => {
        process.exit(0);
      });
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === "EADDRINUSE") {
      const existingUrl = await resolveRunningStudioUrl(port);
      if (existingUrl !== null) {
        process.stdout.write(
          `TokenMove Pose Studio is already running at ${existingUrl}\n`,
        );
        if (openBrowser) {
          openUrlInBrowser(existingUrl);
        }
        return;
      }
      process.stderr.write(
        `Error: Port ${port} on 127.0.0.1 is already in use.\n`,
      );
    } else {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Error: Failed to start studio server: ${message}\n`);
    }
    process.exitCode = 1;
  }
}

async function runStatusCommand(argv: readonly string[]): Promise<void> {
  const homeDir = resolveTokenMoveHome();
  const config = loadConfig(homeDir);
  let port = config.daemonPort;
  let asJson = false;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return;
    }
    if (arg === "--json") {
      asJson = true;
      continue;
    }
    if (matchesFlag(arg, "--port")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--port");
      port = parsePort(value);
      i = nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  try {
    const res = await fetchJsonWithTimeout(
      `http://127.0.0.1:${port}/api/status`,
      { method: "GET", headers: { Accept: "application/json" } },
      CLI_HTTP_TIMEOUT_MS,
    );
    if (
      res.status === 200 &&
      res.body !== null &&
      typeof res.body === "object"
    ) {
      const payload = res.body as StudioStatusPayload;
      if (asJson) {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        process.stdout.write(formatHumanStatus(payload, false));
      }
      return;
    }
  } catch {
    // Fall back read-only to local state.json when daemon is offline.
  }

  const saved = await readOfflineState(homeDir);
  const reconciled = reconcileOfflineStateForDisplay(config, saved, Date.now());

  if (saved === null) {
    const emptyPayload: StudioStatusPayload & { offline: true } = {
      ok: true,
      offline: true,
      mode: "daemon",
      phase: "CHARGING",
      virtualTokens: 0,
      thresholdTokens: config.thresholdTokens,
      percent: 0,
      activeBreakId: null,
      triggerMode: config.triggerMode,
      intervalMinutes: reconciled.intervalMinutes,
      intervalElapsedMs: 0,
      intervalRemainingMs: reconciled.intervalRemainingMs,
    };
    if (asJson) {
      process.stdout.write(`${JSON.stringify(emptyPayload, null, 2)}\n`);
    } else {
      const lines = [
        "TokenMove daemon: offline (no saved state.json found)",
        `Mode:    ${config.triggerMode}`,
        "Phase:   CHARGING",
        config.triggerMode === "interval"
          ? `Meter:   ${renderProgressBar(0)}`
          : `Meter:   ${renderProgressBar(0)} (0/${config.thresholdTokens} tokens)`,
      ];
      if (
        (config.triggerMode === "interval" || config.triggerMode === "hybrid") &&
        reconciled.intervalMinutes !== null
      ) {
        const remStr =
          reconciled.intervalRemainingMs !== null
            ? formatDurationMs(reconciled.intervalRemainingMs)
            : "0s";
        lines.push(`Timer:   0s / ${reconciled.intervalMinutes}m (${remStr} left)`);
      }
      process.stdout.write(`${lines.join("\n")}\n`);
    }
    return;
  }

  const offlinePayload: StudioStatusPayload & { offline: true } = {
    ok: true,
    offline: true,
    mode: "daemon",
    phase: reconciled.state.phase,
    virtualTokens: reconciled.state.cycleTokens,
    thresholdTokens: config.thresholdTokens,
    percent: reconciled.percent,
    activeBreakId: reconciled.state.activeBreakId,
    cycleStartedAtMs: reconciled.state.cycleStartedAtMs,
    cycleGeneration: reconciled.state.cycleGeneration,
    dueSinceMs: reconciled.state.dueSinceMs,
    snoozedUntilMs: reconciled.state.snoozedUntilMs,
    cooldownUntilMs: reconciled.state.cooldownUntilMs,
    activeWindowUntilMs: reconciled.state.activeWindowUntilMs,
    lastNotifiedAtMs: reconciled.state.lastNotifiedAtMs,
    originPolicy: reconciled.state.originPolicy,
    triggerMode: config.triggerMode,
    intervalMinutes: reconciled.intervalMinutes,
    intervalElapsedMs: reconciled.state.activeIntervalElapsedMs,
    intervalRemainingMs: reconciled.intervalRemainingMs,
    coverageGaps: reconciled.state.coverageGaps,
    stats: reconciled.state.stats,
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(offlinePayload, null, 2)}\n`);
  } else {
    process.stdout.write(formatHumanStatus(offlinePayload, true));
  }
}

async function runMoveCommand(argv: readonly string[]): Promise<void> {
  const homeDir = resolveTokenMoveHome();
  let port = loadConfig(homeDir).daemonPort;
  let openBrowser = true;
  let notify = false;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return;
    }
    if (arg === "--no-open") {
      openBrowser = false;
      continue;
    }
    if (arg === "--notify") {
      notify = true;
      continue;
    }
    if (matchesFlag(arg, "--port")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--port");
      port = parsePort(value);
      i = nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  const store = new TokenMoveStore(homeDir);
  const authToken = await store.readAuthToken();
  if (authToken === null) {
    process.stderr.write(
      `Error: Missing daemon auth token at ${store.authTokenPath}. Start the daemon with "tokenmove daemon" or run "tokenmove studio --open".\n`,
    );
    process.exitCode = 1;
    return;
  }

  try {
    const res = await fetchJsonWithTimeout(
      `http://127.0.0.1:${port}/api/breaks/trigger`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-TokenMove-Token": authToken,
        },
        body: JSON.stringify(notify ? { notify: true } : {}),
      },
      CLI_HTTP_TIMEOUT_MS,
    );

    const obj =
      res.body !== null && typeof res.body === "object"
        ? (res.body as Record<string, unknown>)
        : {};

    if (res.status < 200 || res.status >= 300 || obj.ok !== true) {
      const errMsg =
        typeof obj.error === "string"
          ? obj.error
          : `Daemon returned HTTP ${res.status}`;
      process.stderr.write(`Error: ${errMsg}\n`);
      process.exitCode = 1;
      return;
    }

    const breakId =
      typeof obj.breakId === "string" ? obj.breakId : "unknown";
    const phase = typeof obj.phase === "string" ? obj.phase : "DUE";
    const studioUrl =
      typeof obj.studioUrl === "string"
        ? obj.studioUrl
        : `http://127.0.0.1:${port}/?breakId=${encodeURIComponent(breakId)}`;

    if (openBrowser) {
      openUrlInBrowser(studioUrl);
    }
    process.stdout.write(`Break: ${breakId} (${phase})\n${studioUrl}\n`);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `Error: Could not reach daemon at http://127.0.0.1:${port}. Start it with "tokenmove daemon" or run "tokenmove studio --open". (${message})\n`,
    );
    process.exitCode = 1;
  }
}

async function runIntervalCommand(argv: readonly string[]): Promise<void> {
  const homeDir = resolveTokenMoveHome();
  const baseConfig = loadConfig(homeDir);
  let port = baseConfig.daemonPort;
  let explicitMode: TriggerMode | undefined;
  let rawValue: string | undefined;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return;
    }
    if (matchesFlag(arg, "--port")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--port");
      port = parsePort(value);
      i = nextIndex;
      continue;
    }
    if (matchesFlag(arg, "--mode")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--mode");
      explicitMode = parseTriggerMode(value);
      i = nextIndex;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (rawValue !== undefined) {
      throw new Error(`Unexpected argument: ${arg}`);
    }
    rawValue = arg;
  }

  // Query mode when neither value nor --mode is supplied.
  if (rawValue === undefined && explicitMode === undefined) {
    try {
      const res = await fetchJsonWithTimeout(
        `http://127.0.0.1:${port}/api/status`,
        { method: "GET", headers: { Accept: "application/json" } },
        CLI_HTTP_TIMEOUT_MS,
      );
      if (
        res.status === 200 &&
        res.body !== null &&
        typeof res.body === "object"
      ) {
        const status = res.body as StudioStatusPayload;
        const mode = status.triggerMode ?? "interval";
        const intervalLabel =
          status.intervalMinutes !== undefined && status.intervalMinutes !== null
            ? `${status.intervalMinutes}m`
            : "off";
        const remLabel =
          status.intervalRemainingMs !== undefined &&
          status.intervalRemainingMs !== null
            ? formatDurationMs(status.intervalRemainingMs)
            : "n/a";
        process.stdout.write(
          [
            `Mode:      ${mode}`,
            `Interval:  ${intervalLabel}`,
            `Remaining: ${remLabel}`,
            `Phase:     ${status.phase ?? "UNKNOWN"}`,
            "",
          ].join("\n"),
        );
        return;
      }
    } catch {
      // Fall back to local config + state when daemon is offline.
    }

    const saved = await readOfflineState(homeDir);
    const reconciled = reconcileOfflineStateForDisplay(
      baseConfig,
      saved,
      Date.now(),
    );
    const intervalMins = reconciled.intervalMinutes;
    const phase = reconciled.state.phase;
    const remainingMs = reconciled.intervalRemainingMs;
    process.stdout.write(
      [
        "TokenMove daemon: offline",
        `Mode:      ${baseConfig.triggerMode}`,
        `Interval:  ${intervalMins !== null ? `${intervalMins}m` : "off"}`,
        `Remaining: ${remainingMs !== null ? formatDurationMs(remainingMs) : "n/a"}`,
        `Phase:     ${phase}`,
        "",
      ].join("\n"),
    );
    return;
  }

  let settingsPatch: StudioSettingsUpdate;
  let configPatch: { triggerMode?: TriggerMode; intervalMs?: number | null };

  if (rawValue !== undefined) {
    const normalized = rawValue.toLowerCase();
    if (normalized === "off" || normalized === "0") {
      if (explicitMode === "interval" || explicitMode === "hybrid") {
        throw new Error(`Cannot combine "${rawValue}" with --mode ${explicitMode}`);
      }
      settingsPatch = { triggerMode: "token", intervalMinutes: null };
      configPatch = { triggerMode: "token", intervalMs: null };
    } else {
      const minutes = parseIntervalMinutes(rawValue);
      const nextMode = explicitMode ?? "interval";
      if (nextMode === "token") {
        throw new Error(`Cannot combine interval ${minutes} with --mode token`);
      }
      settingsPatch = { triggerMode: nextMode, intervalMinutes: minutes };
      configPatch = { triggerMode: nextMode, intervalMs: minutes * 60_000 };
    }
  } else {
    const nextMode = explicitMode!;
    if (nextMode === "token") {
      settingsPatch = { triggerMode: "token", intervalMinutes: null };
      configPatch = { triggerMode: "token", intervalMs: null };
    } else {
      settingsPatch = { triggerMode: nextMode };
      configPatch = {
        triggerMode: nextMode,
        intervalMs: baseConfig.intervalMs ?? DEFAULT_INTERVAL_MS,
      };
    }
  }

  const store = new TokenMoveStore(homeDir);
  const authToken = await store.readAuthToken();

  if (authToken !== null) {
    try {
      const res = await fetchJsonWithTimeout(
        `http://127.0.0.1:${port}/api/settings`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-TokenMove-Token": authToken,
          },
          body: JSON.stringify(settingsPatch),
        },
        CLI_HTTP_TIMEOUT_MS,
      );

      const obj =
        res.body !== null && typeof res.body === "object"
          ? (res.body as Record<string, unknown>)
          : {};

      if (res.status < 200 || res.status >= 300 || obj.ok !== true) {
        const errMsg =
          typeof obj.error === "string"
            ? obj.error
            : `Daemon returned HTTP ${res.status}`;
        process.stderr.write(`Error: ${errMsg}\n`);
        process.exitCode = 1;
        return;
      }

      const mode =
        typeof obj.triggerMode === "string"
          ? obj.triggerMode
          : settingsPatch.triggerMode ?? baseConfig.triggerMode;
      const minsLabel =
        typeof obj.intervalMinutes === "number"
          ? `${obj.intervalMinutes}m`
          : "off";
      process.stdout.write(
        `Updated schedule: mode=${mode}, interval=${minsLabel}\n`,
      );
      return;
    } catch {
      // Daemon unreachable over HTTP; check lock before modifying config.json offline.
    }
  }

  let lock: DaemonLockHandle;
  try {
    lock = await store.acquireDaemonLock();
  } catch (error: unknown) {
    if (
      error instanceof DaemonLockError ||
      (error as NodeJS.ErrnoException)?.code === "ELOCKED"
    ) {
      const holderPid =
        error instanceof DaemonLockError && error.holderPid !== null
          ? error.holderPid
          : "unknown";
      process.stderr.write(
        `Error: Daemon is running (pid ${holderPid}) but could not be reached on http://127.0.0.1:${port}. Pass --port <number> or stop the daemon before editing config.json.\n`,
      );
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  let savedConfig: TokenMoveConfig;
  try {
    if (
      rawValue === undefined &&
      explicitMode !== undefined &&
      explicitMode !== "token"
    ) {
      configPatch.intervalMs =
        loadConfig(homeDir).intervalMs ?? DEFAULT_INTERVAL_MS;
    }
    savedConfig = await saveConfigPatch(homeDir, configPatch);
  } finally {
    await lock.release().catch(() => {});
  }
  const minsLabel =
    savedConfig.intervalMs !== null
      ? `${Math.max(1, Math.round(savedConfig.intervalMs / 60_000))}m`
      : "off";
  process.stdout.write(
    `Saved schedule to config.json for next daemon start: mode=${savedConfig.triggerMode}, interval=${minsLabel}\n`,
  );
}

async function runOpenCommand(argv: readonly string[]): Promise<void> {
  const homeDir = resolveTokenMoveHome();
  let port = loadConfig(homeDir).daemonPort;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return;
    }
    if (matchesFlag(arg, "--port")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--port");
      port = parsePort(value);
      i = nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  const baseUrl = `http://127.0.0.1:${port}`;
  let targetUrl = baseUrl;

  try {
    const res = await fetchJsonWithTimeout(
      `${baseUrl}/api/status`,
      { method: "GET", headers: { Accept: "application/json" } },
      CLI_HTTP_TIMEOUT_MS,
    );
    if (
      res.status === 200 &&
      res.body !== null &&
      typeof res.body === "object"
    ) {
      const activeBreakId = (res.body as { activeBreakId?: unknown })
        .activeBreakId;
      if (typeof activeBreakId === "string" && activeBreakId.length > 0) {
        targetUrl = `${baseUrl}/?breakId=${encodeURIComponent(activeBreakId)}`;
      }
    }
  } catch {
    // Open base URL if daemon is unreachable or slow.
  }

  openUrlInBrowser(targetUrl);
  process.stdout.write(`${targetUrl}\n`);
}

async function runSnoozeCommand(argv: readonly string[]): Promise<void> {
  const homeDir = resolveTokenMoveHome();
  let port = loadConfig(homeDir).daemonPort;
  let minutes: number | undefined;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return;
    }
    if (matchesFlag(arg, "--port")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--port");
      port = parsePort(value);
      i = nextIndex;
      continue;
    }
    if (matchesFlag(arg, "--minutes")) {
      const { value, nextIndex } = readFlagValue(argv, i, "--minutes");
      minutes = parseMinutes(value);
      i = nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  const store = new TokenMoveStore(homeDir);
  const authToken = await store.readAuthToken();
  if (authToken === null) {
    process.stderr.write(
      `Error: Missing daemon auth token at ${store.authTokenPath}. Is the daemon running?\n`,
    );
    process.exitCode = 1;
    return;
  }

  try {
    const res = await fetchJsonWithTimeout(
      `http://127.0.0.1:${port}/api/snooze`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-TokenMove-Token": authToken,
        },
        body: JSON.stringify(minutes !== undefined ? { minutes } : {}),
      },
      CLI_HTTP_TIMEOUT_MS,
    );

    const obj =
      res.body !== null && typeof res.body === "object"
        ? (res.body as Record<string, unknown>)
        : {};

    if (res.status < 200 || res.status >= 300 || obj.ok !== true) {
      const errMsg =
        typeof obj.error === "string"
          ? obj.error
          : `Daemon returned HTTP ${res.status}`;
      process.stderr.write(`Error: ${errMsg}\n`);
      process.exitCode = 1;
      return;
    }

    const until =
      typeof obj.snoozedUntilMs === "number"
        ? ` until ${new Date(obj.snoozedUntilMs).toISOString()}`
        : "";
    process.stdout.write(`Snoozed${until}\n`);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `Error: Could not reach daemon at http://127.0.0.1:${port}: ${message}\n`,
    );
    process.exitCode = 1;
  }
}

async function runHookSubcommand(argv: readonly string[]): Promise<void> {
  const sub = argv[1];
  if (!sub || sub === "--help" || sub === "-h") {
    printHelp();
    return;
  }

  const homeDir = resolveTokenMoveHome();
  const cliPath = fileURLToPath(import.meta.url);

  if (sub === "snippet") {
    let client: HookClient = "claude";
    let port: number | undefined;

    for (let i = 2; i < argv.length; i += 1) {
      const arg = argv[i] ?? "";
      if (arg === "--help" || arg === "-h") {
        printHelp();
        return;
      }
      if (matchesFlag(arg, "--client")) {
        const { value, nextIndex } = readFlagValue(argv, i, "--client");
        client = parseHookClient(value);
        i = nextIndex;
        continue;
      }
      if (matchesFlag(arg, "--port")) {
        const { value, nextIndex } = readFlagValue(argv, i, "--port");
        port = parsePort(value);
        i = nextIndex;
        continue;
      }
      throw new Error(`Unknown option: ${arg}`);
    }

    const effectivePort = port ?? loadConfig(homeDir).daemonPort;
    const command = buildHookCommand(
      process.execPath,
      cliPath,
      client,
      effectivePort,
    );
    const entry = buildHookEntry(client, command);
    process.stdout.write(
      `${JSON.stringify({ hooks: { UserPromptSubmit: [entry] } }, null, 2)}\n`,
    );
    return;
  }

  if (sub === "install") {
    let client: HookClient | undefined;
    let port: number | undefined;
    let targetPath: string | undefined;

    for (let i = 2; i < argv.length; i += 1) {
      const arg = argv[i] ?? "";
      if (arg === "--help" || arg === "-h") {
        printHelp();
        return;
      }
      if (matchesFlag(arg, "--client")) {
        const { value, nextIndex } = readFlagValue(argv, i, "--client");
        client = parseHookClient(value);
        i = nextIndex;
        continue;
      }
      if (matchesFlag(arg, "--port")) {
        const { value, nextIndex } = readFlagValue(argv, i, "--port");
        port = parsePort(value);
        i = nextIndex;
        continue;
      }
      if (matchesFlag(arg, "--target")) {
        const { value, nextIndex } = readFlagValue(argv, i, "--target");
        targetPath = path.resolve(value);
        i = nextIndex;
        continue;
      }
      throw new Error(`Unknown option: ${arg}`);
    }

    if (!client) {
      throw new Error("Missing required option --client claude|codex");
    }

    const effectivePort = port ?? loadConfig(homeDir).daemonPort;
    const result = await installClientHook(client, {
      cliPath,
      port: effectivePort,
      ...(targetPath !== undefined ? { targetPath } : {}),
    });
    process.stdout.write(
      `Installed ${client} hook in ${result.targetPath}\n${result.command}\n`,
    );
    return;
  }

  if (sub === "uninstall") {
    let client: HookClient | undefined;
    let targetPath: string | undefined;

    for (let i = 2; i < argv.length; i += 1) {
      const arg = argv[i] ?? "";
      if (arg === "--help" || arg === "-h") {
        printHelp();
        return;
      }
      if (matchesFlag(arg, "--client")) {
        const { value, nextIndex } = readFlagValue(argv, i, "--client");
        client = parseHookClient(value);
        i = nextIndex;
        continue;
      }
      if (matchesFlag(arg, "--target")) {
        const { value, nextIndex } = readFlagValue(argv, i, "--target");
        targetPath = path.resolve(value);
        i = nextIndex;
        continue;
      }
      throw new Error(`Unknown option: ${arg}`);
    }

    if (!client) {
      throw new Error("Missing required option --client claude|codex");
    }

    const result = await uninstallClientHook(client, {
      ...(targetPath !== undefined ? { targetPath } : {}),
    });
    if (result.changed) {
      process.stdout.write(`Removed TokenMove hook from ${result.targetPath}\n`);
    } else {
      process.stdout.write(`No TokenMove hook found in ${result.targetPath}\n`);
    }
    return;
  }

  throw new Error(`Unknown hook subcommand: ${sub}`);
}

async function runNotifierSubcommand(argv: readonly string[]): Promise<void> {
  const sub = argv[1];
  if (!sub || sub === "--help" || sub === "-h") {
    printHelp();
    return;
  }
  if (sub !== "build" && sub !== "authorize") {
    throw new Error(`Unknown notifier subcommand: ${sub}`);
  }
  if (argv.length > 2) {
    const extra = argv[2];
    if (extra === "--help" || extra === "-h") {
      printHelp();
      return;
    }
    throw new Error(`Unknown option: ${extra}`);
  }

  if (process.platform !== "darwin") {
    if (process.platform === "win32") {
      process.stdout.write(
        'TokenMove on Windows uses the built-in hidden PowerShell balloon helper automatically; "tokenmove notifier build|authorize" is only required on macOS.\n',
      );
    } else {
      process.stdout.write(
        'TokenMove on Linux uses D-Bus / notify-send automatically; "tokenmove notifier build|authorize" is only required on macOS.\n',
      );
    }
    return;
  }

  const homeDir = resolveTokenMoveHome();
  if (sub === "authorize") {
    const result = await authorizeMacOsNotifierApp(homeDir);
    if (!result.ok) {
      process.stderr.write(
        `Error: Failed to authorize notifier app: ${result.error ?? "unknown error"}\n`,
      );
      process.exitCode = 1;
      return;
    }
    if (result.authorized) {
      process.stdout.write(
        `macOS notifications authorized for ${result.appPath}\n`,
      );
    } else {
      process.stderr.write(
        `macOS notifications not authorized for ${result.appPath}. Enable alerts in System Settings -> Notifications -> TokenMoveNotifier.\n`,
      );
      process.exitCode = 1;
    }
    return;
  }

  const result = await buildMacOsNotifierApp(homeDir);
  if (!result.ok) {
    process.stderr.write(
      `Error: Failed to build notifier app: ${result.error ?? "unknown error"}\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `Built macOS notifier app at ${result.appPath}\nRun "tokenmove notifier authorize" to grant macOS notification permission.\n`,
  );
}

async function run(): Promise<void> {
  const argv = process.argv.slice(2);

  // Ultra-fast silent hook path first: never print to stdout/stderr or exit non-zero.
  if (argv[0] === "hook" && argv[1] === "signal") {
    await handleHookSignalFastPath(argv);
    return;
  }

  if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    printHelp();
    return;
  }

  const command = argv[0];

  try {
    if (command === undefined || command.startsWith("-")) {
      await runStudioCommand(["studio", ...argv], { defaultOpen: true });
      return;
    }

    switch (command) {
      case "daemon":
        await runDaemonCommand(argv);
        return;
      case "studio":
        await runStudioCommand(argv);
        return;
      case "status":
        await runStatusCommand(argv);
        return;
      case "move":
      case "check":
      case "trigger":
        await runMoveCommand(argv);
        return;
      case "interval":
        await runIntervalCommand(argv);
        return;
      case "open":
        await runOpenCommand(argv);
        return;
      case "snooze":
        await runSnoozeCommand(argv);
        return;
      case "hook":
        await runHookSubcommand(argv);
        return;
      case "notifier":
        await runNotifierSubcommand(argv);
        return;
      default:
        throw new Error(`Unknown command: ${command}`);
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${message}\n`);
    printHelp();
    process.exitCode = 1;
  }
}

function isDirectCliEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const selfPath = fsSync.realpathSync(fileURLToPath(import.meta.url));
    const entryPath = fsSync.realpathSync(entry);
    return selfPath === entryPath;
  } catch {
    return false;
  }
}

if (isDirectCliEntry()) {
  void run();
}
