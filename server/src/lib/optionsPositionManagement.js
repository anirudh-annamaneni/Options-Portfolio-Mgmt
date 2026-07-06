import fs from "node:fs";
import path from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEZONE = "America/Chicago";
const CREDIT_STRATEGY_RE = /(short|strangle|straddle|condor|credit|covered_call|cash_secured|jade|lizard|iv_crush|diagonal)/i;
const TESTED_SIDE_STRATEGY_RE = /(strangle|straddle|jade|lizard|diagonal)/i;

export const OPTION_MANAGEMENT_VERDICTS = Object.freeze({
  HOLD: "HOLD",
  CLOSE_50_PROFIT: "CLOSE_50_PROFIT",
  MANAGE_21_DTE: "MANAGE_21_DTE",
  ADJUST_TESTED_SIDE: "ADJUST_TESTED_SIDE",
  REDUCE_RISK: "REDUCE_RISK",
  WARNING_RISK_LIMITS: "WARNING_RISK_LIMITS",
  AVOID_ACTION: "AVOID_ACTION",
  EXPIRED_OR_CLOSED: "EXPIRED_OR_CLOSED",
  DATA_UNAVAILABLE: "DATA_UNAVAILABLE",
});

const VERDICT_COPY = Object.freeze({
  HOLD: "Hold",
  CLOSE_50_PROFIT: "Close at 50% profit",
  MANAGE_21_DTE: "Close/manage at 21 DTE for 45 DTE trades",
  ADJUST_TESTED_SIDE: "Adjust tested side",
  REDUCE_RISK: "Reduce risk",
  WARNING_RISK_LIMITS: "Warning: position exceeds risk limits",
  AVOID_ACTION: "Avoid action / no change needed",
  EXPIRED_OR_CLOSED: "Expired/closed position",
  DATA_UNAVAILABLE: "Data unavailable",
});

function toFinite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function firstFinite(...values) {
  for (const value of values) {
    const n = toFinite(value);
    if (n !== null) return n;
  }
  return null;
}

function clamp(value, min = 0, max = 1) {
  const n = toFinite(value);
  if (n === null) return min;
  return Math.max(min, Math.min(max, n));
}

function round(value, digits = 2) {
  const n = toFinite(value);
  if (n === null) return null;
  const scale = 10 ** digits;
  return Math.round(n * scale) / scale;
}

function normalizeStrategy(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "option_strategy";
}

