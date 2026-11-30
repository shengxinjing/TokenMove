import crypto from "node:crypto";
import type {
  DaemonPhase,
  MagpieChangePage,
  MagpieUsageRow,
  OriginPolicy,
  PersistedState,
  TokenMoveConfig,
  TriggerMode,
} from "./types.js";

const MAX_COVERAGE_GAPS = 20;
const MAX_COMPLETED_BREAKS = 100;
const MAX_CANCELLED_ATTEMPT_IDS = 32;
export const EXERCISING_LEASE_MS = 6 * 60_000;

export function createInitialState(
  nowMs: number,
  originPolicy: OriginPolicy = "gateway-only",
): PersistedState {
  return {
    version: 1,
    phase: "CHARGING",
    cursor: null,
    originPolicy,
    cycleLedger: {},
    cycleTokens: 0,
    activeBreakId: null,
    completedBreaks: {},
    activeWindowStartedAtMs: null,
    activeWindowUntilMs: null,
    cycleStartedAtMs: nowMs,
    cycleGeneration: 0,
    activeAttemptId: null,
    cancelledAttemptIds: [],
    exercisingUntilMs: null,
    dueSinceMs: null,
    snoozedUntilMs: null,
    cooldownUntilMs: null,
    lastNotifiedAtMs: null,
    activeIntervalElapsedMs: 0,
    lastIntervalSampleAtMs: null,
    scheduleTriggerMode: null,
    scheduleIntervalMs: null,
    coverageGaps: [],
    stats: {
      completedCount: 0,
      snoozedCount: 0,
      notifiedCount: 0,
    },
    updatedAtMs: nowMs,
  };
}

/**
 * Extract virtual tokens from a Magpie usage row.
 * Empirical verification shows `out` already includes `reasoning`, and
 * `cache_read` is excluded to avoid false triggers on prompt caching.
 */
export function extractVirtualTokens(row: MagpieUsageRow): number {
  if (typeof row.out !== "number" || !Number.isFinite(row.out) || row.out <= 0) {
    return 0;
  }
  return Math.floor(row.out);
}

function parseRowTimestampMs(row: MagpieUsageRow): number | null {
  if (typeof row.t !== "string" || row.t.trim().length === 0) {
    return null;
  }
  const ms = Date.parse(row.t);
  return Number.isFinite(ms) ? ms : null;
}

function setSafeRecordValue<T>(
  record: Record<string, T>,
  key: string,
  value: T,
): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function cloneSafeRecord<T>(record: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    setSafeRecordValue(out, key, value);
  }
  return out;
}

function cloneState(state: PersistedState): PersistedState {
  return {
    ...state,
    cycleLedger: cloneSafeRecord(state.cycleLedger),
    completedBreaks: cloneSafeRecord(state.completedBreaks),
    cancelledAttemptIds: [...state.cancelledAttemptIds],
    coverageGaps: state.coverageGaps.map((gap) => ({ ...gap })),
    stats: { ...state.stats },
  };
}

export type BreakCompleteResult =
  | { kind: "already-completed"; completedAt: string }
  | { kind: "inactive"; activeBreakId: string | null }
  | { kind: "completed"; completedAt: string; resetCycle?: boolean };

export interface TokenMoveEngineOptions {
  config: TokenMoveConfig;
  state?: PersistedState;
  generateBreakId?: () => string;
}

export class TokenMoveEngine {
  private config: TokenMoveConfig;
  private readonly generateBreakId: () => string;
  private state: PersistedState;
  private pendingIdleActiveMs = 0;
  private verifiedInactiveSinceMs: number | null = null;

  constructor(options: TokenMoveEngineOptions) {
    this.config = { ...options.config };
    this.generateBreakId =
      options.generateBreakId ?? (() => crypto.randomUUID());
    this.state = options.state
      ? cloneState(options.state)
      : createInitialState(Date.now(), this.config.originPolicy);

    if (options.state && options.state.originPolicy !== this.config.originPolicy) {
      this.state.originPolicy = this.config.originPolicy;
      if (this.state.phase === "CHARGING") {
        this.state.cycleLedger = {};
        this.state.cycleTokens = 0;
        this.state.cycleStartedAtMs = this.state.updatedAtMs;
        this.state.cycleGeneration += 1;
      }
    } else {
      this.state.originPolicy = this.config.originPolicy;
    }
  }

  getState(): PersistedState {
    return cloneState(this.state);
  }

  getConfig(): TokenMoveConfig {
    return { ...this.config };
  }

  replaceState(nextState: PersistedState): void {
    this.state = cloneState(nextState);
  }

