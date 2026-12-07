import { StudioAudioCoach } from "./audio.js";
import { initAuthorModal } from "./author-modal.js";
import { initBilibiliContainerInsets } from "./bilibili-container.js";
import {
  CameraCancelledError,
  type CameraFacingMode,
  CameraStartError,
  type CameraSessionHandle,
  normalizeCameraPermissionState,
  queryCameraPermissionState,
  resolveEffectiveFacingMode,
  shouldAutoStartOnExerciseSelect,
  startCamera,
} from "./camera.js";
import {
  playCompletionChime,
  playEnergyBlast,
  playPunchImpact,
  playStepChime,
  playSwishSound,
} from "./chime.js";
import { isRepVoiceMilestone } from "./voice-clips.js";
import {
  EXERCISE_CATALOG,
  type ExerciseDefinition,
  getExerciseDefinition,
  getNextExerciseDefinition,
  resolveExerciseIdFromQuery,
} from "./exercises/catalog.js";
import type { ExerciseId } from "./exercises/types.js";
import {
  formatGuidance,
  formatPhase,
  formatSessionGuidance,
  resolveExerciseVisualTone,
} from "./hud.js";
import {
  type Locale,
  type UiCopyKey,
  applyDomTranslations,
  initLocale,
  normalizeLocale,
  onLocaleChange,
  setLocale,
  t,
} from "./i18n.js";
import {
  getExerciseGroupCopy,
  getLocalizedExercise,
} from "./i18n-exercises.js";
import {
  clearPoseOverlay,
  createExerciseOverlayVisualState,
  createNeckWriteOverlayVisualState,
  drawPoseOverlay,
  resetExerciseOverlayVisualState,
  resetNeckWriteOverlayVisualState,
  updateExerciseOverlayVisualState,
  updateNeckWriteOverlayVisualState,
} from "./overlay.js";
import {
  type PosePreloadProgress,
  closeCachedPoseLandmarker,
  detectPoseForVideo,
  getPoseLandmarker,
  getStudioRuntimeMode,
  isPoseLandmarkerReady,
  preloadPoseLandmarker,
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
const DEFAULT_INTERVAL_MINUTES = 30;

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
  presenceMode?: "native" | "manual-fallback";
  presenceReason?: string | null;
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
const cameraCardEl = document.querySelector<HTMLDivElement>(".camera-card");
const stagePlaceholderEl = mustGetElement<HTMLDivElement>("stage-placeholder");
const stageBadgeEl = mustGetElement<HTMLSpanElement>("stage-badge");
const stageTitleEl = mustGetElement<HTMLHeadingElement>("stage-title");
const stageDescEl = mustGetElement<HTMLParagraphElement>("stage-desc");
const stagePreloadEl = optionalGetElement<HTMLDivElement>("stage-preload");
const stagePreloadFillEl = optionalGetElement<HTMLDivElement>("stage-preload-fill");
const stagePreloadTextEl = optionalGetElement<HTMLParagraphElement>("stage-preload-text");
const hudBannerEl = mustGetElement<HTMLDivElement>("hud-banner");
const hudGuidanceEl = mustGetElement<HTMLParagraphElement>("hud-guidance");
const mobileLiveHudEl = optionalGetElement<HTMLDivElement>("mobile-live-hud");
const mobileLiveExerciseEl = optionalGetElement<HTMLSpanElement>("mobile-live-exercise");
const mobileLiveRepsEl = optionalGetElement<HTMLSpanElement>("mobile-live-reps");
const stageDemoCardEl = optionalGetElement<HTMLElement>("stage-demo-card");
const staticHomeLinkEl = optionalGetElement<HTMLAnchorElement>("static-home-link");
const langSelectEl = optionalGetElement<HTMLSelectElement>("lang-select");
const cameraFlipBtnEl = optionalGetElement<HTMLButtonElement>("camera-flip-btn");
const daemonStatusBadgeEl = mustGetElement<HTMLSpanElement>("daemon-status-badge");
const modeBadgeEl = mustGetElement<HTMLSpanElement>("mode-badge");
const bgmToggleBtnEl = optionalGetElement<HTMLButtonElement>("bgm-toggle-btn");
const voiceToggleBtnEl = optionalGetElement<HTMLButtonElement>("voice-toggle-btn");
const mobileGameSwitchBtnEl = optionalGetElement<HTMLButtonElement>("mobile-game-switch-btn");
const exercisePanelEl = optionalGetElement<HTMLElement>("exercise-panel");
const exerciseListEl = mustGetElement<HTMLDivElement>("exercise-list");
const exerciseSelectorHintEl = optionalGetElement<HTMLSpanElement>("exercise-selector-hint");
const exerciseModalBackdropEl = optionalGetElement<HTMLDivElement>("exercise-modal");
const exerciseModalCardEl = optionalGetElement<HTMLDivElement>("exercise-modal-card");
const exerciseModalCloseBtnEl = optionalGetElement<HTMLButtonElement>("exercise-modal-close");
const exerciseModalHintEl = optionalGetElement<HTMLSpanElement>("exercise-modal-hint");
const exerciseModalBodyEl = optionalGetElement<HTMLDivElement>("exercise-modal-body");
const exerciseStepsEl = mustGetElement<HTMLOListElement>("exercise-steps");
const framingHintEl = mustGetElement<HTMLParagraphElement>("framing-hint");
const repCountEl = mustGetElement<HTMLSpanElement>("rep-count");
const repTargetEl = mustGetElement<HTMLSpanElement>("rep-target");
const phaseBadgeEl = mustGetElement<HTMLSpanElement>("phase-badge");
const progressFillEl = mustGetElement<HTMLDivElement>("progress-fill");
const stageActionsEl = optionalGetElement<HTMLDivElement>("stage-actions");
const startBtnEl = mustGetElement<HTMLButtonElement>("start-btn");
const nextExerciseBtnEl = optionalGetElement<HTMLButtonElement>("next-exercise-btn");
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

const studioRuntimeMode = getStudioRuntimeMode();
const isBilibiliToy = studioRuntimeMode === "bilibili-toy";
const usesToyCamera = isBilibiliToy && window.parent !== window;
const isStaticRuntime = studioRuntimeMode === "static" || isBilibiliToy;
const showStaticHomeLink = studioRuntimeMode === "static";
const searchParams = new URLSearchParams(window.location.search);
const rawBreakId = searchParams.get("breakId");
const urlBreakId: string | null =
  !isStaticRuntime && rawBreakId !== null && BREAK_ID_PATTERN.test(rawBreakId)
    ? rawBreakId
    : null;
let activeBreakId: string | null = urlBreakId;
const debugEnabled = searchParams.get("debug") === "1";

let viewState: StudioViewState = "idle";
let selectedExerciseId: ExerciseId = resolveExerciseIdFromQuery(
  searchParams.get("exercise"),
);
let cameraFacingMode: CameraFacingMode = "user";
let cameraFlipInFlight = false;
let cameraPermissionGranted = false;
let pendingAutoStartAfterPreload = false;
let wakeLockSentinel: WakeLockSentinel | null = null;
let wakeLockRequestSeq = 0;
let runToken = 0;
let activeRunAbort: AbortController | null = null;
let cameraHandle: CameraSessionHandle | null = null;
let session: ExerciseSession | null = null;
const audioCoach = new StudioAudioCoach();
const neckOverlayVisualState = createNeckWriteOverlayVisualState();
const exerciseOverlayVisualState = createExerciseOverlayVisualState();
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
let daemonTriggerMode: TriggerMode = "interval";
let daemonIntervalMinutes: number | null = DEFAULT_INTERVAL_MINUTES;
let daemonIntervalRemainingMs: number | null = null;
let daemonPresenceMode: "native" | "manual-fallback" | null = null;
let draftTriggerMode: TriggerMode = "interval";
let draftIntervalMinutes = String(DEFAULT_INTERVAL_MINUTES);
let scheduleDirty = false;
let settingsSaving = false;
let scheduleFeedbackText = "";
let scheduleFeedbackTone: "neutral" | "success" | "error" = "neutral";
let staleUrlNotice:
  | { kind: "replaced"; breakId: string }
  | { kind: "expired" }
  | null = null;
let hasCustomIdleDesc = false;
let lastSessionSnapshot: SessionSnapshot | null = null;
let lastCompletedSummary: {
  exerciseId: ExerciseId;
  reps: number;
  targetReps: number;
  seconds: number;
} | null = null;
let lastSummaryNoteState: {
  key: UiCopyKey;
  vars?: Readonly<Record<string, string | number>>;
} | null = null;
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

type PreloadStatus = "loading" | "ready" | "failed";
let preloadStatus: PreloadStatus = "loading";
let preloadProgress: PosePreloadProgress = {
  stage: "engine",
  progress: 0.04,
};
let preloadSeq = 0;
let pendingIdleNotice: string | undefined;
let exerciseModalOpen = false;
let lastExerciseModalFocusEl: HTMLElement | null = null;
let disposeBilibiliContainerInsets: (() => void) | null = null;

function isTriggerMode(value: unknown): value is TriggerMode {
  return value === "token" || value === "interval" || value === "hybrid";
}

function getStaleUrlNoticeText(): string | null {
  if (!staleUrlNotice) {
    return null;
  }
  if (staleUrlNotice.kind === "replaced") {
    return t("msg.staleReplaced", { breakId: staleUrlNotice.breakId });
  }
  return t("msg.staleExpired");
}

function setSummaryNote(
  key: UiCopyKey | null,
  vars?: Readonly<Record<string, string | number>>,
): void {
  if (!key) {
    lastSummaryNoteState = null;
    summaryNoteEl.textContent = "";
    return;
  }
  lastSummaryNoteState = vars ? { key, vars } : { key };
  summaryNoteEl.textContent = t(key, vars);
}

function getIdleStartButtonLabel(): string {
  if (daemonMode && activeBreakId === null) {
    return t("btn.startProactive");
  }
  return cameraPermissionGranted ? t("btn.startReady") : t("btn.startVerify");
}

function updateStartButtonIdleLabel(): void {
  if (viewState === "idle" && preloadStatus === "ready") {
    startBtnEl.textContent = getIdleStartButtonLabel();
  }
}

function setCameraPermissionGranted(granted: boolean): void {
  if (cameraPermissionGranted === granted) {
    return;
  }
  cameraPermissionGranted = granted;
  if (!granted) {
    pendingAutoStartAfterPreload = false;
  }
  updateStartButtonIdleLabel();
  if (viewState === "idle" && preloadStatus === "ready" && !hasCustomIdleDesc) {
    stageDescEl.textContent = buildIdleDescription();
  }
}

async function initCameraPermissionTracking(): Promise<void> {
  const result = await queryCameraPermissionState();
  if (result.state === "granted") {
    setCameraPermissionGranted(true);
  } else if (result.state === "denied") {
    setCameraPermissionGranted(false);
  }
  if (result.status) {
    const status = result.status;
    status.onchange = () => {
      const nextState = normalizeCameraPermissionState(status.state);
      if (nextState === "granted") {
        setCameraPermissionGranted(true);
      } else if (nextState === "denied" || nextState === "prompt") {
        setCameraPermissionGranted(false);
      }
    };
  }
}

function updateModeBadge(): void {
  if (isStaticRuntime) {
    modeBadgeEl.hidden = true;
    modeBadgeEl.textContent = "";
    modeBadgeEl.classList.remove("badge-break");
    modeBadgeEl.title = "";
    return;
  }
  const staleText = getStaleUrlNoticeText();
  if (staleText !== null) {
    modeBadgeEl.hidden = false;
    if (activeBreakId) {
      modeBadgeEl.textContent = t("mode.staleWithActive", {
        breakId: activeBreakId,
      });
      modeBadgeEl.classList.add("badge-break");
    } else {
      modeBadgeEl.textContent = t("mode.staleLocalOnly");
      modeBadgeEl.classList.remove("badge-break");
    }
    modeBadgeEl.title = staleText;
  } else if (activeBreakId) {
    modeBadgeEl.hidden = false;
    modeBadgeEl.textContent = t("mode.activeBreak", { breakId: activeBreakId });
    modeBadgeEl.classList.add("badge-break");
    modeBadgeEl.title = "";
  } else if (rawBreakId !== null) {
    modeBadgeEl.hidden = false;
    modeBadgeEl.textContent = t("mode.invalidBreak");
    modeBadgeEl.classList.remove("badge-break");
    modeBadgeEl.title = "";
  } else if (daemonMode) {
    modeBadgeEl.hidden = false;
    modeBadgeEl.textContent = t("mode.daemonConnected");
    modeBadgeEl.classList.remove("badge-break");
    modeBadgeEl.title = "";
  } else {
    modeBadgeEl.hidden = true;
    modeBadgeEl.textContent = "";
    modeBadgeEl.classList.remove("badge-break");
    modeBadgeEl.title = "";
  }
}

function formatRemainingMinutesLabel(ms: number): string {
  if (ms <= 0) {
    return t("daemon.dueNow");
  }
  if (ms < 60_000) {
    return t("daemon.lessThanMin");
  }
  const mins = Math.ceil(ms / 60_000);
  return t("daemon.remainingMins", { mins });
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
      const remaining =
        daemonIntervalRemainingMs !== null
          ? formatRemainingMinutesLabel(daemonIntervalRemainingMs)
          : t("daemon.timing");
      daemonStatusBadgeEl.textContent = t("daemon.intervalStatus", { remaining });
    } else if (daemonTriggerMode === "hybrid") {
      const remaining =
        daemonIntervalRemainingMs !== null
          ? ` · ${formatRemainingMinutesLabel(daemonIntervalRemainingMs)}`
          : "";
      daemonStatusBadgeEl.textContent = t("daemon.hybridStatus", {
        pct: pctText,
        remaining,
      });
    } else {
      daemonStatusBadgeEl.textContent = t("daemon.tokenStatus", { pct: pctText });
    }
  } else if (phaseText === "COOLDOWN") {
    if (daemonTriggerMode === "hybrid" && daemonIntervalRemainingMs !== null) {
      daemonStatusBadgeEl.textContent =
        daemonIntervalRemainingMs <= 0
          ? t("daemon.cooldownDue")
          : t("daemon.cooldownInterval", {
              remaining: formatRemainingMinutesLabel(daemonIntervalRemainingMs),
            });
    } else if (
      daemonTriggerMode === "interval" &&
      daemonIntervalRemainingMs !== null
    ) {
      daemonStatusBadgeEl.textContent = t("daemon.cooldownSimple", {
        remaining: formatRemainingMinutesLabel(daemonIntervalRemainingMs),
      });
    } else {
      daemonStatusBadgeEl.textContent =
        pctRounded !== null ? `COOLDOWN · ${pctRounded}%` : "COOLDOWN";
    }
  } else if (phaseText === "DUE") {
    daemonStatusBadgeEl.textContent =
      daemonTriggerMode === "interval"
        ? t("daemon.dueInterval")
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
      ? t("btn.snoozeMinutes", { minutes: daemonSnoozeMinutes })
      : t("btn.snooze");
  const canSnooze =
    daemonMode &&
    activeBreakId !== null &&
    viewState !== "completed" &&
    (daemonPhase === "DUE" ||
      daemonPhase === "EXERCISING" ||
      daemonPhase === "SNOOZED");
  snoozeBtnEl.hidden = !canSnooze;
}

