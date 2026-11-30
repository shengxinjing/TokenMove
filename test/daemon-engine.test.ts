import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CONFIG } from "../src/daemon/config.js";
import {
  EXERCISING_LEASE_MS,
  TokenMoveEngine,
  createInitialState,
  extractVirtualTokens,
} from "../src/daemon/engine.js";
import type { MagpieChangePage, TokenMoveConfig } from "../src/daemon/types.js";

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function makeConfig(
  overrides: Partial<TokenMoveConfig> = {},
): TokenMoveConfig {
  return {
    ...DEFAULT_CONFIG,
    triggerMode: "token",
    intervalMs: null,
    naturalBreakResetMs: null,
    ...overrides,
  };
}

test("2,000,000-token concurrent burst caps at 100%, latches single DUE, and discards overflow", () => {
  let seq = 0;
  const engine = new TokenMoveEngine({
    config: makeConfig({ thresholdTokens: 30_000 }),
    state: createInitialState(1_000, "gateway-only"),
    generateBreakId: () => `brk-${++seq}`,
  });

  const t0 = 10_000;
  const start = engine.onTaskStart(t0, true);
  assert.equal(start.shouldNotify, false);

  const rowT = iso(t0 + 1_000);
  const burstPage: MagpieChangePage = {
    rows: [
      { id: "sub-1", origin: "gateway", out: 400_000, reasoning: 150_000, t: rowT },
      { id: "sub-2", origin: "gateway", out: 400_000, reasoning: 150_000, t: rowT },
      { id: "sub-3", origin: "gateway", out: 400_000, reasoning: 150_000, t: rowT },
      { id: "sub-4", origin: "gateway", out: 400_000, reasoning: 150_000, t: rowT },
      { id: "sub-5", origin: "gateway", out: 400_000, reasoning: 150_000, t: rowT },
    ],
    deleted: [],
    next_cursor: "cur-1",
    has_more: false,
  };

  const firstApply = engine.applyMagpiePage(burstPage, t0 + 5_000, true);
  assert.equal(firstApply.changed, true);
  assert.equal(firstApply.shouldNotify, true);
  assert.equal(firstApply.transitionedToDue, true);

  const state = engine.getState();
  assert.equal(state.phase, "DUE");
  assert.equal(engine.getPercent(), 100);
  assert.equal(state.cycleTokens, 30_000);
  assert.deepEqual(state.cycleLedger, {});
  assert.equal(state.activeBreakId, "brk-1");
  assert.equal(state.dueSinceMs, t0 + 5_000);
  assert.equal(state.stats.notifiedCount, 0);
  assert.equal(state.lastNotifiedAtMs, null);

  const delivered = engine.recordNotificationDelivered(state.activeBreakId, t0 + 5_000);
  assert.equal(delivered.changed, true);
  assert.equal(engine.getState().stats.notifiedCount, 1);
  assert.equal(engine.getState().lastNotifiedAtMs, t0 + 5_000);

  // Additional burst pages while DUE never create a second break or accumulate debt.
  const followUp = engine.applyMagpiePage(
    {
      rows: [{ id: "sub-6", origin: "gateway", out: 500_000, t: iso(t0 + 6_000) }],
      deleted: [],
      next_cursor: "cur-2",
      has_more: false,
    },
    t0 + 10_000,
    true,
  );
  assert.equal(followUp.shouldNotify, false);
  assert.equal(followUp.transitionedToDue, false);
  assert.equal(engine.getState().activeBreakId, "brk-1");
  assert.equal(engine.getState().cursor, "cur-2");
});

