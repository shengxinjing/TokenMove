#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  VOICE_CLIP_DEFINITIONS,
  VOICE_CLIP_LOCALES,
  getLocalizedVoiceContext,
  getLocalizedVoiceScript,
  getVoiceClipRelativePath,
} from "../dist/src/studio/web/voice-clips.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_OUTPUT_DIR = path.join(PROJECT_ROOT, "src/studio/public/audio");
const ENDPOINT = "https://openspeech.bytedance.com/api/v3/tts/unidirectional";
const DEFAULT_RESOURCE_ID = "seed-tts-2.0";
const DEFAULT_SPEAKER = "zh_female_vv_uranus_bigtts";

const LOCALE_TTS_CONFIG = {
  zh: {
    explicitLanguage: "zh-cn",
    defaultSpeaker: "zh_female_vv_uranus_bigtts",
    speakerEnvKey: "DOUBAO_SPEAKER_ZH",
    speechRate: 6,
  },
  en: {
    explicitLanguage: "en",
    defaultSpeaker: "en_female_dacey_uranus_bigtts",
    speakerEnvKey: "DOUBAO_SPEAKER_EN",
    speechRate: 6,
  },
  ja: {
    explicitLanguage: "ja",
    defaultSpeaker: "ja_female_minimi_uranus_bigtts",
    speakerEnvKey: "DOUBAO_SPEAKER_JA",
    speechRate: 6,
  },
  ko: {
    explicitLanguage: "ko",
    defaultSpeaker: "ko_female_bv546_uranus_bigtts",
    speakerEnvKey: "DOUBAO_SPEAKER_KO",
    speechRate: 6,
  },
};

function parseDotEnv(content) {
  const vars = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

async function loadEnvConfig() {
  let dotEnvVars = {};
  try {
    const raw = await fs.readFile(path.join(PROJECT_ROOT, ".env"), "utf8");
    dotEnvVars = parseDotEnv(raw);
  } catch {
    // .env is optional when DOUBAO_API_KEY is already in process.env.
  }

  const read = (key, fallback = "") => {
    const fromProcess = process.env[key];
    if (typeof fromProcess === "string" && fromProcess.trim().length > 0) {
      return fromProcess.trim();
    }
    const fromFile = dotEnvVars[key];
    if (typeof fromFile === "string" && fromFile.trim().length > 0) {
      return fromFile.trim();
    }
    return fallback;
  };

  const baseSpeaker = read("DOUBAO_SPEAKER", DEFAULT_SPEAKER);
  const speakersByLocale = {};
  for (const locale of VOICE_CLIP_LOCALES) {
    const cfg = LOCALE_TTS_CONFIG[locale];
    const fallbackSpeaker =
      locale === "zh" ? baseSpeaker : cfg.defaultSpeaker;
    speakersByLocale[locale] = read(cfg.speakerEnvKey, fallbackSpeaker);
  }

  return {
    apiKey: read("DOUBAO_API_KEY"),
    resourceId: read("DOUBAO_RESOURCE_ID", DEFAULT_RESOURCE_ID),
    speakersByLocale,
  };
}

function getArgValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= argv.length) {
    return null;
  }
  return argv[idx + 1];
}

function parseTargetLocales(raw) {
  if (!raw || raw === "all") {
    return [...VOICE_CLIP_LOCALES];
  }
  const requested = raw
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
  const validSet = new Set(VOICE_CLIP_LOCALES);
  const unique = [];
  for (const locale of requested) {
    if (!validSet.has(locale)) {
      throw new Error(
        `Unknown locale "${locale}". Supported: ${VOICE_CLIP_LOCALES.join(", ")}, all`,
      );
    }
    if (!unique.includes(locale)) {
      unique.push(locale);
    }
  }
  if (unique.length === 0) {
    return [...VOICE_CLIP_LOCALES];
  }
  return unique;
}

function looksLikeMp3(buffer) {
  if (buffer.byteLength < 128) {
    return false;
  }
  // ID3v2 header ("ID3") or MPEG frame sync (11 set bits: 0xFF 0xE0..0xFF)
  const isId3 =
    buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33;
  const isMpegSync =
    buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
  return isId3 || isMpegSync;
}

