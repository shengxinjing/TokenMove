import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chmodBestEffortOnWindows, renameWithRetry } from "./fs-atomic.js";

export type HookClient = "claude" | "codex";

export const TOKENMOVE_HOOK_MARKER = "tokenmove:managed-hook:v1";

export interface HookCommandItem {
  type: "command";
  command: string;
  async: true;
  timeout: 5;
}

export interface HookMatcherGroup {
  matcher?: string;
  hooks: HookCommandItem[];
  [key: string]: unknown;
}

export interface SendTaskStartSignalOptions {
  port: number;
  homeDir: string;
  source: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Send a silent, bounded-timeout task-start signal to the local daemon.
 * Never throws, never reads prompt text, and emits zero stdout/stderr.
 */
export async function sendTaskStartSignal(
  options: SendTaskStartSignalOptions,
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const rawTimeout = options.timeoutMs ?? 400;
  const timeoutMs = Math.max(10, Math.min(500, Math.round(rawTimeout)));

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;
  const timeoutPromise = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve();
    }, timeoutMs);
    timer.unref?.();
  });

  const workPromise = (async () => {
    let token: string | null = null;
    try {
      const raw = await fs.readFile(
        path.join(options.homeDir, "auth.token"),
        "utf8",
      );
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        token = trimmed;
      }
    } catch {
      token = null;
    }

    if (controller.signal.aborted) {
      return;
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token !== null) {
      headers["X-TokenMove-Token"] = token;
    }

    const response = await fetchImpl(
      `http://127.0.0.1:${options.port}/api/signals/task-start`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ source: options.source }),
        redirect: "error",
        signal: controller.signal,
      },
    );
    try {
      await response?.body?.cancel();
    } catch {
      // Best-effort cancel of unread response body.
    }
  })()
    .catch(() => {
      // Fail open and stay completely silent if daemon is down or slow.
    })
    .finally(() => {
      settled = true;
    });

  try {
    await Promise.race([workPromise, timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
    if (!settled) {
      controller.abort();
    }
  }
}

const DEFAULT_DAEMON_PORT = 4193;

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

const UNSAFE_WIN32_CMD_ARG_RE = /["\0\r\n%!]/;

function cmdQuote(value: string, label: string): string {
  if (value.length === 0) {
    throw new Error(`Invalid empty ${label} for Windows hook command`);
  }
  if (UNSAFE_WIN32_CMD_ARG_RE.test(value)) {
    throw new Error(`Unsafe characters in ${label} for Windows hook command`);
  }
  return `"${value}"`;
}

export function buildHookCommand(
  nodePath: string,
  cliPath: string,
  source: string,
  port?: number,
  platform: NodeJS.Platform = process.platform,
): string {
  let portClause = "";
  if (port !== undefined) {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error(`Invalid port: ${port}`);
    }
    if (port !== DEFAULT_DAEMON_PORT) {
      portClause = ` --port ${port}`;
    }
  }
  if (platform === "win32") {
    const qNode = cmdQuote(nodePath, "nodePath");
    const qCli = cmdQuote(cliPath, "cliPath");
    const qSource = cmdQuote(source, "source");
    return `((${qNode} ${qCli} hook signal --source ${qSource}${portClause}) <NUL >NUL 2>&1 || ver >NUL) & rem ${TOKENMOVE_HOOK_MARKER}`;
  }
  const argsPart = `${shellQuote(nodePath)} ${shellQuote(cliPath)} hook signal --source ${shellQuote(source)}${portClause}`;
  if (platform === "darwin") {
    return `{ /usr/bin/perl -e 'alarm 1; exec @ARGV' ${argsPart}; } </dev/null >/dev/null 2>&1 || true # ${TOKENMOVE_HOOK_MARKER}`;
  }
  return `{ if [ -x /usr/bin/perl ]; then /usr/bin/perl -e 'alarm 1; exec @ARGV' ${argsPart}; elif command -v timeout >/dev/null 2>&1; then timeout 1 ${argsPart}; else ${argsPart}; fi; } </dev/null >/dev/null 2>&1 || true # ${TOKENMOVE_HOOK_MARKER}`;
}

const DARWIN_OWNED_HOOK_RE =
  /^\{\s*(?:\/usr\/bin\/perl -e 'alarm 1; exec @ARGV'\s+)?'(?:[^']|'\\'')+'\s+'(?:[^']|'\\'')+'\s+hook signal --source '(?:[^']|'\\'')+'(?:\s+--port \d+)?;\s*\}\s*<\/dev\/null >\/dev\/null 2>&1 \|\| true # tokenmove:managed-hook:v1$/;

