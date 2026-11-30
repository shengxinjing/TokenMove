import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createInitialState } from "./engine.js";
import { chmodBestEffortOnWindows, renameWithRetry } from "./fs-atomic.js";
import type {
  DaemonPhase,
  OriginPolicy,
  PersistedState,
  TriggerMode,
} from "./types.js";

const VALID_PHASES = new Set<DaemonPhase>([
  "CHARGING",
  "DUE",
  "SNOOZED",
  "EXERCISING",
  "COOLDOWN",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === "ESRCH") {
      return false;
    }
    return true;
  }
}

export class DaemonLockError extends Error {
  readonly code = "ELOCKED";
  readonly holderPid: number | null;

  constructor(message: string, holderPid: number | null = null) {
    super(message);
    this.name = "DaemonLockError";
    this.holderPid = holderPid;
  }
}

export interface DaemonLockHandle {
  release(): Promise<void>;
}

function isValidPersistedState(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    return false;
  }
  if (value.version !== 1) {
    return false;
  }
  if (typeof value.phase !== "string" || !VALID_PHASES.has(value.phase as DaemonPhase)) {
    return false;
  }
  if (value.cursor !== null && typeof value.cursor !== "string") {
    return false;
  }
  if (value.originPolicy !== "gateway-only" && value.originPolicy !== "all") {
    return false;
  }
  if (!isPlainObject(value.cycleLedger)) {
    return false;
  }
  for (const ledgerVal of Object.values(value.cycleLedger)) {
    if (typeof ledgerVal !== "number" || !Number.isFinite(ledgerVal) || ledgerVal < 0) {
      return false;
    }
  }
  if (typeof value.cycleTokens !== "number" || !Number.isFinite(value.cycleTokens)) {
    return false;
  }
  if (value.activeBreakId !== null && typeof value.activeBreakId !== "string") {
    return false;
  }
  if (!isPlainObject(value.completedBreaks)) {
    return false;
  }
  for (const completedVal of Object.values(value.completedBreaks)) {
    if (typeof completedVal !== "string") {
      return false;
    }
  }
  if (
    value.activeWindowStartedAtMs !== undefined &&
    !isNullableFiniteNumber(value.activeWindowStartedAtMs)
  ) {
    return false;
  }
  if (!isNullableFiniteNumber(value.activeWindowUntilMs)) {
    return false;
  }
  if (
    value.cycleStartedAtMs !== undefined &&
    (typeof value.cycleStartedAtMs !== "number" || !Number.isFinite(value.cycleStartedAtMs))
  ) {
    return false;
  }
  if (
    value.cycleGeneration !== undefined &&
    (typeof value.cycleGeneration !== "number" ||
      !Number.isSafeInteger(value.cycleGeneration) ||
      value.cycleGeneration < 0)
  ) {
    return false;
  }
  if (
    value.activeAttemptId !== undefined &&
    value.activeAttemptId !== null &&
    typeof value.activeAttemptId !== "string"
  ) {
    return false;
  }
  if (value.cancelledAttemptIds !== undefined) {
    if (!Array.isArray(value.cancelledAttemptIds)) {
      return false;
    }
    for (const attemptId of value.cancelledAttemptIds) {
      if (typeof attemptId !== "string") {
        return false;
      }
    }
  }
  if (
    value.exercisingUntilMs !== undefined &&
    !isNullableFiniteNumber(value.exercisingUntilMs)
  ) {
    return false;
  }
  if (
    !isNullableFiniteNumber(value.dueSinceMs) ||
    !isNullableFiniteNumber(value.snoozedUntilMs) ||
    !isNullableFiniteNumber(value.cooldownUntilMs) ||
    !isNullableFiniteNumber(value.lastNotifiedAtMs)
  ) {
    return false;
  }
  if (
    value.activeIntervalElapsedMs !== undefined &&
    (typeof value.activeIntervalElapsedMs !== "number" ||
      !Number.isFinite(value.activeIntervalElapsedMs) ||
      value.activeIntervalElapsedMs < 0)
  ) {
    return false;
  }
  if (
    value.lastIntervalSampleAtMs !== undefined &&
    !isNullableFiniteNumber(value.lastIntervalSampleAtMs)
  ) {
    return false;
  }
  if (
    value.scheduleTriggerMode !== undefined &&
    value.scheduleTriggerMode !== null &&
    value.scheduleTriggerMode !== "token" &&
    value.scheduleTriggerMode !== "interval" &&
    value.scheduleTriggerMode !== "hybrid"
  ) {
    return false;
  }
  if (
    value.scheduleIntervalMs !== undefined &&
    value.scheduleIntervalMs !== null &&
    (typeof value.scheduleIntervalMs !== "number" ||
      !Number.isFinite(value.scheduleIntervalMs) ||
      value.scheduleIntervalMs <= 0)
  ) {
    return false;
  }
  if (!Array.isArray(value.coverageGaps)) {
    return false;
  }
  if (!isPlainObject(value.stats)) {
    return false;
  }
  if (
    typeof value.stats.completedCount !== "number" ||
    typeof value.stats.snoozedCount !== "number" ||
    typeof value.stats.notifiedCount !== "number"
  ) {
    return false;
  }
  if (typeof value.updatedAtMs !== "number" || !Number.isFinite(value.updatedAtMs)) {
    return false;
  }
  return true;
}