async function synthesizeClip({
  apiKey,
  resourceId,
  speaker,
  locale,
  clipId,
  text,
  context,
  explicitLanguage,
  speechRate,
}) {
  const additions = {
    context_texts: [context],
  };
  if (explicitLanguage) {
    additions.explicit_language = explicitLanguage;
  }

  const requestBody = {
    req_params: {
      text,
      speaker,
      audio_params: {
        format: "mp3",
        sample_rate: 24000,
        bit_rate: 64000,
        speech_rate: speechRate,
      },
      additions: JSON.stringify(additions),
    },
  };

  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": apiKey,
        "X-Api-Resource-Id": resourceId,
        "X-Api-Request-Id": crypto.randomUUID(),
      },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      const bodyPreview = (await response.text()).slice(0, 300);
      const err = new Error(
        `Doubao TTS HTTP ${response.status} for ${locale}/${clipId} (${speaker}): ${bodyPreview}`,
      );
      if ((response.status === 429 || response.status >= 500) && attempt < 3) {
        lastError = err;
        await new Promise((r) => setTimeout(r, 600 * attempt));
        continue;
      }
      throw err;
    }

    const rawText = await response.text();
    const lines = rawText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    const chunks = [];
    for (const line of lines) {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        throw new Error(
          `Invalid JSON chunk for ${locale}/${clipId}: ${line.slice(0, 120)}`,
        );
      }
      const code = parsed.code;
      if (code !== 0 && code !== 20000000) {
        throw new Error(
          `Doubao TTS error for ${locale}/${clipId} (${speaker}): code=${String(code)} message=${String(parsed.message ?? "")}`,
        );
      }
      if (typeof parsed.data === "string" && parsed.data.length > 0) {
        chunks.push(Buffer.from(parsed.data, "base64"));
      }
    }

    const audio = Buffer.concat(chunks);
    if (!looksLikeMp3(audio)) {
      throw new Error(
        `Decoded audio for ${locale}/${clipId} (${speaker}) is empty or not a valid MP3 (${audio.byteLength} bytes)`,
      );
    }
    return audio;
  }

  throw lastError ?? new Error(`Failed to synthesize ${locale}/${clipId}`);
}

async function fileExistsNonEmpty(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 128;
  } catch {
    return false;
  }
}

async function writeAtomic(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp.${process.pid}.${crypto.randomUUID()}`;
  try {
    await fs.writeFile(tempPath, data);
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.unlink(tempPath).catch(() => {});
    throw error;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const force = argv.includes("--force");
  const onlyRaw = getArgValue(argv, "--only");
  const localeRaw = getArgValue(argv, "--locale");
  const speakerOverride = getArgValue(argv, "--speaker");
  const outDirOverride = getArgValue(argv, "--out-dir");
  const outputDir = outDirOverride
    ? path.resolve(outDirOverride)
    : DEFAULT_OUTPUT_DIR;

  const targetLocales = parseTargetLocales(localeRaw);
  const { apiKey, resourceId, speakersByLocale } = await loadEnvConfig();
  if (!apiKey) {
    process.stderr.write(
      "Error: Missing DOUBAO_API_KEY in environment or .env\n",
    );
    process.exit(1);
  }

  const onlyIds = onlyRaw
    ? new Set(
        onlyRaw
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0),
      )
    : null;

  const targets = onlyIds
    ? VOICE_CLIP_DEFINITIONS.filter((clip) => onlyIds.has(clip.id))
    : VOICE_CLIP_DEFINITIONS;

  if (targets.length === 0) {
    process.stderr.write(`Error: Unknown clip id "${String(onlyRaw)}"\n`);
    process.exit(1);
  }

  await fs.mkdir(outputDir, { recursive: true });

  let totalBytes = 0;
  let generatedCount = 0;
  let skippedCount = 0;

  for (const locale of targetLocales) {
    const cfg = LOCALE_TTS_CONFIG[locale];
    const speaker = speakerOverride || speakersByLocale[locale];

    for (const clip of targets) {
      const relPath = getVoiceClipRelativePath(clip.id, locale);
      const targetPath = path.join(outputDir, relPath);
      if (!force && !onlyIds && (await fileExistsNonEmpty(targetPath))) {
        const stat = await fs.stat(targetPath);
        totalBytes += stat.size;
        skippedCount += 1;
        process.stdout.write(`skip  ${relPath} (${stat.size} bytes)\n`);
        continue;
      }

      const text = getLocalizedVoiceScript(clip.id, locale);
      const context = getLocalizedVoiceContext(clip.id, locale);
      const audio = await synthesizeClip({
        apiKey,
        resourceId,
        speaker,
        locale,
        clipId: clip.id,
        text,
        context,
        explicitLanguage: cfg.explicitLanguage,
        speechRate: cfg.speechRate,
      });
      await writeAtomic(targetPath, audio);
      totalBytes += audio.byteLength;
      generatedCount += 1;
      process.stdout.write(
        `ok    ${relPath} (${audio.byteLength} bytes, speaker=${speaker})\n`,
      );
    }
  }

  process.stdout.write(
    `Done: locales=${targetLocales.join(",")}, generated=${generatedCount}, skipped=${skippedCount}, total=${(totalBytes / 1024).toFixed(1)} KB\n`,
  );
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
});
