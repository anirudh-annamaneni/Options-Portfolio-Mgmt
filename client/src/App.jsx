import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:8787";
const DEMO_MODE_STORAGE_KEY = "portfolioHealth_demoMode";
const SIGNAL_MODULES_STORAGE_KEY = "portfolioHealth_signalModulesVisible";
const PRIORITY_QUEUE_STORAGE_KEY = "portfolioHealth_priorityQueueVisible";
const NET_LIQ_VISIBILITY_STORAGE_KEY = "portfolioHealth_netLiqVisible";
const LIVE_REFRESH_INTERVAL_MS = 15000;
const MARKET_TAPE_DEFAULT_SYMBOLS = ["SPX", "NDX", "VIX", "GLD", "IBIT"];

function clamp(value, min = 0, max = 1) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function toFinite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function fmtUsd(v, { unknown = "N/A" } = {}) {
  const n = toFinite(v);
  if (n === null) return unknown;
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

function fmtPrice(v, { unknown = "N/A", minDigits = 2, maxDigits = 4 } = {}) {
  const n = toFinite(v);
  if (n === null) return unknown;
  return `$${n.toLocaleString(undefined, {
    minimumFractionDigits: minDigits,
    maximumFractionDigits: maxDigits,
  })}`;
}

function fmtPct(v, { digits = 1, unknown = "N/A" } = {}) {
  const n = toFinite(v);
  if (n === null) return unknown;
  return `${(n * 100).toFixed(digits)}%`;
}

function fmtSigned(value, digits = 2) {
  const n = toFinite(value);
  if (n === null) return "N/A";
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;
}

function stockHoldingTone(row = {}) {
  const unrealizedPnl = toFinite(row?.unrealizedPnl);
  const costBasis = toFinite(row?.costBasis);
  if (unrealizedPnl === null || costBasis === null || costBasis <= 0) {
    return { tone: "neutral", label: "Holding", pct: null };
  }
  const pct = unrealizedPnl / costBasis;
  if (pct > 0.02) return { tone: "good", label: "Green", pct };
  if (pct >= 0.004) return { tone: "warn", label: "Yellow", pct };
  return { tone: "bad", label: "Red", pct };
}

function fmtDayChangePct(value) {
  const n = toFinite(value);
  if (n === null) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function fmtTapeNum(value) {
  const n = toFinite(value);
  if (n === null) return "N/A";
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function tapeTone(value) {
  const n = toFinite(value);
  if (n === null) return "na";
  if (Math.abs(n) < 0.05) return "flat";
  return n > 0 ? "up" : "down";
}

function tapeIntensityClass(value) {
  const n = toFinite(value);
  if (n === null) return "intensity-na";
  const abs = Math.abs(n);
  if (abs >= 3) return "intensity-strong";
  if (abs >= 1.5) return "intensity-medium";
  return "intensity-light";
}

function marketTapeEventTag(symbol, pctChange) {
  const n = toFinite(pctChange);
  if (n === null) return "";
  const normalized = String(symbol || "").toUpperCase();
  if (normalized === "SPX" && Math.abs(n) >= 1.5) return "Market Expansion";
  if (normalized === "GLD" && n <= -3) return "Metal Shock";
  return "";
}

function breadthRegimeLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "BROAD_SHOCK") return "BROAD SHOCK";
  if (key === "BUILDING") return "BUILDING";
  if (key === "CONTRACTION") return "CONTRACTION";
  return "NORMAL";
}

function breadthRegimeTone(value) {
  const key = String(value || "").toUpperCase();
  if (key === "BROAD_SHOCK") return "warn";
  if (key === "BUILDING") return "neutral";
  if (key === "CONTRACTION") return "cool";
  return "calm";
}

function shockIntensityClass(value) {
  const n = toFinite(value);
  if (n === null) return "shock-0";
  const abs = Math.abs(n);
  if (abs >= 0.35) return "shock-4";
  if (abs >= 0.25) return "shock-3";
  if (abs >= 0.18) return "shock-2";
  if (abs >= 0.10) return "shock-1";
  return "shock-0";
}

function shockArrow(value) {
  const n = toFinite(value);
  if (n === null) return "→";
  if (n > 0) return "↑";
  if (n < 0) return "↓";
  return "→";
}

function iv5dTierFromPct(pctValue) {
  const n = toFinite(pctValue);
  if (n === null) return { label: "N/A", key: "na" };
  const abs = Math.abs(n);
  if (abs >= 12) return { label: "EXTREME", key: "extreme" };
  if (abs >= 8) return { label: "HIGH", key: "high" };
  if (abs >= 5) return { label: "ELEVATED", key: "elevated" };
  if (abs >= 3) return { label: "NOTABLE", key: "notable" };
  return { label: "QUIET", key: "quiet" };
}

function signalLevelThreshold(level) {
  const key = String(level || "").toLowerCase();
  if (key === "extreme") return 12;
  if (key === "high") return 8;
  if (key === "elevated") return 5;
  return 0;
}

function regimeFromBreadth(expansionPct, contractionPct, intensity) {
  if (!Number.isFinite(expansionPct) || !Number.isFinite(contractionPct) || !Number.isFinite(intensity)) return "NORMAL";
  if (contractionPct > 0.25 && expansionPct < 0.12) return "CONTRACTION";
  if (expansionPct > 0.30 && intensity > 1.3) return "BROAD_SHOCK";
  if ((expansionPct >= 0.18 && expansionPct <= 0.30) || (intensity >= 0.9 && intensity <= 1.3)) return "BUILDING";
  return "NORMAL";
}

function liquidityRank(tier) {
  const key = String(tier || "").toUpperCase();
  if (key === "A") return 0;
  if (key === "B") return 1;
  if (key === "C") return 2;
  return 3;
}

function fmtClock(value) {
  if (!value) return "N/A";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "N/A";
  return d.toLocaleTimeString();
}

function formatGuardrailValue(value, unit) {
  const n = toFinite(value);
  if (n === null) return "N/A";
  if (unit === "$") return fmtUsd(n);
  if (unit === "%") return fmtPct(n);
  if (unit === "days") return `${Math.round(n)}`;
  return n.toFixed(2).replace(/\.00$/, "");
}

function formatGuardrailTarget(target, unit) {
  if (!target || typeof target !== "object") return "N/A";
  if (target.range?.min !== undefined && target.range?.max !== undefined) {
    return `${formatGuardrailValue(target.range.min, unit)} to ${formatGuardrailValue(target.range.max, unit)}`;
  }
  if (target.min !== undefined && target.max !== undefined) {
    return `${formatGuardrailValue(target.min, unit)} to ${formatGuardrailValue(target.max, unit)}`;
  }
  if (target.max !== undefined) return `Max ${formatGuardrailValue(target.max, unit)}`;
  if (target.min !== undefined) return `Min ${formatGuardrailValue(target.min, unit)}`;
  return "N/A";
}

function summarizeError(errorText, max = 180) {
  const text = String(errorText || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function splitChecklistText(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  return text
    .split(/\s*[•]\s*|\s*;\s*/g)
    .map((part) => part.trim())
    .filter(Boolean);
}

function barPct(value, cap) {
  if (!Number.isFinite(value) || !Number.isFinite(cap) || cap <= 0) return 0;
  return Math.max(0, Math.min(100, (value / cap) * 100));
}

function tierFromTickerStatus(status) {
  const normalized = String(status || "").toUpperCase();
  if (normalized === "RED") return "RED";
  if (normalized === "ORANGE" || normalized === "YELLOW") return "YELLOW";
  return "GREEN";
}

function tierFromPositionItems(items = [], fallbackStatus = "GREEN") {
  const list = Array.isArray(items) ? items : [];
  let hasYellow = false;
  for (const item of list) {
    const tier = String(item?.tier || "").toUpperCase();
    const severity = String(item?.severity_tier || item?.severity || "").toUpperCase();
    if (tier === "ACT_NOW" || severity === "CRITICAL" || severity === "HIGH") return "RED";
    if (tier === "PREPARE" || severity === "MEDIUM") hasYellow = true;
  }
  if (hasYellow) return "YELLOW";
  return tierFromTickerStatus(fallbackStatus);
}

function toneFromStatus(status) {
  const s = String(status || "").toUpperCase();
  if (s === "RED") return "bad";
  if (s === "ORANGE" || s === "YELLOW") return "warn";
  return "good";
}

function gammaLevel(position) {
  const dte = Number(position?.dte || 999);
  const touch = Number(position?.touch_probability || 0);
  if (dte <= 21 || touch >= 0.65) return "High";
  if (dte <= 30 || touch >= 0.55) return "Moderate";
  return "Low";
}

function primarySignalByTier({ tier, position, profitPct, shortDeltaActNow = 0.35, shortDeltaWatch = 0.3 }) {
  const shortDelta = Number(position?.short_strike_abs_delta_max || 0);
  const dte = Number(position?.dte || 999);
  const touch = Number(position?.touch_probability || 0);

  if (tier === "RED") {
    if (dte <= 21) {
      return {
        title: "DTE Below Rule (21)",
        value: `DTE ${dte}`,
      };
    }
    if (shortDelta > shortDeltaActNow) {
      return {
        title: "Short Delta Above Rule",
        value: `${shortDelta.toFixed(2)} above ${shortDeltaActNow.toFixed(2)} limit`,
      };
    }
    return {
      title: "Risk Breach",
      value: `Touch ${fmtPct(touch)} requires intervention`,
    };
  }

  if (tier === "YELLOW") {
    if (shortDelta >= shortDeltaWatch) {
      return {
        title: "Short Delta Rising",
        value: `${shortDelta.toFixed(2)} approaching ${shortDeltaActNow.toFixed(2)} limit`,
      };
    }
    return {
      title: "Risk Near Threshold",
      value: `Touch ${fmtPct(touch)} and DTE ${dte}`,
    };
  }

  return {
    title: "On Plan",
    value: `Profit: ${fmtPct(profitPct)}`,
  };
}

function decisionByTier({ tier, isProfitLockCandidate }) {
  if (tier === "RED") return "Roll or close position immediately.";
  if (tier === "YELLOW") return "Monitor delta drift and prepare adjustment.";
  if (isProfitLockCandidate) return "On plan. Profit rule triggered.";
  return "On plan. No adjustment required.";
}

function actionButtonByTier({ tier, isProfitLockCandidate }) {
  if (tier === "RED") return { label: "ADJUST POSITION", tone: "danger" };
  if (tier === "YELLOW") return { label: "PREPARE ADJUSTMENT", tone: "warning" };
  if (isProfitLockCandidate) return { label: "LOCK PROFIT", tone: "primary" };
  return { label: "HOLD POSITION", tone: "neutral" };
}

function statusCopy(status) {
  if (status === "fail") return "Over limit";
  if (status === "watch") return "Approaching limit";
  if (status === "na") return "Not available";
  return "Within limit";
}

function severityClass(severity) {
  const s = String(severity || "").toUpperCase();
  if (s === "CRITICAL") return "critical";
  if (s === "HIGH") return "high";
  if (s === "MEDIUM") return "medium";
  if (s === "LOW") return "low";
  return "info";
}

function formatStrategyLabel(value) {
  const text = String(value || "").trim();
  if (!text) return "Strategy";
  return text
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

function optionPositionLabel(position = {}) {
  const structure = String(position?.structure || "").toLowerCase();
  const structureMap = {
    covered_call: "COVERED CALL",
    jade_lizard: "JADE LIZARD",
    earnings_iv_crush: "EARNINGS IV CRUSH",
    short_put: "SHORT PUT",
    short_call: "SHORT CALL",
    long_put: "LONG PUT",
    long_call: "LONG CALL",
    short_strangle: "SHORT STRANGLE",
    long_strangle: "LONG STRANGLE",
    iron_condor: "IRON CONDOR",
    put_credit_spread: "PUT CREDIT SPREAD",
    put_debit_spread: "PUT DEBIT SPREAD",
    call_credit_spread: "CALL CREDIT SPREAD",
    call_debit_spread: "CALL DEBIT SPREAD",
    spread: "SPREAD",
  };
  if (structureMap[structure]) return structureMap[structure];

  const direction = String(position?.quantity_direction || "").toUpperCase();
  const optionType = String(position?.option_type || "").toUpperCase();
  if ((direction === "SHORT" || direction === "LONG") && (optionType === "PUT" || optionType === "CALL")) {
    return `${direction} ${optionType}`;
  }
  return formatStrategyLabel(structure || "option").toUpperCase();
}

function isOptionPosition(position = {}) {
  const structure = String(position?.structure || "").trim().toLowerCase();
  if (!structure || structure === "equity") return false;
  if (
    structure.includes("strangle") ||
    structure.includes("condor") ||
    structure.includes("spread") ||
    structure.includes("put") ||
    structure.includes("call") ||
    structure.includes("lizard") ||
    structure.includes("crush") ||
    structure === "option"
  ) {
    return true;
  }
  const optionType = String(position?.option_type || "").trim().toUpperCase();
  if (optionType === "PUT" || optionType === "CALL") return true;
  return toFinite(position?.strike) !== null;
}

function earningsIndicatorLabel(position = {}) {
  if (!position || !position.has_earnings_before_expiry) return "";
  const days = toFinite(position.days_to_earnings);
  if (days === null) return "Earnings";
  return `Earnings ${Math.max(0, Math.round(days))}D`;
}

function tierFromManagementState(state) {
  const normalized = String(state || "").toUpperCase();
  if (normalized === "RED_ADJUST") return "RED";
  if (normalized === "AMBER_MONITOR") return "YELLOW";
  if (normalized === "NO_DATA") return "GREY";
  if (normalized === "GREEN_ON_PLAN") return "GREEN";
  return null;
}

function managementBadgeLabel(position = {}, fallbackTier = "GREEN") {
  const normalized = String(position?.management_state || "").toUpperCase();
  if (normalized === "RED_ADJUST") return "Adjust";
  if (normalized === "AMBER_MONITOR") return "Monitor";
  if (normalized === "NO_DATA") return "No data available";
  if (normalized === "GREEN_ON_PLAN") return "On plan";
  if (fallbackTier === "RED") return "Adjust";
  if (fallbackTier === "YELLOW") return "Monitor";
  if (fallbackTier === "GREY") return "No data available";
  return "On plan";
}

function toExpiryKey(value) {
  const text = String(value || "").trim();
  if (!text) return "UNKNOWN";
  if (text.length >= 10) return text.slice(0, 10);
  return text;
}

function severityRank(items = []) {
  const rankMap = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, INFO: 1 };
  return items.reduce((max, item) => {
    const severity = String(item?.severity_tier || item?.severity || "").toUpperCase();
    return Math.max(max, rankMap[severity] || 0);
  }, 0);
}


function dailyActionTone(status, verdict) {
  const normalizedStatus = String(status || "").toUpperCase();
  const normalizedVerdict = String(verdict || "").toUpperCase();
  if (normalizedStatus === "RED" || normalizedVerdict.includes("WARNING")) return "red";
  if (normalizedStatus === "YELLOW" || normalizedVerdict.includes("CLOSE") || normalizedVerdict.includes("MANAGE") || normalizedVerdict.includes("ADJUST") || normalizedVerdict.includes("REDUCE")) return "yellow";
  if (normalizedStatus === "GREY" || normalizedVerdict.includes("DATA")) return "grey";
  return "green";
}

function dailyActionShortLabel(verdict, fallback) {
  const normalized = String(verdict || "").toUpperCase();
  if (normalized === "CLOSE_50_PROFIT") return "Close 50%";
  if (normalized === "MANAGE_21_DTE") return "21 DTE";
  if (normalized === "ADJUST_TESTED_SIDE") return "Adjust side";
  if (normalized === "REDUCE_RISK") return "Reduce risk";
  if (normalized === "WARNING_RISK_LIMITS") return "Risk limit";
  if (normalized === "DATA_UNAVAILABLE") return "No data";
  if (normalized === "EXPIRED_OR_CLOSED") return "Reconcile";
  if (normalized === "AVOID_ACTION") return "Hold";
  return fallback || "Hold";
}

function closeWinnerRank(status) {
  const rankMap = { NONE: 0, INFO: 1, SUGGEST_CLOSE: 2, STRONG_CLOSE: 3 };
  return rankMap[String(status || "NONE").toUpperCase()] || 0;
}

function closeWinnerBadgeCopy(status) {
  const normalized = String(status || "NONE").toUpperCase();
  if (normalized === "STRONG_CLOSE") return "Close Winner · Strong";
  if (normalized === "SUGGEST_CLOSE") return "Close Winner";
  if (normalized === "INFO") return "Winner FYI";
  return "";
}

function capitalEfficiencyNormalizeTier(value, fallbackGrade = null) {
  const explicitTier = String(value || "").toUpperCase();
  if (["ELITE", "EFFICIENT", "NEUTRAL", "MONITOR", "REVIEW", "N_A", "DEAD_CAPITAL", "HIGH_RISK_LOW_REWARD"].includes(explicitTier)) {
    return explicitTier === "OK" ? "NEUTRAL" : explicitTier;
  }
  if (explicitTier === "OK") return "NEUTRAL";
  const normalizedGrade = String(fallbackGrade || "").toUpperCase();
  if (normalizedGrade === "EFFICIENT") return "EFFICIENT";
  if (normalizedGrade === "DEAD_CAPITAL") return "DEAD_CAPITAL";
  if (normalizedGrade === "HIGH_RISK_LOW_REWARD") return "HIGH_RISK_LOW_REWARD";
  if (normalizedGrade === "REVIEW") return "REVIEW";
  if (normalizedGrade === "N_A") return "N_A";
  return "NEUTRAL";
}

function capitalEfficiencyGradeLabel(value, fallbackGrade = null) {
  const tier = capitalEfficiencyNormalizeTier(value, fallbackGrade);
  if (tier === "ELITE") return "Elite";
  if (tier === "EFFICIENT") return "Efficient";
  if (tier === "NEUTRAL") return "Neutral";
  if (tier === "MONITOR") return "Monitor";
  if (tier === "REVIEW") return "Review";
  if (tier === "DEAD_CAPITAL") return "Dead capital";
  if (tier === "HIGH_RISK_LOW_REWARD") return "High risk / low reward";
  if (tier === "N_A") return "N/A";
  return "Neutral";
}

function capitalEfficiencyGradeTone(value, fallbackGrade = null) {
  const tier = capitalEfficiencyNormalizeTier(value, fallbackGrade);
  if (tier === "ELITE" || tier === "EFFICIENT") return "good";
  if (tier === "DEAD_CAPITAL") return "dead";
  if (tier === "HIGH_RISK_LOW_REWARD") return "bad";
  if (tier === "MONITOR") return "monitor";
  if (tier === "REVIEW") return "review";
  return "neutral";
}

function capitalEfficiencyHeatMeta(scoreRaw) {
  const score = toFinite(scoreRaw);
  if (score === null) return { bucket: "neutral", label: "N/A" };
  const safeScore = Math.max(0, Math.min(100, score));
  if (safeScore >= 75) return { bucket: "strong", label: "Elite" };
  if (safeScore >= 65) return { bucket: "good", label: "Efficient" };
  if (safeScore >= 50) return { bucket: "neutral", label: "Neutral" };
  if (safeScore >= 35) return { bucket: "amber", label: "Monitor" };
  return { bucket: "risk", label: "High risk / low reward" };
}

function capitalEfficiencyHeatOpacity(scoreRaw) {
  const score = toFinite(scoreRaw);
  const safeScore = score === null ? 0 : Math.max(0, Math.min(100, score));
  return 0.08 + (0.18 * (safeScore / 100));
}

function median(values = []) {
  const nums = values
    .map((value) => toFinite(value))
    .filter((value) => value !== null)
    .sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  if (nums.length % 2 === 1) return nums[mid];
  return (nums[mid - 1] + nums[mid]) / 2;
}

function normalizeIvForExpectedMove(raw) {
  const n = toFinite(raw);
  if (n === null || n <= 0) return null;
  if (n > 2) return n / 100;
  return n;
}

function hasActionableRiskItems(items = []) {
  return (Array.isArray(items) ? items : []).some((item) => {
    const tier = String(item?.tier || "").toUpperCase();
    const severity = String(item?.severity_tier || item?.severity || "").toUpperCase();
    return tier === "ACT_NOW" || tier === "PREPARE" || severity === "CRITICAL" || severity === "HIGH" || severity === "MEDIUM";
  });
}

function hasTimeSensitivePositionTrigger(position = {}, options = {}) {
  const dte = toFinite(position?.dte);
  const touch = toFinite(position?.touch_probability);
  const shortDelta = toFinite(position?.short_strike_abs_delta_max);
  const coverageMin = toFinite(position?.expected_move_coverage_min);
  const hasEarningsSoon = Boolean(options?.hasEarningsSoon);
  return (
    (dte !== null && dte <= 21) ||
    (touch !== null && touch >= 0.5) ||
    (shortDelta !== null && shortDelta >= 0.35) ||
    (coverageMin !== null && coverageMin < 1.05) ||
    hasEarningsSoon
  );
}

function enforceActionableTier(rawTier, position = {}, options = {}) {
  const tier = String(rawTier || "GREEN").toUpperCase();
  if (tier !== "RED") return tier;
  const actionable = hasActionableRiskItems(position?.items);
  const timeSensitive = hasTimeSensitivePositionTrigger(position, options);
  return actionable && timeSensitive ? "RED" : "YELLOW";
}

function mergeCloseWinnerSignals(legs = []) {
  const signals = legs
    .map((leg) => leg?.close_winner_signal)
    .filter((signal) => signal && typeof signal === "object");
  if (!signals.length) return null;
  const ranked = [...signals].sort((a, b) => {
    const statusDiff = closeWinnerRank(b?.status) - closeWinnerRank(a?.status);
    if (statusDiff !== 0) return statusDiff;
    return (toFinite(b?.score) ?? 0) - (toFinite(a?.score) ?? 0);
  });
  return ranked[0] || null;
}

function inferCombinedStructureFromLegs(legs = []) {
  const shortsCall = legs.filter((l) => String(l.quantity_direction || "").toUpperCase() === "SHORT" && String(l.option_type || "").toUpperCase() === "CALL");
  const shortsPut = legs.filter((l) => String(l.quantity_direction || "").toUpperCase() === "SHORT" && String(l.option_type || "").toUpperCase() === "PUT");
  const longsCall = legs.filter((l) => String(l.quantity_direction || "").toUpperCase() === "LONG" && String(l.option_type || "").toUpperCase() === "CALL");
  const longsPut = legs.filter((l) => String(l.quantity_direction || "").toUpperCase() === "LONG" && String(l.option_type || "").toUpperCase() === "PUT");

  if (shortsCall.length && shortsPut.length && longsCall.length && longsPut.length) return "iron_condor";
  if (shortsCall.length && shortsPut.length) return "short_strangle";
  if (longsCall.length && longsPut.length) return "long_strangle";

  if (shortsPut.length && longsPut.length && !shortsCall.length && !longsCall.length) {
    const maxShortPut = Math.max(...shortsPut.map((l) => toFinite(l.strike) ?? -Infinity));
    const minLongPut = Math.min(...longsPut.map((l) => toFinite(l.strike) ?? Infinity));
    return Number.isFinite(maxShortPut) && Number.isFinite(minLongPut) && maxShortPut > minLongPut
      ? "put_credit_spread"
      : "put_debit_spread";
  }

  if (shortsCall.length && longsCall.length && !shortsPut.length && !longsPut.length) {
    const minShortCall = Math.min(...shortsCall.map((l) => toFinite(l.strike) ?? Infinity));
    const maxLongCall = Math.max(...longsCall.map((l) => toFinite(l.strike) ?? -Infinity));
    return Number.isFinite(minShortCall) && Number.isFinite(maxLongCall) && minShortCall < maxLongCall
      ? "call_credit_spread"
      : "call_debit_spread";
  }

  if (shortsPut.length && !shortsCall.length && !longsCall.length && !longsPut.length) return "short_put";
  if (shortsCall.length && !shortsPut.length && !longsCall.length && !longsPut.length) return "short_call";
  if (longsPut.length && !shortsPut.length && !shortsCall.length && !longsCall.length) return "long_put";
  if (longsCall.length && !shortsCall.length && !shortsPut.length && !longsPut.length) return "long_call";

  return String(legs[0]?.structure || "spread").toLowerCase();
}

function combineTickerPositionsByExpiry(positions = []) {
  if (!Array.isArray(positions) || positions.length === 0) return [];
  const grouped = new Map();
  for (const leg of positions) {
    const key = toExpiryKey(leg.expiration_date || leg.expiration_cycle);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(leg);
  }

  const combined = [];
  for (const [expiryKey, legs] of grouped.entries()) {
    const template = legs[0] || {};
    const structure = inferCombinedStructureFromLegs(legs);
    const allItems = legs.flatMap((leg) => (Array.isArray(leg.items) ? leg.items : []));
    const dedupedItems = Array.from(
      new Map(
        allItems.map((item) => [
          `${String(item?.rule_id || "")}|${String(item?.message || "")}|${String(item?.position_id || "")}`,
          item,
        ])
      ).values()
    );
    const finiteTouches = legs.map((l) => toFinite(l.touch_probability)).filter((v) => v !== null);
    const finiteShortDeltas = legs.map((l) => toFinite(l.short_strike_abs_delta_max)).filter((v) => v !== null);
    const finiteDtes = legs.map((l) => toFinite(l.dte)).filter((v) => v !== null);
    const finiteEarningsDays = legs
      .map((l) => toFinite(l.days_to_earnings))
      .filter((v) => v !== null && v >= 0);
    const hasEarningsBeforeExpiry = legs.some((l) => Boolean(l.has_earnings_before_expiry));

    const shortPutStrikes = legs
      .filter((l) => String(l.quantity_direction || "").toUpperCase() === "SHORT" && String(l.option_type || "").toUpperCase() === "PUT")
      .map((l) => toFinite(l.strike))
      .filter((v) => v !== null)
      .sort((a, b) => a - b);
    const shortCallStrikes = legs
      .filter((l) => String(l.quantity_direction || "").toUpperCase() === "SHORT" && String(l.option_type || "").toUpperCase() === "CALL")
      .map((l) => toFinite(l.strike))
      .filter((v) => v !== null)
      .sort((a, b) => a - b);
    const strikeParts = [];
    const shortPutStrike = shortPutStrikes.length ? shortPutStrikes[shortPutStrikes.length - 1] : null;
    const shortCallStrike = shortCallStrikes.length ? shortCallStrikes[0] : null;
    if (shortPutStrikes.length) {
      strikeParts.push(`$${shortPutStrike.toFixed(shortPutStrike >= 100 ? 0 : 2)}P`);
    }
    if (shortCallStrikes.length) strikeParts.push(`$${shortCallStrike.toFixed(shortCallStrike >= 100 ? 0 : 2)}C`);
    const strategyStrikeLabel = strikeParts.join(" / ");

    const underlyingValues = legs
      .map((l) => toFinite(l.live_underlying_price))
      .filter((v) => v !== null && v > 0);
    const expectedMoveValues = legs
      .map((l) => toFinite(l.expected_move))
      .filter((v) => v !== null && v > 0);
    const dteForExpectedMove = finiteDtes.length ? Math.min(...finiteDtes) : null;
    const ivCandidates = legs
      .map((l) => normalizeIvForExpectedMove(
        l.implied_volatility
        ?? l.iv_current
        ?? l.ivx
        ?? l.implied_volatility_index
        ?? l.iv
        ?? l.atm_iv
      ))
      .filter((v) => v !== null && v > 0);
    const underlyingPrice = underlyingValues.length ? underlyingValues[0] : null;
    const expectedMoveAbs = expectedMoveValues.length
      ? Math.max(...expectedMoveValues)
      : (underlyingPrice !== null && dteForExpectedMove !== null && ivCandidates.length
        ? underlyingPrice * ivCandidates[0] * Math.sqrt(Math.max(dteForExpectedMove, 1) / 365)
        : null);
    const expectedMovePct = underlyingPrice && expectedMoveAbs ? expectedMoveAbs / underlyingPrice : null;
    const putDistancePct = underlyingPrice && shortPutStrike !== null
      ? Math.max(0, (underlyingPrice - shortPutStrike) / underlyingPrice)
      : null;
    const callDistancePct = underlyingPrice && shortCallStrike !== null
      ? Math.max(0, (shortCallStrike - underlyingPrice) / underlyingPrice)
      : null;
    const coveragePut = expectedMovePct && putDistancePct !== null
      ? putDistancePct / expectedMovePct
      : null;
    const coverageCall = expectedMovePct && callDistancePct !== null
      ? callDistancePct / expectedMovePct
      : null;
    const coverageCandidates = [coveragePut, coverageCall].filter((v) => v !== null && Number.isFinite(v));
    const coverageMin = coverageCandidates.length ? Math.min(...coverageCandidates) : null;

    const greekSources = new Set(legs.map((l) => String(l.greeks_source || "").trim()).filter(Boolean));
    const dxlinkPresent = [...greekSources].some((value) => value.toLowerCase().includes("dxlink"));
    const closeWinnerSignal = mergeCloseWinnerSignals(legs);

    combined.push({
      ...template,
      structure,
      strategy_strike_label: strategyStrikeLabel || null,
      expiration_cycle: expiryKey,
      expiration_date: template.expiration_date || expiryKey,
      dte: finiteDtes.length ? Math.min(...finiteDtes) : template.dte,
      days_to_earnings: finiteEarningsDays.length ? Math.min(...finiteEarningsDays) : template.days_to_earnings,
      has_earnings_before_expiry: hasEarningsBeforeExpiry,
      touch_probability: finiteTouches.length ? Math.max(...finiteTouches) : template.touch_probability,
      short_strike_abs_delta_max: finiteShortDeltas.length ? Math.max(...finiteShortDeltas) : template.short_strike_abs_delta_max,
      delta_exposure: legs.reduce((sum, leg) => sum + (toFinite(leg.delta_exposure ?? leg.delta) ?? 0), 0),
      theta_exposure: legs.reduce((sum, leg) => sum + (toFinite(leg.theta_exposure ?? leg.theta) ?? 0), 0),
      gamma_exposure: legs.reduce((sum, leg) => sum + (toFinite(leg.gamma_exposure ?? leg.gamma) ?? 0), 0),
      short_put_strike: shortPutStrike,
      short_call_strike: shortCallStrike,
      live_underlying_price: underlyingPrice,
      expected_move_abs: expectedMoveAbs,
      expected_move_pct: expectedMovePct,
      put_distance_pct: putDistancePct,
      call_distance_pct: callDistancePct,
      expected_move_coverage_put: coveragePut,
      expected_move_coverage_call: coverageCall,
      expected_move_coverage_min: coverageMin,
      greeks_source: dxlinkPresent ? "dxlink_greeks" : [...greekSources][0] || "",
      leg_count: legs.length,
      contract_symbol: `${legs.length} leg${legs.length === 1 ? "" : "s"}`,
      close_winner_signal: closeWinnerSignal,
      items: dedupedItems,
      _severity_rank: severityRank(dedupedItems),
    });
  }

  return combined.sort((a, b) => {
    if (b._severity_rank !== a._severity_rank) return b._severity_rank - a._severity_rank;
    const touchA = toFinite(a.touch_probability) ?? -1;
    const touchB = toFinite(b.touch_probability) ?? -1;
    if (touchB !== touchA) return touchB - touchA;
    const dteA = toFinite(a.dte) ?? Number.POSITIVE_INFINITY;
    const dteB = toFinite(b.dte) ?? Number.POSITIVE_INFINITY;
    return dteA - dteB;
  });
}

function selectTickerDisplayPosition(positions = []) {
  const combined = combineTickerPositionsByExpiry(positions);
  return combined[0] || null;
}

function confidenceCopy(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "high") return "Confidence: High";
  if (normalized === "strong") return "Confidence: High";
  if (normalized === "medium" || normalized === "med" || normalized === "moderate") return "Confidence: Moderate";
  if (normalized === "low" || normalized === "opportunistic") return "Confidence: Opportunistic";
  return "Confidence: Moderate";
}

function ideaEdgeTier(score, explicitTier) {
  const tier = String(explicitTier || "").toUpperCase();
  if (tier === "PREMIUM" || tier === "STRONG" || tier === "MODERATE") return tier.toLowerCase();
  const n = toFinite(score);
  if (n === null) return "moderate";
  if (n >= 80) return "premium";
  if (n >= 70) return "strong";
  return "moderate";
}

function deltaChipDelta(postFill, key) {
  const before = toFinite(postFill?.before?.[key]);
  const after = toFinite(postFill?.after?.[key]);
  if (before === null || after === null) return null;
  return after - before;
}

export default function App() {
  const [data, setData] = useState(null);
  const [marketTape, setMarketTape] = useState(null);
  const [marketTapeLoading, setMarketTapeLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [demoMode, setDemoMode] = useState(() => {
    try {
      const raw = window.localStorage.getItem(DEMO_MODE_STORAGE_KEY);
      if (raw === null) return true;
      return raw === "true";
    } catch {
      return true;
    }
  });
  const [showSignalModules, setShowSignalModules] = useState(() => {
    try {
      const raw = window.localStorage.getItem(SIGNAL_MODULES_STORAGE_KEY);
      if (raw === null) return false;
      return raw === "true";
    } catch {
      return false;
    }
  });
  const [showPriorityQueue, setShowPriorityQueue] = useState(() => {
    try {
      const raw = window.localStorage.getItem(PRIORITY_QUEUE_STORAGE_KEY);
      if (raw === null) return false;
      return raw === "true";
    } catch {
      return false;
    }
  });
  const [showNetLiquidity, setShowNetLiquidity] = useState(() => {
    try {
      const raw = window.localStorage.getItem(NET_LIQ_VISIBILITY_STORAGE_KEY);
      if (raw === null) return true;
      return raw === "true";
    } catch {
      return true;
    }
  });
  const [error, setError] = useState("");
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [marketTapeError, setMarketTapeError] = useState("");
  const [pendingRefreshing, setPendingRefreshing] = useState(false);
  const [ideasLoading, setIdeasLoading] = useState(true);
  const [ideasRefreshing, setIdeasRefreshing] = useState(false);
  const [ideasData, setIdeasData] = useState(null);
  const [ideasError, setIdeasError] = useState("");
  const [ideasUniverse, setIdeasUniverse] = useState("all");
  const [ideasIntent, setIdeasIntent] = useState("income");
  const [breadthLoading, setBreadthLoading] = useState(true);
  const [breadthRefreshing, setBreadthRefreshing] = useState(false);
  const [breadthData, setBreadthData] = useState(null);
  const [breadthError, setBreadthError] = useState("");
  const [breadthTier, setBreadthTier] = useState("A+B");
  const [breadthIncludeC, setBreadthIncludeC] = useState(false);
  const [breadthGroup, setBreadthGroup] = useState("all");
  const [breadthHideQuiet, setBreadthHideQuiet] = useState(true);
  const [breadthSignalLevel, setBreadthSignalLevel] = useState("elevated");
  const [breadthSort, setBreadthSort] = useState("shock");
  const [breadthShowAll, setBreadthShowAll] = useState(false);
  const [breadthHideEarnings, setBreadthHideEarnings] = useState(true);
  const [expandedBreadthSymbol, setExpandedBreadthSymbol] = useState("");
  const [expandedIdeaId, setExpandedIdeaId] = useState("");
  const [showIdeasExplain, setShowIdeasExplain] = useState(false);
  const [showRiskContextDetails, setShowRiskContextDetails] = useState(false);
  const [showPortfolioStatusDetails, setShowPortfolioStatusDetails] = useState(false);
  const [openGuardrailId, setOpenGuardrailId] = useState("");
  const [showGuardrailBreakdown, setShowGuardrailBreakdown] = useState(false);
  const [showGuardrailsSection, setShowGuardrailsSection] = useState(false);
  const [showMaintenanceLane, setShowMaintenanceLane] = useState(false);
  const [smtpHealth, setSmtpHealth] = useState({
    status: "FAIL",
    last_error: "",
    last_checked_at: null,
    recipient: "anirudh.annamaneni1@gmail.com",
  });
  const [smtpTesting, setSmtpTesting] = useState(false);
  const [harvestActionBusy, setHarvestActionBusy] = useState({});
  const [positionActionBusy, setPositionActionBusy] = useState({});
  const [closingPreviews, setClosingPreviews] = useState({});
  const [reviewFilter, setReviewFilter] = useState("all");
  const [capitalEfficiencySort, setCapitalEfficiencySort] = useState("best");
  const [hideNeutralEfficiency, setHideNeutralEfficiency] = useState(false);
  const [hideReviewEfficiency, setHideReviewEfficiency] = useState(false);
  const [openPositionFilter, setOpenPositionFilter] = useState("all");
  const [expandedOpenPositionRows, setExpandedOpenPositionRows] = useState({});
  const [capitalEfficiencyFilter, setCapitalEfficiencyFilter] = useState("all");
  const latestReportVersionRef = useRef(0);
  const latestBundleIdRef = useRef("");
  const openPositionsSectionRef = useRef(null);
  const capitalEfficiencySectionRef = useRef(null);

  const modeParam = demoMode ? "demo" : "live";

  const applyIncomingReport = useCallback((payload) => {
    const wrappedReport = payload?.report && typeof payload.report === "object" ? payload.report : payload;
    if (!wrappedReport || typeof wrappedReport !== "object") return;
    const incomingMode = String(payload?.mode || wrappedReport?.meta?.mode || modeParam).toLowerCase();
    if (incomingMode !== modeParam) return;
    const incomingVersion = Number(payload?.report_version ?? wrappedReport.report_version ?? 0);
    const incomingBundleId = String(payload?.bundle_id ?? wrappedReport.bundle_id ?? "");
    if (incomingVersion && incomingVersion < latestReportVersionRef.current) return;
    if (
      incomingVersion &&
      incomingVersion === latestReportVersionRef.current &&
      latestBundleIdRef.current &&
      incomingBundleId &&
      incomingBundleId !== latestBundleIdRef.current
    ) {
      return;
    }
    if (incomingVersion) latestReportVersionRef.current = incomingVersion;
    if (incomingBundleId) latestBundleIdRef.current = incomingBundleId;
    setData(wrappedReport);
    setError(wrappedReport.error || wrappedReport?.errors?.[0] || "");
  }, [modeParam]);

  const exportDebugReport = useCallback(() => {
    if (!data) return;
    const evaluationId = data.evaluation_id || "latest";
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `portfolio-report-${evaluationId}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }, [data]);

  const loadReport = useCallback(async ({ showRefreshing = false } = {}) => {
    if (showRefreshing) setRefreshing(true);
    try {
      const resp = await fetch(`${API_BASE}/api/report?mode=${modeParam}`);
      if (!resp.ok) throw new Error(`Request failed (${resp.status})`);
      const json = await resp.json();
      applyIncomingReport(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch report");
    } finally {
      setLoading(false);
      if (showRefreshing) setRefreshing(false);
    }
  }, [applyIncomingReport, modeParam]);

  const loadSmtpHealth = useCallback(async () => {
    try {
      const resp = await fetch(`${API_BASE}/api/alerts/email/status`);
      if (!resp.ok) throw new Error(`Request failed (${resp.status})`);
      const json = await resp.json();
      setSmtpHealth({
        status: String(json?.status || "FAIL").toUpperCase(),
        last_error: String(json?.last_error || ""),
        last_checked_at: json?.last_checked_at || null,
        recipient: json?.recipient || "anirudh.annamaneni1@gmail.com",
      });
    } catch (err) {
      setSmtpHealth((prev) => ({
        ...prev,
        status: "FAIL",
        last_error: err instanceof Error ? err.message : "Failed to load SMTP status",
      }));
    }
  }, []);

  const runSmtpTest = useCallback(async () => {
    setSmtpTesting(true);
    try {
      const resp = await fetch(`${API_BASE}/api/alerts/email/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: "anirudh.annamaneni1@gmail.com" }),
      });
      if (!resp.ok) throw new Error(`Request failed (${resp.status})`);
      const json = await resp.json();
      setSmtpHealth({
        status: String(json?.status || "FAIL").toUpperCase(),
        last_error: String(json?.last_error || ""),
        last_checked_at: json?.last_checked_at || null,
        recipient: json?.recipient || "anirudh.annamaneni1@gmail.com",
      });
      if (!json?.ok) {
        setError(String(json?.message || json?.last_error || "SMTP test failed"));
      }
    } catch (err) {
      setSmtpHealth((prev) => ({
        ...prev,
        status: "FAIL",
        last_error: err instanceof Error ? err.message : "SMTP test failed",
      }));
      setError(err instanceof Error ? err.message : "SMTP test failed");
    } finally {
      setSmtpTesting(false);
    }
  }, []);

  const runCloseWinnerAction = useCallback(async (positionKey, action) => {
    if (!positionKey) return;
    const busyKey = `${positionKey}:${action}`;
    setHarvestActionBusy((prev) => ({ ...prev, [busyKey]: true }));
    try {
      const resp = await fetch(`${API_BASE}/api/positions/close-winner/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          position_key: positionKey,
          action,
          cycle_key: data?.bundle_id || "",
        }),
      });
      if (!resp.ok) throw new Error(`Request failed (${resp.status})`);
      await loadReport({ showRefreshing: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update close-winner action");
    } finally {
      setHarvestActionBusy((prev) => {
        const next = { ...prev };
        delete next[busyKey];
        return next;
      });
    }
  }, [data?.bundle_id, loadReport]);

  const requestClosingPreview = async (item) => {
    const key = item.positionKey;
    setClosingPreviews(prev => ({...prev,[key]:{status:"LOADING"}}));
    try {
      const response = await fetch(API_BASE + '/api/position-management/preview', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({positionKey:key})});
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Preview unavailable');
      setClosingPreviews(prev => ({...prev,[key]:payload}));
    } catch (error) { setClosingPreviews(prev => ({...prev,[key]:{status:'UNAVAILABLE',error:error.message}})); }
  };

  const runPositionManagementAction = useCallback(async (item, actionType) => {
    const positionKey = item?.positionKey;
    if (!positionKey) return;
    if (actionType === "CLOSED") {
      const ok = window.confirm(`Confirm you already closed ${item?.symbol || "this position"} at your broker. Record that completed close in app history? No order will be submitted.`);
      if (!ok) return;
    }
    const busyKey = `${positionKey}:${actionType}`;
    setPositionActionBusy((prev) => ({ ...prev, [busyKey]: true }));
    try {
      const now = new Date();
      const noteByAction = {
        IGNORED: "Acknowledged from Daily Action Items.",
        SNOOZED: "Snoozed from Daily Action Items for 24 hours.",
        CLOSED: "Manually marked closed from Daily Action Items.",
      };
      const body = {
        positionKey,
        actionType: actionType === "CLOSED" ? "CLOSE_REPORTED" : actionType,
        actionNote: noteByAction[actionType] || "Updated from Daily Action Items.",
        executedAt: now.toISOString(),
      };
      if (actionType === "SNOOZED") {
        body.snoozedUntil = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
      }
      const resp = await fetch(`${API_BASE}/api/position-management/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(`Request failed (${resp.status})`);
      await loadReport({ showRefreshing: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update position action");
    } finally {
      setPositionActionBusy((prev) => {
        const next = { ...prev };
        delete next[busyKey];
        return next;
      });
    }
  }, [loadReport]);

  const loadMarketTape = useCallback(async () => {
    try {
      const resp = await fetch(`${API_BASE}/api/market/daily-changes?mode=${modeParam}`);
      if (!resp.ok) throw new Error(`Request failed (${resp.status})`);
      const json = await resp.json();
      setMarketTape(json);
      setMarketTapeError(String(json?.error || ""));
    } catch (err) {
      setMarketTapeError(err instanceof Error ? err.message : "Failed to load market tape");
    } finally {
      setMarketTapeLoading(false);
    }
  }, [modeParam]);

  const loadVolatilityBreadth = useCallback(async ({ showRefreshing = false, force = false } = {}) => {
    if (showRefreshing) setBreadthRefreshing(true);
    else setBreadthLoading(true);
    const params = new URLSearchParams({
      mode: modeParam,
      tier: breadthTier,
      include_c_tier: breadthIncludeC ? "1" : "0",
      group: breadthGroup,
      hide_earnings: breadthHideEarnings ? "1" : "0",
      order_mode: breadthSort === "group" ? "group" : "dislocation",
      force: force ? "1" : "0",
    });
    try {
      const resp = await fetch(`${API_BASE}/api/volatility-breadth?${params.toString()}`);
      if (!resp.ok) throw new Error(`Request failed (${resp.status})`);
      const json = await resp.json();
      setBreadthData(json);
      setBreadthError(String((json?.errors && json.errors[0]) || ""));
    } catch (err) {
      setBreadthError(err instanceof Error ? err.message : "Failed to load volatility breadth");
      setBreadthData(null);
    } finally {
      setBreadthLoading(false);
      if (showRefreshing) setBreadthRefreshing(false);
    }
  }, [modeParam, breadthTier, breadthIncludeC, breadthGroup, breadthHideEarnings, breadthSort]);

  const loadRecommendations = useCallback(async ({ generate = false, showRefreshing = false } = {}) => {
    if (showRefreshing) setIdeasRefreshing(true);
    else setIdeasLoading(true);
    const riskMode = String(
      data?.portfolio?.dynamic_limits?.risk_mode ||
        data?.portfolio?.metrics?.dynamic_limits?.risk_mode ||
        "normal"
    ).toLowerCase();
    const body = {
      universe: ideasUniverse,
      strategy_intent: ideasIntent,
      risk_mode: riskMode,
      explain: showIdeasExplain,
    };
    try {
      const endpoint = generate ? "/api/recommendations/generate" : "/api/recommendations/latest";
      const resp = await fetch(`${API_BASE}${endpoint}?mode=${modeParam}`, {
        method: generate ? "POST" : "GET",
        headers: generate ? { "Content-Type": "application/json" } : undefined,
        body: generate ? JSON.stringify(body) : undefined,
      });
      if (!resp.ok) throw new Error(`Request failed (${resp.status})`);
      const json = await resp.json();
      setIdeasData(json);
      setIdeasError(json?.errors?.[0] || "");
    } catch (err) {
      setIdeasError(err instanceof Error ? err.message : "Failed to load ideas");
      setIdeasData(null);
    } finally {
      setIdeasLoading(false);
      if (showRefreshing) setIdeasRefreshing(false);
    }
  }, [data, ideasIntent, ideasUniverse, modeParam, showIdeasExplain]);

  useEffect(() => {
    loadReport();
    const interval = setInterval(() => loadReport(), LIVE_REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [loadReport]);

  useEffect(() => {
    loadSmtpHealth();
    const interval = setInterval(() => loadSmtpHealth(), LIVE_REFRESH_INTERVAL_MS * 2);
    return () => clearInterval(interval);
  }, [loadSmtpHealth]);

  useEffect(() => {
    loadMarketTape();
    const interval = setInterval(() => loadMarketTape(), LIVE_REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [loadMarketTape]);

  useEffect(() => {
    if (!showSignalModules) {
      setIdeasLoading(false);
      return;
    }
    loadRecommendations();
  }, [modeParam, ideasUniverse, ideasIntent, showSignalModules]);

  useEffect(() => {
    if (!showSignalModules) {
      setBreadthLoading(false);
      return;
    }
    loadVolatilityBreadth();
  }, [loadVolatilityBreadth, showSignalModules]);

  useEffect(() => {
    setBreadthShowAll(false);
    setExpandedBreadthSymbol("");
  }, [breadthTier, breadthIncludeC, breadthGroup, breadthHideQuiet, breadthSignalLevel, breadthSort, breadthHideEarnings]);

  useEffect(() => {
    const stream = new EventSource(`${API_BASE}/api/stream/report?mode=${modeParam}`);
    const handleReport = (evt) => {
      try {
        const json = JSON.parse(evt.data || "{}");
        applyIncomingReport(json);
      } catch {
        // ignore malformed payload
      }
    };
    stream.addEventListener("report", handleReport);
    stream.onmessage = handleReport;
    stream.addEventListener("heartbeat", () => {
      // heartbeat intentionally ignored by UI state to avoid unnecessary renders
    });
    return () => stream.close();
  }, [applyIncomingReport, modeParam]);

  useEffect(() => {
    try {
      window.localStorage.setItem(DEMO_MODE_STORAGE_KEY, String(demoMode));
    } catch {
      // ignore storage failures
    }
    latestReportVersionRef.current = 0;
    latestBundleIdRef.current = "";
    setData(null);
    setMarketTape(null);
    setMarketTapeLoading(true);
    setLoading(true);
    setIdeasData(null);
    setIdeasLoading(true);
    setIdeasError("");
    setBreadthData(null);
    setBreadthError("");
    setBreadthLoading(true);
    setBreadthShowAll(false);
    setMarketTapeError("");
    setExpandedIdeaId("");
    setExpandedBreadthSymbol("");
  }, [demoMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIGNAL_MODULES_STORAGE_KEY, String(showSignalModules));
    } catch {
      // ignore storage failures
    }
  }, [showSignalModules]);

  useEffect(() => {
    try {
      window.localStorage.setItem(PRIORITY_QUEUE_STORAGE_KEY, String(showPriorityQueue));
    } catch {
      // ignore storage failures
    }
  }, [showPriorityQueue]);

  useEffect(() => {
    try {
      window.localStorage.setItem(NET_LIQ_VISIBILITY_STORAGE_KEY, String(showNetLiquidity));
    } catch {
      // ignore storage failures
    }
  }, [showNetLiquidity]);

  useEffect(() => {
    setShowErrorDetails(false);
  }, [error]);

  const meta = data?.meta || {};
  const fetchState = String(meta.fetchState || "FAILED").toUpperCase();
  const isIdleFetch = fetchState === "IDLE";
  const isPartialFetch = fetchState === "PARTIAL";
  const isFailedFetch = fetchState === "FAILED";
  const lastUpdatedAt = meta.lastUpdatedAt || data?.timestamp || null;
  const account = data?.account || {};
  const portfolio = data?.portfolio || {};
  const capitalEfficiencyData = data?.capitalEfficiency || {};
  const stockHoldingsData = data?.stockHoldings || {};
  const portfolioStatus = isFailedFetch
    ? "UNKNOWN"
    : String(portfolio.status || "UNKNOWN").toUpperCase();
  const tickers = data?.tickers || [];
  const alerts = portfolio.alerts || [];
  const pendingReview = data?.pendingOrdersReview || {};
  const pendingTop5 = pendingReview.pendingOrdersTop5 || [];
  const pendingAll = pendingReview.pendingOrdersAll || [];
  const pendingRows = pendingAll.length ? pendingAll : pendingTop5;
  const pendingCountRaw = Number.isFinite(Number(pendingReview.pendingCount))
    ? Number(pendingReview.pendingCount)
    : null;
  const pendingCount = pendingCountRaw === null ? pendingRows.length : pendingCountRaw;
  const hasPendingOrders = pendingCount > 0;
  const ideasTop = Array.isArray(ideasData?.ideas)
    ? ideasData.ideas
    : Array.isArray(ideasData?.top_ideas)
      ? ideasData.top_ideas
      : [];
  const ideasFetchState = String(ideasData?.fetch_state || "OK").toUpperCase();
  const ideasUpdatedAt = ideasData?.generated_at || null;
  const ideasLimitedMode = Boolean(ideasData?.guardrails?.limited_mode);
  const ideasLimitedReason = String(
    ideasData?.guardrails?.reason || "Portfolio guardrails active. Showing risk-reducing ideas only."
  );
  const marketContextLines = Array.isArray(ideasData?.market_context?.lines)
    ? ideasData.market_context.lines.slice(0, 3)
    : [];
  const scannerSummary = ideasData?.scanner_summary || {};
  const scannedNames = Number.isFinite(Number(scannerSummary.scanned)) ? Number(scannerSummary.scanned) : null;
  const minorSpikesFiltered = Number.isFinite(Number(scannerSummary.minor_spikes_filtered))
    ? Number(scannerSummary.minor_spikes_filtered)
    : null;
  const passedQualityThreshold = Number.isFinite(Number(scannerSummary.passed_quality_threshold))
    ? Number(scannerSummary.passed_quality_threshold)
    : null;
  const ivx5dThresholdPct = toFinite(
    ideasData?.market_context?.ivx_5d_change_threshold_pct ??
    ideasData?.market_context?.iv_expansion_threshold_ivr_5d ??
    ideasData?.market_context?.layered_thresholds?.ivx_5d_change_min ??
    ideasData?.market_context?.layered_thresholds?.iv_5d_change_min
  );
  const ivThresholdLabel = ivx5dThresholdPct === null
    ? "rule-based"
    : `≥ +${ivx5dThresholdPct}% IVx 5dCh`;
  const layeredThresholds = ideasData?.market_context?.layered_thresholds || {};
  const layeredIvrMin = toFinite(layeredThresholds.ivr_min);
  const layeredIvx5dMin = toFinite(layeredThresholds.ivx_5d_change_min ?? layeredThresholds.iv_5d_change_min);
  const layeredThresholdLabel =
    layeredIvrMin !== null && layeredIvx5dMin !== null
      ? `IVR ≥ ${layeredIvrMin} or IVx 5dCh ≥ +${layeredIvx5dMin}%`
      : ivThresholdLabel;
  const ideasRejections = Array.isArray(ideasData?.rejections) ? ideasData.rejections : [];
  const ideasNotes = Array.isArray(ideasData?.notes) ? ideasData.notes : [];
  const signalStrength = String(ideasData?.market_context?.signal_strength || scannerSummary.signal_strength || "LOW").toUpperCase();
  const ivExpansionBreadthPct = toFinite(ideasData?.market_context?.iv_expansion_breadth_pct ?? scannerSummary.iv_expansion_breadth_pct);
  const ideasEmptyHeadline = String(ideasData?.market_context?.empty_state_headline || ideasNotes[0] || "No high-quality IV dislocations today.");
  const ideasEmptySubhead = String(ideasData?.market_context?.empty_state_subhead || ideasNotes[1] || "System prefers patience over forcing trades.");
  const opportunityRadar = scannerSummary.opportunity_radar || {};
  const ideaStreak = ideasData?.idea_streak || {};
  const ideasTodayCount = Number.isFinite(Number(ideaStreak.today_count)) ? Number(ideaStreak.today_count) : ideasTop.length;
  const streakLookbackDays = Number.isFinite(Number(ideaStreak.lookback_days)) ? Number(ideaStreak.lookback_days) : 5;
  const streakDaysWithTwoPlus = Number.isFinite(Number(ideaStreak.days_with_2plus_ideas))
    ? Number(ideaStreak.days_with_2plus_ideas)
    : 0;
  const marketRegime = data?.market_regime || {};
  const marketAlignment = data?.market_alignment || {};
  const regimeTrend = String(marketRegime.trend || "NEUTRAL").toUpperCase();
  const regimeConfidence = String(marketRegime.confidence || "LOW").toUpperCase();
  const regimeStats = marketRegime.stats || {};
  const alignmentReasons = Array.isArray(marketAlignment.reasons) ? marketAlignment.reasons : [];
  const regimeMisaligned = Boolean(marketAlignment.misaligned);
  const regimeAligned = regimeMisaligned ? "Misaligned" : "Aligned";
  const dirExposurePct = toFinite(marketAlignment?.direction_exposure?.dir_exposure_pct);
  const dirExposureDisplay = dirExposurePct === null ? "N/A" : fmtPct(dirExposurePct, { digits: 1 });
  const confidencePass = regimeConfidence === "HIGH" || regimeConfidence === "MEDIUM";
  const debounceSatisfied = !alignmentReasons.some((reason) => /debounce/i.test(String(reason)));

  const bprPct = toFinite(account.bpr_used_pct_netliq);
  const delta = toFinite(portfolio.net_beta_weighted_delta);
  const theta = toFinite(portfolio.net_theta_usd_per_day);
  const riskAcceleration = toFinite(portfolio.metrics?.risk_acceleration ?? portfolio.metrics?.gamma_risk_score) ?? 1;
  const riskAccelerationForecast2d = toFinite(
    portfolio.metrics?.risk_acceleration_forecast_2d ??
    portfolio.metrics?.risk_acceleration_2d ??
    riskAcceleration
  ) ?? riskAcceleration;
  const accelerationWorsening =
    Number.isFinite(riskAccelerationForecast2d) &&
    Number.isFinite(riskAcceleration) &&
    riskAccelerationForecast2d >= 1.2 &&
    riskAccelerationForecast2d > (riskAcceleration + 0.05);
  const netLiq = toFinite(account.net_liq_usd);
  const dynamicLimits = portfolio.dynamic_limits || portfolio.metrics?.dynamic_limits || {};
  const deltaLimitAbs = toFinite(dynamicLimits.delta_abs_limit);

  const bprCapPct = toFinite(dynamicLimits.bpr_max_pct);
  const shortDeltaWatch = toFinite(dynamicLimits.short_delta_watch) ?? 0.3;
  const shortDeltaActNow = toFinite(dynamicLimits.short_delta_act_now) ?? 0.35;
  const thetaLimits = dynamicLimits.theta || {};
  const thetaBandMaxUsd = toFinite(thetaLimits?.band_usd?.max);
  const thetaRatio = toFinite(thetaLimits?.ratio);
  const thetaZone = String(thetaLimits?.zone || "N/A").toUpperCase();
  const volatilityRegime = String(dynamicLimits.volatility_regime || "UNKNOWN").toUpperCase();
  const positions = Array.isArray(data?.positions)
    ? data.positions
    : tickers.flatMap((t) => (t.positions || []).map((p) => ({ ...p, symbol: t.symbol })));
  const hasOpenPositions = positions.length > 0;
  const mode = String(dynamicLimits.risk_mode || "UNKNOWN").toUpperCase();
  const tradingStatusSummary = data?.debug?.tradingStatusSummary || {};
  const hasTradingRestriction = Boolean(
    tradingStatusSummary.is_closing_only ||
    tradingStatusSummary.is_frozen ||
    tradingStatusSummary.has_margin_call
  );

  const guardrails = useMemo(() => {
    const source = Array.isArray(data?.guardrails) ? data.guardrails : [];
    return source.map((rule) => {
      const status = String(rule.status || "NA").toUpperCase();
      const normalizedStatus =
        status === "PASS" ? "pass" : status === "WATCH" ? "watch" : status === "FAIL" ? "fail" : "na";
      const proximity = toFinite(rule.proximity);
      return {
        id: String(rule.id || ""),
        label: String(rule.label || "Guardrail"),
        tooltip: String(rule.reason || "Not available"),
        status: normalizedStatus,
        currentLabel: formatGuardrailValue(rule.currentValue, rule.unit),
        thresholdLabel: formatGuardrailTarget(rule.target, rule.unit),
        meter: proximity,
        meterLabel: proximity === null ? "N/A" : `${Math.round(proximity * 100)}% of limit`,
        contributors: rule.reason ? [String(rule.reason)] : ["Not available"],
        recommendation: String(rule.reason || "Not available"),
        dependenciesMissing: Boolean(rule.dependenciesMissing),
      };
    });
  }, [data?.guardrails]);

  const guardrailMap = useMemo(
    () => new Map(guardrails.map((row) => [row.id, row])),
    [guardrails]
  );

  const refreshPendingOrders = useCallback(async () => {
    setPendingRefreshing(true);
    try {
      await fetch(`${API_BASE}/api/pending-orders/refresh?mode=${modeParam}`, { method: "POST" });
      await loadReport();
    } finally {
      setPendingRefreshing(false);
    }
  }, [loadReport, modeParam]);

  const submitIdeaFeedback = useCallback(async (idea, verdict) => {
    try {
      await fetch(`${API_BASE}/api/recommendations/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidate_id: idea?.candidate_id || null,
          symbol: idea?.symbol || null,
          verdict,
          context: {
            mode: modeParam,
            strategy: idea?.strategy || null,
            dte: idea?.dte ?? null,
          },
        }),
      });
    } catch {
      // non-blocking UX action
    }
  }, [modeParam]);

  const passCount = guardrails.filter((g) => g.status === "pass").length;
  const watchCount = guardrails.filter((g) => g.status === "watch").length;
  const failCount = guardrails.filter((g) => g.status === "fail").length;
  const naCount = guardrails.filter((g) => g.status === "na").length;
  const availableGuardrailCount = Math.max(guardrails.length - naCount, 0);
  const closestGuardrail = [...guardrails]
    .filter((g) => Number.isFinite(g.meter))
    .sort((a, b) => b.meter - a.meter)[0];
  const priorityQueue = portfolio.priority_queue || { act_now: [], prepare: [], maintain: [] };
  const isGreenPortfolio = portfolioStatus === "GREEN" && fetchState === "OK";
  const noPositionsCleanState =
    !demoMode &&
    fetchState === "OK" &&
    !hasOpenPositions &&
    !hasTradingRestriction &&
    pendingCount === 0;
  const actNowCount = priorityQueue.act_now?.length || 0;
  const prepareCount = priorityQueue.prepare?.length || 0;
  const maintainCount = priorityQueue.maintain?.length || 0;
  const showPriorityColumns =
    actNowCount > 0 ||
    prepareCount > 0 ||
    ((showMaintenanceLane || !isGreenPortfolio) && maintainCount > 0);
  const guardrailsClean = !isFailedFetch && availableGuardrailCount > 0 && failCount === 0 && watchCount === 0;
  const flatGuardrailsMode = !isFailedFetch && !hasOpenPositions;
  const materialDirectionalExposure = (dirExposurePct ?? 0) >= 0.03;
  const showSubtleMarketContextLine =
    !isFailedFetch &&
    portfolioStatus === "YELLOW" &&
    regimeMisaligned &&
    materialDirectionalExposure;
  const showFullRiskContextLayer =
    !isFailedFetch &&
    portfolioStatus === "RED" &&
    regimeMisaligned &&
    materialDirectionalExposure &&
    confidencePass &&
    accelerationWorsening &&
    debounceSatisfied;
  const subtleMarketContextText = showSubtleMarketContextLine
    ? `Market Context: SPY ${regimeTrend.toLowerCase()} while portfolio is directionally opposite (${dirExposureDisplay} net-liq exposure).`
    : "Market Context: Neutral alignment.";
  const volatilityRegimeDisplay = hasOpenPositions ? `${volatilityRegime} (VIX-based)` : "Neutral - No active risk";
  const tapeBySymbol = useMemo(() => {
    const map = new Map();
    for (const row of marketTape?.items || []) {
      const symbol = String(row?.symbol || "").toUpperCase();
      if (!symbol) continue;
      map.set(symbol, row);
    }
    return map;
  }, [marketTape]);
  const marketTapeCards = useMemo(
    () =>
      MARKET_TAPE_DEFAULT_SYMBOLS.map((symbol) => {
        const row = tapeBySymbol.get(symbol.toUpperCase()) || null;
        const label = String(row?.label || symbol);
        return {
          symbol,
          label,
          last: toFinite(row?.last),
          priorClose: toFinite(row?.priorClose),
          pctChange: toFinite(row?.pctChange),
          source: String(row?.source || marketTape?.source || "N/A"),
          status: String(row?.status || (row ? "ok" : "unavailable")),
          stale: Boolean(row?.stale),
          updatedAt: row?.updatedAt || marketTape?.asOf || null,
        };
      }),
    [marketTape?.asOf, marketTape?.source, tapeBySymbol]
  );
  const marketTapeAsOfMs = marketTape?.asOf ? Date.parse(marketTape.asOf) : NaN;
  const marketTapeTtlSeconds = toFinite(marketTape?.ttlSeconds);
  const marketTapeGlobalStale =
    Number.isFinite(marketTapeAsOfMs) &&
    Number.isFinite(marketTapeTtlSeconds) &&
    Date.now() - marketTapeAsOfMs > marketTapeTtlSeconds * 3 * 1000;
  const showTapeSkeleton = marketTapeLoading && !(marketTape?.items?.length);

  const dailyActionData = data?.dailyActionItems || {};
  const dailyActionSummary = dailyActionData?.summary || {};
  const dailyActionRows = useMemo(() => {
    const rows = Array.isArray(dailyActionData?.items) ? dailyActionData.items : [];
    const urgencyRank = { NOW: 0, SOON: 1, INFO: 2, NONE: 3 };
    return [...rows].sort((a, b) => {
      const requiresDiff = Number(Boolean(b?.requiresAction)) - Number(Boolean(a?.requiresAction));
      if (requiresDiff !== 0) return requiresDiff;
      const urgencyDiff = (urgencyRank[String(a?.urgency || "NONE").toUpperCase()] ?? 9) - (urgencyRank[String(b?.urgency || "NONE").toUpperCase()] ?? 9);
      if (urgencyDiff !== 0) return urgencyDiff;
      const dteDiff = (toFinite(a?.currentDte) ?? 9999) - (toFinite(b?.currentDte) ?? 9999);
      if (dteDiff !== 0) return dteDiff;
      return String(a?.symbol || "").localeCompare(String(b?.symbol || ""));
    });
  }, [dailyActionData?.items]);
  const dailyActionByPosition = useMemo(() => {
    const lookup = new Map();
    const symbolCounts = new Map();
    for (const item of dailyActionRows) {
      const symbol = String(item?.symbol || "").trim().toUpperCase();
      if (symbol) symbolCounts.set(symbol, (symbolCounts.get(symbol) || 0) + 1);
    }
    for (const item of dailyActionRows) {
      const positionKey = String(item?.positionKey || "").trim();
      const symbol = String(item?.symbol || "").trim().toUpperCase();
      const strategy = String(item?.strategyType || item?.strategyLabel || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (positionKey) lookup.set(`POSITION:${positionKey}`, item);
      if (symbol && strategy) lookup.set(`SYMBOL:${symbol}|${strategy}`, item);
      if (symbol && symbolCounts.get(symbol) === 1) lookup.set(`SYMBOL:${symbol}`, item);
    }
    return lookup;
  }, [dailyActionRows]);
  const positionCards = useMemo(() => {
    const baseRows = [];
    for (const ticker of tickers || []) {
      const positions = Array.isArray(ticker?.positions) ? ticker.positions : [];
      for (const position of positions) {
        if (!position) continue;
        if (!isOptionPosition(position)) continue;
        const dte = Number(position?.dte ?? Number.POSITIVE_INFINITY);
        const shock = toFinite(position?.ivx_5d_change_pct);
        const positionBpr = toFinite(position?.bpr_usd ?? ticker?.ticker_bpr_usd);
        const thetaExposure = Math.abs(toFinite(position?.theta_exposure ?? position?.theta) ?? 0);
        const deltaExposureAbs = Math.abs(toFinite(position?.delta_exposure ?? position?.delta) ?? 0);
        const daysToEarnings = toFinite(position?.days_to_earnings);
        const hasEarningsSoon = Boolean(position?.has_earnings_before_expiry) &&
          daysToEarnings !== null &&
          daysToEarnings <= 7;
        const coverageMin = toFinite(position?.expected_move_coverage_min);
        const closeWinnerStatus = String(position?.close_winner_signal?.status || "NONE").toUpperCase();
        const premiumCollectedUsd = toFinite(position?.premium_collected_usd ?? ticker?.premium_collected_usd);
        const explicitManagementTier = tierFromManagementState(position?.management_state);
        const rawTier = explicitManagementTier || tierFromPositionItems(position?.items, ticker?.status);
        const tier = explicitManagementTier || enforceActionableTier(rawTier, position, { hasEarningsSoon });
        const positionGroup = String(
          ticker?.universe_group
          || ticker?.group
          || position?.universe_group
          || position?.group
          || position?.sector
          || ""
        ).trim();
        const positionKey = String(
          position?.strategy_group_id
          || position?.position_id
          || `${String(ticker?.symbol || "").toUpperCase()}|${String(position?.structure || "").toLowerCase()}|${String(position?.expiration_date || position?.expiration_cycle || "NA")}`
        );
        baseRows.push({
          ticker,
          position,
          positionKey,
          tier,
          dte: Number.isFinite(dte) ? dte : Number.POSITIVE_INFINITY,
          shockAbs: Math.abs(shock ?? 0),
          positionBpr,
          thetaExposure,
          deltaExposureAbs,
          hasEarningsSoon,
          coverageMin,
          closeWinnerStatus,
          premiumCollectedUsd,
          positionGroup,
          riskDefined: Boolean(position?.risk_defined ?? position?.riskDefined),
          strategyLabel: String(position?.strategy_label || optionPositionLabel(position)).trim(),
          thesisLabel: String(position?.thesis_label || "").trim(),
          managementBadge: managementBadgeLabel(position, tier),
          statusReason: String(position?.status_reason || "").trim(),
          nextAction: String(position?.next_action || "").trim(),
          greenRecovery: String(position?.green_recovery || "").trim(),
          whyNotRed: String(position?.why_not_red || "").trim(),
        });
      }
    }
    const totalBpr = baseRows.reduce((sum, row) => sum + Math.max(0, row.positionBpr ?? 0), 0);
    const totalTheta = baseRows.reduce((sum, row) => sum + Math.max(0, row.thetaExposure ?? 0), 0);
    const totalAbsDelta = baseRows.reduce((sum, row) => sum + Math.max(0, row.deltaExposureAbs ?? 0), 0);
    const tierRank = { RED: 0, YELLOW: 1, GREY: 2, GREEN: 3 };
    return baseRows
      .map((row) => {
        const bprShare = totalBpr > 0 && row.positionBpr !== null ? row.positionBpr / totalBpr : null;
        const bprPctNetLiq = netLiq > 0 && row.positionBpr !== null ? row.positionBpr / netLiq : null;
        const bprLimitPctNetLiq = row.riskDefined ? (data?.riskPolicy?.definedPositionCap ?? 0.10) : (data?.riskPolicy?.undefinedPositionCap ?? 0.05);
        const thetaShare = totalTheta > 0 ? row.thetaExposure / totalTheta : null;
        const deltaAbsShare = totalAbsDelta > 0 ? row.deltaExposureAbs / totalAbsDelta : null;
        return {
          ...row,
          bprShare,
          bprPctNetLiq,
          bprLimitPctNetLiq,
          concentrationUtilization: bprPctNetLiq === null ? null : bprPctNetLiq / bprLimitPctNetLiq,
          thetaShare,
          deltaAbsShare,
        };
      })
      .sort((a, b) => {
        const premiumDiff = (b.premiumCollectedUsd ?? Number.NEGATIVE_INFINITY) - (a.premiumCollectedUsd ?? Number.NEGATIVE_INFINITY);
        if (premiumDiff !== 0) return premiumDiff;
        const tr = (tierRank[a.tier] ?? 3) - (tierRank[b.tier] ?? 3);
        if (tr !== 0) return tr;
        if (a.dte !== b.dte) return a.dte - b.dte;
        if (b.shockAbs !== a.shockAbs) return b.shockAbs - a.shockAbs;
        const symbolDiff = String(a.ticker.symbol || "").localeCompare(String(b.ticker.symbol || ""));
        if (symbolDiff !== 0) return symbolDiff;
        return String(a.position?.structure || "").localeCompare(String(b.position?.structure || ""));
      });
  }, [netLiq, tickers]);
  const filteredPositionCards = useMemo(() => {
    if (openPositionFilter === "earnings") return positionCards.filter((row) => row.hasEarningsSoon);
    if (openPositionFilter === "weak_em") return positionCards.filter((row) => row.coverageMin !== null && row.coverageMin < 1.3);
    if (openPositionFilter === "close_winners") {
      return positionCards.filter((row) => {
        const rank = closeWinnerRank(row.closeWinnerStatus);
        return rank >= closeWinnerRank("SUGGEST_CLOSE");
      });
    }
    return positionCards;
  }, [openPositionFilter, positionCards]);
  const actionTierPositionCards = useMemo(
    () => filteredPositionCards.filter((row) => row.tier !== "GREEN"),
    [filteredPositionCards]
  );
  const hasOptionPositionCards = positionCards.length > 0;
  const stockHoldingsSummary = useMemo(
    () => (stockHoldingsData?.summary && typeof stockHoldingsData.summary === "object"
      ? stockHoldingsData.summary
      : {}),
    [stockHoldingsData?.summary]
  );
  const stockHoldingRows = useMemo(
    () => (Array.isArray(stockHoldingsData?.positions) ? stockHoldingsData.positions : []),
    [stockHoldingsData?.positions]
  );
  const strategyHealth = useMemo(() => {
    const rows = positionCards;
    const dtes = rows.map((row) => toFinite(row?.position?.dte)).filter((v) => v !== null);
    const touches = rows.map((row) => toFinite(row?.position?.touch_probability)).filter((v) => v !== null);
    const totalBpr = rows.reduce((sum, row) => sum + Math.max(0, row.positionBpr ?? 0), 0);
    const totalThetaAbs = rows.reduce((sum, row) => sum + Math.max(0, row.thetaExposure ?? 0), 0);
    const absDeltaSum = rows.reduce((sum, row) => sum + Math.max(0, row.deltaExposureAbs ?? 0), 0);
    const deltaTop1 = rows.reduce((max, row) => Math.max(max, row.deltaExposureAbs ?? 0), 0);
    const earningsRiskCount = rows.filter((row) => row.hasEarningsSoon).length;
    const positionsNear21DTE = rows.filter((row) => {
      const dte = toFinite(row?.position?.dte);
      return dte !== null && dte <= 21 && dte > 7;
    }).length;
    const highGammaRiskCount = rows.filter((row) => gammaLevel(row.position) === "High").length;
    return {
      openPositions: rows.length,
      avgDte: dtes.length ? dtes.reduce((sum, v) => sum + v, 0) / dtes.length : null,
      medianDte: median(dtes),
      avgTouch: touches.length ? touches.reduce((sum, v) => sum + v, 0) / touches.length : null,
      medianTouch: median(touches),
      avgThetaBpr: totalBpr > 0 ? totalThetaAbs / totalBpr : null,
      totalBpr,
      totalThetaAbs,
      absDelta: absDeltaSum,
      deltaConcentrationTop1: absDeltaSum > 0 ? deltaTop1 / absDeltaSum : null,
      earningsRiskCount,
      positionsNear21DTE,
      positionsHighGammaRiskCount: highGammaRiskCount,
      weakExpectedMoveCoverageCount: rows.filter((row) => row.coverageMin !== null && row.coverageMin < 1.3).length,
      redExpectedMoveCoverageCount: rows.filter((row) => row.coverageMin !== null && row.coverageMin < 1.05).length,
    };
  }, [positionCards]);
  const capitalEfficiencySummary = useMemo(
    () => (capitalEfficiencyData?.portfolioSummary && typeof capitalEfficiencyData.portfolioSummary === "object"
      ? capitalEfficiencyData.portfolioSummary
      : {}),
    [capitalEfficiencyData?.portfolioSummary]
  );
  const concentrationSummary = useMemo(() => {
    const symbolRows = positionCards.map((row) => ({
      symbol: String(row?.ticker?.symbol || "").toUpperCase(),
      group: String(row?.positionGroup || "").trim(),
      bprShare: toFinite(row?.bprShare) ?? 0,
      thetaShare: toFinite(row?.thetaShare) ?? 0,
      deltaAbsShare: toFinite(row?.deltaAbsShare) ?? 0,
      bprUsd: toFinite(row?.positionBpr) ?? 0,
      bprPctNetLiq: toFinite(row?.bprPctNetLiq),
      bprLimitPctNetLiq: toFinite(row?.bprLimitPctNetLiq),
      concentrationUtilization: toFinite(row?.concentrationUtilization),
    }));
    const groupMap = new Map();
    for (const row of symbolRows) {
      if (!row.group) continue;
      if (!groupMap.has(row.group)) {
        groupMap.set(row.group, {
          group: row.group,
          bprShare: 0,
          thetaShare: 0,
          deltaAbsShare: 0,
          bprUsd: 0,
        });
      }
      const bucket = groupMap.get(row.group);
      bucket.bprShare += row.bprShare;
      bucket.thetaShare += row.thetaShare;
      bucket.deltaAbsShare += row.deltaAbsShare;
      bucket.bprUsd += row.bprUsd;
    }
    const groupRows = [...groupMap.values()];
    const topByBpr = [...symbolRows].sort((a, b) => b.bprShare - a.bprShare)[0] || null;
    const topByConcentration = [...symbolRows]
      .filter((row) => row.concentrationUtilization !== null)
      .sort((a, b) => b.concentrationUtilization - a.concentrationUtilization)[0] || null;
    const topByTheta = [...symbolRows].sort((a, b) => b.thetaShare - a.thetaShare)[0] || null;
    const topByGroupBpr = [...groupRows].sort((a, b) => b.bprShare - a.bprShare)[0] || null;
    let topTone = "good";
    if (topByConcentration) {
      if (topByConcentration.concentrationUtilization >= 1) topTone = "bad";
      else if (topByConcentration.concentrationUtilization >= 0.8) topTone = "warn";
    }
    return {
      topByBpr,
      topByConcentration,
      topByTheta,
      topByGroupBpr,
      topTone,
      symbolRows,
      groupRows,
    };
  }, [positionCards]);
  const closeWinnerByPositionKey = useMemo(() => {
    const map = new Map();
    for (const row of positionCards) {
      const signal = row?.position?.close_winner_signal;
      const positionKey = String(signal?.position_key || row?.position?.position_key || "").trim();
      if (!positionKey) continue;
      map.set(positionKey, signal);
    }
    return map;
  }, [positionCards]);
  const capitalEfficiencyAllRows = useMemo(() => {
    const rows = Array.isArray(capitalEfficiencyData?.positions) ? capitalEfficiencyData.positions : [];
    const ordered = [...rows].sort((a, b) => {
      if (capitalEfficiencySort === "worst") {
        const scoreDiff = (toFinite(a?.efficiencyScore) ?? toFinite(a?.riskAdjThetaScore) ?? 0) - (toFinite(b?.efficiencyScore) ?? toFinite(b?.riskAdjThetaScore) ?? 0);
        if (scoreDiff !== 0) return scoreDiff;
        return (toFinite(b?.bpr) ?? 0) - (toFinite(a?.bpr) ?? 0);
      }
      if (capitalEfficiencySort === "waste") {
        const aGrade = String(a?.grade || "").toUpperCase();
        const bGrade = String(b?.grade || "").toUpperCase();
        const aWaste = aGrade === "DEAD_CAPITAL" || aGrade === "HIGH_RISK_LOW_REWARD" ? (toFinite(a?.bpr) ?? 0) : 0;
        const bWaste = bGrade === "DEAD_CAPITAL" || bGrade === "HIGH_RISK_LOW_REWARD" ? (toFinite(b?.bpr) ?? 0) : 0;
        if (bWaste !== aWaste) return bWaste - aWaste;
        return (toFinite(a?.efficiencyScore) ?? toFinite(a?.riskAdjThetaScore) ?? 0) - (toFinite(b?.efficiencyScore) ?? toFinite(b?.riskAdjThetaScore) ?? 0);
      }
      const scoreDiff = (toFinite(b?.efficiencyScore) ?? toFinite(b?.riskAdjThetaScore) ?? 0) - (toFinite(a?.efficiencyScore) ?? toFinite(a?.riskAdjThetaScore) ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
      const riskDiff = (toFinite(a?.riskPenalty) ?? 0) - (toFinite(b?.riskPenalty) ?? 0);
      if (riskDiff !== 0) return riskDiff;
      return (toFinite(b?.bpr) ?? 0) - (toFinite(a?.bpr) ?? 0);
    });
    const symbolTotals = ordered.reduce((map, row) => {
      const symbol = String(row?.symbol || "").toUpperCase();
      map.set(symbol, (map.get(symbol) || 0) + 1);
      return map;
    }, new Map());
    const symbolSeen = new Map();
    const decorated = ordered.map((row) => {
      const symbol = String(row?.symbol || "").toUpperCase();
      const nextIndex = (symbolSeen.get(symbol) || 0) + 1;
      symbolSeen.set(symbol, nextIndex);
      const total = symbolTotals.get(symbol) || 1;
      const positionKey = String(row?.position_key || row?.positionKey || "").trim();
      const closeWinnerSignal = positionKey ? closeWinnerByPositionKey.get(positionKey) || null : null;
      const closeWinnerStatus = String(closeWinnerSignal?.status || "NONE").toUpperCase();
      return {
        ...row,
        duplicateIndex: nextIndex,
        duplicateTotal: total,
        displaySymbol: total > 1 ? `${symbol} (#${nextIndex})` : symbol,
        closeWinnerSignal,
        closeWinnerStatus,
      };
    });
    if (capitalEfficiencyFilter === "close_winners") {
      return decorated.filter((row) => closeWinnerRank(row.closeWinnerStatus) >= closeWinnerRank("SUGGEST_CLOSE"));
    }
    return decorated;
  }, [capitalEfficiencyData?.positions, capitalEfficiencySort, capitalEfficiencyFilter, closeWinnerByPositionKey]);
  const capitalEfficiencyBuckets = useMemo(() => {
    const efficient = [];
    const neutral = [];
    const monitor = [];
    const review = [];
    const deadCapital = [];
    const highRiskLowReward = [];
    capitalEfficiencyAllRows.forEach((row) => {
      const tier = capitalEfficiencyNormalizeTier(row?.efficiencyTier, row?.grade);
      if (tier === "ELITE" || tier === "EFFICIENT") efficient.push(row);
      else if (tier === "DEAD_CAPITAL") deadCapital.push(row);
      else if (tier === "HIGH_RISK_LOW_REWARD") highRiskLowReward.push(row);
      else if (tier === "MONITOR") monitor.push(row);
      else if (tier === "REVIEW") review.push(row);
      else neutral.push(row);
    });
    return { efficient, neutral, monitor, review, deadCapital, highRiskLowReward };
  }, [capitalEfficiencyAllRows]);
  const capitalBucketSummary = useMemo(() => {
    const summarize = (rows = []) => ({
      count: rows.length,
      bpr: rows.reduce((sum, row) => sum + (toFinite(row?.bpr) ?? 0), 0),
    });
    return {
      efficient: summarize(capitalEfficiencyBuckets.efficient),
      neutral: summarize(capitalEfficiencyBuckets.neutral),
      monitor: summarize(capitalEfficiencyBuckets.monitor),
      review: summarize(capitalEfficiencyBuckets.review),
      deadCapital: summarize(capitalEfficiencyBuckets.deadCapital),
      highRiskLowReward: summarize(capitalEfficiencyBuckets.highRiskLowReward),
    };
  }, [capitalEfficiencyBuckets]);
  const capitalBucketMetaLabel = useCallback(
    (bucket) => `${bucket.count} position${bucket.count === 1 ? "" : "s"} · ${fmtUsd(bucket.bpr)} BPR`,
    []
  );
  const renderCapitalEfficiencyRow = useCallback((row) => {
    const score = toFinite(row?.efficiencyScore) ?? toFinite(row?.riskAdjThetaScore);
    const tier = capitalEfficiencyNormalizeTier(row?.efficiencyTier, row?.grade);
    const heatMeta = capitalEfficiencyHeatMeta(score);
    const heatOpacity = capitalEfficiencyHeatOpacity(score);
    const touchValue = toFinite(row?.touchPct);
    const gammaDanger = toFinite(row?.riskBreakdown?.gammaDanger);
    const dteValue = toFinite(row?.dte);
    const showGradeBadge = true;
    const closeWinnerStatus = String(row?.closeWinnerStatus || "NONE").toUpperCase();
    const closeWinnerLabel = closeWinnerBadgeCopy(closeWinnerStatus);
    const showTakeProfit = closeWinnerRank(closeWinnerStatus) >= closeWinnerRank("SUGGEST_CLOSE");
    const thetaPctRaw = toFinite(row?.thetaROBP_pct);
    const thetaDisplayCap = toFinite(capitalEfficiencySummary?.thetaROBPDisplayCapPct) ?? 1;
    const thetaPctDisplay = thetaPctRaw === null ? null : Math.min(thetaPctRaw, thetaDisplayCap);
    const thetaPctLabel = thetaPctDisplay === null ? "—" : `${thetaPctRaw !== null && thetaPctRaw > thetaDisplayCap ? "~" : ""}${thetaPctDisplay.toFixed(2)}%/day`;
    const thetaTooltip = row?.inScope
      ? `Theta ${fmtSigned(row?.thetaPerDay, 2)}/day on ${fmtUsd(row?.bpr)} BPR`
      : `Excluded: BPR below $${toFinite(capitalEfficiencySummary?.minBprForRatio) ?? 50}`;
    return (
      <details
        key={`cap-eff-${row.position_key}`}
        className={`capital-efficiency-row tone-${capitalEfficiencyGradeTone(tier)} heat-${heatMeta.bucket}`}
        style={{ "--heat-opacity": heatOpacity }}
      >
        <summary>
          <div className="capital-efficiency-row-main">
            <strong>{row.displaySymbol || row.symbol}</strong>
            <span className="metric-helper">
              {[
                row.strategyLabel || formatStrategyLabel(row.strategyType),
                row.thesisLabel || null,
                dteValue === null ? "DTE N/A" : `${Math.round(dteValue)} DTE`,
              ].filter(Boolean).join(" • ")}
            </span>
          </div>
          <div className="capital-efficiency-row-metrics">
            <span title={thetaTooltip}>Theta/day {fmtSigned(row?.thetaPerDay, 1)}</span>
            <span>BPR {toFinite(row?.bpr) !== null && toFinite(row?.bpr) >= 50 ? fmtUsd(row?.bpr) : "—"}</span>
            <span title={thetaTooltip}>Theta/BPR {thetaPctLabel}</span>
            <span>Score {score === null ? "N/A" : Math.round(score)}</span>
            {showTakeProfit ? (
              <span className={`snapshot-close-winner-chip ${closeWinnerStatus.toLowerCase()}`}>TAKE PROFIT</span>
            ) : null}
            {showGradeBadge ? (
              <span className={`capital-efficiency-grade ${capitalEfficiencyGradeTone(tier)}`}>{capitalEfficiencyGradeLabel(tier)}</span>
            ) : null}
          </div>
        </summary>
        <div className="capital-efficiency-row-body">
          <div className="capital-efficiency-chip-row">
            {touchValue !== null && touchValue >= 40 ? <span className="idea-chip">Touch {touchValue.toFixed(1)}%</span> : null}
            {gammaDanger !== null && gammaDanger >= 0.6 ? <span className="idea-chip">Gamma danger</span> : null}
            {dteValue !== null && dteValue <= 10 ? <span className="idea-chip">DTE {Math.round(dteValue)}</span> : null}
            {toFinite(row?.thetaPerDay) !== null && toFinite(row?.thetaPerDay) <= 0 ? <span className="idea-chip">No carry</span> : null}
            {Boolean(row?.thetaROBP_scale_warning) ? <span className="idea-chip">⚠ Check scaling</span> : null}
          </div>
          <div className="capital-efficiency-driver-list">
            {(Array.isArray(row?.explainDrivers) && row.explainDrivers.length ? row.explainDrivers.slice(0, 2) : [row?.explain]).filter(Boolean).map((line) => (
              <p key={`${row.position_key}-${line}`} className="metric-helper">• {line}</p>
            ))}
            {row?.statusReason ? <p className="metric-helper">• Thesis: {row.statusReason}</p> : null}
          </div>
          <div className="capital-efficiency-mini-bars">
            <div className="capital-efficiency-mini-bar">
              <span className="metric-helper">Carry</span>
              <div className="capital-efficiency-mini-track">
                <span style={{ width: `${Math.max(0, Math.min(100, toFinite(row?.carryScore) ?? 0))}%` }} />
              </div>
            </div>
            <div className="capital-efficiency-mini-bar">
              <span className="metric-helper">Risk</span>
              <div className="capital-efficiency-mini-track risk">
                <span style={{ width: `${Math.max(0, Math.min(100, (toFinite(row?.riskPenalty) ?? 0) * 100))}%` }} />
              </div>
            </div>
          </div>
          <div className="capital-efficiency-detail-grid">
            <span>Theta/day: {fmtSigned(row.thetaPerDay, 2)}</span>
            <span>BPR: {toFinite(row?.bpr) !== null && toFinite(row?.bpr) >= 50 ? fmtUsd(row.bpr) : "—"}</span>
            <span>Delta: {fmtSigned(row.positionDelta, 2)}</span>
            <span>Gamma: {fmtSigned(row.positionGamma, 4)}</span>
            <span>Touch: {touchValue === null ? "N/A" : `${touchValue.toFixed(1)}%`}</span>
            <span>Risk penalty: {toFinite(row.riskPenaltyPct) === null ? "N/A" : `${toFinite(row.riskPenaltyPct).toFixed(1)}%`}</span>
          </div>
          <div className="capital-efficiency-detail-grid">
            <span>Touch risk: {toFinite(row?.riskBreakdown?.touchRisk) === null ? "N/A" : `${(toFinite(row.riskBreakdown.touchRisk) * 100).toFixed(1)}%`}</span>
            <span>DTE risk: {toFinite(row?.riskBreakdown?.dteRisk) === null ? "N/A" : `${(toFinite(row.riskBreakdown.dteRisk) * 100).toFixed(1)}%`}</span>
            <span>Gamma risk: {toFinite(row?.riskBreakdown?.gammaRisk) === null ? "N/A" : `${(toFinite(row.riskBreakdown.gammaRisk) * 100).toFixed(1)}%`}</span>
          </div>
          {showTakeProfit ? (
            <div className="capital-efficiency-profit-capture">
              <p className="metric-helper"><strong>Profit capture</strong></p>
              <p className="metric-helper">
                {closeWinnerLabel || "Close Winner"} · Profit {toFinite(row?.closeWinnerSignal?.profit_pct) === null
                  ? "N/A"
                  : fmtPct(toFinite(row.closeWinnerSignal.profit_pct), { digits: 1 })} ·
                {" "}
                Theta remaining {toFinite(row?.closeWinnerSignal?.theta_roi) === null
                  ? "N/A"
                  : fmtPct(toFinite(row.closeWinnerSignal.theta_roi), { digits: 3 })}
              </p>
              <p className="metric-helper">
                {Array.isArray(row?.closeWinnerSignal?.reasons) && row.closeWinnerSignal.reasons.length
                  ? row.closeWinnerSignal.reasons.join(", ")
                  : "Profit milestone reached with reduced remaining carry."}
              </p>
            </div>
          ) : null}
          {Array.isArray(row.nextSteps) && row.nextSteps.length ? (
            <>
              <p className="metric-helper capital-efficiency-next-steps-label">What can be done</p>
              <ul className="risk-checklist-bullets capital-efficiency-next-steps">
                {row.nextSteps.map((step) => (
                  <li key={`${row.position_key}-${step}`}>{step}</li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      </details>
    );
  }, [capitalEfficiencySummary?.minBprForRatio, capitalEfficiencySummary?.thetaROBPDisplayCapPct]);
  const checklistBuckets = useMemo(() => {
    const severityRank = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };
    const rows = [
      ...(priorityQueue?.act_now || []),
      ...(priorityQueue?.prepare || []),
    ];
    const grouped = new Map();
    rows.forEach((item, order) => {
      const symbol = String(item?.symbol || "Portfolio").trim();
      const positionId = String(item?.position_id || "").trim();
      const strategy = String(item?.strategy || "").trim().toLowerCase();
      const issue = String(item?.rule_trigger || "").trim();
      const next = String(item?.recommended_next_step || "Review").trim();
      const severity = String(item?.severity_tier || "MEDIUM").toUpperCase();
      if (!issue) return;
      const key = positionId
        ? `${symbol}|${positionId}`
        : `${symbol}|${strategy || "ticker"}`;
      if (!grouped.has(key)) {
        grouped.set(key, {
          key,
          symbol,
          positionId,
          strategy,
          issues: [],
          nextSteps: [],
          severity,
          order,
        });
      }
      const bucket = grouped.get(key);
      splitChecklistText(issue).forEach((issuePart) => {
        if (!bucket.issues.includes(issuePart)) bucket.issues.push(issuePart);
      });
      splitChecklistText(next).forEach((nextPart) => {
        if (!bucket.nextSteps.includes(nextPart)) bucket.nextSteps.push(nextPart);
      });
      if ((severityRank[severity] ?? 99) < (severityRank[bucket.severity] ?? 99)) {
        bucket.severity = severity;
      }
      if (order < bucket.order) bucket.order = order;
    });
    const allItems = [...grouped.values()]
      .map((item) => ({
        ...item,
        issueSummary: item.issues.join(" • "),
        nextSummary: item.nextSteps.join(" • "),
      }))
      .sort((a, b) => {
        const severityDiff = (severityRank[a.severity] ?? 99) - (severityRank[b.severity] ?? 99);
        if (severityDiff !== 0) return severityDiff;
        const symbolDiff = a.symbol.localeCompare(b.symbol);
        if (symbolDiff !== 0) return symbolDiff;
        return a.order - b.order;
      })
      .slice(0, 12);
    const portfolioItems = allItems.filter((item) => item.symbol.toUpperCase() === "PORTFOLIO");
    const positionItems = allItems.filter((item) => item.symbol.toUpperCase() !== "PORTFOLIO");
    return { positionItems, portfolioItems };
  }, [priorityQueue?.act_now, priorityQueue?.prepare]);
  const positionChecklistBySymbol = useMemo(() => {
    const map = new Map();
    (checklistBuckets.positionItems || []).forEach((item) => {
      const key = String(item.symbol || "").toUpperCase();
      if (!key) return;
      const strategyKey = String(item.strategy || "").toLowerCase();
      const positionIdKey = String(item.positionId || "").trim();
      if (positionIdKey) map.set(`POSITION:${positionIdKey}`, item);
      if (strategyKey) map.set(`SYMBOL:${key}|${strategyKey}`, item);
      if (!map.has(`SYMBOL:${key}`)) map.set(`SYMBOL:${key}`, item);
    });
    return map;
  }, [checklistBuckets.positionItems]);
  const portfolioChecklistItems = checklistBuckets.portfolioItems;
  const breadthSummary = breadthData?.summary || {};
  const breadthTiles = Array.isArray(breadthData?.tiles) ? breadthData.tiles : [];
  const breadthGroups = useMemo(() => {
    const groups = new Set(["all"]);
    breadthTiles.forEach((tile) => {
      const group = String(tile?.group || "").trim();
      if (group) groups.add(group);
    });
    return [...groups];
  }, [breadthTiles]);
  const normalizedBreadthTiles = useMemo(() => breadthTiles.map((tile) => {
    const iv5dPct = toFinite(tile?.ivx_5d_ch_pct)
      ?? toFinite(tile?.iv_5d_pct)
      ?? (toFinite(tile?.iv_chg_5d_pct) === null ? null : toFinite(tile?.iv_chg_5d_pct) * 100);
    const shock = toFinite(tile?.volshock);
    const tierMeta = String(tile?.iv_5d_tier || "").trim()
      ? { label: String(tile.iv_5d_tier).toUpperCase(), key: String(tile?.iv_5d_tier_key || "").toLowerCase() || "quiet" }
      : iv5dTierFromPct(iv5dPct);
    return {
      ...tile,
      iv5dPct,
      shock,
      absShock: shock === null ? null : Math.abs(shock),
      tierMeta,
    };
  }), [breadthTiles]);
  const filteredBreadthTiles = useMemo(() => {
    const threshold = signalLevelThreshold(breadthSignalLevel);
    return normalizedBreadthTiles
      .filter((tile) => {
        const abs5d = Math.abs(toFinite(tile.iv5dPct) ?? 0);
        if (breadthHideQuiet && abs5d < 3) return false;
        if (threshold > 0 && abs5d < threshold) return false;
        return true;
      })
      .sort((a, b) => {
        if (breadthSort === "iv5d") {
          if ((Math.abs(toFinite(a.iv5dPct) ?? 0)) !== (Math.abs(toFinite(b.iv5dPct) ?? 0))) {
            return Math.abs(toFinite(b.iv5dPct) ?? 0) - Math.abs(toFinite(a.iv5dPct) ?? 0);
          }
          return String(a.symbol || "").localeCompare(String(b.symbol || ""));
        }
        if (breadthSort === "group") {
          const g = String(a.group || "").localeCompare(String(b.group || ""));
          if (g !== 0) return g;
          return String(a.symbol || "").localeCompare(String(b.symbol || ""));
        }
        if (breadthSort === "liquidity") {
          const lr = liquidityRank(a.liquidityTier) - liquidityRank(b.liquidityTier);
          if (lr !== 0) return lr;
          if ((Math.abs(toFinite(a.shock) ?? 0)) !== (Math.abs(toFinite(b.shock) ?? 0))) {
            return Math.abs(toFinite(b.shock) ?? 0) - Math.abs(toFinite(a.shock) ?? 0);
          }
          return String(a.symbol || "").localeCompare(String(b.symbol || ""));
        }
        if ((Math.abs(toFinite(a.shock) ?? 0)) !== (Math.abs(toFinite(b.shock) ?? 0))) {
          return Math.abs(toFinite(b.shock) ?? 0) - Math.abs(toFinite(a.shock) ?? 0);
        }
        return String(a.symbol || "").localeCompare(String(b.symbol || ""));
      });
  }, [normalizedBreadthTiles, breadthHideQuiet, breadthSignalLevel, breadthSort]);
  const breadthVisibleTiles = useMemo(
    () => (breadthShowAll ? filteredBreadthTiles : filteredBreadthTiles.slice(0, 12)),
    [filteredBreadthTiles, breadthShowAll]
  );
  const hasAnyNonQuietBreadth = useMemo(
    () => normalizedBreadthTiles.some((tile) => Math.abs(toFinite(tile.iv5dPct) ?? 0) >= 3),
    [normalizedBreadthTiles]
  );
  const breadthExpansion = useMemo(() => {
    if (!filteredBreadthTiles.length) return null;
    const expanding = filteredBreadthTiles.filter((tile) => toFinite(tile.shock) !== null && toFinite(tile.shock) >= 0.75).length;
    return expanding / filteredBreadthTiles.length;
  }, [filteredBreadthTiles]);
  const breadthContraction = useMemo(() => {
    if (!filteredBreadthTiles.length) return null;
    const contracting = filteredBreadthTiles.filter((tile) => toFinite(tile.shock) !== null && toFinite(tile.shock) <= -0.75).length;
    return contracting / filteredBreadthTiles.length;
  }, [filteredBreadthTiles]);
  const breadthIntensity = useMemo(() => {
    if (!filteredBreadthTiles.length) return null;
    const top10 = filteredBreadthTiles
      .map((tile) => Math.abs(toFinite(tile.shock) ?? 0))
      .sort((a, b) => b - a)
      .slice(0, 10);
    if (!top10.length) return null;
    return top10.reduce((acc, v) => acc + v, 0) / top10.length;
  }, [filteredBreadthTiles]);
  const liveBreadthRegimeKey = regimeFromBreadth(breadthExpansion ?? 0, breadthContraction ?? 0, breadthIntensity ?? 0);
  const breadthRegime = breadthRegimeLabel(liveBreadthRegimeKey);
  const breadthLegend = Array.isArray(breadthSummary.iv_5d_tier_legend) ? breadthSummary.iv_5d_tier_legend : [];
  const breadthUpdatedAt = breadthData?.generated_at || null;
  const showBreadthSkeleton = breadthLoading && !normalizedBreadthTiles.length;
  const breadthExpandingCount = useMemo(
    () => filteredBreadthTiles.filter((tile) => toFinite(tile.shock) !== null && toFinite(tile.shock) >= 0.75).length,
    [filteredBreadthTiles]
  );
  const extremeCount = useMemo(
    () => filteredBreadthTiles.filter((tile) => String(tile?.tierMeta?.key || "") === "extreme").length,
    [filteredBreadthTiles]
  );
  const highCount = useMemo(
    () => filteredBreadthTiles.filter((tile) => String(tile?.tierMeta?.key || "") === "high").length,
    [filteredBreadthTiles]
  );
  const elevatedCount = useMemo(
    () => filteredBreadthTiles.filter((tile) => String(tile?.tierMeta?.key || "") === "elevated").length,
    [filteredBreadthTiles]
  );
  const breadthFooterText = !filteredBreadthTiles.length
    ? "No elevated dislocations detected."
    : extremeCount > 0
      ? `Extreme IV expansion detected in ${extremeCount} name${extremeCount === 1 ? "" : "s"}.`
      : highCount > 0
        ? `High IV expansion across ${highCount} name${highCount === 1 ? "" : "s"}.`
        : elevatedCount > 0
          ? `Moderate expansion across ${elevatedCount} name${elevatedCount === 1 ? "" : "s"}.`
          : "No elevated dislocations detected.";
  const breadthEmptyMessage = breadthHideQuiet && !hasAnyNonQuietBreadth
    ? "No elevated volatility expansion across monitored universe."
    : "No elevated dislocations detected.";
  const closestGuardrailSummary = closestGuardrail
    ? `${closestGuardrail.label} (${Math.round(closestGuardrail.meter * 100)}% of envelope)`
    : "N/A (insufficient data)";
  const noIdeaSignals = !ideasLoading && ideasFetchState !== "FAILED" && ideasTop.length === 0;
  const handleForceRefresh = useCallback(() => {
    loadReport({ showRefreshing: true });
    loadMarketTape();
    if (showSignalModules) {
      loadVolatilityBreadth({ showRefreshing: true, force: true });
      loadRecommendations({ generate: false, showRefreshing: true });
    }
  }, [loadMarketTape, loadRecommendations, loadReport, loadVolatilityBreadth, showSignalModules]);
  const dataStateTone = demoMode
    ? "demo"
    : isIdleFetch
      ? "idle"
    : isFailedFetch
      ? "failed"
      : isPartialFetch
        ? "partial"
        : "ok";
  const idleWindow = meta?.idle_mode || {};
  const idleWindowLabel =
    idleWindow?.start && idleWindow?.end && idleWindow?.timezone
      ? `${idleWindow.start}-${idleWindow.end} ${idleWindow.timezone}`
      : "05:00-22:00 America/Chicago";
  const dataStateText = demoMode
    ? "DEMO mode active — deterministic sample data."
    : isIdleFetch
      ? `LIVE mode — idle outside active window (${idleWindowLabel}).`
    : isFailedFetch
      ? "LIVE mode — fetch failed. Data unavailable."
      : isPartialFetch
        ? "LIVE mode — partial data. Some metrics are unavailable."
        : "LIVE mode — fetch OK.";
  const smtpStatusLabel = String(smtpHealth.status || "").toUpperCase() === "OK" ? "OK" : "FAIL";
  const dataStateWithSmtp = `${dataStateText} Gmail SMTP: ${smtpStatusLabel}.`;
  const deltaUtilization = useMemo(() => {
    if (!Number.isFinite(delta) || !Number.isFinite(deltaLimitAbs) || deltaLimitAbs <= 0) return null;
    return Math.abs(delta) / deltaLimitAbs;
  }, [delta, deltaLimitAbs]);
  const weakCoverageCount = Math.round(toFinite(strategyHealth?.weakExpectedMoveCoverageCount) ?? 0);
  const weakCoverageRatio = positionCards.length > 0 ? weakCoverageCount / positionCards.length : 0;
  const topConcentrationPctNetLiq = toFinite(concentrationSummary?.topByConcentration?.bprPctNetLiq);
  const topConcentrationLimitPct = toFinite(concentrationSummary?.topByConcentration?.bprLimitPctNetLiq);
  const topConcentrationUtilization = toFinite(concentrationSummary?.topByConcentration?.concentrationUtilization);
  const highGammaNearExpiryCount = useMemo(
    () => positionCards.filter((row) => row.dte < 7 && gammaLevel(row.position) === "High").length,
    [positionCards]
  );
  const criticalHighTouchCount = useMemo(
    () => positionCards.filter((row) => row.dte <= 30 && (toFinite(row?.position?.touch_probability) ?? 0) > 0.65).length,
    [positionCards]
  );
  const elevatedHighTouchCount = useMemo(
    () => positionCards.filter((row) => row.dte > 30 && (toFinite(row?.position?.touch_probability) ?? 0) > 0.65).length,
    [positionCards]
  );
  const portfolioHealthState = useMemo(() => {
    const redConditions = [];
    const amberConditions = [];
    if (bprPct !== null && bprPct > 1) {
      redConditions.push(`BPR usage ${fmtPct(bprPct, { digits: 1 })} is above 100%`);
    } else if (bprPct !== null && bprPct > 0.85) {
      amberConditions.push(`BPR usage ${fmtPct(bprPct, { digits: 1 })} is above 85%`);
    }
    if (deltaUtilization !== null && deltaUtilization > 1) {
      redConditions.push(`Delta envelope breached at ${(deltaUtilization * 100).toFixed(0)}% utilization`);
    } else if (deltaUtilization !== null && deltaUtilization > 0.8) {
      amberConditions.push(`Delta utilization is ${(deltaUtilization * 100).toFixed(0)}% of envelope`);
    }
    if (highGammaNearExpiryCount > 0) {
      redConditions.push(`${highGammaNearExpiryCount} position${highGammaNearExpiryCount === 1 ? "" : "s"} with DTE < 7 and high gamma risk`);
    }
    if (criticalHighTouchCount > 0) {
      redConditions.push(`${criticalHighTouchCount} position${criticalHighTouchCount === 1 ? "" : "s"} inside 30 DTE have touch probability above 65%`);
    }
    if (elevatedHighTouchCount > 0) {
      amberConditions.push(`${elevatedHighTouchCount} position${elevatedHighTouchCount === 1 ? "" : "s"} above 30 DTE have elevated touch probability`);
    }
    if (weakCoverageRatio > 0.3) {
      amberConditions.push(`Weak strike coverage in ${weakCoverageCount}/${positionCards.length} positions`);
    }
    if (topConcentrationUtilization !== null && topConcentrationUtilization >= 1) {
      redConditions.push(`Top position BPR ${fmtPct(topConcentrationPctNetLiq, { digits: 1 })} meets or exceeds its ${fmtPct(topConcentrationLimitPct, { digits: 1 })} net-liquidity limit`);
    } else if (topConcentrationUtilization !== null && topConcentrationUtilization >= 0.8) {
      amberConditions.push(`Top position BPR is near its net-liquidity concentration limit`);
    }

    let key = "HEALTHY";
    if (redConditions.length > 0) {
      key = "ACTION_NEEDED";
    } else if (amberConditions.length > 0) {
      key = "MONITOR";
    }

    const label = key === "ACTION_NEEDED" ? "Action Needed" : key === "MONITOR" ? "Monitor" : "Healthy";
    const tone = key === "ACTION_NEEDED" ? "bad" : key === "MONITOR" ? "warn" : "good";
    const description =
      key === "ACTION_NEEDED"
        ? "Immediate adjustment required to bring portfolio risk back within plan."
        : key === "MONITOR"
          ? "Portfolio operating within limits but approaching risk boundaries."
          : "Portfolio fully within plan.";
    const reasons = [...redConditions, ...amberConditions];
    let suggestedAction = "Continue current plan and monitor daily.";
    if (redConditions.some((item) => item.toLowerCase().includes("delta"))) {
      suggestedAction = "Reduce directional exposure before adding new directional trades.";
    } else if (redConditions.some((item) => item.toLowerCase().includes("bpr"))) {
      suggestedAction = "Reduce exposure and avoid opening new risk until buying power normalizes.";
    } else if (highGammaNearExpiryCount > 0) {
      suggestedAction = "Roll or close near-expiry high-gamma positions to reduce tail risk.";
    } else if (criticalHighTouchCount > 0) {
      suggestedAction = "Defend tested positions by reducing size or rolling the tested side.";
    } else if (elevatedHighTouchCount > 0) {
      suggestedAction = "Monitor the tested side and prepare a roll plan; no immediate adjustment is required outside 30 DTE.";
    } else if (amberConditions.some((item) => item.toLowerCase().includes("delta"))) {
      suggestedAction = "Avoid adding additional bullish or bearish delta until utilization drops.";
    }
    return { key, label, tone, description, reasons, suggestedAction, redConditions, amberConditions };
  }, [
    bprPct,
    deltaUtilization,
    highGammaNearExpiryCount,
    criticalHighTouchCount,
    elevatedHighTouchCount,
    positionCards.length,
    topConcentrationLimitPct,
    topConcentrationPctNetLiq,
    topConcentrationUtilization,
    weakCoverageCount,
    weakCoverageRatio,
  ]);
  const isHealthyPortfolio = portfolioHealthState.key === "HEALTHY" && fetchState === "OK";
  const nearGammaWindowCount = useMemo(
    () => positionCards.filter((row) => {
      const dte = toFinite(row?.position?.dte);
      return dte !== null && dte <= 21;
    }).length,
    [positionCards]
  );
  const portfolioRiskRadarAxes = useMemo(() => {
    const totalPositions = positionCards.length;
    const axisTone = (score) => {
      if (score >= 85) return "bad";
      if (score >= 60) return "warn";
      return "good";
    };
    const bprAxisTone = (usedPct, capPct) => {
      if (usedPct === null) return "good";
      if (capPct !== null && capPct > 0) {
        if (usedPct <= capPct) return "good";
        if (usedPct <= capPct * 1.1) return "warn";
        return "bad";
      }
      return axisTone(Math.round(clamp(usedPct, 0, 1.25) * 100));
    };

    const deltaScoreRaw = deltaUtilization === null ? null : clamp(deltaUtilization, 0, 1.25) * 100;
    const gammaRatio = totalPositions > 0 ? (toFinite(strategyHealth?.positionsHighGammaRiskCount) ?? 0) / totalPositions : 0;
    const nearWindowRatio = totalPositions > 0 ? nearGammaWindowCount / totalPositions : 0;
    const gammaScoreRaw = clamp((gammaRatio * 0.7) + (nearWindowRatio * 0.3), 0, 1.25) * 100;
    const bprUtilizationRatio = bprPct === null
      ? null
      : (bprCapPct !== null && bprCapPct > 0 ? bprPct / bprCapPct : bprPct);
    const bprScoreRaw = bprUtilizationRatio === null ? null : clamp(bprUtilizationRatio, 0, 1.25) * 100;
    const concentrationScoreRaw = topConcentrationUtilization === null ? null : clamp(topConcentrationUtilization, 0, 1.25) * 100;
    const coverageScoreRaw = clamp(weakCoverageRatio, 0, 1.25) * 100;
    const dteRiskScoreRaw = clamp(totalPositions > 0 ? nearGammaWindowCount / totalPositions : 0, 0, 1.25) * 100;
    const topSymbol = concentrationSummary?.topByConcentration?.symbol || "N/A";
    const toAxis = (key, label, shortLabel, rawScore, helper, toneOverride = null) => {
      const score = rawScore === null ? 0 : Math.round(clamp(rawScore, 0, 100));
      return {
        key,
        label,
        shortLabel,
        score,
        rawScore,
        displayValue: rawScore === null ? "N/A" : `${Math.round(rawScore)}%`,
        helper,
        tone: toneOverride || axisTone(score),
      };
    };
    return [
      toAxis(
        "delta",
        "Delta Utilization",
        "Delta Utilization",
        deltaScoreRaw,
        delta === null || deltaLimitAbs === null
          ? "Net delta envelope unavailable"
          : `Net Δ ${fmtSigned(delta, 1)} vs ±${deltaLimitAbs.toFixed(1)}`
      ),
      toAxis(
        "gamma",
        "Gamma Risk",
        "Gamma Risk",
        gammaScoreRaw,
        totalPositions
          ? `${toFinite(strategyHealth?.positionsHighGammaRiskCount) ?? 0}/${totalPositions} high gamma`
          : "No open positions"
      ),
      toAxis(
        "bpr",
        "BPR Usage",
        "BPR Usage",
        bprScoreRaw,
        bprPct === null
          ? "BPR usage unavailable"
          : `${fmtPct(bprPct)} used${bprCapPct === null ? "" : ` of ${fmtPct(bprCapPct)} cap`}`,
        bprAxisTone(bprPct, bprCapPct)
      ),
      toAxis(
        "concentration",
        "Concentration",
        "Concentration",
        concentrationScoreRaw,
        topConcentrationPctNetLiq === null
          ? "No concentration data"
          : `${topSymbol} at ${fmtPct(topConcentrationPctNetLiq, { digits: 1 })} of net liq${topConcentrationLimitPct === null ? "" : ` (${fmtPct(topConcentrationLimitPct, { digits: 1 })} cap)`}`
      ),
      toAxis(
        "coverage",
        "Strike Coverage",
        "Strike Coverage",
        coverageScoreRaw,
        totalPositions
          ? `${weakCoverageCount}/${totalPositions} positions below 1.3x expected move`
          : "No open positions"
      ),
      toAxis(
        "dte",
        "Time (DTE) Risk",
        "DTE Risk",
        dteRiskScoreRaw,
        totalPositions
          ? `${nearGammaWindowCount}/${totalPositions} positions at or inside 21 DTE`
          : "No open positions"
      ),
    ];
  }, [
    bprCapPct,
    bprPct,
    concentrationSummary?.topByConcentration?.symbol,
    delta,
    deltaLimitAbs,
    deltaUtilization,
    nearGammaWindowCount,
    positionCards.length,
    strategyHealth?.positionsHighGammaRiskCount,
    topConcentrationLimitPct,
    topConcentrationPctNetLiq,
    topConcentrationUtilization,
    weakCoverageCount,
    weakCoverageRatio,
  ]);
  const portfolioRiskRadarGeometry = useMemo(() => {
    const size = 340;
    const center = size / 2;
    const radius = 116;
    const axisCount = Math.max(1, portfolioRiskRadarAxes.length);
    const angleStep = (Math.PI * 2) / axisCount;
    const pointAt = (angle, scorePct) => {
      const distance = (clamp(scorePct, 0, 100) / 100) * radius;
      return {
        x: center + Math.cos(angle) * distance,
        y: center + Math.sin(angle) * distance,
      };
    };
    const axisVectors = portfolioRiskRadarAxes.map((axis, index) => {
      const angle = (-Math.PI / 2) + (index * angleStep);
      const outerPoint = pointAt(angle, 100);
      const labelPoint = pointAt(angle, 117);
      const cosine = Math.cos(angle);
      const anchor = cosine > 0.3 ? "start" : cosine < -0.3 ? "end" : "middle";
      return {
        ...axis,
        angle,
        outerPoint,
        labelPoint,
        anchor,
      };
    });
    const polygonFor = (scorePct) =>
      axisVectors.map((axis) => {
        const point = pointAt(axis.angle, scorePct);
        return `${point.x},${point.y}`;
      }).join(" ");
    const dataPoints = axisVectors.map((axis) => pointAt(axis.angle, axis.score));
    return {
      size,
      center,
      radius,
      axisVectors,
      dataPoints,
      ringPolygons: {
        inner: polygonFor(33),
        middle: polygonFor(66),
        outer: polygonFor(100),
      },
      dataPolygon: dataPoints.map((point) => `${point.x},${point.y}`).join(" "),
    };
  }, [portfolioRiskRadarAxes]);
  const netLiqDisplay = isFailedFetch ? "N/A" : showNetLiquidity ? fmtUsd(netLiq) : "$$$";
  const bprDisplay = isFailedFetch ? "N/A" : fmtUsd(account.bpr_used_usd);
  const deltaDisplay = isFailedFetch ? "N/A" : hasOpenPositions ? fmtSigned(delta, 1) : "Neutral (Flat)";
  const thetaDisplay = isFailedFetch ? "N/A" : fmtUsd(theta);
  useEffect(() => {
    setShowGuardrailBreakdown(!guardrailsClean && guardrails.length > 0);
    if (guardrailsClean) setOpenGuardrailId("");
  }, [guardrailsClean, guardrails.length]);

  useEffect(() => {
    setShowRiskContextDetails(showFullRiskContextLayer);
  }, [showFullRiskContextLayer]);

  if (loading && !data) {
    return <main className="app loading">Loading portfolio view...</main>;
  }

  return (
    <main className="app">
      <div className="top-tools">
        <label className="demo-toggle" title="Show or hide Priority Queue panel">
          <span>Priority Queue</span>
          <button
            type="button"
            className={`demo-switch ${showPriorityQueue ? "on" : "off"}`}
            aria-pressed={showPriorityQueue}
            onClick={() => setShowPriorityQueue((prev) => !prev)}
          >
            <span className="knob" />
          </button>
        </label>
        <label className="demo-toggle" title="Show or hide Volatility Breadth and Trade Ideas panels">
          <span>Signal Modules</span>
          <button
            type="button"
            className={`demo-switch ${showSignalModules ? "on" : "off"}`}
            aria-pressed={showSignalModules}
            onClick={() => setShowSignalModules((prev) => !prev)}
          >
            <span className="knob" />
          </button>
        </label>
        <label className="demo-toggle" title="Show or hide Daily Guardrails panel">
          <span>Daily Guardrails</span>
          <button
            type="button"
            className={`demo-switch ${showGuardrailsSection ? "on" : "off"}`}
            aria-pressed={showGuardrailsSection}
            onClick={() => setShowGuardrailsSection((prev) => !prev)}
          >
            <span className="knob" />
          </button>
        </label>
        <label className="demo-toggle" title="Show or hide Net Liquidity value">
          <span>Net Liquidity</span>
          <button
            type="button"
            className={`demo-switch ${showNetLiquidity ? "on" : "off"}`}
            aria-pressed={showNetLiquidity}
            onClick={() => setShowNetLiquidity((prev) => !prev)}
          >
            <span className="knob" />
          </button>
        </label>
        <label className="demo-toggle" title="Switch between deterministic demo payload and live broker data">
          <span>Demo Data</span>
          <button
            type="button"
            className={`demo-switch ${demoMode ? "on" : "off"}`}
            aria-pressed={demoMode}
            onClick={() => setDemoMode((prev) => !prev)}
          >
            <span className="knob" />
          </button>
        </label>
        <button
          type="button"
          className="link-button debug-link"
          onClick={runSmtpTest}
          disabled={smtpTesting}
          title={`Send SMTP test email to ${smtpHealth.recipient || "anirudh.annamaneni1@gmail.com"}`}
        >
          {smtpTesting ? "Testing SMTP..." : "Test SMTP Email"}
        </button>
        {import.meta.env.DEV ? (
          <button type="button" className="link-button debug-link" onClick={exportDebugReport}>
            Debug Export
          </button>
        ) : null}
      </div>

      <section className={`data-state-banner ${dataStateTone}`}>
        {dataStateWithSmtp}
      </section>

      {error ? (
        <section className="banner banner-collapsible">
          <div className="banner-line">
            <strong>{demoMode ? "Demo data issue:" : "Live data issue:"}</strong> {summarizeError(error)}
          </div>
          {String(error).length > summarizeError(error).length ? (
            <button
              type="button"
              className="banner-toggle"
              onClick={() => setShowErrorDetails((v) => !v)}
            >
              {showErrorDetails ? "Hide details" : "Show details"}
            </button>
          ) : null}
          {showErrorDetails ? <pre className="banner-detail">{error}</pre> : null}
        </section>
      ) : null}

      <section className={`hero-card ${isHealthyPortfolio ? "hero-green" : ""}`}>
        <div className="hero-left">
          <p className="eyebrow">Daily Review Summary</p>
          <h1>Portfolio Health</h1>
          <p className="meta-line">
            Last updated: {fmtClock(lastUpdatedAt)}
          </p>
          <button
            type="button"
            className={`portfolio-status-indicator tone-${portfolioHealthState.tone}`}
            onClick={() => setShowPortfolioStatusDetails((value) => !value)}
            aria-expanded={showPortfolioStatusDetails}
          >
            <span className="status-dot" aria-hidden="true" />
            <span>{portfolioHealthState.label}</span>
          </button>
          {showPortfolioStatusDetails ? (
            <div className="portfolio-status-details">
              <p className="metric-helper"><strong>Portfolio Status:</strong> {portfolioHealthState.label}</p>
              {portfolioHealthState.reasons.length ? (
                <>
                  <p className="metric-helper"><strong>Reasons</strong></p>
                  <ul className="risk-checklist-bullets">
                    {portfolioHealthState.reasons.map((reason) => (
                      <li key={`status-reason-${reason}`}>{reason}</li>
                    ))}
                  </ul>
                </>
              ) : null}
              <p className="metric-helper"><strong>Suggested action:</strong> {portfolioHealthState.suggestedAction}</p>
            </div>
          ) : null}
          {demoMode ? <span className="demo-badge">DEMO MODE</span> : null}
        </div>
        <div className="hero-right">
          <button type="button" className="refresh-button" onClick={handleForceRefresh} disabled={refreshing}>
            {refreshing ? "Refreshing..." : "Force Refresh"}
          </button>
        </div>
      </section>

      <section className="panel portfolio-risk-radar-panel">
        <div className="portfolio-risk-radar-head">
          <h2>Portfolio Risk Radar</h2>
          <p className="metric-helper">Center = safe · outer ring = risk zone</p>
        </div>
        <div className="portfolio-risk-radar-layout">
          <div className="portfolio-risk-radar-chart-wrap">
            <svg
              className="portfolio-risk-radar-chart"
              viewBox={`0 0 ${portfolioRiskRadarGeometry.size} ${portfolioRiskRadarGeometry.size}`}
              role="img"
              aria-label="Portfolio risk radar"
            >
              <polygon className="risk-radar-ring ring-red" points={portfolioRiskRadarGeometry.ringPolygons.outer} />
              <polygon className="risk-radar-ring ring-amber" points={portfolioRiskRadarGeometry.ringPolygons.middle} />
              <polygon className="risk-radar-ring ring-green" points={portfolioRiskRadarGeometry.ringPolygons.inner} />
              {portfolioRiskRadarGeometry.axisVectors.map((axis) => (
                <line
                  key={`radar-axis-line-${axis.key}`}
                  x1={portfolioRiskRadarGeometry.center}
                  y1={portfolioRiskRadarGeometry.center}
                  x2={axis.outerPoint.x}
                  y2={axis.outerPoint.y}
                  className="risk-radar-axis-line"
                />
              ))}
              {portfolioRiskRadarGeometry.axisVectors.map((axis) => {
                const words = String(axis.shortLabel || axis.label).split(" ");
                const firstLine = words[0];
                const secondLine = words.length > 1 ? words.slice(1).join(" ") : "";
                return (
                  <text
                    key={`radar-axis-label-${axis.key}`}
                    x={axis.labelPoint.x}
                    y={axis.labelPoint.y}
                    textAnchor={axis.anchor}
                    className="risk-radar-axis-label"
                  >
                    <tspan x={axis.labelPoint.x}>{firstLine}</tspan>
                    {secondLine ? <tspan x={axis.labelPoint.x} dy="1.05em">{secondLine}</tspan> : null}
                  </text>
                );
              })}
              <polygon className="risk-radar-shape" points={portfolioRiskRadarGeometry.dataPolygon} />
              {portfolioRiskRadarGeometry.dataPoints.map((point, index) => (
                <circle
                  key={`radar-point-${portfolioRiskRadarAxes[index]?.key || index}`}
                  cx={point.x}
                  cy={point.y}
                  r="4"
                  className={`risk-radar-point tone-${portfolioRiskRadarAxes[index]?.tone || "good"}`}
                />
              ))}
              <circle
                cx={portfolioRiskRadarGeometry.center}
                cy={portfolioRiskRadarGeometry.center}
                r="10"
                className="risk-radar-core"
              />
            </svg>
          </div>
          <div className="portfolio-risk-radar-metrics">
            {portfolioRiskRadarAxes.map((axis) => (
              <article key={`radar-axis-${axis.key}`} className={`risk-radar-metric tone-${axis.tone}`}>
                <div className="risk-radar-metric-top">
                  <span>{axis.label}</span>
                  <strong>{axis.displayValue}</strong>
                </div>
                <p className="metric-helper">{axis.helper}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="metrics-strip">
        <article className="metric-card metric-secondary">
          <p className="metric-label">{!hasOpenPositions && netLiq === 0 ? "Account Balance" : "Net Liquidity"}</p>
          <p className="metric-value">{netLiqDisplay}</p>
          <p className="metric-helper">
            {!hasOpenPositions && netLiq === 0
              ? "Cash account / unfunded"
              : "Portfolio base capital"}
          </p>
        </article>
        <article className="metric-card">
          <p className="metric-label">BP Usage</p>
          <p className="metric-value">{bprDisplay}</p>
          <p className="metric-helper">
            {isFailedFetch || bprPct === null || bprCapPct === null
              ? "N/A"
              : `${fmtPct(bprPct)} of ${fmtPct(bprCapPct)} configured cap`}
          </p>
          <div className={`bar ${isFailedFetch || bprPct === null || bprCapPct === null ? "bar-na" : ""}`}>
            <span style={{ width: `${barPct(bprPct, bprCapPct)}%` }} />
          </div>
        </article>
        <article className="metric-card">
          <p className="metric-label">Options Net Delta</p>
          <p className="metric-value">{deltaDisplay}</p>
          <p className="metric-helper">
            {!hasOpenPositions
              ? "No open directional exposure"
              : isFailedFetch || deltaLimitAbs === null
                ? "Net delta envelope N/A"
                : `Net delta envelope ±${deltaLimitAbs.toFixed(1)}`}
          </p>
          {hasOpenPositions ? (
            <div className={`bar ${isFailedFetch || delta === null || deltaLimitAbs === null ? "bar-na" : ""}`}>
              <span style={{ width: `${barPct(Math.abs(delta || 0), deltaLimitAbs)}%` }} />
            </div>
          ) : null}
        </article>
        <article className="metric-card">
          <p className="metric-label">{hasOpenPositions ? "Theta Yield" : "Theta"}</p>
          <p className="metric-value">{thetaDisplay}</p>
          <p className="metric-helper">
            {!hasOpenPositions
              ? "No income positions"
              : isFailedFetch || thetaRatio === null
                ? "N/A"
                : `${fmtPct(thetaRatio, { digits: 3 })} (${thetaZone} zone)`}
          </p>
          {hasOpenPositions ? (
            <div className={`bar ${isFailedFetch || theta === null || thetaBandMaxUsd === null ? "bar-na" : ""}`}>
              <span style={{ width: `${barPct(theta, thetaBandMaxUsd)}%` }} />
            </div>
          ) : null}
        </article>
      </section>

      <section className="market-tape-section" aria-label="Market tape">
        <p className="market-tape-title">Market</p>
        <div className="market-tape-strip">
          {marketTapeCards.map((item) => {
            const tone = tapeTone(item.pctChange);
            const intensity = tapeIntensityClass(item.pctChange);
            const stale = item.stale || marketTapeGlobalStale;
            const noData = item.pctChange === null || item.status === "unavailable";
            const eventTag = marketTapeEventTag(item.symbol, item.pctChange);
            const ibitBoost = String(item.symbol || "").toUpperCase() === "IBIT" && toFinite(item.pctChange) !== null && toFinite(item.pctChange) > 2;
            const tooltip = [
              `Last: ${fmtTapeNum(item.last)}`,
              `Prior close: ${fmtTapeNum(item.priorClose)}`,
              `Updated: ${item.updatedAt ? new Date(item.updatedAt).toLocaleTimeString() : "N/A"}`,
              `Source: ${item.source || "N/A"}`,
            ].join("\n");
            return (
              <article
                key={item.symbol}
                className={`metric-card market-tape-card ${intensity} ${noData ? "unavailable" : ""} ${showTapeSkeleton ? "loading" : ""}`}
                title={tooltip}
              >
                <p className="metric-label market-tape-label">
                  {item.label}
                  {ibitBoost ? <span className="market-tape-ibit-dot" title="Bitcoin moved > 2% today">●</span> : null}
                  {stale ? <span className="market-tape-stale-dot" title="Data delayed">•</span> : null}
                </p>
                <p className={`metric-value market-tape-value tone-${tone}`}>{fmtDayChangePct(item.pctChange)}</p>
                <p className="metric-helper">Today</p>
                {eventTag ? <p className="market-tape-event-tag">{eventTag}</p> : null}
              </article>
            );
          })}
        </div>
        {marketTapeLoading ? <p className="metric-helper market-tape-loading">Loading market tape...</p> : null}
        {!marketTapeLoading && marketTapeError ? <p className="metric-helper market-tape-loading">{marketTapeError}</p> : null}
      </section>

      {showSignalModules ? (
      <section className="panel breadth-panel" aria-label="Volatility breadth heatmap">
        <div className="breadth-head">
          <div className="breadth-head-left">
            <h2>Volatility Breadth</h2>
            <p className="trade-ideas-subtitle">Monitored universe IV expansion vs contraction</p>
            <p className="breadth-meta-inline">
              Regime: {breadthRegime} · Intensity {breadthIntensity === null ? "N/A" : `${breadthIntensity.toFixed(2)}x`} · {breadthExpandingCount} expanding
            </p>
          </div>
          <div className="breadth-head-right">
            <div className="breadth-tier-guide">
              <button type="button" className="breadth-tier-guide-btn">ⓘ Tier Guide</button>
              {breadthLegend.length ? (
                <div className="breadth-tier-guide-popover">
                  {breadthLegend.map((item) => (
                    <p key={item.tier}>{item.tier} {item.range}</p>
                  ))}
                </div>
              ) : null}
            </div>
            <span className="breadth-updated">Updated {breadthUpdatedAt ? new Date(breadthUpdatedAt).toLocaleTimeString() : "N/A"}</span>
          </div>
        </div>
        <div className="breadth-controls">
          <div className="breadth-control-group scope">
            <select className="ideas-select" value={breadthTier} onChange={(e) => setBreadthTier(e.target.value)} aria-label="Tier filter">
              <option value="A+B">A+B tiers</option>
              <option value="A">A tier</option>
              <option value="ALL">All monitored</option>
            </select>
            <select className="ideas-select" value={breadthGroup} onChange={(e) => setBreadthGroup(e.target.value)} aria-label="Group filter">
              {breadthGroups.map((group) => (
                <option key={group} value={group}>
                  {group === "all" ? "All groups" : group}
                </option>
              ))}
            </select>
          </div>
          <div className="breadth-control-group signals">
            <label className="ideas-explain-toggle">
              <input type="checkbox" checked={breadthHideQuiet} onChange={(e) => setBreadthHideQuiet(e.target.checked)} />
              Hide Quiet (&lt;3%)
            </label>
            <label className="ideas-explain-toggle">
              <input type="checkbox" checked={breadthHideEarnings} onChange={(e) => setBreadthHideEarnings(e.target.checked)} />
              Hide earnings ≤ 7D
            </label>
            <label className="ideas-explain-toggle">
              <input type="checkbox" checked={breadthIncludeC} onChange={(e) => setBreadthIncludeC(e.target.checked)} />
              Include C tier
            </label>
          </div>
          <div className="breadth-control-group view">
            <select className="ideas-select" value={breadthSignalLevel} onChange={(e) => setBreadthSignalLevel(e.target.value)} aria-label="Signal level">
              <option value="elevated">Signal: Elevated+</option>
              <option value="high">Signal: High+</option>
              <option value="extreme">Signal: Extreme only</option>
              <option value="all">Signal: All</option>
            </select>
            <select className="ideas-select" value={breadthSort} onChange={(e) => setBreadthSort(e.target.value)} aria-label="Sort tiles">
              <option value="shock">Sort: Shock desc</option>
              <option value="iv5d">Sort: 5D change desc</option>
              <option value="group">Sort: Group</option>
              <option value="liquidity">Sort: Liquidity</option>
            </select>
            <button
              type="button"
              className="ideas-refresh"
              onClick={() => loadVolatilityBreadth({ showRefreshing: true, force: true })}
              disabled={breadthRefreshing}
            >
              {breadthRefreshing ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>
        {breadthError ? <p className="ideas-error">{summarizeError(breadthError, 220)}</p> : null}
        {showBreadthSkeleton ? (
          <div className="breadth-grid">
            {Array.from({ length: 20 }).map((_v, index) => (
              <div key={`skeleton-${index}`} className="breadth-tile loading" />
            ))}
          </div>
        ) : !filteredBreadthTiles.length ? (
          <div className="ideas-empty ideas-empty-compact">
            <p>{breadthEmptyMessage}</p>
          </div>
        ) : (
          <>
          <p className="breadth-grid-title">Top Volatility Dislocations</p>
          <div className="breadth-grid">
            {breadthVisibleTiles.map((tile) => {
              const shock = toFinite(tile?.shock);
              const shockIntensity = String(tile?.shock_intensity_bucket ?? "").trim();
              const tone = Number.isFinite(Number(shockIntensity))
                ? `shock-${Math.max(0, Math.min(4, Number(shockIntensity)))}`
                : shockIntensityClass(shock);
              const arrow = shockArrow(shock);
              const shockSignClass = shock === null ? "flat" : (shock > 0 ? "up" : (shock < 0 ? "down" : "flat"));
              const iv5dPct = toFinite(tile?.iv5dPct);
              const tierMeta = tile?.tierMeta || iv5dTierFromPct(iv5dPct);
              const key = String(tile?.symbol || "");
              const expanded = expandedBreadthSymbol === key;
              const tooltip = [
                `IV: ${toFinite(tile?.iv_current) === null ? "N/A" : `${(toFinite(tile.iv_current) * 100).toFixed(1)}%`}`,
                `+1D: ${toFinite(tile?.iv_chg_1d_pct) === null ? "N/A" : `${(toFinite(tile.iv_chg_1d_pct) * 100).toFixed(1)}%`}`,
                `IVx 5D (tastytrade): ${iv5dPct === null ? "N/A" : `${iv5dPct >= 0 ? "+" : ""}${iv5dPct.toFixed(1)}%`} (${tierMeta.label})`,
                `z20: ${toFinite(tile?.iv_z20) === null ? "N/A" : toFinite(tile.iv_z20).toFixed(2)}`,
                `IVR: ${toFinite(tile?.ivr) === null ? "N/A" : toFinite(tile.ivr).toFixed(0)}`,
                `Earnings: ${toFinite(tile?.earnings_in_days) === null ? "N/A" : `${Math.round(toFinite(tile.earnings_in_days))}D`}`,
                `Source: ${String(tile?.ivx_5d_ch_source || "tastytrade_direct") === "tastytrade_direct" ? "tastytrade market-metrics" : "computed fallback"}`,
              ].join("\n");
              return (
                <button
                  key={key}
                  type="button"
                  className={`breadth-tile ${tone} tier-${tierMeta.key} ${tile?.tile_pop ? "pop" : ""} ${expanded ? "expanded" : ""}`}
                  title={tooltip}
                  onClick={() => setExpandedBreadthSymbol((current) => (current === key ? "" : key))}
                >
                  <div className="breadth-tile-top">
                    <strong>{tile.symbol}</strong>
                    <em className={`breadth-tier-chip tier-${tierMeta.key}`}>{tierMeta.label}</em>
                  </div>
                  <div className={`breadth-tile-mid ${shockSignClass}`}>
                    <span>{iv5dPct === null ? "N/A" : `${iv5dPct >= 0 ? "+" : ""}${iv5dPct.toFixed(1)}%`}</span>
                    <small className="breadth-shock-value">
                      <span className="breadth-shock-arrow">{arrow}</span>
                      {shock === null ? "Shock N/A" : `Shock ${shock.toFixed(2)}`}
                    </small>
                  </div>
                  {tile?.tile_pop ? <em className="breadth-pop-dot" title="Confirmed move: +5D and shock both elevated">●</em> : null}
                  {tile.tag === "EVENT" ? <em className="breadth-badge">E</em> : null}
                  {expanded ? (
                    <div className="breadth-detail">
                      <p>Group: {tile.group}</p>
                      <p>Tier: {tile.liquidityTier}</p>
                      <p>Preferred: {(tile.preferredStrategies || []).slice(0, 2).join(", ") || "N/A"}</p>
                    </div>
                  ) : null}
                </button>
              );
            })}
          </div>
          {filteredBreadthTiles.length > 12 ? (
            <div className="breadth-more-row">
              <button type="button" className="link-button" onClick={() => setBreadthShowAll((v) => !v)}>
                {breadthShowAll ? "Show Top 12" : `Show All (${filteredBreadthTiles.length})`}
              </button>
            </div>
          ) : null}
          </>
        )}
        <p className="guardrail-calm">{breadthFooterText}</p>
      </section>
      ) : null}

      {isFailedFetch ? (
        <section className="panel failed-detail-panel">
          <h2>Live data unavailable</h2>
          <p>No priority evaluation — live data unavailable.</p>
          <div className="failed-actions">
            <button type="button" className="refresh-button" onClick={handleForceRefresh} disabled={refreshing}>
              {refreshing ? "Retrying..." : "Retry"}
            </button>
            {!demoMode ? (
              <button type="button" className="link-button" onClick={() => setDemoMode(true)}>
                Switch to Demo Data
              </button>
            ) : null}
          </div>
        </section>
      ) : (
        <>
          {showPriorityQueue ? (
            <section className="panel focus-panel priority-panel">
              <h2>Priority Queue</h2>
              {showPriorityColumns ? (
                <div className="priority-lanes">
                  {priorityQueue.act_now?.length ? (
                    <article className="priority-lane priority-act-now">
                      <h3>Act Now</h3>
                      <ul className="priority-items">
                        {priorityQueue.act_now.slice(0, 4).map((item) => (
                          <li key={`${item.rule_id}-${item.symbol || ""}-${item.position_id || ""}`}>
                            <span className={`severity-badge ${severityClass(item.severity_tier)}`}>{item.severity_tier}</span>
                            <span>{item.rule_trigger}</span>
                            <span className="metric-helper">Next: {item.recommended_next_step}</span>
                          </li>
                        ))}
                      </ul>
                    </article>
                  ) : null}

                  {priorityQueue.prepare?.length ? (
                    <article className="priority-lane priority-prepare">
                      <h3>Prepare</h3>
                      <ul className="priority-items">
                        {priorityQueue.prepare.slice(0, 4).map((item) => (
                          <li key={`${item.rule_id}-${item.symbol || ""}-${item.position_id || ""}`}>
                            <span className={`severity-badge ${severityClass(item.severity_tier)}`}>{item.severity_tier}</span>
                            <span>{item.rule_trigger}</span>
                            <span className="metric-helper">Next: {item.recommended_next_step}</span>
                          </li>
                        ))}
                      </ul>
                    </article>
                  ) : null}

                  {(showMaintenanceLane || !isGreenPortfolio) && priorityQueue.maintain?.length ? (
                    <article className="priority-lane priority-maintain">
                      <h3>Maintain</h3>
                      <ul className="priority-items">
                        {priorityQueue.maintain.slice(0, 4).map((item) => (
                          <li key={`${item.rule_id}-${item.symbol || ""}-${item.position_id || ""}`}>
                            <span className={`severity-badge ${severityClass(item.severity_tier)}`}>{item.severity_tier}</span>
                            <span>{item.rule_trigger}</span>
                            <span className="metric-helper">Next: {item.recommended_next_step}</span>
                          </li>
                        ))}
                      </ul>
                    </article>
                  ) : null}
                </div>
              ) : (
                <div className="priority-stable">
                  <strong>System stable. No priority actions.</strong>
                  {maintainCount ? (
                    <button type="button" className="link-button" onClick={() => setShowMaintenanceLane((v) => !v)}>
                      {showMaintenanceLane ? "Hide Maintenance" : `Show Maintenance (${maintainCount})`}
                    </button>
                  ) : null}
                </div>
              )}
              {showSubtleMarketContextLine ? (
                <p className="market-context-inline">{subtleMarketContextText}</p>
              ) : null}
            </section>
          ) : null}

          {showSignalModules ? (
          <section className={`panel trade-ideas-panel ${ideasLimitedMode ? "limited" : ""}`}>
            <div className="trade-ideas-head">
              <div>
                <h2>Today&apos;s Trade Ideas</h2>
                <p className="trade-ideas-subtitle">
                  Signal-driven opportunities based on IV regime + your portfolio guardrails
                </p>
                <div className="trade-ideas-badges">
                  <span className="idea-chip">IV Regime: {String(ideasData?.market_context?.volatility_regime || "UNKNOWN").toUpperCase()}</span>
                  <span className="idea-chip">IV Expansion Threshold: {layeredThresholdLabel}</span>
                </div>
              </div>
              <div className="trade-ideas-controls">
                <select
                  className="ideas-select"
                  value={ideasUniverse}
                  onChange={(event) => setIdeasUniverse(event.target.value)}
                  aria-label="Universe"
                >
                  <option value="all">All monitored</option>
                  <option value="etf">ETFs only</option>
                  <option value="mega_cap_tech">Mega-cap tech</option>
                  <option value="crypto_proxy">Crypto proxies</option>
                </select>
                <div className="ideas-intent-group" role="tablist" aria-label="Strategy intent">
                  {[
                    { key: "income", label: "Income" },
                    { key: "neutral", label: "Neutral" },
                    { key: "directional", label: "Directional" },
                    { key: "hedge", label: "Hedge" },
                  ].map((intent) => (
                    <button
                      key={intent.key}
                      type="button"
                      className={`ideas-intent-btn ${ideasIntent === intent.key ? "active" : ""}`}
                      onClick={() => setIdeasIntent(intent.key)}
                    >
                      {intent.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="ideas-refresh"
                  onClick={() => loadRecommendations({ generate: true, showRefreshing: true })}
                  disabled={ideasRefreshing}
                >
                  {ideasRefreshing ? "Refreshing..." : "Refresh"}
                </button>
                <label className="ideas-explain-toggle">
                  <input
                    type="checkbox"
                    checked={showIdeasExplain}
                    onChange={(event) => setShowIdeasExplain(event.target.checked)}
                  />
                  Explain
                </label>
                <span className="metric-helper">
                  Updated {ideasUpdatedAt ? new Date(ideasUpdatedAt).toLocaleTimeString() : "N/A"}
                </span>
                <span className="metric-helper ideas-streak">
                  {ideasTodayCount} ideas today · {streakDaysWithTwoPlus} of last {streakLookbackDays} days had 2+ ideas
                </span>
              </div>
            </div>

            {ideasLimitedMode ? (
              <div className="ideas-limited-banner">{ideasLimitedReason}</div>
            ) : null}
            {marketContextLines.length ? (
              <div className="market-context-block">
                <p className="metric-helper">Market Context</p>
                <div className="market-context-lines">
                  {marketContextLines.map((line) => (
                    <span key={line}>• {line}</span>
                  ))}
                </div>
              </div>
            ) : null}
            <p className="ideas-scanner-summary">
              Scanned {scannedNames ?? "N/A"} names · {minorSpikesFiltered ?? 0} minor spikes filtered · {passedQualityThreshold ?? 0} passed quality threshold
            </p>
            <p className="ideas-scanner-summary">
              Signal Strength: {signalStrength} · IV Expansion Breadth: {ivExpansionBreadthPct === null ? "N/A" : `${(ivExpansionBreadthPct * 100).toFixed(0)}% of universe`}
            </p>
            {(opportunityRadar && Object.keys(opportunityRadar).length) ? (
              <div className="ideas-radar">
                <div className="ideas-radar-row">
                  <span>Opportunity Radar</span>
                  <span>Income</span>
                  <div className="ideas-radar-track"><span style={{ width: `${Math.round((toFinite(opportunityRadar.income) ?? 0) * 100)}%` }} /></div>
                </div>
                <div className="ideas-radar-row compact">
                  <span>Neutral</span>
                  <div className="ideas-radar-track"><span style={{ width: `${Math.round((toFinite(opportunityRadar.neutral) ?? 0) * 100)}%` }} /></div>
                  <span>Directional</span>
                  <div className="ideas-radar-track"><span style={{ width: `${Math.round((toFinite(opportunityRadar.directional) ?? 0) * 100)}%` }} /></div>
                  <span>Hedge</span>
                  <div className="ideas-radar-track"><span style={{ width: `${Math.round((toFinite(opportunityRadar.hedge) ?? 0) * 100)}%` }} /></div>
                </div>
              </div>
            ) : null}
            {ideasError ? <p className="ideas-error">{summarizeError(ideasError, 220)}</p> : null}

            {ideasLoading ? (
              <div className="ideas-loading">
                {[1, 2, 3].map((index) => (
                  <div key={index} className="ideas-skeleton-row" />
                ))}
              </div>
            ) : (
              noIdeaSignals ? (
                <div className="ideas-empty">
                  <div className="ideas-empty-icon">◔</div>
                  <p>{ideasEmptyHeadline}</p>
                  <span>{ideasEmptySubhead}</span>
                  {ideasNotes.length > 2 ? <span>{ideasNotes[2]}</span> : null}
                </div>
              ) : (
                <div className="ideas-rows">
                  {ideasTop.slice(0, 5).map((idea, index) => {
                    const ivrValue = toFinite(idea.ivr ?? idea.metrics?.ivr);
                    const iv5d = toFinite(idea.implied_volatility_index_5_day_change ?? idea.metrics?.ivx5dChPct);
                    const edgeScoreValue = toFinite(idea.edgeScore);
                    const rowTier = ideaEdgeTier(edgeScoreValue, idea.edge_tier);
                    const rowId = `${idea.candidate_id || idea.symbol || index}`;
                    const expanded = expandedIdeaId === rowId;
                    const warnings = Array.isArray(idea.warnings) ? idea.warnings : [];
                    const whyNow = String(idea.why_now || idea.reason_signal || idea.reasonOneLiner || "").trim();
                    const strategyLabel = `${idea.dte ?? "N/A"} DTE ${formatStrategyLabel(idea.strategy)}`;
                    const reason = String(idea.reasonOneLiner || idea.reason_1l || "").trim() || "Signal aligned with guardrails and portfolio context.";
                    return (
                      <article key={rowId} className={`idea-row tier-${rowTier}`}>
                        <div className="idea-row-head">
                          <div className="idea-ticker-line">
                            <strong>{idea.symbol || "N/A"}</strong>
                            {Number.isFinite(ivrValue) ? <span className="idea-chip">IVR {ivrValue.toFixed(1)}%</span> : null}
                            {Number.isFinite(iv5d) ? (
                              <span className="idea-chip">IVx 5dCh {iv5d >= 0 ? "+" : ""}{iv5d.toFixed(1)}%</span>
                            ) : null}
                            {idea.volatility_regime === "HIGH" ? <span className="idea-chip">VIX Spike</span> : null}
                            {idea.liquidity_tier ? <span className="idea-chip">Liquidity {idea.liquidity_tier}</span> : null}
                          </div>
                          <button
                            type="button"
                            className={`idea-chevron ${expanded ? "open" : ""}`}
                            onClick={() => setExpandedIdeaId((current) => (current === rowId ? "" : rowId))}
                            aria-expanded={expanded}
                          >
                            ▸
                          </button>
                        </div>
                        <div className="idea-edge-row">
                          <div className="idea-edge-track" role="img" aria-label={`Edge score ${edgeScoreValue?.toFixed(1) || "N/A"} out of 100`}>
                            <span className="idea-edge-fill" style={{ width: `${Math.max(0, Math.min(100, edgeScoreValue || 0))}%` }} />
                            <span className="idea-edge-tick tick-3" />
                            <span className="idea-edge-tick tick-6" />
                            <span className="idea-edge-tick tick-85" />
                          </div>
                          <span className="idea-edge-label">
                            Edge {edgeScoreValue === null ? "N/A" : `${edgeScoreValue.toFixed(1)}/100`} · {confidenceCopy(idea.confidence).replace("Confidence: ", "")}
                          </span>
                        </div>
                        <div className="idea-why-row">
                          {(Array.isArray(idea.driver_chips) ? idea.driver_chips : [])
                            .slice(0, 2)
                            .map((chip) => (
                              <span key={`${rowId}-${chip}`} className="idea-driver-chip">{chip}</span>
                            ))}
                        </div>
                        <p className="idea-strategy">{strategyLabel}</p>
                        <p className="idea-metrics-line">
                          BP {fmtUsd(idea.bp_estimate)} • Max Risk {fmtUsd(idea.max_loss_estimate)} • Theta {fmtSigned(idea.theta_estimate, 0)} • POP {fmtPct(idea.pop_proxy)}
                        </p>
                        <p className="idea-guardrail-line">
                          BPR after fill: {Number.isFinite(toFinite(idea?.metrics?.bprAfterFillPct))
                            ? `${fmtPct(idea.metrics.bprAfterFillPct)} (limit ${fmtPct(idea?.metrics?.bprLimitPct)})`
                            : "N/A"} • Net delta change: {Number.isFinite(toFinite(idea?.metrics?.netDeltaChangeEstimate))
                              ? fmtSigned(idea.metrics.netDeltaChangeEstimate, 2)
                              : "N/A"} {Number.isFinite(toFinite(idea?.metrics?.deltaEnvelope))
                                ? `(envelope ±${toFinite(idea.metrics.deltaEnvelope).toFixed(1)})`
                                : ""}
                        </p>
                        <p className="idea-reason" title={reason}>{reason}</p>
                        <div className="idea-actions">
                          <button type="button" className="idea-btn primary" onClick={() => submitIdeaFeedback(idea, "simulate")}>
                            Simulate
                          </button>
                          <button type="button" className="idea-btn" onClick={() => submitIdeaFeedback(idea, "watch")}>
                            Watch
                          </button>
                          <button type="button" className="idea-btn" onClick={() => submitIdeaFeedback(idea, "prefill")}>
                            Prefill
                          </button>
                        </div>
                        {expanded ? (
                          <div className="idea-expanded">
                            {showIdeasExplain ? (
                              <>
                                <div className="idea-detail-group">
                                  <h4>Signal Breakdown</h4>
                                  <ul className="tiny-list">
                                    {Number.isFinite(ivrValue) ? <li>IVR {ivrValue.toFixed(1)} (signal regime)</li> : null}
                                    {Number.isFinite(iv5d) ? <li>Implied-volatility-index 5-day-change {iv5d >= 0 ? "+" : ""}{iv5d.toFixed(2)}</li> : null}
                                    {idea.volatility_regime ? <li>Volatility regime {idea.volatility_regime}</li> : null}
                                    {whyNow ? <li>{whyNow}</li> : null}
                                  </ul>
                                </div>
                                <div className="idea-detail-group">
                                  <h4>Why This Strategy</h4>
                                  <ul className="tiny-list">
                                    <li>{strategyLabel} aligns to current intent ({formatStrategyLabel(idea.strategy_intent || idea.strategyType)})</li>
                                    <li>Portfolio-aware sizing and BP estimate included in rank</li>
                                    {Array.isArray(idea.driversTop) && idea.driversTop.length ? (
                                      <li>Top drivers: {idea.driversTop.join(", ")}</li>
                                    ) : null}
                                  </ul>
                                </div>
                                <div className="idea-detail-group">
                                  <h4>Driver Breakdown</h4>
                                  <table className="idea-breakdown-table">
                                    <tbody>
                                      <tr>
                                        <td>IV dislocation</td>
                                        <td>{Number.isFinite(toFinite(idea?.explain?.contributions?.iv)) ? toFinite(idea.explain.contributions.iv).toFixed(2) : "N/A"}</td>
                                      </tr>
                                      <tr>
                                        <td>Liquidity</td>
                                        <td>{Number.isFinite(toFinite(idea?.explain?.contributions?.liquidity)) ? toFinite(idea.explain.contributions.liquidity).toFixed(2) : "N/A"}</td>
                                      </tr>
                                      <tr>
                                        <td>Regime fit</td>
                                        <td>{Number.isFinite(toFinite(idea?.explain?.contributions?.regime)) ? toFinite(idea.explain.contributions.regime).toFixed(2) : "N/A"}</td>
                                      </tr>
                                      <tr>
                                        <td>Portfolio fit</td>
                                        <td>{Number.isFinite(toFinite(idea?.explain?.contributions?.portfolioFit)) ? toFinite(idea.explain.contributions.portfolioFit).toFixed(2) : "N/A"}</td>
                                      </tr>
                                    </tbody>
                                  </table>
                                </div>
                              </>
                            ) : null}
                            <div className="idea-detail-group">
                              <h4>Risk Notes</h4>
                              {warnings.length ? (
                                <ul className="tiny-list">
                                  {warnings.map((warning) => <li key={`${rowId}-${warning}`}>{warning}</li>)}
                                </ul>
                              ) : (
                                <p className="metric-helper">No immediate warnings.</p>
                              )}
                            </div>
                            {idea?.gates?.checks ? (
                              <div className="idea-detail-group">
                                <h4>Gate Status</h4>
                                <ul className="tiny-list">
                                  <li>IV Dislocation: {idea.gates.checks.ivDislocationPass ? "Pass" : "Fail"}</li>
                                  <li>Liquidity: {idea.gates.checks.liquidityPass ? "Pass" : "Fail"}</li>
                                  <li>Portfolio Safety: {idea.gates.checks.portfolioSafetyPass ? "Pass" : "Fail"}</li>
                                  <li>Event Risk: {idea.gates.checks.eventRiskPass ? "Pass" : "Fail"}</li>
                                </ul>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )
            )}
            {showIdeasExplain && ideasRejections.length ? (
              <div className="ideas-rejections">
                <h4>Filtered Out (Why not recommended)</h4>
                <ul className="tiny-list">
                  {ideasRejections.slice(0, 10).map((item, idx) => (
                    <li key={`${item.symbol || "UNKNOWN"}-${idx}`}>
                      {item.symbol || "UNKNOWN"}{item.strategy ? ` (${formatStrategyLabel(item.strategy)})` : ""}: {item.reason || "Filtered by quality gate"}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
          ) : null}

          <section className="snapshot-grid" ref={openPositionsSectionRef}>
            {openPositionFilter !== "all" ? (
              <div className="filter-pill-row">
                <span className="filter-pill">
                  Filter:
                  {" "}
                  {openPositionFilter === "earnings"
                    ? "Earnings ≤7D"
                    : openPositionFilter === "weak_em"
                      ? "Weak EM coverage"
                      : openPositionFilter === "close_winners"
                        ? "Close winners"
                        : "All open positions"}
                </span>
                <button type="button" className="link-button" onClick={() => setOpenPositionFilter("all")}>
                  Clear filter
                </button>
              </div>
            ) : null}
            {hasOptionPositionCards ? (
              <>
                {!filteredPositionCards.length ? (
                  <article className="panel positions-all-green-card">
                    <h3>No positions match this filter</h3>
                    <p className="metric-helper">Adjust the summary chip filter to view all open positions.</p>
                  </article>
                ) : (
                  <article className="panel open-positions-list-card">
                    <div className="open-positions-unified-head">
                      <div>
                        <p className="eyebrow">Daily Action Items</p>
                        <h3>Mechanical Position Decisions</h3>
                        {data?.tradeLedger && (
                          <details className="muted">
                            <summary>Broker ledger: {data.tradeLedger.status} {data.tradeLedger.updatedAt ? 'as of ' + new Date(data.tradeLedger.updatedAt).toLocaleString() : ''}</summary>
                            <p>Realized P/L uses matched broker fills after fees. Cash transfers are excluded. Unreconciled history is provisional.</p>
                            {Object.entries(data.tradeLedger.monthlyRealizedPnlAfterFees || {}).map(([month, pnl]) => <p key={month}>{month}: {fmtUsd(pnl)} realized</p>)}
                            {(data.tradeLedger.issues || []).slice(0, 10).map((issue, i) => <p key={i}>{issue.symbol || 'Account'}: {issue.reason}</p>)}
                          </details>
                        )}
                        <p className="metric-helper daily-action-objective">
                          {dailyActionData?.objective || "For today, here are the positions that need action, why they need action, and what mechanical rule triggered the recommendation."}
                        </p>
                      </div>
                      <div className="daily-action-generated">
                        <span>{dailyActionData?.tradingDate || "Today"}</span>
                        <span>{dailyActionData?.generatedAt ? new Date(dailyActionData.generatedAt).toLocaleTimeString() : "Not generated"}</span>
                      </div>
                    </div>
                    <div className="daily-action-summary open-positions-action-summary" role="group" aria-label="Review filters">
                      {[['all','All'],['review','Needs review'],['monitor','Monitoring'],['unavailable','Data unavailable']].map(([key,label]) => <button key={key} type="button" className="mini-button" aria-pressed={reviewFilter === key} onClick={() => setReviewFilter(key)}>{label} {dailyActionRows.filter(item => key === 'all' || key === 'unavailable' ? key === 'all' || item.verdict === 'DATA_UNAVAILABLE' : key === 'review' ? item.requiresAction && !item.acknowledged : item.verdict !== 'DATA_UNAVAILABLE' && (!item.requiresAction || item.acknowledged)).length}</button>)}
                    </div>
                    <ul className="open-positions-list">
                      {filteredPositionCards.map((card) => {
                        const { ticker, position: p, tier, bprShare, thetaShare } = card;
                        const dte = toFinite(p.dte);
                        const strategyLabel = card.strategyLabel || optionPositionLabel(p);
                        const thesisLabel = card.thesisLabel;
                        const strategyStrikeLabel = String(p?.strategy_strike_label || "").trim();
                        const positionBprRaw = toFinite(p.bpr_usd);
                        const tickerBprRaw = toFinite(ticker.ticker_bpr_usd);
                        const premiumCollectedUsd = toFinite(
                          card?.premiumCollectedUsd ?? p.premium_collected_usd ?? ticker.premium_collected_usd
                        );
                        const contractSymbol = String(p.contract_symbol || "").trim();
                        const contractLabel = contractSymbol
                          ? contractSymbol.replace(/\s+/g, " ").replace(/(\d+)legs\b/gi, "$1 legs").trim()
                          : "";
                        const dteBadge = dte !== null ? `${dte} DTE` : "DTE N/A";
                        const closeWinnerStatus = String(p?.close_winner_signal?.status || "NONE").toUpperCase();
                        const closeWinnerLabel = closeWinnerBadgeCopy(closeWinnerStatus);
                        const premiumExpansionSignal = p?.premium_expansion_alert || null;
                        const premiumExpansionTriggered = Boolean(premiumExpansionSignal?.triggered);
                        const premiumExpansionIssue = premiumExpansionTriggered
                          ? String(premiumExpansionSignal?.message || "Premium expansion risk detected.").trim()
                          : "";
                        const premiumExpansionNext = premiumExpansionTriggered
                          ? String(
                            premiumExpansionSignal?.recommended_next_step
                            || "Review tested side and reduce/roll risk if premium expansion persists."
                          ).trim()
                          : "";
                        const symbolKey = String(ticker.symbol || "").toUpperCase();
                        const strategyKey = String(p?.structure || p?.strategy_type || "").toLowerCase();
                        const normalizedStrategyKey = strategyKey.replace(/[^a-z0-9]/g, "");
                        const positionIdKey = String(
                          p?.position_id || p?.strategy_group_id || card?.positionKey || ""
                        ).trim();
                        const dailyActionItem =
                          (card?.positionKey && dailyActionByPosition.get(`POSITION:${card.positionKey}`)) ||
                          (positionIdKey && dailyActionByPosition.get(`POSITION:${positionIdKey}`)) ||
                          (normalizedStrategyKey && dailyActionByPosition.get(`SYMBOL:${symbolKey}|${normalizedStrategyKey}`)) ||
                          dailyActionByPosition.get(`SYMBOL:${symbolKey}`) ||
                          null;
                        if (reviewFilter === 'unavailable' && dailyActionItem?.verdict !== 'DATA_UNAVAILABLE') return null;
                        if (reviewFilter === 'review' && (!dailyActionItem?.requiresAction || dailyActionItem?.acknowledged)) return null;
                        if (reviewFilter === 'monitor' && (dailyActionItem?.verdict === 'DATA_UNAVAILABLE' || (dailyActionItem?.requiresAction && !dailyActionItem?.acknowledged))) return null;
                        const preview = closingPreviews[dailyActionItem?.positionKey];
                        const decisionSummary = dailyActionItem?.decisionSummary;
                        const quoteTime = decisionSummary?.freshness?.quoteUpdatedAt;
                        const quoteMs = quoteTime ? Date.parse(quoteTime) : NaN;
                        const quoteAge = Number.isFinite(quoteMs) ? Math.max(0, Math.floor((Date.now() - quoteMs) / 1000)) : null;
                        const freshnessLabel = (decisionSummary?.freshness?.status === "STALE" || (quoteAge !== null && quoteAge > (decisionSummary?.freshness?.staleAfterSeconds ?? 900))) ? "Market data stale" : quoteAge === null ? "Quote time unavailable" : `Market update ${quoteAge < 60 ? `${quoteAge}s` : `${Math.floor(quoteAge / 60)}m`} ago`;
                        const dailyActionItemTone = dailyActionTone(dailyActionItem?.status, dailyActionItem?.verdict);
                        const dailyActionLabel = dailyActionItem
                          ? dailyActionItem?.recommendation || dailyActionShortLabel(dailyActionItem?.verdict, dailyActionItem?.verdictLabel)
                          : "";
                        const actionBundle =
                          (positionIdKey && positionChecklistBySymbol.get(`POSITION:${positionIdKey}`)) ||
                          (strategyKey && positionChecklistBySymbol.get(`SYMBOL:${symbolKey}|${strategyKey}`)) ||
                          positionChecklistBySymbol.get(`SYMBOL:${symbolKey}`) ||
                          null;
                        const issueBullets = (actionBundle?.issues?.length
                          ? actionBundle.issues
                          : card.statusReason
                            ? [card.statusReason]
                            : premiumExpansionIssue
                            ? [premiumExpansionIssue]
                            : []);
                        const nextBullets = (actionBundle?.nextSteps?.length
                          ? actionBundle.nextSteps
                          : card.nextAction
                            ? [card.nextAction]
                            : premiumExpansionNext
                            ? [premiumExpansionNext]
                            : []);
                        const topIssue = issueBullets[0] || "";
                        const topNextStep = nextBullets[0] || "";
                        const bprSharePct = toFinite(bprShare);
                        const thetaSharePct = toFinite(thetaShare);
                        const showShareLine = (bprSharePct !== null && bprSharePct >= 0.1) || (thetaSharePct !== null && thetaSharePct >= 0.1);
                        const canReview = tier !== "GREEN" || Boolean(dailyActionItem);
                        const rowKey = `open-row-${String(card?.positionKey || positionIdKey || `${symbolKey}-${strategyKey || "strategy"}-${String(p.expiration_cycle || p.expiration_date || "NA")}`)}`;
                        const isExpanded = Boolean(expandedOpenPositionRows[rowKey]);
                        const positionBpr =
                          positionBprRaw !== null && positionBprRaw > 0
                            ? positionBprRaw
                            : tickerBprRaw;
                        const positionBprPct = toFinite(p.bpr_pct_of_option_bp_used ?? ticker.ticker_bpr_pct_of_option_bp_used);
                        const shortDelta = Number(p.short_strike_abs_delta_max || 0);
                        const touch = Number(p.touch_probability || 0);
                        const deltaExposure = toFinite(p.delta_exposure ?? p.delta);
                        const thetaExposure = toFinite(p.theta_exposure ?? p.theta);
                        const gammaExposure = toFinite(p.gamma_exposure ?? p.gamma);
                        const legDetails = Array.isArray(p?.strategy_legs) ? p.strategy_legs : [];

                        return (
                          <li key={rowKey} className={`open-position-row positions-tier-${tier.toLowerCase()}`}>
                            <div className="open-position-compact-line">
                              <div className="open-position-compact-left">
                                <span className={`open-position-check tone-${tier.toLowerCase()}`}>✓</span>
                                <span className="open-position-symbol">{ticker.symbol}</span>
                                <span className="metric-helper">
                                  {[
                                    strategyLabel,
                                    thesisLabel || null,
                                    strategyStrikeLabel || null,
                                    dteBadge,
                                    premiumCollectedUsd === null ? null : `Premium ${fmtUsd(premiumCollectedUsd)}`,
                                  ]
                                    .filter(Boolean)
                                    .join(" • ")}
                                </span>
                                {earningsIndicatorLabel(p) ? <span className="snapshot-earnings-indicator">{earningsIndicatorLabel(p)}</span> : null}
                              </div>
                              <div className="open-position-compact-right">
                                <span className={`daily-action-verdict tone-${dailyActionItemTone}`}>{decisionSummary?.action || dailyActionLabel || "Review position"}</span>
                                {canReview ? (
                                  <button
                                    type="button"
                                    className="link-button open-position-review-btn"
                                    onClick={() => setExpandedOpenPositionRows((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }))}
                                    aria-expanded={isExpanded}
                                  >
                                    {isExpanded ? "Hide details" : "Details"}
                                  </button>
                                ) : null}
                              </div>
                            </div>

                            <div className="position-decision-summary">
                              <p className="position-decision-reason">{decisionSummary?.reason || dailyActionItem?.reason || card.statusReason || "Refresh data to evaluate this position."}</p>
                              <div className="position-decision-meta">
                                <span>{decisionSummary?.urgencyLabel || "Review data"}{decisionSummary?.nextSessionAt ? ' · ' + new Date(decisionSummary.nextSessionAt).toLocaleString() : ''}</span>
                                <span>{freshnessLabel}</span>
                                {dailyActionItem?.reviewState === "PENDING_BROKER" ? <span>Pending broker confirmation</span> : dailyActionItem?.acknowledged ? <span>Reviewed</span> : null}
                                {dailyActionItem?.snoozedUntil ? <span>Reminder: {new Date(dailyActionItem.snoozedUntil).toLocaleString()}</span> : null}
                              </div>
                            </div>
                            {canReview && isExpanded ? (
                              <div className="open-position-review-panel position-review-simple">
                                <div className="position-decision-metrics">
                                  <div><span>Option profit</span><strong>{decisionSummary?.metrics?.optionPnlBeforeFees == null ? "N/A" : fmtUsd(decisionSummary.metrics.optionPnlBeforeFees)}</strong></div>
                                  <div><span>Captured</span><strong>{decisionSummary?.metrics?.capturedPercent == null ? "N/A" : fmtPct(decisionSummary.metrics.capturedPercent)}</strong></div>
                                  <div><span>Est. close cost</span><strong>{decisionSummary?.metrics?.closeCost == null ? "N/A" : fmtUsd(decisionSummary.metrics.closeCost)}</strong></div>
                                  <div><span>Buying power used</span><strong>{decisionSummary?.metrics?.buyingPower == null ? "N/A" : fmtUsd(decisionSummary.metrics.buyingPower)}</strong></div>
                                </div>
                                <p className="position-decision-impact">{decisionSummary?.expectedImpact?.description || "Refresh data to estimate impact."}</p>

                                {dailyActionItem ? <div className="position-review-controls">
                                  <details className="position-secondary-details">
                                    <summary className="mini-button">{decisionSummary?.action?.toLowerCase().includes('clos') ? "View closing details" : "View action details"}</summary>
                                    <p>{decisionSummary?.action?.toLowerCase().includes('clos') ? "Review a closing order for the option legs below in your broker. Verify the net price and fees before submitting." : dailyActionItem.recommendedAction}</p>
                                    <p>No order is submitted from this view.</p>
                                    <button type="button" className="mini-button" disabled={demoMode || preview?.status === 'LOADING'} onClick={() => requestClosingPreview(dailyActionItem)}>{preview?.status === 'LOADING' ? 'Checking broker…' : 'Validate closing preview'}</button>
                                    {preview?.error ? <p role="alert">{preview.error}</p> : null}
                                    {preview?.status === 'VALIDATED' ? <div aria-live="polite">
                                      <p>{Date.parse(preview.expiresAt) > Date.now() ? 'Broker validated' : 'Preview expired — validate again'} · {new Date(preview.createdAt).toLocaleTimeString()}</p>
                                      <p>Midpoint cost {fmtUsd(preview.midpointCloseCost)} · Conservative cost {fmtUsd(preview.conservativeCloseCost)}</p>
                                      <p>Estimated fees: {preview.estimatedFees == null ? 'Unavailable' : fmtUsd(preview.estimatedFees)} · P/L after all fees: {preview.estimatedPnlAfterFees == null ? 'Unavailable' : fmtUsd(preview.estimatedPnlAfterFees)}</p>
                                      <p>Broker BP change: {preview.buyingPowerChange == null ? 'Unavailable' : fmtUsd(preview.buyingPowerChange)}</p>
                                      {(preview.warnings || []).map((warning,i) => <p key={i}>{typeof warning === 'string' ? warning : JSON.stringify(warning)}</p>)}
                                    </div> : null}
                                    <ul>{legDetails.filter(leg => String(leg.instrument_type || leg['instrument-type'] || '') !== 'Equity' && (['CALL', 'PUT'].includes(String(leg.option_type || '').toUpperCase()) || String(leg.contract_symbol || leg.symbol || '') !== ticker.symbol)).map((leg,i) => <li key={i}>{String(leg.quantity_direction).toUpperCase() === 'SHORT' ? 'Buy to close' : 'Sell to close'} {leg.quantity} {leg.strike}{String(leg.option_type || '').slice(0,1)} · {leg.expiration_date || p.expiration_date}</li>)}</ul>
                                  </details>
                                  <button type="button" className="mini-button" disabled={demoMode || Boolean(positionActionBusy[dailyActionItem.positionKey + ':SNOOZED'])} onClick={() => runPositionManagementAction(dailyActionItem, 'SNOOZED')}>Remind me in 24h</button>
                                  <details className="position-secondary-details">
                                    <summary className="mini-button">More</summary>
                                    <button type="button" className="mini-button" disabled={demoMode || Boolean(positionActionBusy[dailyActionItem.positionKey + ':IGNORED'])} onClick={() => runPositionManagementAction(dailyActionItem, 'IGNORED')}>Acknowledge</button>
                                    <button type="button" className="mini-button" disabled={demoMode || Boolean(positionActionBusy[dailyActionItem.positionKey + ':CLOSED'])} onClick={() => runPositionManagementAction(dailyActionItem, 'CLOSED')}>Record completed close</button>
                                    <p className="metric-helper">Records a completed broker trade in history; does not place an order.</p>
                                  </details>
                                </div> : null}
                                {demoMode ? <p className="metric-helper">Demo · {p.demo_scenario || "Fictional position"}</p> : null}
                                <details className="position-secondary-details">
                                  <summary>Risk &amp; legs</summary>
                                  <p>Position delta {deltaExposure == null ? "N/A" : fmtSigned(deltaExposure,1)} · Theta/day {thetaExposure == null ? "N/A" : fmtSigned(thetaExposure,1)} · Gamma {gammaExposure == null ? "N/A" : fmtSigned(gammaExposure,3)}</p>
                                  <p>Short delta {shortDelta.toFixed(2)} · Touch estimate {fmtPct(touch)} · DTE {dte ?? "N/A"}</p>
                                  <p>Prices: {freshnessLabel}{quoteTime ? ' · ' + new Date(quoteTime).toLocaleString() : ''}</p>
                                  <p>Greeks: {decisionSummary?.greeksUpdatedAt ? 'Updated ' + new Date(decisionSummary.greeksUpdatedAt).toLocaleString() : 'Timestamp unavailable; freshness unverified'}</p>
                                  <ul>{legDetails.map((leg,i) => <li key={i}>{leg.quantity_direction} {leg.quantity} {leg.strike}{String(leg.option_type || '').slice(0,1)} · {leg.expiration_date || "Expiry unavailable"} · {leg.contract_symbol || leg.symbol}</li>)}</ul>
                                </details>
                                <details className="position-secondary-details">
                                  <summary>Decision history</summary>
                                  <p>Rule: {dailyActionItem?.ruleId || "Unavailable"}</p>
                                  <p>Entry source: {dailyActionItem?.entryDteSource || "Unknown"}</p>
                                  {dailyActionItem?.managementHistory?.length ? <ul>{dailyActionItem.managementHistory.slice(-5).reverse().map((entry,i) => <li key={i}>{new Date(entry.timestamp).toLocaleString()} · {entry.reason || entry.actionTaken || entry.verdict}</li>)}</ul> : <p>No prior decisions recorded for this position.</p>}
                                </details>
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </article>
                )}
              </>
            ) : (
              <article className={`panel empty-positions-card ${noPositionsCleanState ? "clean-slate" : ""}`}>
                <div className="empty-positions-icon">🛡</div>
                <h3>No option positions</h3>
                <p>No option positions available to review in this section.</p>
                <div className="empty-positions-metrics">
                  <span>Net Delta: {delta === null ? "N/A" : fmtSigned(delta, 1)}</span>
                  <span>BPR Used: {bprPct === null ? "N/A" : fmtPct(bprPct)}</span>
                  <span>Theta: {theta === null ? "N/A" : fmtUsd(theta)}</span>
                </div>
              </article>
            )}
          </section>

          {hasOpenPositions ? (
            <section className="panel capital-efficiency-panel" ref={capitalEfficiencySectionRef}>
              <div className="capital-efficiency-head">
                <div>
                  <h2>Capital Efficiency</h2>
                  <p className="metric-helper">How effectively each position converts buying power into theta.</p>
                  <p className="metric-helper capital-efficiency-inline-health">
                    Avg DTE {toFinite(strategyHealth?.avgDte) === null ? "N/A" : Math.round(toFinite(strategyHealth.avgDte))}
                    {" · "}
                    Theta/BPR {toFinite(strategyHealth?.avgThetaBpr) === null ? "N/A" : `${(toFinite(strategyHealth.avgThetaBpr) * 100).toFixed(2)}%/day`}
                    {" · "}
                    Earnings≤7D {Math.round(toFinite(strategyHealth?.earningsRiskCount) ?? 0)}
                    {" · "}
                    Top BPR {concentrationSummary?.topByBpr?.symbol || "N/A"} {concentrationSummary?.topByBpr?.bprShare === undefined ? "" : fmtPct(concentrationSummary.topByBpr.bprShare, { digits: 1 })}
                  </p>
                </div>
                <div className="capital-efficiency-controls">
                  <span className="metric-helper capital-efficiency-topline">
                    Top BPR: {concentrationSummary?.topByBpr?.symbol || "N/A"} {concentrationSummary?.topByBpr?.bprShare === undefined ? "" : fmtPct(concentrationSummary.topByBpr.bprShare, { digits: 1 })}
                    {" · "}
                    Top Theta: {concentrationSummary?.topByTheta?.symbol || "N/A"} {concentrationSummary?.topByTheta?.thetaShare === undefined ? "" : fmtPct(concentrationSummary.topByTheta.thetaShare, { digits: 1 })}
                  </span>
                  <label className="capital-efficiency-toggle">
                    <input
                      type="checkbox"
                      checked={hideNeutralEfficiency}
                      onChange={(event) => setHideNeutralEfficiency(event.target.checked)}
                    />
                    <span>Hide Neutral</span>
                  </label>
                  <label className="capital-efficiency-toggle">
                    <input
                      type="checkbox"
                      checked={hideReviewEfficiency}
                      onChange={(event) => setHideReviewEfficiency(event.target.checked)}
                    />
                    <span>Hide Review</span>
                  </label>
                  <label className="capital-efficiency-toggle">
                    <input
                      type="checkbox"
                      checked={capitalEfficiencyFilter === "close_winners"}
                      onChange={(event) => setCapitalEfficiencyFilter(event.target.checked ? "close_winners" : "all")}
                    />
                    <span>Close winners only</span>
                  </label>
                  <select
                    className="ideas-select"
                    value={capitalEfficiencySort}
                    onChange={(event) => setCapitalEfficiencySort(event.target.value)}
                    aria-label="Capital efficiency sorting"
                  >
                    <option value="best">Best efficiency</option>
                    <option value="worst">Worst efficiency</option>
                    <option value="waste">Largest BPR waste</option>
                  </select>
                  <div className="capital-efficiency-legend" aria-label="Efficiency heatmap legend">
                    <span className="metric-helper">Efficiency heatmap</span>
                    <span className="legend-dot risk" />
                    <span className="legend-dot amber" />
                    <span className="legend-dot neutral" />
                    <span className="legend-dot good" />
                    <span className="legend-dot strong" />
                  </div>
                </div>
              </div>
              <div className="capital-efficiency-summary-grid">
                <span>
                  Portfolio Theta/BPR: {toFinite(capitalEfficiencySummary?.thetaROBP_display_pct) === null
                    ? "N/A"
                    : `${toFinite(capitalEfficiencySummary.thetaROBP_display_pct).toFixed(2)}%/day`}
                  {capitalEfficiencySummary?.thetaROBP_scale_warning ? " ⚠" : ""}
                </span>
                <span>
                  Weighted Score: {toFinite(capitalEfficiencySummary?.weightedRiskAdjScore) === null
                    ? "N/A"
                    : `${toFinite(capitalEfficiencySummary.weightedRiskAdjScore).toFixed(0)}/100`}
                </span>
                <span>% Efficient capital: {toFinite(capitalEfficiencySummary?.efficientCapitalPct) === null ? "N/A" : fmtPct(toFinite(capitalEfficiencySummary.efficientCapitalPct), { digits: 1 })}</span>
                <span>Dead capital: {fmtUsd(capitalEfficiencySummary?.deadCapitalBpr)}</span>
                <span>High risk / low reward: {fmtUsd(capitalEfficiencySummary?.highRiskLowRewardBpr)}</span>
                <span>Total BPR: {fmtUsd(capitalEfficiencySummary?.totalBpr)}</span>
              </div>

              {!capitalEfficiencyAllRows.length ? (
                <p className="muted">
                  Capital efficiency data is currently unavailable for open positions. Try refresh; if this persists, restart the server to load the latest rules engine.
                </p>
              ) : null}

              {capitalEfficiencyBuckets.efficient.length ? (
                <details className="capital-efficiency-bucket" open>
                  <summary>
                    <h3>Efficient (Score 65+)</h3>
                    <span className="metric-helper">{capitalBucketMetaLabel(capitalBucketSummary.efficient)}</span>
                  </summary>
                  <div className="capital-efficiency-list">
                    {capitalEfficiencyBuckets.efficient.map((row) => renderCapitalEfficiencyRow(row))}
                  </div>
                </details>
              ) : null}

              {!hideNeutralEfficiency && capitalEfficiencyBuckets.neutral.length ? (
                <details className="capital-efficiency-bucket" open>
                  <summary>
                    <h3>Neutral (Score 50-64 / N/A)</h3>
                    <span className="metric-helper">{capitalBucketMetaLabel(capitalBucketSummary.neutral)}</span>
                  </summary>
                  <div className="capital-efficiency-list">
                    {capitalEfficiencyBuckets.neutral.map((row) => renderCapitalEfficiencyRow(row))}
                  </div>
                </details>
              ) : null}

              {capitalEfficiencyBuckets.monitor.length ? (
                <details className="capital-efficiency-bucket" open>
                  <summary>
                    <h3>Monitor (Score 35-49)</h3>
                    <span className="metric-helper">{capitalBucketMetaLabel(capitalBucketSummary.monitor)}</span>
                  </summary>
                  <p className="metric-helper capital-efficiency-bucket-note">
                    Carry is acceptable, but one or more risk vectors need monitoring.
                  </p>
                  <div className="capital-efficiency-list">
                    {capitalEfficiencyBuckets.monitor.map((row) => renderCapitalEfficiencyRow(row))}
                  </div>
                </details>
              ) : null}

              {!hideReviewEfficiency && capitalEfficiencyBuckets.review.length ? (
                <details className="capital-efficiency-bucket" open>
                  <summary>
                    <h3>Review (Score &lt; 35)</h3>
                    <span className="metric-helper">{capitalBucketMetaLabel(capitalBucketSummary.review)}</span>
                  </summary>
                  <p className="metric-helper capital-efficiency-bucket-note">
                    Not bad, but needs inspection. Usually risk penalty is high or carry is below median.
                  </p>
                  <div className="capital-efficiency-list">
                    {capitalEfficiencyBuckets.review.map((row) => renderCapitalEfficiencyRow(row))}
                  </div>
                </details>
              ) : null}

              {capitalEfficiencyBuckets.deadCapital.length ? (
                <details className="capital-efficiency-bucket">
                  <summary>
                    <h3>Dead capital (inefficient but safe)</h3>
                    <span className="metric-helper">{capitalBucketMetaLabel(capitalBucketSummary.deadCapital)}</span>
                  </summary>
                  <p className="metric-helper capital-efficiency-bucket-note">
                    Low carry, low risk, long DTE. Consider redeploying capital.
                  </p>
                  <div className="capital-efficiency-list">
                    {capitalEfficiencyBuckets.deadCapital.map((row) => renderCapitalEfficiencyRow(row))}
                  </div>
                </details>
              ) : null}

              {capitalEfficiencyBuckets.highRiskLowReward.length ? (
                <details className="capital-efficiency-bucket">
                  <summary>
                    <h3>High risk / low reward</h3>
                    <span className="metric-helper">{capitalBucketMetaLabel(capitalBucketSummary.highRiskLowReward)}</span>
                  </summary>
                  <p className="metric-helper capital-efficiency-bucket-note">
                    Low carry plus elevated risk. Action bias recommended.
                  </p>
                  <div className="capital-efficiency-list">
                    {capitalEfficiencyBuckets.highRiskLowReward.map((row) => renderCapitalEfficiencyRow(row))}
                  </div>
                </details>
              ) : null}
            </section>
          ) : null}

          <section className="panel stock-holdings-panel">
            <div className="stock-holdings-head">
              <div>
                <h2>Stock Holdings</h2>
                <p className="metric-helper">Long stock inventory tracked separately from options strategies.</p>
              </div>
            </div>
            {stockHoldingRows.length ? (
              <>
                <div className="stock-holdings-summary-grid">
                  <span>Stock positions: {Math.round(toFinite(stockHoldingsSummary?.positionsCount) ?? 0)}</span>
                  <span>Stock market value: {fmtUsd(stockHoldingsSummary?.totalMarketValue)}</span>
                  <span>
                    Largest stock holding: {stockHoldingsSummary?.largestHolding?.symbol || "N/A"}
                    {stockHoldingsSummary?.largestHolding?.allocationPctStock === undefined
                      ? ""
                      : ` ${fmtPct(toFinite(stockHoldingsSummary.largestHolding.allocationPctStock), { digits: 1 })}`}
                  </span>
                  <span>
                    Stock-only delta: {toFinite(stockHoldingsSummary?.totalDelta) === null
                      ? "N/A"
                      : fmtSigned(toFinite(stockHoldingsSummary.totalDelta), 0)}
                  </span>
                  <span>Stock P/L: {fmtUsd(stockHoldingsSummary?.totalUnrealizedPnl)}</span>
                </div>
                <ul className="stock-holdings-list">
                  {stockHoldingRows.map((row) => {
                    const tone = stockHoldingTone(row);
                    return (
                    <li
                      key={`stock-${String(row?.symbol || "UNKNOWN")}`}
                      className={`stock-holdings-row tone-${tone.tone}`}
                    >
                      <div className="stock-holdings-left">
                        <span className="stock-holdings-symbol">{row?.symbol || "UNKNOWN"}</span>
                        <span className="metric-helper">
                          {[
                            `${Math.round(toFinite(row?.shareQuantity) ?? 0)} shares`,
                            toFinite(row?.avgOpenPrice) === null ? null : `Avg ${fmtPrice(toFinite(row.avgOpenPrice))}`,
                            toFinite(row?.lastPrice) === null ? null : `Last ${fmtPrice(toFinite(row.lastPrice))}`,
                            `Value ${fmtUsd(row?.marketValue)}`,
                            `P/L ${fmtUsd(row?.unrealizedPnl)}`,
                            tone.pct === null ? null : `${fmtPct(tone.pct, { digits: 2 })}`,
                          ].filter(Boolean).join(" • ")}
                        </span>
                      </div>
                      <div className="stock-holdings-right">
                        <span className={`stock-holdings-badge tone-${tone.tone}`}>
                          {tone.label}
                        </span>
                        {toFinite(row?.allocationPctStock) !== null ? (
                          <span className="stock-holdings-badge">
                            {fmtPct(toFinite(row.allocationPctStock), { digits: 1 })} of stock book
                          </span>
                        ) : null}
                      </div>
                    </li>
                  );})}
                </ul>
              </>
            ) : (
              <p className="metric-helper">No standalone stock holdings are currently open.</p>
            )}
          </section>

          {hasPendingOrders ? (
          <section className="panel pending-panel">
            <div className="pending-header">
              <h2>Pending Orders Review</h2>
              <div className="pending-controls">
                <button type="button" className="refresh-button" onClick={refreshPendingOrders} disabled={pendingRefreshing}>
                  {pendingRefreshing ? "Refreshing..." : "Refresh"}
                </button>
                <span className="metric-helper">Last pulled: {pendingReview.lastPulled ? new Date(pendingReview.lastPulled).toLocaleTimeString() : "N/A"}</span>
                <span className="metric-helper">Pending: {pendingCount === null ? "N/A" : pendingCount}</span>
              </div>
            </div>
            <div className="pending-scroll">
              {pendingRows.length ? (
                pendingRows.map((row) => (
              <details key={row.groupId} className="pending-row">
                <summary>
                  <div className="pending-main">
                    <span className="pending-rank">#{row.rank}</span>
                    <span className={`pending-status pending-${String(row.status || "").toLowerCase()}`}>{row.status}</span>
                    <span className="pending-title">
                      {row.underlying} - {String(row.strategy || "").replaceAll("_", " ")}
                      {row.expiry ? ` - ${row.expiry}` : ""}
                    </span>
                  </div>
                  <div className="pending-mid">
                    <span>DTE {row.dte ?? "N/A"}</span>
                    <span>IVR {row.ivr ?? "N/A"}</span>
                    <span className="chip">If filled Δ {fmtSigned(deltaChipDelta(row.post_fill_deltas, "net_delta"), 2)}</span>
                    <span className="chip">If filled θ {fmtSigned(deltaChipDelta(row.post_fill_deltas, "net_theta"), 2)}</span>
                    <span className="chip">
                      If filled BPR {(() => {
                        const deltaBpr = deltaChipDelta(row.post_fill_deltas, "bpr_used_pct");
                        if (deltaBpr === null) return "N/A";
                        return `${fmtSigned(deltaBpr * 100, 1)}%`;
                      })()}
                    </span>
                  </div>
                  <div className="pending-right">
                    <span>{row.one_liner_reason || row.reasonOneLiner}</span>
                    {row.recommendation ? <strong>{row.recommendation}</strong> : null}
                  </div>
                </summary>
                <div className="pending-expanded">
                  <p className="metric-helper">
                    Status: {row.raw?.status} • TIF: {row.raw?.timeInForce || "N/A"} • Impact {row.portfolio_impact_score ?? "N/A"} • Intrinsic {row.order_intrinsic_score ?? "N/A"} • Confidence {row.confidence || "N/A"}
                  </p>
                  {row.raw?.groupOrders?.length ? (
                    <p className="metric-helper">
                      Group statuses: {row.raw.groupOrders.map((g) => `${g.id}:${g.status}`).join(" | ")}
                    </p>
                  ) : null}
                  {row.warnings?.length ? (
                    <ul className="tiny-list">
                      {row.warnings.map((w) => <li key={w}>{w}</li>)}
                    </ul>
                  ) : null}
                </div>
              </details>
                ))
              ) : (
                <p className="muted">No pending orders.</p>
              )}
            </div>
          </section>
          ) : null}

          {showGuardrailsSection ? (
          <section className="panel guardrails-panel">
            <div className="guardrails-head">
              <div>
                <h2>Daily Guardrails</h2>
                <p className="metric-helper">
                  {flatGuardrailsMode
                    ? "No open positions. Risk guardrails are not applicable."
                    : "Your portfolio vs your rules. If anything fails, your dashboard cannot be fully Green."}
                </p>
              </div>
              {!flatGuardrailsMode ? (
                <button
                  type="button"
                  className="link-button guardrails-toggle"
                  onClick={() => setShowGuardrailBreakdown((v) => !v)}
                >
                  {showGuardrailBreakdown ? "Hide rule breakdown" : "View rule breakdown"}
                </button>
              ) : null}
            </div>

            {flatGuardrailsMode ? (
              <div className="guardrails-summary">
                <span><strong>No active risk exposure.</strong></span>
                <span>Guardrails inactive until positions are opened.</span>
              </div>
            ) : (
              <div className="guardrails-summary">
                <span>
                  <strong>
                    {guardrailsClean
                      ? "All guardrails within limits ✓"
                      : "Guardrails require review"}
                  </strong>
                </span>
                <span>
                  <strong>Closest to limit:</strong> {closestGuardrailSummary}
                </span>
                <span>
                  <strong>Rules Passing:</strong>{" "}
                  {availableGuardrailCount ? `${passCount}/${availableGuardrailCount}` : "N/A"}
                </span>
                <span><strong>Volatility Regime:</strong> {volatilityRegimeDisplay}</span>
              </div>
            )}

            {!flatGuardrailsMode && portfolioChecklistItems.length ? (
              <div className="guardrail-portfolio-actions">
                <p className="metric-helper"><strong>Portfolio Actions</strong></p>
                <ul className="risk-checklist-bullets">
                  {portfolioChecklistItems.flatMap((item) => item.issues).map((issue) => (
                    <li key={`portfolio-issue-${issue}`}>{issue}</li>
                  ))}
                </ul>
                <p className="metric-helper">Next steps</p>
                <ul className="risk-checklist-bullets">
                  {portfolioChecklistItems
                    .flatMap((item) => item.nextSteps)
                    .filter((value, index, arr) => arr.indexOf(value) === index)
                    .map((step) => (
                      <li key={`portfolio-next-${step}`}>{step}</li>
                    ))}
                </ul>
              </div>
            ) : null}

            {guardrails.length && !flatGuardrailsMode && (showGuardrailBreakdown || !guardrailsClean) ? (
              <div className="guardrails-list">
                {guardrails.map((rule) => (
                  <div key={rule.id} className={`guardrail-item ${rule.status}`}>
                    <button
                      type="button"
                      className="guardrail-row"
                      onClick={() => setOpenGuardrailId((current) => (current === rule.id ? "" : rule.id))}
                    >
                      <div className="guardrail-left">
                        <span className={`guardrail-dot ${rule.status}`} />
                        <span className="guardrail-label" title={rule.tooltip}>{rule.label}</span>
                        <span className={`guardrail-state ${rule.status}`}>{statusCopy(rule.status)}</span>
                      </div>
                      <div className="guardrail-center">
                        <strong>{rule.currentLabel}</strong>
                        <span className="metric-helper">{rule.thresholdLabel}</span>
                      </div>
                      <div className="guardrail-right">
                        <div className={`guardrail-meter ${rule.meter === null ? "na" : ""}`}>
                          {rule.meter === null ? null : (
                            <span className={`meter-${rule.status}`} style={{ width: `${Math.round(rule.meter * 100)}%` }} />
                          )}
                        </div>
                        <span className="metric-helper">{rule.meterLabel}</span>
                        <span className="guardrail-chevron">{openGuardrailId === rule.id ? "▾" : "▸"}</span>
                      </div>
                    </button>

                    {openGuardrailId === rule.id ? (
                      <div className="guardrail-detail">
                        <p className="metric-helper">Top contributors</p>
                        <ul className="tiny-list">
                          {rule.contributors.map((item) => (
                            <li key={`${rule.id}-${item}`}>{item}</li>
                          ))}
                        </ul>
                        {rule.status !== "pass" ? (
                          <p className={`guardrail-reco ${rule.status}`}>
                            Recommendation: {rule.recommendation}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            <p className="guardrail-calm">
              {flatGuardrailsMode
                ? "No active risk exposure. Guardrails inactive until positions are opened."
                : failCount === 0 && watchCount === 0
                  ? "Portfolio operating inside defined risk boundaries."
                  : failCount === 0
                    ? `${watchCount} guardrail(s) are approaching limits. No immediate action required, review in weekly rebalance.`
                    : `${failCount} guardrail(s) are over limits. Action is required today.`}
            </p>
            {data?.guardrails_note ? <p className="guardrail-calm">{data.guardrails_note}</p> : null}
          </section>
          ) : null}

          {showFullRiskContextLayer ? (
            <section className="panel risk-context-panel">
              <div className="risk-context-head">
                <button
                  type="button"
                  className="risk-context-toggle"
                  onClick={() => setShowRiskContextDetails((v) => !v)}
                >
                  {showRiskContextDetails ? "▾" : "▸"} Market Context (1)
                </button>
                <span className="metric-helper">Contextual intelligence layer</span>
              </div>
              <p className="risk-context-summary">
                Market misalignment detected. SPY is {regimeTrend.toLowerCase()} while portfolio exposure is directionally opposite ({dirExposureDisplay} of net liq).
              </p>
              {showRiskContextDetails ? (
                <div className="risk-context-detail">
                  <div className="risk-context-grid">
                    <span><strong>SPY Trend:</strong> {regimeTrend}</span>
                    <span><strong>Portfolio Exposure:</strong> {regimeAligned}</span>
                    <span><strong>Acceleration:</strong> {riskAccelerationForecast2d.toFixed(2)}x baseline</span>
                    <span><strong>Alignment:</strong> Misaligned</span>
                  </div>
                  <p className="metric-helper">
                    Suggested action: Reduce directional risk or add a small hedge to neutralize.
                  </p>
                  <div className="risk-context-stats">
                    <span>SPY vs 50D: {Number.isFinite(toFinite(regimeStats.spy_vs_50d_pct)) ? `${toFinite(regimeStats.spy_vs_50d_pct).toFixed(1)}%` : "N/A"}</span>
                    <span>50D vs 200D: {Number.isFinite(toFinite(regimeStats.sma50_vs_200d_pct)) ? `${toFinite(regimeStats.sma50_vs_200d_pct).toFixed(1)}%` : "N/A"}</span>
                    <span>RSI: {Number.isFinite(toFinite(regimeStats.rsi14)) ? toFinite(regimeStats.rsi14).toFixed(0) : "N/A"}</span>
                    <span>Confidence: {regimeConfidence}</span>
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      )}
    </main>
  );
}
