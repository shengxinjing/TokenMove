import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";
import {
  type BilibiliContainerState,
  type BilibiliToySdkLike,
  MAX_BILIBILI_SAFE_INSET_PX,
  computeBilibiliSafeInsets,
  initBilibiliContainerInsets,
} from "../src/studio/web/bilibili-container.js";
import {
  CameraCancelledError,
  CameraStartError,
  startCamera,
} from "../src/studio/web/camera.js";
import {
  getStudioRuntimeMode,
  normalizeStudioRuntimeMode,
  resolvePoseAssetUrls,
} from "../src/studio/web/pose.js";
import {
  VOICE_CLIP_DEFINITIONS,
  VOICE_CLIP_LOCALES,
  getVoiceClipRelativePath,
  resolveVoiceClipUrl,
} from "../src/studio/web/voice-clips.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

interface ZipEntryRecord {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function readZipCentralDirectory(zipBuf: Buffer): ZipEntryRecord[] {
  // Locate End of Central Directory signature 0x06054b50 from the end of buffer.
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65_557); i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, "Expected ZIP EOCD record");

  const entryCount = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  const entries: ZipEntryRecord[] = [];
  let cursor = cdOffset;

  for (let i = 0; i < entryCount; i += 1) {
    assert.equal(zipBuf.readUInt32LE(cursor), 0x02014b50, "Expected ZIP central directory signature");
    const method = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);
    const name = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");

    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function extractZipEntry(zipBuf: Buffer, entry: ZipEntryRecord): Buffer {
  const offset = entry.localHeaderOffset;
  assert.equal(zipBuf.readUInt32LE(offset), 0x04034b50, "Expected ZIP local header signature");
  const nameLen = zipBuf.readUInt16LE(offset + 26);
  const extraLen = zipBuf.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + nameLen + extraLen;
  const compressed = zipBuf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) {
    return Buffer.from(compressed);
  }
  if (entry.method === 8) {
    return inflateRawSync(compressed);
  }
  throw new Error(`Unsupported ZIP method: ${entry.method}`);
}

test("embedded Toy camera requests the SDK synchronously and releases even a late stream", async (t) => {
  const requests: string[] = [];
  const stoppedByHost: MediaStream[] = [];
  let stoppedTracks = 0;
  let denyRequest = false;
  let resolveStream = (_stream: MediaStream): void => {
    assert.fail("Camera was never requested");
  };
  const toy = {
    requestCamera: ({ facingMode }: { facingMode: string }) => {
      requests.push(facingMode);
      if (denyRequest) {
        return Promise.reject(Object.assign(new Error("BusinessDenied"), { type: "user_denied" }));
      }
      return new Promise<MediaStream>((resolve) => {
        resolveStream = resolve;
      });
    },
    stopMedia: async (stream: MediaStream) => {
      stoppedByHost.push(stream);
    },
  };
  for (const [key, value] of Object.entries({
    window: { toy },
    document: { hidden: false },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) {
        Object.defineProperty(globalThis, key, original);
      } else {
        Reflect.deleteProperty(globalThis, key);
      }
    });
  }

  const track = Object.assign(new EventTarget(), {
    stop: () => {
      stoppedTracks += 1;
    },
  });
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const video = {
    srcObject: null,
    play: async () => {},
    pause: () => {},
  } as unknown as HTMLVideoElement;
  const options = {
    useToySdk: true,
    video,
    isCancelled: () => false,
    onTrackEnded: () => assert.fail("Camera unexpectedly disconnected"),
  } as const;

  const started = startCamera({ ...options, facingMode: "environment" });
  assert.deepEqual(requests, ["environment"]);
  resolveStream(stream);
  const handle = await started;
  assert.equal(video.srcObject, stream);
  handle.stop();
  handle.stop();
  assert.equal(video.srcObject, null);
  assert.deepEqual(stoppedByHost, [stream]);
  assert.equal(stoppedTracks, 1);

  const abort = new AbortController();
  const cancelled = startCamera({ ...options, signal: abort.signal });
  assert.deepEqual(requests, ["environment", "user"]);
  abort.abort();
  resolveStream(stream);
  await assert.rejects(cancelled, CameraCancelledError);
  assert.equal(video.srcObject, null);
  assert.deepEqual(stoppedByHost, [stream, stream]);
  assert.equal(stoppedTracks, 2);

  denyRequest = true;
  await assert.rejects(startCamera(options), (error: unknown) =>
    error instanceof CameraStartError && error.permissionDenied,
  );
});

