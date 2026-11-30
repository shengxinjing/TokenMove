import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { buildBrowserOpenCommand } from "../src/cli.js";
import {
  LinuxNotifier,
  MacOsNotifier,
  NoopNotifier,
  WindowsNotifier,
  createPlatformNotifier,
} from "../src/daemon/notifier.js";
import {
  MacOsActivityDetector,
  ManualFallbackActivityDetector,
  WindowsActivityDetector,
  createPlatformActivityDetector,
  parseMacOsDisplayAwake,
} from "../src/daemon/activity.js";
import { DEFAULT_CONFIG, DEFAULT_NATURAL_BREAK_RESET_MS } from "../src/daemon/config.js";
import { startTokenMoveDaemon } from "../src/daemon/daemon.js";
import { TokenMoveEngine, createInitialState } from "../src/daemon/engine.js";
import { chmodBestEffortOnWindows, renameWithRetry } from "../src/daemon/fs-atomic.js";
import {
  TOKENMOVE_HOOK_MARKER,
  buildHookCommand,
  buildHookEntry,
  installClientHook,
  mergeHookConfig,
  removeHookConfig,
  uninstallClientHook,
} from "../src/daemon/hooks.js";
import {
  LinuxActivityDetector,
  parseGdbusBool,
  parseGdbusPowerSaveMode,
  parseGdbusUint64,
  parseLoginctlSessions,
  parseLoginctlShowProperties,
  parseXprintidleMs,
  parseXsetDpmsAwake,
} from "../src/daemon/linux-activity.js";
import { MagpieClient } from "../src/daemon/magpie.js";
import {
  PowerShellWindowsHelper,
  buildWindowsHelperScript,
  computeWin32IdleMs,
  isAllowedLoopbackStudioUrl,
  type WindowsDesktopHelper,
  type WindowsHelperProcess,
  type WindowsPresenceSample,
} from "../src/daemon/windows-helper.js";

class MockHelperProcess extends EventEmitter implements WindowsHelperProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  killCalls = 0;

  kill(_signal?: NodeJS.Signals | number): boolean {
    this.killCalls += 1;
    this.killed = true;
    this.exitCode = 0;
    this.emit("exit", 0);
    this.emit("close", 0);
    return true;
  }
}

test("macOS display power parser and MacOsActivityDetector display-off & non-darwin fail-closed behavior", async () => {
  assert.equal(
    parseMacOsDisplayAwake(
      '  "IOPowerManagement" = {"CapabilityFlags"=32768,"MaxPowerState"=1,"CurrentPowerState"=1}\n',
    ),
    true,
  );
  assert.equal(
    parseMacOsDisplayAwake(
      '  "IOPowerManagement" = {"CapabilityFlags"=32768,"MaxPowerState"=1,"CurrentPowerState"=0}\n',
    ),
    false,
  );
  // Multi-display Apple Silicon: if any framebuffer is awake, display is awake.
  assert.equal(
    parseMacOsDisplayAwake(
      [
        '"IOPowerManagement" = {"CurrentPowerState"=0}',
        '"IOPowerManagement" = {"CurrentPowerState"=1}',
      ].join("\n"),
    ),
    true,
  );
  // Intel IODisplayWrangler: >= 4 awake, < 4 asleep/off.
  assert.equal(
    parseMacOsDisplayAwake(
      '"IOPowerManagement" = {"CurrentPowerState"=4,"DevicePowerState"=4,"MaxPowerState"=4}',
    ),
    true,
  );
  assert.equal(
    parseMacOsDisplayAwake(
      '"IOPowerManagement" = {"CurrentPowerState"=4,"DevicePowerState"=0,"MaxPowerState"=4}',
    ),
    false,
  );
  assert.equal(
    parseMacOsDisplayAwake(
      '"IOPowerManagement" = {"CurrentPowerState"=2,"DevicePowerState"=2,"MaxPowerState"=4}',
    ),
    false,
  );
  assert.equal(parseMacOsDisplayAwake('"HIDIdleTime" = 100000000'), null);

  // Display asleep forces active: false with known: true and displayAwake: false.
  const displayOffDetector = new MacOsActivityDetector({
    platform: "darwin",
    execFileText: async (_file, args) => {
      if (args.includes("Root")) {
        return "<key>IOConsoleLocked</key>\n<false/>";
      }
      if (args.includes("IOHIDSystem")) {
        return '"HIDIdleTime" = 100000000';
      }
      if (args.includes("IOMobileFramebuffer")) {
        return '"IOPowerManagement" = {"CurrentPowerState"=0}';
      }
      return "";
    },
  });
  const offStatus = await displayOffDetector.check(300_000);
  assert.deepEqual(offStatus, {
    locked: false,
    idleMs: 100,
    active: false,
    known: true,
    displayAwake: false,
  });

  // Fallback to IODisplayWrangler when IOMobileFramebuffer returns empty.
  const intelAwakeDetector = new MacOsActivityDetector({
    platform: "darwin",
    execFileText: async (_file, args) => {
      if (args.includes("Root")) {
        return "<key>IOConsoleLocked</key>\n<false/>";
      }
      if (args.includes("IOHIDSystem")) {
        return '"HIDIdleTime" = 100000000';
      }
      if (args.includes("IOMobileFramebuffer")) {
        return "";
      }
      if (args.includes("IODisplayWrangler")) {
        return '"DevicePowerState"=4';
      }
      return "";
    },
  });
  const intelStatus = await intelAwakeDetector.check(300_000);
  assert.deepEqual(intelStatus, {
    locked: false,
    idleMs: 100,
    active: true,
    known: true,
    displayAwake: true,
  });

  // Existing 2-command mocks that do not output framebuffer states leave return shape unchanged.
  const legacyTwoCmdDetector = new MacOsActivityDetector({
    platform: "darwin",
    execFileText: async (_file, args) => {
      if (args.includes("Root")) {
        return "<key>IOConsoleLocked</key>\n<false/>";
      }
      return '"HIDIdleTime" = 100000000';
    },
  });
  assert.deepEqual(await legacyTwoCmdDetector.check(300_000), {
    locked: false,
    idleMs: 100,
    active: true,
    known: true,
  });

  // Non-darwin must fail closed into manual-fallback, never fabricating active: true.
  const wrongPlatformDetector = new MacOsActivityDetector({ platform: "linux" });
  assert.deepEqual(await wrongPlatformDetector.check(300_000), {
    locked: false,
    idleMs: null,
    active: false,
    known: false,
    presenceMode: "manual-fallback",
    reason: "unsupported-platform",
  });
});

