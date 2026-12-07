import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { EXERCISE_CATALOG } from "../src/studio/web/exercises/catalog.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const SKILL_DIR = path.join(REPO_ROOT, "skills", "tokenmove");
const SKILL_SCRIPT_PATH = path.join(SKILL_DIR, "scripts", "tokenmove-break.mjs");

interface SkillExercise {
  id: string;
  category: "desk" | "active" | "fun";
  seated: boolean;
  nameZh: string;
  nameEn: string;
  durationLabelZh: string;
  durationLabelEn: string;
}

interface SkillPresenceResult {
  active: boolean;
  skip: boolean;
  reason: string | null;
  locked: boolean;
  idleMs: number | null;
}

interface SkillBreakResult {
  ok: boolean;
  skipped: boolean;
  reason?: string | null;
  remainingMs?: number;
  mode: string;
  pool: string;
  exercise?: SkillExercise;
  url?: string;
  presence?: SkillPresenceResult | null;
  delivery?: { delivered: boolean; channel: string };
  stateFile: string;
}

interface SkillModule {
  DEFAULT_BASE_URL: string;
  VALID_LANGS: readonly string[];
  EXERCISES: readonly SkillExercise[];
  getExercisePool: (poolName?: string) => SkillExercise[];
  pickNextExercise: (options?: {
    pool?: string;
    explicitExercise?: string | null;
    state?: Record<string, unknown>;
  }) => { exercise: SkillExercise; nextState: Record<string, unknown> };
  buildStudioUrl: (options: {
    exerciseId: string;
    baseUrl?: string;
    lang?: string | null;
  }) => string;
  parseMacOsConsoleLocked: (output: string) => boolean | null;
  parseMacOsHidIdleMs: (output: string) => number | null;
  checkUserPresence: (options?: {
    maxIdleMs?: number;
    platform?: NodeJS.Platform;
    execFileText?: (
      file: string,
      args: readonly string[],
      timeoutMs: number,
    ) => Promise<string>;
    timeoutMs?: number;
  }) => Promise<SkillPresenceResult>;
  buildBrowserOpenCommand: (
    rawUrl: string,
    options?: { platform?: NodeJS.Platform; background?: boolean },
  ) => { command: string; args: string[]; windowsHide?: boolean } | null;
  escapeAppleScriptString: (value: string) => string;
  buildMacOsNotificationScript: (options: {
    title: string;
    subtitle?: string;
    body: string;
  }) => string;
  sendDesktopNotification: (options: {
    exercise: SkillExercise;
    url: string;
    lang?: string | null;
    platform?: NodeJS.Platform;
    execFileFn?: (
      file: string,
      args: readonly string[],
      timeoutMs: number,
    ) => Promise<void>;
  }) => Promise<{ delivered: boolean; channel: string }>;
  readSkillState: (stateFile: string) => Promise<Record<string, unknown>>;
  writeSkillStateAtomic: (
    stateFile: string,
    state: Record<string, unknown>,
  ) => Promise<void>;
  parseCliArgs: (argv: string[]) => {
    mode: string;
    pool: string;
    exercise: string | null;
    lang: string | null;
    baseUrl: string;
    checkActive: boolean;
    maxIdleMinutes: number;
    minIntervalMinutes: number;
    stateFile: string | null;
    json: boolean;
    help: boolean;
  };
  runBreak: (
    options?: Record<string, unknown>,
    deps?: Record<string, unknown>,
  ) => Promise<SkillBreakResult>;
}

async function loadSkillModule(): Promise<SkillModule> {
  return (await import(pathToFileURL(SKILL_SCRIPT_PATH).href)) as SkillModule;
}

function runNodeScript(
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [SKILL_SCRIPT_PATH, ...args],
      { timeout: 10_000, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout, stderr });
          return;
        }
        const numericCode =
          typeof (error as { code?: unknown }).code === "number"
            ? ((error as { code: number }).code ?? 1)
            : 1;
        resolve({ code: numericCode, stdout, stderr });
      },
    );
  });
}

