import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const WASM_FILES = [
  "vision_wasm_internal.js",
  "vision_wasm_internal.wasm",
  "vision_wasm_nosimd_internal.js",
  "vision_wasm_nosimd_internal.wasm",
];

// Official Bilibili Toy server-side file-type whitelist. Any file outside this
// set is silently filtered out when publishing a Toy package.
export const BILIBILI_ALLOWED_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".css",
  ".js",
  ".json",
  ".wasm",
  ".data",
  ".md",
  ".csv",
  ".tsv",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".svg",
  ".webp",
  ".ico",
  ".woff2",
  ".woff",
  ".ttf",
  ".eot",
  ".mp3",
  ".wav",
  ".ogg",
  ".m4a",
  ".mp4",
  ".webm",
  ".nani",
  ".unityweb",
]);

export const MAX_INDEX_HTML_BYTES = 1024 * 1024;
export const MAX_ZIP_BYTES = 50 * 1024 * 1024;

const STORE_EXTENSIONS = new Set([
  ".mp3",
  ".gif",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".ogg",
  ".m4a",
  ".mp4",
  ".webm",
]);

const CONTENT_HASH_BASENAME_RE =
  /[-._][A-Za-z0-9_-]*[0-9_-][A-Za-z0-9_-]*\.(?:js|css)$/;

const BILIBILI_ONLY_AUTHOR_LINK = `        <div class="author-links-grid">
          <a
            href="https://space.bilibili.com/26995758"
            target="_blank"
            rel="noopener noreferrer"
            class="author-link-card author-link-bili author-link-span-full"
          >
            <span class="author-link-badge">B</span>
            <span class="author-link-name" data-i18n="author.biliName">B 站（哔哩哔哩）</span>
            <svg class="author-link-arrow" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M15 3h6v6" />
              <path d="M10 14 21 3" />
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            </svg>
          </a>
        </div>`;

function buildCrc32Table() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}

const CRC32_TABLE = buildCrc32Table();

function computeCrc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function shortSha256(data) {
  return createHash("sha256").update(data).digest("hex").slice(0, 8);
}