test("Windows helpers: wrap-safe tick math, loopback URL validation, PowerShell JSON-lines protocol, timeouts, restricted degrade, and WindowsActivityDetector", async () => {
  assert.equal(computeWin32IdleMs(5_000, 1_250), 3_750);
  assert.equal(computeWin32IdleMs(0x00000100, 0xffffff00), 512);
  assert.equal(computeWin32IdleMs(0xffffffff, 0xffffffff), 0);
  assert.equal(computeWin32IdleMs(Number.NaN, 0), null);

  assert.equal(
    isAllowedLoopbackStudioUrl("http://127.0.0.1:4193/?breakId=brk-1"),
    true,
  );
  assert.equal(isAllowedLoopbackStudioUrl("http://127.0.0.1/"), true);
  assert.equal(isAllowedLoopbackStudioUrl("http://localhost:4193/"), false);
  assert.equal(isAllowedLoopbackStudioUrl("https://127.0.0.1:4193/"), false);
  assert.equal(isAllowedLoopbackStudioUrl("file:///C:/Windows/win.ini"), false);
  assert.equal(isAllowedLoopbackStudioUrl("javascript:alert(1)"), false);
  assert.equal(
    isAllowedLoopbackStudioUrl("http://user:pass@127.0.0.1:4193/"),
    false,
  );
  assert.equal(
    isAllowedLoopbackStudioUrl("http://127.0.0.1:4193/\nmalicious"),
    false,
  );

  const psScript = buildWindowsHelperScript();
  assert.ok(psScript.includes("LanguageMode"));
  assert.ok(psScript.includes("constrained-language-mode"));
  assert.ok(psScript.includes("add-type-blocked"));
  assert.ok(psScript.includes("WTSQuerySessionInformationW"));
  assert.ok(psScript.includes("2B84C20E-AD23-4FF9-932D-85A442294D01"));
  assert.ok(psScript.includes("GetLastInputInfo"));

  // 1. Happy-path JSON-lines protocol with single persistent hidden process.
  let spawnCount = 0;
  let activeProc: MockHelperProcess | null = null;
  let seenCommands: Array<Record<string, unknown>> = [];
  let sawQuit = false;

  const helper = new PowerShellWindowsHelper({
    spawnImpl: (command, args, opts) => {
      spawnCount += 1;
      assert.equal(command, "powershell.exe");
      assert.equal(opts.windowsHide, true);
      assert.ok(args.includes("-NoProfile"));
      assert.ok(args.includes("-Command"));
      const proc = new MockHelperProcess();
      activeProc = proc;
      let buf = "";
      let readySent = false;
      proc.stdin.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        if (!readySent && buf.includes("SampleJson")) {
          readySent = true;
          buf = "";
          proc.stdout.write('{"id":0,"ok":true,"ready":true}\n');
          return;
        }
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line.startsWith("{")) {
            const req = JSON.parse(line) as Record<string, unknown>;
            seenCommands.push(req);
            if (req.cmd === "sample") {
              proc.stdout.write(
                `${JSON.stringify({
                  id: req.id,
                  ok: true,
                  locked: false,
                  connected: true,
                  displayAwake: true,
                  idleMs: 1_500,
                })}\n`,
              );
            } else if (req.cmd === "notify") {
              proc.stdout.write(
                `${JSON.stringify({ id: req.id, delivered: true })}\n`,
              );
            } else if (req.cmd === "open") {
              proc.stdout.write(
                `${JSON.stringify({ id: req.id, ok: true })}\n`,
              );
            } else if (req.cmd === "quit") {
              sawQuit = true;
              proc.stdout.write(
                `${JSON.stringify({ id: req.id, ok: true })}\n`,
              );
              proc.exitCode = 0;
              proc.emit("exit", 0);
              proc.emit("close", 0);
            }
          }
          idx = buf.indexOf("\n");
        }
      });
      return proc;
    },
  });

  const s1 = await helper.sample();
  assert.deepEqual(s1, {
    ok: true,
    locked: false,
    connected: true,
    displayAwake: true,
    idleMs: 1_500,
  });
  const n1 = await helper.notify({
    title: "Move",
    body: "Time to move",
    studioUrl: "http://127.0.0.1:4193/?breakId=brk-1",
  });
  assert.deepEqual(n1, { delivered: true });
  // Non-loopback URL is rejected before touching helper.
  assert.equal(await helper.openUrl("https://evil.example/"), false);
  assert.equal(
    await helper.openUrl("http://127.0.0.1:4193/?breakId=brk-1"),
    true,
  );
  assert.equal(spawnCount, 1);
  assert.equal(seenCommands.length, 3);
  await helper.dispose();
  assert.equal(sawQuit, true);
  assert.ok(activeProc !== null);

  // 2. Per-request timeout resolves fail-closed without throwing.
  const hangingHelper = new PowerShellWindowsHelper({
    spawnImpl: () => {
      const proc = new MockHelperProcess();
      proc.stdin.on("data", (chunk: Buffer) => {
        if (chunk.toString("utf8").includes("SampleJson")) {
          proc.stdout.write('{"id":0,"ok":true,"ready":true}\n');
        }
        // Intentionally ignore subsequent commands.
      });
      return proc;
    },
  });
  const timedOut = await hangingHelper.sample(40);
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.reason, "request-timeout");
  await hangingHelper.dispose();

  // 3. Constrained Language Mode auto-degrades to restricted: true with zero respawn.
  let clmSpawns = 0;
  const clmHelper = new PowerShellWindowsHelper({
    spawnImpl: () => {
      clmSpawns += 1;
      const proc = new MockHelperProcess();
      proc.stdin.on("data", () => {
        proc.stdout.write(
          '{"ok":false,"restricted":true,"reason":"constrained-language-mode"}\n',
        );
      });
      return proc;
    },
  });
  const clmSample1 = await clmHelper.sample();
  const clmSample2 = await clmHelper.sample();
  assert.equal(clmSpawns, 1);
  assert.equal(clmSample1.restricted, true);
  assert.equal(clmSample1.reason, "constrained-language-mode");
  assert.equal(clmSample2.restricted, true);
  assert.equal(clmHelper.isRestricted(), true);
  await clmHelper.dispose();

  // 4. ENOENT spawn error latches restricted immediately without respawning.
  let enoentSpawns = 0;
  const enoentHelper = new PowerShellWindowsHelper({
    spawnImpl: () => {
      enoentSpawns += 1;
      const err = new Error("spawn powershell.exe ENOENT") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    },
  });
  const enoent1 = await enoentHelper.sample();
  const enoent2 = await enoentHelper.notify({
    title: "t",
    body: "b",
    studioUrl: "http://127.0.0.1:4193/",
  });
  assert.equal(enoentSpawns, 1);
  assert.equal(enoent1.restricted, true);
  assert.equal(enoent1.reason, "ENOENT");
  assert.equal(enoent2.restricted, true);
  await enoentHelper.dispose();

  // 5. WindowsActivityDetector maps active, locked, disconnected, display-off, and restricted fallback.
  let mockSample: WindowsPresenceSample = {
    ok: true,
    locked: false,
    displayAwake: true,
    idleMs: 1_000,
    connected: true,
    restricted: false,
  };
  let disposedCount = 0;
  const stubHelper: WindowsDesktopHelper = {
    async sample() {
      return { ...mockSample };
    },
    async notify() {
      return { delivered: true };
    },
    async openUrl() {
      return true;
    },
    async dispose() {
      disposedCount += 1;
    },
  };
  const winDetector = new WindowsActivityDetector({
    platform: "win32",
    helper: stubHelper,
    ownsHelper: true,
  });

  assert.deepEqual(await winDetector.check(300_000), {
    locked: false,
    idleMs: 1_000,
    active: true,
    known: true,
    displayAwake: true,
    presenceMode: "native",
  });

  mockSample = { ...mockSample, displayAwake: false };
  assert.equal((await winDetector.check(300_000)).active, false);

  mockSample = { ...mockSample, displayAwake: true, connected: false };
  const disconnected = await winDetector.check(300_000);
  assert.equal(disconnected.locked, true);
  assert.equal(disconnected.active, false);

  mockSample = {
    ok: false,
    locked: false,
    displayAwake: null,
    idleMs: null,
    connected: false,
    restricted: true,
    reason: "add-type-blocked",
  };
  assert.deepEqual(await winDetector.check(300_000), {
    locked: false,
    idleMs: null,
    active: false,
    known: false,
    presenceMode: "manual-fallback",
    reason: "add-type-blocked",
  });

  await winDetector.dispose();
  assert.equal(disposedCount, 1);
});

