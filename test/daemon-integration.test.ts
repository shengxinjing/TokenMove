import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ActivityDetector } from "../src/daemon/activity.js";
import { loadConfig, stageConfigPatch } from "../src/daemon/config.js";
import { startTokenMoveDaemon } from "../src/daemon/daemon.js";
import { MagpieClient } from "../src/daemon/magpie.js";
import type { DueNotificationPayload, Notifier } from "../src/daemon/notifier.js";
import { DaemonLockError, TokenMoveStore } from "../src/daemon/store.js";
import type { MagpieChangePage, PersistedState } from "../src/daemon/types.js";

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function getUnusedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const port = addr.port;
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  return port;
}

function rawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

test("daemon integration: full closed loop from cursor=now anchor through DUE, snooze, restart, and idempotent complete", async () => {
  const homeDir = await makeTempDir("tokenmove-int-loop-");
  const seenCursors: string[] = [];
  let nowCursorValue = "cur-now-1";
  let expiredCursor: string | null = null;
  const pageMap = new Map<string, MagpieChangePage>();

  const mockMagpie = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cursor = url.searchParams.get("cursor") ?? "";
    seenCursors.push(cursor);

    if (cursor === "now") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: nowCursorValue,
          has_more: false,
        }),
      );
      return;
    }

    if (expiredCursor !== null && cursor === expiredCursor) {
      res.writeHead(410, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { code: "cursor_expired", message: "Cursor expired" },
        }),
      );
      return;
    }

    const page = pageMap.get(cursor) ?? {
      rows: [],
      deleted: [],
      next_cursor: cursor,
      has_more: false,
    };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(page));
  });

  await new Promise<void>((resolve) => {
    mockMagpie.listen(0, "127.0.0.1", () => resolve());
  });

  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");
  const magpieUrl = `http://127.0.0.1:${magpieAddr.port}`;

  let currentNowMs = 1_700_000_000_000;
  let breakSeq = 0;
  const notifications: DueNotificationPayload[] = [];

  const mockActivity: ActivityDetector = {
    async check() {
      return { locked: false, idleMs: 100, active: true };
    },
  };

  const mockNotifier: Notifier = {
    async notifyDue(payload) {
      notifications.push(payload);
      return { delivered: true, channel: "native" };
    },
  };

  const daemon = await startTokenMoveDaemon({
    homeDir,
    config: {
      daemonPort: 0,
      magpieBaseUrl: magpieUrl,
      triggerMode: "token",
      thresholdTokens: 30_000,
    },
    now: () => currentNowMs,
    generateBreakId: () => `brk-loop-${++breakSeq}`,
    magpieClient: new MagpieClient({ baseUrl: magpieUrl }),
    activityDetector: mockActivity,
    notifier: mockNotifier,
    enablePolling: false,
  });

  let daemon2: Awaited<ReturnType<typeof startTokenMoveDaemon>> | null = null;

  try {
    // 1. Anchor cursor=now (ignores any pre-existing historical rows).
    await daemon.pollOnce();
    assert.deepEqual(seenCursors, ["now"]);
    const afterAnchor = await daemon.getStatus();
    assert.equal(afterAnchor.phase, "CHARGING");
    assert.equal(afterAnchor.virtualTokens, 0);

    // 2. Open active window via POST /api/signals/task-start with X-TokenMove-Token.
    const taskStartRes = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.equal(taskStartRes.status, 200);
    assert.deepEqual(JSON.parse(taskStartRes.body), {
      ok: true,
      notified: false,
    });

    // 3. First poll: duplicate row initial value + ignored cache_read + ignored non-gateway row.
    currentNowMs += 5_000;
    pageMap.set("cur-now-1", {
      rows: [
        {
          id: "row-dup",
          origin: "gateway",
          out: 5_000,
          cache_read: 500_000,
          t: new Date(currentNowMs - 1_000).toISOString(),
        },
        {
          id: "row-nongw",
          origin: "direct",
          out: 900_000,
          t: new Date(currentNowMs - 1_000).toISOString(),
        },
      ],
      deleted: [],
      next_cursor: "cur-2",
      has_more: false,
    });
    await daemon.pollOnce();

    const midStatus = await daemon.getStatus();
    assert.equal(midStatus.phase, "CHARGING");
    assert.equal(midStatus.virtualTokens, 5_000);

    // 4. Multi-page poll: duplicate upsert + 2M-token burst -> DUE capped at 100%, 1 notification.
    currentNowMs += 5_000;
    pageMap.set("cur-2", {
      rows: [
        {
          id: "row-dup",
          origin: "gateway",
          out: 10_000,
          cache_read: 200_000,
          t: new Date(currentNowMs - 1_000).toISOString(),
        },
      ],
      deleted: [],
      next_cursor: "cur-3",
      has_more: true,
    });
    pageMap.set("cur-3", {
      rows: [
        {
          id: "row-burst",
          origin: "gateway",
          out: 2_000_000,
          t: new Date(currentNowMs - 500).toISOString(),
        },
      ],
      deleted: [],
      next_cursor: "cur-4",
      has_more: false,
    });
    await daemon.pollOnce();

    const dueStatus = await daemon.getStatus();
    assert.equal(dueStatus.phase, "DUE");
    assert.equal(dueStatus.percent, 100);
    assert.equal(dueStatus.virtualTokens, 30_000);
    assert.equal(dueStatus.activeBreakId, "brk-loop-1");
    assert.equal(notifications.length, 1);

    // 5. Five rapid task-start signals are throttled -> still 1 notification.
    for (let i = 0; i < 5; i += 1) {
      currentNowMs += 1_000;
      const rapidRes = await rawHttpRequest({
        port: daemon.port,
        method: "POST",
        path: "/api/signals/task-start",
        headers: {
          Host: `127.0.0.1:${daemon.port}`,
          "Content-Type": "application/json",
          "X-TokenMove-Token": daemon.authToken,
        },
        body: JSON.stringify({ source: "claude" }),
      });
      assert.equal(rapidRes.status, 200);
      assert.deepEqual(JSON.parse(rapidRes.body), {
        ok: true,
        notified: false,
      });
    }
    assert.equal(notifications.length, 1);

    // 6. Snooze via X-TokenMove-Token and via same-origin browser Origin.
    currentNowMs += 2_000;
    const tokenSnoozeRes = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/snooze",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ minutes: 10 }),
    });
    assert.equal(tokenSnoozeRes.status, 200);
    const tokenSnoozeBody = JSON.parse(tokenSnoozeRes.body) as {
      ok: boolean;
      phase: string;
      snoozedUntilMs: number;
    };
    assert.equal(tokenSnoozeBody.ok, true);
    assert.equal(tokenSnoozeBody.phase, "SNOOZED");

    currentNowMs += 1_000;
    const browserSnoozeRes = await fetch(`${daemon.url}/api/snooze`, {
      method: "POST",
      headers: {
        Origin: daemon.url,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ minutes: 15 }),
    });
    assert.equal(browserSnoozeRes.status, 200);
    const browserSnoozeBody = (await browserSnoozeRes.json()) as {
      ok: boolean;
      phase: string;
      snoozedUntilMs: number;
    };
    assert.equal(browserSnoozeBody.ok, true);
    assert.equal(browserSnoozeBody.phase, "SNOOZED");
    assert.equal(browserSnoozeBody.snoozedUntilMs, currentNowMs + 15 * 60_000);

    // 7. Restart daemon on same TOKENMOVE_HOME and verify persisted SNOOZED + activeBreakId + cursor.
    await daemon.stop();

    daemon2 = await startTokenMoveDaemon({
      homeDir,
      config: {
        daemonPort: 0,
        magpieBaseUrl: magpieUrl,
        triggerMode: "token",
        thresholdTokens: 30_000,
      },
      now: () => currentNowMs,
      generateBreakId: () => `brk-loop-${++breakSeq}`,
      magpieClient: new MagpieClient({ baseUrl: magpieUrl }),
      activityDetector: mockActivity,
      notifier: mockNotifier,
      enablePolling: false,
    });

    const restartedStatus = await daemon2.getStatus();
    assert.equal(restartedStatus.phase, "SNOOZED");
    assert.equal(restartedStatus.activeBreakId, "brk-loop-1");

    const store = new TokenMoveStore(homeDir);
    const persisted = await store.loadState(currentNowMs, "gateway-only");
    assert.equal(persisted.cursor, "cur-4");
    assert.equal(persisted.activeBreakId, "brk-loop-1");
    assert.equal(persisted.phase, "SNOOZED");

    // 8. Stale breakId returns 409.
    const staleCompleteRes = await fetch(
      `${daemon2.url}/api/breaks/stale-break-id/complete`,
      {
        method: "POST",
        headers: { Origin: daemon2.url },
      },
    );
    assert.equal(staleCompleteRes.status, 409);

    // 9. Valid breakId returns 200 alreadyCompleted: false and enters COOLDOWN.
    const validCompleteRes = await fetch(
      `${daemon2.url}/api/breaks/brk-loop-1/complete`,
      {
        method: "POST",
        headers: { Origin: daemon2.url },
      },
    );
    assert.equal(validCompleteRes.status, 200);
    const validCompleteBody = (await validCompleteRes.json()) as {
      ok: boolean;
      alreadyCompleted: boolean;
      phase: string;
    };
    assert.equal(validCompleteBody.ok, true);
    assert.equal(validCompleteBody.alreadyCompleted, false);
    assert.equal(validCompleteBody.phase, "COOLDOWN");

    // 10. Repeat completion is idempotent: 200 alreadyCompleted: true.
    const repeatCompleteRes = await fetch(
      `${daemon2.url}/api/breaks/brk-loop-1/complete`,
      {
        method: "POST",
        headers: { Origin: daemon2.url },
      },
    );
    assert.equal(repeatCompleteRes.status, 200);
    const repeatCompleteBody = (await repeatCompleteRes.json()) as {
      ok: boolean;
      alreadyCompleted: boolean;
      phase: string;
    };
    assert.equal(repeatCompleteBody.ok, true);
    assert.equal(repeatCompleteBody.alreadyCompleted, true);
    assert.equal(repeatCompleteBody.phase, "COOLDOWN");

    assert.equal(seenCursors.includes("start"), false);
  } finally {
    if (daemon2) {
      await daemon2.stop();
    } else {
      await daemon.stop();
    }
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration: Magpie 410 cursor-expired preserves DUE state, re-anchors to cursor=now, and records coverageGap", async () => {
  const homeDir = await makeTempDir("tokenmove-int-410-");
  const seenCursors: string[] = [];

  const mockMagpie = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cursor = url.searchParams.get("cursor") ?? "";
    seenCursors.push(cursor);

    if (cursor === "now") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: "cur-reanchored-now",
          has_more: false,
        }),
      );
      return;
    }

    res.writeHead(410, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        error: { code: "cursor_expired", message: "Cursor expired" },
      }),
    );
  });

  await new Promise<void>((resolve) => {
    mockMagpie.listen(0, "127.0.0.1", () => resolve());
  });

  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");
  const magpieUrl = `http://127.0.0.1:${magpieAddr.port}`;

  const store = new TokenMoveStore(homeDir);
  await store.saveState({
    version: 1,
    phase: "DUE",
    cursor: "cur-expired-1",
    originPolicy: "gateway-only",
    cycleLedger: {},
    cycleTokens: 30_000,
    activeBreakId: "brk-due-410",
    completedBreaks: {},
    activeWindowStartedAtMs: 1_700_000_000_000,
    activeWindowUntilMs: 1_700_000_900_000,
    cycleStartedAtMs: 1_699_999_000_000,
    cycleGeneration: 0,
    activeAttemptId: null,
    cancelledAttemptIds: [],
    exercisingUntilMs: null,
    dueSinceMs: 1_700_000_000_000,
    snoozedUntilMs: null,
    cooldownUntilMs: null,
    lastNotifiedAtMs: 1_700_000_000_000,
    activeIntervalElapsedMs: 0,
    lastIntervalSampleAtMs: null,
    scheduleTriggerMode: null,
    scheduleIntervalMs: null,
    coverageGaps: [],
    stats: { completedCount: 0, snoozedCount: 0, notifiedCount: 1 },
    updatedAtMs: 1_700_000_000_000,
  });

  const currentNowMs = 1_700_000_010_000;
  const daemon = await startTokenMoveDaemon({
    homeDir,
    config: {
      daemonPort: 0,
      magpieBaseUrl: magpieUrl,
      triggerMode: "token",
    },
    now: () => currentNowMs,
    magpieClient: new MagpieClient({ baseUrl: magpieUrl }),
    activityDetector: {
      async check() {
        return { locked: false, idleMs: 0, active: true };
      },
    },
    notifier: {
      async notifyDue() {
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    await daemon.pollOnce();

    const status = await daemon.getStatus();
    assert.equal(status.phase, "DUE");
    assert.equal(status.activeBreakId, "brk-due-410");
    assert.equal(status.coverageGaps?.length, 1);
    assert.deepEqual(status.coverageGaps?.[0], {
      atMs: currentNowMs,
      reason: "cursor_expired (HTTP 410)",
    });

    const persisted = await store.loadState(currentNowMs, "gateway-only");
    assert.equal(persisted.cursor, "cur-reanchored-now");
    assert.equal(persisted.phase, "DUE");
    assert.equal(persisted.activeBreakId, "brk-due-410");

    assert.equal(seenCursors.includes("start"), false);
    assert.deepEqual(seenCursors, ["cur-expired-1", "now"]);
  } finally {
    await daemon.stop();
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration: enforces security checks on daemon endpoints", async () => {
  const homeDir = await makeTempDir("tokenmove-int-sec-");
  const daemon = await startTokenMoveDaemon({
    homeDir,
    config: { daemonPort: 0 },
    activityDetector: {
      async check() {
        return { locked: false, idleMs: 0, active: true };
      },
    },
    notifier: {
      async notifyDue() {
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // Browser cross-origin POST /api/signals/task-start -> 403
    const crossOriginTaskStart = await fetch(
      `${daemon.url}/api/signals/task-start`,
      {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "Content-Type": "application/json",
          "X-TokenMove-Token": daemon.authToken,
        },
        body: JSON.stringify({ source: "claude" }),
      },
    );
    assert.equal(crossOriginTaskStart.status, 403);

    // Even same-origin browser Origin on /api/signals/task-start -> 403
    const sameOriginTaskStart = await fetch(
      `${daemon.url}/api/signals/task-start`,
      {
        method: "POST",
        headers: {
          Origin: daemon.url,
          "Content-Type": "application/json",
          "X-TokenMove-Token": daemon.authToken,
        },
        body: JSON.stringify({ source: "claude" }),
      },
    );
    assert.equal(sameOriginTaskStart.status, 403);

    // Missing X-TokenMove-Token -> 403
    const missingToken = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.equal(missingToken.status, 403);

    // Wrong X-TokenMove-Token -> 403
    const wrongToken = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": "wrong-token",
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.equal(wrongToken.status, 403);

    // Cross-origin snooze -> 403
    const crossOriginSnooze = await fetch(`${daemon.url}/api/snooze`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(crossOriginSnooze.status, 403);
  } finally {
    await daemon.stop();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("CLI subprocess: hook signal fails open with zero stdout/stderr, exitCode 0, and bounded latency", async () => {
  const homeDir = await makeTempDir("tokenmove-int-cli-");
  try {
    const unusedPort = await getUnusedPort();
    const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));
    const startedAt = Date.now();

    const result = await new Promise<{
      exitCode: number | null;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      execFile(
        process.execPath,
        [cliPath, "hook", "signal", "--source", "claude", "--port", String(unusedPort)],
        {
          env: {
            ...process.env,
            TOKENMOVE_HOME: homeDir,
          },
          timeout: 2_000,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error && typeof (error as { code?: unknown }).code !== "number") {
            reject(error);
            return;
          }
          const exitCode = error
            ? Number((error as { code?: unknown }).code ?? 1)
            : 0;
          resolve({ exitCode, stdout, stderr });
        },
      );
    });

    const elapsedMs = Date.now() - startedAt;
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.ok(elapsedMs < 2_000, `hook signal subprocess took ${elapsedMs}ms`);
  } finally {
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration: transactional saveState ENOSPC rollback on completeBreak and pollOnce, plus single-writer ELOCKED", async () => {
  const homeDir = await makeTempDir("tokenmove-int-tx-");
  let failNextSave = false;

  class FailingStore extends TokenMoveStore {
    override async saveState(state: PersistedState): Promise<void> {
      if (failNextSave) {
        const err = new Error("ENOSPC: no space left on device") as NodeJS.ErrnoException;
        err.code = "ENOSPC";
        throw err;
      }
      await super.saveState(state);
    }
  }

  const store = new FailingStore(homeDir);
  const nowMs = 1_700_000_000_000;
  await store.saveState({
    version: 1,
    phase: "DUE",
    cursor: "cur-1",
    originPolicy: "gateway-only",
    cycleLedger: {},
    cycleTokens: 30_000,
    activeBreakId: "brk-tx-1",
    completedBreaks: {},
    activeWindowStartedAtMs: nowMs - 10_000,
    activeWindowUntilMs: nowMs + 60_000,
    cycleStartedAtMs: nowMs - 60_000,
    cycleGeneration: 0,
    activeAttemptId: null,
    cancelledAttemptIds: [],
    exercisingUntilMs: null,
    dueSinceMs: nowMs - 5_000,
    snoozedUntilMs: null,
    cooldownUntilMs: null,
    lastNotifiedAtMs: nowMs - 5_000,
    activeIntervalElapsedMs: 0,
    lastIntervalSampleAtMs: null,
    scheduleTriggerMode: null,
    scheduleIntervalMs: null,
    coverageGaps: [],
    stats: { completedCount: 0, snoozedCount: 0, notifiedCount: 1 },
    updatedAtMs: nowMs - 5_000,
  });

  const mockMagpie = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        rows: [],
        deleted: [],
        next_cursor: "cur-2-should-not-commit",
        has_more: false,
      }),
    );
  });
  await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");

  const daemon = await startTokenMoveDaemon({
    homeDir,
    store,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
      triggerMode: "token",
    },
    now: () => nowMs,
    activityDetector: {
      async check() {
        return { locked: false, idleMs: 0, active: true, known: true };
      },
    },
    notifier: {
      async notifyDue() {
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // Second daemon on same homeDir is rejected with ELOCKED.
    await assert.rejects(
      () =>
        startTokenMoveDaemon({
          homeDir,
          config: { daemonPort: 0 },
          enablePolling: false,
        }),
      (err: unknown) => err instanceof DaemonLockError && err.code === "ELOCKED",
    );

    // 1. Inject ENOSPC on pollOnce -> cursor must NOT advance in live engine or disk.
    failNextSave = true;
    await assert.rejects(() => daemon.pollOnce(), /ENOSPC/);
    const reloadedAfterPollFail = await store.loadState(nowMs, "gateway-only");
    assert.equal(reloadedAfterPollFail.cursor, "cur-1");

    // 2. Inject ENOSPC on completeBreak -> live state stays DUE with activeBreakId, so retry succeeds!
    const failedComplete = await fetch(`${daemon.url}/api/breaks/brk-tx-1/complete`, {
      method: "POST",
      headers: { Origin: daemon.url },
    });
    assert.equal(failedComplete.status, 500);

    const statusAfterFail = await daemon.getStatus();
    assert.equal(statusAfterFail.phase, "DUE");
    assert.equal(statusAfterFail.activeBreakId, "brk-tx-1");

    // Retry with disk space restored -> succeeds with alreadyCompleted: false!
    failNextSave = false;
    const retryComplete = await fetch(`${daemon.url}/api/breaks/brk-tx-1/complete`, {
      method: "POST",
      headers: { Origin: daemon.url },
    });
    assert.equal(retryComplete.status, 200);
    const retryBody = (await retryComplete.json()) as {
      ok: boolean;
      alreadyCompleted: boolean;
      phase: string;
    };
    assert.equal(retryBody.ok, true);
    assert.equal(retryBody.alreadyCompleted, false);
    assert.equal(retryBody.phase, "COOLDOWN");
  } finally {
    await daemon.stop();
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration: slow Magpie poll does not stall status/snooze, stop waits for paused poll without post-stop writes, snooze config & breakId, and EXERCISING recovery", async () => {
  const homeDir = await makeTempDir("tokenmove-int-async-");
  const nowMs = 1_700_000_000_000;

  let saveCount = 0;
  let saveCountAfterStop = 0;
  let stopResolved = false;

  class CountingStore extends TokenMoveStore {
    override async saveState(state: PersistedState): Promise<void> {
      saveCount += 1;
      if (stopResolved) {
        saveCountAfterStop += 1;
      }
      await super.saveState(state);
    }
  }

  const store = new CountingStore(homeDir);
  // Persist EXERCISING state before startup to verify startup recovery!
  await store.saveState({
    version: 1,
    phase: "EXERCISING",
    cursor: "cur-1",
    originPolicy: "gateway-only",
    cycleLedger: {},
    cycleTokens: 30_000,
    activeBreakId: "brk-async-1",
    completedBreaks: {},
    activeWindowStartedAtMs: nowMs - 10_000,
    activeWindowUntilMs: nowMs + 60_000,
    cycleStartedAtMs: nowMs - 60_000,
    cycleGeneration: 0,
    activeAttemptId: "orphaned-attempt",
    cancelledAttemptIds: [],
    exercisingUntilMs: nowMs + 60_000,
    dueSinceMs: nowMs - 5_000,
    snoozedUntilMs: null,
    cooldownUntilMs: null,
    lastNotifiedAtMs: nowMs - 5_000,
    activeIntervalElapsedMs: 0,
    lastIntervalSampleAtMs: null,
    scheduleTriggerMode: null,
    scheduleIntervalMs: null,
    coverageGaps: [],
    stats: { completedCount: 0, snoozedCount: 0, notifiedCount: 1 },
    updatedAtMs: nowMs - 5_000,
  });

  const mockMagpie = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: "cur-2",
          has_more: false,
        }),
      );
    }, 300);
  });
  await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");

  let pauseActivity = false;
  let releaseActivity: () => void = () => {};
  let activityEntered: () => void = () => {};

  const customSnoozeMs = 12 * 60_000;
  const daemon = await startTokenMoveDaemon({
    homeDir,
    store,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
      triggerMode: "token",
      snoozeDurationMs: customSnoozeMs,
    },
    now: () => nowMs,
    activityDetector: {
      async check() {
        if (pauseActivity) {
          activityEntered();
          await new Promise<void>((resolve) => {
            releaseActivity = resolve;
          });
        }
        return { locked: false, idleMs: 0, active: true, known: true };
      },
    },
    notifier: {
      async notifyDue() {
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // 1. Orphaned EXERCISING persisted before startup recovered to DUE.
    const initialStatus = await daemon.getStatus();
    assert.equal(initialStatus.phase, "DUE");
    assert.equal(initialStatus.activeBreakId, "brk-async-1");

    // 2. Attempt-fenced start/cancel via HTTP.
    const start1 = await fetch(`${daemon.url}/api/breaks/brk-async-1/start`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId: "att-1" }),
    });
    assert.equal(start1.status, 200);
    const start2 = await fetch(`${daemon.url}/api/breaks/brk-async-1/start`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId: "att-2" }),
    });
    assert.equal(start2.status, 200);

    const staleCancel = await fetch(`${daemon.url}/api/breaks/brk-async-1/cancel`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId: "att-1" }),
    });
    assert.equal(staleCancel.status, 409);

    const validCancel = await fetch(`${daemon.url}/api/breaks/brk-async-1/cancel`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId: "att-2" }),
    });
    assert.equal(validCancel.status, 200);

    // 3. Stale breakId on POST /api/snooze -> 409.
    const staleSnooze = await fetch(`${daemon.url}/api/snooze`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ breakId: "brk-wrong" }),
    });
    assert.equal(staleSnooze.status, 409);

    // 4. Slow Magpie poll in-flight does NOT stall GET /api/status or POST /api/snooze (omitted minutes uses customSnoozeMs).
    const slowPoll = daemon.pollOnce();
    const fastStart = Date.now();
    const statusRes = await fetch(`${daemon.url}/api/status`);
    assert.equal(statusRes.status, 200);
    const snoozeRes = await fetch(`${daemon.url}/api/snooze`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ breakId: "brk-async-1" }),
    });
    const fastElapsed = Date.now() - fastStart;
    assert.equal(snoozeRes.status, 200);
    const snoozeBody = (await snoozeRes.json()) as {
      ok: boolean;
      snoozedUntilMs: number;
      phase: string;
    };
    assert.equal(snoozeBody.ok, true);
    assert.equal(snoozeBody.phase, "SNOOZED");
    assert.equal(snoozeBody.snoozedUntilMs, nowMs + customSnoozeMs);
    assert.ok(fastElapsed < 200, `status+snooze took ${fastElapsed}ms while poll was slow`);
    await slowPoll;

    // 5. Poll paused in activityDetector when stop() is called drains cleanly and writes 0 times after stop().
    pauseActivity = true;
    const enteredPromise = new Promise<void>((resolve) => {
      activityEntered = resolve;
    });
    const pausedPoll = daemon.pollOnce();
    await enteredPromise;

    const savesBeforeStop = saveCount;
    const stopPromise = daemon.stop().then(() => {
      stopResolved = true;
    });
    // Give stop() a tick to initiate shutdown, then release paused activityDetector.
    await new Promise((r) => setTimeout(r, 20));
    releaseActivity();

    await stopPromise;
    await pausedPoll;
    assert.equal(saveCount, savesBeforeStop);
    assert.equal(saveCountAfterStop, 0);
  } finally {
    releaseActivity();
    await daemon.stop();
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration: page 1 DUE reminder is dispatched even if page 2 fails with ENOSPC", async () => {
  const homeDir = await makeTempDir("tokenmove-int-p1due-");
  let currentNowMs = 1_700_000_000_000;
  let saveCalls = 0;

  class FailSecondPageStore extends TokenMoveStore {
    override async saveState(state: PersistedState): Promise<void> {
      saveCalls += 1;
      // Save 2: page 1 DUE commit; Save 3: delivery record; Save 4: page 2 ENOSPC!
      if (saveCalls === 4) {
        const err = new Error("ENOSPC: disk full on page 2") as NodeJS.ErrnoException;
        err.code = "ENOSPC";
        throw err;
      }
      await super.saveState(state);
    }
  }

  const store = new FailSecondPageStore(homeDir);
  const mockMagpie = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cursor = url.searchParams.get("cursor") ?? "";
    res.writeHead(200, { "Content-Type": "application/json" });
    if (cursor === "now") {
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: "cur-1",
          has_more: false,
        }),
      );
      return;
    }
    if (cursor === "cur-1") {
      res.end(
        JSON.stringify({
          rows: [
            {
              id: "r-page1",
              origin: "gateway",
              out: 35_000,
              t: new Date(currentNowMs - 500).toISOString(),
            },
          ],
          deleted: [],
          next_cursor: "cur-2",
          has_more: true,
        }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        rows: [],
        deleted: [],
        next_cursor: "cur-3",
        has_more: false,
      }),
    );
  });

  await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");

  const notifications: DueNotificationPayload[] = [];
  const daemon = await startTokenMoveDaemon({
    homeDir,
    store,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
      triggerMode: "token",
      thresholdTokens: 30_000,
    },
    now: () => currentNowMs,
    generateBreakId: () => "brk-p1-due",
    activityDetector: {
      async check() {
        return { locked: false, idleMs: 0, active: true, known: true };
      },
    },
    notifier: {
      async notifyDue(payload) {
        notifications.push(payload);
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // Anchor cursor=now.
    await daemon.pollOnce();
    // Open active window.
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    currentNowMs += 2_000;
    saveCalls = 1; // Next save (2) is page 1 DUE; (3) is recordNotificationDelivered; (4) is page 2 ENOSPC.

    await assert.rejects(() => daemon.pollOnce(), /ENOSPC/);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0]?.breakId, "brk-p1-due");

    const status = await daemon.getStatus();
    assert.equal(status.phase, "DUE");
    assert.equal(status.activeBreakId, "brk-p1-due");
    assert.equal(status.stats?.notifiedCount, 1);
  } finally {
    await daemon.stop();
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration: failing notifier does not consume throttle, cancel-before-start stays DUE, and inactive poll blocks lock-period debt", async () => {
  const homeDir = await makeTempDir("tokenmove-int-fixes-");
  const MIN = 60_000;
  let currentNowMs = 1_700_000_000_000;
  let systemActive = true;
  let notifyShouldSucceed = false;
  let notifyAttempts = 0;

  const pageMap = new Map<string, MagpieChangePage>();
  const mockMagpie = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cursor = url.searchParams.get("cursor") ?? "";
    res.writeHead(200, { "Content-Type": "application/json" });
    if (cursor === "now") {
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: "cur-1",
          has_more: false,
        }),
      );
      return;
    }
    res.end(
      JSON.stringify(
        pageMap.get(cursor) ?? {
          rows: [],
          deleted: [],
          next_cursor: cursor,
          has_more: false,
        },
      ),
    );
  });

  await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");

  const daemon = await startTokenMoveDaemon({
    homeDir,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
      triggerMode: "token",
      thresholdTokens: 10_000,
      activeWindowMs: 15 * MIN,
      remindThrottleMs: 20 * MIN,
    },
    now: () => currentNowMs,
    generateBreakId: () => "brk-int-fix",
    activityDetector: {
      async check() {
        return {
          locked: !systemActive,
          idleMs: systemActive ? 0 : 600_000,
          active: systemActive,
          known: true,
        };
      },
    },
    notifier: {
      async notifyDue() {
        notifyAttempts += 1;
        if (!notifyShouldSucceed) {
          return { delivered: false, channel: "none" };
        }
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // 1. Anchor cursor=now, open active window at T0.
    await daemon.pollOnce();
    const t0 = currentNowMs;
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });

    // 2. Screen locks at T0 + 1m; poll runs even with Magpie returning no new rows -> closes window!
    currentNowMs = t0 + MIN;
    systemActive = false;
    await daemon.pollOnce();
    const lockedStatus = await daemon.getStatus();
    assert.equal(lockedStatus.activeWindowUntilMs, null);

    // 3. Unlock at T0 + 5m, send task-start, then delayed lock-period row (T0 + 2m) arrives -> 0 debt!
    currentNowMs = t0 + 5 * MIN;
    systemActive = true;
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    pageMap.set("cur-1", {
      rows: [
        {
          id: "delayed-lock-row",
          origin: "gateway",
          out: 80_000,
          t: new Date(t0 + 2 * MIN).toISOString(),
        },
      ],
      deleted: [],
      next_cursor: "cur-2",
      has_more: false,
    });
    await daemon.pollOnce();
    const afterLockRow = await daemon.getStatus();
    assert.equal(afterLockRow.phase, "CHARGING");
    assert.equal(afterLockRow.virtualTokens, 0);

    // 4. Legitimate active row triggers DUE; initial notification fails delivery -> throttle NOT consumed!
    currentNowMs += 5_000;
    pageMap.set("cur-2", {
      rows: [
        {
          id: "active-row",
          origin: "gateway",
          out: 15_000,
          t: new Date(currentNowMs - 500).toISOString(),
        },
      ],
      deleted: [],
      next_cursor: "cur-3",
      has_more: false,
    });
    await daemon.pollOnce();
    assert.equal(notifyAttempts, 1);
    let dueStatus = await daemon.getStatus();
    assert.equal(dueStatus.phase, "DUE");
    assert.equal(dueStatus.lastNotifiedAtMs, null);
    assert.equal(dueStatus.stats?.notifiedCount, 0);

    // Task-start while delivery still fails returns { ok: true, notified: false } and keeps lastNotifiedAtMs null.
    currentNowMs += 5_000;
    const failedTaskStart = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.deepEqual(JSON.parse(failedTaskStart.body), {
      ok: true,
      notified: false,
    });
    assert.equal(notifyAttempts, 2);

    // Now delivery succeeds -> next task-start immediately notifies (throttle was NOT consumed by failed attempts)!
    notifyShouldSucceed = true;
    currentNowMs += 5_000;
    const okTaskStart = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.deepEqual(JSON.parse(okTaskStart.body), {
      ok: true,
      notified: true,
    });
    dueStatus = await daemon.getStatus();
    assert.equal(dueStatus.lastNotifiedAtMs, currentNowMs);
    assert.equal(dueStatus.stats?.notifiedCount, 1);

    // 5. Out-of-order HTTP Cancel before Start for same attemptId -> stays DUE (not stuck in EXERCISING).
    const cancelFirst = await fetch(
      `${daemon.url}/api/breaks/brk-int-fix/cancel`,
      {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ attemptId: "att-late-1" }),
      },
    );
    assert.equal(cancelFirst.status, 200);

    const lateStart = await fetch(
      `${daemon.url}/api/breaks/brk-int-fix/start`,
      {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ attemptId: "att-late-1" }),
      },
    );
    assert.equal(lateStart.status, 409);

    const statusAfterOoo = await daemon.getStatus();
    assert.equal(statusAfterOoo.phase, "DUE");
  } finally {
    await daemon.stop();
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("CLI subprocess: hook signal reads config asynchronously, resists FIFO config, and aborts hung daemon within 450ms deadline", async () => {
  const homeDir = await makeTempDir("tokenmove-int-asynccli-");
  const hungServer = http.createServer(() => {
    // Never respond to verify 450ms hard deadline in hook signal fast path.
  });
  await new Promise<void>((r) => hungServer.listen(0, "127.0.0.1", () => r()));

  try {
    const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));
    const hungAddr = hungServer.address();
    assert.ok(hungAddr && typeof hungAddr === "object");

    // 1. config.json pointing to hung daemon port -> exits 0 silently within bounded deadline.
    await fs.writeFile(
      path.join(homeDir, "config.json"),
      JSON.stringify({ daemonPort: hungAddr.port }),
      "utf8",
    );
    const hungStart = Date.now();
    const hungRes = await new Promise<{
      exitCode: number | null;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      execFile(
        process.execPath,
        [cliPath, "hook", "signal", "--source", "claude"],
        {
          env: {
            ...process.env,
            TOKENMOVE_HOME: homeDir,
          },
          timeout: 2_500,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error && typeof (error as { code?: unknown }).code !== "number") {
            reject(error);
            return;
          }
          const exitCode = error
            ? Number((error as { code?: unknown }).code ?? 1)
            : 0;
          resolve({ exitCode, stdout, stderr });
        },
      );
    });
    const hungElapsed = Date.now() - hungStart;
    assert.equal(hungRes.exitCode, 0);
    assert.equal(hungRes.stdout, "");
    assert.equal(hungRes.stderr, "");
    assert.ok(hungElapsed < 1_500, `hung daemon hook signal took ${hungElapsed}ms`);

    // 2. Non-regular FIFO at config.json never blocks open() -> exits 0 silently.
    if (process.platform !== "win32") {
      const fifoPath = path.join(homeDir, "config.json");
      await fs.unlink(fifoPath);
      await new Promise<void>((resolve, reject) => {
        execFile("mkfifo", [fifoPath], (error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });

      const fifoStart = Date.now();
      const fifoRes = await new Promise<{
        exitCode: number | null;
        stdout: string;
        stderr: string;
      }>((resolve, reject) => {
        execFile(
          process.execPath,
          [cliPath, "hook", "signal", "--source", "claude"],
          {
            env: {
              ...process.env,
              TOKENMOVE_HOME: homeDir,
            },
            timeout: 2_500,
            encoding: "utf8",
          },
          (error, stdout, stderr) => {
            if (error && typeof (error as { code?: unknown }).code !== "number") {
              reject(error);
              return;
            }
            const exitCode = error
              ? Number((error as { code?: unknown }).code ?? 1)
              : 0;
            resolve({ exitCode, stdout, stderr });
          },
        );
      });
      const fifoElapsed = Date.now() - fifoStart;
      assert.equal(fifoRes.exitCode, 0);
      assert.equal(fifoRes.stdout, "");
      assert.equal(fifoRes.stderr, "");
      assert.ok(fifoElapsed < 1_500, `fifo config hook signal took ${fifoElapsed}ms`);
    }
  } finally {
    hungServer.closeAllConnections();
    await new Promise<void>((r) => hungServer.close(() => r()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("CLI subprocess: hook signal exits in < 800ms with code 0 when HTTP 200 headers arrive and body stalls", async () => {
  const homeDir = await makeTempDir("tokenmove-int-stallbody-");
  const stallBodyServer = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    // Intentionally never end the response body.
  });
  await new Promise<void>((r) => stallBodyServer.listen(0, "127.0.0.1", () => r()));

  try {
    const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));
    const addr = stallBodyServer.address();
    assert.ok(addr && typeof addr === "object");

    const startedAt = Date.now();
    const res = await new Promise<{
      exitCode: number | null;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      execFile(
        process.execPath,
        [cliPath, "hook", "signal", "--source", "claude", "--port", String(addr.port)],
        {
          env: {
            ...process.env,
            TOKENMOVE_HOME: homeDir,
          },
          timeout: 2_000,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error && typeof (error as { code?: unknown }).code !== "number") {
            reject(error);
            return;
          }
          const exitCode = error
            ? Number((error as { code?: unknown }).code ?? 1)
            : 0;
          resolve({ exitCode, stdout, stderr });
        },
      );
    });

    const elapsedMs = Date.now() - startedAt;
    assert.equal(res.exitCode, 0);
    assert.equal(res.stdout, "");
    assert.equal(res.stderr, "");
    assert.ok(elapsedMs < 800, `stalled-body hook signal took ${elapsedMs}ms`);
  } finally {
    stallBodyServer.closeAllConnections();
    await new Promise<void>((r) => stallBodyServer.close(() => r()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration: screen lock during cursor-expired re-anchoring and ENOSPC on inactive poll both close in-memory window", async () => {
  const MIN = 60_000;
  const homeDir = await makeTempDir("tokenmove-int-reanchor-lock-");
  let currentNowMs = 1_700_000_000_000;
  let systemActive = true;
  let expireFirstPage = true;
  let failNextSave = false;
  let onFetchNowCursor: (() => void) | null = null;
  const pageMap = new Map<string, MagpieChangePage>();

  class FailOnceStore extends TokenMoveStore {
    override async saveState(state: PersistedState): Promise<void> {
      if (failNextSave) {
        failNextSave = false;
        const err = new Error("ENOSPC: disk full") as NodeJS.ErrnoException;
        err.code = "ENOSPC";
        throw err;
      }
      await super.saveState(state);
    }
  }

  const store = new FailOnceStore(homeDir);
  const mockMagpie = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cursor = url.searchParams.get("cursor") ?? "";
    if (cursor === "now") {
      onFetchNowCursor?.();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: "cur-reanchored",
          has_more: false,
        }),
      );
      return;
    }
    if (expireFirstPage && cursor === "cur-1") {
      expireFirstPage = false;
      res.writeHead(410, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { code: "cursor_expired", message: "Cursor expired" },
        }),
      );
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify(
        pageMap.get(cursor) ?? {
          rows: [],
          deleted: [],
          next_cursor: cursor,
          has_more: false,
        },
      ),
    );
  });

  await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");

  await store.saveState({
    version: 1,
    phase: "CHARGING",
    cursor: "cur-1",
    originPolicy: "gateway-only",
    cycleLedger: {},
    cycleTokens: 0,
    activeBreakId: null,
    completedBreaks: {},
    activeWindowStartedAtMs: null,
    activeWindowUntilMs: null,
    cycleStartedAtMs: currentNowMs,
    cycleGeneration: 0,
    activeAttemptId: null,
    cancelledAttemptIds: [],
    exercisingUntilMs: null,
    dueSinceMs: null,
    snoozedUntilMs: null,
    cooldownUntilMs: null,
    lastNotifiedAtMs: null,
    activeIntervalElapsedMs: 0,
    lastIntervalSampleAtMs: null,
    scheduleTriggerMode: null,
    scheduleIntervalMs: null,
    coverageGaps: [],
    stats: { completedCount: 0, snoozedCount: 0, notifiedCount: 0 },
    updatedAtMs: currentNowMs,
  });

  const daemon = await startTokenMoveDaemon({
    homeDir,
    store,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
      triggerMode: "token",
      thresholdTokens: 10_000,
      activeWindowMs: 15 * MIN,
    },
    now: () => currentNowMs,
    activityDetector: {
      async check() {
        return {
          locked: !systemActive,
          idleMs: systemActive ? 0 : 600_000,
          active: systemActive,
          known: true,
        };
      },
    },
    notifier: {
      async notifyDue() {
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // 1. Open active window at T0.
    const t0 = currentNowMs;
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.notEqual((await daemon.getStatus()).activeWindowUntilMs, null);

    // 2. Screen locks *during* fetchNowCursor of cursor-expired re-anchoring!
    onFetchNowCursor = () => {
      systemActive = false;
    };
    currentNowMs = t0 + MIN;
    await daemon.pollOnce();
    onFetchNowCursor = null;

    const afterReanchor = await daemon.getStatus();
    assert.equal(afterReanchor.activeWindowUntilMs, null);

    // 3. Unlock at T0 + 5m, send task-start, delayed lock-period row (T0 + 2m) arrives -> 0 debt!
    currentNowMs = t0 + 5 * MIN;
    systemActive = true;
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    pageMap.set("cur-reanchored", {
      rows: [
        {
          id: "lock-row-1",
          origin: "gateway",
          out: 50_000,
          t: new Date(t0 + 2 * MIN).toISOString(),
        },
      ],
      deleted: [],
      next_cursor: "cur-2",
      has_more: false,
    });
    await daemon.pollOnce();
    assert.equal((await daemon.getStatus()).virtualTokens, 0);

    // 4. Now inject ENOSPC on inactive poll -> in-memory window MUST STILL close!
    currentNowMs = t0 + 6 * MIN;
    systemActive = false;
    failNextSave = true;
    pageMap.set("cur-2", {
      rows: [],
      deleted: [],
      next_cursor: "cur-3",
      has_more: false,
    });
    await assert.rejects(() => daemon.pollOnce(), /ENOSPC/);
    assert.equal((await daemon.getStatus()).activeWindowUntilMs, null);

    // Unlock at T0 + 10m and verify delayed row from T0 + 7m scores 0!
    currentNowMs = t0 + 10 * MIN;
    systemActive = true;
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    pageMap.set("cur-2", {
      rows: [
        {
          id: "lock-row-2",
          origin: "gateway",
          out: 50_000,
          t: new Date(t0 + 7 * MIN).toISOString(),
        },
      ],
      deleted: [],
      next_cursor: "cur-4",
      has_more: false,
    });
    await daemon.pollOnce();
    const finalStatus = await daemon.getStatus();
    assert.equal(finalStatus.phase, "CHARGING");
    assert.equal(finalStatus.virtualTokens, 0);
  } finally {
    await daemon.stop();
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration: status includes snoozeMinutes and accepted delivery during 1m SNOOZED throttles post-snooze remind", async () => {
  const MIN = 60_000;
  const homeDir = await makeTempDir("tokenmove-int-snooze-notify-");
  let currentNowMs = 1_700_000_000_000;

  const mockMagpie = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cursor = url.searchParams.get("cursor") ?? "";
    res.writeHead(200, { "Content-Type": "application/json" });
    if (cursor === "now") {
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: "cur-1",
          has_more: false,
        }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        rows: [
          {
            id: "r-due",
            origin: "gateway",
            out: 25_000,
            t: new Date(currentNowMs - 500).toISOString(),
          },
        ],
        deleted: [],
        next_cursor: "cur-2",
        has_more: false,
      }),
    );
  });

  await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");

  let notifyEntered!: () => void;
  const notifyEnteredPromise = new Promise<void>((resolve) => {
    notifyEntered = resolve;
  });
  let releaseNotify!: () => void;
  const releaseNotifyPromise = new Promise<void>((resolve) => {
    releaseNotify = resolve;
  });
  let notifyCount = 0;

  const daemon = await startTokenMoveDaemon({
    homeDir,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
      triggerMode: "token",
      thresholdTokens: 10_000,
      snoozeDurationMs: 17 * MIN,
      remindThrottleMs: 20 * MIN,
    },
    now: () => currentNowMs,
    generateBreakId: () => "brk-snooze-notify",
    activityDetector: {
      async check() {
        return { locked: false, idleMs: 0, active: true, known: true };
      },
    },
    notifier: {
      async notifyDue() {
        notifyCount += 1;
        if (notifyCount === 1) {
          notifyEntered();
          await releaseNotifyPromise;
        }
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // Anchor cursor=now and check snoozeMinutes on GET /api/status.
    await daemon.pollOnce();
    const statusRes = await fetch(`${daemon.url}/api/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as { snoozeMinutes?: number };
    assert.equal(statusBody.snoozeMinutes, 17);

    // Open active window.
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });

    // Trigger DUE; pause inside notifier.notifyDue.
    currentNowMs += 2_000;
    const pollPromise = daemon.pollOnce();
    await notifyEnteredPromise;

    // Snooze for 1 minute while notifyDue is in flight.
    const snoozeRes = await fetch(`${daemon.url}/api/snooze`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ minutes: 1, breakId: "brk-snooze-notify" }),
    });
    assert.equal(snoozeRes.status, 200);

    // Release notifyDue -> accepted delivery STILL records notifiedCount=1 and lastNotifiedAtMs!=null!
    releaseNotify();
    await pollPromise;

    const snoozedStatus = await daemon.getStatus();
    assert.equal(snoozedStatus.phase, "SNOOZED");
    assert.equal(snoozedStatus.stats?.notifiedCount, 1);
    assert.equal(snoozedStatus.lastNotifiedAtMs, currentNowMs);

    // Advance 1 minute so snooze expires back to DUE; next task-start within 20m is throttled!
    currentNowMs += MIN + 1_000;
    const postSnoozeTask = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.deepEqual(JSON.parse(postSnoozeTask.body), {
      ok: true,
      notified: false,
    });
    assert.equal(notifyCount, 1);
  } finally {
    releaseNotify?.();
    await daemon.stop();
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration: Wave 6 initial poll ENOSPC, startup window close, snooze-epoch fencing, and ack ENOSPC throttle", async () => {
  const MIN = 60_000;
  const homeDir = await makeTempDir("tokenmove-int-wave6-");
  const t0 = 1_700_000_000_000;
  let currentNowMs = t0;
  let systemActive = true;
  let failNextSave = false;
  let failOnAckSave = false;
  let notifyCount = 0;

  class FailControlStore extends TokenMoveStore {
    override async saveState(state: PersistedState): Promise<void> {
      if (failNextSave) {
        failNextSave = false;
        const err = new Error("ENOSPC: disk full") as NodeJS.ErrnoException;
        err.code = "ENOSPC";
        throw err;
      }
      if (failOnAckSave && state.stats.notifiedCount > 0 && state.lastNotifiedAtMs !== null) {
        failOnAckSave = false;
        const err = new Error("ENOSPC: ack save failed") as NodeJS.ErrnoException;
        err.code = "ENOSPC";
        throw err;
      }
      await super.saveState(state);
    }
  }

  const pageMap = new Map<string, MagpieChangePage>();
  const mockMagpie = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cursor = url.searchParams.get("cursor") ?? "";
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify(
        pageMap.get(cursor) ?? {
          rows: [],
          deleted: [],
          next_cursor: cursor,
          has_more: false,
        },
      ),
    );
  });

  await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");

  const store = new FailControlStore(homeDir);
  // Seed COOLDOWN state (expires at t0 + 2m) with an open pre-restart active window
  // to verify BOTH startup closeActiveWindow() AND initial-poll onTick ENOSPC fail-closed!
  await store.saveState({
    version: 1,
    phase: "COOLDOWN",
    cursor: "cur-1",
    originPolicy: "gateway-only",
    cycleLedger: {},
    cycleTokens: 0,
    activeBreakId: null,
    completedBreaks: {},
    activeWindowStartedAtMs: t0 - 5 * MIN,
    activeWindowUntilMs: t0 + 10 * MIN,
    cycleStartedAtMs: t0,
    cycleGeneration: 0,
    activeAttemptId: null,
    cancelledAttemptIds: [],
    exercisingUntilMs: null,
    dueSinceMs: null,
    snoozedUntilMs: null,
    cooldownUntilMs: t0 + 2 * MIN,
    lastNotifiedAtMs: null,
    activeIntervalElapsedMs: 0,
    lastIntervalSampleAtMs: null,
    scheduleTriggerMode: null,
    scheduleIntervalMs: null,
    coverageGaps: [],
    stats: { completedCount: 0, snoozedCount: 0, notifiedCount: 0 },
    updatedAtMs: t0,
  });

  let daemon = await startTokenMoveDaemon({
    homeDir,
    store,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
      triggerMode: "token",
      thresholdTokens: 10_000,
      activeWindowMs: 15 * MIN,
      remindThrottleMs: 20 * MIN,
    },
    now: () => currentNowMs,
    generateBreakId: () => "brk-wave6",
    activityDetector: {
      async check() {
        return {
          locked: !systemActive,
          idleMs: systemActive ? 0 : 600_000,
          active: systemActive,
          known: true,
        };
      },
    },
    notifier: {
      async notifyDue() {
        notifyCount += 1;
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // 1. Daemon restart closed the pre-restart open activeWindow on startup.
    assert.equal((await daemon.getStatus()).activeWindowUntilMs, null);

    // Delayed row from pre-restart window (t0 - 2m) scores 0 after unlock + task-start.
    currentNowMs = t0 + 30_000;
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.notEqual((await daemon.getStatus()).activeWindowUntilMs, null);

    // 2. Initial poll onTick (COOLDOWN -> CHARGING at t0 + 2m) hits ENOSPC while screen is locked:
    // in-memory active window STILL closes, so subsequent unlock + delayed lock-period row scores 0!
    currentNowMs = t0 + 2 * MIN;
    systemActive = false;
    failNextSave = true;
    await assert.rejects(() => daemon.pollOnce(), /ENOSPC/);
    assert.equal((await daemon.getStatus()).activeWindowUntilMs, null);

    // Unlock at t0 + 5m, open new window, ingest delayed lock-period row (t0 + 3m) + pre-restart row (t0 - 2m) -> 0 debt!
    currentNowMs = t0 + 5 * MIN;
    systemActive = true;
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    pageMap.set("cur-1", {
      rows: [
        {
          id: "pre-restart-row",
          origin: "gateway",
          out: 40_000,
          t: new Date(t0 - 2 * MIN).toISOString(),
        },
        {
          id: "lock-period-row",
          origin: "gateway",
          out: 40_000,
          t: new Date(t0 + 3 * MIN).toISOString(),
        },
      ],
      deleted: [],
      next_cursor: "cur-2",
      has_more: false,
    });
    await daemon.pollOnce();
    const afterLockPoll = await daemon.getStatus();
    assert.equal(afterLockPoll.phase, "CHARGING");
    assert.equal(afterLockPoll.virtualTokens, 0);

    // Also test restart when persisted activeWindow is open and startup save throws ENOSPC:
    // stop daemon, seed open activeWindow on disk, restart with ENOSPC on startup save -> still closed in memory!
    await daemon.stop();
    await superSave(homeDir, {
      version: 1,
      phase: "CHARGING",
      cursor: "cur-2",
      originPolicy: "gateway-only",
      cycleLedger: {},
      cycleTokens: 0,
      activeBreakId: null,
      completedBreaks: {},
      activeWindowStartedAtMs: currentNowMs - MIN,
      activeWindowUntilMs: currentNowMs + 14 * MIN,
      cycleStartedAtMs: t0,
      cycleGeneration: 0,
      activeAttemptId: null,
      cancelledAttemptIds: [],
      exercisingUntilMs: null,
      dueSinceMs: null,
      snoozedUntilMs: null,
      cooldownUntilMs: null,
      lastNotifiedAtMs: null,
      activeIntervalElapsedMs: 0,
      lastIntervalSampleAtMs: null,
      scheduleTriggerMode: null,
      scheduleIntervalMs: null,
      coverageGaps: [],
      stats: { completedCount: 0, snoozedCount: 0, notifiedCount: 0 },
      updatedAtMs: currentNowMs,
    });
    failNextSave = true;
    daemon = await startTokenMoveDaemon({
      homeDir,
      store,
      config: {
        daemonPort: 0,
        magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
        triggerMode: "token",
        thresholdTokens: 10_000,
        activeWindowMs: 15 * MIN,
        remindThrottleMs: 20 * MIN,
      },
      now: () => currentNowMs,
      generateBreakId: () => "brk-wave6",
      activityDetector: {
        async check() {
          return {
            locked: !systemActive,
            idleMs: systemActive ? 0 : 600_000,
            active: systemActive,
            known: true,
          };
        },
      },
      notifier: {
        async notifyDue() {
          notifyCount += 1;
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });
    assert.equal((await daemon.getStatus()).activeWindowUntilMs, null);

    // 3. Trigger DUE with ENOSPC on notification acknowledgment saveState:
    // notifyDue returns { delivered: true }, ack saveState fails, yet lastNotifiedAtMs is retained in memory!
    currentNowMs += 5_000;
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    pageMap.set("cur-2", {
      rows: [
        {
          id: "due-row",
          origin: "gateway",
          out: 15_000,
          t: new Date(currentNowMs + 500).toISOString(),
        },
      ],
      deleted: [],
      next_cursor: "cur-3",
      has_more: false,
    });
    currentNowMs += 1_000;
    failOnAckSave = true;
    await daemon.pollOnce();
    assert.equal(notifyCount, 1);

    const statusAfterAckFail = await daemon.getStatus();
    assert.equal(statusAfterAckFail.phase, "DUE");
    assert.equal(statusAfterAckFail.lastNotifiedAtMs, currentNowMs);
    assert.equal(statusAfterAckFail.stats?.notifiedCount, 1);

    // Next task arrives 1ms later (disk recovered) -> NO duplicate notification inside remindThrottleMs!
    currentNowMs += 1;
    const nextTaskRes = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.deepEqual(JSON.parse(nextTaskRes.body), { ok: true, notified: false });
    assert.equal(notifyCount, 1);

    // 4. Notification Snooze (POST /api/snooze without attemptId) followed by delayed Studio Start
    // carrying pre-snooze expectedSnoozeCount: 0 -> returns 409 and stays SNOOZED!
    const snoozeRes = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/snooze",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ breakId: "brk-wave6", minutes: 10 }),
    });
    assert.equal(snoozeRes.status, 200);
    const snoozeBody = JSON.parse(snoozeRes.body) as {
      ok: boolean;
      phase: string;
      snoozedCount?: number;
    };
    assert.equal(snoozeBody.ok, true);
    assert.equal(snoozeBody.phase, "SNOOZED");
    assert.equal(snoozeBody.snoozedCount, 1);

    const staleStartRes = await fetch(`${daemon.url}/api/breaks/brk-wave6/start`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId: "att-delayed", expectedSnoozeCount: 0 }),
    });
    assert.equal(staleStartRes.status, 409);
    assert.equal((await daemon.getStatus()).phase, "SNOOZED");

    const unversionedStartRes = await fetch(`${daemon.url}/api/breaks/brk-wave6/start`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId: "att-unversioned" }),
    });
    assert.equal(unversionedStartRes.status, 409);
    assert.equal((await daemon.getStatus()).phase, "SNOOZED");

    const freshStartRes = await fetch(`${daemon.url}/api/breaks/brk-wave6/start`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId: "att-fresh", expectedSnoozeCount: 1 }),
    });
    assert.equal(freshStartRes.status, 200);
    assert.equal((await daemon.getStatus()).phase, "EXERCISING");
  } finally {
    await daemon.stop();
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

async function superSave(homeDir: string, state: PersistedState): Promise<void> {
  const rawStore = new TokenMoveStore(homeDir);
  await rawStore.saveState(state);
}

async function runCliSubprocess(
  args: readonly string[],
  homeDir: string,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [cliPath, ...args],
      {
        env: {
          ...process.env,
          TOKENMOVE_HOME: homeDir,
        },
        timeout: 5_000,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error && typeof (error as { code?: unknown }).code !== "number") {
          reject(error);
          return;
        }
        const exitCode = error
          ? Number((error as { code?: unknown }).code ?? 1)
          : 0;
        resolve({ exitCode, stdout, stderr });
      },
    );
  });
}

test("daemon integration: interval mode with unreachable Magpie ticks active time, ignores lock/sleep, notifies, and resets to CHARGING", async () => {
  const MIN = 60_000;
  const homeDir = await makeTempDir("tokenmove-int-interval-");
  const unusedMagpiePort = await getUnusedPort();
  let currentNowMs = 1_700_000_000_000;
  let systemActive = true;
  let breakSeq = 0;
  const notifications: DueNotificationPayload[] = [];

  const daemon = await startTokenMoveDaemon({
    homeDir,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${unusedMagpiePort}`,
      triggerMode: "interval",
      intervalMs: 2 * MIN,
      pollIntervalMs: 5_000,
      naturalBreakResetMs: null,
    },
    now: () => currentNowMs,
    generateBreakId: () => `brk-int-only-${++breakSeq}`,
    activityDetector: {
      async check() {
        return {
          locked: !systemActive,
          idleMs: systemActive ? 0 : 600_000,
          active: systemActive,
          known: true,
        };
      },
    },
    notifier: {
      async notifyDue(payload) {
        notifications.push(payload);
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // First active poll sets anchor without adding elapsed time.
    await daemon.pollOnce();
    const s0 = await daemon.getStatus();
    assert.equal(s0.triggerMode, "interval");
    assert.equal(s0.intervalMinutes, 2);
    assert.equal(s0.intervalElapsedMs, 0);
    assert.equal(s0.intervalRemainingMs, 2 * MIN);
    assert.equal(s0.phase, "CHARGING");

    // Advance 60s in six 10s active polls (within maxStepMs = 15_000).
    for (let i = 0; i < 6; i += 1) {
      currentNowMs += 10_000;
      await daemon.pollOnce();
    }
    assert.equal((await daemon.getStatus()).intervalElapsedMs, 60_000);
    assert.equal((await daemon.getStatus()).percent, 50);

    // Lock screen for 2 hours -> adds 0 debt.
    systemActive = false;
    currentNowMs += 10_000;
    await daemon.pollOnce();
    currentNowMs += 2 * 60 * MIN;
    systemActive = true;
    await daemon.pollOnce();
    assert.equal((await daemon.getStatus()).intervalElapsedMs, 60_000);

    // Sleep gap (> 15_000ms) while active -> adds 0 sleep debt.
    currentNowMs += 30 * MIN;
    await daemon.pollOnce();
    assert.equal((await daemon.getStatus()).intervalElapsedMs, 60_000);

    // Advance remaining 60s in 10s steps -> DUE + notification!
    for (let i = 0; i < 6; i += 1) {
      currentNowMs += 10_000;
      await daemon.pollOnce();
    }

    const dueStatus = await daemon.getStatus();
    assert.equal(dueStatus.phase, "DUE");
    assert.equal(dueStatus.activeBreakId, "brk-int-only-1");
    assert.equal(dueStatus.intervalRemainingMs, 0);
    assert.equal(dueStatus.percent, 100);
    assert.equal(notifications.length, 1);

    // Complete break via :breakId/complete -> goes directly to CHARGING (no COOLDOWN).
    const completeRes = await fetch(
      `${daemon.url}/api/breaks/brk-int-only-1/complete`,
      {
        method: "POST",
        headers: { Origin: daemon.url },
      },
    );
    assert.equal(completeRes.status, 200);
    const completeBody = (await completeRes.json()) as {
      ok: boolean;
      phase: string;
    };
    assert.equal(completeBody.ok, true);
    assert.equal(completeBody.phase, "CHARGING");
    assert.equal((await daemon.getStatus()).intervalElapsedMs, 0);

    // Trigger manual break via POST /api/breaks/manual-complete flow too.
    currentNowMs += 5_000;
    const manualDone = await fetch(`${daemon.url}/api/breaks/manual-complete`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ breakId: "manual-1" }),
    });
    assert.equal(manualDone.status, 200);
    const manualBody = (await manualDone.json()) as {
      ok: boolean;
      alreadyCompleted: boolean;
      phase: string;
    };
    assert.equal(manualBody.ok, true);
    assert.equal(manualBody.alreadyCompleted, false);
    assert.equal(manualBody.phase, "CHARGING");
    assert.equal((await daemon.getStatus()).stats?.completedCount, 2);
  } finally {
    await daemon.stop();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration: live POST /api/settings persists across restart, rolls back on ENOSPC, and POST /api/breaks/trigger supports notify", async () => {
  const MIN = 60_000;
  const homeDir = await makeTempDir("tokenmove-int-settings-");
  let currentNowMs = 1_700_000_000_000;
  let failNextSave = false;
  let breakSeq = 0;
  const notifications: DueNotificationPayload[] = [];

  class RollbackTestStore extends TokenMoveStore {
    override async saveState(state: PersistedState): Promise<void> {
      if (failNextSave) {
        failNextSave = false;
        const err = new Error("ENOSPC: disk full") as NodeJS.ErrnoException;
        err.code = "ENOSPC";
        throw err;
      }
      await super.saveState(state);
    }
  }

  const store = new RollbackTestStore(homeDir);
  await fs.writeFile(
    path.join(homeDir, "config.json"),
    JSON.stringify({ daemonPort: 0, thresholdTokens: 15_000 }),
    "utf8",
  );

  let daemon = await startTokenMoveDaemon({
    homeDir,
    store,
    config: { daemonPort: 0 },
    now: () => currentNowMs,
    generateBreakId: () => `brk-set-${++breakSeq}`,
    activityDetector: {
      async check() {
        return { locked: false, idleMs: 0, active: true, known: true };
      },
    },
    notifier: {
      async notifyDue(payload) {
        notifications.push(payload);
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // 1. Live update to hybrid 25m -> persists to config.json.
    const setRes = await fetch(`${daemon.url}/api/settings`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 25 }),
    });
    assert.equal(setRes.status, 200);
    const setBody = (await setRes.json()) as {
      ok: boolean;
      triggerMode: string;
      intervalMinutes: number;
    };
    assert.equal(setBody.ok, true);
    assert.equal(setBody.triggerMode, "hybrid");
    assert.equal(setBody.intervalMinutes, 25);

    const diskCfg = loadConfig(homeDir);
    assert.equal(diskCfg.triggerMode, "hybrid");
    assert.equal(diskCfg.intervalMs, 25 * MIN);
    assert.equal(diskCfg.thresholdTokens, 15_000);

    // 2. Inject ENOSPC during POST /api/settings -> restores previous config.json and memory!
    failNextSave = true;
    const failedSetRes = await fetch(`${daemon.url}/api/settings`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ triggerMode: "interval", intervalMinutes: 10 }),
    });
    assert.equal(failedSetRes.status, 500);

    const rolledBackCfg = loadConfig(homeDir);
    assert.equal(rolledBackCfg.triggerMode, "hybrid");
    assert.equal(rolledBackCfg.intervalMs, 25 * MIN);
    const liveAfterRollback = await daemon.getStatus();
    assert.equal(liveAfterRollback.triggerMode, "hybrid");
    assert.equal(liveAfterRollback.intervalMinutes, 25);

    // 3. Restart daemon without overrides -> loads persisted hybrid 25m from config.json!
    await daemon.stop();
    daemon = await startTokenMoveDaemon({
      homeDir,
      store,
      config: { daemonPort: 0 },
      now: () => currentNowMs,
      generateBreakId: () => `brk-set-${++breakSeq}`,
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue(payload) {
          notifications.push(payload);
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });

    const restartedStatus = await daemon.getStatus();
    assert.equal(restartedStatus.triggerMode, "hybrid");
    assert.equal(restartedStatus.intervalMinutes, 25);

    // 4. POST /api/breaks/trigger with notify: true triggers DUE and delivers notification.
    currentNowMs += 2_000;
    const trigRes = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/breaks/trigger",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "X-TokenMove-Token": daemon.authToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ notify: true }),
    });
    assert.equal(trigRes.status, 200);
    const trigBody = JSON.parse(trigRes.body) as {
      ok: boolean;
      breakId: string;
      phase: string;
      created: boolean;
      notified: boolean;
      studioUrl: string;
    };
    assert.equal(trigBody.ok, true);
    assert.equal(trigBody.phase, "DUE");
    assert.equal(trigBody.created, true);
    assert.equal(trigBody.notified, true);
    assert.equal(notifications.length, 1);
    assert.ok(trigBody.studioUrl.includes(`breakId=${trigBody.breakId}`));
  } finally {
    await daemon.stop();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("CLI subprocess: move --no-open, interval 30, interval off, status, and live-lock offline protection", async () => {
  const homeDir = await makeTempDir("tokenmove-int-cli-cmd-");
  const daemon = await startTokenMoveDaemon({
    homeDir,
    config: { daemonPort: 0 },
    activityDetector: {
      async check() {
        return { locked: false, idleMs: 0, active: true, known: true };
      },
    },
    notifier: {
      async notifyDue() {
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // 1. Live `tokenmove interval 30 --port <port>` updates live daemon + config.json.
    const setInt = await runCliSubprocess(
      ["interval", "30", "--port", String(daemon.port)],
      homeDir,
    );
    assert.equal(setInt.exitCode, 0);
    assert.match(setInt.stdout, /mode=interval, interval=30m/);
    assert.equal(loadConfig(homeDir).triggerMode, "interval");
    assert.equal(loadConfig(homeDir).intervalMs, 30 * 60_000);

    // 2. Live `tokenmove status --port <port>` prints Mode and Timer.
    const statusOut = await runCliSubprocess(
      ["status", "--port", String(daemon.port)],
      homeDir,
    );
    assert.equal(statusOut.exitCode, 0);
    assert.match(statusOut.stdout, /Mode:\s+interval/);
    assert.match(statusOut.stdout, /Timer:\s+0s \/ 30m \(30m left\)/);

    // 3. Live `tokenmove move --no-open --port <port>` triggers DUE break and prints studioUrl.
    const moveOut = await runCliSubprocess(
      ["move", "--no-open", "--port", String(daemon.port)],
      homeDir,
    );
    assert.equal(moveOut.exitCode, 0);
    assert.match(moveOut.stdout, /Break:\s+\S+\s+\(DUE\)/);
    assert.match(moveOut.stdout, new RegExp(`http://127\\.0\\.0\\.1:${daemon.port}/\\?breakId=`));

    // 4. Live `tokenmove interval off --port <port>` switches back to token mode.
    const setOff = await runCliSubprocess(
      ["interval", "off", "--port", String(daemon.port)],
      homeDir,
    );
    assert.equal(setOff.exitCode, 0);
    assert.match(setOff.stdout, /mode=token, interval=off/);
    assert.equal(loadConfig(homeDir).triggerMode, "token");
    assert.equal(loadConfig(homeDir).intervalMs, null);

    // 5. While daemon is alive on another port, unreachable `tokenmove interval 20 --port <unused>` refuses to edit config.json.
    const wrongPort = await getUnusedPort();
    const blockedOfflineEdit = await runCliSubprocess(
      ["interval", "20", "--port", String(wrongPort)],
      homeDir,
    );
    assert.equal(blockedOfflineEdit.exitCode, 1);
    assert.match(blockedOfflineEdit.stderr, /Daemon is running/i);
    assert.equal(loadConfig(homeDir).triggerMode, "token");

    // 6. Stop daemon -> offline `tokenmove interval 20 --mode hybrid` saves directly to config.json.
    await daemon.stop();
    const offlineSave = await runCliSubprocess(
      ["interval", "20", "--mode", "hybrid"],
      homeDir,
    );
    assert.equal(offlineSave.exitCode, 0);
    assert.match(offlineSave.stdout, /mode=hybrid, interval=20m/);
    assert.equal(loadConfig(homeDir).triggerMode, "hybrid");
    assert.equal(loadConfig(homeDir).intervalMs, 20 * 60_000);

    // 7. Offline `tokenmove move --no-open` fails with clear hint.
    const offlineMove = await runCliSubprocess(["move", "--no-open"], homeDir);
    assert.equal(offlineMove.exitCode, 1);
    assert.match(offlineMove.stderr, /tokenmove daemon/i);
  } finally {
    await daemon.stop();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration regressions: HIGH-1 sleep/gap discontinuity and HIGH-2 failed active poll anchor reset", async () => {
  const MIN = 60_000;
  const homeDir = await makeTempDir("tokenmove-int-high12-");
  let currentNowMs = 1_700_000_000_000;
  let currentUptimeMs = 100_000;
  let failSave = false;
  const pageMap = new Map<string, MagpieChangePage>();

  class FailControlStore extends TokenMoveStore {
    override async saveState(state: PersistedState): Promise<void> {
      if (failSave) {
        const err = new Error("ENOSPC: disk full") as NodeJS.ErrnoException;
        err.code = "ENOSPC";
        throw err;
      }
      await super.saveState(state);
    }
  }

  const mockMagpie = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cursor = url.searchParams.get("cursor") ?? "";
    if (cursor === "now") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: "cur-1",
          has_more: false,
        }),
      );
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify(
        pageMap.get(cursor) ?? {
          rows: [],
          deleted: [],
          next_cursor: cursor,
          has_more: false,
        },
      ),
    );
  });
  await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");

  const store = new FailControlStore(homeDir);
  const daemon = await startTokenMoveDaemon({
    homeDir,
    store,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
      triggerMode: "hybrid",
      intervalMs: 10 * MIN,
      pollIntervalMs: 5_000,
      thresholdTokens: 50_000,
      activeWindowMs: 15 * MIN,
    },
    now: () => currentNowMs,
    uptimeMs: () => currentUptimeMs,
    activityDetector: {
      async check() {
        return { locked: false, idleMs: 0, active: true, known: true };
      },
    },
    notifier: {
      async notifyDue() {
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // Anchor cursor and initial active sample.
    await daemon.pollOnce();
    currentNowMs += 5_000;
    currentUptimeMs += 5_000;
    await daemon.sampleActivityOnce();
    assert.equal((await daemon.getStatus()).intervalElapsedMs, 5_000);

    // Open active window via task-start.
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.notEqual((await daemon.getStatus()).activeWindowUntilMs, null);

    // HIGH-1a: Simulated sleep/wake where wall clock jumps 20s while uptime advances 5s -> discontinuity closes window and credits 0!
    const sleepStartedAt = currentNowMs;
    currentNowMs += 20_000;
    currentUptimeMs += 5_000;
    await daemon.sampleActivityOnce();
    const afterSleep = await daemon.getStatus();
    assert.equal(afterSleep.intervalElapsedMs, 5_000);
    assert.equal(afterSleep.activeWindowUntilMs, null);

    // Reopen window + ingest delayed row from sleep period -> scores 0.
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    pageMap.set("cur-1", {
      rows: [
        {
          id: "sleep-row",
          origin: "gateway",
          out: 20_000,
          t: new Date(sleepStartedAt + 10_000).toISOString(),
        },
      ],
      deleted: [],
      next_cursor: "cur-2",
      has_more: false,
    });
    await daemon.pollOnce();
    assert.equal((await daemon.getStatus()).virtualTokens, 0);

    // HIGH-1b: 45s wall + uptime gap with pollIntervalMs=5_000 -> credits 0 and closes activeWindow.
    currentNowMs += 45_000;
    currentUptimeMs += 45_000;
    await daemon.sampleActivityOnce();
    const after45s = await daemon.getStatus();
    assert.equal(after45s.intervalElapsedMs, 5_000);
    assert.equal(after45s.activeWindowUntilMs, null);

    // HIGH-2: Failed active poll (ENOSPC at t+5s) clears anchors so next successful poll at t+10s credits 0 (not 10s).
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/signals/task-start",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "Content-Type": "application/json",
        "X-TokenMove-Token": daemon.authToken,
      },
      body: JSON.stringify({ source: "claude" }),
    });
    assert.notEqual((await daemon.getStatus()).activeWindowUntilMs, null);

    currentNowMs += 5_000;
    currentUptimeMs += 5_000;
    failSave = true;
    await assert.rejects(() => daemon.sampleActivityOnce(), /ENOSPC/);
    assert.equal((await daemon.getStatus()).activeWindowUntilMs, null);
    assert.equal((await daemon.getStatus()).intervalElapsedMs, 5_000);

    failSave = false;
    currentNowMs += 5_000;
    currentUptimeMs += 5_000;
    await daemon.sampleActivityOnce();
    assert.equal((await daemon.getStatus()).intervalElapsedMs, 5_000);

    // Next normal 5s step after re-anchoring credits 5s cleanly.
    currentNowMs += 5_000;
    currentUptimeMs += 5_000;
    await daemon.sampleActivityOnce();
    assert.equal((await daemon.getStatus()).intervalElapsedMs, 10_000);
  } finally {
    await daemon.stop();
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration regressions: HIGH-3 independent activity loop and immediate scheduler rearm on settings change", async () => {
  const MIN = 60_000;
  const homeDir = await makeTempDir("tokenmove-int-high3-");
  let magpiePage1Started: () => void = () => {};
  const page1StartedPromise = new Promise<void>((resolve) => {
    magpiePage1Started = resolve;
  });
  let releasePage1: () => void = () => {};
  const page1ReleasePromise = new Promise<void>((resolve) => {
    releasePage1 = resolve;
  });

  let returnMagpieError = true;
  let magpieCursorRequests = 0;

  const mockMagpie = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cursor = url.searchParams.get("cursor") ?? "";
    if (returnMagpieError) {
      magpieCursorRequests += 1;
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unavailable" }));
      return;
    }
    if (cursor === "now") {
      magpieCursorRequests += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: "cur-slow-1",
          has_more: false,
        }),
      );
      return;
    }
    magpiePage1Started();
    void page1ReleasePromise.then(() => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: "cur-slow-2",
          has_more: false,
        }),
      );
    });
  });
  await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
  const magpieAddr = mockMagpie.address();
  assert.ok(magpieAddr && typeof magpieAddr === "object");

  // 1. Start in token mode with long pollIntervalMs=500ms so Magpie error creates 1s+ backoff,
  // then switch to hybrid via /api/settings and verify Magpie rearms immediately without waiting for old backoff.
  const store = new TokenMoveStore(homeDir);
  const daemon = await startTokenMoveDaemon({
    homeDir,
    store,
    config: {
      daemonPort: 0,
      magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
      triggerMode: "token",
      pollIntervalMs: 500,
    },
    activityDetector: {
      async check() {
        return { locked: false, idleMs: 0, active: true, known: true };
      },
    },
    notifier: {
      async notifyDue() {
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: true,
  });

  try {
    // Wait for initial failed Magpie request (1 error -> 1000ms backoff in token mode).
    while (magpieCursorRequests < 1) {
      await new Promise((r) => setTimeout(r, 15));
    }

    // Also fail one more or immediately switch: Magpie is now healthy, switch to hybrid -> rearm schedules Magpie at 500ms.
    returnMagpieError = false;
    const beforeRearmCount = magpieCursorRequests;
    const rearmRes = await fetch(`${daemon.url}/api/settings`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 10 }),
    });
    assert.equal(rearmRes.status, 200);

    // Wait for rearmed Magpie poll to anchor cursor AND then block on slow page 1.
    await page1StartedPromise;
    assert.ok(magpieCursorRequests > beforeRearmCount);

    // While Magpie page 1 is stalled in flight, sampleActivityOnce() & activityTimer continue advancing interval!
    const elapsedBefore = (await daemon.getStatus()).intervalElapsedMs ?? 0;
    await new Promise((r) => setTimeout(r, 1_150));
    const elapsedWhileMagpieStalled = (await daemon.getStatus()).intervalElapsedMs ?? 0;
    assert.ok(
      elapsedWhileMagpieStalled > elapsedBefore + 400,
      `Expected intervalElapsedMs to advance while Magpie stalled (${elapsedBefore} -> ${elapsedWhileMagpieStalled})`,
    );

    releasePage1();
  } finally {
    releasePage1();
    await daemon.stop();
    mockMagpie.closeAllConnections();
    await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration regressions: HIGH-4 persistent ENOSPC rollback, LOW-1 identical settings no-op, MEDIUM-1/2/3/4", async () => {
  const MIN = 60_000;
  const homeDir = await makeTempDir("tokenmove-int-med-");
  let currentNowMs = 1_700_000_000_000;
  let persistentEnospc = false;
  let breakSeq = 0;
  const notifications: DueNotificationPayload[] = [];

  class PersistentEnospcStore extends TokenMoveStore {
    override async saveState(state: PersistedState): Promise<void> {
      if (persistentEnospc) {
        const err = new Error("ENOSPC: no space left") as NodeJS.ErrnoException;
        err.code = "ENOSPC";
        throw err;
      }
      await super.saveState(state);
    }
  }

  const store = new PersistentEnospcStore(homeDir);
  await fs.writeFile(
    path.join(homeDir, "config.json"),
    JSON.stringify({ triggerMode: "interval", intervalMs: 10 * MIN, daemonPort: 0 }),
    "utf8",
  );

  let daemon = await startTokenMoveDaemon({
    homeDir,
    store,
    config: { daemonPort: 0, pollIntervalMs: 5_000, remindThrottleMs: 20 * MIN, snoozeDurationMs: 5 * MIN },
    now: () => currentNowMs,
    generateBreakId: () => `brk-med-${++breakSeq}`,
    activityDetector: {
      async check() {
        return { locked: false, idleMs: 0, active: true, known: true };
      },
    },
    notifier: {
      async notifyDue(payload) {
        notifications.push(payload);
        return { delivered: true, channel: "native" };
      },
    },
    enablePolling: false,
  });

  try {
    // Accumulate 20s in interval 10m mode.
    await daemon.sampleActivityOnce();
    currentNowMs += 10_000;
    await daemon.sampleActivityOnce();
    currentNowMs += 10_000;
    await daemon.sampleActivityOnce();
    assert.equal((await daemon.getStatus()).intervalElapsedMs, 20_000);

    // LOW-1: Reapplying identical settings preserves activeIntervalElapsedMs!
    const sameRes = await fetch(`${daemon.url}/api/settings`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ triggerMode: "interval", intervalMinutes: 10 }),
    });
    assert.equal(sameRes.status, 200);
    assert.equal((await daemon.getStatus()).intervalElapsedMs, 20_000);

    // HIGH-4: Persistent ENOSPC during POST /api/settings (where ALL writes fail) leaves config.json, state.json,
    // memory untouched, and leaves zero .config.json.staged.* temp files!
    const stateBeforeEnospc = await fs.readFile(store.statePath, "utf8");
    const cfgBeforeEnospc = await fs.readFile(path.join(homeDir, "config.json"), "utf8");
    persistentEnospc = true;
    const enospcRes = await fetch(`${daemon.url}/api/settings`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 25 }),
    });
    assert.equal(enospcRes.status, 500);
    persistentEnospc = false;

    assert.equal(await fs.readFile(path.join(homeDir, "config.json"), "utf8"), cfgBeforeEnospc);
    assert.equal(await fs.readFile(store.statePath, "utf8"), stateBeforeEnospc);
    const liveStatus = await daemon.getStatus();
    assert.equal(liveStatus.triggerMode, "interval");
    assert.equal(liveStatus.intervalMinutes, 10);
    assert.equal(liveStatus.intervalElapsedMs, 20_000);
    const homeEntries = await fs.readdir(homeDir);
    assert.equal(
      homeEntries.some((name) => name.startsWith(".config.json.staged.")),
      false,
    );

    // MEDIUM-4: Trigger, snooze, trigger at snooze expiry commits DUE & notifies, second trigger throttles!
    currentNowMs += 1_000;
    const t1 = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/breaks/trigger",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "X-TokenMove-Token": daemon.authToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ notify: true }),
    });
    const t1Body = JSON.parse(t1.body) as { breakId: string; notified: boolean };
    assert.equal(t1Body.notified, true);
    assert.equal(notifications.length, 1);

    const t2 = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/breaks/trigger",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "X-TokenMove-Token": daemon.authToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ notify: true }),
    });
    assert.equal((JSON.parse(t2.body) as { notified: boolean }).notified, false);
    assert.equal(notifications.length, 1);

    // Snooze 2 minutes, advance past expiry, then trigger with notify: true -> commits DUE to disk AND notifies!
    await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/snooze",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "X-TokenMove-Token": daemon.authToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ breakId: t1Body.breakId, minutes: 2 }),
    });
    currentNowMs += 2 * MIN;
    const tAtExpiry = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/breaks/trigger",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "X-TokenMove-Token": daemon.authToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ notify: true }),
    });
    const tExpiryBody = JSON.parse(tAtExpiry.body) as { phase: string; notified: boolean };
    assert.equal(tExpiryBody.phase, "DUE");
    assert.equal(tExpiryBody.notified, true);
    assert.equal(notifications.length, 2);
    assert.equal((await store.loadState(currentNowMs)).phase, "DUE");

    // MEDIUM-1: Start exercising on Tab A, then Tab B sends delayed manual-complete -> does NOT clear Tab A!
    const cycleStart = (await daemon.getStatus()).cycleStartedAtMs;
    assert.equal(typeof cycleStart, "number");
    const startRes = await fetch(`${daemon.url}/api/breaks/${t1Body.breakId}/start`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId: "att-tab-a" }),
    });
    assert.equal(startRes.status, 200);

    const delayedManual = await fetch(`${daemon.url}/api/breaks/manual-complete`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({
        breakId: "manual-delayed-1",
        expectedCycleStartedAtMs: cycleStart,
      }),
    });
    assert.equal(delayedManual.status, 200);
    const delayedBody = (await delayedManual.json()) as {
      ok: boolean;
      phase: string;
      resetCycle?: boolean;
    };
    assert.equal(delayedBody.ok, true);
    assert.equal(delayedBody.resetCycle, false);
    assert.equal((await daemon.getStatus()).phase, "EXERCISING");
    assert.equal((await daemon.getStatus()).activeBreakId, t1Body.breakId);
    assert.equal((await daemon.getStatus()).stats?.completedCount, 1);

    // Finish Tab A break, then switch to token mode (COOLDOWN), then test MEDIUM-2 & MEDIUM-3!
    await fetch(`${daemon.url}/api/breaks/${t1Body.breakId}/complete`, {
      method: "POST",
      headers: { Origin: daemon.url },
    });
    await fetch(`${daemon.url}/api/settings`, {
      method: "POST",
      headers: { Origin: daemon.url, "Content-Type": "application/json" },
      body: JSON.stringify({ triggerMode: "token", intervalMinutes: null }),
    });
    const dueForCooldown = await rawHttpRequest({
      port: daemon.port,
      method: "POST",
      path: "/api/breaks/trigger",
      headers: {
        Host: `127.0.0.1:${daemon.port}`,
        "X-TokenMove-Token": daemon.authToken,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    const cooldownBreakId = (JSON.parse(dueForCooldown.body) as { breakId: string }).breakId;
    await fetch(`${daemon.url}/api/breaks/${cooldownBreakId}/complete`, {
      method: "POST",
      headers: { Origin: daemon.url },
    });
    assert.equal((await daemon.getStatus()).phase, "COOLDOWN");

    // MEDIUM-3: While daemon holds lock, offline CLI `tokenmove interval 10 --port <unused>` fails cleanly due to ELOCKED.
    const unusedPort = await getUnusedPort();
    const blockedCli = await runCliSubprocess(
      ["interval", "10", "--port", String(unusedPort)],
      homeDir,
    );
    assert.equal(blockedCli.exitCode, 1);
    assert.match(blockedCli.stderr, /Daemon is running/i);

    // Stop daemon -> offline `tokenmove interval 10` edits config.json while holding daemon lock -> restart exits COOLDOWN!
    await daemon.stop();
    const offlineCli = await runCliSubprocess(["interval", "10"], homeDir);
    assert.equal(offlineCli.exitCode, 0);

    daemon = await startTokenMoveDaemon({
      homeDir,
      store,
      config: { daemonPort: 0, pollIntervalMs: 5_000 },
      now: () => currentNowMs,
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });
    const afterCooldownToInterval = await daemon.getStatus();
    assert.equal(afterCooldownToInterval.triggerMode, "interval");
    assert.equal(afterCooldownToInterval.phase, "CHARGING");

    // MEDIUM-2b: Offline shortening of interval (45m with 25m elapsed -> 10m) resets elapsed at startup instead of instant DUE.
    await daemon.stop();
    await fs.writeFile(
      path.join(homeDir, "config.json"),
      JSON.stringify({ triggerMode: "interval", intervalMs: 10 * MIN, daemonPort: 0 }),
      "utf8",
    );
    const savedState = await store.loadState(currentNowMs);
    await store.saveState({
      ...savedState,
      phase: "CHARGING",
      activeIntervalElapsedMs: 25 * MIN,
      scheduleTriggerMode: "interval",
      scheduleIntervalMs: 45 * MIN,
    });

    daemon = await startTokenMoveDaemon({
      homeDir,
      store,
      config: { daemonPort: 0, pollIntervalMs: 5_000 },
      now: () => currentNowMs,
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });
    const afterShortened = await daemon.getStatus();
    assert.equal(afterShortened.phase, "CHARGING");
    assert.equal(afterShortened.intervalElapsedMs, 0);
    assert.equal(afterShortened.intervalMinutes, 10);

    // MEDIUM-3b: Daemon acquires lock BEFORE loading config.json.
    await daemon.stop();
    class LockBeforeConfigStore extends TokenMoveStore {
      override async acquireDaemonLock() {
        const handle = await super.acquireDaemonLock();
        await fs.writeFile(
          path.join(homeDir, "config.json"),
          JSON.stringify({ triggerMode: "hybrid", intervalMs: 17 * MIN, daemonPort: 0 }),
          "utf8",
        );
        return handle;
      }
    }
    daemon = await startTokenMoveDaemon({
      homeDir,
      store: new LockBeforeConfigStore(homeDir),
      config: { daemonPort: 0, pollIntervalMs: 5_000 },
      now: () => currentNowMs,
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });
    const afterLockOrder = await daemon.getStatus();
    assert.equal(afterLockOrder.triggerMode, "hybrid");
    assert.equal(afterLockOrder.intervalMinutes, 17);
  } finally {
    await daemon.stop();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("daemon integration regressions: HIGH-1 wake Magpie/hook discontinuity, HIGH-2 commit rollback & crash recovery, MEDIUM-1 cycleGeneration, MEDIUM-3, MEDIUM-A, LOW-A, LOW-C", async () => {
  const MIN = 60_000;

  // 1. HIGH-1: Magpie page arriving on wake BEFORE sampleActivityOnce() charges 0 tokens,
  // and task-start hook arriving on wake opens a fresh activeWindow at wake time (sleep rows score 0, post-wake rows score!).
  {
    const homeDir = await makeTempDir("tokenmove-int-wake-");
    let currentNowMs = 1_700_000_000_000;
    let currentUptimeMs = 100_000;
    const pageMap = new Map<string, MagpieChangePage>();

    const mockMagpie = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const cursor = url.searchParams.get("cursor") ?? "";
      if (cursor === "now") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            rows: [],
            deleted: [],
            next_cursor: "cur-w1",
            has_more: false,
          }),
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          pageMap.get(cursor) ?? {
            rows: [],
            deleted: [],
            next_cursor: cursor,
            has_more: false,
          },
        ),
      );
    });
    await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
    const magpieAddr = mockMagpie.address();
    assert.ok(magpieAddr && typeof magpieAddr === "object");

    const daemon = await startTokenMoveDaemon({
      homeDir,
      config: {
        daemonPort: 0,
        magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
        triggerMode: "hybrid",
        intervalMs: 10 * MIN,
        pollIntervalMs: 5_000,
        thresholdTokens: 50_000,
        activeWindowMs: 15 * MIN,
      },
      now: () => currentNowMs,
      uptimeMs: () => currentUptimeMs,
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });

    try {
      await daemon.pollOnce();
      // Open pre-sleep active window and establish sample anchor (advance 5s so sample doesn't hit <=0ms interval gap).
      currentNowMs += 5_000;
      currentUptimeMs += 5_000;
      await rawHttpRequest({
        port: daemon.port,
        method: "POST",
        path: "/api/signals/task-start",
        headers: {
          Host: `127.0.0.1:${daemon.port}`,
          "Content-Type": "application/json",
          "X-TokenMove-Token": daemon.authToken,
        },
        body: JSON.stringify({ source: "claude" }),
      });
      await daemon.sampleActivityOnce();
      assert.notEqual((await daemon.getStatus()).activeWindowUntilMs, null);

      // Simulate sleep: wall advances 60s while uptime advances only 5s.
      const sleepStartedAt = currentNowMs;
      currentNowMs += 60_000;
      currentUptimeMs += 5_000;
      pageMap.set("cur-w1", {
        rows: [
          {
            id: "wake-before-sample-row",
            origin: "gateway",
            out: 15_000,
            t: new Date(sleepStartedAt + 30_000).toISOString(),
          },
        ],
        deleted: [],
        next_cursor: "cur-w2",
        has_more: false,
      });

      // Magpie poll runs BEFORE sampleActivityOnce -> discontinuity closes window and scores 0!
      // Trigger poll via a second daemon call? No, pollOnce() runs sampleActivityOnce then pollMagpieOnce;
      // use a second test scenario for task-start hook on wake, and here let's use a 1-step Magpie-only path?
      // Wait: daemon doesn't expose pollMagpieOnce directly, so let's also test Magpie-before-sample with enablePolling: true
      // or verify task-start hook on wake right here AND Magpie-before-sample via fast magpie poll below!
      const hookWakeRes = await rawHttpRequest({
        port: daemon.port,
        method: "POST",
        path: "/api/signals/task-start",
        headers: {
          Host: `127.0.0.1:${daemon.port}`,
          "Content-Type": "application/json",
          "X-TokenMove-Token": daemon.authToken,
        },
        body: JSON.stringify({ source: "claude" }),
      });
      assert.equal(hookWakeRes.status, 200);
      const afterWakeHook = await daemon.getStatus();
      assert.equal(afterWakeHook.activeWindowUntilMs, currentNowMs + 15 * MIN);

      // First poll consumes cur-w1 (sleep-period row scores 0); second poll consumes cur-w2 (post-wake row scores 5_000)!
      pageMap.set("cur-w2", {
        rows: [
          {
            id: "post-wake-row",
            origin: "gateway",
            out: 5_000,
            t: new Date(currentNowMs + 1_000).toISOString(),
          },
        ],
        deleted: [],
        next_cursor: "cur-w3",
        has_more: false,
      });
      await daemon.pollOnce();
      assert.equal((await daemon.getStatus()).virtualTokens, 0);
      currentNowMs += 5_000;
      currentUptimeMs += 5_000;
      await daemon.pollOnce();
      assert.equal((await daemon.getStatus()).virtualTokens, 5_000);
    } finally {
      await daemon.stop();
      mockMagpie.closeAllConnections();
      await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  }

  // 1b. HIGH-1: Scheduled Magpie poll arriving on wake BEFORE sampleActivityOnce() closes activeWindow and charges 0 tokens.
  {
    const homeDir = await makeTempDir("tokenmove-int-wake-sched-");
    let currentNowMs = 1_700_000_000_000;
    let currentUptimeMs = 100_000;
    let activityCalls = 0;
    let magpiePageCalls = 0;
    let firstPageArrived: () => void = () => {};
    const firstPageArrivedPromise = new Promise<void>((resolve) => {
      firstPageArrived = resolve;
    });
    let releaseFirstPage: () => void = () => {};
    const releaseFirstPagePromise = new Promise<void>((resolve) => {
      releaseFirstPage = resolve;
    });

    const mockMagpie = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const cursor = url.searchParams.get("cursor") ?? "";
      if (cursor === "now") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            rows: [],
            deleted: [],
            next_cursor: "cur-s1",
            has_more: false,
          }),
        );
        return;
      }
      magpiePageCalls += 1;
      if (magpiePageCalls === 1) {
        firstPageArrived();
        void releaseFirstPagePromise.then(() => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              rows: [
                {
                  id: "sleep-row-before-sampler",
                  origin: "gateway",
                  out: 25_000,
                  t: new Date(currentNowMs - 20_000).toISOString(),
                },
              ],
              deleted: [],
              next_cursor: "cur-s2",
              has_more: false,
            }),
          );
        });
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: cursor,
          has_more: false,
        }),
      );
    });
    await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
    const magpieAddr = mockMagpie.address();
    assert.ok(magpieAddr && typeof magpieAddr === "object");

    const store = new TokenMoveStore(homeDir);
    const seed = await store.loadState(currentNowMs, "gateway-only");
    await store.saveState({
      ...seed,
      cursor: "cur-s1",
      scheduleTriggerMode: "token",
      scheduleIntervalMs: null,
    });

    const daemon = await startTokenMoveDaemon({
      homeDir,
      store,
      config: {
        daemonPort: 0,
        magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
        triggerMode: "token",
        pollIntervalMs: 5_000,
        thresholdTokens: 50_000,
        activeWindowMs: 15 * MIN,
      },
      now: () => currentNowMs,
      uptimeMs: () => currentUptimeMs,
      activityDetector: {
        async check() {
          activityCalls += 1;
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: true,
    });

    try {
      await firstPageArrivedPromise;
      while ((await daemon.getStatus()).lastPollAtMs === null) {
        await new Promise((r) => setTimeout(r, 10));
      }
      await rawHttpRequest({
        port: daemon.port,
        method: "POST",
        path: "/api/signals/task-start",
        headers: {
          Host: `127.0.0.1:${daemon.port}`,
          "Content-Type": "application/json",
          "X-TokenMove-Token": daemon.authToken,
        },
        body: JSON.stringify({ source: "claude" }),
      });
      assert.notEqual((await daemon.getStatus()).activeWindowUntilMs, null);

      // Simulate sleep/wake BEFORE sampleActivityOnce() runs again, then release page 1.
      currentNowMs += 60_000;
      currentUptimeMs += 5_000;
      releaseFirstPage();
      while ((await store.loadState(currentNowMs)).cursor !== "cur-s2") {
        await new Promise((r) => setTimeout(r, 10));
      }
      const status = await daemon.getStatus();
      assert.equal(status.virtualTokens, 0);
      assert.equal(status.activeWindowUntilMs, null);
    } finally {
      releaseFirstPage();
      await daemon.stop();
      mockMagpie.closeAllConnections();
      await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  }

  // 2. HIGH-2: Injected failure on stagedConfig.commit() restores exact pre-update state with zero allocation;
  // AND when restore() also fails, state.json.rollback stays on disk and next startup recovers exact old activeIntervalElapsedMs!
  {
    const homeDir = await makeTempDir("tokenmove-int-high2-");
    let currentNowMs = 1_700_000_000_000;
    let failCommit = false;
    let failRestore = false;

    class FailRestoreStore extends TokenMoveStore {
      override async prepareStateRollback(txId: string) {
        const prepared = await super.prepareStateRollback(txId);
        return {
          ...prepared,
          async restore() {
            if (failRestore) {
              throw new Error("simulated crash before restore");
            }
            await prepared.restore();
          },
        };
      }
    }

    await fs.writeFile(
      path.join(homeDir, "config.json"),
      JSON.stringify({ triggerMode: "interval", intervalMs: 10 * MIN, daemonPort: 0 }),
      "utf8",
    );

    const store = new FailRestoreStore(homeDir);
    let daemon = await startTokenMoveDaemon({
      homeDir,
      store,
      config: { daemonPort: 0, pollIntervalMs: 5_000 },
      now: () => currentNowMs,
      stageConfigPatchFn: async (dir, patch) => {
        const real = await stageConfigPatch(dir, patch);
        return {
          ...real,
          async commit() {
            if (failCommit) {
              throw new Error("EIO: injected commit failure");
            }
            await real.commit();
          },
        };
      },
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });

    try {
      await daemon.sampleActivityOnce();
      for (let i = 0; i < 3; i += 1) {
        currentNowMs += 10_000;
        await daemon.sampleActivityOnce();
      }
      assert.equal((await daemon.getStatus()).intervalElapsedMs, 30_000);
      const beforeInode = (await fs.stat(store.statePath)).ino;

      // 2a. Injected commit() failure -> restore() recovers exact original inode and 30_000ms elapsed!
      failCommit = true;
      const failRes = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 25 }),
      });
      assert.equal(failRes.status, 500);
      assert.equal((await fs.stat(store.statePath)).ino, beforeInode);
      assert.equal((await store.loadState(currentNowMs)).activeIntervalElapsedMs, 30_000);
      assert.equal(loadConfig(homeDir).triggerMode, "interval");

      // 2b. Simulate crash where BOTH commit() and restore() fail -> state.json.rollback remains on disk,
      // and next startup recovers exact 30_000ms elapsed!
      failRestore = true;
      const crashRes = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 25 }),
      });
      assert.equal(crashRes.status, 500);
      assert.ok(await fs.stat(store.rollbackStatePath));
      failCommit = false;
      failRestore = false;

      await daemon.stop();
      daemon = await startTokenMoveDaemon({
        homeDir,
        store: new TokenMoveStore(homeDir),
        config: { daemonPort: 0, pollIntervalMs: 5_000 },
        now: () => currentNowMs,
        activityDetector: {
          async check() {
            return { locked: false, idleMs: 0, active: true, known: true };
          },
        },
        notifier: {
          async notifyDue() {
            return { delivered: true, channel: "native" };
          },
        },
        enablePolling: false,
      });
      const recoveredStatus = await daemon.getStatus();
      assert.equal(recoveredStatus.triggerMode, "interval");
      assert.equal(recoveredStatus.intervalElapsedMs, 30_000);
    } finally {
      await daemon.stop();
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  }

  // 3. MEDIUM-1: COOLDOWN break with old expectedCycleGeneration cannot be cleared by delayed manual-complete.
  {
    const homeDir = await makeTempDir("tokenmove-int-med1-gen-");
    let currentNowMs = 1_700_000_000_000;
    let breakSeq = 0;
    const daemon = await startTokenMoveDaemon({
      homeDir,
      config: { daemonPort: 0, triggerMode: "token", pollIntervalMs: 5_000 },
      now: () => currentNowMs,
      generateBreakId: () => `brk-m1-${++breakSeq}`,
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });

    try {
      const s0 = await daemon.getStatus();
      const firstTrig = await daemon.triggerBreak(false);
      assert.ok(firstTrig.breakId);
      await fetch(`${daemon.url}/api/breaks/${firstTrig.breakId}/complete`, {
        method: "POST",
        headers: { Origin: daemon.url },
      });

      const sCooldown = await daemon.getStatus();
      assert.equal(sCooldown.phase, "COOLDOWN");
      assert.equal(sCooldown.cycleStartedAtMs, s0.cycleStartedAtMs);
      assert.equal(sCooldown.cycleGeneration, (s0.cycleGeneration ?? 0) + 1);

      const secondTrig = await daemon.triggerBreak(false);
      assert.equal((await daemon.getStatus()).phase, "DUE");

      const delayedManual = await fetch(`${daemon.url}/api/breaks/manual-complete`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({
          breakId: "manual-old-gen",
          expectedCycleStartedAtMs: s0.cycleStartedAtMs,
          expectedCycleGeneration: s0.cycleGeneration,
        }),
      });
      assert.equal(delayedManual.status, 200);
      const delayedJson = (await delayedManual.json()) as {
        ok: boolean;
        resetCycle?: boolean;
        phase?: string;
      };
      assert.equal(delayedJson.ok, true);
      assert.equal(delayedJson.resetCycle, false);
      assert.equal((await daemon.getStatus()).phase, "DUE");
      assert.equal((await daemon.getStatus()).activeBreakId, secondTrig.breakId);
    } finally {
      await daemon.stop();
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  }

  // 4. MEDIUM-3: `daemon --interval 30` derives mode AFTER acquiring daemon lock, preserving "hybrid" on disk.
  // 5. NEW MEDIUM-A: Starting with CLI override `--interval 30` (over disk "token") + POST /api/settings {interval, 30}
  //    persists to config.json while preserving activeIntervalElapsedMs!
  {
    const homeDir = await makeTempDir("tokenmove-int-med3-meda-");
    const cliPort = await getUnusedPort();
    await fs.writeFile(
      path.join(homeDir, "config.json"),
      JSON.stringify({ triggerMode: "hybrid", intervalMs: 45 * MIN, daemonPort: 0 }),
      "utf8",
    );

    const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));
    const child = spawn(
      process.execPath,
      [cliPath, "daemon", "--interval", "30", "--port", String(cliPort)],
      {
        env: { ...process.env, TOKENMOVE_HOME: homeDir },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    try {
      const listeningUrl = await new Promise<string>((resolve, reject) => {
        let out = "";
        let err = "";
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for daemon startup. stdout=${out} stderr=${err}`));
        }, 5_000);
        child.stdout.on("data", (chunk: Buffer) => {
          out += chunk.toString("utf8");
          const match = /http:\/\/127\.0\.0\.1:\d+/.exec(out);
          if (match) {
            clearTimeout(timer);
            resolve(match[0]);
          }
        });
        child.stderr.on("data", (chunk: Buffer) => {
          err += chunk.toString("utf8");
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`Daemon exited early (${code}). stderr=${err}`));
        });
      });

      const statusRes = await fetch(`${listeningUrl}/api/status`);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        triggerMode: string;
        intervalMinutes: number;
      };
      assert.equal(statusJson.triggerMode, "hybrid");
      assert.equal(statusJson.intervalMinutes, 30);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exitPromise = new Promise<void>((resolve) =>
          child.once("exit", () => resolve()),
        );
        child.kill("SIGTERM");
        await exitPromise;
      }
    }

    // NEW MEDIUM-A: disk config has "token", daemon starts with CLI override interval 30m,
    // accumulates 15s, then POST /api/settings { triggerMode: "interval", intervalMinutes: 30 }
    // persists to disk AND preserves 15_000ms activeIntervalElapsedMs!
    let currentNowMs = 1_700_000_000_000;
    await fs.writeFile(
      path.join(homeDir, "config.json"),
      JSON.stringify({ triggerMode: "token", intervalMs: null, daemonPort: 0 }),
      "utf8",
    );
    const daemon = await startTokenMoveDaemon({
      homeDir,
      config: { daemonPort: 0, intervalMs: 30 * MIN, pollIntervalMs: 5_000 },
      now: () => currentNowMs,
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });
    try {
      assert.equal(daemon.config.triggerMode, "interval");
      await daemon.sampleActivityOnce();
      currentNowMs += 15_000;
      await daemon.sampleActivityOnce();
      assert.equal((await daemon.getStatus()).intervalElapsedMs, 15_000);

      const persistRes = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "interval", intervalMinutes: 30 }),
      });
      assert.equal(persistRes.status, 200);
      assert.equal((await daemon.getStatus()).intervalElapsedMs, 15_000);
      const diskAfter = loadConfig(homeDir);
      assert.equal(diskAfter.triggerMode, "interval");
      assert.equal(diskAfter.intervalMs, 30 * MIN);
    } finally {
      await daemon.stop();
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  }

  // 6. NEW LOW-A: Stale in-flight Magpie failure from older schedulerGeneration after POST /api/settings rearm
  // does NOT mark magpieHealthy = false or inflate consecutivePollErrors on the new generation.
  {
    const homeDir = await makeTempDir("tokenmove-int-lowa-");
    let holdFirstReq = true;
    let firstReqArrived: () => void = () => {};
    const firstReqPromise = new Promise<void>((resolve) => {
      firstReqArrived = resolve;
    });
    let releaseFirstReqWithFailure: () => void = () => {};
    const firstReqGate = new Promise<void>((resolve) => {
      releaseFirstReqWithFailure = resolve;
    });

    const mockMagpie = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const cursor = url.searchParams.get("cursor") ?? "";
      if (holdFirstReq && cursor === "now") {
        holdFirstReq = false;
        firstReqArrived();
        void firstReqGate.then(() => {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "stale gen 0 failure" }));
        });
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          rows: [],
          deleted: [],
          next_cursor: cursor === "now" ? "cur-lowa-1" : cursor,
          has_more: false,
        }),
      );
    });
    await new Promise<void>((resolve) => mockMagpie.listen(0, "127.0.0.1", () => resolve()));
    const magpieAddr = mockMagpie.address();
    assert.ok(magpieAddr && typeof magpieAddr === "object");

    const daemon = await startTokenMoveDaemon({
      homeDir,
      config: {
        daemonPort: 0,
        magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
        triggerMode: "token",
        pollIntervalMs: 500,
      },
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: true,
    });

    try {
      await firstReqPromise;
      const rearmRes = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 10 }),
      });
      assert.equal(rearmRes.status, 200);

      // Fail the stale gen-0 request AFTER rearm -> magpieHealthy must remain true!
      releaseFirstReqWithFailure();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal((await daemon.getStatus()).magpieHealthy, true);
    } finally {
      releaseFirstReqWithFailure();
      await daemon.stop();
      mockMagpie.closeAllConnections();
      await new Promise<void>((resolve) => mockMagpie.close(() => resolve()));
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  }

  // 7. NEW LOW-C: Offline `tokenmove status` and `tokenmove interval` reconcile schedule in memory
  // without mutating state.json on disk.
  {
    const homeDir = await makeTempDir("tokenmove-int-lowc-");
    const unusedPort = await getUnusedPort();
    const store = new TokenMoveStore(homeDir);
    const nowMs = Date.now();
    const baseState = await store.loadState(nowMs, "gateway-only");

    try {
      // Case A: Shortened 45m -> 10m offline with 25m elapsed -> status & interval show 0% and 10m left.
      await fs.writeFile(
        path.join(homeDir, "config.json"),
        JSON.stringify({
          triggerMode: "interval",
          intervalMs: 10 * MIN,
          daemonPort: unusedPort,
        }),
        "utf8",
      );
      await store.saveState({
        ...baseState,
        phase: "CHARGING",
        activeIntervalElapsedMs: 25 * MIN,
        scheduleTriggerMode: "interval",
        scheduleIntervalMs: 45 * MIN,
      });
      const stateTextBefore = await fs.readFile(store.statePath, "utf8");

      const statusJsonRes = await runCliSubprocess(["status", "--json"], homeDir);
      assert.equal(statusJsonRes.exitCode, 0);
      const statusJson = JSON.parse(statusJsonRes.stdout) as {
        offline: boolean;
        phase: string;
        percent: number;
        intervalElapsedMs: number;
        intervalRemainingMs: number;
      };
      assert.equal(statusJson.offline, true);
      assert.equal(statusJson.phase, "CHARGING");
      assert.equal(statusJson.percent, 0);
      assert.equal(statusJson.intervalElapsedMs, 0);
      assert.equal(statusJson.intervalRemainingMs, 10 * MIN);

      const intervalQueryRes = await runCliSubprocess(["interval"], homeDir);
      assert.equal(intervalQueryRes.exitCode, 0);
      assert.match(intervalQueryRes.stdout, /Remaining:\s+10m/);
      assert.match(intervalQueryRes.stdout, /Phase:\s+CHARGING/);

      // Case B: Switching "token" COOLDOWN -> "interval" offline displays CHARGING.
      await store.saveState({
        ...baseState,
        phase: "COOLDOWN",
        cooldownUntilMs: nowMs + 15 * MIN,
        scheduleTriggerMode: "token",
        scheduleIntervalMs: null,
      });
      const cooldownSwitchRes = await runCliSubprocess(["status", "--json"], homeDir);
      assert.equal(cooldownSwitchRes.exitCode, 0);
      const cooldownSwitchJson = JSON.parse(cooldownSwitchRes.stdout) as {
        phase: string;
        cooldownUntilMs: number | null;
        percent: number;
        intervalRemainingMs: number;
      };
      assert.equal(cooldownSwitchJson.phase, "CHARGING");
      assert.equal(cooldownSwitchJson.cooldownUntilMs, null);
      assert.equal(cooldownSwitchJson.percent, 0);
      assert.equal(cooldownSwitchJson.intervalRemainingMs, 10 * MIN);

      const cooldownIntervalRes = await runCliSubprocess(["interval"], homeDir);
      assert.equal(cooldownIntervalRes.exitCode, 0);
      assert.match(cooldownIntervalRes.stdout, /Phase:\s+CHARGING/);
      assert.match(cooldownIntervalRes.stdout, /Remaining:\s+10m/);

      // Ensure read-only offline CLI never wrote to state.json when checking Case A's disk snapshot:
      // (Re-verify Case A doesn't write state.json)
      await store.saveState({
        ...baseState,
        phase: "CHARGING",
        activeIntervalElapsedMs: 25 * MIN,
        scheduleTriggerMode: "interval",
        scheduleIntervalMs: 45 * MIN,
      });
      await runCliSubprocess(["status"], homeDir);
      await runCliSubprocess(["interval"], homeDir);
      assert.equal(await fs.readFile(store.statePath, "utf8"), stateTextBefore);
    } finally {
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  }
});

test("daemon integration Wave 3 regressions: first-hook clock baseline, txId rollback with CLI override, live pending-rollback resolution, and strict config read", async () => {
  const MIN = 60_000;

  // 1. Item 1: First active task-start hook (before any sampleActivityOnce) establishes clock baseline so subsequent sleep before Magpie poll charges 0 tokens.
  {
    const homeDir = await makeTempDir("tokenmove-int-w3-hookbase-");
    let currentNowMs = 1_700_000_000_000;
    let currentUptimeMs = 100_000;
    const pageMap = new Map<string, MagpieChangePage>();

    const mockMagpie = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const cursor = url.searchParams.get("cursor") ?? "";
      if (cursor === "now") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            rows: [],
            deleted: [],
            next_cursor: "cur-hb1",
            has_more: false,
          }),
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          pageMap.get(cursor) ?? {
            rows: [],
            deleted: [],
            next_cursor: cursor,
            has_more: false,
          },
        ),
      );
    });
    await new Promise<void>((r) => mockMagpie.listen(0, "127.0.0.1", () => r()));
    const magpieAddr = mockMagpie.address();
    assert.ok(magpieAddr && typeof magpieAddr === "object");

    const store = new TokenMoveStore(homeDir);
    const init = await store.loadState(currentNowMs, "gateway-only");
    await store.saveState({ ...init, cursor: "cur-hb1" });

    const daemon = await startTokenMoveDaemon({
      homeDir,
      store,
      config: {
        daemonPort: 0,
        magpieBaseUrl: `http://127.0.0.1:${magpieAddr.port}`,
        triggerMode: "token",
        pollIntervalMs: 5_000,
        thresholdTokens: 50_000,
        activeWindowMs: 15 * MIN,
      },
      now: () => currentNowMs,
      uptimeMs: () => currentUptimeMs,
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });

    try {
      // First active task-start hook right after startup (no sampleActivityOnce called yet).
      const hookRes = await rawHttpRequest({
        port: daemon.port,
        method: "POST",
        path: "/api/signals/task-start",
        headers: {
          Host: `127.0.0.1:${daemon.port}`,
          "Content-Type": "application/json",
          "X-TokenMove-Token": daemon.authToken,
        },
        body: JSON.stringify({ source: "claude" }),
      });
      assert.equal(hookRes.status, 200);
      assert.notEqual((await daemon.getStatus()).activeWindowUntilMs, null);

      // Laptop sleeps 8 minutes before any activity sample runs!
      const sleepRowTs = new Date(currentNowMs + 60_000).toISOString();
      currentNowMs += 8 * MIN;
      currentUptimeMs += 2_000;
      pageMap.set("cur-hb1", {
        rows: [
          {
            id: "sleep-after-first-hook",
            origin: "gateway",
            out: 25_000,
            t: sleepRowTs,
          },
        ],
        deleted: [],
        next_cursor: "cur-hb2",
        has_more: false,
      });

      await daemon.pollOnce();
      const afterWake = await daemon.getStatus();
      assert.equal(afterWake.virtualTokens, 0);
      assert.equal(afterWake.activeWindowUntilMs, null);
    } finally {
      await daemon.stop();
      mockMagpie.closeAllConnections();
      await new Promise<void>((r) => mockMagpie.close(() => r()));
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  }

  // 2. Items 2, 4, 6: CLI --interval override txId crash recovery, live pending-rollback resolution on next updateSettings, and EACCES config read failure.
  {
    const homeDir = await makeTempDir("tokenmove-int-w3-txid-");
    let currentNowMs = 1_700_000_000_000;
    let failCommit = false;
    let failRestore = false;
    let failRecover = false;

    class FailRestoreStore extends TokenMoveStore {
      override async prepareStateRollback(txId: string) {
        const prepared = await super.prepareStateRollback(txId);
        return {
          ...prepared,
          async restore() {
            if (failRestore) {
              throw new Error("simulated restore crash");
            }
            await prepared.restore();
          },
        };
      }

      override async recoverPendingStateRollback(committedTxId: string | null) {
        if (failRecover) {
          throw new Error("simulated recovery disk failure");
        }
        return super.recoverPendingStateRollback(committedTxId);
      }
    }

    // Disk config.json is 10m, but daemon launches with CLI override 15m!
    await fs.writeFile(
      path.join(homeDir, "config.json"),
      JSON.stringify({ triggerMode: "interval", intervalMs: 10 * MIN, daemonPort: 0 }),
      "utf8",
    );

    const store = new FailRestoreStore(homeDir);
    let daemon = await startTokenMoveDaemon({
      homeDir,
      store,
      config: { daemonPort: 0, intervalMs: 15 * MIN, pollIntervalMs: 5_000 },
      now: () => currentNowMs,
      stageConfigPatchFn: async (dir, patch) => {
        const real = await stageConfigPatch(dir, patch);
        return {
          ...real,
          async commit() {
            if (failCommit) {
              throw new Error("EIO: injected commit failure");
            }
            await real.commit();
          },
        };
      },
      activityDetector: {
        async check() {
          return { locked: false, idleMs: 0, active: true, known: true };
        },
      },
      notifier: {
        async notifyDue() {
          return { delivered: true, channel: "native" };
        },
      },
      enablePolling: false,
    });

    try {
      await daemon.sampleActivityOnce();
      for (let i = 0; i < 3; i += 1) {
        currentNowMs += 10_000;
        await daemon.sampleActivityOnce();
      }
      assert.equal((await daemon.getStatus()).intervalElapsedMs, 30_000);
      assert.equal((await daemon.getStatus()).intervalMinutes, 15);

      // Crash BOTH commit() and restore() -> leaves state.json.rollback + state.json.rollback.tx on disk!
      failCommit = true;
      failRestore = true;
      const failBothRes = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 25 }),
      });
      assert.equal(failBothRes.status, 500);
      await fs.stat(store.rollbackStatePath);
      await fs.stat(store.rollbackMetaPath);

      // Item 4: Next live POST /api/settings (where commit still fails, but restore works) resolves pending rollback FIRST
      // so the original 30_000ms state (NOT the uncommitted 0ms candidate) is backed up and restored!
      failRestore = false;
      const secondFailRes = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 20 }),
      });
      assert.equal(secondFailRes.status, 500);
      assert.equal((await store.loadState(currentNowMs)).activeIntervalElapsedMs, 30_000);
      await assert.rejects(
        () => fs.stat(store.rollbackMetaPath),
        (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
      );

      // Item 4b (Wave 4 HIGH): After failed commit()+restore(), an intervening manual exercise completion:
      // - fails with 500 while rollback recovery is still failing (never falsely acknowledges completion),
      // - resolves the pending rollback FIRST once disk recovers, writes the completion, and
      // - is NEVER erased by a subsequent no-op POST /api/settings or daemon restart!
      const statusBeforeManual = await daemon.getStatus();
      failCommit = true;
      failRestore = true;
      const failBeforeManual = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 25 }),
      });
      assert.equal(failBeforeManual.status, 500);
      await fs.stat(store.rollbackMetaPath);

      failRecover = true;
      const blockedManualRes = await fetch(`${daemon.url}/api/breaks/manual-complete`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({
          breakId: "manual-after-failed-rb",
          expectedCycleStartedAtMs: statusBeforeManual.cycleStartedAtMs,
          expectedCycleGeneration: statusBeforeManual.cycleGeneration,
        }),
      });
      assert.equal(blockedManualRes.status, 500);
      assert.equal((await daemon.getStatus()).stats?.completedCount, 0);

      failRecover = false;
      const okManualRes = await fetch(`${daemon.url}/api/breaks/manual-complete`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({
          breakId: "manual-after-failed-rb",
          expectedCycleStartedAtMs: statusBeforeManual.cycleStartedAtMs,
          expectedCycleGeneration: statusBeforeManual.cycleGeneration,
        }),
      });
      assert.equal(okManualRes.status, 200);
      await assert.rejects(
        () => fs.stat(store.rollbackMetaPath),
        (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
      );
      assert.ok(
        (await store.loadState(currentNowMs)).completedBreaks["manual-after-failed-rb"],
      );

      // Subsequent no-op POST /api/settings (matching 15m) must preserve the acknowledged manual completion on disk!
      failCommit = false;
      failRestore = false;
      const noopSettingsAfterManual = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "interval", intervalMinutes: 15 }),
      });
      assert.equal(noopSettingsAfterManual.status, 200);
      const diskAfterNoop = await store.loadState(currentNowMs);
      assert.ok(diskAfterNoop.completedBreaks["manual-after-failed-rb"]);
      assert.equal(diskAfterNoop.stats.completedCount, 1);

      // Re-accumulate 30_000ms and restore disk config to 10m for Item 2 restart check with --interval 15 override.
      await fs.writeFile(
        path.join(homeDir, "config.json"),
        JSON.stringify({ triggerMode: "interval", intervalMs: 10 * MIN, daemonPort: 0 }),
        "utf8",
      );
      await daemon.sampleActivityOnce();
      for (let i = 0; i < 3; i += 1) {
        currentNowMs += 10_000;
        await daemon.sampleActivityOnce();
      }
      assert.equal((await daemon.getStatus()).intervalElapsedMs, 30_000);

      // Item 2: Now crash BOTH commit() and restore() again, stop daemon, and restart WITH --interval 15 override.
      // Startup uses txId mismatch (not schedule comparison against disk 10m!) and restores exact 30_000ms elapsed!
      failCommit = true;
      failRestore = true;
      const failBeforeRestart = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 25 }),
      });
      assert.equal(failBeforeRestart.status, 500);
      failCommit = false;
      failRestore = false;

      await daemon.stop();
      daemon = await startTokenMoveDaemon({
        homeDir,
        store: new TokenMoveStore(homeDir),
        config: { daemonPort: 0, intervalMs: 15 * MIN, pollIntervalMs: 5_000 },
        now: () => currentNowMs,
        activityDetector: {
          async check() {
            return { locked: false, idleMs: 0, active: true, known: true };
          },
        },
        notifier: {
          async notifyDue() {
            return { delivered: true, channel: "native" };
          },
        },
        enablePolling: false,
      });
      const restarted = await daemon.getStatus();
      assert.equal(restarted.intervalMinutes, 15);
      assert.equal(restarted.intervalElapsedMs, 30_000);
      assert.equal(restarted.stats?.completedCount, 1);

      // Item 6: Unreadable config.json (EACCES) during in-memory-matching POST /api/settings returns 500 instead of overwriting with defaults.
      if (process.platform !== "win32" && process.getuid?.() !== 0) {
        const cfgPath = path.join(homeDir, "config.json");
        await fs.chmod(cfgPath, 0o000);
        try {
          const eaccesRes = await fetch(`${daemon.url}/api/settings`, {
            method: "POST",
            headers: { Origin: daemon.url, "Content-Type": "application/json" },
            body: JSON.stringify({ triggerMode: "interval", intervalMinutes: 15 }),
          });
          assert.equal(eaccesRes.status, 500);
        } finally {
          await fs.chmod(cfgPath, 0o600);
        }
        // Original disk config (10m) was untouched!
        assert.equal(loadConfig(homeDir).intervalMs, 10 * MIN);
      }

      // Wave 5 regressions:
      // (a) tickOnce() resolves pending rollback before saving snooze->DUE transition (cannot leave stale snapshot armed).
      // (b) Post-rename sync failure in stagedConfig.commit() does NOT restore old state over the newly committed config.json.
      await daemon.stop();
      let failAfterCommitRename = false;
      let failWave5Restore = false;
      const wave5Store = new (class extends TokenMoveStore {
        override async prepareStateRollback(txId: string) {
          const prepared = await super.prepareStateRollback(txId);
          return {
            ...prepared,
            async restore() {
              if (failWave5Restore) {
                throw new Error("simulated wave5 restore crash");
              }
              await prepared.restore();
            },
          };
        }
      })(homeDir);
      let failWave5Commit = false;
      daemon = await startTokenMoveDaemon({
        homeDir,
        store: wave5Store,
        config: { daemonPort: 0, pollIntervalMs: 5_000 },
        now: () => currentNowMs,
        stageConfigPatchFn: async (dir, patch) => {
          const real = await stageConfigPatch(dir, patch);
          return {
            ...real,
            async commit() {
              if (failWave5Commit) {
                throw new Error("EIO: commit failed before rename");
              }
              await real.commit();
              if (failAfterCommitRename) {
                throw new Error("EIO: directory sync failed after config rename");
              }
            },
          };
        },
        activityDetector: {
          async check() {
            return { locked: false, idleMs: 0, active: true, known: true };
          },
        },
        notifier: {
          async notifyDue() {
            return { delivered: true, channel: "native" };
          },
        },
        enablePolling: false,
      });

      // (a) Trigger DUE -> SNOOZED -> fail commit()+restore() -> expire snooze -> tickOnce() clears pending rollback before writing DUE!
      const w5Trig = await daemon.triggerBreak(false);
      assert.ok(w5Trig.breakId);
      const w5Snooze = await rawHttpRequest({
        port: daemon.port,
        method: "POST",
        path: "/api/snooze",
        headers: {
          Host: `127.0.0.1:${daemon.port}`,
          "X-TokenMove-Token": daemon.authToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ breakId: w5Trig.breakId, minutes: 2 }),
      });
      assert.equal(w5Snooze.status, 200);
      assert.equal((await daemon.getStatus()).phase, "SNOOZED");

      failWave5Commit = true;
      failWave5Restore = true;
      const w5FailSet = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 20 }),
      });
      assert.equal(w5FailSet.status, 500);
      await fs.stat(wave5Store.rollbackMetaPath);

      failWave5Commit = false;
      failWave5Restore = false;
      currentNowMs += 2 * MIN;
      await daemon.tickOnce();
      assert.equal((await daemon.getStatus()).phase, "DUE");
      await assert.rejects(
        () => fs.stat(wave5Store.rollbackMetaPath),
        (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
      );
      assert.equal((await wave5Store.loadState(currentNowMs)).phase, "DUE");

      // (b) Post-rename directory sync error in commit(): config.json AND state.json stay aligned on hybrid/22m (no rollback overwrite!).
      failAfterCommitRename = true;
      const postRenameErrRes = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 22 }),
      });
      assert.equal(postRenameErrRes.status, 500);
      failAfterCommitRename = false;

      // Disk config, disk state, and rollback files all remain intact immediately after post-rename sync failure.
      await fs.stat(wave5Store.rollbackMetaPath);
      assert.equal(loadConfig(homeDir).triggerMode, "hybrid");
      assert.equal(loadConfig(homeDir).intervalMs, 22 * MIN);
      assert.equal((await wave5Store.loadState(currentNowMs)).scheduleTriggerMode, "hybrid");
      assert.equal((await wave5Store.loadState(currentNowMs)).scheduleIntervalMs, 22 * MIN);

      // Live daemon memory already matches hybrid/22m, and reading status/next operation cleans up rollback files via committedTxId === meta.txId!
      assert.equal((await daemon.getStatus()).triggerMode, "hybrid");
      assert.equal((await daemon.getStatus()).intervalMinutes, 22);
      const cleanupSetRes = await fetch(`${daemon.url}/api/settings`, {
        method: "POST",
        headers: { Origin: daemon.url, "Content-Type": "application/json" },
        body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 22 }),
      });
      assert.equal(cleanupSetRes.status, 200);
      await assert.rejects(
        () => fs.stat(wave5Store.rollbackMetaPath),
        (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
      );
      assert.equal((await wave5Store.loadState(currentNowMs)).scheduleIntervalMs, 22 * MIN);

      // (c) Wave 6 MEDIUM: Unreadable post-rename commit outcome (rename succeeds, sync fails, AND immediate config read fails with EACCES):
      // Deferred recovery on the next manual-complete reconciles pendingCommit BEFORE cloning engine so config.json and state.json stay aligned!
      if (process.platform !== "win32" && process.getuid?.() !== 0) {
        const cfgPath = path.join(homeDir, "config.json");
        await daemon.stop();
        let makeUnreadableAfterRename = false;
        daemon = await startTokenMoveDaemon({
          homeDir,
          store: new TokenMoveStore(homeDir),
          config: { daemonPort: 0, pollIntervalMs: 5_000 },
          now: () => currentNowMs,
          stageConfigPatchFn: async (dir, patch) => {
            const real = await stageConfigPatch(dir, patch);
            return {
              ...real,
              async commit() {
                await real.commit();
                if (makeUnreadableAfterRename) {
                  await fs.chmod(cfgPath, 0o000);
                  throw new Error("EIO: sync failed and config became unreadable");
                }
              },
            };
          },
          activityDetector: {
            async check() {
              return { locked: false, idleMs: 0, active: true, known: true };
            },
          },
          notifier: {
            async notifyDue() {
              return { delivered: true, channel: "native" };
            },
          },
          enablePolling: false,
        });

        makeUnreadableAfterRename = true;
        try {
          const unreadableCommitRes = await fetch(`${daemon.url}/api/settings`, {
            method: "POST",
            headers: { Origin: daemon.url, "Content-Type": "application/json" },
            body: JSON.stringify({ triggerMode: "interval", intervalMinutes: 28 }),
          });
          assert.equal(unreadableCommitRes.status, 500);
        } finally {
          makeUnreadableAfterRename = false;
          await fs.chmod(cfgPath, 0o600);
        }

        // Next mutation (manual-complete) reconciles pendingCommit (interval/28m) BEFORE cloning engine!
        const manualAfterDeferred = await fetch(`${daemon.url}/api/breaks/manual-complete`, {
          method: "POST",
          headers: { Origin: daemon.url, "Content-Type": "application/json" },
          body: JSON.stringify({ breakId: "manual-deferred-reconcile" }),
        });
        assert.equal(manualAfterDeferred.status, 200);
        const liveAfterDeferred = await daemon.getStatus();
        assert.equal(liveAfterDeferred.triggerMode, "interval");
        assert.equal(liveAfterDeferred.intervalMinutes, 28);
        const diskAfterDeferred = await new TokenMoveStore(homeDir).loadState(currentNowMs);
        assert.equal(diskAfterDeferred.scheduleTriggerMode, "interval");
        assert.equal(diskAfterDeferred.scheduleIntervalMs, 28 * MIN);
        assert.ok(diskAfterDeferred.completedBreaks["manual-deferred-reconcile"]);
        assert.equal(loadConfig(homeDir).triggerMode, "interval");
        assert.equal(loadConfig(homeDir).intervalMs, 28 * MIN);

        // (d) Wave 7 MEDIUM: Partial POST /api/settings ({ intervalMinutes }) after an unreadable commit outcome
        // (interval -> hybrid) reconciles pendingCommit BEFORE deriving omitted triggerMode, keeping hybrid!
        makeUnreadableAfterRename = true;
        try {
          const unreadableModeChangeRes = await fetch(`${daemon.url}/api/settings`, {
            method: "POST",
            headers: { Origin: daemon.url, "Content-Type": "application/json" },
            body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 35 }),
          });
          assert.equal(unreadableModeChangeRes.status, 500);
        } finally {
          makeUnreadableAfterRename = false;
          await fs.chmod(cfgPath, 0o600);
        }

        const partialAfterDeferred = await fetch(`${daemon.url}/api/settings`, {
          method: "POST",
          headers: { Origin: daemon.url, "Content-Type": "application/json" },
          body: JSON.stringify({ intervalMinutes: 40 }),
        });
        assert.equal(partialAfterDeferred.status, 200);
        const partialBody = (await partialAfterDeferred.json()) as {
          triggerMode: string;
          intervalMinutes: number;
        };
        assert.equal(partialBody.triggerMode, "hybrid");
        assert.equal(partialBody.intervalMinutes, 40);
        assert.equal(loadConfig(homeDir).triggerMode, "hybrid");
        assert.equal(loadConfig(homeDir).intervalMs, 40 * MIN);
      }
    } finally {
      await daemon.stop();
      await fs.rm(homeDir, { recursive: true, force: true });
    }
  }
});
