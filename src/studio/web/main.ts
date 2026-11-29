import { StudioAudioCoach } from "./audio.js";
import {
  CameraCancelledError,
  CameraStartError,
  type CameraSessionHandle,
  startCamera,
} from "./camera.js";
import { playCompletionChime, playStepChime } from "./chime.js";
import {
  EXERCISE_CATALOG,
  type ExerciseDefinition,
  getExerciseDefinition,
} from "./exercises/catalog.js";
import type { ExerciseId } from "./exercises/types.js";
import { formatGuidance, formatPhase, formatSessionGuidance } from "./hud.js";
import {
  clearPoseOverlay,
  createNeckWriteOverlayVisualState,
  drawPoseOverlay,
  resetNeckWriteOverlayVisualState,
  updateNeckWriteOverlayVisualState,
} from "./overlay.js";
import {
  closeCachedPoseLandmarker,
  detectPoseForVideo,
  getPoseLandmarker,
} from "./pose.js";
import { ExerciseSession, type SessionSnapshot } from "./session.js";

type StudioViewState =
  | "idle"
  | "preparing"
  | "active"
  | "completed"
  | "error"
  | "paused";

type TriggerMode = "token" | "interval" | "hybrid";

const BREAK_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const TARGET_FPS = 15;
const MIN_INFERENCE_INTERVAL_MS = 1000 / TARGET_FPS;
const PREPARE_TIMEOUT_MS = 30_000;
const API_TIMEOUT_MS = 8_000;
const STATUS_TIMEOUT_MS = 3_000;
const PRE_START_STATUS_TIMEOUT_MS = 1_500;
const DEFAULT_INTERVAL_MINUTES = 45;

interface DaemonStatusResponse {
  ok?: boolean;
  mode?: "standalone" | "daemon";
  phase?: string;
  percent?: number;
  activeBreakId?: string | null;
  cycleStartedAtMs?: number;
  cycleGeneration?: number;
  snoozeCount?: number;
  snoozeMinutes?: number;
  triggerMode?: TriggerMode;
  intervalMinutes?: number | null;
  intervalElapsedMs?: number;
  intervalRemainingMs?: number | null;
  stats?: {
    completedCount?: number;
    snoozedCount?: number;
    notifiedCount?: number;
  };
}

interface SettingsResponse {
  ok?: boolean;
  error?: string;
  triggerMode?: TriggerMode;
  intervalMinutes?: number | null;
  intervalElapsedMs?: number;
  intervalRemainingMs?: number | null;
  phase?: string;
  percent?: number;
  activeBreakId?: string | null;
  status?: DaemonStatusResponse;
}

function mustGetElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

function optionalGetElement<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

const videoEl = mustGetElement<HTMLVideoElement>("camera-video");
const canvasEl = mustGetElement<HTMLCanvasElement>("pose-overlay");
const stagePlaceholderEl = mustGetElement<HTMLDivElement>("stage-placeholder");
const stageBadgeEl = mustGetElement<HTMLSpanElement>("stage-badge");
const stageTitleEl = mustGetElement<HTMLHeadingElement>("stage-title");
const stageDescEl = mustGetElement<HTMLParagraphElement>("stage-desc");
const hudBannerEl = mustGetElement<HTMLDivElement>("hud-banner");
const hudGuidanceEl = mustGetElement<HTMLParagraphElement>("hud-guidance");
const daemonStatusBadgeEl = mustGetElement<HTMLSpanElement>("daemon-status-badge");
const modeBadgeEl = mustGetElement<HTMLSpanElement>("mode-badge");
const bgmToggleBtnEl = optionalGetElement<HTMLButtonElement>("bgm-toggle-btn");
const voiceToggleBtnEl = optionalGetElement<HTMLButtonElement>("voice-toggle-btn");
const exerciseListEl = mustGetElement<HTMLDivElement>("exercise-list");
const exerciseStepsEl = mustGetElement<HTMLOListElement>("exercise-steps");
const framingHintEl = mustGetElement<HTMLParagraphElement>("framing-hint");
const repCountEl = mustGetElement<HTMLSpanElement>("rep-count");
const repTargetEl = mustGetElement<HTMLSpanElement>("rep-target");
const phaseBadgeEl = mustGetElement<HTMLSpanElement>("phase-badge");
const progressFillEl = mustGetElement<HTMLDivElement>("progress-fill");
const startBtnEl = mustGetElement<HTMLButtonElement>("start-btn");
const cancelBtnEl = mustGetElement<HTMLButtonElement>("cancel-btn");
const snoozeBtnEl = mustGetElement<HTMLButtonElement>("snooze-btn");
const summaryCardEl = mustGetElement<HTMLDivElement>("summary-card");
const summaryTitleEl = mustGetElement<HTMLHeadingElement>("summary-title");
const summaryMetaEl = mustGetElement<HTMLParagraphElement>("summary-meta");
const summaryNoteEl = mustGetElement<HTMLParagraphElement>("summary-note");
const retrySyncBtnEl = mustGetElement<HTMLButtonElement>("retry-sync-btn");
const debugPanelEl = mustGetElement<HTMLElement>("debug-panel");
const debugTextEl = mustGetElement<HTMLPreElement>("debug-text");
const schedulePanelEl = optionalGetElement<HTMLElement>("schedule-panel");
const scheduleCurrentEl = optionalGetElement<HTMLParagraphElement>("schedule-current");
const intervalControlsEl = optionalGetElement<HTMLDivElement>("interval-controls");
const intervalMinutesInputEl = optionalGetElement<HTMLInputElement>("interval-minutes-input");
const saveScheduleBtnEl = optionalGetElement<HTMLButtonElement>("save-schedule-btn");
const scheduleFeedbackEl = optionalGetElement<HTMLParagraphElement>("schedule-feedback");

const searchParams = new URLSearchParams(window.location.search);
const rawBreakId = searchParams.get("breakId");
const urlBreakId: string | null =
  rawBreakId !== null && BREAK_ID_PATTERN.test(rawBreakId) ? rawBreakId : null;
let activeBreakId: string | null = urlBreakId;
const debugEnabled = searchParams.get("debug") === "1";

let viewState: StudioViewState = "idle";
let selectedExerciseId: ExerciseId = "overhead-reach";
let runToken = 0;
let activeRunAbort: AbortController | null = null;
let cameraHandle: CameraSessionHandle | null = null;
let session: ExerciseSession | null = null;
const audioCoach = new StudioAudioCoach();
const neckOverlayVisualState = createNeckWriteOverlayVisualState();
let rafId: number | null = null;
let tickIntervalId: number | null = null;
let lastInferAtMs = 0;
let lastVideoTime = -1;
let lastPoseTimestampMs = 0;
let inferenceInFlight = false;
let estimatedFps = 0;
let lastFpsSampleMs = 0;
let fpsFrames = 0;
let activeDelegate: "GPU" | "CPU" | "-" = "-";
let daemonMode = false;
let daemonPhase: string | null = null;
let daemonPercent: number | null = null;
let daemonSnoozeMinutes: number | null = null;
let daemonSnoozeCount: number | null = null;
let daemonCycleStartedAtMs: number | null = null;
let daemonCycleGeneration: number | null = null;
let daemonTriggerMode: TriggerMode = "token";
let daemonIntervalMinutes: number | null = null;
let daemonIntervalRemainingMs: number | null = null;
let draftTriggerMode: TriggerMode = "token";
let draftIntervalMinutes = String(DEFAULT_INTERVAL_MINUTES);
let scheduleDirty = false;
let settingsSaving = false;
let scheduleFeedbackText = "";
let scheduleFeedbackTone: "neutral" | "success" | "error" = "neutral";
let staleUrlNotice: string | null = null;
let hasCustomIdleDesc = false;
let statusRefreshSeq = 0;
let lastCompletionRun = 0;
let pendingRetryBreakId: string | null = null;
let pendingRetryIsManual = false;
let pendingRetryCycleStartedAtMs: number | null = null;
let pendingRetryCycleGeneration: number | null = null;
let activeSessionIsManual = false;
let activeManualBreakId: string | null = null;
let activeManualCycleStartedAtMs: number | null = null;
let activeManualCycleGeneration: number | null = null;
let snoozeInFlight = false;
let currentAttemptId: string | null = null;
let currentSessionBreakId: string | null = null;
let pendingStartPromise: Promise<void> | null = null;
let pendingStartAttemptId: string | null = null;

function isTriggerMode(value: unknown): value is TriggerMode {
  return value === "token" || value === "interval" || value === "hybrid";
}

function getIdleStartButtonLabel(): string {
  if (daemonMode && activeBreakId === null) {
    return "主动开始运动";
  }
  return "开始摄像头验证";
}

