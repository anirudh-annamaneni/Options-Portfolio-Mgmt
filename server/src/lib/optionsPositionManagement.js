import fs from "node:fs";
import path from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEZONE = "America/Chicago";
const DEFAULT_STALE_MS = 15 * 60 * 1000;

const CLOSE_MISSING_CONFIRMATION_CYCLES = Math.max(
  1,
  Math.floor(Number(process.env.POSITION_CLOSE_MISSING_CONFIRMATION_CYCLES || 3))
);
const CLOSE_REQUIRE_SUCCESSFUL_FETCH = String(
  process.env.POSITION_CLOSE_CONFIRMATION_REQUIRE_SUCCESSFUL_FETCH || "true"
).toLowerCase() !== "false";
const CLOSE_ALLOW_MANUAL_OVERRIDE = String(
  process.env.POSITION_CLOSE_ALLOW_MANUAL_OVERRIDE || "true"
).toLowerCase() !== "false";
const BROKER_QUOTE_STALE_MS = Math.max(60_000, Number(process.env.BROKER_QUOTE_STALE_MS || DEFAULT_STALE_MS));
const UNDEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ = clamp(
  firstFinite(process.env.POSITION_UNDEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ, 0.05),
  0,
  1
);
const DEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ = clamp(
  firstFinite(process.env.POSITION_DEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ, 0.10),
  0,
  1
);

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
  MONITOR_PREPARE: "MONITOR_PREPARE",
});

export const POSITION_LIFECYCLE_STATUS = Object.freeze({
  OPEN: "OPEN",
  MISSING_UNCONFIRMED: "MISSING_UNCONFIRMED",
  MISSING_PENDING_CONFIRMATION: "MISSING_PENDING_CONFIRMATION",
  CLOSED_CONFIRMED: "CLOSED_CONFIRMED",
});

export const ENTRY_DATA_SOURCE = Object.freeze({
  BROKER_FILL_HISTORY: "BROKER_FILL_HISTORY",
  LIFECYCLE_FIRST_SEEN: "LIFECYCLE_FIRST_SEEN",
  CURRENT_POSITION_INFERRED: "CURRENT_POSITION_INFERRED",
  USER_ENTERED: "USER_ENTERED",
  UNKNOWN: "UNKNOWN",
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
  MONITOR_PREPARE: "Monitor / prepare action",
});

const ACTION_TYPES = new Set([
  "CLOSED",
  "ROLLED",
  "ADJUSTED_TESTED_SIDE",
  "REDUCED_RISK",
  "IGNORED",
  "SNOOZED",
  "MANUAL_OVERRIDE",
  "NOTE_ONLY",
]);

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

function normalizeRatio(value) {
  const n = toFinite(value);
  if (n === null) return null;
  return Math.abs(n) > 1.2 ? n / 100 : n;
}

function normalizeManagementState(value) {
  const normalized = String(value || "").toUpperCase();
  if (["GREEN_ON_PLAN", "AMBER_MONITOR", "RED_ADJUST", "NO_DATA"].includes(normalized)) return normalized;
  return normalized || "UNKNOWN";
}

function tierFromManagementState(state) {
  const normalized = normalizeManagementState(state);
  if (normalized === "RED_ADJUST") return "RED";
  if (normalized === "AMBER_MONITOR") return "YELLOW";
  if (normalized === "NO_DATA") return "NO_DATA";
  if (normalized === "GREEN_ON_PLAN") return "GREEN";
  return "UNKNOWN";
}

function actionVerbFromType(actionType) {
  const normalized = String(actionType || "").toUpperCase();
  if (normalized === "CLOSED") return "Closed";
  if (normalized === "ROLLED") return "Rolled";
  if (normalized === "ADJUSTED_TESTED_SIDE") return "Adjusted tested side";
  if (normalized === "REDUCED_RISK") return "Reduced risk";
  if (normalized === "IGNORED") return "Ignored";
  if (normalized === "SNOOZED") return "Snoozed";
  if (normalized === "MANUAL_OVERRIDE") return "Manual override";
  return "Note";
}

function legQuantity(leg = {}) {
  return Math.abs(firstFinite(leg.contracts, leg.quantity, leg.qty, leg["quantity"]) ?? 0);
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
  if (/P\d{5,}/.test(symbol)) return "PUT";
  if (/C\d{5,}/.test(symbol)) return "CALL";
  return "OPTION";
}

function legOpenValue(leg = {}) {
  const price = firstFinite(leg.average_open_price, leg.averageOpenPrice, leg.open_price, leg.openPrice, leg.average_price);
  if (price === null) return 0;
  const sign = legDirection(leg) === "SHORT" ? 1 : -1;
  return sign * price * legQuantity(leg) * legMultiplier(leg);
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
  const sign = legDirection(leg) === "SHORT" ? 1 : -1;
  return sign * price * legQuantity(leg) * legMultiplier(leg);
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
    position.view?.strategy_legs,
    position.view?.legs,
  ];
  for (const row of candidates) {
    if (Array.isArray(row) && row.length) return row;
  }
  return [];
}

function inferExpiration(position = {}, legs = []) {
  const direct = position.expiration_date || position.expirationDate || position.expires_at || position["expires-at"] || position.expiration_cycle || null;
  if (direct) return direct;
  const expiries = legs.map((leg) => leg.expiration_date || leg.expirationDate || leg.expires_at || leg["expires-at"]).filter(Boolean);
  return expiries.sort()[0] || null;
}

function inferEntryDate(position = {}, legs = []) {
  const direct = position.confirmed_entry_date || position.entry_date || position.entryDate || position.opened_at || position.openedAt || position.created_at || position["created-at"] || null;
  if (direct) return direct;
  const dates = legs.map((leg) => leg.created_at || leg["created-at"] || leg.opened_at || leg.openedAt).filter(Boolean).sort();
  return dates[0] || null;
}