function normalizePersistedState(raw: Record<string, unknown>): PersistedState {
  const base = raw as unknown as PersistedState;
  return {
    ...base,
    activeWindowStartedAtMs:
      raw.activeWindowStartedAtMs !== undefined
        ? (raw.activeWindowStartedAtMs as number | null)
        : null,
    cycleStartedAtMs:
      raw.cycleStartedAtMs !== undefined
        ? (raw.cycleStartedAtMs as number)
        : base.updatedAtMs,
    cycleGeneration:
      raw.cycleGeneration !== undefined
        ? (raw.cycleGeneration as number)
        : 0,
    activeAttemptId:
      raw.activeAttemptId !== undefined
        ? (raw.activeAttemptId as string | null)
        : null,
    cancelledAttemptIds: Array.isArray(raw.cancelledAttemptIds)
      ? (raw.cancelledAttemptIds as string[]).slice(-32)
      : [],
    exercisingUntilMs:
      raw.exercisingUntilMs !== undefined
        ? (raw.exercisingUntilMs as number | null)
        : null,
    activeIntervalElapsedMs:
      raw.activeIntervalElapsedMs !== undefined
        ? (raw.activeIntervalElapsedMs as number)
        : 0,
    lastIntervalSampleAtMs:
      raw.lastIntervalSampleAtMs !== undefined
        ? (raw.lastIntervalSampleAtMs as number | null)
        : null,
    scheduleTriggerMode:
      raw.scheduleTriggerMode !== undefined
        ? (raw.scheduleTriggerMode as TriggerMode | null)
        : null,
    scheduleIntervalMs:
      raw.scheduleIntervalMs !== undefined
        ? (raw.scheduleIntervalMs as number | null)
        : null,
  };
}

async function syncDirectory(dirPath: string): Promise<void> {
  let dirHandle: fs.FileHandle | null = null;
  try {
    dirHandle = await fs.open(dirPath, "r");
    await dirHandle.sync();
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (
      err?.code !== "EINVAL" &&
      err?.code !== "EBADF" &&
      err?.code !== "EISDIR" &&
      err?.code !== "EPERM" &&
      err?.code !== "ENOTSUP" &&
      err?.code !== "EOPNOTSUPP"
    ) {
      throw error;
    }
  } finally {
    if (dirHandle !== null) {
      await dirHandle.close().catch(() => {});
    }
  }
}

