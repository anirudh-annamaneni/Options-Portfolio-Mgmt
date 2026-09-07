import assert from 'node:assert/strict';

import { buildPortfolioReport, resetEngineStateForTests } from '../src/lib/ruleEngine.js';

resetEngineStateForTests();

function mkPos({
  symbol = 'XOM',
  qty = -1,
  avg = 2,
  mark = 1,
  dteDate = '2026-04-01',
  delta = 0.18,
  theta = 10,
  gamma = 0.01,
  daysToEarnings = 20,
  entryDte = 45,
  underlyingMoveVsExpected,
  oppositeSideDeltaAbs,
  isItm = false,
  entryIvr,
  ivReversionPending,
  profitAtRiskScore,
  strategy,
  bprUsd,
  touchProbability,
  thetaExposure,
  gammaExposure,
  deltaExposure,
  hasEarningsBeforeExpiry,
  isEarningsIntentional,
  quantityDirection,
} = {}) {
  const row = {
    symbol,
    'instrument-type': 'Option',
    quantity: qty,
    'quantity-direction': quantityDirection || (qty < 0 ? 'Short' : 'Long'),
    multiplier: 100,
    'average-open-price': avg,
    'mark-price': mark,
    'expiration-date': dteDate,
    delta,
    theta,
    gamma,
    days_to_earnings: daysToEarnings,
    entry_dte: entryDte,
  };
  if (underlyingMoveVsExpected !== undefined) row.underlying_move_vs_expected = underlyingMoveVsExpected;
  if (oppositeSideDeltaAbs !== undefined) row.opposite_side_delta_abs = oppositeSideDeltaAbs;
  if (isItm !== undefined) row.is_itm = isItm;
  if (entryIvr !== undefined) row.entry_ivr = entryIvr;
  if (ivReversionPending !== undefined) row.iv_reversion_pending = ivReversionPending;
  if (profitAtRiskScore !== undefined) row.profit_at_risk_score = profitAtRiskScore;
  if (strategy !== undefined) row.strategy = strategy;
  if (bprUsd !== undefined) row.bpr_usd = bprUsd;
  if (touchProbability !== undefined) row.touch_probability = touchProbability;
  if (thetaExposure !== undefined) row.theta_exposure = thetaExposure;
  if (gammaExposure !== undefined) row.gamma_exposure = gammaExposure;
  if (deltaExposure !== undefined) row.delta_exposure = deltaExposure;
  if (hasEarningsBeforeExpiry !== undefined) row.has_earnings_before_expiry = hasEarningsBeforeExpiry;
  if (isEarningsIntentional !== undefined) row.is_earnings_intentional = isEarningsIntentional;
  return row;
}

function run({ balances, positions }) {
  return buildPortfolioReport({ balances, positions }, { disableCooldown: true, min_stable_cycles: 1, now: "2026-02-16T12:00:00.000Z" });
}

function firstCloseWinnerSignal(report) {
  const ticker = report?.tickers?.[0];
  const position = ticker?.positions?.[0];
  return position?.close_winner_signal || null;
}

function capitalEfficiencyForSymbol(report, symbol) {
  return (report?.capitalEfficiency?.positions || []).find(
    (row) => String(row?.symbol || "").toUpperCase() === String(symbol || "").toUpperCase()
  ) || null;
}

const baseBalances = { equity: 50000, 'buying-power': 35000 };

// 1) All green but one winner at 50%
{
  const report = run({
    balances: baseBalances,
    positions: [mkPos({ avg: 2, mark: 1 })],
  });
  assert.equal(report.portfolio.status, 'GREEN');
  assert.ok(report.portfolio.maintenance_queue.length > 0);
  assert.equal(report.portfolio.alerts.length, 0);
}

// 2) Touch 70% at 45 DTE + sizable position delta exposure => ticker ORANGE, portfolio YELLOW
{
  const report = run({
    balances: baseBalances,
    positions: [mkPos({ delta: 0.35, dteDate: '2026-04-15', mark: 2.2, avg: 2.5 })],
  });
  assert.equal(report.portfolio.status, 'YELLOW');
  assert.equal(report.tickers[0].status, 'ORANGE');
  assert.ok(report.portfolio.alerts.some((a) => a.severity_tier === 'MEDIUM'));
}

// 3) Touch 70% near 21 DTE => CRITICAL/ACT_NOW => portfolio RED
{
  const report = run({
    balances: baseBalances,
    positions: [mkPos({ delta: 0.35, dteDate: '2026-03-09', mark: 2.6, avg: 2.5 })],
  });
  assert.equal(report.portfolio.status, 'RED');
  assert.ok(report.portfolio.alerts.some((a) => a.severity_tier === 'CRITICAL'));
}

