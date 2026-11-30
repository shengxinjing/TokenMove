import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  TOKENMOVE_NOTIFIER_APP_NAME,
  TOKENMOVE_NOTIFIER_SWIFT_SOURCE,
  buildMacOsNotifierInfoPlist,
} from "./macos-notifier-source.js";
import {
  PowerShellWindowsHelper,
  type WindowsDesktopHelper,
} from "./windows-helper.js";

const DEFAULT_DUE_TITLE = "TokenMove 能量已满 · 动 30 秒重置";

export function buildOsascriptFallbackBody(studioUrl: string): string {
  return `请打开 ${studioUrl} 开始 30 秒活动，或在页面中稍后提醒。`;
}

export interface DueNotificationPayload {
  title?: string;
  body?: string;
  studioUrl: string;
  snoozeUrl: string;
  breakId?: string | null;
  snoozeMinutes?: number;
}

export interface NotifyDueResult {
  delivered: boolean;
  channel:
    | "native"
    | "osascript"
    | "windows-balloon"
    | "dbus"
    | "notify-send"
    | "none";
}

export interface Notifier {
  notifyDue(payload: DueNotificationPayload): Promise<NotifyDueResult>;
  dispose?(): Promise<void> | void;
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<void>;

function defaultExecFile(
  file: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<void> {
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

export function escapeAppleScriptString(value: string): string {
  return value
    .replaceAll("\0", "")
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t");
}

export function buildOsascriptNotificationCommand(options: {
  title: string;
  body: string;
  subtitle?: string;
}): string {
  const escapedBody = escapeAppleScriptString(options.body);
  const escapedTitle = escapeAppleScriptString(options.title);
  const subtitleClause =
    options.subtitle && options.subtitle.trim().length > 0
      ? ` subtitle "${escapeAppleScriptString(options.subtitle)}"`
      : "";
  return `display notification "${escapedBody}" with title "${escapedTitle}"${subtitleClause}`;
}

export function getMacOsNotifierAppPath(homeDir: string): string {
  return path.join(
    homeDir,
    "notifier",
    `${TOKENMOVE_NOTIFIER_APP_NAME}.app`,
  );
}

export interface BuildMacOsNotifierResult {
  ok: boolean;
  appPath: string;
  error?: string;
}

export async function buildMacOsNotifierApp(
  homeDir: string,
  options: { execFileFn?: ExecFileFn; platform?: NodeJS.Platform } = {},
): Promise<BuildMacOsNotifierResult> {
  const platform = options.platform ?? process.platform;
  const appPath = getMacOsNotifierAppPath(homeDir);
  if (platform !== "darwin") {
    return {
      ok: false,
      appPath,
      error: "macOS notifier app can only be built on darwin",
    };
  }

  const execFn = options.execFileFn ?? defaultExecFile;
  const notifierDir = path.dirname(appPath);
  const contentsDir = path.join(appPath, "Contents");
  const macosDir = path.join(contentsDir, "MacOS");
  const resourcesDir = path.join(contentsDir, "Resources");
  const swiftPath = path.join(notifierDir, `${TOKENMOVE_NOTIFIER_APP_NAME}.swift`);
  const binaryPath = path.join(macosDir, TOKENMOVE_NOTIFIER_APP_NAME);
  const infoPlistPath = path.join(contentsDir, "Info.plist");

  try {
    await fs.mkdir(macosDir, { recursive: true, mode: 0o755 });
    await fs.mkdir(resourcesDir, { recursive: true, mode: 0o755 });
    await fs.writeFile(infoPlistPath, buildMacOsNotifierInfoPlist(), "utf8");
    await fs.writeFile(swiftPath, TOKENMOVE_NOTIFIER_SWIFT_SOURCE, "utf8");

    await execFn(
      "swiftc",
      [
        "-O",
        "-framework",
        "AppKit",
        "-framework",
        "UserNotifications",
        swiftPath,
        "-o",
        binaryPath,
      ],
      60_000,
    );

    await execFn("codesign", ["--force", "--sign", "-", appPath], 15_000);
    return { ok: true, appPath };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, appPath, error: message };
  }
}

export interface AuthorizeMacOsNotifierResult {
  ok: boolean;
  authorized: boolean;
  appPath: string;
  error?: string;
}

function parseHelperStatusJson(
  raw: string,
): { ok: boolean; authorized?: boolean; error?: string } | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.ok !== "boolean") {
      return null;
    }
    return {
      ok: obj.ok,
      ...(typeof obj.authorized === "boolean"
        ? { authorized: obj.authorized }
        : {}),
      ...(typeof obj.error === "string" ? { error: obj.error } : {}),
    };
  } catch {
    return null;
  }
}