async function writeAtomicFile(
  targetPath: string,
  content: string,
  mode: number,
): Promise<void> {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(
    dir,
    `.${base}.tmp.${process.pid}.${crypto.randomUUID()}`,
  );

  let fh: fs.FileHandle | null = null;
  try {
    fh = await fs.open(tmpPath, "w", mode);
    await fh.writeFile(content, "utf8");
    await fh.sync();
    await fh.close();
    fh = null;
    await chmodBestEffortOnWindows(tmpPath, mode);
    await renameWithRetry(tmpPath, targetPath);
    await syncDirectory(dir);
  } catch (error) {
    if (fh !== null) {
      try {
        await fh.close();
      } catch {
        // Best-effort close on failure.
      }
    }
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error;
  }
}

const MAX_LOCK_ATTEMPTS = 12;
const MAX_RECOVER_DEPTH = 4;
const RECOVER_RETRY_DELAY_MS = 35;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function unlinkIfTokenMatches(
  filePath: string,
  expectedToken: string,
): Promise<void> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (isPlainObject(parsed) && parsed.token === expectedToken) {
      await fs.unlink(filePath);
    }
  } catch {
    // Idempotent: ignore if already removed or unreadable.
  }
}

async function tryCreateLockFile(
  targetPath: string,
  payloadObj: { pid: number; startedAtMs: number; token: string },
): Promise<boolean> {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(
    dir,
    `.${base}.tmp.${process.pid}.${crypto.randomUUID()}`,
  );
  let fh: fs.FileHandle | null = null;
  try {
    fh = await fs.open(tmpPath, "wx", 0o600);
    await fh.writeFile(`${JSON.stringify(payloadObj)}\n`, "utf8");
    await fh.sync();
    await fh.close();
    fh = null;
    await fs.link(tmpPath, targetPath);
    return true;
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === "EEXIST") {
      return false;
    }
    throw error;
  } finally {
    if (fh !== null) {
      try {
        await fh.close();
      } catch {
        // Best-effort close on failure.
      }
    }
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Ignore ENOENT or best-effort cleanup.
    }
  }
}

async function inspectLockFile(lockPath: string): Promise<
  | { kind: "missing" }
  | {
      kind: "present";
      ino: number;
      mtimeMs: number;
      holderPid: number | null;
      staleKey: string;
    }
> {
  try {
    const stat = await fs.lstat(lockPath);
    if (stat.isSymbolicLink()) {
      const linkDest = await fs.readlink(lockPath);
      const digest = crypto
        .createHash("sha256")
        .update(`${stat.ino}:${stat.mtimeMs}:${linkDest}`, "utf8")
        .digest("hex");
      return {
        kind: "present",
        ino: stat.ino,
        mtimeMs: stat.mtimeMs,
        holderPid: null,
        staleKey: `corrupt_${digest.slice(0, 24)}`,
      };
    }

    const raw = await fs.readFile(lockPath, "utf8");
    let holderPid: number | null = null;
    let tokenStr: string | null = null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isPlainObject(parsed)) {
        if (
          typeof parsed.pid === "number" &&
          Number.isInteger(parsed.pid) &&
          parsed.pid > 0
        ) {
          holderPid = parsed.pid;
        }
        if (typeof parsed.token === "string" && parsed.token.length > 0) {
          tokenStr = parsed.token;
        }
      }
    } catch {
      holderPid = null;
      tokenStr = null;
    }

    const staleKey =
      tokenStr !== null
        ? `tok_${crypto
            .createHash("sha256")
            .update(tokenStr, "utf8")
            .digest("hex")
            .slice(0, 24)}`
        : `corrupt_${crypto
            .createHash("sha256")
            .update(`${stat.ino}:${stat.mtimeMs}:${raw}`, "utf8")
            .digest("hex")
            .slice(0, 24)}`;

    return {
      kind: "present",
      ino: stat.ino,
      mtimeMs: stat.mtimeMs,
      holderPid,
      staleKey,
    };
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === "ENOENT") {
      return { kind: "missing" };
    }
    throw error;
  }
}

