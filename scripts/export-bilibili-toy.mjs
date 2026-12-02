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
export const BILIBILI_TOY_SDK_URL =
  "https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js";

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

// Dead exercises excluded from Bilibili Toy (never in EXERCISE_CATALOG).
export const BILIBILI_EXCLUDED_JS_FILES = new Set([
  "exercises/kamehameha.js",
  "exercises/ultraman-beam.js",
]);

export const BILIBILI_EXCLUDED_AUDIO_BASENAMES = new Set([
  "start-kamehameha.mp3",
  "start-ultraman-beam.mp3",
]);

const MODERATION_SCAN_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".css",
  ".js",
  ".json",
  ".svg",
  ".md",
]);

// Content-moderation rules enforced across all exported non-vendor text files.
export const BILIBILI_FORBIDDEN_CONTENT_RULES = [
  {
    label: "CN off-platform social keyword",
    pattern: /抖音|小红书|快手|微信|微博/,
  },
  {
    label: "off-platform social brand keyword",
    pattern: /\b(?:douyin|xiaohongshu|youtube|twitter|github|wechat|weibo|kuaishou)\b/i,
  },
  {
    label: "unused author-modal platform label",
    pattern: /B\s*站（哔哩哔哩）/,
  },
  {
    label: "author handle or nickname",
    pattern: /itdasheng|shengxinjing|花果山大圣|\bDasheng\b/i,
  },
  {
    label: "QR diversion keyword",
    pattern: /二维码|扫码/,
  },
  {
    label: "off-platform social URL",
    pattern: /xiaohongshu\.com|github\.com|youtube\.com|space\.bilibili\.com/i,
  },
  {
    label: "unused anime/tokusatsu CN copy",
    pattern:
      /龟派气功|龟~派~气~功|气功波|奥特曼|斯派修姆|光之巨人|彩色计时器|你相信光吗|中二蓄力|释放中二之魂/,
  },
  {
    label: "unused anime/tokusatsu JA copy",
    pattern: /かめはめ波|スペシウム|光の巨人|カラータイマー/,
  },
  {
    label: "unused anime/tokusatsu KO copy",
    pattern: /에네르기파|울트라맨|스페시움|빛의 거인|컬러 타이머/,
  },
  {
    label: "unused anime/tokusatsu EN display copy",
    pattern: /\b(?:Spacium|Color Timer|Hero of Light)\b/i,
  },
  {
    label: "celebrity/meme nickname",
    pattern: /鸡哥|\bJige\b/i,
  },
  {
    label: "sensitive punch-bag wording",
    pattern: /打拳/,
  },
  {
    label: "sensitive unused phase wording",
    pattern: /必杀/,
  },
  {
    label: "non-zh Japanese kana copy",
    pattern: /[぀-ヿ]/,
  },
  {
    label: "non-zh Korean Hangul copy",
    pattern: /[가-힯]/,
  },
];

const STRICT_COPY_MODULE_BASENAMES = new Set([
  "author-modal.js",
  "i18n.js",
  "i18n-exercises.js",
  "i18n-hud.js",
  "voice-clips.js",
]);

const STRICT_COPY_MODULE_RULES = [
  {
    label: "unused IP identifier in copy/voice module",
    pattern: /kamehameha|ultraman/i,
  },
  {
    label: "unused author/off-platform key in copy/voice module",
    pattern: /douyin|xiaohongshu|author\./i,
  },
  {
    label: "unused overlay meter key in copy/voice module",
    pattern: /\b(?:fireReady|chargePct|crossPct)\b/,
  },
];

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
      `Expected exactly 1 match for ${label}, found ${matches ? matches.length : 0}`,
    );
  }
  return source.replace(pattern, replacement);
}

function replaceExactCount(source, pattern, replacement, expectedCount, label) {
  const matches = source.match(pattern);
  const actualCount = matches ? matches.length : 0;
  if (actualCount !== expectedCount) {
    throw new Error(
      `Expected ${expectedCount} matches for ${label}, found ${actualCount}`,
    );
  }
  return source.replace(pattern, replacement);
}

function removeMatchingLines(source, linePattern, minCount, label) {
  const matches = source.match(linePattern);
  const actualCount = matches ? matches.length : 0;
  if (actualCount < minCount) {
    throw new Error(
      `Expected at least ${minCount} matching lines for ${label}, found ${actualCount}`,
    );
  }
  return source.replace(linePattern, "");
}

