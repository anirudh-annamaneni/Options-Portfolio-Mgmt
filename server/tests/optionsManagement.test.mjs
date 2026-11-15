import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildDailyActionItems,
  ENTRY_DATA_SOURCE,
  OPTION_MANAGEMENT_VERDICTS,
  POSITION_LIFECYCLE_STATUS,
  PositionLifecycleStore,
} from "../src/lib/optionsPositionManagement.js";

const TEST_NOW = new Date("2026-03-20T15:00:00.000Z");

function mkLegs({ includeMarks = true, longCall = false } = {}) {
  const shortPut = {
    contract_symbol: "TEST 260417P00100000",
    quantity_direction: "SHORT",
    option_type: "PUT",
    strike: 100,
    expiration_date: "2026-04-17",
    quantity: 1,
    average_open_price: 5,
    delta: -0.18,
    theta: 9,
    gamma: -0.2,
    vega: -5,
  };
  const shortCall = {
    contract_symbol: "TEST 260417C00130000",
    quantity_direction: "SHORT",
    option_type: "CALL",
    strike: 130,
    expiration_date: "2026-04-17",
    quantity: 1,
    average_open_price: 5,
    delta: 0.18,
    theta: 9,
    gamma: -0.2,
    vega: -5,
  };
  const legs = [shortPut, shortCall];
  if (longCall) {
    legs.push({
      contract_symbol: "TEST 260417C00135000",
      quantity_direction: "LONG",
      option_type: "CALL",
      strike: 135,
      expiration_date: "2026-04-17",
      quantity: 1,
      average_open_price: 2,
      delta: 0.1,
      theta: -2,
      gamma: 0.05,
      vega: 2,
    });
  }
  if (includeMarks) {
    legs.forEach((leg) => {
      leg.close_price = leg.quantity_direction === "LONG" ? 1.5 : 4;
    });
  }
  return legs;
}

function mkPosition(overrides = {}) {
  const symbol = overrides.underlying_symbol || overrides.underlyingSymbol || "TEST";
  const includeCurrentClose = overrides.includeCurrentClose !== false;
  const position = {
    position_key: overrides.position_key || `${symbol}|short_strangle|2026-04-17|100P-130C`,
    underlying_symbol: symbol,
    structure: overrides.structure || "short_strangle",
    strategy_type: overrides.strategy_type || overrides.structure || "short_strangle",
    strategy_label: overrides.strategy_label || "Short Strangle",
    thesis_label: overrides.thesis_label || "Neutral",
    expiration_date: overrides.expiration_date || "2026-04-17T20:00:00.000Z",
    dte: overrides.dte ?? 30,
    premium_collected_usd: overrides.premium_collected_usd ?? 1000,
    delta_exposure: overrides.delta_exposure ?? 8,
    theta_exposure: overrides.theta_exposure ?? 18,
    gamma_exposure: overrides.gamma_exposure ?? -0.4,
    vega_exposure: overrides.vega_exposure ?? -12,
    touch_probability: overrides.touch_probability ?? 0.28,
    short_strike_abs_delta_max: overrides.short_strike_abs_delta_max ?? 0.18,
    bpr_usd: overrides.bpr_usd ?? 1200,
    management_state: overrides.management_state || "GREEN_ON_PLAN",
    management_tier: overrides.management_tier || "GREEN",
    status_reason: overrides.status_reason || "Existing strategy row is within plan.",
    next_action: overrides.next_action || "Hold and continue daily monitoring.",
    strategy_legs: overrides.strategy_legs || mkLegs({ includeMarks: overrides.includeLegMarks !== false, longCall: overrides.longCall }),
  };
  if (includeCurrentClose) position.current_close_value_usd = overrides.current_close_value_usd ?? 800;
  for (const [key, value] of Object.entries(overrides)) {
    if (!["includeCurrentClose", "includeLegMarks", "longCall"].includes(key)) position[key] = value;
  }
  return position;
}

