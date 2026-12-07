#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_BASE_URL = "https://tokenmove.deepdrink.ai/studio/";
export const VALID_LANGS = Object.freeze(["zh", "en", "ja", "ko"]);
export const VALID_MODES = Object.freeze(["open", "background", "notify", "url"]);
export const VALID_POOLS = Object.freeze(["all", "seated", "desk", "active", "fun"]);

export const EXERCISES = Object.freeze([
  Object.freeze({
    id: "neck-write",
    category: "desk",
    seated: true,
    nameZh: "下巴写米",
    nameEn: 'Chin "Mi"',
    durationLabelZh: "约 90 秒",
    durationLabelEn: "~90s",
  }),
  Object.freeze({
    id: "punch-bag",
    category: "active",
    seated: true,
    nameZh: "沙袋出拳",
    nameEn: "Punch Bag",
    durationLabelZh: "约 40 秒",
    durationLabelEn: "~40s",
  }),
  Object.freeze({
    id: "shoulder-shrug",
    category: "desk",
    seated: true,
    nameZh: "耸肩放松",
    nameEn: "Shrugs",
    durationLabelZh: "约 55 秒",
    durationLabelEn: "~55s",
  }),
  Object.freeze({
    id: "air-shot",
    category: "fun",
    seated: true,
    nameZh: "空气投篮",
    nameEn: "Air Shot",
    durationLabelZh: "约 45 秒",
    durationLabelEn: "~45s",
  }),
  Object.freeze({
    id: "neck-tilt",
    category: "desk",
    seated: true,
    nameZh: "歪头拉伸",
    nameEn: "Neck Tilt",
    durationLabelZh: "约 65 秒",
    durationLabelEn: "~65s",
  }),
  Object.freeze({
    id: "iron-shoulder",
    category: "fun",
    seated: true,
    nameZh: "铁山靠",
    nameEn: "Iron Shoulder",
    durationLabelZh: "约 40 秒",
    durationLabelEn: "~40s",
  }),
  Object.freeze({
    id: "side-bend",
    category: "desk",
    seated: true,
    nameZh: "侧腰伸展",
    nameEn: "Side Bend",
    durationLabelZh: "约 80 秒",
    durationLabelEn: "~80s",
  }),
  Object.freeze({
    id: "chest-open",
    category: "desk",
    seated: true,
    nameZh: "扩胸开肩",
    nameEn: "Chest Open",
    durationLabelZh: "约 50 秒",
    durationLabelEn: "~50s",
  }),
  Object.freeze({
    id: "overhead-reach",
    category: "desk",
    seated: true,
    nameZh: "举手伸展",
    nameEn: "Arm Raise",
    durationLabelZh: "约 65 秒",
    durationLabelEn: "~65s",
  }),
  Object.freeze({
    id: "squat",
    category: "active",
    seated: false,
    nameZh: "深蹲",
    nameEn: "Squats",
    durationLabelZh: "约 75 秒",
    durationLabelEn: "~75s",
  }),
]);

function defaultExecFileText(file, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024, encoding: "utf8" },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function defaultExecFileVoid(file, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: timeoutMs }, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function defaultSpawnDetached(command, args, options = {}) {
  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      ...(options.windowsHide ? { windowsHide: true } : {}),
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export function getExercisePool(poolName = "all") {
  switch (poolName) {
    case "all":
      return [...EXERCISES];
    case "seated":
      return EXERCISES.filter((ex) => ex.seated);
    case "desk":
    case "active":
    case "fun":
      return EXERCISES.filter((ex) => ex.category === poolName);
    default:
      throw new Error(
        `Unknown exercise pool "${poolName}". Expected one of: ${VALID_POOLS.join(", ")}.`,
      );
  }
}

function normalizeRecentByPool(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (Array.isArray(value)) {
      out[key] = value.filter((item) => typeof item === "string");
    }
  }
  return out;
}