function updateStartButtonIdleLabel(): void {
  if (viewState === "idle") {
    startBtnEl.textContent = getIdleStartButtonLabel();
  }
}

function updateModeBadge(): void {
  if (staleUrlNotice !== null) {
    if (activeBreakId) {
      modeBadgeEl.textContent = `原通知已过期 · 核销编号: ${activeBreakId}`;
      modeBadgeEl.classList.add("badge-break");
    } else {
      modeBadgeEl.textContent = "通知编号已过期（仅本地练习）";
      modeBadgeEl.classList.remove("badge-break");
    }
    modeBadgeEl.title = staleUrlNotice;
  } else if (activeBreakId) {
    modeBadgeEl.textContent = `核销编号: ${activeBreakId}`;
    modeBadgeEl.classList.add("badge-break");
    modeBadgeEl.title = "";
  } else if (rawBreakId !== null) {
    modeBadgeEl.textContent = "原型模式（breakId 无效，仅本地完成）";
    modeBadgeEl.classList.remove("badge-break");
    modeBadgeEl.title = "";
  } else if (daemonMode) {
    modeBadgeEl.textContent = "Daemon 已连接";
    modeBadgeEl.classList.remove("badge-break");
    modeBadgeEl.title = "";
  } else {
    modeBadgeEl.textContent = "原型模式（仅本地核验）";
    modeBadgeEl.classList.remove("badge-break");
    modeBadgeEl.title = "";
  }
}

function formatRemainingMinutesLabel(ms: number): string {
  if (ms <= 0) {
    return "已到期";
  }
  if (ms < 60_000) {
    return "剩余 < 1 分钟";
  }
  const mins = Math.ceil(ms / 60_000);
  return `剩余约 ${mins} 分钟`;
}

function updateDaemonStatusBadge(): void {
  if (!daemonMode) {
    daemonStatusBadgeEl.hidden = true;
    return;
  }
  const phaseText = daemonPhase ?? "ACTIVE";
  const pctRounded =
    daemonPercent !== null ? Math.round(daemonPercent) : null;
  const pctText = pctRounded !== null ? `${pctRounded}%` : "0%";

  if (phaseText === "CHARGING") {
    if (daemonTriggerMode === "interval") {
      const remainingText =
        daemonIntervalRemainingMs !== null
          ? formatRemainingMinutesLabel(daemonIntervalRemainingMs)
          : "计时中";
      daemonStatusBadgeEl.textContent = `定时提醒 · ${remainingText}`;
    } else if (daemonTriggerMode === "hybrid") {
      const remainingText =
        daemonIntervalRemainingMs !== null
          ? ` · ${formatRemainingMinutesLabel(daemonIntervalRemainingMs)}`
          : "";
      daemonStatusBadgeEl.textContent = `混合提醒 · ${pctText}${remainingText}`;
    } else {
      daemonStatusBadgeEl.textContent = `守护进程 · 充能 ${pctText}`;
    }
  } else if (phaseText === "COOLDOWN") {
    if (daemonTriggerMode === "hybrid" && daemonIntervalRemainingMs !== null) {
      const remainingText = formatRemainingMinutesLabel(daemonIntervalRemainingMs);
      daemonStatusBadgeEl.textContent =
        remainingText === "已到期"
          ? "冷却中 · 定时已到期"
          : `冷却中 · 定时${remainingText}`;
    } else if (
      daemonTriggerMode === "interval" &&
      daemonIntervalRemainingMs !== null
    ) {
      daemonStatusBadgeEl.textContent = `冷却中 · ${formatRemainingMinutesLabel(daemonIntervalRemainingMs)}`;
    } else {
      daemonStatusBadgeEl.textContent =
        pctRounded !== null ? `COOLDOWN · ${pctRounded}%` : "COOLDOWN";
    }
  } else if (phaseText === "DUE") {
    daemonStatusBadgeEl.textContent =
      daemonTriggerMode === "interval"
        ? "DUE · 定时到期"
        : pctRounded !== null
          ? `DUE · ${pctRounded}%`
          : "DUE";
  } else {
    daemonStatusBadgeEl.textContent =
      pctRounded !== null ? `${phaseText} · ${pctRounded}%` : phaseText;
  }

  daemonStatusBadgeEl.hidden = false;

  if (phaseText === "DUE" || phaseText === "EXERCISING") {
    daemonStatusBadgeEl.dataset.tone = "coral";
  } else if (phaseText === "SNOOZED") {
    daemonStatusBadgeEl.dataset.tone = "amber";
  } else if (phaseText === "COOLDOWN") {
    daemonStatusBadgeEl.dataset.tone = "sky";
  } else {
    daemonStatusBadgeEl.dataset.tone = "mint";
  }
}

function updateSnoozeButtonVisibility(): void {
  snoozeBtnEl.textContent =
    daemonSnoozeMinutes !== null
      ? `稍后 ${daemonSnoozeMinutes} 分钟`
      : "稍后提醒";
  const canSnooze =
    daemonMode &&
    activeBreakId !== null &&
    viewState !== "completed" &&
    (daemonPhase === "DUE" ||
      daemonPhase === "EXERCISING" ||
      daemonPhase === "SNOOZED");
  snoozeBtnEl.hidden = !canSnooze;
}

function parseIntervalMinutes(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 240) {
    return null;
  }
  return parsed;
}

function formatScheduleSummary(): string {
  if (daemonTriggerMode === "interval") {
    return daemonIntervalMinutes !== null
      ? `当前：定时间隔 · 每 ${daemonIntervalMinutes} 分钟`
      : "当前：定时间隔";
  }
  if (daemonTriggerMode === "hybrid") {
    return daemonIntervalMinutes !== null
      ? `当前：混合触发 · Token 满额或每 ${daemonIntervalMinutes} 分钟`
      : "当前：混合触发";
  }
  return "当前：按 Token 满额触发";
}

function renderScheduleControls(): void {
  if (!schedulePanelEl) {
    return;
  }
  schedulePanelEl.hidden = !daemonMode;
  if (!daemonMode) {
    return;
  }

  if (scheduleCurrentEl) {
    scheduleCurrentEl.textContent = formatScheduleSummary();
  }

  const modeButtons = schedulePanelEl.querySelectorAll<HTMLButtonElement>(
    ".mode-btn[data-trigger-mode]",
  );
  for (let i = 0; i < modeButtons.length; i += 1) {
    const btn = modeButtons[i];
    if (!btn) {
      continue;
    }
    const active = btn.dataset.triggerMode === draftTriggerMode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.disabled = settingsSaving;
  }

  const isTokenOnly = draftTriggerMode === "token";
  if (intervalControlsEl) {
    intervalControlsEl.classList.toggle("is-disabled", isTokenOnly);
  }

  const presetButtons = schedulePanelEl.querySelectorAll<HTMLButtonElement>(
    ".preset-chip[data-interval-preset]",
  );
  const trimmedDraft = draftIntervalMinutes.trim();
  for (let i = 0; i < presetButtons.length; i += 1) {
    const btn = presetButtons[i];
    if (!btn) {
      continue;
    }
    const isSelectedPreset =
      !isTokenOnly && trimmedDraft === btn.dataset.intervalPreset;
    btn.classList.toggle("is-active", isSelectedPreset);
    btn.disabled = settingsSaving;
  }

  if (intervalMinutesInputEl) {
    intervalMinutesInputEl.disabled = settingsSaving || isTokenOnly;
    if (intervalMinutesInputEl.value !== draftIntervalMinutes) {
      intervalMinutesInputEl.value = draftIntervalMinutes;
    }
  }

  if (saveScheduleBtnEl) {
    saveScheduleBtnEl.disabled = settingsSaving;
    saveScheduleBtnEl.textContent = settingsSaving ? "应用中..." : "应用设置";
  }

  if (scheduleFeedbackEl) {
    scheduleFeedbackEl.textContent = scheduleFeedbackText;
    scheduleFeedbackEl.classList.toggle(
      "is-error",
      scheduleFeedbackTone === "error",
    );
    scheduleFeedbackEl.classList.toggle(
      "is-success",
      scheduleFeedbackTone === "success",
    );
  }
}

function createAttemptId(run: number): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return globalThis.crypto.randomUUID();
  }
  return `attempt-${Date.now()}-${run}`;
}

function createManualBreakId(): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    const candidate = `manual-${globalThis.crypto.randomUUID()}`;
    if (BREAK_ID_PATTERN.test(candidate)) {
      return candidate;
    }
  }
  const randomPart = Math.random().toString(36).slice(2, 10);
  const candidate = `manual-${Date.now()}-${randomPart}`;
  return BREAK_ID_PATTERN.test(candidate)
    ? candidate
    : `manual-${Date.now()}`;
}

function clearActiveSessionTracking(): void {
  activeSessionIsManual = false;
  activeManualBreakId = null;
  activeManualCycleStartedAtMs = null;
  activeManualCycleGeneration = null;
}