test("skills/tokenmove/SKILL.md satisfies frontmatter, exercise IDs, link, and style rules", async () => {
  const skillPath = path.join(SKILL_DIR, "SKILL.md");
  const text = await fs.readFile(skillPath, "utf8");

  assert.doesNotMatch(text, /\u2014/);
  assert.doesNotMatch(text, /\/Users\//);

  const fmMatch = text.match(/^---\s*\n([\s\S]*?)\n---/);
  assert.ok(fmMatch && fmMatch[1], "SKILL.md must start with YAML frontmatter");
  const frontmatter = fmMatch[1];

  const nameMatch = frontmatter.match(/^name:\s*(.+)$/m);
  assert.ok(nameMatch && nameMatch[1]);
  assert.equal(nameMatch[1].trim(), "tokenmove");

  const descMatch = frontmatter.match(/^description:\s*(.+)$/m);
  assert.ok(descMatch && descMatch[1]);
  const description = descMatch[1].trim();
  assert.ok(description.length >= 1 && description.length <= 300);
  assert.match(description.toLowerCase(), /use when/);

  for (const exercise of EXERCISE_CATALOG) {
    assert.ok(
      text.includes(exercise.id),
      `SKILL.md should list exercise ID ${exercise.id}`,
    );
  }

  const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRe.exec(text)) !== null) {
    const target = (linkMatch[1] ?? "").split("#", 1)[0]?.trim() ?? "";
    if (!target || target.startsWith("http://") || target.startsWith("https://")) {
      continue;
    }
    const resolved = path.resolve(SKILL_DIR, target);
    assert.ok(
      resolved.startsWith(SKILL_DIR + path.sep),
      `Relative link ${target} must stay within skills/tokenmove`,
    );
    await fs.access(resolved);
  }
});

test("skills/tokenmove/agents/openai.yaml satisfies Codex UI metadata rules", async () => {
  const yamlPath = path.join(SKILL_DIR, "agents", "openai.yaml");
  const text = await fs.readFile(yamlPath, "utf8");

  assert.doesNotMatch(text, /\u2014/);
  assert.doesNotMatch(text, /\/Users\//);

  const displayMatch = text.match(/^\s+display_name:\s*"([^"]+)"\s*$/m);
  assert.ok(displayMatch && displayMatch[1]);
  assert.match(displayMatch[1], /^tokenmove(?:\s*[（(][^）)]+[）)])?$/);

  const shortMatch = text.match(/^\s+short_description:\s*"([^"]+)"\s*$/m);
  assert.ok(shortMatch && shortMatch[1]);
  assert.ok(
    shortMatch[1].length >= 25 && shortMatch[1].length <= 64,
    `short_description length ${shortMatch[1].length} must be 25-64`,
  );

  const promptMatch = text.match(/^\s+default_prompt:\s*"([^"]+)"\s*$/m);
  assert.ok(promptMatch && promptMatch[1]);
  assert.ok(promptMatch[1].includes("$tokenmove"));
});