  clone(): TokenMoveEngine {
    const cloned = new TokenMoveEngine({
      config: this.config,
      state: this.state,
      generateBreakId: this.generateBreakId,
    });
    cloned.pendingIdleActiveMs = this.pendingIdleActiveMs;
    cloned.verifiedInactiveSinceMs = this.verifiedInactiveSinceMs;
    return cloned;
  }

  syncTransientPresenceFrom(other: TokenMoveEngine): void {
    this.pendingIdleActiveMs = other.pendingIdleActiveMs;
    this.verifiedInactiveSinceMs = other.verifiedInactiveSinceMs;
  }

  getIntervalMinutes(): number | null {
    return this.config.intervalMs !== null
      ? Math.max(1, Math.round(this.config.intervalMs / 60_000))
      : null;
  }

  getIntervalRemainingMs(): number | null {
    if (
      (this.config.triggerMode === "interval" ||
        this.config.triggerMode === "hybrid") &&
      this.config.intervalMs !== null
    ) {
      if (
        this.state.phase === "DUE" ||
        this.state.phase === "SNOOZED" ||
        this.state.phase === "EXERCISING"
      ) {
        return 0;
      }
      return Math.max(0, this.config.intervalMs - this.state.activeIntervalElapsedMs);
    }
    return null;
  }

  getPercent(): number {
    if (
      this.state.phase === "DUE" ||
      this.state.phase === "SNOOZED" ||
      this.state.phase === "EXERCISING"
    ) {
      return 100;
    }
    const tokenPct = Math.min(
      100,
      Math.round((this.state.cycleTokens / this.config.thresholdTokens) * 100),
    );
    const intervalPct =
      this.config.intervalMs !== null && this.config.intervalMs > 0
        ? Math.min(
            100,
            Math.round(
              (this.state.activeIntervalElapsedMs / this.config.intervalMs) * 100,
            ),
          )
        : 0;
    if (this.config.triggerMode === "interval") {
      return intervalPct;
    }
    if (this.config.triggerMode === "hybrid") {
      return this.state.phase === "COOLDOWN"
        ? intervalPct
        : Math.max(tokenPct, intervalPct);
    }
    return this.state.phase === "COOLDOWN" ? 0 : tokenPct;
  }

  private advanceTimers(nowMs: number): boolean {
    if (
      this.state.phase === "COOLDOWN" &&
      this.state.cooldownUntilMs !== null &&
      nowMs >= this.state.cooldownUntilMs
    ) {
      this.state.cycleStartedAtMs = this.state.cooldownUntilMs;
      this.state.cycleGeneration += 1;
      this.state.phase = "CHARGING";
      this.state.cooldownUntilMs = null;
      this.state.cycleTokens = 0;
      this.state.cycleLedger = {};
      this.state.updatedAtMs = nowMs;
      return true;
    }

    if (
      this.state.phase === "SNOOZED" &&
      this.state.snoozedUntilMs !== null &&
      nowMs >= this.state.snoozedUntilMs
    ) {
      this.state.phase = "DUE";
      this.state.snoozedUntilMs = null;
      this.state.updatedAtMs = nowMs;
      return true;
    }

    if (
      this.state.phase === "EXERCISING" &&
      this.state.exercisingUntilMs !== null &&
      nowMs >= this.state.exercisingUntilMs
    ) {
      if (
        this.state.snoozedUntilMs !== null &&
        nowMs < this.state.snoozedUntilMs
      ) {
        this.state.phase = "SNOOZED";
      } else {
        this.state.phase = "DUE";
        this.state.snoozedUntilMs = null;
      }
      this.state.activeAttemptId = null;
      this.state.exercisingUntilMs = null;
      this.state.updatedAtMs = nowMs;
      return true;
    }

    return false;
  }

  recoverOrphanedExercise(nowMs: number): { changed: boolean } {
    if (this.state.phase !== "EXERCISING") {
      return { changed: false };
    }
    if (
      this.state.snoozedUntilMs !== null &&
      nowMs < this.state.snoozedUntilMs
    ) {
      this.state.phase = "SNOOZED";
    } else {
      this.state.phase = "DUE";
      this.state.snoozedUntilMs = null;
    }
    this.state.activeAttemptId = null;
    this.state.exercisingUntilMs = null;
    this.state.updatedAtMs = nowMs;
    return { changed: true };
  }

  private isRowAllowed(row: MagpieUsageRow): boolean {
    if (this.config.originPolicy === "gateway-only") {
      return row.origin === "gateway";
    }
    return true;
  }

  closeActiveWindow(): boolean {
    if (
      this.state.activeWindowStartedAtMs !== null ||
      this.state.activeWindowUntilMs !== null
    ) {
      this.state.activeWindowStartedAtMs = null;
      this.state.activeWindowUntilMs = null;
      return true;
    }
    return false;
  }

