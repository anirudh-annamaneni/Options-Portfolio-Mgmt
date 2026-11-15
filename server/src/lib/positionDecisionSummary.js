const finite = value => value === null || value === undefined || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null;

// Describe the policy's decision without inventing execution prices or margin releases.
export function buildPositionDecisionSummary(decision, model, now, staleAfterMs) {
  const timestamp = model.quoteUpdatedAt || null;
  const parsed = timestamp ? Date.parse(timestamp) : NaN;
  const ageSeconds = Number.isFinite(parsed) ? Math.max(0, Math.floor((new Date(now).getTime() - parsed) / 1000)) : null;
  const stale = Boolean(model.stale) || (ageSeconds !== null && ageSeconds * 1000 > staleAfterMs);
  const unavailable = decision.verdict === 'DATA_UNAVAILABLE';
  const profitable21 = decision.verdict === 'MANAGE_21_DTE' && finite(model.unrealizedPnl) > 0 && ['BROKER_FILL_HISTORY', 'USER_ENTERED'].includes(model.entry?.dteAtEntrySource);
  const isClose = decision.verdict === 'CLOSE_50_PROFIT' || profitable21;
  const covered = /covered/i.test(model.strategyType || '');
  const mark = finite(model.premium?.currentMarkToClose);
  const credit = finite(model.premium?.openingCredit);
  const pnl = credit !== null && mark !== null ? credit - mark : null;
  const impact = unavailable
    ? 'Refresh quotes before evaluating a trade. Execution impact is unavailable.'
    : isClose
      ? `${covered ? 'Closing the option leg leaves the stock holding open.' : 'Closing removes this strategy’s future option exposure.'} Final P/L and buying power depend on the fill, fees, and broker margin calculation.`
      : decision.verdict === 'MANAGE_21_DTE'
        ? 'Closing removes exposure; rolling changes expiry and risk. Compare live credit and margin before choosing.'
        : ['REDUCE_RISK', 'WARNING_RISK_LIMITS', 'ADJUST_TESTED_SIDE'].includes(decision.verdict)
          ? 'Reducing or adjusting changes exposure and buying power. A specific order and broker dry-run are required to quantify the change.'
          : 'No order is proposed. Current exposure and buying power remain in place.';
  const limit = finite(decision.risk?.bprLimitPctOfNetLiq);
  const fraction = finite(model.bprPctOfNetLiq);
  const used = finite(model.buyingPowerUsed);
  const allowed = limit !== null && fraction > 0 && used !== null ? used / fraction * limit : null;
  const explanation = decision.verdict === 'WARNING_RISK_LIMITS' && allowed !== null
    ? `Position uses $${used.toLocaleString('en-US')}; your configured limit is $${Math.round(allowed).toLocaleString('en-US')}.` : null;
  const labels = { HOLD:'Hold', AVOID_ACTION:'No change needed', CLOSE_50_PROFIT: decision.closeWinnerStatus === 'SUGGEST_CLOSE' ? 'Consider closing' : 'Review profit-taking close', MANAGE_21_DTE:profitable21 ? 'Review closing' : 'Review management plan', ADJUST_TESTED_SIDE:'Review tested side', REDUCE_RISK:'Reduce risk', WARNING_RISK_LIMITS:'Review reduction options', DATA_UNAVAILABLE:'Refresh data', EXPIRED_OR_CLOSED:'No trading action', MONITOR_PREPARE:'Monitor' };
  const snoozed = decision.snoozedUntil && Date.parse(decision.snoozedUntil) > new Date(now).getTime();
  const session = model.marketSession;
  const urgencyLabel = snoozed ? 'Snoozed' : unavailable ? 'Refresh before acting' : ['NOW', 'SOON'].includes(decision.urgency)
    ? session?.is_open === true ? (decision.urgency === 'NOW' ? 'Review this session' : 'Review soon') : 'Next trading session'
    : 'No action due';
  return {
    action: labels[decision.verdict] || decision.verdictLabel || 'Review position',
    reason: explanation || (decision.verdict === 'MANAGE_21_DTE' && profitable21 ? `Your trade entered at ${model.entry.dteAtEntry} DTE is now at ${model.currentDte} DTE and is currently profitable.` : decision.reason),
    urgency: snoozed ? 'SNOOZED' : decision.urgency,
    urgencyLabel,
    nextSessionAt: session?.next_actionable_session_at || null,
    metrics: { optionPnlBeforeFees: unavailable ? null : pnl, capturedPercent: !unavailable && credit > 0 && pnl !== null ? pnl / credit : null, closeCost: unavailable ? null : mark, buyingPower: finite(model.buyingPowerUsed) },
    greeksUpdatedAt: model.greeksUpdatedAt || null,
    freshness: { status: stale ? 'STALE' : ageSeconds === null ? 'UNKNOWN' : 'FRESH', quoteUpdatedAt: timestamp, ageSeconds, staleAfterSeconds: staleAfterMs / 1000 },
    expectedImpact: { description: impact, estimateOnly:true, estimatedOptionPnlBeforeFees: isClose && !unavailable ? pnl : null, estimatedCloseCost: isClose && !unavailable ? mark : null, buyingPowerChange:null },
    ruleId: decision.ruleId,
  };
}