function titleStrategy(value) {
  return String(value || "Option Strategy")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function ymdInTimezone(date = new Date(), timezone = DEFAULT_TIMEZONE) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function parseDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function daysBetween(start, end) {
  const a = parseDate(start);
  const b = parseDate(end);
  if (!a || !b) return null;
  return Math.max(0, Math.ceil((b.getTime() - a.getTime()) / DAY_MS));
}

function legQuantity(leg = {}) {
  const raw = firstFinite(leg.contracts, leg.quantity, leg.qty, leg["quantity"]);
  return Math.abs(raw ?? 0);
}

function legMultiplier(leg = {}) {
  return firstFinite(leg.multiplier, leg.deliverable_quantity, leg.deliverableQuantity, 100) ?? 100;
}

function legDirection(leg = {}) {
  const direct = String(leg.quantity_direction || leg.quantityDirection || leg.direction || "").toUpperCase();
  if (direct === "SHORT" || direct === "LONG") return direct;
  const qty = firstFinite(leg.quantity, leg.contracts, leg.qty);
  if (qty !== null && qty < 0) return "SHORT";
  return "LONG";
}

function legOptionType(leg = {}) {
  const raw = String(leg.option_type || leg.optionType || leg.type || "").toUpperCase();
  if (raw === "P" || raw === "PUT") return "PUT";
  if (raw === "C" || raw === "CALL") return "CALL";
  const symbol = String(leg.contract_symbol || leg.symbol || leg.instrument_symbol || "").toUpperCase();
  if (/P\d{8}$/i.test(symbol) || /P\d{5,}/.test(symbol)) return "PUT";
  if (/C\d{8}$/i.test(symbol) || /C\d{5,}/.test(symbol)) return "CALL";
  return "OPTION";
}

function legOpenValue(leg = {}) {
  const price = firstFinite(leg.average_open_price, leg.averageOpenPrice, leg.open_price, leg.openPrice, leg.average_price);
  if (price === null) return 0;
  const qty = legQuantity(leg);
  const multiplier = legMultiplier(leg);
  const sign = legDirection(leg) === "SHORT" ? 1 : -1;
  return sign * price * qty * multiplier;
}

function legCurrentCloseValue(leg = {}) {
  const price = firstFinite(
    leg.mark_price,
    leg.markPrice,
    leg.close_price,
    leg.closePrice,
    leg.average_daily_market_close_price,
    leg.last_price,
    leg.mid_price
  );
  if (price === null) return 0;
  const qty = legQuantity(leg);
  const multiplier = legMultiplier(leg);
  const sign = legDirection(leg) === "SHORT" ? 1 : -1;
  return sign * price * qty * multiplier;
}

function normalizeLeg(leg = {}) {
  return {
    symbol: String(leg.contract_symbol || leg.symbol || leg.instrument_symbol || "").trim(),
    underlyingSymbol: String(leg.underlying_symbol || leg.underlyingSymbol || "").trim().toUpperCase(),
    optionType: legOptionType(leg),
    strike: firstFinite(leg.strike, leg.strike_price, leg.strikePrice),
    expirationDate: leg.expiration_date || leg.expirationDate || leg.expires_at || leg["expires-at"] || null,
    quantity: firstFinite(leg.quantity, leg.contracts, leg.qty),
    quantityDirection: legDirection(leg),
    averageOpenPrice: firstFinite(leg.average_open_price, leg.averageOpenPrice, leg["average-open-price"]),
    currentMark: firstFinite(leg.mark_price, leg.markPrice, leg.close_price, leg.closePrice, leg["close-price"]),
    delta: firstFinite(leg.delta, leg.delta_ratio, leg.deltaRatio),
    theta: firstFinite(leg.theta, leg.theta_ratio, leg.thetaRatio),
    gamma: firstFinite(leg.gamma, leg.gamma_ratio, leg.gammaRatio),
    vega: firstFinite(leg.vega, leg.vega_ratio, leg.vegaRatio),
  };
}

function getLegs(position = {}) {
  const candidates = [
    position.strategy_legs,
    position.legs,
    position.position_entries,
    position["position-entries"],
  ];
  for (const row of candidates) {
    if (Array.isArray(row) && row.length) return row;
  }
  return [];
}

function inferExpiration(position = {}, legs = []) {
  const direct = position.expiration_date || position.expirationDate || position.expires_at || position["expires-at"] || null;
  if (direct) return direct;
  const expiries = legs.map((leg) => leg.expiration_date || leg.expirationDate || leg.expires_at || leg["expires-at"]).filter(Boolean);
  return expiries.sort()[0] || null;
}

function inferEntryDate(position = {}, legs = []) {
  const direct = position.entry_date || position.entryDate || position.opened_at || position.openedAt || position.created_at || position["created-at"] || null;
  if (direct) return direct;
  const dates = legs.map((leg) => leg.created_at || leg["created-at"] || leg.opened_at || leg.openedAt).filter(Boolean).sort();
  return dates[0] || null;
}

function computePremium(position = {}, legs = []) {
  const openingCredit = firstFinite(
    position.opening_credit_usd,
    position.openingCreditUsd,
    position.total_credit_usd,
    position.net_credit_usd,
    position.premium_collected_usd,
    position.premiumCollectedUsd
  );
  const derivedOpeningCredit = legs.reduce((sum, leg) => sum + legOpenValue(leg), 0);
  const credit = openingCredit !== null ? openingCredit : (Number.isFinite(derivedOpeningCredit) ? derivedOpeningCredit : null);

  const currentClose = firstFinite(
    position.current_mark_to_close_usd,
    position.currentMarkToCloseUsd,
    position.current_close_value_usd,
    position.currentCloseValueUsd,
    position.current_market_value_usd,
    position.market_value_usd
  );
  const derivedClose = legs.reduce((sum, leg) => sum + legCurrentCloseValue(leg), 0);
  const markToClose = currentClose !== null ? Math.abs(currentClose) : Math.abs(derivedClose);

  const directPnl = firstFinite(position.unrealized_pnl_usd, position.unrealizedPnlUsd, position.current_pnl_usd, position.currentPnlUsd);
  const pnl = directPnl !== null ? directPnl : (credit !== null && credit > 0 ? credit - markToClose : null);
  const pct = credit !== null && credit > 0 && pnl !== null ? pnl / credit : null;
  const captured = credit !== null && credit > 0 ? Math.max(0, credit - markToClose) : null;
  const harvestPercent = credit !== null && credit > 0 && captured !== null ? clamp(captured / credit, 0, 1.25) : null;

  return {
    openingCredit: credit,
    currentMarkToClose: Number.isFinite(markToClose) ? markToClose : null,
    capturedPremium: captured,
    remainingPremium: credit !== null && Number.isFinite(markToClose) ? Math.max(0, markToClose) : null,
    unrealizedPnl: pnl,
    profitPctOfMax: pct,
    harvestPercent,
  };
}

function hasUsefulPositionData(position = {}, model = {}) {
  const checks = [
    model.positionDelta,
    model.positionTheta,
    model.positionGamma,
    model.buyingPowerUsed,
    model.touchProbability,
    model.premium?.openingCredit,
    model.premium?.currentMarkToClose,
  ];
  if (checks.some((value) => {
    const n = toFinite(value);
    return n !== null && Math.abs(n) > 0.000001;
  })) return true;
  const state = String(position.management_state || "").toUpperCase();
  if (state === "NO_DATA") return false;
  return false;
}

function normalizeManagedPosition(position = {}, ticker = {}, report = {}, index = 0) {
  const legs = getLegs(position);
  const normalizedLegs = legs.map(normalizeLeg);
  const symbol = String(
    position.underlying_symbol || position.underlyingSymbol || ticker.symbol || position.symbol || "UNKNOWN"
  ).toUpperCase().trim();
  const structure = normalizeStrategy(position.strategy_type || position.structure || position.strategy || position.strategy_label);
  const strategyLabel = String(position.strategy_label || titleStrategy(structure)).trim();
  const expirationDate = inferExpiration(position, legs);
  const entryDate = inferEntryDate(position, legs);
  const currentDte = firstFinite(position.dte, position.current_dte, position.currentDte, daysBetween(new Date(), expirationDate));
  const dteAtEntry = firstFinite(position.entry_dte, position.dte_at_entry, position.dteAtEntry, daysBetween(entryDate, expirationDate), currentDte);
  const premium = computePremium(position, legs);
  const bpr = firstFinite(position.bpr_usd, position.buying_power_used_usd, position.buyingPowerUsedUsd, ticker.ticker_bpr_usd);
  const totalBpr = firstFinite(report?.portfolio?.metrics?.total_bpr_usd, report?.portfolio?.bpr_used_usd, report?.account?.option_bp_used_usd);
  const bprPctOfPortfolio = bpr !== null && totalBpr !== null && totalBpr > 0 ? bpr / totalBpr : firstFinite(position.bpr_share, position.bpr_pct_of_option_bp_used);
  const positionKey = String(
    position.position_key ||
    position.position_id ||
    position.strategy_group_id ||
    `${symbol}|${structure}|${expirationDate || "NO_EXP"}|${normalizedLegs.map((leg) => `${leg.quantityDirection}:${leg.optionType}:${leg.strike}:${leg.expirationDate}`).join("~") || index}`
  );

  const model = {
    positionKey,
    underlyingSymbol: symbol,
    strategyType: structure,
    strategyLabel,
    thesisLabel: String(position.thesis_label || position.bias || "").trim() || null,
    entryDate,
    expirationDate,
    dteAtEntry: dteAtEntry === null ? null : Math.round(dteAtEntry),
    currentDte: currentDte === null ? null : Math.round(currentDte),
    legs: normalizedLegs,
    totalCreditDebit: premium.openingCredit,
    currentMarketValue: premium.currentMarkToClose,
    unrealizedPnl: premium.unrealizedPnl,
    realizedPnl: firstFinite(position.realized_pnl_usd, position.realizedPnlUsd, position.realized_today, position["realized-today"]),
    plPctOfMaxProfit: premium.profitPctOfMax,
    greeks: {
      delta: firstFinite(position.delta_exposure, position.position_delta, position.delta),
      theta: firstFinite(position.theta_exposure, position.position_theta, position.theta),
      gamma: firstFinite(position.gamma_exposure, position.position_gamma, position.gamma),
      vega: firstFinite(position.vega_exposure, position.position_vega, position.vega),
    },
    positionDelta: firstFinite(position.delta_exposure, position.position_delta, position.delta),
    positionTheta: firstFinite(position.theta_exposure, position.position_theta, position.theta),
    positionGamma: firstFinite(position.gamma_exposure, position.position_gamma, position.gamma),
    positionVega: firstFinite(position.vega_exposure, position.position_vega, position.vega),
    betaWeightedDelta: firstFinite(position.beta_weighted_delta, position.betaWeightedDelta),
    probabilityOfProfit: firstFinite(position.probability_of_profit, position.pop, position.pop_proxy),
    probabilityITM: firstFinite(position.probability_itm, position.probabilityITM, position.touch_probability),
    touchProbability: firstFinite(position.touch_probability, position.touchProbability),
    shortStrikeAbsDeltaMax: firstFinite(position.short_strike_abs_delta_max, position.shortStrikeAbsDeltaMax),
    buyingPowerUsed: bpr,
    bprPctOfPortfolio,
    maxRisk: firstFinite(position.max_risk_usd, position.maxRiskUsd, position.max_loss_usd, position.maxLossUsd),
    premium,
    notes: Array.isArray(position.notes) ? position.notes : [],
    managementHistory: Array.isArray(position.management_history) ? position.management_history : [],
    source: {
      tickerStatus: ticker.status || null,
      managementState: position.management_state || null,
      actionUrgency: position.action_urgency || null,
      statusReason: position.status_reason || null,
      nextAction: position.next_action || null,
    },
  };
  model.hasData = hasUsefulPositionData(position, model);
  return model;
}

function isShortPremium(model = {}) {
  if ((model.premium?.openingCredit ?? 0) > 0) return true;
  return CREDIT_STRATEGY_RE.test(`${model.strategyType} ${model.strategyLabel}`);
}

function isTestedSideStrategy(model = {}) {
  return TESTED_SIDE_STRATEGY_RE.test(`${model.strategyType} ${model.strategyLabel}`);
}

function addRule(rules, rule) {
  rules.push({
    id: rule.id,
    label: rule.label,
    severity: rule.severity || "INFO",
    verdict: rule.verdict,
    reason: rule.reason,
    recommendedAction: rule.recommendedAction,
  });
}

function evaluateManagedPosition(model = {}) {
  const rules = [];
  const currentDte = model.currentDte;
  const entryDte = model.dteAtEntry;
  const profitPct = model.plPctOfMaxProfit;
  const touch = model.touchProbability;
  const absDelta = Math.abs(model.positionDelta ?? 0);
  const shortDelta = model.shortStrikeAbsDeltaMax;
  const bprShare = model.bprPctOfPortfolio;
  const credit = model.premium?.openingCredit;
  const pnl = model.unrealizedPnl;
  const gammaAbs = Math.abs(model.positionGamma ?? 0);
  const thetaAbs = Math.abs(model.positionTheta ?? 0);
  const creditPosition = isShortPremium(model);

  if (!model.hasData) {
    addRule(rules, {
      id: "DATA_UNAVAILABLE",
      label: "Data unavailable",
      verdict: OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE,
      severity: "INFO",
      reason: "Greeks, touch probability, and live risk metrics are unavailable or all zero.",
      recommendedAction: "Avoid mechanical action until live position metrics are available.",
    });
  }

  if (currentDte !== null && currentDte <= 0) {
    addRule(rules, {
      id: "EXPIRED_OR_CLOSED",
      label: "Expired or closed",
      verdict: OPTION_MANAGEMENT_VERDICTS.EXPIRED_OR_CLOSED,
      severity: "HIGH",
      reason: "The position is at or past expiration and should be reconciled into closed-trade history.",
      recommendedAction: "Confirm close/expiration status and record realized P/L.",
    });
  }

  if (bprShare !== null && bprShare >= 0.18) {
    addRule(rules, {
      id: "RISK_LIMIT_BPR_CONCENTRATION",
      label: "Position exceeds risk limits",
      verdict: OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS,
      severity: "HIGH",
      reason: `Position uses ${Math.round(bprShare * 100)}% of tracked option buying power, above the 18% concentration limit.`,
      recommendedAction: "Reduce size or avoid adding correlated exposure.",
    });
  }

  if (currentDte !== null && currentDte <= 7 && touch !== null && touch >= 0.45) {
    addRule(rules, {
      id: "RISK_LIMIT_GAMMA_TOUCH",
      label: "Near-expiry tested risk",
      verdict: OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS,
      severity: "HIGH",
      reason: `DTE is ${currentDte} and touch probability is ${Math.round(touch * 100)}%, creating near-term gamma risk.`,
      recommendedAction: "Close, roll, or reduce the tested side before gamma risk accelerates.",
    });
  }

  if (creditPosition && credit !== null && credit > 0 && pnl !== null && pnl <= -credit) {
    addRule(rules, {
      id: "LOSS_THRESHOLD_CREDIT_RECEIVED",
      label: "Loss threshold reached",
      verdict: OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK,
      severity: "HIGH",
      reason: "Unrealized loss is at least the original credit received.",
      recommendedAction: "Reduce risk mechanically; do not hold solely based on hope.",
    });
  }

  if (creditPosition && profitPct !== null && profitPct >= 0.5) {
    addRule(rules, {
      id: "PROFIT_50_PERCENT",
      label: "50% profit target reached",
      verdict: OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT,
      severity: profitPct >= 0.7 ? "HIGH" : "MEDIUM",
      reason: `Position has captured ${Math.round(profitPct * 100)}% of max profit / credit received.`,
      recommendedAction: "Close to harvest profits and free buying power.",
    });
  }

  if (currentDte !== null && currentDte <= 21 && entryDte !== null && entryDte >= 35 && entryDte <= 60 && creditPosition) {
    addRule(rules, {
      id: "MANAGE_21_DTE_45_DTE_ENTRY",
      label: "Manage at 21 DTE",
      verdict: OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE,
      severity: "MEDIUM",
      reason: `Position entered near ${entryDte} DTE is now at ${currentDte} DTE, inside the mechanical management window.`,
      recommendedAction: "Close or roll according to the 21 DTE management rule.",
    });
  }

  if (isTestedSideStrategy(model) && ((touch !== null && touch >= 0.45) || (shortDelta !== null && shortDelta >= 0.3))) {
    addRule(rules, {
      id: "TESTED_SIDE_STRANGLE_STRADDLE",
      label: "Tested side",
      verdict: OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE,
      severity: touch !== null && touch >= 0.55 ? "HIGH" : "MEDIUM",
      reason: touch !== null && touch >= 0.45
        ? `Touch probability is ${Math.round(touch * 100)}%, indicating one side is being tested.`
        : `Short strike delta is ${round(shortDelta, 2)}, indicating one side is being tested.`,
      recommendedAction: "Adjust the tested side only if the full strategy thesis is no longer balanced.",
    });
  }

  if (absDelta >= 40) {
    addRule(rules, {
      id: "HIGH_POSITION_DELTA",
      label: "Directional delta expansion",
      verdict: OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK,
      severity: "MEDIUM",
      reason: `Position delta is ${round(model.positionDelta, 1)}, above the mechanical +/-40 position threshold.`,
      recommendedAction: "Reduce directional exposure or roll to restore a balanced risk profile.",
    });
  }

  if (currentDte !== null && currentDte <= 14 && gammaAbs > 0 && thetaAbs > 0 && gammaAbs / Math.max(thetaAbs, 1) >= 0.08) {
    addRule(rules, {
      id: "GAMMA_VS_THETA_DETERIORATION",
      label: "Risk/reward deterioration",
      verdict: OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK,
      severity: "MEDIUM",
      reason: "Gamma risk is rising relative to remaining theta carry.",
      recommendedAction: "Close or roll if remaining theta no longer compensates for gamma risk.",
    });
  }

  if (!rules.length) {
    addRule(rules, {
      id: "NO_CHANGE_NEEDED",
      label: "No change needed",
      verdict: OPTION_MANAGEMENT_VERDICTS.AVOID_ACTION,
      severity: "INFO",
      reason: "No mechanical management rule is currently triggered.",
      recommendedAction: "Hold and continue daily monitoring.",
    });
  }

  return choosePrimaryDecision(model, rules);
}

function decisionPriority(rule = {}) {
  const id = String(rule.id || "");
  if (id === "EXPIRED_OR_CLOSED") return 100;
  if (String(rule.verdict) === OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS) return 90;
  if (id === "LOSS_THRESHOLD_CREDIT_RECEIVED") return 85;
  if (String(rule.verdict) === OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT) return 80;
  if (String(rule.verdict) === OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE) return 70;
  if (String(rule.verdict) === OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE) return 60;
  if (String(rule.verdict) === OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK) return 55;
  if (String(rule.verdict) === OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE) return 20;
  return 10;
}

function choosePrimaryDecision(model, rules) {
  const sorted = [...rules].sort((a, b) => decisionPriority(b) - decisionPriority(a));
  const primary = sorted[0];
  const verdict = primary.verdict || OPTION_MANAGEMENT_VERDICTS.HOLD;
  const actionVerdicts = new Set([
    OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT,
    OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE,
    OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE,
    OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK,
    OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS,
    OPTION_MANAGEMENT_VERDICTS.EXPIRED_OR_CLOSED,
  ]);
  let status = "GREEN";
  let urgency = "NONE";
  if (verdict === OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE) {
    status = "GREY";
    urgency = "INFO";
  } else if (primary.severity === "HIGH" || verdict === OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS) {
    status = "RED";
    urgency = "NOW";
  } else if (actionVerdicts.has(verdict)) {
    status = "YELLOW";
    urgency = "SOON";
  }

  return {
    positionKey: model.positionKey,
    symbol: model.underlyingSymbol,
    strategyType: model.strategyType,
    strategyLabel: model.strategyLabel,
    thesisLabel: model.thesisLabel,
    verdict,
    verdictLabel: VERDICT_COPY[verdict] || titleStrategy(verdict),
    status,
    urgency,
    ruleId: primary.id,
    reason: primary.reason,
    recommendedAction: primary.recommendedAction,
    triggeredRules: sorted,
    requiresAction: actionVerdicts.has(verdict),
    currentDte: model.currentDte,
    entryDte: model.dteAtEntry,
    entryDate: model.entryDate,
    expirationDate: model.expirationDate,
    legs: model.legs,
    premium: {
      openingCredit: round(model.premium?.openingCredit, 2),
      currentMarkToClose: round(model.premium?.currentMarkToClose, 2),
      capturedPremium: round(model.premium?.capturedPremium, 2),
      remainingPremium: round(model.premium?.remainingPremium, 2),
      harvestPercent: round(model.premium?.harvestPercent, 4),
    },
    pnl: {
      unrealized: round(model.unrealizedPnl, 2),
      realized: round(model.realizedPnl, 2),
      pctOfMaxProfit: round(model.plPctOfMaxProfit, 4),
    },
    greeks: {
      delta: round(model.positionDelta, 4),
      theta: round(model.positionTheta, 4),
      gamma: round(model.positionGamma, 6),
      vega: round(model.positionVega, 4),
      betaWeightedDelta: round(model.betaWeightedDelta, 4),
    },
    probabilities: {
      probabilityOfProfit: round(model.probabilityOfProfit, 4),
      probabilityITM: round(model.probabilityITM, 4),
      touchProbability: round(model.touchProbability, 4),
    },
    risk: {
      buyingPowerUsed: round(model.buyingPowerUsed, 2),
      bprPctOfPortfolio: round(model.bprPctOfPortfolio, 4),
      maxRisk: round(model.maxRisk, 2),
      shortStrikeAbsDeltaMax: round(model.shortStrikeAbsDeltaMax, 4),
    },
  };
}

export function buildDailyActionItems(report = {}, { now = new Date(), timezone = DEFAULT_TIMEZONE } = {}) {
  const generatedAt = (now instanceof Date ? now : new Date(now)).toISOString();
  const tradingDate = ymdInTimezone(now, timezone);
  const tickers = Array.isArray(report?.tickers) ? report.tickers : [];
  const models = [];
  tickers.forEach((ticker) => {
    const positions = Array.isArray(ticker?.positions) ? ticker.positions : [];
    positions.forEach((position, index) => {
      const structure = String(position?.structure || position?.strategy_type || "").toLowerCase();
      if (!structure || structure === "equity" || structure === "long_stock") return;
      models.push(normalizeManagedPosition(position, ticker, report, index));
    });
  });

  const items = models.map(evaluateManagedPosition).sort((a, b) => {
    const statusRank = { RED: 0, YELLOW: 1, GREY: 2, GREEN: 3 };
    const sr = (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9);
    if (sr !== 0) return sr;
    const dteA = a.currentDte ?? 9999;
    const dteB = b.currentDte ?? 9999;
    if (dteA !== dteB) return dteA - dteB;
    return String(a.symbol).localeCompare(String(b.symbol));
  });

  const countByVerdict = items.reduce((acc, item) => {
    acc[item.verdict] = (acc[item.verdict] || 0) + 1;
    return acc;
  }, {});
  const summary = {
    total: items.length,
    actionRequired: items.filter((item) => item.requiresAction).length,
    hold: (countByVerdict[OPTION_MANAGEMENT_VERDICTS.HOLD] || 0) + (countByVerdict[OPTION_MANAGEMENT_VERDICTS.AVOID_ACTION] || 0),
    closeAt50Profit: countByVerdict[OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT] || 0,
    manage21Dte: countByVerdict[OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE] || 0,
    adjustTestedSide: countByVerdict[OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE] || 0,
    reduceRisk: countByVerdict[OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK] || 0,
    warnings: countByVerdict[OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS] || 0,
    dataUnavailable: countByVerdict[OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE] || 0,
  };

  return {
    version: "1.0.0",
    generatedAt,
    tradingDate,
    timezone,
    objective: "For today, here are the positions that need action, why they need action, and what mechanical rule triggered the recommendation.",
    summary,
    items,
    actionItems: items.filter((item) => item.requiresAction),
    holdItems: items.filter((item) => !item.requiresAction),
    dataModel: {
      positionIdentity: ["underlyingSymbol", "strategyType", "entryDate", "expirationDate", "legs"],
      riskInputs: ["greeks", "probabilities", "buyingPowerUsed", "maxRisk", "premium", "pnl"],
      lifecycleFields: ["dailySnapshots", "managementHistory", "closedTrades"],
    },
  };
}

function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return fallback;
  }
}

function safeWriteJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmpPath, filePath);
}

function snapshotFromItem(item = {}, phase = "latest", timestamp = new Date().toISOString()) {
  return {
    timestamp,
    phase,
    positionKey: item.positionKey,
    underlyingSymbol: item.symbol,
    strategyType: item.strategyType,
    strategyLabel: item.strategyLabel,
    underlyingPrice: null,
    optionPrices: (item.legs || []).map((leg) => ({
      symbol: leg.symbol,
      currentMark: leg.currentMark,
      averageOpenPrice: leg.averageOpenPrice,
    })),
    greeks: item.greeks,
    dte: item.currentDte,
    unrealizedPnl: item.pnl?.unrealized ?? null,
    plPctOfMaxProfit: item.pnl?.pctOfMaxProfit ?? null,
    thetaDecayCaptured: item.premium?.capturedPremium ?? null,
    harvestPercent: item.premium?.harvestPercent ?? null,
    positionVerdict: item.verdict,
    actionRecommended: item.recommendedAction,
    actionTaken: null,
    reasonForAction: item.reason,
    ruleId: item.ruleId,
  };
}

function deriveSnapshotPhase(now = new Date(), timezone = DEFAULT_TIMEZONE) {
  const d = now instanceof Date ? now : new Date(now);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const hour = Number(parts.find((part) => part.type === "hour")?.value || 12);
  if (hour < 11) return "starting";
  if (hour >= 15) return "closing";
  return "intraday";
}