  clearIntervalSampleAnchor(): boolean {
    this.pendingIdleActiveMs = 0;
    if (this.state.lastIntervalSampleAtMs !== null) {
      this.state.lastIntervalSampleAtMs = null;
      return true;
    }
    return false;
  }

  private enterDueFromCharging(nowMs: number): string {
    const breakId = this.generateBreakId();
    this.state.phase = "DUE";
    this.state.activeBreakId = breakId;
    this.state.activeAttemptId = null;
    this.state.cancelledAttemptIds = [];
    this.state.exercisingUntilMs = null;
    this.state.dueSinceMs = nowMs;
    this.state.snoozedUntilMs = null;
    this.state.cooldownUntilMs = null;
    this.state.lastNotifiedAtMs = null;
    this.state.cycleLedger = {};
    this.state.lastIntervalSampleAtMs = null;
    this.pendingIdleActiveMs = 0;
    return breakId;
  }

  onActivityObserved(
    nowMs: number,
    systemActive: boolean,
    options?: {
      discontinuity?: boolean;
      idleMs?: number | null;
      known?: boolean;
      naturalBreakResetMs?: number | null;
    },
  ): { changed: boolean; shouldNotify: boolean; transitionedToDue: boolean } {
    const prevPhase = this.state.phase;
    let changed = this.advanceTimers(nowMs);
    let shouldNotify = false;
    let transitionedToDue = false;

    const intervalEnabled =
      (this.config.triggerMode === "interval" ||
        this.config.triggerMode === "hybrid") &&
      this.config.intervalMs !== null;

    if (
      prevPhase === "SNOOZED" &&
      this.state.phase === "DUE" &&
      systemActive &&
      intervalEnabled
    ) {
      shouldNotify = true;
    }

    const maxStepMs = Math.max(this.config.pollIntervalMs * 3, 15_000);
    const hasIntervalGap =
      this.state.lastIntervalSampleAtMs !== null &&
      (nowMs - this.state.lastIntervalSampleAtMs <= 0 ||
        nowMs - this.state.lastIntervalSampleAtMs > maxStepMs);
    const hasGap = options?.discontinuity === true || hasIntervalGap;

    if (!systemActive || hasGap) {
      this.pendingIdleActiveMs = 0;
      if (this.closeActiveWindow()) {
        changed = true;
      }
    }

    if (!systemActive) {
      if (this.clearIntervalSampleAnchor()) {
        changed = true;
      }
      const effectiveResetMs =
        options?.naturalBreakResetMs !== undefined
          ? options.naturalBreakResetMs
          : (this.config.naturalBreakResetMs ?? null);
      if (
        typeof effectiveResetMs === "number" &&
        Number.isFinite(effectiveResetMs) &&
        effectiveResetMs > 0
      ) {
        if (options?.known === true) {
          if (this.verifiedInactiveSinceMs === null) {
            this.verifiedInactiveSinceMs = nowMs;
          }
          const observedIdleMs =
            typeof options.idleMs === "number" &&
            Number.isFinite(options.idleMs) &&
            options.idleMs >= 0
              ? options.idleMs
              : 0;
          const absenceDurationMs = Math.max(
            nowMs - this.verifiedInactiveSinceMs,
            observedIdleMs,
          );
          if (absenceDurationMs >= effectiveResetMs) {
            if (this.state.activeIntervalElapsedMs > 0) {
              this.state.activeIntervalElapsedMs = 0;
              changed = true;
            }
            this.pendingIdleActiveMs = 0;
            if (
              this.config.triggerMode === "interval" &&
              (this.state.phase === "DUE" || this.state.phase === "SNOOZED")
            ) {
              this.state.phase = "CHARGING";
              this.state.activeBreakId = null;
              this.state.activeAttemptId = null;
              this.state.cancelledAttemptIds = [];
              this.state.exercisingUntilMs = null;
              this.state.dueSinceMs = null;
              this.state.snoozedUntilMs = null;
              this.state.lastNotifiedAtMs = null;
              this.state.cycleStartedAtMs = nowMs;
              this.state.cycleGeneration += 1;
              changed = true;
            }
          }
        }
      }
    } else if (intervalEnabled) {
      this.verifiedInactiveSinceMs = null;
      const canAccumulate =
        this.state.phase === "CHARGING" ||
        (this.config.triggerMode === "hybrid" && this.state.phase === "COOLDOWN");
      if (canAccumulate) {
        if (!hasGap && this.state.lastIntervalSampleAtMs !== null) {
          const deltaMs = nowMs - this.state.lastIntervalSampleAtMs;
          if (deltaMs > 0 && deltaMs <= maxStepMs) {
            if (
              typeof options?.idleMs === "number" &&
              Number.isFinite(options.idleMs) &&
              options.idleMs >= 0
            ) {
              const lastInputAtMs = nowMs - options.idleMs;
              if (lastInputAtMs > this.state.lastIntervalSampleAtMs) {
                const maxFlushMs = this.config.maxIdleMs + maxStepMs;
                const creditMs = Math.min(
                  maxFlushMs,
                  deltaMs + this.pendingIdleActiveMs,
                );
                this.state.activeIntervalElapsedMs += creditMs;
                this.pendingIdleActiveMs = 0;
                changed = true;
              } else {
                this.pendingIdleActiveMs = Math.min(
                  this.config.maxIdleMs,
                  this.pendingIdleActiveMs + deltaMs,
                );
              }
            } else {
              this.state.activeIntervalElapsedMs += deltaMs;
              changed = true;
            }
          }
        }
        if (this.state.lastIntervalSampleAtMs !== nowMs) {
          this.state.lastIntervalSampleAtMs = nowMs;
          changed = true;
        }
        if (this.state.activeIntervalElapsedMs >= this.config.intervalMs!) {
          this.enterDueFromCharging(nowMs);
          this.state.activeIntervalElapsedMs = this.config.intervalMs!;
          changed = true;
          shouldNotify = true;
          transitionedToDue = true;
        }
      } else {
        if (this.clearIntervalSampleAnchor()) {
          changed = true;
        }
        if (this.state.phase === "DUE" && !shouldNotify) {
          const throttleElapsed =
            this.state.lastNotifiedAtMs === null ||
            nowMs - this.state.lastNotifiedAtMs >= this.config.remindThrottleMs;
          if (throttleElapsed) {
            shouldNotify = true;
          }
        }
      }
    } else {
      this.verifiedInactiveSinceMs = null;
      if (this.clearIntervalSampleAnchor()) {
        changed = true;
      }
    }

    if (changed) {
      this.state.updatedAtMs = nowMs;
    }
    return { changed, shouldNotify, transitionedToDue };
  }