// 4) BPR 62% is a hard capital breach => portfolio RED
{
  const report = run({
    balances: { equity: 50000, 'buying-power': 19000 },
    positions: [mkPos({ mark: 4, avg: 2, bprUsd: 31000 })],
  });
  assert.equal(report.portfolio.status, 'RED');
  assert.ok(report.portfolio.alerts.some((a) => a.rule_id === 'R_BPR_ACT_NOW'));
}

// 4a) Options BPR excludes equity inventory and ignores broker account-wide usage.
{
  const report = run({
    balances: {
      'net-liquidating-value': 29443.51,
      'used-derivative-buying-power': 20077.585,
      'equity-buying-power': 3604.18,
    },
    positions: [
      mkPos({ symbol: 'TSLA', strategy: 'put_credit_spread', bprUsd: 650 }),
      {
        symbol: 'MU',
        'underlying-symbol': 'MU',
        'instrument-type': 'Equity',
        quantity: 100,
        'quantity-direction': 'Long',
        multiplier: 1,
        'average-open-price': 150,
        'mark-price': 155,
      },
    ],
  });
  assert.equal(report.account.bpr_used_usd, 650);
  assert.equal(report.account.options_strategy_bpr_usd, 650);
  assert.equal(report.account.bpr_used_pct_netliq, 0.022);
  assert.equal(report.account.broker_used_derivative_bp_usd, 20077.58);
  assert.equal(report.tickers.some((ticker) => ticker.symbol === 'MU'), false);
  assert.equal(report.portfolio.alerts.some((item) => item.rule_id === 'R_TECH_CONCENTRATION_ACT_NOW'), false);
  const tslaEfficiency = capitalEfficiencyForSymbol(report, 'TSLA');
  assert.equal(tslaEfficiency.riskBreakdown.concentration, 0.0221);
  assert.equal(tslaEfficiency.riskBreakdown.concentrationUtilization, 0.4415);
}

// 4b) Relative sector concentration still escalates when total deployment is material.
{
  const report = run({
    balances: { 'net-liquidating-value': 50000 },
    positions: [mkPos({ symbol: 'TSLA', delta: 0.1, bprUsd: 10000 })],
  });
  assert.ok(report.portfolio.alerts.some((item) => item.rule_id === 'R_TECH_CONCENTRATION_ACT_NOW'));
}

// 5) Short delta above hard threshold creates critical risk => RED
{
  const report = run({
    balances: baseBalances,
    positions: [mkPos({ delta: 0.46, dteDate: '2026-05-01' })],
  });
  assert.equal(report.portfolio.status, 'RED');
}

// 5a) Moderately elevated short delta with more than 21 DTE is PREPARE, not ACT_NOW.
{
  const report = run({
    balances: baseBalances,
    positions: [mkPos({ delta: 0.364, dteDate: '2026-04-01' })],
  });
  const shortDeltaItem = report.tickers[0].positions[0].items.find((item) => item.rule_id === 'R_SHORT_DELTA_ACT_NOW');
  assert.equal(shortDeltaItem?.tier, 'PREPARE');
  assert.equal(shortDeltaItem?.severity_tier, 'MEDIUM');
  assert.notEqual(report.portfolio.status, 'RED');
}

// 6) Theta 110 => HIGH => portfolio YELLOW
{
  const report = run({
    balances: baseBalances,
    positions: [mkPos({ theta: 110, dteDate: '2026-05-01', delta: 0.1 })],
  });
  assert.equal(report.portfolio.status, 'YELLOW');
}

// 7) Only INFO warnings => GREEN
{
  const report = run({
    balances: baseBalances,
    positions: [mkPos({ entryDte: 65, dteDate: '2026-05-01', delta: 0.1, theta: 12 })],
  });
  assert.equal(report.portfolio.status, 'GREEN');
  assert.equal(report.portfolio.alerts.length, 0);
}

// 8) Normal volatility filter suppresses panic escalation
{
  const report = run({
    balances: baseBalances,
    positions: [mkPos({ delta: 0.34, dteDate: '2026-04-15', underlyingMoveVsExpected: 0.9 })],
  });
  assert.ok(!report.portfolio.alerts.some((a) => a.rule_id === 'R_SHORT_DELTA_ACT_NOW'));
}

// 9) Short-side concentration > 4 for short-premium multi-side structures triggers PREPARE
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({ symbol: 'XOM   260415P00090000', qty: -5, dteDate: '2026-04-15', strategy: 'short_strangle' }),
      mkPos({ symbol: 'XOM   260415C00130000', qty: -5, dteDate: '2026-04-15', strategy: 'short_strangle' }),
    ],
  });
  assert.equal(report.portfolio.status, 'YELLOW');
  assert.ok(report.portfolio.alerts.some((a) => a.rule_id === 'CR_CONTRACT_COUNT_PREPARE'));
  assert.ok(!report.portfolio.alerts.some((a) => a.rule_id === 'CR_CONTRACT_COUNT_ACT_NOW'));
}

