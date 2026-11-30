import { execFile } from "node:child_process";
import type {
  ActivityDetector,
  ActivityStatus,
  ExecFileTextFn,
} from "./activity.js";

function defaultLinuxExecFileText(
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

/**
 * Parse `loginctl list-sessions --no-legend` output and select the best
 * graphical/seat-bound session ID for the target UID.
 */
export function parseLoginctlSessions(
  output: string,
  uid?: number,
): string | null {
  const lines = output.split(/\r?\n/);
  let fallbackSession: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) {
      continue;
    }
    const sessionId = parts[0];
    const uidStr = parts[1];
    const seat = parts[3] ?? "-";
    if (!sessionId || !uidStr || !/^\d+$/.test(uidStr)) {
      continue;
    }
    const parsedUid = Number(uidStr);
    if (uid !== undefined && parsedUid !== uid) {
      continue;
    }
    if (seat !== "-" && seat.length > 0) {
      return sessionId;
    }
    if (fallbackSession === null) {
      fallbackSession = sessionId;
    }
  }

  return fallbackSession;
}

export interface LoginctlSessionProperties {
  lockedHint: boolean | null;
  state: string | null;
  type: string | null;
  active: boolean | null;
  idleHint: boolean | null;
}

function parseYesNo(value: string | undefined): boolean | null {
  if (value === undefined) {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "yes" || normalized === "true" || normalized === "1") {
    return true;
  }
  if (normalized === "no" || normalized === "false" || normalized === "0") {
    return false;
  }
  return null;
}

/**
 * Parse `loginctl show-session <id> -p ...` Key=Value output.
 */
export function parseLoginctlShowProperties(
  output: string,
): LoginctlSessionProperties {
  const props: LoginctlSessionProperties = {
    lockedHint: null,
    state: null,
    type: null,
    active: null,
    idleHint: null,
  };

  for (const rawLine of output.split(/\r?\n/)) {
    const eqIdx = rawLine.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = rawLine.slice(0, eqIdx).trim();
    const value = rawLine.slice(eqIdx + 1).trim();
    switch (key) {
      case "LockedHint":
        props.lockedHint = parseYesNo(value);
        break;
      case "State":
        props.state = value.length > 0 ? value.toLowerCase() : null;
        break;
      case "Type":
        props.type = value.length > 0 ? value.toLowerCase() : null;
        break;
      case "Active":
        props.active = parseYesNo(value);
        break;
      case "IdleHint":
        props.idleHint = parseYesNo(value);
        break;
      default:
        break;
    }
  }

  return props;
}

/**
 * Parse `gdbus call` uint64 response, e.g. `(uint64 12345,)`.
 */
