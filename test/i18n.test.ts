import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { EXERCISE_CATALOG } from "../src/studio/web/exercises/catalog.js";
import { formatGuidance, formatPhase } from "../src/studio/web/hud.js";
import {
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  UI_COPY,
  detectSystemLocale,
  getLocale,
  normalizeLocale,
  onLocaleChange,
  resolveInitialLocale,
  setLocale,
  t,
  type Locale,
  type StorageLike,
} from "../src/studio/web/i18n.js";
import {
  EXERCISE_COPY,
  OVERLAY_COPY,
  getExerciseGroupCopy,
  getLocalizedExercise,
  getOverlayCopy,
} from "../src/studio/web/i18n-exercises.js";
import {
  HUD_DYNAMIC_COPY,
  HUD_GUIDANCE_TEXT,
  HUD_NECK_SECTOR_ACTION,
  HUD_NECK_STROKE_LABELS,
  HUD_PHASE_TEXT,
} from "../src/studio/web/i18n-hud.js";
import {
  LOCALIZED_VOICE_SCRIPTS,
  VOICE_ASSET_VERSION,
  VOICE_CLIP_DEFINITIONS,
  getLocalizedVoiceContext,
  getLocalizedVoiceScript,
  resolveVersionedVoiceClipUrl,
} from "../src/studio/web/voice-clips.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem(key: string): string | null {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
  };
}

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{[A-Za-z0-9_]+\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

test("normalizeLocale maps regional variants and rejects unsupported codes", () => {
  assert.equal(normalizeLocale("zh"), "zh");
  assert.equal(normalizeLocale("zh-CN"), "zh");
  assert.equal(normalizeLocale("zh_TW"), "zh");
  assert.equal(normalizeLocale("zh-Hans-SG"), "zh");
  assert.equal(normalizeLocale("en"), "en");
  assert.equal(normalizeLocale("en-US"), "en");
  assert.equal(normalizeLocale("en_GB"), "en");
  assert.equal(normalizeLocale("ja"), "ja");
  assert.equal(normalizeLocale("ja-JP"), "ja");
  assert.equal(normalizeLocale("ko"), "ko");
  assert.equal(normalizeLocale("ko-KR"), "ko");
  assert.equal(normalizeLocale("fr-FR"), null);
  assert.equal(normalizeLocale(""), null);
  assert.equal(normalizeLocale(null), null);
  assert.equal(normalizeLocale(undefined), null);
});

test("detectSystemLocale detects zh/en/ja/ko from navigator and defaults non-CJK to en", () => {
  assert.equal(detectSystemLocale({ languages: ["zh-CN", "en-US"] }), "zh");
  assert.equal(detectSystemLocale({ languages: ["ja-JP", "en-US"] }), "ja");
  assert.equal(detectSystemLocale({ languages: ["ko-KR"] }), "ko");
  assert.equal(detectSystemLocale({ languages: ["en-AU"] }), "en");
  assert.equal(detectSystemLocale({ languages: ["fr-FR", "ja-JP"] }), "ja");
  assert.equal(detectSystemLocale({ languages: ["de-DE", "es-ES"] }), "en");
  assert.equal(detectSystemLocale({ language: "ko" }), "ko");
  assert.equal(detectSystemLocale({ languages: [], language: "" }), "zh");
  assert.equal(detectSystemLocale(null), "zh");
});

test("resolveInitialLocale obeys priority: query > localStorage > system language", () => {
  const storedKo = createMemoryStorage({ [LOCALE_STORAGE_KEY]: "ko" });

  assert.equal(
    resolveInitialLocale({
      search: "?lang=ja",
      storage: storedKo,
      navigator: { languages: ["en-US"] },
    }),
    "ja",
  );

  assert.equal(
    resolveInitialLocale({
      search: "?exercise=squat",
      storage: storedKo,
      navigator: { languages: ["en-US"] },
    }),
    "ko",
  );

  assert.equal(
    resolveInitialLocale({
      search: "",
      storage: createMemoryStorage(),
      navigator: { languages: ["ja-JP"] },
    }),
    "ja",
  );

  assert.equal(
    resolveInitialLocale({
      search: "?lang=invalid",
      storage: createMemoryStorage({ [LOCALE_STORAGE_KEY]: "invalid" }),
      navigator: { languages: ["fr-FR"] },
    }),
    "en",
  );
});

test("setLocale persists preference under shared key and notifies listeners", () => {
  const prev = getLocale();
  const storage = createMemoryStorage();
  const events: Locale[] = [];
  const off = onLocaleChange((locale) => events.push(locale));

  try {
    setLocale("ja", { storage });
    assert.equal(getLocale(), "ja");
    assert.equal(storage.data.get(LOCALE_STORAGE_KEY), "ja");
    assert.equal(t("topbar.offline"), UI_COPY.ja["topbar.offline"]);

    // Setting same locale again does not fire duplicate change notifications.
    setLocale("ja", { storage });
    assert.deepEqual(events, ["ja"]);

    setLocale("ko", { storage, persist: false });
    assert.equal(getLocale(), "ko");
    assert.equal(storage.data.get(LOCALE_STORAGE_KEY), "ja");
    assert.deepEqual(events, ["ja", "ko"]);
  } finally {
    off();
    setLocale(prev, { persist: false });
  }
});

test("all 4 locales have complete UI_COPY keys and matching template placeholders", () => {
  const zhKeys = Object.keys(UI_COPY.zh) as Array<keyof typeof UI_COPY.zh>;
  assert.ok(zhKeys.length > 80);

  for (const locale of SUPPORTED_LOCALES) {
    const table = UI_COPY[locale];
    const keys = Object.keys(table);
    assert.deepEqual(
      keys.slice().sort(),
      zhKeys.slice().sort(),
      `UI_COPY key mismatch for locale ${locale}`,
    );

    for (const key of zhKeys) {
      const value = table[key];
      assert.ok(
        typeof value === "string" && value.trim().length > 0,
        `Empty UI_COPY[${locale}][${key}]`,
      );
      assert.deepEqual(
        extractPlaceholders(value),
        extractPlaceholders(UI_COPY.zh[key]),
        `Placeholder mismatch for UI_COPY[${locale}][${key}]`,
      );
    }
  }
});

test("all 4 locales cover every exercise, HUD state, overlay label, and voice script", () => {
  const guidanceKeys = Object.keys(HUD_GUIDANCE_TEXT.zh);
  const phaseKeys = Object.keys(HUD_PHASE_TEXT.zh);
  const sectorKeys = Object.keys(HUD_NECK_SECTOR_ACTION.zh);
  const strokeKeys = Object.keys(HUD_NECK_STROKE_LABELS.zh);

  for (const locale of SUPPORTED_LOCALES) {
    for (const def of EXERCISE_CATALOG) {
      const copy = EXERCISE_COPY[locale][def.id];
      assert.ok(copy, `Missing EXERCISE_COPY[${locale}][${def.id}]`);
      assert.ok(copy.name.trim().length > 0);
      assert.ok(copy.badge.trim().length > 0);
      assert.ok(copy.unitLabel.trim().length > 0);
      assert.ok(copy.estimatedDurationLabel.trim().length > 0);
      assert.ok(copy.framingHint.trim().length > 0);
      assert.ok(copy.steps.length >= 2);
      assert.equal(getLocalizedExercise(def.id, locale).name, copy.name);
    }

    assert.ok(getExerciseGroupCopy("desk", 6, locale).title.length > 0);
    assert.ok(getExerciseGroupCopy("active", 2, locale).countLabel.includes("2"));
    assert.ok(getExerciseGroupCopy("fun", 4, locale).title.length > 0);
    assert.ok(getExerciseGroupCopy("fun", 4, locale).countLabel.includes("4"));

    assert.deepEqual(Object.keys(HUD_GUIDANCE_TEXT[locale]).sort(), guidanceKeys.slice().sort());
    assert.deepEqual(Object.keys(HUD_PHASE_TEXT[locale]).sort(), phaseKeys.slice().sort());
    assert.deepEqual(
      Object.keys(HUD_NECK_SECTOR_ACTION[locale]).sort(),
      sectorKeys.slice().sort(),
    );
    assert.deepEqual(
      Object.keys(HUD_NECK_STROKE_LABELS[locale]).sort(),
      strokeKeys.slice().sort(),
    );
    assert.ok(HUD_DYNAMIC_COPY[locale].defaultGuidance.length > 0);
    assert.equal(formatGuidance(null, locale), HUD_DYNAMIC_COPY[locale].defaultGuidance);
    assert.equal(formatPhase("ready", locale), HUD_PHASE_TEXT[locale].ready);

    const overlay = getOverlayCopy(locale);
    assert.equal(overlay, OVERLAY_COPY[locale]);
    assert.ok(overlay.neckCalibratePill.length > 0);
    assert.ok(overlay.punchRaiseFists.length > 0);

    for (const clip of VOICE_CLIP_DEFINITIONS) {
      const script = getLocalizedVoiceScript(clip.id, locale);
      assert.ok(
        script.trim().length > 0,
        `Missing LOCALIZED_VOICE_SCRIPTS[${locale}][${clip.id}]`,
      );
      assert.equal(LOCALIZED_VOICE_SCRIPTS[locale][clip.id], script);
      const context = getLocalizedVoiceContext(clip.id, locale);
      assert.ok(
        context.trim().length > 0,
        `Missing localized voice context for ${locale}/${clip.id}`,
      );
    }
  }
});

test("resolveVersionedVoiceClipUrl appends cache-busting asset version across locales", () => {
  const versionedRelative = resolveVersionedVoiceClipUrl("start-squat");
  assert.equal(versionedRelative, `/audio/start-squat.mp3?v=${VOICE_ASSET_VERSION}`);

  const versionedStatic = resolveVersionedVoiceClipUrl(
    "start-punch-bag",
    "https://tokenmove.deepdrink.ai/studio/app/audio.js",
  );
  assert.equal(
    versionedStatic,
    `https://tokenmove.deepdrink.ai/studio/audio/start-punch-bag.mp3?v=${VOICE_ASSET_VERSION}`,
  );

  assert.equal(
    resolveVersionedVoiceClipUrl("start-squat", undefined, "en"),
    `/audio/en/start-squat.mp3?v=${VOICE_ASSET_VERSION}`,
  );
  assert.equal(
    resolveVersionedVoiceClipUrl(
      "rep-cheer-1",
      "https://tokenmove.deepdrink.ai/studio/app/audio.js",
      "ja",
    ),
    `https://tokenmove.deepdrink.ai/studio/audio/ja/rep-cheer-1.mp3?v=${VOICE_ASSET_VERSION}`,
  );
  assert.equal(
    resolveVersionedVoiceClipUrl(
      "complete-1",
      "https://tokenmove.deepdrink.ai/studio/app/audio.js",
      "ko",
    ),
    `https://tokenmove.deepdrink.ai/studio/audio/ko/complete-1.mp3?v=${VOICE_ASSET_VERSION}`,
  );
});

test("studio index.html data-i18n attributes match UI_COPY and omit redundant author CTA", () => {
  const studioHtml = readFileSync(
    path.join(REPO_ROOT, "src", "studio", "public", "index.html"),
    "utf8",
  );
  const attrRegex = /data-i18n(?:-(?:title|aria-label|placeholder|html))?="([^"]+)"/g;
  const uiKeys = new Set(Object.keys(UI_COPY.zh));
  let count = 0;
  for (const match of studioHtml.matchAll(attrRegex)) {
    count += 1;
    const key = match[1];
    assert.ok(key && uiKeys.has(key), `Missing Studio UI_COPY key for attribute: ${key}`);
  }
  assert.ok(count > 20, "Expected Studio HTML to declare data-i18n attributes");
  assert.ok(!studioHtml.includes("author-link-cta"), "Studio page should not include redundant author CTA");
  assert.ok(!studioHtml.includes("点击访问"), "Studio page should not include redundant 点击访问 copy");
});