export class PositionLifecycleStore {
  constructor({ rootDir, timezone = DEFAULT_TIMEZONE, logger = console } = {}) {
    this.rootDir = rootDir || path.resolve(process.cwd(), "data/options-position-management");
    this.timezone = timezone;
    this.logger = logger;
  }

  get statePath() {
    return path.join(this.rootDir, "position_lifecycle.json");
  }

  get closedTradesPath() {
    return path.join(this.rootDir, "closed_trades.json");
  }

  dailyPath(tradingDate) {
    return path.join(this.rootDir, "daily_snapshots", `${tradingDate}.json`);
  }

  readState() {
    return safeReadJson(this.statePath, {
      version: "1.0.0",
      updated_at: null,
      open_trades: {},
    });
  }

  readClosedTrades() {
    return safeReadJson(this.closedTradesPath, {
      version: "1.0.0",
      updated_at: null,
      trades: [],
    });
  }

  readDailySnapshot(tradingDate) {
    return safeReadJson(this.dailyPath(tradingDate), {
      version: "1.0.0",
      trading_date: tradingDate,
      updated_at: null,
      snapshots_by_position: {},
    });
  }

  record(report = {}, dailyActionItems = {}, { now = new Date(), source = "live", phase = null } = {}) {
    const timestamp = (now instanceof Date ? now : new Date(now)).toISOString();
    const tradingDate = dailyActionItems.tradingDate || ymdInTimezone(now, this.timezone);
    const snapshotPhase = phase || deriveSnapshotPhase(now, this.timezone);
    const items = Array.isArray(dailyActionItems.items) ? dailyActionItems.items : [];

