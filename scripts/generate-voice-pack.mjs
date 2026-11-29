#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VOICE_CLIP_DEFINITIONS } from "../dist/src/studio/web/voice-clips.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, "..");
const OUTPUT_DIR = path.join(PROJECT_ROOT, "src/studio/public/audio");
const ENDPOINT = "https://openspeech.bytedance.com/api/v3/tts/unidirectional";
const DEFAULT_RESOURCE_ID = "seed-tts-2.0";
const DEFAULT_SPEAKER = "zh_female_vv_uranus_bigtts";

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

  return {
    apiKey: read("DOUBAO_API_KEY"),
    resourceId: read("DOUBAO_RESOURCE_ID", DEFAULT_RESOURCE_ID),
    speaker: read("DOUBAO_SPEAKER", DEFAULT_SPEAKER),
  };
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

async function synthesizeClip({ apiKey, resourceId, speaker, clip }) {
  const requestBody = {
    req_params: {
      text: clip.text,
      speaker,
      audio_params: {
        format: "mp3",
        sample_rate: 24000,
        bit_rate: 64000,
        speech_rate: 6,
      },
      additions: JSON.stringify({
        context_texts: [clip.context],
        explicit_language: "zh-cn",
      }),
    },
  };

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
    throw new Error(
      `Doubao TTS HTTP ${response.status} for ${clip.id}: ${bodyPreview}`,
    );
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
      throw new Error(`Invalid JSON chunk for ${clip.id}: ${line.slice(0, 120)}`);
    }
    const code = parsed.code;
    if (code !== 0 && code !== 20000000) {
      throw new Error(
        `Doubao TTS error for ${clip.id}: code=${String(code)} message=${String(parsed.message ?? "")}`,
      );
    }
    if (typeof parsed.data === "string" && parsed.data.length > 0) {
      chunks.push(Buffer.from(parsed.data, "base64"));
    }
  }

  const audio = Buffer.concat(chunks);
  if (!looksLikeMp3(audio)) {
    throw new Error(
      `Decoded audio for ${clip.id} is empty or not a valid MP3 (${audio.byteLength} bytes)`,
    );
  }
  return audio;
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
  const onlyIndex = argv.indexOf("--only");
  const onlyId = onlyIndex >= 0 ? argv[onlyIndex + 1] : null;

  const { apiKey, resourceId, speaker } = await loadEnvConfig();
  if (!apiKey) {
    process.stderr.write(
      "Error: Missing DOUBAO_API_KEY in environment or .env\n",
    );
    process.exit(1);
  }

  const targets = onlyId
    ? VOICE_CLIP_DEFINITIONS.filter((clip) => clip.id === onlyId)
    : VOICE_CLIP_DEFINITIONS;

  if (targets.length === 0) {
    process.stderr.write(`Error: Unknown clip id "${String(onlyId)}"\n`);
    process.exit(1);
  }

  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  let totalBytes = 0;
  let generatedCount = 0;
  let skippedCount = 0;

  for (const clip of targets) {
    const targetPath = path.join(OUTPUT_DIR, clip.filename);
    if (!force && !onlyId && (await fileExistsNonEmpty(targetPath))) {
      const stat = await fs.stat(targetPath);
      totalBytes += stat.size;
      skippedCount += 1;
      process.stdout.write(`skip  ${clip.filename} (${stat.size} bytes)\n`);
      continue;
    }

    const audio = await synthesizeClip({ apiKey, resourceId, speaker, clip });
    await writeAtomic(targetPath, audio);
    totalBytes += audio.byteLength;
    generatedCount += 1;
    process.stdout.write(`ok    ${clip.filename} (${audio.byteLength} bytes)\n`);
  }

  process.stdout.write(
    `Done: generated=${generatedCount}, skipped=${skippedCount}, speaker=${speaker}, total=${(totalBytes / 1024).toFixed(1)} KB\n`,
  );
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
});
