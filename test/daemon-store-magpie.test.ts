import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  MacOsActivityDetector,
  parseConsoleLocked,
  parseHidIdleMs,
} from "../src/daemon/activity.js";
import {
  DEFAULT_CONFIG,
  DEFAULT_INTERVAL_MS,
  loadConfig,
  loadConfigStrict,
  loadDaemonPortAsync,
  readConfigSettingsTxId,
  readRawConfigText,
  resolveTokenMoveHome,
  restoreRawConfigText,
  saveConfigPatch,
  stageConfigPatch,
} from "../src/daemon/config.js";
import { createInitialState } from "../src/daemon/engine.js";
import {
  TOKENMOVE_HOOK_MARKER,
  buildHookCommand,
  buildHookEntry,
  installClientHook,
  mergeHookConfig,
  removeHookConfig,
  sendTaskStartSignal,
  uninstallClientHook,
} from "../src/daemon/hooks.js";
import { MagpieClient } from "../src/daemon/magpie.js";
import { TOKENMOVE_NOTIFIER_SWIFT_SOURCE } from "../src/daemon/macos-notifier-source.js";
import {
  MacOsNotifier,
  buildOsascriptFallbackBody,
  buildOsascriptNotificationCommand,
  escapeAppleScriptString,
} from "../src/daemon/notifier.js";
import {
  DaemonLockError,
  TokenMoveStore,
  hasLiveDaemonLock,
} from "../src/daemon/store.js";

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test("config resolves TOKENMOVE_HOME and validates/clamps config.json safely", async () => {
  const customHome = await makeTempDir("tokenmove-cfg-");
  try {
    assert.equal(
      resolveTokenMoveHome({ TOKENMOVE_HOME: customHome }),
      path.resolve(customHome),
    );
    assert.equal(
      resolveTokenMoveHome({}),
      path.join(os.homedir(), ".tokenmove"),
    );

    // Missing config.json -> defaults (Option 1: 30m active interval + 15m natural break reset).
    assert.deepEqual(loadConfig(customHome), DEFAULT_CONFIG);
    assert.equal(DEFAULT_CONFIG.triggerMode, "interval");
    assert.equal(DEFAULT_CONFIG.intervalMs, 30 * 60_000);
    assert.equal(DEFAULT_CONFIG.naturalBreakResetMs, 15 * 60_000);

    // Invalid URL, negative values, and out-of-range values handled safely.
    await fs.writeFile(
      path.join(customHome, "config.json"),
      JSON.stringify({
        magpieBaseUrl: "ftp://invalid.local",
        daemonPort: 99_999,
        thresholdTokens: -50,
        originPolicy: "all",
        pollIntervalMs: 100,
        snoozeDurationMs: "bad",
      }),
      "utf8",
    );

    const loaded = loadConfig(customHome);
    assert.equal(loaded.magpieBaseUrl, DEFAULT_CONFIG.magpieBaseUrl);
    assert.equal(loaded.daemonPort, 65_535);
    assert.equal(loaded.thresholdTokens, DEFAULT_CONFIG.thresholdTokens);
    assert.equal(loaded.originPolicy, "all");
    assert.equal(loaded.pollIntervalMs, 500);
    assert.equal(loaded.snoozeDurationMs, DEFAULT_CONFIG.snoozeDurationMs);
    assert.equal(loaded.naturalBreakResetMs, DEFAULT_CONFIG.naturalBreakResetMs);
    assert.equal(await loadDaemonPortAsync(customHome), 65_535);

    // Explicit null or 0 disables naturalBreakResetMs; omitting keeps default 15m.
    await fs.writeFile(
      path.join(customHome, "config.json"),
      JSON.stringify({ naturalBreakResetMs: null }),
      "utf8",
    );
    assert.equal(loadConfig(customHome).naturalBreakResetMs, null);
    await fs.writeFile(
      path.join(customHome, "config.json"),
      JSON.stringify({ naturalBreakResetMs: 0 }),
      "utf8",
    );
    assert.equal(loadConfig(customHome).naturalBreakResetMs, null);

    // Valid http URL strips trailing slash.
    await fs.writeFile(
      path.join(customHome, "config.json"),
      JSON.stringify({ magpieBaseUrl: "http://127.0.0.1:4444/" }),
      "utf8",
    );
    assert.equal(loadConfig(customHome).magpieBaseUrl, "http://127.0.0.1:4444");
    assert.equal(
      await loadDaemonPortAsync(customHome),
      DEFAULT_CONFIG.daemonPort,
    );
  } finally {
    await fs.rm(customHome, { recursive: true, force: true });
  }
});

