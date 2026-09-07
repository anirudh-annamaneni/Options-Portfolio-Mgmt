import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildPortfolioReport, resetEngineStateForTests } from "../src/lib/ruleEngine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const fixturePath = path.resolve(__dirname, "./fixtures/golden_report.json");

function resetState() {
  resetEngineStateForTests();
}

function sanitize(report) {
  const clone = JSON.parse(JSON.stringify(report));
  const scrubRuleRow = (row) => {
    if (!row || typeof row !== "object") return;
    delete row.position_id;
    delete row.proximity_score;
    delete row.impact_score;
    delete row.affected_positions;
  };
  delete clone.timestamp;
  delete clone.decision_hash;
  delete clone.capitalEfficiency;
  delete clone.returnTarget;
  delete clone.strategyEntryRules;
  if (clone?.data_quality && Array.isArray(clone.data_quality.skipped_rules)) {
    clone.data_quality.skipped_rules.forEach((row) => {
      if (!row || typeof row !== "object") return;
      delete row.position_id;
    });
  }
  if (clone?.portfolio) {
    delete clone.portfolio.close_winner;
    delete clone.portfolio.return_target;
    delete clone.portfolio.strategy_entry_rules;
    if (clone.portfolio.metrics) {
      delete clone.portfolio.metrics.close_winner_actionable_count;
      delete clone.portfolio.metrics.close_winner_strong_count;
      delete clone.portfolio.metrics.close_winner_info_count;
      delete clone.portfolio.metrics.capital_efficiency_in_scope_count;
      delete clone.portfolio.metrics.capital_efficiency_theta_robp_pct;
      delete clone.portfolio.metrics.capital_efficiency_efficient_capital_pct;
      delete clone.portfolio.metrics.capital_efficiency_dead_capital_bpr;
      delete clone.portfolio.metrics.capital_efficiency_high_risk_low_reward_bpr;
      delete clone.portfolio.metrics.open_positions_prs;
      delete clone.portfolio.metrics.open_positions_risk_score;
      delete clone.portfolio.metrics.open_positions_top_drivers;
    }
    if (Array.isArray(clone.portfolio.action_queue)) clone.portfolio.action_queue.forEach(scrubRuleRow);
    if (Array.isArray(clone.portfolio.alerts)) clone.portfolio.alerts.forEach(scrubRuleRow);
    if (Array.isArray(clone.portfolio.maintenance_queue)) clone.portfolio.maintenance_queue.forEach(scrubRuleRow);
    if (Array.isArray(clone.portfolio.watch_items)) clone.portfolio.watch_items.forEach(scrubRuleRow);
    if (clone.portfolio.priority_queue && typeof clone.portfolio.priority_queue === "object") {
      for (const lane of ["act_now", "prepare", "maintain"]) {
        if (Array.isArray(clone.portfolio.priority_queue[lane])) {
          clone.portfolio.priority_queue[lane].forEach(scrubRuleRow);
        }
      }
    }
  }
  if (Array.isArray(clone?.tickers)) {
    clone.tickers.forEach((ticker) => {
      if (!Array.isArray(ticker?.positions)) return;
      ticker.positions.forEach((position) => {
        delete position.position_id;
        delete position.dte;
        delete position.items;
        delete position.close_winner_signal;
        delete position.capital_efficiency;
        delete position.strategy_label;
        delete position.thesis_label;
        delete position.current_close_value_usd;
        delete position.current_pnl_usd;
        delete position.realized_pnl_usd;
        delete position.risk_defined;
        delete position.management_state;
        delete position.management_tier;
        delete position.action_urgency;
        delete position.status_reason;
        delete position.next_action;
        delete position.green_recovery;
        delete position.why_not_red;
        delete position.premium_expansion_pct;
        delete position.strategy_legs;
      });
    });
  }
  return clone;
}