function computePremium(position = {}, legs = [], lifecycleRecord = {}) {
  const lifecycleCredit = firstFinite(lifecycleRecord?.openingCreditDebit, lifecycleRecord?.totalCreditDebit);
  const openingCredit = firstFinite(
    lifecycleCredit,
    position.opening_credit_usd,
    position.openingCreditUsd,
    position.total_credit_usd,
    position.net_credit_usd,
    position.premium_collected_usd,
    position.premiumCollectedUsd,
    position.close_winner_signal?.max_profit_usd
  );
  const derivedOpeningCredit = legs.reduce((sum, leg) => sum + legOpenValue(leg), 0);
  const credit = openingCredit !== null ? openingCredit : (Number.isFinite(derivedOpeningCredit) && derivedOpeningCredit !== 0 ? derivedOpeningCredit : null);

  const currentClose = firstFinite(
    position.current_mark_to_close_usd,
    position.currentMarkToCloseUsd,
    position.current_close_value_usd,
    position.currentCloseValueUsd,
    position.current_market_value_usd,
    position.market_value_usd,
    position.close_winner_signal?.current_mark_to_close_usd
  );
  const derivedClose = legs.reduce((sum, leg) => sum + legCurrentCloseValue(leg), 0);
  const markToClose = currentClose !== null ? Math.abs(currentClose) : (derivedClose !== 0 ? Math.abs(derivedClose) : null);

  const directPnl = firstFinite(position.unrealized_pnl_usd, position.unrealizedPnlUsd, position.current_pnl_usd, position.currentPnlUsd, position.close_winner_signal?.current_pnl_usd);
  const pnl = directPnl !== null ? directPnl : (credit !== null && credit > 0 && markToClose !== null ? credit - markToClose : null);
  const pct = credit !== null && credit > 0 && pnl !== null ? pnl / credit : firstFinite(position.close_winner_signal?.profit_pct);
  const captured = credit !== null && credit > 0 && markToClose !== null ? Math.max(0, credit - markToClose) : null;
  const harvestPercent = credit !== null && credit > 0 && captured !== null ? clamp(captured / credit, 0, 1.25) : firstFinite(position.theta_harvest?.harvestPercent, position.harvest_percent);

  return {
    openingCredit: credit,
    currentMarkToClose: markToClose,
    capturedPremium: captured,
    remainingPremium: markToClose,
    unrealizedPnl: pnl,
    profitPctOfMax: pct,
    harvestPercent,
    openingCreditSource: lifecycleCredit !== null ? "LIFECYCLE_STORE" : (openingCredit !== null ? "STRATEGY_ROW" : (derivedOpeningCredit !== 0 ? "DERIVED_LEGS" : "UNKNOWN")),
    currentMarkSource: currentClose !== null ? "STRATEGY_ROW" : (derivedClose !== 0 ? "DERIVED_LEGS" : "UNKNOWN"),
  };
}

function buildCapitalEfficiencyMap(report = {}) {
  const map = new Map();
  const rows = Array.isArray(report?.capitalEfficiency?.positions) ? report.capitalEfficiency.positions : [];
  for (const row of rows) {
    const key = String(row?.position_key || row?.positionKey || "").trim();
    if (key) map.set(key, row);
  }
  return map;
}

function positionKeyFor(position = {}, ticker = {}, normalizedLegs = [], index = 0) {
  const symbol = String(position.underlying_symbol || position.underlyingSymbol || ticker.symbol || position.symbol || "UNKNOWN").toUpperCase().trim();
  const structure = normalizeStrategy(position.strategy_type || position.structure || position.strategy || position.strategy_label);
  const expirationDate = inferExpiration(position, normalizedLegs);
  return String(
    position.position_key ||
    position.positionKey ||
    position.position_id ||
    position.strategy_group_id ||
    position.view?.position_id ||
    `${symbol}|${structure}|${expirationDate || "NO_EXP"}|${normalizedLegs.map((leg) => `${leg.quantityDirection}:${leg.optionType}:${leg.strike}:${leg.expirationDate}`).join("~") || index}`
  ).trim();
}

function resolveEntryData(position = {}, expirationDate, currentDte, lifecycleRecord = {}) {
  const firstSeenAt = lifecycleRecord?.firstSeenAt || null;
  const confirmedEntryDate = position.confirmed_entry_date || lifecycleRecord?.confirmedEntryDate || null;
  const inferredEntryDate = lifecycleRecord?.inferredEntryDate || position.inferred_entry_date || inferEntryDate(position, getLegs(position)) || firstSeenAt || null;
  const entryDateSource = position.entry_date_source || lifecycleRecord?.entryDateSource || (confirmedEntryDate ? ENTRY_DATA_SOURCE.BROKER_FILL_HISTORY : (firstSeenAt ? ENTRY_DATA_SOURCE.LIFECYCLE_FIRST_SEEN : ENTRY_DATA_SOURCE.CURRENT_POSITION_INFERRED));

  const explicitSource = String(position.dte_at_entry_source || position.entry_dte_source || lifecycleRecord?.dteAtEntrySource || "").toUpperCase();
  const confirmedDte = firstFinite(position.confirmed_dte_at_entry, lifecycleRecord?.confirmedDteAtEntry);
  const lifecycleInferredDte = firstFinite(lifecycleRecord?.inferredDteAtEntry);
  const positionEntryDte = firstFinite(position.entry_dte, position.dte_at_entry, position.dteAtEntry);
  let inferredDte = lifecycleInferredDte;
  let dteSource = lifecycleRecord?.dteAtEntrySource || ENTRY_DATA_SOURCE.UNKNOWN;

  if (confirmedDte !== null) {
    dteSource = explicitSource || ENTRY_DATA_SOURCE.BROKER_FILL_HISTORY;
  } else if (lifecycleInferredDte !== null) {
    dteSource = lifecycleRecord?.dteAtEntrySource || ENTRY_DATA_SOURCE.LIFECYCLE_FIRST_SEEN;
  } else if (positionEntryDte !== null) {
    inferredDte = positionEntryDte;
    dteSource = explicitSource || ENTRY_DATA_SOURCE.CURRENT_POSITION_INFERRED;
  } else if (firstSeenAt && expirationDate) {
    inferredDte = daysBetween(firstSeenAt, expirationDate);
    dteSource = ENTRY_DATA_SOURCE.LIFECYCLE_FIRST_SEEN;
  }

  const dteAtEntry = confirmedDte ?? inferredDte;
  return {
    firstSeenAt,
    confirmedEntryDate,
    inferredEntryDate,
    entryDateSource,
    confirmedDteAtEntry: confirmedDte,
    inferredDteAtEntry: inferredDte,
    dteAtEntry,
    dteAtEntrySource: dteAtEntry === null ? ENTRY_DATA_SOURCE.UNKNOWN : dteSource,
    openingCreditDebitSource: lifecycleRecord?.openingCreditDebitSource || position.opening_credit_debit_source || null,
    originalLegsSource: lifecycleRecord?.originalLegsSource || position.original_legs_source || null,
    currentDte,
  };
}

function isOptionStrategyPosition(position = {}) {
  const structure = normalizeStrategy(position?.structure || position?.strategy_type || position?.strategy || "");
  if (!structure || structure === "equity" || structure === "long_stock") return false;
  const instrumentType = String(position?.instrument_type || position?.instrumentType || position?.["instrument-type"] || "").toLowerCase();
  if (instrumentType === "equity") return false;
  return true;
}