const LINUX_OWNED_HOOK_RE =
  /^\{\s*if \[ -x \/usr\/bin\/perl \]; then \/usr\/bin\/perl -e 'alarm 1; exec @ARGV' '(?:[^']|'\\'')+'\s+'(?:[^']|'\\'')+'\s+hook signal --source '(?:[^']|'\\'')+'(?:\s+--port \d+)?; elif command -v timeout >\/dev\/null 2>&1; then timeout 1 '(?:[^']|'\\'')+'\s+'(?:[^']|'\\'')+'\s+hook signal --source '(?:[^']|'\\'')+'(?:\s+--port \d+)?; else '(?:[^']|'\\'')+'\s+'(?:[^']|'\\'')+'\s+hook signal --source '(?:[^']|'\\'')+'(?:\s+--port \d+)?; fi;\s*\}\s*<\/dev\/null >\/dev\/null 2>&1 \|\| true # tokenmove:managed-hook:v1$/;

const WIN32_OWNED_HOOK_RE =
  /^\(\("[^"\0\r\n%!]+"\s+"[^"\0\r\n%!]+"\s+hook signal --source "[^"\0\r\n%!]+"(?:\s+--port \d+)?\)\s+<NUL >NUL 2>&1 \|\| ver >NUL\)\s+&\s+rem tokenmove:managed-hook:v1$/;

function isOwnedHookCommand(command: string): boolean {
  return (
    DARWIN_OWNED_HOOK_RE.test(command) ||
    LINUX_OWNED_HOOK_RE.test(command) ||
    WIN32_OWNED_HOOK_RE.test(command)
  );
}

export function buildHookEntry(
  _client: HookClient,
  command: string,
): HookMatcherGroup {
  return {
    hooks: [
      {
        type: "command",
        command,
        async: true,
        timeout: 5,
      },
    ],
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTokenMoveHookItem(item: unknown): boolean {
  if (!isPlainObject(item)) {
    return false;
  }
  if (item.type !== "command" || typeof item.command !== "string") {
    return false;
  }
  return isOwnedHookCommand(item.command);
}

function stripTokenMoveFromSubmitList(list: unknown): unknown[] {
  if (!Array.isArray(list)) {
    return [];
  }
  const result: unknown[] = [];
  for (const group of list) {
    if (!isPlainObject(group) || !Array.isArray(group.hooks)) {
      result.push(group);
      continue;
    }

    const hadTokenMove = group.hooks.some((item) => isTokenMoveHookItem(item));
    if (!hadTokenMove) {
      result.push(group);
      continue;
    }

    const remainingHooks = group.hooks.filter(
      (item) => !isTokenMoveHookItem(item),
    );
    if (remainingHooks.length > 0) {
      result.push({
        ...group,
        hooks: remainingHooks,
      });
    }
  }
  return result;
}

export function mergeHookConfig(
  existingJson: unknown,
  entry: HookMatcherGroup,
): Record<string, unknown> {
  const root: Record<string, unknown> = isPlainObject(existingJson)
    ? { ...existingJson }
    : {};

  const existingHooks = isPlainObject(root.hooks) ? { ...root.hooks } : {};
  const cleanedSubmit = stripTokenMoveFromSubmitList(
    existingHooks.UserPromptSubmit,
  );
  cleanedSubmit.push(entry);

  existingHooks.UserPromptSubmit = cleanedSubmit;
  root.hooks = existingHooks;
  return root;
}

export function removeHookConfig(
  existingJson: unknown,
): Record<string, unknown> {
  if (!isPlainObject(existingJson)) {
    return {};
  }
  const root: Record<string, unknown> = { ...existingJson };
  if (!isPlainObject(root.hooks)) {
    return root;
  }

  const nextHooks: Record<string, unknown> = { ...root.hooks };
  if (!Array.isArray(nextHooks.UserPromptSubmit)) {
    return root;
  }

  const remaining = stripTokenMoveFromSubmitList(nextHooks.UserPromptSubmit);
  if (remaining.length > 0) {
    nextHooks.UserPromptSubmit = remaining;
  } else {
    delete nextHooks.UserPromptSubmit;
  }

  if (Object.keys(nextHooks).length > 0) {
    root.hooks = nextHooks;
  } else {
    delete root.hooks;
  }

  return root;
}

export function resolveClientHookPath(
  client: HookClient,
  homeDir: string = os.homedir(),
): string {
  if (client === "claude") {
    return path.join(homeDir, ".claude", "settings.json");
  }
  return path.join(homeDir, ".codex", "hooks.json");
}

const MAX_SYMLINK_DEPTH = 40;

async function resolveFullSymlinkTarget(
  targetPath: string,
): Promise<{ resolvedPath: string; exists: boolean; mode: number }> {
  const abs = path.resolve(targetPath);
  let root = path.parse(abs).root;
  const queue = abs
    .slice(root.length)
    .split(path.sep)
    .filter((s) => s.length > 0);
  let resolved: string[] = [];
  let symlinkCount = 0;
  let lastStat: Awaited<ReturnType<typeof fs.lstat>> | null = null;

  while (queue.length > 0) {
    const comp = queue.shift()!;
    if (comp === "" || comp === ".") {
      continue;
    }
    if (comp === "..") {
      resolved.pop();
      lastStat = null;
      continue;
    }

    const candidate = path.join(root, ...resolved, comp);
    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(candidate);
    } catch (error: unknown) {
      const err = error as NodeJS.ErrnoException;
      if (err?.code === "ENOENT") {
        if (queue.includes("..")) {
          throw new Error(
            `Cannot resolve path through non-existent directory "${candidate}": ${targetPath}`,
          );
        }
        const forward = queue.filter((rem) => rem !== "" && rem !== ".");
        return {
          resolvedPath: path.join(root, ...resolved, comp, ...forward),
          exists: false,
          mode: 0o600,
        };
      }
      throw error;
    }

    if (stat.isSymbolicLink()) {
      symlinkCount += 1;
      if (symlinkCount > MAX_SYMLINK_DEPTH) {
        throw new Error(`Too many levels of symbolic links: ${targetPath}`);
      }
      const linkDest = await fs.readlink(candidate);
      if (path.isAbsolute(linkDest)) {
        const destRoot = path.parse(linkDest).root;
        root = destRoot;
        resolved = [];
        queue.unshift(
          ...linkDest
            .slice(destRoot.length)
            .split(path.sep)
            .filter((s) => s.length > 0),
        );
      } else {
        queue.unshift(
          ...linkDest.split(path.sep).filter((s) => s.length > 0),
        );
      }
      lastStat = null;
      continue;
    }

    resolved.push(comp);
    lastStat = stat;
  }

  return {
    resolvedPath: path.join(root, ...resolved),
    exists: true,
    mode: lastStat ? lastStat.mode & 0o777 : 0o600,
  };
}

async function readExistingJsonConfig(resolvedPath: string): Promise<unknown> {
  try {
    const raw = await fs.readFile(resolvedPath, "utf8");
    if (raw.trim().length === 0) {
      return {};
    }
    return JSON.parse(raw) as unknown;
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === "ENOENT") {
      return {};
    }
    throw error;
  }
}

async function writeJsonConfigAtomic(
  writeTarget: string,
  data: Record<string, unknown>,
  fileMode: number,
): Promise<void> {
  const dir = path.dirname(writeTarget);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(writeTarget)}.tmp.${process.pid}.${crypto.randomUUID()}`,
  );
  const content = `${JSON.stringify(data, null, 2)}\n`;
  try {
    await fs.writeFile(tmpPath, content, { encoding: "utf8", mode: fileMode });
    await chmodBestEffortOnWindows(tmpPath, fileMode);
    await renameWithRetry(tmpPath, writeTarget);
  } catch (error) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Best-effort cleanup.
    }
    throw error;
  }
}

export interface InstallClientHookOptions {
  targetPath?: string;
  homeDir?: string;
  nodePath?: string;
  cliPath: string;
  source?: string;
  port?: number;
  platform?: NodeJS.Platform;
}

export async function installClientHook(
  client: HookClient,
  options: InstallClientHookOptions,
): Promise<{ targetPath: string; command: string }> {
  const targetPath =
    options.targetPath ?? resolveClientHookPath(client, options.homeDir);
  const nodePath = options.nodePath ?? process.execPath;
  const source = options.source ?? client;
  const command = buildHookCommand(
    nodePath,
    options.cliPath,
    source,
    options.port,
    options.platform,
  );
  const entry = buildHookEntry(client, command);

  const resolved = await resolveFullSymlinkTarget(targetPath);
  const existing = resolved.exists
    ? await readExistingJsonConfig(resolved.resolvedPath)
    : {};
  const merged = mergeHookConfig(existing, entry);
  await writeJsonConfigAtomic(resolved.resolvedPath, merged, resolved.mode);

  return { targetPath, command };
}

export interface UninstallClientHookOptions {
  targetPath?: string;
  homeDir?: string;
}

export async function uninstallClientHook(
  client: HookClient,
  options: UninstallClientHookOptions = {},
): Promise<{ targetPath: string; changed: boolean }> {
  const targetPath =
    options.targetPath ?? resolveClientHookPath(client, options.homeDir);
  const resolved = await resolveFullSymlinkTarget(targetPath);
  if (!resolved.exists) {
    return { targetPath, changed: false };
  }

  let raw: string;
  try {
    raw = await fs.readFile(resolved.resolvedPath, "utf8");
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === "ENOENT") {
      return { targetPath, changed: false };
    }
    throw error;
  }

  const existing: unknown = raw.trim().length > 0 ? JSON.parse(raw) : {};
  const cleaned = removeHookConfig(existing);
  const changed = JSON.stringify(existing) !== JSON.stringify(cleaned);
  if (changed) {
    await writeJsonConfigAtomic(resolved.resolvedPath, cleaned, resolved.mode);
  }
  return { targetPath, changed };
}