test("Linux parsers and LinuxActivityDetector handle GNOME Wayland, X11 fallback, and headless/Sway manual-fallback", async () => {
  assert.equal(
    parseLoginctlSessions(
      [
        "c1 1000 hugsun - -",
        "2 1000 hugsun seat0 tty2",
        "5 1001 other seat0 tty3",
      ].join("\n"),
      1000,
    ),
    "2",
  );
  assert.equal(parseLoginctlSessions("c9 1000 hugsun - pts/0", 1000), "c9");
  assert.equal(parseLoginctlSessions("2 1001 other seat0 tty2", 1000), null);

  assert.deepEqual(
    parseLoginctlShowProperties(
      "LockedHint=no\nType=wayland\nState=active\nActive=yes\nIdleHint=no\n",
    ),
    {
      lockedHint: false,
      type: "wayland",
      state: "active",
      active: true,
      idleHint: false,
    },
  );

  assert.equal(parseGdbusUint64("(uint64 42500,)"), 42_500);
  assert.equal(parseGdbusUint64("invalid"), null);
  assert.equal(parseGdbusBool("(true,)"), true);
  assert.equal(parseGdbusBool("(false,)"), false);
  assert.equal(parseGdbusPowerSaveMode("(<int32 0>,)"), 0);
  assert.equal(parseGdbusPowerSaveMode("(<1>,)"), 1);
  assert.equal(parseXprintidleMs("  18200 \n"), 18_200);
  assert.equal(parseXsetDpmsAwake("  Monitor is On\n"), true);
  assert.equal(parseXsetDpmsAwake("  Monitor is Off\n"), false);
  assert.equal(parseXsetDpmsAwake("  DPMS is Disabled\n"), null);

  // 1. GNOME Wayland (missing XDG_SESSION_ID in tmux -> resolved via loginctl list-sessions).
  let gnomeIdle = 2_000;
  let gnomeLocked = false;
  let gnomePowerSave = 0;
  const gnomeDetector = new LinuxActivityDetector({
    platform: "linux",
    uid: 1000,
    env: { XDG_CURRENT_DESKTOP: "ubuntu:GNOME", WAYLAND_DISPLAY: "wayland-0" },
    execFileText: async (file, args) => {
      if (file === "loginctl" && args[0] === "list-sessions") {
        return "2 1000 dev seat0 tty2\n";
      }
      if (file === "loginctl" && args[0] === "show-session") {
        return "LockedHint=no\nType=wayland\nState=active\nActive=yes\nIdleHint=no\n";
      }
      if (file === "gdbus" && args.includes("org.gnome.Mutter.IdleMonitor.GetIdletime")) {
        return `(uint64 ${gnomeIdle},)`;
      }
      if (file === "gdbus" && args.includes("org.gnome.ScreenSaver.GetActive")) {
        return `(${gnomeLocked ? "true" : "false"},)`;
      }
      if (file === "gdbus" && args.includes("PowerSaveMode")) {
        return `(<int32 ${gnomePowerSave}>,)`;
      }
      throw new Error(`unexpected command ${file} ${args.join(" ")}`);
    },
  });

  assert.deepEqual(await gnomeDetector.check(300_000), {
    locked: false,
    idleMs: 2_000,
    active: true,
    known: true,
    displayAwake: true,
    presenceMode: "native",
    sessionId: "2",
  });

  gnomePowerSave = 1;
  assert.equal((await gnomeDetector.check(300_000)).active, false);

  gnomePowerSave = 0;
  gnomeLocked = true;
  const gnomeLockStatus = await gnomeDetector.check(300_000);
  assert.equal(gnomeLockStatus.locked, true);
  assert.equal(gnomeLockStatus.active, false);

  gnomeLocked = false;
  gnomeIdle = 400_000;
  assert.equal((await gnomeDetector.check(300_000)).active, false);

  // 2. X11 fallback (XFCE/i3/etc. with xprintidle + freedesktop ScreenSaver + xset DPMS).
  let dpmsAwake = true;
  const x11Detector = new LinuxActivityDetector({
    platform: "linux",
    uid: 1000,
    env: { DISPLAY: ":0", XDG_SESSION_ID: "5", XDG_CURRENT_DESKTOP: "XFCE" },
    execFileText: async (file, args) => {
      if (file === "loginctl" && args[0] === "show-session") {
        return "LockedHint=no\nType=x11\nState=active\nActive=yes\n";
      }
      if (file === "xprintidle") {
        return "5000\n";
      }
      if (file === "gdbus" && args.includes("org.freedesktop.ScreenSaver.GetActive")) {
        return "(false,)";
      }
      if (file === "xset") {
        return dpmsAwake ? "DPMS is Enabled\n  Monitor is On\n" : "DPMS is Enabled\n  Monitor is Standby\n";
      }
      throw new Error(`unexpected ${file}`);
    },
  });

  assert.deepEqual(await x11Detector.check(300_000), {
    locked: false,
    idleMs: 5_000,
    active: true,
    known: true,
    displayAwake: true,
    presenceMode: "native",
    sessionId: "5",
  });
  dpmsAwake = false;
  assert.equal((await x11Detector.check(300_000)).active, false);

  // 3. Unsupported Wayland compositor (Sway / Hyprland) or headless SSH -> manual-fallback, never active: true.
  const swayDetector = new LinuxActivityDetector({
    platform: "linux",
    uid: 1000,
    env: { XDG_CURRENT_DESKTOP: "sway", WAYLAND_DISPLAY: "wayland-1", XDG_SESSION_ID: "7" },
    execFileText: async (file) => {
      if (file === "loginctl") {
        return "LockedHint=no\nType=wayland\nState=active\nActive=yes\n";
      }
      throw new Error("org.gnome.Mutter.IdleMonitor not available");
    },
  });
  assert.deepEqual(await swayDetector.check(300_000), {
    locked: false,
    idleMs: null,
    active: false,
    known: false,
    presenceMode: "manual-fallback",
    reason: "unsupported-linux-session",
    sessionId: "7",
  });
});

