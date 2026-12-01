import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  type StudioBreakBridge,
  type StudioServerOptions,
  buildCanonicalAuthority,
  createStudioServer,
  startStudioServer,
} from "../src/studio/server.js";

async function startEphemeralServer(options: StudioServerOptions = {}): Promise<{
  server: http.Server;
  baseUrl: string;
  origin: string;
  port: number;
}> {
  const server = createStudioServer(options);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const origin = `http://127.0.0.1:${addr.port}`;
  return { server, baseUrl: origin, origin, port: addr.port };
}

function rawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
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

test("studio server serves offline assets, CSP, same-origin completion, and rejects traversal", async (t) => {
  const { server, baseUrl, origin, port } = await startEphemeralServer({
    initialActiveBreakId: "break_01",
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), {
    ok: true,
    name: "tokenmove-studio",
    mode: "standalone",
  });

  // Status check
  const statusRes = await fetch(`${baseUrl}/api/status`);
  assert.equal(statusRes.status, 200);
  assert.deepEqual(await statusRes.json(), {
    ok: true,
    mode: "standalone",
    phase: "DUE",
    activeBreakId: "break_01",
  });

  // Root HTML + CSP
  const htmlRes = await fetch(`${baseUrl}/`);
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get("content-type") ?? "", /text\/html/);
  const csp = htmlRes.headers.get("content-security-policy") ?? "";
  assert.match(csp, /connect-src 'self'/);
  assert.match(csp, /default-src 'self'/);
  assert.equal(htmlRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(htmlRes.headers.get("referrer-policy"), "no-referrer");
  assert.equal(htmlRes.headers.get("cross-origin-resource-policy"), "same-origin");

  // Compiled app JS
  const mainJsRes = await fetch(`${baseUrl}/app/main.js`);
  assert.equal(mainJsRes.status, 200);
  assert.match(mainJsRes.headers.get("content-type") ?? "", /text\/javascript/);

  // PWA manifest
  const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  assert.match(
    manifestRes.headers.get("content-type") ?? "",
    /application\/manifest\+json/,
  );
  const manifestJson = (await manifestRes.json()) as {
    name?: string;
    display?: string;
    start_url?: string;
    scope?: string;
  };
  assert.equal(manifestJson.display, "standalone");
  assert.equal(manifestJson.start_url, "./");
  assert.equal(manifestJson.scope, "./");

  // Jige web icon (SVG + PNG favicon)
  const logoRes = await fetch(`${baseUrl}/logo.svg`);
  assert.equal(logoRes.status, 200);
  assert.match(logoRes.headers.get("content-type") ?? "", /image\/svg\+xml/);
  assert.match(await logoRes.text(), /TokenMove Jige Icon/);

  const faviconRes = await fetch(`${baseUrl}/favicon.png`);
  assert.equal(faviconRes.status, 200);
  assert.equal(faviconRes.headers.get("content-type"), "image/png");
  const faviconBytes = new Uint8Array(await faviconRes.arrayBuffer());
  assert.ok(faviconBytes.byteLength > 10_000);
  assert.deepEqual(Array.from(faviconBytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);

  // Model binary
  const modelRes = await fetch(`${baseUrl}/models/pose_landmarker_lite.task`);
  assert.equal(modelRes.status, 200);
  assert.equal(modelRes.headers.get("content-length"), "5777746");
  const modelBuf = await modelRes.arrayBuffer();
  assert.equal(modelBuf.byteLength, 5777746);

  // MediaPipe WASM
  const wasmRes = await fetch(
    `${baseUrl}/vendor/mediapipe/wasm/vision_wasm_internal.wasm`,
  );
  assert.equal(wasmRes.status, 200);
  assert.equal(wasmRes.headers.get("content-type"), "application/wasm");

  // Author Douyin QR image & Iron Shoulder demo GIF (explicit allowlist only)
  const authorQrRes = await fetch(`${baseUrl}/images/author-douyin-qr.png`);
  assert.equal(authorQrRes.status, 200);
  assert.equal(authorQrRes.headers.get("content-type"), "image/png");
  const qrBytes = new Uint8Array(await authorQrRes.arrayBuffer());
  assert.ok(qrBytes.byteLength > 1_000);
  assert.deepEqual(Array.from(qrBytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);

  const demoGifRes = await fetch(`${baseUrl}/images/iron-shoulder-demo.gif`);
  assert.equal(demoGifRes.status, 200);
  assert.equal(demoGifRes.headers.get("content-type"), "image/gif");
  const gifBytes = new Uint8Array(await demoGifRes.arrayBuffer());
  assert.ok(gifBytes.byteLength > 1_000);
  assert.equal(Buffer.from(gifBytes.slice(0, 4)).toString("ascii"), "GIF8");

  const unknownImgRes = await fetch(`${baseUrl}/images/not-allowed.png`);
  assert.equal(unknownImgRes.status, 404);

  // Inactive breakId -> 409
  const inactiveRes = await fetch(`${baseUrl}/api/breaks/break_other/complete`, {
    method: "POST",
    headers: {
      Origin: origin,
    },
  });
  assert.equal(inactiveRes.status, 409);

  // Same-origin break completion + idempotency
  const complete1 = await fetch(`${baseUrl}/api/breaks/break_01/complete`, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ reps: 8 }),
  });
  assert.equal(complete1.status, 200);
  const body1 = (await complete1.json()) as {
    ok: boolean;
    alreadyCompleted: boolean;
    completedAt: string;
  };
  assert.equal(body1.ok, true);
  assert.equal(body1.alreadyCompleted, false);
  assert.ok(body1.completedAt.length > 0);

  const complete2 = await fetch(`${baseUrl}/api/breaks/break_01/complete`, {
    method: "POST",
    headers: {
      Origin: origin,
    },
  });
  assert.equal(complete2.status, 200);
  const body2 = (await complete2.json()) as {
    ok: boolean;
    alreadyCompleted: boolean;
    completedAt: string;
  };
  assert.equal(body2.ok, true);
  assert.equal(body2.alreadyCompleted, true);
  assert.equal(body2.completedAt, body1.completedAt);

  // Missing Origin -> 403
  const missingOrigin = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/breaks/break_01/complete",
    headers: {
      Host: `127.0.0.1:${port}`,
    },
  });
  assert.equal(missingOrigin.status, 403);

  // Mismatched Origin -> 403
  const badOrigin = await fetch(`${baseUrl}/api/breaks/break_02/complete`, {
    method: "POST",
    headers: {
      Origin: "http://evil.example",
    },
  });
  assert.equal(badOrigin.status, 403);

  // Cross-site Sec-Fetch-Site -> 403
  const crossSite = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/breaks/break_01/complete",
    headers: {
      Host: `127.0.0.1:${port}`,
      Origin: origin,
      "Sec-Fetch-Site": "cross-site",
    },
  });
  assert.equal(crossSite.status, 403);

  // Mismatched Host -> 403 on both API and static routes
  const badHost = await rawHttpRequest({
    port,
    method: "GET",
    path: "/api/status",
    headers: {
      Host: `localhost:${port}`,
    },
  });
  assert.equal(badHost.status, 403);

  const badStaticHost = await rawHttpRequest({
    port,
    method: "GET",
    path: "/",
    headers: {
      Host: `evil.example:${port}`,
    },
  });
  assert.equal(badStaticHost.status, 403);

  const badAppStaticHost = await rawHttpRequest({
    port,
    method: "GET",
    path: "/app/main.js",
    headers: {
      Host: `localhost:${port}`,
    },
  });
  assert.equal(badAppStaticHost.status, 403);

  // > 8 KB completion body -> 413
  const oversized = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/breaks/break_01/complete",
    headers: {
      Host: `127.0.0.1:${port}`,
      Origin: origin,
      "Content-Type": "application/json",
    },
    body: Buffer.alloc(9 * 1024, "a"),
  });
  assert.equal(oversized.status, 413);

  // Invalid breakId -> 400
  const badBreakId = await fetch(`${baseUrl}/api/breaks/bad!id/complete`, {
    method: "POST",
    headers: {
      Origin: origin,
    },
  });
  assert.equal(badBreakId.status, 400);

  // Standalone task-start returns 404 when bridge has no recordTaskStart
  const noTaskStart = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/signals/task-start",
    headers: {
      Host: `127.0.0.1:${port}`,
    },
  });
  assert.equal(noTaskStart.status, 404);

  // Unknown API -> 404 JSON
  const unknownApi = await fetch(`${baseUrl}/api/does-not-exist`);
  assert.equal(unknownApi.status, 404);
  assert.match(unknownApi.headers.get("content-type") ?? "", /application\/json/);
  assert.deepEqual(await unknownApi.json(), { ok: false, error: "Not found" });

  // Raw HTTP traversal rejection (both encoded %2f and unnormalized /../)
  const encodedTraversal = await rawHttpRequest({
    port,
    method: "GET",
    path: "/app/..%2fserver.js",
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.ok(encodedTraversal.status === 403 || encodedTraversal.status === 400);

  const rawTraversal = await rawHttpRequest({
    port,
    method: "GET",
    path: "/app/../server.js",
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.ok(rawTraversal.status === 403 || rawTraversal.status === 400);
});

test("startStudioServer rejects non-loopback host", async () => {
  await assert.rejects(
    () => startStudioServer({ host: "0.0.0.0", port: 0 }),
    /127\.0\.0\.1/,
  );
  await assert.rejects(
    () => startStudioServer({ host: "localhost", port: 0 }),
    /127\.0\.0\.1/,
  );
});

test("studio server daemon bridge supports status, break lifecycle, snooze, and task-start auth", async (t) => {
  let activeBreakId: string | null = "brk_daemon_1";
  let phase = "DUE";
  const recordedSources: string[] = [];
  const startCalls: Array<{
    breakId: string;
    attemptId: string | undefined;
    expectedSnoozeCount: number | undefined;
  }> = [];
  const cancelCalls: Array<{ breakId: string; attemptId: string | undefined }> = [];
  const snoozeCalls: Array<{
    minutes: number | undefined;
    breakId: string | undefined;
    attemptId: string | undefined;
  }> = [];

  const bridge: StudioBreakBridge = {
    mode: "daemon",
    getStatus() {
      return {
        ok: true,
        mode: "daemon",
        phase,
        virtualTokens: 50000,
        thresholdTokens: 50000,
        percent: 100,
        activeBreakId,
        snoozeMinutes: 25,
      };
    },
    startBreak(breakId, attemptId, expectedSnoozeCount) {
      startCalls.push({ breakId, attemptId, expectedSnoozeCount });
      if (breakId === activeBreakId) {
        phase = "EXERCISING";
        return {
          ok: true,
          activeBreakId,
          ...(attemptId !== undefined ? { attemptId } : {}),
        };
      }
      return { ok: false, activeBreakId };
    },
    cancelBreak(breakId, attemptId) {
      cancelCalls.push({ breakId, attemptId });
      if (breakId === activeBreakId) {
        phase = "DUE";
        return { ok: true, activeBreakId };
      }
      return { ok: false, activeBreakId };
    },
    completeBreak(breakId) {
      if (breakId === activeBreakId) {
        activeBreakId = null;
        phase = "COOLDOWN";
        return { kind: "completed", completedAt: "2026-01-01T00:00:00.000Z", phase };
      }
      return { kind: "inactive", activeBreakId, phase };
    },
    snooze(minutes, breakId, attemptId) {
      snoozeCalls.push({ minutes, breakId, attemptId });
      if (breakId !== undefined && breakId !== activeBreakId) {
        return {
          ok: false,
          snoozedUntilMs: null,
          inactive: true,
          activeBreakId,
          error: "Break ID is not active",
        };
      }
      const effectiveMinutes = minutes ?? 30;
      phase = "SNOOZED";
      return {
        ok: true,
        snoozedUntilMs: Date.now() + effectiveMinutes * 60_000,
        phase,
      };
    },
    recordTaskStart(source) {
      recordedSources.push(source);
      return { ok: true, notified: true };
    },
  };

  const authToken = "secret-daemon-token";
  const { server, baseUrl, origin, port } = await startEphemeralServer({
    bridge,
    authToken,
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.deepEqual(await healthRes.json(), {
    ok: true,
    name: "tokenmove-daemon",
    mode: "daemon",
  });

  const daemonStatusRes = await fetch(`${baseUrl}/api/status`);
  assert.equal(daemonStatusRes.status, 200);
  const daemonStatusBody = (await daemonStatusRes.json()) as {
    ok: boolean;
    mode: string;
    snoozeMinutes?: number;
  };
  assert.equal(daemonStatusBody.snoozeMinutes, 25);

  const startRes = await fetch(`${baseUrl}/api/breaks/brk_daemon_1/start`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ attemptId: "att-001", expectedSnoozeCount: 0 }),
  });
  assert.equal(startRes.status, 200);
  assert.equal(phase, "EXERCISING");
  assert.deepEqual(startCalls, [
    { breakId: "brk_daemon_1", attemptId: "att-001", expectedSnoozeCount: 0 },
  ]);

  const cancelRes = await fetch(`${baseUrl}/api/breaks/brk_daemon_1/cancel`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ attemptId: "att-001" }),
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(phase, "DUE");
  assert.deepEqual(cancelCalls, [{ breakId: "brk_daemon_1", attemptId: "att-001" }]);

  // Invalid attemptId -> 400
  const badAttemptRes = await fetch(`${baseUrl}/api/breaks/brk_daemon_1/start`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ attemptId: "" }),
  });
  assert.equal(badAttemptRes.status, 400);

  // Invalid expectedSnoozeCount (negative, non-integer, string) -> 400
  for (const badEpoch of [-1, 1.5, "0"]) {
    const badEpochRes = await fetch(`${baseUrl}/api/breaks/brk_daemon_1/start`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId: "att-002", expectedSnoozeCount: badEpoch }),
    });
    assert.equal(badEpochRes.status, 400);
  }

  // Browser same-origin snooze succeeds; unauthenticated no-origin snooze fails with 403
  const unauthSnooze = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/snooze",
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(unauthSnooze.status, 403);

  // Omitted minutes must pass undefined to bridge (not inject 30)
  const omittedMinutesSnooze = await fetch(`${baseUrl}/api/snooze`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ breakId: "brk_daemon_1", attemptId: "att-snooze-1" }),
  });
  assert.equal(omittedMinutesSnooze.status, 200);
  assert.equal(phase, "SNOOZED");
  assert.deepEqual(snoozeCalls[0], {
    minutes: undefined,
    breakId: "brk_daemon_1",
    attemptId: "att-snooze-1",
  });

  // Invalid attemptId on snooze -> 400
  const emptySnoozeAttempt = await fetch(`${baseUrl}/api/snooze`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ breakId: "brk_daemon_1", attemptId: "" }),
  });
  assert.equal(emptySnoozeAttempt.status, 400);

  const nonStringSnoozeAttempt = await fetch(`${baseUrl}/api/snooze`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ breakId: "brk_daemon_1", attemptId: 123 }),
  });
  assert.equal(nonStringSnoozeAttempt.status, 400);

  // Mismatched breakId on snooze -> 409
  const mismatchedBreakSnooze = await fetch(`${baseUrl}/api/snooze`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ breakId: "brk_stale_999" }),
  });
  assert.equal(mismatchedBreakSnooze.status, 409);
  assert.deepEqual(await mismatchedBreakSnooze.json(), {
    ok: false,
    error: "Break ID is not active",
    activeBreakId: "brk_daemon_1",
  });

  const cliSnooze = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/snooze",
    headers: {
      Host: `127.0.0.1:${port}`,
      "x-tokenmove-token": authToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ minutes: 15 }),
  });
  assert.equal(cliSnooze.status, 200);
  assert.equal(phase, "SNOOZED");
  assert.deepEqual(snoozeCalls[2], {
    minutes: 15,
    breakId: undefined,
    attemptId: undefined,
  });

  // Browser snooze with invalid minutes -> 400
  const badMinutes = await fetch(`${baseUrl}/api/snooze`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ minutes: 999 }),
  });
  assert.equal(badMinutes.status, 400);

  // task-start rejects browser Origin, rejects missing token, accepts CLI with token
  const browserTaskStart = await fetch(`${baseUrl}/api/signals/task-start`, {
    method: "POST",
    headers: { Origin: origin, "x-tokenmove-token": authToken },
  });
  assert.equal(browserTaskStart.status, 403);

  const missingTokenTaskStart = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/signals/task-start",
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(missingTokenTaskStart.status, 403);

  const validTaskStart = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/signals/task-start",
    headers: {
      Host: `127.0.0.1:${port}`,
      "x-tokenmove-token": authToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ source: "claude-hook" }),
  });
  assert.equal(validTaskStart.status, 200);
  assert.deepEqual(recordedSources, ["claude-hook"]);
});

