import crypto from "node:crypto";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chmodBestEffortOnWindows, renameWithRetry } from "./fs-atomic.js";
import type { OriginPolicy, TokenMoveConfig, TriggerMode } from "./types.js";

export const DEFAULT_INTERVAL_MS = 30 * 60_000;
export const DEFAULT_NATURAL_BREAK_RESET_MS = 15 * 60_000;
export const MIN_INTERVAL_MINUTES = 1;
export const MAX_INTERVAL_MINUTES = 240;

export const DEFAULT_CONFIG: Readonly<TokenMoveConfig> = {
  magpieBaseUrl: "http://127.0.0.1:3425",
  daemonPort: 4193,
  thresholdTokens: 200_000,
  originPolicy: "gateway-only",
  triggerMode: "interval",
  intervalMs: DEFAULT_INTERVAL_MS,
  activeWindowMs: 15 * 60_000,
  cooldownMs: 20 * 60_000,
  remindThrottleMs: 20 * 60_000,
  snoozeDurationMs: 30 * 60_000,
  pollIntervalMs: 5_000,
  maxIdleMs: 5 * 60_000,
  naturalBreakResetMs: DEFAULT_NATURAL_BREAK_RESET_MS,
};

export function resolveTokenMoveHome(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env.TOKENMOVE_HOME?.trim();
  if (override && override.length > 0) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), ".tokenmove");
}

function clampPositiveInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return fallback;
  }
  const rounded = Math.round(raw);
  if (rounded < min) {
    return min;
  }
  if (rounded > max) {
    return max;
  }
  return rounded;
}

function parseHttpUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") {
    return fallback;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return fallback;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return fallback;
  }
}

function parseOriginPolicy(
  raw: unknown,
  fallback: OriginPolicy,
): OriginPolicy {
  if (raw === "gateway-only" || raw === "all") {
    return raw;
  }
  return fallback;
}

function parseTriggerMode(raw: unknown): TriggerMode | undefined {
  if (raw === "token" || raw === "interval" || raw === "hybrid") {
    return raw;
  }
  return undefined;
}

function parseIntervalMs(raw: unknown): number | null {
  if (raw === null || raw === 0) {
    return null;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return null;
  }
  return clampPositiveInt(raw, DEFAULT_INTERVAL_MS, 1_000, 24 * 60 * 60_000);
}

function parseNaturalBreakResetMs(
  raw: unknown,
  fallback: number | null = DEFAULT_CONFIG.naturalBreakResetMs ?? null,
): number | null {
  if (raw === undefined) {
    return fallback;
  }
  if (raw === null || raw === 0) {
    return null;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return fallback;
  }
  return clampPositiveInt(
    raw,
    DEFAULT_NATURAL_BREAK_RESET_MS,
    60_000,
    24 * 60 * 60_000,
  );
}

function buildConfigFromObject(rawObj: Record<string, unknown>): TokenMoveConfig {
  const parsedTriggerMode = parseTriggerMode(rawObj.triggerMode);
  let intervalMs = parseIntervalMs(rawObj.intervalMs);
  const triggerMode: TriggerMode =
    parsedTriggerMode ??
    (intervalMs !== null ? "hybrid" : DEFAULT_CONFIG.triggerMode);
  if ((triggerMode === "interval" || triggerMode === "hybrid") && intervalMs === null) {
    intervalMs = DEFAULT_INTERVAL_MS;
  }

  return {
    magpieBaseUrl: parseHttpUrl(
      rawObj.magpieBaseUrl,
      DEFAULT_CONFIG.magpieBaseUrl,
    ),
    daemonPort: clampPositiveInt(
      rawObj.daemonPort,
      DEFAULT_CONFIG.daemonPort,
      1,
      65_535,
    ),
    thresholdTokens: clampPositiveInt(
      rawObj.thresholdTokens,
      DEFAULT_CONFIG.thresholdTokens,
      1,
      10_000_000,
    ),
    originPolicy: parseOriginPolicy(
      rawObj.originPolicy,
      DEFAULT_CONFIG.originPolicy,
    ),
    triggerMode,
    intervalMs,
    activeWindowMs: clampPositiveInt(
      rawObj.activeWindowMs,
      DEFAULT_CONFIG.activeWindowMs,
      1_000,
      24 * 60 * 60_000,
    ),
    cooldownMs: clampPositiveInt(
      rawObj.cooldownMs,
      DEFAULT_CONFIG.cooldownMs,
      1_000,
      24 * 60 * 60_000,
    ),
    remindThrottleMs: clampPositiveInt(
      rawObj.remindThrottleMs,
      DEFAULT_CONFIG.remindThrottleMs,
      1_000,
      24 * 60 * 60_000,
    ),
    snoozeDurationMs: clampPositiveInt(
      rawObj.snoozeDurationMs,
      DEFAULT_CONFIG.snoozeDurationMs,
      60_000,
      24 * 60 * 60_000,
    ),
    pollIntervalMs: clampPositiveInt(
      rawObj.pollIntervalMs,
      DEFAULT_CONFIG.pollIntervalMs,
      500,
      60 * 60_000,
    ),
    maxIdleMs: clampPositiveInt(
      rawObj.maxIdleMs,
      DEFAULT_CONFIG.maxIdleMs,
      5_000,
      24 * 60 * 60_000,
    ),
    naturalBreakResetMs: parseNaturalBreakResetMs(rawObj.naturalBreakResetMs),
  };
}