  applyMagpiePage(
    page: MagpieChangePage,
    nowMs: number,
    systemActive: boolean,
  ): { changed: boolean; shouldNotify: boolean; transitionedToDue: boolean } {
    let changed = this.advanceTimers(nowMs);
    if (!systemActive) {
      if (this.closeActiveWindow()) {
        changed = true;
      }
      if (this.clearIntervalSampleAnchor()) {
        changed = true;
      }
    }

    if (this.state.cursor !== page.next_cursor) {
      this.state.cursor = page.next_cursor;
      changed = true;
    }

    const windowOpen =
      systemActive &&
      this.state.activeWindowUntilMs !== null &&
      nowMs <= this.state.activeWindowUntilMs;

    if (this.state.phase === "CHARGING" && this.config.triggerMode !== "interval") {
      const deletedSet = new Set<string>(
        Array.isArray(page.deleted) ? page.deleted : [],
      );

      for (const deletedId of deletedSet) {
        if (Object.prototype.hasOwnProperty.call(this.state.cycleLedger, deletedId)) {
          delete this.state.cycleLedger[deletedId];
          changed = true;
        }
      }

      if (Array.isArray(page.rows)) {
        for (const row of page.rows) {
          if (!row.id || deletedSet.has(row.id) || !this.isRowAllowed(row)) {
            continue;
          }
          if (
            row.out !== undefined &&
            (typeof row.out !== "number" ||
              !Number.isFinite(row.out) ||
              row.out < 0)
          ) {
            continue;
          }

          const tokens = extractVirtualTokens(row);
          const alreadyTracked = Object.prototype.hasOwnProperty.call(
            this.state.cycleLedger,
            row.id,
          );
          const rowTimeMs = parseRowTimestampMs(row);
          const rowPositiveEligible =
            windowOpen &&
            rowTimeMs !== null &&
            rowTimeMs >= this.state.cycleStartedAtMs &&
            this.state.activeWindowStartedAtMs !== null &&
            rowTimeMs >= this.state.activeWindowStartedAtMs &&
            rowTimeMs <= this.state.activeWindowUntilMs!;

          if (alreadyTracked) {
            const prev = this.state.cycleLedger[row.id] ?? 0;
            if (tokens < prev) {
              setSafeRecordValue(this.state.cycleLedger, row.id, tokens);
              changed = true;
            } else if (tokens > prev && rowPositiveEligible) {
              setSafeRecordValue(this.state.cycleLedger, row.id, tokens);
              changed = true;
            }
          } else if (rowPositiveEligible) {
            setSafeRecordValue(this.state.cycleLedger, row.id, tokens);
            changed = true;
          }
        }
      }

      let rawSum = 0;
      for (const value of Object.values(this.state.cycleLedger)) {
        rawSum += value;
      }

      if (rawSum >= this.config.thresholdTokens) {
        this.state.cycleTokens = this.config.thresholdTokens;
        this.enterDueFromCharging(nowMs);
        // Discard overflow and ledger so concurrent bursts create at most one break.
        // lastNotifiedAtMs and notifiedCount are recorded only after OS delivery acceptance.
        this.state.updatedAtMs = nowMs;
        return {
          changed: true,
          shouldNotify: true,
          transitionedToDue: true,
        };
      }

      if (this.state.cycleTokens !== rawSum) {
        this.state.cycleTokens = rawSum;
        changed = true;
      }
    }

    if (changed) {
      this.state.updatedAtMs = nowMs;
    }

    return {
      changed,
      shouldNotify: false,
      transitionedToDue: false,
    };
  }

