import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildCameraConstraintCandidates,
  isCameraPermissionDeniedError,
  isCameraSecureContext,
  mapCameraError,
  queryCameraPermissionState,
  resolveEffectiveFacingMode,
  shouldAutoStartOnExerciseSelect,
} from "../src/studio/web/camera.js";
import {
  EXERCISE_CATALOG,
  getNextExerciseDefinition,
  resolveExerciseIdFromQuery,
} from "../src/studio/web/exercises/catalog.js";
import {
  VOICE_CLIP_DEFINITIONS,
  VOICE_CLIP_LOCALES,
  getVoiceClipRelativePath,
  getVoiceClipUrl,
  resolveVoiceClipUrl,
} from "../src/studio/web/voice-clips.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

test("buildCameraConstraintCandidates orders portrait/landscape and front/rear fallbacks cleanly", () => {
  const landscapeFront = buildCameraConstraintCandidates("user", false);
  assert.deepEqual(landscapeFront, [
    {
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: "user",
      },
      audio: false,
    },
    {
      video: { facingMode: "user" },
      audio: false,
    },
    {
      video: true,
      audio: false,
    },
  ]);

  const portraitRear = buildCameraConstraintCandidates("environment", true);
  assert.deepEqual(portraitRear, [
    {
      video: {
        width: { ideal: 480 },
        height: { ideal: 640 },
        facingMode: "environment",
      },
      audio: false,
    },
    {
      video: { facingMode: "environment" },
      audio: false,
    },
    {
      video: true,
      audio: false,
    },
  ]);
});

test("isCameraSecureContext and mapCameraError provide clear HTTPS guidance for mobile browsers", () => {
  assert.equal(isCameraSecureContext({ isSecureContext: false }), false);
  assert.equal(isCameraSecureContext({ isSecureContext: true }), true);
  assert.equal(
    isCameraSecureContext({
      location: { protocol: "http:", hostname: "192.168.1.25" },
    }),
    false,
  );
  assert.equal(
    isCameraSecureContext({
      location: { protocol: "https:", hostname: "tokenmove.deepdrink.ai" },
    }),
    true,
  );
  assert.equal(
    isCameraSecureContext({
      location: { protocol: "http:", hostname: "127.0.0.1" },
    }),
    true,
  );

  const insecureMsg = mapCameraError(
    { name: "NotSupportedError" },
    { isSecureContext: false },
  );
  assert.match(insecureMsg, /HTTPS/);
  assert.match(insecureMsg, /127\.0\.0\.1/);

  const missingGetUserMediaMsg = mapCameraError(
    new Error("getUserMedia is not available in this browser context"),
  );
  assert.match(missingGetUserMediaMsg, /HTTPS/);

  assert.match(
    mapCameraError({ name: "NotAllowedError" }, { isSecureContext: true }),
    /权限被拒绝/,
  );
  assert.match(
    mapCameraError({ name: "NotFoundError" }, { isSecureContext: true }),
    /没有找到可用摄像头/,
  );
  assert.match(
    mapCameraError({ name: "NotReadableError" }, { isSecureContext: true }),
    /占用/,
  );
});

test("resolveVoiceClipUrl resolves root and nested /studio/ paths while keeping getVoiceClipUrl unchanged", () => {
  assert.equal(
    getVoiceClipUrl("start-overhead-reach"),
    "/audio/start-overhead-reach.mp3",
  );
  assert.equal(
    resolveVoiceClipUrl("start-overhead-reach"),
    "/audio/start-overhead-reach.mp3",
  );
  assert.equal(
    resolveVoiceClipUrl(
      "start-overhead-reach",
      "http://127.0.0.1:4193/app/audio.js",
    ),
    "http://127.0.0.1:4193/audio/start-overhead-reach.mp3",
  );
  assert.equal(
    resolveVoiceClipUrl(
      "rep-first",
      "https://tokenmove.deepdrink.ai/studio/app/audio.js",
    ),
    "https://tokenmove.deepdrink.ai/studio/audio/rep-first.mp3",
  );
  assert.equal(
    resolveVoiceClipUrl(
      "rep-first",
      "https://tokenmove.deepdrink.ai/studio/app/audio.js",
      "en",
    ),
    "https://tokenmove.deepdrink.ai/studio/audio/en/rep-first.mp3",
  );
  assert.equal(
    resolveVoiceClipUrl(
      "complete-1",
      "http://127.0.0.1:4193/app/audio.js",
      "ja",
    ),
    "http://127.0.0.1:4193/audio/ja/complete-1.mp3",
  );
  assert.equal(
    resolveVoiceClipUrl("start-squat", undefined, "ko"),
    "/audio/ko/start-squat.mp3",
  );
});

