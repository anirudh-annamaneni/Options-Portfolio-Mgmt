// Shared policy owns thresholds and verdict precedence. Adapters supply normalized data and formatting.
export const RISK_POLICY = Object.freeze({
  version: "3.0.0",
  bprMode: "FIXED",
  profitTarget: 0.5,
  radarPriceShockPct: Number(process.env.RADAR_PRICE_SHOCK_PCT || 0.01),
  radarShockBudgetPct: Number(process.env.RADAR_SHOCK_BUDGET_PCT_NET_LIQ || 0.01),
  testedDelta: 0.30,
  testedTouch: 0.45,
  bprCap: Number(process.env.PORTFOLIO_BPR_CAP || 0.80),
  bprWatch: Number(process.env.PORTFOLIO_BPR_WATCH || 0.70),
  definedPositionCap: Number(process.env.POSITION_DEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ || 0.10),
  undefinedPositionCap: Number(process.env.POSITION_UNDEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ || process.env.ENTRY_MAX_SINGLE_UNDEFINED_BPR_PCT || 0.05),
});
for (const [key, value] of Object.entries(RISK_POLICY)) {
  if (typeof value === "number" && (!Number.isFinite(value) || value <= 0 || value > 1)) throw new Error("Invalid risk policy: " + key);
}
if (RISK_POLICY.bprWatch > RISK_POLICY.bprCap) throw new Error("BPR watch must not exceed cap");