export function loadConfig(homeDir: string): TokenMoveConfig {
  const configPath = path.join(homeDir, "config.json");
  let rawObj: Record<string, unknown> = {};

  try {
    const content = fs.readFileSync(configPath, "utf8");
    const parsed: unknown = JSON.parse(content);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      rawObj = parsed as Record<string, unknown>;
    }
  } catch {
    return { ...DEFAULT_CONFIG };
  }

  return buildConfigFromObject(rawObj);
}

export async function loadConfigStrict(homeDir: string): Promise<TokenMoveConfig> {
  const configPath = path.join(homeDir, "config.json");
  let content: string;
  try {
    content = await fsPromises.readFile(configPath, "utf8");
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === "ENOENT") {
      return { ...DEFAULT_CONFIG };
    }
    throw error;
  }

  let rawObj: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      rawObj = parsed as Record<string, unknown>;
    }
  } catch {
    return { ...DEFAULT_CONFIG };
  }
  return buildConfigFromObject(rawObj);
}

export async function readConfigSettingsTxId(
  homeDir: string,
): Promise<string | null> {
  const configPath = path.join(homeDir, "config.json");
  let content: string;
  try {
    content = await fsPromises.readFile(configPath, "utf8");
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === "ENOENT") {
      return null;
    }
    throw error;
  }

  try {
    const parsed: unknown = JSON.parse(content);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).settingsTxId === "string"
    ) {
      return (parsed as Record<string, unknown>).settingsTxId as string;
    }
  } catch {
    // Ignore corrupt JSON when checking transaction ID.
  }
  return null;
}

async function ensureConfigHomeDir(homeDir: string): Promise<void> {
  await fsPromises.mkdir(homeDir, { recursive: true, mode: 0o700 });
  await chmodBestEffortOnWindows(homeDir, 0o700);
}

async function syncDirectory(dirPath: string): Promise<void> {
  let dirHandle: fsPromises.FileHandle | null = null;
  try {
    dirHandle = await fsPromises.open(dirPath, "r");
    await dirHandle.sync();
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (
      err?.code !== "EINVAL" &&
      err?.code !== "EBADF" &&
      err?.code !== "EISDIR" &&
      err?.code !== "EPERM" &&
      err?.code !== "ENOTSUP" &&
      err?.code !== "EOPNOTSUPP"
    ) {
      throw error;
    }
  } finally {
    if (dirHandle !== null) {
      await dirHandle.close().catch(() => {});
    }
  }
}