test("normalizeStudioRuntimeMode and resolvePoseAssetUrls map bilibili-toy assets to whitelisted extensions", () => {
  assert.equal(normalizeStudioRuntimeMode(undefined), "local");
  assert.equal(normalizeStudioRuntimeMode(null), "local");
  assert.equal(normalizeStudioRuntimeMode("static"), "static");
  assert.equal(normalizeStudioRuntimeMode("bilibili-toy"), "bilibili-toy");
  assert.equal(normalizeStudioRuntimeMode("  BILIBILI-TOY "), "bilibili-toy");
  assert.equal(normalizeStudioRuntimeMode("unknown"), "local");
  assert.equal(getStudioRuntimeMode(), "local");

  const bilibiliAssets = resolvePoseAssetUrls(
    "bilibili-toy",
    "https://www.bilibili.com/toy/tokenmove/app-1234abcd/pose.js",
  );
  assert.deepEqual(bilibiliAssets, {
    visionBundleUrl:
      "https://www.bilibili.com/toy/tokenmove/vendor/mediapipe/vision_bundle.js",
    wasmDirUrl:
      "https://www.bilibili.com/toy/tokenmove/vendor/mediapipe/wasm",
    poseModelUrl:
      "https://www.bilibili.com/toy/tokenmove/models/pose_landmarker_lite.data",
  });

  const staticAssets = resolvePoseAssetUrls(
    "static",
    "https://tokenmove.deepdrink.ai/studio/app/pose.js",
  );
  assert.deepEqual(staticAssets, {
    visionBundleUrl:
      "https://tokenmove.deepdrink.ai/studio/vendor/mediapipe/vision_bundle.mjs",
    wasmDirUrl:
      "https://tokenmove.deepdrink.ai/studio/vendor/mediapipe/wasm",
    poseModelUrl:
      "https://tokenmove.deepdrink.ai/studio/models/pose_landmarker_lite.task",
  });

  // Voice clip relative resolution also works under hashed Bilibili Toy subpath directories.
  assert.equal(
    resolveVoiceClipUrl(
      "start-neck-write",
      "https://www.bilibili.com/toy/tokenmove/app-1234abcd/audio.js",
      "zh",
    ),
    "https://www.bilibili.com/toy/tokenmove/audio/start-neck-write.mp3",
  );
  assert.equal(
    resolveVoiceClipUrl(
      "rep-cheer-1",
      "https://www.bilibili.com/toy/tokenmove/app-1234abcd/audio.js",
      "en",
    ),
    "https://www.bilibili.com/toy/tokenmove/audio/en/rep-cheer-1.mp3",
  );
});