export async function hasLiveDaemonLock(
  homeDir: string,
): Promise<{ locked: boolean; holderPid: number | null }> {
  const lockPath = path.join(homeDir, "daemon.lock");
  const inspected = await inspectLockFile(lockPath);
  if (inspected.kind === "missing") {
    return { locked: false, holderPid: null };
  }
  if (inspected.holderPid !== null) {
    if (isPidAlive(inspected.holderPid)) {
      return { locked: true, holderPid: inspected.holderPid };
    }
    return { locked: false, holderPid: null };
  }
  if (Date.now() - inspected.mtimeMs <= 5_000) {
    return { locked: true, holderPid: null };
  }
  return { locked: false, holderPid: null };
}

export function parsePersistedState(raw: string): PersistedState | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isValidPersistedState(parsed)) {
      return normalizePersistedState(parsed);
    }
  } catch {
    // Ignore invalid JSON.
  }
  return null;
}

async function unlinkIgnoringEnoent(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code !== "ENOENT") {
      throw error;
    }
  }
}

async function writeExclusiveJsonFile(
  targetPath: string,
  payload: unknown,
  mode = 0o600,
): Promise<void> {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(
    dir,
    `.${base}.tmp.${process.pid}.${crypto.randomUUID()}`,
  );
  let fh: fs.FileHandle | null = null;
  try {
    fh = await fs.open(tmpPath, "wx", mode);
    await fh.writeFile(`${JSON.stringify(payload)}\n`, "utf8");
    await fh.sync();
    await fh.close();
    fh = null;
    await chmodBestEffortOnWindows(tmpPath, mode);
    await fs.link(tmpPath, targetPath);
    await syncDirectory(dir);
  } finally {
    if (fh !== null) {
      await fh.close().catch(() => {});
    }
    await unlinkIgnoringEnoent(tmpPath).catch(() => {});
  }
}

type StateRollbackMeta =
  | { txId: string; state: "preparing" }
  | { txId: string; state: "armed"; hadPreviousState: boolean };

function parseStateRollbackMeta(raw: string): StateRollbackMeta | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      isPlainObject(parsed) &&
      typeof parsed.txId === "string" &&
      parsed.txId.length > 0
    ) {
      if (parsed.state === "preparing") {
        return {
          txId: parsed.txId,
          state: "preparing",
        };
      }
      if (
        (parsed.state === undefined || parsed.state === "armed") &&
        typeof parsed.hadPreviousState === "boolean"
      ) {
        return {
          txId: parsed.txId,
          state: "armed",
          hadPreviousState: parsed.hadPreviousState,
        };
      }
    }
  } catch {
    // Ignore invalid JSON.
  }
  return null;
}

export interface PreparedStateRollback {
  readonly txId: string;
  readonly rollbackPath: string;
  readonly rollbackMetaPath: string;
  readonly hadPreviousState: boolean;
  restore(): Promise<void>;
  discard(): Promise<void>;
}

export class TokenMoveStore {
  readonly homeDir: string;
  readonly statePath: string;
  readonly rollbackStatePath: string;
  readonly rollbackMetaPath: string;
  readonly authTokenPath: string;
  readonly lockPath: string;

  constructor(homeDir: string) {
    this.homeDir = homeDir;
    this.statePath = path.join(homeDir, "state.json");
    this.rollbackStatePath = path.join(homeDir, "state.json.rollback");
    this.rollbackMetaPath = path.join(homeDir, "state.json.rollback.tx");
    this.authTokenPath = path.join(homeDir, "auth.token");
    this.lockPath = path.join(homeDir, "daemon.lock");
  }

  async ensureHomeDir(): Promise<void> {
    await fs.mkdir(this.homeDir, { recursive: true, mode: 0o700 });
    await chmodBestEffortOnWindows(this.homeDir, 0o700);
  }