async function writeAtomicConfigFile(
  targetPath: string,
  content: string,
): Promise<void> {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(
    dir,
    `.${base}.tmp.${process.pid}.${crypto.randomUUID()}`,
  );

  let fh: fsPromises.FileHandle | null = null;
  try {
    fh = await fsPromises.open(tmpPath, "w", 0o600);
    await fh.writeFile(content, "utf8");
    await fh.sync();
    await fh.close();
    fh = null;
    await chmodBestEffortOnWindows(tmpPath, 0o600);
    await renameWithRetry(tmpPath, targetPath);
    await syncDirectory(dir);
  } catch (error) {
    if (fh !== null) {
      await fh.close().catch(() => {});
    }
    await fsPromises.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export async function readRawConfigText(homeDir: string): Promise<string | null> {
  const configPath = path.join(homeDir, "config.json");
  try {
    return await fsPromises.readFile(configPath, "utf8");
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function restoreRawConfigText(
  homeDir: string,
  raw: string | null,
): Promise<void> {
  const configPath = path.join(homeDir, "config.json");
  if (raw === null) {
    try {
      await fsPromises.unlink(configPath);
    } catch (error: unknown) {
      const err = error as NodeJS.ErrnoException;
      if (err?.code !== "ENOENT") {
        throw error;
      }
    }
    return;
  }
  await ensureConfigHomeDir(homeDir);
  await writeAtomicConfigFile(configPath, raw);
}

export interface StagedConfigPatch {
  stagedPath: string;
  targetPath: string;
  commit(): Promise<void>;
  abort(): Promise<void>;
}

export async function stageConfigPatch(
  homeDir: string,
  patch: {
    triggerMode?: TriggerMode;
    intervalMs?: number | null;
    settingsTxId?: string;
  },
): Promise<StagedConfigPatch> {
  await ensureConfigHomeDir(homeDir);
  const targetPath = path.join(homeDir, "config.json");
  let nextObj: Record<string, unknown> = {};
  let rawContent: string | null = null;
  try {
    rawContent = await fsPromises.readFile(targetPath, "utf8");
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code !== "ENOENT") {
      throw error;
    }
  }

  if (rawContent !== null) {
    try {
      const parsed: unknown = JSON.parse(rawContent);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        nextObj = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      // Corrupt config.json starts from an empty object.
    }
  }

  if (patch.triggerMode !== undefined) {
    nextObj.triggerMode = patch.triggerMode;
  }
  if (patch.intervalMs !== undefined) {
    nextObj.intervalMs = patch.intervalMs;
  }
  if (patch.settingsTxId !== undefined) {
    nextObj.settingsTxId = patch.settingsTxId;
  }

  const stagedPath = path.join(
    homeDir,
    `.config.json.staged.${process.pid}.${crypto.randomUUID()}`,
  );
  const content = `${JSON.stringify(nextObj, null, 2)}\n`;

  let fh: fsPromises.FileHandle | null = null;
  try {
    fh = await fsPromises.open(stagedPath, "w", 0o600);
    await fh.writeFile(content, "utf8");
    await fh.sync();
    await fh.close();
    fh = null;
    await chmodBestEffortOnWindows(stagedPath, 0o600);
  } catch (error) {
    if (fh !== null) {
      await fh.close().catch(() => {});
    }
    await fsPromises.unlink(stagedPath).catch(() => {});
    throw error;
  }

  return {
    stagedPath,
    targetPath,
    async commit() {
      await renameWithRetry(stagedPath, targetPath);
      await syncDirectory(homeDir);
    },
    async abort() {
      await fsPromises.unlink(stagedPath).catch(() => {});
    },
  };
}

export async function saveConfigPatch(
  homeDir: string,
  patch: { triggerMode?: TriggerMode; intervalMs?: number | null },
): Promise<TokenMoveConfig> {
  const staged = await stageConfigPatch(homeDir, patch);
  try {
    await staged.commit();
  } catch (error) {
    await staged.abort();
    throw error;
  }
  return loadConfig(homeDir);
}

export async function loadDaemonPortAsync(homeDir: string): Promise<number> {
  const configPath = path.join(homeDir, "config.json");
  let fh: fsPromises.FileHandle | null = null;
  try {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);
    fh = await fsPromises.open(configPath, flags);
    const stat = await fh.stat();
    if (!stat.isFile()) {
      return DEFAULT_CONFIG.daemonPort;
    }
    const content = await fh.readFile("utf8");
    const parsed: unknown = JSON.parse(content);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return clampPositiveInt(
        (parsed as Record<string, unknown>).daemonPort,
        DEFAULT_CONFIG.daemonPort,
        1,
        65_535,
      );
    }
  } catch {
    // Fall back to default port when config is missing or invalid.
  } finally {
    if (fh !== null) {
      await fh.close().catch(() => {});
    }
  }
  return DEFAULT_CONFIG.daemonPort;
}