test("tokenmove-break.mjs exercises match EXERCISE_CATALOG and rotate cleanly across pools", async () => {
  const mod = await loadSkillModule();

  const catalogIds = new Set(EXERCISE_CATALOG.map((item) => item.id));
  const skillIds = new Set(mod.EXERCISES.map((item) => item.id));
  assert.equal(mod.EXERCISES.length, 10);
  assert.deepEqual(skillIds, catalogIds);

  assert.equal(mod.getExercisePool("all").length, 10);
  const seatedPool = mod.getExercisePool("seated");
  assert.equal(seatedPool.length, 9);
  assert.equal(
    seatedPool.some((item) => item.id === "squat"),
    false,
  );
  assert.equal(mod.getExercisePool("desk").length, 6);
  assert.equal(mod.getExercisePool("active").length, 2);
  assert.equal(mod.getExercisePool("fun").length, 2);
  assert.throws(() => mod.getExercisePool("unknown"), /Unknown exercise pool/);

  // Full 10-step cycle visits all 10 unique exercises and wraps without immediate repeat.
  let state: Record<string, unknown> = {};
  const seen: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const picked = mod.pickNextExercise({ pool: "all", state });
    seen.push(picked.exercise.id);
    state = picked.nextState;
  }
  assert.equal(new Set(seen).size, 10);

  const wrapped = mod.pickNextExercise({ pool: "all", state });
  assert.notEqual(wrapped.exercise.id, seen[seen.length - 1]);

  // If explicit selection happens to match pool[0] right before wrapping, skip pool[0].
  const nearFull = mod.pickNextExercise({
    pool: "desk",
    explicitExercise: "neck-write",
    state: {
      lastExerciseId: "neck-write",
      recentByPool: {
        desk: [
          "shoulder-shrug",
          "neck-tilt",
          "side-bend",
          "chest-open",
          "overhead-reach",
          "neck-write",
        ],
      },
    },
  });
  assert.equal(nearFull.exercise.id, "neck-write");
  const afterReset = mod.pickNextExercise({ pool: "desk", state: nearFull.nextState });
  assert.notEqual(afterReset.exercise.id, "neck-write");

  assert.throws(
    () => mod.pickNextExercise({ explicitExercise: "bad-id" }),
    /Unknown exercise/,
  );
});

