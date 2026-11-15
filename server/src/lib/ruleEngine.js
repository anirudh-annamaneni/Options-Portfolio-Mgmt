import { RISK_POLICY } from "./riskPolicy.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rulesetPath = path.resolve(__dirname, "../config/ruleset.json");
const rawRuleset = JSON.parse(fs.readFileSync(rulesetPath, "utf-8"));
const RULESET_SHA = crypto.createHash("sha256").update(JSON.stringify({ ruleset: rawRuleset, policy: RISK_POLICY })).digest("hex");

const TIER_PRIORITY = {
  ACT_NOW: 1,
  PREPARE: 2,
  WATCH: 3,
  HEALTHY: 4,
};

const TIER_SCORE = {
  ACT_NOW: 100,
  PREPARE: 70,
  WATCH: 40,
  HEALTHY: 20,
};

const TIER_RANK = {
  ACT_NOW: 4,
  PREPARE: 3,
  WATCH: 2,
  HEALTHY: 1,
};

const SEVERITY_RANK = {
  CRITICAL: 5,
  HIGH: 4,
  MEDIUM: 3,
  LOW: 2,
  INFO: 1,
};

const TIME_SENSITIVITY_RANK = {
  IMMEDIATE: 3,
  TODAY: 2,
  THIS_WEEK: 1,
};

const ACT_NOW_SEVERITIES = new Set(["CRITICAL", "HIGH"]);

const TECH_SYMBOLS = new Set([
  "AAPL",
  "MSFT",
  "NVDA",
  "META",
  "GOOG",
  "GOOGL",
  "AMZN",
  "TSLA",
  "AMD",
  "NFLX",
  "SHOP",
  "QQQ",
  "XLK",
]);

// User preference: do not treat same-expiration-cycle concentration as a priority issue.
const DISABLE_EXPIRATION_CYCLE_ALERTS = true;
const EXPIRATION_CLUSTER_SCOPES = new Set([
  "expiration_cycle",
]);

const OPEN_POSITIONS_RED_DELTA_BUFFER_MULT = asNumber(process.env.OPEN_POSITIONS_RED_DELTA_BUFFER_MULT, 1.25);
const OPEN_POSITIONS_RED_BPR_BUFFER_MULT = asNumber(process.env.OPEN_POSITIONS_RED_BPR_BUFFER_MULT, 1.1);
const OPEN_POSITIONS_NEAR_DELTA_BAND = asNumber(process.env.OPEN_POSITIONS_NEAR_DELTA_BAND, 0.85);
const OPEN_POSITIONS_NEAR_BPR_BAND = asNumber(process.env.OPEN_POSITIONS_NEAR_BPR_BAND, 0.85);
const OPEN_POSITIONS_SUSTAINED_BREACH_N = Math.max(1, Math.floor(asNumber(process.env.OPEN_POSITIONS_SUSTAINED_BREACH_N, 3)));
const OPEN_POSITIONS_CRITICAL_TOUCH = clamp(asNumber(process.env.OPEN_POSITIONS_CRITICAL_TOUCH, 0.65), 0, 1);
const OPEN_POSITIONS_DRIVER_DELTA_MIN = clamp(asNumber(process.env.OPEN_POSITIONS_DRIVER_DELTA_MIN, 0.15), 0, 1);
const OPEN_POSITIONS_DRIVER_BPR_MIN = clamp(asNumber(process.env.OPEN_POSITIONS_DRIVER_BPR_MIN, 0.1), 0, 1);
const OPEN_POSITIONS_ACCEL_PROMOTE_YELLOW = asNumber(process.env.OPEN_POSITIONS_ACCEL_PROMOTE_YELLOW, 3);
const OPEN_POSITIONS_MIN_ACTIONS_FOR_RED = Math.max(1, Math.floor(asNumber(process.env.OPEN_POSITIONS_MIN_ACTIONS_FOR_RED, 1)));
const EARNINGS_PREPARE_MAX_DAYS = Math.max(0, Math.floor(asNumber(process.env.EARNINGS_PREPARE_MAX_DAYS, 10)));
const EARNINGS_ACT_NOW_MAX_DAYS = Math.max(0, Math.floor(asNumber(process.env.EARNINGS_ACT_NOW_MAX_DAYS, 3)));
const EARNINGS_MIN_IMPACT_BPR_PCT = clamp(asNumber(process.env.EARNINGS_MIN_IMPACT_BPR_PCT, 0.01), 0, 1);
const EARNINGS_MIN_IMPACT_TOUCH_PCT = clamp(asNumber(process.env.EARNINGS_MIN_IMPACT_TOUCH_PCT, 0.35), 0, 1);
const EARNINGS_MIN_IMPACT_DELTA_ABS = Math.max(0, asNumber(process.env.EARNINGS_MIN_IMPACT_DELTA_ABS, 10));
const EARNINGS_PREPARE_BPR_PCT = clamp(asNumber(process.env.EARNINGS_PREPARE_BPR_PCT, 0.02), 0, 1);
const EARNINGS_PREPARE_TOUCH_PCT = clamp(asNumber(process.env.EARNINGS_PREPARE_TOUCH_PCT, 0.35), 0, 1);
const EARNINGS_PREPARE_DELTA_ABS = Math.max(0, asNumber(process.env.EARNINGS_PREPARE_DELTA_ABS, 10));
const EARNINGS_ACT_NOW_BPR_PCT = clamp(asNumber(process.env.EARNINGS_ACT_NOW_BPR_PCT, 0.04), 0, 1);
const EARNINGS_ACT_NOW_TOUCH_PCT = clamp(asNumber(process.env.EARNINGS_ACT_NOW_TOUCH_PCT, 0.45), 0, 1);
const EARNINGS_ACT_NOW_DELTA_ABS = Math.max(0, asNumber(process.env.EARNINGS_ACT_NOW_DELTA_ABS, 20));

const CLOSE_WINNER_PROFIT_MIN = clamp(asNumber(process.env.CLOSE_WINNER_PROFIT_MIN, 0.5), 0, 2);
const CLOSE_WINNER_STRONG_PROFIT = clamp(asNumber(process.env.CLOSE_WINNER_STRONG_PROFIT, 0.7), 0, 2);
const CLOSE_WINNER_THETA_ROI_SMALL = Math.max(1e-8, asNumber(process.env.CLOSE_WINNER_THETA_ROI_SMALL, 0.0006));
const CLOSE_WINNER_THETA_PCT_CREDIT_SMALL = Math.max(1e-8, asNumber(process.env.CLOSE_WINNER_THETA_PCT_CREDIT_SMALL, 0.02));
const CLOSE_WINNER_DTE_WINDOW_MAX = Math.max(1, Math.floor(asNumber(process.env.CLOSE_WINNER_DTE_WINDOW_MAX, 21)));
const CLOSE_WINNER_GAMMA_ACCEL_THRESHOLD = Math.max(1e-8, asNumber(process.env.CLOSE_WINNER_GAMMA_ACCEL_THRESHOLD, 0.02));
const CLOSE_WINNER_GAMMA_TREND_THRESHOLD = Math.max(1e-8, asNumber(process.env.CLOSE_WINNER_GAMMA_TREND_THRESHOLD, 0.03));
const CLOSE_WINNER_GAMMA_HIGH_UNDEFINED = Math.max(1e-8, asNumber(process.env.CLOSE_WINNER_GAMMA_HIGH_UNDEFINED, 0.2));
const CLOSE_WINNER_GAMMA_HIGH_DEFINED = Math.max(1e-8, asNumber(process.env.CLOSE_WINNER_GAMMA_HIGH_DEFINED, 0.1));
const CLOSE_WINNER_STRESS_TOUCH_GATE = clamp(asNumber(process.env.CLOSE_WINNER_STRESS_TOUCH_GATE, 0.4), 0, 1);
const CLOSE_WINNER_NOTIFY_SCORE_JUMP = Math.max(1, asNumber(process.env.CLOSE_WINNER_NOTIFY_SCORE_JUMP, 10));
const CLOSE_WINNER_DISABLE_IN_AGGRESSIVE = String(process.env.CLOSE_WINNER_DISABLE_IN_AGGRESSIVE || "false").toLowerCase() === "true";
const CLOSE_WINNER_SNOOZE_HOURS = Math.max(1, Math.floor(asNumber(process.env.CLOSE_WINNER_SNOOZE_HOURS, 24)));
const CLOSE_WINNER_EMAIL_MIN_STATUS = String(process.env.CLOSE_WINNER_EMAIL_MIN_STATUS || "SUGGEST_CLOSE").toUpperCase();

const CAPITAL_EFFICIENCY_MIN_BPR_FOR_RATIO = Math.max(0, asNumber(process.env.CAPITAL_EFFICIENCY_MIN_BPR_FOR_RATIO, 100));
const CAPITAL_EFFICIENCY_MIN_POSITIONS_FOR_PORTFOLIO_DISTRIBUTION = Math.max(1, Math.floor(asNumber(process.env.CAPITAL_EFFICIENCY_MIN_POSITIONS_FOR_PORTFOLIO_DISTRIBUTION, 12)));
const CAPITAL_EFFICIENCY_THETA_ROBP_DISPLAY_CAP_PCT = Math.max(0.1, asNumber(process.env.CAPITAL_EFFICIENCY_THETA_ROBP_DISPLAY_CAP_PCT, 1.0));
const CAPITAL_EFFICIENCY_FALLBACK_THETA_ROBP_LOW = Math.max(1e-8, asNumber(process.env.CAPITAL_EFFICIENCY_FALLBACK_THETA_ROBP_LOW, 0.004));
const CAPITAL_EFFICIENCY_FALLBACK_THETA_ROBP_HIGH = Math.max(1e-8, asNumber(process.env.CAPITAL_EFFICIENCY_FALLBACK_THETA_ROBP_HIGH, 0.012));
const CAPITAL_EFFICIENCY_USE_PORTFOLIO_DISTRIBUTION = String(
  process.env.CAPITAL_EFFICIENCY_USE_PORTFOLIO_DISTRIBUTION || "false"
).toLowerCase() === "true";
const CAPITAL_EFFICIENCY_LOW_CARRY_RELATIVE = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_LOW_CARRY_RELATIVE, 0.55), 0, 2);
const CAPITAL_EFFICIENCY_MIN_THETA_FOR_DEAD = Math.max(0, asNumber(process.env.CAPITAL_EFFICIENCY_MIN_THETA_FOR_DEAD, 8));
const CAPITAL_EFFICIENCY_SCORE_ELITE_MIN = Math.max(0, asNumber(process.env.CAPITAL_EFFICIENCY_SCORE_ELITE_MIN, 75));
const CAPITAL_EFFICIENCY_SCORE_EFFICIENT_MIN = Math.max(0, asNumber(process.env.CAPITAL_EFFICIENCY_SCORE_EFFICIENT_MIN, 65));
const CAPITAL_EFFICIENCY_SCORE_NEUTRAL_MIN = Math.max(0, asNumber(process.env.CAPITAL_EFFICIENCY_SCORE_NEUTRAL_MIN, 50));
const CAPITAL_EFFICIENCY_SCORE_MONITOR_MIN = Math.max(0, asNumber(process.env.CAPITAL_EFFICIENCY_SCORE_MONITOR_MIN, 35));
const CAPITAL_EFFICIENCY_SCORE_DEAD_MAX = Math.max(0, asNumber(process.env.CAPITAL_EFFICIENCY_SCORE_DEAD_MAX, 40));
const CAPITAL_EFFICIENCY_DEAD_RISK_MAX = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_DEAD_RISK_MAX, 0.30), 0, 1);
const CAPITAL_EFFICIENCY_DEAD_TOUCH_MAX = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_DEAD_TOUCH_MAX, 0.30), 0, 1);
const CAPITAL_EFFICIENCY_DEAD_GAMMA_MAX = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_DEAD_GAMMA_MAX, 0.35), 0, 1);
const CAPITAL_EFFICIENCY_DEAD_DTE_MIN = Math.max(0, Math.floor(asNumber(process.env.CAPITAL_EFFICIENCY_DEAD_DTE_MIN, 21)));
const CAPITAL_EFFICIENCY_HIGH_RISK_MIN = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_HIGH_RISK_MIN, 0.50), 0, 1);
const CAPITAL_EFFICIENCY_DELTA_LIMIT = Math.max(1, asNumber(process.env.CAPITAL_EFFICIENCY_DELTA_LIMIT, 25));
const CAPITAL_EFFICIENCY_RISK_WEIGHT_DTE = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_RISK_WEIGHT_DTE, 0.22), 0, 1);
const CAPITAL_EFFICIENCY_RISK_WEIGHT_TOUCH = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_RISK_WEIGHT_TOUCH, 0.22), 0, 1);
const CAPITAL_EFFICIENCY_RISK_WEIGHT_GAMMA = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_RISK_WEIGHT_GAMMA, 0.20), 0, 1);
const CAPITAL_EFFICIENCY_RISK_WEIGHT_DELTA = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_RISK_WEIGHT_DELTA, 0.14), 0, 1);
const CAPITAL_EFFICIENCY_RISK_WEIGHT_CONCENTRATION = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_RISK_WEIGHT_CONCENTRATION, 0.14), 0, 1);
const CAPITAL_EFFICIENCY_RISK_WEIGHT_IVSHOCK = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_RISK_WEIGHT_IVSHOCK, 0.08), 0, 1);
const CAPITAL_EFFICIENCY_RISK_MULTIPLIER_LINEAR_FACTOR = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_RISK_MULTIPLIER_LINEAR_FACTOR, 0.80), 0, 2);
const CAPITAL_EFFICIENCY_RISK_MULTIPLIER_FLOOR = clamp(asNumber(process.env.CAPITAL_EFFICIENCY_RISK_MULTIPLIER_FLOOR, 0.50), 0, 1);

const MONTHLY_RETURN_TARGET_PCT = clamp(asNumber(process.env.MONTHLY_RETURN_TARGET_PCT, 0.05), 0, 0.5);
const MONTHLY_RETURN_TARGET_CAPITAL_USD = asNumber(process.env.MONTHLY_RETURN_TARGET_CAPITAL_USD, NaN);
const ENTRY_TARGET_DTE = Math.max(1, Math.floor(asNumber(process.env.ENTRY_TARGET_DTE, 45)));
const ENTRY_MIN_DTE = Math.max(1, Math.floor(asNumber(process.env.ENTRY_MIN_DTE, 35)));
const ENTRY_MAX_DTE = Math.max(ENTRY_MIN_DTE, Math.floor(asNumber(process.env.ENTRY_MAX_DTE, 55)));
const ENTRY_SHORT_DELTA_MIN = clamp(asNumber(process.env.ENTRY_SHORT_DELTA_MIN, 0.10), 0, 1);
const ENTRY_SHORT_DELTA_MAX = clamp(asNumber(process.env.ENTRY_SHORT_DELTA_MAX, 0.20), 0, 1);
const ENTRY_SHORT_DELTA_TARGET = clamp(asNumber(process.env.ENTRY_SHORT_DELTA_TARGET, 0.16), 0, 1);
const ENTRY_IVR_MIN = Math.max(0, asNumber(process.env.ENTRY_IVR_MIN, 30));
const ENTRY_MAX_SINGLE_UNDEFINED_BPR_PCT = RISK_POLICY.undefinedPositionCap;

const CLOSE_WINNER_STATUS_RANK = {
  NONE: 0,
  INFO: 1,
  SUGGEST_CLOSE: 2,
  STRONG_CLOSE: 3,
};

function closeWinnerStatusRank(status) {
  return CLOSE_WINNER_STATUS_RANK[String(status || "NONE").toUpperCase()] || 0;
}

function closeWinnerSeverity(status) {
  const normalized = String(status || "NONE").toUpperCase();
  if (normalized === "STRONG_CLOSE") return "HIGH";
  if (normalized === "SUGGEST_CLOSE") return "MED";
  if (normalized === "INFO") return "LOW";
  return "LOW";
}

function closeWinnerGroupKey(row) {
  const strategyGroupId = String(row?.strategy_group_id || row?.position_key || row?.view?.position_id || "").trim();
  if (strategyGroupId) return strategyGroupId;
  const symbol = String(row?.symbol || "UNKNOWN").toUpperCase();
  const cycle = String(row?.expiration_cycle || "UNKNOWN");
  const strategy = String(row?.strategy || "option").toLowerCase();
  return `${symbol}|${cycle}|${strategy}`;
}

function normalizeExpirationCycle(value) {
  const raw = String(value || "").trim();
  if (!raw) return "UNKNOWN";
  const ymd = raw.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return raw;
}

function capitalEfficiencyGroupKey(row) {
  const strategyGroupId = String(row?.strategy_group_id || row?.position_key || row?.view?.position_id || "").trim();
  if (strategyGroupId) return strategyGroupId;
  const symbol = String(row?.symbol || "UNKNOWN").toUpperCase();
  const cycle = normalizeExpirationCycle(row?.expiration_cycle);
  const strategy = String(row?.strategy || "option").toLowerCase();
  return `${symbol}|${cycle}|${strategy}`;
}

function closeWinnerIsShortPremiumStrategy(strategy) {
  const normalized = String(strategy || "").toLowerCase();
  return normalized === "short_strangle" ||
    normalized === "iron_condor" ||
    normalized === "jade_lizard" ||
    normalized === "earnings_iv_crush" ||
    normalized === "short_put" ||
    normalized === "short_call" ||
    normalized === "put_credit_spread" ||
    normalized === "call_credit_spread" ||
    normalized === "spread";
}

function capitalEfficiencySupportsStrategy(strategy) {
  const normalized = String(strategy || "").toLowerCase();
  return closeWinnerIsShortPremiumStrategy(normalized) || normalized === "covered_call";
}

function closeWinnerGammaHighThreshold(strategy) {
  return closeWinnerIsShortPremiumStrategy(strategy)
    ? CLOSE_WINNER_GAMMA_HIGH_UNDEFINED
    : CLOSE_WINNER_GAMMA_HIGH_DEFINED;
}

function closeWinnerEmailEligibleStatus(status) {
  return closeWinnerStatusRank(status) >= closeWinnerStatusRank(CLOSE_WINNER_EMAIL_MIN_STATUS);
}

function capitalEfficiencyPercentile(values, q) {
  if (!Array.isArray(values) || !values.length) return null;
  const sorted = [...values].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const pos = clamp(q, 0, 1) * (sorted.length - 1);
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  if (lower === upper) return sorted[lower];
  const weight = pos - lower;
  return sorted[lower] + (sorted[upper] - sorted[lower]) * weight;
}

function capitalEfficiencyTimeRisk(dte) {
  const n = Math.max(0, Math.floor(asNumber(dte, 9999)));
  if (n <= 3) return 1;
  if (n <= 7) return 0.75;
  if (n <= 14) return 0.45;
  if (n <= 21) return 0.25;
  if (n <= 45) return 0.1;
  return 0.05;
}

function capitalEfficiencyTouchRisk(touch) {
  const t = clamp(asNumber(touch, 0), 0, 1);
  if (t >= 0.8) return 1;
  if (t >= 0.65) return 0.75;
  if (t >= 0.5) return 0.5;
  if (t >= 0.35) return 0.25;
  return 0.1;
}

function capitalEfficiencyConcentrationRisk(utilization) {
  const c = Math.max(0, asNumber(utilization, 0));
  if (c >= 1) return 1;
  if (c >= 0.8) return 0.7;
  if (c >= 0.5) return 0.4;
  return 0.15;
}

function capitalEfficiencyIvShockRisk(ivShock) {
  const s = asNumber(ivShock, 0);
  return clamp(Math.max(0, s) / 0.3, 0, 1);
}

function capitalEfficiencyGammaRisk(rows = []) {
  const tier = gammaRiskTierFromItems(
    rows.flatMap((row) => (Array.isArray(row?.items) ? row.items : []))
  );
  if (tier === "HIGH") return 1;
  if (tier === "MEDIUM") return 0.6;
  return 0.2;
}

function deriveCapitalEfficiencyStrategy(rows = []) {
  if (!Array.isArray(rows) || !rows.length) return "option";
  const normalizedStrategies = rows
    .map((row) => String(row?.strategy || "").toLowerCase())
    .filter(Boolean);
  if (normalizedStrategies.includes("covered_call")) return "covered_call";
  if (normalizedStrategies.includes("jade_lizard")) return "jade_lizard";
  if (normalizedStrategies.includes("earnings_iv_crush")) return "earnings_iv_crush";
  if (normalizedStrategies.includes("iron_condor")) return "iron_condor";
  if (normalizedStrategies.includes("short_strangle")) return "short_strangle";
  if (normalizedStrategies.includes("put_credit_spread")) return "put_credit_spread";
  if (normalizedStrategies.includes("call_credit_spread")) return "call_credit_spread";

  const hasShortCall = rows.some((row) => {
    const optionType = String(row?.option_type || "").toUpperCase();
    const qtyDir = String(row?.quantity_direction || "").toUpperCase();
    const strategy = String(row?.strategy || "").toLowerCase();
    return qtyDir === "SHORT" && (optionType === "CALL" || strategy === "short_call");
  });
  const hasShortPut = rows.some((row) => {
    const optionType = String(row?.option_type || "").toUpperCase();
    const qtyDir = String(row?.quantity_direction || "").toUpperCase();
    const strategy = String(row?.strategy || "").toLowerCase();
    return qtyDir === "SHORT" && (optionType === "PUT" || strategy === "short_put");
  });
  const hasLongCall = rows.some((row) => {
    const optionType = String(row?.option_type || "").toUpperCase();
    const qtyDir = String(row?.quantity_direction || "").toUpperCase();
    return qtyDir === "LONG" && optionType === "CALL";
  });
  const hasLongPut = rows.some((row) => {
    const optionType = String(row?.option_type || "").toUpperCase();
    const qtyDir = String(row?.quantity_direction || "").toUpperCase();
    return qtyDir === "LONG" && optionType === "PUT";
  });

  if (hasShortCall && hasShortPut && hasLongCall && hasLongPut) return "iron_condor";
  if (hasShortCall && hasShortPut) return "short_strangle";
  if (hasShortPut && hasLongPut) return "put_credit_spread";
  if (hasShortCall && hasLongCall) return "call_credit_spread";
  if (hasShortPut) return "short_put";
  if (hasShortCall) return "short_call";
  if (normalizedStrategies.includes("spread")) return "spread";
  return normalizedStrategies[0] || "option";
}

function capitalEfficiencyGradeRank(grade) {
  const normalized = String(grade || "NEUTRAL").toUpperCase();
  if (normalized === "HIGH_RISK_LOW_REWARD") return 0;
  if (normalized === "DEAD_CAPITAL") return 1;
  if (normalized === "REVIEW") return 2;
  if (normalized === "MONITOR") return 3;
  if (normalized === "NEUTRAL") return 4;
  if (normalized === "EFFICIENT") return 5;
  return 6;
}

function capitalEfficiencyTierFromScore(scoreRaw) {
  const score = firstFiniteNumber(scoreRaw);
  if (!Number.isFinite(score)) return "N_A";
  if (score >= CAPITAL_EFFICIENCY_SCORE_ELITE_MIN) return "ELITE";
  if (score >= CAPITAL_EFFICIENCY_SCORE_EFFICIENT_MIN) return "EFFICIENT";
  if (score >= CAPITAL_EFFICIENCY_SCORE_NEUTRAL_MIN) return "NEUTRAL";
  if (score >= CAPITAL_EFFICIENCY_SCORE_MONITOR_MIN) return "MONITOR";
  return "REVIEW";
}

function createEmptyEngineState() {
  return {
    peak_net_liq: 0,
    daily: {},
    alert_memory: {},
    signal_memory: {},
    hysteresis: {},
    close_winner_memory: {},
    close_winner_controls: {},
  };
}

function normalizeEngineState(raw) {
  if (!raw || typeof raw !== "object") return createEmptyEngineState();
  return {
    peak_net_liq: asNumber(raw.peak_net_liq, 0),
    daily: raw.daily && typeof raw.daily === "object" ? raw.daily : {},
    alert_memory: raw.alert_memory && typeof raw.alert_memory === "object" ? raw.alert_memory : {},
    signal_memory: raw.signal_memory && typeof raw.signal_memory === "object" ? raw.signal_memory : {},
    hysteresis: raw.hysteresis && typeof raw.hysteresis === "object" ? raw.hysteresis : {},
    close_winner_memory:
      raw.close_winner_memory && typeof raw.close_winner_memory === "object"
        ? raw.close_winner_memory
        : {},
    close_winner_controls:
      raw.close_winner_controls && typeof raw.close_winner_controls === "object"
        ? raw.close_winner_controls
        : {},
  };
}

let engineStateMemory = createEmptyEngineState();

