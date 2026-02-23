import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rulesetPath = path.resolve(__dirname, "../config/ruleset.json");
const rawRuleset = JSON.parse(fs.readFileSync(rulesetPath, "utf-8"));
const RULESET_SHA = crypto.createHash("sha256").update(JSON.stringify(rawRuleset)).digest("hex");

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

function getEngineStatePath() {
  const custom = process.env.OPM_ENGINE_STATE_PATH;
  if (custom && custom.trim()) return custom.trim();
  return path.resolve(__dirname, "../../data/engine_state.json");
}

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

function openPositionsStateFromWarningCount(warningCount) {
  const count = Math.max(0, Math.floor(asNumber(warningCount, 0)));
  if (count > 5) return "RED";
  if (count >= 3) return "YELLOW";
  return "GREEN";
}

function healthScoreFromOpenPositionsWarnings(warningCount) {
  const count = Math.max(0, Math.floor(asNumber(warningCount, 0)));
  // GREEN band (<=2 warnings): 100, 95, 90
  if (count <= 2) return 100 - count * 5;
  // YELLOW band (3-5 warnings): 85, 75, 65
  if (count <= 5) return 85 - (count - 3) * 10;
  // RED band (>5 warnings): 55 and decays, floor at 10
  return Math.max(10, 55 - (count - 6) * 5);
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

function toDte(expiration) {
  const exp = parseDate(expiration);
  if (!exp) return null;
  const now = new Date();
  const ms = exp.setHours(0, 0, 0, 0) - now.setHours(0, 0, 0, 0);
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
  const direct =
    position["maintenance-requirement"] ||
    position["initial-requirement"] ||
    position["buying-power-effect"] ||
    position.buying_power_effect ||
    position.maintenance_requirement;
  if (direct !== undefined && direct !== null && direct !== "") return Math.abs(asNumber(direct));

  const qty = Math.abs(asNumber(position.quantity, 0));
  const mark = Math.abs(asNumber(position["mark-price"] ?? position.mark_price ?? position["last-price"], 0));
  const multiplier = String(position["instrument-type"] || "").toLowerCase().includes("option") ? 100 : 1;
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
  return `${symbol}-${exp}-${type}-${qty}-dte${dte ?? "NA"}`;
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

  return out;
}

function readEngineState() {
  const engineStatePath = getEngineStatePath();
  try {
    if (!fs.existsSync(engineStatePath)) {
      return { peak_net_liq: 0, daily: {}, alert_memory: {}, signal_memory: {}, hysteresis: {} };
    }
    const raw = JSON.parse(fs.readFileSync(engineStatePath, "utf-8"));
    if (!raw || typeof raw !== "object") {
      return { peak_net_liq: 0, daily: {}, alert_memory: {}, signal_memory: {}, hysteresis: {} };
    }
    return {
      peak_net_liq: asNumber(raw.peak_net_liq, 0),
      daily: raw.daily && typeof raw.daily === "object" ? raw.daily : {},
      alert_memory: raw.alert_memory && typeof raw.alert_memory === "object" ? raw.alert_memory : {},
      signal_memory: raw.signal_memory && typeof raw.signal_memory === "object" ? raw.signal_memory : {},
      hysteresis: raw.hysteresis && typeof raw.hysteresis === "object" ? raw.hysteresis : {},
    };
  } catch {
    return { peak_net_liq: 0, daily: {}, alert_memory: {}, signal_memory: {}, hysteresis: {} };
  }
}

function writeEngineState(state) {
  const engineStatePath = getEngineStatePath();
  try {
    const dir = path.dirname(engineStatePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(engineStatePath, JSON.stringify(state, null, 2));
  } catch {
    // best effort
  }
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
      bpr_max_pct: 0.6,
      bpr_watch_pct: 0.5,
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
    LOW: 0.65,
    NORMAL: 0.6,
    HIGH: 0.5,
  };
  const bprMaxPct = asNumber(bprCapByRegime[regime], 0.6);
  const bprWatchPct = Math.max(0.35, bprMaxPct - 0.1);

  const deltaAbsLimit = Math.max(8, netLiq * 0.0004);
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

  const buyingPowerRaw = firstFiniteNumber(
    balances["equity-buying-power"],
    balances["day-trading-buying-power"],
    balances["buying-power"],
    balances["available-trading-funds"]
  );
  const buyingPower = buyingPowerRaw ?? 0;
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

  const mapped = positions.map((raw) => {
    const symbol = underlyingSymbol(raw);
    const dte = toDte(raw["expiration-date"] || raw["expires-at"] || raw.expiration_date);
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
    const requiresGreeks = instrumentType.includes("option");
    if (requiresGreeks && (delta === null || theta === null || gamma === null)) {
      missingGreeksCount.value += 1;
    }
    if (!symbol || !Number.isFinite(dte) || dte < 0) {
      incompletePositionsCount.value += 1;
    }
    const explicitShortDelta = firstFiniteNumber(raw.short_strike_abs_delta_max, raw["short-strike-abs-delta-max"]);
    const shortDeltaAbs = explicitShortDelta !== null ? Math.abs(explicitShortDelta) : (delta === null ? null : Math.abs(delta));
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
      defined_risk_max_loss_hit: Boolean(raw.defined_risk_max_loss_hit ?? false),
      ex_div_assignment_risk: Boolean(raw.ex_div_assignment_risk ?? false),
      position_gamma: gammaExposure,
      position_delta: deltaExposure,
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
    const filteredItems = applyPanicSuppression(items, metrics);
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
      bpr,
      delta: asNumber(deltaExposure, 0),
      theta: asNumber(thetaExposure, 0),
      gamma: asNumber(gammaExposure, 0),
      delta_ratio: asNumber(delta, 0),
      theta_ratio: asNumber(theta, 0),
      gamma_ratio: asNumber(gamma, 0),
      entry_ivr: asNumber(metrics.entry_ivr, NaN),
      dte,
      expiration_cycle: raw["expiration-date"] || raw["expires-at"] || raw.expiration_date || "UNKNOWN",
      contracts: Math.max(1, Math.abs(asNumber(raw.quantity, 0))),
      is_undefined_risk:
        strategy === "short_strangle" ||
        strategy === "short_put" ||
        strategy === "short_call" ||
        Boolean(raw.is_undefined_risk),
      is_single_name: !["SPY", "QQQ", "IWM", "DIA", "XSP", "SPX", "NDX", "RUT", "VIX"].includes(symbol),
      tech_bucket: TECH_SYMBOLS.has(symbol),
      items: filteredItems,
      view: {
        position_id: pid,
        structure: strategy,
        dte,
        contract_symbol: String(raw.symbol || ""),
        option_type: contractMeta?.option_type || null,
        strike: Number.isFinite(contractMeta?.strike) ? Number(contractMeta.strike.toFixed(3)) : null,
        expiration_date: contractMeta?.expiration_date || raw["expiration-date"] || raw["expires-at"] || raw.expiration_date || null,
        quantity: asNumber(raw.quantity, 0),
        quantity_direction: quantityDirection.toUpperCase(),
        greeks_source: String(raw.greeks_source || ""),
        short_strike_abs_delta_max: shortDeltaAbs === null ? null : Number(shortDeltaAbs.toFixed(3)),
        touch_probability: touchProb === null ? null : Number(touchProb.toFixed(3)),
        delta_exposure: deltaExposure === null ? null : Number(deltaExposure.toFixed(2)),
        theta_exposure: thetaExposure === null ? null : Number(thetaExposure.toFixed(2)),
        gamma_exposure: gammaExposure === null ? null : Number(gammaExposure.toFixed(4)),
        delta_ratio: delta === null ? null : Number(delta.toFixed(4)),
        theta_ratio: theta === null ? null : Number(theta.toFixed(4)),
        gamma_ratio: gamma === null ? null : Number(gamma.toFixed(6)),
        profit_pct_of_max_profit: metrics.profit_pct_of_max_profit === null ? null : Number(metrics.profit_pct_of_max_profit.toFixed(3)),
        items: filteredItems,
      },
    };
  });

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
      const metrics = {
        contract_count_same_structure: gRows.reduce((sum, r) => sum + r.contracts, 0),
      };
      for (const rule of rulesByScope("ticker_structure_expiration")) {
        const items = evaluateRule(rule, metrics, { symbol, position_id: key, strategy: gRows[0]?.strategy }, runtime);
        if (!items.length) continue;
        if (!tickerConcentrationItems.has(symbol)) tickerConcentrationItems.set(symbol, []);
        tickerConcentrationItems.get(symbol).push(...items);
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
    const tickerMetrics = { ticker_bpr_usd: tickerBpr };
    const tickerItems = [];

    for (const rule of tickerRules) tickerItems.push(...evaluateRule(rule, tickerMetrics, { symbol }, runtime));
    tickerItems.push(...(tickerConcentrationItems.get(symbol) || []));

    const positionsView = rows.map((row) => {
      const mergedItems = [...row.view.items, ...tickerItems.map((i) => ({ ...i, position_id: row.view.position_id }))];
      return { ...row.view, items: mergedItems };
    });

    const status = tickerStatusFromItems([...tickerItems, ...positionsView.flatMap((p) => p.items)]);
    tickers.push({
      symbol,
      status,
      ticker_bpr_usd: Number(tickerBpr.toFixed(2)),
      positions: positionsView,
    });
  }

  const totalBpr = tickers.reduce((s, t) => s + t.ticker_bpr_usd, 0);
  const bprUsed =
    firstFiniteNumber(
      usedDerivativeBpr,
      Number.isFinite(buyingPowerRaw) ? Math.max(0, netLiq - buyingPowerRaw) : null,
      totalBpr,
      0
    ) ?? 0;
  const netDelta = mapped.reduce((s, r) => s + asNumber(r.delta, 0), 0);
  const netTheta = mapped.reduce((s, r) => s + asNumber(r.theta, 0), 0);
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
  const dynamicLimits = computeDynamicLimits({
    netLiq,
    bprUsed,
    bprUsedPct: portfolioMetrics.bpr_used_pct_netliq,
    netTheta,
    mapped,
  });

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
  const openPositionsWarningCount = mapped.filter((row) =>
    row.items.some(
      (i) =>
        (String(i.tier || "").toUpperCase() === "ACT_NOW" || String(i.tier || "").toUpperCase() === "PREPARE")
    )
  ).length;
  const openPositionsState = openPositionsStateFromWarningCount(openPositionsWarningCount);

  const scoringMetrics = {
    ...portfolioMetrics,
    count_act_now_positions: countActNowPositions,
    count_prepare_positions: countPreparePositions,
    count_maintenance_tasks: countMaintenanceTasks,
    open_positions_warning_count: openPositionsWarningCount,
    open_positions_state: openPositionsState,
  };

  let healthScore = healthScoreFromOpenPositionsWarnings(openPositionsWarningCount);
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

  const topDriversOut = topDrivers(
    [...defaultAlerts, ...maintenanceItemsAll].sort(compareRuleItems),
    ruleset.outputs?.explanations?.include_top_drivers || 3
  );
  const actionQueue = computeActionQueue([...defaultAlertsRaw, ...maintenanceItemsAll].sort(compareRuleItems));
  const prioritySource = dedupeByKey([...dedupedRiskForStatus, ...maintenanceItemsAll, ...infoItemsAll]).sort(compareRuleItems);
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

  state.peak_net_liq = peakNetLiq;
  state.daily = state.daily || {};
  state.daily[today] = {
    net_delta: netDelta,
    net_theta: netTheta,
    health_score: healthScore,
    portfolio_confidence: portfolioConfidence,
  };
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

  return {
    timestamp: now.toISOString(),
    ruleset_sha: RULESET_SHA,
    account: {
      net_liq_usd: Number(netLiq.toFixed(2)),
      bpr_used_usd: Number(bprUsed.toFixed(2)),
      bpr_used_pct_netliq: Number((netLiq > 0 ? bprUsed / netLiq : 0).toFixed(3)),
      drawdown_pct_from_peak: Number.isFinite(drawdownPct) ? Number(drawdownPct.toFixed(3)) : null,
    },
    data_quality: dataQuality,
    portfolio: {
      health_score: healthScore,
      status: portfolioStatus,
      portfolio_confidence: portfolioConfidence,
      net_beta_weighted_delta: Number(netDelta.toFixed(2)),
      net_theta_usd_per_day: Number(netTheta.toFixed(2)),
      tech_bpr_pct_total_bpr: Number(techBprPct.toFixed(3)),
      dynamic_limits: dynamicLimits,
      primary_driver: portfolioDriver.primary,
      other_signals_count: portfolioDriver.other_signals_count,
      top_drivers: topDriversOut,
      action_queue: actionQueue,
      priority_queue: priorityQueue,
      alerts: defaultAlerts.sort(compareRuleItems),
      maintenance_queue: maintenanceItemsAll,
      watch_items: riskItemsAll.filter((i) => ["LOW", "INFO"].includes(String(i.severity_tier || "").toUpperCase())),
      metrics: {
        ...scoringMetrics,
        dynamic_limits: dynamicLimits,
      },
    },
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