function isSuccessfulFullBrokerFetch(report = {}) {
  const mode = String(report?.mode || report?.meta?.mode || report?.source || "live").toLowerCase();
  const fetchState = String(report?.fetchState || report?.fetch_state || report?.meta?.fetchState || report?.meta?.fetch_state || "OK").toUpperCase();
  const source = String(report?.source || report?.meta?.source || "").toLowerCase();
  const missing = new Set([
    ...(Array.isArray(report?.missing_sections) ? report.missing_sections : []),
    ...(Array.isArray(report?.data_quality?.missing_sections) ? report.data_quality.missing_sections : []),
  ].map((item) => String(item || "").toLowerCase()));
  const errors = [
    ...(Array.isArray(report?.errors) ? report.errors : []),
    ...(Array.isArray(report?.data_quality?.errors) ? report.data_quality.errors : []),
  ].map((item) => String(item || "").toLowerCase());
  const hasAuthError = errors.some((item) => item.includes("auth") || item.includes("credential") || item.includes("token"));
  const accountResolved = Boolean(
    report?.account?.account_number ||
    report?.account?.accountNumber ||
    report?.account_number ||
    report?.["account-number"]
  );
  return mode !== "demo" &&
    source !== "idle" &&
    fetchState !== "FAILED" &&
    fetchState !== "IDLE" &&
    !report?.partial &&
    !missing.has("positions") &&
    !hasAuthError &&
    accountResolved;
}

function normalizeManagedPosition(position = {}, ticker = {}, report = {}, index = 0, context = {}) {
  const rawLegs = getLegs(position);
  const normalizedLegs = rawLegs.map(normalizeLeg);
  const positionKey = positionKeyFor(position, ticker, normalizedLegs, index);
  const lifecycleRecord = context.lifecycleState?.open_trades?.[positionKey] || null;
  const capEff = context.capitalEfficiencyByKey?.get(positionKey) || position.capital_efficiency || null;
  const symbol = String(position.underlying_symbol || position.underlyingSymbol || ticker.symbol || position.symbol || "UNKNOWN").toUpperCase().trim();
  const strategyType = normalizeStrategy(position.strategy_type || position.structure || position.strategy || position.strategy_label);
  const strategyLabel = String(position.strategy_label || position.strategyLabel || titleStrategy(strategyType)).trim();
  const expirationDate = inferExpiration(position, rawLegs);
  const currentDte = firstFinite(position.dte, position.current_dte, position.currentDte, daysBetween(new Date(), expirationDate));
  const managementState = normalizeManagementState(position.management_state || position.managementState || position.view?.management_state);
  const managementTier = String(position.management_tier || position.managementTier || position.view?.management_tier || tierFromManagementState(managementState)).toUpperCase();
  const closeWinnerStatus = String(position.close_winner_signal?.status || position.closeWinnerSignal?.status || "NONE").toUpperCase();
  const premium = computePremium(position, rawLegs, lifecycleRecord || {});
  const entry = resolveEntryData(position, expirationDate, currentDte, lifecycleRecord || {});
  const bpr = firstFinite(position.bpr_usd, position.buying_power_used_usd, position.buyingPowerUsedUsd, position.bpr, ticker.ticker_bpr_usd);
  const totalBpr = firstFinite(report?.portfolio?.metrics?.total_bpr_usd, report?.portfolio?.bpr_used_usd, report?.account?.option_bp_used_usd);
  const bprPctOfPortfolio = bpr !== null && totalBpr !== null && totalBpr > 0
    ? bpr / totalBpr
    : firstFinite(position.bpr_share, position.bpr_pct_of_option_bp_used);
  const netLiq = firstFinite(report?.account?.net_liq_usd, report?.portfolio?.metrics?.net_liq_usd);
  const bprPctOfNetLiq = bpr !== null && netLiq !== null && netLiq > 0 ? bpr / netLiq : null;
  const riskDefined = Boolean(position.risk_defined ?? position.riskDefined);

  return {
    positionKey,
    underlyingSymbol: symbol,
    strategyType,
    strategyLabel,
    thesisLabel: String(position.thesis_label || position.bias || position.thesisLabel || "").trim() || null,
    currentDte: currentDte === null ? null : Math.round(currentDte),
    expirationDate,
    entryDate: entry.confirmedEntryDate || entry.inferredEntryDate,
    entry,
    legs: normalizedLegs,
    rawPosition: position,
    managementState,
    managementTier,
    actionUrgency: String(position.action_urgency || position.managementUrgency || "NONE").toUpperCase(),
    closeWinnerStatus,
    closeWinnerSignal: position.close_winner_signal || null,
    capitalEfficiencyGrade: String(capEff?.grade || capEff?.efficiencyTier || "").toUpperCase() || null,
    capitalEfficiency: capEff,
    statusReason: String(position.status_reason || position.statusReason || "").trim(),
    nextAction: String(position.next_action || position.nextAction || "").trim(),
    greenRecovery: String(position.green_recovery || "").trim(),
    premium,
    totalCreditDebit: premium.openingCredit,
    currentMarketValue: premium.currentMarkToClose,
    unrealizedPnl: premium.unrealizedPnl,
    realizedPnl: firstFinite(position.realized_pnl_usd, position.realizedPnlUsd, position.realized_today, position["realized-today"]),
    plPctOfMaxProfit: premium.profitPctOfMax,
    positionDelta: firstFinite(position.delta_exposure, position.position_delta, position.delta),
    positionTheta: firstFinite(position.theta_exposure, position.position_theta, position.theta),
    positionGamma: firstFinite(position.gamma_exposure, position.position_gamma, position.gamma),
    positionVega: firstFinite(position.vega_exposure, position.position_vega, position.vega),
    betaWeightedDelta: firstFinite(position.beta_weighted_delta, position.betaWeightedDelta),
    probabilityOfProfit: firstFinite(position.probability_of_profit, position.pop, position.pop_proxy),
    probabilityITM: firstFinite(position.probability_itm, position.probabilityITM),
    touchProbability: normalizeRatio(firstFinite(position.touch_probability, position.touchProbability, position.touch)),
    shortStrikeAbsDeltaMax: normalizeRatio(firstFinite(position.short_strike_abs_delta_max, position.shortStrikeAbsDeltaMax)),
    buyingPowerUsed: bpr,
    bprPctOfPortfolio,
    bprPctOfNetLiq,
    riskDefined,
    maxRisk: firstFinite(position.max_risk_usd, position.maxRiskUsd, position.max_loss_usd, position.maxLossUsd),
    quoteUpdatedAt: position.quote_updated_at || position.quoteUpdatedAt || position.market_data_updated_at || position.marketDataUpdatedAt || null,
    stale: Boolean(position.quote_stale || position.data_stale || position.stale || position.broker_data_stale),
    sourceSignals: [],
  };
}

function hasMissingGreeks(model = {}) {
  const values = [model.positionDelta, model.positionTheta, model.positionGamma, model.positionVega];
  return values.every((value) => {
    const n = toFinite(value);
    return n === null || Math.abs(n) <= 0.000001;
  });
}