export function pickNextExercise({
  pool = "all",
  explicitExercise = null,
  state = {},
} = {}) {
  const poolList = getExercisePool(pool);
  const recentByPool = normalizeRecentByPool(state.recentByPool);
  const existingPoolRecent = Array.isArray(recentByPool[pool])
    ? recentByPool[pool]
    : [];

  if (explicitExercise !== null && explicitExercise !== undefined && explicitExercise !== "") {
    const targetId = String(explicitExercise).trim();
    const found = EXERCISES.find((ex) => ex.id === targetId);
    if (!found) {
      throw new Error(
        `Unknown exercise "${targetId}". Valid IDs: ${EXERCISES.map((ex) => ex.id).join(", ")}.`,
      );
    }
    const deduped = existingPoolRecent.filter((id) => id !== found.id);
    const updatedPoolRecent = [...deduped, found.id];
    return {
      exercise: found,
      nextState: {
        ...state,
        lastExerciseId: found.id,
        recentByPool: {
          ...recentByPool,
          [pool]: updatedPoolRecent,
        },
      },
    };
  }

  const validPoolIds = new Set(poolList.map((ex) => ex.id));
  const visitedSet = new Set(existingPoolRecent.filter((id) => validPoolIds.has(id)));
  let candidate = poolList.find((ex) => !visitedSet.has(ex.id));
  let nextPoolRecent;

  if (candidate) {
    nextPoolRecent = [...existingPoolRecent.filter((id) => validPoolIds.has(id)), candidate.id];
  } else {
    // Pool completed; reset rotation and avoid immediate back-to-back repeat when possible.
    const lastId = typeof state.lastExerciseId === "string" ? state.lastExerciseId : null;
    candidate =
      poolList.length > 1
        ? poolList.find((ex) => ex.id !== lastId) ?? poolList[0]
        : poolList[0];
    nextPoolRecent = candidate ? [candidate.id] : [];
  }

  if (!candidate) {
    throw new Error(`Exercise pool "${pool}" is empty.`);
  }

  return {
    exercise: candidate,
    nextState: {
      ...state,
      lastExerciseId: candidate.id,
      recentByPool: {
        ...recentByPool,
        [pool]: nextPoolRecent,
      },
    },
  };
}

export function buildStudioUrl({
  exerciseId,
  baseUrl = DEFAULT_BASE_URL,
  lang = null,
} = {}) {
  if (typeof exerciseId !== "string" || !EXERCISES.some((ex) => ex.id === exerciseId)) {
    throw new Error(
      `Invalid exerciseId "${String(exerciseId)}". Expected one of: ${EXERCISES.map((ex) => ex.id).join(", ")}.`,
    );
  }
  if (typeof baseUrl !== "string") {
    throw new Error("baseUrl must be a string.");
  }
  const trimmedBase = baseUrl.trim();
  if (trimmedBase.length === 0 || /[\0\r\n]/.test(trimmedBase)) {
    throw new Error("Invalid baseUrl: empty or contains control characters.");
  }
  let parsed;
  try {
    parsed = new URL(trimmedBase);
  } catch {
    throw new Error(`Invalid baseUrl: ${trimmedBase}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported baseUrl protocol "${parsed.protocol}". Expected http: or https:.`);
  }

  parsed.searchParams.set("exercise", exerciseId);
  if (lang !== null && lang !== undefined) {
    const normalizedLang = String(lang).trim();
    if (!VALID_LANGS.includes(normalizedLang)) {
      throw new Error(
        `Invalid lang "${normalizedLang}". Expected one of: ${VALID_LANGS.join(", ")}.`,
      );
    }
    parsed.searchParams.set("lang", normalizedLang);
  }

  return parsed.toString();
}

export function parseMacOsConsoleLocked(ioregPlistOutput) {
  if (typeof ioregPlistOutput !== "string") {
    return null;
  }
  const match = /<key>\s*IOConsoleLocked\s*<\/key>\s*<(true|false)\s*\/>/i.exec(
    ioregPlistOutput,
  );
  if (!match || !match[1]) {
    return null;
  }
  return match[1].toLowerCase() === "true";
}

export function parseMacOsHidIdleMs(ioregHidOutput) {
  if (typeof ioregHidOutput !== "string") {
    return null;
  }
  const match = /"?HIDIdleTime"?\s*=\s*(\d+)/.exec(ioregHidOutput);
  if (!match || !match[1]) {
    return null;
  }
  try {
    const ns = BigInt(match[1]);
    const ms = Number(ns / 1_000_000n);
    return Number.isFinite(ms) && ms >= 0 ? ms : null;
  } catch {
    return null;
  }
}

