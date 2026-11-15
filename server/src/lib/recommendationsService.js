import { RISK_POLICY } from "./riskPolicy.js";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const RECOMMENDER_VERSION = "1.0.0";
const CACHE_TTL_MS = Number(process.env.RECOMMENDER_CACHE_TTL_MS || 15 * 60 * 1000);
const HISTORY_LIMIT = Number(process.env.RECOMMENDER_HISTORY_LIMIT || 200);
const PRE_RANK_LIMIT = Number(process.env.RECOMMENDER_PRE_RANK_LIMIT || 20);
const MAX_IDEAS = Number(process.env.RECOMMENDER_MAX_IDEAS || 5);
const MAX_IDEAS_PER_TICKER = Number(process.env.RECOMMENDER_MAX_IDEAS_PER_TICKER || 2);
const SUPPRESS_HOURS_PER_TICKER = Number(process.env.RECOMMENDER_SUPPRESS_HOURS_PER_TICKER || 48);
const SUPPRESS_EDGE_IMPROVEMENT_MIN = Number(process.env.RECOMMENDER_SUPPRESS_EDGE_IMPROVEMENT_MIN || 10);
const IVR_METHOD = (process.env.RECOMMENDER_IVR_METHOD || "rank").toLowerCase() === "percentile" ? "percentile" : "rank";
const EDGE_MIN_SCORE = Number(process.env.RECOMMENDER_MIN_EDGE_SCORE || 58);
const IVR_DISLOCATION_MIN = Number(process.env.RECOMMENDER_IVR_DISLOCATION_MIN || 6);
const ZIV_DISLOCATION_MIN = Number(process.env.RECOMMENDER_ZIV_DISLOCATION_MIN || 1.25);
const LIQUIDITY_MIN_OI_RANK = Number(process.env.RECOMMENDER_MIN_OI_RANK || 0.4);
const LIQUIDITY_MAX_SPREAD_PCT = Number(process.env.RECOMMENDER_MAX_SPREAD_PCT || 0.015);
const EARNINGS_BLOCK_DAYS = Number(process.env.RECOMMENDER_EARNINGS_BLOCK_DAYS || 3);
const IV_EXPANSION_SCORE_MIN = Number(process.env.RECOMMENDER_IV_EXPANSION_SCORE_MIN || 4.5);
const IVR_MIN_FOR_IDEA = Number(process.env.RECOMMENDER_IVR_MIN || 25);
const S_VOL_MIN = Number(process.env.RECOMMENDER_S_VOL_MIN || 30);
const S_VOL_MIN_ACTIVE = Number(process.env.RECOMMENDER_S_VOL_MIN_ACTIVE || 30);
const S_LIQ_MIN = Number(process.env.RECOMMENDER_S_LIQ_MIN || 55);
const DISPERSION_SOFT_MIN = Number(process.env.RECOMMENDER_DISPERSION_SOFT_MIN || 0.5);
const DISPERSION_STRONG_MIN = Number(process.env.RECOMMENDER_DISPERSION_STRONG_MIN || 0.7);
const DISPERSION_ACTIVE_MIN = Number(process.env.RECOMMENDER_DISPERSION_ACTIVE_MIN || 0.45);
const DISPERSION_EDGE_MIN_SOFT = Number(process.env.RECOMMENDER_DISPERSION_EDGE_MIN_SOFT || 68);
const DISPERSION_EDGE_MIN_BASE = Number(process.env.RECOMMENDER_DISPERSION_EDGE_MIN_BASE || 62);
const SENSITIVITY_DEFAULT = String(process.env.RECOMMENDER_IDEA_SENSITIVITY_MODE || "balanced").toLowerCase();
const VIX_MILD_EXPANSION_PCT = Number(process.env.RECOMMENDER_VIX_MILD_EXPANSION_PCT || 6);
const VIX_SHOCK_EXPANSION_PCT = Number(process.env.RECOMMENDER_VIX_SHOCK_EXPANSION_PCT || 10);
const VIX_PANIC_EXPANSION_PCT = Number(process.env.RECOMMENDER_VIX_PANIC_EXPANSION_PCT || 18);
const CONTRACTION_FALLBACK_MAX_IDEAS = Number(process.env.RECOMMENDER_CONTRACTION_FALLBACK_MAX_IDEAS || 2);
const CONTRACTION_FALLBACK_MIN_EDGE_SCORE = Number(process.env.RECOMMENDER_CONTRACTION_FALLBACK_MIN_EDGE_SCORE || 60);
const CONTRACTION_FALLBACK_MIN_LIQUIDITY_SCORE = Number(process.env.RECOMMENDER_CONTRACTION_FALLBACK_MIN_LIQUIDITY_SCORE || 75);
const CONTRACTION_BROAD_IV_STABLE_MAX = Number(process.env.RECOMMENDER_CONTRACTION_BROAD_IV_STABLE_MAX || 2.5);
const CONTRACTION_VIX_TRIGGER_PCT = Number(process.env.RECOMMENDER_CONTRACTION_VIX_TRIGGER_PCT || Math.max(4, VIX_MILD_EXPANSION_PCT - 2));
const LAYERED_IVR_TRIGGER_MIN = Number(process.env.RECOMMENDER_LAYERED_IVR_TRIGGER_MIN || 35);
const LAYERED_IV_5D_TRIGGER_MIN = Number(process.env.RECOMMENDER_LAYERED_IV_5D_TRIGGER_MIN || 5);
const LAYERED_IV20_PERCENTILE_TRIGGER_MIN = Number(process.env.RECOMMENDER_LAYERED_IV20_PERCENTILE_TRIGGER_MIN || 65);
const LAYERED_VIX_DAY_TRIGGER_PCT = Number(process.env.RECOMMENDER_LAYERED_VIX_DAY_TRIGGER_PCT || 4);
const LAYERED_STOCK_IV_DAY_TRIGGER_PCT = Number(process.env.RECOMMENDER_LAYERED_STOCK_IV_DAY_TRIGGER_PCT || 3);
const BREADTH_POP_MIN_5D_PCT = Number(process.env.BREADTH_POP_MIN_5D_PCT || 8);
const BREADTH_POP_MIN_SHOCK = Number(process.env.BREADTH_POP_MIN_SHOCK || 0.2);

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

export const UNIVERSE = [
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
  { symbol: "CRML", group: "Commodities", liquidityTier: "C", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "FCX", group: "Commodities", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "COPX", group: "ETF", liquidityTier: "B", preferredStrategies: ["iron_condor", "credit_spread"] },
  { symbol: "NVO", group: "Growth", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "HOOD", group: "Financials", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "BABA", group: "Growth", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "BIDU", group: "Growth", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "PDD", group: "Growth", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "PYPL", group: "Growth", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
  { symbol: "SBUX", group: "Growth", liquidityTier: "B", preferredStrategies: ["credit_spread", "debit_spread"] },
];

const BREADTH_GROUP_ORDER = [
  "ETF",
  "Mega-cap tech",
  "Semis",
  "Enterprise tech",
  "Growth",
  "Crypto proxy",
  "Commodities",
  "Energy",
  "Financials",
  "Meme",
];

const LIQUIDITY_RANK_BY_TIER = { A: 0, B: 1, C: 2 };

function breadthGroupRank(group) {
  const index = BREADTH_GROUP_ORDER.indexOf(String(group || ""));
  return index >= 0 ? index : BREADTH_GROUP_ORDER.length + 1;
}

function dedupeUniverseRows(rows = []) {
  const map = new Map();
  for (const row of rows) {
    const symbol = String(row?.symbol || "").toUpperCase();
    if (!symbol) continue;
    if (symbol === "GOOGL" && rows.some((it) => String(it?.symbol || "").toUpperCase() === "GOOG")) continue;
    if (!map.has(symbol)) map.set(symbol, row);
  }
  return [...map.values()];
}

function volatilityRegimeFromBreadth(expansionPct, contractionPct, intensity) {
  if (contractionPct > 0.25 && expansionPct < 0.12) return "CONTRACTION";
  if (expansionPct > 0.30 && intensity > 1.3) return "BROAD_SHOCK";
  if ((expansionPct >= 0.18 && expansionPct <= 0.30) || (intensity >= 0.9 && intensity <= 1.3)) return "BUILDING";
  return "NORMAL";
}

function marketEventState(vixPct, expansionPct, intensity) {
  if (Number.isFinite(vixPct) && vixPct >= 8 && expansionPct >= 0.25 && intensity >= 1.3) return "PANIC_SHOCK";
  if (expansionPct >= 0.18 || intensity >= 1.0) return "BROAD_VOL_EXPANSION";
  if (Number.isFinite(vixPct) && vixPct >= 4 && expansionPct < 0.12) return "VIX_ONLY_SPIKE";
  if ((!Number.isFinite(vixPct) || vixPct < 4) && expansionPct < 0.18) return "NONE";
  return "BUILDING";
}

function volshockBand(absVolshock) {
  const n = safeNum(absVolshock, 0);
  if (n >= 1.5) return 4;
  if (n >= 1.1) return 3;
  if (n >= 0.75) return 2;
  if (n >= 0.35) return 1;
  return 0;
}

function iv5dTier(ivChg5dPct) {
  const pct = Number.isFinite(safeNum(ivChg5dPct, null)) ? safeNum(ivChg5dPct, 0) * 100 : null;
  if (!Number.isFinite(pct)) {
    return {
      tier: "N/A",
      tier_key: "na",
      direction: "na",
      pct: null,
    };
  }
  const absPct = Math.abs(pct);
  let tier = "QUIET";
  let tierKey = "quiet";
  if (absPct >= 12) {
    tier = "EXTREME";
    tierKey = "extreme";
  } else if (absPct >= 8) {
    tier = "HIGH";
    tierKey = "high";
  } else if (absPct >= 5) {
    tier = "ELEVATED";
    tierKey = "elevated";
  } else if (absPct >= 3) {
    tier = "NOTABLE";
    tierKey = "notable";
  }
  const direction = pct >= 3 ? "expansion" : (pct <= -3 ? "contraction" : "quiet");
  return {
    tier,
    tier_key: tierKey,
    direction,
    pct: Number(pct.toFixed(2)),
  };
}

function shockIntensityBucket(absShock) {
  const value = safeNum(absShock, 0);
  if (value >= 0.35) return 4;
  if (value >= 0.25) return 3;
  if (value >= 0.18) return 2;
  if (value >= 0.10) return 1;
  return 0;
}

function computeVolshock({ ivChg1dPct, ivChg5dPct, ivZ20 }) {
  const c1 = clamp(safeNum(ivChg1dPct, 0) / 0.08, -2, 2);
  const c5 = clamp(safeNum(ivChg5dPct, 0) / 0.15, -2, 2);
  const cz = clamp(safeNum(ivZ20, 0) / 2.0, -2, 2);
  return (0.45 * c1) + (0.35 * c5) + (0.20 * cz);
}

// Tastytrade may return some % change fields either as fractional decimals (0.061)
// or as whole-percent points (6.1). Normalize to percent points.
function normalizePctPoints(rawValue) {
  const value = safeNum(rawValue, null);
  if (!Number.isFinite(value)) return null;
  if (Math.abs(value) <= 1) return value * 100;
  return value;
}

function sortBreadthTiles(tiles = [], mode = "group") {
  const normalized = String(mode || "group").toLowerCase();
  const rank = (tier) => LIQUIDITY_RANK_BY_TIER[String(tier || "").toUpperCase()] ?? 3;
  const byGroup = [...tiles].sort((a, b) => {
    if (breadthGroupRank(a.group) !== breadthGroupRank(b.group)) return breadthGroupRank(a.group) - breadthGroupRank(b.group);
    if (rank(a.liquidityTier) !== rank(b.liquidityTier)) return rank(a.liquidityTier) - rank(b.liquidityTier);
    if (volshockBand(Math.abs(safeNum(a.volshock, 0))) !== volshockBand(Math.abs(safeNum(b.volshock, 0)))) {
      return volshockBand(Math.abs(safeNum(b.volshock, 0))) - volshockBand(Math.abs(safeNum(a.volshock, 0)));
    }
    if (Math.abs(safeNum(a.volshock, 0)) !== Math.abs(safeNum(b.volshock, 0))) {
      return Math.abs(safeNum(b.volshock, 0)) - Math.abs(safeNum(a.volshock, 0));
    }
    return String(a.symbol || "").localeCompare(String(b.symbol || ""));
  });
  if (normalized !== "dislocation") return byGroup;
  return [...tiles].sort((a, b) => {
    if (volshockBand(Math.abs(safeNum(a.volshock, 0))) !== volshockBand(Math.abs(safeNum(b.volshock, 0)))) {
      return volshockBand(Math.abs(safeNum(b.volshock, 0))) - volshockBand(Math.abs(safeNum(a.volshock, 0)));
    }
    if (Math.abs(safeNum(a.volshock, 0)) !== Math.abs(safeNum(b.volshock, 0))) {
      return Math.abs(safeNum(b.volshock, 0)) - Math.abs(safeNum(a.volshock, 0));
    }
    if (rank(a.liquidityTier) !== rank(b.liquidityTier)) return rank(a.liquidityTier) - rank(b.liquidityTier);
    if (breadthGroupRank(a.group) !== breadthGroupRank(b.group)) return breadthGroupRank(a.group) - breadthGroupRank(b.group);
    return String(a.symbol || "").localeCompare(String(b.symbol || ""));
  });
}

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

function clamp01(value) {
  return clamp(value, 0, 1);
}

function sCurve(value, min, max) {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0;
  return clamp01((value - min) / (max - min));
}

function lin01(value, min, max) {
  return sCurve(value, min, max);
}

function mean(values = []) {
  const rows = values.filter((v) => Number.isFinite(v));
  if (!rows.length) return null;
  return rows.reduce((acc, v) => acc + v, 0) / rows.length;
}

function stdev(values = []) {
  const rows = values.filter((v) => Number.isFinite(v));
  if (rows.length < 2) return null;
  const avg = mean(rows);
  const variance = rows.reduce((acc, v) => acc + ((v - avg) ** 2), 0) / rows.length;
  return Math.sqrt(variance);
}

function zScore(value, series = []) {
  if (!Number.isFinite(value)) return null;
  const avg = mean(series);
  const sd = stdev(series);
  if (!Number.isFinite(avg) || !Number.isFinite(sd) || sd <= 0) return null;
  return (value - avg) / sd;
}

function percentileRank(value, population = []) {
  if (!Number.isFinite(value)) return null;
  const rows = population.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!rows.length) return null;
  const below = rows.filter((v) => v <= value).length;
  return clamp01(below / rows.length);
}