test("duplicate upserts update delta without double-counting, downward/tombstone apply while inactive, and positive inactive upserts are blocked", () => {
  const engine = new TokenMoveEngine({
    config: makeConfig({ thresholdTokens: 30_000, activeWindowMs: 60_000 }),
    state: createInitialState(0, "gateway-only"),
    generateBreakId: () => "brk-1",
  });

  engine.onTaskStart(1_000, true);

  engine.applyMagpiePage(
    {
      rows: [{ id: "r1", origin: "gateway", out: 10_000, t: iso(1_500) }],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    2_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 10_000);

  // Upsert same id r1 -> replaces 10,000 with 15,000 (not 25,000).
  engine.applyMagpiePage(
    {
      rows: [
        { id: "r1", origin: "gateway", out: 15_000, t: iso(2_500) },
        { id: "r2", origin: "gateway", out: 5_000, t: iso(2_500) },
      ],
      deleted: [],
      next_cursor: "c2",
      has_more: false,
    },
    3_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 20_000);

  // Tombstone removes r1 contribution.
  engine.applyMagpiePage(
    {
      rows: [],
      deleted: ["r1"],
      next_cursor: "c3",
      has_more: false,
    },
    4_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 5_000);

  // After active window closes (1000 + 60000 = 61000), positive upsert on r2 and brand-new r3
  // add 0 debt and do NOT latch DUE.
  const inactivePositive = engine.applyMagpiePage(
    {
      rows: [
        { id: "r2", origin: "gateway", out: 80_000, t: iso(65_000) },
        { id: "r3", origin: "gateway", out: 12_000, t: iso(65_000) },
      ],
      deleted: [],
      next_cursor: "c4",
      has_more: false,
    },
    70_000,
    true,
  );
  assert.equal(inactivePositive.transitionedToDue, false);
  assert.equal(engine.getState().phase, "CHARGING");
  assert.equal(engine.getState().cycleTokens, 5_000);

  // While locked/inactive, downward correction on tracked r2 STILL applies.
  engine.applyMagpiePage(
    {
      rows: [{ id: "r2", origin: "gateway", out: 3_000, t: iso(71_000) }],
      deleted: [],
      next_cursor: "c5",
      has_more: false,
    },
    72_000,
    false,
  );
  assert.equal(engine.getState().cycleTokens, 3_000);

  // While locked/inactive, deleted tombstone STILL removes r2.
  engine.applyMagpiePage(
    {
      rows: [],
      deleted: ["r2"],
      next_cursor: "c6",
      has_more: false,
    },
    73_000,
    false,
  );
  assert.equal(engine.getState().cycleTokens, 0);
});

test("out-only accounting ignores reasoning, cache_read, and respects originPolicy", () => {
  assert.equal(
    extractVirtualTokens({
      id: "x",
      in: 50_000,
      out: 1_234,
      reasoning: 900,
      reasoning_hidden: 400,
      cache_read: 2_000_000,
      cache_write: 100_000,
    }),
    1_234,
  );
  assert.equal(extractVirtualTokens({ id: "neg", out: -5 }), 0);
  assert.equal(extractVirtualTokens({ id: "nan", out: Number.NaN }), 0);

  const gatewayOnly = new TokenMoveEngine({
    config: makeConfig({ originPolicy: "gateway-only", thresholdTokens: 30_000 }),
    state: createInitialState(0, "gateway-only"),
  });
  gatewayOnly.onTaskStart(1_000, true);
  gatewayOnly.applyMagpiePage(
    {
      rows: [
        {
          id: "g1",
          origin: "gateway",
          out: 1_200,
          reasoning: 900,
          cache_read: 500_000,
          t: iso(1_500),
        },
        {
          id: "s1",
          origin: "session",
          out: 50_000,
          t: iso(1_500),
        },
        {
          id: "u1",
          out: 20_000,
          t: iso(1_500),
        },
      ],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    2_000,
    true,
  );
  assert.equal(gatewayOnly.getState().cycleTokens, 1_200);
  assert.equal(gatewayOnly.getState().phase, "CHARGING");

  const allowAll = new TokenMoveEngine({
    config: makeConfig({ originPolicy: "all", thresholdTokens: 100_000 }),
    state: createInitialState(0, "all"),
  });
  allowAll.onTaskStart(1_000, true);
  allowAll.applyMagpiePage(
    {
      rows: [
        { id: "g1", origin: "gateway", out: 1_200, t: iso(1_500) },
        { id: "s1", origin: "session", out: 5_000, t: iso(1_500) },
      ],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    2_000,
    true,
  );
  assert.equal(allowAll.getState().cycleTokens, 6_200);
});

test("overnight / locked-screen / expired active window accumulates 0 debt, and existing DUE survives lock", () => {
  const engine = new TokenMoveEngine({
    config: makeConfig({ thresholdTokens: 10_000, activeWindowMs: 15 * 60_000 }),
    state: createInitialState(0, "gateway-only"),
    generateBreakId: () => "brk-due",
  });

  // Never opened active window: 500k tokens produce 0 debt.
  engine.applyMagpiePage(
    {
      rows: [{ id: "night-1", origin: "gateway", out: 500_000, t: iso(5_000) }],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    10_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 0);
  assert.equal(engine.getState().phase, "CHARGING");

  // Open window, then screen locks (systemActive = false): 500k tokens produce 0 debt.
  engine.onTaskStart(20_000, true);
  engine.applyMagpiePage(
    {
      rows: [{ id: "locked-1", origin: "gateway", out: 500_000, t: iso(22_000) }],
      deleted: [],
      next_cursor: "c2",
      has_more: false,
    },
    25_000,
    false,
  );
  assert.equal(engine.getState().cycleTokens, 0);

  // Active window expires after 15m -> overnight batch yields 0 debt.
  engine.applyMagpiePage(
    {
      rows: [
        {
          id: "overnight-1",
          origin: "gateway",
          out: 800_000,
          t: iso(20_000 + 18 * 60_000),
        },
      ],
      deleted: [],
      next_cursor: "c3",
      has_more: false,
    },
    20_000 + 20 * 60_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 0);

  // Now reach DUE while active, then lock screen overnight -> DUE survives lock/sleep.
  const activeTime = 2_000_000;
  engine.onTaskStart(activeTime, true);
  const dueRes = engine.applyMagpiePage(
    {
      rows: [{ id: "day-1", origin: "gateway", out: 15_000, t: iso(activeTime + 500) }],
      deleted: [],
      next_cursor: "c4",
      has_more: false,
    },
    activeTime + 1_000,
    true,
  );
  assert.equal(dueRes.transitionedToDue, true);
  assert.equal(engine.getState().phase, "DUE");

  // Overnight locked pages + locked task-start do not clear DUE and do not notify while locked.
  const lockedTask = engine.onTaskStart(activeTime + 8 * 3_600_000, false);
  assert.equal(lockedTask.shouldNotify, false);
  engine.applyMagpiePage(
    {
      rows: [
        {
          id: "night-after-due",
          origin: "gateway",
          out: 100_000,
          t: iso(activeTime + 8 * 3_600_000),
        },
      ],
      deleted: [],
      next_cursor: "c5",
      has_more: false,
    },
    activeTime + 8 * 3_600_000 + 5_000,
    false,
  );
  assert.equal(engine.getState().phase, "DUE");
  assert.equal(engine.getState().activeBreakId, "brk-due");
});

test("full lifecycle replay: notify -> 5 throttled turns -> snooze -> daemon restart -> expire -> remind -> complete -> cooldown -> reset", () => {
  const MIN = 60_000;
  let idCounter = 0;
  const config = makeConfig({
    thresholdTokens: 30_000,
    activeWindowMs: 15 * MIN,
    remindThrottleMs: 20 * MIN,
    snoozeDurationMs: 30 * MIN,
    cooldownMs: 20 * MIN,
  });

  let now = 1_700_000_000_000;
  const engine1 = new TokenMoveEngine({
    config,
    state: createInitialState(now, "gateway-only"),
    generateBreakId: () => `brk-${++idCounter}`,
  });

  // 1. Task start opens window and charging reaches DUE (1st notification).
  engine1.onTaskStart(now, true);
  const dueEvent = engine1.applyMagpiePage(
    {
      rows: [{ id: "req-1", origin: "gateway", out: 35_000, t: iso(now + 2_000) }],
      deleted: [],
      next_cursor: "cur-1",
      has_more: false,
    },
    (now += 10_000),
    true,
  );
  assert.equal(dueEvent.shouldNotify, true);
  assert.equal(engine1.getState().phase, "DUE");
  assert.equal(engine1.getState().stats.notifiedCount, 0);
  assert.equal(
    engine1.recordNotificationDelivered(engine1.getState().activeBreakId, now).changed,
    true,
  );
  assert.equal(engine1.getState().stats.notifiedCount, 1);

  // 2. User ignores notification; 5 rapid task-start turns within 20m are throttled (0 extra notifications).
  for (let i = 0; i < 5; i += 1) {
    now += 2 * MIN;
    const res = engine1.onTaskStart(now, true);
    assert.equal(res.shouldNotify, false);
  }
  assert.equal(engine1.getState().stats.notifiedCount, 1);

  // After 20m throttle window elapses from initial DUE notification (10m elapsed above + 11m),
  // next task-start triggers 2nd notification.
  now += 11 * MIN;
  const reminded = engine1.onTaskStart(now, true);
  assert.equal(reminded.shouldNotify, true);
  assert.equal(
    engine1.recordNotificationDelivered(engine1.getState().activeBreakId, now).changed,
    true,
  );
  assert.equal(engine1.getState().stats.notifiedCount, 2);

  // 3. User clicks Snooze 30m.
  const snoozeRes = engine1.onSnooze(now);
  assert.equal(snoozeRes.changed, true);
  assert.equal(snoozeRes.snoozedUntilMs, now + 30 * MIN);
  assert.equal(engine1.getState().phase, "SNOOZED");
  assert.equal(engine1.getState().stats.snoozedCount, 1);

  // 4. Simulate daemon restart by JSON serialize + parse + new TokenMoveEngine instance.
  const persistedSnapshot = JSON.parse(
    JSON.stringify(engine1.getState()),
  ) as ReturnType<TokenMoveEngine["getState"]>;

  const engine2 = new TokenMoveEngine({
    config,
    state: persistedSnapshot,
    generateBreakId: () => `brk-${++idCounter}`,
  });
  assert.equal(engine2.getState().phase, "SNOOZED");
  assert.equal(engine2.getState().activeBreakId, "brk-1");

  // Task start before snooze expires does not notify.
  now += 15 * MIN;
  assert.equal(engine2.onTaskStart(now, true).shouldNotify, false);
  assert.equal(engine2.getState().phase, "SNOOZED");

  // 5. Snooze expires on tick -> moves silently back to DUE (no immediate spam).
  now += 15 * MIN;
  const tickRes = engine2.onTick(now);
  assert.equal(tickRes.changed, true);
  assert.equal(engine2.getState().phase, "DUE");
  assert.equal(engine2.getState().stats.notifiedCount, 2);

  // Next compliant task-start gently notifies (since >= 20m since lastNotifiedAtMs).
  now += 1_000;
  const postSnoozeRemind = engine2.onTaskStart(now, true);
  assert.equal(postSnoozeRemind.shouldNotify, true);
  assert.equal(
    engine2.recordNotificationDelivered(engine2.getState().activeBreakId, now).changed,
    true,
  );
  assert.equal(engine2.getState().stats.notifiedCount, 3);

  // 6. User opens Studio, starts and completes breakId "brk-1" -> enters COOLDOWN (20m).
  const breakId = engine2.getState().activeBreakId!;
  assert.equal(engine2.onBreakStart(breakId, (now += 2_000)).changed, true);
  assert.equal(engine2.getState().phase, "EXERCISING");

  const completeRes = engine2.onBreakComplete(breakId, (now += 35_000));
  assert.equal(completeRes.kind, "completed");
  assert.equal(engine2.getState().phase, "COOLDOWN");
  assert.equal(engine2.getPercent(), 0);
  assert.equal(engine2.getState().stats.completedCount, 1);

  // 7. Delayed rows arriving during COOLDOWN are discarded.
  now += 5 * MIN;
  engine2.onTaskStart(now, true);
  engine2.applyMagpiePage(
    {
      rows: [{ id: "delayed-1", origin: "gateway", out: 90_000, t: iso(now + 500) }],
      deleted: [],
      next_cursor: "cur-2",
      has_more: false,
    },
    now + 1_000,
    true,
  );
  assert.equal(engine2.getState().phase, "COOLDOWN");
  assert.equal(engine2.getState().cycleTokens, 0);

  // 8. COOLDOWN expires -> fresh CHARGING cycle!
  now += 15 * MIN;
  assert.equal(engine2.onTick(now).changed, true);
  assert.equal(engine2.getState().phase, "CHARGING");
  assert.equal(engine2.getState().cycleTokens, 0);

  // New usage in fresh cycle charges cleanly.
  engine2.onTaskStart(now, true);
  engine2.applyMagpiePage(
    {
      rows: [{ id: "fresh-1", origin: "gateway", out: 12_000, t: iso(now + 1_000) }],
      deleted: [],
      next_cursor: "cur-3",
      has_more: false,
    },
    now + 2_000,
    true,
  );
  assert.equal(engine2.getState().cycleTokens, 12_000);
  assert.equal(engine2.getPercent(), 40);
});

test("coverage gap recovery updates cursor, caps history at 20, and preserves DUE state", () => {
  const engine = new TokenMoveEngine({
    config: makeConfig({ thresholdTokens: 10_000 }),
    state: createInitialState(0, "gateway-only"),
    generateBreakId: () => "brk-preserve",
  });

  engine.onTaskStart(1_000, true);
  engine.applyMagpiePage(
    {
      rows: [{ id: "r1", origin: "gateway", out: 12_000, t: iso(1_500) }],
      deleted: [],
      next_cursor: "old-cur",
      has_more: false,
    },
    2_000,
    true,
  );
  assert.equal(engine.getState().phase, "DUE");

  for (let i = 1; i <= 25; i += 1) {
    engine.recordCoverageGap(`now-${i}`, `cursor_expired_${i}`, 3_000 + i);
  }

  const state = engine.getState();
  assert.equal(state.phase, "DUE");
  assert.equal(state.activeBreakId, "brk-preserve");
  assert.equal(state.dueSinceMs, 2_000);
  assert.equal(state.cursor, "now-25");
  assert.equal(state.coverageGaps.length, 20);
  assert.equal(state.coverageGaps[0]?.reason, "cursor_expired_6");
  assert.equal(state.coverageGaps[19]?.reason, "cursor_expired_25");
});

test("breakId completion is idempotent, rejects stale IDs, and cancel restores DUE or SNOOZED", () => {
  const engine = new TokenMoveEngine({
    config: makeConfig({ thresholdTokens: 10_000, snoozeDurationMs: 30 * 60_000 }),
    state: createInitialState(0, "gateway-only"),
    generateBreakId: () => "brk-active",
  });

  engine.onTaskStart(1_000, true);
  engine.applyMagpiePage(
    {
      rows: [{ id: "r1", origin: "gateway", out: 15_000, t: iso(1_500) }],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    2_000,
    true,
  );

  // Stale breakId rejected.
  const stale = engine.onBreakComplete("brk-old", 3_000);
  assert.deepEqual(stale, { kind: "inactive", activeBreakId: "brk-active" });

  // Cancel from EXERCISING when not snoozed returns to DUE.
  const start1 = engine.onBreakStart("brk-active", 4_000, "att-1");
  assert.equal(start1.changed, true);
  assert.equal(start1.attemptId, "att-1");
  assert.equal(engine.getState().phase, "EXERCISING");
  assert.equal(engine.onBreakCancel("brk-active", 5_000, "att-1").changed, true);
  assert.equal(engine.getState().phase, "DUE");

  // Snooze, start exercising before snooze expires, cancel -> returns to SNOOZED.
  engine.onSnooze(6_000, 30);
  const start2 = engine.onBreakStart("brk-active", 7_000, "att-2", 1);
  assert.equal(start2.changed, true);
  assert.equal(engine.onBreakCancel("brk-active", 8_000, "att-2").changed, true);
  assert.equal(engine.getState().phase, "SNOOZED");

  // Complete break -> completed, second call -> already-completed.
  const completed = engine.onBreakComplete("brk-active", 9_000);
  assert.equal(completed.kind, "completed");
  const duplicate = engine.onBreakComplete("brk-active", 10_000);
  assert.deepEqual(duplicate, {
    kind: "already-completed",
    completedAt: completed.completedAt,
  });
  assert.equal(engine.getState().stats.completedCount, 1);
});

test("fair accounting: rejects backlogged overnight rows, pre-cooldown rows, and missing/invalid timestamps", () => {
  const MIN = 60_000;
  const base = 1_700_000_000_000;
  const engine = new TokenMoveEngine({
    config: makeConfig({
      thresholdTokens: 10_000,
      activeWindowMs: 15 * MIN,
      cooldownMs: 20 * MIN,
    }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => "brk-1",
  });

  // Overnight work finished at base + 1h, user returns and opens morning work window at base + 8h.
  const morningStart = base + 8 * 60 * MIN;
  engine.onTaskStart(morningStart, true);

  // Backlogged overnight row (t before activeWindowStartedAtMs) scores 0.
  engine.applyMagpiePage(
    {
      rows: [
        { id: "overnight-row", origin: "gateway", out: 50_000, t: iso(base + 60 * MIN) },
        { id: "missing-t", origin: "gateway", out: 50_000 },
        { id: "invalid-t", origin: "gateway", out: 50_000, t: "not-a-timestamp" },
      ],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    morningStart + 5_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 0);
  assert.equal(engine.getState().phase, "CHARGING");

  // Legitimate morning row triggers DUE.
  engine.applyMagpiePage(
    {
      rows: [{ id: "morning-row", origin: "gateway", out: 12_000, t: iso(morningStart + 6_000) }],
      deleted: [],
      next_cursor: "c2",
      has_more: false,
    },
    morningStart + 7_000,
    true,
  );
  assert.equal(engine.getState().phase, "DUE");

  // Complete break -> COOLDOWN until completeAt + 20m.
  const completeAt = morningStart + 10_000;
  assert.equal(engine.onBreakComplete("brk-1", completeAt).kind, "completed");
  const cooldownEnd = completeAt + 20 * MIN;

  // User opens an active window that spans across cooldown expiry (say 5m before cooldownEnd).
  engine.onTaskStart(cooldownEnd - 5 * MIN, true);
  // Cooldown expires at cooldownEnd.
  assert.equal(engine.onTick(cooldownEnd).changed, true);
  assert.equal(engine.getState().phase, "CHARGING");
  assert.equal(engine.getState().cycleStartedAtMs, cooldownEnd);

  // A pre-cooldown row (t before cooldownEnd) delivered after cooldown expires scores 0.
  engine.applyMagpiePage(
    {
      rows: [
        {
          id: "pre-cooldown-row",
          origin: "gateway",
          out: 25_000,
          t: iso(cooldownEnd - 2 * MIN),
        },
      ],
      deleted: [],
      next_cursor: "c3",
      has_more: false,
    },
    cooldownEnd + 1_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 0);
  assert.equal(engine.getState().phase, "CHARGING");
});

test("prototype safety, attemptId fencing, EXERCISING lease recovery, break-scoped snooze, and policy change reset", () => {
  const base = 1_700_000_000_000;
  const engine = new TokenMoveEngine({
    config: makeConfig({
      originPolicy: "all",
      thresholdTokens: 10_000,
      snoozeDurationMs: 30 * 60_000,
    }),
    state: createInitialState(base, "all"),
    generateBreakId: () => "brk-current",
  });

  // Prototype keys never return already-completed.
  assert.deepEqual(engine.onBreakComplete("constructor", base + 100), {
    kind: "inactive",
    activeBreakId: null,
  });
  assert.deepEqual(engine.onBreakComplete("toString", base + 100), {
    kind: "inactive",
    activeBreakId: null,
  });

  // Charge some tokens under "all" policy, then construct a new engine with "gateway-only".
  engine.onTaskStart(base + 1_000, true);
  engine.applyMagpiePage(
    {
      rows: [{ id: "session-1", origin: "session", out: 5_000, t: iso(base + 1_500) }],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    base + 2_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 5_000);

  const policySwitched = new TokenMoveEngine({
    config: makeConfig({ originPolicy: "gateway-only", thresholdTokens: 10_000 }),
    state: engine.getState(),
    generateBreakId: () => "brk-current",
  });
  assert.equal(policySwitched.getState().originPolicy, "gateway-only");
  assert.equal(policySwitched.getState().cycleTokens, 0);
  assert.deepEqual(policySwitched.getState().cycleLedger, {});
  assert.equal(policySwitched.getState().cycleStartedAtMs, base + 2_000);

  // Reach DUE.
  policySwitched.onTaskStart(base + 10_000, true);
  policySwitched.applyMagpiePage(
    {
      rows: [{ id: "gw-1", origin: "gateway", out: 15_000, t: iso(base + 10_500) }],
      deleted: [],
      next_cursor: "c2",
      has_more: false,
    },
    base + 11_000,
    true,
  );
  assert.equal(policySwitched.getState().phase, "DUE");

  // Stale breakId on onSnooze returns inactive: true and leaves DUE intact.
  const staleSnooze = policySwitched.onSnooze(base + 12_000, 10, "brk-old");
  assert.equal(staleSnooze.changed, false);
  assert.equal(staleSnooze.inactive, true);
  assert.equal(staleSnooze.activeBreakId, "brk-current");
  assert.equal(policySwitched.getState().phase, "DUE");

  // Start attempt-1, then supersede with attempt-2. attempt-1 records cancelled attempt without leaving EXERCISING, and missing attemptId cannot cancel.
  const a1 = policySwitched.onBreakStart("brk-current", base + 13_000, "attempt-1");
  assert.equal(a1.changed, true);
  assert.equal(a1.attemptId, "attempt-1");
  const a2 = policySwitched.onBreakStart("brk-current", base + 14_000, "attempt-2");
  assert.equal(a2.changed, true);
  assert.equal(a2.attemptId, "attempt-2");
  assert.equal(policySwitched.onBreakCancel("brk-current", base + 15_000, "attempt-1").changed, true);
  assert.equal(policySwitched.onBreakCancel("brk-current", base + 15_000, "attempt-1").changed, false);
  assert.equal(policySwitched.onBreakCancel("brk-current", base + 15_000).changed, false);
  assert.equal(policySwitched.getState().phase, "EXERCISING");
  assert.equal(policySwitched.getState().activeAttemptId, "attempt-2");
  assert.deepEqual(policySwitched.getState().cancelledAttemptIds, ["attempt-1"]);
  assert.equal(policySwitched.onBreakStart("brk-current", base + 15_500, "attempt-1").changed, false);

  // EXERCISING auto-recovers after EXERCISING_LEASE_MS.
  assert.equal(
    policySwitched.onTick(base + 14_000 + EXERCISING_LEASE_MS).changed,
    true,
  );
  assert.equal(policySwitched.getState().phase, "DUE");
  assert.equal(policySwitched.getState().activeAttemptId, null);
  assert.equal(policySwitched.getState().exercisingUntilMs, null);

  // recoverOrphanedExercise recovers persisted EXERCISING on startup.
  policySwitched.onBreakStart("brk-current", base + 15_000_000, "attempt-3");
  assert.equal(policySwitched.getState().phase, "EXERCISING");
  const recovered = policySwitched.recoverOrphanedExercise(base + 15_001_000);
  assert.equal(recovered.changed, true);
  assert.equal(policySwitched.getState().phase, "DUE");
  assert.equal(policySwitched.getState().activeAttemptId, null);
});

test("inactive poll closes accounting window so delayed lock-period rows score 0 after unlock", () => {
  const MIN = 60_000;
  const base = 1_700_000_000_000;
  const engine = new TokenMoveEngine({
    config: makeConfig({ thresholdTokens: 10_000, activeWindowMs: 15 * MIN }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => "brk-lock",
  });

  // 1. User starts work at T0 (window opens [T0, T0 + 15m]).
  const t0 = base + 1_000;
  assert.equal(engine.onTaskStart(t0, true).changed, true);
  assert.equal(engine.getState().activeWindowStartedAtMs, t0);
  assert.equal(engine.getState().activeWindowUntilMs, t0 + 15 * MIN);

  // 2. Screen locks at T0 + 1m; poll observes inactive -> window closes immediately.
  const lockAt = t0 + MIN;
  assert.equal(engine.onActivityObserved(lockAt, false).changed, true);
  assert.equal(engine.getState().activeWindowStartedAtMs, null);
  assert.equal(engine.getState().activeWindowUntilMs, null);

  // 3. User unlocks at T0 + 5m and sends a new task start -> fresh window starts at unlockAt.
  const unlockAt = t0 + 5 * MIN;
  assert.equal(engine.onTaskStart(unlockAt, true).changed, true);
  assert.equal(engine.getState().activeWindowStartedAtMs, unlockAt);
  assert.equal(engine.getState().activeWindowUntilMs, unlockAt + 15 * MIN);

  // 4. Delayed row timestamped during the lock interval (T0 + 2m) arrives after unlock -> 0 debt!
  engine.applyMagpiePage(
    {
      rows: [
        {
          id: "delayed-lock-row",
          origin: "gateway",
          out: 50_000,
          t: iso(t0 + 2 * MIN),
        },
      ],
      deleted: [],
      next_cursor: "c-lock",
      has_more: false,
    },
    unlockAt + 2_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 0);
  assert.equal(engine.getState().phase, "CHARGING");

  // Also test onTaskStart(..., false) closes window directly.
  assert.equal(engine.onTaskStart(unlockAt + 3_000, false).changed, true);
  assert.equal(engine.getState().activeWindowStartedAtMs, null);
  assert.equal(engine.getState().activeWindowUntilMs, null);
});

test("cancel-before-start is idempotent, delivery acceptance gates throttle, and invalid out never coerces tracked row to 0", () => {
  const base = 1_700_000_000_000;
  const engine = new TokenMoveEngine({
    config: makeConfig({ thresholdTokens: 10_000, remindThrottleMs: 20 * 60_000 }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => "brk-1",
  });

  engine.onTaskStart(base + 1_000, true);
  engine.applyMagpiePage(
    {
      rows: [{ id: "r1", origin: "gateway", out: 4_000, t: iso(base + 1_500) }],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    base + 2_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 4_000);

  // Malformed string out on tracked row r1 must NOT coerce cycleLedger["r1"] to 0.
  engine.applyMagpiePage(
    {
      rows: [
        {
          id: "r1",
          origin: "gateway",
          out: "100" as unknown as number,
          t: iso(base + 2_500),
        },
      ],
      deleted: [],
      next_cursor: "c2",
      has_more: false,
    },
    base + 3_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 4_000);

  // Reach DUE without OS delivery acceptance yet.
  const dueRes = engine.applyMagpiePage(
    {
      rows: [{ id: "r2", origin: "gateway", out: 8_000, t: iso(base + 3_500) }],
      deleted: [],
      next_cursor: "c3",
      has_more: false,
    },
    base + 4_000,
    true,
  );
  assert.equal(dueRes.shouldNotify, true);
  assert.equal(engine.getState().lastNotifiedAtMs, null);
  assert.equal(engine.getState().stats.notifiedCount, 0);

  // While unaccepted, next task-start still asks to notify.
  assert.equal(engine.onTaskStart(base + 5_000, true).shouldNotify, true);
  assert.equal(engine.getState().stats.notifiedCount, 0);

  // Once delivered, throttle engages.
  assert.equal(
    engine.recordNotificationDelivered("brk-1", base + 5_100).changed,
    true,
  );
  assert.equal(engine.getState().lastNotifiedAtMs, base + 5_100);
  assert.equal(engine.getState().stats.notifiedCount, 1);
  assert.equal(engine.onTaskStart(base + 6_000, true).shouldNotify, false);

  // Cancel arrives BEFORE Start for att-ooo -> late Start is ignored and phase stays DUE.
  assert.equal(engine.onBreakCancel("brk-1", base + 7_000, "att-ooo").changed, true);
  assert.deepEqual(engine.getState().cancelledAttemptIds, ["att-ooo"]);
  const lateStart = engine.onBreakStart("brk-1", base + 8_000, "att-ooo");
  assert.equal(lateStart.changed, false);
  assert.equal(lateStart.attemptId, null);
  assert.equal(engine.getState().phase, "DUE");

  // Completing break clears cancelledAttemptIds.
  assert.equal(engine.onBreakComplete("brk-1", base + 9_000).kind, "completed");
  assert.deepEqual(engine.getState().cancelledAttemptIds, []);
});

test("late Start cannot undo Cancel while another tab exercises or Snooze before Start, and delivery during 1m SNOOZED throttles post-snooze remind", () => {
  const MIN = 60_000;
  const base = 1_700_000_000_000;
  const engine = new TokenMoveEngine({
    config: makeConfig({
      thresholdTokens: 10_000,
      remindThrottleMs: 20 * MIN,
      snoozeDurationMs: 10 * MIN,
    }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => "brk-race",
  });

  engine.onTaskStart(base + 1_000, true);
  engine.applyMagpiePage(
    {
      rows: [{ id: "r1", origin: "gateway", out: 15_000, t: iso(base + 1_500) }],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    base + 2_000,
    true,
  );
  assert.equal(engine.getState().phase, "DUE");

  // 1. Accepted notification arrives after user snoozed for 1 minute -> still records notifiedCount & lastNotifiedAtMs.
  const snooze1m = engine.onSnooze(base + 3_000, 1, "brk-race");
  assert.equal(snooze1m.changed, true);
  assert.equal(engine.getState().phase, "SNOOZED");

  const deliveredDuringSnooze = engine.recordNotificationDelivered("brk-race", base + 3_500);
  assert.equal(deliveredDuringSnooze.changed, true);
  assert.equal(engine.getState().stats.notifiedCount, 1);
  assert.equal(engine.getState().lastNotifiedAtMs, base + 3_500);

  // Snooze expires at base + 63_000 -> DUE; next task-start within 20m remindThrottleMs is throttled.
  assert.equal(engine.onTick(base + 3_000 + MIN).changed, true);
  assert.equal(engine.getState().phase, "DUE");
  assert.equal(engine.onTaskStart(base + 4_000 + MIN, true).shouldNotify, false);

  // 2. Tab B is exercising ("tab-B"); Tab A cancels ("tab-A") before its Start arrives -> Tab A late Start is rejected, Tab B stays active.
  assert.equal(engine.onBreakStart("brk-race", base + 5_000 + MIN, "tab-B").changed, true);
  const cancelTabA = engine.onBreakCancel("brk-race", base + 5_500 + MIN, "tab-A");
  assert.equal(cancelTabA.changed, true);
  assert.equal(engine.getState().phase, "EXERCISING");
  assert.equal(engine.getState().activeAttemptId, "tab-B");
  assert.equal(engine.getState().cancelledAttemptIds.includes("tab-A"), true);

  const lateStartTabA = engine.onBreakStart("brk-race", base + 6_000 + MIN, "tab-A");
  assert.equal(lateStartTabA.changed, false);
  assert.equal(lateStartTabA.attemptId, null);
  assert.equal(engine.getState().phase, "EXERCISING");
  assert.equal(engine.getState().activeAttemptId, "tab-B");

  // 3. Snooze with attemptId ("tab-C") before pending Start arrives prevents late Start from re-entering EXERCISING;
  // also records activeAttemptId ("tab-B").
  const snoozeWithAttempt = engine.onSnooze(base + 7_000 + MIN, 5, "brk-race", "tab-C");
  assert.equal(snoozeWithAttempt.changed, true);
  assert.equal(engine.getState().phase, "SNOOZED");
  assert.equal(engine.getState().activeAttemptId, null);
  assert.equal(engine.getState().cancelledAttemptIds.includes("tab-B"), true);
  assert.equal(engine.getState().cancelledAttemptIds.includes("tab-C"), true);

  const lateStartTabC = engine.onBreakStart("brk-race", base + 8_000 + MIN, "tab-C");
  assert.equal(lateStartTabC.changed, false);
  assert.equal(engine.getState().phase, "SNOOZED");

  // 4. Complete break; late delivery callback for completed break increments notifiedCount without setting lastNotifiedAtMs.
  assert.equal(engine.onBreakComplete("brk-race", base + 9_000 + MIN).kind, "completed");
  assert.equal(engine.getState().lastNotifiedAtMs, null);
  assert.equal(engine.recordNotificationDelivered("brk-race", base + 9_500 + MIN).changed, true);
  assert.equal(engine.getState().stats.notifiedCount, 2);
  assert.equal(engine.getState().lastNotifiedAtMs, null);
});

test("snooze epoch fencing rejects stale expectedSnoozeCount and unversioned Start during SNOOZED", () => {
  const MIN = 60_000;
  const base = 1_700_000_000_000;
  const engine = new TokenMoveEngine({
    config: makeConfig({
      thresholdTokens: 10_000,
      snoozeDurationMs: 10 * MIN,
    }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => "brk-epoch",
  });

  engine.onTaskStart(base + 1_000, true);
  engine.applyMagpiePage(
    {
      rows: [{ id: "r1", origin: "gateway", out: 15_000, t: iso(base + 1_500) }],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    base + 2_000,
    true,
  );
  assert.equal(engine.getState().phase, "DUE");
  assert.equal(engine.getState().stats.snoozedCount, 0);

  // Notification snooze (no attemptId) increments snoozedCount to 1 and enters SNOOZED.
  const snoozeRes = engine.onSnooze(base + 3_000, 10, "brk-epoch");
  assert.equal(snoozeRes.changed, true);
  assert.equal(engine.getState().phase, "SNOOZED");
  assert.equal(engine.getState().stats.snoozedCount, 1);

  // Stale Start carrying pre-snooze expectedSnoozeCount: 0 is rejected.
  const staleVersionedStart = engine.onBreakStart(
    "brk-epoch",
    base + 4_000,
    "att-stale",
    0,
  );
  assert.deepEqual(staleVersionedStart, { changed: false, attemptId: null });
  assert.equal(engine.getState().phase, "SNOOZED");

  // Unversioned Start (omitting expectedSnoozeCount) is rejected while SNOOZED.
  const unversionedStart = engine.onBreakStart(
    "brk-epoch",
    base + 4_500,
    "att-unversioned",
  );
  assert.deepEqual(unversionedStart, { changed: false, attemptId: null });
  assert.equal(engine.getState().phase, "SNOOZED");

  // Fresh Start with matching expectedSnoozeCount: 1 succeeds.
  const freshStart = engine.onBreakStart(
    "brk-epoch",
    base + 5_000,
    "att-fresh",
    1,
  );
  assert.deepEqual(freshStart, { changed: true, attemptId: "att-fresh" });
  assert.equal(engine.getState().phase, "EXERCISING");
});

test("pure interval mode accumulates active time, skips lock/sleep gaps, ignores tokens, notifies on snooze expiry, and skips COOLDOWN on completion", () => {
  const MIN = 60_000;
  let seq = 0;
  const base = 1_700_000_000_000;
  const engine = new TokenMoveEngine({
    config: makeConfig({
      triggerMode: "interval",
      intervalMs: 10 * MIN,
      pollIntervalMs: 5_000,
      remindThrottleMs: 20 * MIN,
      snoozeDurationMs: 5 * MIN,
      cooldownMs: 20 * MIN,
      thresholdTokens: 1_000,
    }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => `brk-int-${++seq}`,
  });

  // First active sample sets anchor without advancing elapsed time.
  const s1 = engine.onActivityObserved(base + 10_000, true);
  assert.equal(s1.changed, true);
  assert.equal(s1.shouldNotify, false);
  assert.equal(engine.getState().activeIntervalElapsedMs, 0);
  assert.equal(engine.getState().lastIntervalSampleAtMs, base + 10_000);
  assert.equal(engine.getIntervalMinutes(), 10);
  assert.equal(engine.getIntervalRemainingMs(), 10 * MIN);
  assert.equal(engine.getPercent(), 0);

  // Magpie rows are ignored in pure interval mode.
  engine.onTaskStart(base + 15_000, true);
  const magpieIgnored = engine.applyMagpiePage(
    {
      rows: [{ id: "tok-1", origin: "gateway", out: 50_000, t: iso(base + 16_000) }],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    base + 20_000,
    true,
  );
  assert.equal(magpieIgnored.transitionedToDue, false);
  assert.equal(engine.getState().phase, "CHARGING");
  assert.equal(engine.getState().cycleTokens, 0);

  // Advance 5 minutes in 10s active steps (within maxStepMs = 15_000).
  let now = base + 10_000;
  for (let i = 0; i < 30; i += 1) {
    now += 10_000;
    const obs = engine.onActivityObserved(now, true);
    assert.equal(obs.shouldNotify, false);
    assert.equal(obs.transitionedToDue, false);
  }
  assert.equal(engine.getState().activeIntervalElapsedMs, 5 * MIN);
  assert.equal(engine.getIntervalRemainingMs(), 5 * MIN);
  assert.equal(engine.getPercent(), 50);

  // Lock screen pauses accumulation and clears anchor; 2-hour lock adds 0 debt.
  assert.equal(engine.onActivityObserved(now + 10_000, false).changed, true);
  assert.equal(engine.getState().lastIntervalSampleAtMs, null);
  assert.equal(engine.getState().activeIntervalElapsedMs, 5 * MIN);

  now += 2 * 60 * MIN;
  // Unlock sets a fresh anchor without adding the lock duration.
  engine.onActivityObserved(now, true);
  assert.equal(engine.getState().activeIntervalElapsedMs, 5 * MIN);

  // Sleep gap (> maxStepMs = 15_000) while active=true adds 0 sleep debt!
  now += 8 * 60 * MIN;
  engine.onActivityObserved(now, true);
  assert.equal(engine.getState().activeIntervalElapsedMs, 5 * MIN);
  assert.equal(engine.getState().lastIntervalSampleAtMs, now);

  // Advance remaining 5 minutes in 10s steps -> reaches DUE + shouldNotify.
  for (let i = 0; i < 29; i += 1) {
    now += 10_000;
    const step = engine.onActivityObserved(now, true);
    assert.equal(step.transitionedToDue, false);
  }
  now += 10_000;
  const dueObs = engine.onActivityObserved(now, true);
  assert.equal(dueObs.changed, true);
  assert.equal(dueObs.shouldNotify, true);
  assert.equal(dueObs.transitionedToDue, true);
  assert.equal(engine.getState().phase, "DUE");
  assert.equal(engine.getState().activeBreakId, "brk-int-1");
  assert.equal(engine.getIntervalRemainingMs(), 0);
  assert.equal(engine.getPercent(), 100);

  assert.equal(engine.recordNotificationDelivered("brk-int-1", now).changed, true);

  // Snooze 2 minutes, then expire while user is active -> notifies immediately on expiry.
  assert.equal(engine.onSnooze(now + 1_000, 2, "brk-int-1").changed, true);
  assert.equal(engine.getState().phase, "SNOOZED");
  const expiredActive = engine.onActivityObserved(now + 1_000 + 2 * MIN, true);
  assert.equal(expiredActive.changed, true);
  assert.equal(expiredActive.shouldNotify, true);
  assert.equal(engine.getState().phase, "DUE");

  // Complete break -> goes directly to CHARGING (no COOLDOWN) and resets elapsed to 0.
  const completeAt = now + 5 * MIN;
  const complete = engine.onBreakComplete("brk-int-1", completeAt);
  assert.equal(complete.kind, "completed");
  assert.equal(engine.getState().phase, "CHARGING");
  assert.equal(engine.getState().cooldownUntilMs, null);
  assert.equal(engine.getState().activeIntervalElapsedMs, 0);
  assert.equal(engine.getState().lastIntervalSampleAtMs, null);
  assert.equal(engine.getPercent(), 0);
});

test("hybrid mode advances interval during COOLDOWN and triggers DUE on whichever reaches 100% first", () => {
  const MIN = 60_000;
  let seq = 0;
  const base = 1_700_000_000_000;
  const engine = new TokenMoveEngine({
    config: makeConfig({
      triggerMode: "hybrid",
      intervalMs: 10 * MIN,
      cooldownMs: 20 * MIN,
      thresholdTokens: 10_000,
      pollIntervalMs: 5_000,
    }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => `brk-hyb-${++seq}`,
  });

  // 1. Token threshold reached first -> DUE -> complete -> enters COOLDOWN (20m).
  let now = base + 1_000;
  engine.onTaskStart(now, true);
  const dueByTokens = engine.applyMagpiePage(
    {
      rows: [{ id: "t1", origin: "gateway", out: 12_000, t: iso(now + 500) }],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    now + 1_000,
    true,
  );
  assert.equal(dueByTokens.transitionedToDue, true);
  assert.equal(engine.getState().phase, "DUE");

  now += 5_000;
  assert.equal(engine.onBreakComplete("brk-hyb-1", now).kind, "completed");
  assert.equal(engine.getState().phase, "COOLDOWN");
  assert.equal(engine.getState().activeIntervalElapsedMs, 0);

  // 2. During COOLDOWN, tokens are discarded, but active interval STILL advances.
  engine.onTaskStart(now + 1_000, true);
  engine.applyMagpiePage(
    {
      rows: [{ id: "t-cool", origin: "gateway", out: 50_000, t: iso(now + 1_500) }],
      deleted: [],
      next_cursor: "c2",
      has_more: false,
    },
    now + 2_000,
    true,
  );
  assert.equal(engine.getState().cycleTokens, 0);
  assert.equal(engine.getState().phase, "COOLDOWN");

  // Advance 10m of active work in 10s steps while still inside 20m COOLDOWN -> triggers DUE at 10m!
  engine.onActivityObserved(now, true);
  for (let i = 0; i < 59; i += 1) {
    now += 10_000;
    const obs = engine.onActivityObserved(now, true);
    assert.equal(obs.transitionedToDue, false);
    assert.equal(engine.getState().phase, "COOLDOWN");
  }
  assert.equal(engine.getPercent(), 98);
  now += 10_000;
  const dueByInterval = engine.onActivityObserved(now, true);
  assert.equal(dueByInterval.transitionedToDue, true);
  assert.equal(dueByInterval.shouldNotify, true);
  assert.equal(engine.getState().phase, "DUE");
  assert.equal(engine.getState().cooldownUntilMs, null);
  assert.equal(engine.getState().activeBreakId, "brk-hyb-2");
});

test("onManualTrigger, onManualBreakComplete, and updateScheduleConfig manage state transitions cleanly", () => {
  const MIN = 60_000;
  let seq = 0;
  const base = 1_700_000_000_000;
  const engine = new TokenMoveEngine({
    config: makeConfig({
      triggerMode: "token",
      intervalMs: null,
      thresholdTokens: 10_000,
      cooldownMs: 20 * MIN,
      snoozeDurationMs: 10 * MIN,
    }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => `brk-man-${++seq}`,
  });

  // 1. Trigger from CHARGING creates DUE break.
  const t1 = engine.onManualTrigger(base + 1_000);
  assert.deepEqual(t1, {
    changed: true,
    created: true,
    breakId: "brk-man-1",
    phase: "DUE",
    shouldNotify: true,
  });
  assert.equal(engine.getState().cycleTokens, 10_000);

  // Trigger while already DUE reuses existing break without creating another.
  const t2 = engine.onManualTrigger(base + 2_000);
  assert.deepEqual(t2, {
    changed: false,
    created: false,
    breakId: "brk-man-1",
    phase: "DUE",
    shouldNotify: true,
  });

  // Start exercising -> manual trigger reuses EXERCISING break without notifying.
  engine.onBreakStart("brk-man-1", base + 3_000, "att-1");
  const t3 = engine.onManualTrigger(base + 4_000);
  assert.deepEqual(t3, {
    changed: false,
    created: false,
    breakId: "brk-man-1",
    phase: "EXERCISING",
    shouldNotify: false,
  });

  // Snooze -> manual trigger un-snoozes back to DUE with same breakId.
  engine.onSnooze(base + 5_000, 10, "brk-man-1", "att-1");
  assert.equal(engine.getState().phase, "SNOOZED");
  const t4 = engine.onManualTrigger(base + 6_000);
  assert.deepEqual(t4, {
    changed: true,
    created: false,
    breakId: "brk-man-1",
    phase: "DUE",
    shouldNotify: true,
  });

  // 2. Complete using a different manual breakId also marks activeBreakId ("brk-man-1") completed!
  const manDone = engine.onManualBreakComplete("manual-99", base + 7_000);
  assert.equal(manDone.kind, "completed");
  assert.equal(engine.getState().phase, "COOLDOWN");
  assert.equal(engine.getState().stats.completedCount, 1);
  assert.equal(
    engine.onManualBreakComplete("manual-99", base + 8_000).kind,
    "already-completed",
  );
  assert.equal(
    engine.onBreakComplete("brk-man-1", base + 8_000).kind,
    "already-completed",
  );

  // Manual trigger from COOLDOWN creates a fresh DUE break.
  const t5 = engine.onManualTrigger(base + 9_000);
  assert.deepEqual(t5, {
    changed: true,
    created: true,
    breakId: "brk-man-2",
    phase: "DUE",
    shouldNotify: true,
  });

  // Complete brk-man-2 -> COOLDOWN, then updateScheduleConfig to "interval" exits COOLDOWN to CHARGING.
  engine.onBreakComplete("brk-man-2", base + 10_000);
  assert.equal(engine.getState().phase, "COOLDOWN");
  engine.updateScheduleConfig(
    { triggerMode: "interval", intervalMs: 15 * MIN },
    base + 11_000,
  );
  assert.equal(engine.getState().phase, "CHARGING");
  assert.equal(engine.getState().cooldownUntilMs, null);
  assert.equal(engine.getState().activeIntervalElapsedMs, 0);
  assert.equal(engine.getConfig().triggerMode, "interval");
  assert.equal(engine.getIntervalMinutes(), 15);

  // Advance interval partially in 10s steps, then switch to "hybrid" -> resets active interval counter cleanly.
  engine.onActivityObserved(base + 12_000, true);
  engine.onActivityObserved(base + 22_000, true);
  engine.onActivityObserved(base + 32_000, true);
  assert.equal(engine.getState().activeIntervalElapsedMs, 20_000);

  engine.updateScheduleConfig(
    { triggerMode: "hybrid", intervalMs: 20 * MIN },
    base + 33_000,
  );
  assert.equal(engine.getState().activeIntervalElapsedMs, 0);
  assert.equal(engine.getState().lastIntervalSampleAtMs, null);

  // Switch back to "token" -> interval disabled.
  engine.updateScheduleConfig(
    { triggerMode: "token", intervalMs: null },
    base + 34_000,
  );
  assert.equal(engine.getIntervalMinutes(), null);
  assert.equal(engine.getIntervalRemainingMs(), null);
});

test("HIGH-1, MEDIUM-1, MEDIUM-2, MEDIUM-4, LOW-1 engine regressions", () => {
  const MIN = 60_000;
  let seq = 0;
  const base = 1_700_000_000_000;

  // 1. HIGH-1: 45s gap with pollIntervalMs=5_000 credits 0 AND closes activeWindow; inactive onTaskStart clears both anchors.
  const gapEngine = new TokenMoveEngine({
    config: makeConfig({
      triggerMode: "hybrid",
      intervalMs: 10 * MIN,
      pollIntervalMs: 5_000,
      thresholdTokens: 50_000,
    }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => `brk-reg-${++seq}`,
  });
  gapEngine.onTaskStart(base + 1_000, true);
  gapEngine.onActivityObserved(base + 2_000, true);
  gapEngine.onActivityObserved(base + 7_000, true);
  assert.equal(gapEngine.getState().activeIntervalElapsedMs, 5_000);
  assert.notEqual(gapEngine.getState().activeWindowUntilMs, null);

  // 45s observation gap (> maxStepMs=15_000): credits 0 and closes activeWindow.
  gapEngine.onActivityObserved(base + 52_000, true);
  assert.equal(gapEngine.getState().activeIntervalElapsedMs, 5_000);
  assert.equal(gapEngine.getState().activeWindowUntilMs, null);
  assert.equal(gapEngine.getState().lastIntervalSampleAtMs, base + 52_000);

  // Delayed Magpie row from inside the gap scores 0.
  gapEngine.applyMagpiePage(
    {
      rows: [{ id: "delayed-gap", origin: "gateway", out: 60_000, t: iso(base + 20_000) }],
      deleted: [],
      next_cursor: "c1",
      has_more: false,
    },
    base + 53_000,
    true,
  );
  assert.equal(gapEngine.getState().cycleTokens, 0);

  // Explicit discontinuity (e.g. sleep/wake skew) closes activeWindow and credits 0 even if wall delta <= 15s.
  gapEngine.onTaskStart(base + 54_000, true);
  gapEngine.onActivityObserved(base + 60_000, true, { discontinuity: true });
  assert.equal(gapEngine.getState().activeIntervalElapsedMs, 5_000);
  assert.equal(gapEngine.getState().activeWindowUntilMs, null);

  // Inactive onTaskStart clears BOTH activeWindow and lastIntervalSampleAtMs.
  gapEngine.onTaskStart(base + 65_000, true);
  assert.notEqual(gapEngine.getState().lastIntervalSampleAtMs, null);
  assert.notEqual(gapEngine.getState().activeWindowUntilMs, null);
  assert.equal(gapEngine.onTaskStart(base + 66_000, false).changed, true);
  assert.equal(gapEngine.getState().activeWindowUntilMs, null);
  assert.equal(gapEngine.getState().lastIntervalSampleAtMs, null);

  // 2. MEDIUM-1: onManualBreakComplete during EXERCISING or with stale cycleStartedAtMs preserves active state.
  const manEngine = new TokenMoveEngine({
    config: makeConfig({ triggerMode: "token", intervalMs: null }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => `brk-manreg-${++seq}`,
  });
  manEngine.onManualTrigger(base + 1_000);
  const activeBreakId = manEngine.getState().activeBreakId!;
  manEngine.onBreakStart(activeBreakId, base + 2_000, "att-tab-a");
  assert.equal(manEngine.getState().phase, "EXERCISING");

  const duringExercise = manEngine.onManualBreakComplete("proactive-tab-b", base + 3_000);
  assert.equal(duringExercise.kind, "completed");
  assert.equal(duringExercise.resetCycle, false);
  assert.equal(manEngine.getState().phase, "EXERCISING");
  assert.equal(manEngine.getState().activeAttemptId, "att-tab-a");
  assert.equal(manEngine.getState().activeBreakId, activeBreakId);
  assert.equal(manEngine.getState().stats.completedCount, 1);

  manEngine.onBreakComplete(activeBreakId, base + 4_000);
  assert.equal(manEngine.getState().phase, "COOLDOWN");
  const currentCycleStart = manEngine.getState().cycleStartedAtMs;
  const staleCycleComplete = manEngine.onManualBreakComplete(
    "proactive-old-cycle",
    base + 5_000,
    currentCycleStart - 10_000,
  );
  assert.equal(staleCycleComplete.kind, "completed");
  assert.equal(staleCycleComplete.resetCycle, false);
  assert.equal(manEngine.getState().phase, "COOLDOWN");
  assert.equal(manEngine.getState().stats.completedCount, 3);

  // 3. MEDIUM-2: reconcileScheduleAtStartup handles COOLDOWN -> interval and shortened interval reset.
  const cooldownEngine = new TokenMoveEngine({
    config: makeConfig({ triggerMode: "interval", intervalMs: 10 * MIN }),
    state: {
      ...createInitialState(base, "gateway-only"),
      phase: "COOLDOWN",
      cooldownUntilMs: base + 20 * MIN,
      cycleTokens: 12_000,
      scheduleTriggerMode: "token",
      scheduleIntervalMs: null,
    },
  });
  assert.equal(cooldownEngine.reconcileScheduleAtStartup(base + 1_000).changed, true);
  assert.equal(cooldownEngine.getState().phase, "CHARGING");
  assert.equal(cooldownEngine.getState().cooldownUntilMs, null);
  assert.equal(cooldownEngine.getState().scheduleTriggerMode, "interval");
  assert.equal(cooldownEngine.getState().scheduleIntervalMs, 10 * MIN);
  assert.equal(cooldownEngine.reconcileScheduleAtStartup(base + 2_000).changed, false);

  const shortenedEngine = new TokenMoveEngine({
    config: makeConfig({ triggerMode: "interval", intervalMs: 10 * MIN }),
    state: {
      ...createInitialState(base, "gateway-only"),
      phase: "CHARGING",
      activeIntervalElapsedMs: 25 * MIN,
      lastIntervalSampleAtMs: base,
      scheduleTriggerMode: "interval",
      scheduleIntervalMs: 45 * MIN,
    },
  });
  assert.equal(shortenedEngine.reconcileScheduleAtStartup(base + 5_000).changed, true);
  assert.equal(shortenedEngine.getState().activeIntervalElapsedMs, 0);
  assert.equal(shortenedEngine.getState().lastIntervalSampleAtMs, null);
  assert.equal(shortenedEngine.getState().phase, "CHARGING");

  // 4. LOW-1: identical updateScheduleConfig returns changed: false and preserves activeIntervalElapsedMs.
  shortenedEngine.onActivityObserved(base + 6_000, true);
  shortenedEngine.onActivityObserved(base + 16_000, true);
  assert.equal(shortenedEngine.getState().activeIntervalElapsedMs, 10_000);
  assert.equal(
    shortenedEngine.updateScheduleConfig(
      { triggerMode: "interval", intervalMs: 10 * MIN },
      base + 17_000,
    ).changed,
    false,
  );
  assert.equal(shortenedEngine.getState().activeIntervalElapsedMs, 10_000);

  // 5. MEDIUM-4: onManualTrigger at snooze expiry returns changed: true & shouldNotify: true; repeated trigger throttles.
  const trigEngine = new TokenMoveEngine({
    config: makeConfig({ triggerMode: "token", remindThrottleMs: 20 * MIN }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => `brk-trig-${++seq}`,
  });
  const tr1 = trigEngine.onManualTrigger(base + 1_000);
  assert.equal(tr1.shouldNotify, true);
  trigEngine.recordNotificationDelivered(tr1.breakId, base + 1_000);
  const tr2 = trigEngine.onManualTrigger(base + 2_000);
  assert.equal(tr2.changed, false);
  assert.equal(tr2.shouldNotify, false);

  trigEngine.onSnooze(base + 3_000, 5, tr1.breakId);
  const atExpiry = trigEngine.onManualTrigger(base + 3_000 + 5 * MIN);
  assert.equal(atExpiry.changed, true);
  assert.equal(atExpiry.phase, "DUE");
  assert.equal(atExpiry.shouldNotify, true);

  // 6. MEDIUM-1 (cycleGeneration): completion bumps cycleGeneration so delayed manual completion
  // cannot clear a new break triggered during COOLDOWN (same cycleStartedAtMs, higher cycleGeneration).
  const genEngine = new TokenMoveEngine({
    config: makeConfig({ triggerMode: "hybrid", intervalMs: 10 * MIN }),
    state: createInitialState(base, "gateway-only"),
    generateBreakId: () => `brk-gen-${++seq}`,
  });
  const gen0 = genEngine.getState().cycleGeneration;
  const start0 = genEngine.getState().cycleStartedAtMs;
  const firstBreak = genEngine.onManualTrigger(base + 1_000).breakId;
  assert.equal(genEngine.onBreakComplete(firstBreak, base + 2_000).kind, "completed");
  assert.equal(genEngine.getState().phase, "COOLDOWN");
  assert.equal(genEngine.getState().cycleStartedAtMs, start0);
  assert.equal(genEngine.getState().cycleGeneration, gen0 + 1);

  const secondBreak = genEngine.onManualTrigger(base + 3_000).breakId;
  assert.equal(genEngine.getState().phase, "DUE");
  assert.equal(genEngine.getState().activeBreakId, secondBreak);
  const staleGenComplete = genEngine.onManualBreakComplete(
    "manual-stale-gen",
    base + 4_000,
    start0,
    gen0,
  );
  assert.equal(staleGenComplete.kind, "completed");
  assert.equal(staleGenComplete.resetCycle, false);
  assert.equal(genEngine.getState().phase, "DUE");
  assert.equal(genEngine.getState().activeBreakId, secondBreak);

  // COOLDOWN expiry -> CHARGING also bumps cycleGeneration.
  const gen1 = genEngine.getState().cycleGeneration;
  assert.equal(genEngine.onBreakComplete(secondBreak, base + 5_000).kind, "completed");
  const gen2 = genEngine.getState().cycleGeneration;
  assert.equal(gen2, gen1 + 1);
  assert.equal(genEngine.onTick(base + 5_000 + 20 * MIN).changed, true);
  assert.equal(genEngine.getState().phase, "CHARGING");
  assert.equal(genEngine.getState().cycleGeneration, gen2 + 1);
});

test("DEFAULT_CONFIG uses 30-minute active interval mode with 15-minute verified natural-break auto-reset", () => {
  const MIN = 60_000;
  assert.equal(DEFAULT_CONFIG.triggerMode, "interval");
  assert.equal(DEFAULT_CONFIG.intervalMs, 30 * MIN);
  assert.equal(DEFAULT_CONFIG.naturalBreakResetMs, 15 * MIN);

  let seq = 0;
  const base = 1_700_000_000_000;
  const engine = new TokenMoveEngine({
    config: { ...DEFAULT_CONFIG },
    state: createInitialState(base, DEFAULT_CONFIG.originPolicy),
    generateBreakId: () => `brk-def-${++seq}`,
  });

  // Accumulate 10 minutes of active time in 10s steps with fresh input.
  let now = base;
  engine.onActivityObserved(now, true, { idleMs: 0, known: true });
  for (let i = 0; i < 60; i += 1) {
    now += 10_000;
    engine.onActivityObserved(now, true, { idleMs: 1_000, known: true });
  }
  assert.equal(engine.getState().activeIntervalElapsedMs, 10 * MIN);
  assert.equal(engine.getState().phase, "CHARGING");

  // Unknown probe failure for 20 minutes must NEVER auto-reset accumulated progress.
  now += 10_000;
  engine.onActivityObserved(now, false, { idleMs: null, known: false });
  now += 20 * MIN;
  engine.onActivityObserved(now, false, { idleMs: null, known: false });
  assert.equal(engine.getState().activeIntervalElapsedMs, 10 * MIN);

  // Verified absence (known: true) reaching 15 minutes auto-resets elapsed progress to 0.
  now += 10_000;
  engine.onActivityObserved(now, false, { idleMs: 5 * MIN, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 10 * MIN);
  now += 15 * MIN;
  engine.onActivityObserved(now, false, { idleMs: 20 * MIN, known: true });
  assert.equal(engine.getState().activeIntervalElapsedMs, 0);

  // Fresh 30-minute active session reaches DUE exactly at 30m.
  now += 10_000;
  engine.onActivityObserved(now, true, { idleMs: 0, known: true });
  for (let i = 0; i < 179; i += 1) {
    now += 10_000;
    const step = engine.onActivityObserved(now, true, { idleMs: 1_000, known: true });
    assert.equal(step.transitionedToDue, false);
  }
  now += 10_000;
  const dueStep = engine.onActivityObserved(now, true, { idleMs: 1_000, known: true });
  assert.equal(dueStep.transitionedToDue, true);
  assert.equal(dueStep.shouldNotify, true);
  assert.equal(engine.getState().phase, "DUE");
  assert.equal(engine.getState().activeBreakId, "brk-def-1");
});