test("buildStudioUrl, OS presence parsing, notification escaping, and browser commands behave safely", async () => {
  const mod = await loadSkillModule();

  assert.equal(
    mod.buildStudioUrl({ exerciseId: "punch-bag" }),
    "https://tokenmove.deepdrink.ai/studio/?exercise=punch-bag",
  );
  assert.equal(
    mod.buildStudioUrl({
      exerciseId: "air-shot",
      baseUrl: "http://127.0.0.1:4193/",
      lang: "en",
    }),
    "http://127.0.0.1:4193/?exercise=air-shot&lang=en",
  );
  assert.throws(
    () =>
      mod.buildStudioUrl({
        exerciseId: "neck-write",
        baseUrl: "javascript:alert(1)",
      }),
    /Unsupported baseUrl protocol/,
  );
  assert.throws(
    () =>
      mod.buildStudioUrl({
        exerciseId: "neck-write",
        baseUrl: "file:///etc/passwd",
      }),
    /Unsupported baseUrl protocol/,
  );
  assert.throws(
    () => mod.buildStudioUrl({ exerciseId: "neck-write", lang: "fr" }),
    /Invalid lang/,
  );

  // Presence parsers + checkUserPresence
  assert.equal(
    mod.parseMacOsConsoleLocked("<key>IOConsoleLocked</key><true/>"),
    true,
  );
  assert.equal(
    mod.parseMacOsConsoleLocked("<key>IOConsoleLocked</key><false/>"),
    false,
  );
  assert.equal(mod.parseMacOsHidIdleMs('"HIDIdleTime" = 300000000000'), 300_000);

  const lockedPresence = await mod.checkUserPresence({
    platform: "darwin",
    execFileText: async (file, args) => {
      assert.equal(file, "ioreg");
      if (args.includes("Root")) {
        return "<key>IOConsoleLocked</key><true/>";
      }
      return '"HIDIdleTime" = 1000000000';
    },
  });
  assert.deepEqual(lockedPresence, {
    active: false,
    skip: true,
    reason: "locked",
    locked: true,
    idleMs: 1_000,
  });

  const idlePresence = await mod.checkUserPresence({
    platform: "darwin",
    maxIdleMs: 300_000,
    execFileText: async (_file, args) =>
      args.includes("Root")
        ? "<key>IOConsoleLocked</key><false/>"
        : '"HIDIdleTime" = 300000000000',
  });
  assert.deepEqual(idlePresence, {
    active: false,
    skip: true,
    reason: "idle",
    locked: false,
    idleMs: 300_000,
  });

  const activePresence = await mod.checkUserPresence({
    platform: "darwin",
    maxIdleMs: 300_000,
    execFileText: async (_file, args) =>
      args.includes("Root")
        ? "<key>IOConsoleLocked</key><false/>"
        : '"HIDIdleTime" = 1500000000',
  });
  assert.deepEqual(activePresence, {
    active: true,
    skip: false,
    reason: null,
    locked: false,
    idleMs: 1_500,
  });

  const failedProbe = await mod.checkUserPresence({
    platform: "darwin",
    execFileText: async () => {
      throw new Error("ioreg unavailable");
    },
  });
  assert.equal(failedProbe.active, true);
  assert.equal(failedProbe.skip, false);
  assert.equal(failedProbe.reason, "probe-unavailable");

  const linuxPresence = await mod.checkUserPresence({ platform: "linux" });
  assert.equal(linuxPresence.active, true);
  assert.equal(linuxPresence.skip, false);
  assert.equal(linuxPresence.reason, "unsupported-platform");

  // Browser open command
  assert.deepEqual(
    mod.buildBrowserOpenCommand("https://tokenmove.deepdrink.ai/studio/?exercise=neck-write", {
      platform: "darwin",
      background: true,
    }),
    {
      command: "open",
      args: ["-g", "https://tokenmove.deepdrink.ai/studio/?exercise=neck-write"],
    },
  );
  assert.deepEqual(
    mod.buildBrowserOpenCommand("https://tokenmove.deepdrink.ai/studio/?exercise=neck-write", {
      platform: "darwin",
      background: false,
    }),
    {
      command: "open",
      args: ["https://tokenmove.deepdrink.ai/studio/?exercise=neck-write"],
    },
  );
  assert.equal(
    mod.buildBrowserOpenCommand("file:///tmp/evil.html", { platform: "darwin" }),
    null,
  );

  // AppleScript escaping + notification
  const escaped = mod.escapeAppleScriptString('hi "user" \\ \n\t\0');
  assert.equal(escaped, 'hi \\"user\\" \\\\ \\n\\t');
  const script = mod.buildMacOsNotificationScript({
    title: 'Title "1"',
    subtitle: "Sub\\2",
    body: "https://tokenmove.deepdrink.ai/studio/?exercise=punch-bag",
  });
  assert.match(script, /display notification "https:\/\/tokenmove\.deepdrink\.ai\/studio\/\?exercise=punch-bag"/);
  assert.match(script, /with title "Title \\"1\\"" subtitle "Sub\\\\2"/);
});