  recordCoverageGap(newCursor: string, reason: string, nowMs: number): void {
    this.state.cursor = newCursor;
    this.state.coverageGaps.push({ atMs: nowMs, reason });
    if (this.state.coverageGaps.length > MAX_COVERAGE_GAPS) {
      this.state.coverageGaps = this.state.coverageGaps.slice(-MAX_COVERAGE_GAPS);
    }
    this.state.updatedAtMs = nowMs;
  }

  onTaskStart(
    nowMs: number,
    systemActive: boolean,
  ): { changed: boolean; shouldNotify: boolean } {
    let changed = this.advanceTimers(nowMs);
    let shouldNotify = false;

    if (!systemActive) {
      if (this.closeActiveWindow()) {
        changed = true;
      }
      if (this.clearIntervalSampleAnchor()) {
        changed = true;
      }
    } else {
      const hasLiveWindow =
        this.state.activeWindowUntilMs !== null &&
        nowMs <= this.state.activeWindowUntilMs;

      if (!hasLiveWindow) {
        this.state.activeWindowStartedAtMs = nowMs;
        this.state.activeWindowUntilMs = nowMs + this.config.activeWindowMs;
        changed = true;
      } else {
        if (this.state.activeWindowStartedAtMs === null) {
          this.state.activeWindowStartedAtMs = nowMs;
          changed = true;
        }
        const nextWindowUntil = Math.max(
          this.state.activeWindowUntilMs!,
          nowMs + this.config.activeWindowMs,
        );
        if (this.state.activeWindowUntilMs !== nextWindowUntil) {
          this.state.activeWindowUntilMs = nextWindowUntil;
          changed = true;
        }
      }

      if (this.state.phase === "DUE") {
        const throttleElapsed =
          this.state.lastNotifiedAtMs === null ||
          nowMs - this.state.lastNotifiedAtMs >= this.config.remindThrottleMs;

        if (throttleElapsed) {
          shouldNotify = true;
        }
      }
    }

    if (changed) {
      this.state.updatedAtMs = nowMs;
    }

    return { changed, shouldNotify };
  }

  recordNotificationDelivered(
    breakId: string | null,
    nowMs: number,
  ): { changed: boolean } {
    if (breakId !== null) {
      if (
        this.state.activeBreakId === breakId &&
        (this.state.phase === "DUE" ||
          this.state.phase === "SNOOZED" ||
          this.state.phase === "EXERCISING")
      ) {
        this.state.lastNotifiedAtMs = nowMs;
        this.state.stats.notifiedCount += 1;
        this.state.updatedAtMs = nowMs;
        return { changed: true };
      }
      if (
        Object.prototype.hasOwnProperty.call(
          this.state.completedBreaks,
          breakId,
        )
      ) {
        this.state.stats.notifiedCount += 1;
        this.state.updatedAtMs = nowMs;
        return { changed: true };
      }
      return { changed: false };
    }

    if (
      this.state.phase === "DUE" ||
      this.state.phase === "SNOOZED" ||
      this.state.phase === "EXERCISING"
    ) {
      this.state.lastNotifiedAtMs = nowMs;
      this.state.stats.notifiedCount += 1;
      this.state.updatedAtMs = nowMs;
      return { changed: true };
    }
    return { changed: false };
  }

  onTick(nowMs: number): { changed: boolean } {
    const changed = this.advanceTimers(nowMs);
    return { changed };
  }