    const state = this.readState();
    state.open_trades = state.open_trades && typeof state.open_trades === "object" ? state.open_trades : {};
    const closed = this.readClosedTrades();
    closed.trades = Array.isArray(closed.trades) ? closed.trades : [];
    const activeKeys = new Set(items.map((item) => item.positionKey).filter(Boolean));

    for (const item of items) {
      if (!item.positionKey) continue;
      const existing = state.open_trades[item.positionKey] || null;
      const history = Array.isArray(existing?.management_history) ? existing.management_history : [];
      const lastHistory = history[history.length - 1] || null;
      if (!lastHistory || lastHistory.verdict !== item.verdict || lastHistory.ruleId !== item.ruleId) {
        history.push({
          timestamp,
          verdict: item.verdict,
          ruleId: item.ruleId,
          recommendedAction: item.recommendedAction,
          reason: item.reason,
          actionTaken: null,
        });
      }
      state.open_trades[item.positionKey] = {
        ...(existing || {}),
        positionKey: item.positionKey,
        underlyingSymbol: item.symbol,
        strategyType: item.strategyType,
        strategyLabel: item.strategyLabel,
        thesisLabel: item.thesisLabel,
        entryDate: existing?.entryDate || item.entryDate || null,
        expirationDate: item.expirationDate || existing?.expirationDate || null,
        dteAtEntry: existing?.dteAtEntry ?? item.entryDte ?? null,
        currentDte: item.currentDte ?? null,
        legs: item.legs || [],
        totalCreditDebit: item.premium?.openingCredit ?? null,
        currentMarketValue: item.premium?.currentMarkToClose ?? null,
        unrealizedPnl: item.pnl?.unrealized ?? null,
        realizedPnlAfterClose: existing?.realizedPnlAfterClose ?? null,
        plPctOfMaxProfit: item.pnl?.pctOfMaxProfit ?? null,
        greeks: item.greeks || {},
        probabilityOfProfit: item.probabilities?.probabilityOfProfit ?? null,
        probabilityITM: item.probabilities?.probabilityITM ?? null,
        buyingPowerUsed: item.risk?.buyingPowerUsed ?? null,
        maxRisk: item.risk?.maxRisk ?? null,
        notes: existing?.notes || [],
        management_history: history,
        lastVerdict: item.verdict,
        lastRuleId: item.ruleId,
        lastSnapshotAt: timestamp,
        source,
      };
    }