function stripSourceMapComment(source) {
  return source.replace(/\r?\n\/\/# sourceMappingURL=[^\r\n]*\s*$/, "\n");
}

function removeBalancedDivBlock(html, openTagRegex, label) {
  const match = openTagRegex.exec(html);
  if (!match) {
    throw new Error(`Unable to find ${label} block in index.html`);
  }
  const startIndex = match.index;
  const tagRegex = /<\/?div\b[^>]*>/gi;
  tagRegex.lastIndex = startIndex;

  let depth = 0;
  let endIndex = -1;
  while (true) {
    const tagMatch = tagRegex.exec(html);
    if (!tagMatch) {
      break;
    }
    if (tagMatch[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) {
        endIndex = tagRegex.lastIndex;
        break;
      }
    } else {
      depth += 1;
    }
  }

  if (endIndex === -1) {
    throw new Error(`Unbalanced <div> block while removing ${label} from index.html`);
  }

  let cutStart = startIndex;
  while (cutStart > 0 && (html[cutStart - 1] === " " || html[cutStart - 1] === "\t")) {
    cutStart -= 1;
  }
  let cutEnd = endIndex;
  if (html[cutEnd] === "\r" && html[cutEnd + 1] === "\n") {
    cutEnd += 2;
  } else if (html[cutEnd] === "\n") {
    cutEnd += 1;
  }
  if (cutStart > 0 && html[cutStart - 1] === "\n" && html[cutEnd] === "\n") {
    cutEnd += 1;
  }

  return html.slice(0, cutStart) + html.slice(cutEnd);
}

function replaceExactlyOnce(source, pattern, replacement, label) {
  const matches = source.match(pattern);
  if (!matches || matches.length !== 1) {
    throw new Error(
      `Expected exactly 1 match for ${label} in index.html, found ${matches ? matches.length : 0}`,
    );
  }
  return source.replace(pattern, replacement);
}

export function transformHtmlForBilibiliToy(rawHtml, options) {
  const { stylesFilename, appDirName, mainFilename } = options;
  let html = rawHtml;

  // 1. Inject bilibili-toy runtime marker right after charset meta.
  const runtimeMeta = '    <meta name="tokenmove-runtime" content="bilibili-toy" />';
  if (html.includes('name="tokenmove-runtime"')) {
    html = replaceExactlyOnce(
      html,
      /<meta\s+name="tokenmove-runtime"\s+content="[^"]*"\s*\/>/g,
      '<meta name="tokenmove-runtime" content="bilibili-toy" />',
      "tokenmove-runtime meta",
    );
  } else {
    html = replaceExactlyOnce(
      html,
      /<meta charset="utf-8" \/>/g,
      `<meta charset="utf-8" />\n${runtimeMeta}`,
      "charset meta",
    );
  }

  // 2. Remove .webmanifest link (not on Bilibili Toy file-type whitelist).
  html = replaceExactlyOnce(
    html,
    /[ \t]*<link rel="manifest" href="\.\/manifest\.webmanifest" \/>\r?\n/g,
    "",
    "manifest link",
  );

  // 3. Point CSS and JS entry tags to content-hashed filenames.
  html = replaceExactlyOnce(
    html,
    /<link rel="stylesheet" href="\.\/styles\.css" \/>/g,
    `<link rel="stylesheet" href="./${stylesFilename}" />`,
    "stylesheet link",
  );
  html = replaceExactlyOnce(
    html,
    /<script type="module" src="\.\/app\/main\.js"><\/script>/g,
    `<script type="module" src="./${appDirName}/${mainFilename}"></script>`,
    "entry module script",
  );

  // 4. Strip #static-home-link (href="../" escapes package root).
  html = replaceExactlyOnce(
    html,
    /[ \t]*<a id="static-home-link"[\s\S]*?<\/a>\r?\n/g,
    "",
    "static-home-link",
  );

  // 5. Downgrade author modal to Bilibili-only profile link (no off-platform
  // links or external QR diversion assets).
  html = replaceExactlyOnce(
    html,
    /[ \t]*<div class="author-links-grid">[\s\S]*?<\/div>/g,
    BILIBILI_ONLY_AUTHOR_LINK,
    "author-links-grid",
  );
  html = removeBalancedDivBlock(
    html,
    /<div\s+class="author-douyin-card">/i,
    "author-douyin-card",
  );
  html = removeBalancedDivBlock(
    html,
    /<div\s+id="author-qr-lightbox"[^>]*>/i,
    "author-qr-lightbox",
  );

  return html;
}

async function collectFilesRecursive(rootDir, currentDir = rootDir, result = []) {
  const entries = await readdir(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await collectFilesRecursive(rootDir, fullPath, result);
    } else if (entry.isFile()) {
      const relPosix = path
        .relative(rootDir, fullPath)
        .split(path.sep)
        .join("/");
      result.push({ relPosix, fullPath });
    }
  }
  return result;
}

async function copyMp3Tree(srcDir, destDir) {
  let count = 0;
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      count += await copyMp3Tree(srcPath, destPath);
    } else if (entry.isFile() && entry.name.endsWith(".mp3")) {
      await copyFile(srcPath, destPath);
      count += 1;
    }
  }
  return count;
}

async function readBuiltJsTree(srcDir) {
  const files = await collectFilesRecursive(srcDir);
  const jsEntries = [];
  for (const file of files) {
    if (!file.relPosix.endsWith(".js") || file.relPosix.endsWith(".map")) {
      continue;
    }
    const raw = await readFile(file.fullPath, "utf8");
    const cleaned = stripSourceMapComment(raw);
    jsEntries.push({
      relPosix: file.relPosix,
      content: cleaned,
    });
  }
  if (!jsEntries.some((entry) => entry.relPosix === "main.js")) {
    throw new Error(
      `Expected compiled dist/src/studio/web/main.js inside ${srcDir}. Run "npm run build" first.`,
    );
  }
  return jsEntries;
}