// 10) Expiration clustering is intentionally ignored
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({ symbol: 'XOM', dteDate: '2026-04-15' }),
      mkPos({ symbol: 'CVX', dteDate: '2026-04-15' }),
      mkPos({ symbol: 'BA', dteDate: '2026-04-15' }),
      mkPos({ symbol: 'IBM', dteDate: '2026-04-15' }),
      mkPos({ symbol: 'KO', dteDate: '2026-05-20' }),
    ],
  });
  assert.ok(!report.portfolio.alerts.some((a) => a.rule_id === 'CR_EXPIRATION_CLUSTER_ACT_NOW'));
  assert.ok(!report.portfolio.alerts.some((a) => a.rule_id === 'CR_EXPIRATION_CLUSTER_PREPARE'));
}

// 11) 21 DTE violation is CRITICAL => RED
{
  const report = run({
    balances: baseBalances,
    positions: [mkPos({ delta: 0.25, dteDate: '2026-03-08', mark: 2.4, avg: 2.5 })],
  });
  assert.equal(report.portfolio.status, 'RED');
  assert.ok(report.portfolio.alerts.some((a) => a.rule_id === 'R_POSITION_21DTE_ACT_NOW'));
  assert.ok(report.portfolio.alerts.some((a) => a.severity_tier === 'CRITICAL'));
}

// 12) 50% winner must stay LOW/INFO (Maintenance)
{
  const report = run({
    balances: baseBalances,
    positions: [mkPos({ avg: 2, mark: 1 })],
  });
  const winner = report.portfolio.maintenance_queue.find((i) => i.rule_id === 'M_CLOSE_WINNER_50PCT');
  assert.ok(winner);
  assert.ok(['LOW', 'INFO'].includes(winner.severity_tier));
}

// 13) No positions + no restrictions should stay GREEN with empty queues
{
  const report = run({
    balances: { 'net-liquidating-value': 0, 'equity-buying-power': 0 },
    positions: [],
  });
  assert.equal(report.portfolio.status, 'GREEN');
  assert.equal(report.portfolio.health_score, 100);
  assert.equal(report.portfolio.alerts.length, 0);
  assert.equal(report.portfolio.action_queue.length, 0);
  assert.equal(report.tickers.length, 0);
}

// 14) Winner + low theta yield => SUGGEST_CLOSE
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({
        symbol: "AVGO  260320P00285000",
        avg: 2,
        mark: 0.9,
        thetaExposure: 2.5,
        gammaExposure: 0.001,
        bprUsd: 12000,
        strategy: "short_put",
        touchProbability: 0.2,
      }),
    ],
  });
  const signal = firstCloseWinnerSignal(report);
  assert.ok(signal);
  assert.equal(signal.status, "SUGGEST_CLOSE");
}

// 15) Winner + gamma acceleration inside DTE window => SUGGEST_CLOSE
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({
        symbol: "CRM   260301P00170000",
        avg: 2,
        mark: 0.95,
        gammaExposure: 0.25,
        thetaExposure: 20,
        bprUsd: 3500,
        strategy: "short_put",
        touchProbability: 0.25,
        dteDate: "2026-03-31",
      }),
    ],
  });
  const signal = firstCloseWinnerSignal(report);
  assert.ok(signal);
  assert.equal(signal.status, "SUGGEST_CLOSE");
}

// 16) Winner but stressed touch >= 40% => no close winner prompt
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({
        symbol: "COIN  260320P00120000",
        avg: 2,
        mark: 0.8,
        thetaExposure: 5,
        bprUsd: 3000,
        strategy: "short_put",
        touchProbability: 0.45,
      }),
    ],
  });
  const signal = firstCloseWinnerSignal(report);
  assert.ok(signal);
  assert.equal(signal.status, "NONE");
}

// 17) Big winner >= 80% => STRONG_CLOSE
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({
        symbol: "AAPL  260417P00245000",
        avg: 2,
        mark: 0.4,
        thetaExposure: 6,
        bprUsd: 4500,
        strategy: "short_put",
        touchProbability: 0.2,
      }),
    ],
  });
  const signal = firstCloseWinnerSignal(report);
  assert.ok(signal);
  assert.equal(signal.status, "STRONG_CLOSE");
}

// 18) Capital efficiency: high theta/BPR with concentrated single-name risk stays NEUTRAL+
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({
        symbol: "AAPL  260318P00240000",
        strategy: "short_put",
        dteDate: "2026-03-18",
        delta: 0.02,
        touchProbability: 0.2,
        thetaExposure: 20,
        gammaExposure: 0.02,
        bprUsd: 2000,
      }),
    ],
  });
  const row = capitalEfficiencyForSymbol(report, "AAPL");
  assert.ok(row);
  assert.ok(["NEUTRAL", "EFFICIENT"].includes(row.grade));
  assert.ok(Number(row.efficiencyScore || 0) >= 50);
}