function toSnake(input) {
  return String(input || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .toLowerCase()
    .replace(/^_+|_+$/g, "");
}

function withRuleMetadata(rule) {
  const dedupeKey = rule.dedupe_key || toSnake(rule.id);
  const tier = String(rule.tier || "WATCH").toUpperCase();
  const group = String(rule.group || "INFO").toUpperCase();
  const blocksPortfolioGreen =
    rule.blocks_portfolio_green !== undefined
      ? Boolean(rule.blocks_portfolio_green)
      : group === "RISK" && tier === "ACT_NOW";
  const defaultVisibility =
    rule.default_visibility ||
    (group === "RISK" && (tier === "ACT_NOW" || tier === "PREPARE")
      ? "shown"
      : group === "MAINTENANCE"
        ? "collapsed"
        : "hidden");

  return {
    ...rule,
    tier,
    group,
    dedupe_key: dedupeKey,
    blocks_portfolio_green: blocksPortfolioGreen,
    default_visibility: defaultVisibility,
    cooldown_minutes: asNumber(rule.cooldown_minutes, 1440),
  };
}

const normalizedRuleGroups = Object.fromEntries(
  Object.entries(rawRuleset.rule_groups || {}).map(([name, rules]) => [
    name,
    Array.isArray(rules) ? rules.map(withRuleMetadata) : [],
  ])
);

const ruleset = {
  ...rawRuleset,
  rule_groups: normalizedRuleGroups,
};

function asNumber(value, fallback = 0) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function firstFiniteNumber(...values) {
  for (const value of values) {
    if (value === null || value === undefined) continue;
    if (typeof value === "string" && value.trim() === "") continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function positionGreekScale(raw = {}) {
  const qtyRaw = firstFiniteNumber(raw.quantity, raw["quantity"], 0) ?? 0;
  const qtyAbs = Math.abs(qtyRaw);
  const direction = String(raw["quantity-direction"] || raw.quantity_direction || "").toLowerCase();
  const sideSign = direction === "short" ? -1 : direction === "long" ? 1 : qtyRaw < 0 ? -1 : 1;
  const multiplier = firstFiniteNumber(raw.multiplier, raw["multiplier"], 100) ?? 100;
  return sideSign * qtyAbs * multiplier;
}

function clamp(value, min = 0, max = 1) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function categoryFromRule(ruleId, group) {
  const id = String(ruleId || "").toUpperCase();
  if (id.includes("LIQUIDITY")) return "Liquidity";
  if (id.includes("DATA") || id.includes("DQ_")) return "DataQuality";
  if (id.includes("BPR") || id.includes("DRAWDOWN") || id.includes("MARGIN")) return "Capital";
  if (id.includes("DELTA") || id.includes("DIRECTIONAL")) return "Direction";
  if (id.includes("GAMMA") || id.includes("DTE") || id.includes("TOUCH") || id.includes("SHORT_DELTA")) return "Gamma";
  if (id.includes("CONCENTRATION") || id.includes("CLUSTER") || id.includes("STACK")) return "Concentration";
  if (String(group || "").toUpperCase() === "MAINTENANCE") return "Execution";
  if (String(group || "").toUpperCase() === "INFO") return "DataQuality";
  return "Execution";
}

function proximityFromCondition(condition, metrics) {
  if (!condition) return 0;
  if (condition.all && Array.isArray(condition.all)) {
    return Math.max(...condition.all.map((c) => proximityFromCondition(c, metrics)), 0);
  }
  if (condition.any && Array.isArray(condition.any)) {
    return Math.max(...condition.any.map((c) => proximityFromCondition(c, metrics)), 0);
  }
  const metric = asNumber(metrics[condition.metric], NaN);
  const value = condition.value;
  if (!Number.isFinite(metric)) return 0;

  switch (condition.op) {
    case ">":
    case ">=": {
      const threshold = asNumber(value, NaN);
      return Number.isFinite(threshold) && threshold !== 0 ? metric / threshold : 0;
    }
    case "<":
    case "<=": {
      const threshold = asNumber(value, NaN);
      return Number.isFinite(threshold) && metric !== 0 ? threshold / metric : 0;
    }
    case "abs_gt":
    case "abs_gte": {
      const threshold = asNumber(value, NaN);
      return Number.isFinite(threshold) && threshold !== 0 ? Math.abs(metric) / threshold : 0;
    }
    case "abs_lte": {
      const threshold = asNumber(value, NaN);
      return Number.isFinite(threshold) && metric !== 0 ? threshold / Math.abs(metric) : 0;
    }
    case "between_inclusive": {
      if (!Array.isArray(value) || value.length < 2) return 0;
      const lo = asNumber(value[0], NaN);
      const hi = asNumber(value[1], NaN);
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return 0;
      if (metric < lo) return metric !== 0 ? lo / metric : 0;
      if (metric > hi) return hi !== 0 ? metric / hi : 0;
      const nearestEdge = Math.min(Math.abs(metric - lo), Math.abs(hi - metric));
      const halfSpan = Math.max((hi - lo) / 2, 1e-6);
      return 0.5 + (0.5 * (1 - nearestEdge / halfSpan));
    }
    default:
      return 0;
  }
}

function riskEstimateFromMetrics(metrics) {
  let risk = 0.2;
  if (asNumber(metrics.bpr_used_pct_netliq, 0) >= 0.6 || asNumber(metrics.ticker_bpr_usd, 0) > 5000) risk += 0.3;
  if (asNumber(metrics.dte, 999) <= 21) risk += 0.25;
  else if (asNumber(metrics.dte, 999) <= 25) risk += 0.12;
  if (asNumber(metrics.short_strike_abs_delta_max, 0) > 0.35) risk += 0.2;
  if (asNumber(metrics.touch_probability, 0) >= 0.65) risk += 0.2;
  if (Math.abs(asNumber(metrics.net_beta_weighted_delta, 0)) > 25) risk += 0.15;
  if (asNumber(metrics.net_theta_usd_per_day, 0) > 100) risk += 0.15;
  if (asNumber(metrics.drawdown_pct_from_peak, 0) >= 0.08) risk += 0.2;
  if (asNumber(metrics.max_bucket_bpr_pct_total_bpr, 0) >= 0.7) risk += 0.1;
  return clamp(risk, 0, 1);
}

function dteRiskPoints(dte) {
  const n = asNumber(dte, 9999);
  if (n <= 2) return 10;
  if (n <= 5) return 7;
  if (n <= 10) return 4;
  if (n <= 20) return 2;
  if (n <= 30) return 1;
  return 0;
}

function touchRiskPoints(touchProbability) {
  const pct = clamp(asNumber(touchProbability, 0), 0, 1) * 100;
  if (pct > 65) return 10;
  if (pct >= 51) return 7;
  if (pct >= 41) return 5;
  if (pct >= 31) return 3;
  if (pct >= 20) return 1;
  return 0;
}

function deltaDriftPoints(shortDeltaAbs, shortDeltaWatch = 0.3, shortDeltaActNow = 0.35) {
  const shortDelta = Math.abs(asNumber(shortDeltaAbs, 0));
  if (shortDelta >= asNumber(shortDeltaActNow, 0.35)) return 8;
  if (shortDelta >= asNumber(shortDeltaWatch, 0.3)) return 3;
  return 0;
}

function gammaRiskTierFromItems(items = []) {
  if (!Array.isArray(items) || items.length === 0) return "LOW";
  let hasMedium = false;
  for (const item of items) {
    const ruleId = String(item?.rule_id || "").toUpperCase();
    if (!ruleId.includes("GAMMA")) continue;
    const severity = String(item?.severity_tier || item?.severity || "").toUpperCase();
    if (severity === "CRITICAL" || severity === "HIGH") return "HIGH";
    if (severity === "MEDIUM") hasMedium = true;
  }
  return hasMedium ? "MEDIUM" : "LOW";
}

function gammaRiskPoints(gammaTier, dte) {
  const n = asNumber(dte, 9999);
  if (n > 10) return 0;
  const tier = String(gammaTier || "LOW").toUpperCase();
  if (tier === "HIGH") return 4;
  if (tier === "MEDIUM") return 2;
  return 0;
}

function adverseVolShockForPosition(row) {
  const ivx5d = asNumber(row?.ivx5d_ch_pct, NaN);
  if (!Number.isFinite(ivx5d)) return false;
  const strategy = String(row?.strategy || "").toLowerCase();
  const qtyDir = String(row?.quantity_direction || "").toUpperCase();
  const isShortPremium =
    strategy.includes("short") ||
    strategy === "iron_condor" ||
    qtyDir === "SHORT";
  if (isShortPremium) return ivx5d > 0;
  return ivx5d < 0;
}

function volShockRiskPoints(ivx5dPct, isAdverse) {
  if (!isAdverse) return 0;
  const absPct = Math.abs(asNumber(ivx5dPct, 0));
  if (absPct > 12) return 6;
  if (absPct >= 8) return 4;
  if (absPct >= 5) return 2;
  return 0;
}

function isShortStrikeBreached(row) {
  if (row?.short_strike_breached === true) return true;
  const underlying = asNumber(row?.live_underlying_price, NaN);
  const strike = asNumber(row?.strike, NaN);
  if (!Number.isFinite(underlying) || !Number.isFinite(strike)) return false;
  const optionType = String(row?.option_type || "").toUpperCase();
  const qtyDir = String(row?.quantity_direction || "").toUpperCase();
  if (qtyDir !== "SHORT") return false;
  if (optionType === "CALL") return underlying >= strike;
  if (optionType === "PUT") return underlying <= strike;
  return false;
}

function computeCloseWinnerSignals({
  mapped,
  state,
  now,
  cycleKey,
  riskMode = "NORMAL",
}) {
  const groups = new Map();
  for (const row of mapped || []) {
    const key = closeWinnerGroupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  state.close_winner_memory = state.close_winner_memory && typeof state.close_winner_memory === "object"
    ? state.close_winner_memory
    : {};
  state.close_winner_controls = state.close_winner_controls && typeof state.close_winner_controls === "object"
    ? state.close_winner_controls
    : {};

  const output = new Map();
  const summaries = [];
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const riskModeNormalized = String(riskMode || "NORMAL").toUpperCase();

  for (const [positionKey, rows] of groups.entries()) {
    if (!rows.length) continue;
    const symbol = String(rows[0]?.symbol || "UNKNOWN").toUpperCase();
    const strategy = String(rows[0]?.strategy || "option").toLowerCase();
    const dte = Math.max(0, Math.floor(Math.min(...rows.map((row) => asNumber(row?.dte, 9999)))));
    const touch = clamp(Math.max(...rows.map((row) => asNumber(row?.touch_probability, 0))), 0, 1);
    const bpr = Math.max(0, rows.reduce((sum, row) => sum + asNumber(row?.bpr, 0), 0));
    const maxShortDelta = Math.max(...rows.map((row) => Math.abs(asNumber(row?.short_strike_abs_delta_max, 0))), 0);
    const sideDirectionalDelta = rows.reduce((sum, row) => sum + asNumber(row?.delta, 0), 0);
    const thetaExposure = rows.reduce((sum, row) => sum + asNumber(row?.theta, 0), 0);
    const gammaExposure = rows.reduce((sum, row) => sum + asNumber(row?.gamma, 0), 0);
    const gammaAbs = Math.abs(gammaExposure);
    const gammaAccel = gammaAbs / Math.max(dte, 1);

    const shorts = rows.filter((row) => String(row?.quantity_direction || "").toUpperCase() === "SHORT");
    const longs = rows.filter((row) => String(row?.quantity_direction || "").toUpperCase() === "LONG");
    const hasShortPremiumStructure =
      closeWinnerIsShortPremiumStrategy(strategy) ||
      (shorts.length > 0 && longs.length >= 0);
    const netCreditUsd = rows.reduce((sum, row) => {
      const avg = asNumber(row?.average_open_price, NaN);
      if (!Number.isFinite(avg)) return sum;
      const contracts = Math.max(0, asNumber(row?.contracts, 0));
      const multiplier = Math.max(1, asNumber(row?.multiplier, 100));
      const direction = String(row?.quantity_direction || "").toUpperCase();
      const sign = direction === "SHORT" ? 1 : direction === "LONG" ? -1 : 0;
      if (!sign) return sum;
      return sum + (avg * contracts * multiplier * sign);
    }, 0);
    const currentPnlUsd = rows.reduce((sum, row) => {
      const avg = asNumber(row?.average_open_price, NaN);
      const mark = asNumber(row?.mark_price, NaN);
      if (!Number.isFinite(avg) || !Number.isFinite(mark)) return sum;
      const contracts = Math.max(0, asNumber(row?.contracts, 0));
      const multiplier = Math.max(1, asNumber(row?.multiplier, 100));
      const direction = String(row?.quantity_direction || "").toUpperCase();
      const sign = direction === "SHORT" ? 1 : direction === "LONG" ? -1 : 0;
      if (!sign) return sum;
      return sum + ((avg - mark) * contracts * multiplier * sign);
    }, 0);
    const maxProfitUsd = Math.max(0, netCreditUsd);
    const profitPct = maxProfitUsd > 0
      ? clamp(currentPnlUsd / Math.max(maxProfitUsd, 1), 0, 1.25)
      : null;

    const thetaPerDay = Math.abs(thetaExposure);
    const thetaRoi = thetaPerDay / Math.max(bpr, 1);
    const thetaAsPctCredit = thetaPerDay / Math.max(maxProfitUsd, 1);
    const thetaSmall =
      thetaRoi < CLOSE_WINNER_THETA_ROI_SMALL ||
      thetaAsPctCredit < CLOSE_WINNER_THETA_PCT_CREDIT_SMALL;

    const prior = state.close_winner_memory[positionKey] || {};
    const previousGammaAbs = asNumber(prior?.gamma_abs, 0);
    const gammaTrend = Number((gammaAbs - previousGammaAbs).toFixed(6));
    const gammaThreshold = closeWinnerGammaHighThreshold(strategy);
    const gammaRising =
      (dte <= CLOSE_WINNER_DTE_WINDOW_MAX &&
        (gammaAbs > gammaThreshold || gammaAccel > CLOSE_WINNER_GAMMA_ACCEL_THRESHOLD)) ||
      gammaTrend > CLOSE_WINNER_GAMMA_TREND_THRESHOLD;

    const hasEarningsBeforeExpiry = rows.some((row) => Boolean(row?.has_earnings_before_expiry));
    const intentionalEarnings = rows.some((row) => Boolean(row?.is_earnings_intentional));
    const daysToEarningsValues = rows
      .map((row) => asNumber(row?.days_to_earnings, NaN))
      .filter((value) => Number.isFinite(value));
    const minDaysToEarnings = daysToEarningsValues.length ? Math.min(...daysToEarningsValues) : null;
    const intentionalEarningsLock =
      hasEarningsBeforeExpiry &&
      intentionalEarnings &&
      Number.isFinite(minDaysToEarnings) &&
      minDaysToEarnings <= EARNINGS_ACT_NOW_MAX_DAYS;

    const stressByTouch = touch >= CLOSE_WINNER_STRESS_TOUCH_GATE;
    const stressByRiskRules = rows.some((row) =>
      (row.items || []).some((item) => {
        const group = String(item?.group || "").toUpperCase();
        if (group !== "RISK") return false;
        const tier = String(item?.tier || "").toUpperCase();
        const severity = String(item?.severity_tier || "").toUpperCase();
        return tier === "ACT_NOW" || severity === "CRITICAL" || severity === "HIGH";
      })
    );
    const underStress = stressByTouch || stressByRiskRules;

    const profitCandidate = Number.isFinite(profitPct) && profitPct >= CLOSE_WINNER_PROFIT_MIN;
    const confirmation = thetaSmall || gammaRising || dte <= CLOSE_WINNER_DTE_WINDOW_MAX;

    let rawStatus = "NONE";
    if (hasShortPremiumStructure && profitCandidate) {
      if (
        profitPct >= CLOSE_WINNER_STRONG_PROFIT ||
        (thetaSmall && gammaRising)
      ) rawStatus = "STRONG_CLOSE";
      else if (confirmation) rawStatus = "SUGGEST_CLOSE";
      else rawStatus = "INFO";
    }

    const controls = state.close_winner_controls[positionKey] || {};
    const snoozedUntil = controls?.snoozed_until || null;
    const snoozedUntilMs = snoozedUntil ? Date.parse(snoozedUntil) : NaN;
    const ignoreThisCycle = String(controls?.ignore_cycle_key || "") === String(cycleKey || "");
    const snoozedActive = Number.isFinite(snoozedUntilMs) && nowMs < snoozedUntilMs;

    const reasons = [];
    if (Number.isFinite(profitPct)) {
      reasons.push(`+${(profitPct * 100).toFixed(1)}% max profit captured`);
    }
    if (thetaSmall) reasons.push("remaining theta yield is low");
    if (gammaRising) reasons.push("gamma is accelerating");
    if (!thetaSmall && !gammaRising && dte <= CLOSE_WINNER_DTE_WINDOW_MAX) reasons.push("inside 21 DTE management window");

    const suppressedReasons = [];
    if (intentionalEarningsLock) suppressedReasons.push("intentional earnings hold active");
    if (underStress) suppressedReasons.push("position currently under stress");
    if (CLOSE_WINNER_DISABLE_IN_AGGRESSIVE && riskModeNormalized === "AGGRESSIVE") {
      suppressedReasons.push("disabled in aggressive mode");
    }
    if (snoozedActive) suppressedReasons.push(`snoozed until ${snoozedUntil}`);
    if (ignoreThisCycle) suppressedReasons.push("ignored for current cycle");

    let status = rawStatus;
    if (suppressedReasons.length) status = "NONE";

    const profitScore = Number.isFinite(profitPct)
      ? clamp((profitPct - CLOSE_WINNER_PROFIT_MIN) / 0.3, 0, 1)
      : 0;
    const thetaScore = clamp((CLOSE_WINNER_THETA_ROI_SMALL - thetaRoi) / CLOSE_WINNER_THETA_ROI_SMALL, 0, 1);
    const gammaScore = clamp(
      (gammaAccel - CLOSE_WINNER_GAMMA_ACCEL_THRESHOLD) / CLOSE_WINNER_GAMMA_ACCEL_THRESHOLD,
      0,
      1
    );
    const score = Math.round(100 * ((0.55 * profitScore) + (0.25 * thetaScore) + (0.2 * gammaScore)));

    const nextSteps =
      status === "STRONG_CLOSE"
        ? ["Close to harvest profits and free buying power", "Roll only if keeping the directional thesis"]
        : status === "SUGGEST_CLOSE"
          ? ["Consider closing winner to reduce tail risk", "Optional: roll to next cycle if still desired"]
          : status === "INFO"
            ? ["Monitor for theta decay slowdown or gamma acceleration"]
            : [];

    const signal = {
      position_key: positionKey,
      symbol,
      strategy,
      status,
      raw_status: rawStatus,
      severity: closeWinnerSeverity(status),
      score,
      dte,
      bpr_usd: Number(bpr.toFixed(2)),
      short_delta_abs: Number(maxShortDelta.toFixed(3)),
      touch_probability: Number(touch.toFixed(3)),
      position_delta: Number(sideDirectionalDelta.toFixed(2)),
      theta_per_day: Number(thetaPerDay.toFixed(2)),
      theta_roi: Number(thetaRoi.toFixed(6)),
      theta_pct_credit: Number(thetaAsPctCredit.toFixed(6)),
      gamma_abs: Number(gammaAbs.toFixed(6)),
      gamma_accel: Number(gammaAccel.toFixed(6)),
      gamma_trend: Number(gammaTrend.toFixed(6)),
      max_profit_usd: Number(maxProfitUsd.toFixed(2)),
      current_pnl_usd: Number(currentPnlUsd.toFixed(2)),
      profit_pct: Number.isFinite(profitPct) ? Number(profitPct.toFixed(4)) : null,
      reasons,
      next_steps: nextSteps,
      has_earnings_before_expiry: hasEarningsBeforeExpiry,
      days_to_earnings: Number.isFinite(minDaysToEarnings) ? Number(minDaysToEarnings.toFixed(2)) : null,
      intentional_earnings_hold: intentionalEarningsLock,
      suppressed: status === "NONE" && rawStatus !== "NONE",
      suppressed_reasons: suppressedReasons,
      snoozed_until: snoozedUntil,
      ignore_cycle_key: controls?.ignore_cycle_key || null,
      email_eligible: closeWinnerEmailEligibleStatus(status),
      notify_score_jump_threshold: CLOSE_WINNER_NOTIFY_SCORE_JUMP,
      last_notified_at: prior?.last_notified_at || null,
      last_evaluated_at: nowIso,
    };

    state.close_winner_memory[positionKey] = {
      ...prior,
      symbol,
      strategy,
      dte,
      gamma_abs: signal.gamma_abs,
      gamma_accel: signal.gamma_accel,
      theta_roi: signal.theta_roi,
      profit_pct: signal.profit_pct,
      score: signal.score,
      status: signal.status,
      raw_status: signal.raw_status,
      last_notified_at: prior?.last_notified_at || null,
      last_evaluated_at: nowIso,
      snoozed_until: snoozedUntil,
      ignore_cycle_key: controls?.ignore_cycle_key || null,
    };

    output.set(positionKey, signal);
    if (status !== "NONE") {
      summaries.push({
        position_key: positionKey,
        symbol,
        strategy,
        dte,
        status,
        severity: signal.severity,
        score: signal.score,
        profit_pct: signal.profit_pct,
        theta_roi: signal.theta_roi,
        gamma_accel: signal.gamma_accel,
        reasons: signal.reasons,
        next_steps: signal.next_steps,
      });
    }
  }

  for (const key of Object.keys(state.close_winner_memory)) {
    if (!output.has(key) && !groups.has(key)) {
      delete state.close_winner_memory[key];
    }
  }

  return {
    by_position_key: output,
    summaries: summaries.sort((a, b) => {
      const sr = closeWinnerStatusRank(b.status) - closeWinnerStatusRank(a.status);
      if (sr !== 0) return sr;
      if (b.score !== a.score) return b.score - a.score;
      return String(a.symbol || "").localeCompare(String(b.symbol || ""));
    }),
  };
}

export function computeCapitalEfficiency({ mapped, totalBpr, netLiq }) {
  const groups = new Map();
  for (const row of mapped || []) {
    if (!capitalEfficiencySupportsStrategy(row?.strategy)) continue;
    const key = capitalEfficiencyGroupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const riskWeightTotal = Math.max(
    CAPITAL_EFFICIENCY_RISK_WEIGHT_DTE +
      CAPITAL_EFFICIENCY_RISK_WEIGHT_TOUCH +
      CAPITAL_EFFICIENCY_RISK_WEIGHT_GAMMA +
      CAPITAL_EFFICIENCY_RISK_WEIGHT_DELTA +
      CAPITAL_EFFICIENCY_RISK_WEIGHT_CONCENTRATION +
      CAPITAL_EFFICIENCY_RISK_WEIGHT_IVSHOCK,
    1e-8
  );

  const baseRows = [];
  for (const [positionKey, rows] of groups.entries()) {
    if (!rows.length) continue;
    const symbol = String(rows[0]?.symbol || "UNKNOWN").toUpperCase();
    const strategyType = deriveCapitalEfficiencyStrategy(rows);
    const dte = Math.max(0, Math.floor(Math.min(...rows.map((row) => asNumber(row?.dte, 9999)))));
    const legs = Math.max(
      1,
      rows.reduce((sum, row) => sum + Math.max(0, asNumber(row?.contracts, 0)), 0)
    );
    const bpr = Math.max(0, rows.reduce((sum, row) => sum + asNumber(row?.bpr, 0), 0));
    const capitalAtWork = strategyType === "covered_call"
      ? Math.max(0, rows.reduce((sum, row) => sum + asNumber(row?.covered_capital_at_work, 0), 0))
      : bpr;
    const thetaSigned = rows.reduce((sum, row) => sum + asNumber(row?.theta, 0), 0);
    const thetaPerDay = Math.abs(thetaSigned);
    const deltaNet = rows.reduce((sum, row) => sum + asNumber(row?.delta, 0), 0);
    const absDelta = Math.abs(deltaNet);
    const gammaNet = rows.reduce((sum, row) => sum + asNumber(row?.gamma, 0), 0);
    const touchFraction = clamp(Math.max(...rows.map((row) => asNumber(row?.touch_probability, 0))), 0, 1);
    const touchPct = touchFraction * 100;
    const gammaRisk = capitalEfficiencyGammaRisk(rows);
    const ivShockRaw = rows.reduce((max, row) => {
      const raw = firstFiniteNumber(row?.ivx5d_ch_pct, row?.view?.ivx_5d_change_pct);
      if (raw === null) return max;
      const asFraction = Math.abs(raw) > 1 ? raw / 100 : raw;
      return Math.max(max, asNumber(asFraction, 0));
    }, 0);
    const denominator = Math.max(0, capitalAtWork);
    const eligible =
      denominator >= CAPITAL_EFFICIENCY_MIN_BPR_FOR_RATIO &&
      thetaPerDay > 0;
    const thetaROBP = eligible ? (thetaPerDay / denominator) : null;
    const thetaROBP_pct = thetaROBP === null ? null : (thetaROBP * 100);
    const thetaROBP_display_pct =
      thetaROBP_pct === null
        ? null
        : Math.min(thetaROBP_pct, CAPITAL_EFFICIENCY_THETA_ROBP_DISPLAY_CAP_PCT);
    const thetaROBP_scale_warning = thetaROBP_pct !== null && thetaROBP_pct > CAPITAL_EFFICIENCY_THETA_ROBP_DISPLAY_CAP_PCT;
    const daysToEarnings = (() => {
      const values = rows
        .map((row) => asNumber(row?.days_to_earnings, NaN))
        .filter((v) => Number.isFinite(v));
      return values.length ? Math.min(...values) : null;
    })();

    baseRows.push({
      position_key: positionKey,
      symbol,
      strategy_type: strategyType,
      dte,
      legs,
      eligible,
      bpr,
      capital_at_work: Number(capitalAtWork.toFixed(2)),
      theta_per_day: Number(thetaPerDay.toFixed(4)),
      theta_raw: Number(thetaSigned.toFixed(6)),
      theta_after_multiplier: Number(thetaSigned.toFixed(6)),
      multiplier_used: (() => {
        const uniqueMultipliers = [...new Set(rows.map((row) => Math.abs(asNumber(row?.multiplier, 100))))];
        return uniqueMultipliers.length === 1 ? uniqueMultipliers[0] : uniqueMultipliers;
      })(),
      position_delta: Number(deltaNet.toFixed(4)),
      abs_delta: Number(absDelta.toFixed(4)),
      position_gamma: Number(gammaNet.toFixed(6)),
      touch_pct: Number(touchPct.toFixed(2)),
      touch_probability: Number(touchFraction.toFixed(4)),
      iv_shock: Number(ivShockRaw.toFixed(4)),
      thetaROBP,
      thetaROBP_pct,
      thetaROBP_display_pct,
      thetaROBP_scale_warning,
      gammaRisk,
      days_to_earnings: daysToEarnings,
      has_earnings_before_expiry: rows.some((row) => Boolean(row?.has_earnings_before_expiry)),
      is_earnings_intentional: rows.some((row) => Boolean(row?.is_earnings_intentional)),
    });
  }

  const eligibleRows = baseRows.filter((row) => row.eligible && Number.isFinite(row.thetaROBP));
  const thetaRobsForNorm = eligibleRows
    .map((row) => row.thetaROBP)
    .filter((value) => Number.isFinite(value));
  const usePortfolioDistribution =
    CAPITAL_EFFICIENCY_USE_PORTFOLIO_DISTRIBUTION &&
    thetaRobsForNorm.length >= CAPITAL_EFFICIENCY_MIN_POSITIONS_FOR_PORTFOLIO_DISTRIBUTION;
  let normLow = CAPITAL_EFFICIENCY_FALLBACK_THETA_ROBP_LOW;
  let normHigh = CAPITAL_EFFICIENCY_FALLBACK_THETA_ROBP_HIGH;
  if (usePortfolioDistribution) {
    const p10 = capitalEfficiencyPercentile(thetaRobsForNorm, 0.1);
    const p90 = capitalEfficiencyPercentile(thetaRobsForNorm, 0.9);
    if (Number.isFinite(p10) && Number.isFinite(p90) && p90 > p10) {
      normLow = p10;
      normHigh = p90;
    }
  }
  if (!(normHigh > normLow)) {
    normHigh = normLow + 1e-9;
  }
  const carryMedian = capitalEfficiencyPercentile(
    thetaRobsForNorm,
    0.5
  ) || ((normLow + normHigh) / 2);
  const byPositionKey = new Map();
  const positions = [];

  for (const row of baseRows) {
    // Concentration risk measures account capital at risk, not share of the
    // currently deployed option book. A single small position is 100% of the
    // option book but is not necessarily concentrated relative to net liq.
    const concentration = netLiq > 0 ? (row.bpr / netLiq) : 0;
    const riskDefined = strategyIsRiskDefined(row.strategy_type);
    const concentrationLimit = riskDefined ? RISK_POLICY.definedPositionCap : RISK_POLICY.undefinedPositionCap;
    const concentrationUtilization = concentrationLimit > 0 ? concentration / concentrationLimit : 0;
    const dteRisk = capitalEfficiencyTimeRisk(row.dte);
    const touchRisk = capitalEfficiencyTouchRisk(row.touch_probability);
    const gammaRisk = clamp(row.gammaRisk, 0, 1);
    const deltaRisk = clamp(row.abs_delta / Math.max(CAPITAL_EFFICIENCY_DELTA_LIMIT, 1), 0, 1);
    const concRisk = capitalEfficiencyConcentrationRisk(concentrationUtilization);
    const ivShockRisk = capitalEfficiencyIvShockRisk(row.iv_shock);
    const riskPenalty = row.eligible
      ? clamp(
        (
          (CAPITAL_EFFICIENCY_RISK_WEIGHT_DTE * dteRisk) +
          (CAPITAL_EFFICIENCY_RISK_WEIGHT_TOUCH * touchRisk) +
          (CAPITAL_EFFICIENCY_RISK_WEIGHT_GAMMA * gammaRisk) +
          (CAPITAL_EFFICIENCY_RISK_WEIGHT_DELTA * deltaRisk) +
          (CAPITAL_EFFICIENCY_RISK_WEIGHT_CONCENTRATION * concRisk) +
          (CAPITAL_EFFICIENCY_RISK_WEIGHT_IVSHOCK * ivShockRisk)
        ) / riskWeightTotal,
        0,
        1
      )
      : null;
    const effRaw = row.eligible ? row.thetaROBP : null;
    const effWinsorized = row.eligible
      ? clamp(effRaw, normLow, normHigh)
      : null;
    const effNorm = row.eligible
      ? clamp((effWinsorized - normLow) / Math.max(normHigh - normLow, 1e-9), 0, 1)
      : null;
    const carryScore = row.eligible ? (10 + (90 * effNorm)) : null;
    const riskMultiplier = row.eligible
      ? Math.max(
        CAPITAL_EFFICIENCY_RISK_MULTIPLIER_FLOOR,
        1 - (CAPITAL_EFFICIENCY_RISK_MULTIPLIER_LINEAR_FACTOR * clamp(riskPenalty, 0, 1))
      )
      : null;
    const score = row.eligible
      ? clamp(carryScore * riskMultiplier, 5, 100)
      : null;
    const relCarry = row.eligible
      ? (effRaw / Math.max(carryMedian, 1e-9))
      : null;
    const isDeadCapital = Boolean(
      row.eligible &&
      score < CAPITAL_EFFICIENCY_SCORE_DEAD_MAX &&
      relCarry <= CAPITAL_EFFICIENCY_LOW_CARRY_RELATIVE &&
      riskPenalty <= CAPITAL_EFFICIENCY_DEAD_RISK_MAX &&
      row.dte >= CAPITAL_EFFICIENCY_DEAD_DTE_MIN &&
      row.touch_probability <= CAPITAL_EFFICIENCY_DEAD_TOUCH_MAX &&
      gammaRisk <= CAPITAL_EFFICIENCY_DEAD_GAMMA_MAX &&
      row.theta_per_day >= CAPITAL_EFFICIENCY_MIN_THETA_FOR_DEAD
    );
    const isHighRiskLowReward = Boolean(
      row.eligible &&
      score < CAPITAL_EFFICIENCY_SCORE_DEAD_MAX &&
      relCarry < 1 &&
      riskPenalty >= CAPITAL_EFFICIENCY_HIGH_RISK_MIN
    );
    const isEfficient = Boolean(
      row.eligible &&
      score >= CAPITAL_EFFICIENCY_SCORE_EFFICIENT_MIN
    );
    const isNeutral = Boolean(
      row.eligible &&
      !isHighRiskLowReward &&
      !isDeadCapital &&
      !isEfficient &&
      score >= CAPITAL_EFFICIENCY_SCORE_NEUTRAL_MIN
    );
    const isMonitor = Boolean(
      row.eligible &&
      !isHighRiskLowReward &&
      !isDeadCapital &&
      !isEfficient &&
      !isNeutral &&
      score >= CAPITAL_EFFICIENCY_SCORE_MONITOR_MIN
    );

    let grade = "N_A";
    if (row.eligible) {
      if (isHighRiskLowReward) grade = "HIGH_RISK_LOW_REWARD";
      else if (isDeadCapital) grade = "DEAD_CAPITAL";
      else if (isEfficient) grade = "EFFICIENT";
      else if (isNeutral) grade = "NEUTRAL";
      else if (isMonitor) grade = "MONITOR";
      else grade = "REVIEW";
    }

    const contributionRows = [
      { key: "DTE_RISK", label: "Near expiry", value: (CAPITAL_EFFICIENCY_RISK_WEIGHT_DTE / riskWeightTotal) * dteRisk },
      { key: "TOUCH_RISK", label: "High touch probability", value: (CAPITAL_EFFICIENCY_RISK_WEIGHT_TOUCH / riskWeightTotal) * touchRisk },
      { key: "GAMMA_RISK", label: "Gamma risk elevated", value: (CAPITAL_EFFICIENCY_RISK_WEIGHT_GAMMA / riskWeightTotal) * gammaRisk },
      { key: "DELTA_RISK", label: "Directional delta elevated", value: (CAPITAL_EFFICIENCY_RISK_WEIGHT_DELTA / riskWeightTotal) * deltaRisk },
      { key: "CONCENTRATION_RISK", label: "Concentration elevated", value: (CAPITAL_EFFICIENCY_RISK_WEIGHT_CONCENTRATION / riskWeightTotal) * concRisk },
      { key: "IVSHOCK_RISK", label: "IV shock elevated", value: (CAPITAL_EFFICIENCY_RISK_WEIGHT_IVSHOCK / riskWeightTotal) * ivShockRisk },
    ]
      .sort((a, b) => b.value - a.value);
    const topRiskDrivers = contributionRows.slice(0, 2).filter((driver) => driver.value > 0);
    const carryDriverText = !row.eligible
      ? "Carry unavailable"
      : relCarry <= CAPITAL_EFFICIENCY_LOW_CARRY_RELATIVE
        ? `Carry below median (${relCarry.toFixed(2)}x)`
        : relCarry < 1
          ? `Carry slightly below median (${relCarry.toFixed(2)}x)`
          : `Carry above median (${relCarry.toFixed(2)}x)`;
    const riskDriverText = !row.eligible
      ? `Needs BPR ≥ $${CAPITAL_EFFICIENCY_MIN_BPR_FOR_RATIO} and positive theta`
      : topRiskDrivers.length
        ? topRiskDrivers[0].label
        : "Risk controlled";
    const explainDrivers = [carryDriverText, riskDriverText];
    const drivers = [
      !row.eligible
        ? "N_A"
        : relCarry <= CAPITAL_EFFICIENCY_LOW_CARRY_RELATIVE
          ? "CARRY_LT_60PCT_MEDIAN"
          : relCarry < 1
            ? "CARRY_LT_MEDIAN"
            : "CARRY_GT_MEDIAN",
      ...topRiskDrivers.map((driver) => driver.key),
    ];
    if (row.thetaROBP_scale_warning) drivers.push("THETA_SCALING_WARNING");
    const explain = !row.eligible
      ? `N/A for efficiency scoring: requires short premium with positive theta and BPR ≥ $${CAPITAL_EFFICIENCY_MIN_BPR_FOR_RATIO}.`
      : `${carryDriverText}; key risk drivers: ${topRiskDrivers.map((driver) => driver.label).join(", ") || "none"}.`;
    const nextStep = !row.eligible
      ? null
      : row.dte <= 7 && row.touch_probability >= 0.5
        ? "Consider reducing or rolling to extend duration."
        : gammaRisk >= 0.7
          ? "Reduce gamma exposure by rolling untested side or sizing down."
          : relCarry <= CAPITAL_EFFICIENCY_LOW_CARRY_RELATIVE && riskPenalty < 0.4
            ? "Consider redeploying capital to a higher-carry setup."
            : "Monitor.";
    const efficiencyTier = row.eligible ? capitalEfficiencyTierFromScore(score) : "N_A";

    const signal = {
      position_key: row.position_key,
      symbol: row.symbol,
      displaySymbol: row.symbol,
      strategyType: row.strategy_type,
      strategyLabel: strategyDisplayLabel(row.strategy_type),
      thesisLabel: strategyThesisLabel(row.strategy_type),
      dte: row.dte,
      legs: row.legs,
      inScope: row.eligible,
      thetaPerDay: Number(row.theta_per_day.toFixed(2)),
      bpr: Number(row.bpr.toFixed(2)),
      touchPct: Number(row.touch_pct.toFixed(1)),
      positionDelta: Number(row.position_delta.toFixed(2)),
      positionGamma: Number(row.position_gamma.toFixed(4)),
      capitalAtWork: Number((asNumber(row.capital_at_work, row.bpr)).toFixed(2)),
      thetaROBP: effRaw === null ? null : Number(effRaw.toFixed(6)),
      thetaROBP_pct: row.thetaROBP_pct === null ? null : Number(row.thetaROBP_pct.toFixed(4)),
      thetaROBP_display_pct: row.thetaROBP_display_pct === null ? null : Number(row.thetaROBP_display_pct.toFixed(4)),
      thetaROBP_scale_warning: row.thetaROBP_scale_warning,
      eff_pct_per_day: row.thetaROBP_pct === null ? null : Number(row.thetaROBP_pct.toFixed(2)),
      carryScore: carryScore === null ? null : Number(carryScore.toFixed(2)),
      riskPenalty: riskPenalty === null ? null : Number(riskPenalty.toFixed(4)),
      riskPenaltyPct: riskPenalty === null ? null : Number((riskPenalty * 100).toFixed(1)),
      riskMultiplier: riskMultiplier === null ? null : Number(clamp(riskMultiplier, 0, 1).toFixed(4)),
      riskAdjThetaScore: score === null ? null : Number(score.toFixed(2)),
      efficiencyScore: score === null ? null : Number(score.toFixed(2)),
      efficiencyTier,
      grade,
      drivers,
      explainDrivers,
      explain,
      nextSteps: nextStep ? [nextStep] : [],
      riskDefined,
      eventFlag: row.has_earnings_before_expiry ? "earnings" : "non_earnings",
      managementState: row.management_state || null,
      managementUrgency: row.action_urgency || null,
      statusReason: row.status_reason || "",
      rel_carry: relCarry === null ? null : Number(relCarry.toFixed(4)),
      debugScaling: {
        theta_day_raw: Number(row.theta_raw.toFixed(6)),
        theta_day_after_multiplier: Number(row.theta_after_multiplier.toFixed(6)),
        contracts: row.legs,
        multiplier_used: row.multiplier_used,
        bpr: Number(row.bpr.toFixed(2)),
        thetaROBP: effRaw === null ? null : Number(effRaw.toFixed(6)),
        thetaROBP_displayPct: row.thetaROBP_display_pct === null ? null : Number(row.thetaROBP_display_pct.toFixed(4)),
        check_scaling: row.thetaROBP_scale_warning,
      },
      riskBreakdown: {
        touchRisk: Number(touchRisk.toFixed(4)),
        dteRisk: Number(dteRisk.toFixed(4)),
        gammaRisk: Number(gammaRisk.toFixed(4)),
        gammaDanger: Number(gammaRisk.toFixed(4)),
        deltaRisk: Number(deltaRisk.toFixed(4)),
        concRisk: Number(concRisk.toFixed(4)),
        ivShockRisk: Number(ivShockRisk.toFixed(4)),
        concentration: Number(concentration.toFixed(4)),
        concentrationLimit: Number(concentrationLimit.toFixed(4)),
        concentrationUtilization: Number(concentrationUtilization.toFixed(4)),
        contributions: topRiskDrivers.map((driver) => ({
          key: driver.key,
          label: driver.label,
          value: Number(driver.value.toFixed(4)),
        })),
      },
      earningsDays: Number.isFinite(row.days_to_earnings) ? Number(row.days_to_earnings.toFixed(2)) : null,
      earningsBeforeExpiry: Boolean(row.has_earnings_before_expiry),
      earningsIntentional: Boolean(row.is_earnings_intentional),
    };

    byPositionKey.set(row.position_key, signal);
    positions.push(signal);
  }

  positions.sort((a, b) => {
    const gradeDiff = capitalEfficiencyGradeRank(a.grade) - capitalEfficiencyGradeRank(b.grade);
    if (gradeDiff !== 0) return gradeDiff;
    const bScore = firstFiniteNumber(b.efficiencyScore, -1) ?? -1;
    const aScore = firstFiniteNumber(a.efficiencyScore, -1) ?? -1;
    if (bScore !== aScore) {
      return bScore - aScore;
    }
    const bRobp = firstFiniteNumber(b.thetaROBP, -1);
    const aRobp = firstFiniteNumber(a.thetaROBP, -1);
    if (bRobp !== aRobp) {
      return bRobp - aRobp;
    }
    if (a.riskPenalty !== b.riskPenalty) return a.riskPenalty - b.riskPenalty;
    if (b.bpr !== a.bpr) return b.bpr - a.bpr;
    return String(a.symbol || "").localeCompare(String(b.symbol || ""));
  });

  const inScopePositions = positions.filter((row) => Boolean(row.inScope));
  const totalThetaPerDay = inScopePositions.reduce((sum, row) => sum + asNumber(row.thetaPerDay, 0), 0);
  const totalCapitalInScope = inScopePositions.reduce(
    (sum, row) => sum + asNumber(row.capitalAtWork, row.bpr, 0),
    0
  );
  const weightedRiskAdjScore =
    totalCapitalInScope > 0
      ? inScopePositions.reduce(
        (sum, row) => sum + (asNumber(row.efficiencyScore, 0) * asNumber(row.capitalAtWork, row.bpr, 0)),
        0
      ) / totalCapitalInScope
      : null;
  const efficientCapitalBpr = positions
    .filter((row) => row.grade === "EFFICIENT")
    .reduce((sum, row) => sum + asNumber(row.capitalAtWork, row.bpr, 0), 0);
  const deadCapitalBpr = positions
    .filter((row) => row.grade === "DEAD_CAPITAL")
    .reduce((sum, row) => sum + asNumber(row.capitalAtWork, row.bpr, 0), 0);
  const highRiskLowRewardBpr = positions
    .filter((row) => row.grade === "HIGH_RISK_LOW_REWARD")
    .reduce((sum, row) => sum + asNumber(row.capitalAtWork, row.bpr, 0), 0);

  return {
    by_position_key: byPositionKey,
    portfolioSummary: {
      thetaROBP: totalCapitalInScope > 0 ? Number((totalThetaPerDay / totalCapitalInScope).toFixed(6)) : null,
      thetaROBP_pct: totalCapitalInScope > 0 ? Number((100 * (totalThetaPerDay / totalCapitalInScope)).toFixed(4)) : null,
      thetaROBP_display_pct:
        totalCapitalInScope > 0
          ? Number(Math.min(100 * (totalThetaPerDay / totalCapitalInScope), CAPITAL_EFFICIENCY_THETA_ROBP_DISPLAY_CAP_PCT).toFixed(4))
          : null,
      thetaROBP_scale_warning:
        totalCapitalInScope > 0 &&
        (100 * (totalThetaPerDay / totalCapitalInScope)) > CAPITAL_EFFICIENCY_THETA_ROBP_DISPLAY_CAP_PCT,
      weightedRiskAdjScore: weightedRiskAdjScore === null ? null : Number(weightedRiskAdjScore.toFixed(2)),
      totalThetaPerDay: Number(totalThetaPerDay.toFixed(2)),
      totalBpr: Number(totalCapitalInScope.toFixed(2)),
      efficientCapitalBpr: Number(efficientCapitalBpr.toFixed(2)),
      efficientCapitalPct: Number((efficientCapitalBpr / Math.max(totalCapitalInScope, 1)).toFixed(4)),
      deadCapitalBpr: Number(deadCapitalBpr.toFixed(2)),
      highRiskLowRewardBpr: Number(highRiskLowRewardBpr.toFixed(2)),
      inScopePositions: inScopePositions.length,
      totalPortfolioBpr: Number(asNumber(totalBpr, 0).toFixed(2)),
      minBprForRatio: CAPITAL_EFFICIENCY_MIN_BPR_FOR_RATIO,
      thetaROBPDisplayCapPct: CAPITAL_EFFICIENCY_THETA_ROBP_DISPLAY_CAP_PCT,
      medianEff: Number(carryMedian.toFixed(6)),
      normalization: {
        mode: usePortfolioDistribution ? "portfolio_percentiles" : "static_anchors",
        low: Number(normLow.toFixed(6)),
        high: Number(normHigh.toFixed(6)),
      },
    },
    positions,
  };
}

function previousOpenPositionsRiskScore(state, todayKey) {
  const entries = Object.entries(state?.daily || {})
    .filter(([date]) => date !== todayKey)
    .sort((a, b) => a[0].localeCompare(b[0]));
  if (!entries.length) return null;
  const [, latest] = entries[entries.length - 1];
  return firstFiniteNumber(latest?.open_positions_prs, latest?.open_positions_risk_score, latest?.health_score);
}

function openPositionsStateFromRisk({
  hardBreach,
  sustainedBreach,
  nearLimit,
  riskIncreasing,
  actionableCount,
}) {
  if (hardBreach || sustainedBreach) return "RED";
  if (nearLimit || riskIncreasing || actionableCount > 0) return "YELLOW";
  return "GREEN";
}

function healthScoreFromOpenPositionsRisk({
  hasPositions,
  portfolioRiskScore,
  openPositionsState,
  accelerationDelta,
}) {
  if (!hasPositions) return 100;
  const scoreBase = 100 - (asNumber(portfolioRiskScore, 0) * 4.2);
  const accelerationPenalty = asNumber(accelerationDelta, 0) >= 5 ? 6 : 0;
  let score = Math.round(clamp(scoreBase - accelerationPenalty, 0, 100));
  if (openPositionsState === "RED") score = Math.min(score, 55);
  else if (openPositionsState === "YELLOW") score = Math.min(score, 85);
  else score = Math.max(score, 88);
  return Math.round(clamp(score, 0, 100));
}

function computeOpenPositionsRisk({
  mapped,
  totalBpr,
  dynamicLimits,
  netDelta,
  bprUsedPctNetliq,
  state,
  today,
}) {
  if (!Array.isArray(mapped) || mapped.length === 0) {
    return {
      score: 0,
      state: "GREEN",
      warning_count: 0,
      dte_le_5_count: 0,
      short_strike_breached_count: 0,
      gamma_high_dte_le_7_count: 0,
      delta_outside_envelope: false,
      delta_near_envelope: false,
      action_queue_count: 0,
      hard_breach: false,
      sustained_breach: false,
      acceleration_delta: 0,
      acceleration_smoothed: 0,
      risk_ema: 0,
      actionable_drivers: [],
      top_drivers: [],
      debug: {
        triggered_rule: "NO_OPEN_POSITIONS",
        breach_flags: {},
        excluded_positions: [],
      },
      rows: [],
    };
  }

  const shortDeltaWatch = asNumber(dynamicLimits?.short_delta_watch, 0.3);
  const shortDeltaActNow = asNumber(dynamicLimits?.short_delta_act_now, 0.35);
  const bprCapPct = asNumber(dynamicLimits?.bpr_max_pct, NaN);
  const deltaLimitAbs = asNumber(dynamicLimits?.delta_abs_limit, NaN);
  const absNetDelta = Math.abs(asNumber(netDelta, 0));
  const deltaOutsideEnvelopeHard =
    Number.isFinite(deltaLimitAbs) && deltaLimitAbs > 0
      ? absNetDelta >= (deltaLimitAbs * OPEN_POSITIONS_RED_DELTA_BUFFER_MULT)
      : false;
  const deltaOutsideEnvelope =
    Number.isFinite(deltaLimitAbs) && deltaLimitAbs > 0
      ? absNetDelta >= deltaLimitAbs
      : false;
  const deltaNearEnvelope =
    Number.isFinite(deltaLimitAbs) && deltaLimitAbs > 0
      ? absNetDelta >= (deltaLimitAbs * OPEN_POSITIONS_NEAR_DELTA_BAND) && absNetDelta < deltaLimitAbs
      : false;
  const bprOutsideCapHard =
    Number.isFinite(bprCapPct) && bprCapPct > 0
      ? asNumber(bprUsedPctNetliq, 0) >= (bprCapPct * OPEN_POSITIONS_RED_BPR_BUFFER_MULT)
      : false;
  const bprOutsideCap =
    Number.isFinite(bprCapPct) && bprCapPct > 0
      ? asNumber(bprUsedPctNetliq, 0) >= bprCapPct
      : false;
  const bprNearCap =
    Number.isFinite(bprCapPct) && bprCapPct > 0
      ? asNumber(bprUsedPctNetliq, 0) >= (bprCapPct * OPEN_POSITIONS_NEAR_BPR_BAND) &&
        asNumber(bprUsedPctNetliq, 0) < bprCapPct
      : false;

  const weightFallback = mapped.length > 0 ? 1 / mapped.length : 0;
  const excludedPositions = [];
  const scoredRows = mapped.map((row) => {
    const dte = asNumber(row.dte, 9999);
    const touch = asNumber(row.touch_probability, 0);
    const shortDeltaAbs = asNumber(row.short_strike_abs_delta_max, 0);
    const deltaAbs = Math.abs(asNumber(row.delta, 0));
    const deltaContributionPct = absNetDelta > 0 ? deltaAbs / absNetDelta : 0;
    const bprContributionPct = totalBpr > 0 ? asNumber(row.bpr, 0) / totalBpr : 0;
    const gammaTier = gammaRiskTierFromItems(row.items || []);
    const gammaHighAndDteLe7 = gammaTier === "HIGH" && dte <= 7;
    const breached = isShortStrikeBreached(row);
    const criticalDteTouch = dte <= 2 && touch >= OPEN_POSITIONS_CRITICAL_TOUCH;
    const hardPositionBreach = breached || criticalDteTouch;
    const adverseShock = adverseVolShockForPosition(row);
    const volShockPoints = volShockRiskPoints(row.ivx5d_ch_pct, adverseShock);
    const dtePoints = dteRiskPoints(dte);
    const touchPoints = touchRiskPoints(touch);
    const deltaPoints = deltaDriftPoints(shortDeltaAbs, shortDeltaWatch, shortDeltaActNow);
    const gammaPoints = gammaRiskPoints(gammaTier, dte);
    const breachPoints = hardPositionBreach ? 4 : 0;
    const raw = dtePoints + touchPoints + deltaPoints + gammaPoints + volShockPoints + breachPoints;
    const weight = totalBpr > 0 ? clamp(asNumber(row.bpr, 0) / totalBpr, 0, 1) : weightFallback;
    const weighted = raw * weight;
    const positionState = hardPositionBreach || raw >= 18 ? "RED" : raw >= 8 ? "YELLOW" : "GREEN";
    const meaningfulDriver =
      deltaContributionPct >= OPEN_POSITIONS_DRIVER_DELTA_MIN ||
      bprContributionPct >= OPEN_POSITIONS_DRIVER_BPR_MIN;
    const actionTier = positionState === "RED" || positionState === "YELLOW";
    const countsTowardActionability = actionTier && (meaningfulDriver || hardPositionBreach);
    if (actionTier && !countsTowardActionability) {
      excludedPositions.push({
        symbol: row.symbol,
        reason: "Minor contributor below driver thresholds",
        delta_contribution_pct: Number(deltaContributionPct.toFixed(4)),
        bpr_contribution_pct: Number(bprContributionPct.toFixed(4)),
      });
    }
    return {
      symbol: row.symbol,
      dte,
      raw,
      weighted,
      weight,
      position_state: positionState,
      dte_le_5: dte <= 5,
      breached,
      critical_dte_touch: criticalDteTouch,
      hard_position_breach: hardPositionBreach,
      gamma_high_dte_le_7: gammaHighAndDteLe7,
      delta_contribution_pct: Number(deltaContributionPct.toFixed(4)),
      bpr_contribution_pct: Number(bprContributionPct.toFixed(4)),
      meaningful_driver: meaningfulDriver,
      counts_toward_actionability: countsTowardActionability,
      drivers: {
        dte: dtePoints,
        touch: touchPoints,
        delta: deltaPoints,
        gamma: gammaPoints,
        vol_shock: volShockPoints,
        breach: breachPoints,
      },
    };
  });

  const score = Number(scoredRows.reduce((sum, row) => sum + row.weighted, 0).toFixed(2));
  const actionableRows = scoredRows.filter((row) => row.counts_toward_actionability);
  const warningCount = actionableRows.length;
  const dteLe5Count = scoredRows.filter((row) => row.dte_le_5).length;
  const shortStrikeBreachedCount = scoredRows.filter((row) => row.breached).length;
  const criticalDteTouchCount = scoredRows.filter((row) => row.critical_dte_touch).length;
  const gammaHighAndDteLe7Count = scoredRows.filter((row) => row.gamma_high_dte_le_7).length;
  const prevScore = previousOpenPositionsRiskScore(state, today);
  const prevEma = asNumber(state?.open_positions_risk_ema, NaN);
  const emaAlpha = clamp(asNumber(process.env.OPEN_POSITIONS_ACCEL_EMA_ALPHA, 0.4), 0.05, 0.95);
  const riskEma = Number.isFinite(prevEma)
    ? Number(((prevEma * (1 - emaAlpha)) + (score * emaAlpha)).toFixed(4))
    : score;
  const accelerationDelta = Number.isFinite(prevScore)
    ? Number((score - asNumber(prevScore, 0)).toFixed(2))
    : 0;
  const accelerationSmoothed = Number.isFinite(prevEma)
    ? Number((riskEma - prevEma).toFixed(2))
    : 0;

  state.open_positions_breach_streaks = state.open_positions_breach_streaks || {};
  const streaks = state.open_positions_breach_streaks;
  const advanceStreak = (key, breachedFlag) => {
    const next = breachedFlag ? (asNumber(streaks[key], 0) + 1) : 0;
    streaks[key] = next;
    return next;
  };
  const deltaBreachStreak = advanceStreak("delta_limit_breach", deltaOutsideEnvelope);
  const bprBreachStreak = advanceStreak("bpr_limit_breach", bprOutsideCap);
  const shortStrikeStreak = advanceStreak("short_strike_breach", shortStrikeBreachedCount > 0);
  const criticalDteTouchStreak = advanceStreak("critical_dte_touch_breach", criticalDteTouchCount > 0);
  const sustainedBreach =
    deltaBreachStreak >= OPEN_POSITIONS_SUSTAINED_BREACH_N ||
    bprBreachStreak >= OPEN_POSITIONS_SUSTAINED_BREACH_N ||
    shortStrikeStreak >= OPEN_POSITIONS_SUSTAINED_BREACH_N ||
    criticalDteTouchStreak >= OPEN_POSITIONS_SUSTAINED_BREACH_N;

  const hardBreach =
    deltaOutsideEnvelopeHard ||
    bprOutsideCapHard ||
    shortStrikeBreachedCount > 0 ||
    criticalDteTouchCount > 0;
  const nearLimit = deltaNearEnvelope || bprNearCap || deltaOutsideEnvelope || bprOutsideCap;
  const riskIncreasing = accelerationSmoothed >= OPEN_POSITIONS_ACCEL_PROMOTE_YELLOW;
  const stateValue = openPositionsStateFromRisk({
    hardBreach,
    sustainedBreach,
    nearLimit,
    riskIncreasing,
    actionableCount: warningCount,
  });

  const topDrivers = actionableRows
    .map((row) => ({
      symbol: row.symbol,
      dte: row.dte,
      weighted: row.weighted,
      raw: row.raw,
      position_state: row.position_state,
    }))
    .sort((a, b) => b.weighted - a.weighted)
    .slice(0, 3)
    .map((row) => `${row.symbol} DTE ${row.dte} (${row.position_state})`);
  const actionableDrivers = topDrivers.slice();
  let triggeredRule = "GREEN_WITHIN_LIMITS";
  if (hardBreach) triggeredRule = "HARD_BREACH";
  else if (sustainedBreach) triggeredRule = "SUSTAINED_BREACH";
  else if (nearLimit) triggeredRule = "NEAR_LIMIT";
  else if (riskIncreasing) triggeredRule = "ACCELERATION_WATCH";

  return {
    score,
    state: stateValue,
    warning_count: warningCount,
    dte_le_5_count: dteLe5Count,
    short_strike_breached_count: shortStrikeBreachedCount,
    gamma_high_dte_le_7_count: gammaHighAndDteLe7Count,
    delta_outside_envelope: deltaOutsideEnvelope,
    delta_near_envelope: deltaNearEnvelope,
    action_queue_count: warningCount,
    hard_breach: hardBreach,
    sustained_breach: sustainedBreach,
    acceleration_delta: accelerationDelta,
    acceleration_smoothed: accelerationSmoothed,
    risk_ema: riskEma,
    actionable_drivers: actionableDrivers,
    top_drivers: topDrivers,
    debug: {
      triggered_rule: triggeredRule,
      breach_flags: {
        hard_delta_breach: deltaOutsideEnvelopeHard,
        hard_bpr_breach: bprOutsideCapHard,
        short_strike_breach: shortStrikeBreachedCount > 0,
        critical_dte_touch_breach: criticalDteTouchCount > 0,
        sustained_breach: sustainedBreach,
        near_delta_limit: deltaNearEnvelope || deltaOutsideEnvelope,
        near_bpr_limit: bprNearCap || bprOutsideCap,
        risk_increasing: riskIncreasing,
      },
      thresholds: {
        red_delta_buffer_mult: OPEN_POSITIONS_RED_DELTA_BUFFER_MULT,
        red_bpr_buffer_mult: OPEN_POSITIONS_RED_BPR_BUFFER_MULT,
        near_delta_band: OPEN_POSITIONS_NEAR_DELTA_BAND,
        near_bpr_band: OPEN_POSITIONS_NEAR_BPR_BAND,
        sustained_n: OPEN_POSITIONS_SUSTAINED_BREACH_N,
        critical_touch: OPEN_POSITIONS_CRITICAL_TOUCH,
        driver_delta_min: OPEN_POSITIONS_DRIVER_DELTA_MIN,
        driver_bpr_min: OPEN_POSITIONS_DRIVER_BPR_MIN,
      },
      excluded_positions: excludedPositions,
      streaks: {
        delta_limit_breach: deltaBreachStreak,
        bpr_limit_breach: bprBreachStreak,
        short_strike_breach: shortStrikeStreak,
        critical_dte_touch_breach: criticalDteTouchStreak,
      },
    },
    rows: scoredRows,
  };
}

function severityFromContext({ tier, group, ruleId, metrics, proximityRaw, riskEstimate }) {
  const id = String(ruleId || "").toUpperCase();
  const normalizedTier = String(tier || "WATCH").toUpperCase();
  const normalizedGroup = String(group || "INFO").toUpperCase();

  if (normalizedGroup === "MAINTENANCE" && id.includes("50PCT")) return "LOW";

  if (normalizedTier === "ACT_NOW") {
    const bprCritical = asNumber(metrics.bpr_used_pct_netliq, 0) >= 0.65;
    const dteCritical = asNumber(metrics.dte, 999) <= 21;
    const shortDeltaCritical = asNumber(metrics.short_strike_abs_delta_max, 0) >= 0.45;
    const touchCritical = asNumber(metrics.touch_probability, 0) >= 0.75;
    const drawdownCritical = asNumber(metrics.drawdown_pct_from_peak, 0) >= 0.1;
    if (bprCritical || dteCritical || shortDeltaCritical || touchCritical || drawdownCritical) return "CRITICAL";
    if (proximityRaw >= 1.25 && riskEstimate >= 0.75) return "CRITICAL";
    return "HIGH";
  }
  if (normalizedTier === "PREPARE") return "MEDIUM";
  if (normalizedTier === "WATCH") return "LOW";
  if (normalizedGroup === "MAINTENANCE") return "LOW";
  return "INFO";
}

function timeSensitivityFromSeverity(severityTier, metrics) {
  const severity = String(severityTier || "INFO").toUpperCase();
  if (severity === "CRITICAL") return "IMMEDIATE";
  if (severity === "HIGH") return "TODAY";
  if (severity === "MEDIUM") {
    return asNumber(metrics.dte, 999) <= 25 ? "TODAY" : "THIS_WEEK";
  }
  return "THIS_WEEK";
}

function laneFromSeverity(severityTier) {
  const severity = String(severityTier || "INFO").toUpperCase();
  if (severity === "CRITICAL" || severity === "HIGH") return "ACT_NOW";
  if (severity === "MEDIUM") return "PREPARE";
  return "MAINTAIN";
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toDte(expiration, referenceNow = new Date()) {
  const exp = parseDate(expiration);
  if (!exp) return null;
  const nowDate = referenceNow instanceof Date ? new Date(referenceNow) : parseDate(referenceNow) || new Date();
  const ms = exp.setHours(0, 0, 0, 0) - nowDate.setHours(0, 0, 0, 0);
  return Math.ceil(ms / (1000 * 60 * 60 * 24));
}

function opMatch(metric, op, expected) {
  if (metric === null || metric === undefined || Number.isNaN(metric)) return false;
  switch (op) {
    case ">":
      return metric > expected;
    case ">=":
      return metric >= expected;
    case "<":
      return metric < expected;
    case "<=":
      return metric <= expected;
    case "==":
      return metric === expected;
    case "abs_gt":
      return Math.abs(metric) > expected;
    case "abs_gte":
      return Math.abs(metric) >= expected;
    case "abs_lte":
      return Math.abs(metric) <= expected;
    case "between_inclusive":
      return Array.isArray(expected) && metric >= expected[0] && metric <= expected[1];
    default:
      return false;
  }
}

function conditionMatch(condition, metrics) {
  if (condition.all && Array.isArray(condition.all)) {
    return condition.all.every((c) => conditionMatch(c, metrics));
  }
  if (condition.any && Array.isArray(condition.any)) {
    return condition.any.some((c) => conditionMatch(c, metrics));
  }
  return opMatch(metrics[condition.metric], condition.op, condition.value);
}

function findMissingMetrics(condition, metrics, out = new Set()) {
  if (!condition) return out;
  if (condition.all && Array.isArray(condition.all)) {
    for (const branch of condition.all) findMissingMetrics(branch, metrics, out);
    return out;
  }
  if (condition.any && Array.isArray(condition.any)) {
    for (const branch of condition.any) findMissingMetrics(branch, metrics, out);
    return out;
  }
  const metricName = condition.metric;
  const value = metrics?.[metricName];
  if (value === null || value === undefined || Number.isNaN(value)) {
    out.add(metricName);
  }
  return out;
}

function compareRuleItems(a, b) {
  const sev = (SEVERITY_RANK[b.severity_tier] || 0) - (SEVERITY_RANK[a.severity_tier] || 0);
  if (sev) return sev;
  const ts = (TIME_SENSITIVITY_RANK[b.time_sensitivity] || 0) - (TIME_SENSITIVITY_RANK[a.time_sensitivity] || 0);
  if (ts) return ts;
  const impact = asNumber(b.impact_score, 0) - asNumber(a.impact_score, 0);
  if (impact) return impact;
  const sym = String(a.symbol || "").localeCompare(String(b.symbol || ""));
  if (sym) return sym;
  return String(a.rule_id || "").localeCompare(String(b.rule_id || ""));
}

function positionStructure(position) {
  const type = String(position["instrument-type"] || position.instrument_type || "").toLowerCase();
  if (type.includes("option")) return "option";
  if (type.includes("future")) return "future";
  return "equity";
}

function inferStrategy(position) {
  const text = [
    position.strategy,
    position["strategy-type"],
    position["complex-order-strategy-type"],
    position.description,
    position["position-description"],
    position.symbol,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (text.includes("strangle")) return "short_strangle";
  if (text.includes("iron condor") || text.includes("iron_condor")) return "iron_condor";
  if (text.includes("vertical") || text.includes("spread")) return "spread";

  const optionMeta = parseOptionContractMeta(position.symbol);
  const direction = String(position["quantity-direction"] || position.quantity_direction || "").toLowerCase();
  const qty = asNumber(position.quantity, 0);
  const normalizedDirection = direction || (qty < 0 ? "short" : qty > 0 ? "long" : "");
  if (optionMeta?.option_type === "PUT" && normalizedDirection === "short") return "short_put";
  if (optionMeta?.option_type === "CALL" && normalizedDirection === "short") return "short_call";
  if (optionMeta?.option_type === "PUT" && normalizedDirection === "long") return "long_put";
  if (optionMeta?.option_type === "CALL" && normalizedDirection === "long") return "long_call";
  if (optionMeta) return "option";
  return positionStructure(position);
}

function parseOptionContractMeta(symbolText) {
  const compact = String(symbolText || "").toUpperCase().replace(/\s+/g, "");
  const match = compact.match(/^([A-Z./]{1,8})(\d{6})([CP])(\d{8})$/);
  if (!match) return null;
  const [, root, yymmdd, cp, strikeRaw] = match;
  const yy = Number(yymmdd.slice(0, 2));
  const mm = yymmdd.slice(2, 4);
  const dd = yymmdd.slice(4, 6);
  const strike = Number(strikeRaw) / 1000;
  const expirationDate = Number.isFinite(yy) ? `${2000 + yy}-${mm}-${dd}` : null;
  return {
    root,
    option_type: cp === "P" ? "PUT" : "CALL",
    strike: Number.isFinite(strike) ? strike : null,
    expiration_date: expirationDate,
  };
}

function underlyingSymbol(position) {
  return (
    position["underlying-symbol"] ||
    position.underlying_symbol ||
    position.symbol?.split(" ")[0] ||
    position.symbol ||
    "UNKNOWN"
  ).toUpperCase();
}

function calcPositionBpr(position) {
  const instrumentType = String(position["instrument-type"] || position.instrument_type || "").toLowerCase();
  const isOptionInstrument = instrumentType.includes("option");
  const direct = firstFiniteNumber(
    position.bpr_usd,
    position["bpr-usd"],
    position["maintenance-requirement"],
    position.maintenance_requirement,
    position["initial-requirement"],
    position.initial_requirement,
    position["margin-requirement"],
    position.margin_requirement,
    position["buying-power"],
    position.buying_power
  );
  if (direct !== null) return Math.abs(asNumber(direct));
  if (!isOptionInstrument) return 0;

  const qty = Math.abs(asNumber(position.quantity, 0));
  const mark = Math.abs(asNumber(
    position["mark-price"] ??
    position.mark_price ??
    position["last-price"] ??
    position.close_price ??
    position["close-price"] ??
    position.average_open_price ??
    position["average-open-price"],
    0
  ));
  const multiplier = isOptionInstrument ? 100 : 1;
  return qty * mark * multiplier;
}

function calcProfitPct(position) {
  const qty = asNumber(position.quantity, 0);
  const avg = Math.abs(asNumber(position["average-open-price"] ?? position.avg_price, 0));
  const mark = Math.abs(asNumber(position["mark-price"] ?? position.mark_price ?? position["last-price"], 0));
  if (!avg) return null;

  if (qty < 0) {
    const maxProfit = avg;
    const currentProfit = avg - mark;
    return maxProfit ? currentProfit / maxProfit : null;
  }

  return (mark - avg) / avg;
}

function positionId(position, dte, symbol) {
  const exp = position["expires-at"] || position.expiration_date || position["expiration-date"] || "NA";
  const type = positionStructure(position);
  const qty = asNumber(position.quantity, 0);
  const leg = String(position.symbol || position["streamer-symbol"] || "").replace(/\s+/g, "");
  return `${symbol}-${exp}-${type}-${qty}-${leg || "LEG"}-dte${dte ?? "NA"}`;
}

function strategyRowIsOption(row = {}) {
  const text = String(row?.instrument_type || row?.["instrument-type"] || "").toLowerCase();
  return text.includes("option");
}

function strategyRowIsEquity(row = {}) {
  const text = String(row?.instrument_type || row?.["instrument-type"] || "").toLowerCase();
  return text.includes("equity") && !text.includes("option");
}

function strategyRowSignedQuantity(row = {}) {
  const qty = asNumber(row?.quantity, 0);
  if (qty !== 0) return qty;
  const direction = String(row?.quantity_direction || row?.view?.quantity_direction || "").toUpperCase();
  const contracts = Math.max(0, asNumber(row?.contracts, 0));
  if (direction === "SHORT") return -contracts;
  if (direction === "LONG") return contracts;
  return 0;
}

function strategyRowAbsQuantity(row = {}) {
  return Math.abs(asNumber(row?.quantity_abs ?? row?.quantity, 0));
}

function formatStrategyStrikeLabel(strike, optionType) {
  if (!Number.isFinite(strike)) return "N/A";
  const value = strike >= 100 ? strike.toFixed(0) : strike.toFixed(2);
  return `${value}${String(optionType || "").toUpperCase() === "PUT" ? "P" : "C"}`;
}

function cloneRowForContractQuantity(row, contracts) {
  const sourceContracts = Math.max(0, asNumber(row?.contracts, 0));
  const targetContracts = Math.max(0, asNumber(contracts, 0));
  if (!sourceContracts || !targetContracts) return null;
  const ratio = clamp(targetContracts / sourceContracts, 0, 1);
  const signedQty = strategyRowSignedQuantity(row);
  const nextQty = signedQty < 0 ? -targetContracts : targetContracts;
  return {
    ...row,
    contracts: Number(targetContracts.toFixed(6)),
    quantity: Number(nextQty.toFixed(6)),
    quantity_abs: Number(targetContracts.toFixed(6)),
    bpr: Number((asNumber(row?.bpr, 0) * ratio).toFixed(6)),
    delta: Number((asNumber(row?.delta, 0) * ratio).toFixed(6)),
    theta: Number((asNumber(row?.theta, 0) * ratio).toFixed(6)),
    gamma: Number((asNumber(row?.gamma, 0) * ratio).toFixed(6)),
    premium_collected_usd: Number((asNumber(row?.premium_collected_usd, 0) * ratio).toFixed(6)),
    short_put_contracts: Number((asNumber(row?.short_put_contracts, 0) * ratio).toFixed(6)),
    short_call_contracts: Number((asNumber(row?.short_call_contracts, 0) * ratio).toFixed(6)),
    view: {
      ...(row?.view || {}),
      quantity: Number(nextQty.toFixed(6)),
    },
    items: Array.isArray(row?.items) ? row.items.map((item) => ({ ...item })) : [],
  };
}

function cloneRowForShareQuantity(row, shares) {
  const sourceShares = Math.max(0, strategyRowAbsQuantity(row));
  const targetShares = Math.max(0, asNumber(shares, 0));
  if (!sourceShares || !targetShares) return null;
  const ratio = clamp(targetShares / sourceShares, 0, 1);
  const direction = String(row?.quantity_direction || "").toUpperCase();
  const signedShares = direction === "SHORT" ? -targetShares : targetShares;
  return {
    ...row,
    contracts: Number(targetShares.toFixed(6)),
    quantity: Number(signedShares.toFixed(6)),
    quantity_abs: Number(targetShares.toFixed(6)),
    bpr: Number((asNumber(row?.bpr, 0) * ratio).toFixed(6)),
    // Equities are ignored globally; only covered shares are carried as directional delta.
    delta: Number((targetShares * (direction === "SHORT" ? -1 : 1)).toFixed(6)),
    theta: 0,
    gamma: 0,
    premium_collected_usd: 0,
    short_put_contracts: 0,
    short_call_contracts: 0,
    view: {
      ...(row?.view || {}),
      quantity: Number(signedShares.toFixed(6)),
    },
    items: Array.isArray(row?.items) ? row.items.map((item) => ({ ...item })) : [],
  };
}

function sumPremiumCollectedUsd(rows = []) {
  return rows.reduce((sum, row) => {
    if (!strategyRowIsOption(row)) return sum;
    const avg = asNumber(row?.average_open_price, NaN);
    if (!Number.isFinite(avg)) return sum;
    const contracts = Math.max(0, asNumber(row?.contracts, 0));
    const multiplier = Math.max(1, asNumber(row?.multiplier, 100));
    const direction = String(row?.quantity_direction || "").toUpperCase();
    const sign = direction === "SHORT" ? 1 : direction === "LONG" ? -1 : 0;
    if (!sign) return sum;
    return sum + (avg * contracts * multiplier * sign);
  }, 0);
}

function buildStrategyLabel(strategy, rows = [], coveredShares = 0) {
  const normalized = String(strategy || "").toLowerCase();
  const optionRows = rows.filter((row) => strategyRowIsOption(row));
  const shortPuts = optionRows
    .filter((row) => String(row?.quantity_direction || "").toUpperCase() === "SHORT" && String(row?.option_type || "").toUpperCase() === "PUT")
    .map((row) => asNumber(row?.strike, NaN))
    .filter((v) => Number.isFinite(v));
  const shortCalls = optionRows
    .filter((row) => String(row?.quantity_direction || "").toUpperCase() === "SHORT" && String(row?.option_type || "").toUpperCase() === "CALL")
    .map((row) => asNumber(row?.strike, NaN))
    .filter((v) => Number.isFinite(v));
  if (normalized === "covered_call") {
    const callStrike = shortCalls.length ? Math.min(...shortCalls) : null;
    if (Number.isFinite(callStrike) && coveredShares > 0) {
      return `${Math.round(coveredShares)} shares + short ${formatStrategyStrikeLabel(callStrike, "CALL")}`;
    }
    return "Covered call";
  }
  if (normalized === "short_strangle") {
    const putStrike = shortPuts.length ? Math.max(...shortPuts) : null;
    const callStrike = shortCalls.length ? Math.min(...shortCalls) : null;
    if (Number.isFinite(putStrike) && Number.isFinite(callStrike)) {
      return `${formatStrategyStrikeLabel(putStrike, "PUT")} / ${formatStrategyStrikeLabel(callStrike, "CALL")}`;
    }
  }
  if (normalized === "diagonal_strangle") {
    const putStrike = shortPuts.length ? Math.max(...shortPuts) : null;
    const callStrike = shortCalls.length ? Math.min(...shortCalls) : null;
    if (Number.isFinite(putStrike) && Number.isFinite(callStrike)) {
      return `${formatStrategyStrikeLabel(putStrike, "PUT")} / ${formatStrategyStrikeLabel(callStrike, "CALL")}`;
    }
  }
  if (normalized === "iron_condor") {
    const putStrike = shortPuts.length ? Math.max(...shortPuts) : null;
    const callStrike = shortCalls.length ? Math.min(...shortCalls) : null;
    if (Number.isFinite(putStrike) && Number.isFinite(callStrike)) {
      return `${formatStrategyStrikeLabel(putStrike, "PUT")} / ${formatStrategyStrikeLabel(callStrike, "CALL")}`;
    }
  }
  if (normalized === "short_put" && shortPuts.length) {
    return formatStrategyStrikeLabel(Math.max(...shortPuts), "PUT");
  }
  if (normalized === "short_call" && shortCalls.length) {
    return formatStrategyStrikeLabel(Math.min(...shortCalls), "CALL");
  }
  if (normalized === "jade_lizard") {
    const putStrike = shortPuts.length ? Math.max(...shortPuts) : null;
    const shortCallStrike = shortCalls.length ? Math.min(...shortCalls) : null;
    const longCallStrike = optionRows
      .filter((row) => String(row?.quantity_direction || "").toUpperCase() === "LONG" && String(row?.option_type || "").toUpperCase() === "CALL")
      .map((row) => asNumber(row?.strike, NaN))
      .filter((v) => Number.isFinite(v) && (!Number.isFinite(shortCallStrike) || v > shortCallStrike))
      .sort((a, b) => a - b)[0] ?? null;
    if (Number.isFinite(putStrike) && Number.isFinite(shortCallStrike) && Number.isFinite(longCallStrike)) {
      return `${formatStrategyStrikeLabel(putStrike, "PUT")} + ${formatStrategyStrikeLabel(shortCallStrike, "CALL")}/${formatStrategyStrikeLabel(longCallStrike, "CALL")}`;
    }
  }
  if (normalized === "earnings_iv_crush") {
    const shortCallStrike = shortCalls.length ? Math.min(...shortCalls) : null;
    const supportLeg = optionRows
      .filter((row) => {
        const direction = String(row?.quantity_direction || "").toUpperCase();
        const optionType = String(row?.option_type || "").toUpperCase();
        return direction === "LONG" || (direction === "SHORT" && optionType === "PUT");
      })
      .map((row) => {
        const strike = asNumber(row?.strike, NaN);
        const optionType = String(row?.option_type || "").toUpperCase();
        return Number.isFinite(strike) ? formatStrategyStrikeLabel(strike, optionType) : null;
      })
      .filter(Boolean)[0] || null;
    if (Number.isFinite(shortCallStrike) && supportLeg) {
      return `${formatStrategyStrikeLabel(shortCallStrike, "CALL")} vs ${supportLeg}`;
    }
  }
  return null;
}

function strategyDisplayLabel(strategy) {
  const normalized = String(strategy || "").toLowerCase();
  const labels = {
    covered_call: "Covered Call",
    short_strangle: "Short Strangle",
    diagonal_strangle: "Diagonal Strangle",
    iron_condor: "Iron Condor",
    put_credit_spread: "Put Credit Spread",
    call_credit_spread: "Call Credit Spread",
    short_put: "Short Put",
    short_call: "Short Call",
    long_put: "Long Put",
    long_call: "Long Call",
    long_stock: "Long Stock",
    jade_lizard: "Jade Lizard",
    earnings_iv_crush: "Earnings IV Crush Strategy",
  };
  if (labels[normalized]) return labels[normalized];
  return String(normalized || "Strategy")
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function strategyThesisLabel(strategy) {
  const normalized = String(strategy || "").toLowerCase();
  if (normalized === "jade_lizard") return "Neutral to Slightly Bullish";
  if (normalized === "earnings_iv_crush") return "Earnings Premium Harvest";
  if (normalized === "covered_call") return "Income / Theta Harvest";
  if (normalized === "short_strangle") return "Neutral";
  if (normalized === "diagonal_strangle") return "Neutral";
  if (normalized === "iron_condor") return "Range Bound";
  if (normalized === "put_credit_spread") return "Slightly Bullish";
  if (normalized === "call_credit_spread") return "Slightly Bearish";
  if (normalized === "short_put") return "Bullish";
  if (normalized === "short_call") return "Bearish";
  return "Options Strategy";
}

function strategyIsRiskDefined(strategy, rows = []) {
  const normalized = String(strategy || "").toLowerCase();
  if (["iron_condor", "put_credit_spread", "call_credit_spread", "jade_lizard", "covered_call"].includes(normalized)) {
    return true;
  }
  const optionRows = rows.filter((row) => strategyRowIsOption(row));
  const hasLongCall = optionRows.some((row) => String(row?.quantity_direction || "").toUpperCase() === "LONG" && String(row?.option_type || "").toUpperCase() === "CALL");
  const hasLongPut = optionRows.some((row) => String(row?.quantity_direction || "").toUpperCase() === "LONG" && String(row?.option_type || "").toUpperCase() === "PUT");
  if (normalized === "short_call") return hasLongCall;
  if (normalized === "short_put") return hasLongPut;
  return false;
}

function sumCurrentCloseValueUsd(rows = []) {
  return rows.reduce((sum, row) => {
    if (!strategyRowIsOption(row)) return sum;
    const close = firstFiniteNumber(row?.close_price, row?.["close-price"], row?.mark_price, row?.["mark-price"], row?.average_open_price);
    if (!Number.isFinite(close)) return sum;
    const contracts = Math.max(0, asNumber(row?.contracts, 0));
    const multiplier = Math.max(1, asNumber(row?.multiplier, 100));
    const direction = String(row?.quantity_direction || "").toUpperCase();
    if (direction === "SHORT") return sum + (close * contracts * multiplier);
    if (direction === "LONG") return sum - (close * contracts * multiplier);
    return sum;
  }, 0);
}

function sumCurrentPnlUsd(rows = []) {
  return rows.reduce((sum, row) => {
    const direction = String(row?.quantity_direction || "").toUpperCase();
    const avg = firstFiniteNumber(row?.average_open_price, row?.["average-open-price"]);
    const close = firstFiniteNumber(row?.close_price, row?.["close-price"], row?.mark_price, row?.["mark-price"], avg);
    if (!Number.isFinite(avg) || !Number.isFinite(close)) return sum;
    const multiplier = strategyRowIsOption(row) ? Math.max(1, asNumber(row?.multiplier, 100)) : 1;
    const qty = strategyRowIsEquity(row) ? Math.max(0, strategyRowAbsQuantity(row)) : Math.max(0, asNumber(row?.contracts, 0));
    if (direction === "SHORT") return sum + ((avg - close) * qty * multiplier);
    if (direction === "LONG") return sum + ((close - avg) * qty * multiplier);
    return sum;
  }, 0);
}

function sumRealizedPnlUsd(rows = []) {
  return rows.reduce((sum, row) => sum + asNumber(
    row?.realized_pnl_usd ??
      row?.realizedPnlUsd ??
      row?.realized_pnl ??
      row?.["realized-day-gain"] ??
      row?.realized_day_gain ??
      row?.["realized-today"] ??
      row?.realized_today,
    0
  ), 0);
}

function buildStrategyLegDetails(rows = []) {
  return rows.map((row) => ({
    symbol: String(row?.symbol || row?.view?.contract_symbol || "").trim(),
    contract_symbol: String(row?.view?.contract_symbol || row?.symbol || "").trim(),
    ...((row?.raw?.greek_provenance || row?.view?.greek_provenance) ? {greek_provenance:row?.raw?.greek_provenance || row?.view?.greek_provenance} : {}),
    quantity: asNumber(row?.quantity, 0),
    quantity_direction: String(row?.quantity_direction || row?.view?.quantity_direction || "").toUpperCase() || null,
    option_type: String(row?.option_type || "").toUpperCase() || null,
    strike: Number.isFinite(asNumber(row?.strike, NaN)) ? Number(asNumber(row?.strike, NaN).toFixed(3)) : null,
    expiration_date: row?.view?.expiration_date || row?.expiration_cycle || null,
    dte: Number.isFinite(asNumber(row?.dte, NaN)) ? Math.max(0, Math.floor(asNumber(row?.dte, NaN))) : null,
    delta: Number(asNumber(row?.delta, 0).toFixed(4)),
    theta: Number(asNumber(row?.theta, 0).toFixed(4)),
    gamma: Number(asNumber(row?.gamma, 0).toFixed(6)),
    premium_collected_usd: Number(asNumber(row?.premium_collected_usd, 0).toFixed(2)),
  }));
}

function classifyManagementTier(state) {
  const normalized = String(state || "").toUpperCase();
  if (normalized === "RED_ADJUST") return "RED";
  if (normalized === "AMBER_MONITOR") return "YELLOW";
  if (normalized === "NO_DATA") return "NO_DATA";
  return "GREEN";
}

function computeStrategyManagement(strategy, rows = [], aggregate = {}) {
  const normalized = String(strategy || "").toLowerCase();
  const optionRows = rows.filter((row) => strategyRowIsOption(row));
  const shortPuts = optionRows.filter((row) => String(row?.quantity_direction || "").toUpperCase() === "SHORT" && String(row?.option_type || "").toUpperCase() === "PUT");
  const shortCalls = optionRows.filter((row) => String(row?.quantity_direction || "").toUpperCase() === "SHORT" && String(row?.option_type || "").toUpperCase() === "CALL");
  const longCalls = optionRows.filter((row) => String(row?.quantity_direction || "").toUpperCase() === "LONG" && String(row?.option_type || "").toUpperCase() === "CALL");
  const dte = Math.max(0, asNumber(aggregate?.dte, 9999));
  const touch = clamp(asNumber(aggregate?.touch_probability, 0), 0, 1);
  const shortDelta = Math.abs(asNumber(aggregate?.short_strike_abs_delta_max, 0));
  const gammaAbs = Math.abs(asNumber(aggregate?.gamma, 0));
  const gammaPressure = gammaAbs / Math.max(dte, 1);
  const underlying = firstFiniteNumber(aggregate?.live_underlying_price, ...rows.map((row) => row?.live_underlying_price));
  const credit = asNumber(aggregate?.premium_collected_usd, 0);
  const currentClose = sumCurrentCloseValueUsd(rows);
  const currentPnl = sumCurrentPnlUsd(rows);
  const premiumExpansionPct = credit > 0 ? Number(((currentClose - credit) / Math.max(credit, 1e-9)).toFixed(4)) : null;
  const vixChange = Math.abs(asNumber(aggregate?.ivx5d_ch_pct, 0));
  const shortPutStrike = shortPuts.map((row) => asNumber(row?.strike, NaN)).filter((v) => Number.isFinite(v)).sort((a, b) => b - a)[0] ?? null;
  const shortCallStrike = shortCalls.map((row) => asNumber(row?.strike, NaN)).filter((v) => Number.isFinite(v)).sort((a, b) => a - b)[0] ?? null;
  const longCallStrike = longCalls
    .map((row) => asNumber(row?.strike, NaN))
    .filter((v) => Number.isFinite(v) && (!Number.isFinite(shortCallStrike) || v > shortCallStrike))
    .sort((a, b) => a - b)[0] ?? null;
  const putDistancePct = Number.isFinite(underlying) && Number.isFinite(shortPutStrike) ? ((underlying - shortPutStrike) / Math.max(underlying, 1e-9)) : null;
  const callDistancePct = Number.isFinite(underlying) && Number.isFinite(shortCallStrike) ? ((shortCallStrike - underlying) / Math.max(underlying, 1e-9)) : null;
  const minShortDistancePct = [putDistancePct, callDistancePct].filter((v) => Number.isFinite(v)).sort((a, b) => a - b)[0] ?? null;
  const callSpreadWidth = Number.isFinite(shortCallStrike) && Number.isFinite(longCallStrike) ? Math.max(0, longCallStrike - shortCallStrike) : null;
  const creditPerShare = credit > 0 && optionRows.length ? credit / (100 * Math.max(1, shortCalls.reduce((sum, row) => sum + Math.max(0, asNumber(row?.contracts, 0)), 0) || shortPuts.reduce((sum, row) => sum + Math.max(0, asNumber(row?.contracts, 0)), 0) || 1)) : 0;
  const lowerBreakEven = Number.isFinite(shortPutStrike) ? shortPutStrike - creditPerShare : null;
  const upperBreakEven = normalized === "jade_lizard" && Number.isFinite(callSpreadWidth) && callSpreadWidth > creditPerShare
    ? shortCallStrike + (callSpreadWidth - creditPerShare)
    : null;
  const minBedistancePct = Number.isFinite(underlying)
    ? [lowerBreakEven, upperBreakEven]
      .filter((v) => Number.isFinite(v))
      .map((be) => Math.abs((be - underlying) / Math.max(underlying, 1e-9)))
      .sort((a, b) => a - b)[0] ?? null
    : null;
  const noGreeksData = optionRows.length > 0 &&
    optionRows.every((row) => {
      const delta = Math.abs(asNumber(row?.delta, 0));
      const theta = Math.abs(asNumber(row?.theta, 0));
      const gamma = Math.abs(asNumber(row?.gamma, 0));
      const touchValue = Math.abs(asNumber(row?.touch_probability, 0));
      return delta === 0 && theta === 0 && gamma === 0 && touchValue === 0;
    });
  if (noGreeksData) {
    return {
      management_state: "NO_DATA",
      management_tier: "NO_DATA",
      action_urgency: "NONE",
      status_reason: "No live greeks or risk metrics available for this strategy.",
      next_action: "Wait for live option data before making a management decision.",
      green_recovery: "State clears automatically once live greeks and pricing resume.",
      why_not_red: "No-data state suppresses false alerts until the strategy can be evaluated.",
      premium_expansion_pct: premiumExpansionPct,
      current_close_value_usd: Number(currentClose.toFixed(2)),
      current_pnl_usd: Number(currentPnl.toFixed(2)),
    };
  }

  const applyEarningsMonitorOverride = (base) => {
    const daysToEarnings = Number.isFinite(asNumber(aggregate?.days_to_earnings, NaN))
      ? asNumber(aggregate?.days_to_earnings, NaN)
      : null;
    const hasEarningsBeforeExpiry = Boolean(aggregate?.has_earnings_before_expiry);
    if (
      base?.management_state === "GREEN_ON_PLAN" &&
      hasEarningsBeforeExpiry &&
      daysToEarnings !== null &&
      daysToEarnings <= 2
    ) {
      return {
        ...base,
        management_state: "AMBER_MONITOR",
        management_tier: "YELLOW",
        action_urgency: "SOON",
        status_reason: "Earnings is 2 days away. The position is still intact, but event risk now warrants active monitoring.",
        next_action: "Monitor into earnings and prepare a post-event decision if price or implied volatility moves outside plan.",
        green_recovery: "Green again after the earnings catalyst passes or if the trade is intentionally reduced ahead of the event.",
        why_not_red: "Not red because this is an event-timing monitor state, not a thesis break.",
      };
    }
    return base;
  };

  if (normalized === "jade_lizard") {
    const upsideCapped = Number.isFinite(callSpreadWidth) && callSpreadWidth > 0;
    const upsideOffset = upsideCapped && credit >= (callSpreadWidth * 100);
    if ((minBedistancePct !== null && minBedistancePct <= 0.03) || (dte <= 7 && touch >= 0.45) || (premiumExpansionPct !== null && premiumExpansionPct >= 0.25 && vixChange <= 0.10)) {
      return applyEarningsMonitorOverride({
        management_state: "RED_ADJUST",
        management_tier: "RED",
        action_urgency: "NOW",
        status_reason: "Downside or call-side pressure is now strong enough that the Jade Lizard thesis is breaking.",
        next_action: "Roll or reduce the tested side now to restore room or close the package.",
        green_recovery: "Green again if short-side distance improves above 8% and premium expansion contracts below 12%.",
        why_not_red: "",
        premium_expansion_pct: premiumExpansionPct,
        current_close_value_usd: Number(currentClose.toFixed(2)),
        current_pnl_usd: Number(currentPnl.toFixed(2)),
      });
    }
    if ((minShortDistancePct !== null && minShortDistancePct <= 0.08) || dte <= 21 || touch >= 0.40 || (premiumExpansionPct !== null && premiumExpansionPct >= 0.18 && vixChange <= 0.10)) {
      return applyEarningsMonitorOverride({
        management_state: "AMBER_MONITOR",
        management_tier: "YELLOW",
        action_urgency: "SOON",
        status_reason: upsideOffset
          ? "Short side is warming up, but the call spread credit still offsets upside risk. Thesis remains intact."
          : "One side is tightening, but the Jade Lizard still has room and does not require immediate action.",
        next_action: "Monitor the tested side and prepare a roll only if delta or strike pressure rises further.",
        green_recovery: "Green again if short-side distance improves above 8% and touch falls back below 40%.",
        why_not_red: upsideOffset
          ? "Not red because upside risk is capped by the long call and the current move remains inside the planned thesis."
          : "Not red because the structure is still behaving like a manageable neutral-bullish income trade.",
        premium_expansion_pct: premiumExpansionPct,
        current_close_value_usd: Number(currentClose.toFixed(2)),
        current_pnl_usd: Number(currentPnl.toFixed(2)),
      });
    }
    return applyEarningsMonitorOverride({
      management_state: "GREEN_ON_PLAN",
      management_tier: "GREEN",
      action_urgency: "NONE",
      status_reason: upsideOffset
        ? "Jade Lizard remains on script: downside is contained and upside is effectively capped by collected credit."
        : "Jade Lizard remains balanced with adequate room on both sides.",
      next_action: "Hold the structure and continue harvesting theta unless the tested side tightens materially.",
      green_recovery: "Already green.",
      why_not_red: "Not red because upside is capped and current movement remains inside the expected range.",
      premium_expansion_pct: premiumExpansionPct,
      current_close_value_usd: Number(currentClose.toFixed(2)),
      current_pnl_usd: Number(currentPnl.toFixed(2)),
    });
  }

  if (normalized === "earnings_iv_crush") {
    if ((dte <= 3 && shortDelta >= 0.45) || (minShortDistancePct !== null && minShortDistancePct <= 0.03)) {
      return applyEarningsMonitorOverride({
        management_state: "RED_ADJUST",
        management_tier: "RED",
        action_urgency: "NOW",
        status_reason: "The front-end short premium is no longer decaying cleanly and the earnings thesis is being challenged.",
        next_action: "Close or roll the short front leg now to avoid assignment or upside acceleration.",
        green_recovery: "Green again after the tested front leg is rolled, closed, or price moves back inside the acceptable earnings range.",
        why_not_red: "",
        premium_expansion_pct: premiumExpansionPct,
        current_close_value_usd: Number(currentClose.toFixed(2)),
        current_pnl_usd: Number(currentPnl.toFixed(2)),
      });
    }
    if (dte <= 7 || shortDelta >= 0.30 || touch >= 0.35 || (premiumExpansionPct !== null && premiumExpansionPct >= 0.18 && vixChange <= 0.10)) {
      return applyEarningsMonitorOverride({
        management_state: "AMBER_MONITOR",
        management_tier: "YELLOW",
        action_urgency: "SOON",
        status_reason: "The position is still aligned with the earnings premium decay thesis, but the front-end short leg is getting closer to a management decision.",
        next_action: "Monitor through the event window and prepare to close or roll the short front leg if upside acceleration continues.",
        green_recovery: "Green again if the front-week premium contracts cleanly or the short strike regains room after the event.",
        why_not_red: "Not red because this trade is intentionally designed to harvest front-end IV crush, and risk is not yet beyond the planned range.",
        premium_expansion_pct: premiumExpansionPct,
        current_close_value_usd: Number(currentClose.toFixed(2)),
        current_pnl_usd: Number(currentPnl.toFixed(2)),
      });
    }
    return applyEarningsMonitorOverride({
      management_state: "GREEN_ON_PLAN",
      management_tier: "GREEN",
      action_urgency: "NONE",
      status_reason: "Front-end premium harvest remains on script and the longer-dated support leg still anchors the thesis.",
      next_action: "Let theta and IV contraction work; reassess only if price accelerates into the short strike.",
      green_recovery: "Already green.",
      why_not_red: "Not red because the short front-end premium is decaying as intended and the thesis remains intact.",
      premium_expansion_pct: premiumExpansionPct,
      current_close_value_usd: Number(currentClose.toFixed(2)),
      current_pnl_usd: Number(currentPnl.toFixed(2)),
    });
  }

  return applyEarningsMonitorOverride({
    management_state: "GREEN_ON_PLAN",
    management_tier: "GREEN",
    action_urgency: "NONE",
    status_reason: "Strategy remains within its expected operating range.",
    next_action: "No immediate action required.",
    green_recovery: "Already green.",
    why_not_red: "Not red because the combined strategy still has room and no immediate breach signal.",
    premium_expansion_pct: premiumExpansionPct,
    current_close_value_usd: Number(currentClose.toFixed(2)),
    current_pnl_usd: Number(currentPnl.toFixed(2)),
  });
}

function inferSingleLegStrategyFromRow(row = {}) {
  const strategy = String(row?.strategy || "").toLowerCase();
  if (strategy && strategy !== "equity" && strategy !== "option") return strategy;
  const optionType = String(row?.option_type || "").toUpperCase();
  const direction = String(row?.quantity_direction || "").toUpperCase();
  if (optionType === "PUT" && direction === "SHORT") return "short_put";
  if (optionType === "CALL" && direction === "SHORT") return "short_call";
  if (optionType === "PUT" && direction === "LONG") return "long_put";
  if (optionType === "CALL" && direction === "LONG") return "long_call";
  if (strategy === "option") return "option";
  if (strategyRowIsEquity(row)) return "long_stock";
  return "other";
}

function dedupeGroupItemsForPosition(rows = [], positionIdValue) {
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    for (const item of (Array.isArray(row?.items) ? row.items : [])) {
      const key = `${item?.rule_id || "rule"}|${item?.tier || ""}|${item?.message || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        ...item,
        symbol: item?.symbol || row?.symbol || undefined,
        position_id: positionIdValue || item?.position_id,
      });
    }
  }
  return out;
}

function aggregateStrategyRow(symbol, group, sequence = 0) {
  const rows = Array.isArray(group?.rows) ? group.rows : [];
  if (!rows.length) return null;
  const strategy = String(group?.strategy || inferSingleLegStrategyFromRow(rows[0])).toLowerCase();
  const optionRows = rows.filter((row) => strategyRowIsOption(row));
  const dteValues = optionRows.map((row) => asNumber(row?.dte, NaN)).filter((v) => Number.isFinite(v));
  const dte = dteValues.length ? Math.max(0, Math.floor(Math.min(...dteValues))) : asNumber(rows[0]?.dte, 9999);
  const expirationCycle = normalizeExpirationCycle(
    group?.expiration_cycle ||
      optionRows[0]?.expiration_cycle ||
      optionRows[0]?.view?.expiration_date ||
      rows[0]?.expiration_cycle ||
      rows[0]?.view?.expiration_date ||
      "UNKNOWN"
  );
  const positionKey = `${String(symbol || "UNKNOWN").toUpperCase()}|${strategy}|${expirationCycle}|${sequence + 1}`;
  const coveredShares = Math.max(0, asNumber(group?.covered_shares, 0));
  const stockShareQuantity = rows
    .filter((row) => strategyRowIsEquity(row))
    .reduce((sum, row) => sum + Math.max(0, strategyRowAbsQuantity(row)), 0);
  const contracts = Math.max(1, optionRows.reduce((sum, row) => sum + Math.max(0, asNumber(row?.contracts, 0)), 0));
  const uniqueDirections = [...new Set(
    rows
      .map((row) => String(row?.quantity_direction || "").toUpperCase())
      .filter(Boolean)
  )];
  const aggregateDirection = uniqueDirections.length === 1 ? uniqueDirections[0] : "MIXED";
  const bpr = strategy === "covered_call"
    ? optionRows.reduce((sum, row) => sum + Math.max(0, asNumber(row?.bpr, 0)), 0)
    : rows.reduce((sum, row) => sum + Math.max(0, asNumber(row?.bpr, 0)), 0);
  const delta = rows.reduce((sum, row) => sum + asNumber(row?.delta, 0), 0);
  const theta = rows.reduce((sum, row) => sum + asNumber(row?.theta, 0), 0);
  const gamma = rows.reduce((sum, row) => sum + asNumber(row?.gamma, 0), 0);
  const touch = clamp(Math.max(...optionRows.map((row) => asNumber(row?.touch_probability, 0)), 0), 0, 1);
  const shortDelta = Math.max(
    ...optionRows
      .filter((row) => String(row?.quantity_direction || "").toUpperCase() === "SHORT")
      .map((row) => Math.abs(asNumber(row?.short_strike_abs_delta_max, 0))),
    0
  );
  const daysToEarningsValues = rows.map((row) => asNumber(row?.days_to_earnings, NaN)).filter((v) => Number.isFinite(v));
  const daysToEarnings = daysToEarningsValues.length ? Math.min(...daysToEarningsValues) : null;
  const shortPutContracts = optionRows
    .filter((row) => String(row?.quantity_direction || "").toUpperCase() === "SHORT" && String(row?.option_type || "").toUpperCase() === "PUT")
    .reduce((sum, row) => sum + Math.max(0, asNumber(row?.contracts, 0)), 0);
  const shortCallContracts = optionRows
    .filter((row) => String(row?.quantity_direction || "").toUpperCase() === "SHORT" && String(row?.option_type || "").toUpperCase() === "CALL")
    .reduce((sum, row) => sum + Math.max(0, asNumber(row?.contracts, 0)), 0);
  const premiumCollectedUsd = sumPremiumCollectedUsd(rows);
  const liveUnderlyingPrice = firstFiniteNumber(
    ...rows.map((row) => row?.live_underlying_price),
    ...rows.map((row) => row?.market_price),
    ...rows.map((row) => row?.mark_price)
  );
  const currentCloseValueUsd = sumCurrentCloseValueUsd(rows);
  const currentPnlUsd = sumCurrentPnlUsd(rows);
  const realizedPnlUsd = sumRealizedPnlUsd(rows);
  const coveredCapitalAtWork = strategy === "covered_call"
    ? Number(
      rows
        .filter((row) => strategyRowIsEquity(row))
        .reduce((sum, row) => {
          const shares = Math.max(0, strategyRowAbsQuantity(row));
          const px = firstFiniteNumber(row?.market_price, row?.mark_price, liveUnderlyingPrice);
          return sum + (shares * Math.max(0, asNumber(px, 0)));
        }, 0)
        .toFixed(2)
    )
    : null;
  const items = dedupeGroupItemsForPosition(rows, positionKey);
  const strikeLabel = buildStrategyLabel(strategy, rows, coveredShares);
  const strategyLabel = strategyDisplayLabel(strategy);
  const thesisLabel = strategyThesisLabel(strategy);
  const riskDefined = strategyIsRiskDefined(strategy, rows);
  const management = computeStrategyManagement(strategy, rows, {
    dte,
    touch_probability: touch,
    short_strike_abs_delta_max: shortDelta,
    gamma,
    premium_collected_usd: premiumCollectedUsd,
    live_underlying_price: liveUnderlyingPrice,
    ivx5d_ch_pct: firstFiniteNumber(...rows.map((row) => row?.ivx5d_ch_pct)),
    days_to_earnings: Number.isFinite(daysToEarnings) ? Number(daysToEarnings.toFixed(2)) : null,
    has_earnings_before_expiry: rows.some((row) => Boolean(row?.has_earnings_before_expiry)),
  });
  const strategyLegs = buildStrategyLegDetails(rows);
  const template = rows[0];
  const contractSymbol = strategy === "covered_call"
    ? `${Math.round(coveredShares)} shares + short call`
    : rows.length === 1
      ? String(rows[0]?.view?.contract_symbol || rows[0]?.symbol || "").trim() ||
        `${optionRows.length || rows.length} leg${(optionRows.length || rows.length) === 1 ? "" : "s"}`
      : `${optionRows.length || rows.length} leg${(optionRows.length || rows.length) === 1 ? "" : "s"}`;
  const view = {
    ...(template?.view || {}),
    // Option marks must never stand in for an underlying stock price in exposure estimates.
    ...(rows.some(row => Number.isFinite(row.live_underlying_price) && row.live_underlying_price > 0)
      ? { live_underlying_price: firstFiniteNumber(...rows.map(row => row.live_underlying_price)) } : {}),
    position_id: positionKey,
    strategy_group_id: positionKey,
    structure: strategy,
    strategy_type: strategy,
    strategy_label: strategyLabel,
    thesis_label: thesisLabel,
    strategy_strike_label: strikeLabel,
    dte,
    days_to_earnings: Number.isFinite(daysToEarnings) ? Number(daysToEarnings.toFixed(2)) : null,
    has_earnings_before_expiry: rows.some((row) => Boolean(row?.has_earnings_before_expiry)),
    quantity_direction: aggregateDirection,
    expiration_date: expirationCycle,
    touch_probability: Number(touch.toFixed(4)),
    short_strike_abs_delta_max: Number(shortDelta.toFixed(4)),
    delta_exposure: Number(delta.toFixed(4)),
    theta_exposure: Number(theta.toFixed(4)),
    gamma_exposure: Number(gamma.toFixed(6)),
    bpr_usd: Number(bpr.toFixed(2)),
    premium_collected_usd: Number(premiumCollectedUsd.toFixed(2)),
    current_close_value_usd: Number(currentCloseValueUsd.toFixed(2)),
    current_pnl_usd: Number(currentPnlUsd.toFixed(2)),
    realized_pnl_usd: Number(realizedPnlUsd.toFixed(2)),
    stock_share_quantity: Math.round(stockShareQuantity),
    risk_defined: riskDefined,
    management_state: management.management_state,
    management_tier: management.management_tier,
    action_urgency: management.action_urgency,
    status_reason: management.status_reason,
    next_action: management.next_action,
    green_recovery: management.green_recovery,
    why_not_red: management.why_not_red,
    premium_expansion_pct: management.premium_expansion_pct,
    strategy_legs: strategyLegs,
    contract_symbol: contractSymbol,
    items,
  };
  return {
    ...template,
    symbol: String(symbol || template?.symbol || "UNKNOWN").toUpperCase(),
    strategy,
    structure: strategy,
    strategy_group_id: positionKey,
    position_key: positionKey,
    expiration_cycle: expirationCycle,
    dte,
    contracts: Number(contracts.toFixed(4)),
    quantity: Number(contracts.toFixed(4)),
    quantity_abs: Number(contracts.toFixed(4)),
    quantity_direction: aggregateDirection,
    option_type: null,
    strike: null,
    bpr: Number(bpr.toFixed(2)),
    delta: Number(delta.toFixed(6)),
    theta: Number(theta.toFixed(6)),
    gamma: Number(gamma.toFixed(6)),
    touch_probability: Number(touch.toFixed(4)),
    short_strike_abs_delta_max: Number(shortDelta.toFixed(4)),
    days_to_earnings: Number.isFinite(daysToEarnings) ? Number(daysToEarnings.toFixed(2)) : null,
    has_earnings_before_expiry: rows.some((row) => Boolean(row?.has_earnings_before_expiry)),
    is_earnings_intentional: rows.some((row) => Boolean(row?.is_earnings_intentional)),
    premium_collected_usd: Number(premiumCollectedUsd.toFixed(2)),
    current_close_value_usd: Number(currentCloseValueUsd.toFixed(2)),
    current_pnl_usd: Number(currentPnlUsd.toFixed(2)),
    realized_pnl_usd: Number(realizedPnlUsd.toFixed(2)),
    stock_share_quantity: Math.round(stockShareQuantity),
    covered_share_quantity: strategy === "covered_call" ? Math.round(coveredShares) : 0,
    covered_capital_at_work: strategy === "covered_call" ? coveredCapitalAtWork : null,
    short_put_contracts: Number(shortPutContracts.toFixed(4)),
    short_call_contracts: Number(shortCallContracts.toFixed(4)),
    live_underlying_price: liveUnderlyingPrice,
    ivx5d_ch_pct: firstFiniteNumber(...rows.map((row) => row?.ivx5d_ch_pct)),
    items,
    close_winner_signal: null,
    capital_efficiency: null,
    strategy_label: strategyLabel,
    thesis_label: thesisLabel,
    risk_defined: riskDefined,
    management_state: management.management_state,
    management_tier: management.management_tier,
    action_urgency: management.action_urgency,
    status_reason: management.status_reason,
    next_action: management.next_action,
    green_recovery: management.green_recovery,
    why_not_red: management.why_not_red,
    premium_expansion_pct: management.premium_expansion_pct,
    strategy_legs: strategyLegs,
    strategy_strike_label: strikeLabel,
    view,
  };
}

function buildStrategyGroupsForSymbol(symbol, rows = []) {
  const optionRows = [];
  const longEquityLots = [];
  for (const row of rows) {
    if (strategyRowIsOption(row)) {
      optionRows.push(row);
      continue;
    }
    if (strategyRowIsEquity(row) && strategyRowSignedQuantity(row) > 0) {
      longEquityLots.push({
        row,
        remainingShares: Math.max(0, strategyRowAbsQuantity(row)),
      });
    }
  }

  const totalRemainingShares = () => longEquityLots.reduce((sum, lot) => sum + Math.max(0, asNumber(lot.remainingShares, 0)), 0);
  const consumeShares = (sharesNeeded) => {
    let remaining = Math.max(0, asNumber(sharesNeeded, 0));
    const parts = [];
    for (const lot of longEquityLots) {
      if (remaining <= 0) break;
      const available = Math.max(0, asNumber(lot.remainingShares, 0));
      if (!available) continue;
      const take = Math.min(available, remaining);
      const split = cloneRowForShareQuantity(lot.row, take);
      if (split) parts.push(split);
      lot.remainingShares = Number((available - take).toFixed(6));
      remaining = Number((remaining - take).toFixed(6));
    }
    return {
      rows: parts,
      consumed: Math.max(0, asNumber(sharesNeeded, 0) - remaining),
    };
  };

  const groups = [];
  const optionRemainder = [];
  const rowDirection = (row) => String(row?.quantity_direction || "").toUpperCase();
  const rowOptionType = (row) => String(row?.option_type || "").toUpperCase();
  const rowDte = (row) => asNumber(row?.dte, 9999);
  const shortCalls = optionRows
    .filter((row) => rowDirection(row) === "SHORT" && rowOptionType(row) === "CALL")
    .sort((a, b) => {
      const dteDiff = asNumber(a?.dte, 9999) - asNumber(b?.dte, 9999);
      if (dteDiff !== 0) return dteDiff;
      return asNumber(a?.strike, Number.POSITIVE_INFINITY) - asNumber(b?.strike, Number.POSITIVE_INFINITY);
    });
  const processedCallKeys = new Set();

  for (const callRow of shortCalls) {
    const rowKey = String(callRow?.position_key || callRow?.view?.position_id || callRow?.symbol || "");
    processedCallKeys.add(rowKey);
    const contracts = Math.max(0, asNumber(callRow?.contracts, 0));
    if (!contracts) continue;
    const coverableContracts = Math.min(contracts, Math.floor(totalRemainingShares() / 100));
    if (coverableContracts <= 0) {
      optionRemainder.push(callRow);
      continue;
    }
    const coveredCallPart = cloneRowForContractQuantity(callRow, coverableContracts);
    const equityPart = consumeShares(coverableContracts * 100);
    groups.push({
      strategy: "covered_call",
      expiration_cycle: normalizeExpirationCycle(callRow?.expiration_cycle),
      covered_shares: equityPart.consumed,
      rows: [coveredCallPart, ...equityPart.rows].filter(Boolean),
    });
    const uncoveredContracts = contracts - coverableContracts;
    if (uncoveredContracts > 0) {
      const leftoverCall = cloneRowForContractQuantity(callRow, uncoveredContracts);
      if (leftoverCall) optionRemainder.push(leftoverCall);
    }
  }

  for (const row of optionRows) {
    const rowKey = String(row?.position_key || row?.view?.position_id || row?.symbol || "");
    if (processedCallKeys.has(rowKey)) continue;
    optionRemainder.push(row);
  }

  const earliestOptionExpiry = (list = []) => {
    const expiries = list
      .map((row) => normalizeExpirationCycle(row?.expiration_cycle || row?.view?.expiration_date || "UNKNOWN"))
      .filter((value) => value !== "UNKNOWN")
      .sort((a, b) => a.localeCompare(b));
    return expiries[0] || null;
  };

  const optionPoolIsSingleJadeLizard = (() => {
    const shortPuts = optionRemainder.filter((row) => rowDirection(row) === "SHORT" && rowOptionType(row) === "PUT");
    const shortCallsRem = optionRemainder.filter((row) => rowDirection(row) === "SHORT" && rowOptionType(row) === "CALL");
    const longCalls = optionRemainder.filter((row) => rowDirection(row) === "LONG" && rowOptionType(row) === "CALL");
    const longPuts = optionRemainder.filter((row) => rowDirection(row) === "LONG" && rowOptionType(row) === "PUT");
    return optionRemainder.length === 3 &&
      shortPuts.length === 1 &&
      shortCallsRem.length === 1 &&
      longCalls.length === 1 &&
      longPuts.length === 0 &&
      asNumber(longCalls[0]?.strike, NaN) > asNumber(shortCallsRem[0]?.strike, NaN);
  })();
  if (optionPoolIsSingleJadeLizard) {
    groups.push({
      strategy: "jade_lizard",
      expiration_cycle: earliestOptionExpiry(optionRemainder) || "UNKNOWN",
      rows: [...optionRemainder],
    });
    for (const lot of longEquityLots) {
      const remainingShares = Math.max(0, asNumber(lot?.remainingShares, 0));
      if (remainingShares <= 0) continue;
      const leftover = cloneRowForShareQuantity(lot?.row, remainingShares);
      if (!leftover) continue;
      groups.push({
        strategy: "long_stock",
        expiration_cycle: "STOCK",
        rows: [leftover],
      });
    }
    return groups;
  }

  const allLaterExpirySupportive = (() => {
    if (!optionRemainder.length) return null;
    const shortestDte = Math.min(...optionRemainder.map((row) => rowDte(row)));
    const earliestRows = optionRemainder.filter((row) => rowDte(row) === shortestDte);
    const laterRows = optionRemainder.filter((row) => rowDte(row) > shortestDte);
    const earliestShortCalls = earliestRows.filter((row) => rowDirection(row) === "SHORT" && rowOptionType(row) === "CALL");
    if (earliestShortCalls.length !== 1 || !laterRows.length) return null;
    if (shortestDte > 10) return null;
    const supportiveLaterRows = laterRows.every((row) => {
      if (!strategyRowIsOption(row)) return false;
      if (rowDirection(row) === "LONG") return true;
      if (rowDirection(row) === "SHORT" && rowOptionType(row) === "PUT") return true;
      return false;
    });
    if (!supportiveLaterRows) return null;
    const maxLaterDte = Math.max(...laterRows.map((row) => rowDte(row)));
    if ((maxLaterDte - shortestDte) < 7) return null;
    return {
      strategy: "earnings_iv_crush",
      expiration_cycle: normalizeExpirationCycle(earliestRows[0]?.expiration_cycle || earliestRows[0]?.view?.expiration_date || "UNKNOWN"),
      rows: [...earliestRows, ...laterRows],
    };
  })();
  if (allLaterExpirySupportive) {
    groups.push(allLaterExpirySupportive);
    for (const lot of longEquityLots) {
      const remainingShares = Math.max(0, asNumber(lot?.remainingShares, 0));
      if (remainingShares <= 0) continue;
      const leftover = cloneRowForShareQuantity(lot?.row, remainingShares);
      if (!leftover) continue;
      groups.push({
        strategy: "long_stock",
        expiration_cycle: "STOCK",
        rows: [leftover],
      });
    }
    return groups;
  }

  const byExpiry = new Map();
  for (const row of optionRemainder) {
    const key = normalizeExpirationCycle(row?.expiration_cycle || row?.view?.expiration_date || "UNKNOWN");
    if (!byExpiry.has(key)) byExpiry.set(key, []);
    byExpiry.get(key).push(row);
  }

  for (const [expiryKey, expiryRows] of byExpiry.entries()) {
    const shortPuts = expiryRows.filter((row) => String(row?.quantity_direction || "").toUpperCase() === "SHORT" && String(row?.option_type || "").toUpperCase() === "PUT");
    const shortCallsRem = expiryRows.filter((row) => String(row?.quantity_direction || "").toUpperCase() === "SHORT" && String(row?.option_type || "").toUpperCase() === "CALL");
    const longPuts = expiryRows.filter((row) => String(row?.quantity_direction || "").toUpperCase() === "LONG" && String(row?.option_type || "").toUpperCase() === "PUT");
    const longCalls = expiryRows.filter((row) => String(row?.quantity_direction || "").toUpperCase() === "LONG" && String(row?.option_type || "").toUpperCase() === "CALL");

    const hasSingleJadeLizardPackage =
      shortPuts.length === 1 &&
      shortCallsRem.length === 1 &&
      longCalls.length === 1 &&
      longPuts.length === 0 &&
      expiryRows.length === 3 &&
      asNumber(longCalls[0]?.strike, NaN) > asNumber(shortCallsRem[0]?.strike, NaN);
    if (hasSingleJadeLizardPackage) {
      groups.push({ strategy: "jade_lizard", expiration_cycle: expiryKey, rows: [...expiryRows] });
      continue;
    }

    const hasSingleCondorPackage =
      shortPuts.length === 1 &&
      shortCallsRem.length === 1 &&
      longPuts.length === 1 &&
      longCalls.length === 1 &&
      expiryRows.length === 4;
    if (hasSingleCondorPackage) {
      groups.push({ strategy: "iron_condor", expiration_cycle: expiryKey, rows: [...expiryRows] });
      continue;
    }
    if (shortPuts.length && shortCallsRem.length) {
      const strangleRows = [
        ...shortPuts.map((row) => cloneRowForContractQuantity(row, asNumber(row?.contracts, 0))).filter(Boolean),
        ...shortCallsRem.map((row) => cloneRowForContractQuantity(row, asNumber(row?.contracts, 0))).filter(Boolean),
      ];
      groups.push({ strategy: "short_strangle", expiration_cycle: expiryKey, rows: strangleRows });
      const consumed = new Set(strangleRows.map((row) => String(row?.position_key || row?.view?.position_id || row?.symbol || "")));
      const leftovers = expiryRows.filter((row) => !consumed.has(String(row?.position_key || row?.view?.position_id || row?.symbol || "")));
      leftovers.forEach((row) => groups.push({ strategy: inferSingleLegStrategyFromRow(row), expiration_cycle: expiryKey, rows: [row] }));
      continue;
    }
    if ((shortPuts.length && longPuts.length) || (shortCallsRem.length && longCalls.length)) {
      if (shortPuts.length && longPuts.length) {
        groups.push({ strategy: "put_credit_spread", expiration_cycle: expiryKey, rows: [...shortPuts, ...longPuts] });
      }
      if (shortCallsRem.length && longCalls.length) {
        groups.push({ strategy: "call_credit_spread", expiration_cycle: expiryKey, rows: [...shortCallsRem, ...longCalls] });
      }
      const used = new Set([
        ...shortPuts,
        ...shortCallsRem,
        ...longPuts,
        ...longCalls,
      ].map((row) => String(row?.position_key || row?.view?.position_id || row?.symbol || "")));
      expiryRows
        .filter((row) => !used.has(String(row?.position_key || row?.view?.position_id || row?.symbol || "")))
        .forEach((row) => groups.push({ strategy: inferSingleLegStrategyFromRow(row), expiration_cycle: expiryKey, rows: [row] }));
      continue;
    }
    expiryRows.forEach((row) => {
      groups.push({
        strategy: inferSingleLegStrategyFromRow(row),
        expiration_cycle: expiryKey,
        rows: [row],
      });
    });
  }

  // Keep uncovered shares as independent long-stock strategy rows.
  for (const lot of longEquityLots) {
    const remainingShares = Math.max(0, asNumber(lot?.remainingShares, 0));
    if (remainingShares <= 0) continue;
    const leftover = cloneRowForShareQuantity(lot?.row, remainingShares);
    if (!leftover) continue;
    groups.push({
      strategy: "long_stock",
      expiration_cycle: "STOCK",
      rows: [leftover],
    });
  }

  const consolidated = [];
  const usedGroupIndexes = new Set();
  const tryMergeIntoJadeLizard = (groupIndex, allowLaterExpiry = false) => {
    if (usedGroupIndexes.has(groupIndex)) return false;
    const group = groups[groupIndex];
    const strategy = String(group?.strategy || "").toLowerCase();
    if (strategy !== "short_strangle") return false;
    const shortRows = Array.isArray(group?.rows) ? group.rows : [];
    const shortCallRow = shortRows.find((row) => rowDirection(row) === "SHORT" && rowOptionType(row) === "CALL");
    const shortPutRow = shortRows.find((row) => rowDirection(row) === "SHORT" && rowOptionType(row) === "PUT");
    if (!shortPutRow || !shortCallRow) return false;
    const expirationCycle = normalizeExpirationCycle(group?.expiration_cycle || shortCallRow?.expiration_cycle || shortCallRow?.view?.expiration_date || "UNKNOWN");
    const shortCallStrike = asNumber(shortCallRow?.strike, NaN);
    const shortCallContracts = Math.max(0, asNumber(shortCallRow?.contracts, 0));
    if (!Number.isFinite(shortCallStrike) || shortCallContracts <= 0) return false;

    for (let j = groupIndex + 1; j < groups.length; j += 1) {
      if (usedGroupIndexes.has(j)) continue;
      const candidate = groups[j];
      const candidateStrategy = String(candidate?.strategy || "").toLowerCase();
      if (candidateStrategy !== "long_call") continue;
      const candidateRows = Array.isArray(candidate?.rows) ? candidate.rows : [];
      if (!candidateRows.length) continue;
      const candidateExpiry = normalizeExpirationCycle(
        candidate?.expiration_cycle || candidateRows[0]?.expiration_cycle || candidateRows[0]?.view?.expiration_date || "UNKNOWN"
      );
      if (candidateExpiry !== expirationCycle) {
        if (!allowLaterExpiry) continue;
        if (candidateExpiry === "UNKNOWN" || expirationCycle === "UNKNOWN") continue;
        if (candidateExpiry.localeCompare(expirationCycle) < 0) continue;
      }

      const totalLongCallContracts = candidateRows.reduce(
        (sum, row) => sum + Math.max(0, asNumber(row?.contracts, 0)),
        0
      );
      if (totalLongCallContracts < shortCallContracts) continue;
      const allLongCallsAboveShort = candidateRows.every((row) => {
        const longCallStrike = asNumber(row?.strike, NaN);
        return Number.isFinite(longCallStrike) && longCallStrike > shortCallStrike;
      });
      if (!allLongCallsAboveShort) continue;

      consolidated.push({
        strategy: "jade_lizard",
        expiration_cycle: expirationCycle,
        rows: [...shortRows, ...candidateRows],
      });
      usedGroupIndexes.add(groupIndex);
      usedGroupIndexes.add(j);
      return true;
    }
    return false;
  };

  for (let idx = 0; idx < groups.length; idx += 1) {
    if (tryMergeIntoJadeLizard(idx, false)) continue;
  }

  // Fallback for brokerage representations that keep the protective long call
  // in a later expiry while the short strangle thesis is still managed as one package.
  if (!usedGroupIndexes.size) {
    for (let idx = 0; idx < groups.length; idx += 1) {
      if (tryMergeIntoJadeLizard(idx, true)) continue;
    }
  }

  if (!usedGroupIndexes.size) {
    const shortStrangleIndexes = groups
      .map((group, idx) => ({ group, idx }))
      .filter(({ group }) => String(group?.strategy || "").toLowerCase() === "short_strangle");
    const longCallIndexes = groups
      .map((group, idx) => ({ group, idx }))
      .filter(({ group }) => String(group?.strategy || "").toLowerCase() === "long_call");
    if (shortStrangleIndexes.length === 1 && longCallIndexes.length === 1) {
      tryMergeIntoJadeLizard(shortStrangleIndexes[0].idx, true);
    }
  }

  const tryMergeIntoDiagonalStrangle = (putIdx, callIdx) => {
    if (usedGroupIndexes.has(putIdx) || usedGroupIndexes.has(callIdx)) return false;
    const putGroup = groups[putIdx];
    const callGroup = groups[callIdx];
    if (String(putGroup?.strategy || "").toLowerCase() !== "short_put") return false;
    if (String(callGroup?.strategy || "").toLowerCase() !== "short_call") return false;
    const putRows = Array.isArray(putGroup?.rows) ? putGroup.rows : [];
    const callRows = Array.isArray(callGroup?.rows) ? callGroup.rows : [];
    if (putRows.length !== 1 || callRows.length !== 1) return false;
    const putRow = putRows[0];
    const callRow = callRows[0];
    const putExpiry = normalizeExpirationCycle(putGroup?.expiration_cycle || putRow?.expiration_cycle || putRow?.view?.expiration_date || "UNKNOWN");
    const callExpiry = normalizeExpirationCycle(callGroup?.expiration_cycle || callRow?.expiration_cycle || callRow?.view?.expiration_date || "UNKNOWN");
    if (putExpiry === callExpiry) return false;
    if (Math.max(0, asNumber(putRow?.contracts, 0)) <= 0 || Math.max(0, asNumber(callRow?.contracts, 0)) <= 0) return false;

    consolidated.push({
      strategy: "diagonal_strangle",
      expiration_cycle: [putExpiry, callExpiry].filter((value) => value && value !== "UNKNOWN").sort().join(" / ") || "MULTI",
      rows: [putRow, callRow],
    });
    usedGroupIndexes.add(putIdx);
    usedGroupIndexes.add(callIdx);
    return true;
  };

  for (let idx = 0; idx < groups.length; idx += 1) {
    if (usedGroupIndexes.has(idx)) continue;
    const group = groups[idx];
    if (String(group?.strategy || "").toLowerCase() !== "short_put") continue;
    const groupRows = Array.isArray(group?.rows) ? group.rows : [];
    if (groupRows.length !== 1) continue;

    const candidates = groups
      .map((candidate, candidateIdx) => ({ candidate, candidateIdx }))
      .filter(({ candidate, candidateIdx }) =>
        candidateIdx !== idx &&
        !usedGroupIndexes.has(candidateIdx) &&
        String(candidate?.strategy || "").toLowerCase() === "short_call" &&
        Array.isArray(candidate?.rows) &&
        candidate.rows.length === 1
      )
      .sort((a, b) => {
        const aDte = Math.abs(asNumber(a.candidate?.rows?.[0]?.dte, 9999) - asNumber(groupRows[0]?.dte, 9999));
        const bDte = Math.abs(asNumber(b.candidate?.rows?.[0]?.dte, 9999) - asNumber(groupRows[0]?.dte, 9999));
        return aDte - bDte;
      });

    for (const { candidateIdx } of candidates) {
      if (tryMergeIntoDiagonalStrangle(idx, candidateIdx)) break;
    }
  }

  groups.forEach((group, idx) => {
    if (usedGroupIndexes.has(idx)) return;
    consolidated.push(group);
  });

  return consolidated;
}

function buildStrategyMappedRows(mappedRows = []) {
  const bySymbol = new Map();
  for (const row of mappedRows || []) {
    const symbol = String(row?.symbol || "UNKNOWN").toUpperCase();
    if (!bySymbol.has(symbol)) bySymbol.set(symbol, []);
    bySymbol.get(symbol).push(row);
  }
  const out = [];
  for (const [symbol, rows] of bySymbol.entries()) {
    const groups = buildStrategyGroupsForSymbol(symbol, rows);
    groups.forEach((group, idx) => {
      const aggregated = aggregateStrategyRow(symbol, group, idx);
      if (!aggregated) return;
      out.push(aggregated);
    });
  }
  return out;
}

function isLongStockStrategyRow(row = {}) {
  return String(row?.strategy || row?.structure || "").trim().toLowerCase() === "long_stock";
}

function buildStockHoldingsSummary(stockRows = [], netLiq = 0) {
  const rows = Array.isArray(stockRows) ? stockRows : [];
  const positions = rows
    .map((row) => {
      const shareQuantity = Math.max(
        0,
        asNumber(
          row?.stock_share_quantity,
          Math.abs(asNumber(row?.delta, 0))
        )
      );
      const avgOpenPrice = firstFiniteNumber(
        row?.average_open_price,
        row?.avg_open_price,
        row?.view?.average_open_price,
        row?.view?.avg_open_price
      );
      const lastPrice = firstFiniteNumber(
        row?.live_underlying_price,
        row?.market_price,
        row?.mark_price,
        row?.close_price,
        row?.closePrice
      );
      const marketValue = shareQuantity > 0 && Number.isFinite(lastPrice)
        ? shareQuantity * lastPrice
        : 0;
      const costBasis = shareQuantity > 0 && Number.isFinite(avgOpenPrice)
        ? shareQuantity * avgOpenPrice
        : 0;
      const unrealizedPnl = marketValue - costBasis;
      return {
        symbol: String(row?.symbol || "UNKNOWN").toUpperCase(),
        shareQuantity: Math.round(shareQuantity),
        avgOpenPrice: Number.isFinite(avgOpenPrice) ? Number(avgOpenPrice.toFixed(2)) : null,
        lastPrice: Number.isFinite(lastPrice) ? Number(lastPrice.toFixed(2)) : null,
        marketValue: Number(marketValue.toFixed(2)),
        costBasis: Number(costBasis.toFixed(2)),
        unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
        delta: Math.round(shareQuantity),
        allocationPctAccount: netLiq > 0 ? Number((marketValue / netLiq).toFixed(4)) : null,
      };
    })
    .filter((row) => row.shareQuantity > 0)
    .sort((a, b) => b.marketValue - a.marketValue || a.symbol.localeCompare(b.symbol));

  const totalMarketValue = rows.reduce((sum, row) => {
    const shareQuantity = Math.max(
      0,
      asNumber(
        row?.stock_share_quantity,
        Math.abs(asNumber(row?.delta, 0))
      )
    );
    const lastPrice = firstFiniteNumber(
      row?.live_underlying_price,
      row?.market_price,
      row?.mark_price,
      row?.close_price,
      row?.closePrice
    );
    return sum + (shareQuantity > 0 && Number.isFinite(lastPrice) ? shareQuantity * lastPrice : 0);
  }, 0);

  const totalUnrealizedPnl = positions.reduce((sum, row) => sum + asNumber(row?.unrealizedPnl, 0), 0);
  const totalDelta = positions.reduce((sum, row) => sum + asNumber(row?.delta, 0), 0);
  const positionsWithAllocation = positions.map((row) => ({
    ...row,
    allocationPctStock: totalMarketValue > 0 ? Number((row.marketValue / totalMarketValue).toFixed(4)) : null,
  }));
  const largestHolding = positionsWithAllocation[0] || null;

  return {
    summary: {
      positionsCount: positionsWithAllocation.length,
      totalMarketValue: Number(totalMarketValue.toFixed(2)),
      totalUnrealizedPnl: Number(totalUnrealizedPnl.toFixed(2)),
      totalDelta,
      largestHolding: largestHolding
        ? {
            symbol: largestHolding.symbol,
            allocationPctStock: largestHolding.allocationPctStock,
            marketValue: largestHolding.marketValue,
          }
        : null,
    },
    positions: positionsWithAllocation,
  };
}

function makeItem({
  rule,
  tier,
  group,
  symbol,
  positionIdValue,
  expiry,
  strategy,
  legSignature,
  metrics = {},
  conditionOverride = null,
  messageOverride = "",
  actionsOverride = null,
}) {
  const category = categoryFromRule(rule.id, group);
  const proximityRaw = proximityFromCondition(conditionOverride || rule.when, metrics);
  const riskEstimate = riskEstimateFromMetrics(metrics);
  const severityTier = severityFromContext({
    tier,
    group,
    ruleId: rule.id,
    metrics,
    proximityRaw,
    riskEstimate,
  });
  const timeSensitivity = timeSensitivityFromSeverity(severityTier, metrics);
  const impactScore = clamp((clamp(proximityRaw, 0, 2) / 2) * riskEstimate, 0, 1);

  return {
    group,
    tier,
    severity_tier: severityTier,
    category,
    time_sensitivity: timeSensitivity,
    ui_lane: laneFromSeverity(severityTier),
    proximity_score: Number(clamp(proximityRaw, 0, 2).toFixed(3)),
    risk_estimate: Number(riskEstimate.toFixed(3)),
    impact_score: Number(impactScore.toFixed(3)),
    rule_id: rule.id,
    message: messageOverride || rule.message || `Rule triggered: ${rule.id}`,
    actions: Array.isArray(actionsOverride) ? actionsOverride : Array.isArray(rule.actions) ? rule.actions : [],
    symbol: symbol || undefined,
    position_id: positionIdValue || undefined,
    expiry: expiry || undefined,
    strategy: strategy || undefined,
    leg_signature: legSignature || undefined,
    blocks_portfolio_green: Boolean(rule.blocks_portfolio_green),
    default_visibility: rule.default_visibility || "hidden",
    cooldown_minutes: asNumber(rule.cooldown_minutes, 1440),
    dedupe_key: rule.dedupe_key || toSnake(rule.id),
  };
}

function evaluateRule(rule, metrics, context, runtime) {
  const items = [];
  const missingMetrics = [...findMissingMetrics(rule.when, metrics)];
  if (rule.tier !== "DYNAMIC" && missingMetrics.length) {
    if (runtime?.skipped_rules) {
      runtime.skipped_rules.push({
        rule_id: rule.id,
        symbol: context?.symbol || null,
        position_id: context?.position_id || null,
        status: "SKIPPED_MISSING_DATA",
        missing_metrics: missingMetrics,
      });
    }
    return items;
  }
  if (rule.tier === "DYNAMIC" && Array.isArray(rule.branches)) {
    if (rule.compute?.metric_out && rule.compute?.formula === "2 * short_strike_abs_delta_max") {
      if (metrics.short_strike_abs_delta_max === null || metrics.short_strike_abs_delta_max === undefined) {
        if (runtime?.skipped_rules) {
          runtime.skipped_rules.push({
            rule_id: rule.id,
            symbol: context?.symbol || null,
            position_id: context?.position_id || null,
            status: "SKIPPED_MISSING_DATA",
            missing_metrics: ["short_strike_abs_delta_max"],
          });
        }
        return items;
      }
      metrics[rule.compute.metric_out] = Math.min(1, 2 * asNumber(metrics.short_strike_abs_delta_max, 0));
    }

    for (const branch of rule.branches) {
      const branchMissing = [...findMissingMetrics(branch.when, metrics)];
      if (branchMissing.length) {
        if (runtime?.skipped_rules) {
          runtime.skipped_rules.push({
            rule_id: rule.id,
            symbol: context?.symbol || null,
            position_id: context?.position_id || null,
            status: "SKIPPED_MISSING_DATA",
            missing_metrics: branchMissing,
          });
        }
        continue;
      }
      if (!conditionMatch(branch.when, metrics)) continue;
      items.push(
        makeItem({
          rule,
          tier: branch.tier,
          group: rule.group,
          symbol: context.symbol,
          positionIdValue: context.position_id,
          expiry: context.expiry,
          strategy: context.strategy,
          legSignature: context.leg_signature,
          metrics,
          conditionOverride: branch.when,
          messageOverride: branch.message,
          actionsOverride: branch.actions,
        })
      );
      break;
    }
    return items;
  }

  if (conditionMatch(rule.when, metrics)) {
    items.push(
      makeItem({
        rule,
        tier: rule.tier,
        group: rule.group,
        symbol: context.symbol,
        positionIdValue: context.position_id,
        expiry: context.expiry,
        strategy: context.strategy,
        legSignature: context.leg_signature,
        metrics,
      })
    );
  }
  return items;
}

function rulesByScope(scope) {
  if (DISABLE_EXPIRATION_CYCLE_ALERTS && EXPIRATION_CLUSTER_SCOPES.has(scope)) {
    return [];
  }
  const out = [];
  for (const rules of Object.values(ruleset.rule_groups || {})) {
    if (!Array.isArray(rules)) continue;
    for (const rule of rules) {
      if (rule.scope === scope) out.push(rule);
    }
  }
  return out;
}

function containsAnyRollAction(actions = []) {
  return actions.some((a) => String(a || "").toLowerCase().includes("roll"));
}

function earningsGammaTier(metrics) {
  const dte = asNumber(metrics?.dte, 999);
  const touch = asNumber(metrics?.touch_probability, 0);
  if (dte <= 21 || touch >= 0.65) return "HIGH";
  if (dte <= 30 || touch >= 0.55) return "MODERATE";
  return "LOW";
}

function toEarningsFyiItem(item) {
  return {
    ...item,
    group: "INFO",
    tier: "WATCH",
    severity_tier: "LOW",
    time_sensitivity: "THIS_WEEK",
    ui_lane: "MAINTAIN",
    blocks_portfolio_green: false,
    default_visibility: "hidden",
    message: `${item.message} FYI only: exposure is below earnings action threshold.`,
  };
}

function toEarningsPrepareItem(item) {
  return {
    ...item,
    tier: "PREPARE",
    severity_tier: "MEDIUM",
    time_sensitivity: "TODAY",
    ui_lane: "PREPARE",
    blocks_portfolio_green: false,
    message: `${item.message} Intentional earnings hold: downgraded to monitor/plan.`,
  };
}

function applyPanicSuppression(items, metrics) {
  const gammaRuleIds = new Set(["R_POSITION_TOUCH_CONTEXTUAL", "R_SHORT_DELTA_ACT_NOW"]);
  let out = [...items];

  const normalVolatility =
    asNumber(metrics.underlying_move_vs_expected, Number.POSITIVE_INFINITY) <= 1 &&
    asNumber(metrics.short_strike_abs_delta_max, 0) < 0.35;

  if (normalVolatility) {
    out = out.filter((item) => !(gammaRuleIds.has(item.rule_id) && (item.tier === "PREPARE" || item.tier === "ACT_NOW")));
  }

  const earlyCycleImmunity =
    asNumber(metrics.dte, 0) >= 35 &&
    asNumber(metrics.profit_pct_of_max_profit, -999) < 0.5 &&
    asNumber(metrics.touch_probability, 1) < 0.65;

  if (earlyCycleImmunity) {
    out = out.map((item) => {
      if (!containsAnyRollAction(item.actions || [])) return item;
      const actions = (item.actions || []).filter((a) => !String(a || "").toLowerCase().includes("roll"));
      return { ...item, actions: actions.length ? actions : ["hold_no_adjustment_required"] };
    });
  }

  const lossPanicFilter =
    asNumber(metrics.profit_pct_of_max_profit, -999) > -0.5 &&
    asNumber(metrics.dte, 0) > 25 &&
    asNumber(metrics.short_strike_abs_delta_max, 0) < 0.35;

  if (lossPanicFilter) {
    out = out.map((item) => {
      if (!gammaRuleIds.has(item.rule_id)) return item;
      if (item.tier !== "ACT_NOW") return item;
      return {
        ...item,
        tier: "WATCH",
        severity_tier: "LOW",
        time_sensitivity: "THIS_WEEK",
        ui_lane: "MAINTAIN",
        blocks_portfolio_green: false,
        message: `${item.message} Loss-panic filter: monitor only.`,
      };
    });
  }

  // Earnings-before-expiry is informational only and should never drive risk tier.
  const earningsRules = new Set(["R_EARNINGS_ACT_NOW", "R_EARNINGS_BEFORE_EXPIRY_PREPARE"]);
  out = out.filter((item) => !earningsRules.has(String(item?.rule_id || "").toUpperCase()));

  return out;
}

function readEngineState() {
  engineStateMemory = normalizeEngineState(engineStateMemory);
  return JSON.parse(JSON.stringify(engineStateMemory));
}

function writeEngineState(state) {
  engineStateMemory = normalizeEngineState(state);
}

function minutesSince(isoTs, now) {
  if (!isoTs) return Number.POSITIVE_INFINITY;
  const ts = Date.parse(isoTs);
  if (Number.isNaN(ts)) return Number.POSITIVE_INFINITY;
  return (now.getTime() - ts) / (1000 * 60);
}

function dedupeByKey(items) {
  const grouped = new Map();
  for (const item of items) {
    const key = item.dedupe_key || `${item.group}:${item.rule_id}`;
    if (!grouped.has(key)) {
      grouped.set(key, { ...item, affected_symbols: new Set(), affected_positions: new Set() });
    }
    const row = grouped.get(key);
    if (item.symbol) row.affected_symbols.add(item.symbol);
    if (item.position_id) row.affected_positions.add(item.position_id);
    const itemSeverity = SEVERITY_RANK[item.severity_tier] || 0;
    const rowSeverity = SEVERITY_RANK[row.severity_tier] || 0;
    const shouldReplace =
      itemSeverity > rowSeverity ||
      (itemSeverity === rowSeverity && (TIER_RANK[item.tier] || 0) > (TIER_RANK[row.tier] || 0));
    if (shouldReplace) {
      row.tier = item.tier;
      row.severity_tier = item.severity_tier;
      row.category = item.category;
      row.time_sensitivity = item.time_sensitivity;
      row.ui_lane = item.ui_lane;
      row.proximity_score = item.proximity_score;
      row.risk_estimate = item.risk_estimate;
      row.message = item.message;
      row.actions = item.actions;
      row.rule_id = item.rule_id;
      row.blocks_portfolio_green = item.blocks_portfolio_green;
      row.default_visibility = item.default_visibility;
      row.cooldown_minutes = item.cooldown_minutes;
    }
  }

  return [...grouped.values()].map((row) => ({
    ...row,
    affected_count: Math.max(row.affected_symbols.size, row.affected_positions.size, 1),
    affected_symbols: [...row.affected_symbols].slice(0, 6),
    affected_positions: [...row.affected_positions].slice(0, 6),
  }));
}

function applyCooldown(items, state, now, { disableCooldown = false } = {}) {
  if (disableCooldown) return items;
  state.alert_memory = state.alert_memory || {};

  const emitted = [];
  for (const item of items) {
    const key = `${item.dedupe_key}|${item.group}`;
    const prev = state.alert_memory[key];
    const nowTierRank = TIER_RANK[item.tier] || 0;
    const prevTierRank = TIER_RANK[prev?.tier] || 0;
    const escalated = nowTierRank > prevTierRank;
    const elapsedMin = minutesSince(prev?.last_emitted_at, now);
    const cooldownMin = asNumber(item.cooldown_minutes, 1440);

    if (!prev || escalated || elapsedMin >= cooldownMin) {
      emitted.push(item);
      state.alert_memory[key] = {
        last_emitted_at: now.toISOString(),
        tier: item.tier,
      };
    } else {
      state.alert_memory[key] = {
        ...prev,
        tier: item.tier,
      };
    }
  }
  return emitted;
}

function applySignalStability(items, state, cycleKey, { minCycles = 2 } = {}) {
  state.signal_memory = state.signal_memory || {};
  const nowSeenKeys = new Set();
  const stabilized = [];

  for (const item of items) {
    const identity = `${item.dedupe_key}|${item.rule_id}|${item.symbol || ""}|${item.position_id || ""}`;
    nowSeenKeys.add(identity);
    const prev = state.signal_memory[identity] || {
      active: false,
      count: 0,
      severity_tier: "INFO",
      last_cycle_key: "",
    };

    const sameCycle = prev.last_cycle_key === cycleKey;
    const nextCount = sameCycle ? (prev.active ? prev.count : Math.max(1, prev.count)) : prev.active ? prev.count + 1 : 1;
    const critical = String(item.severity_tier || "").toUpperCase() === "CRITICAL";
    const meetsMin = critical || nextCount >= minCycles || prev.count >= minCycles;

    state.signal_memory[identity] = {
      active: true,
      count: nextCount,
      severity_tier: item.severity_tier,
      last_cycle_key: cycleKey,
    };

    if (meetsMin) stabilized.push(item);
  }

  for (const [key, prev] of Object.entries(state.signal_memory)) {
    if (nowSeenKeys.has(key)) continue;
    state.signal_memory[key] = {
      ...prev,
      active: false,
      count: 0,
      last_cycle_key: cycleKey,
    };
  }

  return stabilized;
}

function suppressOverlappingSignals(items) {
  const byPosition = new Map();
  for (const item of items) {
    if (!item.position_id) continue;
    if (!byPosition.has(item.position_id)) byPosition.set(item.position_id, []);
    byPosition.get(item.position_id).push(item);
  }

  const suppressed = new Set();
  for (const rows of byPosition.values()) {
    const hasDteHard = rows.some((row) => row.rule_id === "R_POSITION_21DTE_ACT_NOW");
    if (hasDteHard) {
      for (const row of rows) {
        if (["R_POSITION_TOUCH_CONTEXTUAL", "R_SHORT_DELTA_ACT_NOW"].includes(row.rule_id)) {
          suppressed.add(row);
        }
      }
    }
  }

  const hasBprHard = items.some((row) => ["R_BPR_ACT_NOW", "R_TICKER_BPR_ACT_NOW"].includes(row.rule_id));
  if (hasBprHard) {
    for (const row of items) {
      if (row.category === "Capital" && !["R_BPR_ACT_NOW", "R_TICKER_BPR_ACT_NOW"].includes(row.rule_id)) {
        suppressed.add(row);
      }
    }
  }

  return items.filter((item) => !suppressed.has(item));
}

function primaryDriver(items = []) {
  const sorted = [...items].sort(compareRuleItems);
  const top = sorted[0] || null;
  const otherSignals = Math.max(0, sorted.length - (top ? 1 : 0));
  return {
    primary: top
      ? {
          rule_id: top.rule_id,
          severity_tier: top.severity_tier,
          category: top.category,
          time_sensitivity: top.time_sensitivity,
          message: top.message,
          symbol: top.symbol || null,
        }
      : null,
    other_signals_count: otherSignals,
  };
}

function confidenceFromDataQuality(dataQuality = {}) {
  const penalties =
    (dataQuality?.stale_quotes ? 1 : 0) +
    (dataQuality?.missing_greeks ? 1 : 0) +
    (dataQuality?.missing_ivr ? 1 : 0) +
    (dataQuality?.positions_incomplete ? 1 : 0) +
    (Array.isArray(dataQuality?.missing_sections) && dataQuality.missing_sections.length ? 1 : 0);
  if (penalties >= 3) return "LOW";
  if (penalties >= 1) return "MED";
  return "HIGH";
}

function average(values = []) {
  const nums = values.filter((v) => Number.isFinite(v));
  if (!nums.length) return null;
  const total = nums.reduce((sum, v) => sum + v, 0);
  return total / nums.length;
}

function volatilityRegimeFromState({ avgEntryIvr, bprUsedPct }) {
  if (Number.isFinite(avgEntryIvr)) {
    if (avgEntryIvr >= 45) return "HIGH";
    if (avgEntryIvr <= 20) return "LOW";
    return "NORMAL";
  }
  if (bprUsedPct >= 0.55) return "HIGH";
  if (bprUsedPct <= 0.3) return "LOW";
  return "NORMAL";
}

function computeDynamicLimits({ netLiq, bprUsed, bprUsedPct, netTheta, mapped }) {
  if (!Number.isFinite(netLiq) || netLiq <= 0) {
    return {
      risk_mode: "NORMAL",
      volatility_regime: "UNKNOWN",
      avg_entry_ivr: null,
      bpr_max_pct: RISK_POLICY.bprCap,
      bpr_watch_pct: RISK_POLICY.bprWatch,
      delta_abs_limit: null,
      delta_watch_abs: null,
      short_delta_watch: Number(asNumber(ruleset.thresholds?.short_strike_abs_delta?.watch_range?.[0], 0.3).toFixed(3)),
      short_delta_act_now: Number(asNumber(ruleset.thresholds?.short_strike_abs_delta?.act_now_min, 0.35).toFixed(3)),
      dte_prepare_max: Number(asNumber(ruleset.thresholds?.dte?.prepare_window_days?.[1], 25)),
      dte_hard_min: Number(asNumber(ruleset.thresholds?.dte?.mandatory_action_days, 21)),
      theta: {
        zone: "N/A",
        ratio: null,
        band_pct: { min: null, max: null },
        band_usd: { min: 0, max: 0 },
        hard_pct: null,
        hard_usd: 0,
        realized_capture_factor: 0.25,
        estimated_realized_usd_per_day: 0,
        theta_per_bpr: null,
      },
    };
  }

  const entryIvrAvg = average(mapped.map((row) => asNumber(row.entry_ivr, NaN)));
  const nearestDte = mapped.length ? Math.min(...mapped.map((row) => asNumber(row.dte, 9999))) : null;
  const maxShortDelta = mapped.reduce((max, row) => Math.max(max, Math.abs(asNumber(row.delta_ratio, 0))), 0);
  const regime = volatilityRegimeFromState({ avgEntryIvr: entryIvrAvg, bprUsedPct });

  const bprCapByRegime = {
    LOW: RISK_POLICY.bprCap,
    NORMAL: RISK_POLICY.bprCap,
    HIGH: RISK_POLICY.bprCap,
  };
  const bprMaxPct = asNumber(bprCapByRegime[regime], 0.6);
  const bprWatchPct = RISK_POLICY.bprWatch;

  const deltaAbsLimit = Math.max(40, netLiq * 0.0004);
  const deltaWatchAbs = deltaAbsLimit * 0.8;

  const shortDeltaWatch = asNumber(ruleset.thresholds?.short_strike_abs_delta?.watch_range?.[0], 0.3);
  const shortDeltaActNow = asNumber(ruleset.thresholds?.short_strike_abs_delta?.act_now_min, 0.35);
  const dtePrepareMax = asNumber(ruleset.thresholds?.dte?.prepare_window_days?.[1], 25);
  const dteHardMin = asNumber(ruleset.thresholds?.dte?.mandatory_action_days, 21);

  const thetaBandsByRegime = {
    LOW: { min: 0.001, max: 0.002, zone: "CONSERVATIVE" },
    NORMAL: { min: 0.002, max: 0.003, zone: "MODERATE" },
    HIGH: { min: 0.003, max: 0.005, zone: "AGGRESSIVE" },
  };
  const thetaBand = thetaBandsByRegime[regime] || thetaBandsByRegime.NORMAL;
  const thetaRedPctBaseline = asNumber(ruleset.thresholds?.portfolio_greeks?.theta_pct_of_netliq?.red_min, 0.002);
  const thetaHardPct = Math.max(thetaBand.max * 1.2, thetaRedPctBaseline);
  const thetaRatio = netLiq > 0 ? netTheta / netLiq : 0;
  const realizedCaptureFactor = 0.25;
  const thetaPerBpr = bprUsed > 0 ? netTheta / bprUsed : null;

  let riskMode = "NORMAL";
  if (bprUsedPct >= bprMaxPct || (Number.isFinite(nearestDte) && nearestDte <= dtePrepareMax) || maxShortDelta >= shortDeltaActNow) {
    riskMode = "DEFENSIVE";
  } else if (
    bprUsedPct <= Math.max(0.3, bprWatchPct - 0.1) &&
    (!Number.isFinite(nearestDte) || nearestDte > 35) &&
    maxShortDelta < shortDeltaWatch
  ) {
    riskMode = "AGGRESSIVE";
  }

  return {
    risk_mode: riskMode,
    volatility_regime: regime,
    avg_entry_ivr: Number.isFinite(entryIvrAvg) ? Number(entryIvrAvg.toFixed(2)) : null,
    bpr_max_pct: Number(bprMaxPct.toFixed(3)),
    bpr_watch_pct: Number(bprWatchPct.toFixed(3)),
    delta_abs_limit: Number(deltaAbsLimit.toFixed(2)),
    delta_watch_abs: Number(deltaWatchAbs.toFixed(2)),
    short_delta_watch: Number(shortDeltaWatch.toFixed(3)),
    short_delta_act_now: Number(shortDeltaActNow.toFixed(3)),
    dte_prepare_max: Number(dtePrepareMax),
    dte_hard_min: Number(dteHardMin),
    theta: {
      zone: thetaBand.zone,
      ratio: Number(thetaRatio.toFixed(6)),
      band_pct: {
        min: Number(thetaBand.min.toFixed(6)),
        max: Number(thetaBand.max.toFixed(6)),
      },
      band_usd: {
        min: Number((netLiq * thetaBand.min).toFixed(2)),
        max: Number((netLiq * thetaBand.max).toFixed(2)),
      },
      hard_pct: Number(thetaHardPct.toFixed(6)),
      hard_usd: Number((netLiq * thetaHardPct).toFixed(2)),
      realized_capture_factor: realizedCaptureFactor,
      estimated_realized_usd_per_day: Number((netTheta * realizedCaptureFactor).toFixed(2)),
      theta_per_bpr: Number.isFinite(thetaPerBpr) ? Number(thetaPerBpr.toFixed(6)) : null,
    },
  };
}

function utcMonthBounds(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const safeDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const year = safeDate.getUTCFullYear();
  const month = safeDate.getUTCMonth();
  const start = new Date(Date.UTC(year, month, 1));
  const end = new Date(Date.UTC(year, month + 1, 1));
  const totalDays = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)));
  const elapsedDays = clamp(Math.ceil((safeDate.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)), 1, totalDays);
  const remainingDays = Math.max(0, totalDays - elapsedDays);
  return {
    monthKey: `${year}-${String(month + 1).padStart(2, "0")}`,
    start: start.toISOString(),
    end: end.toISOString(),
    elapsedDays,
    totalDays,
    remainingDays,
    progressPct: elapsedDays / totalDays,
  };
}

function computeReturnTarget({
  netLiq = 0,
  bprUsed = 0,
  bprUsedPct = 0,
  netTheta = 0,
  mapped = [],
  dynamicLimits = {},
  now = new Date(),
} = {}) {
  const month = utcMonthBounds(now);
  const targetCapital = Number.isFinite(MONTHLY_RETURN_TARGET_CAPITAL_USD) && MONTHLY_RETURN_TARGET_CAPITAL_USD > 0
    ? MONTHLY_RETURN_TARGET_CAPITAL_USD
    : Math.max(0, asNumber(netLiq, 0));
  const requiredProfitUsd = targetCapital * MONTHLY_RETURN_TARGET_PCT;
  const realizedPnlMtdUsd = mapped.reduce((sum, row) => sum + asNumber(row?.realized_pnl_usd, 0), 0);
  const unrealizedPnlUsd = mapped.reduce((sum, row) => sum + asNumber(row?.current_pnl_usd, 0), 0);
  const realizedPlusUnrealizedUsd = realizedPnlMtdUsd + unrealizedPnlUsd;
  const premiumCollectedUsd = mapped.reduce((sum, row) => sum + Math.max(0, asNumber(row?.premium_collected_usd, 0)), 0);
  const currentCloseValueUsd = mapped.reduce((sum, row) => sum + Math.max(0, asNumber(row?.current_close_value_usd, 0)), 0);
  const thetaDecayCapturedUsd = mapped.reduce((sum, row) => {
    const credit = Math.max(0, asNumber(row?.premium_collected_usd, 0));
    const closeValue = Math.max(0, asNumber(row?.current_close_value_usd, 0));
    return sum + (credit > 0 && closeValue > 0 ? Math.max(0, credit - closeValue) : 0);
  }, 0);
  const captureFactor = asNumber(dynamicLimits?.theta?.realized_capture_factor, 0.25);
  const openThetaProjectionUsd = Math.max(0, asNumber(netTheta, 0)) * month.remainingDays * captureFactor;
  const expectedLowUsd = realizedPlusUnrealizedUsd + (openThetaProjectionUsd * 0.5);
  const expectedHighUsd = realizedPlusUnrealizedUsd + (openThetaProjectionUsd * 1.25);
  const expectedMidUsd = realizedPlusUnrealizedUsd + openThetaProjectionUsd;
  const elapsedTargetUsd = requiredProfitUsd * month.progressPct;
  const progressPct = requiredProfitUsd > 0 ? realizedPlusUnrealizedUsd / requiredProfitUsd : null;
  const onPaceRatio = elapsedTargetUsd > 0 ? realizedPlusUnrealizedUsd / elapsedTargetUsd : null;
  const bprWatchPct = asNumber(dynamicLimits?.bpr_watch_pct, 0.5);
  const bprCapPct = asNumber(dynamicLimits?.bpr_max_pct, 0.8);
  const behindTarget = realizedPlusUnrealizedUsd < elapsedTargetUsd * 0.9 && expectedMidUsd < requiredProfitUsd * 0.95;
  const aheadTarget = realizedPlusUnrealizedUsd >= elapsedTargetUsd * 1.15 || expectedLowUsd >= requiredProfitUsd;
  const overRisked = bprUsedPct >= bprWatchPct && behindTarget;

  let status = "ON_PACE";
  if (overRisked) status = "OVER_RISKED_WHILE_CHASING_TARGET";
  else if (behindTarget) status = "BEHIND_TARGET";
  else if (aheadTarget) status = "AHEAD_TARGET";

  const recommendation =
    status === "OVER_RISKED_WHILE_CHASING_TARGET"
      ? "Behind target with elevated BPR. Risk expansion is blocked; wait for better opportunities or use defined-risk trades only."
      : status === "BEHIND_TARGET"
        ? "Behind target. Keep sizing mechanical and wait for qualified setups that pass entry filters."
        : status === "AHEAD_TARGET"
          ? "Ahead of target. Prioritize profit capture, BPR reduction, and rule-following over additional risk."
          : "On pace. Continue following mechanical hold/close/manage rules.";

  return {
    monthKey: month.monthKey,
    targetMonthlyPct: Number(MONTHLY_RETURN_TARGET_PCT.toFixed(4)),
    targetCapitalUsd: Number(targetCapital.toFixed(2)),
    requiredProfitUsd: Number(requiredProfitUsd.toFixed(2)),
    realizedPnlMtdUsd: Number(realizedPnlMtdUsd.toFixed(2)),
    unrealizedPnlUsd: Number(unrealizedPnlUsd.toFixed(2)),
    realizedPlusUnrealizedUsd: Number(realizedPlusUnrealizedUsd.toFixed(2)),
    premiumCollectedUsd: Number(premiumCollectedUsd.toFixed(2)),
    thetaDecayCapturedUsd: Number(thetaDecayCapturedUsd.toFixed(2)),
    currentCloseValueUsd: Number(currentCloseValueUsd.toFixed(2)),
    openThetaProjectionUsd: Number(openThetaProjectionUsd.toFixed(2)),
    expectedMonthlyRangeUsd: {
      low: Number(expectedLowUsd.toFixed(2)),
      high: Number(expectedHighUsd.toFixed(2)),
    },
    requiredRemainingProfitUsd: Number(Math.max(0, requiredProfitUsd - realizedPlusUnrealizedUsd).toFixed(2)),
    returnOnCapitalPct: targetCapital > 0 ? Number((realizedPlusUnrealizedUsd / targetCapital).toFixed(4)) : null,
    progressPct: progressPct === null ? null : Number(progressPct.toFixed(4)),
    onPaceRatio: onPaceRatio === null ? null : Number(onPaceRatio.toFixed(4)),
    status,
    recommendation,
    bprUsedUsd: Number(asNumber(bprUsed, 0).toFixed(2)),
    bprUsedPct: Number(asNumber(bprUsedPct, 0).toFixed(4)),
    bprWatchPct: Number(bprWatchPct.toFixed(4)),
    bprCapPct: Number(bprCapPct.toFixed(4)),
    monthProgressPct: Number(month.progressPct.toFixed(4)),
    elapsedDays: month.elapsedDays,
    remainingDays: month.remainingDays,
    hardRule: "Never recommend increasing risk solely to meet the monthly return target.",
  };
}

function computeStrategyEntryPolicy({ dynamicLimits = {}, netLiq = 0, bprUsedPct = 0, netDelta = 0, mapped = [] } = {}) {
  const bprCapPct = asNumber(dynamicLimits?.bpr_max_pct, 0.8);
  const deltaLimit = asNumber(dynamicLimits?.delta_abs_limit, null);
  const blockers = [];
  if (bprUsedPct >= bprCapPct) blockers.push("Buying power is at or above the configured cap.");
  if (deltaLimit !== null && Math.abs(asNumber(netDelta, 0)) >= deltaLimit) blockers.push("Portfolio delta is at or outside the configured envelope.");
  const undefinedRiskMaxUsd = Math.max(0, asNumber(netLiq, 0) * ENTRY_MAX_SINGLE_UNDEFINED_BPR_PCT);
  const currentConcentration = mapped.reduce((max, row) => {
    const share = asNumber(row?.bpr, 0) / Math.max(1, asNumber(netLiq, 0));
    return Math.max(max, share);
  }, 0);
  if (currentConcentration >= ENTRY_MAX_SINGLE_UNDEFINED_BPR_PCT * 1.25) {
    blockers.push("Single-name undefined-risk concentration is already elevated.");
  }
  return {
    supportedStrategies: [
      "short_strangle",
      "iron_condor",
      "short_put",
      "covered_call",
      "jade_lizard",
      "put_credit_spread",
    ],
    preferredDteRange: { min: ENTRY_MIN_DTE, max: ENTRY_MAX_DTE, target: ENTRY_TARGET_DTE },
    shortDeltaRange: {
      min: Number(ENTRY_SHORT_DELTA_MIN.toFixed(3)),
      max: Number(ENTRY_SHORT_DELTA_MAX.toFixed(3)),
      target: Number(ENTRY_SHORT_DELTA_TARGET.toFixed(3)),
    },
    filters: {
      minIvr: ENTRY_IVR_MIN,
      liquidityRequired: true,
      bidAskSpreadRequired: true,
      minimumPremiumRequired: true,
      earningsChecked: true,
      portfolioBprWithinLimit: bprUsedPct < bprCapPct,
      portfolioDeltaWithinLimit: deltaLimit === null || Math.abs(asNumber(netDelta, 0)) < deltaLimit,
      maxSingleUndefinedRiskBprPctOfNetLiq: Number(ENTRY_MAX_SINGLE_UNDEFINED_BPR_PCT.toFixed(4)),
      maxSingleUndefinedRiskBprUsd: Number(undefinedRiskMaxUsd.toFixed(2)),
    },
    currentPortfolioContext: {
      bprUsedPct: Number(asNumber(bprUsedPct, 0).toFixed(4)),
      bprCapPct: Number(bprCapPct.toFixed(4)),
      netDelta: Number(asNumber(netDelta, 0).toFixed(2)),
      deltaAbsLimit: deltaLimit === null ? null : Number(deltaLimit.toFixed(2)),
      optionStrategyRows: mapped.length,
    },
    newTradePermission: blockers.length ? "BLOCKED_OR_RESTRICTED" : "ALLOWED_IF_SETUP_PASSES_FILTERS",
    blockers,
    hardRule: "Never suggest a new trade or larger size solely to meet the monthly return target.",
  };
}

function scoreBand(score) {
  const bands = ruleset.severity_scoring.score_bands || [];
  for (const band of bands) {
    if (score >= band.min && score <= band.max) return band.status;
  }
  return "YELLOW";
}

function statusRank(status) {
  const map = { GREEN: 1, YELLOW: 2, ORANGE: 3, RED: 4 };
  return map[String(status || "GREEN").toUpperCase()] || 1;
}

function tickerStatusFromItems(items) {
  const riskItems = items.filter((i) => i.group === "RISK");
  if (riskItems.some((i) => i.tier === "ACT_NOW")) return "RED";
  if (riskItems.some((i) => i.tier === "PREPARE")) return "ORANGE";
  if (riskItems.some((i) => i.tier === "WATCH")) return "YELLOW";
  return "GREEN";
}

function actionPriorityFromItem(item) {
  const category = String(item.category || "");
  const id = String(item.rule_id || "").toUpperCase();
  if (category === "Capital" || id.includes("BPR") || id.includes("MARGIN")) return 1;
  if (category === "Gamma" || id.includes("DTE") || id.includes("TOUCH") || id.includes("SHORT_DELTA")) return 2;
  if (category === "Concentration") return 3;
  if (category === "Liquidity" || id.includes("LIQUIDITY") || id.includes("ORDER")) return 4;
  if (category === "Execution" || id.startsWith("M_")) return 5;
  return 6;
}

function actionIdentity(item, action) {
  const payload = [
    item.rule_id || "",
    item.symbol || "",
    item.expiry || "",
    item.strategy || "",
    item.leg_signature || "",
    action || "",
  ].join("|");
  return crypto.createHash("sha256").update(payload).digest("hex");
}

function computeActionQueue(items) {
  const out = [];
  for (const item of items) {
    for (const action of item.actions || []) {
      if (!action || action === "none") continue;
      out.push({
        priority: actionPriorityFromItem(item),
        action,
        scope: item.position_id ? "position" : item.symbol ? "ticker" : "portfolio",
        symbol: item.symbol,
        position_id: item.position_id,
        reason_rule_id: item.rule_id,
        severity_tier: item.severity_tier,
        category: item.category,
        time_sensitivity: item.time_sensitivity,
        ui_lane: laneFromSeverity(item.severity_tier),
        impact_score: asNumber(item.impact_score, 0),
        action_id: actionIdentity(item, action),
      });
    }
  }

  const seen = new Set();
  const deduped = [];
  for (const row of out) {
    const key = row.action_id;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(row);
  }

  return deduped
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const sev = (SEVERITY_RANK[b.severity_tier] || 0) - (SEVERITY_RANK[a.severity_tier] || 0);
      if (sev) return sev;
      const ts = (TIME_SENSITIVITY_RANK[b.time_sensitivity] || 0) - (TIME_SENSITIVITY_RANK[a.time_sensitivity] || 0);
      if (ts) return ts;
      const impact = asNumber(b.impact_score, 0) - asNumber(a.impact_score, 0);
      if (impact) return impact;
      const sym = String(a.symbol || "").localeCompare(String(b.symbol || ""));
      if (sym) return sym;
      return (a.reason_rule_id || "").localeCompare(b.reason_rule_id || "");
    })
    .slice(0, 20);
}

function actionToText(action) {
  return String(action || "")
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function topDrivers(items, limit = 3) {
  return [...items]
    .sort(compareRuleItems)
    .slice(0, limit)
    .map((i) => ({
      type: i.group,
      tier: i.tier,
      severity_tier: i.severity_tier,
      category: i.category,
      time_sensitivity: i.time_sensitivity,
      rule_id: i.rule_id,
      message: i.message,
    }));
}

export function buildPortfolioReport({ balances, positions }, options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const cycleKey = String(options.cycle_key || now.toISOString().slice(0, 19));
  const inputDataQuality = options.data_quality && typeof options.data_quality === "object" ? options.data_quality : {};
  const fallbackNetLiq = options.allow_default_net_liq === false ? null : asNumber(ruleset.engine.account.default_net_liq_usd, 50000);
  const netLiq = firstFiniteNumber(
    balances["net-liquidating-value"],
    balances["net-liquidation-value"],
    balances["net-liq"],
    balances.equity,
    fallbackNetLiq
  ) ?? 0;

  const usedDerivativeBpr = firstFiniteNumber(
    balances["used-derivative-buying-power"],
    balances.used_derivative_buying_power
  );

  const today = now.toISOString().slice(0, 10);
  const state = readEngineState();
  const dailyHistoryDays = Object.keys(state.daily || {}).length;
  const peakNetLiq = netLiq > 0 ? Math.max(state.peak_net_liq || 0, netLiq) : (state.peak_net_liq || 0);
  const drawdownPct =
    netLiq > 0 && peakNetLiq > 0 && dailyHistoryDays >= 5
      ? (peakNetLiq - netLiq) / peakNetLiq
      : null;
  const runtime = {
    skipped_rules: [],
  };
  const missingGreeksCount = { value: 0 };
  const incompletePositionsCount = { value: 0 };

  const mappedLegs = positions.map((raw) => {
    const symbol = underlyingSymbol(raw);
    const dte = toDte(raw["expiration-date"] || raw["expires-at"] || raw.expiration_date, now);
    const entryDte = asNumber(raw.entry_dte ?? raw["entry-dte"], dte);
    const greekScale = positionGreekScale(raw);
    const deltaRaw = firstFiniteNumber(raw.delta, raw["delta"]);
    const thetaRaw = firstFiniteNumber(raw.theta, raw["theta"]);
    const gammaRaw = firstFiniteNumber(raw.gamma, raw["gamma"]);
    const deltaExposureRaw = firstFiniteNumber(raw.delta_exposure, raw["delta-exposure"]);
    const thetaExposureRaw = firstFiniteNumber(raw.theta_exposure, raw["theta-exposure"]);
    const gammaExposureRaw = firstFiniteNumber(raw.gamma_exposure, raw["gamma-exposure"]);
    const deltaRatioRaw = firstFiniteNumber(raw.delta_ratio, raw["delta-ratio"]);
    const thetaRatioRaw = firstFiniteNumber(raw.theta_ratio, raw["theta-ratio"]);
    const gammaRatioRaw = firstFiniteNumber(raw.gamma_ratio, raw["gamma-ratio"]);
    const delta =
      deltaRatioRaw !== null
        ? deltaRatioRaw
        : deltaRaw !== null
          ? Math.abs(deltaRaw) <= 1.5
            ? deltaRaw
            : Number.isFinite(greekScale) && Math.abs(greekScale) > 0
              ? deltaRaw / greekScale
              : null
          : deltaExposureRaw !== null && Number.isFinite(greekScale) && Math.abs(greekScale) > 0
            ? deltaExposureRaw / greekScale
            : null;
    const theta =
      thetaRatioRaw !== null
        ? thetaRatioRaw
        : thetaRaw !== null
          ? Math.abs(thetaRaw) <= 1.5
            ? thetaRaw
            : Number.isFinite(greekScale) && Math.abs(greekScale) > 0
              ? thetaRaw / greekScale
              : null
          : thetaExposureRaw !== null && Number.isFinite(greekScale) && Math.abs(greekScale) > 0
            ? thetaExposureRaw / greekScale
            : null;
    const gamma =
      gammaRatioRaw !== null
        ? gammaRatioRaw
        : gammaRaw !== null
          ? Math.abs(gammaRaw) <= 1.5
            ? gammaRaw
            : Number.isFinite(greekScale) && Math.abs(greekScale) > 0
              ? gammaRaw / greekScale
              : null
          : gammaExposureRaw !== null && Number.isFinite(greekScale) && Math.abs(greekScale) > 0
            ? gammaExposureRaw / greekScale
            : null;
    const deltaExposure =
      deltaExposureRaw !== null
        ? deltaExposureRaw
        : deltaRaw !== null && Math.abs(deltaRaw) > 1.5
          ? deltaRaw
        : delta !== null && Number.isFinite(greekScale)
          ? delta * greekScale
          : null;
    const thetaExposure =
      thetaExposureRaw !== null
        ? thetaExposureRaw
        : thetaRaw !== null && Math.abs(thetaRaw) > 1.5
          ? thetaRaw
        : theta !== null && Number.isFinite(greekScale)
          ? theta * greekScale
          : null;
    const gammaExposure =
      gammaExposureRaw !== null
        ? gammaExposureRaw
        : gammaRaw !== null && Math.abs(gammaRaw) > 1.5
          ? gammaRaw
        : gamma !== null && Number.isFinite(greekScale)
          ? gamma * greekScale
          : null;
    const instrumentType = String(raw["instrument-type"] || raw.instrument_type || "").toLowerCase();
    const isOptionInstrument = instrumentType.includes("option");
    const isEquityInstrument = instrumentType.includes("equity") && !isOptionInstrument;
    const requiresGreeks = isOptionInstrument;
    if (requiresGreeks && (delta === null || theta === null || gamma === null)) {
      missingGreeksCount.value += 1;
    }
    if (!symbol || !Number.isFinite(dte) || dte < 0) {
      incompletePositionsCount.value += 1;
    }
    const explicitShortDelta = firstFiniteNumber(raw.short_strike_abs_delta_max, raw["short-strike-abs-delta-max"]);
    const shortDeltaAbs =
      explicitShortDelta !== null
        ? Math.abs(explicitShortDelta)
        : isOptionInstrument && delta !== null
          ? Math.abs(delta)
          : null;
    const explicitTouch = firstFiniteNumber(raw.touch_probability, raw["touch-probability"]);
    const touchProb =
      explicitTouch !== null
        ? clamp(explicitTouch, 0, 1)
        : shortDeltaAbs === null
          ? null
          : Math.min(1, shortDeltaAbs * 2);
    const bpr = calcPositionBpr(raw);
    const strategy = inferStrategy(raw);
    const contractMeta = parseOptionContractMeta(raw.symbol);
    const quantityDirection = String(raw["quantity-direction"] || raw.quantity_direction || "").toLowerCase() ||
      (asNumber(raw.quantity, 0) < 0 ? "short" : "long");
    const quantityRaw = asNumber(raw.quantity, 0);
    const legAverageOpenPrice = asNumber(raw["average-open-price"] ?? raw.average_open_price, NaN);
    const legMarketPrice = firstFiniteNumber(
      raw["close-price"],
      raw.close_price,
      raw["mark-price"],
      raw.mark_price,
      raw["last-price"],
      legAverageOpenPrice
    );
    const legMultiplier = Math.max(1, asNumber(raw.multiplier, isOptionInstrument ? 100 : 1));
    const legQuantityAbs = Math.max(0, Math.abs(quantityRaw));
    const legCurrentCloseValueUsd = isOptionInstrument && Number.isFinite(legMarketPrice)
      ? Number((legMarketPrice * legQuantityAbs * legMultiplier * (quantityDirection.toUpperCase() === "SHORT" ? 1 : -1)).toFixed(2))
      : null;
    const legCurrentPnlUsd = Number.isFinite(legAverageOpenPrice) && Number.isFinite(legMarketPrice)
      ? Number(((quantityDirection.toUpperCase() === "SHORT"
        ? legAverageOpenPrice - legMarketPrice
        : legMarketPrice - legAverageOpenPrice) * legQuantityAbs * legMultiplier).toFixed(2))
      : 0;
    const legRealizedPnlUsd = asNumber(
      raw.realized_pnl_usd ??
        raw.realizedPnlUsd ??
        raw["realized-day-gain"] ??
        raw.realized_day_gain ??
        raw["realized-today"] ??
        raw.realized_today,
      0
    );
    const deltaExposureNormalized = deltaExposure !== null
      ? deltaExposure
      : isEquityInstrument
        ? quantityRaw
        : null;
    const thetaExposureNormalized = thetaExposure !== null
      ? thetaExposure
      : isEquityInstrument
        ? 0
        : null;
    const gammaExposureNormalized = gammaExposure !== null
      ? gammaExposure
      : isEquityInstrument
        ? 0
        : null;
    const pid = positionId(raw, dte, symbol);
    const legSignature = String(raw.symbol || raw["position-description"] || "").toUpperCase();
    const hysteresisKey = `${symbol}|${pid}|short_delta`;
    const prevHysteresis = state.hysteresis?.[hysteresisKey] || {};
    const shortDeltaForRules =
      shortDeltaAbs === null
        ? null
        : prevHysteresis.active && shortDeltaAbs >= 0.28
          ? Math.max(shortDeltaAbs, 0.3)
          : shortDeltaAbs;

    const underlyingMove = asNumber(raw.underlying_move ?? raw["underlying-move"], NaN);
    const expectedMove = asNumber(raw.expected_move ?? raw["expected-move"], NaN);
    const underlyingMoveVsExpectedRaw = asNumber(
      raw.underlying_move_vs_expected ?? raw["underlying-move-vs-expected"],
      NaN
    );
    const underlyingMoveVsExpected =
      Number.isFinite(underlyingMoveVsExpectedRaw)
        ? underlyingMoveVsExpectedRaw
        : Number.isFinite(underlyingMove) && Number.isFinite(expectedMove) && expectedMove > 0
          ? Math.abs(underlyingMove) / Math.abs(expectedMove)
          : null;
    const isItm = Boolean(raw.is_itm ?? raw["is-itm"] ?? false);
    const profitPct = calcProfitPct(raw);

    const metrics = {
      dte,
      entry_dte: entryDte,
      short_strike_abs_delta_max: shortDeltaForRules,
      touch_probability: touchProb,
      profit_pct_of_max_profit: profitPct,
      days_to_earnings: asNumber(raw.days_to_earnings, null),
      has_earnings_before_expiry: Boolean(
        raw.has_earnings_before_expiry ?? raw["has-earnings-before-expiry"] ?? false
      ),
      is_earnings_intentional: Boolean(raw.is_earnings_intentional ?? raw.earnings_intentional ?? false),
      ticker_bpr_usd: bpr,
      position_bpr_pct_netliq: netLiq > 0 ? bpr / netLiq : null,
      defined_risk_max_loss_hit: Boolean(raw.defined_risk_max_loss_hit ?? false),
      ex_div_assignment_risk: Boolean(raw.ex_div_assignment_risk ?? false),
      position_gamma: gammaExposureNormalized,
      position_delta: deltaExposureNormalized,
      underlying_move_vs_expected: underlyingMoveVsExpected,
      position_not_ITM: !isItm,
      opposite_side_delta_abs: Math.abs(asNumber(raw.opposite_side_delta_abs ?? raw["opposite-side-delta-abs"], 0)),
      is_profitable: profitPct !== null ? profitPct > 0 : false,
      has_breach: asNumber(shortDeltaAbs, 0) > 0.35 || asNumber(touchProb, 0) >= 0.65 || dte <= 21,
      entry_ivr: asNumber(raw.entry_ivr ?? raw["entry-ivr"], null),
      iv_reversion_pending: Boolean(raw.iv_reversion_pending ?? raw["iv-reversion-pending"] ?? false),
      profit_at_risk_score: asNumber(raw.profit_at_risk_score ?? raw["profit-at-risk-score"], 0),
    };

    const items = [];
    if (isOptionInstrument) {
      for (const rule of rulesByScope("position")) {
        items.push(
          ...evaluateRule(
            rule,
            metrics,
            {
              symbol,
              position_id: pid,
              expiry: raw["expiration-date"] || raw["expires-at"] || raw.expiration_date || null,
              strategy,
              leg_signature: legSignature,
            },
            runtime
          )
        );
      }
    }
    const filteredItems = isOptionInstrument ? applyPanicSuppression(items, metrics) : [];
    const shortDeltaRuleActive = filteredItems.some((item) => item.rule_id === "R_SHORT_DELTA_ACT_NOW");
    state.hysteresis = state.hysteresis || {};
    state.hysteresis[hysteresisKey] = {
      active: shortDeltaRuleActive || (shortDeltaAbs !== null && shortDeltaAbs >= 0.3),
      value: shortDeltaAbs,
      cycle_key: cycleKey,
    };

    return {
      symbol,
      strategy,
      structure: strategy,
      strategy_group_id: null,
      position_key: pid,
      bpr,
      average_open_price: legAverageOpenPrice,
      mark_price: asNumber(raw["mark-price"] ?? raw.mark_price ?? raw["last-price"], NaN),
      market_price: legMarketPrice,
      instrument_type: String(raw["instrument-type"] || raw.instrument_type || ""),
      multiplier: asNumber(raw.multiplier, 100),
      quantity: quantityRaw,
      quantity_abs: Math.abs(quantityRaw),
      delta: asNumber(deltaExposureNormalized, 0),
      theta: asNumber(thetaExposureNormalized, 0),
      gamma: asNumber(gammaExposureNormalized, 0),
      delta_ratio: asNumber(delta, 0),
      theta_ratio: asNumber(theta, 0),
      gamma_ratio: asNumber(gamma, 0),
      entry_ivr: asNumber(metrics.entry_ivr, NaN),
      dte,
      expiration_cycle: raw["expiration-date"] || raw["expires-at"] || raw.expiration_date || "UNKNOWN",
      contracts: Math.max(1, Math.abs(asNumber(raw.quantity, 0))),
      quantity_direction: quantityDirection.toUpperCase(),
      option_type: contractMeta?.option_type || null,
      strike: Number.isFinite(contractMeta?.strike) ? Number(contractMeta.strike.toFixed(3)) : null,
      short_put_contracts:
        quantityDirection.toUpperCase() === "SHORT" && (contractMeta?.option_type || "").toUpperCase() === "PUT"
          ? Math.max(0, Math.abs(quantityRaw))
          : 0,
      short_call_contracts:
        quantityDirection.toUpperCase() === "SHORT" && (contractMeta?.option_type || "").toUpperCase() === "CALL"
          ? Math.max(0, Math.abs(quantityRaw))
          : 0,
      live_underlying_price: firstFiniteNumber(raw.live_underlying_price, raw["live-underlying-price"]),
      days_to_earnings: asNumber(metrics.days_to_earnings, NaN),
      has_earnings_before_expiry: Boolean(metrics.has_earnings_before_expiry),
      is_earnings_intentional: Boolean(metrics.is_earnings_intentional),
      short_strike_abs_delta_max: shortDeltaAbs === null ? null : Number(shortDeltaAbs.toFixed(4)),
      ivx5d_ch_pct: firstFiniteNumber(
        raw.ivx_5d_change_pct,
        raw["ivx-5d-change-pct"],
        raw["implied-volatility-index-5-day-change"]
      ),
      touch_probability: touchProb,
      short_strike_breached: Boolean(raw.short_strike_breached ?? raw["short-strike-breached"] ?? false),
      is_undefined_risk:
        strategy === "short_strangle" ||
        strategy === "short_put" ||
        strategy === "short_call" ||
        Boolean(raw.is_undefined_risk),
      is_single_name: !["SPY", "QQQ", "IWM", "DIA", "XSP", "SPX", "NDX", "RUT", "VIX"].includes(symbol),
      tech_bucket: TECH_SYMBOLS.has(symbol),
      premium_collected_usd: null,
      current_close_value_usd: legCurrentCloseValueUsd,
      current_pnl_usd: legCurrentPnlUsd,
      realized_pnl_usd: legRealizedPnlUsd,
      covered_share_quantity: 0,
      covered_capital_at_work: null,
      strategy_strike_label: null,
      items: filteredItems,
      close_winner_signal: null,
      capital_efficiency: null,
      view: {
        position_id: pid,
        strategy_group_id: null,
        structure: strategy,
        strategy_type: strategy,
        strategy_strike_label: null,
        dte,
        days_to_earnings: metrics.days_to_earnings,
        has_earnings_before_expiry: metrics.has_earnings_before_expiry,
        contract_symbol: String(raw.symbol || ""),
        option_type: contractMeta?.option_type || null,
        strike: Number.isFinite(contractMeta?.strike) ? Number(contractMeta.strike.toFixed(3)) : null,
        expiration_date: contractMeta?.expiration_date || raw["expiration-date"] || raw["expires-at"] || raw.expiration_date || null,
        quantity: asNumber(raw.quantity, 0),
        quantity_direction: quantityDirection.toUpperCase(),
        greeks_source: String(raw.greeks_source || ""),
        ...(raw.greek_provenance ? {greek_provenance:raw.greek_provenance} : {}),
        short_strike_abs_delta_max: shortDeltaAbs === null ? null : Number(shortDeltaAbs.toFixed(3)),
        touch_probability: touchProb === null ? null : Number(touchProb.toFixed(3)),
        delta_exposure: deltaExposureNormalized === null ? null : Number(deltaExposureNormalized.toFixed(2)),
        theta_exposure: thetaExposureNormalized === null ? null : Number(thetaExposureNormalized.toFixed(2)),
        gamma_exposure: gammaExposureNormalized === null ? null : Number(gammaExposureNormalized.toFixed(4)),
        delta_ratio: delta === null ? null : Number(delta.toFixed(4)),
        theta_ratio: theta === null ? null : Number(theta.toFixed(4)),
        gamma_ratio: gamma === null ? null : Number(gamma.toFixed(6)),
        bpr_usd: Number(bpr.toFixed(2)),
        ivx_5d_change_pct: firstFiniteNumber(
          raw.ivx_5d_change_pct,
          raw["ivx-5d-change-pct"],
          raw["implied-volatility-index-5-day-change"]
        ),
        profit_pct_of_max_profit: metrics.profit_pct_of_max_profit === null ? null : Number(metrics.profit_pct_of_max_profit.toFixed(3)),
        premium_collected_usd: null,
        current_close_value_usd: legCurrentCloseValueUsd,
        current_pnl_usd: legCurrentPnlUsd,
        realized_pnl_usd: Number(legRealizedPnlUsd.toFixed(2)),
        close_winner_signal: null,
        capital_efficiency: null,
        items: filteredItems,
      },
    };
  });

  const allStrategyRows = (() => {
    const grouped = buildStrategyMappedRows(mappedLegs);
    return grouped.length ? grouped : mappedLegs;
  })();
  const mapped = allStrategyRows.filter((row) => !isLongStockStrategyRow(row));
  const stockRows = allStrategyRows.filter((row) => isLongStockStrategyRow(row));
  const stockHoldings = buildStockHoldingsSummary(stockRows, netLiq);

  const totalBpr = mapped.reduce((sum, row) => sum + asNumber(row.bpr, 0), 0);
  // Options portfolio risk is based only on normalized option strategies. The
  // broker account-wide value can include temporary stock-related margin usage.
  const bprUsed = totalBpr;
  const netDelta = mapped.reduce((sum, row) => sum + asNumber(row.delta, 0), 0);
  const netTheta = mapped.reduce((sum, row) => sum + asNumber(row.theta, 0), 0);
  const dynamicLimits = computeDynamicLimits({
    netLiq,
    bprUsed,
    bprUsedPct: netLiq > 0 ? bprUsed / netLiq : 0,
    netTheta,
    mapped,
  });
  const closeWinnerSignals = computeCloseWinnerSignals({
    mapped,
    state,
    now,
    cycleKey,
    riskMode: dynamicLimits.risk_mode,
  });
  const capitalEfficiency = computeCapitalEfficiency({ mapped, totalBpr, netLiq });
  const bprUsedPctNetliq = netLiq > 0 ? bprUsed / netLiq : 0;
  const returnTarget = computeReturnTarget({
    netLiq,
    bprUsed,
    bprUsedPct: bprUsedPctNetliq,
    netTheta,
    mapped,
    dynamicLimits,
    now,
  });
  const strategyEntryRules = computeStrategyEntryPolicy({
    dynamicLimits,
    netLiq,
    bprUsedPct: bprUsedPctNetliq,
    netDelta,
    mapped,
  });
  for (const row of mapped) {
    const signal = closeWinnerSignals.by_position_key.get(closeWinnerGroupKey(row)) || null;
    const efficiencySignal = capitalEfficiency.by_position_key.get(capitalEfficiencyGroupKey(row)) || null;
    row.close_winner_signal = signal;
    row.capital_efficiency = efficiencySignal;
    row.view.close_winner_signal = signal;
    row.view.capital_efficiency = efficiencySignal;
  }

  const tickerMap = new Map();
  for (const row of mapped) {
    if (!tickerMap.has(row.symbol)) tickerMap.set(row.symbol, []);
    tickerMap.get(row.symbol).push(row);
  }

  const tickerConcentrationItems = new Map();
  const portfolioScopeItems = [];

  for (const [symbol, rows] of tickerMap.entries()) {
    const grouped = new Map();
    for (const row of rows) {
      const key = `${symbol}|${row.strategy}|${row.expiration_cycle}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(row);
    }
    for (const [key, gRows] of grouped.entries()) {
      const strategyKey = String(gRows[0]?.strategy || "").toLowerCase();
      const isShortPremiumMultiSide =
        strategyKey === "short_strangle" || strategyKey === "iron_condor";
      let shortPutContracts = 0;
      let shortCallContracts = 0;
      for (const row of gRows) {
        const explicitShortPuts = Math.max(0, asNumber(row?.short_put_contracts, 0));
        const explicitShortCalls = Math.max(0, asNumber(row?.short_call_contracts, 0));
        if (explicitShortPuts > 0 || explicitShortCalls > 0) {
          shortPutContracts += explicitShortPuts;
          shortCallContracts += explicitShortCalls;
          continue;
        }
        const isShort = String(row?.quantity_direction || "").toUpperCase() === "SHORT";
        if (!isShort) continue;
        const contracts = Math.max(0, asNumber(row?.contracts, 0));
        const optionType = String(row?.option_type || "").toUpperCase();
        if (optionType === "PUT") shortPutContracts += contracts;
        if (optionType === "CALL") shortCallContracts += contracts;
      }
      const shortSideMax = Math.max(shortPutContracts, shortCallContracts);
      const metrics = {
        contract_count_same_structure: gRows.reduce((sum, r) => sum + r.contracts, 0),
        is_short_premium_multi_side_structure: isShortPremiumMultiSide,
        short_put_contracts_same_structure: shortPutContracts,
        short_call_contracts_same_structure: shortCallContracts,
        contract_count_short_side_same_structure: shortSideMax,
      };
      for (const rule of rulesByScope("ticker_structure_expiration")) {
        const items = evaluateRule(rule, metrics, { symbol, position_id: key, strategy: gRows[0]?.strategy }, runtime);
        if (!items.length) continue;
        const ruleId = String(rule?.id || "").toUpperCase();
        const isContractCountRule = ruleId === "CR_CONTRACT_COUNT_PREPARE" || ruleId === "CR_CONTRACT_COUNT_ACT_NOW";
        let filteredItems = items;
        if (isContractCountRule) {
          if (!isShortPremiumMultiSide) {
            filteredItems = [];
          } else {
            const threshold = ruleId === "CR_CONTRACT_COUNT_PREPARE" ? 4 : 6;
            if (!(shortSideMax > threshold)) {
              filteredItems = [];
            } else {
              filteredItems = items.map((item) => ({
                ...item,
                message:
                  ruleId === "CR_CONTRACT_COUNT_PREPARE"
                    ? "Short-side contract count exceeds 4. Consider reducing to manage concentration risk."
                    : "Short-side contract count exceeds 6. Reduce exposure.",
              }));
            }
          }
        }
        if (!filteredItems.length) continue;
        if (!tickerConcentrationItems.has(symbol)) tickerConcentrationItems.set(symbol, []);
        tickerConcentrationItems.get(symbol).push(...filteredItems);
      }
    }

    const expGrouped = new Map();
    for (const row of rows) {
      const key = `${symbol}|${row.expiration_cycle}`;
      if (!expGrouped.has(key)) expGrouped.set(key, []);
      expGrouped.get(key).push(row);
    }
    for (const [key, gRows] of expGrouped.entries()) {
      const structures = new Set(gRows.map((r) => r.strategy));
      const metrics = {
        multiple_structures_same_ticker_expiration: structures.size > 1,
        ticker_expiration_bpr_usd: gRows.reduce((sum, r) => sum + r.bpr, 0),
        contract_count_same_ticker_expiration: gRows.reduce((sum, r) => sum + r.contracts, 0),
        dte_min: Math.min(...gRows.map((r) => asNumber(r.dte, 9999))),
      };
      for (const rule of rulesByScope("ticker_expiration")) {
        const items = evaluateRule(rule, metrics, { symbol, position_id: key }, runtime);
        if (!items.length) continue;
        if (!tickerConcentrationItems.has(symbol)) tickerConcentrationItems.set(symbol, []);
        tickerConcentrationItems.get(symbol).push(...items);
      }
    }
  }

  // Surface concentration rules in the portfolio alert queue as well.
  for (const items of tickerConcentrationItems.values()) {
    if (Array.isArray(items) && items.length) {
      portfolioScopeItems.push(...items);
    }
  }

  const expirationCounts = new Map();
  for (const row of mapped) {
    const cycle = row.expiration_cycle || "UNKNOWN";
    expirationCounts.set(cycle, (expirationCounts.get(cycle) || 0) + 1);
  }
  const maxExpirationCount = expirationCounts.size ? Math.max(...expirationCounts.values()) : 0;
  const expirationClusterPct = mapped.length > 0 ? maxExpirationCount / mapped.length : 0;
  const expirationMetrics = {
    expiration_cluster_pct_positions: expirationClusterPct,
    position_count_total: mapped.length,
  };
  if (!DISABLE_EXPIRATION_CYCLE_ALERTS) {
    for (const rule of rulesByScope("expiration_cycle")) {
      portfolioScopeItems.push(...evaluateRule(rule, expirationMetrics, {}, runtime));
    }
  }

  const tickers = [];
  const tickerRules = rulesByScope("ticker");
  for (const [symbol, rows] of tickerMap.entries()) {
    const tickerBpr = rows.reduce((s, r) => s + r.bpr, 0);
    const tickerPremiumCollected = rows.reduce(
      (sum, row) => sum + asNumber(row?.premium_collected_usd, 0),
      0
    );
    const tickerMetrics = { ticker_bpr_usd: tickerBpr };
    const tickerItems = [];

    for (const rule of tickerRules) tickerItems.push(...evaluateRule(rule, tickerMetrics, { symbol }, runtime));
    tickerItems.push(...(tickerConcentrationItems.get(symbol) || []));

    const positionsView = rows.map((row) => ({
      ...row.view,
      strategy_group_id: row.strategy_group_id || row?.view?.strategy_group_id || row?.view?.position_id || null,
      premium_collected_usd: Number(asNumber(row?.premium_collected_usd, 0).toFixed(2)),
      items: Array.isArray(row?.view?.items) ? row.view.items : [],
    }));

    const status = tickerStatusFromItems([...tickerItems, ...positionsView.flatMap((p) => p.items)]);
    tickers.push({
      symbol,
      status,
      ticker_bpr_usd: Number(tickerBpr.toFixed(2)),
      premium_collected_usd: Number(tickerPremiumCollected.toFixed(2)),
      positions: positionsView,
    });
  }

  const techBpr = mapped.filter((r) => r.tech_bucket).reduce((s, r) => s + r.bpr, 0);
  const maxBucketBprPct = totalBpr > 0 ? Math.max(techBpr / totalBpr, 0) : 0;
  const techBprPct = totalBpr > 0 ? techBpr / totalBpr : 0;

  const deltaPrev = asNumber(state.daily?.[today]?.net_delta, null);
  const deltaChangeDay = deltaPrev === null ? 0 : netDelta - deltaPrev;

  const portfolioMetrics = {
    net_liq_usd: netLiq,
    bpr_used_usd: bprUsed,
    bpr_used_pct_netliq: netLiq > 0 ? bprUsed / netLiq : 0,
    net_beta_weighted_delta: netDelta,
    net_theta_usd_per_day: netTheta,
    tech_bpr_pct_total_bpr: techBprPct,
    max_bucket_bpr_pct_total_bpr: maxBucketBprPct,
    drawdown_pct_from_peak: drawdownPct,
    delta_change_1d: deltaChangeDay,
    has_any_act_now_ticker: tickers.some((t) => t.status === "RED"),
  };

  const portfolioRiskItems = [];
  for (const rule of rulesByScope("portfolio")) {
    portfolioRiskItems.push(...evaluateRule(rule, portfolioMetrics, {}, runtime));
  }
  portfolioRiskItems.push(...portfolioScopeItems);

  const allPositionItems = tickers.flatMap((t) => t.positions.flatMap((p) => p.items));
  const rawRiskItems = [...portfolioRiskItems, ...allPositionItems.filter((i) => i.group === "RISK")];
  const riskItemsAll = suppressOverlappingSignals(rawRiskItems).sort(compareRuleItems);
  const maintenanceItemsAll = allPositionItems.filter((i) => i.group === "MAINTENANCE").sort(compareRuleItems);
  const infoItemsAll = allPositionItems.filter((i) => i.group === "INFO").sort(compareRuleItems);

  const countActNowPositions = mapped.filter((row) => row.items.some((i) => i.group === "RISK" && i.tier === "ACT_NOW")).length;
  const countPreparePositions = mapped.filter((row) => row.items.some((i) => i.tier === "PREPARE")).length;
  const countMaintenanceTasks = maintenanceItemsAll.length;
  const openPositionsRisk = computeOpenPositionsRisk({
    mapped,
    totalBpr,
    dynamicLimits,
    netDelta,
    bprUsedPctNetliq: portfolioMetrics.bpr_used_pct_netliq,
    state,
    today,
  });
  const openPositionsWarningCount = openPositionsRisk.warning_count;
  const openPositionsState = openPositionsRisk.state;

  const scoringMetrics = {
    ...portfolioMetrics,
    count_act_now_positions: countActNowPositions,
    count_prepare_positions: countPreparePositions,
    count_maintenance_tasks: countMaintenanceTasks,
    open_positions_warning_count: openPositionsWarningCount,
    open_positions_state: openPositionsState,
    open_positions_prs: openPositionsRisk.score,
    open_positions_risk_score: openPositionsRisk.score,
    open_positions_prs_delta: openPositionsRisk.acceleration_delta,
    open_positions_prs_accel_ema_delta: openPositionsRisk.acceleration_smoothed,
    open_positions_action_queue_count: openPositionsRisk.action_queue_count,
    open_positions_short_strike_breached_count: openPositionsRisk.short_strike_breached_count,
    open_positions_dte_le_5_count: openPositionsRisk.dte_le_5_count,
    open_positions_gamma_high_dte_le_7_count: openPositionsRisk.gamma_high_dte_le_7_count,
    open_positions_delta_outside_envelope: openPositionsRisk.delta_outside_envelope,
    open_positions_hard_breach: openPositionsRisk.hard_breach,
    open_positions_sustained_breach: openPositionsRisk.sustained_breach,
    open_positions_top_drivers: openPositionsRisk.actionable_drivers,
    open_positions_debug: openPositionsRisk.debug,
    close_winner_actionable_count: closeWinnerSignals.summaries.filter(
      (row) => row.status === "SUGGEST_CLOSE" || row.status === "STRONG_CLOSE"
    ).length,
    close_winner_strong_count: closeWinnerSignals.summaries.filter((row) => row.status === "STRONG_CLOSE").length,
    close_winner_info_count: closeWinnerSignals.summaries.filter((row) => row.status === "INFO").length,
    capital_efficiency_in_scope_count: capitalEfficiency.portfolioSummary.inScopePositions,
    capital_efficiency_theta_robp_pct: capitalEfficiency.portfolioSummary.thetaROBP_pct,
    capital_efficiency_efficient_capital_pct: Number((capitalEfficiency.portfolioSummary.efficientCapitalPct * 100).toFixed(2)),
    capital_efficiency_dead_capital_bpr: capitalEfficiency.portfolioSummary.deadCapitalBpr,
    capital_efficiency_high_risk_low_reward_bpr: capitalEfficiency.portfolioSummary.highRiskLowRewardBpr,
  };

  let healthScore = healthScoreFromOpenPositionsRisk({
    hasPositions: mapped.length > 0,
    portfolioRiskScore: openPositionsRisk.score,
    openPositionsState,
    accelerationDelta: openPositionsRisk.acceleration_smoothed,
  });
  const deductionsApplied = [];
  const categoryBest = new Map();
  for (const deduction of ruleset.severity_scoring.deductions || []) {
    if (!conditionMatch(deduction.when, scoringMetrics)) continue;
    const category = String(deduction.category || deduction.id || "GENERIC").toUpperCase();
    const points = asNumber(deduction.points, 0);
    const cap = asNumber(deduction.cap_points, points);
    const prev = categoryBest.get(category);
    if (!prev || points > prev.points) {
      categoryBest.set(category, {
        id: deduction.id,
        category,
        points: Math.min(points, cap),
      });
    }
  }
  for (const row of categoryBest.values()) {
    deductionsApplied.push(`${row.id}(${row.category}:${row.points})`);
  }
  healthScore = Math.max(0, Math.min(asNumber(ruleset.severity_scoring.max_score, 100), healthScore));

  const stabilizedRiskItems = applySignalStability(
    dedupeByKey(riskItemsAll).sort(compareRuleItems),
    state,
    cycleKey,
    { minCycles: asNumber(options.min_stable_cycles, options.disableCooldown ? 1 : 2) }
  );
  const dedupedRiskForStatus = stabilizedRiskItems.sort(compareRuleItems);
  const hasCriticalSeverity =
    dedupedRiskForStatus.some((i) => i.severity_tier === "CRITICAL") ||
    dedupedRiskForStatus.some((i) => i.category === "Capital" && (i.rule_id === "R_BPR_ACT_NOW" || i.rule_id === "R_TICKER_BPR_ACT_NOW"));
  const hasHighSeverity = dedupedRiskForStatus.some((i) => i.severity_tier === "HIGH");

  if (hasCriticalSeverity && healthScore > 60) healthScore = 60;
  else if (hasHighSeverity && healthScore > 89) healthScore = 89;

  let portfolioStatus = "GREEN";
  if (hasCriticalSeverity) portfolioStatus = "RED";
  else if (hasHighSeverity) portfolioStatus = "YELLOW";

  const defaultGroups = new Set(ruleset.dashboard_policy?.default_view?.show_groups || ["RISK"]);
  const defaultAlertsRaw = dedupedRiskForStatus.filter(
    (i) => defaultGroups.has(i.group) && ["CRITICAL", "HIGH", "MEDIUM"].includes(String(i.severity_tier || "").toUpperCase())
  );
  const defaultAlerts = applyCooldown(
    defaultAlertsRaw.sort(compareRuleItems),
    state,
    now,
    { disableCooldown: Boolean(options.disableCooldown) }
  );

  let syntheticPortfolioActionItem = null;
  const actionTierSource = dedupeByKey([...dedupedRiskForStatus, ...maintenanceItemsAll]).sort(compareRuleItems);
  let actionQueueCount = actionTierSource.filter((item) => {
    const lane = laneFromSeverity(item.severity_tier);
    return lane === "ACT_NOW" || lane === "PREPARE";
  }).length;

  if (openPositionsState === "RED" && actionQueueCount < OPEN_POSITIONS_MIN_ACTIONS_FOR_RED) {
    const contributingText = openPositionsRisk.actionable_drivers.length
      ? ` Top contributors: ${openPositionsRisk.actionable_drivers.slice(0, 3).join("; ")}.`
      : "";
    syntheticPortfolioActionItem = {
      group: "RISK",
      tier: "ACT_NOW",
      severity_tier: "HIGH",
      category: "Direction",
      time_sensitivity: "TODAY",
      ui_lane: "ACT_NOW",
      proximity_score: 1,
      risk_estimate: 0.9,
      impact_score: 0.6,
      rule_id: "R_OPEN_POSITIONS_PORTFOLIO_ACTION",
      message: `Portfolio breach detected. Reduce directional or BP risk to return within limits.${contributingText}`,
      actions: ["rebalance_delta"],
      symbol: null,
      position_id: null,
      expiry: null,
      strategy: null,
      leg_signature: null,
      blocks_portfolio_green: true,
      default_visibility: "shown",
      cooldown_minutes: 0,
      dedupe_key: "r_open_positions_portfolio_action",
    };
    defaultAlertsRaw.push(syntheticPortfolioActionItem);
    defaultAlerts.push(syntheticPortfolioActionItem);
  }

  const topDriversOut = topDrivers(
    [...defaultAlerts, ...maintenanceItemsAll].sort(compareRuleItems),
    ruleset.outputs?.explanations?.include_top_drivers || 3
  );
  const actionQueue = computeActionQueue([...defaultAlertsRaw, ...maintenanceItemsAll].sort(compareRuleItems));
  actionQueueCount = actionQueue.filter((row) => String(row.ui_lane || "").toUpperCase() !== "MAINTAIN").length;
  const prioritySource = dedupeByKey([
    ...dedupedRiskForStatus,
    ...maintenanceItemsAll,
    ...infoItemsAll,
    ...(syntheticPortfolioActionItem ? [syntheticPortfolioActionItem] : []),
  ]).sort(compareRuleItems);
  const priorityQueue = {
    act_now: [],
    prepare: [],
    maintain: [],
  };
  for (const item of prioritySource) {
    const lane = laneFromSeverity(item.severity_tier);
    const row = {
      severity_tier: item.severity_tier,
      category: item.category,
      time_sensitivity: item.time_sensitivity,
      rule_id: item.rule_id,
      rule_trigger: item.message,
      recommended_next_step: item.actions?.[0] ? actionToText(item.actions[0]) : "Monitor",
      symbol: item.symbol,
      position_id: item.position_id,
    };
    if (lane === "ACT_NOW") priorityQueue.act_now.push(row);
    else if (lane === "PREPARE") priorityQueue.prepare.push(row);
    else priorityQueue.maintain.push(row);
  }
  for (const lane of Object.keys(priorityQueue)) {
    priorityQueue[lane] = priorityQueue[lane]
      .sort((a, b) => {
        const sev = (SEVERITY_RANK[b.severity_tier] || 0) - (SEVERITY_RANK[a.severity_tier] || 0);
        if (sev) return sev;
        const ts = (TIME_SENSITIVITY_RANK[b.time_sensitivity] || 0) - (TIME_SENSITIVITY_RANK[a.time_sensitivity] || 0);
        if (ts) return ts;
        const sym = String(a.symbol || "").localeCompare(String(b.symbol || ""));
        if (sym) return sym;
        return String(a.rule_id || "").localeCompare(String(b.rule_id || ""));
      })
      .slice(0, 8);
  }

  const priorityActionDrivers = [
    ...priorityQueue.act_now,
    ...priorityQueue.prepare,
  ]
    .filter((row) => row.symbol || row.rule_id === "R_OPEN_POSITIONS_PORTFOLIO_ACTION")
    .slice(0, 3)
    .map((row) => {
      if (row.rule_id === "R_OPEN_POSITIONS_PORTFOLIO_ACTION") return "Portfolio action: reduce directional/BP risk";
      const symbol = String(row.symbol || "Portfolio");
      return `${symbol} • ${row.rule_trigger}`;
    });
  scoringMetrics.open_positions_action_queue_count = actionQueueCount;
  scoringMetrics.open_positions_top_drivers = priorityActionDrivers;

  const dataQuality = {
    stale_quotes: Boolean(inputDataQuality.stale_quotes),
    missing_greeks: Boolean(inputDataQuality.missing_greeks) || missingGreeksCount.value > 0,
    missing_ivr: Boolean(inputDataQuality.missing_ivr),
    orders_partial: Boolean(inputDataQuality.orders_partial),
    positions_incomplete: Boolean(inputDataQuality.positions_incomplete) || incompletePositionsCount.value > 0,
    skipped_rules: runtime.skipped_rules,
    missing_sections: Array.isArray(inputDataQuality.missing_sections) ? inputDataQuality.missing_sections : [],
  };
  const portfolioConfidence = confidenceFromDataQuality(dataQuality);

  const tickerSignalMap = new Map();
  for (const row of dedupedRiskForStatus) {
    const key = row.symbol || "";
    if (!key) continue;
    if (!tickerSignalMap.has(key)) tickerSignalMap.set(key, []);
    tickerSignalMap.get(key).push(row);
  }
  const tickerRows = tickers.map((ticker) => {
    const signals = (tickerSignalMap.get(ticker.symbol) || []).sort(compareRuleItems);
    const highest = signals[0];
    let status = "GREEN";
    if (highest) {
      if (highest.severity_tier === "CRITICAL") status = "RED";
      else if (highest.severity_tier === "HIGH") status = "YELLOW";
      else if (highest.severity_tier === "MEDIUM") status = "ORANGE";
    }
    const driver = primaryDriver(signals);
    return {
      ...ticker,
      status,
      primary_driver: driver.primary,
      other_signals_count: driver.other_signals_count,
      _sort_severity: highest ? SEVERITY_RANK[highest.severity_tier] || 0 : 0,
      _sort_time: highest ? TIME_SENSITIVITY_RANK[highest.time_sensitivity] || 0 : 0,
      _sort_impact: highest ? asNumber(highest.impact_score, 0) : 0,
    };
  });

  const portfolioDriver = primaryDriver(dedupedRiskForStatus);
  const closeWinnerSummaryRows = closeWinnerSignals.summaries;
  const closeWinnerActionableRows = closeWinnerSummaryRows.filter(
    (row) => row.status === "SUGGEST_CLOSE" || row.status === "STRONG_CLOSE"
  );
  const closeWinnerStrongRows = closeWinnerSummaryRows.filter((row) => row.status === "STRONG_CLOSE");
  const closeWinnerInfoRows = closeWinnerSummaryRows.filter((row) => row.status === "INFO");
  const closeWinnerSnapshot = {};
  for (const row of closeWinnerSummaryRows) {
    closeWinnerSnapshot[row.position_key] = {
      symbol: row.symbol,
      status: row.status,
      score: row.score,
      profit_pct: row.profit_pct,
      theta_roi: row.theta_roi,
      gamma_accel: row.gamma_accel,
      dte: row.dte,
    };
  }

  state.peak_net_liq = peakNetLiq;
  state.daily = state.daily || {};
  state.daily[today] = {
    net_delta: netDelta,
    net_theta: netTheta,
    health_score: healthScore,
    open_positions_prs: openPositionsRisk.score,
    open_positions_risk_ema: openPositionsRisk.risk_ema,
    open_positions_state: openPositionsState,
    open_positions_action_queue_count: actionQueueCount,
    portfolio_confidence: portfolioConfidence,
    close_winner: closeWinnerSnapshot,
    return_target: {
      month_key: returnTarget.monthKey,
      status: returnTarget.status,
      progress_pct: returnTarget.progressPct,
      realized_plus_unrealized_usd: returnTarget.realizedPlusUnrealizedUsd,
      required_profit_usd: returnTarget.requiredProfitUsd,
      bpr_used_pct: returnTarget.bprUsedPct,
    },
  };
  state.open_positions_risk_ema = openPositionsRisk.risk_ema;
  writeEngineState(state);

  const decisionPayload = {
    ruleset_sha: RULESET_SHA,
    health_score: healthScore,
    status: portfolioStatus,
    portfolio_confidence: portfolioConfidence,
    deductions: deductionsApplied,
    alerts: defaultAlerts.map((a) => ({
      rule_id: a.rule_id,
      tier: a.tier,
      severity_tier: a.severity_tier,
      category: a.category,
      symbol: a.symbol || "",
    })),
    action_queue: actionQueue,
    data_quality: dataQuality,
  };
  const decisionHash = `sha256:${crypto.createHash("sha256").update(JSON.stringify(decisionPayload)).digest("hex")}`;

  console.info("[open-positions]", JSON.stringify({
    state: openPositionsState,
    prs: openPositionsRisk.score,
    triggered_rule: openPositionsRisk.debug?.triggered_rule || "UNKNOWN",
    breach_flags: openPositionsRisk.debug?.breach_flags || {},
    top_drivers: scoringMetrics.open_positions_top_drivers || [],
    action_queue_count: actionQueueCount,
    excluded_positions: openPositionsRisk.debug?.excluded_positions || [],
  }));

  return {
    timestamp: now.toISOString(),
    ruleset_sha: RULESET_SHA,
    account: {
      net_liq_usd: Number(netLiq.toFixed(2)),
      bpr_used_usd: Number(bprUsed.toFixed(2)),
      bpr_used_pct_netliq: Number((netLiq > 0 ? bprUsed / netLiq : 0).toFixed(3)),
      options_strategy_bpr_usd: Number(totalBpr.toFixed(2)),
      broker_used_derivative_bp_usd: Number.isFinite(usedDerivativeBpr)
        ? Number(usedDerivativeBpr.toFixed(2))
        : null,
      drawdown_pct_from_peak: Number.isFinite(drawdownPct) ? Number(drawdownPct.toFixed(3)) : null,
    },
    data_quality: dataQuality,
    returnTarget,
    strategyEntryRules,
    portfolio: {
      health_score: healthScore,
      status: portfolioStatus,
      portfolio_confidence: portfolioConfidence,
      net_beta_weighted_delta: Number(netDelta.toFixed(2)),
      net_theta_usd_per_day: Number(netTheta.toFixed(2)),
      tech_bpr_pct_total_bpr: Number(techBprPct.toFixed(3)),
      dynamic_limits: dynamicLimits,
      return_target: returnTarget,
      strategy_entry_rules: strategyEntryRules,
      primary_driver: portfolioDriver.primary,
      other_signals_count: portfolioDriver.other_signals_count,
      top_drivers: topDriversOut,
      action_queue: actionQueue,
      priority_queue: priorityQueue,
      alerts: defaultAlerts.sort(compareRuleItems),
      maintenance_queue: maintenanceItemsAll,
      close_winner: {
        updated_at: now.toISOString(),
        actionable_count: closeWinnerActionableRows.length,
        strong_count: closeWinnerStrongRows.length,
        info_count: closeWinnerInfoRows.length,
        items: closeWinnerSummaryRows,
      },
      watch_items: riskItemsAll.filter((i) => ["LOW", "INFO"].includes(String(i.severity_tier || "").toUpperCase())),
      metrics: {
        ...scoringMetrics,
        dynamic_limits: dynamicLimits,
      },
    },
    capitalEfficiency: {
      portfolioSummary: capitalEfficiency.portfolioSummary,
      positions: capitalEfficiency.positions,
    },
    stockHoldings,
    tickers: tickerRows
      .sort((a, b) => {
        if (b._sort_severity !== a._sort_severity) return b._sort_severity - a._sort_severity;
        if (b._sort_time !== a._sort_time) return b._sort_time - a._sort_time;
        if (b._sort_impact !== a._sort_impact) return b._sort_impact - a._sort_impact;
        return a.symbol.localeCompare(b.symbol);
      })
      .map((t) => ({
        symbol: t.symbol,
        status: t.status,
        ticker_bpr_usd: t.ticker_bpr_usd,
        premium_collected_usd: t.premium_collected_usd,
        positions: t.positions,
        primary_driver: t.primary_driver,
        other_signals_count: t.other_signals_count,
      })),
    decision_hash: decisionHash,
  };
}

export function getRulesetSha() {
  return RULESET_SHA;
}

export function resetEngineStateForTests() {
  engineStateMemory = createEmptyEngineState();
}

export function setCloseWinnerControl({
  positionKey,
  action = "snooze_24h",
  now = new Date(),
  cycleKey = "",
}) {
  const key = String(positionKey || "").trim();
  if (!key) {
    return { ok: false, error: "positionKey is required" };
  }
  const state = readEngineState();
  state.close_winner_controls = state.close_winner_controls && typeof state.close_winner_controls === "object"
    ? state.close_winner_controls
    : {};
  const current = state.close_winner_controls[key] || {};
  const actionKey = String(action || "").toLowerCase();
  if (actionKey === "clear") {
    delete state.close_winner_controls[key];
  } else if (actionKey === "ignore_cycle") {
    state.close_winner_controls[key] = {
      ...current,
      ignore_cycle_key: String(cycleKey || ""),
      updated_at: now.toISOString(),
    };
  } else {
    const snoozedUntil = new Date(now.getTime() + (CLOSE_WINNER_SNOOZE_HOURS * 60 * 60 * 1000)).toISOString();
    state.close_winner_controls[key] = {
      ...current,
      snoozed_until: snoozedUntil,
      updated_at: now.toISOString(),
    };
  }
  writeEngineState(state);
  return {
    ok: true,
    position_key: key,
    control: state.close_winner_controls[key] || null,
  };
}

export function markCloseWinnerNotified({
  positionKey,
  notifiedAt = new Date().toISOString(),
  status = "",
  score = null,
}) {
  const key = String(positionKey || "").trim();
  if (!key) return { ok: false, error: "positionKey is required" };
  const state = readEngineState();
  state.close_winner_memory = state.close_winner_memory && typeof state.close_winner_memory === "object"
    ? state.close_winner_memory
    : {};
  state.close_winner_memory[key] = {
    ...(state.close_winner_memory[key] || {}),
    last_notified_at: notifiedAt,
    last_notified_status: String(status || "").toUpperCase(),
    last_notified_score: Number.isFinite(Number(score)) ? Number(score) : null,
  };
  writeEngineState(state);
  return { ok: true };
}