function updateNextExerciseButton(): void {
  if (!nextExerciseBtnEl) {
    return;
  }
  const showNext = viewState === "completed" && EXERCISE_CATALOG.length > 1;
  nextExerciseBtnEl.hidden = !showNext;
  nextExerciseBtnEl.disabled = snoozeInFlight || !showNext;
  if (stageActionsEl) {
    stageActionsEl.classList.toggle("has-next-action", showNext);
  }
  if (showNext) {
    const nextDef = getNextExerciseDefinition(selectedExerciseId);
    const nextLoc = getLocalizedExercise(nextDef.id);
    nextExerciseBtnEl.textContent = t("btn.nextExercise", {
      name: nextLoc.name,
    });
    nextExerciseBtnEl.title = t("btn.nextExerciseTitle", {
      name: nextLoc.name,
    });
  }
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
  const note =
    daemonPresenceMode === "manual-fallback" ? t("schedule.fallbackNote") : "";
  if (daemonTriggerMode === "interval") {
    return daemonIntervalMinutes !== null
      ? t("schedule.currentInterval", { minutes: daemonIntervalMinutes, note })
      : t("schedule.currentIntervalPlain", { note });
  }
  if (daemonTriggerMode === "hybrid") {
    return daemonIntervalMinutes !== null
      ? t("schedule.currentHybrid", { minutes: daemonIntervalMinutes, note })
      : t("schedule.currentHybridPlain", { note });
  }
  return t("schedule.currentToken", { note });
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
    saveScheduleBtnEl.textContent = settingsSaving
      ? t("btn.applyingSchedule")
      : t("btn.applySchedule");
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
  const loc = getLocalizedExercise(selectedExerciseId);
  const baseDesc = t(
    cameraPermissionGranted ? "stage.idleDescGranted" : "stage.idleDesc",
    {
      btn: getIdleStartButtonLabel(),
      hint: loc.framingHint,
    },
  );
  const staleText = getStaleUrlNoticeText();
  return staleText !== null ? `${staleText} ${baseDesc}` : baseDesc;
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
    daemonTriggerMode = "interval";
    daemonIntervalMinutes = DEFAULT_INTERVAL_MINUTES;
    daemonIntervalRemainingMs = null;
    daemonPresenceMode = null;
    draftTriggerMode = "interval";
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
    if (viewState === "idle" && preloadStatus === "ready") {
      stageDescEl.textContent = buildIdleDescription();
    } else if (viewState === "paused") {
      stageDescEl.textContent = t("msg.tabHidden");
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

  daemonPresenceMode =
    status.presenceMode === "native" || status.presenceMode === "manual-fallback"
      ? status.presenceMode
      : null;

  applyDaemonScheduleFields(status);

  const serverBreakId =
    typeof status.activeBreakId === "string" &&
    BREAK_ID_PATTERN.test(status.activeBreakId)
      ? status.activeBreakId
      : null;

  if (urlBreakId !== null && serverBreakId !== urlBreakId) {
    if (serverBreakId !== null) {
      activeBreakId = serverBreakId;
      staleUrlNotice = { kind: "replaced", breakId: serverBreakId };
    } else {
      activeBreakId = null;
      staleUrlNotice = { kind: "expired" };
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

  const staleText = getStaleUrlNoticeText();
  if (
    viewState === "idle" &&
    preloadStatus === "ready" &&
    (!hasCustomIdleDesc || staleText !== null)
  ) {
    stageDescEl.textContent = buildIdleDescription();
  } else if (viewState === "paused" && staleText !== null) {
    stageDescEl.textContent = `${staleText} ${t("msg.tabHidden")}`;
  }

  return true;
}

async function refreshDaemonStatus(
  timeoutMs = PRE_START_STATUS_TIMEOUT_MS,
  parentSignal?: AbortSignal,
  options: { allowDuringPreparing?: boolean } = {},
): Promise<boolean> {
  if (isStaticRuntime) {
    return false;
  }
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
  if (isStaticRuntime || !daemonMode || !breakId || !attemptId) {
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
  if (isStaticRuntime || !daemonMode || !breakId || !attemptId) {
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
  if (isStaticRuntime || !daemonMode || settingsSaving) {
    return;
  }

  let nextIntervalMinutes: number | null = null;
  if (draftTriggerMode !== "token") {
    const parsed = parseIntervalMinutes(draftIntervalMinutes);
    if (parsed === null) {
      scheduleFeedbackText = t("schedule.invalidMinutes");
      scheduleFeedbackTone = "error";
      renderScheduleControls();
      return;
    }
    nextIntervalMinutes = parsed;
    draftIntervalMinutes = String(parsed);
  }

  settingsSaving = true;
  scheduleFeedbackText = t("schedule.saving");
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
      scheduleFeedbackText = t("schedule.saveFailed", { error: errMsg });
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

    const effectiveMinutes =
      daemonIntervalMinutes ?? nextIntervalMinutes ?? DEFAULT_INTERVAL_MINUTES;
    scheduleFeedbackText =
      daemonTriggerMode === "token"
        ? t("schedule.savedToken")
        : daemonTriggerMode === "hybrid"
          ? t("schedule.savedHybrid", { minutes: effectiveMinutes })
          : t("schedule.savedInterval", { minutes: effectiveMinutes });
    scheduleFeedbackTone = "success";
  } catch {
    scheduleDirty = true;
    scheduleFeedbackText = t("schedule.saveTimeout");
    scheduleFeedbackTone = "error";
  } finally {
    window.clearTimeout(timerId);
    settingsSaving = false;
    renderScheduleControls();
  }
}

async function acquireWakeLock(): Promise<void> {
  if (viewState !== "active" || document.hidden) {
    return;
  }
  const nav = navigator as Navigator & {
    wakeLock?: { request(type: "screen"): Promise<WakeLockSentinel> };
  };
  if (!nav.wakeLock || typeof nav.wakeLock.request !== "function") {
    return;
  }
  const seq = ++wakeLockRequestSeq;
  try {
    const sentinel = await nav.wakeLock.request("screen");
    if (seq !== wakeLockRequestSeq || viewState !== "active" || document.hidden) {
      void sentinel.release().catch(() => undefined);
      return;
    }
    if (wakeLockSentinel && wakeLockSentinel !== sentinel) {
      void wakeLockSentinel.release().catch(() => undefined);
    }
    wakeLockSentinel = sentinel;
    sentinel.addEventListener(
      "release",
      () => {
        if (wakeLockSentinel === sentinel) {
          wakeLockSentinel = null;
        }
      },
      { once: true },
    );
  } catch {
    // Screen Wake Lock is strictly best-effort.
  }
}

function releaseWakeLock(): void {
  wakeLockRequestSeq += 1;
  if (!wakeLockSentinel) {
    return;
  }
  const sentinel = wakeLockSentinel;
  wakeLockSentinel = null;
  void sentinel.release().catch(() => undefined);
}

function updateCameraAspectFromVideo(): void {
  if (!cameraCardEl) {
    return;
  }
  if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
    const rawAspect = videoEl.videoWidth / videoEl.videoHeight;
    const clamped = Math.max(0.56, Math.min(1.78, rawAspect));
    cameraCardEl.style.setProperty("--camera-aspect", clamped.toFixed(4));
  }
}

function resetCameraAspect(): void {
  cameraCardEl?.style.removeProperty("--camera-aspect");
}

function applyCameraFacingVisuals(): void {
  videoEl.classList.toggle("is-unmirrored", cameraFacingMode === "environment");
  updateCameraFlipButton();
}

function updateCameraFlipButton(): void {
  if (!cameraFlipBtnEl) {
    return;
  }
  const isRear = cameraFacingMode === "environment";
  cameraFlipBtnEl.textContent = isRear
    ? t("topbar.flipRear")
    : t("topbar.flipFront");
  cameraFlipBtnEl.classList.toggle("is-on", isRear);
  cameraFlipBtnEl.setAttribute("aria-pressed", isRear ? "true" : "false");
  cameraFlipBtnEl.disabled =
    cameraFlipInFlight || viewState === "preparing" || snoozeInFlight;
}

async function refreshCameraFlipAvailability(): Promise<void> {
  if (!cameraFlipBtnEl) {
    return;
  }
  const isCoarsePointer =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  let videoInputCount = 0;
  try {
    if (navigator.mediaDevices?.enumerateDevices) {
      const devices = await navigator.mediaDevices.enumerateDevices();
      videoInputCount = devices.filter((d) => d.kind === "videoinput").length;
    }
  } catch {
    // Ignore device enumeration errors.
  }
  cameraFlipBtnEl.hidden = !(isCoarsePointer || videoInputCount > 1);
  updateCameraFlipButton();
}

function buildOnTrackEndedHandler(
  currentRun: number,
  attemptId: string,
): () => void {
  return () => {
    if (currentRun !== runToken) {
      return;
    }
    const wasActive = viewState === "active";
    runToken += 1;
    abortActiveRun();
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
    setViewState("error", t("msg.cameraDisconnected"));
  };
}

async function toggleCameraFacingMode(): Promise<void> {
  if (cameraFlipInFlight || viewState === "preparing" || snoozeInFlight) {
    return;
  }
  const nextFacingMode: CameraFacingMode =
    cameraFacingMode === "user" ? "environment" : "user";

  if (viewState !== "active") {
    cameraFacingMode = nextFacingMode;
    applyCameraFacingVisuals();
    return;
  }

  cameraFlipInFlight = true;
  updateCameraFlipButton();

  const currentRun = runToken;
  const attemptIdForRun = currentAttemptId ?? createAttemptId(currentRun);
  const runSignal = activeRunAbort?.signal;
  const swapAbort = new AbortController();
  const onRunAbort = () => swapAbort.abort();
  if (runSignal) {
    if (runSignal.aborted) {
      swapAbort.abort();
    } else {
      runSignal.addEventListener("abort", onRunAbort, { once: true });
    }
  }

  const prevCamera = cameraHandle;
  cameraHandle = null;
  prevCamera?.stop();
  lastVideoTime = -1;
  clearPoseOverlay(canvasEl);

  try {
    const nextCam = await startCamera({
      video: videoEl,
      facingMode: nextFacingMode,
      useToySdk: usesToyCamera,
      isCancelled: () =>
        currentRun !== runToken || swapAbort.signal.aborted || document.hidden,
      signal: swapAbort.signal,
      onTrackEnded: buildOnTrackEndedHandler(currentRun, attemptIdForRun),
    });

    if (
      currentRun !== runToken ||
      viewState !== "active" ||
      swapAbort.signal.aborted ||
      document.hidden
    ) {
      nextCam.stop();
      return;
    }

    cameraHandle = nextCam;
    cameraFacingMode = resolveEffectiveFacingMode(nextCam.stream, nextFacingMode);
    applyCameraFacingVisuals();
    updateCameraAspectFromVideo();
    clearPoseOverlay(canvasEl);
    void refreshCameraFlipAvailability();
  } catch (error: unknown) {
    if (currentRun !== runToken) {
      return;
    }
    if (error instanceof CameraCancelledError) {
      if (document.hidden && viewState === "active") {
        pauseForVisibilityLoss();
      }
      return;
    }
    runToken += 1;
    abortActiveRun();
    stopMediaAndLoop();
    clearActiveSessionTracking();
    if (session) {
      session.abort(performance.now());
    }
    cancelActiveAttempt(attemptIdForRun);
    if (error instanceof CameraStartError && error.permissionDenied) {
      setCameraPermissionGranted(false);
    }
    const message =
      error instanceof CameraStartError
        ? error.message
        : t("msg.flipFailed");
    setViewState("error", message);
  } finally {
    runSignal?.removeEventListener("abort", onRunAbort);
    cameraFlipInFlight = false;
    updateCameraFlipButton();
  }
}

function applyLocaleToUi(locale: Locale): void {
  if (langSelectEl && langSelectEl.value !== locale) {
    langSelectEl.value = locale;
  }
  applyDomTranslations(document, locale);
  updateModeBadge();
  updateDaemonStatusBadge();
  updateSnoozeButtonVisibility();
  renderScheduleControls();
  updateCameraFlipButton();
  renderAudioToggleButtons();
  renderExerciseSelector();
  syncExerciseSelectorHint();

  const def = getExerciseDefinition(selectedExerciseId);
  renderExerciseGuide(def);

  if (viewState === "active") {
    if (lastSessionSnapshot) {
      updateCounters(
        lastSessionSnapshot.reps,
        lastSessionSnapshot.targetReps,
        lastSessionSnapshot.progress,
        formatPhase(lastSessionSnapshot.phase),
      );
      hudGuidanceEl.textContent = formatSessionGuidance(
        lastSessionSnapshot.guidance,
        lastSessionSnapshot.neckWrite,
        lastSessionSnapshot.reps,
        {
          exerciseId: selectedExerciseId,
          phase: lastSessionSnapshot.phase,
          gateOk: lastSessionSnapshot.gateOk,
          progress: lastSessionSnapshot.progress,
          metrics: lastSessionSnapshot.metrics,
        },
      );
    } else {
      if (mobileLiveExerciseEl) {
        mobileLiveExerciseEl.textContent = getLocalizedExercise(selectedExerciseId).name;
      }
      hudGuidanceEl.textContent = formatGuidance(def.startGuidance);
    }
    if (audioCoach.isVoiceEnabled()) {
      void audioCoach.preloadExercise(selectedExerciseId, def.targetReps);
    }
  } else if (viewState === "completed") {
    const loc = getLocalizedExercise(selectedExerciseId);
    if (lastCompletedSummary) {
      const sumLoc = getLocalizedExercise(lastCompletedSummary.exerciseId);
      summaryTitleEl.textContent = t("summary.title", {
        name: sumLoc.name,
        reps: lastCompletedSummary.reps,
        target: lastCompletedSummary.targetReps,
        unit: sumLoc.unitLabel,
      });
      summaryMetaEl.textContent = t("summary.meta", {
        seconds: lastCompletedSummary.seconds,
      });
    }
    if (lastSummaryNoteState) {
      summaryNoteEl.textContent = t(
        lastSummaryNoteState.key,
        lastSummaryNoteState.vars,
      );
    }
    stageBadgeEl.textContent = t("stage.completedBadge");
    stageTitleEl.textContent = t("stage.completedTitle");
    stageDescEl.textContent = t("stage.completedDesc", {
      reps: def.targetReps,
      unit: loc.unitLabel,
      name: loc.name,
    });
    startBtnEl.textContent = t("btn.restart");
    updateNextExerciseButton();
    syncExerciseSelectorHint();
  } else {
    if (audioCoach.isVoiceEnabled()) {
      void audioCoach.prefetchExerciseAudio(selectedExerciseId, def.targetReps);
    }
    setViewState(viewState);
  }
}

function formatPreloadProgressText(progress: PosePreloadProgress): string {
  const pct = Math.max(0, Math.min(100, Math.round(progress.progress * 100)));
  if (progress.stage === "engine") {
    return t("stage.preloadEngine", { pct });
  }
  if (progress.stage === "model") {
    return t("stage.preloadModel", { pct });
  }
  return t("stage.preloadInit", { pct });
}

function renderIdlePreloadProgress(): void {
  const pct = Math.max(
    0,
    Math.min(100, Math.round(preloadProgress.progress * 100)),
  );
  if (stagePreloadEl) {
    stagePreloadEl.hidden = false;
    stagePreloadEl.setAttribute("aria-valuenow", String(pct));
  }
  if (stagePreloadFillEl) {
    stagePreloadFillEl.style.width = `${Math.max(4, pct)}%`;
  }
  if (stagePreloadTextEl) {
    stagePreloadTextEl.textContent = formatPreloadProgressText(preloadProgress);
  }
  if (viewState === "idle" && preloadStatus === "loading") {
    startBtnEl.textContent = t("btn.loadingAssets", { pct });
    startBtnEl.disabled = true;
  }
}

async function runInitialPreload(): Promise<void> {
  const seq = ++preloadSeq;
  preloadStatus = "loading";
  preloadProgress = { stage: "engine", progress: 0.04 };
  if (viewState === "idle") {
    setViewState("idle");
  }

  const def = getExerciseDefinition(selectedExerciseId);
  const audioPrefetch = audioCoach.prefetchExerciseAudio(
    selectedExerciseId,
    def.targetReps,
  );

  try {
    const loaded = await preloadPoseLandmarker((progress) => {
      if (seq !== preloadSeq) {
        return;
      }
      preloadProgress = progress;
      if (viewState === "idle" && preloadStatus === "loading") {
        renderIdlePreloadProgress();
      }
    });
    if (seq !== preloadSeq) {
      return;
    }
    activeDelegate = loaded.delegate;
    // Voice clips run in parallel and are tiny (~200 KB total), so give them
    // a brief bounded window to finish before unlocking Start.
    await Promise.race([
      audioPrefetch,
      new Promise<void>((resolve) => window.setTimeout(resolve, 1_500)),
    ]);
    if (seq !== preloadSeq) {
      return;
    }
    preloadStatus = "ready";
    preloadProgress = { stage: "ready", progress: 1 };
    if (viewState === "idle") {
      setViewState("idle");
      if (pendingAutoStartAfterPreload && !snoozeInFlight && !document.hidden) {
        pendingAutoStartAfterPreload = false;
        void beginSession();
      }
    } else {
      pendingAutoStartAfterPreload = false;
    }
  } catch {
    if (seq !== preloadSeq) {
      return;
    }
    pendingAutoStartAfterPreload = false;
    preloadStatus = "failed";
    if (viewState === "idle") {
      setViewState("idle");
    }
  }
}

function init(): void {
  document.documentElement.dataset.runtime = studioRuntimeMode;
  if (isBilibiliToy) {
    disposeBilibiliContainerInsets = initBilibiliContainerInsets();
  }

  const initialLocale = initLocale();
  if (langSelectEl) {
    langSelectEl.value = initialLocale;
  }
  applyDomTranslations(document, initialLocale);

  if (staticHomeLinkEl) {
    staticHomeLinkEl.hidden = !showStaticHomeLink;
  }
  updateModeBadge();
  updateDaemonStatusBadge();
  updateSnoozeButtonVisibility();
  initScheduleControls();
  renderScheduleControls();
  applyCameraFacingVisuals();
  void refreshCameraFlipAvailability();
  if (!usesToyCamera) {
    void initCameraPermissionTracking();
  }

  debugPanelEl.hidden = !debugEnabled;
  initAuthorModal();
  initExerciseModal();
  renderAudioToggleButtons();
  renderExerciseSelector();
  renderExerciseDetails(getExerciseDefinition(selectedExerciseId));
  setViewState("idle");
  void runInitialPreload();

  langSelectEl?.addEventListener("change", () => {
    const next = normalizeLocale(langSelectEl.value);
    if (next) {
      setLocale(next);
    }
  });

  onLocaleChange((nextLocale) => {
    audioCoach.stopVoice();
    applyLocaleToUi(nextLocale);
  });

  if (!isStaticRuntime) {
    void refreshDaemonStatus(STATUS_TIMEOUT_MS);
  }

  videoEl.addEventListener("loadedmetadata", () => {
    if (viewState === "preparing" || viewState === "active") {
      updateCameraAspectFromVideo();
    }
  });
  videoEl.addEventListener("resize", () => {
    if (viewState === "active") {
      updateCameraAspectFromVideo();
    }
  });

  cameraFlipBtnEl?.addEventListener("click", () => {
    void toggleCameraFacingMode();
  });

  bgmToggleBtnEl?.addEventListener("click", () => {
    audioCoach.setBgmEnabled(!audioCoach.isBgmEnabled(), viewState === "active");
    renderAudioToggleButtons();
  });

  voiceToggleBtnEl?.addEventListener("click", () => {
    audioCoach.setVoiceEnabled(!audioCoach.isVoiceEnabled());
    renderAudioToggleButtons();
    if (audioCoach.isVoiceEnabled()) {
      const def = getExerciseDefinition(selectedExerciseId);
      if (viewState === "active") {
        void audioCoach.preloadExercise(selectedExerciseId, def.targetReps);
      } else {
        void audioCoach.prefetchExerciseAudio(selectedExerciseId, def.targetReps);
      }
    }
  });

  startBtnEl.addEventListener("click", () => {
    if (viewState === "idle" && preloadStatus === "loading") {
      return;
    }
    if (viewState === "idle" && preloadStatus === "failed") {
      void runInitialPreload();
      return;
    }
    void beginSession();
  });

  nextExerciseBtnEl?.addEventListener("click", () => {
    if (snoozeInFlight || viewState !== "completed") {
      return;
    }
    pendingAutoStartAfterPreload = false;
    const nextDef = getNextExerciseDefinition(selectedExerciseId);
    selectedExerciseId = nextDef.id;
    pendingIdleNotice = undefined;
    renderExerciseSelector();
    renderExerciseDetails(nextDef);
    if (audioCoach.isVoiceEnabled()) {
      void audioCoach.prefetchExerciseAudio(nextDef.id, nextDef.targetReps);
    }
    void beginSession();
  });

  cancelBtnEl.addEventListener("click", () => {
    cancelActiveSession(t("msg.stoppedByUser"));
  });

  snoozeBtnEl.addEventListener("click", () => {
    void handleSnoozeClick();
  });

  retrySyncBtnEl.addEventListener("click", () => {
    void handleRetrySyncClick();
  });

  window.addEventListener("focus", () => {
    if (!isStaticRuntime && viewState !== "preparing" && viewState !== "active") {
      void refreshDaemonStatus();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      pendingAutoStartAfterPreload = false;
      closeExerciseModal({ restoreFocus: false });
      releaseWakeLock();
      if (viewState === "preparing" || viewState === "active") {
        pauseForVisibilityLoss();
      }
    } else if (
      document.visibilityState === "visible" &&
      !isStaticRuntime &&
      viewState !== "preparing" &&
      viewState !== "active"
    ) {
      void refreshDaemonStatus();
    }
  });

  const handleExit = () => {
    const wasBusy = viewState === "preparing" || viewState === "active";
    pendingAutoStartAfterPreload = false;
    runToken += 1;
    abortActiveRun();
    stopMediaAndLoop();
    releaseWakeLock();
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
    preloadSeq += 1;
    disposeBilibiliContainerInsets?.();
    disposeBilibiliContainerInsets = null;
    void closeCachedPoseLandmarker();
  };

  window.addEventListener("pagehide", handleExit);
  window.addEventListener("beforeunload", handleExit);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      if (viewState === "preparing" || viewState === "active") {
        pauseForVisibilityLoss();
      }
      if (!isPoseLandmarkerReady() && preloadStatus !== "loading") {
        void runInitialPreload();
      }
    }
  });
}