function buildIdleDescription(detailMessage?: string): string {
  if (detailMessage !== undefined) {
    return detailMessage;
  }
  const def = getExerciseDefinition(selectedExerciseId);
  const baseDesc = `点击右侧「${getIdleStartButtonLabel()}」后才会请求摄像头权限（仅视频，无音频）。${def.framingHint}。`;
  return staleUrlNotice !== null ? `${staleUrlNotice} ${baseDesc}` : baseDesc;
}

function applyDaemonScheduleFields(source: {
  triggerMode?: TriggerMode;
  intervalMinutes?: number | null;
  intervalRemainingMs?: number | null;
}): void {
  if (isTriggerMode(source.triggerMode)) {
    daemonTriggerMode = source.triggerMode;
  }
  if (
    typeof source.intervalMinutes === "number" &&
    Number.isFinite(source.intervalMinutes) &&
    source.intervalMinutes >= 1
  ) {
    daemonIntervalMinutes = Math.round(source.intervalMinutes);
  } else if (source.intervalMinutes === null) {
    daemonIntervalMinutes = null;
  }
  if (
    typeof source.intervalRemainingMs === "number" &&
    Number.isFinite(source.intervalRemainingMs) &&
    source.intervalRemainingMs >= 0
  ) {
    daemonIntervalRemainingMs = source.intervalRemainingMs;
  } else if (source.intervalRemainingMs === null) {
    daemonIntervalRemainingMs = null;
  }

  if (!scheduleDirty && !settingsSaving) {
    draftTriggerMode = daemonTriggerMode;
    draftIntervalMinutes = String(
      daemonIntervalMinutes ?? DEFAULT_INTERVAL_MINUTES,
    );
  }
}

function applyDaemonStatus(status: DaemonStatusResponse): boolean {
  if (!status.ok) {
    return false;
  }
  if (status.mode === "standalone") {
    daemonMode = false;
    daemonPhase = null;
    daemonPercent = null;
    daemonSnoozeMinutes = null;
    daemonSnoozeCount = null;
    daemonCycleStartedAtMs = null;
    daemonCycleGeneration = null;
    daemonTriggerMode = "token";
    daemonIntervalMinutes = null;
    daemonIntervalRemainingMs = null;
    draftTriggerMode = "token";
    draftIntervalMinutes = String(DEFAULT_INTERVAL_MINUTES);
    scheduleDirty = false;
    settingsSaving = false;
    scheduleFeedbackText = "";
    scheduleFeedbackTone = "neutral";
    staleUrlNotice = null;
    activeBreakId = urlBreakId;
    updateModeBadge();
    updateDaemonStatusBadge();
    updateSnoozeButtonVisibility();
    updateStartButtonIdleLabel();
    renderScheduleControls();
    if (viewState === "idle") {
      stageDescEl.textContent = buildIdleDescription();
    } else if (viewState === "paused") {
      stageDescEl.textContent =
        "检测到标签页切换或最小化，已立即关闭摄像头并停止识别。切回后请手动点击重新开始。";
    }
    return true;
  }
  if (status.mode !== "daemon") {
    return false;
  }
  daemonMode = true;
  daemonPhase = typeof status.phase === "string" ? status.phase : null;
  daemonPercent =
    typeof status.percent === "number" && Number.isFinite(status.percent)
      ? status.percent
      : null;
  daemonSnoozeMinutes =
    typeof status.snoozeMinutes === "number" &&
    Number.isFinite(status.snoozeMinutes) &&
    status.snoozeMinutes > 0
      ? Math.round(status.snoozeMinutes)
      : null;

  const parsedSnoozeCount =
    typeof status.snoozeCount === "number" &&
    Number.isInteger(status.snoozeCount) &&
    status.snoozeCount >= 0
      ? status.snoozeCount
      : typeof status.stats?.snoozedCount === "number" &&
          Number.isInteger(status.stats.snoozedCount) &&
          status.stats.snoozedCount >= 0
        ? status.stats.snoozedCount
        : null;
  if (parsedSnoozeCount !== null) {
    daemonSnoozeCount = parsedSnoozeCount;
  }
  if (
    typeof status.cycleStartedAtMs === "number" &&
    Number.isFinite(status.cycleStartedAtMs) &&
    status.cycleStartedAtMs >= 0
  ) {
    daemonCycleStartedAtMs = status.cycleStartedAtMs;
  }
  if (
    typeof status.cycleGeneration === "number" &&
    Number.isInteger(status.cycleGeneration) &&
    status.cycleGeneration >= 0
  ) {
    daemonCycleGeneration = status.cycleGeneration;
  }

  applyDaemonScheduleFields(status);

  const serverBreakId =
    typeof status.activeBreakId === "string" &&
    BREAK_ID_PATTERN.test(status.activeBreakId)
      ? status.activeBreakId
      : null;

  if (urlBreakId !== null && serverBreakId !== urlBreakId) {
    if (serverBreakId !== null) {
      activeBreakId = serverBreakId;
      staleUrlNotice = `原通知编号已过期，已自动切换为当前待核销休息（${serverBreakId}）`;
    } else {
      activeBreakId = null;
      staleUrlNotice =
        "通知链接中的编号已过期或已核销（当前无待核销休息），现在练习不会重复核销。";
    }
  } else if (urlBreakId === null) {
    activeBreakId = serverBreakId;
    staleUrlNotice = null;
  } else {
    activeBreakId = urlBreakId;
    staleUrlNotice = null;
  }

  updateModeBadge();
  updateDaemonStatusBadge();
  updateSnoozeButtonVisibility();
  updateStartButtonIdleLabel();
  renderScheduleControls();

  if (viewState === "idle" && (!hasCustomIdleDesc || staleUrlNotice !== null)) {
    stageDescEl.textContent = buildIdleDescription();
  } else if (viewState === "paused" && staleUrlNotice !== null) {
    stageDescEl.textContent = `${staleUrlNotice} 检测到标签页切换或最小化，已立即关闭摄像头并停止识别。切回后请手动点击重新开始。`;
  }

  return true;
}

async function refreshDaemonStatus(
  timeoutMs = PRE_START_STATUS_TIMEOUT_MS,
  parentSignal?: AbortSignal,
  options: { allowDuringPreparing?: boolean } = {},
): Promise<boolean> {
  const seq = ++statusRefreshSeq;
  const ctrl = new AbortController();
  const timerId = window.setTimeout(() => ctrl.abort(), timeoutMs);
  const onParentAbort = () => ctrl.abort();
  if (parentSignal) {
    if (parentSignal.aborted) {
      ctrl.abort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  try {
    const response = await fetch("/api/status", {
      method: "GET",
      cache: "no-store",
      signal: ctrl.signal,
    });
    if (!response.ok) {
      return false;
    }
    const status = (await response.json()) as DaemonStatusResponse;
    if (seq !== statusRefreshSeq) {
      return false;
    }
    if (viewState === "active") {
      return false;
    }
    if (viewState === "preparing" && !options.allowDuringPreparing) {
      return false;
    }
    return applyDaemonStatus(status);
  } catch {
    // Fail open: keep existing state if /api/status is unavailable or times out.
    return false;
  } finally {
    window.clearTimeout(timerId);
    if (parentSignal) {
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }
}

function sendBreakStart(
  breakId: string | null,
  attemptId: string | null,
  expectedSnoozeCount: number | null,
): void {
  if (!daemonMode || !breakId || !attemptId) {
    return;
  }
  const ctrl = new AbortController();
  const timerId = window.setTimeout(() => ctrl.abort(), STATUS_TIMEOUT_MS);
  const startPromise = fetch(
    `/api/breaks/${encodeURIComponent(breakId)}/start`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        attemptId,
        ...(expectedSnoozeCount !== null ? { expectedSnoozeCount } : {}),
      }),
      signal: ctrl.signal,
    },
  )
    .then(() => undefined)
    .catch(() => {
      // Best-effort lifecycle notification; never block UI or camera cleanup.
    })
    .finally(() => {
      window.clearTimeout(timerId);
      if (pendingStartPromise === startPromise) {
        pendingStartPromise = null;
        pendingStartAttemptId = null;
      }
    });
  pendingStartPromise = startPromise;
  pendingStartAttemptId = attemptId;
}