  onSnooze(
    nowMs: number,
    minutes?: number,
    breakId?: string,
    attemptId?: string,
  ): {
    changed: boolean;
    snoozedUntilMs: number | null;
    inactive: boolean;
    activeBreakId: string | null;
  } {
    this.advanceTimers(nowMs);

    if (breakId !== undefined && breakId !== this.state.activeBreakId) {
      return {
        changed: false,
        snoozedUntilMs: null,
        inactive: true,
        activeBreakId: this.state.activeBreakId,
      };
    }

    if (
      this.state.phase !== "DUE" &&
      this.state.phase !== "EXERCISING" &&
      this.state.phase !== "SNOOZED"
    ) {
      return {
        changed: false,
        snoozedUntilMs: null,
        inactive: false,
        activeBreakId: this.state.activeBreakId,
      };
    }

    const durationMs =
      typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0
        ? Math.round(minutes * 60_000)
        : this.config.snoozeDurationMs;

    this.recordCancelledAttempt(this.state.activeAttemptId ?? undefined);
    this.recordCancelledAttempt(attemptId);
    this.state.activeAttemptId = null;
    this.state.exercisingUntilMs = null;
    this.state.phase = "SNOOZED";
    this.state.snoozedUntilMs = nowMs + durationMs;
    this.state.stats.snoozedCount += 1;
    this.state.updatedAtMs = nowMs;

    return {
      changed: true,
      snoozedUntilMs: this.state.snoozedUntilMs,
      inactive: false,
      activeBreakId: this.state.activeBreakId,
    };
  }

  private recordCancelledAttempt(attemptId: string | undefined): boolean {
    if (typeof attemptId !== "string" || attemptId.length === 0) {
      return false;
    }
    if (this.state.cancelledAttemptIds.includes(attemptId)) {
      return false;
    }
    this.state.cancelledAttemptIds.push(attemptId);
    if (this.state.cancelledAttemptIds.length > MAX_CANCELLED_ATTEMPT_IDS) {
      this.state.cancelledAttemptIds =
        this.state.cancelledAttemptIds.slice(-MAX_CANCELLED_ATTEMPT_IDS);
    }
    return true;
  }

  onBreakStart(
    breakId: string,
    nowMs: number,
    attemptId?: string,
    expectedSnoozeCount?: number,
  ): { changed: boolean; attemptId: string | null } {
    this.advanceTimers(nowMs);

    if (
      attemptId &&
      attemptId.length > 0 &&
      this.state.cancelledAttemptIds.includes(attemptId)
    ) {
      return { changed: false, attemptId: null };
    }

    if (
      expectedSnoozeCount !== undefined &&
      expectedSnoozeCount !== this.state.stats.snoozedCount
    ) {
      return { changed: false, attemptId: null };
    }

    if (this.state.phase === "SNOOZED" && expectedSnoozeCount === undefined) {
      return { changed: false, attemptId: null };
    }

    if (
      this.state.activeBreakId === breakId &&
      (this.state.phase === "DUE" ||
        this.state.phase === "SNOOZED" ||
        this.state.phase === "EXERCISING")
    ) {
      const nextAttemptId =
        attemptId && attemptId.length > 0 ? attemptId : crypto.randomUUID();
      this.state.phase = "EXERCISING";
      this.state.activeAttemptId = nextAttemptId;
      this.state.exercisingUntilMs = nowMs + EXERCISING_LEASE_MS;
      this.state.updatedAtMs = nowMs;
      return { changed: true, attemptId: nextAttemptId };
    }

    return { changed: false, attemptId: null };
  }

  onBreakCancel(
    breakId: string,
    nowMs: number,
    attemptId?: string,
  ): { changed: boolean } {
    if (this.state.activeBreakId !== breakId) {
      return { changed: false };
    }

    if (this.state.phase === "EXERCISING") {
      if (
        this.state.activeAttemptId !== null &&
        attemptId !== this.state.activeAttemptId
      ) {
        if (this.recordCancelledAttempt(attemptId)) {
          this.state.updatedAtMs = nowMs;
          return { changed: true };
        }
        return { changed: false };
      }

      this.recordCancelledAttempt(attemptId);
      if (
        this.state.snoozedUntilMs !== null &&
        nowMs < this.state.snoozedUntilMs
      ) {
        this.state.phase = "SNOOZED";
      } else {
        this.state.phase = "DUE";
        this.state.snoozedUntilMs = null;
      }
      this.state.activeAttemptId = null;
      this.state.exercisingUntilMs = null;
      this.state.updatedAtMs = nowMs;
      return { changed: true };
    }

    if (this.state.phase === "DUE" || this.state.phase === "SNOOZED") {
      if (this.recordCancelledAttempt(attemptId)) {
        this.state.updatedAtMs = nowMs;
        return { changed: true };
      }
    }

    return { changed: false };
  }

