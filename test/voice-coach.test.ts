import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createStudioServer } from "../src/studio/server.js";
import { StudioAudioCoach } from "../src/studio/web/audio.js";
import { getLocale, setLocale } from "../src/studio/web/i18n.js";
import {
  VOICE_ASSET_VERSION,
  VOICE_CHEER_INTERVAL,
  VOICE_CLIP_DEFINITIONS,
  VOICE_CLIP_FILENAMES,
  VOICE_CLIP_LOCALES,
  VOICE_CLIP_RELATIVE_PATHS,
  getPreloadClipsForExercise,
  getStartClipId,
  getVoiceClipRelativePath,
  getVoiceClipUrl,
  isRepVoiceMilestone,
  pickCompletionClip,
  pickRepCheerClip,
} from "../src/studio/web/voice-clips.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const AUDIO_DIR = path.join(REPO_ROOT, "src", "studio", "public", "audio");
const CLI_ENTRY = fileURLToPath(new URL("../src/cli.js", import.meta.url));

function isLikelyMp3(buf: Buffer): boolean {
  if (buf.length < 16) {
    return false;
  }
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    return true;
  }
  return buf[0] === 0xff && ((buf[1] ?? 0) & 0xe0) === 0xe0;
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Failed to allocate free port"));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) {
          reject(err);
        } else {
          resolve(port);
        }
      });
    });
  });
}

