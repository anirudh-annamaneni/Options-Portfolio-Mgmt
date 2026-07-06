import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildDailyActionItems,
  OPTION_MANAGEMENT_VERDICTS,
  PositionLifecycleStore,
} from "../src/lib/optionsPositionManagement.js";

function mkReport(position) {
  return {
    report_version: 1,
    bundle_id: "test_bundle",
    tickers: [
      {
        symbol: position.underlying_symbol || position.underlyingSymbol || "TEST",
        positions: [position],
      },
    ],
    portfolio: {
      metrics: {
        total_bpr_usd: 10000,
      },
    },
  };
}

function mkPosition(overrides = {}) {
  return {
    position_key: overrides.position_key || "TEST|short_strangle|2026-04-17|100P-130C",
    underlying_symbol: overrides.underlying_symbol || "TEST",
    structure: overrides.structure || "short_strangle",
    strategy_label: overrides.strategy_label || "Short Strangle",
    entry_date: "2026-03-03T15:00:00.000Z",
    expiration_date: "2026-04-17T20:00:00.000Z",
    entry_dte: overrides.entry_dte ?? 45,
    dte: overrides.dte ?? 30,
    premium_collected_usd: overrides.premium_collected_usd ?? 1000,
    current_close_value_usd: overrides.current_close_value_usd ?? 800,
    current_pnl_usd: overrides.current_pnl_usd,
    delta_exposure: overrides.delta_exposure ?? 8,
    theta_exposure: overrides.theta_exposure ?? 18,
    gamma_exposure: overrides.gamma_exposure ?? -0.4,
    vega_exposure: overrides.vega_exposure ?? -12,
    touch_probability: overrides.touch_probability ?? 0.28,
    short_strike_abs_delta_max: overrides.short_strike_abs_delta_max ?? 0.18,
    bpr_usd: overrides.bpr_usd ?? 1200,
    strategy_legs: overrides.strategy_legs || [
      {
        contract_symbol: "TEST 260417P00100000",
        quantity_direction: "SHORT",
        option_type: "PUT",
        strike: 100,
        expiration_date: "2026-04-17",
        quantity: 1,
        average_open_price: 5,
        close_price: 4,
        delta: -0.18,
        theta: 9,
        gamma: -0.2,
      },
      {
        contract_symbol: "TEST 260417C00130000",
        quantity_direction: "SHORT",
        option_type: "CALL",
        strike: 130,
        expiration_date: "2026-04-17",
        quantity: 1,
        average_open_price: 5,
        close_price: 4,
        delta: 0.18,
        theta: 9,
        gamma: -0.2,
      },
    ],
    ...overrides,
  };
}

function firstDecision(position) {
  const result = buildDailyActionItems(mkReport(position), { now: new Date("2026-03-20T15:00:00.000Z") });
  assert.equal(result.items.length, 1);
  return result.items[0];
}

// 50% profit capture should produce a close verdict.
{
  const decision = firstDecision(mkPosition({ current_close_value_usd: 450 }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT);
  assert.equal(decision.ruleId, "PROFIT_50_PERCENT");
  assert.ok(decision.requiresAction);
}

// 45 DTE-style entries should be managed mechanically around 21 DTE.
{
  const decision = firstDecision(mkPosition({ dte: 21, entry_dte: 45, current_close_value_usd: 850 }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE);
  assert.equal(decision.ruleId, "MANAGE_21_DTE_45_DTE_ENTRY");
}

// Tested side for strangles should recommend adjustment, not emotional closing.
{
  const decision = firstDecision(mkPosition({ dte: 34, touch_probability: 0.52, current_close_value_usd: 900 }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE);
  assert.equal(decision.ruleId, "TESTED_SIDE_STRANGLE_STRADDLE");
}

// Large directional delta should recommend risk reduction.
{
  const decision = firstDecision(mkPosition({ dte: 34, delta_exposure: 45, current_close_value_usd: 900 }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK);
  assert.equal(decision.ruleId, "HIGH_POSITION_DELTA");
}

// Loss beyond original credit should override hold behavior.
{
  const decision = firstDecision(mkPosition({ dte: 34, current_close_value_usd: 2200 }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK);
  assert.equal(decision.ruleId, "LOSS_THRESHOLD_CREDIT_RECEIVED");
}

// Expired positions should be reconciled into close/expiry handling.
{
  const decision = firstDecision(mkPosition({ dte: 0, current_close_value_usd: 100 }));
  assert.equal(decision.verdict, OPTION_MANAGEMENT_VERDICTS.EXPIRED_OR_CLOSED);
  assert.equal(decision.ruleId, "EXPIRED_OR_CLOSED");
}

// Lifecycle store should retain open trades, daily snapshots, and permanent closed history.
{
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "opm-lifecycle-"));
  const store = new PositionLifecycleStore({ rootDir, logger: { log() {}, warn() {}, error() {} } });
  const position = mkPosition({ position_key: "TEST|life|1", current_close_value_usd: 900 });
  const report = mkReport(position);
  const actionItems = buildDailyActionItems(report, { now: new Date("2026-03-20T15:00:00.000Z") });
  const first = store.record(report, actionItems, { now: new Date("2026-03-20T15:00:00.000Z"), source: "test" });
  assert.equal(first.openTrades, 1);
  assert.equal(store.readState().open_trades["TEST|life|1"].underlyingSymbol, "TEST");
  const emptyItems = buildDailyActionItems({ tickers: [], portfolio: { metrics: { total_bpr_usd: 0 } } }, { now: new Date("2026-03-21T15:00:00.000Z") });
  const second = store.record({ tickers: [] }, emptyItems, { now: new Date("2026-03-21T15:00:00.000Z"), source: "test" });
  assert.equal(second.openTrades, 0);
  assert.equal(store.readClosedTrades().trades.length, 1);
}

console.log("options position management tests: all passed");
