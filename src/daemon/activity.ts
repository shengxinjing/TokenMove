import { execFile } from "node:child_process";
import { LinuxActivityDetector } from "./linux-activity.js";
import {
  PowerShellWindowsHelper,
  type WindowsDesktopHelper,
} from "./windows-helper.js";

export interface ActivityStatus {
  locked: boolean;
  idleMs: number | null;
  active: boolean;
  known?: boolean;
  displayAwake?: boolean;
  presenceMode?: "native" | "manual-fallback";
  reason?: string;
  sessionId?: string | null;
}

export interface ActivityDetector {
  check(maxIdleMs: number): Promise<ActivityStatus>;
  dispose?(): Promise<void> | void;
}

export type ExecFileTextFn = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<string>;

function defaultExecFileText(
  file: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<string> {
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

export function parseConsoleLocked(ioregPlistOutput: string): boolean | null {
  const match = /<key>\s*IOConsoleLocked\s*<\/key>\s*<(true|false)\s*\/>/i.exec(
    ioregPlistOutput,
  );
  if (!match || !match[1]) {
    return null;
  }
  return match[1].toLowerCase() === "true";
}

export function parseHidIdleMs(ioregHidOutput: string): number | null {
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

/**
 * Parse macOS display power state from `ioreg` output for both Apple Silicon
 * (`IOMobileFramebuffer` `CurrentPowerState`) and Intel (`IODisplayWrangler`
 * `DevicePowerState`).
 */
export function parseMacOsDisplayAwake(ioregOutput: string): boolean | null {
  const deviceStates: number[] = [];
  const deviceRe = /"?DevicePowerState"?\s*=\s*(\d+)/g;
  let deviceMatch: RegExpExecArray | null;
  while ((deviceMatch = deviceRe.exec(ioregOutput)) !== null) {
    const val = Number(deviceMatch[1]);
    if (Number.isInteger(val)) {
      deviceStates.push(val);
    }
  }
  if (deviceStates.length > 0) {
    return deviceStates.some((state) => state >= 4);
  }

  const currentStates: number[] = [];
  const currentRe = /"?CurrentPowerState"?\s*=\s*(\d+)/g;
  let currentMatch: RegExpExecArray | null;
  while ((currentMatch = currentRe.exec(ioregOutput)) !== null) {
    const val = Number(currentMatch[1]);
    if (Number.isInteger(val)) {
      currentStates.push(val);
    }
  }
  if (currentStates.length > 0) {
    return currentStates.some((state) => state > 0);
  }

  return null;
}

export interface MacOsActivityDetectorOptions {
  platform?: NodeJS.Platform;
  execFileText?: ExecFileTextFn;
  timeoutMs?: number;
}

export class MacOsActivityDetector implements ActivityDetector {
  private readonly platform: NodeJS.Platform;
  private readonly execFileText: ExecFileTextFn;
  private readonly timeoutMs: number;

  constructor(options: MacOsActivityDetectorOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.execFileText = options.execFileText ?? defaultExecFileText;
    this.timeoutMs = options.timeoutMs ?? 1_000;
  }

  private async probeDisplayAwake(): Promise<boolean | null> {
    try {
      const fbOutput = await this.execFileText(
        "ioreg",
        ["-r", "-d1", "-c", "IOMobileFramebuffer"],
        this.timeoutMs,
      );
      const parsedFb = parseMacOsDisplayAwake(fbOutput);
      if (parsedFb !== null) {
        return parsedFb;
      }
    } catch {
      // Fall back to Intel IODisplayWrangler probe.
    }

    try {
      const wranglerOutput = await this.execFileText(
        "ioreg",
        ["-n", "IODisplayWrangler", "-r", "-d1"],
        this.timeoutMs,
      );
      return parseMacOsDisplayAwake(wranglerOutput);
    } catch {
      return null;
    }
  }

  async check(maxIdleMs: number): Promise<ActivityStatus> {
    if (this.platform !== "darwin") {
      return {
        locked: false,
        idleMs: null,
        active: false,
        known: false,
        presenceMode: "manual-fallback",
        reason: "unsupported-platform",
      };
    }

    const [rootResult, hidResult] = await Promise.allSettled([
      this.execFileText("ioreg", ["-n", "Root", "-d1", "-a"], this.timeoutMs),
      this.execFileText("ioreg", ["-c", "IOHIDSystem"], this.timeoutMs),
    ]);

    const parsedLocked =
      rootResult.status === "fulfilled"
        ? parseConsoleLocked(rootResult.value)
        : null;

    const idleMs =
      hidResult.status === "fulfilled"
        ? parseHidIdleMs(hidResult.value)
        : null;

    if (
      rootResult.status !== "fulfilled" ||
      parsedLocked === null ||
      hidResult.status !== "fulfilled" ||
      idleMs === null
    ) {
      return {
        locked: parsedLocked === true,
        idleMs,
        active: false,
        known: false,
      };
    }

    if (parsedLocked === false) {
      const displayAwake = await this.probeDisplayAwake();
      if (displayAwake !== null) {
        return {
          locked: false,
          idleMs,
          active: displayAwake && idleMs <= maxIdleMs,
          known: true,
          displayAwake,
        };
      }
    }

    return {
      locked: parsedLocked,
      idleMs,
      active: parsedLocked === false && idleMs <= maxIdleMs,
      known: true,
    };
  }
}

export interface WindowsActivityDetectorOptions {
  platform?: NodeJS.Platform;
  helper?: WindowsDesktopHelper;
  ownsHelper?: boolean;
  timeoutMs?: number;
}

export class WindowsActivityDetector implements ActivityDetector {
  private readonly platform: NodeJS.Platform;
  private readonly helper: WindowsDesktopHelper | null;
  private readonly ownsHelper: boolean;
  private readonly timeoutMs: number;

  constructor(options: WindowsActivityDetectorOptions = {}) {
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
    this.timeoutMs = options.timeoutMs ?? 2_000;
  }

  async check(maxIdleMs: number): Promise<ActivityStatus> {
    if (this.platform !== "win32" || this.helper === null) {
      return {
        locked: false,
        idleMs: null,
        active: false,
        known: false,
        presenceMode: "manual-fallback",
        reason: "unsupported-platform",
      };
    }

    let sample;
    try {
      sample = await this.helper.sample(this.timeoutMs);
    } catch {
      return {
        locked: false,
        idleMs: null,
        active: false,
        known: false,
        presenceMode: "manual-fallback",
        reason: "windows-helper-unavailable",
      };
    }

    if (!sample.ok) {
      return {
        locked: sample.locked,
        idleMs: sample.idleMs,
        active: false,
        known: false,
        presenceMode: "manual-fallback",
        reason: sample.reason ?? "windows-helper-unavailable",
      };
    }

    const locked = sample.locked || !sample.connected;
    const active =
      !locked &&
      sample.displayAwake !== false &&
      sample.idleMs !== null &&
      sample.idleMs <= maxIdleMs;

    return {
      locked,
      idleMs: sample.idleMs,
      active,
      known: true,
      ...(sample.displayAwake !== null
        ? { displayAwake: sample.displayAwake }
        : {}),
      presenceMode: "native",
    };
  }

  async dispose(): Promise<void> {
    if (this.ownsHelper && this.helper !== null) {
      await this.helper.dispose();
    }
  }
}

export class ManualFallbackActivityDetector implements ActivityDetector {
  private readonly reason: string;

  constructor(reason = "unsupported-platform") {
    this.reason = reason;
  }

  async check(_maxIdleMs: number): Promise<ActivityStatus> {
    return {
      locked: false,
      idleMs: null,
      active: false,
      known: false,
      presenceMode: "manual-fallback",
      reason: this.reason,
    };
  }
}

export interface PlatformActivityDetectorOptions {
  platform?: NodeJS.Platform;
  windowsHelper?: WindowsDesktopHelper;
  ownsWindowsHelper?: boolean;
  execFileText?: ExecFileTextFn;
  timeoutMs?: number;
}

export function createPlatformActivityDetector(
  options: PlatformActivityDetectorOptions = {},
): ActivityDetector {
  const platform = options.platform ?? process.platform;
  if (platform === "darwin") {
    return new MacOsActivityDetector({
      platform,
      ...(options.execFileText ? { execFileText: options.execFileText } : {}),
      ...(options.timeoutMs !== undefined
        ? { timeoutMs: options.timeoutMs }
        : {}),
    });
  }
  if (platform === "win32") {
    return new WindowsActivityDetector({
      platform,
      ...(options.windowsHelper ? { helper: options.windowsHelper } : {}),
      ...(options.ownsWindowsHelper !== undefined
        ? { ownsHelper: options.ownsWindowsHelper }
        : {}),
      ...(options.timeoutMs !== undefined
        ? { timeoutMs: options.timeoutMs }
        : {}),
    });
  }
  if (platform === "linux") {
    return new LinuxActivityDetector({
      platform,
      ...(options.execFileText ? { execFileText: options.execFileText } : {}),
      ...(options.timeoutMs !== undefined
        ? { timeoutMs: options.timeoutMs }
        : {}),
    });
  }
  return new ManualFallbackActivityDetector(`unsupported-platform:${platform}`);
}