test("runBreak enforces cooldown, presence gating, atomic state writes, and delivery modes", async (t) => {
  const mod = await loadSkillModule();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokenmove-skill-test-"));
  t.after(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });
  const stateFile = path.join(tempDir, "skill-state.json");

  let spawnCalls: Array<{ command: string; args: string[] }> = [];
  let notifyCalls: Array<{ file: string; args: readonly string[] }> = [];

  // 1. Active notify mode succeeds and writes state atomically
  const first = await mod.runBreak(
    { mode: "notify", stateFile, lang: "en" },
    {
      now: () => 1_000_000,
      platform: "darwin",
      execFileText: async (_f: string, args: readonly string[]) =>
        args.includes("Root")
          ? "<key>IOConsoleLocked</key><false/>"
          : '"HIDIdleTime" = 500000000',
      execFileFn: async (file: string, args: readonly string[]) => {
        notifyCalls.push({ file, args });
      },
      spawnDetached: (command: string, args: string[]) => {
        spawnCalls.push({ command, args });
        return true;
      },
    },
  );
  assert.equal(first.skipped, false);
  assert.equal(first.exercise?.id, "neck-write");
  assert.equal(
    first.url,
    "https://tokenmove.deepdrink.ai/studio/?exercise=neck-write&lang=en",
  );
  assert.deepEqual(first.delivery, { delivered: true, channel: "osascript" });
  assert.equal(notifyCalls.length, 1);
  assert.equal(spawnCalls.length, 0);

  const savedAfterFirst = await mod.readSkillState(stateFile);
  assert.equal(savedAfterFirst.lastExerciseId, "neck-write");
  assert.equal(savedAfterFirst.lastTriggeredAtMs, 1_000_000);

  // 2. Cooldown skips without mutating state or sending notifications
  const cooldownSkip = await mod.runBreak(
    { mode: "notify", stateFile, minIntervalMinutes: 20 },
    {
      now: () => 1_000_000 + 5 * 60_000,
      platform: "darwin",
      execFileFn: async () => {
        throw new Error("should not notify during cooldown");
      },
    },
  );
  assert.equal(cooldownSkip.skipped, true);
  assert.equal(cooldownSkip.reason, "cooldown");
  assert.equal(cooldownSkip.remainingMs, 15 * 60_000);

  // 3. Locked screen skips without mutating state or spawning browser
  const lockedSkip = await mod.runBreak(
    { mode: "background", stateFile },
    {
      now: () => 5_000_000,
      platform: "darwin",
      execFileText: async () => "<key>IOConsoleLocked</key><true/>",
      spawnDetached: () => {
        throw new Error("should not open browser when locked");
      },
    },
  );
  assert.equal(lockedSkip.skipped, true);
  assert.equal(lockedSkip.reason, "locked");
  const savedAfterSkip = await mod.readSkillState(stateFile);
  assert.equal(savedAfterSkip.lastExerciseId, "neck-write");
  assert.equal(savedAfterSkip.lastTriggeredAtMs, 1_000_000);

  // 4. Background mode spawns `open -g` on darwin and advances rotation
  const bgRun = await mod.runBreak(
    { mode: "background", stateFile },
    {
      now: () => 5_000_000,
      platform: "darwin",
      env: {},
      execFileText: async (_f: string, args: readonly string[]) =>
        args.includes("Root")
          ? "<key>IOConsoleLocked</key><false/>"
          : '"HIDIdleTime" = 200000000',
      spawnDetached: (command: string, args: string[]) => {
        spawnCalls.push({ command, args });
        return true;
      },
    },
  );
  assert.equal(bgRun.skipped, false);
  assert.equal(bgRun.exercise?.id, "punch-bag");
  assert.deepEqual(spawnCalls, [
    {
      command: "open",
      args: ["-g", "https://tokenmove.deepdrink.ai/studio/?exercise=punch-bag"],
    },
  ]);

  // 5. TOKENMOVE_NO_OPEN=1 suppresses browser spawn in open mode cleanly
  const suppressedOpen = await mod.runBreak(
    { mode: "open", stateFile },
    {
      now: () => 6_000_000,
      platform: "darwin",
      env: { TOKENMOVE_NO_OPEN: "1" },
      spawnDetached: () => {
        throw new Error("should not spawn when TOKENMOVE_NO_OPEN=1");
      },
    },
  );
  assert.equal(suppressedOpen.skipped, false);
  assert.equal(suppressedOpen.exercise?.id, "shoulder-shrug");
  assert.deepEqual(suppressedOpen.delivery, {
    delivered: false,
    channel: "suppressed",
  });
});

