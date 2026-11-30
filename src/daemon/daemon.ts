import crypto from "node:crypto";
import {
  createPlatformActivityDetector,
  type ActivityDetector,
  type ActivityStatus,
} from "./activity.js";
import {
  DEFAULT_INTERVAL_MS,
  loadConfigStrict,
  readConfigSettingsTxId,
  resolveTokenMoveHome,
  stageConfigPatch,
} from "./config.js";
import { TokenMoveEngine } from "./engine.js";
import { MagpieClient } from "./magpie.js";
import { createPlatformNotifier, type Notifier } from "./notifier.js";
import { TokenMoveStore, type PreparedStateRollback } from "./store.js";
import type { PersistedState, TokenMoveConfig, TriggerMode } from "./types.js";
import { PowerShellWindowsHelper } from "./windows-helper.js";
import {
  startStudioServer,
  type BreakCompleteResult,
  type StartedStudioServer,
  type StudioBreakBridge,
  type StudioSettingsUpdate,
  type StudioStatusPayload,
} from "../studio/server.js";

const MAX_PAGES_PER_POLL = 20;
const MAGPIE_PAGE_LIMIT = 500;
const MAX_POLL_BACKOFF_MS = 5 * 60_000;

export interface TokenMoveDaemonOptions {
  homeDir?: string;
  config?: Partial<TokenMoveConfig>;
  now?: () => number;
  uptimeMs?: () => number;
  generateBreakId?: () => string;
  store?: TokenMoveStore;
  magpieClient?: MagpieClient;
  activityDetector?: ActivityDetector;
  notifier?: Notifier;
  stageConfigPatchFn?: typeof stageConfigPatch;
  enablePolling?: boolean;
}

export interface StartedTokenMoveDaemon {
  readonly homeDir: string;
  readonly config: TokenMoveConfig;
  readonly url: string;
  readonly port: number;
  readonly authToken: string;
  getStatus(): Promise<StudioStatusPayload>;
  triggerBreak(notify?: boolean): Promise<{
    ok: boolean;
    breakId?: string;
    phase?: string;
    created?: boolean;
    notified?: boolean;
    studioUrl?: string;
    error?: string;
  }>;
  completeManualBreak(
    breakId: string,
    expectedCycleStartedAtMs?: number | null,
    expectedCycleGeneration?: number | null,
  ): Promise<BreakCompleteResult>;
  updateSettings(patch: StudioSettingsUpdate): Promise<{
    ok: boolean;
    status?: StudioStatusPayload;
    error?: string;
    validationError?: boolean;
    statusCode?: number;
  }>;
  sampleActivityOnce(): Promise<void>;
  pollOnce(): Promise<void>;
  tickOnce(): Promise<void>;
  stop(): Promise<void>;
}

function mergeConfig(
  base: TokenMoveConfig,
  overrides?: Partial<TokenMoveConfig>,
): TokenMoveConfig {
  if (!overrides) {
    return base;
  }
  const merged: TokenMoveConfig = { ...base };
  if (overrides.magpieBaseUrl !== undefined) {
    merged.magpieBaseUrl = overrides.magpieBaseUrl;
  }
  if (overrides.daemonPort !== undefined) {
    merged.daemonPort = overrides.daemonPort;
  }
  if (overrides.thresholdTokens !== undefined) {
    merged.thresholdTokens = overrides.thresholdTokens;
  }
  if (overrides.originPolicy !== undefined) {
    merged.originPolicy = overrides.originPolicy;
  }
  if (overrides.triggerMode !== undefined) {
    merged.triggerMode = overrides.triggerMode;
  } else if (
    overrides.intervalMs !== undefined &&
    overrides.intervalMs !== null &&
    merged.triggerMode === "token"
  ) {
    merged.triggerMode = "interval";
  }
  if (overrides.intervalMs !== undefined) {
    merged.intervalMs = overrides.intervalMs;
  }
  if (
    overrides.triggerMode === "token" &&
    overrides.intervalMs === undefined
  ) {
    merged.intervalMs = null;
  } else if (
    (merged.triggerMode === "interval" || merged.triggerMode === "hybrid") &&
    merged.intervalMs === null
  ) {
    merged.intervalMs = DEFAULT_INTERVAL_MS;
  }
  if (overrides.activeWindowMs !== undefined) {
    merged.activeWindowMs = overrides.activeWindowMs;
  }
  if (overrides.cooldownMs !== undefined) {
    merged.cooldownMs = overrides.cooldownMs;
  }
  if (overrides.remindThrottleMs !== undefined) {
    merged.remindThrottleMs = overrides.remindThrottleMs;
  }
  if (overrides.snoozeDurationMs !== undefined) {
    merged.snoozeDurationMs = overrides.snoozeDurationMs;
  }
  if (overrides.pollIntervalMs !== undefined) {
    merged.pollIntervalMs = overrides.pollIntervalMs;
  }
  if (overrides.maxIdleMs !== undefined) {
    merged.maxIdleMs = overrides.maxIdleMs;
  }
  if (overrides.naturalBreakResetMs !== undefined) {
    merged.naturalBreakResetMs = overrides.naturalBreakResetMs;
  }
  return merged;
}