export async function createZipArchive(sourceDir, zipPath) {
  const files = await collectFilesRecursive(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // Deterministic DOS timestamp: 2026-01-01 00:00:00
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const file of files) {
    const rawData = await readFile(file.fullPath);
    const ext = path.extname(file.relPosix).toLowerCase();
    let method = 0;
    let payload = rawData;

    if (!STORE_EXTENSIONS.has(ext) && rawData.length > 0) {
      const deflated = deflateRawSync(rawData, { level: 9 });
      if (deflated.length < rawData.length) {
        method = 8;
        payload = deflated;
      }
    }

    const nameBuf = Buffer.from(file.relPosix, "utf8");
    const crc32 = computeCrc32(rawData);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc32, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc32, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const archive = Buffer.concat([...localParts, centralDirectory, eocd]);
  await mkdir(path.dirname(zipPath), { recursive: true });
  await writeFile(zipPath, archive);
  return archive.length;
}

function isExternalOrSpecialUrl(rawUrl) {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.length > 512) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  return (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("//") ||
    lower.startsWith("data:") ||
    lower.startsWith("blob:") ||
    lower.startsWith("javascript:") ||
    lower.startsWith("mailto:") ||
    lower.startsWith("tel:") ||
    lower.startsWith("about:") ||
    trimmed.includes("{{") ||
    trimmed.includes("${")
  );
}