function nowIso() {
  return new Date().toISOString();
}

function etNowParts(now = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const byType = parts.reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});
  return {
    weekday: String(byType.weekday || "").toUpperCase(),
    hour: Number(byType.hour || 0),
    minute: Number(byType.minute || 0),
  };
}

function isUsRegularSessionOpen(now = new Date()) {
  const { weekday, hour, minute } = etNowParts(now);
  if (!["MON", "TUE", "WED", "THU", "FRI"].includes(weekday)) return false;
  const minutes = hour * 60 + minute;
  return minutes >= 570 && minutes <= 960; // 9:30am - 4:00pm ET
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
  const vixPct = Number.isFinite(vix5dPct) ? vix5dPct * 100 : null;
  if (Number.isFinite(vixPct) && vixPct >= VIX_PANIC_EXPANSION_PCT) return "HIGH";
  if (vixNow >= 30 || (Number.isFinite(vixPct) && vixPct >= VIX_SHOCK_EXPANSION_PCT)) return "HIGH";
  if (vixNow <= 15 && (!Number.isFinite(vixPct) || vixPct <= VIX_MILD_EXPANSION_PCT / 2)) return "LOW";
  return "NORMAL";
}

function edgeTier(score) {
  const n = safeNum(score, 0);
  if (n >= 80) return "PREMIUM";
  if (n >= 70) return "STRONG";
  if (n >= 60) return "MODERATE";
  return "HIDDEN";
}

function liquidityScoreFromMetric(metric, tier, rankPopulation = []) {
  const rank = safeNum(metric?.["liquidity-rank"], null);
  const rating = safeNum(metric?.["liquidity-rating"], null);
  const rawLiquidity = safeNum(metric?.liquidity, null);
  const rankNorm = Number.isFinite(rank)
    ? rank > 10
      ? clamp01(rank / 100)
      : rankPopulation.length >= 5
        ? percentileRank(rank, rankPopulation)
        : lin01(rank, 0.05, 2.5)
    : null;
  const ratingNorm = Number.isFinite(rating) ? clamp01((rating - 1) / 4) : null;
  const liquidityNorm = Number.isFinite(rawLiquidity)
    ? rawLiquidity > 100
      ? lin01(Math.log1p(rawLiquidity), Math.log(10), Math.log(100000))
      : rawLiquidity > 10
        ? clamp01(rawLiquidity / 100)
        : clamp01(rawLiquidity / 10)
    : null;

  const components = [];
  if (Number.isFinite(rankNorm)) components.push({ value: rankNorm, weight: 0.5 });
  if (Number.isFinite(ratingNorm)) components.push({ value: ratingNorm, weight: 0.35 });
  if (Number.isFinite(liquidityNorm)) components.push({ value: liquidityNorm, weight: 0.15 });
  if (!components.length) return tier === "C" ? 45 : 55;

  const weightTotal = components.reduce((acc, row) => acc + row.weight, 0);
  const weighted = components.reduce((acc, row) => acc + (row.value * row.weight), 0) / weightTotal;
  const tierBias = tier === "A" ? 8 : tier === "B" ? 2 : -6;
  return Math.round(clamp((weighted * 100) + tierBias, 0, 100));
}

function ivrValue(metric) {
  const rank = safeNum(metric?.["implied-volatility-rank"], null);
  const pct = safeNum(metric?.["implied-volatility-percentile"], null);
  return IVR_METHOD === "percentile" ? pct : rank;
}

function inferredSpreadPct(metric, liquidityScore = 0, tier = "B") {
  const explicitRaw = safeNum(
    metric?.["atm-spread-pct"] ??
      metric?.["bid-ask-spread-pct"] ??
      metric?.["bid-ask-spread-percent"] ??
      metric?.spread_pct ??
      metric?.spreadPct,
    null
  );
  if (Number.isFinite(explicitRaw) && explicitRaw >= 0) {
    const normalized = explicitRaw > 1 && explicitRaw <= 100 ? (explicitRaw / 100) : explicitRaw;
    return clamp(normalized, 0.001, 0.2);
  }
  const baseByTier = String(tier || "").toUpperCase() === "A"
    ? 0.0095
    : String(tier || "").toUpperCase() === "B"
      ? 0.0115
      : 0.0145;
  const qualityAdj = (1 - clamp01(liquidityScore / 100)) * 0.004;
  return clamp(baseByTier + qualityAdj, 0.004, 0.03);
}

function strategyTypeFromStrategy(strategy) {
  const name = String(strategy || "").toLowerCase();
  if (name === "hedge_put_debit_spread") return "hedge";
  if (name === "debit_spread" || name === "diagonal") return "directional";
  if (name === "iron_condor" || name === "calendar") return "neutral";
  return "income";
}