async function dispatchSyntheticRequest(
  server: http.Server,
  options: {
    localPort: number;
    method: string;
    path: string;
    headers: Record<string, string>;
    body?: string;
  },
): Promise<{ status: number; body: string }> {
  const reqStream = new PassThrough();
  const req = Object.assign(reqStream, {
    method: options.method,
    url: options.path,
    headers: options.headers,
    socket: { localPort: options.localPort },
  }) as unknown as http.IncomingMessage;

  return new Promise((resolve) => {
    let statusCode = 0;
    let headersSent = false;
    const chunks: Buffer[] = [];
    const mockRes = {
      get headersSent() {
        return headersSent;
      },
      writeHead(code: number) {
        statusCode = code;
        headersSent = true;
        return mockRes;
      },
      end(chunk?: Buffer | string) {
        if (chunk !== undefined) {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
        }
        resolve({
          status: statusCode,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      },
      destroy() {
        resolve({ status: statusCode, body: Buffer.concat(chunks).toString("utf8") });
      },
    };
    const res = mockRes as unknown as http.ServerResponse;

    server.emit("request", req, res);
    if (options.body !== undefined) {
      reqStream.write(options.body);
    }
    reqStream.end();
  });
}

test("buildCanonicalAuthority derives port 80 and non-default port Host/Origin rules", async () => {
  const port80 = buildCanonicalAuthority(80);
  assert.equal(port80.origin, "http://127.0.0.1");
  assert.equal(port80.url, "http://127.0.0.1");
  assert.equal(port80.acceptedHosts.has("127.0.0.1"), true);
  assert.equal(port80.acceptedHosts.has("127.0.0.1:80"), true);
  assert.equal(port80.acceptedHosts.has("evil.test"), false);

  const port4193 = buildCanonicalAuthority(4193);
  assert.equal(port4193.origin, "http://127.0.0.1:4193");
  assert.equal(port4193.url, "http://127.0.0.1:4193");
  assert.equal(port4193.acceptedHosts.has("127.0.0.1:4193"), true);
  assert.equal(port4193.acceptedHosts.has("127.0.0.1"), false);
  assert.equal(port4193.acceptedHosts.has("evil.test"), false);

  const server = createStudioServer({ initialActiveBreakId: "break_80" });

  const okStatus = await dispatchSyntheticRequest(server, {
    localPort: 80,
    method: "GET",
    path: "/api/status",
    headers: { host: "127.0.0.1" },
  });
  assert.equal(okStatus.status, 200);

  const okComplete = await dispatchSyntheticRequest(server, {
    localPort: 80,
    method: "POST",
    path: "/api/breaks/break_80/complete",
    headers: {
      host: "127.0.0.1",
      origin: "http://127.0.0.1",
    },
  });
  assert.equal(okComplete.status, 200);

  const badHost = await dispatchSyntheticRequest(server, {
    localPort: 80,
    method: "GET",
    path: "/api/status",
    headers: { host: "evil.test" },
  });
  assert.equal(badHost.status, 403);
});

test("studio server trigger, manual-complete, and settings routes enforce auth, validation, size limits, and standalone/daemon semantics", async (t) => {
  // 1. Standalone mode responses & manual-complete idempotency.
  const standalone = await startEphemeralServer({
    initialActiveBreakId: "brk_standalone_1",
  });
  t.after(async () => {
    await new Promise<void>((resolve) => standalone.server.close(() => resolve()));
  });

  const standaloneTrigger = await fetch(`${standalone.baseUrl}/api/breaks/trigger`, {
    method: "POST",
    headers: { Origin: standalone.origin, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(standaloneTrigger.status, 409);
  assert.deepEqual(await standaloneTrigger.json(), {
    ok: false,
    error: "Manual trigger is only available in daemon mode",
  });

  const standaloneSettings = await fetch(`${standalone.baseUrl}/api/settings`, {
    method: "POST",
    headers: { Origin: standalone.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ triggerMode: "interval", intervalMinutes: 30 }),
  });
  assert.equal(standaloneSettings.status, 409);
  assert.deepEqual(await standaloneSettings.json(), {
    ok: false,
    error: "Settings can only be updated in daemon mode",
  });

  const standaloneManual1 = await fetch(
    `${standalone.baseUrl}/api/breaks/manual-complete`,
    {
      method: "POST",
      headers: { Origin: standalone.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ breakId: "manual_1" }),
    },
  );
  assert.equal(standaloneManual1.status, 200);
  const manualBody1 = (await standaloneManual1.json()) as {
    ok: boolean;
    alreadyCompleted: boolean;
    completedAt: string;
  };
  assert.equal(manualBody1.ok, true);
  assert.equal(manualBody1.alreadyCompleted, false);

  const standaloneManual2 = await fetch(
    `${standalone.baseUrl}/api/breaks/manual-complete`,
    {
      method: "POST",
      headers: { Origin: standalone.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ breakId: "manual_1" }),
    },
  );
  assert.equal(standaloneManual2.status, 200);
  const manualBody2 = (await standaloneManual2.json()) as {
    ok: boolean;
    alreadyCompleted: boolean;
    completedAt: string;
  };
  assert.equal(manualBody2.alreadyCompleted, true);
  assert.equal(manualBody2.completedAt, manualBody1.completedAt);

  // 2. Daemon bridge auth, validation, and size limits.
  let currentMode: "token" | "interval" | "hybrid" = "token";
  let currentIntervalMinutes: number | null = null;
  let currentPhase = "CHARGING";
  let activeBreakId: string | null = null;
  const triggerCalls: boolean[] = [];
  const manualCompleteCalls: Array<{
    breakId: string;
    expectedCycleStartedAtMs?: number | null | undefined;
    expectedCycleGeneration?: number | null | undefined;
  }> = [];

  const buildStatus = () => ({
    ok: true as const,
    mode: "daemon" as const,
    phase: currentPhase,
    activeBreakId,
    triggerMode: currentMode,
    intervalMinutes: currentIntervalMinutes,
    intervalElapsedMs: 0,
    intervalRemainingMs:
      currentIntervalMinutes !== null ? currentIntervalMinutes * 60_000 : null,
    percent: currentPhase === "DUE" ? 100 : 0,
  });

  const daemonBridge: StudioBreakBridge = {
    mode: "daemon",
    getStatus: buildStatus,
    startBreak: () => ({ ok: false, activeBreakId }),
    cancelBreak: () => ({ ok: false, activeBreakId }),
    completeBreak: () => ({ kind: "inactive", activeBreakId }),
    snooze: () => ({ ok: false, snoozedUntilMs: null }),
    triggerBreak(notify = false) {
      triggerCalls.push(notify);
      activeBreakId = "brk_trig_1";
      currentPhase = "DUE";
      return {
        ok: true,
        breakId: activeBreakId,
        phase: currentPhase,
        created: true,
        notified: notify,
        studioUrl: "http://127.0.0.1:4193/?breakId=brk_trig_1",
      };
    },
    completeManualBreak(breakId, expectedCycleStartedAtMs, expectedCycleGeneration) {
      manualCompleteCalls.push({
        breakId,
        expectedCycleStartedAtMs,
        expectedCycleGeneration,
      });
      if (expectedCycleStartedAtMs === 999) {
        return {
          kind: "completed",
          completedAt: "2026-01-01T00:00:00.000Z",
          phase: currentPhase,
          resetCycle: false,
        };
      }
      activeBreakId = null;
      currentPhase = currentMode === "interval" ? "CHARGING" : "COOLDOWN";
      return {
        kind: "completed",
        completedAt: "2026-01-01T00:00:00.000Z",
        phase: currentPhase,
        resetCycle: true,
      };
    },
    updateSettings(patch) {
      if (
        (patch.triggerMode === "interval" || patch.triggerMode === "hybrid") &&
        patch.intervalMinutes === null
      ) {
        return {
          ok: false,
          validationError: true,
          statusCode: 400,
          error: "intervalMinutes is required",
        };
      }
      if (patch.triggerMode !== undefined) {
        currentMode = patch.triggerMode;
      }
      if (patch.intervalMinutes !== undefined) {
        currentIntervalMinutes = patch.intervalMinutes;
      } else if (currentMode === "token") {
        currentIntervalMinutes = null;
      } else if (currentIntervalMinutes === null) {
        currentIntervalMinutes = 45;
      }
      return {
        ok: true,
        status: buildStatus(),
      };
    },
  };

  const authToken = "bridge-secret-token";
  const daemonSrv = await startEphemeralServer({ bridge: daemonBridge, authToken });
  t.after(async () => {
    await new Promise<void>((resolve) => daemonSrv.server.close(() => resolve()));
  });

  // Cross-origin & unauthenticated rejections (403)
  for (const route of ["/api/breaks/trigger", "/api/breaks/manual-complete", "/api/settings"]) {
    const crossOrigin = await fetch(`${daemonSrv.baseUrl}${route}`, {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(crossOrigin.status, 403);

    const noAuth = await rawHttpRequest({
      port: daemonSrv.port,
      method: "POST",
      path: route,
      headers: { Host: `127.0.0.1:${daemonSrv.port}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(noAuth.status, 403);

    const wrongMethod = await fetch(`${daemonSrv.baseUrl}${route}`, { method: "GET" });
    assert.equal(wrongMethod.status, 405);
  }

  // manual-complete must reject CLI token without same-origin browser Origin
  const cliManualComplete = await rawHttpRequest({
    port: daemonSrv.port,
    method: "POST",
    path: "/api/breaks/manual-complete",
    headers: {
      Host: `127.0.0.1:${daemonSrv.port}`,
      "X-TokenMove-Token": authToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ breakId: "manual_1" }),
  });
  assert.equal(cliManualComplete.status, 403);

  // Oversized body (> 8 KB) -> 413
  for (const route of ["/api/breaks/trigger", "/api/breaks/manual-complete", "/api/settings"]) {
    const oversized = await rawHttpRequest({
      port: daemonSrv.port,
      method: "POST",
      path: route,
      headers: {
        Host: `127.0.0.1:${daemonSrv.port}`,
        Origin: daemonSrv.origin,
        "Content-Type": "application/json",
      },
      body: Buffer.alloc(9 * 1024, "a"),
    });
    assert.equal(oversized.status, 413);
  }

  // Validation errors -> 400
  const badNotify = await fetch(`${daemonSrv.baseUrl}/api/breaks/trigger`, {
    method: "POST",
    headers: { Origin: daemonSrv.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ notify: "yes" }),
  });
  assert.equal(badNotify.status, 400);

  const missingManualBreakId = await fetch(
    `${daemonSrv.baseUrl}/api/breaks/manual-complete`,
    {
      method: "POST",
      headers: { Origin: daemonSrv.origin, "Content-Type": "application/json" },
      body: "{}",
    },
  );
  assert.equal(missingManualBreakId.status, 400);

  const badManualBreakId = await fetch(
    `${daemonSrv.baseUrl}/api/breaks/manual-complete`,
    {
      method: "POST",
      headers: { Origin: daemonSrv.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ breakId: "bad!id" }),
    },
  );
  assert.equal(badManualBreakId.status, 400);

  for (const badExpectedCycle of [-1, "123", {}]) {
    const badCycleRes = await fetch(
      `${daemonSrv.baseUrl}/api/breaks/manual-complete`,
      {
        method: "POST",
        headers: { Origin: daemonSrv.origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          breakId: "manual_valid",
          expectedCycleStartedAtMs: badExpectedCycle,
        }),
      },
    );
    assert.equal(badCycleRes.status, 400);
  }

  for (const badExpectedGen of [-1, 1.5, "0", {}]) {
    const badGenRes = await fetch(
      `${daemonSrv.baseUrl}/api/breaks/manual-complete`,
      {
        method: "POST",
        headers: { Origin: daemonSrv.origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          breakId: "manual_valid",
          expectedCycleGeneration: badExpectedGen,
        }),
      },
    );
    assert.equal(badGenRes.status, 400);
  }

  for (const invalidSettings of [
    {},
    { triggerMode: "weekly" },
    { intervalMinutes: 0 },
    { intervalMinutes: 241 },
    { intervalMinutes: 12.5 },
    { intervalMinutes: "30" },
    { triggerMode: "interval", intervalMinutes: null },
  ]) {
    const badSettings = await fetch(`${daemonSrv.baseUrl}/api/settings`, {
      method: "POST",
      headers: { Origin: daemonSrv.origin, "Content-Type": "application/json" },
      body: JSON.stringify(invalidSettings),
    });
    assert.equal(badSettings.status, 400);
  }

  // Valid CLI trigger + browser manual-complete + CLI/browser settings updates -> 200
  const cliTrigger = await rawHttpRequest({
    port: daemonSrv.port,
    method: "POST",
    path: "/api/breaks/trigger",
    headers: {
      Host: `127.0.0.1:${daemonSrv.port}`,
      "X-TokenMove-Token": authToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ notify: true }),
  });
  assert.equal(cliTrigger.status, 200);
  assert.deepEqual(triggerCalls, [true]);

  const browserManualComplete = await fetch(
    `${daemonSrv.baseUrl}/api/breaks/manual-complete`,
    {
      method: "POST",
      headers: { Origin: daemonSrv.origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        breakId: "brk_manual_2",
        expectedCycleStartedAtMs: 999,
        expectedCycleGeneration: 2,
      }),
    },
  );
  assert.equal(browserManualComplete.status, 200);
  const manualCompleteJson = (await browserManualComplete.json()) as {
    ok: boolean;
    resetCycle?: boolean;
  };
  assert.equal(manualCompleteJson.ok, true);
  assert.equal(manualCompleteJson.resetCycle, false);
  assert.deepEqual(manualCompleteCalls, [
    {
      breakId: "brk_manual_2",
      expectedCycleStartedAtMs: 999,
      expectedCycleGeneration: 2,
    },
  ]);

  const cliSettings = await rawHttpRequest({
    port: daemonSrv.port,
    method: "POST",
    path: "/api/settings",
    headers: {
      Host: `127.0.0.1:${daemonSrv.port}`,
      "X-TokenMove-Token": authToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ triggerMode: "hybrid", intervalMinutes: 35 }),
  });
  assert.equal(cliSettings.status, 200);
  const settingsBody = JSON.parse(cliSettings.body) as {
    ok: boolean;
    triggerMode: string;
    intervalMinutes: number;
  };
  assert.equal(settingsBody.ok, true);
  assert.equal(settingsBody.triggerMode, "hybrid");
  assert.equal(settingsBody.intervalMinutes, 35);
});
