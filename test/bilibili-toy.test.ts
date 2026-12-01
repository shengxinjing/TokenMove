import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";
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
    MAX_INDEX_HTML_BYTES,
    MAX_ZIP_BYTES,
    exportBilibiliToy,
  } = (await import(exporterUrl)) as {
    BILIBILI_ALLOWED_EXTENSIONS: Set<string>;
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
  };

  const summary = await exportBilibiliToy({
    repoRoot: REPO_ROOT,
    outDir,
    zipPath,
  });

  assert.equal(summary.outDir, outDir);
  assert.equal(summary.zipPath, zipPath);
  assert.ok(summary.fileCount >= 110);
  assert.ok(summary.indexHtmlBytes > 1_000 && summary.indexHtmlBytes <= MAX_INDEX_HTML_BYTES);
  assert.ok(summary.zipBytes > 1_000_000 && summary.zipBytes <= MAX_ZIP_BYTES);
  assert.match(summary.stylesFilename, /^styles\.v1-[0-9a-f]{8}\.css$/);
  assert.match(summary.appDirName, /^app-[0-9a-f]{8}$/);
  assert.match(summary.mainFilename, /^main\.v1-[0-9a-f]{8}\.js$/);
  assert.ok(summary.hashedAssets.includes(summary.stylesFilename));
  assert.ok(summary.hashedAssets.includes(`${summary.appDirName}/${summary.mainFilename}`));

  // Inspect transformed root index.html
  const html = await fs.readFile(path.join(outDir, "index.html"), "utf8");
  assert.match(html, /<meta name="tokenmove-runtime" content="bilibili-toy" \/>/);
  assert.match(html, new RegExp(`href="\\.\\/${summary.stylesFilename.replace(".", "\\.")}"`));
  assert.match(
    html,
    new RegExp(
      `src="\\.\\/${summary.appDirName}\\/${summary.mainFilename.replace(".", "\\.")}"`,
    ),
  );
  assert.doesNotMatch(html, /manifest\.webmanifest/);
  assert.doesNotMatch(html, /static-home-link/);
  assert.doesNotMatch(html, /href="\.\.\//);
  assert.doesNotMatch(html, /author-douyin-qr/);
  assert.doesNotMatch(html, /author-qr-lightbox/);
  assert.doesNotMatch(html, /xiaohongshu\.com|github\.com|x\.com|youtube\.com/);
  assert.doesNotMatch(html, /点击访问/);
  assert.match(html, /https:\/\/space\.bilibili\.com\/26995758/);
  assert.match(html, /author-link-card author-link-bili author-link-span-full/);
  assert.match(html, /href="\.\/logo\.svg"/);
  assert.match(html, /href="\.\/favicon\.png"/);
  assert.match(html, /id="mobile-game-switch-btn"/);
  assert.match(html, /id="exercise-modal"/);

  // Whitelisted renames exist; non-whitelisted files do not exist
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

  // All 4 locales' voice MP3s are present
  for (const locale of VOICE_CLIP_LOCALES) {
    for (const clip of VOICE_CLIP_DEFINITIONS) {
      const relPath = getVoiceClipRelativePath(clip.id, locale);
      const st = await fs.stat(path.join(outDir, "audio", relPath));
      assert.ok(st.size > 1024, `Expected audio/${relPath} > 1024 bytes`);
    }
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
});
