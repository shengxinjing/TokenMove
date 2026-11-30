export type DaemonPhase =
  | "CHARGING"
  | "DUE"
  | "SNOOZED"
  | "EXERCISING"
  | "COOLDOWN";

export type OriginPolicy = "gateway-only" | "all";

export type TriggerMode = "token" | "interval" | "hybrid";

export interface MagpieUsageRow {
  id: string;
  seq?: number;
  origin?: string;
  provider?: string;
  model?: string;
  in?: number;
  out?: number;
  reasoning?: number;
  reasoning_hidden?: number;
  cache_read?: number;
  cache_write?: number;
  t?: string;
}

export interface MagpieChangePage {
  rows: MagpieUsageRow[];
  deleted: string[];
  next_cursor: string;
  has_more: boolean;
}

export interface CoverageGap {
  atMs: number;
  reason: string;
}

export interface DaemonStats {
  completedCount: number;
  snoozedCount: number;
  notifiedCount: number;
}

export interface PersistedState {
  version: 1;
  phase: DaemonPhase;
  cursor: string | null;
  originPolicy: OriginPolicy;
  cycleLedger: Record<string, number>;
  cycleTokens: number;
  activeBreakId: string | null;
  completedBreaks: Record<string, string>;
  activeWindowStartedAtMs: number | null;
  activeWindowUntilMs: number | null;
  cycleStartedAtMs: number;
  cycleGeneration: number;
  activeAttemptId: string | null;
  cancelledAttemptIds: string[];
  exercisingUntilMs: number | null;
  dueSinceMs: number | null;
  snoozedUntilMs: number | null;
  cooldownUntilMs: number | null;
  lastNotifiedAtMs: number | null;
  activeIntervalElapsedMs: number;
  lastIntervalSampleAtMs: number | null;
  scheduleTriggerMode: TriggerMode | null;
  scheduleIntervalMs: number | null;
  coverageGaps: CoverageGap[];
  stats: DaemonStats;
  updatedAtMs: number;
}

export interface TokenMoveConfig {
  magpieBaseUrl: string;
  daemonPort: number;
  thresholdTokens: number;
  originPolicy: OriginPolicy;
  triggerMode: TriggerMode;
  intervalMs: number | null;
  activeWindowMs: number;
  cooldownMs: number;
  remindThrottleMs: number;
  snoozeDurationMs: number;
  pollIntervalMs: number;
  maxIdleMs: number;
  naturalBreakResetMs?: number | null;
}