function hasCriticalDataUnavailable(model = {}, { profitDecisionRequired = false } = {}) {
  const reasons = [];
  if (model.managementState === "NO_DATA") reasons.push("Existing strategy row is in NO_DATA state.");
  if (!Array.isArray(model.legs) || !model.legs.length) reasons.push("Strategy legs are missing.");
  if (model.currentDte === null) reasons.push("Current DTE is missing.");
  if (hasMissingGreeks(model)) reasons.push("All option greeks are zero or unavailable.");
  if (model.buyingPowerUsed === null && !Boolean(model.rawPosition?.risk_defined)) reasons.push("BPR is missing for an undefined-risk strategy.");
  if (profitDecisionRequired && model.premium?.currentMarkToClose === null) reasons.push("Current close value is missing for profit-capture evaluation.");
  return reasons;
}

function staleReasons(model = {}, now = new Date()) {
  const reasons = [];
  if (model.stale) reasons.push("Broker quote data is marked stale.");
  const updatedAt = parseDate(model.quoteUpdatedAt);
  const nowDate = now instanceof Date ? now : new Date(now);
  if (updatedAt && !Number.isNaN(nowDate.getTime()) && nowDate.getTime() - updatedAt.getTime() > BROKER_QUOTE_STALE_MS) {
    reasons.push(`Broker quote is older than ${Math.round(BROKER_QUOTE_STALE_MS / 60000)} minutes.`);
  }
  return reasons;
}

function pushSignal(signals, source, field, value, rule = null) {
  signals.push({ source, field, value, rule });
}

function positionHealthBand(score) {
  if (score === null || score === undefined) return "Data unavailable";
  if (score >= 85) return "Healthy";
  if (score >= 70) return "Hold / monitor";
  if (score >= 50) return "Adjustment candidate";
  return "Reduce risk candidate";
}

function computePositionHealth(model = {}) {
  const dataReasons = hasCriticalDataUnavailable(model, { profitDecisionRequired: false });
  if (dataReasons.length) {
    return {
      score: null,
      band: "Data unavailable",
      drivers: dataReasons.slice(0, 3),
    };
  }

  let score = 100;
  const drivers = [];
  const dte = model.currentDte;
  if (dte !== null) {
    if (dte <= 7) {
      score -= 24;
      drivers.push("DTE inside 7-day gamma window");
    } else if (dte <= 14) {
      score -= 16;
      drivers.push("DTE inside 14-day gamma window");
    } else if (dte <= 21) {
      score -= 10;
      drivers.push("Inside 21 DTE management window");
    }
  }

  const touch = model.touchProbability;
  if (touch !== null) {
    if (touch >= 0.65) {
      score -= dte !== null && dte <= 21 ? 22 : dte !== null && dte <= 30 ? 13 : 7;
      drivers.push(`Touch probability ${Math.round(touch * 100)}%`);
    } else if (touch >= 0.45) {
      score -= 13;
      drivers.push(`Touch probability ${Math.round(touch * 100)}%`);
    } else if (touch >= 0.35) {
      score -= 7;
      drivers.push(`Touch probability ${Math.round(touch * 100)}%`);
    }
  }

  const shortDelta = model.shortStrikeAbsDeltaMax;
  if (shortDelta !== null) {
    if (shortDelta >= 0.45) {
      score -= 18;
      drivers.push(`Short strike delta ${round(shortDelta, 2)}`);
    } else if (shortDelta >= 0.3) {
      score -= dte !== null && dte <= 21 ? 10 : 5;
      drivers.push(`Short strike delta ${round(shortDelta, 2)}`);
    }
  }

  const bprPctOfNetLiq = model.bprPctOfNetLiq;
  const bprLimitPct = model.riskDefined
    ? DEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ
    : UNDEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ;
  if (bprPctOfNetLiq !== null) {
    if (bprPctOfNetLiq >= bprLimitPct) {
      score -= 20;
      drivers.push(`BPR is ${(bprPctOfNetLiq * 100).toFixed(1)}% of net liquidity`);
    } else if (bprPctOfNetLiq >= bprLimitPct * 0.8) {
      score -= 10;
      drivers.push(`BPR is ${(bprPctOfNetLiq * 100).toFixed(1)}% of net liquidity`);
    }
  }

  const harvest = model.premium?.harvestPercent;
  if (harvest !== null && harvest >= 0.5) {
    score -= harvest >= 0.75 ? 10 : 6;
    drivers.push(`${Math.round(harvest * 100)}% premium harvested`);
  }

  const gammaAbs = Math.abs(model.positionGamma ?? 0);
  const thetaAbs = Math.abs(model.positionTheta ?? 0);
  if (dte !== null && dte <= 14 && gammaAbs > 0 && thetaAbs > 0 && gammaAbs / Math.max(thetaAbs, 1) >= 0.08) {
    score -= 12;
    drivers.push("Gamma rising relative to theta");
  }

  if (model.managementState === "RED_ADJUST") {
    score -= 25;
    drivers.push("Existing strategy state is Adjust");
  } else if (model.managementState === "AMBER_MONITOR") {
    score -= 10;
    drivers.push("Existing strategy state is Monitor");
  }

  const finalScore = Math.round(clamp(score, 0, 100));
  return {
    score: finalScore,
    band: positionHealthBand(finalScore),
    drivers: drivers.length ? drivers.slice(0, 4) : ["No mechanical risk trigger is active"],
  };
}

function recommendationFromDecision(decision = {}, model = {}) {
  const verdict = decision.verdict;
  if (verdict === OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE || decision.status === "GREY") return "MONITOR";
  if (verdict === OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT || verdict === OPTION_MANAGEMENT_VERDICTS.EXPIRED_OR_CLOSED) return "CLOSE";
  if (
    verdict === OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK ||
    verdict === OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS ||
    verdict === OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE
  ) {
    return "ADJUST";
  }
  if (verdict === OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE || verdict === OPTION_MANAGEMENT_VERDICTS.MONITOR_PREPARE) return "MONITOR";
  if (model.managementState === "AMBER_MONITOR") return "MONITOR";
  if (model.managementState === "RED_ADJUST") return "ADJUST";
  return "HOLD";
}

function confidenceFromDecision(decision = {}, health = {}) {
  const verdict = decision.verdict;
  if (verdict === OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE) return 35;
  if (decision.ruleId === "BROKER_DATA_STALE") return 40;
  if (verdict === OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS || verdict === OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK) return 90;
  if (verdict === OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT) return 88;
  if (verdict === OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE) return String(decision.entryDteSource || "").includes("INFERRED") ? 70 : 85;
  if (verdict === OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE) return 78;
  if (health?.score === null) return 35;
  return clamp(Math.round(70 + ((health.score || 0) / 100) * 20), 55, 92);
}

