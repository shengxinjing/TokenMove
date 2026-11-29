import { execFile } from "node:child_process";

export interface ActivityStatus {
  locked: boolean;
  idleMs: number | null;
  active: boolean;
  known?: boolean;
}

export interface ActivityDetector {
  check(maxIdleMs: number): Promise<ActivityStatus>;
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

  async check(maxIdleMs: number): Promise<ActivityStatus> {
    if (this.platform !== "darwin") {
      return { locked: false, idleMs: null, active: true, known: true };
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

    return {
      locked: parsedLocked,
      idleMs,
      active: parsedLocked === false && idleMs <= maxIdleMs,
      known: true,
    };
  }
}