  private async acquireExclusivePath(
    targetPath: string,
    myToken: string,
    depth: number,
  ): Promise<boolean> {
    for (let attempt = 0; attempt < MAX_LOCK_ATTEMPTS; attempt += 1) {
      const created = await tryCreateLockFile(targetPath, {
        pid: process.pid,
        startedAtMs: Date.now(),
        token: myToken,
      });
      if (created) {
        return true;
      }

      const inspected = await inspectLockFile(targetPath);
      if (inspected.kind === "missing") {
        continue;
      }

      if (inspected.holderPid !== null) {
        if (isPidAlive(inspected.holderPid)) {
          if (depth === 0) {
            throw new DaemonLockError(
              `Another TokenMove daemon is already running for ${this.homeDir} (pid ${inspected.holderPid}).`,
              inspected.holderPid,
            );
          }
          await sleep(RECOVER_RETRY_DELAY_MS);
          continue;
        }
      } else if (Date.now() - inspected.mtimeMs <= 5_000) {
        if (depth === 0) {
          throw new DaemonLockError(
            `TokenMove daemon lock is held or initializing at ${this.lockPath}.`,
            null,
          );
        }
        await sleep(RECOVER_RETRY_DELAY_MS);
        continue;
      }

      const staleKey = inspected.staleKey;
      const staleIno = inspected.ino;
      if (depth >= MAX_RECOVER_DEPTH) {
        return false;
      }

      const recoverPath = path.join(
        this.homeDir,
        `.daemon.lock.recover.${staleKey}`,
      );
      const recoverToken = crypto.randomUUID();
      const claimedGuard = await this.acquireExclusivePath(
        recoverPath,
        recoverToken,
        depth + 1,
      );
      if (!claimedGuard) {
        await sleep(RECOVER_RETRY_DELAY_MS);
        continue;
      }

      try {
        const current = await inspectLockFile(targetPath);
        if (
          current.kind === "missing" ||
          current.staleKey !== staleKey ||
          current.ino !== staleIno
        ) {
          continue;
        }

        try {
          await fs.unlink(targetPath);
        } catch (unlinkErr: unknown) {
          const uErr = unlinkErr as NodeJS.ErrnoException;
          if (uErr?.code !== "ENOENT") {
            throw unlinkErr;
          }
        }

        const acquired = await tryCreateLockFile(targetPath, {
          pid: process.pid,
          startedAtMs: Date.now(),
          token: myToken,
        });
        if (acquired) {
          return true;
        }
      } finally {
        await unlinkIfTokenMatches(recoverPath, recoverToken);
      }
    }

    return false;
  }

  async acquireDaemonLock(): Promise<DaemonLockHandle> {
    await this.ensureHomeDir();
    const myToken = crypto.randomUUID();
    const makeHandle = (): DaemonLockHandle => {
      let released = false;
      return {
        release: async () => {
          if (released) {
            return;
          }
          released = true;
          await unlinkIfTokenMatches(this.lockPath, myToken);
        },
      };
    };

    const acquired = await this.acquireExclusivePath(this.lockPath, myToken, 0);
    if (acquired) {
      return makeHandle();
    }

    throw new DaemonLockError(
      `Failed to acquire TokenMove daemon lock at ${this.lockPath} after retries.`,
      null,
    );
  }

  async loadState(
    fallbackNowMs: number,
    originPolicy: OriginPolicy = "gateway-only",
  ): Promise<PersistedState> {
    await this.ensureHomeDir();

    let raw: string;
    try {
      raw = await fs.readFile(this.statePath, "utf8");
    } catch (error: unknown) {
      const err = error as NodeJS.ErrnoException;
      if (err?.code === "ENOENT") {
        return createInitialState(fallbackNowMs, originPolicy);
      }
      throw error;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      if (isValidPersistedState(parsed)) {
        return normalizePersistedState(parsed);
      }
    } catch {
      // Fall through to corrupt state backup.
    }

    const backupPath = `${this.statePath}.corrupt.${Date.now()}`;
    try {
      await renameWithRetry(this.statePath, backupPath);
    } catch {
      // Ignore backup failure if file disappeared concurrently.
    }
    return createInitialState(fallbackNowMs, originPolicy);
  }