function riskLevelFromDecision(decision = {}, health = {}) {
  if (decision.status === "RED") return "HIGH";
  if (decision.status === "YELLOW") return "MEDIUM";
  if (decision.status === "GREY") return "INFO";
  if (health?.score !== null && health?.score < 50) return "HIGH";
  if (health?.score !== null && health?.score < 70) return "MEDIUM";
  return "LOW";
}

function deadlineFromDecision(decision = {}, recommendation = "HOLD") {
  const urgency = String(decision.urgency || "").toUpperCase();
  if (urgency === "NOW") return "Today before entering any new risk";
  if (urgency === "SOON") return recommendation === "CLOSE" ? "This trading session" : "Before the next trading session";
  if (urgency === "INFO") return "After broker data is refreshed";
  return "No action deadline";
}

function quantitativeReasons(model = {}, health = {}) {
  const out = [];
  if (model.currentDte !== null) out.push(`${Math.round(model.currentDte)} DTE`);
  if (model.premium?.harvestPercent !== null) out.push(`${Math.round(model.premium.harvestPercent * 100)}% premium harvested`);
  if (model.premium?.openingCredit !== null && model.premium?.currentMarkToClose !== null) {
    out.push(`Credit $${round(model.premium.openingCredit, 0)} vs close $${round(model.premium.currentMarkToClose, 0)}`);
  }
  if (model.touchProbability !== null) out.push(`Touch ${Math.round(model.touchProbability * 100)}%`);
  if (model.shortStrikeAbsDeltaMax !== null) out.push(`Short Δ ${round(model.shortStrikeAbsDeltaMax, 2)}`);
  if (model.positionDelta !== null) out.push(`Position Δ ${round(model.positionDelta, 1)}`);
  if (model.positionTheta !== null) out.push(`Theta/day ${round(model.positionTheta, 1)}`);
  if (model.buyingPowerUsed !== null) out.push(`BPR $${round(model.buyingPowerUsed, 0)}`);
  if (health?.score !== null && health?.score !== undefined) out.push(`Health ${health.score}/100`);
  return out;
}

function makeDecision(model, partial) {
  const verdict = partial.verdict || OPTION_MANAGEMENT_VERDICTS.HOLD;
  const actionVerdicts = new Set([
    OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT,
    OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE,
    OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE,
    OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK,
    OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS,
    OPTION_MANAGEMENT_VERDICTS.EXPIRED_OR_CLOSED,
    OPTION_MANAGEMENT_VERDICTS.MONITOR_PREPARE,
  ]);
  const status = partial.status || (
    verdict === OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE ? "GREY" :
      verdict === OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK || verdict === OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS ? "RED" :
        actionVerdicts.has(verdict) ? "YELLOW" : "GREEN"
  );
  const base = {
    positionKey: model.positionKey,
    symbol: model.underlyingSymbol,
    strategyType: model.strategyType,
    strategyLabel: model.strategyLabel,
    thesisLabel: model.thesisLabel,
    currentDte: model.currentDte,
    managementState: model.managementState,
    managementTier: model.managementTier,
    closeWinnerStatus: model.closeWinnerStatus,
    capitalEfficiencyGrade: model.capitalEfficiencyGrade,
    verdict,
    verdictLabel: VERDICT_COPY[verdict] || titleStrategy(verdict),
    status,
    urgency: partial.urgency || (status === "RED" ? "NOW" : status === "YELLOW" ? "SOON" : status === "GREY" ? "INFO" : "NONE"),
    ruleId: partial.ruleId || "NO_CHANGE_NEEDED",
    reason: partial.reason || "No mechanical management rule is currently triggered.",
    recommendedAction: partial.recommendedAction || "Hold and continue daily monitoring.",
    sourceSignals: partial.sourceSignals || model.sourceSignals || [],
    requiresAction: ![OPTION_MANAGEMENT_VERDICTS.HOLD, OPTION_MANAGEMENT_VERDICTS.AVOID_ACTION, OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE].includes(verdict),
    acknowledged: partial.acknowledged || false,
    snoozedUntil: partial.snoozedUntil || null,
    entryDte: model.entry?.dteAtEntry ?? null,
    entryDteSource: model.entry?.dteAtEntrySource || ENTRY_DATA_SOURCE.UNKNOWN,
    entryDate: model.entryDate,
    expirationDate: model.expirationDate,
    legs: model.legs,
    premium: {
      openingCredit: round(model.premium?.openingCredit, 2),
      currentMarkToClose: round(model.premium?.currentMarkToClose, 2),
      capturedPremium: round(model.premium?.capturedPremium, 2),
      remainingPremium: round(model.premium?.remainingPremium, 2),
      harvestPercent: round(model.premium?.harvestPercent, 4),
      openingCreditSource: model.premium?.openingCreditSource || "UNKNOWN",
      currentMarkSource: model.premium?.currentMarkSource || "UNKNOWN",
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
      bprPctOfNetLiq: round(model.bprPctOfNetLiq, 4),
      bprLimitPctOfNetLiq: model.riskDefined
        ? DEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ
        : UNDEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ,
      riskDefined: model.riskDefined,
      maxRisk: round(model.maxRisk, 2),
      shortStrikeAbsDeltaMax: round(model.shortStrikeAbsDeltaMax, 4),
    },
  };
  const health = computePositionHealth(model);
  const recommendation = recommendationFromDecision(base, model);
  const confidenceScore = confidenceFromDecision(base, health);
  return {
    ...base,
    recommendation,
    recommendationLabel: recommendation,
    confidenceScore,
    quantitativeReasons: quantitativeReasons(model, health),
    requiredUserAction: base.recommendedAction,
    riskLevel: riskLevelFromDecision(base, health),
    recommendedActionDeadline: deadlineFromDecision(base, recommendation),
    positionHealthScore: health.score,
    positionHealthBand: health.band,
    positionHealthDrivers: health.drivers,
    auditTrail: {
      ruleId: base.ruleId,
      verdict: base.verdict,
      recommendation,
      sourceSignals: base.sourceSignals,
    },
  };
}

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