export function evaluateStrategyPolicy(model, context, adapters) {
  const { pushSignal, makeDecision, hasCriticalDataUnavailable, staleReasons, round, OPTION_MANAGEMENT_VERDICTS, POSITION_LIFECYCLE_STATUS, ENTRY_DATA_SOURCE } = adapters;
  const DEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ = RISK_POLICY.definedPositionCap;
  const UNDEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ = RISK_POLICY.undefinedPositionCap;
  function managementDecision(model, signals) {
    const state = model.managementState;
    if (state === "RED_ADJUST") {
      pushSignal(signals, "strategy_row", "management_state", state, "MANAGEMENT_RED_ADJUST");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK,
        status: "RED",
        urgency: "NOW",
        ruleId: "MANAGEMENT_RED_ADJUST",
        reason: model.statusReason || "Existing strategy management state requires adjustment.",
        recommendedAction: model.nextAction || "Reduce risk or manage the position now.",
        sourceSignals: signals,
      });
    }
    if (state === "AMBER_MONITOR") {
      pushSignal(signals, "strategy_row", "management_state", state, "MANAGEMENT_AMBER_MONITOR");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.MONITOR_PREPARE,
        status: "YELLOW",
        urgency: model.actionUrgency === "NOW" ? "NOW" : "SOON",
        ruleId: "MANAGEMENT_AMBER_MONITOR",
        reason: model.statusReason || "Existing strategy management state is monitor / prepare.",
        recommendedAction: model.nextAction || "Prepare action plan; do not adjust unless the source risk signal worsens.",
        sourceSignals: signals,
      });
    }
    pushSignal(signals, "strategy_row", "management_state", state || "GREEN_ON_PLAN", "MANAGEMENT_GREEN_ON_PLAN");
    return makeDecision(model, {
      verdict: OPTION_MANAGEMENT_VERDICTS.HOLD,
      status: "GREEN",
      urgency: "NONE",
      ruleId: "MANAGEMENT_GREEN_ON_PLAN",
      reason: model.statusReason || "Existing strategy row is within plan.",
      recommendedAction: model.nextAction || "Hold and continue daily monitoring.",
      sourceSignals: signals,
    });
  }

  function management21DteAction(model = {}, inferred = false) {
    if (inferred) {
      return "Verify entry history, then close if profitable or roll only for a net credit if this was a 45-DTE premium-selling trade.";
    }
    if ((model.unrealizedPnl ?? 0) > 0) {
      return "Close now; 21 DTE rule overrides greed and reduces late-stage gamma risk.";
    }
    if (model.unrealizedPnl !== null && Math.abs(model.unrealizedPnl) <= Math.max(100, Math.abs(model.premium?.openingCredit || 0) * 0.15)) {
      return "Close or roll to a new 45-DTE cycle only if the roll improves expectancy for a net credit.";
    }
    if (model.unrealizedPnl !== null && model.unrealizedPnl < 0) {
      return "Evaluate roll for credit; close if the roll expands BPR or worsens portfolio risk.";
    }
    return "Close or roll according to the 21 DTE rule.";
  }

  function evaluate(model = {}, context = {}) {
    const signals = [];
    const controls = context.managementState?.position_controls?.[model.positionKey] || {};
    const now = context.now instanceof Date ? context.now : new Date(context.now || Date.now());
    const snoozedUntilMs = controls.snoozed_until ? Date.parse(controls.snoozed_until) : NaN;
    const snoozed = Number.isFinite(snoozedUntilMs) && snoozedUntilMs > now.getTime();
    const acknowledged = Boolean(controls.acknowledged_at || controls.ignored_at);

    if (String(context.lifecycleState?.open_trades?.[model.positionKey]?.status || "") === POSITION_LIFECYCLE_STATUS.CLOSED_CONFIRMED) {
      pushSignal(signals, "lifecycle", "status", POSITION_LIFECYCLE_STATUS.CLOSED_CONFIRMED, "EXPIRED_OR_CLOSED_CONFIRMED");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.EXPIRED_OR_CLOSED,
        status: "GREY",
        urgency: "INFO",
        ruleId: "EXPIRED_OR_CLOSED_CONFIRMED",
        reason: "Lifecycle store already confirms this position is closed.",
        recommendedAction: "No trading action required; retain the closed trade for performance history.",
        sourceSignals: signals,
        acknowledged,
        snoozedUntil: controls.snoozed_until || null,
      });
    }

    const dataReasons = hasCriticalDataUnavailable(model, { profitDecisionRequired: true });
    if (dataReasons.length) {
      pushSignal(signals, "data_quality", "critical_data", dataReasons, "DATA_UNAVAILABLE");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE,
        status: "GREY",
        urgency: "INFO",
        ruleId: "DATA_UNAVAILABLE",
        reason: dataReasons.join(" "),
        recommendedAction: "Refresh broker data / verify quotes before making a trade decision.",
        sourceSignals: signals,
        acknowledged,
        snoozedUntil: controls.snoozed_until || null,
      });
    }

    const stale = staleReasons(model, now);
    if (stale.length) {
      pushSignal(signals, "data_quality", "stale_quote", stale, "BROKER_DATA_STALE");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE,
        status: "GREY",
        urgency: "INFO",
        ruleId: "BROKER_DATA_STALE",
        reason: stale.join(" "),
        recommendedAction: "Refresh broker data / verify quotes before making a trade decision.",
        sourceSignals: signals,
        acknowledged,
        snoozedUntil: controls.snoozed_until || null,
      });
    }

    const bprPctOfNetLiq = model.bprPctOfNetLiq;
    const bprLimitPct = model.riskDefined
      ? DEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ
      : UNDEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ;
    if (bprPctOfNetLiq !== null && bprPctOfNetLiq >= bprLimitPct) {
      pushSignal(signals, "strategy_row", "bprPctOfNetLiq", bprPctOfNetLiq, "WARNING_RISK_LIMITS");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS,
        status: "RED",
        urgency: "NOW",
        ruleId: "WARNING_RISK_LIMITS",
        reason: `Position BPR is ${(bprPctOfNetLiq * 100).toFixed(1)}% of net liquidity, at or above the ${(bprLimitPct * 100).toFixed(1)}% ${model.riskDefined ? "defined" : "undefined"}-risk limit.`,
        recommendedAction: "Reduce size or avoid adding correlated exposure.",
        sourceSignals: signals,
        acknowledged,
        snoozedUntil: controls.snoozed_until || null,
      });
    }

    if (model.managementState === "RED_ADJUST") return managementDecision(model, signals);

    if (model.closeWinnerStatus === "STRONG_CLOSE" || model.closeWinnerStatus === "SUGGEST_CLOSE") {
      pushSignal(signals, "close_winner_signal", "status", model.closeWinnerStatus, "PROFIT_50_PERCENT");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT,
        status: model.closeWinnerStatus === "STRONG_CLOSE" ? "RED" : "YELLOW",
        urgency: model.closeWinnerStatus === "STRONG_CLOSE" ? "NOW" : "SOON",
        ruleId: "PROFIT_50_PERCENT",
        reason: (Array.isArray(model.closeWinnerSignal?.reasons) && model.closeWinnerSignal.reasons.length)
          ? model.closeWinnerSignal.reasons.join("; ")
          : "Existing close-winner signal indicates the profit target is reached or close enough to consider closing.",
        recommendedAction: model.closeWinnerStatus === "STRONG_CLOSE"
          ? "Review closing at the confirmed profit target; compare remaining reward with risk and execution costs."
          : "Consider closing; verify the current profit capture and executable close price before acting.",
        sourceSignals: signals,
        acknowledged,
        snoozedUntil: controls.snoozed_until || null,
      });
    }

    const entryDte = model.entry?.dteAtEntry;
    const entrySource = model.entry?.dteAtEntrySource || ENTRY_DATA_SOURCE.UNKNOWN;
    const entrySourceKnown = entrySource !== ENTRY_DATA_SOURCE.UNKNOWN && entryDte !== null;
    if (model.currentDte !== null && model.currentDte <= 21 && entrySourceKnown && entryDte >= 35 && entryDte <= 60) {
      pushSignal(signals, "lifecycle", "dteAtEntry", entryDte, "MANAGE_21_DTE_45_DTE_ENTRY");
      const inferred = entrySource !== ENTRY_DATA_SOURCE.BROKER_FILL_HISTORY && entrySource !== ENTRY_DATA_SOURCE.USER_ENTERED;
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE,
        status: "YELLOW",
        urgency: inferred ? "SOON" : "NOW",
        ruleId: "MANAGE_21_DTE_45_DTE_ENTRY",
        reason: inferred
          ? `Position is at ${model.currentDte} DTE and entry DTE is inferred at ${Math.round(entryDte)}. Entry DTE is inferred, verify before acting.`
          : `Position entered around ${Math.round(entryDte)} DTE is now at ${model.currentDte} DTE, inside the mechanical management window.`,
        recommendedAction: management21DteAction(model, inferred),
        sourceSignals: signals,
        acknowledged,
        snoozedUntil: controls.snoozed_until || null,
      });
    }

    const testedStrategy = /(strangle|straddle|jade|lizard|diagonal)/i.test(`${model.strategyType} ${model.strategyLabel}`);
    if (testedStrategy && ((model.touchProbability !== null && model.touchProbability >= RISK_POLICY.testedTouch) || (model.shortStrikeAbsDeltaMax !== null && model.shortStrikeAbsDeltaMax >= RISK_POLICY.testedDelta))) {
      pushSignal(signals, "strategy_row", "touchProbability", model.touchProbability, "TESTED_SIDE_STRANGLE_STRADDLE");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE,
        status: "YELLOW",
        urgency: "SOON",
        ruleId: "TESTED_SIDE_STRANGLE_STRADDLE",
        reason: model.touchProbability !== null && model.touchProbability >= 0.45
          ? `Touch probability is ${Math.round(model.touchProbability * 100)}%, indicating one side is being tested.`
          : `Short strike delta is ${round(model.shortStrikeAbsDeltaMax, 2)}, indicating one side is being tested.`,
        recommendedAction: "Roll the untested side only for additional net credit, improved breakeven, and acceptable portfolio risk; reject debit rolls unless manually overridden.",
        sourceSignals: signals,
        acknowledged,
        snoozedUntil: controls.snoozed_until || null,
      });
    }

    const coveredStock = /covered_call|covered_put/i.test(model.strategyType || "");
    const absDelta = Math.abs(model.positionDelta ?? 0);
    if (!coveredStock && absDelta >= 40) {
      pushSignal(signals, "strategy_row", "delta_exposure", model.positionDelta, "HIGH_POSITION_DELTA");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK,
        status: "YELLOW",
        urgency: "SOON",
        ruleId: "HIGH_POSITION_DELTA",
        reason: `Position delta is ${round(model.positionDelta, 1)}, above the mechanical +/-40 position threshold.`,
        recommendedAction: "Reduce directional exposure or roll to restore a balanced risk profile.",
        sourceSignals: signals,
        acknowledged,
        snoozedUntil: controls.snoozed_until || null,
      });
    }

    if (!coveredStock && (model.premium?.openingCredit ?? 0) > 0 && model.unrealizedPnl !== null && model.unrealizedPnl <= -model.premium.openingCredit) {
      pushSignal(signals, "strategy_row", "current_pnl_usd", model.unrealizedPnl, "LOSS_THRESHOLD_CREDIT_RECEIVED");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK,
        status: "RED",
        urgency: "NOW",
        ruleId: "LOSS_THRESHOLD_CREDIT_RECEIVED",
        reason: "Unrealized loss is at least the original credit received.",
        recommendedAction: "Close or reduce risk mechanically; do not defend indefinitely or hold solely based on hope.",
        sourceSignals: signals,
        acknowledged,
        snoozedUntil: controls.snoozed_until || null,
      });
    }

    const gammaAbs = Math.abs(model.positionGamma ?? 0);
    const thetaAbs = Math.abs(model.positionTheta ?? 0);
    if (model.currentDte !== null && model.currentDte <= 14 && gammaAbs > 0 && thetaAbs > 0 && gammaAbs / Math.max(thetaAbs, 1) >= 0.08) {
      pushSignal(signals, "strategy_row", "gamma_theta_ratio", gammaAbs / Math.max(thetaAbs, 1), "GAMMA_VS_THETA_DETERIORATION");
      return makeDecision(model, {
        verdict: OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK,
        status: "YELLOW",
        urgency: "SOON",
        ruleId: "GAMMA_VS_THETA_DETERIORATION",
        reason: "Gamma risk is rising relative to remaining theta carry.",
        recommendedAction: "Close or roll if remaining theta no longer compensates for gamma risk.",
        sourceSignals: signals,
        acknowledged,
        snoozedUntil: controls.snoozed_until || null,
      });
    }

    const fallback = managementDecision(model, signals);
    fallback.acknowledged = acknowledged;
    fallback.snoozedUntil = controls.snoozed_until || null;
    if (snoozed && fallback.requiresAction) {
      fallback.urgency = "INFO";
      fallback.reason = `${fallback.reason} Snoozed until ${controls.snoozed_until}.`;
    }
    return fallback;
  }

  const result = evaluate(model, context);
  result.sourceManagementState = model.managementState;
  result.managementState = result.status === "GREY" ? "NO_DATA" : result.status === "RED" ? "RED_ADJUST" : result.status === "YELLOW" ? "AMBER_MONITOR" : "GREEN_ON_PLAN";
  result.managementTier = result.status;
  if (result.snoozedUntil && Date.parse(result.snoozedUntil) > new Date(context.now || Date.now()).getTime()) {
    result.urgency = "INFO";
    result.requiresAction = false;
  }
  return { ...result, policyVersion: RISK_POLICY.version };
}