export async function startTokenMoveDaemon(
  options: TokenMoveDaemonOptions = {},
): Promise<StartedTokenMoveDaemon> {
  const homeDir = options.homeDir ?? resolveTokenMoveHome();
  const now = options.now ?? (() => Date.now());
  const uptimeMs =
    options.uptimeMs ??
    (options.now ? options.now : () => Math.floor(performance.now()));

  const store = options.store ?? new TokenMoveStore(homeDir);
  const lock = await store.acquireDaemonLock();

  let startedServer: StartedStudioServer | null = null;
  let sharedWindowsHelper: PowerShellWindowsHelper | undefined;
  let activityDetector: ActivityDetector | undefined;
  let notifier: Notifier | undefined;
  try {
    const stageConfigPatchImpl = options.stageConfigPatchFn ?? stageConfigPatch;
    const committedTxId = await readConfigSettingsTxId(homeDir);
    await store.recoverPendingStateRollback(committedTxId);
    const diskConfig = await loadConfigStrict(homeDir);
    const config = mergeConfig(diskConfig, options.config);
    const initialState = await store.loadState(now(), config.originPolicy);
    const authToken = await store.ensureAuthToken();

    const engine = new TokenMoveEngine({
      config,
      state: initialState,
      ...(options.generateBreakId
        ? { generateBreakId: options.generateBreakId }
        : {}),
    });

    const recovered = engine.recoverOrphanedExercise(now());
    const closedWindow = engine.closeActiveWindow();
    const clearedSample = engine.clearIntervalSampleAnchor();
    const reconciledSchedule = engine.reconcileScheduleAtStartup(now());
    if (
      recovered.changed ||
      closedWindow ||
      clearedSample ||
      reconciledSchedule.changed
    ) {
      try {
        await store.saveState(engine.getState());
      } catch {
        // Retain recovered/closed-window/reconciled state in memory fail-closed on startup save failure.
      }
    }

    const magpieClient =
      options.magpieClient ??
      new MagpieClient({ baseUrl: config.magpieBaseUrl });
    const platform = process.platform;
    if (
      platform === "win32" &&
      (!options.activityDetector || !options.notifier)
    ) {
      sharedWindowsHelper = new PowerShellWindowsHelper();
    }
    const ownsActivityHelper =
      sharedWindowsHelper !== undefined &&
      !options.activityDetector &&
      Boolean(options.notifier);
    const ownsNotifierHelper =
      sharedWindowsHelper !== undefined &&
      !options.notifier &&
      Boolean(options.activityDetector);

    activityDetector =
      options.activityDetector ??
      createPlatformActivityDetector({
        platform,
        ...(sharedWindowsHelper
          ? {
              windowsHelper: sharedWindowsHelper,
              ownsWindowsHelper: ownsActivityHelper,
            }
          : {}),
      });
    notifier =
      options.notifier ??
      createPlatformNotifier({
        homeDir,
        platform,
        ...(sharedWindowsHelper
          ? {
              windowsHelper: sharedWindowsHelper,
              ownsWindowsHelper: ownsNotifierHelper,
            }
          : {}),
      });

    const activeDetector = activityDetector;
    const activeNotifier = notifier;

    let magpieHealthy = true;
    let lastPollAtMs: number | null = null;
    let lastPresenceMode: "native" | "manual-fallback" | undefined;
    let lastPresenceReason: string | null = null;
    let stopping = false;
    let notifyInFlight = false;
    let activityTimer: ReturnType<typeof setTimeout> | null = null;
    let magpieTimer: ReturnType<typeof setTimeout> | null = null;
    let schedulerGeneration = 0;
    let consecutivePollErrors = 0;
    let lastSampleWallMs: number | null = null;
    let lastSampleUptimeMs: number | null = null;
    let hasPendingStateRollback = false;
    let pendingCommit: {
      txId: string;
      triggerMode: TriggerMode;
      intervalMs: number | null;
      updateAtMs: number;
      committedState: PersistedState;
    } | null = null;
    let stopPromise: Promise<void> | null = null;

    async function ensurePendingRollbackResolved(force = false): Promise<void> {
      if (!force && !hasPendingStateRollback && pendingCommit === null) {
        return;
      }
      const pendingCommittedTxId = await readConfigSettingsTxId(homeDir);
      await store.recoverPendingStateRollback(pendingCommittedTxId);
      if (
        pendingCommit !== null &&
        pendingCommittedTxId === pendingCommit.txId
      ) {
        config.triggerMode = pendingCommit.triggerMode;
        config.intervalMs = pendingCommit.intervalMs;
        engine.updateScheduleConfig(
          {
            triggerMode: pendingCommit.triggerMode,
            intervalMs: pendingCommit.intervalMs,
          },
          pendingCommit.updateAtMs,
        );
        engine.replaceState(pendingCommit.committedState);
        consecutivePollErrors = 0;
        rearmSchedulers();
      }
      pendingCommit = null;
      hasPendingStateRollback = false;
    }

    function checkSampleDiscontinuity(
      sampleWallMs: number,
      sampleUptimeMs: number,
    ): boolean {
      if (lastSampleWallMs === null || lastSampleUptimeMs === null) {
        return false;
      }
      const maxStepMs = Math.max(config.pollIntervalMs * 3, 15_000);
      const wallDelta = sampleWallMs - lastSampleWallMs;
      const uptimeDelta = sampleUptimeMs - lastSampleUptimeMs;
      return (
        wallDelta < 0 ||
        uptimeDelta < 0 ||
        wallDelta > maxStepMs ||
        Math.abs(wallDelta - uptimeDelta) > 2_000
      );
    }

    // Serialize all state mutations and disk writes through one promise chain.
    let queue: Promise<void> = Promise.resolve();
    function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
      const next = queue.then(fn, fn);
      queue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }

    // Serialize activity sampling and Magpie polling independently so slow HTTP/backoff never starves activity intervals.
    let activityQueue: Promise<void> = Promise.resolve();
    let pollQueue: Promise<void> = Promise.resolve();

    async function saveCandidate(
      candidate: TokenMoveEngine,
      invalidateAnchorsOnFailure: boolean,
    ): Promise<void> {
      const nextState = candidate.getState();
      try {
        await ensurePendingRollbackResolved();
        await store.saveState(nextState);
        engine.replaceState(nextState);
        engine.syncTransientPresenceFrom(candidate);
      } catch (err) {
        if (invalidateAnchorsOnFailure) {
          engine.closeActiveWindow();
          engine.clearIntervalSampleAnchor();
        }
        throw err;
      }
    }

    async function commitMutation<T>(
      fn: (draft: TokenMoveEngine) => { result: T; changed: boolean },
      commitOptions?: { closeWindowOnFailure?: boolean },
    ): Promise<T> {
      return runExclusive(async () => {
        if (stopping) {
          throw new Error("TokenMove daemon is stopping");
        }
        await ensurePendingRollbackResolved();
        const candidate = engine.clone();
        const { result, changed } = fn(candidate);
        if (changed) {
          await saveCandidate(
            candidate,
            commitOptions?.closeWindowOnFailure === true,
          );
        }
        return result;
      });
    }

    async function checkActivityFailClosed(): Promise<ActivityStatus> {
      try {
        const status = await activeDetector.check(config.maxIdleMs);
        lastPresenceMode = status.presenceMode;
        lastPresenceReason = status.reason ?? null;
        return status;
      } catch {
        lastPresenceMode = "manual-fallback";
        lastPresenceReason = "activity-probe-error";
        return {
          locked: true,
          idleMs: null,
          active: false,
          known: false,
          presenceMode: "manual-fallback",
          reason: "activity-probe-error",
        };
      }
    }

    function buildStatusPayload(): StudioStatusPayload {
      const state = engine.getState();
      return {
        ok: true,
        mode: "daemon",
        phase: state.phase,
        virtualTokens: state.cycleTokens,
        thresholdTokens: config.thresholdTokens,
        percent: engine.getPercent(),
        activeBreakId: state.activeBreakId,
        cycleStartedAtMs: state.cycleStartedAtMs,
        cycleGeneration: state.cycleGeneration,
        dueSinceMs: state.dueSinceMs,
        snoozedUntilMs: state.snoozedUntilMs,
        snoozeMinutes: Math.max(1, Math.round(config.snoozeDurationMs / 60_000)),
        cooldownUntilMs: state.cooldownUntilMs,
        activeWindowUntilMs: state.activeWindowUntilMs,
        lastNotifiedAtMs: state.lastNotifiedAtMs,
        originPolicy: state.originPolicy,
        triggerMode: config.triggerMode,
        intervalMinutes: engine.getIntervalMinutes(),
        intervalElapsedMs: state.activeIntervalElapsedMs,
        intervalRemainingMs: engine.getIntervalRemainingMs(),
        magpieHealthy,
        lastPollAtMs,
        ...(lastPresenceMode !== undefined
          ? {
              presenceMode: lastPresenceMode,
              presenceReason: lastPresenceReason,
            }
          : {}),
        coverageGaps: state.coverageGaps,
        stats: state.stats,
      };
    }

    async function notifyDueIfStillDue(
      expectedBreakId: string | null,
      notifyOptions?: { requireActivePresence?: boolean },
    ): Promise<boolean> {
      if (!startedServer || stopping || notifyInFlight) {
        return false;
      }
      const snap = engine.getState();
      if (snap.phase !== "DUE" || snap.activeBreakId !== expectedBreakId) {
        return false;
      }

      notifyInFlight = true;
      try {
        if (notifyOptions?.requireActivePresence !== false) {
          const freshActivity = await checkActivityFailClosed();
          if (!freshActivity.active || stopping) {
            return false;
          }
          const recheckSnap = engine.getState();
          if (
            recheckSnap.phase !== "DUE" ||
            recheckSnap.activeBreakId !== expectedBreakId
          ) {
            return false;
          }
        }
        const studioUrl = expectedBreakId
          ? `${startedServer.url}/?breakId=${encodeURIComponent(expectedBreakId)}`
          : startedServer.url;
        const snoozeUrl = `${startedServer.url}/api/snooze`;
        const snoozeMinutes = Math.max(
          1,
          Math.round(config.snoozeDurationMs / 60_000),
        );
        const res = await activeNotifier.notifyDue({
          studioUrl,
          snoozeUrl,
          breakId: expectedBreakId,
          snoozeMinutes,
        });
        if (!res.delivered || stopping) {
          return false;
        }
        const deliveredAtMs = now();
        return await runExclusive(async () => {
          if (stopping) {
            return false;
          }
          try {
            await ensurePendingRollbackResolved();
            const candidate = engine.clone();
            const out = candidate.recordNotificationDelivered(
              expectedBreakId,
              deliveredAtMs,
            );
            if (!out.changed) {
              return false;
            }
            await store.saveState(candidate.getState());
            engine.replaceState(candidate.getState());
          } catch {
            // OS already delivered the notification; retain throttle and count in memory
            // so the next task cannot spam a duplicate notification.
            engine.recordNotificationDelivered(expectedBreakId, deliveredAtMs);
            if (pendingCommit !== null) {
              const pendingEngine = new TokenMoveEngine({
                config: {
                  ...config,
                  triggerMode: pendingCommit.triggerMode,
                  intervalMs: pendingCommit.intervalMs,
                },
                state: pendingCommit.committedState,
              });
              if (
                pendingEngine.recordNotificationDelivered(
                  expectedBreakId,
                  deliveredAtMs,
                ).changed
              ) {
                pendingCommit.committedState = pendingEngine.getState();
              }
            }
          }
          return true;
        });
      } catch {
        // Never fail or block daemon state transitions on notification errors.
        return false;
      } finally {
        notifyInFlight = false;
      }
    }

    async function closeWindowIfInactive(
      activity: ActivityStatus,
    ): Promise<void> {
      await runExclusive(async () => {
        if (stopping) {
          return;
        }
        await ensurePendingRollbackResolved();
        const sampleWallMs = now();
        const sampleUptimeMs = uptimeMs();
        const discontinuity = checkSampleDiscontinuity(
          sampleWallMs,
          sampleUptimeMs,
        );
        if (activity.active && !discontinuity) {
          return;
        }
        lastSampleWallMs = null;
        lastSampleUptimeMs = null;
        const snap = engine.getState();
        const hasNaturalBreakReset =
          typeof config.naturalBreakResetMs === "number" &&
          Number.isFinite(config.naturalBreakResetMs) &&
          config.naturalBreakResetMs > 0;
        if (
          !hasNaturalBreakReset &&
          snap.activeWindowUntilMs === null &&
          snap.activeWindowStartedAtMs === null &&
          snap.lastIntervalSampleAtMs === null
        ) {
          return;
        }
        const candidate = engine.clone();
        const observed = candidate.onActivityObserved(sampleWallMs, false, {
          idleMs: activity.idleMs,
          ...(activity.known !== undefined ? { known: activity.known } : {}),
        });
        if (observed.changed) {
          try {
            await saveCandidate(candidate, true);
          } catch (err) {
            lastSampleWallMs = null;
            lastSampleUptimeMs = null;
            throw err;
          }
        } else {
          engine.syncTransientPresenceFrom(candidate);
        }
      });
    }

    async function getStatus(): Promise<StudioStatusPayload> {
      return runExclusive(async () => {
        if (stopping) {
          return buildStatusPayload();
        }
        let recoveryFailed = false;
        try {
          await ensurePendingRollbackResolved();
        } catch {
          // Keep pending rollback armed; if a tick mutation needs persistence below,
          // re-run recovery and re-clone from reconciled state before saving.
          recoveryFailed = true;
        }
        const candidate = engine.clone();
        const tick = candidate.onTick(now());
        if (tick.changed) {
          if (recoveryFailed) {
            await ensurePendingRollbackResolved();
            const reconciledCandidate = engine.clone();
            const reconciledTick = reconciledCandidate.onTick(now());
            if (reconciledTick.changed) {
              await saveCandidate(reconciledCandidate, false);
            }
          } else {
            await saveCandidate(candidate, false);
          }
        }
        return buildStatusPayload();
      });
    }

    const bridge: StudioBreakBridge = {
      mode: "daemon",
      getStatus,
      async startBreak(
        breakId: string,
        attemptId?: string,
        expectedSnoozeCount?: number,
      ): Promise<{
        ok: boolean;
        activeBreakId: string | null;
        attemptId?: string | null;
      }> {
        return commitMutation((draft) => {
          const { changed, attemptId: nextAttemptId } = draft.onBreakStart(
            breakId,
            now(),
            attemptId,
            expectedSnoozeCount,
          );
          return {
            changed,
            result: {
              ok: changed,
              activeBreakId: draft.getState().activeBreakId,
              attemptId: nextAttemptId,
            },
          };
        });
      },
      async cancelBreak(
        breakId: string,
        attemptId?: string,
      ): Promise<{ ok: boolean; activeBreakId: string | null }> {
        return commitMutation((draft) => {
          const { changed } = draft.onBreakCancel(breakId, now(), attemptId);
          const nextState = draft.getState();
          const cancelled = changed && nextState.phase !== "EXERCISING";
          return {
            changed,
            result: {
              ok: cancelled,
              activeBreakId: nextState.activeBreakId,
            },
          };
        });
      },
      async completeBreak(breakId: string): Promise<BreakCompleteResult> {
        return commitMutation((draft) => {
          const res = draft.onBreakComplete(breakId, now());
          return {
            changed: res.kind === "completed",
            result: {
              ...res,
              phase: draft.getState().phase,
            },
          };
        });
      },
      async snooze(
        minutes?: number,
        breakId?: string,
        attemptId?: string,
      ): Promise<{
        ok: boolean;
        snoozedUntilMs: number | null;
        phase?: string;
        snoozedCount?: number;
        inactive?: boolean;
        activeBreakId?: string | null;
        error?: string;
      }> {
        return commitMutation((draft) => {
          const res = draft.onSnooze(now(), minutes, breakId, attemptId);
          const nextState = draft.getState();
          return {
            changed: res.changed,
            result: {
              ok: res.changed,
              snoozedUntilMs: res.snoozedUntilMs,
              phase: nextState.phase,
              ...(res.changed
                ? { snoozedCount: nextState.stats.snoozedCount }
                : {}),
              ...(res.inactive
                ? {
                    inactive: true,
                    activeBreakId: res.activeBreakId,
                    error: "Break ID is not active",
                  }
                : res.changed
                  ? {}
                  : { error: "No active due break to snooze" }),
            },
          };
        });
      },
      async recordTaskStart(
        _source: string,
      ): Promise<{ ok: boolean; notified: boolean }> {
        if (stopping) {
          return { ok: false, notified: false };
        }
        const activity = await checkActivityFailClosed();
        if (stopping) {
          return { ok: false, notified: false };
        }

        const outcome = await runExclusive(async () => {
          if (stopping) {
            throw new Error("TokenMove daemon is stopping");
          }
          await ensurePendingRollbackResolved();
          const hookNowMs = now();
          const hookUptimeMs = uptimeMs();
          const discontinuity = checkSampleDiscontinuity(
            hookNowMs,
            hookUptimeMs,
          );
          const candidate = engine.clone();
          let preCleared = false;
          if (discontinuity) {
            const closed = candidate.closeActiveWindow();
            const cleared = candidate.clearIntervalSampleAnchor();
            preCleared = closed || cleared;
          }
          if (!activity.active) {
            lastSampleWallMs = null;
            lastSampleUptimeMs = null;
          }
          const { changed, shouldNotify } = candidate.onTaskStart(
            hookNowMs,
            activity.active,
          );
          if (changed || preCleared) {
            try {
              await saveCandidate(candidate, !activity.active || discontinuity);
            } catch (err) {
              lastSampleWallMs = null;
              lastSampleUptimeMs = null;
              throw err;
            }
          }
          if (
            activity.active &&
            (discontinuity ||
              lastSampleWallMs === null ||
              lastSampleUptimeMs === null)
          ) {
            lastSampleWallMs = hookNowMs;
            lastSampleUptimeMs = hookUptimeMs;
          }
          return {
            shouldNotify,
            activeBreakId: engine.getState().activeBreakId,
          };
        });

        let notified = false;
        if (outcome.shouldNotify && !stopping) {
          notified = await notifyDueIfStillDue(outcome.activeBreakId, {
            requireActivePresence: true,
          });
        }

        return { ok: true, notified };
      },
      triggerBreak,
      completeManualBreak,
      updateSettings,
    };

    async function triggerBreak(notify = false): Promise<{
      ok: boolean;
      breakId?: string;
      phase?: string;
      created?: boolean;
      notified?: boolean;
      studioUrl?: string;
      error?: string;
    }> {
      const outcome = await commitMutation((draft) => {
        const res = draft.onManualTrigger(now());
        return {
          changed: res.changed,
          result: res,
        };
      });

      let notified = false;
      if (notify && !stopping && outcome.phase === "DUE" && outcome.shouldNotify) {
        notified = await notifyDueIfStillDue(outcome.breakId, {
          requireActivePresence: false,
        });
      }

      const studioBaseUrl = startedServer ? startedServer.url : "";
      return {
        ok: true,
        breakId: outcome.breakId,
        phase: outcome.phase,
        created: outcome.created,
        notified,
        studioUrl: `${studioBaseUrl}/?breakId=${encodeURIComponent(outcome.breakId)}`,
      };
    }

    async function completeManualBreak(
      breakId: string,
      expectedCycleStartedAtMs?: number | null,
      expectedCycleGeneration?: number | null,
    ): Promise<BreakCompleteResult> {
      return commitMutation((draft) => {
        const res = draft.onManualBreakComplete(
          breakId,
          now(),
          expectedCycleStartedAtMs,
          expectedCycleGeneration,
        );
        return {
          changed: res.kind === "completed",
          result: {
            ...res,
            phase: draft.getState().phase,
          },
        };
      });
    }

    async function updateSettings(patch: StudioSettingsUpdate): Promise<{
      ok: boolean;
      status?: StudioStatusPayload;
      error?: string;
      validationError?: boolean;
      statusCode?: number;
    }> {
      return runExclusive(async () => {
        if (stopping) {
          return { ok: false, error: "TokenMove daemon is stopping" };
        }

        if (
          patch.triggerMode === undefined &&
          patch.intervalMinutes === undefined
        ) {
          return {
            ok: false,
            validationError: true,
            statusCode: 400,
            error: "At least one of triggerMode or intervalMinutes is required",
          };
        }

        // Reconcile any pending rollback or uncertain commit BEFORE deriving omitted fields from config.
        await ensurePendingRollbackResolved(true);

        let nextTriggerMode: TriggerMode;
        let nextIntervalMs: number | null;

        if (
          patch.triggerMode !== undefined &&
          patch.intervalMinutes !== undefined
        ) {
          if (
            (patch.triggerMode === "interval" ||
              patch.triggerMode === "hybrid") &&
            patch.intervalMinutes === null
          ) {
            return {
              ok: false,
              validationError: true,
              statusCode: 400,
              error:
                "intervalMinutes is required when triggerMode is interval or hybrid",
            };
          }
          nextTriggerMode = patch.triggerMode;
          nextIntervalMs =
            patch.intervalMinutes !== null
              ? patch.intervalMinutes * 60_000
              : null;
        } else if (patch.triggerMode !== undefined) {
          nextTriggerMode = patch.triggerMode;
          nextIntervalMs =
            patch.triggerMode === "token"
              ? null
              : (config.intervalMs ?? DEFAULT_INTERVAL_MS);
        } else {
          if (patch.intervalMinutes === null || patch.intervalMinutes === undefined) {
            nextTriggerMode = "token";
            nextIntervalMs = null;
          } else {
            nextTriggerMode =
              config.triggerMode === "token" ? "interval" : config.triggerMode;
            nextIntervalMs = patch.intervalMinutes * 60_000;
          }
        }

        if (
          nextTriggerMode === config.triggerMode &&
          nextIntervalMs === config.intervalMs
        ) {
          const currentDiskConfig = await loadConfigStrict(homeDir);
          if (
            currentDiskConfig.triggerMode === nextTriggerMode &&
            currentDiskConfig.intervalMs === nextIntervalMs
          ) {
            return {
              ok: true,
              status: buildStatusPayload(),
            };
          }

          const stagedConfig = await stageConfigPatchImpl(homeDir, {
            triggerMode: nextTriggerMode,
            intervalMs: nextIntervalMs,
          });
          try {
            await stagedConfig.commit();
          } catch (err) {
            await stagedConfig.abort();
            throw err;
          }

          return {
            ok: true,
            status: buildStatusPayload(),
          };
        }

        const candidate = engine.clone();
        const updateAtMs = now();
        candidate.updateScheduleConfig(
          { triggerMode: nextTriggerMode, intervalMs: nextIntervalMs },
          updateAtMs,
        );

        const settingsTxId = crypto.randomUUID();
        const stagedConfig = await stageConfigPatchImpl(homeDir, {
          triggerMode: nextTriggerMode,
          intervalMs: nextIntervalMs,
          settingsTxId,
        });

        let stateRollback: PreparedStateRollback;
        hasPendingStateRollback = true;
        try {
          stateRollback = await store.prepareStateRollback(settingsTxId);
        } catch (err) {
          await stagedConfig.abort();
          throw err;
        }

        try {
          await store.saveState(candidate.getState());
        } catch (err) {
          await stagedConfig.abort();
          try {
            await stateRollback.restore();
            hasPendingStateRollback = false;
          } catch {
            // Keep hasPendingStateRollback = true so subsequent writes recover before persisting.
          }
          throw err;
        }

        try {
          await stagedConfig.commit();
        } catch (err) {
          await stagedConfig.abort();
          let diskTxId: string | null | undefined;
          try {
            diskTxId = await readConfigSettingsTxId(homeDir);
          } catch {
            // Cannot confirm whether config rename happened; keep rollback files and pending flag intact.
            diskTxId = undefined;
          }

          if (diskTxId === settingsTxId) {
            // Config rename succeeded before a post-rename directory sync error: both config.json and
            // state.json already reflect the new settings. Keep in-memory state in sync with disk and
            // retain rollback files + hasPendingStateRollback until durability is confirmed.
            config.triggerMode = nextTriggerMode;
            config.intervalMs = nextIntervalMs;
            engine.updateScheduleConfig(
              { triggerMode: nextTriggerMode, intervalMs: nextIntervalMs },
              updateAtMs,
            );
            engine.replaceState(candidate.getState());
            consecutivePollErrors = 0;
            rearmSchedulers();
          } else if (diskTxId === undefined) {
            // Unreadable commit outcome: record candidate settings/state so deferred recovery can
            // reconcile in-memory state if config.json actually committed settingsTxId.
            pendingCommit = {
              txId: settingsTxId,
              triggerMode: nextTriggerMode,
              intervalMs: nextIntervalMs,
              updateAtMs,
              committedState: candidate.getState(),
            };
          } else {
            try {
              await stateRollback.restore();
              hasPendingStateRollback = false;
            } catch {
              // Keep hasPendingStateRollback = true so subsequent writes recover before persisting.
            }
          }
          throw err;
        }

        try {
          await stateRollback.discard();
          hasPendingStateRollback = false;
        } catch {
          // Config is already committed; keep hasPendingStateRollback = true so next write cleans up the backup.
        }

        config.triggerMode = nextTriggerMode;
        config.intervalMs = nextIntervalMs;
        engine.updateScheduleConfig(
          { triggerMode: nextTriggerMode, intervalMs: nextIntervalMs },
          updateAtMs,
        );
        engine.replaceState(candidate.getState());
        consecutivePollErrors = 0;
        rearmSchedulers();

        return {
          ok: true,
          status: buildStatusPayload(),
        };
      });
    }

    startedServer = await startStudioServer({
      host: "127.0.0.1",
      port: config.daemonPort,
      bridge,
      authToken,
    });

    function computeMagpieBackoffMs(errorCount: number): number {
      if (errorCount <= 0) {
        return config.pollIntervalMs;
      }
      const exponent = Math.min(errorCount, 5);
      return Math.min(MAX_POLL_BACKOFF_MS, config.pollIntervalMs * 2 ** exponent);
    }

    async function runSampleActivityOnce(): Promise<void> {
      if (stopping) {
        return;
      }

      const activity = await checkActivityFailClosed();
      if (stopping) {
        return;
      }

      const outcome = await runExclusive(async () => {
        if (stopping) {
          return null;
        }
        await ensurePendingRollbackResolved();

        const sampleWallMs = now();
        const sampleUptimeMs = uptimeMs();
        const discontinuity = checkSampleDiscontinuity(
          sampleWallMs,
          sampleUptimeMs,
        );

        const candidate = engine.clone();
        const observed = candidate.onActivityObserved(
          sampleWallMs,
          activity.active,
          {
            discontinuity,
            idleMs: activity.idleMs,
            ...(activity.known !== undefined ? { known: activity.known } : {}),
          },
        );
        if (observed.changed) {
          try {
            await saveCandidate(candidate, true);
          } catch (err) {
            lastSampleWallMs = null;
            lastSampleUptimeMs = null;
            throw err;
          }
        } else {
          engine.syncTransientPresenceFrom(candidate);
        }
        if (activity.active) {
          lastSampleWallMs = sampleWallMs;
          lastSampleUptimeMs = sampleUptimeMs;
        } else {
          lastSampleWallMs = null;
          lastSampleUptimeMs = null;
        }
        lastPollAtMs = sampleWallMs;
        const committedState = engine.getState();
        return {
          shouldNotify: observed.shouldNotify,
          notifyBreakId: committedState.activeBreakId,
        };
      });

      if (outcome && outcome.shouldNotify && !stopping) {
        await notifyDueIfStillDue(outcome.notifyBreakId, {
          requireActivePresence: true,
        });
      }
    }

    async function runPollMagpieOnce(expectedGen?: number): Promise<void> {
      const pollGen = expectedGen ?? schedulerGeneration;
      if (stopping || (expectedGen !== undefined && expectedGen !== schedulerGeneration)) {
        return;
      }

      const startSnap = await runExclusive(async () => {
        if (stopping) {
          return null;
        }
        await ensurePendingRollbackResolved();
        if (config.triggerMode === "interval") {
          if (pollGen === schedulerGeneration) {
            consecutivePollErrors = 0;
          }
          return null;
        }
        return engine.getState();
      });

      if (!startSnap || stopping) {
        return;
      }

      if (startSnap.cursor === null) {
        const res = await magpieClient.fetchNowCursor();
        if (stopping) {
          return;
        }
        const activity = await checkActivityFailClosed();
        if (stopping) {
          return;
        }
        if (!res.ok) {
          await closeWindowIfInactive(activity);
          if (pollGen === schedulerGeneration && config.triggerMode !== "interval") {
            magpieHealthy = false;
            consecutivePollErrors += 1;
            lastPollAtMs = now();
          }
          return;
        }
        await runExclusive(async () => {
          if (stopping) {
            return;
          }
          await ensurePendingRollbackResolved();
          if (config.triggerMode === "interval") {
            return;
          }
          const pageNowMs = now();
          const pageUptimeMs = uptimeMs();
          const discontinuity = checkSampleDiscontinuity(
            pageNowMs,
            pageUptimeMs,
          );
          const effectiveActive = activity.active && !discontinuity;
          if (!effectiveActive) {
            lastSampleWallMs = null;
            lastSampleUptimeMs = null;
          }
          if (engine.getState().cursor !== null) {
            if (!effectiveActive) {
              const candidate = engine.clone();
              const observed = candidate.onActivityObserved(pageNowMs, false);
              if (observed.changed) {
                try {
                  await saveCandidate(candidate, true);
                } catch (err) {
                  lastSampleWallMs = null;
                  lastSampleUptimeMs = null;
                  throw err;
                }
              }
            }
            if (pollGen === schedulerGeneration) {
              magpieHealthy = true;
              consecutivePollErrors = 0;
              lastPollAtMs = pageNowMs;
            }
            return;
          }
          const candidate = engine.clone();
          const applied = candidate.applyMagpiePage(
            {
              rows: [],
              deleted: [],
              next_cursor: res.cursor,
              has_more: false,
            },
            pageNowMs,
            effectiveActive,
          );
          if (applied.changed) {
            try {
              await saveCandidate(candidate, true);
            } catch (err) {
              lastSampleWallMs = null;
              lastSampleUptimeMs = null;
              throw err;
            }
          }
          if (pollGen === schedulerGeneration) {
            magpieHealthy = true;
            consecutivePollErrors = 0;
            lastPollAtMs = pageNowMs;
          }
        });
        return;
      }

      let expectedCursor: string | null = startSnap.cursor;

      for (let pageIndex = 0; pageIndex < MAX_PAGES_PER_POLL; pageIndex += 1) {
        if (stopping || expectedCursor === null) {
          break;
        }

        const res = await magpieClient.fetchPage(
          expectedCursor,
          MAGPIE_PAGE_LIMIT,
        );
        if (stopping) {
          break;
        }

        const activity = await checkActivityFailClosed();
        if (stopping) {
          break;
        }

        if (res.kind === "ok") {
          const cursorToVerify = expectedCursor;
          const pageOutcome = await runExclusive(async () => {
            if (stopping) {
              return {
                aborted: true as const,
                shouldNotify: false,
                notifyBreakId: null as string | null,
                nextCursor: null as string | null,
              };
            }
            await ensurePendingRollbackResolved();
            if (config.triggerMode === "interval") {
              return {
                aborted: true as const,
                shouldNotify: false,
                notifyBreakId: null as string | null,
                nextCursor: null as string | null,
              };
            }
            const pageNowMs = now();
            const pageUptimeMs = uptimeMs();
            const discontinuity = checkSampleDiscontinuity(
              pageNowMs,
              pageUptimeMs,
            );
            const effectiveActive = activity.active && !discontinuity;
            if (!effectiveActive) {
              lastSampleWallMs = null;
              lastSampleUptimeMs = null;
            }
            if (engine.getState().cursor !== cursorToVerify) {
              if (!effectiveActive) {
                const candidate = engine.clone();
                const observed = candidate.onActivityObserved(pageNowMs, false);
                if (observed.changed) {
                  try {
                    await saveCandidate(candidate, true);
                  } catch (err) {
                    lastSampleWallMs = null;
                    lastSampleUptimeMs = null;
                    throw err;
                  }
                }
              }
              return {
                aborted: true as const,
                shouldNotify: false,
                notifyBreakId: null as string | null,
                nextCursor: null as string | null,
              };
            }
            const candidate = engine.clone();
            const applied = candidate.applyMagpiePage(
              res.page,
              pageNowMs,
              effectiveActive,
            );
            if (applied.changed) {
              try {
                await saveCandidate(candidate, true);
              } catch (err) {
                lastSampleWallMs = null;
                lastSampleUptimeMs = null;
                throw err;
              }
            }
            if (pollGen === schedulerGeneration) {
              magpieHealthy = true;
              consecutivePollErrors = 0;
              lastPollAtMs = pageNowMs;
            }
            const committedState = engine.getState();
            return {
              aborted: false as const,
              shouldNotify: applied.shouldNotify,
              notifyBreakId: committedState.activeBreakId,
              nextCursor: committedState.cursor,
            };
          });

          if (pageOutcome.aborted) {
            break;
          }
          if (pageOutcome.shouldNotify && !stopping) {
            await notifyDueIfStillDue(pageOutcome.notifyBreakId, {
              requireActivePresence: true,
            });
          }
          if (
            stopping ||
            !res.page.has_more ||
            res.page.next_cursor === expectedCursor
          ) {
            break;
          }
          expectedCursor = pageOutcome.nextCursor;
          continue;
        }

        await closeWindowIfInactive(activity);
        if (stopping) {
          break;
        }

        if (res.kind === "cursor-expired") {
          const reanchor = await magpieClient.fetchNowCursor();
          if (stopping) {
            break;
          }
          const reanchorActivity = await checkActivityFailClosed();
          if (stopping) {
            break;
          }
          if (reanchor.ok) {
            const cursorToVerify = expectedCursor;
            await runExclusive(async () => {
              if (stopping) {
                return;
              }
              await ensurePendingRollbackResolved();
              if (config.triggerMode === "interval") {
                return;
              }
              const pageNowMs = now();
              const pageUptimeMs = uptimeMs();
              const discontinuity = checkSampleDiscontinuity(
                pageNowMs,
                pageUptimeMs,
              );
              const effectiveActive = reanchorActivity.active && !discontinuity;
              if (!effectiveActive) {
                lastSampleWallMs = null;
                lastSampleUptimeMs = null;
              }
              if (engine.getState().cursor !== cursorToVerify) {
                if (!effectiveActive) {
                  const candidate = engine.clone();
                  const observed = candidate.onActivityObserved(pageNowMs, false);
                  if (observed.changed) {
                    try {
                      await saveCandidate(candidate, true);
                    } catch (err) {
                      lastSampleWallMs = null;
                      lastSampleUptimeMs = null;
                      throw err;
                    }
                  }
                }
                return;
              }
              const candidate = engine.clone();
              candidate.recordCoverageGap(
                reanchor.cursor,
                `${res.code} (HTTP ${res.status})`,
                pageNowMs,
              );
              if (!effectiveActive) {
                candidate.onActivityObserved(pageNowMs, false);
              }
              try {
                await saveCandidate(candidate, true);
              } catch (err) {
                lastSampleWallMs = null;
                lastSampleUptimeMs = null;
                throw err;
              }
              if (pollGen === schedulerGeneration) {
                magpieHealthy = true;
                consecutivePollErrors = 0;
                lastPollAtMs = pageNowMs;
              }
            });
          } else {
            await closeWindowIfInactive(reanchorActivity);
            if (pollGen === schedulerGeneration && config.triggerMode !== "interval") {
              magpieHealthy = false;
              consecutivePollErrors += 1;
              lastPollAtMs = now();
            }
          }
          break;
        }

        if (pollGen === schedulerGeneration && config.triggerMode !== "interval") {
          magpieHealthy = false;
          consecutivePollErrors += 1;
          lastPollAtMs = now();
        }
        break;
      }
    }

    function sampleActivityOnce(): Promise<void> {
      const next = activityQueue.then(
        runSampleActivityOnce,
        runSampleActivityOnce,
      );
      activityQueue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }

    function pollMagpieOnce(expectedGen?: number): Promise<void> {
      const run = () => runPollMagpieOnce(expectedGen);
      const next = pollQueue.then(run, run);
      pollQueue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }

    async function pollOnce(): Promise<void> {
      await sampleActivityOnce();
      await pollMagpieOnce();
    }

    async function tickOnce(): Promise<void> {
      await runExclusive(async () => {
        if (stopping) {
          return;
        }
        await ensurePendingRollbackResolved();
        const candidate = engine.clone();
        const tick = candidate.onTick(now());
        if (tick.changed) {
          await saveCandidate(candidate, false);
        }
      });
    }

    function clearSchedulers(): void {
      if (activityTimer !== null) {
        clearTimeout(activityTimer);
        activityTimer = null;
      }
      if (magpieTimer !== null) {
        clearTimeout(magpieTimer);
        magpieTimer = null;
      }
    }

    function triggerScheduledActivitySample(gen: number): void {
      if (stopping || gen !== schedulerGeneration) {
        return;
      }
      void sampleActivityOnce()
        .catch(() => {
          // Errors (such as ENOSPC) already invalidated anchors; keep activity sampling alive.
        })
        .finally(() => {
          if (gen === schedulerGeneration) {
            scheduleNextActivitySample(gen);
          }
        });
    }

    function scheduleNextActivitySample(gen: number): void {
      if (
        stopping ||
        options.enablePolling === false ||
        gen !== schedulerGeneration
      ) {
        return;
      }
      if (activityTimer !== null) {
        clearTimeout(activityTimer);
      }
      activityTimer = setTimeout(() => {
        activityTimer = null;
        if (stopping || gen !== schedulerGeneration) {
          return;
        }
        triggerScheduledActivitySample(gen);
      }, config.pollIntervalMs);
      activityTimer.unref();
    }

    function triggerScheduledMagpiePoll(gen: number): void {
      if (
        stopping ||
        gen !== schedulerGeneration ||
        config.triggerMode === "interval"
      ) {
        return;
      }
      void pollMagpieOnce(gen)
        .catch(() => {
          if (gen === schedulerGeneration && config.triggerMode !== "interval") {
            consecutivePollErrors += 1;
          }
        })
        .finally(() => {
          if (gen === schedulerGeneration) {
            scheduleNextMagpiePoll(gen);
          }
        });
    }

    function scheduleNextMagpiePoll(gen: number): void {
      if (
        stopping ||
        options.enablePolling === false ||
        gen !== schedulerGeneration ||
        config.triggerMode === "interval"
      ) {
        return;
      }
      if (magpieTimer !== null) {
        clearTimeout(magpieTimer);
      }
      const delayMs = computeMagpieBackoffMs(consecutivePollErrors);
      magpieTimer = setTimeout(() => {
        magpieTimer = null;
        if (stopping || gen !== schedulerGeneration) {
          return;
        }
        triggerScheduledMagpiePoll(gen);
      }, delayMs);
      magpieTimer.unref();
    }

    function rearmSchedulers(): void {
      schedulerGeneration += 1;
      clearSchedulers();
      if (stopping || options.enablePolling === false) {
        return;
      }
      const gen = schedulerGeneration;
      scheduleNextActivitySample(gen);
      if (config.triggerMode !== "interval") {
        scheduleNextMagpiePoll(gen);
      }
    }

    if (options.enablePolling !== false) {
      const gen = schedulerGeneration;
      triggerScheduledActivitySample(gen);
      if (config.triggerMode !== "interval") {
        triggerScheduledMagpiePoll(gen);
      }
    }

    const activeServer = startedServer;

    async function stop(): Promise<void> {
      if (stopPromise !== null) {
        return stopPromise;
      }
      stopPromise = (async () => {
        stopping = true;
        schedulerGeneration += 1;
        clearSchedulers();
        try {
          await new Promise<void>((resolve, reject) => {
            activeServer.server.close((error) => {
              if (error) {
                reject(error);
                return;
              }
              resolve();
            });
            activeServer.server.closeIdleConnections();
          });
        } finally {
          await Promise.allSettled([activityQueue, pollQueue]);
          await queue;
          await Promise.allSettled([
            activeDetector.dispose?.(),
            activeNotifier.dispose?.(),
            sharedWindowsHelper?.dispose(),
          ]);
          await lock.release();
        }
      })();
      return stopPromise;
    }

    return {
      homeDir,
      config,
      url: activeServer.url,
      port: activeServer.port,
      authToken,
      getStatus,
      triggerBreak,
      completeManualBreak,
      updateSettings,
      sampleActivityOnce,
      pollOnce,
      tickOnce,
      stop,
    };
  } catch (error) {
    if (startedServer !== null) {
      const serverToClose = startedServer.server;
      await new Promise<void>((resolve) => {
        serverToClose.close(() => resolve());
        serverToClose.closeIdleConnections();
      }).catch(() => {});
    }
    await Promise.allSettled([
      activityDetector?.dispose?.(),
      notifier?.dispose?.(),
      sharedWindowsHelper?.dispose(),
    ]);
    await lock.release().catch(() => {});
    throw error;
  }
}