export async function checkUserPresence({
  maxIdleMs = 300_000,
  platform = process.platform,
  execFileText = defaultExecFileText,
  timeoutMs = 1_500,
} = {}) {
  if (platform !== "darwin") {
    return {
      active: true,
      skip: false,
      reason: "unsupported-platform",
      locked: false,
      idleMs: null,
    };
  }

  const [rootResult, hidResult] = await Promise.allSettled([
    execFileText("ioreg", ["-n", "Root", "-d1", "-a"], timeoutMs),
    execFileText("ioreg", ["-c", "IOHIDSystem"], timeoutMs),
  ]);

  const locked =
    rootResult.status === "fulfilled"
      ? parseMacOsConsoleLocked(rootResult.value)
      : null;
  const idleMs =
    hidResult.status === "fulfilled"
      ? parseMacOsHidIdleMs(hidResult.value)
      : null;

  if (locked === true) {
    return {
      active: false,
      skip: true,
      reason: "locked",
      locked: true,
      idleMs,
    };
  }

  if (idleMs !== null && idleMs >= maxIdleMs) {
    return {
      active: false,
      skip: true,
      reason: "idle",
      locked: false,
      idleMs,
    };
  }

  if (locked === false && idleMs !== null && idleMs < maxIdleMs) {
    return {
      active: true,
      skip: false,
      reason: null,
      locked: false,
      idleMs,
    };
  }

  return {
    active: true,
    skip: false,
    reason: "probe-unavailable",
    locked: false,
    idleMs,
  };
}

export function buildBrowserOpenCommand(
  rawUrl,
  { platform = process.platform, background = false } = {},
) {
  if (typeof rawUrl !== "string") {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || /[\0\r\n]/.test(trimmed)) {
    return null;
  }
  let parsed;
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
    return {
      command: "open",
      args: background ? ["-g", safeUrl] : [safeUrl],
    };
  }
  if (platform === "win32") {
    return {
      command: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", safeUrl],
      windowsHide: true,
    };
  }
  return {
    command: "xdg-open",
    args: [safeUrl],
  };
}

export function escapeAppleScriptString(value) {
  return String(value)
    .replaceAll("\0", "")
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t");
}

export function buildMacOsNotificationScript({ title, subtitle = "", body }) {
  const escapedBody = escapeAppleScriptString(body);
  const escapedTitle = escapeAppleScriptString(title);
  const subtitleClause =
    typeof subtitle === "string" && subtitle.trim().length > 0
      ? ` subtitle "${escapeAppleScriptString(subtitle)}"`
      : "";
  return `display notification "${escapedBody}" with title "${escapedTitle}"${subtitleClause}`;
}

function buildNotificationCopy(exercise, url, lang) {
  if (lang === "en") {
    return {
      title: "TokenMove - 1-Min Move Break",
      subtitle: `${exercise.nameEn} (${exercise.durationLabelEn})`,
      body: url,
    };
  }
  return {
    title: "TokenMove - 动 1 分钟",
    subtitle: `${exercise.nameZh} (${exercise.durationLabelZh})`,
    body: url,
  };
}

export async function sendDesktopNotification({
  exercise,
  url,
  lang = null,
  platform = process.platform,
  execFileFn = defaultExecFileVoid,
  timeoutMs = 2_000,
} = {}) {
  const copy = buildNotificationCopy(exercise, url, lang);

  try {
    if (platform === "darwin") {
      const script = buildMacOsNotificationScript(copy);
      await execFileFn("osascript", ["-e", script], timeoutMs);
      return { delivered: true, channel: "osascript" };
    }
    if (platform === "linux") {
      await execFileFn("notify-send", [copy.title, `${copy.subtitle}\n${copy.body}`], timeoutMs);
      return { delivered: true, channel: "notify-send" };
    }
    return { delivered: false, channel: "none" };
  } catch {
    return { delivered: false, channel: "none" };
  }
}

export function resolveDefaultStateFile(homeDir = os.homedir()) {
  return path.join(homeDir, ".tokenmove", "skill-state.json");
}