function rawHttpGet(
  port: number,
  requestPath: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: "GET",
        path: requestPath,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("voice clip selection covers all exercises, milestones, cheers, and preloads", () => {
  assert.equal(getStartClipId("overhead-reach"), "start-overhead-reach");
  assert.equal(getStartClipId("squat"), "start-squat");
  assert.equal(getStartClipId("shoulder-shrug"), "start-shoulder-shrug");
  assert.equal(getStartClipId("neck-write"), "start-neck-write");
  assert.equal(getStartClipId("chest-open"), "start-chest-open");
  assert.equal(getStartClipId("side-bend"), "start-side-bend");
  assert.equal(getStartClipId("neck-tilt"), "start-neck-tilt");
  assert.equal(getStartClipId("punch-bag"), "start-punch-bag");
  assert.equal(getStartClipId("air-shot"), "start-air-shot");
  assert.equal(getStartClipId("iron-shoulder"), "start-iron-shoulder");
  assert.equal(getStartClipId("kamehameha"), "start-kamehameha");
  assert.equal(getStartClipId("ultraman-beam"), "start-ultraman-beam");

  assert.equal(VOICE_CHEER_INTERVAL, 5);

  // Voice cheers trigger only on multiples of 5 strictly before targetReps.
  for (let rep = 0; rep <= 20; rep += 1) {
    const expectedMilestone = rep === 5 || rep === 10 || rep === 15;
    assert.equal(isRepVoiceMilestone(rep, 20), expectedMilestone);
    const clip = pickRepCheerClip("punch-bag", rep, 20);
    if (rep === 5) {
      assert.equal(clip, "rep-cheer-1");
    } else if (rep === 10) {
      assert.equal(clip, "rep-halfway");
    } else if (rep === 15) {
      assert.equal(clip, "rep-cheer-3");
    } else {
      assert.equal(clip, null);
    }
  }

  for (let rep = 0; rep <= 10; rep += 1) {
    const clip = pickRepCheerClip("neck-write", rep, 10);
    assert.equal(clip, rep === 5 ? "rep-halfway" : null);
  }

  assert.equal(pickRepCheerClip("overhead-reach", 5, 25), "rep-cheer-1");
  assert.equal(pickRepCheerClip("overhead-reach", 10, 25), "rep-cheer-2");
  assert.equal(pickRepCheerClip("overhead-reach", 15, 25), "rep-cheer-3");
  assert.equal(pickRepCheerClip("overhead-reach", 20, 25), "rep-cheer-4");

  assert.equal(pickCompletionClip(0), "complete-1");
  assert.equal(pickCompletionClip(1), "complete-2");
  assert.equal(pickCompletionClip(2), "complete-1");
  assert.equal(pickCompletionClip(-1), "complete-2");

  const preload = getPreloadClipsForExercise("neck-write", 10);
  assert.deepEqual(preload, [
    "start-neck-write",
    "rep-halfway",
    "complete-1",
    "complete-2",
  ]);

  const punchPreload = getPreloadClipsForExercise("punch-bag", 20);
  assert.deepEqual(punchPreload, [
    "start-punch-bag",
    "rep-cheer-1",
    "rep-halfway",
    "rep-cheer-3",
    "complete-1",
    "complete-2",
  ]);

  assert.equal(getVoiceClipUrl("start-neck-write"), "/audio/start-neck-write.mp3");
  assert.equal(getVoiceClipUrl("start-neck-write", "zh"), "/audio/start-neck-write.mp3");
  assert.equal(getVoiceClipUrl("start-neck-write", "en"), "/audio/en/start-neck-write.mp3");
  assert.equal(getVoiceClipUrl("start-neck-write", "ja"), "/audio/ja/start-neck-write.mp3");
  assert.equal(getVoiceClipUrl("start-neck-write", "ko"), "/audio/ko/start-neck-write.mp3");
  assert.equal(VOICE_CLIP_FILENAMES.size, VOICE_CLIP_DEFINITIONS.length);
  assert.equal(
    VOICE_CLIP_RELATIVE_PATHS.size,
    VOICE_CLIP_DEFINITIONS.length * VOICE_CLIP_LOCALES.length,
  );
});

test("all bundled Doubao voice MP3 assets across zh/en/ja/ko exist and have valid MP3 headers", async () => {
  for (const locale of VOICE_CLIP_LOCALES) {
    for (const clip of VOICE_CLIP_DEFINITIONS) {
      const relPath = getVoiceClipRelativePath(clip.id, locale);
      const filePath = path.join(AUDIO_DIR, relPath);
      const data = await fs.readFile(filePath);
      assert.ok(
        data.length > 1024,
        `${relPath} should be > 1KB, got ${data.length} bytes`,
      );
      assert.ok(
        isLikelyMp3(data),
        `${relPath} should start with valid MP3 header`,
      );
    }
  }
});

test("studio server serves allowlisted voice MP3s locally and blocks traversal or unknown files", async (t) => {
  const server = createStudioServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // HTML page includes BGM & voice toggles and strict same-origin CSP
  const htmlRes = await fetch(`${baseUrl}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /id="bgm-toggle-btn"/);
  assert.match(html, /id="voice-toggle-btn"/);
  assert.match(htmlRes.headers.get("content-security-policy") ?? "", /connect-src 'self'/);

  // Allowlisted audio clips succeed for default zh and localized en/ja/ko paths
  for (const audioPath of [
    "/audio/start-overhead-reach.mp3",
    "/audio/en/start-overhead-reach.mp3",
    "/audio/ja/rep-cheer-1.mp3",
    "/audio/ko/complete-1.mp3",
  ]) {
    const clipRes = await fetch(`${baseUrl}${audioPath}`);
    assert.equal(clipRes.status, 200, `Expected 200 for ${audioPath}`);
    assert.equal(clipRes.headers.get("content-type"), "audio/mpeg");
    assert.equal(clipRes.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(clipRes.headers.get("x-content-type-options"), "nosniff");
    const clipBuf = Buffer.from(await clipRes.arrayBuffer());
    assert.ok(isLikelyMp3(clipBuf), `${audioPath} should serve valid MP3 bytes`);
  }

  // Unknown audio filename -> 404
  const unknownRes = await fetch(`${baseUrl}/audio/does-not-exist.mp3`);
  assert.equal(unknownRes.status, 404);

  // Path traversal attempts -> 400/403/404 (never serves files outside /audio allowlist)
  for (const traversalPath of [
    "/audio/../index.html",
    "/audio/%2e%2e/index.html",
    "/audio/en/../index.html",
    "/audio/zh/rep-first.mp3",
    "/audio/sub/rep-first.mp3",
  ]) {
    const res = await rawHttpGet(addr.port, traversalPath);
    assert.ok(
      res.status === 400 || res.status === 403 || res.status === 404,
      `Expected 400/403/404 for ${traversalPath}, got ${res.status}`,
    );
    assert.doesNotMatch(res.body.toString("utf8"), /<!doctype html>/i);
  }

  // Non-GET/HEAD method -> 405
  const postRes = await fetch(`${baseUrl}/audio/rep-first.mp3`, {
    method: "POST",
    headers: { Origin: baseUrl },
  });
  assert.equal(postRes.status, 405);
});

test("bare tokenmove CLI starts Pose Studio by default and reuses an already-running instance", async (t) => {
  // 1. Bare `tokenmove --port <free>` starts Pose Studio directly
  const freePort = await allocateFreePort();
  const child = spawn(process.execPath, [CLI_ENTRY, "--port", String(freePort)], {
    env: {
      ...process.env,
      TOKENMOVE_NO_OPEN: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  });

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  const expectedLine = `TokenMove Pose Studio listening at http://127.0.0.1:${freePort}`;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Timed out waiting for studio startup. stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`,
        ),
      );
    }, 5_000);

    const check = () => {
      if (stdout.includes(expectedLine)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", check);
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (stdout.includes(expectedLine)) {
        resolve();
      } else {
        reject(
          new Error(
            `CLI exited early with code ${code}. stdout=${JSON.stringify(stdout)} stderr=${JSON.stringify(stderr)}`,
          ),
        );
      }
    });
  });

  const healthRes = await fetch(`http://127.0.0.1:${freePort}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), {
    ok: true,
    name: "tokenmove-studio",
    mode: "standalone",
  });

  const voiceRes = await fetch(
    `http://127.0.0.1:${freePort}/audio/rep-cheer-1.mp3`,
  );
  assert.equal(voiceRes.status, 200);

  // Stop first instance cleanly.
  // On Windows, child.kill("SIGTERM") terminates via TerminateProcess without
  // delivering a catchable POSIX signal, so exit emits (code: null, signal: "SIGTERM").
  const exitPromise = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  child.kill("SIGTERM");
  const exitResult = await exitPromise;
  if (process.platform === "win32") {
    assert.ok(
      exitResult.code === 0 || exitResult.signal === "SIGTERM",
      `Expected exit code 0 or SIGTERM termination on Windows, got code=${exitResult.code} signal=${exitResult.signal}`,
    );
  } else {
    assert.equal(exitResult.code, 0);
  }

  // 2. When a TokenMove server is already listening on the port (with an active break),
  // bare `tokenmove --port <port>` detects it, prints the active break URL, and exits 0.
  const existingServer = createStudioServer({
    initialActiveBreakId: "brk_reuse_99",
  });
  await new Promise<void>((resolve, reject) => {
    existingServer.once("error", reject);
    existingServer.listen(0, "127.0.0.1", () => resolve());
  });
  t.after(async () => {
    await new Promise<void>((resolve) => existingServer.close(() => resolve()));
  });
  const addr = existingServer.address();
  assert.ok(addr && typeof addr === "object");

  const reuseResult = await new Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      [CLI_ENTRY, "--port", String(addr.port)],
      {
        env: {
          ...process.env,
          TOKENMOVE_NO_OPEN: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let out = "";
    let err = "";
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (d: string) => {
      out += d;
    });
    proc.stderr.on("data", (d: string) => {
      err += d;
    });
    proc.once("error", reject);
    proc.once("exit", (code) => resolve({ code, stdout: out, stderr: err }));
  });

  assert.equal(reuseResult.code, 0, `stderr=${reuseResult.stderr}`);
  assert.match(
    reuseResult.stdout,
    new RegExp(
      `TokenMove Pose Studio is already running at http://127\\.0\\.0\\.1:${addr.port}/\\?breakId=brk_reuse_99`,
    ),
  );

  // 3. `tokenmove --help` prints default studio usage without starting a server
  const helpResult = await new Promise<{
    code: number | null;
    stdout: string;
  }>((resolve, reject) => {
    const proc = spawn(process.execPath, [CLI_ENTRY, "--help"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (d: string) => {
      out += d;
    });
    proc.once("error", reject);
    proc.once("exit", (code) => resolve({ code, stdout: out }));
  });
  assert.equal(helpResult.code, 0);
  assert.match(helpResult.stdout, /Start Pose Studio and open in browser \(default\)/);
});