test("TokenMoveStore saves atomically, normalizes legacy v1 JSON, acquires single-writer lock, and sets 0600 auth token", async () => {
  const homeDir = await makeTempDir("tokenmove-store-");
  try {
    const store = new TokenMoveStore(homeDir);

    const fresh = await store.loadState(1_234, "gateway-only");
    assert.equal(fresh.phase, "CHARGING");
    assert.equal(fresh.updatedAtMs, 1_234);

    const dirStat = await fs.stat(homeDir);
    if (process.platform !== "win32") {
      assert.equal(dirStat.mode & 0o777, 0o700);
    }

    fresh.cycleTokens = 12_500;
    fresh.cursor = "cur-save";
    await store.saveState(fresh);

    const stateStat = await fs.stat(store.statePath);
    if (process.platform !== "win32") {
      assert.equal(stateStat.mode & 0o777, 0o600);
    }

    const reloaded = await store.loadState(9_999, "gateway-only");
    assert.equal(reloaded.cycleTokens, 12_500);
    assert.equal(reloaded.cursor, "cur-save");

    // Legacy v1 JSON missing new fields defaults gracefully.
    const legacyState = {
      version: 1,
      phase: "CHARGING",
      cursor: "cur-legacy",
      originPolicy: "gateway-only",
      cycleLedger: { r1: 500 },
      cycleTokens: 500,
      activeBreakId: null,
      completedBreaks: {},
      activeWindowUntilMs: null,
      dueSinceMs: null,
      snoozedUntilMs: null,
      cooldownUntilMs: null,
      lastNotifiedAtMs: null,
      coverageGaps: [],
      stats: { completedCount: 0, snoozedCount: 0, notifiedCount: 0 },
      updatedAtMs: 42_000,
    };
    await fs.writeFile(store.statePath, JSON.stringify(legacyState), "utf8");
    const normalized = await store.loadState(99_999, "gateway-only");
    assert.equal(normalized.activeWindowStartedAtMs, null);
    assert.equal(normalized.cycleStartedAtMs, 42_000);
    assert.equal(normalized.activeAttemptId, null);
    assert.deepEqual(normalized.cancelledAttemptIds, []);
    assert.equal(normalized.exercisingUntilMs, null);
    assert.equal(normalized.activeIntervalElapsedMs, 0);
    assert.equal(normalized.lastIntervalSampleAtMs, null);

    // Corrupt state.json gets backed up and returns fresh state.
    await fs.writeFile(store.statePath, "{corrupt json", "utf8");
    const recovered = await store.loadState(5_555, "gateway-only");
    assert.equal(recovered.phase, "CHARGING");
    assert.equal(recovered.updatedAtMs, 5_555);
    const entries = await fs.readdir(homeDir);
    assert.ok(entries.some((name) => name.startsWith("state.json.corrupt.")));

    // Auth token lifecycle.
    assert.equal(await store.readAuthToken(), null);
    const token1 = await store.ensureAuthToken();
    assert.match(token1, /^[0-9a-f]{64}$/);
    const tokenStat = await fs.stat(store.authTokenPath);
    if (process.platform !== "win32") {
      assert.equal(tokenStat.mode & 0o777, 0o600);
    }
    assert.equal(await store.ensureAuthToken(), token1);
    assert.equal(await store.readAuthToken(), token1);

    // Single-writer lock blocks concurrent acquisition and releases cleanly.
    const lock1 = await store.acquireDaemonLock();
    await assert.rejects(
      () => store.acquireDaemonLock(),
      (err: unknown) =>
        err instanceof DaemonLockError &&
        err.code === "ELOCKED" &&
        err.holderPid === process.pid,
    );
    await lock1.release();
    await lock1.release(); // idempotent

    // Dead-PID stale lock is recovered automatically.
    const deadChild = spawn(process.execPath, ["-e", "process.exit(0)"]);
    const deadPid = deadChild.pid;
    assert.ok(typeof deadPid === "number" && deadPid > 0);
    await new Promise<void>((resolve) => deadChild.once("exit", () => resolve()));
    await fs.writeFile(
      store.lockPath,
      JSON.stringify({ pid: deadPid, startedAtMs: Date.now(), token: "dead" }),
      { encoding: "utf8", mode: 0o600 },
    );
    const lock2 = await store.acquireDaemonLock();
    await lock2.release();

    // Concurrent stale-lock recovery yields exactly 1 winner and 1 ELOCKED.
    await fs.writeFile(
      store.lockPath,
      JSON.stringify({ pid: deadPid, startedAtMs: Date.now(), token: "race-dead" }),
      { encoding: "utf8", mode: 0o600 },
    );
    const raceResults = await Promise.allSettled([
      store.acquireDaemonLock(),
      store.acquireDaemonLock(),
    ]);
    const winners = raceResults.filter((r) => r.status === "fulfilled");
    const losers = raceResults.filter((r) => r.status === "rejected");
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.ok(
      losers[0]?.reason instanceof DaemonLockError &&
        losers[0].reason.code === "ELOCKED",
    );
    await winners[0]!.value.release();

    // Delayed interleaving: active recoverer finishes after delay -> waiting contender sees live lock and throws ELOCKED without unlinking it.
    const delayedDeadToken = "delayed-dead-token";
    await fs.writeFile(
      store.lockPath,
      JSON.stringify({ pid: deadPid, startedAtMs: Date.now(), token: delayedDeadToken }),
      { encoding: "utf8", mode: 0o600 },
    );
    const cryptoMod = await import("node:crypto");
    const staleKey = `tok_${cryptoMod.default
      .createHash("sha256")
      .update(delayedDeadToken, "utf8")
      .digest("hex")
      .slice(0, 24)}`;
    const recoverGuardPath = path.join(homeDir, `.daemon.lock.recover.${staleKey}`);
    await fs.writeFile(
      recoverGuardPath,
      JSON.stringify({ pid: process.pid, startedAtMs: Date.now(), token: "guard-1" }),
      { encoding: "utf8", mode: 0o600 },
    );
    const waitingStarter = store.acquireDaemonLock();
    await new Promise((r) => setTimeout(r, 60));
    await fs.writeFile(
      store.lockPath,
      JSON.stringify({ pid: process.pid, startedAtMs: Date.now(), token: "winner-live" }),
      { encoding: "utf8", mode: 0o600 },
    );
    await fs.unlink(recoverGuardPath).catch(() => {});
    await assert.rejects(
      () => waitingStarter,
      (err: unknown) =>
        err instanceof DaemonLockError &&
        err.code === "ELOCKED" &&
        err.holderPid === process.pid,
    );
    const liveStillPresent = JSON.parse(
      await fs.readFile(store.lockPath, "utf8"),
    ) as { token: string };
    assert.equal(liveStillPresent.token, "winner-live");
    await fs.unlink(store.lockPath);

    // Concurrent acquireDaemonLock() against stale daemon.lock AND abandoned dead .daemon.lock.recover.<staleKey> admits exactly 1 writer and leaves 0 recover files.
    const deadMainToken = "dead-main-with-dead-recover";
    const deadMainStaleKey = `tok_${cryptoMod.default
      .createHash("sha256")
      .update(deadMainToken, "utf8")
      .digest("hex")
      .slice(0, 24)}`;
    const deadRecoverPath = path.join(homeDir, `.daemon.lock.recover.${deadMainStaleKey}`);
    await fs.writeFile(
      store.lockPath,
      JSON.stringify({ pid: deadPid, startedAtMs: Date.now(), token: deadMainToken }),
      { encoding: "utf8", mode: 0o600 },
    );
    await fs.writeFile(
      deadRecoverPath,
      JSON.stringify({ pid: deadPid, startedAtMs: Date.now() - 100, token: "dead-recover-token" }),
      { encoding: "utf8", mode: 0o600 },
    );
    const deadRecoverRace = await Promise.allSettled([
      store.acquireDaemonLock(),
      store.acquireDaemonLock(),
      store.acquireDaemonLock(),
    ]);
    const deadRecoverWinners = deadRecoverRace.filter((r) => r.status === "fulfilled");
    const deadRecoverLosers = deadRecoverRace.filter((r) => r.status === "rejected");
    assert.equal(deadRecoverWinners.length, 1);
    assert.equal(deadRecoverLosers.length, 2);
    for (const loser of deadRecoverLosers) {
      assert.ok(
        loser.reason instanceof DaemonLockError &&
          loser.reason.code === "ELOCKED",
      );
    }
    const entriesAfterDeadRecover = await fs.readdir(homeDir);
    assert.equal(
      entriesAfterDeadRecover.some((name) => name.startsWith(".daemon.lock.recover.")),
      false,
    );
    await deadRecoverWinners[0]!.value.release();
  } finally {
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("MagpieClient handles now cursor, pages, JSON/non-JSON 410, 400 cursor_invalid, and rejects malformed pages", async () => {
  const seenCursors: string[] = [];
  let mode:
    | "ok"
    | "410"
    | "410-nonjson"
    | "400-cursor"
    | "500"
    | "malformed-row"
    | "malformed-row-out-string"
    | "malformed-row-bad-t"
    | "malformed-deleted" = "ok";

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cursor = url.searchParams.get("cursor") ?? "";
    seenCursors.push(cursor);

    if (cursor === "now") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: "cur-now-1",
          has_more: false,
        }),
      );
      return;
    }

    if (mode === "410") {
      res.writeHead(410, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { code: "cursor_expired", message: "Cursor expired" },
        }),
      );
      return;
    }

    if (mode === "410-nonjson") {
      res.writeHead(410, { "Content-Type": "text/plain" });
      res.end("Gone: cursor expired");
      return;
    }

    if (mode === "400-cursor") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { code: "cursor_invalid", message: "Cursor invalid" },
        }),
      );
      return;
    }

    if (mode === "500") {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "internal" }));
      return;
    }

    if (mode === "malformed-row") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [{ origin: "gateway", out: 100 }],
          deleted: [],
          next_cursor: "cur-bad-row",
          has_more: false,
        }),
      );
      return;
    }

    if (mode === "malformed-row-out-string") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [{ id: "row-bad-out", origin: "gateway", out: "100" }],
          deleted: [],
          next_cursor: "cur-bad-out",
          has_more: false,
        }),
      );
      return;
    }

    if (mode === "malformed-row-bad-t") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [{ id: "row-bad-t", origin: "gateway", out: 100, t: "not-a-date" }],
          deleted: [],
          next_cursor: "cur-bad-t",
          has_more: false,
        }),
      );
      return;
    }

    if (mode === "malformed-deleted") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [123],
          next_cursor: "cur-bad-del",
          has_more: false,
        }),
      );
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        rows: [{ id: "row-1", origin: "gateway", out: 777 }],
        deleted: ["row-0"],
        next_cursor: "cur-next-2",
        has_more: true,
      }),
    );
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const client = new MagpieClient({
      baseUrl: `http://127.0.0.1:${addr.port}`,
      timeoutMs: 1_000,
    });

    const nowRes = await client.fetchNowCursor();
    assert.deepEqual(nowRes, { ok: true, cursor: "cur-now-1" });

    const pageRes = await client.fetchPage("cur-now-1");
    assert.equal(pageRes.kind, "ok");
    if (pageRes.kind === "ok") {
      assert.equal(pageRes.page.rows.length, 1);
      assert.deepEqual(pageRes.page.deleted, ["row-0"]);
      assert.equal(pageRes.page.next_cursor, "cur-next-2");
      assert.equal(pageRes.page.has_more, true);
    }

    mode = "410";
    const expired410 = await client.fetchPage("cur-old");
    assert.equal(expired410.kind, "cursor-expired");
    if (expired410.kind === "cursor-expired") {
      assert.equal(expired410.status, 410);
      assert.equal(expired410.code, "cursor_expired");
    }

    mode = "410-nonjson";
    const nonJson410 = await client.fetchPage("cur-old-text");
    assert.equal(nonJson410.kind, "cursor-expired");
    if (nonJson410.kind === "cursor-expired") {
      assert.equal(nonJson410.status, 410);
      assert.equal(nonJson410.code, "cursor_expired");
    }

    mode = "400-cursor";
    const invalid400 = await client.fetchPage("cur-bad");
    assert.equal(invalid400.kind, "cursor-expired");
    if (invalid400.kind === "cursor-expired") {
      assert.equal(invalid400.status, 400);
      assert.equal(invalid400.code, "cursor_invalid");
    }

    mode = "500";
    const err500 = await client.fetchPage("cur-500");
    assert.equal(err500.kind, "unreachable");

    mode = "malformed-row";
    const badRow = await client.fetchPage("cur-now-1");
    assert.equal(badRow.kind, "unreachable");

    mode = "malformed-row-out-string";
    const badOutStr = await client.fetchPage("cur-now-1");
    assert.equal(badOutStr.kind, "unreachable");

    mode = "malformed-row-bad-t";
    const badTimestamp = await client.fetchPage("cur-now-1");
    assert.equal(badTimestamp.kind, "unreachable");

    mode = "malformed-deleted";
    const badDel = await client.fetchPage("cur-now-1");
    assert.equal(badDel.kind, "unreachable");

    assert.equal(seenCursors.includes("start"), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("activity parsers and MacOsActivityDetector handle lock, idle time, and fail-closed behavior", async () => {
  assert.equal(
    parseConsoleLocked(
      "<dict><key>IOConsoleLocked</key>\n<true/></dict>",
    ),
    true,
  );
  assert.equal(
    parseConsoleLocked(
      "<dict><key>IOConsoleLocked</key>\n<false/></dict>",
    ),
    false,
  );
  assert.equal(parseConsoleLocked("<dict></dict>"), null);

  assert.equal(
    parseHidIdleMs('    |   "HIDIdleTime" = 5123456789\n'),
    5_123,
  );
  assert.equal(parseHidIdleMs("no idle info"), null);

  const lockedDetector = new MacOsActivityDetector({
    platform: "darwin",
    execFileText: async (_file, args) => {
      if (args.includes("Root")) {
        return "<key>IOConsoleLocked</key>\n<true/>";
      }
      return '"HIDIdleTime" = 100000000';
    },
  });
  const lockedStatus = await lockedDetector.check(300_000);
  assert.equal(lockedStatus.locked, true);
  assert.equal(lockedStatus.active, false);
  assert.equal(lockedStatus.known, true);

  const idleDetector = new MacOsActivityDetector({
    platform: "darwin",
    execFileText: async (_file, args) => {
      if (args.includes("Root")) {
        return "<key>IOConsoleLocked</key>\n<false/>";
      }
      return '"HIDIdleTime" = 600000000000';
    },
  });
  const idleStatus = await idleDetector.check(300_000);
  assert.equal(idleStatus.locked, false);
  assert.equal(idleStatus.idleMs, 600_000);
  assert.equal(idleStatus.active, false);
  assert.equal(idleStatus.known, true);

  const failingDetector = new MacOsActivityDetector({
    platform: "darwin",
    execFileText: async () => {
      throw new Error("ioreg failed");
    },
  });
  const failClosed = await failingDetector.check(300_000);
  assert.deepEqual(failClosed, {
    locked: false,
    idleMs: null,
    active: false,
    known: false,
  });

  const missingKeyDetector = new MacOsActivityDetector({
    platform: "darwin",
    execFileText: async (_file, args) => {
      if (args.includes("Root")) {
        return "<dict></dict>";
      }
      return '"HIDIdleTime" = 100000000';
    },
  });
  const missingKeyStatus = await missingKeyDetector.check(300_000);
  assert.equal(missingKeyStatus.active, false);
  assert.equal(missingKeyStatus.known, false);
});

test("notifier escapes AppleScript strings, validates URLs/redirects, checks status-file, and uses accurate osascript copy", async () => {
  assert.equal(
    escapeAppleScriptString('hi "dev"\nline\\2'),
    'hi \\"dev\\"\\nline\\\\2',
  );
  const cmd = buildOsascriptNotificationCommand({
    title: 'TokenMove "Due"',
    body: "Stand up\nand stretch",
  });
  assert.ok(cmd.startsWith("display notification "));
  assert.equal(cmd.includes("display alert"), false);
  assert.equal(cmd.includes("display dialog"), false);
  assert.ok(cmd.includes('title "TokenMove \\"Due\\""'));
  const fallbackBody = buildOsascriptFallbackBody("http://127.0.0.1:4193/?breakId=brk-1");
  assert.equal(fallbackBody.includes("点击"), false);
  assert.equal(fallbackBody.includes("30 分钟"), false);
  assert.equal(fallbackBody.includes("tokenmove"), false);
  assert.ok(fallbackBody.includes("http://127.0.0.1:4193/?breakId=brk-1"));

  assert.equal(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes('args["token"]'), false);
  assert.equal(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes('userInfo["authToken"]'), false);
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes("NoRedirectDelegate"));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes("isValidStudioUrl"));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes("isValidSnoozeUrl"));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes('args["authorize"]'));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes('args["status-file"]'));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes('args["break-id"]'));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes('args["snooze-minutes"]'));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes('args["home-dir"]'));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes('userInfo["homeDir"]'));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes('appendingPathComponent("auth.token")'));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes(".now() + 30.0"));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes("guard let port = port else { return true }"));
  assert.ok(TOKENMOVE_NOTIFIER_SWIFT_SOURCE.includes('abs.contains("127.0.0.1:/")'));

  if (process.platform === "darwin") {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        "swiftc",
        ["-typecheck", "-framework", "AppKit", "-framework", "UserNotifications", "-"],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) {
          reject(new Error(`swiftc -typecheck failed (${code}): ${stderr}`));
          return;
        }
        resolve();
      });
      child.stdin.end(TOKENMOVE_NOTIFIER_SWIFT_SOURCE);
    });
  }

  const homeDir = await makeTempDir("tokenmove-notifier-");
  try {
    const binaryDir = path.join(
      homeDir,
      "notifier",
      "TokenMoveNotifier.app",
      "Contents",
      "MacOS",
    );
    await fs.mkdir(binaryDir, { recursive: true });
    await fs.writeFile(path.join(binaryDir, "TokenMoveNotifier"), "", "utf8");

    // 1. Native helper reports ok: true -> returns delivered: true, channel: "native", no osascript fallback.
    const invocationsOk: Array<{ file: string; args: readonly string[] }> = [];
    const notifierOk = new MacOsNotifier({
      homeDir,
      platform: "darwin",
      execFileFn: async (file, args) => {
        invocationsOk.push({ file, args });
        const statusIdx = args.indexOf("--status-file");
        if (file === "open" && statusIdx >= 0 && args[statusIdx + 1]) {
          await fs.writeFile(args[statusIdx + 1]!, '{"ok":true}', "utf8");
        }
      },
    });

    const okResult = await notifierOk.notifyDue({
      studioUrl: "http://127.0.0.1:4193/?breakId=brk-1",
      snoozeUrl: "http://127.0.0.1:4193/api/snooze",
      breakId: "brk-1",
      snoozeMinutes: 15,
    });
    assert.deepEqual(okResult, { delivered: true, channel: "native" });

    assert.equal(invocationsOk.length, 1);
    assert.equal(invocationsOk[0]?.file, "open");
    assert.equal(invocationsOk[0]?.args.includes("-W"), true);
    assert.equal(invocationsOk[0]?.args.includes("--token"), false);
    const homeFlagIdx = invocationsOk[0]?.args.indexOf("--home-dir") ?? -1;
    assert.ok(homeFlagIdx >= 0);
    assert.equal(invocationsOk[0]?.args[homeFlagIdx + 1], homeDir);
    const breakFlagIdx = invocationsOk[0]?.args.indexOf("--break-id") ?? -1;
    assert.ok(breakFlagIdx >= 0);
    assert.equal(invocationsOk[0]?.args[breakFlagIdx + 1], "brk-1");
    const snoozeFlagIdx = invocationsOk[0]?.args.indexOf("--snooze-minutes") ?? -1;
    assert.ok(snoozeFlagIdx >= 0);
    assert.equal(invocationsOk[0]?.args[snoozeFlagIdx + 1], "15");

    // 2. Native helper reports ok: false -> falls back to osascript with studioUrl & duration-neutral copy.
    const invocationsFallback: Array<{ file: string; args: readonly string[] }> = [];
    const notifierFallback = new MacOsNotifier({
      homeDir,
      platform: "darwin",
      execFileFn: async (file, args) => {
        invocationsFallback.push({ file, args });
        const statusIdx = args.indexOf("--status-file");
        if (file === "open" && statusIdx >= 0 && args[statusIdx + 1]) {
          await fs.writeFile(
            args[statusIdx + 1]!,
            '{"ok":false,"error":"not_authorized"}',
            "utf8",
          );
        }
      },
    });

    const fallbackResult = await notifierFallback.notifyDue({
      studioUrl: "http://127.0.0.1:4193/?breakId=brk-1",
      snoozeUrl: "http://127.0.0.1:4193/api/snooze",
      breakId: "brk-1",
    });
    assert.deepEqual(fallbackResult, { delivered: true, channel: "osascript" });

    assert.equal(invocationsFallback.length, 2);
    assert.equal(invocationsFallback[0]?.file, "open");
    assert.equal(invocationsFallback[1]?.file, "osascript");
    const scriptArg = invocationsFallback[1]?.args[1] ?? "";
    assert.ok(scriptArg.includes("http://127.0.0.1:4193/?breakId=brk-1"));
    assert.equal(scriptArg.includes("点击"), false);
    assert.equal(scriptArg.includes("30 分钟"), false);
    assert.equal(scriptArg.includes("tokenmove"), false);

    // 3. Both native helper and osascript fail -> returns { delivered: false, channel: "none" }.
    const notifierFail = new MacOsNotifier({
      homeDir,
      platform: "darwin",
      execFileFn: async () => {
        throw new Error("notification center unavailable");
      },
    });
    const failResult = await notifierFail.notifyDue({
      studioUrl: "http://127.0.0.1:4193/?breakId=brk-1",
      snoozeUrl: "http://127.0.0.1:4193/api/snooze",
      breakId: "brk-1",
    });
    assert.deepEqual(failResult, { delivered: false, channel: "none" });
  } finally {
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("hooks sendTaskStartSignal is silent, shell command fails open on missing binary, and marker/symlinks/modes are preserved", async () => {
  const homeDir = await makeTempDir("tokenmove-hooks-");
  const received: Array<{
    path: string;
    token: string | undefined;
    body: unknown;
  }> = [];

  const liveServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push({
        path: req.url ?? "",
        token: req.headers["x-tokenmove-token"] as string | undefined,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
  });

  const hungServer = http.createServer(() => {
    // Intentionally never respond to verify bounded timeout.
  });

  await new Promise<void>((r) => liveServer.listen(0, "127.0.0.1", () => r()));
  await new Promise<void>((r) => hungServer.listen(0, "127.0.0.1", () => r()));

  try {
    const store = new TokenMoveStore(homeDir);
    const token = await store.ensureAuthToken();

    const liveAddr = liveServer.address();
    const hungAddr = hungServer.address();
    assert.ok(liveAddr && typeof liveAddr === "object");
    assert.ok(hungAddr && typeof hungAddr === "object");

    // Capture stdout/stderr during hook calls to verify zero bytes emitted.
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const origStdoutWrite = process.stdout.write.bind(process.stdout);
    const origStderrWrite = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: unknown) => {
      stdoutBytes += Buffer.byteLength(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown) => {
      stderrBytes += Buffer.byteLength(String(chunk));
      return true;
    }) as typeof process.stderr.write;

    try {
      let seenRedirect: RequestRedirect | undefined;
      await sendTaskStartSignal({
        port: liveAddr.port,
        homeDir,
        source: "claude",
        fetchImpl: (input, init) => {
          seenRedirect = init?.redirect;
          return globalThis.fetch(input, init);
        },
      });
      assert.equal(seenRedirect, "error");

      // Dead port fails open quickly without throwing.
      await sendTaskStartSignal({
        port: 1,
        homeDir,
        source: "claude",
        timeoutMs: 100,
      });

      // Hung server aborts within <= 500ms without throwing.
      const hungStart = Date.now();
      await sendTaskStartSignal({
        port: hungAddr.port,
        homeDir,
        source: "codex",
        timeoutMs: 120,
      });
      const hungElapsed = Date.now() - hungStart;
      assert.ok(hungElapsed < 500, `hung signal took ${hungElapsed}ms`);
    } finally {
      process.stdout.write = origStdoutWrite;
      process.stderr.write = origStderrWrite;
    }

    assert.equal(stdoutBytes, 0);
    assert.equal(stderrBytes, 0);
    assert.equal(received.length, 1);
    assert.equal(received[0]?.path, "/api/signals/task-start");
    assert.equal(received[0]?.token, token);
    assert.deepEqual(received[0]?.body, { source: "claude" });

    // Missing node binary / cli file in generated shell command exits 0 with 0 stdout/stderr bytes.
    const missingBinCmd = buildHookCommand(
      path.join(homeDir, "missing-node"),
      path.join(homeDir, "missing-cli.js"),
      "claude",
    );
    if (process.platform === "win32") {
      assert.ok(missingBinCmd.endsWith(`rem ${TOKENMOVE_HOOK_MARKER}`));
      const winShellRes = await new Promise<{
        exitCode: number | null;
        stdout: string;
        stderr: string;
      }>((resolve, reject) => {
        execFile(
          "cmd.exe",
          ["/d", "/c", missingBinCmd],
          { encoding: "utf8", timeout: 2_000, windowsHide: true },
          (error, stdout, stderr) => {
            if (error && typeof (error as { code?: unknown }).code !== "number") {
              reject(error);
              return;
            }
            resolve({
              exitCode: error ? Number((error as { code?: unknown }).code ?? 1) : 0,
              stdout,
              stderr,
            });
          },
        );
      });
      assert.equal(winShellRes.exitCode, 0);
      assert.equal(winShellRes.stdout, "");
      assert.equal(winShellRes.stderr, "");
    } else {
      assert.ok(missingBinCmd.endsWith(`# ${TOKENMOVE_HOOK_MARKER}`));
      const shellRes = await new Promise<{
        exitCode: number | null;
        stdout: string;
        stderr: string;
      }>((resolve, reject) => {
        execFile(
          "/bin/sh",
          ["-c", missingBinCmd],
          { encoding: "utf8", timeout: 2_000 },
          (error, stdout, stderr) => {
            if (error && typeof (error as { code?: unknown }).code !== "number") {
              reject(error);
              return;
            }
            resolve({
              exitCode: error ? Number((error as { code?: unknown }).code ?? 1) : 0,
              stdout,
              stderr,
            });
          },
        );
      });
      assert.equal(shellRes.exitCode, 0);
      assert.equal(shellRes.stdout, "");
      assert.equal(shellRes.stderr, "");

      // Hanging/spinning script wrapped with generated shell command is killed within ~1.5s, exiting 0 silently.
      const hangingScriptPath = path.join(homeDir, "hang.js");
      await fs.writeFile(
        hangingScriptPath,
        "setInterval(() => {}, 1000);\n",
        "utf8",
      );
      const hangingCmd = buildHookCommand(
        process.execPath,
        hangingScriptPath,
        "claude",
      );
      const hangStart = Date.now();
      const hangRes = await new Promise<{
        exitCode: number | null;
        stdout: string;
        stderr: string;
      }>((resolve, reject) => {
        execFile(
          "/bin/sh",
          ["-c", hangingCmd],
          { encoding: "utf8", timeout: 3_000 },
          (error, stdout, stderr) => {
            if (error && typeof (error as { code?: unknown }).code !== "number") {
              reject(error);
              return;
            }
            resolve({
              exitCode: error ? Number((error as { code?: unknown }).code ?? 1) : 0,
              stdout,
              stderr,
            });
          },
        );
      });
      const hangElapsed = Date.now() - hangStart;
      assert.equal(hangRes.exitCode, 0);
      assert.equal(hangRes.stdout, "");
      assert.equal(hangRes.stderr, "");
      assert.ok(hangElapsed < 2_500, `timeout shell command took ${hangElapsed}ms`);
    }

    // Pure merge / remove preserves unrelated keys and unrelated hooks mentioning tokenmove.
    const cmd = buildHookCommand(
      "/usr/local/bin/node",
      "/app/dist/src/cli.js",
      "claude",
    );
    assert.ok(cmd.includes("tokenmove:managed-hook:v1"));
    assert.equal(cmd.includes("--port"), false);
    const customPortCmd = buildHookCommand(
      "/usr/local/bin/node",
      "/app/dist/src/cli.js",
      "codex",
      5123,
    );
    assert.ok(customPortCmd.includes("--port 5123"));
    const defaultPortCmd = buildHookCommand(
      "/usr/local/bin/node",
      "/app/dist/src/cli.js",
      "claude",
      4193,
    );
    assert.equal(defaultPortCmd.includes("--port"), false);
    const entry = buildHookEntry("claude", cmd);
    assert.equal(entry.hooks[0]?.async, true);
    assert.equal(entry.hooks[0]?.timeout, 5);

    const existing = {
      model: "sonnet",
      hooks: {
        PreToolUse: [{ hooks: [{ type: "command", command: "echo pre" }] }],
        UserPromptSubmit: [
          {
            hooks: [
              {
                type: "command",
                command: "echo 'tokenmove hook signal custom user script'",
              },
              {
                type: "command",
                command: `echo 'foreign command' # ${TOKENMOVE_HOOK_MARKER}`,
              },
            ],
          },
        ],
      },
    };

    const mergedOnce = mergeHookConfig(existing, entry);
    const mergedTwice = mergeHookConfig(mergedOnce, entry);
    assert.deepEqual(mergedTwice, mergedOnce);

    const submitHooks = (mergedTwice.hooks as Record<string, unknown>)
      .UserPromptSubmit as unknown[];
    assert.equal(submitHooks.length, 2);
    assert.equal(mergedTwice.model, "sonnet");

    const removed = removeHookConfig(mergedTwice);
    assert.deepEqual(removed, existing);

    // Symlink target and custom file mode are preserved across install & uninstall.
    const realTarget = path.join(homeDir, "real-claude-settings.json");
    const symlinkPath = path.join(homeDir, "claude-settings.json");
    await fs.writeFile(
      realTarget,
      JSON.stringify({ permissions: { allow: ["Bash"] } }),
      { encoding: "utf8", mode: 0o600 },
    );
    if (process.platform !== "win32") {
      await fs.chmod(realTarget, 0o600);
    }
    let canCreateSymlinks = true;
    try {
      await fs.symlink(realTarget, symlinkPath);
    } catch (error: unknown) {
      if (
        process.platform === "win32" &&
        (error as NodeJS.ErrnoException | undefined)?.code === "EPERM"
      ) {
        canCreateSymlinks = false;
      } else {
        throw error;
      }
    }

    if (canCreateSymlinks) {
      await installClientHook("claude", {
        targetPath: symlinkPath,
        cliPath: "/app/dist/src/cli.js",
        nodePath: "/usr/local/bin/node",
      });

      const linkStatAfterInstall = await fs.lstat(symlinkPath);
      assert.equal(linkStatAfterInstall.isSymbolicLink(), true);
      if (process.platform !== "win32") {
        const realStatAfterInstall = await fs.stat(realTarget);
        assert.equal(realStatAfterInstall.mode & 0o777, 0o600);
      }

      const afterInstall = JSON.parse(await fs.readFile(symlinkPath, "utf8")) as {
        permissions: { allow: string[] };
        hooks: { UserPromptSubmit: unknown[] };
      };
      assert.deepEqual(afterInstall.permissions.allow, ["Bash"]);
      assert.equal(afterInstall.hooks.UserPromptSubmit.length, 1);

      const uninstallRes = await uninstallClientHook("claude", {
        targetPath: symlinkPath,
      });
      assert.equal(uninstallRes.changed, true);
      const linkStatAfterUninstall = await fs.lstat(symlinkPath);
      assert.equal(linkStatAfterUninstall.isSymbolicLink(), true);
      if (process.platform !== "win32") {
        const realStatAfterUninstall = await fs.stat(realTarget);
        assert.equal(realStatAfterUninstall.mode & 0o777, 0o600);
      }

      const afterUninstall = JSON.parse(
        await fs.readFile(symlinkPath, "utf8"),
      ) as Record<string, unknown>;
      assert.deepEqual(afterUninstall, { permissions: { allow: ["Bash"] } });

      // Multi-hop dangling symlink chain a -> b -> missing_c creates missing_c while preserving BOTH a and b as symlinks.
      const chainC = path.join(homeDir, "chain-missing-c.json");
      const chainB = path.join(homeDir, "chain-b.json");
      const chainA = path.join(homeDir, "chain-a.json");
      await fs.symlink(chainC, chainB);
      await fs.symlink(chainB, chainA);

      await installClientHook("codex", {
        targetPath: chainA,
        cliPath: "/app/dist/src/cli.js",
        nodePath: "/usr/local/bin/node",
      });

      assert.equal((await fs.lstat(chainA)).isSymbolicLink(), true);
      assert.equal((await fs.lstat(chainB)).isSymbolicLink(), true);
      assert.equal((await fs.lstat(chainC)).isFile(), true);
      const chainInstalled = JSON.parse(await fs.readFile(chainC, "utf8")) as {
        hooks: { UserPromptSubmit: unknown[] };
      };
      assert.equal(chainInstalled.hooks.UserPromptSubmit.length, 1);

      const chainUninstall = await uninstallClientHook("codex", {
        targetPath: chainA,
      });
      assert.equal(chainUninstall.changed, true);
      assert.equal((await fs.lstat(chainA)).isSymbolicLink(), true);
      assert.equal((await fs.lstat(chainB)).isSymbolicLink(), true);
      assert.deepEqual(
        JSON.parse(await fs.readFile(chainC, "utf8")),
        {},
      );

      // POSIX component-by-component symlink resolution:
      // alias -> real/deep and real/deep/settings.json -> ../settings.json resolves to real/settings.json, NOT <parent-of-alias>/settings.json.
      const posixDir = path.join(homeDir, "posix-sym");
      const realDir = path.join(posixDir, "real");
      const realDeepDir = path.join(realDir, "deep");
      await fs.mkdir(realDeepDir, { recursive: true });
      const realSettingsPath = path.join(realDir, "settings.json");
      const wrongParentSettingsPath = path.join(posixDir, "settings.json");
      await fs.writeFile(
        realSettingsPath,
        JSON.stringify({ permissions: { allow: ["Read"] } }),
        "utf8",
      );
      await fs.symlink(path.join("..", "settings.json"), path.join(realDeepDir, "settings.json"));
      await fs.symlink(path.join("real", "deep"), path.join(posixDir, "alias"));

      const aliasSettingsPath = path.join(posixDir, "alias", "settings.json");
      await installClientHook("claude", {
        targetPath: aliasSettingsPath,
        cliPath: "/app/dist/src/cli.js",
        nodePath: "/usr/local/bin/node",
      });

      const realAfterInstall = JSON.parse(await fs.readFile(realSettingsPath, "utf8")) as {
        permissions: { allow: string[] };
        hooks: { UserPromptSubmit: unknown[] };
      };
      assert.deepEqual(realAfterInstall.permissions.allow, ["Read"]);
      assert.equal(realAfterInstall.hooks.UserPromptSubmit.length, 1);
      await assert.rejects(() => fs.lstat(wrongParentSettingsPath), { code: "ENOENT" });

      const posixUninstall = await uninstallClientHook("claude", {
        targetPath: aliasSettingsPath,
      });
      assert.equal(posixUninstall.changed, true);
      assert.deepEqual(
        JSON.parse(await fs.readFile(realSettingsPath, "utf8")),
        { permissions: { allow: ["Read"] } },
      );
      await assert.rejects(() => fs.lstat(wrongParentSettingsPath), { code: "ENOENT" });

      // Dangling symlink with missing-dir/.. MUST reject and never resolve to existing settings.json.
      const dotDotDir = path.join(homeDir, "dotdot-escape");
      await fs.mkdir(dotDotDir, { recursive: true });
      const guardedSettingsPath = path.join(dotDotDir, "settings.json");
      const originalContent = `${JSON.stringify({ permissions: { allow: ["Bash"] }, hooks: { PreToolUse: [] } })}\n`;
      await fs.writeFile(guardedSettingsPath, originalContent, {
        encoding: "utf8",
        mode: 0o600,
      });
      if (process.platform !== "win32") {
        await fs.chmod(guardedSettingsPath, 0o600);
      }
      const brokenSymlinkPath = path.join(dotDotDir, "broken.json");
      await fs.symlink(
        ["missing-dir", "..", "settings.json"].join(path.sep),
        brokenSymlinkPath,
      );

      await assert.rejects(
        () =>
          installClientHook("claude", {
            targetPath: brokenSymlinkPath,
            cliPath: "/app/dist/src/cli.js",
            nodePath: "/usr/local/bin/node",
          }),
        /non-existent directory/i,
      );
      assert.equal(await fs.readFile(guardedSettingsPath, "utf8"), originalContent);
      if (process.platform !== "win32") {
        assert.equal((await fs.stat(guardedSettingsPath)).mode & 0o777, 0o600);
      }
    }

    void createInitialState;
  } finally {
    liveServer.closeAllConnections();
    hungServer.closeAllConnections();
    await new Promise<void>((r) => liveServer.close(() => r()));
    await new Promise<void>((r) => hungServer.close(() => r()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("saveConfigPatch, loadConfig consistency rules, raw config rollback, and hasLiveDaemonLock", async () => {
  const homeDir = await makeTempDir("tokenmove-cfg-patch-");
  try {
    // Seed config with unrelated custom key + port.
    await fs.writeFile(
      path.join(homeDir, "config.json"),
      JSON.stringify({ daemonPort: 4555, customNote: "keep-me" }),
      "utf8",
    );

    // saveConfigPatch preserves unrelated keys and enforces 0600 permissions.
    const patched = await saveConfigPatch(homeDir, {
      triggerMode: "interval",
      intervalMs: 30 * 60_000,
    });
    assert.equal(patched.daemonPort, 4555);
    assert.equal(patched.triggerMode, "interval");
    assert.equal(patched.intervalMs, 30 * 60_000);

    const cfgPath = path.join(homeDir, "config.json");
    const cfgStat = await fs.stat(cfgPath);
    if (process.platform !== "win32") {
      assert.equal(cfgStat.mode & 0o777, 0o600);
    }
    const rawSaved = JSON.parse(await fs.readFile(cfgPath, "utf8")) as Record<
      string,
      unknown
    >;
    assert.equal(rawSaved.customNote, "keep-me");

    // Consistency: omitted triggerMode + positive intervalMs -> defaults to hybrid and clamps intervalMs.
    await fs.writeFile(
      cfgPath,
      JSON.stringify({ intervalMs: 200 }),
      "utf8",
    );
    const hybridInferred = loadConfig(homeDir);
    assert.equal(hybridInferred.triggerMode, "hybrid");
    assert.equal(hybridInferred.intervalMs, 1_000);

    // Consistency: interval/hybrid mode with null or 0 intervalMs -> defaults to DEFAULT_INTERVAL_MS.
    await fs.writeFile(
      cfgPath,
      JSON.stringify({ triggerMode: "interval", intervalMs: 0 }),
      "utf8",
    );
    const intervalDefaulted = loadConfig(homeDir);
    assert.equal(intervalDefaulted.triggerMode, "interval");
    assert.equal(intervalDefaulted.intervalMs, DEFAULT_INTERVAL_MS);

    // readRawConfigText + restoreRawConfigText round-trip and null removal.
    const beforeRaw = await readRawConfigText(homeDir);
    assert.ok(beforeRaw !== null);
    await saveConfigPatch(homeDir, { triggerMode: "token", intervalMs: null });
    assert.equal(loadConfig(homeDir).triggerMode, "token");
    await restoreRawConfigText(homeDir, beforeRaw);
    assert.equal(loadConfig(homeDir).triggerMode, "interval");

    await restoreRawConfigText(homeDir, null);
    assert.equal(await readRawConfigText(homeDir), null);

    // hasLiveDaemonLock detects missing, live, and dead-PID lock files.
    assert.deepEqual(await hasLiveDaemonLock(homeDir), {
      locked: false,
      holderPid: null,
    });

    const store = new TokenMoveStore(homeDir);
    const lock = await store.acquireDaemonLock();
    assert.deepEqual(await hasLiveDaemonLock(homeDir), {
      locked: true,
      holderPid: process.pid,
    });
    await lock.release();
    assert.deepEqual(await hasLiveDaemonLock(homeDir), {
      locked: false,
      holderPid: null,
    });

    const deadChild = spawn(process.execPath, ["-e", "process.exit(0)"]);
    const deadPid = deadChild.pid;
    assert.ok(typeof deadPid === "number" && deadPid > 0);
    await new Promise<void>((resolve) => deadChild.once("exit", () => resolve()));
    await fs.writeFile(
      store.lockPath,
      JSON.stringify({ pid: deadPid, startedAtMs: Date.now(), token: "dead" }),
      "utf8",
    );
    assert.deepEqual(await hasLiveDaemonLock(homeDir), {
      locked: false,
      holderPid: null,
    });

    // stageConfigPatch writes temp file without mutating config.json until commit(), and cleans up on abort().
    await saveConfigPatch(homeDir, { triggerMode: "token", intervalMs: null });
    const stagedAbort = await stageConfigPatch(homeDir, {
      triggerMode: "interval",
      intervalMs: 15 * 60_000,
    });
    assert.equal(loadConfig(homeDir).triggerMode, "token");
    await stagedAbort.abort();
    const afterAbortFiles = await fs.readdir(homeDir);
    assert.equal(
      afterAbortFiles.some((name) => name.startsWith(".config.json.staged.")),
      false,
    );
    assert.equal(loadConfig(homeDir).triggerMode, "token");

    const stagedCommit = await stageConfigPatch(homeDir, {
      triggerMode: "hybrid",
      intervalMs: 20 * 60_000,
    });
    await stagedCommit.commit();
    assert.equal(loadConfig(homeDir).triggerMode, "hybrid");
    assert.equal(loadConfig(homeDir).intervalMs, 20 * 60_000);

    // NEW MEDIUM-B / Wave 3 Item 6: stageConfigPatch, loadConfigStrict, readConfigSettingsTxId propagate non-ENOENT read errors (e.g. EISDIR).
    await fs.rm(cfgPath, { force: true });
    assert.deepEqual(await loadConfigStrict(homeDir), DEFAULT_CONFIG);
    assert.equal(await readConfigSettingsTxId(homeDir), null);
    await fs.mkdir(cfgPath);
    await assert.rejects(
      () => stageConfigPatch(homeDir, { triggerMode: "interval", intervalMs: 10 * 60_000 }),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "EISDIR",
    );
    await assert.rejects(
      () => loadConfigStrict(homeDir),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "EISDIR",
    );
    await assert.rejects(
      () => readConfigSettingsTxId(homeDir),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "EISDIR",
    );
    await fs.rmdir(cfgPath);

    const stagedWithTx = await stageConfigPatch(homeDir, {
      triggerMode: "interval",
      intervalMs: 25 * 60_000,
      settingsTxId: "tx-cfg-1",
    });
    await stagedWithTx.commit();
    assert.equal(await readConfigSettingsTxId(homeDir), "tx-cfg-1");
    assert.equal((await loadConfigStrict(homeDir)).intervalMs, 25 * 60_000);

    // Wave 3 Items 2, 3, 4, 5: txId-based prepareStateRollback + recoverPendingStateRollback.
    const rollbackStore = new TokenMoveStore(homeDir);
    await fs.rm(rollbackStore.statePath, { force: true });
    const noPrevRollback = await rollbackStore.prepareStateRollback("tx-no-prev");
    assert.equal(noPrevRollback.hadPreviousState, false);
    const freshState = await rollbackStore.loadState(10_000, "gateway-only");
    await rollbackStore.saveState({ ...freshState, activeIntervalElapsedMs: 123_000 });
    await noPrevRollback.restore();
    await assert.rejects(
      () => fs.stat(rollbackStore.statePath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackMetaPath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );

    // Uncommitted crash when hadPreviousState === false removes uncommitted state.json and marker.
    const noPrevCrash = await rollbackStore.prepareStateRollback("tx-no-prev-crash");
    assert.equal(noPrevCrash.hadPreviousState, false);
    await rollbackStore.saveState({ ...freshState, activeIntervalElapsedMs: 77_000 });
    assert.equal(await rollbackStore.recoverPendingStateRollback("tx-other"), true);
    await assert.rejects(
      () => fs.stat(rollbackStore.statePath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackMetaPath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );

    const prevState = {
      ...freshState,
      activeIntervalElapsedMs: 99_000,
      scheduleTriggerMode: "interval" as const,
      scheduleIntervalMs: 30 * 60_000,
    };
    await rollbackStore.saveState(prevState);
    const prevStat = await fs.stat(rollbackStore.statePath);
    const prepared = await rollbackStore.prepareStateRollback("tx-crash-before-cfg");
    assert.equal(prepared.hadPreviousState, true);
    const rbStat = await fs.stat(rollbackStore.rollbackStatePath);
    assert.equal(rbStat.ino, prevStat.ino);

    // Item 4: refuse to overwrite an unresolved pending rollback transaction.
    await assert.rejects(
      () => rollbackStore.prepareStateRollback("tx-overlapping"),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "EEXIST",
    );
    assert.equal((await fs.stat(rollbackStore.rollbackStatePath)).ino, prevStat.ino);

    await rollbackStore.saveState({
      ...prevState,
      activeIntervalElapsedMs: 0,
      scheduleTriggerMode: "hybrid",
      scheduleIntervalMs: 15 * 60_000,
    });

    // Item 5: non-ENOENT read error on rollbackStatePath propagates WITHOUT deleting backup.
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      await fs.chmod(rollbackStore.rollbackStatePath, 0o000);
      try {
        await assert.rejects(
          () => rollbackStore.recoverPendingStateRollback("tx-old"),
          (err: unknown) => (err as NodeJS.ErrnoException)?.code === "EACCES",
        );
        // Both backup files remain intact!
        await fs.lstat(rollbackStore.rollbackStatePath);
        await fs.lstat(rollbackStore.rollbackMetaPath);
      } finally {
        await fs.chmod(rollbackStore.rollbackStatePath, 0o600);
      }
    }

    // Item 2: Simulate crash before config.json committed (txId mismatch): startup recovers old state!
    assert.equal(
      await rollbackStore.recoverPendingStateRollback("tx-old"),
      true,
    );
    assert.equal((await rollbackStore.loadState(20_000)).activeIntervalElapsedMs, 99_000);
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackStatePath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackMetaPath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );

    // Item 3: POSIX same-inode rename no-op (state.json NOT replaced before restore() or recovery).
    const sameInodeBefore = (await fs.stat(rollbackStore.statePath)).ino;
    const sameInodeRb = await rollbackStore.prepareStateRollback("tx-same-inode-restore");
    await sameInodeRb.restore();
    assert.equal((await fs.stat(rollbackStore.statePath)).ino, sameInodeBefore);
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackStatePath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackMetaPath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );

    await rollbackStore.prepareStateRollback("tx-same-inode-recover");
    assert.equal(await rollbackStore.recoverPendingStateRollback(null), true);
    assert.equal((await fs.stat(rollbackStore.statePath)).ino, sameInodeBefore);
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackStatePath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackMetaPath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );

    // Simulate crash AFTER config.json committed (txId matches): startup keeps new state and discards backup!
    const prepared2 = await rollbackStore.prepareStateRollback("tx-committed");
    await rollbackStore.saveState({
      ...prevState,
      activeIntervalElapsedMs: 0,
      scheduleTriggerMode: "hybrid",
      scheduleIntervalMs: 15 * 60_000,
    });
    assert.equal(
      await rollbackStore.recoverPendingStateRollback("tx-committed"),
      false,
    );
    assert.equal((await rollbackStore.loadState(20_000)).activeIntervalElapsedMs, 0);
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackStatePath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackMetaPath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );
    await prepared2.discard();

    // Concurrent direct prepareStateRollback callers: exactly 1 winner, 1 EEXIST, and loser never unlinks winner's backup.
    const raceStateIno = (await fs.stat(rollbackStore.statePath)).ino;
    const rbRace = await Promise.allSettled([
      rollbackStore.prepareStateRollback("tx-concurrent-1"),
      rollbackStore.prepareStateRollback("tx-concurrent-2"),
    ]);
    const rbWinners = rbRace.filter((r) => r.status === "fulfilled");
    const rbLosers = rbRace.filter((r) => r.status === "rejected");
    assert.equal(rbWinners.length, 1);
    assert.equal(rbLosers.length, 1);
    assert.equal(
      (rbLosers[0]?.reason as NodeJS.ErrnoException | undefined)?.code,
      "EEXIST",
    );
    assert.equal((await fs.stat(rollbackStore.rollbackStatePath)).ino, raceStateIno);
    const metaJson = JSON.parse(
      await fs.readFile(rollbackStore.rollbackMetaPath, "utf8"),
    ) as { txId: string; state: string; hadPreviousState: boolean };
    assert.equal(metaJson.txId, rbWinners[0]!.value.txId);
    assert.equal(metaJson.state, "armed");
    assert.equal(metaJson.hadPreviousState, true);
    await rbWinners[0]!.value.discard();

    // Crash during "preparing" stage leaves state.json untouched and cleans up marker.
    await fs.writeFile(
      rollbackStore.rollbackMetaPath,
      JSON.stringify({ txId: "tx-prep-crash", state: "preparing" }),
      "utf8",
    );
    assert.equal(await rollbackStore.recoverPendingStateRollback(null), false);
    assert.equal((await fs.stat(rollbackStore.statePath)).ino, raceStateIno);
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackMetaPath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );

    // Missing marker never unlinks an unowned rollbackStatePath.
    await fs.link(rollbackStore.statePath, rollbackStore.rollbackStatePath);
    assert.equal(await rollbackStore.recoverPendingStateRollback(null), false);
    assert.equal((await fs.stat(rollbackStore.rollbackStatePath)).ino, raceStateIno);
    await fs.unlink(rollbackStore.rollbackStatePath);

    // Retry recovery when rollbackStatePath was already renamed (ENOENT) syncs dir and cleans marker.
    await fs.writeFile(
      rollbackStore.rollbackMetaPath,
      JSON.stringify({ txId: "tx-already-renamed", state: "armed", hadPreviousState: true }),
      "utf8",
    );
    assert.equal(await rollbackStore.recoverPendingStateRollback(null), false);
    assert.equal((await fs.stat(rollbackStore.statePath)).ino, raceStateIno);
    await assert.rejects(
      () => fs.stat(rollbackStore.rollbackMetaPath),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
    );
  } finally {
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});
