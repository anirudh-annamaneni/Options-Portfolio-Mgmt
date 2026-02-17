import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const RECOMMENDER_VERSION = "1.0.0";
const CACHE_TTL_MS = Number(process.env.RECOMMENDER_CACHE_TTL_MS || 15 * 60 * 1000);
const HISTORY_LIMIT = Number(process.env.RECOMMENDER_HISTORY_LIMIT || 200);
const PRE_RANK_LIMIT = Number(process.env.RECOMMENDER_PRE_RANK_LIMIT || 20);
const MAX_IDEAS = Number(process.env.RECOMMENDER_MAX_IDEAS || 5);
const IVR_METHOD = (process.env.RECOMMENDER_IVR_METHOD || "rank").toLowerCase() === "percentile" ? "percentile" : "rank";

const LIQUIDITY_MIN_BY_TIER = {
  A: 60,
  B: 65,
  C: 75,
};

const STRATEGY_COMPLEXITY = {
  short_strangle: 0.55,
  iron_condor: 0.65,
  credit_spread: 0.85,
  debit_spread: 0.9,
  calendar: 0.75,
  diagonal: 0.7,
  hedge_put_debit_spread: 0.92,
};

const UNIVERSE = [
  { symbol: "SPY", group: "ETF", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread", "hedge_put_debit_spread"] },
  { symbol: "QQQ", group: "ETF", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread", "hedge_put_debit_spread"] },
  { symbol: "IWM", group: "ETF", liquidityTier: "B", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "AAPL", group: "Mega-cap tech", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread", "debit_spread"] },
  { symbol: "MSFT", group: "Mega-cap tech", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "NVDA", group: "Mega-cap tech", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread", "debit_spread"] },
  { symbol: "AMZN", group: "Mega-cap tech", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "META", group: "Mega-cap tech", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "GOOGL", group: "Mega-cap tech", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "GOOG", group: "Mega-cap tech", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "TSLA", group: "Mega-cap tech", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread", "debit_spread"] },
  { symbol: "AMD", group: "Semis", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "MU", group: "Semis", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "INTC", group: "Semis", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "TSM", group: "Semis", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "ORCL", group: "Enterprise tech", liquidityTier: "B", preferredStrategies: ["credit_spread", "iron_condor"] },
  { symbol: "NFLX", group: "Growth", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "COIN", group: "Crypto proxy", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "MSTR", group: "Crypto proxy", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "MARA", group: "Crypto proxy", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "RIOT", group: "Crypto proxy", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "IREN", group: "Crypto proxy", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "IBIT", group: "Crypto proxy", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread", "debit_spread"] },
  { symbol: "ETHA", group: "Crypto proxy", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "BMNR", group: "Crypto proxy", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "CIFR", group: "Crypto proxy", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "GME", group: "Meme", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "CVNA", group: "Meme", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "CRCL", group: "Meme", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "CRWV", group: "Meme", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "NBIS", group: "Meme", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "GLD", group: "Commodities", liquidityTier: "B", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "IAU", group: "Commodities", liquidityTier: "B", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "SLV", group: "Commodities", liquidityTier: "B", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "SMH", group: "ETF", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "XLE", group: "Energy", liquidityTier: "B", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "XLF", group: "Financials", liquidityTier: "B", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "NOW", group: "Enterprise tech", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread", "debit_spread"] },
  { symbol: "SNOW", group: "Enterprise tech", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "DOCN", group: "Enterprise tech", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "RBRK", group: "Enterprise tech", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "CRWD", group: "Enterprise tech", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "NET", group: "Enterprise tech", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "MDB", group: "Enterprise tech", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "ANET", group: "Enterprise tech", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "PLTR", group: "Growth", liquidityTier: "A", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "UBER", group: "Growth", liquidityTier: "A", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "ARM", group: "Semis", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "SNDK", group: "Semis", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "WDC", group: "Semis", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "STX", group: "Semis", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "SMCI", group: "Semis", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "CRDO", group: "Semis", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "AVGO", group: "Semis", liquidityTier: "A", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "QCOM", group: "Semis", liquidityTier: "A", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "LITE", group: "Semis", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "GEV", group: "Energy", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "BE", group: "Energy", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "OKLO", group: "Energy", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
];

function safeNum(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string" && value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, min = 0, max = 1) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function nowIso() {
  return new Date().toISOString();
}

function startOfDayKey(date = new Date()) {
  return new Date(date).toISOString().slice(0, 10);
}

function stableHash(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function sortByDeterministicRank(rows = [], orderMap = new Map()) {
  return [...rows].sort((a, b) => {
    if (b.score_pre_rank !== a.score_pre_rank) return b.score_pre_rank - a.score_pre_rank;
    const aOrder = orderMap.get(a.symbol) ?? Number.MAX_SAFE_INTEGER;
    const bOrder = orderMap.get(b.symbol) ?? Number.MAX_SAFE_INTEGER;
    if (aOrder !== bOrder) return aOrder - bOrder;
    if (a.strategy !== b.strategy) return String(a.strategy).localeCompare(String(b.strategy));
    return String(a.symbol).localeCompare(String(b.symbol));
  });
}

function getUniverseOrderMap() {
  return new Map(UNIVERSE.map((row, index) => [row.symbol, index]));
}

function universeByFilter(filter = "all", customSymbols = []) {
  const normalized = String(filter || "all").toLowerCase();
  if (normalized === "custom") {
    const set = new Set((customSymbols || []).map((s) => String(s || "").toUpperCase()).filter(Boolean));
    return UNIVERSE.filter((row) => set.has(row.symbol));
  }
  if (normalized === "etf") return UNIVERSE.filter((row) => row.group === "ETF");
  if (normalized === "mega_cap_tech" || normalized === "megacap") {
    return UNIVERSE.filter((row) => row.group === "Mega-cap tech");
  }
  if (normalized === "crypto_proxy") return UNIVERSE.filter((row) => row.group === "Crypto proxy");
  return UNIVERSE;
}

function toVolatilityRegime(vixNow, vix5dPct) {
  if (!Number.isFinite(vixNow)) return "UNKNOWN";
  if (vixNow >= 30 || (Number.isFinite(vix5dPct) && vix5dPct >= 0.2)) return "HIGH";
  if (vixNow <= 15 && (!Number.isFinite(vix5dPct) || vix5dPct <= 0.05)) return "LOW";
  return "NORMAL";
}

function liquidityScoreFromMetric(metric, tier) {
  const rank = safeNum(metric?.["liquidity-rank"], null);
  const rating = safeNum(metric?.["liquidity-rating"], null);
  const rawLiquidity = safeNum(metric?.liquidity, null);
  let score = 0;
  if (Number.isFinite(rank)) score += clamp(rank / 100, 0, 1) * 60;
  if (Number.isFinite(rating)) score += clamp(rating / 5, 0, 1) * 25;
  if (Number.isFinite(rawLiquidity)) score += clamp(rawLiquidity / 10, 0, 1) * 15;
  if (tier === "C") score -= 5;
  return Math.round(clamp(score, 0, 100));
}

function ivrValue(metric) {
  const rank = safeNum(metric?.["implied-volatility-rank"], null);
  const pct = safeNum(metric?.["implied-volatility-percentile"], null);
  return IVR_METHOD === "percentile" ? pct : rank;
}

function buildSignals(metricsRows, universeRows) {
  const map = new Map((metricsRows || []).map((row) => [String(row.symbol || "").toUpperCase(), row]));
  return universeRows.map((uRow) => {
    const metric = map.get(uRow.symbol) || null;
    const ivNow = safeNum(metric?.["implied-volatility-index"], null);
    const iv5dChange = safeNum(metric?.["implied-volatility-index-5-day-change"], null);
    const iv5dAgo = Number.isFinite(ivNow) && Number.isFinite(iv5dChange) ? ivNow - iv5dChange : null;
    const ivChangePct = Number.isFinite(ivNow) && Number.isFinite(iv5dAgo) && iv5dAgo > 0 ? (ivNow / iv5dAgo) - 1 : null;
    const ivr = ivrValue(metric);
    const liquidityScore = liquidityScoreFromMetric(metric, uRow.liquidityTier);
    const minLiquidity = LIQUIDITY_MIN_BY_TIER[uRow.liquidityTier] || 60;

    return {
      symbol: uRow.symbol,
      group: uRow.group,
      liquidityTier: uRow.liquidityTier,
      preferredStrategies: uRow.preferredStrategies || [],
      iv_now: ivNow,
      iv_5d_ago: iv5dAgo,
      implied_volatility_index_5_day_change: iv5dChange,
      iv_change_pct: ivChangePct,
      ivr,
      ivr_method: IVR_METHOD,
      liquidity_score: liquidityScore,
      liquidity_gate_min: minLiquidity,
      liquidity_pass: liquidityScore >= minLiquidity,
      metric: metric || null,
      timestamp: nowIso(),
    };
  });
}

function inferStrategyList(signal, intent, riskMode, volRegime) {
  const normalizedIntent = String(intent || "income").toLowerCase();
  if (normalizedIntent === "hedge") return ["hedge_put_debit_spread"];
  if (normalizedIntent === "directional") return ["debit_spread", "diagonal"];
  if (normalizedIntent === "neutral") return ["iron_condor", "credit_spread"];

  const ivr = safeNum(signal.ivr, null);
  const ivChange = safeNum(signal.implied_volatility_index_5_day_change, 0);

  if (volRegime === "HIGH" || (Number.isFinite(ivr) && ivr >= 45) || ivChange >= 2.5) {
    return riskMode === "conservative" ? ["iron_condor", "credit_spread"] : ["short_strangle", "iron_condor", "credit_spread"];
  }
  if (Number.isFinite(ivr) && ivr < 25) return ["debit_spread", "diagonal"];
  return ["credit_spread", "iron_condor", "calendar"];
}

function candidateTemplate(strategy, riskMode = "normal") {
  const mode = String(riskMode || "normal").toLowerCase();
  const base = {
    short_strangle: { dte: 38, delta_target: mode === "conservative" ? 0.16 : mode === "aggressive" ? 0.24 : 0.2, bp_pct: mode === "aggressive" ? 0.04 : 0.03, max_loss_mult: 2.5, theta_pct: 0.0007, vega_pct: 0.0003, pop: 0.62, simplicity: STRATEGY_COMPLEXITY.short_strangle },
    iron_condor: { dte: 40, delta_target: mode === "conservative" ? 0.16 : 0.2, bp_pct: 0.02, max_loss_mult: 1.7, theta_pct: 0.00045, vega_pct: 0.0002, pop: 0.66, simplicity: STRATEGY_COMPLEXITY.iron_condor },
    credit_spread: { dte: 35, delta_target: mode === "aggressive" ? 0.28 : 0.22, bp_pct: 0.015, max_loss_mult: 1.5, theta_pct: 0.00035, vega_pct: 0.00015, pop: 0.63, simplicity: STRATEGY_COMPLEXITY.credit_spread },
    debit_spread: { dte: 25, delta_target: 0.3, bp_pct: 0.01, max_loss_mult: 1.0, theta_pct: -0.00018, vega_pct: 0.00022, pop: 0.54, simplicity: STRATEGY_COMPLEXITY.debit_spread },
    calendar: { dte: 32, delta_target: 0.12, bp_pct: 0.012, max_loss_mult: 1.2, theta_pct: 0.00012, vega_pct: 0.00025, pop: 0.57, simplicity: STRATEGY_COMPLEXITY.calendar },
    diagonal: { dte: 42, delta_target: 0.2, bp_pct: 0.014, max_loss_mult: 1.3, theta_pct: 0.0001, vega_pct: 0.00022, pop: 0.56, simplicity: STRATEGY_COMPLEXITY.diagonal },
    hedge_put_debit_spread: { dte: 28, delta_target: -0.35, bp_pct: 0.008, max_loss_mult: 1.0, theta_pct: -0.0001, vega_pct: 0.0003, pop: 0.5, simplicity: STRATEGY_COMPLEXITY.hedge_put_debit_spread },
  };
  return base[strategy] || base.credit_spread;
}

function strategyIntent(strategy) {
  if (strategy === "hedge_put_debit_spread") return "hedge";
  if (strategy === "debit_spread" || strategy === "diagonal") return "directional";
  return "income";
}

function buildCandidate({ signal, strategy, portfolio, volRegime, riskMode, existingPosition, dailyShownKey }) {
  const tpl = candidateTemplate(strategy, riskMode);
  const netLiq = safeNum(portfolio?.netLiq, 0);
  const bprUsedPct = safeNum(portfolio?.bprUsedPct, 0);
  const delta = safeNum(portfolio?.netDelta, 0);
  const bprCap = safeNum(portfolio?.bprCapPct, 0.6);
  const bpEstimate = Math.max(0, netLiq * tpl.bp_pct);
  const projectedBprPct = netLiq > 0 ? bprUsedPct + (bpEstimate / netLiq) : 0;
  const hardBprBreach = projectedBprPct > bprCap;
  const hardDteBreach = tpl.dte <= 21;

  const maxLoss = bpEstimate * tpl.max_loss_mult;
  const thetaEstimate = netLiq * tpl.theta_pct;
  const deltaExposure = strategy === "hedge_put_debit_spread" ? -Math.abs(delta) * 0.35 : tpl.delta_target * 100;
  const vegaExposure = netLiq * tpl.vega_pct;
  const popProxy = clamp(tpl.pop, 0.45, 0.85);
  const ivr = safeNum(signal.ivr, null);
  const ivChange = safeNum(signal.implied_volatility_index_5_day_change, 0);

  const signalStrength = Math.round(clamp(((Math.abs(ivChange) / 5) * 0.35) + ((safeNum(ivr, 25) / 100) * 0.65), 0, 1) * 100);
  const liquidityScore = safeNum(signal.liquidity_score, 0);
  const strategyFit = Math.round(clamp(
    (volRegime === "HIGH" && strategy === "short_strangle" ? 0.35 : 0.7) +
      (strategy === "hedge_put_debit_spread" && volRegime === "HIGH" ? 0.25 : 0) +
      (strategy !== "short_strangle" ? 0.1 : 0),
    0,
    1
  ) * 100);
  const portfolioFit = Math.round(clamp(1 - Math.abs(delta) / 30, 0, 1) * 100);
  const simplicity = Math.round((tpl.simplicity || 0.7) * 100);

  let score = Math.round(
    signalStrength * 0.32 +
    liquidityScore * 0.22 +
    strategyFit * 0.2 +
    portfolioFit * 0.16 +
    simplicity * 0.1
  );
  if (hardBprBreach || hardDteBreach) score -= 45;
  if (existingPosition) score -= 8;
  if (dailyShownKey) score -= 6;

  const warnings = [];
  if (hardBprBreach) warnings.push("Projected BPR exceeds account cap");
  if (hardDteBreach) warnings.push("DTE violates hard minimum");
  if (!signal.liquidity_pass) warnings.push("Liquidity gate failed");
  if (volRegime === "HIGH" && strategy === "short_strangle") warnings.push("High VIX regime penalizes naked short premium");

  const reasonParts = [];
  if (Number.isFinite(ivr)) reasonParts.push(`IVR ${ivr.toFixed(1)}`);
  if (Number.isFinite(ivChange)) reasonParts.push(`5D IV change ${ivChange >= 0 ? "+" : ""}${ivChange.toFixed(2)}`);
  reasonParts.push(`Liquidity ${liquidityScore}`);

  const candidateId = `${signal.symbol}_${strategy}_${tpl.dte}`;
  return {
    candidate_id: candidateId,
    symbol: signal.symbol,
    strategy,
    strategy_intent: strategyIntent(strategy),
    dte: tpl.dte,
    legs_ref: `template:${strategy}:delta_target_${Math.abs(tpl.delta_target).toFixed(2)}`,
    bp_estimate: Number(bpEstimate.toFixed(2)),
    max_loss_estimate: Number(maxLoss.toFixed(2)),
    theta_estimate: Number(thetaEstimate.toFixed(2)),
    delta_exposure: Number(deltaExposure.toFixed(2)),
    vega_exposure: Number(vegaExposure.toFixed(2)),
    pop_proxy: Number(popProxy.toFixed(3)),
    signal_strength: signalStrength,
    liquidity_score: liquidityScore,
    strategy_fit_score: strategyFit,
    portfolio_fit_score: portfolioFit,
    simplicity_score: simplicity,
    score_pre_rank: Math.max(0, Math.min(100, score)),
    ivr: Number.isFinite(ivr) ? Number(ivr.toFixed(2)) : null,
    implied_volatility_index_5_day_change: Number.isFinite(ivChange) ? Number(ivChange.toFixed(4)) : null,
    iv_change_pct: Number.isFinite(signal.iv_change_pct) ? Number(signal.iv_change_pct.toFixed(4)) : null,
    volatility_regime: volRegime,
    risk_mode: String(riskMode || "normal").toUpperCase(),
    warnings,
    reason_signal: reasonParts.join(" • "),
    hard_blocked: hardBprBreach || hardDteBreach || !signal.liquidity_pass,
    existing_position: Boolean(existingPosition),
  };
}

function candidateReason(row) {
  const bits = [];
  if (Number.isFinite(row.ivr)) bits.push(`IVR ${row.ivr.toFixed(1)}`);
  if (Number.isFinite(row.implied_volatility_index_5_day_change)) {
    bits.push(`IV 5D ${row.implied_volatility_index_5_day_change >= 0 ? "+" : ""}${row.implied_volatility_index_5_day_change.toFixed(2)}`);
  }
  if (row.volatility_regime) bits.push(`Regime ${row.volatility_regime}`);
  return bits.join(" • ");
}

function defaultExplanation(idea) {
  return `IV dislocation + portfolio fit. ${candidateReason(idea)}.`;
}

function normalizeOpenAiJson(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const payload = fenced ? fenced[1] : raw;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

export class RecommendationsService {
  constructor({ storePath } = {}) {
    this.storePath = storePath || path.resolve(process.cwd(), "server/data/recommendations_store.json");
    this.cache = new Map();
    this.universeOrderMap = getUniverseOrderMap();
  }

  readStore() {
    try {
      if (!fs.existsSync(this.storePath)) {
        return { latest: null, history: [], feedback: [], shown_history: {}, snapshots: {} };
      }
      const parsed = JSON.parse(fs.readFileSync(this.storePath, "utf-8"));
      return {
        latest: parsed.latest || null,
        history: Array.isArray(parsed.history) ? parsed.history : [],
        feedback: Array.isArray(parsed.feedback) ? parsed.feedback : [],
        shown_history: parsed.shown_history && typeof parsed.shown_history === "object" ? parsed.shown_history : {},
        snapshots: parsed.snapshots && typeof parsed.snapshots === "object" ? parsed.snapshots : {},
      };
    } catch {
      return { latest: null, history: [], feedback: [], shown_history: {}, snapshots: {} };
    }
  }

  writeStore(store) {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    fs.writeFileSync(this.storePath, JSON.stringify(store, null, 2));
  }

  applyShownHistory(candidates, shownHistory, nowTs) {
    const dayMs = 24 * 60 * 60 * 1000;
    const fresh = [];
    const deferred = [];
    for (const row of candidates) {
      const key = `${row.symbol}|${row.strategy}`;
      const shownAt = shownHistory[key] ? Date.parse(shownHistory[key]) : 0;
      if (shownAt && Number.isFinite(shownAt) && nowTs - shownAt < dayMs) deferred.push(row);
      else fresh.push(row);
    }
    return [...fresh, ...deferred];
  }

  async rankWithLlm({ topCandidates, portfolioContext, marketContext }) {
    const key = String(process.env.OPENAI_API_KEY || "").trim();
    const enabled = String(process.env.RECOMMENDER_USE_LLM || "false").toLowerCase() === "true";
    if (!enabled || !key || !topCandidates.length) return null;

    const model = process.env.RECOMMENDER_OPENAI_MODEL || "gpt-4o-mini";
    const payload = {
      model,
      temperature: 0.1,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are a portfolio options recommender. Choose up to 5 ideas only from provided candidate_id list. Do not invent symbols, strikes, legs, or strategies. Output strict JSON: {\"ideas\":[{\"candidate_id\":\"...\",\"reason_1l\":\"...\",\"why_now\":\"...\",\"warnings\":[\"...\"],\"confidence\":\"HIGH|MED|LOW\"}]}",
        },
        {
          role: "user",
          content: JSON.stringify({
            portfolio: portfolioContext,
            market: marketContext,
            candidates: topCandidates.map((row) => ({
              candidate_id: row.candidate_id,
              symbol: row.symbol,
              strategy: row.strategy,
              dte: row.dte,
              bp_estimate: row.bp_estimate,
              max_loss_estimate: row.max_loss_estimate,
              theta_estimate: row.theta_estimate,
              score_pre_rank: row.score_pre_rank,
              warnings: row.warnings,
              reason_signal: row.reason_signal,
            })),
          }),
        },
      ],
    };

    let response;
    try {
      response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(payload),
      });
    } catch {
      return null;
    }
    if (!response.ok) return null;
    const json = await response.json().catch(() => null);
    const text = json?.choices?.[0]?.message?.content || "";
    const parsed = normalizeOpenAiJson(text);
    if (!parsed || !Array.isArray(parsed.ideas)) return null;
    const byId = new Map(topCandidates.map((row) => [row.candidate_id, row]));
    const out = [];
    for (const item of parsed.ideas) {
      const id = String(item?.candidate_id || "");
      const candidate = byId.get(id);
      if (!candidate) continue;
      out.push({
        ...candidate,
        reason_1l: String(item?.reason_1l || defaultExplanation(candidate)),
        why_now: String(item?.why_now || candidate.reason_signal || ""),
        warnings: Array.isArray(item?.warnings) ? item.warnings.map((w) => String(w)) : candidate.warnings,
        confidence: ["HIGH", "MED", "LOW"].includes(String(item?.confidence || "").toUpperCase())
          ? String(item.confidence).toUpperCase()
          : "MED",
      });
      if (out.length >= MAX_IDEAS) break;
    }
    return out.length ? out : null;
  }

  demoRecommendations(filters = {}) {
    const now = nowIso();
    const rows = [
      {
        candidate_id: "SPY_iron_condor_40",
        symbol: "SPY",
        strategy: "iron_condor",
        strategy_intent: "income",
        dte: 40,
        legs_ref: "template:iron_condor:delta_target_0.20",
        bp_estimate: 850,
        max_loss_estimate: 1450,
        theta_estimate: 22,
        delta_exposure: -3.2,
        vega_exposure: 5.4,
        pop_proxy: 0.66,
        signal_strength: 72,
        liquidity_score: 94,
        strategy_fit_score: 86,
        portfolio_fit_score: 90,
        simplicity_score: 65,
        score_pre_rank: 84,
        ivr: 41.2,
        implied_volatility_index_5_day_change: 2.1,
        iv_change_pct: 0.083,
        volatility_regime: "NORMAL",
        risk_mode: "NORMAL",
        warnings: [],
        reason_signal: "IVR 41.2 • IV 5D +2.10 • Regime NORMAL",
      },
    ];
    return {
      generated_at: now,
      data_source: "DEMO",
      fetch_state: "OK",
      version: RECOMMENDER_VERSION,
      filters: {
        universe: filters.universe || "all",
        strategy_intent: filters.strategy_intent || "income",
        risk_mode: filters.risk_mode || "normal",
      },
      ivr_method: IVR_METHOD,
      market_context: {
        vix_now: 22.1,
        vix_1d_pct: 0.04,
        vix_5d_pct: 0.1,
        volatility_regime: "NORMAL",
      },
      portfolio_context: {
        status: "GREEN",
        bpr_used_pct: 0.35,
        bp_headroom_pct: 0.25,
        net_delta: 12,
      },
      guardrails: {
        limited_mode: false,
        reason: null,
      },
      universe: universeByFilter(filters.universe, filters.custom_symbols || []),
      signals: [],
      rejections: [],
      candidates: rows,
      top_ideas: rows.map((row, idx) => ({
        rank: idx + 1,
        ...row,
        reason_1l: defaultExplanation(row),
        why_now: row.reason_signal,
        confidence: "MED",
      })),
      stale: false,
      errors: [],
    };
  }

  async generateLive({ client, report, filters = {} }) {
    const now = nowIso();
    const universeRows = universeByFilter(filters.universe, filters.custom_symbols || []);
    const universeSymbols = universeRows.map((row) => row.symbol);
    const allMarketSymbols = [...new Set([...universeSymbols, "VIX", "SPY", "QQQ"])];
    const metricsRows = await client.getMarketMetrics(allMarketSymbols);
    const metricsMap = new Map((metricsRows || []).map((row) => [String(row.symbol || "").toUpperCase(), row]));
    const signals = buildSignals(metricsRows, universeRows);

    const vixMetric = metricsMap.get("VIX") || null;
    const vixNow = safeNum(vixMetric?.["implied-volatility-index"], null);
    const vix5dAbs = safeNum(vixMetric?.["implied-volatility-index-5-day-change"], null);
    const vix5dBase = Number.isFinite(vixNow) && Number.isFinite(vix5dAbs) ? vixNow - vix5dAbs : null;
    const vix5dPct = Number.isFinite(vixNow) && Number.isFinite(vix5dBase) && vix5dBase > 0 ? (vixNow / vix5dBase) - 1 : null;
    const volRegime = toVolatilityRegime(vixNow, vix5dPct);

    const portfolioStatus = String(report?.portfolio?.status || "UNKNOWN").toUpperCase();
    const bprUsedPct = safeNum(report?.account?.bpr_used_pct_netliq, 0);
    const bprCapPct = safeNum(report?.portfolio?.dynamic_limits?.bpr_max_pct, 0.6);
    const netDelta = safeNum(report?.portfolio?.net_beta_weighted_delta, 0);
    const netLiq = safeNum(report?.account?.net_liq_usd, 0);
    const existingSymbols = new Set((report?.tickers || []).map((row) => String(row.symbol || "").toUpperCase()));
    const riskMode = String(filters.risk_mode || report?.portfolio?.dynamic_limits?.risk_mode || "normal").toLowerCase();
    const intent = String(filters.strategy_intent || "income").toLowerCase();

    const portfolioContext = {
      status: portfolioStatus,
      bpr_used_pct: Number(bprUsedPct.toFixed(4)),
      bp_headroom_pct: Number(Math.max(0, bprCapPct - bprUsedPct).toFixed(4)),
      net_delta: Number(netDelta.toFixed(2)),
      risk_mode: riskMode.toUpperCase(),
    };
    const marketContext = {
      vix_now: Number.isFinite(vixNow) ? Number(vixNow.toFixed(2)) : null,
      vix_5d_pct: Number.isFinite(vix5dPct) ? Number(vix5dPct.toFixed(4)) : null,
      volatility_regime: volRegime,
      ivr_method: IVR_METHOD,
    };

    const limitedMode =
      portfolioStatus === "RED" ||
      bprUsedPct >= bprCapPct;
    const limitedReason = limitedMode
      ? "Portfolio guardrails active, showing risk-reducing ideas only."
      : null;

    const store = this.readStore();
    store.snapshots = store.snapshots || {};
    const dayKey = startOfDayKey();
    store.snapshots[dayKey] = store.snapshots[dayKey] || {};

    const candidates = [];
    const rejections = [];

    for (const signal of signals) {
      store.snapshots[dayKey][signal.symbol] = {
        timestamp: signal.timestamp,
        iv_now: signal.iv_now,
        iv_5d_ago: signal.iv_5d_ago,
        ivr: signal.ivr,
        iv_change_5d_abs: signal.implied_volatility_index_5_day_change,
        iv_change_5d_pct: signal.iv_change_pct,
        liquidity_score: signal.liquidity_score,
      };

      if (!signal.metric) {
        rejections.push({ symbol: signal.symbol, reason: "Missing market metrics" });
        continue;
      }
      if (!signal.liquidity_pass) {
        rejections.push({ symbol: signal.symbol, reason: `Liquidity score ${signal.liquidity_score} below gate ${signal.liquidity_gate_min}` });
        continue;
      }

      let strategyList = inferStrategyList(signal, intent, riskMode, volRegime);
      if (limitedMode) strategyList = strategyList.filter((s) => s === "hedge_put_debit_spread" || s === "credit_spread");
      if (!strategyList.length) {
        rejections.push({ symbol: signal.symbol, reason: "Guardrails limited strategy set" });
        continue;
      }

      for (const strategy of strategyList) {
        const row = buildCandidate({
          signal,
          strategy,
          portfolio: {
            netLiq,
            bprUsedPct,
            bprCapPct,
            netDelta,
          },
          volRegime,
          riskMode,
          existingPosition: existingSymbols.has(signal.symbol),
          dailyShownKey: store.shown_history?.[`${signal.symbol}|${strategy}`] || null,
        });
        if (row.hard_blocked) {
          rejections.push({
            symbol: signal.symbol,
            strategy,
            reason: row.warnings[0] || "Guardrail blocked",
          });
          continue;
        }
        candidates.push(row);
      }
    }

    const ranked = sortByDeterministicRank(candidates, this.universeOrderMap);
    const preRank = ranked.slice(0, PRE_RANK_LIMIT);
    const nowTs = Date.now();
    const shownAdjusted = this.applyShownHistory(preRank, store.shown_history || {}, nowTs);
    const deterministicTop = shownAdjusted.slice(0, MAX_IDEAS).map((row, idx) => ({
      rank: idx + 1,
      ...row,
      reason_1l: defaultExplanation(row),
      why_now: row.reason_signal,
      confidence: row.score_pre_rank >= 80 ? "HIGH" : row.score_pre_rank >= 65 ? "MED" : "LOW",
      warnings: row.warnings || [],
    }));

    const llmTop = await this.rankWithLlm({
      topCandidates: shownAdjusted.slice(0, PRE_RANK_LIMIT),
      portfolioContext,
      marketContext,
    });
    const topIdeas = (llmTop || deterministicTop).slice(0, MAX_IDEAS).map((row, idx) => ({ rank: idx + 1, ...row }));

    for (const row of topIdeas) {
      const key = `${row.symbol}|${row.strategy}`;
      store.shown_history[key] = now;
    }

    const result = {
      generated_at: now,
      data_source: "LIVE",
      fetch_state: "OK",
      version: RECOMMENDER_VERSION,
      ivr_method: IVR_METHOD,
      filters: {
        universe: filters.universe || "all",
        strategy_intent: intent,
        risk_mode: riskMode,
      },
      market_context: marketContext,
      portfolio_context: portfolioContext,
      guardrails: {
        limited_mode: limitedMode,
        reason: limitedReason,
      },
      universe: universeRows,
      signals,
      rejections,
      candidates: preRank,
      top_ideas: topIdeas,
      stale: false,
      errors: [],
      hash: stableHash({
        filters: { universe: filters.universe || "all", intent, riskMode },
        top: topIdeas.map((row) => ({ symbol: row.symbol, strategy: row.strategy, dte: row.dte })),
      }),
    };

    store.latest = result;
    store.history = [result, ...(store.history || [])].slice(0, HISTORY_LIMIT);
    this.writeStore(store);
    return result;
  }

  async generate({ mode, client = null, report = null, filters = {} }) {
    const normalizedMode = String(mode || "demo").toLowerCase() === "live" ? "live" : "demo";
    const key = stableHash({
      mode: normalizedMode,
      filters: {
        universe: filters.universe || "all",
        strategy_intent: filters.strategy_intent || "income",
        risk_mode: filters.risk_mode || "normal",
        custom_symbols: (filters.custom_symbols || []).map((s) => String(s || "").toUpperCase()).sort(),
      },
      report_hash: normalizedMode === "live" ? stableHash({
        status: report?.portfolio?.status || "UNKNOWN",
        bpr: report?.account?.bpr_used_pct_netliq,
        delta: report?.portfolio?.net_beta_weighted_delta,
        net_liq: report?.account?.net_liq_usd,
      }) : "demo",
    });
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.payload;
    }

    const payload =
      normalizedMode === "live"
        ? await this.generateLive({ client, report, filters })
        : this.demoRecommendations(filters);
    this.cache.set(key, { ts: Date.now(), payload });
    return payload;
  }

  latest() {
    return this.readStore().latest;
  }

  history(days = 30) {
    const limitDays = Math.max(1, Math.min(365, Number(days) || 30));
    const cutoff = Date.now() - limitDays * 24 * 60 * 60 * 1000;
    return (this.readStore().history || []).filter((row) => Date.parse(row.generated_at || 0) >= cutoff);
  }

  feedback(entry = {}) {
    const store = this.readStore();
    const row = {
      timestamp: nowIso(),
      symbol: String(entry.symbol || "").toUpperCase() || null,
      candidate_id: String(entry.candidate_id || entry.idea_id || ""),
      verdict: String(entry.verdict || entry.feedback || "").toLowerCase(),
      notes: String(entry.notes || ""),
      context: entry.context && typeof entry.context === "object" ? entry.context : {},
    };
    store.feedback = [row, ...(store.feedback || [])].slice(0, HISTORY_LIMIT * 4);
    this.writeStore(store);
    return row;
  }

  whyNotRecommended(symbol) {
    const latest = this.latest();
    if (!latest) return null;
    const normalized = String(symbol || "").toUpperCase();
    if (!normalized) return null;
    const inCandidates = (latest.candidates || []).find((row) => row.symbol === normalized);
    if (inCandidates) {
      return {
        symbol: normalized,
        recommended: true,
        reason: "Symbol passed gates and was scored as candidate.",
        candidate: inCandidates,
      };
    }
    const rejection = (latest.rejections || []).find((row) => row.symbol === normalized);
    if (rejection) {
      return {
        symbol: normalized,
        recommended: false,
        reason: rejection.reason,
        rejection,
      };
    }
    const signal = (latest.signals || []).find((row) => row.symbol === normalized);
    return {
      symbol: normalized,
      recommended: false,
      reason: signal ? "No strategy met rank threshold for top candidates." : "Symbol not in active universe filter.",
      signal: signal || null,
    };
  }
}
