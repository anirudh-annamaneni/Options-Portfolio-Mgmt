import { RISK_POLICY } from './riskPolicy.js';

const finite = value => value === null || value === undefined || value === '' || typeof value === 'boolean' ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const usd = value => '$' + Math.round(value).toLocaleString('en-US');
const pct = value => (value * 100).toFixed(1) + '%';

// Consumes normalized strategy exposures; never rescale Greeks or reclassify legs here.
export function buildPortfolioRiskRadar(report, { now = new Date(), quoteMaxAgeMs = 30_000, greekMaxAgeMs = 300_000, shockPct = (report.riskPolicy || RISK_POLICY).radarPriceShockPct ?? 0.01, shockBudgetPct = (report.riskPolicy || RISK_POLICY).radarShockBudgetPct ?? 0.01 } = {}) {
  const policy = report.riskPolicy || RISK_POLICY;
  const netLiq = finite(report.account?.net_liq_usd);
  const at = new Date(now).getTime();
  const fresh = (time, maxAge) => Number.isFinite(Date.parse(time)) && at - Date.parse(time) >= -5000 && at - Date.parse(time) <= maxAge;
  const missingSections = [...(report.missing_sections || []), ...(report.data_quality?.missing_sections || [])];
  const incomplete = report.data_quality?.positions_incomplete === true || (report.mode !== 'demo' && report.connection && report.connection.reconciliation !== 'RECONCILED') || missingSections.includes('positions') || report.partial || ['failed','idle','partial'].includes(String(report.fetch_state || report.meta?.fetch_state || report.meta?.fetchState || report.mode || '').toLowerCase());
  const rows = (report.tickers || []).flatMap(ticker => (ticker.positions || []).filter(p => !['equity','stock'].includes(String(p.instrument_type || p['instrument-type'] || '').toLowerCase()) && !['long_stock','short_stock'].includes(p.structure)).map(p => {
    const key = p.position_key || p.strategy_group_id || p.position_id;
    const quoteOk = !p.quote_invalid && !p.quote_stale && fresh(p.quote_updated_at, quoteMaxAgeMs);
    const greekOk = quoteOk && fresh(p.greeks_updated_at, greekMaxAgeMs) && [p.delta_exposure, p.gamma_exposure, p.theta_exposure, p.vega_exposure].some(value => finite(value) !== null && finite(value) !== 0);
    const spot = finite(p.live_underlying_price ?? ticker.live_underlying_price);
    const bpr = finite(p.bpr_usd);
    const dte = finite(p.dte);
    return { key, symbol: ticker.symbol || p.underlying_symbol, strategy: p.strategy_label || p.structure,
      bpr: bpr !== null && bpr >= 0 ? bpr : null, dte: dte !== null && dte >= 0 ? dte : null,
      cap: p.risk_defined ? policy.definedPositionCap : policy.undefinedPositionCap,
      delta: greekOk ? finite(p.delta_exposure) : null, gamma: greekOk ? finite(p.gamma_exposure) : null,
      spot: quoteOk && spot > 0 ? spot : null,
      coverage: quoteOk ? finite(p.expected_move_coverage_min) : null,
      quoteUpdatedAt: p.quote_updated_at || null, greeksUpdatedAt: p.greeks_updated_at || null,
    };
  }));
  const axes = [];
  const add = (key, label, valid, utilization, helper, contributions, formula) => {
    const complete = !incomplete && valid.length === rows.length && (rows.length === 0 || utilization !== null);
    const rawScore = complete && utilization !== null ? utilization * 100 : null;
    axes.push({ key, label, shortLabel: label, rawScore, score: rawScore === null ? 0 : Math.min(100, Math.max(0, rawScore)),
      displayValue: rawScore === null ? 'Unavailable' : Math.round(rawScore) + '%',
      tone: rawScore === null ? 'neutral' : rawScore >= 100 ? 'bad' : rawScore >= 80 ? 'warn' : 'good',
      helper: complete ? helper : `Incomplete assessment. ${helper}`, unavailablePositions: rows.filter(r => !valid.includes(r)).map(r => ({key:r.key, symbol:r.symbol, strategy:r.strategy})), evaluated: valid.length, total: rows.length, unavailable: rows.length - valid.length,
      complete, formula, contributions, oldestQuoteAt: valid.map(r => r.quoteUpdatedAt).filter(Boolean).sort()[0] || null,
      oldestGreeksAt: valid.map(r => r.greeksUpdatedAt).filter(Boolean).sort()[0] || null });
  };
  const budget = netLiq > 0 ? netLiq * shockBudgetPct : null;
  const deltaRows = rows.filter(r => r.delta !== null && r.spot !== null);
  const deltaBySymbol = new Map();
  for (const r of deltaRows) deltaBySymbol.set(r.symbol, (deltaBySymbol.get(r.symbol) || 0) + r.delta * r.spot * shockPct);
  const deltaDollars = [...deltaBySymbol.values()].reduce((sum, value) => sum + Math.abs(value), 0);
  add('delta', 'Delta Exposure', deltaRows, budget ? deltaDollars / budget : null,
    `${usd(deltaDollars)} gross symbol exposure for a ±${pct(shockPct)} move; budget ${budget ? usd(budget) : 'unavailable'}`,
    deltaRows.map(r => ({ ...r, value: usd(r.delta * r.spot * shockPct) })), 'Sum of absolute per-symbol signed delta × spot × shock. Hedges net within a symbol, not across unrelated stocks.');
  const gammaRows = rows.filter(r => r.gamma !== null && r.spot !== null);
  const gammaBySymbol = new Map();
  for (const r of gammaRows) gammaBySymbol.set(r.symbol, (gammaBySymbol.get(r.symbol) || 0) + 0.5 * r.gamma * (r.spot * shockPct) ** 2);
  const gammaLoss = [...gammaBySymbol.values()].reduce((sum, value) => sum + Math.max(0, -value), 0);
  add('gamma', 'Gamma Exposure', gammaRows, budget ? gammaLoss / budget : null,
    `${usd(gammaLoss)} estimated adverse curvature for ±${pct(shockPct)}; budget ${budget ? usd(budget) : 'unavailable'}`,
    gammaRows.map(r => ({ ...r, value: usd(0.5 * r.gamma * (r.spot * shockPct) ** 2) })), 'Sum of adverse per-symbol ½ × signed position gamma × price move². Local approximation, not maximum loss; excludes IV changes.');
  const capital = rows.filter(r => r.bpr !== null);
  const totalBpr = capital.reduce((sum, r) => sum + r.bpr, 0);
  add('bpr', 'Options BPR Usage', capital, netLiq > 0 ? totalBpr / netLiq / policy.bprCap : null,
    `${usd(totalBpr)} / ${netLiq > 0 ? usd(netLiq) : 'unavailable'} net liquidity; ${pct(policy.bprCap)} cap`,
    capital.map(r => ({ ...r, value: usd(r.bpr) })), 'Sum of normalized option-strategy BPR / account net liquidity / configured cap. Standalone stock BPR excluded. BPR is not maximum loss.');
  // Sum utilization across all strategies on an underlying, retaining each strategy's policy cap.
  const symbols = new Map();
  for (const r of capital) {
    const bucket = symbols.get(r.symbol) || { symbol: r.symbol, bpr: 0, utilization: 0 };
    bucket.bpr += r.bpr;
    bucket.utilization += netLiq > 0 ? r.bpr / netLiq / r.cap : 0;
    symbols.set(r.symbol, bucket);
  }
  const top = [...symbols.values()].sort((a,b) => b.utilization - a.utilization)[0];
  add('concentration', 'Symbol Concentration', capital, netLiq > 0 ? top?.utilization || 0 : null,
    top ? `${top.symbol}: ${usd(top.bpr)} across all strategies; ${netLiq > 0 ? pct(top.bpr / netLiq) : 'unknown'} of net liquidity` : 'No open option strategies',
    capital.map(r => ({ ...r, value: `${usd(r.bpr)} / ${netLiq > 0 ? usd(netLiq * r.cap) : 'unknown'} limit` })),
    'Highest symbol sum of (strategy BPR / net liquidity / strategy cap). Mixed defined/undefined risk uses each strategy’s own cap. Display is uncapped.');
  const coverageRows = rows.filter(r => r.coverage !== null && r.coverage >= 0 && r.bpr !== null);
  const coverageCapital = coverageRows.reduce((sum,r) => sum + r.bpr, 0);
  const weakCapital = coverageRows.filter(r => r.coverage < 1.3).reduce((sum,r) => sum + r.bpr, 0);
  add('coverage', 'Strike Coverage', coverageRows, coverageCapital > 0 ? weakCapital / coverageCapital : rows.length ? null : 0,
    `${usd(weakCapital)} evaluated BPR below 1.3× expected move`, coverageRows.map(r => ({ ...r, value: `${r.coverage.toFixed(2)}× expected move · ${usd(r.bpr)}` })), 'BPR in strategies below 1.3× expected-move coverage / evaluated BPR. Missing coverage never counts as safe.');
  const dteRows = rows.filter(r => r.dte !== null && r.bpr !== null);
  const dteCapital = dteRows.reduce((sum,r) => sum + r.bpr, 0);
  const nearCapital = dteRows.filter(r => r.dte <= 21).reduce((sum,r) => sum + r.bpr, 0);
  add('dte', 'Time (DTE) Exposure', dteRows, dteCapital > 0 ? nearCapital / dteCapital : rows.length ? null : 0,
    `${usd(nearCapital)} BPR at or inside 21 DTE`, dteRows.map(r => ({ ...r, value: `${r.dte} DTE · ${usd(r.bpr)}` })), 'BPR at or inside 21 DTE / evaluated BPR. Exposure share, not probability of loss or an automatic close signal.');
  return { asOf: new Date(now).toISOString(), policyVersion: policy.version, incomplete, shockPct, shockBudgetPct, concentration: top && netLiq > 0 ? { symbol: top.symbol, bprPctNetLiq: top.bpr / netLiq, bprLimitPctNetLiq: top.utilization > 0 ? top.bpr / netLiq / top.utilization : null, concentrationUtilization: top.utilization } : null, axes };
}