function buildSignals(metricsRows, universeRows) {
  const map = new Map((metricsRows || []).map((row) => [String(row.symbol || "").toUpperCase(), row]));
  const liquidityRankRows = universeRows
    .map((uRow) => safeNum(map.get(uRow.symbol)?.["liquidity-rank"], null))
    .filter((v) => Number.isFinite(v));
  const oiRawRows = universeRows
    .map((uRow) => safeNum(map.get(uRow.symbol)?.["option-open-interest"], null))
    .filter((v) => Number.isFinite(v));
  const volRawRows = universeRows
    .map((uRow) => safeNum(map.get(uRow.symbol)?.["option-volume"], null))
    .filter((v) => Number.isFinite(v));

  return universeRows.map((uRow) => {
    const metric = map.get(uRow.symbol) || null;
    const ivNow = safeNum(metric?.["implied-volatility-index"], null);
    // Tastytrade authoritative field: "IVx 5dCh" (percent).
    const ivx5dChPct = normalizePctPoints(metric?.["implied-volatility-index-5-day-change"]);
    const ivChangePct = Number.isFinite(ivx5dChPct) ? (ivx5dChPct / 100) : null;
    const iv5dAgo =
      Number.isFinite(ivNow) && Number.isFinite(ivChangePct) && (1 + ivChangePct) > 0
        ? (ivNow / (1 + ivChangePct))
        : null;
    const ivr = ivrValue(metric);
    const ivPercentile = safeNum(metric?.["implied-volatility-percentile"], null);
    const liquidityScore = liquidityScoreFromMetric(metric, uRow.liquidityTier, liquidityRankRows);
    const oiRaw = safeNum(metric?.["option-open-interest"], null);
    const volRaw = safeNum(metric?.["option-volume"], null);
    const oiRank = Number.isFinite(oiRaw) ? percentileRank(oiRaw, oiRawRows) : null;
    const volRank = Number.isFinite(volRaw) ? percentileRank(volRaw, volRawRows) : null;
    const spreadPct = inferredSpreadPct(metric, liquidityScore, uRow.liquidityTier);
    const minLiquidity = LIQUIDITY_MIN_BY_TIER[uRow.liquidityTier] || 60;
    const earningsDays = safeNum(
      metric?.["days-to-earnings"] ??
        metric?.days_to_earnings ??
        metric?.["earnings-days"] ??
        metric?.earningsDays,
      null
    );
    const liqPass = liquidityScore >= minLiquidity;
    const oiPass = oiRank === null ? true : oiRank >= LIQUIDITY_MIN_OI_RANK;
    const spreadPass = spreadPct <= LIQUIDITY_MAX_SPREAD_PCT;
    const liquidityPass = liqPass && oiPass && spreadPass;

    return {
      symbol: uRow.symbol,
      group: uRow.group,
      liquidityTier: uRow.liquidityTier,
      preferredStrategies: uRow.preferredStrategies || [],
      iv_now: ivNow,
      iv_5d_ago: iv5dAgo,
      implied_volatility_index_5_day_change: ivx5dChPct,
      iv_change_pct: ivChangePct,
      iv_change_source: Number.isFinite(ivx5dChPct) ? "tastytrade_direct" : "derived",
      ivr,
      iv_percentile: ivPercentile,
      ivr_method: IVR_METHOD,
      liquidity_score: liquidityScore,
      liquidity_gate_min: minLiquidity,
      oi_rank_atm: oiRank,
      opt_vol_rank: volRank,
      option_volume_raw: volRaw,
      option_open_interest_raw: oiRaw,
      spread_pct_atm: spreadPct,
      earnings_days: earningsDays,
      liquidity_pass: liquidityPass,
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
  return strategyTypeFromStrategy(strategy);
}

function regimeCompat(strategyType, regime) {
  const r = String(regime || "").toUpperCase();
  const key = String(strategyType || "income").toLowerCase();
  const map = {
    income: { LOW: 0.35, NORMAL: 0.85, HIGH: 1.0 },
    neutral: { LOW: 0.5, NORMAL: 1.0, HIGH: 0.7 },
    directional: { LOW: 1.0, NORMAL: 0.65, HIGH: 0.35 },
    hedge: { LOW: 0.45, NORMAL: 0.7, HIGH: 1.0 },
  };
  return map[key]?.[r] ?? 0.5;
}

function penalty(value, watch, red) {
  return sCurve(value, watch, red);
}

function driverRankingFromContrib(contributions) {
  const pairs = [
    ["iv_dislocation", safeNum(contributions?.iv, 0)],
    ["liquidity", safeNum(contributions?.liquidity, 0)],
    ["regime_fit", safeNum(contributions?.regime, 0)],
    ["portfolio_fit", safeNum(contributions?.portfolioFit, 0)],
  ];
  return pairs
    .sort((a, b) => b[1] - a[1])
    .filter(([, v]) => v > 0.01)
    .slice(0, 3)
    .map(([name]) => name);
}

function deterministicReasonOneLiner(candidate, portfolioContext = {}) {
  const metrics = candidate?.metrics || {};
  const drivers = candidate?.driversTop || [];
  const primary = drivers[0] || "iv_dislocation";
  const parts = [];
  parts.push(`${candidate.symbol}: Edge ${safeNum(candidate.edgeScore, 0).toFixed(1)}/100`);

  if (primary === "iv_dislocation") {
    const ivx5d = safeNum(metrics.ivx5dChPct, null);
    const zIv = safeNum(metrics.zIv, null);
    if (Number.isFinite(ivx5d)) parts.push(`IVx 5dCh ${ivx5d >= 0 ? "+" : ""}${ivx5d.toFixed(1)}%`);
    if (Number.isFinite(zIv)) parts.push(`zIV ${zIv.toFixed(2)}`);
  } else if (primary === "liquidity") {
    parts.push(`ATM spread ${((safeNum(metrics.spreadPctAtm, 0)) * 100).toFixed(2)}%`);
    parts.push(`OI rank ${(safeNum(metrics.oiRankAtm, 0) * 100).toFixed(0)}%`);
  } else if (primary === "regime_fit") {
    parts.push(`vol regime ${String(metrics.volRegime || "unknown").toUpperCase()}`);
    if (Number.isFinite(metrics.vix5dChangePct)) {
      parts.push(`VIX 5D ${metrics.vix5dChangePct >= 0 ? "+" : ""}${metrics.vix5dChangePct.toFixed(1)}%`);
    }
  } else if (primary === "portfolio_fit") {
    const bpr = safeNum(portfolioContext?.bprUsedPct, null);
    if (Number.isFinite(bpr)) parts.push(`BPR used ${(bpr * 100).toFixed(1)}%`);
    if (Number.isFinite(portfolioContext?.riskAccelerationForecast2d)) {
      parts.push(`risk accel ${safeNum(portfolioContext.riskAccelerationForecast2d, 1).toFixed(2)}x`);
    }
  }

  if (Number.isFinite(metrics.earningsDays) && metrics.earningsDays >= 0 && metrics.earningsDays <= 7) {
    parts.push(`earnings in ${Math.round(metrics.earningsDays)}D`);
  }
  parts.push(`fits ${candidate.strategyType} mode`);
  const out = parts.join(", ");
  return out.length > 220 ? `${out.slice(0, 217)}...` : out;
}

function buildDriverChips(candidate) {
  const metrics = candidate?.metrics || {};
  const drivers = Array.isArray(candidate?.driversTop) ? candidate.driversTop : [];
  const chips = [];
  const pushUnique = (text) => {
    if (!text || chips.includes(text) || chips.length >= 2) return;
    chips.push(text);
  };

  for (const driver of drivers) {
    if (driver === "iv_dislocation") {
      const d = safeNum(metrics.ivx5dChPct, null);
      if (Number.isFinite(d)) pushUnique(`IVx 5dCh ${d >= 0 ? "+" : ""}${d.toFixed(1)}%`);
    } else if (driver === "liquidity") {
      const spread = safeNum(metrics.spreadPctAtm, null);
      if (Number.isFinite(spread)) pushUnique(`ATM spread ${(spread * 100).toFixed(2)}%`);
    } else if (driver === "regime_fit") {
      const regime = String(metrics.volRegime || "").toUpperCase();
      if (regime) pushUnique(`Regime ${regime}`);
    } else if (driver === "portfolio_fit") {
      const accel = safeNum(metrics.riskAccelerationForecast2d, null);
      if (Number.isFinite(accel)) pushUnique(`Risk accel ${accel.toFixed(2)}x`);
    }
  }

  if (chips.length < 2) {
    const fallbackSpread = safeNum(metrics.spreadPctAtm, null);
    const fallbackIvx5d = safeNum(metrics.ivx5dChPct, null);
    if (Number.isFinite(fallbackIvx5d)) pushUnique(`IVx 5dCh ${fallbackIvx5d >= 0 ? "+" : ""}${fallbackIvx5d.toFixed(1)}%`);
    if (Number.isFinite(fallbackSpread)) pushUnique(`ATM spread ${(fallbackSpread * 100).toFixed(2)}%`);
  }

  return chips;
}

function buildCandidate({
  signal,
  strategy,
  portfolio,
  volRegime,
  riskMode,
  existingPosition,
  sensitivityMode,
  dispersionRatio,
  dispersionGateMin,
  ivr5dAgo,
  ivr1dAgo,
  ivPercentile5dAgo,
  ivSeries,
  vix5dPct,
  ideaThreshold = 0.75,
}) {
  const tpl = candidateTemplate(strategy, riskMode);
  const strategyType = strategyTypeFromStrategy(strategy);
  const netLiq = safeNum(portfolio?.netLiq, 0);
  const bprUsedPct = safeNum(portfolio?.bprUsedPct, 0);
  const bprCap = safeNum(portfolio?.bprCapPct, RISK_POLICY.bprCap);
  const netDelta = safeNum(portfolio?.netDelta, 0);
  const portfolioStatus = String(portfolio?.status || "UNKNOWN").toUpperCase();
  const riskAcceleration = safeNum(portfolio?.riskAcceleration, 1);
  const riskAccelerationForecast2d = safeNum(portfolio?.riskAccelerationForecast2d, 1);
  const deltaEnvelope = safeNum(portfolio?.deltaEnvelope, null);
  const gammaUnavailable = Boolean(portfolio?.gammaUnavailable);
  const normalizedIntent = String(portfolio?.intent || "income").toLowerCase();

  const bpEstimate = Math.max(0, netLiq * tpl.bp_pct);
  const projectedBprPct = netLiq > 0 ? bprUsedPct + (bpEstimate / netLiq) : 0;
  const hardBprBreach = projectedBprPct > RISK_POLICY.bprCap;
  const bprWarn = projectedBprPct > RISK_POLICY.bprWatch;
  const maxLoss = bpEstimate * tpl.max_loss_mult;
  const thetaEstimate = netLiq * tpl.theta_pct;
  const deltaExposure = strategy === "hedge_put_debit_spread" ? -Math.abs(netDelta) * 0.35 : tpl.delta_target * 100;
  const netDeltaChangeEstimate = deltaExposure / 100;
  const netDeltaAfterFillEstimate = netDelta + netDeltaChangeEstimate;
  const deltaEnvelopeUtilization =
    Number.isFinite(deltaEnvelope) && deltaEnvelope > 0
      ? Math.abs(netDeltaAfterFillEstimate) / deltaEnvelope
      : null;
  const hardDirectionalBreach =
    strategyType !== "hedge" &&
    Number.isFinite(deltaEnvelopeUtilization) &&
    deltaEnvelopeUtilization > 0.75;
  const directionalWarn =
    Number.isFinite(deltaEnvelopeUtilization) && deltaEnvelopeUtilization > 0.60;
  const vegaExposure = netLiq * tpl.vega_pct;
  const popProxy = clamp(tpl.pop, 0.45, 0.85);

  const ivr = safeNum(signal.ivr, null);
  const ivPercentileNow = safeNum(signal.iv_percentile, ivr);
  const deltaIvr1d = Number.isFinite(ivr) && Number.isFinite(ivr1dAgo) ? ivr - ivr1dAgo : null;
  const deltaIvr5d = Number.isFinite(ivr) && Number.isFinite(ivr5dAgo) ? ivr - ivr5dAgo : null;
  const ivPercentileShift =
    Number.isFinite(ivPercentileNow) && Number.isFinite(ivPercentile5dAgo)
      ? ivPercentileNow - ivPercentile5dAgo
      : null;
  const ivNow = safeNum(signal.iv_now, null);
  const iv1dAgo = (ivSeries || []).length >= 1 ? safeNum((ivSeries || [])[ivSeries.length - 1], null) : null;
  const ivNow1dPct = Number.isFinite(ivNow) && Number.isFinite(iv1dAgo) && iv1dAgo > 0 ? ((ivNow / iv1dAgo) - 1) : null;
  const ivx1dChPct = Number.isFinite(ivNow1dPct) ? (ivNow1dPct * 100) : null;
  const ivx5dChPct = safeNum(signal.implied_volatility_index_5_day_change, null);
  const iv20dAvg = safeNum(mean((ivSeries || []).slice(-20)), null);
  const iv20dPercentile = percentileRank(ivNow, (ivSeries || []).slice(-20));
  const zIv = zScore(ivNow, (ivSeries || []).slice(-252));
  const ivChg5dPct = Number.isFinite(ivx5dChPct) ? (ivx5dChPct / 100) : safeNum(signal.iv_change_pct, null);
  const volshock = computeVolshock({
    ivChg1dPct: ivNow1dPct,
    ivChg5dPct,
    ivZ20: zIv,
  });
  const volshockAbs = Math.abs(volshock);
  const volshockPass = volshockAbs >= safeNum(ideaThreshold, 0.75);
  const spreadPctAtm = safeNum(signal.spread_pct_atm, null);
  const oiRankAtm = safeNum(signal.oi_rank_atm, null);
  const optVolRank = safeNum(signal.opt_vol_rank, null);
  const optVolRaw = safeNum(signal.option_volume_raw, null);
  const oiRaw = safeNum(signal.option_open_interest_raw, null);
  const earningsDays = safeNum(signal.earnings_days, null);
  const ivVolumeSpikeFactor = clamp((safeNum(optVolRank, 0.5) - 0.5) * 20, 0, 10);
  const ivExpansionScore =
    (0.4 * Math.max(safeNum(ivx1dChPct, 0), 0)) +
    (0.35 * Math.max(safeNum(ivx5dChPct, 0), 0)) +
    (0.15 * Math.max(safeNum(ivPercentileShift, 0), 0)) +
    (0.10 * ivVolumeSpikeFactor);
  const ivExpansionPass =
    Number.isFinite(ivr) &&
    ivr >= IVR_MIN_FOR_IDEA &&
    ivExpansionScore >= IV_EXPANSION_SCORE_MIN;
  const layeredIvTriggerPass = Boolean(
    (Number.isFinite(ivr) && ivr >= LAYERED_IVR_TRIGGER_MIN) ||
    (Number.isFinite(ivx5dChPct) && ivx5dChPct >= LAYERED_IV_5D_TRIGGER_MIN) ||
    (Number.isFinite(iv20dPercentile) && (iv20dPercentile * 100) >= LAYERED_IV20_PERCENTILE_TRIGGER_MIN) ||
    (
      Number.isFinite(vix5dPct) &&
      (vix5dPct * 100) >= LAYERED_VIX_DAY_TRIGGER_PCT &&
      Number.isFinite(ivNow1dPct) &&
      (ivNow1dPct * 100) >= LAYERED_STOCK_IV_DAY_TRIGGER_PCT
    )
  );

  const dispersionPass = safeNum(dispersionRatio, 0) >= safeNum(dispersionGateMin, DISPERSION_SOFT_MIN);

  const s1 = lin01(ivx1dChPct, 1, 12);
  const s5 = lin01(ivx5dChPct, 2, 18);
  const sp = lin01(ivPercentileShift, 2, 25);
  const sv = lin01(Number.isFinite(vix5dPct) ? vix5dPct * 100 : null, 2, 12);
  const sVol = 100 * ((0.30 * s1) + (0.35 * s5) + (0.15 * sp) + (0.20 * sv));

  const lSpr = Number.isFinite(spreadPctAtm) ? clamp01(1 - lin01(spreadPctAtm, 0.001, 0.008)) : 0.5;
  const hasOptVol = Number.isFinite(optVolRaw) && optVolRaw > 0;
  const hasOi = Number.isFinite(oiRaw) && oiRaw > 0;
  const hasDepthData = hasOptVol || hasOi;
  const lVol = hasOptVol ? lin01(Math.log1p(Math.max(0, optVolRaw)), Math.log(200), Math.log(20000)) : null;
  const lOi = hasOi ? lin01(Math.log1p(Math.max(0, oiRaw)), Math.log(500), Math.log(50000)) : null;
  const liquidityScoreProxy = lin01(safeNum(signal.liquidity_score, 0), 40, 90);
  const sLiq = hasDepthData
    ? 100 * ((0.45 * lSpr) + (0.30 * safeNum(lVol, 0)) + (0.25 * safeNum(lOi, 0)))
    : 100 * ((0.65 * liquidityScoreProxy) + (0.35 * lSpr));

  const qBp = 1 - lin01(projectedBprPct, RISK_POLICY.bprWatch, RISK_POLICY.bprCap);
  const qDelta =
    Number.isFinite(deltaEnvelopeUtilization)
      ? 1 - lin01(deltaEnvelopeUtilization, 0.60, 0.75)
      : 1;
  const qGamma = gammaUnavailable
    ? 0.85
    : 1 - lin01(riskAccelerationForecast2d, 1.2, 2.0);
  const qMode =
    normalizedIntent === "all" || normalizedIntent === strategyType
      ? 1
      : normalizedIntent === "income" && strategyType === "neutral"
        ? 0.9
        : 0.8;
  const sFit = 100 * ((0.40 * qBp) + (0.35 * qDelta) + (0.15 * qGamma) + (0.10 * qMode));

  const sDisp = 100 * lin01(dispersionRatio, DISPERSION_SOFT_MIN, 1.0);
  const sVolMinGate = String(sensitivityMode || "balanced") === "active" ? S_VOL_MIN_ACTIVE : S_VOL_MIN;
  const sVolPass = sVol >= sVolMinGate;
  const effectiveSLiqMin = hasDepthData ? S_LIQ_MIN : Math.max(45, S_LIQ_MIN - 10);
  const sLiqPass = sLiq >= effectiveSLiqMin;

  const dislocationPass =
    (layeredIvTriggerPass || volshockPass) &&
    (dispersionPass || sVolPass || ivExpansionPass || (Number.isFinite(zIv) && zIv >= ZIV_DISLOCATION_MIN));
  const oiGatePass = !Number.isFinite(oiRankAtm) || oiRankAtm >= LIQUIDITY_MIN_OI_RANK;
  const spreadGatePass = !Number.isFinite(spreadPctAtm) || spreadPctAtm <= LIQUIDITY_MAX_SPREAD_PCT;
  const liquidityPass = signal.liquidity_pass && sLiqPass && oiGatePass && spreadGatePass;
  const portfolioSafetyPass =
    !hardBprBreach &&
    !hardDirectionalBreach &&
    !(portfolioStatus === "RED" && strategyType !== "hedge") &&
    !(portfolioStatus === "YELLOW" && riskAccelerationForecast2d > riskAcceleration && strategyType === "income");
  const isShortPremium = strategyType === "income" || strategyType === "neutral";
  const eventRiskPass = !(isShortPremium && Number.isFinite(earningsDays) && earningsDays >= 0 && earningsDays <= EARNINGS_BLOCK_DAYS);

  const gateChecks = {
    ivDislocationPass: Boolean(dislocationPass),
    liquidityPass: Boolean(liquidityPass),
    portfolioSafetyPass: Boolean(portfolioSafetyPass),
    eventRiskPass: Boolean(eventRiskPass),
  };
  const gatePassed = Object.values(gateChecks).every(Boolean);
  const ivEdge = clamp01(sVol / 100);
  const liquidityEdge = clamp01(sLiq / 100);
  const regimeEdge = clamp01(sDisp / 100);
  const portfolioFitEdge = clamp01(sFit / 100);
  const weights = { iv: 0.42, liquidity: 0.15, regime: 0.18, portfolioFit: 0.25 };
  const edgeRaw = clamp01(
    (weights.iv * ivEdge) +
    (weights.liquidity * liquidityEdge) +
    (weights.regime * regimeEdge) +
    (weights.portfolioFit * portfolioFitEdge)
  );
  const edgeScore = edgeRaw * 100;

  const contributions = {
    iv: weights.iv * ivEdge,
    liquidity: weights.liquidity * liquidityEdge,
    regime: weights.regime * regimeEdge,
    portfolioFit: weights.portfolioFit * portfolioFitEdge,
  };
  const driversTop = driverRankingFromContrib(contributions);
  const warnings = [];
  if (!ivExpansionPass) warnings.push(`IV expansion score ${ivExpansionScore.toFixed(2)} below ${IV_EXPANSION_SCORE_MIN.toFixed(1)} or IVR below ${IVR_MIN_FOR_IDEA}`);
  if (!layeredIvTriggerPass) warnings.push(`Layered IV trigger not met (IVR ≥ ${LAYERED_IVR_TRIGGER_MIN} or IVx 5dCh ≥ +${LAYERED_IV_5D_TRIGGER_MIN}% or IV percentile ≥ ${LAYERED_IV20_PERCENTILE_TRIGGER_MIN} or VIX + stock IV day trigger).`);
  if (!volshockPass) warnings.push(`Volshock ${volshock.toFixed(2)} below dynamic threshold ${safeNum(ideaThreshold, 0.75).toFixed(2)}.`);
  if (!dispersionPass) warnings.push(`Dispersion ratio ${safeNum(dispersionRatio, 0).toFixed(2)} below ${safeNum(dispersionGateMin, DISPERSION_SOFT_MIN).toFixed(2)}`);
  if (!sVolPass) warnings.push(`Vol dislocation score ${sVol.toFixed(1)} below ${sVolMinGate}`);
  if (!dislocationPass) warnings.push("Signal quality below dislocation gate (IVx 5dCh / zIV / dispersion)");
  if (!liquidityPass) warnings.push(`Liquidity gate failed (score ${safeNum(signal.liquidity_score, 0).toFixed(0)} / ${safeNum(signal.liquidity_gate_min, 0).toFixed(0)}, spread ${Number.isFinite(spreadPctAtm) ? `${(spreadPctAtm * 100).toFixed(2)}%` : "N/A"}, OI rank ${Number.isFinite(oiRankAtm) ? oiRankAtm.toFixed(2) : "N/A"})`);
  if (!portfolioSafetyPass) warnings.push("Portfolio guardrail safety gate failed");
  if (!eventRiskPass) warnings.push(`Earnings event risk (≤ ${EARNINGS_BLOCK_DAYS} days)`);
  if (hardBprBreach) warnings.push("Projected BPR exceeds 60% hard cap");
  if (bprWarn && !hardBprBreach) warnings.push("Projected BPR above 50% warning level");
  if (hardDirectionalBreach) warnings.push("Directional envelope exceeds 75% hard limit");
  if (directionalWarn && !hardDirectionalBreach) warnings.push("Directional envelope above 60% warning level");
  if (existingPosition) warnings.push("Symbol already in portfolio; concentration penalty applied");

  const candidateId = `${signal.symbol}_${strategy}_${tpl.dte}`;
  const scorePreRank = Math.round(clamp(edgeScore, 0, 100));

  const metrics = {
    price: safeNum(signal?.metric?.["close"], safeNum(signal?.metric?.["last"], null)),
    ivr: Number.isFinite(ivr) ? Number(ivr.toFixed(2)) : null,
    ivr1dAgo: Number.isFinite(ivr1dAgo) ? Number(ivr1dAgo.toFixed(2)) : null,
    ivr5dAgo: Number.isFinite(ivr5dAgo) ? Number(ivr5dAgo.toFixed(2)) : null,
    deltaIvr1d: Number.isFinite(deltaIvr1d) ? Number(deltaIvr1d.toFixed(2)) : null,
    deltaIvr5d: Number.isFinite(deltaIvr5d) ? Number(deltaIvr5d.toFixed(2)) : null,
    ivPercentile: Number.isFinite(ivPercentileNow) ? Number(ivPercentileNow.toFixed(2)) : null,
    iv20dPercentile: Number.isFinite(iv20dPercentile) ? Number((iv20dPercentile * 100).toFixed(2)) : null,
    ivPercentileShift: Number.isFinite(ivPercentileShift) ? Number(ivPercentileShift.toFixed(2)) : null,
    ivNow1dPct: Number.isFinite(ivNow1dPct) ? Number((ivNow1dPct * 100).toFixed(2)) : null,
    ivx1dChPct: Number.isFinite(ivx1dChPct) ? Number(ivx1dChPct.toFixed(2)) : null,
    ivx5dChPct: Number.isFinite(ivx5dChPct) ? Number(ivx5dChPct.toFixed(2)) : null,
    volshock: Number(volshock.toFixed(4)),
    volshockAbs: Number(volshockAbs.toFixed(4)),
    ideaThreshold: Number(safeNum(ideaThreshold, 0.75).toFixed(2)),
    ivExpansionScore: Number(ivExpansionScore.toFixed(3)),
    zIv: Number.isFinite(zIv) ? Number(zIv.toFixed(3)) : null,
    iv: Number.isFinite(ivNow) ? Number(ivNow.toFixed(3)) : null,
    iv20dAvg: Number.isFinite(iv20dAvg) ? Number(iv20dAvg.toFixed(3)) : null,
    spreadPctAtm: Number.isFinite(spreadPctAtm) ? Number(spreadPctAtm.toFixed(5)) : null,
    oiRankAtm: Number.isFinite(oiRankAtm) ? Number(oiRankAtm.toFixed(4)) : null,
    optVolRank: Number.isFinite(optVolRank) ? Number(optVolRank.toFixed(4)) : null,
    vix: null,
    vix5dChangePct: Number.isFinite(vix5dPct) ? Number((vix5dPct * 100).toFixed(2)) : null,
    dispersionRatio: Number.isFinite(dispersionRatio) ? Number(dispersionRatio.toFixed(3)) : null,
    earningsDays: Number.isFinite(earningsDays) ? Math.round(earningsDays) : null,
    volRegime: String(volRegime || "unknown").toLowerCase(),
    sVol: Number(sVol.toFixed(2)),
    sDisp: Number(sDisp.toFixed(2)),
    sLiq: Number(sLiq.toFixed(2)),
    sFit: Number(sFit.toFixed(2)),
    bprAfterFillPct: Number(projectedBprPct.toFixed(4)),
    netDeltaChangeEstimate: Number(netDeltaChangeEstimate.toFixed(4)),
    netDeltaAfterFillEstimate: Number(netDeltaAfterFillEstimate.toFixed(4)),
    bprLimitPct: Number(bprCap.toFixed(4)),
    deltaEnvelope: deltaEnvelope,
    deltaEnvelopeUtilization: Number.isFinite(deltaEnvelopeUtilization) ? Number(deltaEnvelopeUtilization.toFixed(4)) : null,
    riskAccelerationForecast2d: Number(riskAccelerationForecast2d.toFixed(4)),
    layeredIvTriggerPass,
  };

  const candidate = {
    candidate_id: candidateId,
    symbol: signal.symbol,
    strategy,
    strategyType,
    strategy_intent: strategyIntent(strategy),
    liquidityTier: signal.liquidityTier,
    liquidity_score: signal.liquidity_score,
    dte: tpl.dte,
    legs_ref: `template:${strategy}:delta_target_${Math.abs(tpl.delta_target).toFixed(2)}`,
    bp_estimate: Number(bpEstimate.toFixed(2)),
    max_loss_estimate: Number(maxLoss.toFixed(2)),
    theta_estimate: Number(thetaEstimate.toFixed(2)),
    delta_exposure: Number(deltaExposure.toFixed(2)),
    vega_exposure: Number(vegaExposure.toFixed(2)),
    pop_proxy: Number(popProxy.toFixed(3)),
    score_pre_rank: scorePreRank,
    edgeRaw: Number(edgeRaw.toFixed(4)),
    edgeScore: Number(edgeScore.toFixed(2)),
    edge_tier: edgeTier(edgeScore),
    ivr: Number.isFinite(ivr) ? Number(ivr.toFixed(2)) : null,
    implied_volatility_index_5_day_change: Number.isFinite(signal.implied_volatility_index_5_day_change)
      ? Number(signal.implied_volatility_index_5_day_change.toFixed(4))
      : null,
    iv_change_pct: Number.isFinite(signal.iv_change_pct) ? Number(signal.iv_change_pct.toFixed(4)) : null,
    volatility_regime: volRegime,
    risk_mode: String(riskMode || "normal").toUpperCase(),
    warnings,
    hard_blocked: hardBprBreach || hardDirectionalBreach,
    existing_position: Boolean(existingPosition),
    metrics,
    gates: {
      passed: gatePassed,
      reasons: warnings,
      checks: gateChecks,
    },
    explain: {
      components: {
        ivEdge: Number(ivEdge.toFixed(4)),
        liquidityEdge: Number(liquidityEdge.toFixed(4)),
        regimeEdge: Number(regimeEdge.toFixed(4)),
        portfolioFitEdge: Number(portfolioFitEdge.toFixed(4)),
      },
      weights,
      contributions: {
        iv: Number(contributions.iv.toFixed(4)),
        liquidity: Number(contributions.liquidity.toFixed(4)),
        regime: Number(contributions.regime.toFixed(4)),
        portfolioFit: Number(contributions.portfolioFit.toFixed(4)),
      },
    },
    driversTop,
    confidence:
      edgeScore >= 80 ? "high" : edgeScore >= 70 ? "medium" : "low",
  };

  candidate.reasonOneLiner = deterministicReasonOneLiner(candidate, {
    status: portfolioStatus.toLowerCase(),
    bprUsedPct,
    riskAccelerationForecast2d,
  });
  candidate.reason_1l = candidate.reasonOneLiner;
  candidate.why_now = candidate.reasonOneLiner;
  candidate.driver_chips = buildDriverChips(candidate);
  return candidate;
}

function candidateReason(row) {
  const bits = [];
  if (Number.isFinite(row?.metrics?.ivr)) bits.push(`IVR ${row.metrics.ivr.toFixed(1)}`);
  if (Number.isFinite(row?.metrics?.ivx5dChPct)) {
    bits.push(`IVx 5dCh ${row.metrics.ivx5dChPct >= 0 ? "+" : ""}${row.metrics.ivx5dChPct.toFixed(1)}%`);
  }
  if (row?.metrics?.volRegime) bits.push(`Regime ${String(row.metrics.volRegime).toUpperCase()}`);
  return bits.join(" • ");
}

function defaultExplanation(idea) {
  return deterministicReasonOneLiner(idea, {});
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
  constructor({ storePath = null, persist = false } = {}) {
    this.storePath = storePath || null;
    this.persist = Boolean(persist && this.storePath);
    this.memoryStore = { latest: null, history: [], feedback: [], shown_history: {}, snapshots: {} };
    this.cache = new Map();
    this.breadthCache = new Map();
    this.marketMetricsCache = new Map();
    this.universeOrderMap = getUniverseOrderMap();
  }

  metricsCacheTtlMs(now = new Date()) {
    return isUsRegularSessionOpen(now) ? 60 * 1000 : 5 * 60 * 1000;
  }

  async getMarketMetricsCached(client, symbols = []) {
    const normalized = [...new Set((symbols || []).map((s) => String(s || "").toUpperCase()).filter(Boolean))];
    if (!normalized.length) return [];
    const nowTs = Date.now();
    const ttlMs = this.metricsCacheTtlMs(new Date(nowTs));
    const freshRows = [];
    const missing = [];

    for (const symbol of normalized) {
      const entry = this.marketMetricsCache.get(symbol);
      if (entry && nowTs - entry.ts <= ttlMs) {
        if (entry.row) freshRows.push(entry.row);
      } else {
        missing.push(symbol);
      }
    }

    if (missing.length) {
      for (let index = 0; index < missing.length; index += 80) {
        const chunk = missing.slice(index, index + 80);
        const rows = await client.getMarketMetrics(chunk);
        const rowMap = new Map((rows || []).map((row) => [String(row?.symbol || "").toUpperCase(), row]));
        for (const symbol of chunk) {
          const row = rowMap.get(symbol) || null;
          this.marketMetricsCache.set(symbol, { ts: nowTs, row });
          if (row) freshRows.push(row);
        }
      }
    }

    return freshRows;
  }

  readStore() {
    if (!this.persist) {
      return JSON.parse(JSON.stringify(this.memoryStore));
    }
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
    if (!this.persist) {
      this.memoryStore = JSON.parse(JSON.stringify(store || { latest: null, history: [], feedback: [], shown_history: {}, snapshots: {} }));
      return;
    }
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    fs.writeFileSync(this.storePath, JSON.stringify(store, null, 2));
  }

  applyShownHistory(candidates, shownHistory, nowTs) {
    const windowMs = SUPPRESS_HOURS_PER_TICKER * 60 * 60 * 1000;
    const eligible = [];
    const suppressed = [];
    for (const row of candidates) {
      const symbolKey = String(row.symbol || "").toUpperCase();
      const legacyKey = `${symbolKey}|${row.strategy}`;
      const entry = shownHistory?.[symbolKey] ?? shownHistory?.[legacyKey] ?? null;

      let shownAt = 0;
      let prevEdge = null;
      if (entry && typeof entry === "object") {
        shownAt = Date.parse(entry.shown_at || entry.timestamp || "");
        prevEdge = safeNum(entry.edge_score ?? entry.edgeScore, null);
      } else if (typeof entry === "string") {
        shownAt = Date.parse(entry);
      }

      const edgeNow = safeNum(row.edgeScore, 0);
      const improvedEnough =
        Number.isFinite(prevEdge)
          ? edgeNow >= (prevEdge + SUPPRESS_EDGE_IMPROVEMENT_MIN)
          : false;
      const withinWindow =
        shownAt &&
        Number.isFinite(shownAt) &&
        (nowTs - shownAt) < windowMs;

      if (withinWindow && !improvedEnough) {
        suppressed.push({
          ...row,
          suppression_reason: `Suppressed within ${SUPPRESS_HOURS_PER_TICKER}h window; edge did not improve by ${SUPPRESS_EDGE_IMPROVEMENT_MIN}+ points.`,
        });
        continue;
      }
      eligible.push(row);
    }
    return { eligible, suppressed };
  }

  applyTickerCap(rows = []) {
    const counts = new Map();
    const selected = [];
    const overflow = [];
    for (const row of rows) {
      const key = String(row.symbol || "").toUpperCase();
      const count = counts.get(key) || 0;
      if (count >= MAX_IDEAS_PER_TICKER) {
        overflow.push({
          ...row,
          suppression_reason: `Suppressed by per-ticker cap (${MAX_IDEAS_PER_TICKER}).`,
        });
        continue;
      }
      counts.set(key, count + 1);
      selected.push(row);
    }
    return { selected, overflow };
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

  async generateVolatilityBreadth({ mode = "demo", client = null, filters = {}, force = false } = {}) {
    const normalizedMode = String(mode || "demo").toLowerCase() === "live" ? "live" : "demo";
    const tierFilterRaw = String(filters.tier || "A+B").toUpperCase();
    const includeCTier = Boolean(filters.include_c_tier) || tierFilterRaw === "ALL";
    const hideEarnings = filters.hide_earnings !== false && String(filters.hide_earnings || "1") !== "0";
    const groupFilter = String(filters.group || "all");
    const orderMode = String(filters.order_mode || "group").toLowerCase() === "dislocation" ? "dislocation" : "group";
    const cacheKey = stableHash({
      mode: normalizedMode,
      tier: tierFilterRaw,
      include_c_tier: includeCTier,
      hide_earnings: hideEarnings,
      group: groupFilter,
      order_mode: orderMode,
      recommender_version: RECOMMENDER_VERSION,
    });
    const cacheTtlMs = normalizedMode === "live" ? 120 * 1000 : 5 * 60 * 1000;
    const cached = force ? null : this.breadthCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < cacheTtlMs) return cached.payload;

    const deduped = dedupeUniverseRows(UNIVERSE);
    const filteredUniverse = deduped.filter((row) => {
      const tier = String(row.liquidityTier || "").toUpperCase();
      if (!includeCTier && tier === "C") return false;
      if (tierFilterRaw === "A" && tier !== "A") return false;
      if ((tierFilterRaw === "A+B" || tierFilterRaw === "AB") && !["A", "B"].includes(tier)) return false;
      if (groupFilter.toLowerCase() !== "all" && String(row.group || "").toLowerCase() !== groupFilter.toLowerCase()) return false;
      return true;
    });
    const symbols = filteredUniverse.map((row) => row.symbol);

    let tiles = [];
    let vixChange1dPct = null;
    let spyChange1dPct = null;

    if (normalizedMode === "live") {
      const liveClient = client || null;
      if (!liveClient) throw new Error("Live volatility breadth requires authenticated client.");
      const metricsRows = await this.getMarketMetricsCached(liveClient, [...new Set([...symbols, "VIX", "SPY"])]);
      const metricMap = new Map((metricsRows || []).map((row) => [String(row.symbol || "").toUpperCase(), row]));
      const store = this.readStore();
      const snapshotDays = Object.keys(store.snapshots || {}).sort();
      const seriesFor = (symbol, key, lookback = 20) => snapshotDays
        .map((day) => safeNum(store?.snapshots?.[day]?.[symbol]?.[key], null))
        .filter((v) => Number.isFinite(v))
        .slice(-lookback);

      const vixMetric = metricMap.get("VIX") || null;
      if (vixMetric) {
        const vixPriceChangeRaw = safeNum(
          vixMetric?.["price-change-percent"] ??
          vixMetric?.["price-change-percent-1-day"] ??
          vixMetric?.["percent-change"] ??
          vixMetric?.["change-percent"] ??
          vixMetric?.change_percent,
          null
        );
        const vixPriceChangePct = Number.isFinite(vixPriceChangeRaw)
          ? (Math.abs(vixPriceChangeRaw) > 2 ? (vixPriceChangeRaw / 100) : vixPriceChangeRaw)
          : null;
        if (Number.isFinite(vixPriceChangePct)) {
          vixChange1dPct = vixPriceChangePct;
        } else {
          const vix5dChPct = normalizePctPoints(vixMetric?.["implied-volatility-index-5-day-change"]);
          vixChange1dPct = Number.isFinite(vix5dChPct) ? (vix5dChPct / 100) : null;
        }
      }
      const spyMetric = metricMap.get("SPY") || null;
      if (spyMetric) {
        const close = safeNum(spyMetric?.close ?? spyMetric?.["close"], null);
        const open = safeNum(spyMetric?.open ?? spyMetric?.["open"], null);
        spyChange1dPct = Number.isFinite(close) && Number.isFinite(open) && open > 0 ? ((close - open) / open) : null;
      }

      tiles = filteredUniverse.map((row) => {
        const symbol = row.symbol;
        const metric = metricMap.get(symbol) || {};
        const ivCurrent = safeNum(metric?.["implied-volatility-index"], null);
        const ivSeries20 = seriesFor(symbol, "iv_now", 20);
        const iv1dAgo = ivSeries20.length >= 1 ? safeNum(ivSeries20[ivSeries20.length - 1], null) : null;
        const ivx5dChPct = normalizePctPoints(metric?.["implied-volatility-index-5-day-change"]);
        const ivChg5dPctDirect = Number.isFinite(ivx5dChPct) ? (ivx5dChPct / 100) : null;
        const iv5dAgo = Number.isFinite(ivCurrent) && Number.isFinite(ivChg5dPctDirect) && (1 + ivChg5dPctDirect) > 0
          ? (ivCurrent / (1 + ivChg5dPctDirect))
          : (ivSeries20.length >= 5 ? safeNum(ivSeries20[ivSeries20.length - 5], null) : null);
        const ivChg1dPct = Number.isFinite(ivCurrent) && Number.isFinite(iv1dAgo) && iv1dAgo > 0 ? ((ivCurrent - iv1dAgo) / iv1dAgo) : null;
        const ivChg5dPct = Number.isFinite(ivChg5dPctDirect)
          ? ivChg5dPctDirect
          : (Number.isFinite(ivCurrent) && Number.isFinite(iv5dAgo) && iv5dAgo > 0 ? ((ivCurrent - iv5dAgo) / iv5dAgo) : null);
        const ivZ20 = zScore(ivCurrent, ivSeries20);
        const volshock = computeVolshock({ ivChg1dPct, ivChg5dPct, ivZ20 });
        const earningsDays = safeNum(metric?.["days-to-earnings"] ?? metric?.days_to_earnings, null);
        const eventTag = Number.isFinite(earningsDays) && earningsDays <= 7 && earningsDays >= 0 ? "EVENT" : "BROAD";
        const ivr = safeNum(metric?.["implied-volatility-rank"], null);
        const priceChange1dPct = safeNum(metric?.["price-change-percent"], null);
        return {
          symbol,
          group: row.group,
          liquidityTier: row.liquidityTier,
          preferredStrategies: row.preferredStrategies || [],
          iv_current: ivCurrent,
          iv_1d_ago: iv1dAgo,
          iv_5d_ago: iv5dAgo,
          iv_20d_series: ivSeries20,
          iv_chg_1d_pct: ivChg1dPct,
          iv_chg_5d_pct: ivChg5dPct,
          ivx_5d_ch_pct: Number.isFinite(ivx5dChPct)
            ? ivx5dChPct
            : (Number.isFinite(ivChg5dPct) ? (ivChg5dPct * 100) : null),
          ivx_5d_ch_source: Number.isFinite(ivx5dChPct) ? "tastytrade_direct" : "computed_fallback",
          iv_z20: ivZ20,
          ivr,
          earnings_in_days: earningsDays,
          price_change_1d_pct: priceChange1dPct,
          volshock,
          abs_volshock: Math.abs(safeNum(volshock, 0)),
          tag: eventTag,
        };
      }).filter((tile) => !(hideEarnings && tile.tag === "EVENT"));
    } else {
      tiles = filteredUniverse.map((row) => {
        const seed = parseInt(stableHash(`${row.symbol}:${row.group}`).slice(0, 8), 16);
        const normalized = ((seed % 2800) / 1000) - 1.4;
        const volshock = clamp(normalized, -1.8, 1.8);
        const ivCurrent = 0.18 + ((seed % 900) / 10000);
        const iv1d = ivCurrent / (1 + clamp(volshock * 0.04, -0.2, 0.2));
        const iv5d = ivCurrent / (1 + clamp(volshock * 0.08, -0.25, 0.25));
        const ivSeries20 = Array.from({ length: 20 }, (_v, idx) => Number((ivCurrent * (0.94 + ((idx / 19) * 0.12))).toFixed(4)));
        return {
          symbol: row.symbol,
          group: row.group,
          liquidityTier: row.liquidityTier,
          preferredStrategies: row.preferredStrategies || [],
          iv_current: Number(ivCurrent.toFixed(4)),
          iv_1d_ago: Number(iv1d.toFixed(4)),
          iv_5d_ago: Number(iv5d.toFixed(4)),
          iv_20d_series: ivSeries20,
          iv_chg_1d_pct: Number((((ivCurrent - iv1d) / iv1d)).toFixed(4)),
          iv_chg_5d_pct: Number((((ivCurrent - iv5d) / iv5d)).toFixed(4)),
          ivx_5d_ch_pct: Number(((((ivCurrent - iv5d) / iv5d)) * 100).toFixed(2)),
          ivx_5d_ch_source: "computed_demo",
          iv_z20: Number(zScore(ivCurrent, ivSeries20).toFixed(4)),
          ivr: Number((30 + (Math.abs(volshock) * 18)).toFixed(2)),
          earnings_in_days: null,
          price_change_1d_pct: null,
          volshock: Number(volshock.toFixed(4)),
          abs_volshock: Number(Math.abs(volshock).toFixed(4)),
          tag: "BROAD",
        };
      });
      vixChange1dPct = 0.04;
      spyChange1dPct = 0.002;
    }

    const nonEmpty = tiles.filter((tile) => Number.isFinite(tile.volshock));
    const expansionCount = nonEmpty.filter((tile) => tile.volshock >= 0.75).length;
    const contractionCount = nonEmpty.filter((tile) => tile.volshock <= -0.75).length;
    const n = nonEmpty.length || 1;
    const expansionPct = expansionCount / n;
    const contractionPct = contractionCount / n;
    const neutralPct = Math.max(0, 1 - expansionPct - contractionPct);
    const top10Abs = [...nonEmpty].map((tile) => tile.abs_volshock).sort((a, b) => b - a).slice(0, 10);
    const intensity = safeNum(mean(top10Abs), 0);
    const regime = volatilityRegimeFromBreadth(expansionPct, contractionPct, intensity);
    const eventState = marketEventState(Number.isFinite(vixChange1dPct) ? vixChange1dPct * 100 : null, expansionPct, intensity);

    const byGroup = new Map();
    for (const tile of nonEmpty) {
      const key = String(tile.group || "Other");
      if (!byGroup.has(key)) byGroup.set(key, []);
      byGroup.get(key).push(tile);
    }
    const groupSummaries = [...byGroup.entries()]
      .map(([group, rows]) => {
        const groupExpansion = rows.filter((row) => row.volshock >= 0.75).length / Math.max(rows.length, 1);
        const groupIntensity = safeNum(mean(rows.map((row) => Math.abs(row.volshock))), 0);
        const topMovers = [...rows]
          .sort((a, b) => Math.abs(b.volshock) - Math.abs(a.volshock))
          .slice(0, 3)
          .map((row) => ({
            symbol: row.symbol,
            volshock: Number(row.volshock.toFixed(3)),
          }));
        return {
          group,
          count: rows.length,
          group_expansion_pct: Number(groupExpansion.toFixed(4)),
          group_intensity: Number(groupIntensity.toFixed(4)),
          top_movers: topMovers,
        };
      })
      .sort((a, b) => breadthGroupRank(a.group) - breadthGroupRank(b.group));

    const expandingGroupCount = groupSummaries.filter((row) => row.group_expansion_pct >= 0.2).length;
    const broadContext = expandingGroupCount >= 2;
    const normalizedTiles = sortBreadthTiles(
      nonEmpty.map((tile) => {
        const iv5dTierInput = Number.isFinite(safeNum(tile.ivx_5d_ch_pct, null))
          ? (safeNum(tile.ivx_5d_ch_pct, 0) / 100)
          : safeNum(tile.iv_chg_5d_pct, null);
        const fiveDayTier = iv5dTier(iv5dTierInput);
        const absShock = Math.abs(safeNum(tile.volshock, 0));
        const tilePop = Math.abs(safeNum(fiveDayTier.pct, 0)) >= BREADTH_POP_MIN_5D_PCT && absShock >= BREADTH_POP_MIN_SHOCK;
        const iv5dDisplay = Number.isFinite(safeNum(tile.ivx_5d_ch_pct, null))
          ? safeNum(tile.ivx_5d_ch_pct, null)
          : (Number.isFinite(safeNum(tile.iv_chg_5d_pct, null)) ? (safeNum(tile.iv_chg_5d_pct, 0) * 100) : null);
        return {
          ...tile,
          tag:
            tile.tag === "EVENT"
              ? "EVENT"
              : broadContext && tile.volshock >= 0.75
                ? "BROAD"
                : "ISOLATED",
          volshock_band: volshockBand(tile.abs_volshock),
          volshock_label: Number(tile.volshock).toFixed(2),
          shock_direction: safeNum(tile.volshock, 0) > 0 ? "up" : (safeNum(tile.volshock, 0) < 0 ? "down" : "flat"),
          shock_intensity_bucket: shockIntensityBucket(absShock),
          iv_5d_pct: fiveDayTier.pct,
          iv_5d_tier: fiveDayTier.tier,
          iv_5d_tier_key: fiveDayTier.tier_key,
          iv_5d_tier_direction: fiveDayTier.direction,
          tile_pop: tilePop,
          subtext: Number.isFinite(iv5dDisplay)
            ? `+5D ${iv5dDisplay >= 0 ? "+" : ""}${iv5dDisplay.toFixed(1)}%`
            : (Number.isFinite(tile.ivr) ? `IVR ${tile.ivr.toFixed(0)}` : "IV data"),
        };
      }),
      orderMode
    );

    const footerCopy = regime === "NORMAL"
      ? "Breadth is quiet. No need to force trades."
      : regime === "BUILDING"
        ? "Breadth is improving. Some setups may qualify today."
        : regime === "BROAD_SHOCK"
          ? "Broad vol expansion. Expect more hedges + wider credits."
          : "Vol is compressing. Favor premium selling selectively.";

    const payload = {
      generated_at: nowIso(),
      data_source: normalizedMode.toUpperCase(),
      metadata: {
        universe: "monitored",
        tier: includeCTier ? "ALL" : tierFilterRaw,
        include_c_tier: includeCTier,
        hide_earnings: hideEarnings,
        group_filter: groupFilter,
        order_mode: orderMode,
        count: normalizedTiles.length,
      },
      summary: {
        regime,
        event_state: eventState,
        expansion_pct: Number(expansionPct.toFixed(4)),
        contraction_pct: Number(contractionPct.toFixed(4)),
        neutral_pct: Number(neutralPct.toFixed(4)),
        expansion_count: expansionCount,
        contraction_count: contractionCount,
        intensity: Number(intensity.toFixed(4)),
        vix_change_1d_pct: Number.isFinite(vixChange1dPct) ? Number((vixChange1dPct * 100).toFixed(2)) : null,
        spy_change_1d_pct: Number.isFinite(spyChange1dPct) ? Number((spyChange1dPct * 100).toFixed(2)) : null,
        iv_5d_tier_legend: [
          { tier: "QUIET", range: "<3%" },
          { tier: "NOTABLE", range: "3-5%" },
          { tier: "ELEVATED", range: "5-8%" },
          { tier: "HIGH", range: "8-12%" },
          { tier: "EXTREME", range: ">=12%" },
        ],
      },
      group_summaries: groupSummaries,
      tiles: normalizedTiles,
      footer: footerCopy,
    };

    this.breadthCache.set(cacheKey, { ts: Date.now(), payload });
    return payload;
  }

  demoRecommendations(filters = {}) {
    const now = nowIso();
    const rows = [
      {
        candidate_id: "SPY_iron_condor_40",
        symbol: "SPY",
        strategy: "iron_condor",
        strategyType: "neutral",
        strategy_intent: "neutral",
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
        edgeRaw: 0.74,
        edgeScore: 74,
        ivr: 41.2,
        implied_volatility_index_5_day_change: 6.1,
        iv_change_pct: 0.083,
        volatility_regime: "NORMAL",
        risk_mode: "NORMAL",
        warnings: [],
        reason_signal: "IVR 41.2 • IVx 5dCh +6.1% • Regime NORMAL",
        metrics: {
          price: 510.34,
          ivr: 41.2,
          ivr5dAgo: 34.8,
          ivx5dChPct: 6.1,
          zIv: 1.34,
          iv: 0.196,
          iv20dAvg: 0.181,
          spreadPctAtm: 0.0062,
          oiRankAtm: 0.88,
          optVolRank: 0.9,
          vix: 17.4,
          vix5dChangePct: 1.2,
          earningsDays: 20,
          volRegime: "normal",
          bprAfterFillPct: 0.367,
          netDeltaChangeEstimate: 0.12,
          netDeltaAfterFillEstimate: 12.12,
          bprLimitPct: 0.6,
          deltaEnvelope: 20,
          riskAccelerationForecast2d: 1,
        },
        gates: {
          passed: true,
          reasons: [],
          checks: {
            ivDislocationPass: true,
            liquidityPass: true,
            portfolioSafetyPass: true,
            eventRiskPass: true,
          },
        },
        explain: {
          components: {
            ivEdge: 0.72,
            liquidityEdge: 0.82,
            regimeEdge: 0.74,
            portfolioFitEdge: 0.84,
          },
          weights: { iv: 0.42, liquidity: 0.15, regime: 0.18, portfolioFit: 0.25 },
          contributions: { iv: 0.3024, liquidity: 0.123, regime: 0.1332, portfolioFit: 0.21 },
        },
        driversTop: ["iv_dislocation", "liquidity", "regime_fit"],
        driver_chips: ["IVx 5dCh +6.1%", "ATM spread 0.62%"],
        edge_tier: "STRONG",
      },
    ];
    const topIdeas = rows.map((row, idx) => ({
      rank: idx + 1,
      ...row,
      reasonOneLiner: deterministicReasonOneLiner(row, { bprUsedPct: 0.35, riskAccelerationForecast2d: 1 }),
      reason_1l: deterministicReasonOneLiner(row, { bprUsedPct: 0.35, riskAccelerationForecast2d: 1 }),
      why_now: row.reason_signal,
        confidence: "medium",
    }));
    return {
      asOf: now,
      generated_at: now,
      data_source: "DEMO",
      fetch_state: "OK",
      version: RECOMMENDER_VERSION,
      filters: {
        mode: filters.strategy_intent || "income",
        universe: filters.universe || "all",
        strategy_intent: filters.strategy_intent || "income",
        risk_mode: filters.risk_mode || "normal",
        sensitivity_mode: filters.sensitivity_mode || SENSITIVITY_DEFAULT,
        maxIdeas: MAX_IDEAS,
        minEdgeScore: EDGE_MIN_SCORE,
        explain: Boolean(filters.explain),
      },
      ivr_method: IVR_METHOD,
      market_context: {
        vix_now: 22.1,
        vix_1d_pct: 0.04,
        vix_5d_pct: 0.1,
        volatility_regime: "NORMAL",
        ivx_5d_change_threshold_pct: LAYERED_IV_5D_TRIGGER_MIN,
        signal_strength: "BUILDING",
        iv_expansion_breadth_pct: 0.18,
        empty_state_tier: "mild_expansion",
        empty_state_headline: "Broad volatility expanding.",
        empty_state_subhead: "Monitoring for single-name IV dislocations.",
        dispersion_ratio: 0.64,
        vix_thresholds_pct: {
          mild: VIX_MILD_EXPANSION_PCT,
          shock: VIX_SHOCK_EXPANSION_PCT,
          panic: VIX_PANIC_EXPANSION_PCT,
        },
        layered_thresholds: {
          ivr_min: LAYERED_IVR_TRIGGER_MIN,
          ivx_5d_change_min: LAYERED_IV_5D_TRIGGER_MIN,
          iv20_percentile_min: LAYERED_IV20_PERCENTILE_TRIGGER_MIN,
          vix_day_trigger_pct: LAYERED_VIX_DAY_TRIGGER_PCT,
          stock_iv_day_trigger_pct: LAYERED_STOCK_IV_DAY_TRIGGER_PCT,
        },
        lines: [
          "Broad IV stable across large caps",
          `Layered trigger active (IVR ≥ ${LAYERED_IVR_TRIGGER_MIN} or IVx 5dCh ≥ +${LAYERED_IV_5D_TRIGGER_MIN}%)`,
          "VIX flat",
          "Dispersion ratio 0.64 (soft ≥ 0.50)",
        ],
      },
      portfolioContext: {
        status: "green",
        riskMode: "normal",
        netLiq: 50000,
        bprUsedPct: 0.35,
        netDelta: 12,
        thetaPerDay: 58,
        riskAcceleration: 1,
        riskAccelerationForecast2d: 1,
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
      universe: {
        name: filters.universe || "all",
        tickers: universeByFilter(filters.universe, filters.custom_symbols || []).map((row) => row.symbol),
        counts: { scanned: 1, passedGates: 1, returned: topIdeas.length },
      },
      universe_items: universeByFilter(filters.universe, filters.custom_symbols || []),
      scanner_summary: {
        scanned: 1,
        passed_quality_threshold: 1,
        returned: topIdeas.length,
        minor_spikes_filtered: 0,
        signal_strength: "BUILDING",
        iv_expansion_breadth_pct: 0.18,
        opportunity_radar: {
          income: 1,
          neutral: 0.8,
          directional: 0.4,
          hedge: 0.2,
        },
      },
      idea_streak: {
        today_count: topIdeas.length,
        lookback_days: 5,
        days_with_2plus_ideas: 3,
      },
      signals: [],
      rejections: [],
      candidates: rows,
      ideas: topIdeas,
      top_ideas: topIdeas,
      notes: [],
      stale: false,
      errors: [],
    };
  }

  async generateLive({ client, report, filters = {} }) {
    const now = nowIso();
    const universeRows = universeByFilter(filters.universe, filters.custom_symbols || []);
    const universeSymbols = universeRows.map((row) => row.symbol);
    const allMarketSymbols = [...new Set([...universeSymbols, "VIX", "SPY", "QQQ"])];
    const metricsRows = await this.getMarketMetricsCached(client, allMarketSymbols);
    const metricsMap = new Map((metricsRows || []).map((row) => [String(row.symbol || "").toUpperCase(), row]));
    const signals = buildSignals(metricsRows, universeRows);

    const vixMetric = metricsMap.get("VIX") || null;
    const vixNow = safeNum(vixMetric?.["implied-volatility-index"], null);
    const vix5dChPctPoints = normalizePctPoints(vixMetric?.["implied-volatility-index-5-day-change"]);
    const vix5dPct = Number.isFinite(vix5dChPctPoints) ? (vix5dChPctPoints / 100) : null;
    const volRegime = toVolatilityRegime(vixNow, vix5dPct);

    const portfolioStatus = String(report?.portfolio?.status || "UNKNOWN").toUpperCase();
    const bprUsedPct = safeNum(report?.account?.bpr_used_pct_netliq, 0);
    const bprCapPct = safeNum(report?.portfolio?.dynamic_limits?.bpr_max_pct, 0.8);
    const netDelta = safeNum(report?.portfolio?.net_beta_weighted_delta, 0);
    const netTheta = safeNum(report?.portfolio?.net_theta_usd_per_day, 0);
    const netLiq = safeNum(report?.account?.net_liq_usd, 0);
    const existingSymbols = new Set((report?.tickers || []).map((row) => String(row.symbol || "").toUpperCase()));
    const riskMode = String(filters.risk_mode || report?.portfolio?.dynamic_limits?.risk_mode || "normal").toLowerCase();
    const intent = String(filters.strategy_intent || "income").toLowerCase();
    const sensitivityMode = String(filters.sensitivity_mode || SENSITIVITY_DEFAULT || "balanced").toLowerCase();
    const deltaEnvelope = safeNum(report?.portfolio?.dynamic_limits?.delta_abs_limit, null);
    const positions = (report?.tickers || []).flatMap((ticker) =>
      (ticker?.positions || []).map((position) => ({ ...position, symbol: ticker.symbol }))
    );
    const riskAcceleration = safeNum(
      report?.portfolio?.metrics?.risk_acceleration ?? report?.portfolio?.metrics?.gamma_risk_score,
      1
    );
    const riskAccelerationForecast2d = safeNum(
      report?.portfolio?.metrics?.risk_acceleration_forecast_2d ??
        report?.portfolio?.metrics?.gamma_risk_forecast_2d,
      riskAcceleration
    );

    const portfolioContext = {
      status: portfolioStatus.toLowerCase(),
      riskMode: riskMode,
      netLiq: Number(netLiq.toFixed(2)),
      bprUsedPct: Number(bprUsedPct.toFixed(4)),
      netDelta: Number(netDelta.toFixed(2)),
      thetaPerDay: Number(netTheta.toFixed(2)),
      riskAcceleration: Number(riskAcceleration.toFixed(4)),
      riskAccelerationForecast2d: Number(riskAccelerationForecast2d.toFixed(4)),
    };
    const marketContext = {
      vix_now: Number.isFinite(vixNow) ? Number(vixNow.toFixed(2)) : null,
      vix_5d_pct: Number.isFinite(vix5dPct) ? Number(vix5dPct.toFixed(4)) : null,
      volatility_regime: volRegime,
      ivr_method: IVR_METHOD,
      ivx_5d_change_threshold_pct: LAYERED_IV_5D_TRIGGER_MIN,
    };
    const ivAbs5dSeries = signals
      .map((row) => Math.abs(safeNum(row.implied_volatility_index_5_day_change, 0)))
      .filter((v) => Number.isFinite(v));
    const meanIvAbs5d = safeNum(mean(ivAbs5dSeries), 0);
    const dispersionRatio = Number.isFinite(vix5dChPctPoints) && Math.abs(vix5dChPctPoints) > 0
      ? meanIvAbs5d / Math.abs(vix5dChPctPoints)
      : 0;
    const dispersionGateMin = sensitivityMode === "active" ? DISPERSION_ACTIVE_MIN : DISPERSION_SOFT_MIN;
    const vixMoveProxyPct = Number.isFinite(vix5dPct) ? (vix5dPct * 100) : null;
    let dynamicIdeaThreshold = 0.75;
    if (Number.isFinite(vixMoveProxyPct) && vixMoveProxyPct >= 8) dynamicIdeaThreshold = 0.55;
    else if (Number.isFinite(vixMoveProxyPct) && vixMoveProxyPct >= 4) dynamicIdeaThreshold = 0.65;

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

    const snapshotDays = Object.keys(store.snapshots || {}).sort();
    function historySeries(symbol, key, lookback = 252) {
      const rows = snapshotDays
        .map((day) => safeNum(store?.snapshots?.[day]?.[symbol]?.[key], null))
        .filter((v) => Number.isFinite(v));
      return rows.slice(-lookback);
    }

    const largeCapSet = new Set([
      "AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "GOOG", "TSLA", "SPY", "QQQ",
    ]);
    const largeCapChanges = signals
      .filter((row) => largeCapSet.has(row.symbol))
      .map((row) => safeNum(row.implied_volatility_index_5_day_change, null))
      .filter((v) => Number.isFinite(v));
    const avgLargeCapAbsIvChange = largeCapChanges.length
      ? mean(largeCapChanges.map((v) => Math.abs(v)))
      : null;
    const maxAbsIvx5dCh = signals.reduce((max, row) => {
      const ivx5d = safeNum(row.implied_volatility_index_5_day_change, null);
      if (!Number.isFinite(ivx5d)) return max;
      return Math.max(max, Math.abs(ivx5d));
    }, Number.NEGATIVE_INFINITY);

    const candidates = [];
    const gateFailedCandidates = [];
    const rejections = [];
    let minorSpikesFiltered = 0;
    const signalVolshockRows = [];

    for (const signal of signals) {
      const ivSeries = historySeries(signal.symbol, "iv_now", 252);
      const ivrSeries = historySeries(signal.symbol, "ivr", 252);
      const ivPercentileSeries = historySeries(signal.symbol, "iv_percentile", 252);
      const ivNow = safeNum(signal.iv_now, null);
      const iv1dAgo = ivSeries.length >= 1 ? safeNum(ivSeries[ivSeries.length - 1], null) : null;
      const iv5dAgoForShock = Number.isFinite(signal.iv_5d_ago)
        ? safeNum(signal.iv_5d_ago, null)
        : (ivSeries.length >= 5 ? safeNum(ivSeries[ivSeries.length - 5], null) : null);
      const ivChg1dPct = Number.isFinite(ivNow) && Number.isFinite(iv1dAgo) && iv1dAgo > 0 ? ((ivNow - iv1dAgo) / iv1dAgo) : null;
      const ivChg5dPct = Number.isFinite(ivNow) && Number.isFinite(iv5dAgoForShock) && iv5dAgoForShock > 0 ? ((ivNow - iv5dAgoForShock) / iv5dAgoForShock) : safeNum(signal.iv_change_pct, null);
      const z20 = zScore(ivNow, ivSeries.slice(-20));
      const volshock = computeVolshock({
        ivChg1dPct,
        ivChg5dPct,
        ivZ20: z20,
      });
      signalVolshockRows.push({
        symbol: signal.symbol,
        volshock,
        abs_volshock: Math.abs(volshock),
        earnings_days: safeNum(signal.earnings_days, null),
      });
      const ivr1dAgo = ivrSeries.length >= 1 ? ivrSeries[ivrSeries.length - 1] : null;
      const ivr5dAgo = ivrSeries.length >= 5 ? ivrSeries[ivrSeries.length - 5] : null;
      const ivPercentile5dAgo = ivPercentileSeries.length >= 5 ? ivPercentileSeries[ivPercentileSeries.length - 5] : null;
      store.snapshots[dayKey][signal.symbol] = {
        timestamp: signal.timestamp,
        iv_now: signal.iv_now,
        iv_5d_ago: signal.iv_5d_ago,
        ivr: signal.ivr,
        iv_percentile: signal.iv_percentile,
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
            status: portfolioStatus,
            riskAcceleration,
            riskAccelerationForecast2d,
            deltaEnvelope,
            gammaUnavailable: !positions.length,
            intent,
          },
          volRegime,
          riskMode,
          sensitivityMode,
          dispersionRatio,
          dispersionGateMin,
          existingPosition: existingSymbols.has(signal.symbol),
          ivr5dAgo,
          ivr1dAgo,
          ivPercentile5dAgo,
          ivSeries,
          vix5dPct,
          ideaThreshold: dynamicIdeaThreshold,
        });
        row.metrics.vix = Number.isFinite(vixNow) ? Number(vixNow.toFixed(2)) : null;
        if (
          Number.isFinite(row.metrics.ivx5dChPct) &&
          row.metrics.ivx5dChPct > 0 &&
          row.metrics.ivx5dChPct < LAYERED_IV_5D_TRIGGER_MIN &&
          !row.gates?.passed
        ) {
          minorSpikesFiltered += 1;
        }
        if (row.hard_blocked) {
          rejections.push({
            symbol: signal.symbol,
            strategy,
            reason: row.warnings[0] || "Guardrail blocked",
          });
          continue;
        }
        candidates.push(row);
        if (!row.gates?.passed) {
          gateFailedCandidates.push(row);
        }
      }
    }

    const expansionCount = signalVolshockRows.filter((row) => safeNum(row.volshock, 0) >= 0.75).length;
    const contractionCount = signalVolshockRows.filter((row) => safeNum(row.volshock, 0) <= -0.75).length;
    const signalCount = signalVolshockRows.length || 1;
    const expansionPct = expansionCount / signalCount;
    const contractionPct = contractionCount / signalCount;
    const neutralPct = Math.max(0, 1 - expansionPct - contractionPct);
    const topAbs = [...signalVolshockRows]
      .map((row) => safeNum(row.abs_volshock, 0))
      .sort((a, b) => b - a)
      .slice(0, 10);
    const intensity = safeNum(mean(topAbs), 0);
    const marketEvent = marketEventState(vixMoveProxyPct, expansionPct, intensity);

    const gatePassed = candidates.filter((row) => row.gates?.passed);
    const layeredBreadthCount = signals.filter((row) => {
      const ivrNow = safeNum(row.ivr, null);
      const iv5d = safeNum(row.implied_volatility_index_5_day_change, null);
      const ivPct = safeNum(row.iv_percentile, null);
      const ivNowPct5d = safeNum(row.iv_change_pct, null);
      return (
        (Number.isFinite(ivrNow) && ivrNow >= LAYERED_IVR_TRIGGER_MIN) ||
        (Number.isFinite(iv5d) && iv5d >= LAYERED_IV_5D_TRIGGER_MIN) ||
        (Number.isFinite(ivPct) && ivPct >= LAYERED_IV20_PERCENTILE_TRIGGER_MIN) ||
        (
          Number.isFinite(vix5dPct) &&
          (vix5dPct * 100) >= LAYERED_VIX_DAY_TRIGGER_PCT &&
          Number.isFinite(ivNowPct5d) &&
          (ivNowPct5d * 100) >= LAYERED_STOCK_IV_DAY_TRIGGER_PCT
        )
      );
    }).length;
    const ivExpansionBreadthPct = signals.length ? (layeredBreadthCount / signals.length) : 0;
    const dispersionSoftRef = sensitivityMode === "active" ? DISPERSION_ACTIVE_MIN : DISPERSION_SOFT_MIN;
    const dispersionEdgeMin = dispersionRatio >= 0.6
      ? DISPERSION_EDGE_MIN_BASE
      : dispersionRatio >= dispersionSoftRef
        ? DISPERSION_EDGE_MIN_SOFT
        : Number.POSITIVE_INFINITY;
    const effectiveEdgeFloor = Math.max(
      EDGE_MIN_SCORE,
      Number.isFinite(dispersionEdgeMin) ? dispersionEdgeMin : EDGE_MIN_SCORE
    );
    const belowEdge = gatePassed.filter((row) => safeNum(row.edgeScore, 0) < effectiveEdgeFloor);
    belowEdge.forEach((row) => {
      rejections.push({
        symbol: row.symbol,
        strategy: row.strategy,
        reason: `Edge score ${safeNum(row.edgeScore, 0).toFixed(1)} below threshold ${effectiveEdgeFloor.toFixed(1)}`,
      });
    });
    const scarce = gatePassed.filter((row) => safeNum(row.edgeScore, 0) >= effectiveEdgeFloor);

    const vixSpikeContext =
      Number.isFinite(vix5dPct) &&
      (vix5dPct * 100) >= CONTRACTION_VIX_TRIGGER_PCT;
    const broadIvStable =
      Number.isFinite(avgLargeCapAbsIvChange) &&
      avgLargeCapAbsIvChange <= CONTRACTION_BROAD_IV_STABLE_MAX;
    const contractionFallbackActive = Boolean(vixSpikeContext && broadIvStable);
    const fallbackCandidates = contractionFallbackActive
      ? gateFailedCandidates
        .filter((row) => {
          const liquidityTier = String(row.liquidityTier || "").toUpperCase();
          const tierAllowed = liquidityTier === "A" || liquidityTier === "B";
          const liquidityStrong = safeNum(row.liquidity_score, 0) >= CONTRACTION_FALLBACK_MIN_LIQUIDITY_SCORE;
          const contractingToday = safeNum(row?.metrics?.ivx1dChPct, 0) < 0;
          const edgeModerate = safeNum(row.edgeScore, 0) >= CONTRACTION_FALLBACK_MIN_EDGE_SCORE;
          const strategyType = String(row.strategyType || "").toLowerCase();
          const strategyAllowed = strategyType === "income" || strategyType === "neutral";
          return tierAllowed && liquidityStrong && contractingToday && edgeModerate && strategyAllowed;
        })
        .map((row) => ({
          ...row,
          fallback_mode: "contraction_day",
          fallback_reason:
            "Contraction-day fallback: VIX spiked while same-day IV contracted in a liquid Tier A/B name.",
          confidence: "opportunistic",
          warnings: [
            ...(Array.isArray(row.warnings) ? row.warnings : []),
            "Contraction-day fallback activated (VIX spike + same-day IV contraction).",
          ],
        }))
      : [];
    const fallbackSelected = sortByDeterministicRank(fallbackCandidates, this.universeOrderMap)
      .slice(0, CONTRACTION_FALLBACK_MAX_IDEAS);
    const combinedEligible = [
      ...scarce,
      ...fallbackSelected.filter(
        (row) => !scarce.some((baseRow) => baseRow.candidate_id === row.candidate_id)
      ),
    ];
    const ranked = sortByDeterministicRank(combinedEligible, this.universeOrderMap);
    const preRank = ranked.slice(0, PRE_RANK_LIMIT);
    const nowTs = Date.now();
    const { eligible: postHistoryRows, suppressed: historySuppressed } =
      this.applyShownHistory(preRank, store.shown_history || {}, nowTs);
    const { selected: tickerCappedRows, overflow: tickerSuppressed } =
      this.applyTickerCap(postHistoryRows);

    historySuppressed.forEach((row) => {
      rejections.push({
        symbol: row.symbol,
        strategy: row.strategy,
        reason: row.suppression_reason || "Suppressed by 48h recency policy.",
      });
    });
    tickerSuppressed.forEach((row) => {
      rejections.push({
        symbol: row.symbol,
        strategy: row.strategy,
        reason: row.suppression_reason || "Suppressed by per-ticker cap.",
      });
    });

    const deterministicTop = tickerCappedRows.slice(0, MAX_IDEAS).map((row, idx) => ({
      rank: idx + 1,
      ...row,
      reason_1l: row.reasonOneLiner || defaultExplanation(row),
      reasonOneLiner: row.reasonOneLiner || defaultExplanation(row),
      why_now: row.why_now || row.reasonOneLiner || defaultExplanation(row),
      confidence: String(row.confidence || "medium").toUpperCase(),
      warnings: row.warnings || [],
    }));

    const llmTop = await this.rankWithLlm({
      topCandidates: tickerCappedRows.slice(0, PRE_RANK_LIMIT),
      portfolioContext,
      marketContext,
    });
    const mapIdeaRow = (row, idx = 0) => ({
      rank: idx + 1,
      ...row,
      strategyType: row.strategyType || strategyTypeFromStrategy(row.strategy),
      reasonOneLiner: row.reasonOneLiner || row.reason_1l || defaultExplanation(row),
      reason_1l: row.reasonOneLiner || row.reason_1l || defaultExplanation(row),
      driversTop: row.driversTop || driverRankingFromContrib(row?.explain?.contributions || {}),
      confidence: String(row.confidence || "medium").toLowerCase(),
    });
    let topIdeas = (llmTop || deterministicTop).slice(0, MAX_IDEAS).map((row, idx) => mapIdeaRow(row, idx));

    const directionalMeaningful = Number.isFinite(deltaEnvelope) && deltaEnvelope > 0
      ? Math.abs(netDelta) >= (deltaEnvelope * 0.35)
      : Math.abs(netDelta) >= 8;
    const nearMissRangeMin = marketEvent === "BROAD_VOL_EXPANSION" || marketEvent === "PANIC_SHOCK" ? 0.4 : 0.45;
    const nearMissSource = sortByDeterministicRank(
      [...candidates, ...gateFailedCandidates]
        .filter((row) => {
          const absShock = Math.abs(safeNum(row?.metrics?.volshock, 0));
          return absShock >= nearMissRangeMin && absShock < 0.75;
        })
        .map((row) => {
          const liquidityBoost = row.liquidityTier === "A" ? 1 : row.liquidityTier === "B" ? 0.7 : 0.4;
          const requestedIntent = String(intent || "income").toLowerCase();
          const strategyFitBoost =
            requestedIntent === "all" || requestedIntent === String(row.strategyType || "").toLowerCase()
              ? 1
              : 0.6;
          const candidateScore = (0.55 * Math.abs(safeNum(row?.metrics?.volshock, 0))) + (0.30 * liquidityBoost) + (0.15 * strategyFitBoost);
          return {
            symbol: row.symbol,
            strategy: row.strategy,
            dte: row.dte,
            volshock: safeNum(row?.metrics?.volshock, 0),
            candidate_score: Number(candidateScore.toFixed(4)),
            liquidity_tier: row.liquidityTier,
            reason: row.reasonOneLiner || defaultExplanation(row),
          };
        })
        .sort((a, b) => {
          if (b.candidate_score !== a.candidate_score) return b.candidate_score - a.candidate_score;
          return String(a.symbol || "").localeCompare(String(b.symbol || ""));
        }),
      this.universeOrderMap
    );
    const nearMissRows = [];
    const seenNearMiss = new Set();
    for (const row of nearMissSource) {
      const key = String(row.symbol || "").toUpperCase();
      if (seenNearMiss.has(key)) continue;
      seenNearMiss.add(key);
      nearMissRows.push(row);
      if (nearMissRows.length >= 5) break;
    }

    if (!topIdeas.length && marketEvent === "VIX_ONLY_SPIKE") {
      if (directionalMeaningful) {
        const hedge = sortByDeterministicRank(
          [...candidates, ...gateFailedCandidates].filter((row) => String(row.strategyType || "").toLowerCase() === "hedge" && !row.hard_blocked),
          this.universeOrderMap
        )[0];
        if (hedge) {
          topIdeas = [mapIdeaRow({
            ...hedge,
            confidence: "medium",
            reasonOneLiner: hedge.reasonOneLiner || "VIX moved while portfolio has directional exposure; hedge candidate prioritized.",
            reason_1l: hedge.reasonOneLiner || "VIX moved while portfolio has directional exposure; hedge candidate prioritized.",
            why_now: "VIX-only spike with material portfolio direction. Hedge shown by bridge rule.",
          }, 0)];
        }
      }
    }

    if (!topIdeas.length && (marketEvent === "BROAD_VOL_EXPANSION" || marketEvent === "PANIC_SHOCK")) {
      const broadRows = sortByDeterministicRank(
        candidates.filter((row) => Math.abs(safeNum(row?.metrics?.volshock, 0)) >= dynamicIdeaThreshold && !row.hard_blocked),
        this.universeOrderMap
      );
      if (broadRows.length) {
        const selected = marketEvent === "PANIC_SHOCK"
          ? [
              ...broadRows.filter((row) => String(row.strategyType || "").toLowerCase() === "hedge").slice(0, 1),
              ...broadRows.filter((row) => String(row.strategyType || "").toLowerCase() !== "hedge").slice(0, 4),
            ]
          : broadRows.slice(0, 2);
        topIdeas = selected.slice(0, MAX_IDEAS).map((row, idx) => mapIdeaRow(row, idx));
      }
    }

    const signalStrength = topIdeas.length
      ? (topIdeas.some((row) => safeNum(row.edgeScore, 0) >= 80) ? "HIGH" : "BUILDING")
      : ((Number.isFinite(vix5dPct) && (vix5dPct * 100) >= 3) || ivExpansionBreadthPct >= 0.08 ? "BUILDING" : "LOW");

    for (const row of topIdeas) {
      const key = String(row.symbol || "").toUpperCase();
      store.shown_history[key] = {
        shown_at: now,
        edge_score: safeNum(row.edgeScore, null),
        strategy: row.strategy,
      };
    }

    const vixContext = Number.isFinite(vix5dPct)
      ? Math.abs(vix5dPct) < 0.03
        ? "VIX flat"
        : vix5dPct > 0
          ? `VIX up ${Math.round(vix5dPct * 100)}%`
          : `VIX down ${Math.abs(Math.round(vix5dPct * 100))}%`
      : "VIX unavailable";
    const regimeContextLines = [
      Number.isFinite(avgLargeCapAbsIvChange) && avgLargeCapAbsIvChange <= 2.5
        ? "Broad IV stable across large caps"
        : "Broad IV elevated across large caps",
      Number.isFinite(maxAbsIvx5dCh) && maxAbsIvx5dCh >= LAYERED_IV_5D_TRIGGER_MIN
        ? `Single-name IVx 5dCh expansion detected (max +${Math.round(maxAbsIvx5dCh)}%)`
        : `No single-name > +${LAYERED_IV_5D_TRIGGER_MIN}% IVx 5dCh expansion`,
      vixContext,
      `Dispersion ratio ${safeNum(dispersionRatio, 0).toFixed(2)} (soft ≥ ${safeNum(dispersionGateMin, DISPERSION_SOFT_MIN).toFixed(2)})`,
    ];
    if (contractionFallbackActive) {
      regimeContextLines.push(
        `Contraction fallback active (Tier A/B, liq ≥ ${CONTRACTION_FALLBACK_MIN_LIQUIDITY_SCORE}, max ${CONTRACTION_FALLBACK_MAX_IDEAS} ideas).`
      );
    }

    const scannerSummary = {
      scanned: signals.length,
      passed_quality_threshold: combinedEligible.length,
      returned: topIdeas.length,
      minor_spikes_filtered: minorSpikesFiltered,
      contraction_fallback_selected: fallbackSelected.length,
      suppressed_recent: historySuppressed.length,
      suppressed_ticker_cap: tickerSuppressed.length,
      iv_expansion_breadth_pct: Number(ivExpansionBreadthPct.toFixed(4)),
      signal_strength: signalStrength,
      opportunity_radar: {
        income: 0,
        neutral: 0,
        directional: 0,
        hedge: 0,
      },
      watchlist_near_threshold: nearMissRows,
      market_event_state: marketEvent,
    };
    const radarCounts = { income: 0, neutral: 0, directional: 0, hedge: 0 };
    gatePassed.forEach((row) => {
      const key = String(row.strategyType || "").toLowerCase();
      if (Object.prototype.hasOwnProperty.call(radarCounts, key)) radarCounts[key] += 1;
    });
    const radarMax = Math.max(1, ...Object.values(radarCounts));
    scannerSummary.opportunity_radar = {
      income: Number((radarCounts.income / radarMax).toFixed(3)),
      neutral: Number((radarCounts.neutral / radarMax).toFixed(3)),
      directional: Number((radarCounts.directional / radarMax).toFixed(3)),
      hedge: Number((radarCounts.hedge / radarMax).toFixed(3)),
    };

    const recentWithCurrent = [
      { data_source: "LIVE", ideas: topIdeas },
      ...((store.history || []).map((row) => ({ ...row, ideas: row?.ideas || row?.top_ideas || [] }))),
    ].filter((row) => String(row?.data_source || "LIVE").toUpperCase() === "LIVE");
    const lookbackRows = recentWithCurrent.slice(0, 5);
    const daysWithTwoPlusIdeas = lookbackRows.filter((row) => Array.isArray(row?.ideas) && row.ideas.length >= 2).length;
    const ideaStreak = {
      today_count: topIdeas.length,
      lookback_days: lookbackRows.length,
      days_with_2plus_ideas: daysWithTwoPlusIdeas,
    };

    const notes = [];
    let emptyStateTier = "quiet";
    let emptyStateHeadline = "No high-quality IV dislocations today.";
    let emptyStateSubhead = "System prefers patience over forcing trades.";
    if (!topIdeas.length) {
      if (marketEvent === "VIX_ONLY_SPIKE") {
        emptyStateTier = "mild_expansion";
        emptyStateHeadline = "VIX moved, but single-name IV repricing is narrow.";
        emptyStateSubhead = "Monitoring nearest setups without forcing trades.";
      } else if (marketEvent === "BROAD_VOL_EXPANSION") {
        emptyStateTier = "building";
        emptyStateHeadline = "Breadth expanded, but setups are still below quality filters.";
        emptyStateSubhead = "Monitoring near-threshold candidates.";
      } else if (Number.isFinite(vix5dPct) && (vix5dPct * 100) > 3) {
        emptyStateTier = "mild_expansion";
        emptyStateHeadline = "Broad volatility expanding.";
        emptyStateSubhead = "Monitoring for single-name IV dislocations.";
      } else {
        emptyStateTier = "quiet";
        emptyStateHeadline = "Low volatility environment.";
        emptyStateSubhead = "System prefers patience.";
      }
      notes.push(emptyStateHeadline);
      notes.push(emptyStateSubhead);
      notes.push("Filters are strict: IV dislocation + liquidity + portfolio safety must all pass.");
    }
    if (fallbackSelected.length) {
      notes.push(
        `Contraction-day fallback added ${fallbackSelected.length} opportunistic idea${fallbackSelected.length === 1 ? "" : "s"} from liquid Tier A/B names.`
      );
    }

    const result = {
      asOf: now,
      generated_at: now,
      data_source: "LIVE",
      fetch_state: "OK",
      version: RECOMMENDER_VERSION,
      ivr_method: IVR_METHOD,
      filters: {
        mode: intent,
        universe: filters.universe || "all",
        strategy_intent: intent,
        risk_mode: riskMode,
        sensitivity_mode: sensitivityMode,
        maxIdeas: MAX_IDEAS,
        minEdgeScore: effectiveEdgeFloor,
        explain: Boolean(filters.explain),
      },
      market_context: {
        ...marketContext,
        market_event_state: marketEvent,
        dispersion_ratio: Number(safeNum(dispersionRatio, 0).toFixed(4)),
        expansion_pct: Number(expansionPct.toFixed(4)),
        contraction_pct: Number(contractionPct.toFixed(4)),
        neutral_pct: Number(neutralPct.toFixed(4)),
        intensity: Number(intensity.toFixed(4)),
        dynamic_idea_threshold: Number(dynamicIdeaThreshold.toFixed(2)),
        contraction_fallback_active: contractionFallbackActive,
        signal_strength: signalStrength,
        iv_expansion_breadth_pct: Number(ivExpansionBreadthPct.toFixed(4)),
        empty_state_tier: emptyStateTier,
        empty_state_headline: emptyStateHeadline,
        empty_state_subhead: emptyStateSubhead,
        vix_thresholds_pct: {
          mild: VIX_MILD_EXPANSION_PCT,
          shock: VIX_SHOCK_EXPANSION_PCT,
          panic: VIX_PANIC_EXPANSION_PCT,
        },
        layered_thresholds: {
          ivr_min: LAYERED_IVR_TRIGGER_MIN,
          ivx_5d_change_min: LAYERED_IV_5D_TRIGGER_MIN,
          iv20_percentile_min: LAYERED_IV20_PERCENTILE_TRIGGER_MIN,
          vix_day_trigger_pct: LAYERED_VIX_DAY_TRIGGER_PCT,
          stock_iv_day_trigger_pct: LAYERED_STOCK_IV_DAY_TRIGGER_PCT,
        },
        sensitivity_mode: sensitivityMode,
        lines: regimeContextLines,
      },
      portfolio_context: {
        status: portfolioContext.status.toUpperCase(),
        bpr_used_pct: portfolioContext.bprUsedPct,
        bp_headroom_pct: Number(Math.max(0, bprCapPct - bprUsedPct).toFixed(4)),
        net_delta: portfolioContext.netDelta,
        risk_mode: String(portfolioContext.riskMode || "normal").toUpperCase(),
      },
      portfolioContext,
      guardrails: {
        limited_mode: limitedMode,
        reason: limitedReason,
      },
      universe: {
        name: filters.universe || "all",
        tickers: universeSymbols,
        counts: {
          scanned: scannerSummary.scanned,
          passedGates: scannerSummary.passed_quality_threshold,
          returned: scannerSummary.returned,
        },
      },
      universe_items: universeRows,
      scanner_summary: scannerSummary,
      idea_streak: ideaStreak,
      signals,
      rejections,
      candidates: preRank,
      ideas: topIdeas,
      top_ideas: topIdeas,
      notes,
      stale: false,
      errors: [],
      hash: stableHash({
        filters: {
          universe: filters.universe || "all",
          intent,
          riskMode,
          sensitivityMode,
          edgeFloor: effectiveEdgeFloor,
        },
        top: topIdeas.map((row) => ({ symbol: row.symbol, strategy: row.strategy, dte: row.dte })),
      }),
    };

    store.latest = result;
    store.history = [result, ...(store.history || [])].slice(0, HISTORY_LIMIT);
    this.writeStore(store);
    return result;
  }

  async generate({ mode, client = null, report = null, filters = {}, force = false }) {
    const normalizedMode = String(mode || "demo").toLowerCase() === "live" ? "live" : "demo";
    const key = stableHash({
      recommender_version: RECOMMENDER_VERSION,
      mode: normalizedMode,
      filters: {
        universe: filters.universe || "all",
        strategy_intent: filters.strategy_intent || "income",
        risk_mode: filters.risk_mode || "normal",
        sensitivity_mode: filters.sensitivity_mode || SENSITIVITY_DEFAULT,
        custom_symbols: (filters.custom_symbols || []).map((s) => String(s || "").toUpperCase()).sort(),
      },
      thresholds: {
        edge_min_score: EDGE_MIN_SCORE,
        ivr_dislocation_min: IVR_DISLOCATION_MIN,
        iv_expansion_score_min: IV_EXPANSION_SCORE_MIN,
        ivr_min: IVR_MIN_FOR_IDEA,
        s_vol_min: S_VOL_MIN,
        s_liq_min: S_LIQ_MIN,
        vix_mild_expansion_pct: VIX_MILD_EXPANSION_PCT,
        contraction_vix_trigger_pct: CONTRACTION_VIX_TRIGGER_PCT,
      },
      report_hash: normalizedMode === "live" ? stableHash({
        status: report?.portfolio?.status || "UNKNOWN",
        bpr: report?.account?.bpr_used_pct_netliq,
        delta: report?.portfolio?.net_beta_weighted_delta,
        net_liq: report?.account?.net_liq_usd,
      }) : "demo",
    });
    const cached = force ? null : this.cache.get(key);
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