test("exportStaticStudio writes self-contained static bundle and Cloudflare _headers", async (t) => {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "tokenmove-static-export-"),
  );
  t.after(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  const outDir = path.join(tempRoot, "docs", "studio");
  const headersPath = path.join(tempRoot, "docs", "_headers");
  const siblingFile = path.join(tempRoot, "docs", "index.html");
  await fs.mkdir(path.dirname(siblingFile), { recursive: true });
  await fs.writeFile(siblingFile, "<!-- keep me -->", "utf8");

  const exporterMod = (await import(
    pathToFileURL(path.join(REPO_ROOT, "scripts", "export-static-studio.mjs"))
      .href
  )) as {
    exportStaticStudio: (options?: {
      repoRoot?: string;
      outDir?: string;
      headersPath?: string;
    }) => Promise<{ outDir: string; headersPath: string; fileCount: number }>;
  };

  const result = await exporterMod.exportStaticStudio({
    repoRoot: REPO_ROOT,
    outDir,
    headersPath,
  });

  assert.equal(result.outDir, outDir);
  assert.equal(result.headersPath, headersPath);
  assert.ok(result.fileCount > 30);

  // Sibling files in docs/ remain untouched
  assert.equal(await fs.readFile(siblingFile, "utf8"), "<!-- keep me -->");

  // index.html has static runtime meta, relative asset paths, and zero inline scripts
  const html = await fs.readFile(path.join(outDir, "index.html"), "utf8");
  assert.match(
    html,
    /<meta\s+name="tokenmove-runtime"\s+content="static"\s*\/?>/,
  );
  assert.match(html, /href="\.\/manifest\.webmanifest"/);
  assert.match(html, /href="\.\/logo\.svg"/);
  assert.match(html, /href="\.\/favicon\.png"/);
  assert.match(html, /id="mobile-game-switch-btn"/);
  assert.match(html, /id="exercise-modal"/);
  assert.match(html, /id="stage-actions"/);
  assert.match(html, /id="next-exercise-btn"/);
  assert.match(html, /href="\.\/styles\.css"/);
  assert.match(html, /src="\.\/app\/main\.js"/);
  assert.match(html, /src="\.\/images\/author-douyin-qr\.png"/);
  assert.match(html, /src="\.\/images\/iron-shoulder-demo\.gif"/);
  assert.doesNotMatch(html, /href="\/styles\.css"/);
  assert.doesNotMatch(html, /src="\/app\/main\.js"/);

  const scriptTags = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? [];
  assert.equal(scriptTags.length, 1);
  assert.match(scriptTags[0] ?? "", /src="\.\/app\/main\.js"/);
  assert.match(scriptTags[0] ?? "", /><\/script>/);

  // Manifest + QR + model + CSS + logo
  const manifest = JSON.parse(
    await fs.readFile(path.join(outDir, "manifest.webmanifest"), "utf8"),
  ) as { display?: string; start_url?: string };
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");

  const qrStat = await fs.stat(
    path.join(outDir, "images", "author-douyin-qr.png"),
  );
  assert.ok(qrStat.size > 1_000);

  const demoGifStat = await fs.stat(
    path.join(outDir, "images", "iron-shoulder-demo.gif"),
  );
  assert.ok(demoGifStat.size > 1_000);

  const modelStat = await fs.stat(
    path.join(outDir, "models", "pose_landmarker_lite.task"),
  );
  assert.equal(modelStat.size, 5777746);

  await fs.access(path.join(outDir, "styles.css"));
  const exportedLogo = await fs.readFile(path.join(outDir, "logo.svg"), "utf8");
  assert.match(exportedLogo, /TokenMove Jige Icon/);
  const faviconStat = await fs.stat(path.join(outDir, "favicon.png"));
  assert.ok(faviconStat.size > 10_000);

  // All bundled MP3 voice clips across zh, en, ja, ko
  for (const locale of VOICE_CLIP_LOCALES) {
    for (const clip of VOICE_CLIP_DEFINITIONS) {
      const relPath = getVoiceClipRelativePath(clip.id, locale);
      const stat = await fs.stat(path.join(outDir, "audio", relPath));
      assert.ok(stat.size > 1024, `Expected ${relPath} > 1024 bytes`);
    }
  }

  // MediaPipe bundle + 4 WASM files
  await fs.access(path.join(outDir, "vendor", "mediapipe", "vision_bundle.mjs"));
  for (const wasmFile of [
    "vision_wasm_internal.js",
    "vision_wasm_internal.wasm",
    "vision_wasm_nosimd_internal.js",
    "vision_wasm_nosimd_internal.wasm",
  ]) {
    const stat = await fs.stat(
      path.join(outDir, "vendor", "mediapipe", "wasm", wasmFile),
    );
    assert.ok(stat.size > 0);
  }

  // App JS files exist and zero .map files copied
  await fs.access(path.join(outDir, "app", "main.js"));
  await fs.access(path.join(outDir, "app", "exercises", "catalog.js"));
  async function findMaps(dir: string): Promise<string[]> {
    const out: string[] = [];
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...(await findMaps(full)));
      } else if (entry.name.endsWith(".map")) {
        out.push(full);
      }
    }
    return out;
  }
  assert.deepEqual(await findMaps(path.join(outDir, "app")), []);

  // Cloudflare _headers
  const headers = await fs.readFile(headersPath, "utf8");
  assert.match(headers, /^\/studio$/m);
  assert.match(headers, /^\/studio\/\*/m);
  assert.match(headers, /connect-src 'self'/);
  assert.match(headers, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.match(headers, /Permissions-Policy: camera=\(self\), microphone=\(\)/);
  assert.match(headers, /^\/studio\/audio\/\*\/\*\.mp3$/m);
});