// 19) Capital efficiency: low carry long-DTE position becomes REVIEW (not dead capital)
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({
        symbol: "MSFT  260402P00280000",
        strategy: "short_put",
        dteDate: "2026-04-02",
        delta: 0.02,
        touchProbability: 0.2,
        thetaExposure: 1,
        gammaExposure: 0.02,
        bprUsd: 3000,
      }),
    ],
  });
  const row = capitalEfficiencyForSymbol(report, "MSFT");
  assert.ok(row);
  assert.equal(row.grade, "REVIEW");
}

// 20) Capital efficiency: low relative carry + high risk => HIGH_RISK_LOW_REWARD
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({
        symbol: "NVDA  260223P00180000",
        strategy: "short_put",
        dteDate: "2026-02-23",
        touchProbability: 0.6,
        thetaExposure: 1,
        gammaExposure: 0.5,
        bprUsd: 10000,
      }),
      mkPos({
        symbol: "SPY   260320P00490000",
        strategy: "short_put",
        dteDate: "2026-03-20",
        delta: 0.02,
        touchProbability: 0.2,
        thetaExposure: 22,
        gammaExposure: 0.02,
        bprUsd: 3000,
      }),
    ],
  });
  const row = capitalEfficiencyForSymbol(report, "NVDA");
  assert.ok(row);
  assert.equal(row.grade, "HIGH_RISK_LOW_REWARD");
}

// 21) Stressed touch must never be DEAD_CAPITAL
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({
        symbol: "META  260320P00300000",
        strategy: "short_put",
        dteDate: "2026-03-20",
        touchProbability: 0.45,
        thetaExposure: 0.8,
        gammaExposure: 0.02,
        bprUsd: 2500,
      }),
    ],
  });
  const row = capitalEfficiencyForSymbol(report, "META");
  assert.ok(row);
  assert.notEqual(row.grade, "DEAD_CAPITAL");
}

// 22) Portfolio summary equals per-position sums
{
  const report = run({
    balances: baseBalances,
    positions: [
      mkPos({
        symbol: "AMD   260320P00160000",
        strategy: "short_put",
        dteDate: "2026-03-20",
        touchProbability: 0.2,
        thetaExposure: 2,
        gammaExposure: 0.03,
        bprUsd: 2000,
      }),
      mkPos({
        symbol: "AVGO  260327P00290000",
        strategy: "short_put",
        dteDate: "2026-03-27",
        touchProbability: 0.25,
        thetaExposure: 1,
        gammaExposure: 0.02,
        bprUsd: 1000,
      }),
    ],
  });
  const summary = report?.capitalEfficiency?.portfolioSummary;
  const rows = report?.capitalEfficiency?.positions || [];
  assert.ok(summary);
  assert.equal(Number(summary.totalThetaPerDay.toFixed(2)), Number(rows.reduce((s, r) => s + Number(r.thetaPerDay || 0), 0).toFixed(2)));
  assert.equal(Number(summary.totalBpr.toFixed(2)), Number(rows.reduce((s, r) => s + Number(r.bpr || 0), 0).toFixed(2)));
  const efficientBpr = rows
    .filter((r) => r.grade === "EFFICIENT")
    .reduce((s, r) => s + Number(r.bpr || 0), 0);
  assert.equal(Number(summary.efficientCapitalBpr.toFixed(2)), Number(efficientBpr.toFixed(2)));
}

// 23) Monthly return target and entry policy are emitted for future planning workflows.
{
  const report = run({
    balances: { equity: 130000, 'buying-power': 100000 },
    positions: [],
  });
  assert.ok(report.returnTarget);
  assert.equal(report.returnTarget.requiredProfitUsd, 6500);
  assert.equal(report.returnTarget.targetMonthlyPct, 0.05);
  assert.equal(report.strategyEntryRules.preferredDteRange.target, 45);
  assert.equal(report.strategyEntryRules.shortDeltaRange.target, 0.16);
  assert.match(report.strategyEntryRules.hardRule, /Never suggest/);
}

// 24) Being behind target with elevated BPR must never recommend adding risk to catch up.
{
  const report = run({
    balances: { equity: 130000, 'buying-power': 15000 },
    positions: [mkPos({ symbol: 'SPY', bprUsd: 115000 })],
  });
  assert.equal(report.returnTarget.status, "OVER_RISKED_WHILE_CHASING_TARGET");
  assert.doesNotMatch(report.returnTarget.recommendation, /add risk|increase risk/i);
  assert.match(report.returnTarget.hardRule, /Never recommend increasing risk/);
}

console.log('ruleEngine fixtures: all passed');