test("Cross-platform notifiers and platform factories route cleanly", async () => {
  // WindowsNotifier
  const winNotifierOk = new WindowsNotifier({
    platform: "win32",
    helper: {
      async sample() {
        return { ok: true, locked: false, displayAwake: true, idleMs: 0, connected: true };
      },
      async notify() {
        return { delivered: true };
      },
      async openUrl() {
        return true;
      },
      async dispose() {},
    },
  });
  assert.deepEqual(
    await winNotifierOk.notifyDue({
      studioUrl: "http://127.0.0.1:4193/?breakId=b1",
      snoozeUrl: "http://127.0.0.1:4193/api/snooze",
    }),
    { delivered: true, channel: "windows-balloon" },
  );

  const winNotifierFail = new WindowsNotifier({
    platform: "win32",
    helper: {
      async sample() {
        return { ok: false, locked: false, displayAwake: null, idleMs: null, connected: false, restricted: true };
      },
      async notify() {
        return { delivered: false, restricted: true, reason: "restricted" };
      },
      async openUrl() {
        return false;
      },
      async dispose() {},
    },
  });
  assert.deepEqual(
    await winNotifierFail.notifyDue({
      studioUrl: "http://127.0.0.1:4193/?breakId=b1",
      snoozeUrl: "http://127.0.0.1:4193/api/snooze",
    }),
    { delivered: false, channel: "none" },
  );

  // LinuxNotifier: dbus -> notify-send -> none
  const linuxCalls: Array<{ file: string; args: readonly string[] }> = [];
  const linuxDbus = new LinuxNotifier({
    platform: "linux",
    execFileFn: async (file, args) => {
      linuxCalls.push({ file, args });
    },
  });
  assert.deepEqual(
    await linuxDbus.notifyDue({
      title: "Break",
      body: "Stretch now",
      studioUrl: "http://127.0.0.1:4193/",
      snoozeUrl: "http://127.0.0.1:4193/api/snooze",
    }),
    { delivered: true, channel: "dbus" },
  );
  assert.equal(linuxCalls[0]?.file, "gdbus");

  const linuxFallback = new LinuxNotifier({
    platform: "linux",
    execFileFn: async (file) => {
      if (file === "gdbus") {
        throw new Error("gdbus missing");
      }
    },
  });
  assert.deepEqual(
    await linuxFallback.notifyDue({
      studioUrl: "http://127.0.0.1:4193/",
      snoozeUrl: "http://127.0.0.1:4193/api/snooze",
    }),
    { delivered: true, channel: "notify-send" },
  );

  const linuxHeadless = new LinuxNotifier({
    platform: "linux",
    execFileFn: async () => {
      throw new Error("no notification daemon");
    },
  });
  assert.deepEqual(
    await linuxHeadless.notifyDue({
      studioUrl: "http://127.0.0.1:4193/",
      snoozeUrl: "http://127.0.0.1:4193/api/snooze",
    }),
    { delivered: false, channel: "none" },
  );

  // Factory routing
  assert.ok(createPlatformActivityDetector({ platform: "darwin" }) instanceof MacOsActivityDetector);
  assert.ok(createPlatformActivityDetector({ platform: "win32" }) instanceof WindowsActivityDetector);
  assert.ok(createPlatformActivityDetector({ platform: "linux" }) instanceof LinuxActivityDetector);
  assert.ok(createPlatformActivityDetector({ platform: "freebsd" }) instanceof ManualFallbackActivityDetector);

  assert.ok(createPlatformNotifier({ platform: "darwin" }) instanceof MacOsNotifier);
  assert.ok(createPlatformNotifier({ platform: "win32" }) instanceof WindowsNotifier);
  assert.ok(createPlatformNotifier({ platform: "linux" }) instanceof LinuxNotifier);
  assert.ok(createPlatformNotifier({ platform: "freebsd" }) instanceof NoopNotifier);
});