test("resolveEffectiveFacingMode respects actual track facingMode when fallback occurs", () => {
  const makeStream = (facingMode?: string) =>
    ({
      getVideoTracks: () => [
        {
          getSettings: () => (facingMode ? { facingMode } : {}),
        },
      ],
    }) as unknown as MediaStream;

  assert.equal(resolveEffectiveFacingMode(makeStream("user"), "environment"), "user");
  assert.equal(
    resolveEffectiveFacingMode(makeStream("environment"), "user"),
    "environment",
  );
  assert.equal(
    resolveEffectiveFacingMode(makeStream(undefined), "environment"),
    "environment",
  );
  assert.equal(resolveEffectiveFacingMode(null, "user"), "user");
});

test("resolveExerciseIdFromQuery resolves valid exercise IDs and falls back cleanly", () => {
  assert.equal(resolveExerciseIdFromQuery("punch-bag"), "punch-bag");
  assert.equal(resolveExerciseIdFromQuery("air-shot"), "air-shot");
  assert.equal(resolveExerciseIdFromQuery("iron-shoulder"), "iron-shoulder");
  assert.equal(
    resolveExerciseIdFromQuery("kamehameha"),
    EXERCISE_CATALOG[0]!.id,
  );
  assert.equal(
    resolveExerciseIdFromQuery("ultraman-beam"),
    EXERCISE_CATALOG[0]!.id,
  );
  assert.equal(resolveExerciseIdFromQuery("  neck-tilt "), "neck-tilt");
  assert.equal(resolveExerciseIdFromQuery("squat"), "squat");
  assert.equal(
    resolveExerciseIdFromQuery("unknown-id"),
    EXERCISE_CATALOG[0]!.id,
  );
  assert.equal(resolveExerciseIdFromQuery(null), EXERCISE_CATALOG[0]!.id);
  assert.equal(resolveExerciseIdFromQuery(undefined), EXERCISE_CATALOG[0]!.id);
});

test("getNextExerciseDefinition advances through catalog and wraps around cleanly", () => {
  assert.equal(
    getNextExerciseDefinition(EXERCISE_CATALOG[0]!.id).id,
    EXERCISE_CATALOG[1]!.id,
  );
  assert.equal(
    getNextExerciseDefinition("air-shot").id,
    "iron-shoulder",
  );
  assert.equal(
    getNextExerciseDefinition(EXERCISE_CATALOG[EXERCISE_CATALOG.length - 1]!.id).id,
    EXERCISE_CATALOG[0]!.id,
  );
});