function mkReport(positions = [], overrides = {}) {
  const grouped = new Map();
  for (const position of positions) {
    const symbol = String(position.underlying_symbol || position.underlyingSymbol || "TEST").toUpperCase();
    if (!grouped.has(symbol)) grouped.set(symbol, { symbol, positions: [] });
    grouped.get(symbol).positions.push(position);
  }
  return {
    report_version: 1,
    bundle_id: "test_bundle",
    mode: overrides.mode || "live",
    source: overrides.source || "live",
    fetchState: overrides.fetchState || overrides.fetch_state || "OK",
    fetch_state: overrides.fetch_state || overrides.fetchState || "OK",
    account: {
      account_number: overrides.accountNumber || "TEST_ACCOUNT",
      net_liq_usd: overrides.netLiq ?? 50_000,
    },
    errors: overrides.errors || [],
    partial: overrides.partial || false,
    tickers: Array.from(grouped.values()),
    portfolio: { metrics: { total_bpr_usd: overrides.totalBpr ?? 20_000 } },
    capitalEfficiency: {
      positions: positions.map((position) => ({
        position_key: position.position_key,
        grade: position.capitalEfficiencyGrade || "NEUTRAL",
      })),
    },
    ...overrides.extra,
  };
}

// A lone, small defined-risk position is not a concentration breach merely
// because it represents 100% of the currently deployed option BPR.
{
  const decision = firstDecision(mkPosition({
    underlying_symbol: "TSLA",
    position_key: "TSLA|put_credit_spread|2026-10-16|330P-340P",
    structure: "put_credit_spread",
    strategy_type: "put_credit_spread",
    strategy_label: "Put Credit Spread",
    risk_defined: true,
    dte: 39,
    bpr_usd: 650,
    touch_probability: 0.728,
    short_strike_abs_delta_max: 0.364,
  }), {
    reportOverrides: { totalBpr: 650, netLiq: 29_443.51 },
  });
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.HOLD);
  assert.equal(decision.ruleId, "MANAGEMENT_GREEN_ON_PLAN");
  assert.equal(decision.risk.bprPctOfPortfolio, 1);
  assert.equal(decision.risk.bprPctOfNetLiq, 0.0221);
  assert.equal(decision.risk.riskDefined, true);
}

// Net-liquidity position sizing still produces a hard warning when breached.
{
  const decision = firstDecision(mkPosition({
    bpr_usd: 3_000,
    risk_defined: false,
  }), {
    reportOverrides: { totalBpr: 3_000, netLiq: 50_000 },
  });
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS);
  assert.equal(decision.ruleId, "WARNING_RISK_LIMITS");
  assert.equal(decision.risk.bprPctOfNetLiq, 0.06);
}

function firstDecision(position, options = {}) {
  const report = mkReport([position], options.reportOverrides || {});
  const result = buildDailyActionItems(report, {
    now: options.now || TEST_NOW,
    lifecycleState: options.lifecycleState,
    managementState: options.managementState,
  });
  assert.equal(result.items.length, 1);
  return result.items[0];
}

// Daily Action Items consume existing strategy rows and preserve strategy grouping/labels.
{
  const position = mkPosition({
    position_key: "SOFI|jade_lizard|2026-04-17|14P-17C-19C",
    underlying_symbol: "SOFI",
    structure: "jade_lizard",
    strategy_type: "jade_lizard",
    strategy_label: "Jade Lizard",
    thesis_label: "Neutral to Slightly Bullish",
    management_state: "AMBER_MONITOR",
    management_tier: "YELLOW",
    status_reason: "Short call side warming up, but upside remains capped by long call. Thesis intact.",
    next_action: "Monitor delta and prepare roll only if tested further.",
    longCall: true,
  });
  const result = buildDailyActionItems(mkReport([position]), { now: TEST_NOW });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].symbol, "SOFI");
  assert.equal(result.items[0].strategyType, "jade_lizard");
  assert.equal(result.items[0].strategyLabel, "Jade Lizard");
  assert.equal(result.items[0].verdict, OPTION_MANAGEMENT_VERDICTS.MONITOR_PREPARE);
  assert.equal(result.items[0].ruleId, "MANAGEMENT_AMBER_MONITOR");
  assert.ok(result.items[0].sourceSignals.some((signal) => signal.source === "strategy_row"));
  assert.equal(result.items[0].recommendation, "MONITOR");
  assert.equal(typeof result.items[0].confidenceScore, "number");
  assert.equal(typeof result.items[0].positionHealthScore, "number");
  assert.ok(Array.isArray(result.items[0].quantitativeReasons));
  assert.ok(result.summary.disciplineScore <= 100);
}