test("Cross-platform hooks and browser open commands work for darwin, linux, and win32", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokenmove-xplat-hooks-"));
  try {
    const winCmd = buildHookCommand(
      "C:\\Program Files\\nodejs\\node.exe",
      "C:\\Users\\dev\\AppData\\Roaming\\npm\\cli.js",
      "claude",
      4555,
      "win32",
    );
    assert.ok(winCmd.includes("rem tokenmove:managed-hook:v1"));
    assert.ok(winCmd.includes("--port 4555"));
    assert.equal(winCmd.includes("/usr/bin/perl"), false);

    const linuxCmd = buildHookCommand(
      "/usr/bin/node",
      "/app/cli.js",
      "codex",
      undefined,
      "linux",
    );
    assert.ok(linuxCmd.includes("command -v timeout"));
    assert.ok(linuxCmd.endsWith(`# ${TOKENMOVE_HOOK_MARKER}`));

    const darwinCmd = buildHookCommand(
      "/usr/local/bin/node",
      "/app/cli.js",
      "claude",
      undefined,
      "darwin",
    );
    assert.ok(darwinCmd.startsWith("{ /usr/bin/perl -e 'alarm 1; exec @ARGV'"));

    // Idempotent install & clean uninstall while preserving foreign hooks (for all 3 platforms).
    for (const plat of ["darwin", "linux", "win32"] as const) {
      const targetPath = path.join(tmpDir, `${plat}-settings.json`);
      await fs.writeFile(
        targetPath,
        JSON.stringify({
          hooks: {
            UserPromptSubmit: [
              { hooks: [{ type: "command", command: `echo custom # ${TOKENMOVE_HOOK_MARKER}` }] },
            ],
          },
        }),
        "utf8",
      );

      await installClientHook("claude", {
        targetPath,
        nodePath: plat === "win32" ? "C:\\nodejs\\node.exe" : "/usr/bin/node",
        cliPath: plat === "win32" ? "C:\\app\\cli.js" : "/app/cli.js",
        platform: plat,
      });
      await installClientHook("claude", {
        targetPath,
        nodePath: plat === "win32" ? "C:\\nodejs\\node.exe" : "/usr/bin/node",
        cliPath: plat === "win32" ? "C:\\app\\cli.js" : "/app/cli.js",
        platform: plat,
      });

      const installed = JSON.parse(await fs.readFile(targetPath, "utf8")) as {
        hooks: { UserPromptSubmit: unknown[] };
      };
      assert.equal(installed.hooks.UserPromptSubmit.length, 2);

      const removed = await uninstallClientHook("claude", { targetPath });
      assert.equal(removed.changed, true);
      const afterRemove = JSON.parse(await fs.readFile(targetPath, "utf8")) as {
        hooks: { UserPromptSubmit: Array<{ hooks: Array<{ command: string }> }> };
      };
      assert.equal(afterRemove.hooks.UserPromptSubmit.length, 1);
      assert.ok(afterRemove.hooks.UserPromptSubmit[0]?.hooks[0]?.command.includes("echo custom"));
    }

    // Pure mergeHookConfig / removeHookConfig check on win32 entry.
    const winEntry = buildHookEntry("claude", winCmd);
    const merged = mergeHookConfig({}, winEntry);
    assert.deepEqual(removeHookConfig(merged), {});

    // buildBrowserOpenCommand safely validates URLs and routes per OS.
    assert.deepEqual(buildBrowserOpenCommand("http://127.0.0.1:4193/?breakId=a&b=1", "win32"), {
      command: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", "http://127.0.0.1:4193/?breakId=a&b=1"],
      windowsHide: true,
    });
    assert.deepEqual(buildBrowserOpenCommand("http://127.0.0.1:4193/", "darwin"), {
      command: "open",
      args: ["http://127.0.0.1:4193/"],
    });
    assert.deepEqual(buildBrowserOpenCommand("http://127.0.0.1:4193/", "linux"), {
      command: "xdg-open",
      args: ["http://127.0.0.1:4193/"],
    });
    assert.equal(buildBrowserOpenCommand("javascript:alert(1)", "win32"), null);
    assert.equal(buildBrowserOpenCommand("file:///etc/passwd", "linux"), null);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("renameWithRetry retries transient EPERM/EBUSY/EACCES and fails immediately on ENOENT; chmodBestEffortOnWindows ignores EPERM on win32", async () => {
  const sleepCalls: number[] = [];
  let attempts = 0;
  await renameWithRetry("a.tmp", "a.json", {
    platform: "win32",
    sleepFn: async (ms) => {
      sleepCalls.push(ms);
    },
    renameFn: async () => {
      attempts += 1;
      const codes = ["EPERM", "EBUSY", "EACCES"] as const;
      if (attempts <= 3) {
        const err = new Error("locked") as NodeJS.ErrnoException;
        err.code = codes[attempts - 1];
        throw err;
      }
    },
  });
  assert.equal(attempts, 4);
  assert.deepEqual(sleepCalls, [15, 30, 60]);

  // Exhausting all 6 attempts throws.
  let maxAttempts = 0;
  const maxSleeps: number[] = [];
  await assert.rejects(
    () =>
      renameWithRetry("a.tmp", "a.json", {
        platform: "win32",
        sleepFn: async (ms) => {
          maxSleeps.push(ms);
        },
        renameFn: async () => {
          maxAttempts += 1;
          const err = new Error("still busy") as NodeJS.ErrnoException;
          err.code = "EBUSY";
          throw err;
        },
      }),
    /still busy/,
  );
  assert.equal(maxAttempts, 6);
  assert.deepEqual(maxSleeps, [15, 30, 60, 100, 150]);

  // Non-retryable ENOENT throws on first try.
  let enoentAttempts = 0;
  await assert.rejects(
    () =>
      renameWithRetry("missing.tmp", "a.json", {
        platform: "win32",
        sleepFn: async () => {
          throw new Error("should not sleep");
        },
        renameFn: async () => {
          enoentAttempts += 1;
          const err = new Error("missing") as NodeJS.ErrnoException;
          err.code = "ENOENT";
          throw err;
        },
      }),
    /missing/,
  );
  assert.equal(enoentAttempts, 1);

  await chmodBestEffortOnWindows("x", 0o600, {
    platform: "win32",
    chmodFn: async () => {
      const err = new Error("EPERM") as NodeJS.ErrnoException;
      err.code = "EPERM";
      throw err;
    },
  });
  await assert.rejects(
    () =>
      chmodBestEffortOnWindows("x", 0o600, {
        platform: "linux",
        chmodFn: async () => {
          const err = new Error("EPERM") as NodeJS.ErrnoException;
          err.code = "EPERM";
          throw err;
        },
      }),
    /EPERM/,
  );
});

test("Engine input-backed accounting excludes trailing AFK time, flushes reading pauses on input, and honors verified naturalBreakResetMs", () => {
  const MIN = 60_000;
  const engine = new TokenMoveEngine({
    config: {
      ...DEFAULT_CONFIG,
      triggerMode: "interval",
      intervalMs: 10 * MIN,
      pollIntervalMs: 5_000,
      maxIdleMs: 5 * MIN,
      naturalBreakResetMs: DEFAULT_NATURAL_BREAK_RESET_MS,
    },
    state: createInitialState(0, "gateway-only"),
    generateBreakId: () => "brk-nat-1",
  });

  // Anchor at t=0.
  engine.onActivityObserved(0, true, { idleMs: 0, known: true });

  // Active typing for 10s.
  engine.onActivityObserved(10_000, true, { idleMs: 500, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 10_000);

  // Reading pause (no fresh input since 10_000) buffers without crediting yet.
  engine.onActivityObserved(20_000, true, { idleMs: 10_500, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 10_000);
  engine.onActivityObserved(30_000, true, { idleMs: 20_500, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 10_000);

  // User interacts at 34_000 -> flushes reading pause (20_000) + delta (5_000) = 25_000 (total 35_000)!
  engine.onActivityObserved(35_000, true, { idleMs: 1_000, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 35_000);

  // User walks away: 2 reading polls buffer 20s, then user goes idle/inactive -> buffered AFK time is discarded!
  engine.onActivityObserved(45_000, true, { idleMs: 11_000, known: true });
  engine.onActivityObserved(55_000, true, { idleMs: 21_000, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 35_000);
  engine.onActivityObserved(65_000, false, { idleMs: 310_000, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 35_000);

  // Unknown probe failure (known: false) for 20 minutes NEVER resets interval progress!
  const probeFailEngine = engine.clone();
  probeFailEngine.onActivityObserved(65_000 + 20 * MIN, false, { idleMs: null, known: false });
  assert.equal(probeFailEngine.getState().activeIntervalElapsedMs, 35_000);

  // Brief active presence clears prior verifiedInactiveSinceMs; then verified absence < 15m keeps progress, >= 15m resets!
  const absStart = 21 * MIN;
  engine.onActivityObserved(absStart - 5_000, true, { idleMs: 0, known: true });
  engine.onActivityObserved(absStart, false, { idleMs: 60_000, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 35_000);
  engine.onActivityObserved(absStart + 10 * MIN, false, { idleMs: 10 * MIN, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 35_000);
  engine.onActivityObserved(absStart + 15 * MIN, false, { idleMs: 15 * MIN, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 0);

  // Verified natural break in DUE resets interval-only mode back to CHARGING.
  const resetDueEngine = new TokenMoveEngine({
    config: {
      ...DEFAULT_CONFIG,
      triggerMode: "interval",
      intervalMs: 60_000,
      pollIntervalMs: 5_000,
      naturalBreakResetMs: 15 * MIN,
    },
    state: createInitialState(0, "gateway-only"),
    generateBreakId: () => "brk-due-reset",
  });
  resetDueEngine.onActivityObserved(0, true, { idleMs: 0, known: true });
  for (let t = 10_000; t <= 60_000; t += 10_000) {
    resetDueEngine.onActivityObserved(t, true, { idleMs: 0, known: true });
  }
  assert.equal(resetDueEngine.getState().phase, "DUE");
  resetDueEngine.onActivityObserved(100_000, false, { idleMs: 0, known: true });
  assert.equal(resetDueEngine.getState().phase, "DUE");
  resetDueEngine.onActivityObserved(100_000 + 15 * MIN, false, {
    idleMs: 15 * MIN,
    known: true,
  });
  assert.equal(resetDueEngine.getState().phase, "CHARGING");
  assert.equal(resetDueEngine.getState().activeBreakId, null);
  assert.equal(resetDueEngine.getState().activeIntervalElapsedMs, 0);
});

test("Daemon delivery-time presence re-check suppresses auto-notify on sudden lock, allows manual trigger, exposes presenceMode, and calls dispose()", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokenmove-xplat-daemon-"));
  const MIN = 60_000;
  let currentNowMs = 1_700_000_000_000;
  let checkCount = 0;
  let lockOnDeliveryRecheck = false;
  let detectorDisposed = 0;
  let notifierDisposed = 0;
  const notifications: string[] = [];

  const mockMagpie = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        rows: [],
        deleted: [],
        next_cursor: "cur-1",
        has_more: false,
      }),
    );
  });
  await new Promise<void>((r) => mockMagpie.listen(0, "127.0.0.1", () => r()));
  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");

  const daemon = await startTokenMoveDaemon({
    homeDir,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
      triggerMode: "interval",
      intervalMs: 20_000,
      pollIntervalMs: 5_000,
    },
    now: () => currentNowMs,
    generateBreakId: () => "brk-recheck-1",
    magpieClient: new MagpieClient({ baseUrl: `http://127.0.0.1:${magpieAddr.port}` }),
    activityDetector: {
      async check() {
        checkCount += 1;
        if (lockOnDeliveryRecheck && checkCount >= 4) {
          return {
            locked: true,
            idleMs: 0,
            active: false,
            known: true,
            presenceMode: "manual-fallback",
            reason: "locked-before-delivery",
          };
        }
        return {
          locked: false,
          idleMs: 0,
          active: true,
          known: true,
          presenceMode: "native",
        };
      },
      async dispose() {
        detectorDisposed += 1;
      },
    },
    notifier: {
      async notifyDue(payload) {
        notifications.push(payload.studioUrl);
        return { delivered: true, channel: "native" };
      },
      async dispose() {
        notifierDisposed += 1;
      },
    },
    enablePolling: false,
  });

  try {
    // 1. Sample 1 (anchor), Sample 2 (+10s).
    await daemon.sampleActivityOnce();
    currentNowMs += 10_000;
    await daemon.sampleActivityOnce();
    const midStatus = await daemon.getStatus();
    assert.equal(midStatus.presenceMode, "native");
    assert.equal(midStatus.presenceReason, null);

    // 2. Sample 3 reaches DUE (20s), then delivery re-check (check #4) observes sudden lock -> suppresses auto-notify!
    lockOnDeliveryRecheck = true;
    currentNowMs += 10_000;
    await daemon.sampleActivityOnce();

    const dueStatus = await daemon.getStatus();
    assert.equal(dueStatus.phase, "DUE");
    assert.equal(dueStatus.presenceMode, "manual-fallback");
    assert.equal(dueStatus.presenceReason, "locked-before-delivery");
    assert.equal(notifications.length, 0);

    // 3. Explicit manual trigger (`tokenmove move --notify` -> triggerBreak(true)) STILL notifies even when presence is locked/manual-fallback.
    const manualRes = await daemon.triggerBreak(true);
    assert.equal(manualRes.ok, true);
    assert.equal(manualRes.notified, true);
    assert.equal(notifications.length, 1);

    void MIN;
  } finally {
    await daemon.stop();
    assert.equal(detectorDisposed, 1);
    assert.equal(notifierDisposed, 1);
    mockMagpie.closeAllConnections();
    await new Promise<void>((r) => mockMagpie.close(() => r()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});