  private finishCompletedBreak(nowMs: number): void {
    this.state.activeBreakId = null;
    this.state.activeAttemptId = null;
    this.state.cancelledAttemptIds = [];
    this.state.exercisingUntilMs = null;
    this.state.cycleTokens = 0;
    this.state.cycleLedger = {};
    this.state.cycleGeneration += 1;
    this.state.dueSinceMs = null;
    this.state.snoozedUntilMs = null;
    this.state.lastNotifiedAtMs = null;
    this.state.activeIntervalElapsedMs = 0;
    this.state.lastIntervalSampleAtMs = null;
    this.pendingIdleActiveMs = 0;
    this.state.stats.completedCount += 1;
    this.state.updatedAtMs = nowMs;

    if (this.config.triggerMode === "interval") {
      this.state.phase = "CHARGING";
      this.state.cooldownUntilMs = null;
      this.state.cycleStartedAtMs = nowMs;
    } else {
      this.state.phase = "COOLDOWN";
      this.state.cooldownUntilMs = nowMs + this.config.cooldownMs;
    }
  }

  onBreakComplete(breakId: string, nowMs: number): BreakCompleteResult {
    const existingCompletedAt = Object.prototype.hasOwnProperty.call(
      this.state.completedBreaks,
      breakId,
    )
      ? this.state.completedBreaks[breakId]
      : undefined;
    if (existingCompletedAt !== undefined) {
      return {
        kind: "already-completed",
        completedAt: existingCompletedAt,
      };
    }

    if (this.state.activeBreakId !== breakId) {
      return {
        kind: "inactive",
        activeBreakId: this.state.activeBreakId,
      };
    }

    const completedAt = new Date(nowMs).toISOString();
    setSafeRecordValue(this.state.completedBreaks, breakId, completedAt);
    pruneCompletedBreaks(this.state.completedBreaks, MAX_COMPLETED_BREAKS);

    this.finishCompletedBreak(nowMs);

    return {
      kind: "completed",
      completedAt,
    };
  }

  onManualBreakComplete(
    breakId: string,
    nowMs: number,
    expectedCycleStartedAtMs?: number | null,
    expectedCycleGeneration?: number | null,
  ): BreakCompleteResult {
    const existingCompletedAt = Object.prototype.hasOwnProperty.call(
      this.state.completedBreaks,
      breakId,
    )
      ? this.state.completedBreaks[breakId]
      : undefined;
    if (existingCompletedAt !== undefined) {
      return {
        kind: "already-completed",
        completedAt: existingCompletedAt,
      };
    }

    const completedAt = new Date(nowMs).toISOString();
    setSafeRecordValue(this.state.completedBreaks, breakId, completedAt);
    pruneCompletedBreaks(this.state.completedBreaks, MAX_COMPLETED_BREAKS);

    const canResetCurrentCycle =
      this.state.phase !== "EXERCISING" &&
      (expectedCycleGeneration === undefined ||
        expectedCycleGeneration === null ||
        this.state.cycleGeneration === expectedCycleGeneration) &&
      (expectedCycleStartedAtMs === undefined ||
        expectedCycleStartedAtMs === null ||
        this.state.cycleStartedAtMs === expectedCycleStartedAtMs);

    if (canResetCurrentCycle) {
      if (
        this.state.activeBreakId !== null &&
        this.state.activeBreakId !== breakId
      ) {
        setSafeRecordValue(
          this.state.completedBreaks,
          this.state.activeBreakId,
          completedAt,
        );
        pruneCompletedBreaks(this.state.completedBreaks, MAX_COMPLETED_BREAKS);
      }
      this.finishCompletedBreak(nowMs);
      return {
        kind: "completed",
        completedAt,
        resetCycle: true,
      };
    }

    this.state.stats.completedCount += 1;
    this.state.updatedAtMs = nowMs;
    return {
      kind: "completed",
      completedAt,
      resetCycle: false,
    };
  }