function renderAudioToggleButtons(): void {
  if (bgmToggleBtnEl) {
    const on = audioCoach.isBgmEnabled();
    bgmToggleBtnEl.textContent = on ? t("topbar.bgmOn") : t("topbar.bgmOff");
    bgmToggleBtnEl.classList.toggle("is-on", on);
    bgmToggleBtnEl.setAttribute("aria-pressed", on ? "true" : "false");
  }
  if (voiceToggleBtnEl) {
    const on = audioCoach.isVoiceEnabled();
    voiceToggleBtnEl.textContent = on
      ? t("topbar.voiceOn")
      : t("topbar.voiceOff");
    voiceToggleBtnEl.classList.toggle("is-on", on);
    voiceToggleBtnEl.setAttribute("aria-pressed", on ? "true" : "false");
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(
  tag: string,
  attrs: Readonly<Record<string, string>>,
): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function createExerciseIconSvg(id: ExerciseId): SVGSVGElement {
  const svg = svgEl("svg", {
    viewBox: "0 0 24 24",
    width: "18",
    height: "18",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }) as SVGSVGElement;

  switch (id) {
    case "neck-write":
      svg.append(
        svgEl("path", { d: "M4 12h16M12 4v16M6.5 6.5l11 11M17.5 6.5l-11 11" }),
        svgEl("circle", { cx: "12", cy: "12", r: "2.4", fill: "currentColor" }),
      );
      break;
    case "shoulder-shrug":
      svg.append(
        svgEl("circle", { cx: "12", cy: "7", r: "2.6" }),
        svgEl("path", { d: "M5 17c1.8-3 12.2-3 14 0" }),
        svgEl("path", { d: "M6.5 11.5V7.5M4.8 9.2l1.7-1.7 1.7 1.7" }),
        svgEl("path", { d: "M17.5 11.5V7.5M15.8 9.2l1.7-1.7 1.7 1.7" }),
      );
      break;
    case "side-bend":
      svg.append(
        svgEl("circle", { cx: "9.5", cy: "6.5", r: "2.2" }),
        svgEl("path", { d: "M12 20c0-4.2-1-7-2.8-9.5" }),
        svgEl("path", { d: "M11.5 11.5c3-2.5 5.5-5.5 3.5-8" }),
        svgEl("path", { d: "M6.5 13.5l-2 4" }),
      );
      break;
    case "neck-tilt":
      svg.append(
        svgEl("circle", { cx: "9.5", cy: "7.5", r: "3" }),
        svgEl("path", { d: "M12 11v4M5 17h14" }),
        svgEl("path", { d: "M14.5 6.5a5 5 0 0 1 2.8 4.2" }),
      );
      break;
    case "overhead-reach":
      svg.append(
        svgEl("circle", { cx: "12", cy: "8", r: "2.3" }),
        svgEl("path", { d: "M12 10.5V20M8 13h8" }),
        svgEl("path", { d: "M8 13L5.5 4.5M16 13l2.5-8.5" }),
      );
      break;
    case "chest-open":
      svg.append(
        svgEl("circle", { cx: "12", cy: "6.5", r: "2.2" }),
        svgEl("path", { d: "M12 9v10M8.5 11.5h7" }),
        svgEl("path", { d: "M8.5 11.5L5.5 14 4 8.5M15.5 11.5l3 2.5L20 8.5" }),
      );
      break;
    case "punch-bag":
      svg.append(
        svgEl("path", { d: "M15 3v3" }),
        svgEl("rect", { x: "11.5", y: "6", width: "7", height: "12", rx: "3.2" }),
        svgEl("circle", { cx: "6.5", cy: "12", r: "2.4", fill: "currentColor" }),
        svgEl("path", { d: "M3 12h1.2M9.5 12h2" }),
      );
      break;
    case "squat":
      svg.append(
        svgEl("circle", { cx: "12", cy: "5", r: "2.2" }),
        svgEl("path", { d: "M12 7.5l-1 5 4.5 2.8-1.5 5.2M11 12.5l-4 3 1.2 5" }),
      );
      break;
    case "air-shot":
      svg.append(
        svgEl("circle", { cx: "12", cy: "12", r: "8" }),
        svgEl("path", { d: "M4.5 12h15M12 4v16" }),
        svgEl("path", { d: "M6.8 6.8c2.6 2.6 2.6 7.8 0 10.4M17.2 6.8c-2.6 2.6-2.6 7.8 0 10.4" }),
      );
      break;
    case "iron-shoulder":
      svg.append(
        svgEl("circle", { cx: "11.5", cy: "6.5", r: "2.3" }),
        svgEl("path", { d: "M6 11.4l8.8 2.4M10.2 12.6L9 19.2" }),
        svgEl("path", { d: "M15 13.8h5.5m0 0-2.2-2.2m2.2 2.2-2.2 2.2" }),
        svgEl("path", { d: "M17.5 8.5V4.5m0 0-1.8 1.8m1.8-1.8 1.8 1.8" }),
      );
      break;
    case "kamehameha":
      svg.append(
        svgEl("circle", { cx: "7.5", cy: "12", r: "3.2" }),
        svgEl("path", { d: "M11.5 12h9M12.5 8.5l7.5 1M12.5 15.5l7.5-1" }),
        svgEl("path", { d: "M4.5 7.5l1.5 1.5M4.5 16.5l1.5-1.5" }),
      );
      break;
    case "ultraman-beam":
      svg.append(
        svgEl("path", { d: "M12 4v16M4 12h16" }),
        svgEl("circle", { cx: "12", cy: "12", r: "2.4", fill: "currentColor" }),
        svgEl("path", { d: "M16.5 5.5l1.8-1.8M16.5 18.5l1.8 1.8M7.5 5.5L5.7 3.7M7.5 18.5l-1.8 1.8" }),
      );
      break;
  }

  return svg;
}

function renderExerciseSelector(): void {
  exerciseListEl.replaceChildren();

  const deskCount = EXERCISE_CATALOG.filter(
    (item) => item.category === "desk",
  ).length;
  const activeCount = EXERCISE_CATALOG.filter(
    (item) => item.category === "active",
  ).length;
  const funCount = EXERCISE_CATALOG.filter(
    (item) => item.category === "fun",
  ).length;

  const groups: ReadonlyArray<{
    category: ExerciseDefinition["category"];
    title: string;
    countLabel: string;
  }> = [
    {
      category: "desk",
      ...getExerciseGroupCopy("desk", deskCount),
    },
    {
      category: "active",
      ...getExerciseGroupCopy("active", activeCount),
    },
    {
      category: "fun",
      ...getExerciseGroupCopy("fun", funCount),
    },
  ];

  for (const group of groups) {
    const items = EXERCISE_CATALOG.filter(
      (item) => item.category === group.category,
    );
    if (items.length === 0) {
      continue;
    }

    const section = document.createElement("div");
    section.className = "exercise-group";
    section.dataset.category = group.category;

    const groupHead = document.createElement("div");
    groupHead.className = "exercise-group-head";

    const groupLabelWrap = document.createElement("span");
    groupLabelWrap.className = "exercise-group-label";

    const groupDot = document.createElement("span");
    groupDot.className = "exercise-group-dot";
    groupDot.setAttribute("aria-hidden", "true");

    const groupTitle = document.createElement("span");
    groupTitle.textContent = group.title;

    groupLabelWrap.append(groupDot, groupTitle);

    const groupCount = document.createElement("span");
    groupCount.className = "exercise-group-count";
    groupCount.textContent = group.countLabel;

    groupHead.append(groupLabelWrap, groupCount);

    const grid = document.createElement("div");
    grid.className = "exercise-group-grid";

    for (const item of items) {
      const loc = getLocalizedExercise(item.id);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "exercise-option";
      btn.dataset.exerciseId = item.id;
      btn.dataset.accent = item.accent;
      btn.setAttribute("role", "radio");
      const isSelected = item.id === selectedExerciseId;
      btn.setAttribute("aria-checked", isSelected ? "true" : "false");
      if (isSelected) {
        btn.classList.add("is-selected");
      }

      const iconBox = document.createElement("span");
      iconBox.className = "exercise-option-icon";
      iconBox.dataset.accent = item.accent;
      iconBox.setAttribute("aria-hidden", "true");
      iconBox.append(createExerciseIconSvg(item.id));

      const body = document.createElement("div");
      body.className = "exercise-option-body";

      const headRow = document.createElement("div");
      headRow.className = "exercise-option-head";

      const title = document.createElement("span");
      title.className = "exercise-option-title";
      title.textContent = loc.name;

      const activeDot = document.createElement("span");
      activeDot.className = "exercise-option-dot";
      activeDot.setAttribute("aria-hidden", "true");

      headRow.append(title, activeDot);

      const subRow = document.createElement("div");
      subRow.className = "exercise-option-sub";

      const badge = document.createElement("span");
      badge.className = "exercise-option-badge";
      badge.textContent = loc.badge;
      subRow.append(badge);

      if (loc.featuredTag) {
        const featuredPill = document.createElement("span");
        featuredPill.className = "exercise-option-featured";
        featuredPill.textContent = loc.featuredTag;
        subRow.append(featuredPill);
      }

      const meta = document.createElement("span");
      meta.className = "exercise-option-meta";
      const compactDuration = loc.estimatedDurationLabel.replace(/^(?:约|約|약|~)\s*/, "");
      meta.textContent = `${item.targetReps} ${loc.unitLabel} · ${compactDuration}`;

      body.append(headRow, subRow, meta);

      btn.append(iconBox, body);

      btn.disabled = snoozeInFlight || viewState === "preparing";

      btn.addEventListener("click", () => {
        if (snoozeInFlight || viewState === "preparing") {
          return;
        }
        const isSameExercise = item.id === selectedExerciseId;
        if (isSameExercise) {
          closeExerciseModal({ restoreFocus: false });
          return;
        }
        if (viewState === "active") {
          switchActiveExercise(item);
          closeExerciseModal({ restoreFocus: false });
          return;
        }
        const autoStart = shouldAutoStartOnExerciseSelect({
          viewState,
          cameraPermissionGranted,
          isSameExercise,
        });
        selectedExerciseId = item.id;
        pendingIdleNotice = undefined;
        renderExerciseSelector();
        renderExerciseDetails(item);
        closeExerciseModal({ restoreFocus: false });
        if (autoStart && preloadStatus === "ready") {
          pendingAutoStartAfterPreload = false;
          void beginSession();
          return;
        }
        if (autoStart && preloadStatus === "loading" && !usesToyCamera) {
          // Unlock WebAudio synchronously inside this user click so auto-start
          // right after preload keeps voice coaching and BGM enabled.
          audioCoach.unlock();
          pendingAutoStartAfterPreload = true;
        } else {
          pendingAutoStartAfterPreload = false;
        }
        setViewState("idle");
        if (audioCoach.isVoiceEnabled()) {
          void audioCoach.prefetchExerciseAudio(item.id, item.targetReps);
        }
      });

      grid.append(btn);
    }

    section.append(groupHead, grid);
    exerciseListEl.append(section);
  }
}

function switchActiveExercise(nextDef: ExerciseDefinition): void {
  if (viewState !== "active" || !session || selectedExerciseId === nextDef.id) {
    return;
  }

  const nowMs = Math.max(performance.now(), lastPoseTimestampMs);
  selectedExerciseId = nextDef.id;
  const nextSnapshot = session.switchExercise(nextDef.createTracker(), {
    targetReps: nextDef.targetReps,
    nowMs,
  });

  resetNeckWriteOverlayVisualState(neckOverlayVisualState);
  resetExerciseOverlayVisualState(exerciseOverlayVisualState);
  clearPoseOverlay(canvasEl);
  lastSessionSnapshot = nextSnapshot;

  renderExerciseSelector();
  renderExerciseDetails(nextDef);
  updateCounters(0, nextDef.targetReps, 0, t("phase.switched"));
  if (mobileLiveHudEl) {
    mobileLiveHudEl.classList.toggle("is-below-topbar", nextDef.id === "neck-write");
  }
  hudGuidanceEl.textContent = formatGuidance(nextDef.startGuidance);
  delete hudBannerEl.dataset.tone;
  delete phaseBadgeEl.dataset.tone;

  audioCoach.stopVoice();
  void audioCoach.preloadExercise(nextDef.id, nextDef.targetReps);
  audioCoach.playExerciseStart(nextDef.id);

  if (debugEnabled) {
    renderDebug(nextSnapshot);
  }
}

function renderExerciseGuide(def: ExerciseDefinition): void {
  const loc = getLocalizedExercise(def.id);
  framingHintEl.textContent = loc.framingHint;
  exerciseStepsEl.replaceChildren();
  for (const step of loc.steps) {
    const li = document.createElement("li");
    li.textContent = step;
    exerciseStepsEl.append(li);
  }
}

function updateStageDemoVisibility(): void {
  if (!stageDemoCardEl) {
    return;
  }
  const showDemo = selectedExerciseId === "iron-shoulder";
  stageDemoCardEl.hidden = !showDemo;
  stageDemoCardEl.classList.toggle(
    "is-below-mobile-hud",
    showDemo && viewState === "active",
  );
}

function renderExerciseDetails(def: ExerciseDefinition): void {
  renderExerciseGuide(def);
  updateStageDemoVisibility();
  updateCounters(0, def.targetReps, 0, t("phase.notStarted"));
}

function syncExerciseSelectorHint(): void {
  const text =
    viewState === "preparing"
      ? t("selector.loading")
      : viewState === "active"
        ? t("selector.switchDuring")
        : t("selector.switchAnytime");
  const isLive = viewState === "active";
  if (exerciseSelectorHintEl) {
    exerciseSelectorHintEl.textContent = text;
    exerciseSelectorHintEl.classList.toggle("is-live", isLive);
  }
  if (exerciseModalHintEl) {
    exerciseModalHintEl.textContent = text;
    exerciseModalHintEl.classList.toggle("is-live", isLive);
  }
}

function openExerciseModal(): void {
  if (
    exerciseModalOpen ||
    snoozeInFlight ||
    viewState === "preparing" ||
    !exerciseModalBackdropEl ||
    !exerciseModalBodyEl
  ) {
    return;
  }
  lastExerciseModalFocusEl =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : mobileGameSwitchBtnEl;
  exerciseModalOpen = true;
  exerciseModalBodyEl.append(exerciseListEl);
  syncExerciseSelectorHint();
  exerciseModalBackdropEl.hidden = false;
  mobileGameSwitchBtnEl?.setAttribute("aria-expanded", "true");
  document.body.classList.add("is-modal-open");
  exerciseModalBodyEl.scrollTop = 0;
  exerciseModalCloseBtnEl?.focus();
}

function closeExerciseModal(options?: { restoreFocus?: boolean }): void {
  if (!exerciseModalOpen) {
    return;
  }
  exerciseModalOpen = false;
  if (exercisePanelEl && exerciseListEl.parentElement !== exercisePanelEl) {
    exercisePanelEl.append(exerciseListEl);
  }
  if (exerciseModalBackdropEl) {
    exerciseModalBackdropEl.hidden = true;
  }
  mobileGameSwitchBtnEl?.setAttribute("aria-expanded", "false");
  document.body.classList.remove("is-modal-open");
  if (options?.restoreFocus !== false) {
    if (
      lastExerciseModalFocusEl &&
      lastExerciseModalFocusEl.isConnected &&
      typeof lastExerciseModalFocusEl.focus === "function"
    ) {
      lastExerciseModalFocusEl.focus();
    } else {
      mobileGameSwitchBtnEl?.focus();
    }
  }
  lastExerciseModalFocusEl = null;
}

function initExerciseModal(): void {
  if (!mobileGameSwitchBtnEl || !exerciseModalBackdropEl || !exerciseModalCardEl) {
    return;
  }

  mobileGameSwitchBtnEl.addEventListener("click", () => {
    if (exerciseModalOpen) {
      closeExerciseModal();
    } else {
      openExerciseModal();
    }
  });

  exerciseModalCloseBtnEl?.addEventListener("click", () => {
    closeExerciseModal();
  });

  exerciseModalBackdropEl.addEventListener("click", (event) => {
    if (event.target === exerciseModalBackdropEl) {
      closeExerciseModal();
    }
  });

  exerciseModalCardEl.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && exerciseModalOpen) {
      event.preventDefault();
      closeExerciseModal();
    }
  });

  if (typeof window.matchMedia === "function") {
    const desktopMq = window.matchMedia("(min-width: 901px)");
    const handleDesktopChange = (matches: boolean) => {
      if (matches && exerciseModalOpen) {
        closeExerciseModal({ restoreFocus: false });
      }
    };
    if (typeof desktopMq.addEventListener === "function") {
      desktopMq.addEventListener("change", (ev) => {
        handleDesktopChange(ev.matches);
      });
    } else if (typeof desktopMq.addListener === "function") {
      desktopMq.addListener((ev) => {
        handleDesktopChange(ev.matches);
      });
    }
  }
}