test("tokenmove-break.mjs CLI subprocess rotates exercises in --mode url and rejects invalid exercise", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tokenmove-skill-cli-"));
  t.after(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });
  const stateFile = path.join(tempDir, "skill-state.json");

  const run1 = await runNodeScript([
    "--mode",
    "url",
    "--json",
    "--state-file",
    stateFile,
  ]);
  assert.equal(run1.code, 0, run1.stderr);
  const json1 = JSON.parse(run1.stdout) as SkillBreakResult;
  assert.equal(json1.ok, true);
  assert.equal(json1.skipped, false);
  assert.equal(json1.exercise?.id, "neck-write");

  const run2 = await runNodeScript([
    "--mode",
    "url",
    "--json",
    "--state-file",
    stateFile,
  ]);
  assert.equal(run2.code, 0, run2.stderr);
  const json2 = JSON.parse(run2.stdout) as SkillBreakResult;
  assert.equal(json2.ok, true);
  assert.equal(json2.skipped, false);
  assert.equal(json2.exercise?.id, "punch-bag");
  assert.notEqual(json2.exercise?.id, json1.exercise?.id);

  const badRun = await runNodeScript([
    "--exercise",
    "does-not-exist",
    "--state-file",
    stateFile,
  ]);
  assert.notEqual(badRun.code, 0);
  assert.match(badRun.stderr, /Unknown exercise/);
});

test("landing page and READMEs advertise Agent Skill, zero-install prompts, and complete i18n keys without em dashes", async () => {
  const landingPath = path.join(REPO_ROOT, "src", "landing", "index.html");
  const readmeEnPath = path.join(REPO_ROOT, "README.md");
  const readmeZhPath = path.join(REPO_ROOT, "README.zh-CN.md");

  const [landingHtml, readmeEn, readmeZh] = await Promise.all([
    fs.readFile(landingPath, "utf8"),
    fs.readFile(readmeEnPath, "utf8"),
    fs.readFile(readmeZhPath, "utf8"),
  ]);

  assert.doesNotMatch(landingHtml, /\u2014/);
  assert.doesNotMatch(readmeEn, /\u2014/);
  assert.doesNotMatch(readmeZh, /\u2014/);

  assert.ok(readmeEn.includes("npx skills add shengxinjing/TokenMove"));
  assert.ok(readmeEn.includes("https://tokenmove.deepdrink.ai/studio/"));
  assert.ok(readmeZh.includes("npx skills add shengxinjing/TokenMove"));
  assert.ok(readmeZh.includes("https://tokenmove.deepdrink.ai/studio/"));

  assert.ok(landingHtml.includes("npx skills add shengxinjing/TokenMove"));
  assert.ok(landingHtml.includes('data-qs-tab="agent"'));
  assert.ok(landingHtml.includes('data-qs-tab="cli"'));
  assert.ok(landingHtml.includes('data-qs-panel="agent"'));
  assert.ok(landingHtml.includes('data-qs-panel="cli"'));

  const copyMatch = landingHtml.match(
    /const COPY = (\{[\s\S]*?\n\s*\});\s*\n\s*const LOCALE_STORAGE_KEY/,
  );
  assert.ok(copyMatch && copyMatch[1], "COPY dictionary must exist in landing page");
  const copyObj = vm.runInNewContext(`(${copyMatch[1]})`) as Record<
    string,
    Record<string, string>
  >;

  const requiredLocales = ["zh", "en", "ja", "ko"] as const;
  for (const locale of requiredLocales) {
    assert.ok(copyObj[locale], `Missing COPY.${locale}`);
  }

  const keyAttrRe = /\bdata-(?:i18n|copy-i18n)="([^"]+)"/g;
  const referencedKeys = new Set<string>();
  let keyMatch: RegExpExecArray | null;
  while ((keyMatch = keyAttrRe.exec(landingHtml)) !== null) {
    if (keyMatch[1]) {
      referencedKeys.add(keyMatch[1]);
    }
  }
  assert.ok(referencedKeys.size > 20);

  for (const key of referencedKeys) {
    for (const locale of requiredLocales) {
      const value = copyObj[locale]?.[key];
      assert.ok(
        typeof value === "string" && value.length > 0,
        `Missing COPY.${locale}["${key}"]`,
      );
    }
  }
});