export function parseGdbusUint64(output: string): number | null {
  const match = /\(\s*(?:uint64\s+)?(\d+)\s*,?\s*\)/.exec(output);
  if (!match || !match[1]) {
    return null;
  }
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Parse `gdbus call` boolean response, e.g. `(true,)` or `(false,)`.
 */
export function parseGdbusBool(output: string): boolean | null {
  const match = /\(\s*(true|false)\s*,?\s*\)/i.exec(output);
  if (!match || !match[1]) {
    return null;
  }
  return match[1].toLowerCase() === "true";
}

/**
 * Parse `org.gnome.Mutter.DisplayConfig` `PowerSaveMode` property output,
 * e.g. `(<int32 0>,)` or `(<0>,)`. `0` is awake; `> 0` is standby/off.
 */
export function parseGdbusPowerSaveMode(output: string): number | null {
  const match = /\(\s*<\s*(?:u?int32\s+)?(-?\d+)\s*>\s*,?\s*\)/i.exec(output);
  if (!match || !match[1]) {
    return null;
  }
  const value = Number(match[1]);
  return Number.isInteger(value) ? value : null;
}

/**
 * Parse `xprintidle` integer millisecond output.
 */
export function parseXprintidleMs(output: string): number | null {
  const match = /^\s*(\d+)\s*$/.exec(output);
  if (!match || !match[1]) {
    return null;
  }
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Parse `xset q` DPMS monitor status (`Monitor is On` -> true,
 * `Monitor is Off`/`Standby`/`Suspend` -> false, disabled/missing -> null).
 */
export function parseXsetDpmsAwake(output: string): boolean | null {
  if (/DPMS is Disabled/i.test(output)) {
    return null;
  }
  if (/Monitor is On/i.test(output)) {
    return true;
  }
  if (/Monitor is (?:Off|Standby|Suspend)/i.test(output)) {
    return false;
  }
  return null;
}

function parseXdgScreensaverLocked(output: string): boolean | null {
  const normalized = output.trim().toLowerCase();
  if (normalized === "locked") {
    return true;
  }
  if (normalized === "disabled") {
    return false;
  }
  return null;
}

export interface LinuxActivityDetectorOptions {
  platform?: NodeJS.Platform;
  execFileText?: ExecFileTextFn;
  env?: NodeJS.ProcessEnv;
  uid?: number;
  timeoutMs?: number;
}

export class LinuxActivityDetector implements ActivityDetector {
  private readonly platform: NodeJS.Platform;
  private readonly execFileText: ExecFileTextFn;
  private readonly env: NodeJS.ProcessEnv;
  private readonly uid: number | undefined;
  private readonly timeoutMs: number;

  constructor(options: LinuxActivityDetectorOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.execFileText = options.execFileText ?? defaultLinuxExecFileText;
    this.env = options.env ?? process.env;
    this.uid = options.uid ?? process.getuid?.();
    this.timeoutMs = options.timeoutMs ?? 1_000;
  }

  private async resolveSession(): Promise<{
    sessionId: string | null;
    props: LoginctlSessionProperties | null;
  }> {
    let sessionId = this.env.XDG_SESSION_ID?.trim() || null;
    if (sessionId === null) {
      try {
        const listOut = await this.execFileText(
          "loginctl",
          ["list-sessions", "--no-legend"],
          this.timeoutMs,
        );
        sessionId = parseLoginctlSessions(listOut, this.uid);
      } catch {
        sessionId = null;
      }
    }

    if (sessionId === null) {
      return { sessionId: null, props: null };
    }

    try {
      const showOut = await this.execFileText(
        "loginctl",
        [
          "show-session",
          sessionId,
          "-p",
          "LockedHint",
          "-p",
          "Type",
          "-p",
          "State",
          "-p",
          "Active",
          "-p",
          "IdleHint",
        ],
        this.timeoutMs,
      );
      return { sessionId, props: parseLoginctlShowProperties(showOut) };
    } catch {
      return { sessionId, props: null };
    }
  }

  async check(maxIdleMs: number): Promise<ActivityStatus> {
    if (this.platform !== "linux") {
      return {
        locked: false,
        idleMs: null,
        active: false,
        known: false,
        presenceMode: "manual-fallback",
        reason: "unsupported-platform",
      };
    }

    const { sessionId, props } = await this.resolveSession();
    const desktopRaw = (
      this.env.XDG_CURRENT_DESKTOP ??
      this.env.XDG_SESSION_DESKTOP ??
      ""
    ).toUpperCase();
    const isGnomeHint =
      desktopRaw.includes("GNOME") ||
      desktopRaw.includes("UBUNTU") ||
      desktopRaw.includes("UNITY");
    const isWayland =
      props?.type === "wayland" || Boolean(this.env.WAYLAND_DISPLAY);
    const isX11 =
      props?.type === "x11" ||
      Boolean(this.env.DISPLAY && !this.env.WAYLAND_DISPLAY);

    if (
      props?.type === "tty" &&
      !this.env.DISPLAY &&
      !this.env.WAYLAND_DISPLAY &&
      !isGnomeHint
    ) {
      return {
        locked: false,
        idleMs: null,
        active: false,
        known: false,
        presenceMode: "manual-fallback",
        reason: "unsupported-linux-session",
        sessionId,
      };
    }

    // 1. GNOME / Mutter path (Wayland or X11).
    if (isGnomeHint || isWayland) {
      let gnomeIdleMs: number | null = null;
      try {
        const idleOut = await this.execFileText(
          "gdbus",
          [
            "call",
            "--session",
            "--dest",
            "org.gnome.Mutter.IdleMonitor",
            "--object-path",
            "/org/gnome/Mutter/IdleMonitor/Core",
            "--method",
            "org.gnome.Mutter.IdleMonitor.GetIdletime",
          ],
          this.timeoutMs,
        );
        gnomeIdleMs = parseGdbusUint64(idleOut);
      } catch {
        gnomeIdleMs = null;
      }

      if (gnomeIdleMs !== null) {
        let screenSaverLocked: boolean | null = null;
        try {
          const ssOut = await this.execFileText(
            "gdbus",
            [
              "call",
              "--session",
              "--dest",
              "org.gnome.ScreenSaver",
              "--object-path",
              "/org/gnome/ScreenSaver",
              "--method",
              "org.gnome.ScreenSaver.GetActive",
            ],
            this.timeoutMs,
          );
          screenSaverLocked = parseGdbusBool(ssOut);
        } catch {
          screenSaverLocked = null;
        }

        const hasLockSignal =
          screenSaverLocked !== null ||
          typeof props?.lockedHint === "boolean" ||
          typeof props?.active === "boolean";

        if (!hasLockSignal) {
          return {
            locked: false,
            idleMs: gnomeIdleMs,
            active: false,
            known: false,
            presenceMode: "manual-fallback",
            reason: "linux-lock-probe-unavailable",
            sessionId,
          };
        }

        const locked =
          screenSaverLocked === true ||
          props?.lockedHint === true ||
          props?.active === false;

        let displayAwake: boolean | undefined;
        try {
          const dispOut = await this.execFileText(
            "gdbus",
            [
              "call",
              "--session",
              "--dest",
              "org.gnome.Mutter.DisplayConfig",
              "--object-path",
              "/org/freedesktop/DBus",
              "--method",
              "org.freedesktop.DBus.Properties.Get",
              "org.gnome.Mutter.DisplayConfig",
              "PowerSaveMode",
            ],
            this.timeoutMs,
          );
          const powerMode = parseGdbusPowerSaveMode(dispOut);
          if (powerMode !== null) {
            displayAwake = powerMode === 0;
          }
        } catch {
          displayAwake = undefined;
        }

        const active =
          !locked && displayAwake !== false && gnomeIdleMs <= maxIdleMs;
        return {
          locked,
          idleMs: gnomeIdleMs,
          active,
          known: true,
          ...(displayAwake !== undefined ? { displayAwake } : {}),
          presenceMode: "native",
          ...(sessionId !== null ? { sessionId } : {}),
        };
      }
    }

    // 2. X11 fallback path (xprintidle + ScreenSaver/loginctl + xset DPMS).
    if (isX11 || Boolean(this.env.DISPLAY)) {
      let xIdleMs: number | null = null;
      try {
        const xIdleOut = await this.execFileText(
          "xprintidle",
          [],
          this.timeoutMs,
        );
        xIdleMs = parseXprintidleMs(xIdleOut);
      } catch {
        xIdleMs = null;
      }

      if (xIdleMs !== null) {
        let fdLocked: boolean | null = null;
        try {
          const fdOut = await this.execFileText(
            "gdbus",
            [
              "call",
              "--session",
              "--dest",
              "org.freedesktop.ScreenSaver",
              "--object-path",
              "/org/freedesktop/ScreenSaver",
              "--method",
              "org.freedesktop.ScreenSaver.GetActive",
            ],
            this.timeoutMs,
          );
          fdLocked = parseGdbusBool(fdOut);
        } catch {
          fdLocked = null;
        }

        let xdgLocked: boolean | null = null;
        if (fdLocked === null && typeof props?.lockedHint !== "boolean") {
          try {
            const xdgOut = await this.execFileText(
              "xdg-screensaver",
              ["status"],
              this.timeoutMs,
            );
            xdgLocked = parseXdgScreensaverLocked(xdgOut);
          } catch {
            xdgLocked = null;
          }
        }

        const hasLockSignal =
          fdLocked !== null ||
          typeof props?.lockedHint === "boolean" ||
          typeof props?.active === "boolean" ||
          xdgLocked !== null;

        if (!hasLockSignal) {
          return {
            locked: false,
            idleMs: xIdleMs,
            active: false,
            known: false,
            presenceMode: "manual-fallback",
            reason: "linux-lock-probe-unavailable",
            sessionId,
          };
        }

        const locked =
          fdLocked === true ||
          props?.lockedHint === true ||
          props?.active === false ||
          xdgLocked === true;

        let displayAwake: boolean | undefined;
        try {
          const xsetOut = await this.execFileText(
            "xset",
            ["q"],
            this.timeoutMs,
          );
          const parsedDpms = parseXsetDpmsAwake(xsetOut);
          if (parsedDpms !== null) {
            displayAwake = parsedDpms;
          }
        } catch {
          displayAwake = undefined;
        }

        const active =
          !locked && displayAwake !== false && xIdleMs <= maxIdleMs;
        return {
          locked,
          idleMs: xIdleMs,
          active,
          known: true,
          ...(displayAwake !== undefined ? { displayAwake } : {}),
          presenceMode: "native",
          ...(sessionId !== null ? { sessionId } : {}),
        };
      }
    }

    // 3. Headless or unsupported Wayland compositors (fail closed).
    return {
      locked: false,
      idleMs: null,
      active: false,
      known: false,
      presenceMode: "manual-fallback",
      reason: "unsupported-linux-session",
      sessionId,
    };
  }
}
