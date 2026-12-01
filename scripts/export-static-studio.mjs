import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WASM_FILES = [
  "vision_wasm_internal.js",
  "vision_wasm_internal.wasm",
  "vision_wasm_nosimd_internal.js",
  "vision_wasm_nosimd_internal.wasm",
];

const STUDIO_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

async function copyJsTree(srcDir, destDir) {
  let count = 0;
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      count += await copyJsTree(srcPath, destPath);
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".js") &&
      !entry.name.endsWith(".map")
    ) {
      await copyFile(srcPath, destPath);
      count += 1;
    }
  }
  return count;
}

async function copyMp3Tree(srcDir, destDir) {
  let count = 0;
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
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

function injectStaticRuntimeMeta(html) {
  const metaTag = '    <meta name="tokenmove-runtime" content="static" />';
  if (html.includes('name="tokenmove-runtime"')) {
    return html;
  }
  if (html.includes('<meta charset="utf-8" />')) {
    return html.replace(
      '<meta charset="utf-8" />',
      `<meta charset="utf-8" />\n${metaTag}`,
    );
  }
  if (html.includes("</head>")) {
    return html.replace("</head>", `${metaTag}\n  </head>`);
  }
  throw new Error("Unable to find <head> in src/studio/public/index.html");
}

function buildCloudflareHeaders() {
  const studioSecurityHeaders = [
    `  Content-Security-Policy: ${STUDIO_CSP}`,
    "  Permissions-Policy: camera=(self), microphone=()",
    "  X-Content-Type-Options: nosniff",
    "  Referrer-Policy: no-referrer",
    "  Cross-Origin-Resource-Policy: same-origin",
  ];
  return [
    "/studio",
    ...studioSecurityHeaders,
    "",
    "/studio/*",
    ...studioSecurityHeaders,
    "",
    "/studio/manifest.webmanifest",
    "  Content-Type: application/manifest+json; charset=utf-8",
    "  Cache-Control: public, max-age=3600",
    "",
    "/studio/vendor/mediapipe/wasm/*.wasm",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
    "/studio/models/*.task",
    "  Cache-Control: public, max-age=86400",
    "",
    "/studio/audio/*.mp3",
    "  Cache-Control: public, max-age=86400",
    "",
    "/studio/audio/*/*.mp3",
    "  Cache-Control: public, max-age=86400",
    "",
  ].join("\n");
}

export async function exportStaticStudio(options = {}) {
  const defaultRepoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : defaultRepoRoot;
  const outDir = options.outDir
    ? path.resolve(options.outDir)
    : path.join(repoRoot, "docs", "studio");
  const headersPath = options.headersPath
    ? path.resolve(options.headersPath)
    : path.join(repoRoot, "docs", "_headers");

  const publicDir = path.join(repoRoot, "src", "studio", "public");
  const builtWebDir = path.join(repoRoot, "dist", "src", "studio", "web");
  const assetsDir = path.join(repoRoot, "assets");

  const require = createRequire(path.join(repoRoot, "package.json"));
  const mediapipeDir = path.dirname(require.resolve("@mediapipe/tasks-vision"));

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await mkdir(path.join(outDir, "images"), { recursive: true });
  await mkdir(path.join(outDir, "audio"), { recursive: true });
  await mkdir(path.join(outDir, "models"), { recursive: true });
  await mkdir(path.join(outDir, "vendor", "mediapipe", "wasm"), {
    recursive: true,
  });

  let fileCount = 0;

  // 1. index.html with static runtime meta tag
  const rawHtml = await readFile(path.join(publicDir, "index.html"), "utf8");
  const staticHtml = injectStaticRuntimeMeta(rawHtml);
  await writeFile(path.join(outDir, "index.html"), staticHtml, "utf8");
  fileCount += 1;

  // 2. styles.css, manifest.webmanifest, logo.svg, favicon.png
  await copyFile(
    path.join(publicDir, "styles.css"),
    path.join(outDir, "styles.css"),
  );
  await copyFile(
    path.join(publicDir, "manifest.webmanifest"),
    path.join(outDir, "manifest.webmanifest"),
  );
  await copyFile(
    path.join(assetsDir, "jige-icon.svg"),
    path.join(outDir, "logo.svg"),
  );
  await copyFile(
    path.join(assetsDir, "bilibili-toy-icon.png"),
    path.join(outDir, "favicon.png"),
  );
  fileCount += 4;

  // 3. Static images & Pose model
  await copyFile(
    path.join(publicDir, "images", "author-douyin-qr.png"),
    path.join(outDir, "images", "author-douyin-qr.png"),
  );
  await copyFile(
    path.join(publicDir, "images", "iron-shoulder-demo.gif"),
    path.join(outDir, "images", "iron-shoulder-demo.gif"),
  );
  await copyFile(
    path.join(publicDir, "models", "pose_landmarker_lite.task"),
    path.join(outDir, "models", "pose_landmarker_lite.task"),
  );
  fileCount += 3;

  // 4. All voice MP3 clips (zh + localized subdirectories)
  fileCount += await copyMp3Tree(
    path.join(publicDir, "audio"),
    path.join(outDir, "audio"),
  );

  // 5. Compiled web JS (excluding .map)
  fileCount += await copyJsTree(builtWebDir, path.join(outDir, "app"));

  // 6. MediaPipe bundle + 4 WASM files
  await copyFile(
    path.join(mediapipeDir, "vision_bundle.mjs"),
    path.join(outDir, "vendor", "mediapipe", "vision_bundle.mjs"),
  );
  fileCount += 1;

  for (const wasmFile of WASM_FILES) {
    await copyFile(
      path.join(mediapipeDir, "wasm", wasmFile),
      path.join(outDir, "vendor", "mediapipe", "wasm", wasmFile),
    );
    fileCount += 1;
  }

  // 7. Cloudflare Pages _headers
  await mkdir(path.dirname(headersPath), { recursive: true });
  await writeFile(headersPath, buildCloudflareHeaders(), "utf8");

  return {
    outDir,
    headersPath,
    fileCount,
  };
}

export async function exportLandingPage(options = {}) {
  const defaultRepoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : defaultRepoRoot;
  const docsDir = options.docsDir
    ? path.resolve(options.docsDir)
    : path.join(repoRoot, "docs");
  const landingSource = path.join(repoRoot, "src", "landing", "index.html");
  const assetsDir = path.join(repoRoot, "assets");
  const qrSource = path.join(
    repoRoot,
    "src",
    "studio",
    "public",
    "images",
    "author-douyin-qr.png",
  );

  await mkdir(path.join(docsDir, "images"), { recursive: true });
  await copyFile(landingSource, path.join(docsDir, "index.html"));
  await copyFile(qrSource, path.join(docsDir, "images", "author-douyin-qr.png"));
  await copyFile(path.join(assetsDir, "jige-icon.svg"), path.join(docsDir, "logo.svg"));
  await copyFile(
    path.join(assetsDir, "bilibili-toy-icon.png"),
    path.join(docsDir, "favicon.png"),
  );

  return {
    docsDir,
    fileCount: 4,
  };
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  Promise.all([exportStaticStudio(), exportLandingPage()])
    .then(([summary, landing]) => {
      process.stdout.write(
        `Exported static Studio to ${summary.outDir} (${summary.fileCount} files), landing page to ${landing.docsDir} (${landing.fileCount} files), and wrote ${summary.headersPath}\n`,
      );
    })
    .catch((error) => {
      const msg = error instanceof Error ? error.stack || error.message : String(error);
      process.stderr.write(`Failed to export static Studio: ${msg}\n`);
      process.exitCode = 1;
    });
}