test("exportBilibiliToy produces a whitelist-compliant package and valid root-indexed ZIP", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokenmove-bili-"));
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const outDir = path.join(tmpDir, "bilibili-toy");
  const zipPath = path.join(tmpDir, "tokenmove-bilibili-toy.zip");

  const exporterUrl = pathToFileURL(
    path.join(REPO_ROOT, "scripts", "export-bilibili-toy.mjs"),
  ).href;
  const {
    BILIBILI_ALLOWED_EXTENSIONS,
    BILIBILI_EXCLUDED_AUDIO_BASENAMES,
    BILIBILI_EXCLUDED_JS_FILES,
    MAX_INDEX_HTML_BYTES,
    MAX_ZIP_BYTES,
    exportBilibiliToy,
    verifyBilibiliToyPackage,
  } = (await import(exporterUrl)) as {
    BILIBILI_ALLOWED_EXTENSIONS: Set<string>;
    BILIBILI_EXCLUDED_AUDIO_BASENAMES: Set<string>;
    BILIBILI_EXCLUDED_JS_FILES: Set<string>;
    MAX_INDEX_HTML_BYTES: number;
    MAX_ZIP_BYTES: number;
    exportBilibiliToy: (opts: {
      repoRoot: string;
      outDir: string;
      zipPath: string;
    }) => Promise<{
      outDir: string;
      zipPath: string;
      stylesFilename: string;
      appDirName: string;
      mainFilename: string;
      fileCount: number;
      uncompressedBytes: number;
      zipBytes: number;
      indexHtmlBytes: number;
      hashedAssets: string[];
    }>;
    verifyBilibiliToyPackage: (
      outDir: string,
      zipPath: string,
    ) => Promise<unknown>;
  };

  const summary = await exportBilibiliToy({
    repoRoot: REPO_ROOT,
    outDir,
    zipPath,
  });

  assert.equal(summary.outDir, outDir);
  assert.equal(summary.zipPath, zipPath);
  assert.ok(summary.fileCount >= 55 && summary.fileCount < 80);
  assert.ok(summary.indexHtmlBytes > 1_000 && summary.indexHtmlBytes <= MAX_INDEX_HTML_BYTES);
  assert.ok(summary.zipBytes > 1_000_000 && summary.zipBytes <= MAX_ZIP_BYTES);
  assert.match(summary.stylesFilename, /^styles\.v1-[0-9a-f]{8}\.css$/);
  assert.match(summary.appDirName, /^app-[0-9a-f]{8}$/);
  assert.match(summary.mainFilename, /^main\.v1-[0-9a-f]{8}\.js$/);
  assert.ok(summary.hashedAssets.includes(summary.stylesFilename));
  assert.ok(summary.hashedAssets.includes(`${summary.appDirName}/${summary.mainFilename}`));

  // Inspect transformed root index.html
  const html = await fs.readFile(path.join(outDir, "index.html"), "utf8");
  assert.match(html, /<html lang="zh-CN" data-runtime="bilibili-toy">/);
  assert.match(html, /<meta name="tokenmove-runtime" content="bilibili-toy" \/>/);
  assert.match(
    html,
    /<script id="bilibili-toy-sdk" src="https:\/\/s1\.hdslb\.com\/bfs\/seed\/toy\/app\/sdk\/toy-sdk\.js" async><\/script>/,
  );
  assert.match(html, new RegExp(`href="\\.\\/${summary.stylesFilename.replace(".", "\\.")}"`));

  // Inspect exported stylesheet for scoped Bilibili Toy safe-area layout rules
  // and verify unused author social/QR CSS is stripped while keeping .author-icon-close.
  const css = await fs.readFile(path.join(outDir, summary.stylesFilename), "utf8");
  assert.match(css, /html\[data-runtime="bilibili-toy"\]/);
  assert.match(css, /--bili-top-inset:\s*0px;/);
  assert.doesNotMatch(css, /--bili-top-inset:\s*(?:76|96)px/);
  assert.doesNotMatch(css, /env\(safe-area-inset-top\)\s*\+\s*56px/);
  assert.match(css, /\.author-icon-close\s*\{/);
  assert.doesNotMatch(css, /douyin|author-link-xhs|author-links-grid|author-lightbox-img/i);
  assert.match(
    html,
    new RegExp(
      `src="\\.\\/${summary.appDirName}\\/${summary.mainFilename.replace(".", "\\.")}"`,
    ),
  );
  assert.doesNotMatch(html, /manifest\.webmanifest/);
  assert.doesNotMatch(html, /static-home-link/);
  assert.doesNotMatch(html, /lang-select|日本語|한국어/);
  assert.doesNotMatch(html, /href="\.\.\//);
  assert.doesNotMatch(html, /author-modal-btn/);
  assert.doesNotMatch(html, /id="author-modal"/);
  assert.doesNotMatch(html, /author-douyin-qr/);
  assert.doesNotMatch(html, /author-qr-lightbox/);
  assert.doesNotMatch(html, /xiaohongshu\.com|github\.com|x\.com|youtube\.com|space\.bilibili\.com/);
  assert.doesNotMatch(html, /点击访问|鸡哥/);
  assert.match(html, /alt="铁山靠动作示范动画"/);
  assert.match(html, /href="\.\/logo\.svg"/);
  assert.match(html, /href="\.\/favicon\.png"/);
  assert.match(html, /id="mobile-game-switch-btn"/);
  assert.match(html, /id="exercise-modal"/);

  const logoSvg = await fs.readFile(path.join(outDir, "logo.svg"), "utf8");
  assert.match(logoSvg, /aria-label="TokenMove Icon"/);
  assert.doesNotMatch(logoSvg, /\bJige\b/i);

  // Whitelisted renames exist; non-whitelisted and excluded dead files do not exist
  await fs.access(path.join(outDir, "vendor", "mediapipe", "vision_bundle.js"));
  const modelStat = await fs.stat(
    path.join(outDir, "models", "pose_landmarker_lite.data"),
  );
  assert.equal(modelStat.size, 5_777_746);

  await assert.rejects(fs.access(path.join(outDir, "manifest.webmanifest")));
  await assert.rejects(fs.access(path.join(outDir, "images", "author-douyin-qr.png")));
  await assert.rejects(fs.access(path.join(outDir, "vendor", "mediapipe", "vision_bundle.mjs")));
  await assert.rejects(fs.access(path.join(outDir, "models", "pose_landmarker_lite.task")));
  await assert.rejects(fs.access(path.join(outDir, "styles.css")));
  await assert.rejects(fs.access(path.join(outDir, summary.appDirName, "main.js")));
  for (const excludedJs of BILIBILI_EXCLUDED_JS_FILES) {
    await assert.rejects(fs.access(path.join(outDir, summary.appDirName, excludedJs)));
  }

  // Source-map comments are stripped from exported JS files
  const mainJs = await fs.readFile(
    path.join(outDir, summary.appDirName, summary.mainFilename),
    "utf8",
  );
  assert.doesNotMatch(mainJs, /sourceMappingURL=/);
  const visionJs = await fs.readFile(
    path.join(outDir, "vendor", "mediapipe", "vision_bundle.js"),
    "utf8",
  );
  assert.doesNotMatch(visionJs, /sourceMappingURL=/);

  // Sanitized copy/voice/author modules contain zero forbidden off-platform, non-zh, or unused IP copy
  const strictForbiddenRe =
    /抖音|小红书|快手|微信|微博|douyin|xiaohongshu|youtube|twitter|github|itdasheng|shengxinjing|花果山大圣|\bDasheng\b|二维码|扫码|B\s*站（哔哩哔哩）|龟派气功|龟~派~气~功|气功波|奥特曼|斯派修姆|光之巨人|彩色计时器|你相信光吗|中二蓄力|释放中二之魂|かめはめ波|スペシウム|光の巨人|カラータイマー|에네르기파|울트라맨|스페시움|빛의 거인|컬러 타이머|kamehameha|ultraman|spacium|鸡哥|\bJige\b|打拳|必杀|fireReady|chargePct|crossPct|[぀-ヿ]|[가-힯]/i;
  for (const rel of [
    "author-modal.js",
    "i18n.js",
    "i18n-exercises.js",
    "i18n-hud.js",
    "voice-clips.js",
  ]) {
    const content = await fs.readFile(path.join(outDir, summary.appDirName, rel), "utf8");
    assert.doesNotMatch(content, strictForbiddenRe, `Unexpected sensitive keyword in ${rel}`);
  }
  const exportedI18nSource = await fs.readFile(
    path.join(outDir, summary.appDirName, "i18n.js"),
    "utf8",
  );
  assert.doesNotMatch(exportedI18nSource, /https?:\/\//i);
  assert.doesNotMatch(exportedI18nSource, /127\.0\.0\.1/);

  // Exported sanitized ESM modules load cleanly, lock to zh-only, and preserve all 10 active exercises
  const exportedAppDir = path.join(outDir, summary.appDirName);
  const exportedAuthorModal = (await import(
    pathToFileURL(path.join(exportedAppDir, "author-modal.js")).href
  )) as { initAuthorModal: () => void };
  assert.equal(typeof exportedAuthorModal.initAuthorModal, "function");
  exportedAuthorModal.initAuthorModal();

  const exportedI18n = (await import(
    pathToFileURL(path.join(exportedAppDir, "i18n.js")).href
  )) as {
    SUPPORTED_LOCALES: string[];
    normalizeLocale: (raw: string | null | undefined) => string | null;
    detectSystemLocale: (nav?: { language?: string; languages?: string[] } | null) => string;
    resolveInitialLocale: (options?: {
      search?: string;
      navigator?: { language?: string; languages?: string[] } | null;
    }) => string;
    setLocale: (next: string, options?: { persist?: boolean }) => string;
    t: (key: string, params?: Record<string, string | number>, locale?: string) => string;
  };
  assert.deepEqual(exportedI18n.SUPPORTED_LOCALES, ["zh"]);
  assert.equal(exportedI18n.normalizeLocale("zh-CN"), "zh");
  assert.equal(exportedI18n.normalizeLocale("en"), null);
  assert.equal(exportedI18n.normalizeLocale("ja"), null);
  assert.equal(exportedI18n.normalizeLocale("ko"), null);
  assert.equal(exportedI18n.detectSystemLocale({ language: "en-US" }), "zh");
  assert.equal(
    exportedI18n.resolveInitialLocale({ search: "?lang=ja", navigator: { language: "ko-KR" } }),
    "zh",
  );
  assert.equal(exportedI18n.setLocale("en", { persist: false }), "zh");
  assert.equal(exportedI18n.t("stage.demoIronShoulderAlt", undefined, "zh"), "铁山靠动作示范动画");
  for (const probeLocale of ["zh", "en", "ja", "ko"]) {
    const insecureText = exportedI18n.t("camera.insecure", undefined, probeLocale);
    assert.ok(insecureText.length > 0);
    assert.doesNotMatch(insecureText, /https?:\/\/|127\.0\.0\.1/i);
  }

  const exportedCatalog = (await import(
    pathToFileURL(path.join(exportedAppDir, "exercises", "catalog.js")).href
  )) as {
    EXERCISE_CATALOG: Array<{ id: string; targetReps: number }>;
  };
  const exportedExercisesI18n = (await import(
    pathToFileURL(path.join(exportedAppDir, "i18n-exercises.js")).href
  )) as {
    getLocalizedExercise: (id: string, locale: string) => { name: string; steps: string[] };
  };
  const exportedHudI18n = (await import(
    pathToFileURL(path.join(exportedAppDir, "i18n-hud.js")).href
  )) as {
    getHudDynamicCopy: (locale: string) => { defaultGuidance: string };
  };
  const exportedVoiceClips = (await import(
    pathToFileURL(path.join(exportedAppDir, "voice-clips.js")).href
  )) as {
    VOICE_CLIP_LOCALES: string[];
    getStartClipId: (exerciseId: string) => string;
    getVoiceClipRelativePath: (clipId: string, locale?: string) => string;
    getLocalizedVoiceContext: (clipId: string, locale: string) => string;
    getLocalizedVoiceScript: (clipId: string, locale: string) => string;
    getPreloadClipsForExercise: (exerciseId: string, targetReps: number) => string[];
  };

  assert.deepEqual(exportedVoiceClips.VOICE_CLIP_LOCALES, ["zh"]);
  assert.equal(exportedCatalog.EXERCISE_CATALOG.length, 10);
  for (const probeLocale of VOICE_CLIP_LOCALES) {
    assert.ok(exportedHudI18n.getHudDynamicCopy(probeLocale).defaultGuidance.length > 0);
    for (const exercise of exportedCatalog.EXERCISE_CATALOG) {
      const loc = exportedExercisesI18n.getLocalizedExercise(exercise.id, probeLocale);
      assert.ok(loc && loc.name.length > 0 && loc.steps.length > 0);
      const startClip = exportedVoiceClips.getStartClipId(exercise.id);
      assert.ok(startClip.startsWith("start-"));
      assert.equal(typeof exportedVoiceClips.getLocalizedVoiceContext(startClip, probeLocale), "string");
      assert.ok(exportedVoiceClips.getLocalizedVoiceScript(startClip, probeLocale).length > 0);
      for (const clipId of exportedVoiceClips.getPreloadClipsForExercise(
        exercise.id,
        exercise.targetReps,
      )) {
        const relPath = exportedVoiceClips.getVoiceClipRelativePath(clipId, probeLocale);
        assert.ok(!relPath.includes("/"), `Expected root zh audio path, got ${relPath}`);
        await fs.access(path.join(outDir, "audio", relPath));
      }
    }
  }

  // Active zh voice MP3s are present; dead IP clips and non-zh locale audio dirs are absent
  for (const clip of VOICE_CLIP_DEFINITIONS) {
    const relPath = getVoiceClipRelativePath(clip.id, "zh");
    const fullAudioPath = path.join(outDir, "audio", relPath);
    if (BILIBILI_EXCLUDED_AUDIO_BASENAMES.has(clip.filename)) {
      await assert.rejects(fs.access(fullAudioPath));
    } else {
      const st = await fs.stat(fullAudioPath);
      assert.ok(st.size > 1024, `Expected audio/${relPath} > 1024 bytes`);
    }
  }
  for (const excludedLocaleDir of ["en", "ja", "ko"]) {
    await assert.rejects(fs.access(path.join(outDir, "audio", excludedLocaleDir)));
  }

  // Verify ZIP structure: root index.html, zero junk, all extensions whitelisted, valid decompression
  const zipBuf = await fs.readFile(zipPath);
  const zipEntries = readZipCentralDirectory(zipBuf);
  assert.equal(zipEntries.length, summary.fileCount);

  const entryNames = new Set(zipEntries.map((e) => e.name));
  assert.ok(entryNames.has("index.html"), "ZIP root must contain index.html");
  assert.ok(entryNames.has("logo.svg"));
  assert.ok(entryNames.has("favicon.png"));
  assert.ok(entryNames.has(summary.stylesFilename));
  assert.ok(entryNames.has(`${summary.appDirName}/${summary.mainFilename}`));
  assert.ok(entryNames.has("vendor/mediapipe/vision_bundle.js"));
  assert.ok(entryNames.has("models/pose_landmarker_lite.data"));
  assert.ok(entryNames.has("images/iron-shoulder-demo.gif"));

  for (const entry of zipEntries) {
    assert.ok(!entry.name.startsWith("/"), `ZIP entry must be relative: ${entry.name}`);
    assert.ok(!entry.name.includes("__MACOSX"), `Unexpected macOS junk: ${entry.name}`);
    assert.ok(!entry.name.includes(".DS_Store"), `Unexpected .DS_Store: ${entry.name}`);
    const ext = path.extname(entry.name).toLowerCase();
    assert.ok(
      BILIBILI_ALLOWED_EXTENSIONS.has(ext),
      `ZIP entry extension ${ext} not whitelisted: ${entry.name}`,
    );
  }

  const indexEntry = zipEntries.find((e) => e.name === "index.html");
  assert.ok(indexEntry);
  const unzippedHtml = extractZipEntry(zipBuf, indexEntry).toString("utf8");
  assert.equal(unzippedHtml, html);

  // Moderation guard rejects packages if a forbidden keyword or non-zh script slips back in
  const i18nPath = path.join(outDir, summary.appDirName, "i18n.js");
  const originalI18n = await fs.readFile(i18nPath, "utf8");
  await fs.appendFile(i18nPath, '\n// 抖音 小红书\n', "utf8");
  await assert.rejects(
    verifyBilibiliToyPackage(outDir, zipPath),
    /contains forbidden CN off-platform social keyword/,
  );
  await fs.writeFile(i18nPath, `${originalI18n}\n// ストレッチ\n`, "utf8");
  await assert.rejects(
    verifyBilibiliToyPackage(outDir, zipPath),
    /contains forbidden non-zh Japanese kana copy/,
  );
  await fs.writeFile(i18nPath, `${originalI18n}\n// 스트레칭\n`, "utf8");
  await assert.rejects(
    verifyBilibiliToyPackage(outDir, zipPath),
    /contains forbidden non-zh Korean Hangul copy/,
  );
});

test("computeBilibiliSafeInsets handles App immersive capsules, non-immersive, and previewer shells", () => {
  // PC Web & regular mobile browser (no App SDK, not mobile previewer -> 0px)
  assert.deepEqual(computeBilibiliSafeInsets(null, 1280), {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  });
  assert.deepEqual(
    computeBilibiliSafeInsets(null, { viewportWidth: 390, viewportHeight: 844, locationSearch: "" }),
    { top: 0, right: 0, bottom: 0, left: 0 },
  );

  // Bilibili creator previewer: PC (?preview=1) -> 0px
  assert.deepEqual(
    computeBilibiliSafeInsets(null, {
      viewportWidth: 1080,
      viewportHeight: 675,
      locationSearch: "?preview=1",
    }),
    { top: 0, right: 0, bottom: 0, left: 0 },
  );

  // Bilibili creator previewer: legacy mobile (?preview=1&mobile=1, 375x632 after 100px outer header) -> 0px
  assert.deepEqual(
    computeBilibiliSafeInsets(null, {
      viewportWidth: 375,
      viewportHeight: 632,
      locationSearch: "?preview=1&mobile=1&theme=light",
    }),
    { top: 0, right: 0, bottom: 0, left: 0 },
  );

  // Bilibili creator previewer: immersive mobile (?preview=1&mobile=1, 375x732 full overlay) -> 88px
  assert.deepEqual(
    computeBilibiliSafeInsets(null, {
      viewportWidth: 375,
      viewportHeight: 732,
      locationSearch: "?preview=1&mobile=1&theme=light",
    }),
    { top: 88, right: 0, bottom: 0, left: 0 },
  );

  // Non-immersive App (container already offsets host top bar -> 0 inset)
  assert.deepEqual(
    computeBilibiliSafeInsets(
      { deviceType: "phone", immersive: false, safeArea: { top: 0, right: 0, bottom: 0, left: 0 } },
      390,
    ),
    { top: 0, right: 0, bottom: 0, left: 0 },
  );

  // Immersive App portrait: status-bar-only safeArea.top adds 44px capsule clearance
  assert.deepEqual(
    computeBilibiliSafeInsets(
      {
        deviceType: "phone",
        orientation: "portrait",
        immersive: true,
        safeArea: { top: 47.4, right: 0, bottom: 34, left: 0 },
      },
      390,
    ),
    { top: 91, right: 0, bottom: 34, left: 0 },
  );

  // Immersive App portrait with smaller Android status bar keeps 88px minimum top clearance
  assert.equal(
    computeBilibiliSafeInsets(
      { deviceType: "phone", orientation: "portrait", immersive: true, safeArea: { top: 32 } },
      390,
    ).top,
    88,
  );

  // Host reporting full top-bar height (>= 84px) passes through unchanged without double-adding
  assert.equal(
    computeBilibiliSafeInsets({ deviceType: "phone", immersive: true, safeArea: { top: 88 } }, 390).top,
    88,
  );
  assert.equal(
    computeBilibiliSafeInsets({ deviceType: "phone", immersive: true, safeArea: { top: 96 } }, 390).top,
    96,
  );

  // Landscape phone with side notch safe areas reserves 44px top capsule clearance
  assert.deepEqual(
    computeBilibiliSafeInsets(
      {
        deviceType: "phone",
        orientation: "landscape",
        immersive: true,
        safeArea: { top: 0, right: 44, bottom: 21, left: 44 },
      },
      844,
    ),
    { top: 44, right: 44, bottom: 21, left: 44 },
  );

  // Invalid / extreme values are sanitized and clamped
  assert.deepEqual(
    computeBilibiliSafeInsets(
      { safeArea: { top: Number.NaN, right: -20, bottom: 999, left: Infinity } },
      1280,
    ),
    {
      top: 0,
      right: 0,
      bottom: MAX_BILIBILI_SAFE_INSET_PX,
      left: 0,
    },
  );
});

test("initBilibiliContainerInsets syncs previewer/Web fallback, async SDK load, updates, and cleans up safely", async () => {
  const vars = new Map<string, string>();
  const dataset: Record<string, string | undefined> = {};
  const target = {
    style: {
      setProperty(name: string, value: string) {
        vars.set(name, value);
      },
    },
    dataset,
  };

  let viewportWidth = 1280;
  let viewportHeight = 720;
  let locationSearch = "";
  const capturedListeners: Array<(state: BilibiliContainerState) => void> = [];
  let unsubscribed = false;
  let sdkRef: BilibiliToySdkLike | undefined;

  const sdkScript = new EventTarget();
  const resizeTarget = new EventTarget();

  const dispose = initBilibiliContainerInsets({
    target,
    getViewportWidth: () => viewportWidth,
    getViewportHeight: () => viewportHeight,
    getLocationSearch: () => locationSearch,
    getSdk: () => sdkRef,
    sdkScriptElement: sdkScript,
    resizeTarget,
  });

  // Immediate zero-gap fallback on normal Web
  assert.equal(vars.get("--bili-top-inset"), "0px");
  assert.equal(vars.get("--bili-bottom-inset"), "0px");

  // Immersive Bilibili mobile previewer (?preview=1&mobile=1, 375x732) clears status bar + capsules
  viewportWidth = 375;
  viewportHeight = 732;
  locationSearch = "?preview=1&mobile=1";
  resizeTarget.dispatchEvent(new Event("resize"));
  assert.equal(vars.get("--bili-top-inset"), "88px");

  // Async SDK load attaches App container state & subscription
  sdkRef = {
    isSupport: async (ability) =>
      ability === "getContainerState" || ability === "onContainerChange",
    getContainerState: async () => ({
      deviceType: "phone",
      viewport: { width: 390, height: 844 },
      safeArea: { top: 47, right: 0, bottom: 34, left: 0 },
      orientation: "portrait",
      immersive: true,
    }),
    onContainerChange: (cb) => {
      capturedListeners.push(cb);
      return () => {
        unsubscribed = true;
      };
    },
  };
  sdkScript.dispatchEvent(new Event("load"));
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(vars.get("--bili-top-inset"), "91px");
  assert.equal(vars.get("--bili-bottom-inset"), "34px");
  assert.equal(dataset.biliImmersive, "true");
  assert.equal(dataset.biliDevice, "phone");
  assert.equal(capturedListeners.length, 1);

  // Dynamic rotation change updates insets immediately
  capturedListeners[0]!({
    deviceType: "phone",
    viewport: { width: 844, height: 390 },
    safeArea: { top: 0, right: 47, bottom: 21, left: 47 },
    orientation: "landscape",
    immersive: true,
  });
  assert.equal(vars.get("--bili-top-inset"), "44px");
  assert.equal(vars.get("--bili-bottom-inset"), "21px");
  assert.equal(vars.get("--bili-left-inset"), "47px");
  assert.equal(vars.get("--bili-right-inset"), "47px");

  dispose();
  assert.equal(unsubscribed, true);

  // Unsupported Web SDK that throws synchronously never breaks initialization
  const webVars = new Map<string, string>();
  const webDispose = initBilibiliContainerInsets({
    target: {
      style: {
        setProperty(name: string, value: string) {
          webVars.set(name, value);
        },
      },
    },
    getViewportWidth: () => 1440,
    getViewportHeight: () => 900,
    getLocationSearch: () => "",
    getSdk: () => ({
      isSupport: async () => true,
      getContainerState: async () => {
        throw new Error("[ToySDK] unsupported");
      },
      onContainerChange: () => {
        throw new Error("[ToySDK] unsupported");
      },
    }),
    sdkScriptElement: null,
    resizeTarget: null,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(webVars.get("--bili-top-inset"), "0px");
  webDispose();
});