  async saveState(state: PersistedState): Promise<void> {
    await this.ensureHomeDir();
    const serialized = `${JSON.stringify(state, null, 2)}\n`;
    await writeAtomicFile(this.statePath, serialized, 0o600);
  }

  async prepareStateRollback(txId: string): Promise<PreparedStateRollback> {
    if (txId.trim().length === 0) {
      throw new Error("txId must be a non-empty string");
    }
    await this.ensureHomeDir();

    // Atomically claim rollbackMetaPath before touching rollbackStatePath so concurrent callers
    // cannot race past a check and unlink another caller's backup.
    await writeExclusiveJsonFile(this.rollbackMetaPath, {
      txId,
      state: "preparing",
    } satisfies StateRollbackMeta);

    let hadPreviousState = true;
    let linkedBackup = false;
    try {
      await unlinkIgnoringEnoent(this.rollbackStatePath);
      try {
        await fs.link(this.statePath, this.rollbackStatePath);
        linkedBackup = true;
      } catch (error: unknown) {
        const err = error as NodeJS.ErrnoException;
        if (err?.code === "ENOENT") {
          hadPreviousState = false;
        } else {
          throw error;
        }
      }

      // Atomically publish armed marker and sync homeDir so both the hardlink and marker are durable
      // before state.json is replaced.
      await writeAtomicFile(
        this.rollbackMetaPath,
        `${JSON.stringify({
          txId,
          state: "armed",
          hadPreviousState,
        } satisfies StateRollbackMeta)}\n`,
        0o600,
      );
    } catch (error) {
      if (linkedBackup) {
        await unlinkIgnoringEnoent(this.rollbackStatePath).catch(() => {});
      }
      await unlinkIgnoringEnoent(this.rollbackMetaPath).catch(() => {});
      await syncDirectory(this.homeDir).catch(() => {});
      throw error;
    }

    const homeDir = this.homeDir;
    const statePath = this.statePath;
    const rollbackPath = this.rollbackStatePath;
    const rollbackMetaPath = this.rollbackMetaPath;
    return {
      txId,
      rollbackPath,
      rollbackMetaPath,
      hadPreviousState,
      async restore(): Promise<void> {
        if (!hadPreviousState) {
          await unlinkIgnoringEnoent(statePath);
          await unlinkIgnoringEnoent(rollbackPath);
          // Sync directory so state.json removal is durable before releasing rollbackMetaPath.
          await syncDirectory(homeDir);
          await unlinkIgnoringEnoent(rollbackMetaPath);
          await syncDirectory(homeDir);
          return;
        }
        try {
          await renameWithRetry(rollbackPath, statePath);
        } catch (error: unknown) {
          const err = error as NodeJS.ErrnoException;
          if (err?.code !== "ENOENT") {
            throw error;
          }
        }
        // POSIX rename(2) is a no-op when both paths link to the same inode; explicitly unlink rollbackPath.
        await unlinkIgnoringEnoent(rollbackPath);
        // Sync directory so restored state.json is durable before removing rollbackMetaPath.
        await syncDirectory(homeDir);
        await unlinkIgnoringEnoent(rollbackMetaPath);
        await syncDirectory(homeDir);
      },
      async discard(): Promise<void> {
        // Remove rollbackPath before releasing ownership via rollbackMetaPath so concurrent callers cannot collide.
        await unlinkIgnoringEnoent(rollbackPath);
        await syncDirectory(homeDir);
        await unlinkIgnoringEnoent(rollbackMetaPath);
        await syncDirectory(homeDir);
      },
    };
  }