test("queryCameraPermissionState detects granted/denied/prompt and falls back cleanly", async () => {
  const grantedStatus = { state: "granted", onchange: null };
  const grantedResult = await queryCameraPermissionState({
    permissions: {
      query: async () => grantedStatus,
    },
  });
  assert.equal(grantedResult.state, "granted");
  assert.equal(grantedResult.status, grantedStatus);

  const deniedResult = await queryCameraPermissionState({
    permissions: {
      query: async () => ({ state: "denied" }),
    },
    mediaDevices: {
      enumerateDevices: async () => [
        { kind: "videoinput", label: "Should Not Override Denied" },
      ],
    },
  });
  assert.equal(deniedResult.state, "denied");

  const promptResult = await queryCameraPermissionState({
    permissions: {
      query: async () => ({ state: "prompt" }),
    },
  });
  assert.equal(promptResult.state, "prompt");

  const fallbackGranted = await queryCameraPermissionState({
    permissions: {
      query: async () => {
        throw new TypeError("camera permission query unsupported");
      },
    },
    mediaDevices: {
      enumerateDevices: async () => [
        { kind: "audioinput", label: "Built-in Mic" },
        { kind: "videoinput", label: "FaceTime HD Camera" },
      ],
    },
  });
  assert.equal(fallbackGranted.state, "granted");
  assert.equal(fallbackGranted.status, null);

  const fallbackUnknown = await queryCameraPermissionState({
    mediaDevices: {
      enumerateDevices: async () => [{ kind: "videoinput", label: "" }],
    },
  });
  assert.equal(fallbackUnknown.state, "unknown");

  const missingNav = await queryCameraPermissionState(null);
  assert.equal(missingNav.state, "unknown");
  assert.equal(missingNav.status, null);
});

test("shouldAutoStartOnExerciseSelect and isCameraPermissionDeniedError gate 1-click exercise switching safely", () => {
  assert.equal(isCameraPermissionDeniedError({ name: "NotAllowedError" }), true);
  assert.equal(
    isCameraPermissionDeniedError({ name: "PermissionDeniedError" }),
    true,
  );
  assert.equal(isCameraPermissionDeniedError({ name: "NotFoundError" }), false);
  assert.equal(isCameraPermissionDeniedError(null), false);

  // Never auto-start when selecting the already-active exercise or while busy.
  assert.equal(
    shouldAutoStartOnExerciseSelect({
      viewState: "idle",
      cameraPermissionGranted: true,
      isSameExercise: true,
    }),
    false,
  );
  assert.equal(
    shouldAutoStartOnExerciseSelect({
      viewState: "preparing",
      cameraPermissionGranted: true,
      isSameExercise: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoStartOnExerciseSelect({
      viewState: "active",
      cameraPermissionGranted: true,
      isSameExercise: false,
    }),
    false,
  );

  // First-time unauthorized visit stays on idle until user clicks Start.
  assert.equal(
    shouldAutoStartOnExerciseSelect({
      viewState: "idle",
      cameraPermissionGranted: false,
      isSameExercise: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoStartOnExerciseSelect({
      viewState: "error",
      cameraPermissionGranted: false,
      isSameExercise: false,
    }),
    false,
  );

  // Once camera permission is granted (or right after completion), switching
  // to another exercise starts immediately in 1 click.
  assert.equal(
    shouldAutoStartOnExerciseSelect({
      viewState: "idle",
      cameraPermissionGranted: true,
      isSameExercise: false,
    }),
    true,
  );
  assert.equal(
    shouldAutoStartOnExerciseSelect({
      viewState: "paused",
      cameraPermissionGranted: true,
      isSameExercise: false,
    }),
    true,
  );
  assert.equal(
    shouldAutoStartOnExerciseSelect({
      viewState: "error",
      cameraPermissionGranted: true,
      isSameExercise: false,
    }),
    true,
  );
  assert.equal(
    shouldAutoStartOnExerciseSelect({
      viewState: "completed",
      cameraPermissionGranted: false,
      isSameExercise: false,
    }),
    true,
  );
});