  onManualTrigger(nowMs: number): {
    changed: boolean;
    created: boolean;
    breakId: string;
    phase: DaemonPhase;
    shouldNotify: boolean;
  } {
    const timersChanged = this.advanceTimers(nowMs);

    if (
      this.state.activeBreakId !== null &&
      (this.state.phase === "DUE" || this.state.phase === "EXERCISING")
    ) {
      if (timersChanged) {
        this.state.updatedAtMs = nowMs;
      }
      const shouldNotify =
        this.state.phase === "DUE" &&
        (timersChanged ||
          this.state.lastNotifiedAtMs === null ||
          nowMs - this.state.lastNotifiedAtMs >= this.config.remindThrottleMs);
      return {
        changed: timersChanged,
        created: false,
        breakId: this.state.activeBreakId,
        phase: this.state.phase,
        shouldNotify,
      };
    }

    if (this.state.activeBreakId !== null && this.state.phase === "SNOOZED") {
      this.state.phase = "DUE";
      this.state.snoozedUntilMs = null;
      this.state.lastNotifiedAtMs = null;
      this.state.updatedAtMs = nowMs;
      return {
        changed: true,
        created: false,
        breakId: this.state.activeBreakId,
        phase: "DUE",
        shouldNotify: true,
      };
    }

    const breakId = this.enterDueFromCharging(nowMs);
    if (this.config.triggerMode !== "interval") {
      this.state.cycleTokens = this.config.thresholdTokens;
    }
    if (this.config.intervalMs !== null) {
      this.state.activeIntervalElapsedMs = this.config.intervalMs;
    }
    this.state.updatedAtMs = nowMs;
    return {
      changed: true,
      created: true,
      breakId,
      phase: "DUE",
      shouldNotify: true,
    };
  }

  reconcileScheduleAtStartup(nowMs: number): { changed: boolean } {
    const effectiveMode = this.state.scheduleTriggerMode ?? "token";
    const effectiveIntervalMs = this.state.scheduleIntervalMs ?? null;
    const effectiveChanged =
      effectiveMode !== this.config.triggerMode ||
      effectiveIntervalMs !== this.config.intervalMs;

    if (effectiveChanged) {
      this.advanceTimers(nowMs);
      this.state.lastIntervalSampleAtMs = null;
      this.pendingIdleActiveMs = 0;
      if (this.state.phase === "CHARGING" || this.state.phase === "COOLDOWN") {
        this.state.activeIntervalElapsedMs = 0;
        this.state.cycleGeneration += 1;
      }
      if (this.config.triggerMode === "interval" && this.state.phase === "COOLDOWN") {
        this.state.phase = "CHARGING";
        this.state.cooldownUntilMs = null;
        this.state.cycleStartedAtMs = nowMs;
        this.state.cycleTokens = 0;
        this.state.cycleLedger = {};
      }
      this.state.scheduleTriggerMode = this.config.triggerMode;
      this.state.scheduleIntervalMs = this.config.intervalMs;
      this.state.updatedAtMs = nowMs;
      return { changed: true };
    }

    if (this.state.scheduleTriggerMode === null && this.config.triggerMode === "token") {
      this.state.scheduleTriggerMode = "token";
      this.state.scheduleIntervalMs = null;
      return { changed: true };
    }

    return { changed: false };
  }

  updateScheduleConfig(
    next: { triggerMode: TriggerMode; intervalMs: number | null },
    nowMs: number,
  ): { changed: boolean } {
    if (
      this.config.triggerMode === next.triggerMode &&
      this.config.intervalMs === next.intervalMs &&
      this.state.scheduleTriggerMode === next.triggerMode &&
      this.state.scheduleIntervalMs === next.intervalMs
    ) {
      return { changed: false };
    }

    this.config = {
      ...this.config,
      triggerMode: next.triggerMode,
      intervalMs: next.intervalMs,
    };
    this.advanceTimers(nowMs);
    this.state.lastIntervalSampleAtMs = null;
    this.pendingIdleActiveMs = 0;

    if (this.state.phase === "CHARGING" || this.state.phase === "COOLDOWN") {
      this.state.activeIntervalElapsedMs = 0;
      this.state.cycleGeneration += 1;
    }
    if (next.triggerMode === "interval" && this.state.phase === "COOLDOWN") {
      this.state.phase = "CHARGING";
      this.state.cooldownUntilMs = null;
      this.state.cycleStartedAtMs = nowMs;
      this.state.cycleTokens = 0;
      this.state.cycleLedger = {};
    }
    if (next.triggerMode === "token" && this.state.phase === "CHARGING") {
      this.state.activeIntervalElapsedMs = 0;
    }
    this.state.scheduleTriggerMode = next.triggerMode;
    this.state.scheduleIntervalMs = next.intervalMs;
    this.state.updatedAtMs = nowMs;
    return { changed: true };
  }
}

function pruneCompletedBreaks(
  completedBreaks: Record<string, string>,
  maxEntries: number,
): void {
  const entries = Object.entries(completedBreaks);
  if (entries.length <= maxEntries) {
    return;
  }
  entries.sort((a, b) => a[1].localeCompare(b[1]));
  const removeCount = entries.length - maxEntries;
  for (let i = 0; i < removeCount; i += 1) {
    const entry = entries[i];
    if (entry) {
      delete completedBreaks[entry[0]];
    }
  }
}