test("landing page src/landing/index.html ships 4 locales with shared localStorage key", () => {
  const landingPath = path.join(REPO_ROOT, "src", "landing", "index.html");
  const html = readFileSync(landingPath, "utf8");
  const exportedPath = path.join(REPO_ROOT, "docs", "index.html");
  if (existsSync(exportedPath)) {
    assert.equal(
      readFileSync(exportedPath, "utf8"),
      html,
      "Exported docs/index.html should stay in sync with src/landing/index.html",
    );
  }
  for (const locale of SUPPORTED_LOCALES) {
    assert.ok(
      html.includes(`data-lang="${locale}"`),
      `Landing page missing language button for ${locale}`,
    );
  }
  assert.ok(
    html.includes(`const LOCALE_STORAGE_KEY = "${LOCALE_STORAGE_KEY}"`),
    "Landing page must share LOCALE_STORAGE_KEY with Studio",
  );
  assert.ok(
    html.includes("navigator.languages"),
    "Landing page must detect default language from system/browser preferences",
  );
  assert.ok(!html.includes("sim.reps >= 8"), "Simulator should count to 20 reps");
  assert.ok(html.includes("sim.reps >= 20"), "Simulator should count to 20 reps");

  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  const scriptCode = scriptMatch?.[1];
  assert.ok(scriptCode, "Landing page inline script not found");
  // Verify valid JS syntax
  assert.doesNotThrow(() => new Function(scriptCode));

  // Extract COPY table and verify all 4 locales have exact key parity
  const copyStart = scriptCode.indexOf("const COPY = {");
  assert.ok(copyStart >= 0, "COPY dictionary not found in landing page");
  const afterCopy = scriptCode.indexOf("const LOCALE_STORAGE_KEY", copyStart);
  assert.ok(afterCopy > copyStart, "Could not locate end of COPY dictionary");
  const copyLiteral = scriptCode
    .slice(copyStart + "const COPY = ".length, afterCopy)
    .trim()
    .replace(/;$/, "");
  const copyTable = new Function(`return (${copyLiteral});`)() as Record<
    string,
    Record<string, string>
  >;
  const zhKeys = Object.keys(copyTable.zh ?? {}).sort();
  assert.ok(zhKeys.length > 50, "Expected substantial landing page copy keys");
  for (const locale of SUPPORTED_LOCALES) {
    const locTable = copyTable[locale];
    assert.ok(locTable, `Missing COPY.${locale}`);
    assert.deepEqual(
      Object.keys(locTable).sort(),
      zhKeys,
      `Landing page COPY key mismatch for ${locale}`,
    );
    for (const key of zhKeys) {
      const value = locTable[key];
      assert.ok(
        typeof value === "string" && value.trim().length > 0,
        `Empty COPY.${locale}.${key}`,
      );
    }
  }
  // Verify every data-i18n* attribute in docs/index.html maps to a key in COPY.zh
  const attrRegex = /data-i18n(?:-(?:title|aria-label|placeholder|html))?="([^"]+)"/g;
  const zhKeySet = new Set(zhKeys);
  for (const match of html.matchAll(attrRegex)) {
    const key = match[1];
    assert.ok(key && zhKeySet.has(key), `Missing landing COPY key for attribute: ${key}`);
  }

  // Verify redundant author CTA subtitles are not present
  assert.ok(!html.includes("author-link-cta"), "Landing page should not include redundant author CTA");
  assert.ok(!html.includes("点击访问"), "Landing page should not include redundant 点击访问 copy");
});