export async function readSkillState(stateFile) {
  try {
    const raw = await fs.readFile(stateFile, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed;
  } catch {
    return {};
  }
}

export async function writeSkillStateAtomic(stateFile, state) {
  const dir = path.dirname(stateFile);
  await fs.mkdir(dir, { recursive: true });
  const tmpFile = `${stateFile}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const payload = JSON.stringify(state, null, 2) + "\n";
  try {
    await fs.writeFile(tmpFile, payload, "utf8");
    await fs.rename(tmpFile, stateFile);
  } catch (error) {
    try {
      await fs.rm(tmpFile, { force: true });
    } catch {
      // Ignore cleanup failures.
    }
    throw error;
  }
}

function parseNumberArg(name, raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error(`${name} requires a numeric value.`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative number, received "${raw}".`);
  }
  return value;
}

export function parseCliArgs(argv) {
  const options = {
    mode: "open",
    pool: "all",
    exercise: null,
    lang: null,
    baseUrl: DEFAULT_BASE_URL,
    checkActive: null,
    maxIdleMinutes: 5,
    minIntervalMinutes: 0,
    stateFile: null,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      options.help = true;
      continue;
    }
    if (token === "--json") {
      options.json = true;
      continue;
    }
    if (token === "--check-active") {
      options.checkActive = true;
      continue;
    }
    if (token === "--no-check-active") {
      options.checkActive = false;
      continue;
    }

    let flag = token;
    let inlineValue = null;
    const eqIndex = token.indexOf("=");
    if (token.startsWith("--") && eqIndex !== -1) {
      flag = token.slice(0, eqIndex);
      inlineValue = token.slice(eqIndex + 1);
    }

    const readValue = () => {
      if (inlineValue !== null) {
        return inlineValue;
      }
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${flag}.`);
      }
      i += 1;
      return argv[i];
    };

    switch (flag) {
      case "--mode": {
        const val = readValue().trim();
        if (!VALID_MODES.includes(val)) {
          throw new Error(
            `Invalid --mode "${val}". Expected one of: ${VALID_MODES.join(", ")}.`,
          );
        }
        options.mode = val;
        break;
      }
      case "--pool": {
        const val = readValue().trim();
        if (!VALID_POOLS.includes(val)) {
          throw new Error(
            `Invalid --pool "${val}". Expected one of: ${VALID_POOLS.join(", ")}.`,
          );
        }
        options.pool = val;
        break;
      }
      case "--exercise": {
        const val = readValue().trim();
        if (!val) {
          throw new Error("--exercise cannot be empty.");
        }
        options.exercise = val;
        break;
      }
      case "--lang": {
        const val = readValue().trim();
        if (!VALID_LANGS.includes(val)) {
          throw new Error(
            `Invalid --lang "${val}". Expected one of: ${VALID_LANGS.join(", ")}.`,
          );
        }
        options.lang = val;
        break;
      }
      case "--base-url": {
        options.baseUrl = readValue().trim();
        break;
      }
      case "--max-idle-minutes": {
        options.maxIdleMinutes = parseNumberArg("--max-idle-minutes", readValue());
        break;
      }
      case "--min-interval-minutes": {
        options.minIntervalMinutes = parseNumberArg("--min-interval-minutes", readValue());
        break;
      }
      case "--state-file": {
        const val = readValue().trim();
        if (!val) {
          throw new Error("--state-file cannot be empty.");
        }
        options.stateFile = val;
        break;
      }
      default:
        throw new Error(`Unknown option "${token}". Run with --help for usage.`);
    }
  }

  if (options.checkActive === null) {
    options.checkActive = options.mode === "notify" || options.mode === "background";
  }

  return options;
}

export async function runBreak(options = {}, deps = {}) {
  const mode = options.mode ?? "open";
  if (!VALID_MODES.includes(mode)) {
    throw new Error(`Invalid mode "${mode}". Expected one of: ${VALID_MODES.join(", ")}.`);
  }
  const pool = options.pool ?? "all";
  const explicitExercise = options.exercise ?? null;
  const lang = options.lang ?? null;
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const checkActive =
    typeof options.checkActive === "boolean"
      ? options.checkActive
      : mode === "notify" || mode === "background";
  const maxIdleMinutes = options.maxIdleMinutes ?? 5;
  const minIntervalMinutes = options.minIntervalMinutes ?? 0;
  const stateFile = options.stateFile ?? resolveDefaultStateFile();

  const nowMs = typeof deps.now === "function" ? deps.now() : Date.now();
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const presenceChecker = deps.checkUserPresence ?? checkUserPresence;
  const notificationSender = deps.sendDesktopNotification ?? sendDesktopNotification;
  const spawner = deps.spawnDetached ?? defaultSpawnDetached;
  const stateReader = deps.readSkillState ?? readSkillState;
  const stateWriter = deps.writeSkillStateAtomic ?? writeSkillStateAtomic;

  const state = await stateReader(stateFile);

  if (minIntervalMinutes > 0 && typeof state.lastTriggeredAtMs === "number") {
    const cooldownMs = minIntervalMinutes * 60_000;
    const elapsedMs = nowMs - state.lastTriggeredAtMs;
    if (elapsedMs >= 0 && elapsedMs < cooldownMs) {
      return {
        ok: true,
        skipped: true,
        reason: "cooldown",
        remainingMs: Math.ceil(cooldownMs - elapsedMs),
        mode,
        pool,
        stateFile,
      };
    }
  }

  let presence = null;
  if (checkActive) {
    presence = await presenceChecker({
      maxIdleMs: maxIdleMinutes * 60_000,
      platform,
      ...(deps.execFileText ? { execFileText: deps.execFileText } : {}),
    });
    if (presence.skip) {
      return {
        ok: true,
        skipped: true,
        reason: presence.reason,
        presence,
        mode,
        pool,
        stateFile,
      };
    }
  }

  const { exercise, nextState } = pickNextExercise({
    pool,
    explicitExercise,
    state,
  });

  const url = buildStudioUrl({
    exerciseId: exercise.id,
    baseUrl,
    lang,
  });

  const persistedState = {
    ...nextState,
    lastTriggeredAtMs: nowMs,
  };
  await stateWriter(stateFile, persistedState);

  let delivery = { delivered: false, channel: mode === "url" ? "url" : "none" };
  if (mode === "notify") {
    delivery = await notificationSender({
      exercise,
      url,
      lang,
      platform,
      ...(deps.execFileFn ? { execFileFn: deps.execFileFn } : {}),
    });
  } else if (mode === "open" || mode === "background") {
    if (env.TOKENMOVE_NO_OPEN === "1") {
      delivery = { delivered: false, channel: "suppressed" };
    } else {
      const cmd = buildBrowserOpenCommand(url, {
        platform,
        background: mode === "background",
      });
      if (cmd) {
        const spawned = spawner(cmd.command, cmd.args, {
          windowsHide: cmd.windowsHide,
        });
        delivery = {
          delivered: Boolean(spawned),
          channel: spawned ? cmd.command : "none",
        };
      }
    }
  }

  return {
    ok: true,
    skipped: false,
    mode,
    pool,
    exercise,
    url,
    presence,
    delivery,
    stateFile,
  };
}

function printHelp() {
  process.stdout.write(
    [
      "TokenMove Skill Helper",
      "",
      "Usage:",
      "  node tokenmove-break.mjs [options]",
      "",
      "Options:",
      "  --mode <open|background|notify|url>   Delivery mode (default: open)",
      "  --pool <all|seated|desk|active|fun>   Exercise rotation pool (default: all)",
      "  --exercise <id>                       Pick a specific exercise ID",
      "  --lang <zh|en|ja|ko>                  Append lang query param to Studio URL",
      "  --base-url <url>                      Override Studio URL",
      "  --check-active / --no-check-active    Skip when locked or idle (default: on for notify/background)",
      "  --max-idle-minutes <n>                Idle threshold in minutes (default: 5)",
      "  --min-interval-minutes <n>            Cooldown guard in minutes (default: 0)",
      "  --state-file <path>                   Override state file path",
      "  --json                                Output JSON",
      "  -h, --help                            Show help",
      "",
    ].join("\n"),
  );
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const result = await runBreak(options);
  if (options.json) {
    process.stdout.write(JSON.stringify(result) + "\n");
    return;
  }
  if (result.skipped) {
    process.stdout.write(`TokenMove skipped (${result.reason}).\n`);
    return;
  }
  const ex = result.exercise;
  const label = options.lang === "en" ? `${ex.nameEn} (${ex.durationLabelEn})` : `${ex.nameZh} / ${ex.nameEn} (${ex.durationLabelZh})`;
  process.stdout.write(`TokenMove: ${label}\n${result.url}\n`);
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`TokenMove error: ${message}\n`);
    process.exitCode = 1;
  });
}