function sendBreakCancel(
  breakId: string | null,
  attemptId: string | null,
  immediate = false,
): void {
  if (!daemonMode || !breakId || !attemptId) {
    return;
  }
  const dispatchCancel = () => {
    const ctrl = new AbortController();
    const timerId = window.setTimeout(() => ctrl.abort(), STATUS_TIMEOUT_MS);
    void fetch(`/api/breaks/${encodeURIComponent(breakId)}/cancel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ attemptId }),
      keepalive: true,
      signal: ctrl.signal,
    })
      .catch(() => {
        // Best-effort lifecycle notification; never block UI or camera cleanup.
      })
      .finally(() => {
        window.clearTimeout(timerId);
      });
  };

  if (
    !immediate &&
    pendingStartPromise !== null &&
    pendingStartAttemptId === attemptId
  ) {
    void pendingStartPromise.catch(() => undefined).then(dispatchCancel);
    return;
  }
  dispatchCancel();
}

function cancelActiveAttempt(
  expectedAttemptId?: string,
  immediate = false,
): void {
  if (currentAttemptId === null) {
    return;
  }
  if (expectedAttemptId !== undefined && currentAttemptId !== expectedAttemptId) {
    return;
  }
  const attemptId = currentAttemptId;
  const breakIdToCancel = currentSessionBreakId ?? activeBreakId;
  currentAttemptId = null;
  currentSessionBreakId = null;
  sendBreakCancel(breakIdToCancel, attemptId, immediate);
}

function initScheduleControls(): void {
  if (!schedulePanelEl) {
    return;
  }

  const modeButtons = schedulePanelEl.querySelectorAll<HTMLButtonElement>(
    ".mode-btn[data-trigger-mode]",
  );
  for (let i = 0; i < modeButtons.length; i += 1) {
    const btn = modeButtons[i];
    if (!btn) {
      continue;
    }
    btn.addEventListener("click", () => {
      if (settingsSaving) {
        return;
      }
      const mode = btn.dataset.triggerMode;
      if (!isTriggerMode(mode)) {
        return;
      }
      draftTriggerMode = mode;
      scheduleDirty = true;
      scheduleFeedbackText = "";
      scheduleFeedbackTone = "neutral";
      if (
        (mode === "interval" || mode === "hybrid") &&
        parseIntervalMinutes(draftIntervalMinutes) === null
      ) {
        draftIntervalMinutes = String(
          daemonIntervalMinutes ?? DEFAULT_INTERVAL_MINUTES,
        );
      }
      renderScheduleControls();
    });
  }

  const presetButtons = schedulePanelEl.querySelectorAll<HTMLButtonElement>(
    ".preset-chip[data-interval-preset]",
  );
  for (let i = 0; i < presetButtons.length; i += 1) {
    const btn = presetButtons[i];
    if (!btn) {
      continue;
    }
    btn.addEventListener("click", () => {
      if (settingsSaving) {
        return;
      }
      const preset = btn.dataset.intervalPreset;
      if (!preset || parseIntervalMinutes(preset) === null) {
        return;
      }
      draftIntervalMinutes = preset;
      if (draftTriggerMode === "token") {
        draftTriggerMode = "interval";
      }
      scheduleDirty = true;
      scheduleFeedbackText = "";
      scheduleFeedbackTone = "neutral";
      renderScheduleControls();
    });
  }

  if (intervalMinutesInputEl) {
    intervalMinutesInputEl.addEventListener("input", () => {
      draftIntervalMinutes = intervalMinutesInputEl.value;
      scheduleDirty = true;
      scheduleFeedbackText = "";
      scheduleFeedbackTone = "neutral";
      renderScheduleControls();
    });
  }

  if (saveScheduleBtnEl) {
    saveScheduleBtnEl.addEventListener("click", () => {
      void saveScheduleSettings();
    });
  }
}

async function saveScheduleSettings(): Promise<void> {
  if (!daemonMode || settingsSaving) {
    return;
  }

  let nextIntervalMinutes: number | null = null;
  if (draftTriggerMode !== "token") {
    const parsed = parseIntervalMinutes(draftIntervalMinutes);
    if (parsed === null) {
      scheduleFeedbackText = "请输入 1 到 240 之间的整数分钟数。";
      scheduleFeedbackTone = "error";
      renderScheduleControls();
      return;
    }
    nextIntervalMinutes = parsed;
    draftIntervalMinutes = String(parsed);
  }

  settingsSaving = true;
  scheduleFeedbackText = "正在保存设置...";
  scheduleFeedbackTone = "neutral";
  renderScheduleControls();

  const ctrl = new AbortController();
  const timerId = window.setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);

  try {
    const response = await fetch("/api/settings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        triggerMode: draftTriggerMode,
        intervalMinutes: nextIntervalMinutes,
      }),
      signal: ctrl.signal,
    });

    const result = (await response.json().catch(() => ({}))) as SettingsResponse;

    if (!response.ok || !result.ok) {
      scheduleDirty = true;
      const errMsg =
        typeof result.error === "string" && result.error.length > 0
          ? result.error
          : `HTTP ${response.status}`;
      scheduleFeedbackText = `设置保存失败：${errMsg}`;
      scheduleFeedbackTone = "error";
      return;
    }

    // Invalidate any older in-flight GET /api/status requests so stale responses
    // cannot revert the newly saved schedule.
    statusRefreshSeq += 1;
    scheduleDirty = false;
    settingsSaving = false;

    if (result.status && applyDaemonStatus(result.status)) {
      // Applied full status snapshot from daemon.
    } else {
      if (typeof result.phase === "string") {
        daemonPhase = result.phase;
      }
      if (typeof result.percent === "number" && Number.isFinite(result.percent)) {
        daemonPercent = result.percent;
      }
      if (result.activeBreakId !== undefined) {
        activeBreakId =
          typeof result.activeBreakId === "string" &&
          BREAK_ID_PATTERN.test(result.activeBreakId)
            ? result.activeBreakId
            : null;
      }
      applyDaemonScheduleFields(result);
      updateModeBadge();
      updateDaemonStatusBadge();
      updateSnoozeButtonVisibility();
      updateStartButtonIdleLabel();
    }

    scheduleFeedbackText =
      daemonTriggerMode === "token"
        ? "已切换为按 Token 满额触发。"
        : daemonTriggerMode === "hybrid"
          ? `已切换为混合触发（Token 满额或每 ${daemonIntervalMinutes ?? nextIntervalMinutes ?? DEFAULT_INTERVAL_MINUTES} 分钟）。`
          : `已切换为每 ${daemonIntervalMinutes ?? nextIntervalMinutes ?? DEFAULT_INTERVAL_MINUTES} 分钟定时提醒。`;
    scheduleFeedbackTone = "success";
  } catch {
    scheduleDirty = true;
    scheduleFeedbackText = "设置保存超时或无法连接本地服务，请稍后重试。";
    scheduleFeedbackTone = "error";
  } finally {
    window.clearTimeout(timerId);
    settingsSaving = false;
    renderScheduleControls();
  }
}

function init(): void {
  updateModeBadge();
  updateDaemonStatusBadge();
  updateSnoozeButtonVisibility();
  initScheduleControls();
  renderScheduleControls();

  debugPanelEl.hidden = !debugEnabled;
  renderAudioToggleButtons();
  renderExerciseSelector();
  renderExerciseDetails(getExerciseDefinition(selectedExerciseId));
  setViewState("idle");

  void refreshDaemonStatus(STATUS_TIMEOUT_MS);

  bgmToggleBtnEl?.addEventListener("click", () => {
    audioCoach.setBgmEnabled(!audioCoach.isBgmEnabled(), viewState === "active");
    renderAudioToggleButtons();
  });

  voiceToggleBtnEl?.addEventListener("click", () => {
    audioCoach.setVoiceEnabled(!audioCoach.isVoiceEnabled());
    renderAudioToggleButtons();
    if (audioCoach.isVoiceEnabled() && viewState === "active") {
      const def = getExerciseDefinition(selectedExerciseId);
      void audioCoach.preloadExercise(selectedExerciseId, def.targetReps);
    }
  });

  startBtnEl.addEventListener("click", () => {
    void beginSession();
  });

  cancelBtnEl.addEventListener("click", () => {
    cancelActiveSession("已停止并释放摄像头，可随时重新开始。");
  });

  snoozeBtnEl.addEventListener("click", () => {
    void handleSnoozeClick();
  });

  retrySyncBtnEl.addEventListener("click", () => {
    void handleRetrySyncClick();
  });

  window.addEventListener("focus", () => {
    if (viewState !== "preparing" && viewState !== "active") {
      void refreshDaemonStatus();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (
      document.visibilityState === "hidden" &&
      (viewState === "preparing" || viewState === "active")
    ) {
      pauseForVisibilityLoss();
    } else if (
      document.visibilityState === "visible" &&
      viewState !== "preparing" &&
      viewState !== "active"
    ) {
      void refreshDaemonStatus();
    }
  });

  const handleExit = () => {
    const wasBusy = viewState === "preparing" || viewState === "active";
    runToken += 1;
    abortActiveRun();
    stopMediaAndLoop();
    clearActiveSessionTracking();
    if (session) {
      session.abort(performance.now());
    }
    if (wasBusy) {
      cancelActiveAttempt(undefined, true);
    } else {
      currentAttemptId = null;
      currentSessionBreakId = null;
    }
    void closeCachedPoseLandmarker();
  };

  window.addEventListener("pagehide", handleExit);
  window.addEventListener("beforeunload", handleExit);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && (viewState === "preparing" || viewState === "active")) {
      pauseForVisibilityLoss();
    }
  });
}

function renderAudioToggleButtons(): void {
  if (bgmToggleBtnEl) {
    const on = audioCoach.isBgmEnabled();
    bgmToggleBtnEl.textContent = on ? "配乐 开" : "配乐 关";
    bgmToggleBtnEl.classList.toggle("is-on", on);
    bgmToggleBtnEl.setAttribute("aria-pressed", on ? "true" : "false");
  }
  if (voiceToggleBtnEl) {
    const on = audioCoach.isVoiceEnabled();
    voiceToggleBtnEl.textContent = on ? "语音 开" : "语音 关";
    voiceToggleBtnEl.classList.toggle("is-on", on);
    voiceToggleBtnEl.setAttribute("aria-pressed", on ? "true" : "false");
  }
}

function renderExerciseSelector(): void {
  exerciseListEl.replaceChildren();

  for (const item of EXERCISE_CATALOG) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "exercise-option";
    btn.dataset.exerciseId = item.id;
    btn.setAttribute("role", "radio");
    const isSelected = item.id === selectedExerciseId;
    btn.setAttribute("aria-checked", isSelected ? "true" : "false");
    if (isSelected) {
      btn.classList.add("is-selected");
    }

    const header = document.createElement("div");
    header.className = "exercise-option-head";

    const title = document.createElement("span");
    title.className = "exercise-option-title";
    title.textContent = item.name;

    const badge = document.createElement("span");
    badge.className = "exercise-option-badge";
    badge.textContent = item.badge;

    header.append(title, badge);

    const meta = document.createElement("div");
    meta.className = "exercise-option-meta";
    meta.textContent = `${item.targetReps} 次 · ${item.estimatedDurationLabel}`;

    btn.append(header, meta);

    btn.addEventListener("click", () => {
      if (viewState === "preparing" || viewState === "active") {
        return;
      }
      selectedExerciseId = item.id;
      renderExerciseSelector();
      renderExerciseDetails(item);
      setViewState("idle");
    });

    exerciseListEl.append(btn);
  }
}

function renderExerciseDetails(def: ExerciseDefinition): void {
  framingHintEl.textContent = def.framingHint;
  exerciseStepsEl.replaceChildren();
  for (const step of def.steps) {
    const li = document.createElement("li");
    li.textContent = step;
    exerciseStepsEl.append(li);
  }
  updateCounters(0, def.targetReps, 0, "未开始");
}

function updateSelectorDisabled(disabled: boolean): void {
  const buttons = exerciseListEl.querySelectorAll<HTMLButtonElement>(".exercise-option");
  for (let i = 0; i < buttons.length; i += 1) {
    const btn = buttons[i];
    if (btn) {
      btn.disabled = disabled;
    }
  }
}

function updateCounters(
  reps: number,
  targetReps: number,
  progress: number,
  phaseLabel: string,
): void {
  repCountEl.textContent = String(reps);
  repTargetEl.textContent = `/ ${targetReps}`;
  phaseBadgeEl.textContent = phaseLabel;
  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  progressFillEl.style.width = `${pct}%`;
}

function abortActiveRun(): void {
  if (activeRunAbort) {
    activeRunAbort.abort();
    activeRunAbort = null;
  }
}

function setViewState(nextState: StudioViewState, detailMessage?: string): void {
  viewState = nextState;
  const def = getExerciseDefinition(selectedExerciseId);
  const busy = nextState === "preparing" || nextState === "active";

  updateSelectorDisabled(busy);
  startBtnEl.hidden = busy;
  startBtnEl.disabled = snoozeInFlight || busy;
  snoozeBtnEl.disabled = snoozeInFlight;
  cancelBtnEl.hidden = !busy;
  hudBannerEl.hidden = nextState !== "active";
  stagePlaceholderEl.hidden = nextState === "active";
  summaryCardEl.hidden = nextState !== "completed";
  if (nextState !== "completed") {
    retrySyncBtnEl.hidden = true;
    pendingRetryBreakId = null;
    pendingRetryIsManual = false;
  }
  updateSnoozeButtonVisibility();

  switch (nextState) {
    case "idle": {
      hasCustomIdleDesc = detailMessage !== undefined;
      stageBadgeEl.textContent = "待启动";
      stageBadgeEl.dataset.tone = "neutral";
      stageTitleEl.textContent = `${def.name} · 准备开始`;
      stageDescEl.textContent = buildIdleDescription(detailMessage);
      startBtnEl.textContent = getIdleStartButtonLabel();
      updateCounters(0, def.targetReps, 0, "未开始");
      break;
    }
    case "preparing": {
      stageBadgeEl.textContent = "准备中";
      stageBadgeEl.dataset.tone = "sky";
      stageTitleEl.textContent = "正在加载本地姿态模型与摄像头";
      stageDescEl.textContent = "全部模型与 WASM 均从 127.0.0.1 本地加载，不会上传任何画面。";
      updateCounters(0, def.targetReps, 0, "加载中");
      break;
    }
    case "active": {
      hudGuidanceEl.textContent = formatGuidance(def.startGuidance);
      break;
    }
    case "completed": {
      stageBadgeEl.textContent = "已完成";
      stageBadgeEl.dataset.tone = "mint";
      stageTitleEl.textContent = "动作核验完成，摄像头已释放";
      stageDescEl.textContent = detailMessage ?? `已完成 ${def.targetReps} 次${def.name}。`;
      startBtnEl.textContent = "重新开始";
      break;
    }
    case "paused": {
      stageBadgeEl.textContent = "已暂停";
      stageBadgeEl.dataset.tone = "amber";
      stageTitleEl.textContent = "标签页已切换，摄像头已自动关闭";
      stageDescEl.textContent =
        detailMessage ?? "为保护隐私与电量，离开页面后已停止采样。请点击下方按钮重新开始。";
      startBtnEl.textContent = "继续 / 重新开始";
      updateCounters(0, def.targetReps, 0, "已暂停");
      break;
    }
    case "error": {
      stageBadgeEl.textContent = "需要处理";
      stageBadgeEl.dataset.tone = "coral";
      stageTitleEl.textContent = "无法继续当前核验";
      stageDescEl.textContent =
        detailMessage ?? "发生未知错误，摄像头已安全释放。请重试。";
      startBtnEl.textContent = "重试";
      updateCounters(0, def.targetReps, 0, "已停止");
      break;
    }
  }
}

async function beginSession(): Promise<void> {
  if (snoozeInFlight || viewState === "preparing" || viewState === "active") {
    return;
  }

  abortActiveRun();
  stopMediaAndLoop();
  clearActiveSessionTracking();
  runToken += 1;
  const currentRun = runToken;
  const attemptId = createAttemptId(currentRun);
  currentAttemptId = null;
  currentSessionBreakId = null;
  const runAbort = new AbortController();
  activeRunAbort = runAbort;
  let runCamera: CameraSessionHandle | null = null;
  let prepareTimerId: number | null = null;

  const clearPrepareTimer = () => {
    if (prepareTimerId !== null) {
      window.clearTimeout(prepareTimerId);
      prepareTimerId = null;
    }
  };

  runAbort.signal.addEventListener("abort", clearPrepareTimer, { once: true });

  const def = getExerciseDefinition(selectedExerciseId);
  // Unlock WebAudio synchronously inside the click gesture and warm up voice clips.
  audioCoach.unlock();
  void audioCoach.preloadExercise(selectedExerciseId, def.targetReps);
  const tracker = def.createTracker();
  session = null;
  pendingRetryBreakId = null;
  pendingRetryIsManual = false;
  pendingRetryCycleStartedAtMs = null;
  pendingRetryCycleGeneration = null;
  summaryNoteEl.textContent = "";
  lastInferAtMs = 0;
  lastVideoTime = -1;
  estimatedFps = 0;
  lastFpsSampleMs = 0;
  fpsFrames = 0;

  setViewState("preparing");

  prepareTimerId = window.setTimeout(() => {
    prepareTimerId = null;
    if (currentRun !== runToken || viewState !== "preparing") {
      return;
    }
    runToken += 1;
    runAbort.abort();
    if (activeRunAbort === runAbort) {
      activeRunAbort = null;
    }
    runCamera?.stop();
    stopMediaAndLoop();
    clearActiveSessionTracking();
    currentAttemptId = null;
    currentSessionBreakId = null;
    setViewState("error", "摄像头或本地姿态模型准备超时，已停止启动并释放设备，请重试。");
  }, PREPARE_TIMEOUT_MS);

  const isCancelled = () => currentRun !== runToken || runAbort.signal.aborted;
  const clickedBreakId = activeBreakId;
  const clickedSnoozeCount = daemonSnoozeCount;

  try {
    await refreshDaemonStatus(PRE_START_STATUS_TIMEOUT_MS, runAbort.signal, {
      allowDuringPreparing: true,
    });

    if (isCancelled() || document.hidden) {
      clearPrepareTimer();
      clearActiveSessionTracking();
      if (!isCancelled() && document.hidden) {
        runToken += 1;
        runAbort.abort();
        if (activeRunAbort === runAbort) {
          activeRunAbort = null;
        }
        setViewState(
          "paused",
          "检测到标签页切换或最小化，已立即关闭摄像头并停止识别。切回后请手动点击重新开始。",
        );
      }
      return;
    }

    if (
      clickedBreakId !== null &&
      activeBreakId === clickedBreakId &&
      clickedSnoozeCount !== null &&
      daemonSnoozeCount !== null &&
      daemonSnoozeCount > clickedSnoozeCount &&
      daemonPhase === "SNOOZED"
    ) {
      clearPrepareTimer();
      clearActiveSessionTracking();
      runToken += 1;
      runAbort.abort();
      if (activeRunAbort === runAbort) {
        activeRunAbort = null;
      }
      setViewState(
        "idle",
        `该提醒刚刚已被推迟，摄像头已保持关闭。如需现在活动，请再次点击「${getIdleStartButtonLabel()}」。`,
      );
      return;
    }

    // Acquire the camera first so its handle is always owned by this run and
    // can be released if model loading fails. Never let a resolved MediaStream
    // escape without a matching stop().
    const cam = await startCamera({
      video: videoEl,
      isCancelled,
      signal: runAbort.signal,
      onTrackEnded: () => {
        if (currentRun !== runToken) {
          return;
        }
        const wasActive = viewState === "active";
        runToken += 1;
        if (activeRunAbort === runAbort) {
          activeRunAbort = null;
        }
        stopMediaAndLoop();
        clearActiveSessionTracking();
        if (session) {
          session.abort(performance.now());
        }
        if (wasActive) {
          cancelActiveAttempt(attemptId);
        } else {
          currentAttemptId = null;
          currentSessionBreakId = null;
        }
        setViewState("error", "摄像头连接已断开或权限被系统收回，请确认设备后重试。");
      },
    });
    runCamera = cam;

    if (isCancelled() || document.hidden) {
      clearPrepareTimer();
      runCamera.stop();
      clearActiveSessionTracking();
      if (!isCancelled() && document.hidden) {
        runToken += 1;
        runAbort.abort();
        if (activeRunAbort === runAbort) {
          activeRunAbort = null;
        }
        setViewState(
          "paused",
          "检测到标签页切换或最小化，已立即关闭摄像头并停止识别。切回后请手动点击重新开始。",
        );
      }
      return;
    }

    cameraHandle = cam;
    const loadedPose = await getPoseLandmarker();

    if (isCancelled() || document.hidden) {
      clearPrepareTimer();
      runCamera.stop();
      clearActiveSessionTracking();
      if (!isCancelled() && document.hidden) {
        runToken += 1;
        runAbort.abort();
        if (activeRunAbort === runAbort) {
          activeRunAbort = null;
        }
        if (cameraHandle === runCamera) {
          cameraHandle = null;
        }
        setViewState(
          "paused",
          "检测到标签页切换或最小化，已立即关闭摄像头并停止识别。切回后请手动点击重新开始。",
        );
      }
      return;
    }

    clearPrepareTimer();
    activeDelegate = loadedPose.delegate;
    session = new ExerciseSession(tracker, {
      targetReps: def.targetReps,
      startedAtMs: performance.now(),
    });

    const isProactiveManual = daemonMode && activeBreakId === null;
    let sessionBreakId: string | null = null;
    let sessionCycleStartedAtMs: number | null = null;
    let sessionCycleGeneration: number | null = null;

    if (isProactiveManual) {
      activeSessionIsManual = true;
      activeManualBreakId = createManualBreakId();
      activeManualCycleStartedAtMs = daemonCycleStartedAtMs;
      activeManualCycleGeneration = daemonCycleGeneration;
      sessionBreakId = activeManualBreakId;
      sessionCycleStartedAtMs = activeManualCycleStartedAtMs;
      sessionCycleGeneration = activeManualCycleGeneration;
      currentSessionBreakId = null;
      currentAttemptId = null;
      setViewState("active");
    } else {
      activeSessionIsManual = false;
      activeManualBreakId = null;
      activeManualCycleStartedAtMs = null;
      activeManualCycleGeneration = null;
      sessionBreakId = activeBreakId;
      const sessionSnoozeCount =
        clickedSnoozeCount !== null && sessionBreakId === clickedBreakId
          ? clickedSnoozeCount
          : daemonSnoozeCount;
      currentSessionBreakId = sessionBreakId;
      currentAttemptId = attemptId;
      setViewState("active");
      sendBreakStart(sessionBreakId, attemptId, sessionSnoozeCount);
    }

    audioCoach.startBgm();
    audioCoach.playExerciseStart(selectedExerciseId);

    startSessionLoops(
      currentRun,
      attemptId,
      sessionBreakId,
      isProactiveManual,
      sessionCycleStartedAtMs,
      sessionCycleGeneration,
      loadedPose.landmarker,
    );
  } catch (error: unknown) {
    clearPrepareTimer();
    runCamera?.stop();
    if (currentRun !== runToken) {
      return;
    }
    clearActiveSessionTracking();
    currentAttemptId = null;
    currentSessionBreakId = null;
    runToken += 1;
    runAbort.abort();
    if (activeRunAbort === runAbort) {
      activeRunAbort = null;
    }
    cameraHandle = null;
    if (error instanceof CameraCancelledError) {
      if (document.hidden) {
        setViewState(
          "paused",
          "检测到标签页切换或最小化，已立即关闭摄像头并停止识别。切回后请手动点击重新开始。",
        );
      } else {
        setViewState("idle");
      }
      return;
    }
    const message =
      error instanceof CameraStartError
        ? error.message
        : "本地姿态识别引擎初始化失败，请确认依赖与模型文件完整后重试。";
    setViewState("error", message);
  }
}

function startSessionLoops(
  currentRun: number,
  attemptId: string,
  sessionBreakId: string | null,
  sessionIsManual: boolean,
  sessionCycleStartedAtMs: number | null,
  sessionCycleGeneration: number | null,
  landmarker: Awaited<ReturnType<typeof getPoseLandmarker>>["landmarker"],
): void {
  const stepFrame = () => {
    if (currentRun !== runToken || viewState !== "active" || !session) {
      return;
    }

    const now = performance.now();
    if (
      !inferenceInFlight &&
      now - lastInferAtMs >= MIN_INFERENCE_INTERVAL_MS &&
      videoEl.readyState >= 2 &&
      videoEl.videoWidth > 0 &&
      videoEl.videoHeight > 0 &&
      videoEl.currentTime !== lastVideoTime
    ) {
      inferenceInFlight = true;
      lastInferAtMs = now;
      lastVideoTime = videoEl.currentTime;

      const inferTimestampMs = Math.max(now, lastPoseTimestampMs + 0.01);
      lastPoseTimestampMs = inferTimestampMs;

      try {
        const result = detectPoseForVideo(landmarker, videoEl, inferTimestampMs);
        const landmarks = result.landmarks[0] ?? null;
        const worldLandmarks = result.worldLandmarks[0] ?? null;
        const aspectRatio = videoEl.videoWidth / videoEl.videoHeight;

        const snapshot = session.update({
          landmarks,
          worldLandmarks,
          timestampMs: inferTimestampMs,
          aspectRatio,
        });

        fpsFrames += 1;
        if (lastFpsSampleMs === 0) {
          lastFpsSampleMs = inferTimestampMs;
        } else if (inferTimestampMs - lastFpsSampleMs >= 1000) {
          estimatedFps =
            (fpsFrames * 1000) / (inferTimestampMs - lastFpsSampleMs);
          fpsFrames = 0;
          lastFpsSampleMs = inferTimestampMs;
        }

        if (snapshot.neckWrite) {
          updateNeckWriteOverlayVisualState(
            neckOverlayVisualState,
            snapshot.neckWrite,
            snapshot.repCompleted,
            inferTimestampMs,
          );
          drawPoseOverlay(canvasEl, videoEl, landmarks, {
            neckWrite: snapshot.neckWrite,
            neckVisual: neckOverlayVisualState,
            nowMs: inferTimestampMs,
          });
          if (snapshot.status === "active") {
            if (snapshot.repCompleted) {
              playStepChime("rep");
              audioCoach.playRepCheer(
                selectedExerciseId,
                snapshot.reps,
                snapshot.targetReps,
              );
            } else if (snapshot.neckWrite.newlyCompletedStroke) {
              playStepChime("stroke");
            } else if (snapshot.neckWrite.newlyRecognizedSector) {
              playStepChime("step", snapshot.neckWrite.visitedSectors.length);
            }
          }
        } else {
          drawPoseOverlay(canvasEl, videoEl, landmarks);
          if (snapshot.status === "active" && snapshot.repCompleted) {
            playStepChime("rep");
            audioCoach.playRepCheer(
              selectedExerciseId,
              snapshot.reps,
              snapshot.targetReps,
            );
          }
        }
        applySessionSnapshot(
          snapshot,
          attemptId,
          sessionBreakId,
          sessionIsManual,
          sessionCycleStartedAtMs,
          sessionCycleGeneration,
        );
      } catch {
        inferenceInFlight = false;
        runToken += 1;
        abortActiveRun();
        stopMediaAndLoop();
        clearActiveSessionTracking();
        session.abort(performance.now());
        cancelActiveAttempt(attemptId);
        setViewState("error", "姿态识别运行时出现异常，摄像头已关闭，请重试。");
        return;
      } finally {
        inferenceInFlight = false;
      }
    }

    if (currentRun === runToken && viewState === "active") {
      rafId = window.requestAnimationFrame(stepFrame);
    }
  };

  rafId = window.requestAnimationFrame(stepFrame);

  tickIntervalId = window.setInterval(() => {
    if (currentRun !== runToken || viewState !== "active" || !session) {
      return;
    }
    const snapshot = session.tick(performance.now());
    if (snapshot.status === "timed-out") {
      runToken += 1;
      abortActiveRun();
      stopMediaAndLoop();
      clearActiveSessionTracking();
      cancelActiveAttempt(attemptId);
      setViewState("error", "长时间未检测到有效动作进展，已自动超时并释放摄像头。");
    } else if (debugEnabled) {
      renderDebug(snapshot);
    }
  }, 1000);
}

function applySessionSnapshot(
  snapshot: SessionSnapshot,
  attemptId: string,
  sessionBreakId: string | null,
  sessionIsManual: boolean,
  sessionCycleStartedAtMs: number | null,
  sessionCycleGeneration: number | null,
): void {
  updateCounters(
    snapshot.reps,
    snapshot.targetReps,
    snapshot.progress,
    formatPhase(snapshot.phase),
  );
  hudGuidanceEl.textContent = formatSessionGuidance(
    snapshot.guidance,
    snapshot.neckWrite,
  );

  if (debugEnabled) {
    renderDebug(snapshot);
  }

  if (snapshot.status === "completed") {
    void handleSessionCompleted(
      snapshot,
      sessionBreakId,
      sessionIsManual,
      sessionCycleStartedAtMs,
      sessionCycleGeneration,
    );
  } else if (snapshot.status === "timed-out") {
    runToken += 1;
    abortActiveRun();
    stopMediaAndLoop();
    clearActiveSessionTracking();
    cancelActiveAttempt(attemptId);
    setViewState("error", "本次动作核验已超时，摄像头已自动关闭，请重试。");
  }
}

async function handleSessionCompleted(
  snapshot: SessionSnapshot,
  sessionBreakId: string | null,
  sessionIsManual: boolean,
  sessionCycleStartedAtMs: number | null,
  sessionCycleGeneration: number | null,
): Promise<void> {
  // Always stop camera and inference loop BEFORE chime, UI summary, or POST.
  clearActiveSessionTracking();
  currentAttemptId = null;
  currentSessionBreakId = null;
  runToken += 1;
  const completionRun = runToken;
  lastCompletionRun = completionRun;
  abortActiveRun();
  stopMediaAndLoop({ keepVoice: true });

  playCompletionChime();
  audioCoach.playComplete();

  const def = getExerciseDefinition(selectedExerciseId);
  const seconds = Math.max(1, Math.round(snapshot.elapsedMs / 1000));
  summaryTitleEl.textContent = `${def.name} · 已完成 ${snapshot.reps}/${snapshot.targetReps} 次`;
  summaryMetaEl.textContent = `本地用时 ${seconds} 秒 · 摄像头指示灯已熄灭。`;

  if (!sessionBreakId) {
    pendingRetryBreakId = null;
    pendingRetryIsManual = false;
    pendingRetryCycleStartedAtMs = null;
    pendingRetryCycleGeneration = null;
    retrySyncBtnEl.hidden = true;
    summaryNoteEl.textContent = "原型模式：未提供有效 breakId，本次仅在本地完成计数核验。";
    summaryNoteEl.dataset.tone = "muted";
    setViewState("completed");
    return;
  }

  pendingRetryBreakId = sessionBreakId;
  pendingRetryIsManual = sessionIsManual;
  pendingRetryCycleStartedAtMs = sessionIsManual ? sessionCycleStartedAtMs : null;
  pendingRetryCycleGeneration = sessionIsManual ? sessionCycleGeneration : null;
  setViewState("completed");
  await syncBreakCompletion(
    sessionBreakId,
    sessionIsManual,
    completionRun,
    sessionCycleStartedAtMs,
    sessionCycleGeneration,
  );
}

async function syncBreakCompletion(
  breakId: string,
  isManual: boolean,
  completionRun: number,
  expectedCycleStartedAtMs: number | null = null,
  expectedCycleGeneration: number | null = null,
): Promise<void> {
  retrySyncBtnEl.hidden = true;
  summaryNoteEl.textContent = "正在向本地服务发送完成信号...";
  summaryNoteEl.dataset.tone = "sky";

  const ctrl = new AbortController();
  const timerId = window.setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);

  try {
    const manualPayload: {
      breakId: string;
      expectedCycleStartedAtMs?: number;
      expectedCycleGeneration?: number;
    } = { breakId };
    if (
      expectedCycleStartedAtMs !== null &&
      Number.isFinite(expectedCycleStartedAtMs)
    ) {
      manualPayload.expectedCycleStartedAtMs = expectedCycleStartedAtMs;
    }
    if (
      expectedCycleGeneration !== null &&
      Number.isInteger(expectedCycleGeneration) &&
      expectedCycleGeneration >= 0
    ) {
      manualPayload.expectedCycleGeneration = expectedCycleGeneration;
    }

    const response = isManual
      ? await fetch("/api/breaks/manual-complete", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(manualPayload),
          signal: ctrl.signal,
        })
      : await fetch(`/api/breaks/${encodeURIComponent(breakId)}/complete`, {
          method: "POST",
          signal: ctrl.signal,
        });

    if (completionRun !== runToken) {
      return;
    }

    if (!isManual && response.status === 409) {
      pendingRetryBreakId = null;
      pendingRetryIsManual = false;
      pendingRetryCycleStartedAtMs = null;
      pendingRetryCycleGeneration = null;
      retrySyncBtnEl.hidden = true;
      summaryNoteEl.textContent = "该核销编号已失效或不是当前待完成休息";
      summaryNoteEl.dataset.tone = "amber";
      return;
    }

    if (!response.ok) {
      if (isManual) {
        pendingRetryBreakId = breakId;
        pendingRetryIsManual = true;
        pendingRetryCycleStartedAtMs = expectedCycleStartedAtMs;
        pendingRetryCycleGeneration = expectedCycleGeneration;
        summaryNoteEl.textContent = `本地运动已完成；打卡同步返回 HTTP ${response.status}，可点击「重试核销」。`;
        summaryNoteEl.dataset.tone = "amber";
        retrySyncBtnEl.hidden = false;
      } else {
        summaryNoteEl.textContent = `本地核验已完成；完成信号返回 HTTP ${response.status}（不影响本次运动记录）。`;
        summaryNoteEl.dataset.tone = "amber";
        if (response.status >= 500) {
          retrySyncBtnEl.hidden = false;
        }
      }
      return;
    }

    const result = (await response.json()) as {
      ok?: boolean;
      alreadyCompleted?: boolean;
      completedAt?: string;
      phase?: string;
      resetCycle?: boolean;
    };
    if (completionRun !== runToken) {
      return;
    }
    if (result.ok) {
      pendingRetryBreakId = null;
      pendingRetryIsManual = false;
      pendingRetryCycleStartedAtMs = null;
      pendingRetryCycleGeneration = null;
      retrySyncBtnEl.hidden = true;
      if (isManual) {
        if (result.alreadyCompleted) {
          summaryNoteEl.textContent = "本次主动运动已记录完成。";
        } else if (result.resetCycle === false) {
          summaryNoteEl.textContent =
            "已完成主动运动打卡（已独立记录，未影响当前进行中的提醒周期）。";
        } else {
          summaryNoteEl.textContent = "已完成主动运动打卡，本轮进度与提醒计时已重置。";
        }
      } else {
        summaryNoteEl.textContent = result.alreadyCompleted
          ? `breakId ${breakId} 已核销（幂等确认）。`
          : `breakId ${breakId} 核销信号已确认。`;
      }
      summaryNoteEl.dataset.tone = "mint";
      if (daemonMode) {
        if (!isManual && activeBreakId === breakId) {
          daemonPhase = typeof result.phase === "string" ? result.phase : "COOLDOWN";
          daemonPercent = 0;
          activeBreakId = null;
          staleUrlNotice = null;
          updateModeBadge();
          updateDaemonStatusBadge();
          updateSnoozeButtonVisibility();
        }
        void refreshDaemonStatus(STATUS_TIMEOUT_MS);
      }
    } else {
      summaryNoteEl.textContent = "本地核验已完成；本地确认响应异常，但不影响本次运动。";
      summaryNoteEl.dataset.tone = "amber";
      retrySyncBtnEl.hidden = false;
    }
  } catch {
    if (completionRun !== runToken) {
      return;
    }
    if (isManual) {
      pendingRetryBreakId = breakId;
      pendingRetryIsManual = true;
      pendingRetryCycleStartedAtMs = expectedCycleStartedAtMs;
      pendingRetryCycleGeneration = expectedCycleGeneration;
    }
    summaryNoteEl.textContent =
      "本地核验已完成；无法连接本地核销接口或请求超时，可点击「重试核销」。";
    summaryNoteEl.dataset.tone = "amber";
    retrySyncBtnEl.hidden = false;
  } finally {
    window.clearTimeout(timerId);
  }
}

async function handleRetrySyncClick(): Promise<void> {
  if (!pendingRetryBreakId || viewState !== "completed") {
    return;
  }
  retrySyncBtnEl.disabled = true;
  try {
    await syncBreakCompletion(
      pendingRetryBreakId,
      pendingRetryIsManual,
      lastCompletionRun,
      pendingRetryIsManual ? pendingRetryCycleStartedAtMs : null,
      pendingRetryIsManual ? pendingRetryCycleGeneration : null,
    );
  } finally {
    retrySyncBtnEl.disabled = false;
  }
}

async function handleSnoozeClick(): Promise<void> {
  if (snoozeInFlight) {
    return;
  }

  const targetBreakId = currentSessionBreakId ?? activeBreakId;
  if (targetBreakId === null) {
    return;
  }

  const stoppedAttempt =
    currentAttemptId !== null
      ? { breakId: targetBreakId, attemptId: currentAttemptId }
      : null;

  snoozeInFlight = true;
  snoozeBtnEl.disabled = true;
  startBtnEl.disabled = true;

  const wasBusy = viewState === "preparing" || viewState === "active";
  clearActiveSessionTracking();
  currentAttemptId = null;
  currentSessionBreakId = null;
  runToken += 1;
  const snoozeRun = runToken;
  abortActiveRun();
  stopMediaAndLoop();
  if (session) {
    session.abort(performance.now());
  }
  if (wasBusy) {
    setViewState("idle", "正在推迟提醒...");
  }

  const ctrl = new AbortController();
  const timerId = window.setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);

  try {
    const response = await fetch("/api/snooze", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        breakId: targetBreakId,
        ...(stoppedAttempt !== null ? { attemptId: stoppedAttempt.attemptId } : {}),
      }),
      signal: ctrl.signal,
    });

    if (snoozeRun !== runToken) {
      if (!response.ok && stoppedAttempt !== null) {
        sendBreakCancel(stoppedAttempt.breakId, stoppedAttempt.attemptId);
      }
      return;
    }

    const result = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      snoozedUntilMs?: number | null;
      phase?: string;
      snoozedCount?: number;
      error?: string;
    };

    if (snoozeRun !== runToken) {
      if ((!response.ok || !result.ok) && stoppedAttempt !== null) {
        sendBreakCancel(stoppedAttempt.breakId, stoppedAttempt.attemptId);
      }
      return;
    }

    if (response.ok && result.ok) {
      daemonPhase = typeof result.phase === "string" ? result.phase : "SNOOZED";
      if (
        typeof result.snoozedCount === "number" &&
        Number.isInteger(result.snoozedCount) &&
        result.snoozedCount >= 0
      ) {
        daemonSnoozeCount = result.snoozedCount;
      } else if (daemonSnoozeCount !== null) {
        daemonSnoozeCount += 1;
      }
      updateDaemonStatusBadge();
      const untilText =
        typeof result.snoozedUntilMs === "number" && Number.isFinite(result.snoozedUntilMs)
          ? `（预计 ${new Date(result.snoozedUntilMs).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })} 再次提醒）`
          : "";
      setViewState(
        "idle",
        `已推迟提醒${untilText}，摄像头已保持关闭。仍可随时手动开始动作。`,
      );
      return;
    }

    if (stoppedAttempt !== null) {
      sendBreakCancel(stoppedAttempt.breakId, stoppedAttempt.attemptId);
    }

    const errorDetail =
      typeof result.error === "string" && result.error.length > 0
        ? result.error
        : `HTTP ${response.status}`;
    if (wasBusy) {
      setViewState("error", `稍后提醒请求未成功：${errorDetail}`);
    } else {
      stageDescEl.textContent = `稍后提醒请求未成功：${errorDetail}`;
    }
  } catch {
    if (stoppedAttempt !== null) {
      sendBreakCancel(stoppedAttempt.breakId, stoppedAttempt.attemptId);
    }
    if (snoozeRun !== runToken) {
      return;
    }
    const msg = "稍后提醒请求超时或无法连接本地服务，请稍后重试。";
    if (wasBusy) {
      setViewState("error", msg);
    } else {
      stageDescEl.textContent = msg;
    }
  } finally {
    window.clearTimeout(timerId);
    snoozeInFlight = false;
    const busy = viewState === "preparing" || viewState === "active";
    snoozeBtnEl.disabled = false;
    startBtnEl.disabled = busy;
    updateSnoozeButtonVisibility();
  }
}

function cancelActiveSession(message: string): void {
  const wasBusy = viewState === "preparing" || viewState === "active";
  runToken += 1;
  abortActiveRun();
  stopMediaAndLoop();
  clearActiveSessionTracking();
  if (session) {
    session.abort(performance.now());
  }
  if (wasBusy) {
    cancelActiveAttempt();
  } else {
    currentAttemptId = null;
    currentSessionBreakId = null;
  }
  setViewState("idle", message);
}

function pauseForVisibilityLoss(): void {
  const wasBusy = viewState === "preparing" || viewState === "active";
  runToken += 1;
  abortActiveRun();
  stopMediaAndLoop();
  clearActiveSessionTracking();
  if (session) {
    session.abort(performance.now());
  }
  if (wasBusy) {
    cancelActiveAttempt();
  } else {
    currentAttemptId = null;
    currentSessionBreakId = null;
  }
  setViewState(
    "paused",
    "检测到标签页切换或最小化，已立即关闭摄像头并停止识别。切回后请手动点击重新开始。",
  );
}

function stopMediaAndLoop(options?: { keepVoice?: boolean }): void {
  if (rafId !== null) {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (tickIntervalId !== null) {
    window.clearInterval(tickIntervalId);
    tickIntervalId = null;
  }
  if (cameraHandle) {
    cameraHandle.stop();
    cameraHandle = null;
  }
  audioCoach.stopBgm();
  if (!options?.keepVoice) {
    audioCoach.stopVoice();
  }
  resetNeckWriteOverlayVisualState(neckOverlayVisualState);
  clearPoseOverlay(canvasEl);
}

function renderDebug(snapshot: SessionSnapshot): void {
  const metricPairs = Object.entries(snapshot.metrics)
    .map(([k, v]) => `${k}=${Number.isFinite(v) ? v.toFixed(3) : String(v)}`)
    .join("  ");

  const lines = [
    `delegate=${activeDelegate}  fps=${estimatedFps.toFixed(1)}`,
    `phase=${snapshot.phase}  gate=${snapshot.gateOk}  progress=${snapshot.progress.toFixed(2)}`,
    `reps=${snapshot.reps}/${snapshot.targetReps}  elapsed=${Math.round(snapshot.elapsedMs)}ms`,
    metricPairs || "(no metrics)",
  ];
  if (snapshot.neckWrite) {
    lines.push(
      `sectors=[${snapshot.neckWrite.visitedSectors.join(",")}]  strokes=[${snapshot.neckWrite.completedStrokes.join(",")}]  next=${snapshot.neckWrite.nextSector ?? "-"}`,
    );
  }
  debugTextEl.textContent = lines.join("\n");
}

init();