function validateLocalReference(rawUrl, sourceRelPosix, fileSet, errors) {
  if (isExternalOrSpecialUrl(rawUrl)) {
    return;
  }
  const cleanUrl = rawUrl.trim().split(/[?#]/, 1)[0] ?? "";
  if (!cleanUrl) {
    return;
  }
  if (cleanUrl.startsWith("/")) {
    errors.push(`${sourceRelPosix}: root-relative URL "${rawUrl}" is forbidden`);
    return;
  }
  const baseDir = path.posix.dirname(sourceRelPosix);
  const resolved = path.posix.normalize(
    baseDir === "." ? cleanUrl : path.posix.join(baseDir, cleanUrl),
  );
  if (resolved === ".." || resolved.startsWith("../")) {
    errors.push(`${sourceRelPosix}: URL "${rawUrl}" escapes package root`);
    return;
  }
  if (!fileSet.has(resolved)) {
    errors.push(`${sourceRelPosix}: local asset "${rawUrl}" -> "${resolved}" does not exist`);
  }
}

export async function verifyBilibiliToyPackage(outDir, zipPath) {
  const files = await collectFilesRecursive(outDir);
  const fileSet = new Set(files.map((f) => f.relPosix));
  const errors = [];
  let uncompressedBytes = 0;
  let indexHtmlBytes = 0;
  const hashedAssets = [];
  let qualifyingNonMinAssets = 0;

  if (!fileSet.has("index.html")) {
    errors.push("Missing root index.html");
  }

  for (const file of files) {
    const info = await stat(file.fullPath);
    uncompressedBytes += info.size;
    if (file.relPosix === "index.html") {
      indexHtmlBytes = info.size;
      if (info.size > MAX_INDEX_HTML_BYTES) {
        errors.push(
          `index.html exceeds 1 MB limit (${info.size} > ${MAX_INDEX_HTML_BYTES})`,
        );
      }
    }

    const segments = file.relPosix.split("/");
    if (
      segments.some(
        (seg) =>
          seg.startsWith(".") ||
          seg === "__MACOSX" ||
          seg === "node_modules" ||
          seg === "toy.yaml",
      )
    ) {
      errors.push(`Disallowed path in package: ${file.relPosix}`);
    }

    const ext = path.extname(file.relPosix).toLowerCase();
    if (!BILIBILI_ALLOWED_EXTENSIONS.has(ext)) {
      errors.push(`Extension "${ext || "(none)"}" is not on Bilibili Toy whitelist: ${file.relPosix}`);
    }

    const base = path.posix.basename(file.relPosix);
    if (
      (ext === ".js" || ext === ".css") &&
      !base.endsWith(".min.js") &&
      !base.endsWith(".min.css")
    ) {
      qualifyingNonMinAssets += 1;
      if (CONTENT_HASH_BASENAME_RE.test(base)) {
        hashedAssets.push(file.relPosix);
      }
    }
  }

  if (qualifyingNonMinAssets >= 2 && hashedAssets.length === 0) {
    errors.push("No non-minified JS/CSS asset matches Bilibili Toy content-hash pattern");
  }

  // HTML compliance checks (mirroring bilibili/toy toy_doctor.py)
  if (fileSet.has("index.html")) {
    const html = await readFile(path.join(outDir, "index.html"), "utf8");
    const titleMatch = /<title[^>]*>(.*?)<\/title>/is.exec(html);
    if (!titleMatch || !titleMatch[1]?.trim()) {
      errors.push("index.html is missing a non-empty <title>");
    }
    if (!html.includes('<meta name="tokenmove-runtime" content="bilibili-toy" />')) {
      errors.push('index.html is missing <meta name="tokenmove-runtime" content="bilibili-toy" />');
    }
    for (const forbidden of ["location.hash", "history.pushState", "history.replaceState"]) {
      if (html.includes(forbidden)) {
        errors.push(`index.html contains forbidden router token: ${forbidden}`);
      }
    }
    if (/(?:window\.)?location(?:\.href)?\s*=\s*["']\//.test(html)) {
      errors.push("index.html contains root-relative location navigation");
    }

    const attrRe = /\b(?:src|href|poster|data)\s*=\s*(["'])([^"']+)\1/gi;
    for (const match of html.matchAll(attrRe)) {
      validateLocalReference(match[2] ?? "", "index.html", fileSet, errors);
    }
  }

  // CSS compliance checks
  for (const file of files) {
    if (!file.relPosix.endsWith(".css")) {
      continue;
    }
    const css = await readFile(file.fullPath, "utf8");
    const urlRe = /url\(\s*(["']?)([^'")]+)\1\s*\)/gi;
    for (const match of css.matchAll(urlRe)) {
      validateLocalReference(match[2] ?? "", file.relPosix, fileSet, errors);
    }
  }

  const zipStat = await stat(zipPath);
  if (zipStat.size <= 0) {
    errors.push(`Generated ZIP archive is empty: ${zipPath}`);
  }
  if (zipStat.size > MAX_ZIP_BYTES) {
    errors.push(
      `ZIP exceeds Bilibili Toy 50 MB limit (${zipStat.size} > ${MAX_ZIP_BYTES})`,
    );
  }

  if (errors.length > 0) {
    throw new Error(
      `Bilibili Toy package verification failed:\n- ${errors.join("\n- ")}`,
    );
  }

  return {
    fileCount: files.length,
    uncompressedBytes,
    zipBytes: zipStat.size,
    indexHtmlBytes,
    hashedAssets,
  };
}

export async function exportBilibiliToy(options = {}) {
  const defaultRepoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : defaultRepoRoot;
  const outDir = options.outDir
    ? path.resolve(options.outDir)
    : path.join(repoRoot, "dist", "bilibili-toy");
  const zipPath = options.zipPath
    ? path.resolve(options.zipPath)
    : path.join(repoRoot, "dist", "tokenmove-bilibili-toy.zip");

  const publicDir = path.join(repoRoot, "src", "studio", "public");
  const builtWebDir = path.join(repoRoot, "dist", "src", "studio", "web");
  const assetsDir = path.join(repoRoot, "assets");

  const require = createRequire(path.join(repoRoot, "package.json"));
  const mediapipeDir = path.dirname(require.resolve("@mediapipe/tasks-vision"));

  // Compute deterministic content hashes for CSS and compiled app JS tree.
  const cssContent = await readFile(path.join(publicDir, "styles.css"), "utf8");
  const cssHash = shortSha256(cssContent);
  const stylesFilename = `styles.v1-${cssHash}.css`;

  const jsEntries = await readBuiltJsTree(builtWebDir);
  const appHasher = createHash("sha256");
  for (const entry of jsEntries) {
    appHasher.update(entry.relPosix);
    appHasher.update("\0");
    appHasher.update(entry.content);
    appHasher.update("\0");
  }
  const appHash = appHasher.digest("hex").slice(0, 8);
  const appDirName = `app-${appHash}`;
  const mainFilename = `main.v1-${appHash}.js`;

  await rm(outDir, { recursive: true, force: true });
  await rm(zipPath, { force: true });
  await mkdir(path.join(outDir, appDirName), { recursive: true });
  await mkdir(path.join(outDir, "images"), { recursive: true });
  await mkdir(path.join(outDir, "audio"), { recursive: true });
  await mkdir(path.join(outDir, "models"), { recursive: true });
  await mkdir(path.join(outDir, "vendor", "mediapipe", "wasm"), {
    recursive: true,
  });

  // 1. Root index.html tailored for Bilibili Toy.
  const rawHtml = await readFile(path.join(publicDir, "index.html"), "utf8");
  const bilibiliHtml = transformHtmlForBilibiliToy(rawHtml, {
    stylesFilename,
    appDirName,
    mainFilename,
  });
  await writeFile(path.join(outDir, "index.html"), bilibiliHtml, "utf8");

  // 2. Content-hashed CSS and full-color Jige logo.svg + favicon.png.
  await writeFile(path.join(outDir, stylesFilename), cssContent, "utf8");
  await copyFile(
    path.join(assetsDir, "jige-icon.svg"),
    path.join(outDir, "logo.svg"),
  );
  await copyFile(
    path.join(assetsDir, "bilibili-toy-icon.png"),
    path.join(outDir, "favicon.png"),
  );

  // 3. Demo GIF and Pose model renamed .task -> .data for Bilibili whitelist.
  await copyFile(
    path.join(publicDir, "images", "iron-shoulder-demo.gif"),
    path.join(outDir, "images", "iron-shoulder-demo.gif"),
  );
  await copyFile(
    path.join(publicDir, "models", "pose_landmarker_lite.task"),
    path.join(outDir, "models", "pose_landmarker_lite.data"),
  );

  // 4. All localized voice MP3 clips (zh + en/ja/ko).
  await copyMp3Tree(
    path.join(publicDir, "audio"),
    path.join(outDir, "audio"),
  );

  // 5. Compiled web JS inside versioned app-<hash>/ with hashed entry main.v1-<hash>.js.
  for (const entry of jsEntries) {
    const targetRel =
      entry.relPosix === "main.js" ? mainFilename : entry.relPosix;
    const destPath = path.join(outDir, appDirName, targetRel);
    await mkdir(path.dirname(destPath), { recursive: true });
    await writeFile(destPath, entry.content, "utf8");
  }

  // 6. MediaPipe vision bundle renamed .mjs -> .js + 4 WASM files.
  const rawVisionBundle = await readFile(
    path.join(mediapipeDir, "vision_bundle.mjs"),
    "utf8",
  );
  await writeFile(
    path.join(outDir, "vendor", "mediapipe", "vision_bundle.js"),
    stripSourceMapComment(rawVisionBundle),
    "utf8",
  );
  for (const wasmFile of WASM_FILES) {
    await copyFile(
      path.join(mediapipeDir, "wasm", wasmFile),
      path.join(outDir, "vendor", "mediapipe", "wasm", wasmFile),
    );
  }

  // 7. Create clean root-level ZIP archive and run Bilibili Toy self-checks.
  await createZipArchive(outDir, zipPath);
  const verified = await verifyBilibiliToyPackage(outDir, zipPath);

  return {
    outDir,
    zipPath,
    stylesFilename,
    appDirName,
    mainFilename,
    ...verified,
  };
}

function parseCliArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out-dir" && argv[i + 1]) {
      options.outDir = argv[i + 1];
      i += 1;
    } else if (arg === "--zip" && argv[i + 1]) {
      options.zipPath = argv[i + 1];
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function formatMegabytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const cliOptions = parseCliArgs(process.argv.slice(2));
  if (cliOptions.help) {
    process.stdout.write(
      [
        "Usage: node scripts/export-bilibili-toy.mjs [--out-dir <dir>] [--zip <file>]",
        "",
        "Exports a self-contained Bilibili Toy package and clean upload ZIP",
        "(default: dist/bilibili-toy and dist/tokenmove-bilibili-toy.zip).",
      ].join("\n") + "\n",
    );
  } else {
    exportBilibiliToy(cliOptions)
      .then((summary) => {
        process.stdout.write(
          [
            `Exported Bilibili Toy package (${summary.fileCount} files):`,
            `  Directory: ${summary.outDir}`,
            `  ZIP:       ${summary.zipPath} (${formatMegabytes(summary.zipBytes)}, uncompressed ${formatMegabytes(summary.uncompressedBytes)})`,
            `  Entry:     index.html (${(summary.indexHtmlBytes / 1024).toFixed(1)} KB), ${summary.stylesFilename}, ${summary.appDirName}/${summary.mainFilename}`,
            "  Checks:    whitelist OK, root index.html OK, relative paths OK, content-hash OK",
          ].join("\n") + "\n",
        );
      })
      .catch((error) => {
        const msg =
          error instanceof Error ? error.stack || error.message : String(error);
        process.stderr.write(`Failed to export Bilibili Toy package: ${msg}\n`);
        process.exitCode = 1;
      });
  }
}