// One normalized strategy row, even with multiple legs, produces one Daily Action Item.
{
  const position = mkPosition({
    position_key: "TEST|iron_condor|2026-04-17|95P-100P-130C-135C",
    structure: "iron_condor",
    strategy_type: "iron_condor",
    strategy_label: "Iron Condor",
    strategy_legs: [
      ...mkLegs(),
      { contract_symbol: "TEST 260417P00095000", quantity_direction: "LONG", option_type: "PUT", strike: 95, expiration_date: "2026-04-17", quantity: 1, average_open_price: 1, close_price: 0.8, delta: -0.08, theta: -1, gamma: 0.04 },
      { contract_symbol: "TEST 260417C00135000", quantity_direction: "LONG", option_type: "CALL", strike: 135, expiration_date: "2026-04-17", quantity: 1, average_open_price: 1, close_price: 0.8, delta: 0.08, theta: -1, gamma: 0.04 },
    ],
  });
  const result = buildDailyActionItems(mkReport([position]), { now: TEST_NOW });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].positionKey, position.position_key);
}

// DATA_UNAVAILABLE is evaluated before active trading rules and suppresses reduce/adjust instructions.
{
  const decision = firstDecision(mkPosition({
    management_state: "RED_ADJUST",
    management_tier: "RED",
    delta_exposure: 0,
    theta_exposure: 0,
    gamma_exposure: 0,
    vega_exposure: 0,
  }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE);
  assert.equal(decision.status, "GREY");
  assert.equal(decision.urgency, "INFO");
  assert.equal(decision.ruleId, "DATA_UNAVAILABLE");
  assert.equal(decision.requiresAction, false);
  assert.match(decision.recommendedAction, /Refresh broker data/);
}

// Stale broker quotes produce grey/info verdicts, not active trading recommendations.
{
  const decision = firstDecision(mkPosition({ quote_updated_at: "2026-03-20T14:00:00.000Z" }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE);
  assert.equal(decision.status, "GREY");
  assert.equal(decision.ruleId, "BROKER_DATA_STALE");
  assert.equal(decision.requiresAction, false);
}

// 50% profit comes from the existing close-winner signal when pricing data is valid.
{
  const decision = firstDecision(mkPosition({
    current_close_value_usd: 420,
    close_winner_signal: {
      status: "STRONG_CLOSE",
      reasons: ["Profit target is above 50% of max profit."],
      next_steps: ["Close to harvest profits and free buying power."],
    },
  }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT);
  assert.equal(decision.ruleId, "PROFIT_50_PERCENT");
  assert.equal(decision.urgency, "NOW");
  assert.equal(decision.recommendation, "CLOSE");
  assert.match(decision.recommendedAction, /confirmed profit target/);
}

// Missing current close value suppresses 50% profit capture, even if close-winner data is present.
{
  const decision = firstDecision(mkPosition({
    includeCurrentClose: false,
    includeLegMarks: false,
    close_winner_signal: {
      status: "STRONG_CLOSE",
      reasons: ["Profit target is above 50% of max profit."],
      next_steps: ["Close to harvest profits and free buying power."],
    },
  }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE);
  assert.equal(decision.ruleId, "DATA_UNAVAILABLE");
}

// Confirmed 45-DTE entry triggers the mechanical 21-DTE management rule.
{
  const decision = firstDecision(mkPosition({
    dte: 21,
    current_close_value_usd: 850,
    confirmed_dte_at_entry: 45,
    dte_at_entry_source: ENTRY_DATA_SOURCE.BROKER_FILL_HISTORY,
  }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE);
  assert.equal(decision.ruleId, "MANAGE_21_DTE_45_DTE_ENTRY");
  assert.equal(decision.urgency, "NOW");
  assert.equal(decision.recommendation, "MONITOR");
  assert.match(decision.recommendedAction, /21 DTE rule/);
}

// Unknown entry DTE must not be assumed to be a 45-DTE trade.
{
  const decision = firstDecision(mkPosition({ dte: 21, current_close_value_usd: 850 }));
  assert.notEqual(decision.ruleId, "MANAGE_21_DTE_45_DTE_ENTRY");
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.HOLD);
}

// Inferred entry DTE can produce a 21-DTE monitor recommendation, but it must warn to verify first.
{
  const decision = firstDecision(mkPosition({ dte: 21, entry_dte: 45, current_close_value_usd: 850 }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE);
  assert.equal(decision.urgency, "SOON");
  assert.equal(decision.entryDteSource, ENTRY_DATA_SOURCE.CURRENT_POSITION_INFERRED);
  assert.match(decision.reason, /Entry DTE is inferred, verify before acting/);
}

function newStore() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "opm-lifecycle-"));
  return new PositionLifecycleStore({ rootDir, logger: { log() {}, warn() {}, error() {} } });
}

function recordOpen(store, position = mkPosition({ position_key: "TEST|life|1" }), now = TEST_NOW) {
  const report = mkReport([position]);
  const actionItems = buildDailyActionItems(report, { now });
  return store.record(report, actionItems, { now, source: "api-report" });
}

function recordEmpty(store, now, overrides = {}) {
  const report = mkReport([], overrides);
  const actionItems = buildDailyActionItems(report, { now });
  return store.record(report, actionItems, { now, source: overrides.source || "api-report" });
}

// A single missing successful report cycle does not close a trade.
{
  const store = newStore();
  recordOpen(store);
  recordEmpty(store, new Date("2026-03-21T15:00:00.000Z"));
  const state = store.readState();
  assert.equal(state.open_trades["TEST|life|1"].status, POSITION_LIFECYCLE_STATUS.MISSING_UNCONFIRMED);
  assert.equal(state.open_trades["TEST|life|1"].missingCount, 1);
  assert.equal(store.readClosedTrades().trades.length, 0);
}

// Three successful missing cycles close the trade when configured for three confirmations.
{
  const store = newStore();
  recordOpen(store);
  recordEmpty(store, new Date("2026-03-21T15:00:00.000Z"));
  recordEmpty(store, new Date("2026-03-22T15:00:00.000Z"));
  recordEmpty(store, new Date("2026-03-23T15:00:00.000Z"));
  const state = store.readState();
  const closed = store.readClosedTrades();
  assert.equal(state.open_trades["TEST|life|1"], undefined);
  assert.equal(closed.trades.length, 1);
  assert.equal(closed.trades[0].closeDetectionMethod, "MISSING_FROM_SUCCESSFUL_OPEN_FEED");
}

// Broker outage does not increment missing cycle counters.
{
  const store = newStore();
  recordOpen(store);
  recordEmpty(store, new Date("2026-03-21T15:00:00.000Z"), { fetchState: "FAILED", fetch_state: "FAILED", errors: ["auth token expired"] });
  const trade = store.readState().open_trades["TEST|life|1"];
  assert.equal(trade.status, POSITION_LIFECYCLE_STATUS.OPEN);
  assert.equal(trade.missingCount, 0);
  assert.equal(store.readClosedTrades().trades.length, 0);
}

// Demo/idle reports do not mutate lifecycle state.
{
  const store = newStore();
  const demoPosition = mkPosition({ position_key: "TEST|demo|1" });
  const demoReport = mkReport([demoPosition], { mode: "demo", source: "demo" });
  const demoItems = buildDailyActionItems(demoReport, { now: TEST_NOW });
  const demoResult = store.record(demoReport, demoItems, { now: TEST_NOW, source: "demo" });
  assert.equal(demoResult.skipped, true);
  assert.equal(Object.keys(store.readState().open_trades).length, 0);

  recordOpen(store);
  const idleResult = recordEmpty(store, new Date("2026-03-21T15:00:00.000Z"), { source: "idle" });
  assert.equal(idleResult.skipped, true);
  assert.equal(store.readState().open_trades["TEST|life|1"].missingCount, 0);
}

// Manual close creates a permanent closed-trade record and removes the open lifecycle row.
{
  const store = newStore();
  recordOpen(store);
  const result = store.appendUserAction({
    positionKey: "TEST|life|1",
    actionType: "CLOSED",
    actionNote: "Closed at 52% profit",
    executedAt: "2026-03-20T18:00:00.000Z",
    manualPnl: 245.5,
  });
  assert.equal(result.ok, true);
  assert.equal(result.closed, true);
  assert.equal(store.readState().open_trades["TEST|life|1"], undefined);
  const closed = store.readClosedTrades().trades;
  assert.equal(closed.length, 1);
  assert.equal(closed[0].closeDetectionMethod, "USER_MANUAL_CONFIRMATION");
  assert.equal(closed[0].realizedPnl, 245.5);
}

// Manual overrides require an explicit reason for auditability.
{
  const store = newStore();
  recordOpen(store);
  const result = store.appendUserAction({
    positionKey: "TEST|life|1",
    actionType: "MANUAL_OVERRIDE",
    actionNote: "",
    executedAt: "2026-03-20T18:00:00.000Z",
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /requires a reason/);
}

// Snooze/ignore controls persist across store restarts.
{
  const store = newStore();
  recordOpen(store);
  const rootDir = store.rootDir;
  store.appendUserAction({
    positionKey: "TEST|life|1",
    actionType: "SNOOZED",
    actionNote: "Review tomorrow",
    executedAt: "2026-03-20T18:00:00.000Z",
    snoozedUntil: "2026-03-21T18:00:00.000Z",
  });
  const restartedAfterSnooze = new PositionLifecycleStore({ rootDir, logger: { log() {}, warn() {}, error() {} } });
  assert.equal(restartedAfterSnooze.readManagementState().position_controls["TEST|life|1"].snoozed_until, "2026-03-21T18:00:00.000Z");

  restartedAfterSnooze.appendUserAction({
    positionKey: "TEST|life|1",
    actionType: "IGNORED",
    actionNote: "Acknowledged for this cycle",
    executedAt: "2026-03-20T19:00:00.000Z",
  });
  const restartedAfterIgnore = new PositionLifecycleStore({ rootDir, logger: { log() {}, warn() {}, error() {} } });
  assert.equal(restartedAfterIgnore.readManagementState().position_controls["TEST|life|1"].ignored_at, "2026-03-20T19:00:00.000Z");
}

console.log("options position management tests: all passed");

// Shared policy exposes the same final state as the daily verdict.
{
  const decision = firstDecision(mkPosition({ bpr_usd: 3000 }), { reportOverrides: { netLiq: 50000 } });
  assert.equal(decision.managementState, 'RED_ADJUST');
  assert.equal(decision.policyVersion, '3.0.0');
}
// A suggestion must not claim the profit target is already reached.
{
  const decision = firstDecision(mkPosition({ close_winner_signal: { status: 'SUGGEST_CLOSE' } }));
  assert.match(decision.recommendedAction, /Consider closing/);
  assert.doesNotMatch(decision.recommendedAction, /You captured 50%/);
}
// Broker entry evidence supersedes a first-seen estimate.
{
  const decision = firstDecision(mkPosition({ confirmed_entry_date:'2026-03-03', confirmed_dte_at_entry:45, dte_at_entry_source:'BROKER_FILL_HISTORY', dte:18 }));
  assert.equal(decision.ruleId,'MANAGE_21_DTE_45_DTE_ENTRY');
  assert.equal(decision.confirmedDteAtEntry,45);
}

// A reported close remains open until broker confirmation; history survives restart.
{
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pending-close-'));
  const store = new PositionLifecycleStore({rootDir});
  store.writeState({open_trades:{pending:{positionKey:'pending',status:'OPEN'}}});
  assert.equal(store.appendUserAction({positionKey:'pending',actionType:'CLOSE_REPORTED',now:TEST_NOW}).ok,true);
  const restarted = new PositionLifecycleStore({rootDir});
  assert.ok(restarted.readState().open_trades.pending);
  assert.equal(restarted.readClosedTrades().trades.length,0);
  assert.ok(restarted.readManagementState().position_controls.pending.pending_confirmation_at);
  fs.rmSync(rootDir,{recursive:true});
}