function mkPos({
  symbol = "SPY",
  qty = -1,
  avg = 2,
  mark = 1.4,
  dteDate = "2026-04-10",
  delta = 0.18,
  theta = 8,
  gamma = 0.01,
  entryDte = 45,
} = {}) {
  return {
    symbol,
    "instrument-type": "Option",
    quantity: qty,
    "quantity-direction": qty < 0 ? "Short" : "Long",
    multiplier: 100,
    "average-open-price": avg,
    "mark-price": mark,
    "expiration-date": dteDate,
    delta,
    theta,
    gamma,
    entry_dte: entryDte,
  };
}

function runFixture({ positions, balances, cycleKey = "bundle_test" }) {
  return buildPortfolioReport(
    { balances, positions },
    {
      disableCooldown: true,
      min_stable_cycles: 1,
      cycle_key: cycleKey,
      now: "2026-02-16T12:00:00.000Z",
      data_quality: {
        stale_quotes: false,
        missing_ivr: false,
        orders_partial: false,
        positions_incomplete: false,
        missing_sections: [],
      },
    }
  );
}

// Golden snapshot: fixed bundle -> expected JSON
{
  resetState();
  const report = runFixture({
    balances: { equity: 50000, "buying-power": 32500 },
    positions: [
      mkPos({ symbol: "AAPL", delta: 0.18, theta: 10, gamma: 0.02, dteDate: "2026-04-10", mark: 1.0, avg: 2.0 }),
      mkPos({ symbol: "TSLA", delta: 0.32, theta: 12, gamma: 0.03, dteDate: "2026-03-18", mark: 2.2, avg: 2.5 }),
    ],
  });

  const actual = sanitize(report);
  if (!fs.existsSync(fixturePath)) {
    fs.mkdirSync(path.dirname(fixturePath), { recursive: true });
    fs.writeFileSync(fixturePath, `${JSON.stringify(actual, null, 2)}\n`);
  }
  const expected = JSON.parse(fs.readFileSync(fixturePath, "utf-8"));
  assert.deepEqual(actual, expected, "Golden snapshot mismatch");
}

// Determinism: same bundle in same cycle -> byte-identical (except timestamp)
{
  resetState();
  const params = {
    balances: { equity: 50000, "buying-power": 33000 },
    positions: [mkPos({ symbol: "QQQ", delta: 0.2, theta: 9, gamma: 0.015 })],
  };
  const a = sanitize(runFixture({ ...params, cycleKey: "bundle_same" }));
  const b = sanitize(runFixture({ ...params, cycleKey: "bundle_same" }));
  assert.deepEqual(a, b);
}

// Property: maintenance alerts never make portfolio RED
{
  resetState();
  const report = runFixture({
    balances: { equity: 50000, "buying-power": 35000 },
    positions: [mkPos({ symbol: "AAPL", avg: 2, mark: 1.0, delta: 0.15, theta: 8, gamma: 0.01 })],
  });
  assert.notEqual(report.portfolio.status, "RED");
}

// Property: missing greeks never causes CRITICAL
{
  resetState();
  const report = runFixture({
    balances: { equity: 50000, "buying-power": 35000 },
    positions: [
      {
        ...mkPos({ symbol: "MSFT", dteDate: "2026-04-10" }),
        delta: null,
        theta: null,
        gamma: null,
      },
    ],
  });
  const severities = (report.portfolio.alerts || []).map((x) => x.severity_tier);
  assert.ok(!severities.includes("CRITICAL"));
}

// Property: if any ticker is RED then portfolio is not GREEN
{
  resetState();
  const report = runFixture({
    balances: { equity: 50000, "buying-power": 35000 },
    positions: [mkPos({ symbol: "TSLA", dteDate: "2026-03-07", delta: 0.35, theta: 10, gamma: 0.02 })],
  });
  const hasRedTicker = (report.tickers || []).some((t) => t.status === "RED");
  if (hasRedTicker) assert.notEqual(report.portfolio.status, "GREEN");
}

console.log("stability tests: all passed");