  async recoverPendingStateRollback(
    committedTxId: string | null,
  ): Promise<boolean> {
    let rawMeta: string;
    try {
      rawMeta = await fs.readFile(this.rollbackMetaPath, "utf8");
    } catch (error: unknown) {
      const err = error as NodeJS.ErrnoException;
      if (err?.code === "ENOENT") {
        // No pending transaction marker; do not touch rollbackStatePath without owning rollbackMetaPath.
        return false;
      }
      // Propagate non-ENOENT read errors without removing a potentially valid backup.
      throw error;
    }

    const meta = parseStateRollbackMeta(rawMeta);
    if (meta === null) {
      await unlinkIgnoringEnoent(this.rollbackStatePath);
      await syncDirectory(this.homeDir);
      await unlinkIgnoringEnoent(this.rollbackMetaPath);
      await syncDirectory(this.homeDir);
      return false;
    }

    // Crash during prepareStateRollback before arming: state.json was never modified.
    if (meta.state === "preparing") {
      await unlinkIgnoringEnoent(this.rollbackStatePath);
      await syncDirectory(this.homeDir);
      await unlinkIgnoringEnoent(this.rollbackMetaPath);
      await syncDirectory(this.homeDir);
      return false;
    }

    if (committedTxId !== null && meta.txId === committedTxId) {
      await unlinkIgnoringEnoent(this.rollbackStatePath);
      await syncDirectory(this.homeDir);
      await unlinkIgnoringEnoent(this.rollbackMetaPath);
      await syncDirectory(this.homeDir);
      return false;
    }

    if (!meta.hadPreviousState) {
      await unlinkIgnoringEnoent(this.statePath);
      await unlinkIgnoringEnoent(this.rollbackStatePath);
      await syncDirectory(this.homeDir);
      await unlinkIgnoringEnoent(this.rollbackMetaPath);
      await syncDirectory(this.homeDir);
      return true;
    }

    let rawRollback: string;
    try {
      rawRollback = await fs.readFile(this.rollbackStatePath, "utf8");
    } catch (error: unknown) {
      const err = error as NodeJS.ErrnoException;
      if (err?.code === "ENOENT") {
        // Prior rename removed rollbackStatePath; enforce the directory sync barrier before removing rollbackMetaPath.
        await syncDirectory(this.homeDir);
        await unlinkIgnoringEnoent(this.rollbackMetaPath);
        await syncDirectory(this.homeDir);
        return false;
      }
      // Propagate non-ENOENT read errors (e.g. EIO, EACCES) without deleting a valid backup.
      throw error;
    }

    if (parsePersistedState(rawRollback) === null) {
      await unlinkIgnoringEnoent(this.rollbackStatePath);
      await syncDirectory(this.homeDir);
      await unlinkIgnoringEnoent(this.rollbackMetaPath);
      await syncDirectory(this.homeDir);
      return false;
    }

    await renameWithRetry(this.rollbackStatePath, this.statePath);
    // POSIX rename(2) is a no-op when both paths link to the same inode; explicitly unlink rollbackStatePath.
    await unlinkIgnoringEnoent(this.rollbackStatePath);
    // Sync directory so restored state.json is durable before removing rollbackMetaPath.
    await syncDirectory(this.homeDir);
    await unlinkIgnoringEnoent(this.rollbackMetaPath);
    await syncDirectory(this.homeDir);
    return true;
  }

  async readAuthToken(): Promise<string | null> {
    try {
      const raw = await fs.readFile(this.authTokenPath, "utf8");
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : null;
    } catch {
      return null;
    }
  }

  async ensureAuthToken(): Promise<string> {
    await this.ensureHomeDir();
    const existing = await this.readAuthToken();
    if (existing !== null) {
      await chmodBestEffortOnWindows(this.authTokenPath, 0o600);
      return existing;
    }
    const token = crypto.randomBytes(32).toString("hex");
    await writeAtomicFile(this.authTokenPath, `${token}\n`, 0o600);
    return token;
  }
}