export async function authorizeMacOsNotifierApp(
  homeDir: string,
  options: { execFileFn?: ExecFileFn; platform?: NodeJS.Platform } = {},
): Promise<AuthorizeMacOsNotifierResult> {
  const platform = options.platform ?? process.platform;
  const appPath = getMacOsNotifierAppPath(homeDir);
  if (platform !== "darwin") {
    return {
      ok: false,
      authorized: false,
      appPath,
      error: "macOS notifier app can only be authorized on darwin",
    };
  }

  const binaryPath = path.join(
    appPath,
    "Contents",
    "MacOS",
    TOKENMOVE_NOTIFIER_APP_NAME,
  );
  try {
    await fs.access(binaryPath);
  } catch {
    return {
      ok: false,
      authorized: false,
      appPath,
      error: "Notifier app is not built yet. Run tokenmove notifier build first.",
    };
  }

  const execFn = options.execFileFn ?? defaultExecFile;
  const statusDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokenmove-auth-"));
  const statusFile = path.join(statusDir, "status.json");

  try {
    await execFn(
      "open",
      [
        "-W",
        "-n",
        "-a",
        appPath,
        "--args",
        "--authorize",
        "--status-file",
        statusFile,
      ],
      30_000,
    );
    const rawStatus = await fs.readFile(statusFile, "utf8");
    const parsed = parseHelperStatusJson(rawStatus);
    if (!parsed || !parsed.ok) {
      return {
        ok: false,
        authorized: false,
        appPath,
        error: parsed?.error ?? "Authorization helper failed",
      };
    }
    return {
      ok: true,
      authorized: parsed.authorized === true,
      appPath,
      ...(parsed.error !== undefined ? { error: parsed.error } : {}),
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, authorized: false, appPath, error: message };
  } finally {
    await fs.rm(statusDir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface MacOsNotifierOptions {
  homeDir?: string;
  platform?: NodeJS.Platform;
  execFileFn?: ExecFileFn;
}

export class MacOsNotifier implements Notifier {
  private readonly homeDir: string | undefined;
  private readonly platform: NodeJS.Platform;
  private readonly execFileFn: ExecFileFn;

  constructor(options: MacOsNotifierOptions = {}) {
    this.homeDir = options.homeDir;
    this.platform = options.platform ?? process.platform;
    this.execFileFn = options.execFileFn ?? defaultExecFile;
  }

  async notifyDue(payload: DueNotificationPayload): Promise<NotifyDueResult> {
    if (this.platform !== "darwin") {
      return { delivered: false, channel: "none" };
    }

    const snoozeMinutes =
      typeof payload.snoozeMinutes === "number" &&
      Number.isInteger(payload.snoozeMinutes) &&
      payload.snoozeMinutes > 0
        ? payload.snoozeMinutes
        : undefined;

    const title = payload.title ?? DEFAULT_DUE_TITLE;
    const nativeBody =
      payload.body ??
      (snoozeMinutes !== undefined
        ? `点击「动一动」打开本地核验页，或点击「稍后 ${snoozeMinutes} 分钟」。`
        : "点击「动一动」打开本地核验页，或点击「稍后提醒」。");
    const fallbackBody =
      payload.body ?? buildOsascriptFallbackBody(payload.studioUrl);

    if (this.homeDir) {
      const appPath = getMacOsNotifierAppPath(this.homeDir);
      const binaryPath = path.join(
        appPath,
        "Contents",
        "MacOS",
        TOKENMOVE_NOTIFIER_APP_NAME,
      );
      let hasBinary = false;
      try {
        await fs.access(binaryPath);
        hasBinary = true;
      } catch {
        hasBinary = false;
      }

      if (hasBinary) {
        let statusDir: string | null = null;
        try {
          statusDir = await fs.mkdtemp(
            path.join(os.tmpdir(), "tokenmove-notify-"),
          );
          const statusFile = path.join(statusDir, "status.json");
          const openArgs = [
            "-W",
            "-n",
            "-g",
            "-a",
            appPath,
            "--args",
            "--notify",
            "--title",
            title,
            "--body",
            nativeBody,
            "--studio-url",
            payload.studioUrl,
            "--snooze-url",
            payload.snoozeUrl,
            "--home-dir",
            this.homeDir,
            "--status-file",
            statusFile,
          ];
          if (payload.breakId) {
            openArgs.push("--break-id", payload.breakId);
          }
          if (snoozeMinutes !== undefined) {
            openArgs.push("--snooze-minutes", String(snoozeMinutes));
          }

          await this.execFileFn("open", openArgs, 4_000);
          const rawStatus = await fs.readFile(statusFile, "utf8");
          const parsed = parseHelperStatusJson(rawStatus);
          if (parsed && parsed.ok === true) {
            return { delivered: true, channel: "native" };
          }
        } catch {
          // Fall back silently to osascript notification banner.
        } finally {
          if (statusDir !== null) {
            await fs
              .rm(statusDir, { recursive: true, force: true })
              .catch(() => {});
          }
        }
      }
    }

    const script = buildOsascriptNotificationCommand({
      title,
      body: fallbackBody,
    });
    try {
      await this.execFileFn("osascript", ["-e", script], 3_000);
      return { delivered: true, channel: "osascript" };
    } catch {
      // Never throw or block daemon on notification delivery errors.
      return { delivered: false, channel: "none" };
    }
  }
}

export interface WindowsNotifierOptions {
  platform?: NodeJS.Platform;
  helper?: WindowsDesktopHelper;
  ownsHelper?: boolean;
  timeoutMs?: number;
}

export class WindowsNotifier implements Notifier {
  private readonly platform: NodeJS.Platform;
  private readonly helper: WindowsDesktopHelper | null;
  private readonly ownsHelper: boolean;
  private readonly timeoutMs: number;

  constructor(options: WindowsNotifierOptions = {}) {
    const hasInjectedHelper = options.helper !== undefined;
    this.platform =
      options.platform ?? (hasInjectedHelper ? "win32" : process.platform);
    if (this.platform === "win32") {
      this.helper = options.helper ?? new PowerShellWindowsHelper();
      this.ownsHelper = options.ownsHelper ?? !hasInjectedHelper;
    } else {
      this.helper = null;
      this.ownsHelper = false;
    }
    this.timeoutMs = options.timeoutMs ?? 4_000;
  }

  async notifyDue(payload: DueNotificationPayload): Promise<NotifyDueResult> {
    if (this.platform !== "win32" || this.helper === null) {
      return { delivered: false, channel: "none" };
    }
    const title = payload.title ?? DEFAULT_DUE_TITLE;
    const body = payload.body ?? buildOsascriptFallbackBody(payload.studioUrl);
    try {
      const res = await this.helper.notify({
        title,
        body,
        studioUrl: payload.studioUrl,
        timeoutMs: this.timeoutMs,
      });
      if (res.delivered) {
        return { delivered: true, channel: "windows-balloon" };
      }
      return { delivered: false, channel: "none" };
    } catch {
      return { delivered: false, channel: "none" };
    }
  }

  async dispose(): Promise<void> {
    if (this.ownsHelper && this.helper !== null) {
      await this.helper.dispose();
    }
  }
}

export interface LinuxNotifierOptions {
  platform?: NodeJS.Platform;
  execFileFn?: ExecFileFn;
  timeoutMs?: number;
}

export class LinuxNotifier implements Notifier {
  private readonly platform: NodeJS.Platform;
  private readonly execFileFn: ExecFileFn;
  private readonly timeoutMs: number;

  constructor(options: LinuxNotifierOptions = {}) {
    const hasCustomExec = options.execFileFn !== undefined;
    this.platform =
      options.platform ?? (hasCustomExec ? "linux" : process.platform);
    this.execFileFn = options.execFileFn ?? defaultExecFile;
    this.timeoutMs = options.timeoutMs ?? 3_000;
  }

  async notifyDue(payload: DueNotificationPayload): Promise<NotifyDueResult> {
    if (this.platform !== "linux") {
      return { delivered: false, channel: "none" };
    }
    const title = payload.title ?? DEFAULT_DUE_TITLE;
    const body = payload.body ?? buildOsascriptFallbackBody(payload.studioUrl);

    try {
      await this.execFileFn(
        "gdbus",
        [
          "call",
          "--session",
          "--dest",
          "org.freedesktop.Notifications",
          "--object-path",
          "/org/freedesktop/Notifications",
          "--method",
          "org.freedesktop.Notifications.Notify",
          "TokenMove",
          "0",
          "",
          title,
          body,
          "[]",
          "{}",
          "5000",
        ],
        this.timeoutMs,
      );
      return { delivered: true, channel: "dbus" };
    } catch {
      // Fall back to notify-send when D-Bus call fails or gdbus is absent.
    }

    try {
      await this.execFileFn(
        "notify-send",
        ["-a", "TokenMove", "-u", "normal", title, body],
        this.timeoutMs,
      );
      return { delivered: true, channel: "notify-send" };
    } catch {
      return { delivered: false, channel: "none" };
    }
  }
}

export class NoopNotifier implements Notifier {
  async notifyDue(_payload: DueNotificationPayload): Promise<NotifyDueResult> {
    return { delivered: false, channel: "none" };
  }
}

export interface PlatformNotifierOptions {
  homeDir?: string;
  platform?: NodeJS.Platform;
  windowsHelper?: WindowsDesktopHelper;
  ownsWindowsHelper?: boolean;
  execFileFn?: ExecFileFn;
}

export function createPlatformNotifier(
  options: PlatformNotifierOptions = {},
): Notifier {
  const platform = options.platform ?? process.platform;
  if (platform === "darwin") {
    return new MacOsNotifier({
      platform,
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      ...(options.execFileFn ? { execFileFn: options.execFileFn } : {}),
    });
  }
  if (platform === "win32") {
    return new WindowsNotifier({
      platform,
      ...(options.windowsHelper ? { helper: options.windowsHelper } : {}),
      ...(options.ownsWindowsHelper !== undefined
        ? { ownsHelper: options.ownsWindowsHelper }
        : {}),
    });
  }
  if (platform === "linux") {
    return new LinuxNotifier({
      platform,
      ...(options.execFileFn ? { execFileFn: options.execFileFn } : {}),
    });
  }
  return new NoopNotifier();
}