test("StudioAudioCoach plays localized Doubao MP3 clips for en/ja/ko and falls back to local speech only on failure", async (t) => {
  const prevLocale = getLocale();
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevFetch = globalThis.fetch;
  const prevUtterance = (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;

  const fetchedUrls: string[] = [];
  const startedBuffers: Array<{ url: string }> = [];
  const spokenTexts: Array<{ text: string; lang: string }> = [];
  let failNextFetch = false;
  let audioContextConstructed = 0;

  class FakeAudioContext {
    constructor() {
      audioContextConstructed += 1;
    }
    state = "running";
    currentTime = 1;
    destination = {};
    createGain() {
      return {
        context: this,
        gain: { value: 1, setTargetAtTime() {} },
        connect() {},
      };
    }
    createBufferSource() {
      const src: {
        buffer: { url: string } | null;
        onended: (() => void) | null;
        connect: () => void;
        start: () => void;
        stop: () => void;
        disconnect: () => void;
      } = {
        buffer: null,
        onended: null,
        connect() {},
        start() {
          if (src.buffer) {
            startedBuffers.push(src.buffer);
          }
        },
        stop() {},
        disconnect() {},
      };
      return src;
    }
    async decodeAudioData(buf: ArrayBuffer) {
      const label = new TextDecoder().decode(new Uint8Array(buf));
      return { url: label };
    }
  }

  class FakeSpeechSynthesisUtterance {
    text: string;
    lang = "";
    voice: unknown = null;
    rate = 1;
    volume = 1;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }

  const fakeWindow = {
    AudioContext: FakeAudioContext,
    localStorage: {
      getItem: () => "1",
      setItem: () => {},
    },
    speechSynthesis: {
      getVoices: () => [{ localService: true, lang: "ko-KR", name: "Local KO" }],
      cancel: () => {},
      speak: (u: FakeSpeechSynthesisUtterance) => {
        spokenTexts.push({ text: u.text, lang: u.lang });
      },
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).SpeechSynthesisUtterance =
    FakeSpeechSynthesisUtterance;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetchedUrls.push(url);
    if (failNextFetch) {
      return new Response(null, { status: 404 });
    }
    return new Response(new TextEncoder().encode(url), { status: 200 });
  }) as typeof fetch;

  t.after(() => {
    setLocale(prevLocale);
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
    if (prevUtterance === undefined) {
      delete (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
    } else {
      (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = prevUtterance;
    }
    globalThis.fetch = prevFetch;
  });

  const coach = new StudioAudioCoach();

  // Prefetching before user gesture caches raw MP3 bytes without constructing AudioContext
  setLocale("en");
  await coach.prefetchExerciseAudio("squat", 20);
  assert.equal(audioContextConstructed, 0);
  const fetchCountAfterPrefetch = fetchedUrls.length;
  assert.ok(
    fetchedUrls.some((u) =>
      u.includes(`/audio/en/start-squat.mp3?v=${VOICE_ASSET_VERSION}`),
    ),
  );

  // Calling prefetch a second time reuses rawCache without extra network fetches
  await coach.prefetchExerciseAudio("squat", 20);
  assert.equal(fetchedUrls.length, fetchCountAfterPrefetch);
  assert.equal(audioContextConstructed, 0);

  // Playing prefetched English clip decodes from cached bytes without refetching
  coach.playExerciseStart("squat");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fetchedUrls.length, fetchCountAfterPrefetch);
  assert.equal(spokenTexts.length, 0);
  assert.equal(startedBuffers.length, 1);
  assert.match(
    startedBuffers[0]!.url,
    new RegExp(`/audio/en/start-squat\\.mp3\\?v=${VOICE_ASSET_VERSION}$`),
  );

  setLocale("ja");
  coach.playRepCheer("squat", 5, 20);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(spokenTexts.length, 0);
  assert.equal(startedBuffers.length, 2);
  assert.match(
    startedBuffers[1]!.url,
    new RegExp(`/audio/ja/rep-cheer-1\\.mp3\\?v=${VOICE_ASSET_VERSION}$`),
  );

  // Korean MP3 failure should gracefully fall back to local speechSynthesis
  failNextFetch = true;
  setLocale("ko");
  coach.playComplete();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(startedBuffers.length, 2);
  assert.equal(spokenTexts.length, 1);
  assert.equal(spokenTexts[0]!.lang, "ko-KR");
  assert.match(spokenTexts[0]!.text, /수고했어요/);
  assert.ok(
    fetchedUrls.some((u) => u.includes(`/audio/ko/complete-1.mp3?v=${VOICE_ASSET_VERSION}`)),
  );
  coach.stopVoice();
});