function updateSelectorDisabled(disabled: boolean): void {
  const buttons = exerciseListEl.querySelectorAll<HTMLButtonElement>(".exercise-option");
  for (let i = 0; i < buttons.length; i += 1) {
    const btn = buttons[i];
    if (btn) {
      btn.disabled = disabled;
    }
  }
  if (mobileGameSwitchBtnEl) {
    mobileGameSwitchBtnEl.disabled = disabled;
  }
  if (disabled && exerciseModalOpen) {
    closeExerciseModal({ restoreFocus: false });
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
  if (mobileLiveExerciseEl) {
    mobileLiveExerciseEl.textContent = getLocalizedExercise(selectedExerciseId).name;
  }
  if (mobileLiveRepsEl) {
    mobileLiveRepsEl.textContent = `${reps} / ${targetReps}`;
  }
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
  const loc = getLocalizedExercise(selectedExerciseId);
  const busy = nextState === "preparing" || nextState === "active";

  updateSelectorDisabled(nextState === "preparing" || snoozeInFlight);
  syncExerciseSelectorHint();
  startBtnEl.hidden = busy;
  startBtnEl.disabled = snoozeInFlight || busy;
  snoozeBtnEl.disabled = snoozeInFlight;
  cancelBtnEl.hidden = !busy;
  hudBannerEl.hidden = nextState !== "active";
  if (mobileLiveHudEl) {
    mobileLiveHudEl.hidden = nextState !== "active";
    mobileLiveHudEl.classList.toggle(
      "is-below-topbar",
      selectedExerciseId === "neck-write",
    );
  }
  updateStageDemoVisibility();
  if (nextState !== "active") {
    lastSessionSnapshot = null;
    delete hudBannerEl.dataset.tone;
    delete phaseBadgeEl.dataset.tone;
  }
  stagePlaceholderEl.hidden = nextState === "active";
  if (stagePreloadEl) {
    stagePreloadEl.hidden = true;
  }
  summaryCardEl.hidden = nextState !== "completed";
  if (nextState !== "completed") {
    lastCompletedSummary = null;
    lastSummaryNoteState = null;
    retrySyncBtnEl.hidden = true;
    pendingRetryBreakId = null;
    pendingRetryIsManual = false;
  }
  updateSnoozeButtonVisibility();
  updateNextExerciseButton();
  updateCameraFlipButton();

  switch (nextState) {
    case "idle": {
      if (detailMessage !== undefined) {
        pendingIdleNotice = detailMessage;
      }
      if (preloadStatus === "loading") {
        hasCustomIdleDesc = false;
        stageBadgeEl.textContent = t("stage.preloadBadge");
        stageBadgeEl.dataset.tone = "sky";
        stageTitleEl.textContent = t("stage.preloadTitle");
        stageDescEl.textContent = isStaticRuntime
          ? t("stage.preloadDescStatic")
          : t("stage.preloadDescLocal");
        renderIdlePreloadProgress();
        updateCounters(0, def.targetReps, 0, t("phase.loading"));
      } else if (preloadStatus === "failed") {
        hasCustomIdleDesc = false;
        stageBadgeEl.textContent = t("stage.preloadErrorBadge");
        stageBadgeEl.dataset.tone = "coral";
        stageTitleEl.textContent = t("stage.preloadErrorTitle");
        stageDescEl.textContent = t("stage.preloadErrorDesc");
        startBtnEl.textContent = t("btn.retryPreload");
        startBtnEl.disabled = snoozeInFlight;
        updateCounters(0, def.targetReps, 0, t("phase.stopped"));
      } else {
        const notice = detailMessage ?? pendingIdleNotice;
        pendingIdleNotice = undefined;
        hasCustomIdleDesc = notice !== undefined;
        stageBadgeEl.textContent = t("stage.idleBadge");
        stageBadgeEl.dataset.tone = "mint";
        stageTitleEl.textContent = t("stage.idleTitle", { name: loc.name });
        stageDescEl.textContent = buildIdleDescription(notice);
        startBtnEl.textContent = getIdleStartButtonLabel();
        startBtnEl.disabled = snoozeInFlight;
        updateCounters(0, def.targetReps, 0, t("phase.notStarted"));
      }
      break;
    }
    case "preparing": {
      stageBadgeEl.textContent = t("stage.loadingBadge");
      stageBadgeEl.dataset.tone = "sky";
      if (isPoseLandmarkerReady()) {
        stageTitleEl.textContent = t("stage.openingCameraTitle");
        stageDescEl.textContent = cameraPermissionGranted
          ? t("stage.openingCameraDescGranted")
          : t("stage.openingCameraDesc");
      } else {
        stageTitleEl.textContent = t("stage.loadingTitle");
        stageDescEl.textContent = isStaticRuntime
          ? t("stage.loadingDescStatic")
          : t("stage.loadingDescLocal");
      }
      updateCounters(0, def.targetReps, 0, t("phase.loading"));
      break;
    }
    case "active": {
      hudGuidanceEl.textContent = formatGuidance(def.startGuidance);
      void acquireWakeLock();
      break;
    }
    case "completed": {
      stageBadgeEl.textContent = t("stage.completedBadge");
      stageBadgeEl.dataset.tone = "mint";
      stageTitleEl.textContent = t("stage.completedTitle");
      stageDescEl.textContent =
        detailMessage ??
        t("stage.completedDesc", {
          reps: def.targetReps,
          unit: loc.unitLabel,
          name: loc.name,
        });
      startBtnEl.textContent = t("btn.restart");
      break;
    }
    case "paused": {
      stageBadgeEl.textContent = t("stage.pausedBadge");
      stageBadgeEl.dataset.tone = "amber";
      stageTitleEl.textContent = t("stage.pausedTitle");
      stageDescEl.textContent = detailMessage ?? t("stage.pausedDesc");
      startBtnEl.textContent = t("btn.resume");
      updateCounters(0, def.targetReps, 0, t("phase.paused"));
      break;
    }
    case "error": {
      stageBadgeEl.textContent = t("stage.errorBadge");
      stageBadgeEl.dataset.tone = "coral";
      stageTitleEl.textContent = t("stage.errorTitle");
      stageDescEl.textContent = detailMessage ?? t("stage.errorDesc");
      startBtnEl.textContent = t("btn.retry");
      updateCounters(0, def.targetReps, 0, t("phase.stopped"));
      break;
    }
  }
}

async function beginSession(): Promise<void> {
  if (
    snoozeInFlight ||
    preloadStatus === "loading" ||
    viewState === "preparing" ||
    viewState === "active"
  ) {
    return;
  }

  pendingAutoStartAfterPreload = false;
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
    setViewState("error", t("msg.initTimeout"));
  }, PREPARE_TIMEOUT_MS);

  const isCancelled = () => currentRun !== runToken || runAbort.signal.aborted;
  const clickedBreakId = activeBreakId;
  const clickedSnoozeCount = daemonSnoozeCount;

  try {
    // The Toy SDK requires camera capture to start inside the click handler.
    if (!isStaticRuntime) {
      await refreshDaemonStatus(PRE_START_STATUS_TIMEOUT_MS, runAbort.signal, {
        allowDuringPreparing: true,
      });
    }

    if (isCancelled() || document.hidden) {
      clearPrepareTimer();
      clearActiveSessionTracking();
      if (!isCancelled() && document.hidden) {
        runToken += 1;
        runAbort.abort();
        if (activeRunAbort === runAbort) {
          activeRunAbort = null;
        }
        setViewState("paused", t("msg.tabHidden"));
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
        t("msg.snoozedBeforeStart", { btn: getIdleStartButtonLabel() }),
      );
      return;
    }

    // Acquire the camera first so its handle is always owned by this run and
    // can be released if model loading fails. Never let a resolved MediaStream
    // escape without a matching stop().
    const cam = await startCamera({
      video: videoEl,
      facingMode: cameraFacingMode,
      useToySdk: usesToyCamera,
      isCancelled,
      signal: runAbort.signal,
      onTrackEnded: buildOnTrackEndedHandler(currentRun, attemptId),
    });
    runCamera = cam;
    setCameraPermissionGranted(true);
    cameraFacingMode = resolveEffectiveFacingMode(cam.stream, cameraFacingMode);
    applyCameraFacingVisuals();
    updateCameraAspectFromVideo();
    void refreshCameraFlipAvailability();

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
        setViewState("paused", t("msg.tabHidden"));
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
        setViewState("paused", t("msg.tabHidden"));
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
        setViewState("paused", t("msg.tabHidden"));
      } else {
        setViewState("idle");
      }
      return;
    }
    if (error instanceof CameraStartError && error.permissionDenied) {
      setCameraPermissionGranted(false);
    }
    const message =
      error instanceof CameraStartError
        ? error.message
        : t("msg.detectorFailed");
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
      !cameraFlipInFlight &&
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
          mirrored: cameraFacingMode !== "environment",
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
            mirrored: cameraFacingMode !== "environment",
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
          const exerciseOverlay = {
            exerciseId: selectedExerciseId,
            phase: snapshot.phase,
            guidance: snapshot.guidance,
            progress: snapshot.progress,
            gateOk: snapshot.gateOk,
            reps: snapshot.reps,
            targetReps: snapshot.targetReps,
            repCompleted: snapshot.repCompleted,
            metrics: snapshot.metrics,
          };
          updateExerciseOverlayVisualState(
            exerciseOverlayVisualState,
            exerciseOverlay,
            inferTimestampMs,
          );
          drawPoseOverlay(canvasEl, videoEl, landmarks, {
            exercise: exerciseOverlay,
            exerciseVisual: exerciseOverlayVisualState,
            nowMs: inferTimestampMs,
            mirrored: cameraFacingMode !== "environment",
          });
          if (snapshot.status === "active" && snapshot.repCompleted) {
            const isMilestone = isRepVoiceMilestone(
              snapshot.reps,
              snapshot.targetReps,
            );
            if (
              selectedExerciseId === "punch-bag" ||
              selectedExerciseId === "iron-shoulder"
            ) {
              playPunchImpact();
            } else if (selectedExerciseId === "air-shot") {
              playSwishSound();
            } else if (
              selectedExerciseId === "kamehameha" ||
              selectedExerciseId === "ultraman-beam"
            ) {
              playEnergyBlast();
            } else {
              playStepChime(isMilestone ? "rep" : "tick");
            }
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
        setViewState("error", t("msg.runtimeError"));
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
      setViewState("error", t("msg.inactivityTimeout"));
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
  lastSessionSnapshot = snapshot;
  updateCounters(
    snapshot.reps,
    snapshot.targetReps,
    snapshot.progress,
    formatPhase(snapshot.phase),
  );
  hudGuidanceEl.textContent = formatSessionGuidance(
    snapshot.guidance,
    snapshot.neckWrite,
    snapshot.reps,
    {
      exerciseId: selectedExerciseId,
      phase: snapshot.phase,
      gateOk: snapshot.gateOk,
      progress: snapshot.progress,
      metrics: snapshot.metrics,
    },
  );
  const visualTone = resolveExerciseVisualTone(
    selectedExerciseId,
    snapshot.phase,
    snapshot.gateOk,
    snapshot.metrics,
  );
  hudBannerEl.dataset.tone = visualTone;
  phaseBadgeEl.dataset.tone = visualTone;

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
    setViewState("error", t("msg.sessionTimeout"));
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

  const loc = getLocalizedExercise(selectedExerciseId);
  const seconds = Math.max(1, Math.round(snapshot.elapsedMs / 1000));
  lastCompletedSummary = {
    exerciseId: selectedExerciseId,
    reps: snapshot.reps,
    targetReps: snapshot.targetReps,
    seconds,
  };
  summaryTitleEl.textContent = t("summary.title", {
    name: loc.name,
    reps: snapshot.reps,
    target: snapshot.targetReps,
    unit: loc.unitLabel,
  });
  summaryMetaEl.textContent = t("summary.meta", { seconds });

  if (isStaticRuntime || !sessionBreakId) {
    pendingRetryBreakId = null;
    pendingRetryIsManual = false;
    pendingRetryCycleStartedAtMs = null;
    pendingRetryCycleGeneration = null;
    retrySyncBtnEl.hidden = true;
    setSummaryNote(isStaticRuntime ? "summary.staticDone" : "summary.protoDone");
    summaryNoteEl.dataset.tone = isStaticRuntime ? "mint" : "muted";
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
  if (isStaticRuntime) {
    return;
  }
  retrySyncBtnEl.hidden = true;
  setSummaryNote("summary.syncing");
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
      setSummaryNote("summary.invalidBreak");
      summaryNoteEl.dataset.tone = "amber";
      return;
    }

    if (!response.ok) {
      if (isManual) {
        pendingRetryBreakId = breakId;
        pendingRetryIsManual = true;
        pendingRetryCycleStartedAtMs = expectedCycleStartedAtMs;
        pendingRetryCycleGeneration = expectedCycleGeneration;
        setSummaryNote("summary.manualHttpErr", { status: response.status });
        summaryNoteEl.dataset.tone = "amber";
        retrySyncBtnEl.hidden = false;
      } else {
        setSummaryNote("summary.breakHttpErr", { status: response.status });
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
          setSummaryNote("summary.manualDone");
        } else if (result.resetCycle === false) {
          setSummaryNote("summary.manualDoneKept");
        } else {
          setSummaryNote("summary.manualDoneReset");
        }
      } else {
        setSummaryNote(
          result.alreadyCompleted
            ? "summary.breakIdempotent"
            : "summary.breakConfirmed",
          { breakId },
        );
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
      setSummaryNote("summary.invalidResp");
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
    setSummaryNote("summary.syncTimeout");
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
  if (isStaticRuntime || snoozeInFlight) {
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
  pendingAutoStartAfterPreload = false;
  updateSelectorDisabled(true);
  snoozeBtnEl.disabled = true;
  startBtnEl.disabled = true;
  if (nextExerciseBtnEl) {
    nextExerciseBtnEl.disabled = true;
  }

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
    setViewState("idle", t("msg.snoozing"));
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
          ? t("msg.snoozedUntil", {
              time: new Date(result.snoozedUntilMs).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              }),
            })
          : "";
      setViewState("idle", t("msg.snoozedDone", { until: untilText }));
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
      setViewState("error", t("msg.snoozeFailed", { error: errorDetail }));
    } else {
      stageDescEl.textContent = t("msg.snoozeFailed", { error: errorDetail });
    }
  } catch {
    if (stoppedAttempt !== null) {
      sendBreakCancel(stoppedAttempt.breakId, stoppedAttempt.attemptId);
    }
    if (snoozeRun !== runToken) {
      return;
    }
    const msg = t("msg.snoozeTimeout");
    if (wasBusy) {
      setViewState("error", msg);
    } else {
      stageDescEl.textContent = msg;
    }
  } finally {
    window.clearTimeout(timerId);
    snoozeInFlight = false;
    const busy = viewState === "preparing" || viewState === "active";
    updateSelectorDisabled(viewState === "preparing");
    snoozeBtnEl.disabled = false;
    startBtnEl.disabled =
      busy || (viewState === "idle" && preloadStatus === "loading");
    updateSnoozeButtonVisibility();
    updateNextExerciseButton();
  }
}

function cancelActiveSession(message: string): void {
  const wasBusy = viewState === "preparing" || viewState === "active";
  pendingAutoStartAfterPreload = false;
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
  setViewState("paused", t("msg.tabHidden"));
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
  releaseWakeLock();
  resetCameraAspect();
  audioCoach.stopBgm();
  if (!options?.keepVoice) {
    audioCoach.stopVoice();
  }
  resetNeckWriteOverlayVisualState(neckOverlayVisualState);
  resetExerciseOverlayVisualState(exerciseOverlayVisualState);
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