    for (const [key, trade] of Object.entries(state.open_trades)) {
      if (activeKeys.has(key)) continue;
      const closedTrade = {
        ...trade,
        closedAt: timestamp,
        closeReason: "Position no longer present in open positions feed.",
      };
      closed.trades.push(closedTrade);
      delete state.open_trades[key];
    }

    state.updated_at = timestamp;
    closed.updated_at = timestamp;
    safeWriteJson(this.statePath, state);
    safeWriteJson(this.closedTradesPath, closed);

    const daily = this.readDailySnapshot(tradingDate);
    daily.updated_at = timestamp;
    daily.source = source;
    daily.report_version = report?.report_version ?? null;
    daily.bundle_id = report?.bundle_id ?? null;
    daily.snapshots_by_position = daily.snapshots_by_position && typeof daily.snapshots_by_position === "object"
      ? daily.snapshots_by_position
      : {};
    for (const item of items) {
      const key = item.positionKey;
      if (!key) continue;
      const snapshot = snapshotFromItem(item, snapshotPhase, timestamp);
      daily.snapshots_by_position[key] = {
        ...(daily.snapshots_by_position[key] || {}),
        latest: snapshot,
        [snapshotPhase]: snapshot,
      };
    }
    safeWriteJson(this.dailyPath(tradingDate), daily);

    return {
      ok: true,
      tradingDate,
      phase: snapshotPhase,
      openTrades: Object.keys(state.open_trades).length,
      closedTrades: closed.trades.length,
      dailySnapshotPath: this.dailyPath(tradingDate),
    };
  }
}