function findMatchingBraceEnd(source, openBraceIndex) {
  let depth = 0;
  let quote = null;
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (quote !== null) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function removeJsObjectBlocks(source, startPattern, expectedCount, label) {
  let result = source;
  let removed = 0;
  while (true) {
    startPattern.lastIndex = 0;
    const match = startPattern.exec(result);
    if (!match) {
      break;
    }
    const openBraceIndex = result.indexOf("{", match.index);
    if (openBraceIndex < 0) {
      throw new Error(`Missing opening brace while removing ${label}`);
    }
    const closeBraceIndex = findMatchingBraceEnd(result, openBraceIndex);
    if (closeBraceIndex < 0) {
      throw new Error(`Unbalanced brace while removing ${label}`);
    }
    let cutEnd = closeBraceIndex + 1;
    if (result[cutEnd] === ",") {
      cutEnd += 1;
    }
    if (result[cutEnd] === "\r" && result[cutEnd + 1] === "\n") {
      cutEnd += 2;
    } else if (result[cutEnd] === "\n") {
      cutEnd += 1;
    }
    result = result.slice(0, match.index) + result.slice(cutEnd);
    removed += 1;
  }
  if (removed !== expectedCount) {
    throw new Error(
      `Expected ${expectedCount} object blocks for ${label}, removed ${removed}`,
    );
  }
  return result;
}

export function transformCssForBilibiliToy(rawCss) {
  // Remove unused Author social links, Douyin QR, and QR lightbox rules while
  // preserving .author-icon-close (shared by #exercise-modal-close).
  return replaceExactlyOnce(
    rawCss,
    /\.author-links-grid\s*\{[\s\S]*?@media\s*\(max-width:\s*520px\)\s*\{\s*\.author-links-grid\s*\{[\s\S]*?\}\s*\.author-link-span-full\s*\{[\s\S]*?\}\s*\}\r?\n?/,
    "",
    "unused author social/QR CSS block",
  );
}

export function transformLogoSvgForBilibiliToy(rawSvg) {
  return replaceExactlyOnce(
    rawSvg,
    /aria-label="TokenMove Jige Icon"/g,
    'aria-label="TokenMove Icon"',
    "logo.svg aria-label",
  );
}

export function sanitizeJsForBilibiliToy(relPosix, source) {
  switch (relPosix) {
    case "author-modal.js":
      // Author modal DOM is stripped for Bilibili Toy; export a clean no-op
      // stub so off-platform handles and copy-ID references are never bundled.
      return "export function initAuthorModal() {}\n";

    case "i18n.js": {
      let out = source;
      out = replaceExactlyOnce(
        out,
        /export const SUPPORTED_LOCALES = \["zh", "en", "ja", "ko"\];/g,
        'export const SUPPORTED_LOCALES = ["zh"];',
        "i18n.js SUPPORTED_LOCALES",
      );
      out = replaceExactCount(
        out,
        /^[ \t]*(?:en|ja|ko):\s*"[^"]*",\r?\n/gm,
        "",
        9,
        "i18n.js non-zh locale metadata entries",
      );
      out = replaceExactCount(
        out,
        /^[ \t]*if \(normalized === "(?:en|ja|ko)" \|\| normalized\.startsWith\("(?:en|ja|ko)-"\)\) \{\r?\n[ \t]*return "(?:en|ja|ko)";\r?\n[ \t]*\}\r?\n/gm,
        "",
        3,
        "i18n.js non-zh normalizeLocale branches",
      );
      out = replaceExactlyOnce(
        out,
        /^[ \t]*\/\/ Non-CJK unsupported system languages default to English\.\r?\n[ \t]*return "en";/gm,
        '    return "zh";',
        "i18n.js detectSystemLocale fallback",
      );
      out = removeJsObjectBlocks(
        out,
        /^[ \t]*(?:en|ja|ko):\s*\{/m,
        3,
        "i18n.js non-zh UI_COPY blocks",
      );
      out = removeMatchingLines(
        out,
        /^[ \t]*"(?:topbar\.author(?:Title)?|topbar\.langLabel|author\.[^"]+)":[^\r\n]*\r?\n/gm,
        16,
        "i18n.js unused author and language copy",
      );
      out = replaceExactlyOnce(
        out,
        /"stage\.demoIronShoulderAlt":\s*"鸡哥铁山靠动作示范动画"/g,
        '"stage.demoIronShoulderAlt": "铁山靠动作示范动画"',
        "i18n.js demoIronShoulderAlt",
      );
      out = replaceExactlyOnce(
        out,
        /"stage\.preloadDescLocal":\s*"[^"]*"/g,
        '"stage.preloadDescLocal": "首次进入先加载本地姿态模型与语音资源，完成后点击即可直接开玩。"',
        "i18n.js stage.preloadDescLocal",
      );
      out = replaceExactlyOnce(
        out,
        /"stage\.loadingDescLocal":\s*"[^"]*"/g,
        '"stage.loadingDescLocal": "全部模型与 WASM 均从本地加载，不会上传任何画面。"',
        "i18n.js stage.loadingDescLocal",
      );
      out = replaceExactlyOnce(
        out,
        /"camera\.insecure":\s*"[^"]*"/g,
        '"camera.insecure": "当前浏览器无法启用摄像头：请在安全环境下重新打开并授权摄像头"',
        "i18n.js camera.insecure",
      );
      return out;
    }

    case "i18n-exercises.js": {
      let out = source;
      out = removeJsObjectBlocks(
        out,
        /^[ \t]*(?:en|ja|ko):\s*\{/m,
        9,
        "i18n-exercises.js non-zh locale blocks",
      );
      out = removeJsObjectBlocks(
        out,
        /^[ \t]*(?:kamehameha|"ultraman-beam"):\s*\{/m,
        2,
        "i18n-exercises.js unused kamehameha/ultraman-beam copy blocks",
      );
      out = removeMatchingLines(
        out,
        /^[ \t]*(?:kamehameha|ultraman)[A-Za-z0-9_]*:[^\r\n]*\r?\n/gm,
        16,
        "i18n-exercises.js unused overlay copy lines",
      );
      out = replaceExactCount(
        out,
        /^[ \t]*(?:chargePct|fireReady|crossPct):[^\r\n]*\r?\n/gm,
        "",
        3,
        "i18n-exercises.js unused energy/beam meter lines",
      );
      return out;
    }

    case "i18n-hud.js": {
      let out = source;
      out = removeJsObjectBlocks(
        out,
        /^[ \t]*(?:en|ja|ko):\s*\{/m,
        15,
        "i18n-hud.js non-zh locale blocks",
      );
      out = removeMatchingLines(
        out,
        /^[ \t]*"(?:kamehameha|ultraman)-[^"]+":[^\r\n]*\r?\n/gm,
        8,
        "i18n-hud.js unused guidance lines",
      );
      out = removeMatchingLines(
        out,
        /^[ \t]*(?:charging|charged|crossing|firing|cooldown):[^\r\n]*\r?\n/gm,
        5,
        "i18n-hud.js unused phase lines",
      );
      out = removeMatchingLines(
        out,
        /^[ \t]*(?:kamehameha|ultraman)[A-Za-z0-9_]*:[^\r\n]*\r?\n/gm,
        9,
        "i18n-hud.js unused dynamic HUD copy lines",
      );
      return out;
    }

    case "voice-clips.js": {
      let out = source;
      out = removeJsObjectBlocks(
        out,
        /^[ \t]*(?:en|ja|ko):\s*\{/m,
        6,
        "voice-clips.js non-zh locale blocks",
      );
      out = replaceExactlyOnce(
        out,
        /LOCALIZED_VOICE_CONTEXTS\.en\b/g,
        "LOCALIZED_VOICE_CONTEXTS.zh",
        "voice-clips.js context fallback locale",
      );
      out = replaceExactlyOnce(
        out,
        /LOCALIZED_VOICE_SCRIPTS\.en\[clipId\]/g,
        "LOCALIZED_VOICE_SCRIPTS.zh[clipId]",
        "voice-clips.js script fallback locale",
      );
      out = replaceExactlyOnce(
        out,
        /return locale === "zh" \? `\$\{id\}\.mp3` : `\$\{locale\}\/\$\{id\}\.mp3`;/g,
        "return `${id}.mp3`;",
        "voice-clips.js getVoiceClipRelativePath zh-only",
      );
      out = removeJsObjectBlocks(
        out,
        /^[ \t]*\{\r?\n[ \t]*id:\s*"(?:start-kamehameha|start-ultraman-beam)",/m,
        2,
        "voice-clips.js unused clip definitions",
      );
      out = replaceExactCount(
        out,
        /^[ \t]*case\s+"(?:kamehameha|ultraman-beam)":\r?\n[ \t]*return\s+"start-(?:kamehameha|ultraman-beam)";\r?\n/gm,
        "",
        2,
        "voice-clips.js unused getStartClipId cases",
      );
      out = replaceExactlyOnce(
        out,
        /"开始虚拟沙袋打拳/g,
        '"开始虚拟沙袋出拳',
        "voice-clips.js start-punch-bag wording",
      );
      // Offline TTS generation prompts are unused at runtime in Bilibili Toy.
      out = replaceExactCount(
        out,
        /^(const (?:START|CHEER|COMPLETE)_CONTEXT = )".*";$/gm,
        '$1"";',
        3,
        "voice-clips.js offline zh TTS contexts",
      );
      return out;
    }

    case "main.js":
      return replaceExactlyOnce(
        source,
        /\/\^\(\?:约\|約\|약\|~\)\\s\*\//g,
        "/^(?:约|~)\\s*/",
        "main.js compactDuration zh-only prefix regex",
      );

    case "overlay.js":
      return removeMatchingLines(
        source,
        /^[ \t]*\/\/[^\r\n]*(?:Kamehameha|Color Timer|Spacium)[^\r\n]*\r?\n/gim,
        5,
        "overlay.js unused anime/tokusatsu comments",
      );

    default:
      return source;
  }
}

export function transformHtmlForBilibiliToy(rawHtml, options) {
  const { stylesFilename, appDirName, mainFilename } = options;
  let html = rawHtml;

  // 0. Mark root <html> with data-runtime="bilibili-toy" so safe-area / toolbar
  // clearance CSS applies from first paint with zero layout shift.
  html = replaceExactlyOnce(
    html,
    /<html\s+lang="zh-CN">/g,
    '<html lang="zh-CN" data-runtime="bilibili-toy">',
    "html root tag",
  );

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

  // 3. Point CSS and JS entry tags to content-hashed filenames, and load the
  // official Bilibili Toy JS SDK asynchronously for App safeArea/container sync.
  html = replaceExactlyOnce(
    html,
    /<link rel="stylesheet" href="\.\/styles\.css" \/>/g,
    `<link rel="stylesheet" href="./${stylesFilename}" />`,
    "stylesheet link",
  );
  html = replaceExactlyOnce(
    html,
    /<script type="module" src="\.\/app\/main\.js"><\/script>/g,
    `<script id="bilibili-toy-sdk" src="${BILIBILI_TOY_SDK_URL}" async></script>\n    <script type="module" src="./${appDirName}/${mainFilename}"></script>`,
    "entry module script",
  );

  // 4. Strip #static-home-link (href="../" escapes package root).
  html = replaceExactlyOnce(
    html,
    /[ \t]*<a id="static-home-link"[\s\S]*?<\/a>\r?\n/g,
    "",
    "static-home-link",
  );

  // 4b. Remove language selector: Bilibili Toy export ships in Simplified Chinese only.
  html = replaceExactlyOnce(
    html,
    /[ \t]*<select\s+id="lang-select"[\s\S]*?<\/select>\r?\n/g,
    "",
    "lang-select",
  );

  // 5. Remove the Author button and modal completely: Bilibili Toy's built-in
  // container header already displays the creator's avatar and Follow button.
  html = replaceExactlyOnce(
    html,
    /[ \t]*<button\s+id="author-modal-btn"[\s\S]*?<\/button>\r?\n/g,
    "",
    "author-modal-btn",
  );
  html = removeBalancedDivBlock(
    html,
    /<div\s+id="author-modal"[^>]*>/i,
    "author-modal",
  );
  html = removeBalancedDivBlock(
    html,
    /<div\s+id="author-qr-lightbox"[^>]*>/i,
    "author-qr-lightbox",
  );

  // 6. Sanitize demo GIF alt text for Bilibili content moderation.
  html = replaceExactlyOnce(
    html,
    /alt="鸡哥铁山靠动作示范动画"/g,
    'alt="铁山靠动作示范动画"',
    "index.html demoIronShoulderAlt",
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

async function copyZhMp3Clips(srcDir, destDir) {
  let count = 0;
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (
      entry.isFile() &&
      entry.name.endsWith(".mp3") &&
      !BILIBILI_EXCLUDED_AUDIO_BASENAMES.has(entry.name)
    ) {
      await copyFile(
        path.join(srcDir, entry.name),
        path.join(destDir, entry.name),
      );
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
    if (BILIBILI_EXCLUDED_JS_FILES.has(file.relPosix)) {
      continue;
    }
    const raw = await readFile(file.fullPath, "utf8");
    const cleaned = sanitizeJsForBilibiliToy(
      file.relPosix,
      stripSourceMapComment(raw),
    );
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
    if (!html.includes('data-runtime="bilibili-toy"')) {
      errors.push('index.html is missing data-runtime="bilibili-toy" on <html>');
    }
    for (const forbidden of ["location.hash", "history.pushState", "history.replaceState"]) {
      if (html.includes(forbidden)) {
        errors.push(`index.html contains forbidden router token: ${forbidden}`);
      }
    }
    if (html.includes('id="lang-select"')) {
      errors.push('index.html must not contain #lang-select in zh-only Bilibili Toy export');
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

  // Verify excluded dead exercises / audio files are absent, relative JS
  // imports resolve, and no moderation-sensitive keywords remain.
  const jsImportRe = /\b(?:import|export)\b[^"']*?\bfrom\s*(["'])(\.\.?\/[^"']+)\1/g;
  for (const file of files) {
    const base = path.posix.basename(file.relPosix);
    if (BILIBILI_EXCLUDED_AUDIO_BASENAMES.has(base)) {
      errors.push(`Excluded unused audio file still present: ${file.relPosix}`);
    }
    if (/^audio\/(?:en|ja|ko)\//.test(file.relPosix)) {
      errors.push(`Excluded non-zh audio file still present: ${file.relPosix}`);
    }
    for (const excludedJs of BILIBILI_EXCLUDED_JS_FILES) {
      if (file.relPosix.endsWith(`/${excludedJs}`)) {
        errors.push(`Excluded unused JS file still present: ${file.relPosix}`);
      }
    }

    if (file.relPosix.startsWith("vendor/")) {
      continue;
    }

    const ext = path.extname(file.relPosix).toLowerCase();
    if (!MODERATION_SCAN_EXTENSIONS.has(ext)) {
      continue;
    }

    const text = await readFile(file.fullPath, "utf8");

    if (ext === ".js") {
      for (const match of text.matchAll(jsImportRe)) {
        validateLocalReference(match[2] ?? "", file.relPosix, fileSet, errors);
      }
    }

    for (const rule of BILIBILI_FORBIDDEN_CONTENT_RULES) {
      const hit = rule.pattern.exec(text);
      if (hit) {
        errors.push(
          `${file.relPosix}: contains forbidden ${rule.label} (${JSON.stringify(hit[0])})`,
        );
      }
    }

    if (STRICT_COPY_MODULE_BASENAMES.has(base)) {
      for (const rule of STRICT_COPY_MODULE_RULES) {
        const hit = rule.pattern.exec(text);
        if (hit) {
          errors.push(
            `${file.relPosix}: contains forbidden ${rule.label} (${JSON.stringify(hit[0])})`,
          );
        }
      }
      if (base === "i18n.js" && /https?:\/\//i.test(text)) {
        errors.push(`${file.relPosix}: contains raw URL scheme in i18n copy`);
      }
      if (base === "i18n.js" && /127\.0\.0\.1/.test(text)) {
        errors.push(`${file.relPosix}: contains local loopback address in i18n copy`);
      }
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

  // Compute deterministic content hashes for sanitized CSS and compiled app JS tree.
  const rawCssContent = await readFile(path.join(publicDir, "styles.css"), "utf8");
  const cssContent = transformCssForBilibiliToy(rawCssContent);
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

  // 2. Content-hashed CSS and sanitized logo.svg + favicon.png.
  await writeFile(path.join(outDir, stylesFilename), cssContent, "utf8");
  const rawLogoSvg = await readFile(path.join(assetsDir, "jige-icon.svg"), "utf8");
  await writeFile(
    path.join(outDir, "logo.svg"),
    transformLogoSvgForBilibiliToy(rawLogoSvg),
    "utf8",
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

  // 4. Simplified Chinese voice MP3 clips only (exclude en/ja/ko subdirs).
  await copyZhMp3Clips(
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
            "  Checks:    whitelist OK, root index.html OK, relative paths OK, content-hash OK, content-clean OK",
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