function evaluateDailyChecklist(model = {}, context = {}) {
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
      recommendedAction: "Close now. You captured 50% of max profit. Remaining reward is smaller than remaining tail risk.",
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
  if (testedStrategy && ((model.touchProbability !== null && model.touchProbability >= 0.45) || (model.shortStrikeAbsDeltaMax !== null && model.shortStrikeAbsDeltaMax >= 0.3))) {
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

  const absDelta = Math.abs(model.positionDelta ?? 0);
  if (absDelta >= 40) {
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

  if ((model.premium?.openingCredit ?? 0) > 0 && model.unrealizedPnl !== null && model.unrealizedPnl <= -model.premium.openingCredit) {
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

function extractModels(report = {}, context = {}) {
  const tickers = Array.isArray(report?.tickers) ? report.tickers : [];
  const models = [];
  tickers.forEach((ticker) => {
    const positions = Array.isArray(ticker?.positions) ? ticker.positions : [];
    positions.forEach((position, index) => {
      if (!position || !isOptionStrategyPosition(position)) return;
      models.push(normalizeManagedPosition(position, ticker, report, index, context));
    });
  });
  return models;
}

function computeDisciplineScore(items = [], managementState = {}) {
  let score = 100;
  const penalties = [];
  const credits = [];
  let recommendationsFollowed = 0;
  let overrides = 0;
  let ignored = 0;
  let snoozed = 0;
  const controls = managementState?.position_controls && typeof managementState.position_controls === "object"
    ? managementState.position_controls
    : {};

  for (const item of items) {
    const control = controls[item.positionKey] || {};
    const actionType = String(control.last_action_type || "").toUpperCase();
    if (actionType === "CLOSED" || actionType === "ROLLED" || actionType === "REDUCED_RISK" || actionType === "ADJUSTED_TESTED_SIDE") {
      recommendationsFollowed += 1;
      credits.push(`${item.symbol}: action recorded`);
    }
    if (actionType === "IGNORED") ignored += 1;
    if (actionType === "SNOOZED") snoozed += 1;
    if (actionType === "MANUAL_OVERRIDE") {
      overrides += 1;
      if (!String(control.last_action_note || "").trim()) {
        score -= 8;
        penalties.push(`${item.symbol}: manual override missing reason`);
      }
    }

    if (!item.requiresAction || item.urgency === "INFO") continue;
    if (actionType === "CLOSED" || actionType === "ROLLED" || actionType === "REDUCED_RISK" || actionType === "ADJUSTED_TESTED_SIDE") {
      score += 2;
      continue;
    }
    if (item.verdict === OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT) {
      score -= 10;
      penalties.push(`${item.symbol}: 50% close recommendation open`);
    } else if (item.verdict === OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE) {
      score -= 12;
      penalties.push(`${item.symbol}: 21 DTE management recommendation open`);
    } else if (item.verdict === OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS || item.verdict === OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK) {
      score -= 15;
      penalties.push(`${item.symbol}: risk-reduction recommendation open`);
    } else if (item.verdict === OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE) {
      score -= 8;
      penalties.push(`${item.symbol}: tested-side adjustment recommendation open`);
    }
  }

  score -= ignored * 3;
  score -= snoozed * 2;
  const finalScore = Math.round(clamp(score, 0, 100));
  const label = finalScore >= 90 ? "Excellent discipline" : finalScore >= 75 ? "Good discipline" : finalScore >= 60 ? "Needs attention" : "Rule drift";
  return {
    score: finalScore,
    label,
    penalties: penalties.slice(0, 6),
    credits: credits.slice(0, 6),
    recommendationsFollowed,
    overrides,
    ignored,
    snoozed,
  };
}

export function buildDailyActionItems(report = {}, { now = new Date(), timezone = DEFAULT_TIMEZONE, lifecycleState = null, managementState = null } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const generatedAt = nowDate.toISOString();
  const tradingDate = ymdInTimezone(nowDate, timezone);
  const context = {
    now: nowDate,
    timezone,
    lifecycleState: lifecycleState || { open_trades: {} },
    managementState: managementState || { position_controls: {} },
    capitalEfficiencyByKey: buildCapitalEfficiencyMap(report),
  };
  const models = extractModels(report, context);
  const items = models.map((model) => evaluateDailyChecklist(model, context)).sort((a, b) => {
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
  const recommendations = items.reduce((acc, item) => {
    const key = String(item.recommendation || "HOLD").toLowerCase();
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
  const discipline = computeDisciplineScore(items, context.managementState);
  const actionRequired = items.filter((item) => item.requiresAction && item.urgency !== "INFO").length;
  return {
    version: "2.0.0",
    generatedAt,
    tradingDate,
    timezone,
    objective: "For today, here are the positions that need action, why they need action, and what mechanical rule triggered the recommendation.",
    dailyReviewMessage: actionRequired > 0
      ? "For today, these positions have mechanical action items. Follow the triggered rule, not emotion."
      : "No action today. Continue holding.",
    summary: {
      total: items.length,
      actionRequired,
      hold: (countByVerdict[OPTION_MANAGEMENT_VERDICTS.HOLD] || 0) + (countByVerdict[OPTION_MANAGEMENT_VERDICTS.AVOID_ACTION] || 0),
      closeAt50Profit: countByVerdict[OPTION_MANAGEMENT_VERDICTS.CLOSE_50_PROFIT] || 0,
      manage21Dte: countByVerdict[OPTION_MANAGEMENT_VERDICTS.MANAGE_21_DTE] || 0,
      adjustTestedSide: countByVerdict[OPTION_MANAGEMENT_VERDICTS.ADJUST_TESTED_SIDE] || 0,
      reduceRisk: countByVerdict[OPTION_MANAGEMENT_VERDICTS.REDUCE_RISK] || 0,
      warnings: countByVerdict[OPTION_MANAGEMENT_VERDICTS.WARNING_RISK_LIMITS] || 0,
      dataUnavailable: countByVerdict[OPTION_MANAGEMENT_VERDICTS.DATA_UNAVAILABLE] || 0,
      recommendations,
      disciplineScore: discipline.score,
      disciplineLabel: discipline.label,
    },
    discipline,
    items,
    actionItems: items.filter((item) => item.requiresAction && item.urgency !== "INFO"),
    holdItems: items.filter((item) => !item.requiresAction || item.urgency === "INFO"),
    dataModel: {
      positionIdentity: ["positionKey", "symbol", "strategyType", "strategyLabel"],
      sourceOfTruth: ["report.tickers[*].positions[*]", "close_winner_signal", "capitalEfficiency", "management_state"],
      lifecycleFields: ["dailySnapshots", "managementHistory", "closedTrades", "missingConfirmation", "actionHistory"],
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
    sourceSignals: item.sourceSignals || [],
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

function defaultLifecycleState() {
  return {
    version: "2.0.0",
    updated_at: null,
    open_trades: {},
  };
}

function defaultClosedTrades() {
  return {
    version: "2.0.0",
    updated_at: null,
    trades: [],
  };
}

function defaultManagementState() {
  return {
    version: "2.0.0",
    updated_at: null,
    position_controls: {},
    last_verdict_by_position: {},
    risk_state_memory: {},
  };
}

function closeTradeRecordFromState(trade = {}, timestamp, method, overrides = {}) {
  const openedAt = trade.confirmedEntryDate || trade.inferredEntryDate || trade.firstSeenAt || trade.entryDate || null;
  const openedMs = openedAt ? Date.parse(openedAt) : NaN;
  const closedMs = Date.parse(timestamp);
  return {
    positionKey: trade.positionKey,
    symbol: trade.underlyingSymbol,
    strategyType: trade.strategyType,
    strategyLabel: trade.strategyLabel,
    openedAt,
    closedAt: timestamp,
    closeDetectionMethod: method,
    finalKnownSnapshot: trade.lastSnapshot || null,
    managementHistory: trade.management_history || [],
    realizedPnl: overrides.realizedPnl ?? trade.realizedPnlAfterClose ?? trade.realizedPnl ?? null,
    realizedPnlPct: overrides.realizedPnlPct ?? trade.plPctOfMaxProfit ?? null,
    totalCreditDebit: trade.openingCreditDebit ?? trade.totalCreditDebit ?? null,
    daysHeld: Number.isFinite(openedMs) && Number.isFinite(closedMs) ? Math.max(0, Math.ceil((closedMs - openedMs) / DAY_MS)) : null,
    exitReason: overrides.exitReason || trade.exitReason || "Position close confirmed.",
    closeConfidence: overrides.closeConfidence || "HIGH",
  };
}

export class PositionLifecycleStore {
  constructor({ rootDir, timezone = DEFAULT_TIMEZONE, logger = console, closeMissingConfirmationCycles = CLOSE_MISSING_CONFIRMATION_CYCLES } = {}) {
    this.rootDir = rootDir || path.resolve(process.cwd(), "data/options-position-management");
    this.timezone = timezone;
    this.logger = logger;
    this.closeMissingConfirmationCycles = closeMissingConfirmationCycles;
  }

  get statePath() { return path.join(this.rootDir, "position_lifecycle.json"); }
  get closedTradesPath() { return path.join(this.rootDir, "closed_trades.json"); }
  get managementStatePath() { return path.join(this.rootDir, "management_state.json"); }
  dailyPath(tradingDate) { return path.join(this.rootDir, "daily_snapshots", `${tradingDate}.json`); }

  readState() { return safeReadJson(this.statePath, defaultLifecycleState()); }
  readClosedTrades() { return safeReadJson(this.closedTradesPath, defaultClosedTrades()); }
  readManagementState() { return safeReadJson(this.managementStatePath, defaultManagementState()); }
  readDailySnapshot(tradingDate) {
    return safeReadJson(this.dailyPath(tradingDate), {
      version: "2.0.0",
      trading_date: tradingDate,
      updated_at: null,
      snapshots_by_position: {},
      actions: [],
    });
  }

  writeState(state) { safeWriteJson(this.statePath, state); }
  writeClosedTrades(closed) { safeWriteJson(this.closedTradesPath, closed); }
  writeManagementState(state) { safeWriteJson(this.managementStatePath, state); }

  record(report = {}, dailyActionItems = {}, { now = new Date(), source = "live", phase = null } = {}) {
    const timestamp = (now instanceof Date ? now : new Date(now)).toISOString();
    const tradingDate = dailyActionItems.tradingDate || ymdInTimezone(now, this.timezone);
    const snapshotPhase = phase || deriveSnapshotPhase(now, this.timezone);
    const items = Array.isArray(dailyActionItems.items) ? dailyActionItems.items : [];
    const reportMode = String(report?.mode || report?.meta?.mode || "").toLowerCase();
    const reportSource = String(source || report?.source || report?.meta?.source || "").toLowerCase();
    if (reportMode === "demo" || reportSource === "demo" || reportSource === "idle") {
      return {
        ok: true,
        skipped: true,
        reason: "Lifecycle persistence is disabled for demo/idle reports.",
        tradingDate,
        phase: snapshotPhase,
        successfulFullFetch: false,
        openTrades: Object.keys(this.readState().open_trades || {}).length,
        closedTrades: (this.readClosedTrades().trades || []).length,
      };
    }
    const successfulFullFetch = isSuccessfulFullBrokerFetch({ ...report, source });

    const state = this.readState();
    state.open_trades = state.open_trades && typeof state.open_trades === "object" ? state.open_trades : {};
    const closed = this.readClosedTrades();
    closed.trades = Array.isArray(closed.trades) ? closed.trades : [];
    const closedKeys = new Set(closed.trades.map((trade) => String(trade.positionKey || "")));
    const activeKeys = new Set(items.map((item) => item.positionKey).filter(Boolean));

    for (const item of items) {
      if (!item.positionKey || closedKeys.has(item.positionKey)) continue;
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
          sourceSignals: item.sourceSignals || [],
          actionTaken: null,
        });
      }
      const firstSeenAt = existing?.firstSeenAt || timestamp;
      const entrySource = item.entryDteSource || existing?.dteAtEntrySource || ENTRY_DATA_SOURCE.UNKNOWN;
      state.open_trades[item.positionKey] = {
        ...(existing || {}),
        status: POSITION_LIFECYCLE_STATUS.OPEN,
        positionKey: item.positionKey,
        underlyingSymbol: item.symbol,
        strategyType: item.strategyType,
        strategyLabel: item.strategyLabel,
        thesisLabel: item.thesisLabel,
        firstSeenAt,
        confirmedEntryDate: existing?.confirmedEntryDate || null,
        inferredEntryDate: existing?.inferredEntryDate || item.entryDate || firstSeenAt,
        entryDateSource: existing?.entryDateSource || (item.entryDate ? ENTRY_DATA_SOURCE.CURRENT_POSITION_INFERRED : ENTRY_DATA_SOURCE.LIFECYCLE_FIRST_SEEN),
        confirmedDteAtEntry: existing?.confirmedDteAtEntry ?? null,
        inferredDteAtEntry: existing?.inferredDteAtEntry ?? item.entryDte ?? item.currentDte ?? null,
        dteAtEntrySource: existing?.dteAtEntrySource || entrySource,
        openingCreditDebit: existing?.openingCreditDebit ?? item.premium?.openingCredit ?? null,
        openingCreditDebitSource: existing?.openingCreditDebitSource || item.premium?.openingCreditSource || "UNKNOWN",
        originalLegs: existing?.originalLegs || item.legs || [],
        originalLegsSource: existing?.originalLegsSource || "STRATEGY_ROW",
        expirationDate: item.expirationDate || existing?.expirationDate || null,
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
        lastSnapshot: snapshotFromItem(item, snapshotPhase, timestamp),
        missingCount: 0,
        closeCandidateSince: null,
        source,
      };
    }

    for (const [key, trade] of Object.entries(state.open_trades)) {
      if (activeKeys.has(key)) continue;
      if (closedKeys.has(key)) {
        delete state.open_trades[key];
        continue;
      }
      if (CLOSE_REQUIRE_SUCCESSFUL_FETCH && !successfulFullFetch) {
        state.open_trades[key] = {
          ...trade,
          status: trade.status || POSITION_LIFECYCLE_STATUS.OPEN,
          lastMissingCheckSkippedAt: timestamp,
          lastMissingCheckSkippedReason: "Report cycle was not a successful full broker fetch.",
        };
        continue;
      }
      const missingCount = Math.max(0, Number(trade.missingCount || 0)) + 1;
      const status = missingCount === 1
        ? POSITION_LIFECYCLE_STATUS.MISSING_UNCONFIRMED
        : POSITION_LIFECYCLE_STATUS.MISSING_PENDING_CONFIRMATION;
      if (missingCount >= this.closeMissingConfirmationCycles) {
        const closedTrade = closeTradeRecordFromState(trade, timestamp, "MISSING_FROM_SUCCESSFUL_OPEN_FEED", {
          exitReason: `Position missing for ${missingCount} consecutive successful full broker fetches.`,
          closeConfidence: "MEDIUM",
        });
        closed.trades.push(closedTrade);
        closedKeys.add(key);
        delete state.open_trades[key];
      } else {
        state.open_trades[key] = {
          ...trade,
          status,
          closeCandidateSince: trade.closeCandidateSince || timestamp,
          missingCount,
          lastMissingConfirmedAt: timestamp,
        };
      }
    }

    state.updated_at = timestamp;
    closed.updated_at = timestamp;
    this.writeState(state);
    this.writeClosedTrades(closed);

    const daily = this.readDailySnapshot(tradingDate);
    daily.updated_at = timestamp;
    daily.source = source;
    daily.report_version = report?.report_version ?? null;
    daily.bundle_id = report?.bundle_id ?? null;
    daily.snapshots_by_position = daily.snapshots_by_position && typeof daily.snapshots_by_position === "object" ? daily.snapshots_by_position : {};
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
      successfulFullFetch,
      openTrades: Object.keys(state.open_trades).length,
      closedTrades: closed.trades.length,
      dailySnapshotPath: this.dailyPath(tradingDate),
    };
  }

  appendUserAction({ positionKey, actionType, actionNote = "", executedAt = null, manualPnl = null, snoozedUntil = null, now = new Date() } = {}) {
    const normalizedAction = String(actionType || "").toUpperCase();
    if (!positionKey) return { ok: false, error: "positionKey is required" };
    if (!ACTION_TYPES.has(normalizedAction)) return { ok: false, error: `Unsupported actionType: ${actionType}` };
    if (normalizedAction === "MANUAL_OVERRIDE" && !String(actionNote || "").trim()) {
      return { ok: false, error: "Manual override requires a reason." };
    }
    const timestamp = executedAt || (now instanceof Date ? now : new Date(now)).toISOString();
    const tradingDate = ymdInTimezone(timestamp, this.timezone);
    const state = this.readState();
    state.open_trades = state.open_trades && typeof state.open_trades === "object" ? state.open_trades : {};
    const closed = this.readClosedTrades();
    closed.trades = Array.isArray(closed.trades) ? closed.trades : [];
    const managementState = this.readManagementState();
    managementState.position_controls = managementState.position_controls && typeof managementState.position_controls === "object" ? managementState.position_controls : {};

    const action = {
      timestamp,
      actionType: normalizedAction,
      actionLabel: actionVerbFromType(normalizedAction),
      actionNote: String(actionNote || ""),
      manualPnl: manualPnl === null || manualPnl === undefined ? null : Number(manualPnl),
    };

    const existing = state.open_trades[positionKey] || null;
    if (existing) {
      const history = Array.isArray(existing.management_history) ? existing.management_history : [];
      history.push({
        timestamp,
        verdict: existing.lastVerdict || null,
        ruleId: existing.lastRuleId || null,
        recommendedAction: null,
        reason: action.actionNote,
        actionTaken: normalizedAction,
      });
      state.open_trades[positionKey] = {
        ...existing,
        management_history: history,
        lastUserAction: action,
      };
    }

    const control = {
      ...(managementState.position_controls[positionKey] || {}),
      last_action_at: timestamp,
      last_action_type: normalizedAction,
      last_action_note: action.actionNote,
    };
    if (normalizedAction === "SNOOZED") {
      const defaultSnooze = new Date(Date.parse(timestamp) + 24 * 60 * 60 * 1000).toISOString();
      control.snoozed_until = snoozedUntil || defaultSnooze;
    }
    if (normalizedAction === "IGNORED") {
      control.ignored_at = timestamp;
      control.acknowledged_at = timestamp;
    }
    if (normalizedAction === "MANUAL_OVERRIDE" || normalizedAction === "NOTE_ONLY") {
      control.acknowledged_at = timestamp;
    }
    if (normalizedAction === "MANUAL_OVERRIDE") {
      control.override_reason = action.actionNote;
    }
    managementState.position_controls[positionKey] = control;
    managementState.updated_at = timestamp;

    if (normalizedAction === "CLOSED") {
      if (!CLOSE_ALLOW_MANUAL_OVERRIDE) return { ok: false, error: "Manual close override is disabled" };
      const alreadyClosed = closed.trades.some((trade) => String(trade.positionKey || "") === String(positionKey));
      if (!alreadyClosed) {
        const closedTrade = closeTradeRecordFromState(existing || { positionKey }, timestamp, "USER_MANUAL_CONFIRMATION", {
          realizedPnl: manualPnl === null || manualPnl === undefined ? null : Number(manualPnl),
          exitReason: action.actionNote || "User manually confirmed close.",
          closeConfidence: "HIGH",
        });
        closed.trades.push(closedTrade);
      }
      delete state.open_trades[positionKey];
      closed.updated_at = timestamp;
      this.writeClosedTrades(closed);
    }

    state.updated_at = timestamp;
    this.writeState(state);
    this.writeManagementState(managementState);

    const daily = this.readDailySnapshot(tradingDate);
    daily.updated_at = timestamp;
    daily.actions = Array.isArray(daily.actions) ? daily.actions : [];
    daily.actions.push({ positionKey, ...action });
    if (daily.snapshots_by_position?.[positionKey]?.latest) {
      daily.snapshots_by_position[positionKey].latest.actionTaken = normalizedAction;
      daily.snapshots_by_position[positionKey].latest.actionTakenNote = action.actionNote;
    }
    safeWriteJson(this.dailyPath(tradingDate), daily);

    return {
      ok: true,
      positionKey,
      action,
      control: managementState.position_controls[positionKey],
      closed: normalizedAction === "CLOSED",
    };
  }
}

export const optionsPositionManagementInternals = {
  isSuccessfulFullBrokerFetch,
  extractModels,
  hasCriticalDataUnavailable,
};
