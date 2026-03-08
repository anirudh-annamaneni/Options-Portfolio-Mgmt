import express from "express";
import cors from "cors";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

import { getTastytradeEnvDiagnostics, loadTastytradeEnv } from "./config/tastytradeEnv.js";
import { TastytradeClient } from "./lib/tastytradeClient.js";
import { buildPortfolioReport, getRulesetSha, markCloseWinnerNotified, setCloseWinnerControl } from "./lib/ruleEngine.js";
import { LiveQuoteStream } from "./lib/liveQuoteStream.js";
import { PendingOrdersReviewService } from "./lib/pendingOrdersReview.js";
import { RecommendationsService } from "./lib/recommendationsService.js";
import { MarketRegimeService } from "./lib/marketRegimeService.js";
import { sendSmtpEmail } from "./lib/smtpEmailClient.js";

loadTastytradeEnv();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const sampleReport = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "./config/sampleReport.json"), "utf-8")
);

const app = express();
const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "127.0.0.1";

app.use(cors());
app.use(express.json());

let lastGoodLiveReport = null;
let lastDemoReport = null;
let lastError = "";
let lastSnapshot = null;
let streamActive = false;
let streamLastTickAt = null;
const sseClientsByMode = {
  live: new Set(),
  demo: new Set(),
};
const liveQuoteStream = new LiveQuoteStream({ logger: console });
const MONITOR_WATCHLIST_NAME = process.env.MONITOR_WATCHLIST_NAME || "Calm Risk Monitor";
const pendingOrdersService = new PendingOrdersReviewService();
let lastPendingHash = "";
let reportVersion = 0;
let latestBundleId = "";
let latestEvaluationId = "";
const deterministicReportCache = new Map();
const RULESET_SHA = getRulesetSha();
const QUOTE_STALE_SEC = Number(process.env.QUOTE_STALE_SEC || 30);
const GREEKS_STALE_MIN = Number(process.env.GREEKS_STALE_MIN || 5);
const ORDERS_STALE_SEC = Number(process.env.ORDERS_STALE_SEC || 20);
const DEFAULT_ALERT_EMAIL = "anirudh.annamaneni1@gmail.com";
const DEFAULT_ALERT_EMAIL_APP_PASSWORD = "zvvi lkcr tyzj mdms";
const RED_EMAIL_COOLDOWN_MS = Math.max(60_000, Number(process.env.ALERT_EMAIL_RED_COOLDOWN_MS || 60 * 60 * 1000));
const PORTFOLIO_ALERT_COOLDOWN_MS = Math.max(60_000, Number(process.env.ALERT_EMAIL_PORTFOLIO_COOLDOWN_MS || 30 * 60 * 1000));
const NET_DELTA_PORTFOLIO_ALERT_THRESHOLD = Math.max(1, Number(process.env.ALERT_NET_DELTA_THRESHOLD || 150));
const VIX_MOVE_PORTFOLIO_ALERT_THRESHOLD_PCT = Math.max(1, Number(process.env.ALERT_VIX_MOVE_THRESHOLD_PCT || 20));
const PREMIUM_COLLECTION_ALERT_THRESHOLD = Math.min(
  1,
  Math.max(0.01, Number(process.env.ALERT_PREMIUM_COLLECTION_THRESHOLD || 0.5))
);
const PREMIUM_COLLECTION_ALERT_COOLDOWN_MS = Math.max(
  60_000,
  Number(process.env.ALERT_EMAIL_PREMIUM_COLLECTION_COOLDOWN_MS || 24 * 60 * 60 * 1000)
);
const PREMIUM_EXPANSION_ALERT_THRESHOLD = Math.max(
  0.01,
  Number(process.env.ALERT_PREMIUM_EXPANSION_THRESHOLD || 0.18)
);
const PREMIUM_EXPANSION_VIX_MAX_PCT = Math.max(
  0,
  Number(process.env.ALERT_PREMIUM_EXPANSION_VIX_MAX_PCT || 10)
);
const PREMIUM_EXPANSION_MIN_DTE = Math.max(
  0,
  Number(process.env.ALERT_PREMIUM_EXPANSION_MIN_DTE || 6)
);
const PREMIUM_EXPANSION_TOUCH_MIN = Math.max(
  0,
  Number(process.env.ALERT_PREMIUM_EXPANSION_TOUCH_MIN || 0.35)
);
const PREMIUM_EXPANSION_SHORT_DELTA_MIN = Math.max(
  0,
  Number(process.env.ALERT_PREMIUM_EXPANSION_SHORT_DELTA_MIN || 0.25)
);
const PREMIUM_EXPANSION_ALERT_COOLDOWN_MS = Math.max(
  60_000,
  Number(process.env.ALERT_EMAIL_PREMIUM_EXPANSION_COOLDOWN_MS || 24 * 60 * 60 * 1000)
);
const APP_IDLE_MODE_ENABLED = toBoolean(process.env.APP_IDLE_MODE_ENABLED, true);
const APP_ACTIVE_TIMEZONE = String(process.env.APP_ACTIVE_TIMEZONE || "America/Chicago").trim() || "America/Chicago";
const APP_ACTIVE_START_HOUR = Math.min(23, Math.max(0, Number(process.env.APP_ACTIVE_START_HOUR || 6)));
const APP_ACTIVE_END_HOUR = Math.min(24, Math.max(1, Number(process.env.APP_ACTIVE_END_HOUR || 21)));
const smtpStatusState = {
  last_ok: null,
  last_error: "",
  last_checked_at: null,
  last_test_at: null,
  last_source: null,
};
const redAlertState = {
  sentAtBySymbol: new Map(),
};
const closeWinnerAlertState = {
  sentByPosition: new Map(),
};
const portfolioThresholdAlertState = {
  sentAtByKey: new Map(),
};
const premiumCollectionAlertState = {
  sentByTicker: new Map(),
};
const premiumExpansionAlertState = {
  sentByPosition: new Map(),
};
const strangleAdjustmentAlertState = {
  sentByPosition: new Map(),
};
const strangleAdjustmentMemoryState = {
  byKey: new Map(),
};
const recommendationsService = new RecommendationsService({ persist: false });
const marketRegimeService = new MarketRegimeService({ symbol: "SPY" });
const MARKET_TAPE_DEFAULT_SYMBOLS = ["SPX", "NDX", "VIX", "GLD", "IBIT"];
const MARKET_TAPE_DEMO_ITEMS = [
  { symbol: "SPX", label: "S&P 500", name: "S&P 500", last: 6895.63, priorClose: 6841.0, pctChange: 0.8, source: "demo" },
  { symbol: "NDX", label: "Nasdaq", name: "Nasdaq 100", last: 21540.12, priorClose: 21410.44, pctChange: 0.61, source: "demo" },
  { symbol: "VIX", label: "VIX", name: "CBOE Volatility Index", last: 17.84, priorClose: 17.2, pctChange: 3.72, source: "demo" },
  { symbol: "GLD", label: "GOLD", name: "SPDR Gold Shares", last: 189.42, priorClose: 188.1, pctChange: 0.7, source: "demo" },
  { symbol: "IBIT", label: "Bitcoin", name: "iShares Bitcoin Trust", last: 58.14, priorClose: 56.68, pctChange: 2.58, source: "demo" },
];
let marketTapeCache = {
  key: "",
  expiresAtMs: 0,
  payload: null,
  ttlSeconds: 15,
};

function toBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  const raw = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  return fallback;
}

function resolveSmtpSettings() {
  const host = String(
    process.env.ALERT_EMAIL_SMTP_HOST ||
      process.env.SMTP_HOST ||
      "smtp.gmail.com"
  ).trim();
  const port = Number(
    process.env.ALERT_EMAIL_SMTP_PORT ||
      process.env.SMTP_PORT ||
      587
  );
  const username = String(
    process.env.ALERT_EMAIL_SMTP_USERNAME ||
      process.env.SMTP_USERNAME ||
      process.env.SMTP_USER ||
      DEFAULT_ALERT_EMAIL
  ).trim();
  const password = String(
    process.env.ALERT_EMAIL_SMTP_PASSWORD ||
      process.env.SMTP_PASSWORD ||
      process.env.SMTP_PASS ||
      DEFAULT_ALERT_EMAIL_APP_PASSWORD
  ).trim();
  const from = String(process.env.ALERT_EMAIL_FROM || username || DEFAULT_ALERT_EMAIL).trim();
  const to = String(process.env.ALERT_EMAIL_TO || DEFAULT_ALERT_EMAIL).trim();
  const enabled = toBoolean(process.env.ALERT_EMAIL_ENABLED, true);
  const configured = Boolean(enabled && host && Number.isFinite(port) && port > 0 && username && password && to);
  return {
    enabled,
    configured,
    host,
    port,
    username,
    password,
    from,
    to,
  };
}

function getSmtpHealthPayload() {
  const settings = resolveSmtpSettings();
  const lastErrorText = String(smtpStatusState.last_error || "").toLowerCase();
  const lastSource = String(smtpStatusState.last_source || "").toLowerCase();
  const staleConfigError =
    settings.configured &&
    smtpStatusState.last_ok === false &&
    (lastErrorText.includes("not fully configured") || lastErrorText.includes("not configured"));
  const autoAlertFailure = settings.configured && smtpStatusState.last_ok === false && lastSource === "auto";
  const status =
    settings.configured && (smtpStatusState.last_ok !== false || staleConfigError || autoAlertFailure)
      ? "OK"
      : "FAIL";
  return {
    ok: status === "OK",
    status,
    enabled: settings.enabled,
    configured: settings.configured,
    host: settings.host || null,
    port: Number.isFinite(settings.port) ? settings.port : null,
    recipient: settings.to || null,
    username: settings.username || null,
    last_ok: smtpStatusState.last_ok,
    last_error: smtpStatusState.last_error || null,
    last_checked_at: smtpStatusState.last_checked_at,
    last_test_at: smtpStatusState.last_test_at,
    last_source: smtpStatusState.last_source || null,
  };
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function titleCaseWords(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .split(/[\s_-]+/g)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function fmtPercentMaybe(value, { digits = 1, fraction = true } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "N/A";
  const pct = fraction ? n * 100 : n;
  return `${pct.toFixed(digits)}%`;
}

function fmtSignedNumber(value, digits = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "N/A";
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;
}

function fmtCurrency(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "N/A";
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

function friendlyAction(actionId) {
  const raw = String(actionId || "").trim();
  if (!raw) return "Review Position";
  const words = raw
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return words.join(" ");
}

function deriveStrategyLabel(position = {}) {
  const strategy = String(
    position.strategy ||
      position.option_strategy ||
      position.strategy_type ||
      position.structure ||
      ""
  ).trim();
  const strikeLabel = String(position.strategy_strike_label || "").trim();
  if (strategy && strikeLabel) return `${titleCaseWords(strategy)} (${strikeLabel})`;
  if (strategy) return titleCaseWords(strategy);
  return "Option Position";
}

function toExpiryKey(value) {
  const text = String(value || "").trim();
  if (!text) return "UNKNOWN";
  const parsed = new Date(text);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return text.slice(0, 10);
}

function parseOptionTypeFromSymbol(symbol) {
  const text = String(symbol || "").toUpperCase();
  if (!text) return null;
  const m = text.match(/\d{6}([CP])\d{8}/);
  if (m?.[1]) return m[1] === "C" ? "CALL" : "PUT";
  return null;
}

function severityRankForAlert(items = []) {
  const rankMap = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, INFO: 1 };
  return items.reduce((max, item) => {
    const severity = String(item?.severity_tier || item?.severity || "").toUpperCase();
    return Math.max(max, rankMap[severity] || 0);
  }, 0);
}

function inferCombinedStructureForAlert(legs = []) {
  const asOptionType = (leg) =>
    String(leg?.option_type || parseOptionTypeFromSymbol(leg?.contract_symbol || leg?.symbol || "") || "").toUpperCase();
  const asDirection = (leg) => String(leg?.quantity_direction || "").toUpperCase();

  const shortsCall = legs.filter((l) => asDirection(l) === "SHORT" && asOptionType(l) === "CALL");
  const shortsPut = legs.filter((l) => asDirection(l) === "SHORT" && asOptionType(l) === "PUT");
  const longsCall = legs.filter((l) => asDirection(l) === "LONG" && asOptionType(l) === "CALL");
  const longsPut = legs.filter((l) => asDirection(l) === "LONG" && asOptionType(l) === "PUT");

  if (shortsCall.length && shortsPut.length && longsCall.length && longsPut.length) return "iron_condor";
  if (shortsCall.length && shortsPut.length) return "short_strangle";
  if (longsCall.length && longsPut.length) return "long_strangle";
  if (shortsPut.length && longsPut.length && !shortsCall.length && !longsCall.length) return "put_credit_spread";
  if (shortsCall.length && longsCall.length && !shortsPut.length && !longsPut.length) return "call_credit_spread";
  if (shortsPut.length && !shortsCall.length && !longsCall.length && !longsPut.length) return "short_put";
  if (shortsCall.length && !shortsPut.length && !longsCall.length && !longsPut.length) return "short_call";
  if (longsPut.length && !shortsPut.length && !shortsCall.length && !longsCall.length) return "long_put";
  if (longsCall.length && !shortsCall.length && !shortsPut.length && !longsPut.length) return "long_call";
  return String(legs[0]?.strategy || legs[0]?.structure || "spread").toLowerCase();
}

function sumFiniteOrNull(values = [], digits = null) {
  let count = 0;
  let sum = 0;
  for (const value of values) {
    const n = firstFinite(value);
    if (!Number.isFinite(n)) continue;
    count += 1;
    sum += n;
  }
  if (!count) return null;
  if (Number.isFinite(digits) && digits >= 0) return Number(sum.toFixed(digits));
  return sum;
}

function buildStrategyStrikeLabelForAlert(legs = []) {
  const asOptionType = (leg) =>
    String(leg?.option_type || parseOptionTypeFromSymbol(leg?.contract_symbol || leg?.symbol || "") || "").toUpperCase();
  const asDirection = (leg) => String(leg?.quantity_direction || "").toUpperCase();
  const asStrike = (leg) => firstFinite(leg?.strike, leg?.strike_price, leg?.["strike-price"]);

  const shortPutStrikes = legs
    .filter((l) => asDirection(l) === "SHORT" && asOptionType(l) === "PUT")
    .map(asStrike)
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  const shortCallStrikes = legs
    .filter((l) => asDirection(l) === "SHORT" && asOptionType(l) === "CALL")
    .map(asStrike)
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);

  const strikeParts = [];
  if (shortPutStrikes.length) {
    const v = shortPutStrikes[shortPutStrikes.length - 1];
    strikeParts.push(`$${v.toFixed(v >= 100 ? 0 : 2)}P`);
  }
  if (shortCallStrikes.length) {
    const v = shortCallStrikes[0];
    strikeParts.push(`$${v.toFixed(v >= 100 ? 0 : 2)}C`);
  }
  return strikeParts.join(" / ");
}

function combineTickerPositionsForAlert(positions = []) {
  if (!Array.isArray(positions) || !positions.length) return [];
  const grouped = new Map();
  for (const leg of positions) {
    const key = toExpiryKey(leg?.expiration_date || leg?.expiration_cycle || leg?.expiration || leg?.["expiration-date"]);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(leg);
  }

  const combined = [];
  for (const [expiryKey, legs] of grouped.entries()) {
    const template = legs[0] || {};
    const allItems = legs.flatMap((leg) => (Array.isArray(leg?.items) ? leg.items : []));
    const dedupedItems = Array.from(
      new Map(
        allItems.map((item) => [
          `${String(item?.rule_id || "")}|${String(item?.message || "")}|${String(item?.position_id || "")}`,
          item,
        ])
      ).values()
    );

    const finiteTouches = legs.map((l) => firstFinite(l?.touch_probability, l?.touch)).filter((v) => Number.isFinite(v));
    const finiteShortDeltas = legs
      .map((l) => firstFinite(l?.short_strike_abs_delta_max, l?.short_delta, l?.delta_ratio))
      .filter((v) => Number.isFinite(v))
      .map((v) => Math.abs(v));
    const finiteDtes = legs.map((l) => firstFinite(l?.dte)).filter((v) => Number.isFinite(v));

    const structure = inferCombinedStructureForAlert(legs);
    const strategyStrikeLabel = buildStrategyStrikeLabelForAlert(legs);
    const deltaExposure = sumFiniteOrNull(
      legs.map((leg) => firstFinite(leg?.delta_exposure, leg?.position_delta, leg?.delta)),
      6
    );
    const thetaExposure = sumFiniteOrNull(
      legs.map((leg) => firstFinite(leg?.theta_exposure, leg?.position_theta, leg?.theta, leg?.theta_per_day)),
      6
    );
    const gammaExposure = sumFiniteOrNull(
      legs.map((leg) => firstFinite(leg?.gamma_exposure, leg?.position_gamma, leg?.gamma)),
      6
    );
    const bprUsd = sumFiniteOrNull(
      legs.map((leg) => firstFinite(leg?.bpr_usd, leg?.bpr)),
      2
    );

    combined.push({
      ...template,
      strategy: structure,
      structure,
      strategy_strike_label: strategyStrikeLabel || null,
      expiration_cycle: expiryKey,
      expiration_date: template?.expiration_date || expiryKey,
      dte: finiteDtes.length ? Math.min(...finiteDtes) : firstFinite(template?.dte),
      touch_probability: finiteTouches.length ? Math.max(...finiteTouches) : firstFinite(template?.touch_probability, template?.touch),
      short_strike_abs_delta_max: finiteShortDeltas.length
        ? Math.max(...finiteShortDeltas)
        : firstFinite(template?.short_strike_abs_delta_max, template?.short_delta, template?.delta_ratio),
      delta_exposure: deltaExposure,
      theta_exposure: thetaExposure,
      gamma_exposure: gammaExposure,
      bpr_usd: bprUsd,
      leg_count: legs.length,
      contract_symbol: `${legs.length} leg${legs.length === 1 ? "" : "s"}`,
      items: dedupedItems,
      _severity_rank: severityRankForAlert(dedupedItems),
    });
  }

  return combined.sort((a, b) => {
    const severityDiff = (b?._severity_rank || 0) - (a?._severity_rank || 0);
    if (severityDiff !== 0) return severityDiff;
    const touchA = firstFinite(a?.touch_probability) ?? -1;
    const touchB = firstFinite(b?.touch_probability) ?? -1;
    if (touchB !== touchA) return touchB - touchA;
    const dteA = firstFinite(a?.dte) ?? Number.POSITIVE_INFINITY;
    const dteB = firstFinite(b?.dte) ?? Number.POSITIVE_INFINITY;
    return dteA - dteB;
  });
}

function selectAlertPosition(ticker = {}) {
  const positions = Array.isArray(ticker?.positions) ? ticker.positions : [];
  if (!positions.length) return null;
  const combined = combineTickerPositionsForAlert(positions);
  if (combined.length) return combined[0];
  return positions[0] || null;
}

function inferPositionExpiryKey(position = {}) {
  return toExpiryKey(
    position?.expiration_date ||
      position?.expiration_cycle ||
      position?.option_expiry_date ||
      position?.["expiration-date"] ||
      position?.["expires-at"] ||
      position?.expires_at
  );
}

function positionUnderlyingSymbol(position = {}) {
  const explicit = String(
    position?.underlying_symbol ||
      position?.["underlying-symbol"] ||
      ""
  ).trim();
  if (explicit) return explicit.toUpperCase();
  const symbol = String(position?.symbol || "").trim().toUpperCase();
  if (!symbol) return "";
  const head = symbol.split(/\s+/)[0] || "";
  return head || symbol;
}

function hydrateAlertPositionWithSnapshot(symbol, position = {}) {
  const expiryKey = inferPositionExpiryKey(position);
  const raw = Array.isArray(lastSnapshot?.positions) ? lastSnapshot.positions : [];
  if (!raw.length || !symbol) return position;
  const legs = raw.filter((row) => {
    const under = positionUnderlyingSymbol(row);
    if (under !== String(symbol).toUpperCase()) return false;
    if (expiryKey === "UNKNOWN") return true;
    return inferPositionExpiryKey(row) === expiryKey;
  });
  if (!legs.length) return position;

  const fallback = combineTickerPositionsForAlert(legs)[0] || null;
  if (!fallback) return position;

  const merged = { ...position };
  const maybeAssign = (key, allowZeroOverride = false) => {
    const base = firstFinite(merged?.[key]);
    const next = firstFinite(fallback?.[key]);
    if (!Number.isFinite(next)) return;
    if (!Number.isFinite(base) || (allowZeroOverride && Math.abs(base) <= 1e-9 && Math.abs(next) > 1e-9)) {
      merged[key] = next;
    }
  };

  maybeAssign("short_strike_abs_delta_max", true);
  maybeAssign("touch_probability", true);
  maybeAssign("delta_exposure", true);
  maybeAssign("theta_exposure", true);
  maybeAssign("gamma_exposure", true);
  maybeAssign("bpr_usd");

  if (!String(merged?.contract_symbol || "").trim()) {
    merged.contract_symbol = fallback.contract_symbol || merged.contract_symbol;
  }
  if (!String(merged?.strategy || merged?.structure || "").trim()) {
    merged.strategy = fallback.strategy || fallback.structure || merged.strategy;
  }
  if (!String(merged?.strategy_strike_label || "").trim()) {
    merged.strategy_strike_label = fallback.strategy_strike_label || merged.strategy_strike_label;
  }
  if (!Array.isArray(merged?.items) || !merged.items.length) {
    merged.items = Array.isArray(fallback.items) ? fallback.items : merged.items;
  }

  return merged;
}

function extractPositionActionDetails(position = {}) {
  const items = Array.isArray(position?.items) ? position.items : [];
  const primary = items.find((item) => String(item?.tier || "").toUpperCase() === "ACT_NOW")
    || items.find((item) => String(item?.severity_tier || "").toUpperCase() === "CRITICAL")
    || items[0]
    || null;
  const triggeredAction = primary?.message || "Risk threshold breached. Review and adjust.";
  const nextStep = Array.isArray(primary?.actions) && primary.actions.length
    ? friendlyAction(primary.actions[0])
    : primary?.recommended_next_step
      ? String(primary.recommended_next_step)
      : "Review Position";
  return { triggeredAction, nextStep };
}

function buildRedAlertEmailModel({ ticker, position, triggeredAction, nextStep }) {
  const symbol = String(ticker?.symbol || "UNKNOWN").toUpperCase();
  const dte = Number.isFinite(Number(position?.dte)) ? Number(position.dte) : null;
  const shortDelta = firstFinite(position?.short_strike_abs_delta_max, position?.short_delta, position?.delta_ratio);
  const touchRaw = firstFinite(position?.touch_probability, position?.touch, position?.touch_pct);
  const touch = Number.isFinite(touchRaw) ? (touchRaw > 1.2 ? touchRaw / 100 : touchRaw) : null;
  const positionDelta = firstFinite(position?.delta_exposure, position?.position_delta, position?.delta);
  const gamma = firstFinite(position?.gamma_exposure, position?.position_gamma, position?.gamma);
  const theta = firstFinite(position?.theta_exposure, position?.position_theta, position?.theta, position?.theta_per_day);
  const bprUsd = firstFinite(position?.bpr_usd, position?.bpr, ticker?.ticker_bpr_usd);
  const bprPct = firstFinite(position?.bpr_pct_of_option_bp_used, ticker?.ticker_bpr_pct_of_option_bp_used);
  const contractLabel = String(position?.contract_symbol || "")
    .replace(/\s+/g, " ")
    .replace(/(\d+)legs\b/gi, "$1 legs")
    .trim();
  const bprLabel = Number.isFinite(bprUsd)
    ? Number.isFinite(bprPct)
      ? `${fmtCurrency(bprUsd)} (${fmtPercentMaybe(bprPct, { digits: 1, fraction: true })})`
      : fmtCurrency(bprUsd)
    : "N/A";
  return {
    symbol,
    subject: `[RED ALERT] ${symbol} moved to RED — ADJUST NOW${dte !== null ? ` (${dte} DTE)` : ""}`,
    generatedAt: new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour12: true }),
    strategyLabel: deriveStrategyLabel(position),
    dte: dte === null ? "N/A" : String(dte),
    shortDelta: Number.isFinite(shortDelta) ? shortDelta.toFixed(2) : "N/A",
    touch: fmtPercentMaybe(touch, { digits: 1, fraction: true }),
    positionDelta: fmtSignedNumber(positionDelta, 1),
    gamma: Number.isFinite(gamma) ? gamma.toFixed(3) : "N/A",
    theta: fmtSignedNumber(theta, 1),
    bpr: bprLabel,
    contract: contractLabel || "N/A",
    triggeredAction,
    nextStep,
  };
}

function buildRedAlertText(model) {
  return [
    `${model.symbol} position changed to RED (ADJUST NOW).`,
    "",
    `Time: ${model.generatedAt} ET`,
    `Status: ADJUST NOW`,
    `Symbol: ${model.symbol}`,
    `Strategy: ${model.strategyLabel}`,
    "",
    "Key metrics:",
    `- DTE: ${model.dte}`,
    `- Short Delta: ${model.shortDelta}`,
    `- Position Delta: ${model.positionDelta}`,
    `- Touch: ${model.touch}`,
    `- Gamma: ${model.gamma}`,
    `- Theta/day: ${model.theta}`,
    `- BPR: ${model.bpr}`,
    `- Contract: ${model.contract}`,
    "",
    "Triggered action:",
    `- ${model.triggeredAction}`,
    "",
    "Next step:",
    `- ${model.nextStep}`,
    "",
    "This alert is informational and generated by Options Portfolio Monitor.",
  ].join("\n");
}

function buildRedAlertHtml(model) {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0b1723;font-family:Inter,Segoe UI,Arial,sans-serif;color:#e6eef6;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b1723;padding:24px;">
      <tr>
        <td align="center">
          <table role="presentation" width="680" cellspacing="0" cellpadding="0" style="max-width:680px;background:#111c2b;border:1px solid #244158;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:18px 22px;border-bottom:1px solid #244158;">
                <div style="font-size:12px;color:#9db0c4;letter-spacing:.3px;">OPTIONS PORTFOLIO MONITOR</div>
                <div style="margin-top:6px;font-size:22px;font-weight:700;color:#ffffff;">
                  ${escapeHtml(model.symbol)} moved to
                  <span style="display:inline-block;padding:4px 10px;border-radius:999px;background:#3a1f26;color:#ffb4bf;border:1px solid #a53a4d;font-size:13px;vertical-align:middle;">
                    RED · ADJUST NOW
                  </span>
                </div>
                <div style="margin-top:8px;font-size:13px;color:#9db0c4;">${escapeHtml(model.generatedAt)} ET</div>
              </td>
            </tr>
            <tr>
              <td style="padding:18px 22px;">
                <div style="font-size:18px;font-weight:700;">${escapeHtml(model.symbol)}</div>
                <div style="margin-top:4px;font-size:15px;color:#b7c7d8;">${escapeHtml(model.strategyLabel)}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:0 22px 14px 22px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #244158;border-radius:10px;">
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">DTE</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.dte)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Touch</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.touch)}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Short Delta</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.shortDelta)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Position Delta</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.positionDelta)}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Gamma</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.gamma)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Theta/day</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.theta)}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">BPR</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.bpr)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Contract</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.contract)}</td></tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:0 22px 10px 22px;">
                <div style="padding:12px;border:1px solid #6f2a37;background:#2a1820;border-radius:10px;">
                  <div style="font-size:13px;color:#ffb4bf;font-weight:700;">Triggered Action</div>
                  <div style="margin-top:6px;font-size:15px;color:#ffd5db;">${escapeHtml(model.triggeredAction)}</div>
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:0 22px 22px 22px;">
                <div style="padding:12px;border:1px solid #244158;background:#122134;border-radius:10px;">
                  <div style="font-size:13px;color:#9db0c4;font-weight:700;">Next Step</div>
                  <div style="margin-top:6px;font-size:15px;color:#e6eef6;">${escapeHtml(model.nextStep)}</div>
                </div>
              </td>
            </tr>
            <tr><td style="padding:14px 22px;border-top:1px solid #244158;font-size:12px;color:#8fa3b8;">This is an automated informational alert from Options Portfolio Monitor.</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function extractVixDailyChangePctFromQuoteStream() {
  const details = matchMarketTapeDetails("VIX") || {};
  const bid = firstFiniteNum(details.bid);
  const ask = firstFiniteNum(details.ask);
  const last = firstFiniteNum(details.last);
  const mark = firstFiniteNum(details.mark);
  const mid = Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : firstFiniteNum(details.mid);
  const px = firstFiniteNum(last, mark, mid, bid, ask);
  const priorClose = firstFiniteNum(details.priorClose);
  if (!Number.isFinite(px) || !Number.isFinite(priorClose) || priorClose === 0) return null;
  return Number((((px - priorClose) / priorClose) * 100).toFixed(4));
}

function extractVixDailyChangePctFromReport(report = {}) {
  return firstFinite(
    report?.portfolio?.metrics?.vix_change_1d_pct,
    report?.market_regime?.vix_change_1d_pct,
    report?.market_alignment?.vix_change_1d_pct
  );
}

function netDeltaAlertZone(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "UNKNOWN";
  if (n >= NET_DELTA_PORTFOLIO_ALERT_THRESHOLD) return "POS_BREACH";
  if (n <= -NET_DELTA_PORTFOLIO_ALERT_THRESHOLD) return "NEG_BREACH";
  return "NEUTRAL";
}

function vixAlertZone(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "UNKNOWN";
  if (n >= VIX_MOVE_PORTFOLIO_ALERT_THRESHOLD_PCT) return "UP_20";
  if (n <= -VIX_MOVE_PORTFOLIO_ALERT_THRESHOLD_PCT) return "DOWN_20";
  return "NEUTRAL";
}

function buildPortfolioThresholdEmailModel({ type, netDelta, deltaThreshold, vixPct, vixThresholdPct }) {
  const generatedAt = new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour12: true });
  if (type === "NET_DELTA_POS") {
    return {
      key: type,
      subject: `[PORTFOLIO ALERT] Net delta crossed +${deltaThreshold}`,
      headline: `Net delta crossed +${deltaThreshold}`,
      context: `Current net delta is ${fmtSignedNumber(netDelta, 1)}.`,
      detail: `Threshold: +${deltaThreshold} / -${deltaThreshold}`,
      action: "Reduce directional bullish exposure or hedge delta to re-enter target envelope.",
      generatedAt,
    };
  }
  if (type === "NET_DELTA_NEG") {
    return {
      key: type,
      subject: `[PORTFOLIO ALERT] Net delta crossed -${deltaThreshold}`,
      headline: `Net delta crossed -${deltaThreshold}`,
      context: `Current net delta is ${fmtSignedNumber(netDelta, 1)}.`,
      detail: `Threshold: +${deltaThreshold} / -${deltaThreshold}`,
      action: "Reduce directional bearish exposure or hedge delta to re-enter target envelope.",
      generatedAt,
    };
  }
  if (type === "VIX_UP_20") {
    return {
      key: type,
      subject: `[PORTFOLIO ALERT] VIX moved up ${vixThresholdPct}%+`,
      headline: `VIX moved up ${vixThresholdPct}%+`,
      context: `Current VIX 1D move is ${fmtSignedNumber(vixPct, 1)}%.`,
      detail: `Alert threshold: ±${vixThresholdPct}% 1D move`,
      action: "Review short-gamma positions and tighten risk controls for volatility expansion.",
      generatedAt,
    };
  }
  return {
    key: type,
    subject: `[PORTFOLIO ALERT] VIX moved down ${vixThresholdPct}%+`,
    headline: `VIX moved down ${vixThresholdPct}%+`,
    context: `Current VIX 1D move is ${fmtSignedNumber(vixPct, 1)}%.`,
    detail: `Alert threshold: ±${vixThresholdPct}% 1D move`,
    action: "Review profit-capture and re-risking opportunities after volatility contraction.",
    generatedAt,
  };
}

function buildPortfolioThresholdAlertText(model) {
  return [
    model.headline,
    "",
    `Time: ${model.generatedAt} ET`,
    model.context,
    model.detail,
    "",
    `Suggested action: ${model.action}`,
    "",
    "This alert is informational and generated by Options Portfolio Monitor.",
  ].join("\n");
}

function buildPortfolioThresholdAlertHtml(model) {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0b1723;font-family:Inter,Segoe UI,Arial,sans-serif;color:#e6eef6;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b1723;padding:24px;">
      <tr>
        <td align="center">
          <table role="presentation" width="680" cellspacing="0" cellpadding="0" style="max-width:680px;background:#111c2b;border:1px solid #244158;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:18px 22px;border-bottom:1px solid #244158;">
                <div style="font-size:12px;color:#9db0c4;letter-spacing:.3px;">OPTIONS PORTFOLIO MONITOR</div>
                <div style="margin-top:6px;font-size:22px;font-weight:700;color:#ffffff;">
                  ${escapeHtml(model.headline)}
                </div>
                <div style="margin-top:8px;font-size:13px;color:#9db0c4;">${escapeHtml(model.generatedAt)} ET</div>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 22px;display:grid;gap:8px;">
                <div style="padding:12px;border:1px solid #244158;background:#122134;border-radius:10px;font-size:15px;color:#d9e8f7;">${escapeHtml(model.context)}</div>
                <div style="font-size:13px;color:#9db0c4;">${escapeHtml(model.detail)}</div>
                <div style="padding:12px;border:1px solid #6f5530;background:#2e2618;border-radius:10px;">
                  <div style="font-size:13px;color:#ffd88c;font-weight:700;">Suggested action</div>
                  <div style="margin-top:6px;font-size:15px;color:#ffe7bb;">${escapeHtml(model.action)}</div>
                </div>
              </td>
            </tr>
            <tr><td style="padding:14px 22px;border-top:1px solid #244158;font-size:12px;color:#8fa3b8;">This is an automated informational alert from Options Portfolio Monitor.</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

async function maybeSendPortfolioThresholdEmails(previousReport, currentReport, trigger = "unknown") {
  if (isIdleModeActive()) return;
  const settings = resolveSmtpSettings();
  smtpStatusState.last_checked_at = new Date().toISOString();
  if (!settings.configured) return;
  if (!previousReport || !currentReport) return;

  const prevNetDelta = firstFinite(previousReport?.portfolio?.netDelta, previousReport?.portfolio?.net_beta_weighted_delta);
  const nextNetDelta = firstFinite(currentReport?.portfolio?.netDelta, currentReport?.portfolio?.net_beta_weighted_delta);
  const prevNetDeltaZone = netDeltaAlertZone(prevNetDelta);
  const nextNetDeltaZone = netDeltaAlertZone(nextNetDelta);

  const prevVixPct = extractVixDailyChangePctFromReport(previousReport);
  const nextVixPct = extractVixDailyChangePctFromReport(currentReport);
  const prevVixZone = vixAlertZone(prevVixPct);
  const nextVixZone = vixAlertZone(nextVixPct);

  const candidates = [];
  if (nextNetDeltaZone === "POS_BREACH" && prevNetDeltaZone !== "POS_BREACH") {
    candidates.push({
      key: "NET_DELTA_POS",
      model: buildPortfolioThresholdEmailModel({
        type: "NET_DELTA_POS",
        netDelta: nextNetDelta,
        deltaThreshold: NET_DELTA_PORTFOLIO_ALERT_THRESHOLD,
      }),
    });
  }
  if (nextNetDeltaZone === "NEG_BREACH" && prevNetDeltaZone !== "NEG_BREACH") {
    candidates.push({
      key: "NET_DELTA_NEG",
      model: buildPortfolioThresholdEmailModel({
        type: "NET_DELTA_NEG",
        netDelta: nextNetDelta,
        deltaThreshold: NET_DELTA_PORTFOLIO_ALERT_THRESHOLD,
      }),
    });
  }
  if (nextVixZone === "UP_20" && prevVixZone !== "UP_20") {
    candidates.push({
      key: "VIX_UP_20",
      model: buildPortfolioThresholdEmailModel({
        type: "VIX_UP_20",
        vixPct: nextVixPct,
        vixThresholdPct: VIX_MOVE_PORTFOLIO_ALERT_THRESHOLD_PCT,
      }),
    });
  }
  if (nextVixZone === "DOWN_20" && prevVixZone !== "DOWN_20") {
    candidates.push({
      key: "VIX_DOWN_20",
      model: buildPortfolioThresholdEmailModel({
        type: "VIX_DOWN_20",
        vixPct: nextVixPct,
        vixThresholdPct: VIX_MOVE_PORTFOLIO_ALERT_THRESHOLD_PCT,
      }),
    });
  }

  for (const candidate of candidates) {
    const lastSentAt = portfolioThresholdAlertState.sentAtByKey.get(candidate.key) || 0;
    if (Date.now() - lastSentAt < PORTFOLIO_ALERT_COOLDOWN_MS) continue;
    try {
      await sendSmtpEmail({
        host: settings.host,
        port: settings.port,
        username: settings.username,
        password: settings.password,
        from: settings.from,
        to: settings.to,
        subject: candidate.model.subject,
        text: buildPortfolioThresholdAlertText(candidate.model),
        html: buildPortfolioThresholdAlertHtml(candidate.model),
        logger: console,
      });
      portfolioThresholdAlertState.sentAtByKey.set(candidate.key, Date.now());
      smtpStatusState.last_ok = true;
      smtpStatusState.last_error = "";
      smtpStatusState.last_test_at = new Date().toISOString();
      smtpStatusState.last_source = "auto";
      console.log(`[alerts] Portfolio threshold email sent (${trigger}) key=${candidate.key}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      smtpStatusState.last_error = message;
      smtpStatusState.last_source = "auto";
      console.error(`[alerts] Portfolio threshold email failed (${trigger}) key=${candidate.key}: ${message}`);
    }
  }
}

const CLOSE_WINNER_STATUS_RANK = {
  NONE: 0,
  INFO: 1,
  SUGGEST_CLOSE: 2,
  STRONG_CLOSE: 3,
};

function closeWinnerStatusRank(status) {
  return CLOSE_WINNER_STATUS_RANK[String(status || "NONE").toUpperCase()] || 0;
}

function collectCloseWinnerSignals(report) {
  const tickers = Array.isArray(report?.tickers) ? report.tickers : [];
  const deduped = new Map();
  for (const ticker of tickers) {
    const symbol = String(ticker?.symbol || "").toUpperCase();
    const positions = Array.isArray(ticker?.positions) ? ticker.positions : [];
    for (const position of positions) {
      const signal = position?.close_winner_signal;
      if (!signal || typeof signal !== "object") continue;
      const status = String(signal?.status || "NONE").toUpperCase();
      if (closeWinnerStatusRank(status) < closeWinnerStatusRank("SUGGEST_CLOSE")) continue;
      const positionKey = String(signal?.position_key || `${symbol}|${toExpiryKey(position?.expiration_date || position?.expiration_cycle)}|${String(position?.strategy || position?.structure || "option")}`).trim();
      if (!positionKey) continue;
      const row = {
        positionKey,
        symbol,
        status,
        score: Number(signal?.score ?? 0),
        signal,
        ticker,
        position,
      };
      const prev = deduped.get(positionKey);
      if (!prev) {
        deduped.set(positionKey, row);
        continue;
      }
      const statusDiff = closeWinnerStatusRank(row.status) - closeWinnerStatusRank(prev.status);
      if (statusDiff > 0 || (statusDiff === 0 && row.score > prev.score)) {
        deduped.set(positionKey, row);
      }
    }
  }
  return [...deduped.values()];
}

function buildCloseWinnerEmailModel({ row }) {
  const signal = row.signal || {};
  const position = row.position || {};
  const symbol = String(row.symbol || "").toUpperCase();
  const status = String(row.status || "SUGGEST_CLOSE").toUpperCase();
  const dte = firstFinite(signal?.dte, position?.dte);
  const shortDelta = firstFinite(signal?.short_delta_abs, position?.short_strike_abs_delta_max);
  const touchRaw = firstFinite(signal?.touch_probability, position?.touch_probability, position?.touch);
  const touch = Number.isFinite(touchRaw) ? (touchRaw > 1.2 ? touchRaw / 100 : touchRaw) : null;
  const positionDelta = firstFinite(signal?.position_delta, position?.delta_exposure, position?.position_delta, position?.delta);
  const gamma = firstFinite(signal?.gamma_abs, position?.gamma_exposure, position?.position_gamma, position?.gamma);
  const theta = firstFinite(signal?.theta_per_day, position?.theta_exposure, position?.position_theta, position?.theta, position?.theta_per_day);
  const bprUsd = firstFinite(signal?.bpr_usd, position?.bpr_usd, position?.bpr, row?.ticker?.ticker_bpr_usd);
  const bprPct = firstFinite(position?.bpr_pct_of_option_bp_used, row?.ticker?.ticker_bpr_pct_of_option_bp_used);
  const strategyLabel = deriveStrategyLabel(position);
  const score = Number(signal?.score ?? 0);
  const profitPct = firstFinite(signal?.profit_pct, position?.profit_pct_of_max_profit);
  const thetaRoi = firstFinite(signal?.theta_roi);
  const gammaAccel = firstFinite(signal?.gamma_accel);
  const reasonLine = Array.isArray(signal?.reasons) && signal.reasons.length
    ? signal.reasons.join(", ")
    : "Profit milestone reached with reduced remaining edge.";
  const nextStep = Array.isArray(signal?.next_steps) && signal.next_steps.length
    ? signal.next_steps[0]
    : "Consider closing winner to de-risk and free buying power.";
  const bprLabel = Number.isFinite(bprUsd)
    ? Number.isFinite(bprPct)
      ? `${fmtCurrency(bprUsd)} (${fmtPercentMaybe(bprPct, { digits: 1, fraction: true })})`
      : fmtCurrency(bprUsd)
    : "N/A";

  return {
    symbol,
    status,
    score,
    subject: `[PROFIT HARVEST] ${symbol} ${status === "STRONG_CLOSE" ? "strong close" : "close suggested"}${Number.isFinite(dte) ? ` (${Math.round(dte)} DTE)` : ""}`,
    generatedAt: new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour12: true }),
    strategyLabel,
    dte: Number.isFinite(dte) ? String(Math.round(dte)) : "N/A",
    shortDelta: Number.isFinite(shortDelta) ? shortDelta.toFixed(2) : "N/A",
    touch: fmtPercentMaybe(touch, { digits: 1, fraction: true }),
    positionDelta: fmtSignedNumber(positionDelta, 1),
    gamma: Number.isFinite(gamma) ? gamma.toFixed(3) : "N/A",
    theta: fmtSignedNumber(theta, 1),
    bpr: bprLabel,
    profitPct: Number.isFinite(profitPct) ? fmtPercentMaybe(profitPct, { digits: 1, fraction: true }) : "N/A",
    thetaRoi: Number.isFinite(thetaRoi) ? fmtPercentMaybe(thetaRoi, { digits: 3, fraction: true }) : "N/A",
    gammaAccel: Number.isFinite(gammaAccel) ? gammaAccel.toFixed(3) : "N/A",
    reasonLine,
    nextStep,
    positionKey: row.positionKey,
  };
}

function buildCloseWinnerEmailText(model) {
  return [
    `${model.symbol} qualifies for profit harvest (${model.status}).`,
    "",
    `Time: ${model.generatedAt} ET`,
    `Score: ${model.score}`,
    `Strategy: ${model.strategyLabel}`,
    `DTE: ${model.dte}`,
    "",
    "Key metrics:",
    `- Profit captured: ${model.profitPct}`,
    `- Theta ROI/day: ${model.thetaRoi}`,
    `- Gamma accel: ${model.gammaAccel}`,
    `- Short Delta: ${model.shortDelta}`,
    `- Position Delta: ${model.positionDelta}`,
    `- Touch: ${model.touch}`,
    `- Gamma: ${model.gamma}`,
    `- Theta/day: ${model.theta}`,
    `- BPR: ${model.bpr}`,
    "",
    `Reason: ${model.reasonLine}`,
    `Next step: ${model.nextStep}`,
    "",
    "This alert is informational and generated by Options Portfolio Monitor.",
  ].join("\n");
}

function buildCloseWinnerEmailHtml(model) {
  const statusBg = model.status === "STRONG_CLOSE" ? "#2f1b20" : "#2b2518";
  const statusBorder = model.status === "STRONG_CLOSE" ? "#a53a4d" : "#9b7a2f";
  const statusColor = model.status === "STRONG_CLOSE" ? "#ffb4bf" : "#f3dc9f";
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0b1723;font-family:Inter,Segoe UI,Arial,sans-serif;color:#e6eef6;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b1723;padding:24px;">
      <tr>
        <td align="center">
          <table role="presentation" width="680" cellspacing="0" cellpadding="0" style="max-width:680px;background:#111c2b;border:1px solid #244158;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:18px 22px;border-bottom:1px solid #244158;">
                <div style="font-size:12px;color:#9db0c4;letter-spacing:.3px;">OPTIONS PORTFOLIO MONITOR</div>
                <div style="margin-top:6px;font-size:22px;font-weight:700;color:#ffffff;">
                  ${escapeHtml(model.symbol)} profit harvest signal
                  <span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${statusBg};color:${statusColor};border:1px solid ${statusBorder};font-size:13px;vertical-align:middle;">
                    ${escapeHtml(model.status)}
                  </span>
                </div>
                <div style="margin-top:8px;font-size:13px;color:#9db0c4;">${escapeHtml(model.generatedAt)} ET · Score ${escapeHtml(String(model.score))}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:18px 22px;">
                <div style="font-size:18px;font-weight:700;">${escapeHtml(model.symbol)}</div>
                <div style="margin-top:4px;font-size:15px;color:#b7c7d8;">${escapeHtml(model.strategyLabel)}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:0 22px 14px 22px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #244158;border-radius:10px;">
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">DTE</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.dte)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Profit</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.profitPct)}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Theta ROI/day</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.thetaRoi)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Gamma accel</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.gammaAccel)}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Short Delta</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.shortDelta)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Position Delta</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.positionDelta)}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Touch</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.touch)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">BPR</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.bpr)}</td></tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:0 22px 10px 22px;">
                <div style="padding:12px;border:1px solid #244158;background:#122134;border-radius:10px;">
                  <div style="font-size:13px;color:#9db0c4;font-weight:700;">Reason</div>
                  <div style="margin-top:6px;font-size:15px;color:#e6eef6;">${escapeHtml(model.reasonLine)}</div>
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:0 22px 22px 22px;">
                <div style="padding:12px;border:1px solid #244158;background:#122134;border-radius:10px;">
                  <div style="font-size:13px;color:#9db0c4;font-weight:700;">Suggested Next Step</div>
                  <div style="margin-top:6px;font-size:15px;color:#e6eef6;">${escapeHtml(model.nextStep)}</div>
                </div>
              </td>
            </tr>
            <tr><td style="padding:14px 22px;border-top:1px solid #244158;font-size:12px;color:#8fa3b8;">This is an automated informational alert from Options Portfolio Monitor.</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

async function maybeSendRedTransitionEmails(previousReport, currentReport, trigger = "unknown") {
  const settings = resolveSmtpSettings();
  smtpStatusState.last_checked_at = new Date().toISOString();
  if (!settings.configured) return;
  const prevTickers = Array.isArray(previousReport?.tickers) ? previousReport.tickers : [];
  const nextTickers = Array.isArray(currentReport?.tickers) ? currentReport.tickers : [];
  if (!nextTickers.length) return;
  const prevStatusBySymbol = new Map(
    prevTickers
      .map((ticker) => [String(ticker?.symbol || "").toUpperCase(), String(ticker?.status || "").toUpperCase()])
      .filter(([symbol]) => Boolean(symbol))
  );
  const transitions = nextTickers.filter((ticker) => {
    const symbol = String(ticker?.symbol || "").toUpperCase();
    if (!symbol) return false;
    const curr = String(ticker?.status || "").toUpperCase();
    const prev = prevStatusBySymbol.get(symbol) || "UNKNOWN";
    return curr === "RED" && prev !== "RED";
  });
  for (const ticker of transitions) {
    const symbol = String(ticker?.symbol || "").toUpperCase();
    const lastSentAt = redAlertState.sentAtBySymbol.get(symbol) || 0;
    if (Date.now() - lastSentAt < RED_EMAIL_COOLDOWN_MS) continue;
    const selected = selectAlertPosition(ticker);
    if (!selected) continue;
    const position = hydrateAlertPositionWithSnapshot(symbol, selected);
    const { triggeredAction, nextStep } = extractPositionActionDetails(position);
    const model = buildRedAlertEmailModel({ ticker, position, triggeredAction, nextStep });
    try {
      await sendSmtpEmail({
        host: settings.host,
        port: settings.port,
        username: settings.username,
        password: settings.password,
        from: settings.from,
        to: settings.to,
        subject: model.subject,
        text: buildRedAlertText(model),
        html: buildRedAlertHtml(model),
        logger: console,
      });
      redAlertState.sentAtBySymbol.set(symbol, Date.now());
      smtpStatusState.last_ok = true;
      smtpStatusState.last_error = "";
      smtpStatusState.last_test_at = new Date().toISOString();
      smtpStatusState.last_source = "auto";
      console.log(`[alerts] RED transition email sent (${trigger}) symbol=${symbol}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      smtpStatusState.last_error = message;
      smtpStatusState.last_source = "auto";
      console.error(`[alerts] RED transition email failed (${trigger}) symbol=${symbol}: ${message}`);
    }
  }
}

async function maybeSendCloseWinnerEmails(previousReport, currentReport, trigger = "unknown") {
  const settings = resolveSmtpSettings();
  smtpStatusState.last_checked_at = new Date().toISOString();
  if (!settings.configured) return;
  const prevRows = collectCloseWinnerSignals(previousReport);
  const nextRows = collectCloseWinnerSignals(currentReport);
  if (!nextRows.length) return;
  const prevByKey = new Map(prevRows.map((row) => [row.positionKey, row]));
  const nowMs = Date.now();
  const oneDayMs = 24 * 60 * 60 * 1000;

  for (const row of nextRows) {
    const positionKey = row.positionKey;
    const prev = prevByKey.get(positionKey) || null;
    const sentState = closeWinnerAlertState.sentByPosition.get(positionKey) || null;
    const currentRank = closeWinnerStatusRank(row.status);
    const prevRank = closeWinnerStatusRank(prev?.status);
    const severityIncreased = currentRank > prevRank;
    const baseScore = Math.max(Number(prev?.score || 0), Number(sentState?.score || 0));
    const scoreJump = Number(row.score || 0) - baseScore;
    const scoreJumpThreshold = Number(row?.signal?.notify_score_jump_threshold || 10);
    const scoreIncreased = scoreJump > scoreJumpThreshold;
    const timeSinceLast = sentState?.sentAtMs ? nowMs - sentState.sentAtMs : Number.POSITIVE_INFINITY;
    const pastDailyCooldown = timeSinceLast >= oneDayMs;
    const shouldSend =
      !sentState ||
      pastDailyCooldown ||
      severityIncreased ||
      scoreIncreased;

    if (!shouldSend) continue;

    const model = buildCloseWinnerEmailModel({ row });
    try {
      await sendSmtpEmail({
        host: settings.host,
        port: settings.port,
        username: settings.username,
        password: settings.password,
        from: settings.from,
        to: settings.to,
        subject: model.subject,
        text: buildCloseWinnerEmailText(model),
        html: buildCloseWinnerEmailHtml(model),
        logger: console,
      });
      closeWinnerAlertState.sentByPosition.set(positionKey, {
        sentAtMs: nowMs,
        status: row.status,
        score: row.score,
      });
      markCloseWinnerNotified({
        positionKey,
        notifiedAt: new Date().toISOString(),
        status: row.status,
        score: row.score,
      });
      smtpStatusState.last_ok = true;
      smtpStatusState.last_error = "";
      smtpStatusState.last_test_at = new Date().toISOString();
      smtpStatusState.last_source = "auto";
      console.log(`[alerts] Close-winner email sent (${trigger}) key=${positionKey}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      smtpStatusState.last_error = message;
      smtpStatusState.last_source = "auto";
      console.error(`[alerts] Close-winner email failed (${trigger}) key=${positionKey}: ${message}`);
    }
  }
}

function collectPremiumCollectionByTicker(report) {
  const tickers = Array.isArray(report?.tickers) ? report.tickers : [];
  const rows = [];
  for (const ticker of tickers) {
    const symbol = String(ticker?.symbol || "").toUpperCase();
    if (!symbol) continue;
    const positions = Array.isArray(ticker?.positions) ? ticker.positions : [];
    const seenKeys = new Set();
    let maxProfitUsd = 0;
    let collectedUsd = 0;

    for (const position of positions) {
      const signal = position?.close_winner_signal;
      if (!signal || typeof signal !== "object") continue;
      const positionKey = String(signal?.position_key || "").trim();
      if (!positionKey || seenKeys.has(positionKey)) continue;
      seenKeys.add(positionKey);

      const maxProfit = firstFinite(signal?.max_profit_usd);
      const currentPnl = firstFinite(signal?.current_pnl_usd);
      if (!Number.isFinite(maxProfit) || maxProfit <= 0 || !Number.isFinite(currentPnl)) continue;
      maxProfitUsd += maxProfit;
      collectedUsd += currentPnl;
    }

    if (!(maxProfitUsd > 0)) continue;
    const progress = Math.max(0, Math.min(1.5, collectedUsd / Math.max(maxProfitUsd, 1)));
    const remainingUsd = Math.max(0, maxProfitUsd - collectedUsd);
    rows.push({
      symbol,
      progress,
      maxProfitUsd: Number(maxProfitUsd.toFixed(2)),
      collectedUsd: Number(collectedUsd.toFixed(2)),
      remainingUsd: Number(remainingUsd.toFixed(2)),
    });
  }
  return rows;
}

function buildPremiumCollectionEmailModel(row) {
  const thresholdPct = Math.round(PREMIUM_COLLECTION_ALERT_THRESHOLD * 100);
  return {
    symbol: row.symbol,
    subject: `[PROFIT TARGET] ${row.symbol} reached ${thresholdPct}% premium collection`,
    generatedAt: new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour12: true }),
    thresholdPct,
    progressPct: Number((row.progress * 100).toFixed(1)),
    totalPremiumUsd: row.maxProfitUsd,
    collectedUsd: row.collectedUsd,
    remainingUsd: row.remainingUsd,
    nextStep: "Review close/trim decision and lock in gains based on current risk posture.",
  };
}

function buildPremiumCollectionEmailText(model) {
  return [
    `${model.symbol} reached ${model.thresholdPct}% premium collection.`,
    "",
    `Time: ${model.generatedAt} ET`,
    `Progress: ${model.progressPct}%`,
    `Collected: ${fmtCurrency(model.collectedUsd)}`,
    `Total premium sold: ${fmtCurrency(model.totalPremiumUsd)}`,
    `Premium remaining: ${fmtCurrency(model.remainingUsd)}`,
    "",
    `Next step: ${model.nextStep}`,
    "",
    "This alert is informational and generated by Options Portfolio Monitor.",
  ].join("\n");
}

function buildPremiumCollectionEmailHtml(model) {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0b1723;font-family:Inter,Segoe UI,Arial,sans-serif;color:#e6eef6;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b1723;padding:24px;">
      <tr>
        <td align="center">
          <table role="presentation" width="680" cellspacing="0" cellpadding="0" style="max-width:680px;background:#111c2b;border:1px solid #244158;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:18px 22px;border-bottom:1px solid #244158;">
                <div style="font-size:12px;color:#9db0c4;letter-spacing:.3px;">OPTIONS PORTFOLIO MONITOR</div>
                <div style="margin-top:6px;font-size:22px;font-weight:700;color:#ffffff;">
                  ${escapeHtml(model.symbol)} reached
                  <span style="display:inline-block;padding:4px 10px;border-radius:999px;background:#2b2518;color:#f3dc9f;border:1px solid #9b7a2f;font-size:13px;vertical-align:middle;">
                    ${escapeHtml(String(model.thresholdPct))}% premium captured
                  </span>
                </div>
                <div style="margin-top:8px;font-size:13px;color:#9db0c4;">${escapeHtml(model.generatedAt)} ET</div>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 22px;display:grid;gap:8px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #244158;border-radius:10px;">
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Progress</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(String(model.progressPct))}%</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Collected</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(fmtCurrency(model.collectedUsd))}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Total premium sold</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(fmtCurrency(model.totalPremiumUsd))}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Remaining</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(fmtCurrency(model.remainingUsd))}</td></tr>
                </table>
                <div style="padding:12px;border:1px solid #244158;background:#122134;border-radius:10px;">
                  <div style="font-size:13px;color:#9db0c4;font-weight:700;">Suggested Next Step</div>
                  <div style="margin-top:6px;font-size:15px;color:#e6eef6;">${escapeHtml(model.nextStep)}</div>
                </div>
              </td>
            </tr>
            <tr><td style="padding:14px 22px;border-top:1px solid #244158;font-size:12px;color:#8fa3b8;">This is an automated informational alert from Options Portfolio Monitor.</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

async function maybeSendPremiumCollectionEmails(previousReport, currentReport, trigger = "unknown") {
  if (isIdleModeActive()) return;
  const settings = resolveSmtpSettings();
  smtpStatusState.last_checked_at = new Date().toISOString();
  if (!settings.configured) return;
  const prevRows = collectPremiumCollectionByTicker(previousReport);
  const nextRows = collectPremiumCollectionByTicker(currentReport);
  if (!nextRows.length) return;
  const prevBySymbol = new Map(prevRows.map((row) => [row.symbol, row]));
  const nowMs = Date.now();

  for (const row of nextRows) {
    if (!Number.isFinite(row.progress) || row.progress < PREMIUM_COLLECTION_ALERT_THRESHOLD) continue;
    const prevProgress = firstFinite(prevBySymbol.get(row.symbol)?.progress);
    const crossedThreshold = Number.isFinite(prevProgress)
      ? prevProgress < PREMIUM_COLLECTION_ALERT_THRESHOLD
      : true;
    if (!crossedThreshold) continue;

    const lastSent = premiumCollectionAlertState.sentByTicker.get(row.symbol) || null;
    if (lastSent && nowMs - lastSent.sentAtMs < PREMIUM_COLLECTION_ALERT_COOLDOWN_MS) continue;

    const model = buildPremiumCollectionEmailModel(row);
    try {
      await sendSmtpEmail({
        host: settings.host,
        port: settings.port,
        username: settings.username,
        password: settings.password,
        from: settings.from,
        to: settings.to,
        subject: model.subject,
        text: buildPremiumCollectionEmailText(model),
        html: buildPremiumCollectionEmailHtml(model),
        logger: console,
      });
      premiumCollectionAlertState.sentByTicker.set(row.symbol, {
        sentAtMs: nowMs,
        progress: row.progress,
      });
      smtpStatusState.last_ok = true;
      smtpStatusState.last_error = "";
      smtpStatusState.last_test_at = new Date().toISOString();
      smtpStatusState.last_source = "auto";
      console.log(`[alerts] Premium collection email sent (${trigger}) symbol=${row.symbol} progress=${model.progressPct}%`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      smtpStatusState.last_error = message;
      smtpStatusState.last_source = "auto";
      console.error(`[alerts] Premium collection email failed (${trigger}) symbol=${row.symbol}: ${message}`);
    }
  }
}

function premiumExpansionPositionKey(symbol, position = {}) {
  const positionId = String(position?.position_id || "").trim();
  if (positionId) return positionId;
  const expiry = inferPositionExpiryKey(position);
  const strategy = String(position?.strategy || position?.structure || "option").toLowerCase();
  return `${String(symbol || "").toUpperCase()}|${expiry}|${strategy}`;
}

function toFractionPercent(value) {
  const raw = firstFinite(value);
  if (!Number.isFinite(raw)) return null;
  if (raw > 1.2) return raw / 100;
  return raw;
}

function isShortPremiumStructure(position = {}) {
  const strategy = String(position?.strategy || position?.structure || "").toLowerCase();
  return (
    strategy.includes("short") ||
    strategy.includes("strangle") ||
    strategy.includes("condor") ||
    strategy.includes("credit_spread") ||
    strategy.includes("credit spread")
  );
}

function buildPremiumExpansionSignal(position = {}, vixChangePct = null) {
  const signal = position?.close_winner_signal || {};
  const originalPremiumUsd = firstFinite(
    signal?.max_profit_usd,
    position?.premium_collected_usd
  );
  const currentPnlUsd = firstFinite(signal?.current_pnl_usd);
  const dte = firstFinite(signal?.dte, position?.dte);
  const touch = toFractionPercent(
    signal?.touch_probability ??
      position?.touch_probability ??
      position?.touch
  );
  const shortDelta = Math.abs(
    firstFinite(
      signal?.short_delta_abs,
      position?.short_strike_abs_delta_max,
      position?.short_delta,
      position?.delta_ratio
    ) || 0
  );
  const vixPct = firstFinite(vixChangePct);
  const currentPremiumUsd =
    Number.isFinite(originalPremiumUsd) && Number.isFinite(currentPnlUsd)
      ? Math.max(0, originalPremiumUsd - currentPnlUsd)
      : null;
  const expansion =
    Number.isFinite(originalPremiumUsd) &&
    originalPremiumUsd > 0 &&
    Number.isFinite(currentPremiumUsd)
      ? (currentPremiumUsd - originalPremiumUsd) / originalPremiumUsd
      : null;
  const expansionTrigger =
    Number.isFinite(expansion) && expansion >= PREMIUM_EXPANSION_ALERT_THRESHOLD;
  const vixGate =
    Number.isFinite(vixPct) && Math.abs(vixPct) <= PREMIUM_EXPANSION_VIX_MAX_PCT;
  const dteGate = Number.isFinite(dte) && dte > PREMIUM_EXPANSION_MIN_DTE - 1;
  const proximityGate =
    (Number.isFinite(touch) && touch >= PREMIUM_EXPANSION_TOUCH_MIN) ||
    (Number.isFinite(shortDelta) && shortDelta >= PREMIUM_EXPANSION_SHORT_DELTA_MIN);
  const shortPremiumGate = isShortPremiumStructure(position);
  const triggered =
    shortPremiumGate &&
    expansionTrigger &&
    vixGate &&
    dteGate &&
    proximityGate;
  const message = triggered
    ? `Premium expansion risk: ${fmtPercentMaybe(expansion, { digits: 1, fraction: true })} vs credit while VIX is ${fmtSignedNumber(vixPct, 1)}%.`
    : "";
  return {
    triggered,
    position_key: String(signal?.position_key || position?.position_id || "").trim(),
    original_premium_usd: Number.isFinite(originalPremiumUsd)
      ? Number(originalPremiumUsd.toFixed(2))
      : null,
    current_premium_usd: Number.isFinite(currentPremiumUsd)
      ? Number(currentPremiumUsd.toFixed(2))
      : null,
    premium_expansion_pct: Number.isFinite(expansion)
      ? Number((expansion * 100).toFixed(2))
      : null,
    premium_expansion_ratio: Number.isFinite(expansion)
      ? Number(expansion.toFixed(6))
      : null,
    vix_change_1d_pct: Number.isFinite(vixPct) ? Number(vixPct.toFixed(2)) : null,
    dte: Number.isFinite(dte) ? Number(dte.toFixed(0)) : null,
    touch_probability: Number.isFinite(touch) ? Number(touch.toFixed(4)) : null,
    short_delta_abs: Number.isFinite(shortDelta) ? Number(shortDelta.toFixed(4)) : null,
    threshold_pct: Number((PREMIUM_EXPANSION_ALERT_THRESHOLD * 100).toFixed(1)),
    vix_max_pct: Number(PREMIUM_EXPANSION_VIX_MAX_PCT.toFixed(1)),
    requires: {
      short_premium: shortPremiumGate,
      expansion: expansionTrigger,
      vix_filter: vixGate,
      dte: dteGate,
      proximity: proximityGate,
    },
    message,
    recommended_next_step:
      "Review tested side and reduce/roll risk if premium expansion persists.",
  };
}

function ensurePremiumExpansionQueueItem(report, symbol, position, expansionSignal) {
  if (!report?.portfolio || !expansionSignal?.triggered) return;
  const positionKey = premiumExpansionPositionKey(symbol, position);
  const triggerText =
    expansionSignal.message ||
    "Premium expansion risk detected.";
  const nextStep = expansionSignal.recommended_next_step || "Review position risk.";
  const actionRow = {
    severity_tier: "HIGH",
    category: "Risk",
    time_sensitivity: "TODAY",
    rule_id: "R_PREMIUM_EXPANSION_PREPARE",
    rule_trigger: triggerText,
    recommended_next_step: nextStep,
    symbol,
    position_id: positionKey,
  };
  report.portfolio.priority_queue = report.portfolio.priority_queue || {
    act_now: [],
    prepare: [],
    maintain: [],
  };
  report.portfolio.priority_queue.prepare = Array.isArray(report.portfolio.priority_queue.prepare)
    ? report.portfolio.priority_queue.prepare
    : [];
  const exists = report.portfolio.priority_queue.prepare.some(
    (row) =>
      String(row?.rule_id || "") === "R_PREMIUM_EXPANSION_PREPARE" &&
      String(row?.symbol || "").toUpperCase() === String(symbol).toUpperCase() &&
      String(row?.position_id || "") === positionKey
  );
  if (!exists) {
    report.portfolio.priority_queue.prepare.push(actionRow);
  }
}

function applyPremiumExpansionAlerts(report = {}) {
  const tickers = Array.isArray(report?.tickers) ? report.tickers : [];
  const vixChangePct = firstFinite(
    extractVixDailyChangePctFromReport(report),
    extractVixDailyChangePctFromQuoteStream()
  );
  const triggeredRows = [];
  for (const ticker of tickers) {
    const symbol = String(ticker?.symbol || "").toUpperCase();
    if (!symbol) continue;
    const positions = Array.isArray(ticker?.positions) ? ticker.positions : [];
    let tickerTriggered = false;
    for (const position of positions) {
      const expansionSignal = buildPremiumExpansionSignal(position, vixChangePct);
      position.premium_expansion_alert = expansionSignal;
      if (!expansionSignal.triggered) continue;
      tickerTriggered = true;
      triggeredRows.push({
        symbol,
        positionKey: premiumExpansionPositionKey(symbol, position),
        position,
        signal: expansionSignal,
      });
      const itemExists = Array.isArray(position?.items)
        && position.items.some((item) => String(item?.rule_id || "") === "R_PREMIUM_EXPANSION_PREPARE");
      if (!itemExists) {
        const item = {
          group: "RISK",
          tier: "PREPARE",
          severity_tier: "HIGH",
          category: "Risk",
          time_sensitivity: "TODAY",
          ui_lane: "PREPARE",
          proximity_score: Number.isFinite(expansionSignal?.premium_expansion_ratio)
            ? Math.max(0, Math.min(1, expansionSignal.premium_expansion_ratio / 0.3))
            : 0.6,
          risk_estimate: 0.7,
          impact_score: 0.6,
          rule_id: "R_PREMIUM_EXPANSION_PREPARE",
          message: expansionSignal.message,
          actions: ["review_premium_expansion"],
          symbol,
          position_id: premiumExpansionPositionKey(symbol, position),
          expiry: inferPositionExpiryKey(position),
          strategy: String(position?.strategy || position?.structure || "").toLowerCase() || null,
          blocks_portfolio_green: false,
          default_visibility: "shown",
          cooldown_minutes: 1440,
        };
        if (Array.isArray(position.items)) position.items.push(item);
        else position.items = [item];
      }
      ensurePremiumExpansionQueueItem(report, symbol, position, expansionSignal);
    }
    if (tickerTriggered && String(ticker?.status || "").toUpperCase() === "GREEN") {
      ticker.status = "YELLOW";
    }
  }
  report.portfolio = report.portfolio || {};
  report.portfolio.metrics = report.portfolio.metrics || {};
  report.portfolio.metrics.premium_expansion = {
    triggered_count: triggeredRows.length,
    threshold_pct: Number((PREMIUM_EXPANSION_ALERT_THRESHOLD * 100).toFixed(1)),
    vix_filter_max_pct: Number(PREMIUM_EXPANSION_VIX_MAX_PCT.toFixed(1)),
    vix_change_1d_pct: Number.isFinite(vixChangePct) ? Number(vixChangePct.toFixed(2)) : null,
  };
  return triggeredRows;
}

function collectPremiumExpansionSignals(report) {
  const tickers = Array.isArray(report?.tickers) ? report.tickers : [];
  const rows = [];
  for (const ticker of tickers) {
    const symbol = String(ticker?.symbol || "").toUpperCase();
    if (!symbol) continue;
    const positions = Array.isArray(ticker?.positions) ? ticker.positions : [];
    for (const position of positions) {
      const signal = position?.premium_expansion_alert;
      if (!signal || !signal.triggered) continue;
      rows.push({
        symbol,
        positionKey: premiumExpansionPositionKey(symbol, position),
        position,
        signal,
      });
    }
  }
  return rows;
}

function buildPremiumExpansionEmailModel(row) {
  const signal = row?.signal || {};
  const position = row?.position || {};
  const symbol = String(row?.symbol || "").toUpperCase();
  const strategyLabel = deriveStrategyLabel(position);
  const expansionPct = firstFinite(signal?.premium_expansion_pct);
  const dte = firstFinite(signal?.dte, position?.dte);
  const touch = toFractionPercent(signal?.touch_probability ?? position?.touch_probability);
  const shortDelta = firstFinite(signal?.short_delta_abs, position?.short_strike_abs_delta_max);
  const vixPct = firstFinite(signal?.vix_change_1d_pct);
  const originalPremiumUsd = firstFinite(signal?.original_premium_usd);
  const currentPremiumUsd = firstFinite(signal?.current_premium_usd);
  return {
    symbol,
    subject: `[RISK ALERT] ${symbol} premium expansion ${Number.isFinite(expansionPct) ? `${expansionPct.toFixed(1)}%` : ""}`,
    generatedAt: new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour12: true }),
    strategyLabel,
    dte: Number.isFinite(dte) ? String(Math.round(dte)) : "N/A",
    expansion: Number.isFinite(expansionPct) ? `${expansionPct.toFixed(1)}%` : "N/A",
    originalPremium: fmtCurrency(originalPremiumUsd),
    currentPremium: fmtCurrency(currentPremiumUsd),
    vixMove: Number.isFinite(vixPct) ? fmtSignedNumber(vixPct, 1) + "%" : "N/A",
    shortDelta: Number.isFinite(shortDelta) ? shortDelta.toFixed(2) : "N/A",
    touch: fmtPercentMaybe(touch, { digits: 1, fraction: true }),
    nextStep:
      signal?.recommended_next_step ||
      "Review tested side and reduce/roll risk if premium expansion persists.",
  };
}

function buildPremiumExpansionEmailText(model) {
  return [
    `${model.symbol} premium expansion risk triggered.`,
    "",
    `Time: ${model.generatedAt} ET`,
    `Strategy: ${model.strategyLabel}`,
    `DTE: ${model.dte}`,
    "",
    `Premium expansion: ${model.expansion}`,
    `Original premium: ${model.originalPremium}`,
    `Current premium: ${model.currentPremium}`,
    `VIX 1D move: ${model.vixMove}`,
    `Short delta: ${model.shortDelta}`,
    `Touch: ${model.touch}`,
    "",
    `Next step: ${model.nextStep}`,
    "",
    "This alert is informational and generated by Options Portfolio Monitor.",
  ].join("\n");
}

function buildPremiumExpansionEmailHtml(model) {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0b1723;font-family:Inter,Segoe UI,Arial,sans-serif;color:#e6eef6;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b1723;padding:24px;">
      <tr>
        <td align="center">
          <table role="presentation" width="680" cellspacing="0" cellpadding="0" style="max-width:680px;background:#111c2b;border:1px solid #244158;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:18px 22px;border-bottom:1px solid #244158;">
                <div style="font-size:12px;color:#9db0c4;letter-spacing:.3px;">OPTIONS PORTFOLIO MONITOR</div>
                <div style="margin-top:6px;font-size:22px;font-weight:700;color:#ffffff;">
                  ${escapeHtml(model.symbol)} premium expansion risk
                  <span style="display:inline-block;padding:4px 10px;border-radius:999px;background:#2b2518;color:#f3dc9f;border:1px solid #9b7a2f;font-size:13px;vertical-align:middle;">
                    PREPARE
                  </span>
                </div>
                <div style="margin-top:8px;font-size:13px;color:#9db0c4;">${escapeHtml(model.generatedAt)} ET</div>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 22px;display:grid;gap:8px;">
                <div style="font-size:17px;font-weight:700;color:#e6eef6;">${escapeHtml(model.symbol)}</div>
                <div style="font-size:14px;color:#b7c7d8;">${escapeHtml(model.strategyLabel)} · ${escapeHtml(model.dte)} DTE</div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #244158;border-radius:10px;">
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Premium expansion</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.expansion)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">VIX 1D move</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.vixMove)}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Original premium</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.originalPremium)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Current premium</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.currentPremium)}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Short delta</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.shortDelta)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Touch</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.touch)}</td></tr>
                </table>
                <div style="padding:12px;border:1px solid #244158;background:#122134;border-radius:10px;">
                  <div style="font-size:13px;color:#9db0c4;font-weight:700;">Suggested Next Step</div>
                  <div style="margin-top:6px;font-size:15px;color:#e6eef6;">${escapeHtml(model.nextStep)}</div>
                </div>
              </td>
            </tr>
            <tr><td style="padding:14px 22px;border-top:1px solid #244158;font-size:12px;color:#8fa3b8;">This is an automated informational alert from Options Portfolio Monitor.</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

async function maybeSendPremiumExpansionRiskEmails(previousReport, currentReport, trigger = "unknown") {
  if (isIdleModeActive()) return;
  const settings = resolveSmtpSettings();
  smtpStatusState.last_checked_at = new Date().toISOString();
  if (!settings.configured) return;
  const prevRows = collectPremiumExpansionSignals(previousReport);
  const nextRows = collectPremiumExpansionSignals(currentReport);
  if (!nextRows.length) return;
  const prevByKey = new Map(prevRows.map((row) => [row.positionKey, row]));
  const nowMs = Date.now();

  for (const row of nextRows) {
    const structure = String(row?.position?.structure || row?.position?.strategy || "").toLowerCase();
    const hasUnifiedStrangleSignal =
      structure === "short_strangle" &&
      row?.position?.strangle_adjustment &&
      typeof row.position.strangle_adjustment === "object";
    if (hasUnifiedStrangleSignal) continue;
    const prev = prevByKey.get(row.positionKey);
    const crossed = !prev;
    if (!crossed) continue;
    const sentState = premiumExpansionAlertState.sentByPosition.get(row.positionKey) || null;
    if (sentState && nowMs - sentState.sentAtMs < PREMIUM_EXPANSION_ALERT_COOLDOWN_MS) continue;
    const model = buildPremiumExpansionEmailModel(row);
    try {
      await sendSmtpEmail({
        host: settings.host,
        port: settings.port,
        username: settings.username,
        password: settings.password,
        from: settings.from,
        to: settings.to,
        subject: model.subject,
        text: buildPremiumExpansionEmailText(model),
        html: buildPremiumExpansionEmailHtml(model),
        logger: console,
      });
      premiumExpansionAlertState.sentByPosition.set(row.positionKey, {
        sentAtMs: nowMs,
      });
      smtpStatusState.last_ok = true;
      smtpStatusState.last_error = "";
      smtpStatusState.last_test_at = new Date().toISOString();
      smtpStatusState.last_source = "auto";
      console.log(`[alerts] Premium expansion email sent (${trigger}) key=${row.positionKey}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      smtpStatusState.last_error = message;
      smtpStatusState.last_source = "auto";
      console.error(`[alerts] Premium expansion email failed (${trigger}) key=${row.positionKey}: ${message}`);
    }
  }
}

const STRANGLE_ADJUSTMENT_STATE_RANK = {
  NO_DATA_AVAILABLE: 0,
  GREEN_ON_PLAN: 0,
  AMBER_MONITOR: 1,
  RED_ADJUST: 2,
};

function strangleStateRank(value) {
  return STRANGLE_ADJUSTMENT_STATE_RANK[String(value || "GREEN_ON_PLAN").toUpperCase()] || 0;
}

function clampScore(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

function strangleShortReasonFromDriver(driver, side = "") {
  const s = String(side || "").toLowerCase();
  if (driver === "profit_capture") return "Take profit";
  if (driver === "break_even") return "Near break-even";
  if (driver === "premium") return "Premium expanding";
  if (driver === "gamma") return "Gamma pressure";
  if (driver === "proximity") return s === "put" ? "Put side tightening" : "Call side tightening";
  if (driver === "symmetry") return s === "put" ? "Put side tightening" : "Call side tightening";
  if (driver === "touch") return "Touch pressure";
  if (driver === "earnings") return "Earnings risk";
  return "Monitor";
}

function strangleRecoveryLine(driver = "") {
  if (driver === "premium") return "Green again when premium expansion drops below 12% or structure is rolled wider.";
  if (driver === "proximity") return "Green again when tighter short-side distance is above 8% and break-even distance is above 5%.";
  if (driver === "break_even") return "Green again when break-even distance improves above 5%.";
  if (driver === "symmetry") return "Green again when side balance improves and symmetry returns above 0.65.";
  if (driver === "gamma") return "Green again after roll/size reduction reduces gamma pressure.";
  if (driver === "profit_capture") return "Green again after closing the winner or after leaving the profit-capture zone.";
  if (driver === "earnings") return "Green again after earnings passes or when the position is intentionally managed through event risk.";
  return "Green again when distance, premium expansion, and touch return within plan.";
}

function buildUnifiedStrangleInputs(group) {
  const rows = Array.isArray(group?.rows) ? group.rows : [];
  const symbol = String(group?.symbol || "").toUpperCase();
  const expiryKey = String(group?.expiryKey || "UNKNOWN");
  const shortPutRows = rows.filter(
    (row) =>
      String(row?.quantity_direction || "").toUpperCase() === "SHORT" &&
      String(row?.option_type || parseOptionTypeFromSymbol(row?.contract_symbol || row?.symbol || "") || "").toUpperCase() === "PUT"
  );
  const shortCallRows = rows.filter(
    (row) =>
      String(row?.quantity_direction || "").toUpperCase() === "SHORT" &&
      String(row?.option_type || parseOptionTypeFromSymbol(row?.contract_symbol || row?.symbol || "") || "").toUpperCase() === "CALL"
  );
  const hasLongOption = rows.some((row) => {
    const direction = String(row?.quantity_direction || "").toUpperCase();
    const optionType = String(row?.option_type || parseOptionTypeFromSymbol(row?.contract_symbol || row?.symbol || "") || "").toUpperCase();
    return direction === "LONG" && (optionType === "PUT" || optionType === "CALL");
  });
  if (hasLongOption || !shortPutRows.length || !shortCallRows.length) return null;

  const shortPutStrike = Math.max(
    ...shortPutRows
      .map((row) => firstFinite(row?.strike, row?.strike_price, row?.["strike-price"]))
      .filter((v) => Number.isFinite(v))
  );
  const shortCallStrike = Math.min(
    ...shortCallRows
      .map((row) => firstFinite(row?.strike, row?.strike_price, row?.["strike-price"]))
      .filter((v) => Number.isFinite(v))
  );
  if (!Number.isFinite(shortPutStrike) || !Number.isFinite(shortCallStrike)) return null;

  const putContracts = shortPutRows.reduce((sum, row) => sum + Math.max(0, Math.abs(firstFinite(row?.quantity) || 0)), 0);
  const callContracts = shortCallRows.reduce((sum, row) => sum + Math.max(0, Math.abs(firstFinite(row?.quantity) || 0)), 0);
  const contracts = Math.max(1, putContracts, callContracts);

  const originalPremiumCollectedTotal = rows.reduce((sum, row) => {
    const avg = firstFinite(row?.average_open_price);
    const qty = Math.max(0, Math.abs(firstFinite(row?.quantity) || 0));
    const mult = Math.max(1, firstFinite(row?.multiplier, 100) || 100);
    const direction = String(row?.quantity_direction || "").toUpperCase();
    if (!Number.isFinite(avg) || qty <= 0) return sum;
    if (direction === "SHORT") return sum + avg * qty * mult;
    if (direction === "LONG") return sum - avg * qty * mult;
    return sum;
  }, 0);

  const currentPremiumToCloseTotal = rows.reduce((sum, row) => {
    const mark = firstFinite(row?.mark_price, row?.close_price, row?.close);
    const qty = Math.max(0, Math.abs(firstFinite(row?.quantity) || 0));
    const mult = Math.max(1, firstFinite(row?.multiplier, 100) || 100);
    const direction = String(row?.quantity_direction || "").toUpperCase();
    if (!Number.isFinite(mark) || qty <= 0) return sum;
    if (direction === "SHORT") return sum + mark * qty * mult;
    if (direction === "LONG") return sum - mark * qty * mult;
    return sum;
  }, 0);

  const underlyingPrice = firstFinite(...rows.map((row) => row?.live_underlying_price));
  const dte = firstFinite(...rows.map((row) => row?.dte));
  const touchProbability = toFractionPercent(firstFinite(...rows.map((row) => row?.touch_probability)));
  const shortDeltaAbs = Math.abs(firstFinite(...rows.map((row) => row?.short_strike_abs_delta_max)) || 0);
  const positionDelta = rows.reduce((sum, row) => sum + (firstFinite(row?.delta_exposure, row?.delta) || 0), 0);
  const positionGamma = rows.reduce((sum, row) => sum + (firstFinite(row?.gamma_exposure, row?.gamma) || 0), 0);
  const thetaPerDay = rows.reduce((sum, row) => sum + (firstFinite(row?.theta_exposure, row?.theta, row?.theta_per_day) || 0), 0);
  const expectedMovePct = toFractionPercent(firstFinite(...rows.map((row) => row?.expected_move_pct)));
  const earningsInDays = firstFinite(...rows.map((row) => row?.days_to_earnings));
  const earningsIntentional = rows.some((row) => Boolean(row?.is_earnings_intentional));
  const closeWinnerSignal = rows.find((row) => row?.close_winner_signal)?.close_winner_signal || null;
  const profitPctOfMax = toFractionPercent(firstFinite(
    closeWinnerSignal?.profit_pct,
    ...rows.map((row) => row?.profit_pct_of_max_profit)
  ));
  const greeksSources = rows
    .map((row) => String(row?.greeks_source || "").trim().toLowerCase())
    .filter(Boolean);
  const allCoreGreekMetricsZero = [
    shortDeltaAbs,
    positionDelta,
    positionGamma,
    thetaPerDay,
    touchProbability,
  ].every((value) => !Number.isFinite(value) || Math.abs(value) <= 0.0001);
  const noDataAvailable = Boolean(allCoreGreekMetricsZero);

  const creditPerShare =
    Number.isFinite(originalPremiumCollectedTotal) && originalPremiumCollectedTotal > 0
      ? originalPremiumCollectedTotal / Math.max(1, contracts * 100)
      : null;
  const breakEvenLower =
    Number.isFinite(creditPerShare) && Number.isFinite(shortPutStrike)
      ? shortPutStrike - creditPerShare
      : null;
  const breakEvenUpper =
    Number.isFinite(creditPerShare) && Number.isFinite(shortCallStrike)
      ? shortCallStrike + creditPerShare
      : null;

  return {
    key: `${symbol}|${expiryKey}|short_strangle`,
    symbol,
    expiryKey,
    rows,
    contracts,
    underlyingPrice,
    shortPutStrike,
    shortCallStrike,
    breakEvenLower,
    breakEvenUpper,
    dte,
    originalPremiumCollectedTotal: Number.isFinite(originalPremiumCollectedTotal)
      ? originalPremiumCollectedTotal
      : null,
    currentPremiumToCloseTotal: Number.isFinite(currentPremiumToCloseTotal)
      ? currentPremiumToCloseTotal
      : null,
    positionDelta,
    positionGamma,
    thetaPerDay,
    touchProbability,
    expectedMovePct,
    profitPctOfMax,
    earningsInDays,
    earningsIntentional,
    shortDeltaAbs,
    noDataAvailable,
    greeksSources,
  };
}

function computeUnifiedStrangleAdjustment(input, vixChangeTodayPct = null) {
  if (input?.noDataAvailable) {
    return {
      raw_state: "NO_DATA_AVAILABLE",
      score: null,
      hard_red: false,
      hard_triggers: {},
      reason_short: "No data available",
      why_lines: ["Required greeks/risk stats are unavailable for this position right now."],
      recovery_line: "State will return to normal automatically once live greeks and risk metrics are available.",
      next_action: "No action. Refresh after data feed recovers.",
      metrics: {
        no_data_available: true,
      },
    };
  }
  const u = firstFinite(input?.underlyingPrice);
  const putK = firstFinite(input?.shortPutStrike);
  const callK = firstFinite(input?.shortCallStrike);
  const dte = firstFinite(input?.dte);
  const touch = toFractionPercent(firstFinite(input?.touchProbability));
  const expectedMovePct = toFractionPercent(firstFinite(input?.expectedMovePct));
  const vixChange = toFractionPercent(firstFinite(vixChangeTodayPct));
  const originalPremium = firstFinite(input?.originalPremiumCollectedTotal);
  const currentPremium = firstFinite(input?.currentPremiumToCloseTotal);
  const profitPct = toFractionPercent(firstFinite(input?.profitPctOfMax));
  const shortDeltaAbs = Math.abs(firstFinite(input?.shortDeltaAbs) || 0);
  const gammaPressure =
    Number.isFinite(input?.positionGamma) && Number.isFinite(dte)
      ? Math.abs(input.positionGamma) / Math.max(dte, 1)
      : null;

  const putDistancePct =
    Number.isFinite(u) && u > 0 && Number.isFinite(putK)
      ? (u - putK) / u
      : null;
  const callDistancePct =
    Number.isFinite(u) && u > 0 && Number.isFinite(callK)
      ? (callK - u) / u
      : null;
  const minShortDistancePct =
    Number.isFinite(putDistancePct) && Number.isFinite(callDistancePct)
      ? Math.min(putDistancePct, callDistancePct)
      : null;

  const beLower = firstFinite(input?.breakEvenLower);
  const beUpper = firstFinite(input?.breakEvenUpper);
  const distanceToLowerBE =
    Number.isFinite(u) && u > 0 && Number.isFinite(beLower)
      ? (u - beLower) / u
      : null;
  const distanceToUpperBE =
    Number.isFinite(u) && u > 0 && Number.isFinite(beUpper)
      ? (beUpper - u) / u
      : null;
  const minBEDistancePct =
    Number.isFinite(distanceToLowerBE) && Number.isFinite(distanceToUpperBE)
      ? Math.min(distanceToLowerBE, distanceToUpperBE)
      : null;

  const putCoverage =
    Number.isFinite(putDistancePct) && Number.isFinite(expectedMovePct) && expectedMovePct > 0
      ? putDistancePct / expectedMovePct
      : null;
  const callCoverage =
    Number.isFinite(callDistancePct) && Number.isFinite(expectedMovePct) && expectedMovePct > 0
      ? callDistancePct / expectedMovePct
      : null;
  const symmetrySourceA = Number.isFinite(putCoverage) ? putCoverage : putDistancePct;
  const symmetrySourceB = Number.isFinite(callCoverage) ? callCoverage : callDistancePct;
  let symmetryRatio = null;
  if (Number.isFinite(symmetrySourceA) && Number.isFinite(symmetrySourceB)) {
    const absA = Math.abs(symmetrySourceA);
    const absB = Math.abs(symmetrySourceB);
    const mx = Math.max(absA, absB);
    const mn = Math.min(absA, absB);
    if (mx > 0) symmetryRatio = mn / mx;
  }

  const premiumExpansionPct =
    Number.isFinite(originalPremium) &&
    originalPremium > 0 &&
    Number.isFinite(currentPremium)
      ? (currentPremium - originalPremium) / originalPremium
      : null;

  let premiumScore = 0;
  if (!(Number.isFinite(vixChange) && vixChange > 0.10)) {
    if (Number.isFinite(premiumExpansionPct) && premiumExpansionPct >= 0.25) premiumScore = 80;
    else if (Number.isFinite(premiumExpansionPct) && premiumExpansionPct >= 0.18) premiumScore = 50;
    else if (Number.isFinite(premiumExpansionPct) && premiumExpansionPct >= 0.10) premiumScore = 20;
  }

  let proximityScore = 0;
  if (Number.isFinite(minShortDistancePct)) {
    if (minShortDistancePct <= 0.03) proximityScore = 95;
    else if (minShortDistancePct <= 0.05) proximityScore = 70;
    else if (minShortDistancePct <= 0.07) proximityScore = 45;
    else if (minShortDistancePct <= 0.10) proximityScore = 20;
  }

  let breakEvenScore = 0;
  if (Number.isFinite(minBEDistancePct)) {
    if (minBEDistancePct <= 0.03) breakEvenScore = 100;
    else if (minBEDistancePct <= 0.05) breakEvenScore = 65;
    else if (minBEDistancePct <= 0.07) breakEvenScore = 30;
  }

  let symmetryScore = 0;
  if (Number.isFinite(symmetryRatio)) {
    if (symmetryRatio < 0.45) symmetryScore = 60;
    else if (symmetryRatio < 0.60) symmetryScore = 35;
    else if (symmetryRatio < 0.75) symmetryScore = 15;
  }

  let gammaScore = 0;
  if (Number.isFinite(dte)) {
    if (dte <= 7) gammaScore = 90;
    else if (dte <= 14) gammaScore = 60;
    else if (dte <= 21) gammaScore = 30;
    else if (dte <= 35) gammaScore = 10;
  }

  let touchScore = 0;
  if (Number.isFinite(touch)) {
    if (touch >= 0.55) touchScore = 85;
    else if (touch >= 0.45) touchScore = 60;
    else if (touch >= 0.35) touchScore = 30;
  }

  let adjustmentScore = clampScore(
    (0.28 * proximityScore)
    + (0.22 * breakEvenScore)
    + (0.18 * premiumScore)
    + (0.15 * gammaScore)
    + (0.10 * touchScore)
    + (0.07 * symmetryScore)
  );

  let rawState = adjustmentScore >= 65
    ? "RED_ADJUST"
    : adjustmentScore >= 35
      ? "AMBER_MONITOR"
      : "GREEN_ON_PLAN";

  const hardTriggers = {
    min_be_2pct: Number.isFinite(minBEDistancePct) && minBEDistancePct <= 0.02,
    dte5_touch45: Number.isFinite(dte) && Number.isFinite(touch) && dte <= 5 && touch >= 0.45,
    premium25_vix10: Number.isFinite(premiumExpansionPct) && premiumExpansionPct >= 0.25 && Number.isFinite(vixChange) && Math.abs(vixChange) <= 0.10,
    skew_near_be: Number.isFinite(symmetryRatio) && symmetryRatio < 0.45 && Number.isFinite(minBEDistancePct) && minBEDistancePct <= 0.05,
    gamma_critical: Number.isFinite(gammaPressure) && gammaPressure >= 0.25,
    strike_tested: Number.isFinite(minShortDistancePct) && minShortDistancePct <= 0,
    earnings_3d: Number.isFinite(input?.earningsInDays) && input.earningsInDays <= 3 && !input?.earningsIntentional,
    combo_pressure:
      Number.isFinite(dte) &&
      dte <= 14 &&
      Number.isFinite(premiumExpansionPct) &&
      premiumExpansionPct >= 0.18 &&
      Number.isFinite(symmetryRatio) &&
      symmetryRatio < 0.60 &&
      Number.isFinite(touch) &&
      touch >= 0.40,
  };
  const hardRed = Object.values(hardTriggers).some(Boolean);
  if (hardRed) rawState = "RED_ADJUST";

  let profitCaptureReady = false;
  if (Number.isFinite(profitPct) && Number.isFinite(dte) && Number.isFinite(input?.thetaPerDay) && Number.isFinite(originalPremium) && originalPremium > 0) {
    const thetaAsPctCredit = Math.abs(input.thetaPerDay) / originalPremium;
    profitCaptureReady = profitPct >= 0.50 && dte > 14 && thetaAsPctCredit < 0.02;
  }
  if (profitCaptureReady && rawState === "GREEN_ON_PLAN") rawState = "AMBER_MONITOR";

  const testedSide =
    Number.isFinite(callDistancePct) && Number.isFinite(putDistancePct)
      ? callDistancePct <= putDistancePct ? "call" : "put"
      : "call";

  let dominantDriver = "proximity";
  const scoredDrivers = [
    { key: "premium", score: premiumScore },
    { key: "proximity", score: proximityScore },
    { key: "break_even", score: breakEvenScore },
    { key: "gamma", score: gammaScore },
    { key: "touch", score: touchScore },
    { key: "symmetry", score: symmetryScore },
  ].sort((a, b) => b.score - a.score);
  if (hardTriggers.earnings_3d) dominantDriver = "earnings";
  else if (profitCaptureReady && rawState !== "RED_ADJUST") dominantDriver = "profit_capture";
  else dominantDriver = scoredDrivers[0]?.key || "proximity";

  const reasonShort = strangleShortReasonFromDriver(dominantDriver, testedSide);
  const whyLines = [];
  if (Number.isFinite(premiumExpansionPct) && Number.isFinite(vixChange)) {
    whyLines.push(
      `Premium expanded ${fmtPercentMaybe(premiumExpansionPct, { digits: 1, fraction: true })} while VIX moved ${fmtSignedNumber(vixChange * 100, 1)}%.`
    );
  }
  if (Number.isFinite(minShortDistancePct) && Number.isFinite(minBEDistancePct)) {
    const sideLabel = testedSide === "put" ? "Put" : "Call";
    whyLines.push(
      `${sideLabel} side distance ${fmtPercentMaybe(minShortDistancePct, { digits: 1, fraction: true })}; break-even distance ${fmtPercentMaybe(minBEDistancePct, { digits: 1, fraction: true })}.`
    );
  }
  if (profitCaptureReady) {
    whyLines.push("Profit capture opportunity detected (>=50% captured with low remaining carry).");
  }

  return {
    raw_state: rawState,
    score: Number(adjustmentScore.toFixed(1)),
    hard_red: hardRed,
    hard_triggers: hardTriggers,
    reason_short: reasonShort,
    why_lines: whyLines.slice(0, 2),
    recovery_line: strangleRecoveryLine(dominantDriver),
    next_action:
      dominantDriver === "profit_capture"
        ? "Close winner early to lock gains."
        : dominantDriver === "gamma" || hardRed
          ? "Roll or reduce size to lower near-term gamma and directional risk."
          : dominantDriver === "premium"
            ? "Review tested side and roll/trim if premium expansion persists."
            : "Roll tested side to restore room and symmetry.",
    metrics: {
      premium_expansion_pct: Number.isFinite(premiumExpansionPct) ? Number((premiumExpansionPct * 100).toFixed(2)) : null,
      min_short_distance_pct: Number.isFinite(minShortDistancePct) ? Number((minShortDistancePct * 100).toFixed(2)) : null,
      min_break_even_distance_pct: Number.isFinite(minBEDistancePct) ? Number((minBEDistancePct * 100).toFixed(2)) : null,
      symmetry_ratio: Number.isFinite(symmetryRatio) ? Number(symmetryRatio.toFixed(3)) : null,
      gamma_pressure: Number.isFinite(gammaPressure) ? Number(gammaPressure.toFixed(4)) : null,
      touch_probability: Number.isFinite(touch) ? Number(touch.toFixed(4)) : null,
      dte: Number.isFinite(dte) ? Number(dte.toFixed(0)) : null,
      vix_change_1d_pct: Number.isFinite(vixChange) ? Number((vixChange * 100).toFixed(2)) : null,
      profit_pct_of_max: Number.isFinite(profitPct) ? Number((profitPct * 100).toFixed(2)) : null,
      tested_side: testedSide,
      subscores: {
        premium: premiumScore,
        proximity: proximityScore,
        break_even: breakEvenScore,
        gamma: gammaScore,
        touch: touchScore,
        symmetry: symmetryScore,
      },
    },
  };
}

function applyStrangleAdjustmentHysteresis(positionKey, signal) {
  if (String(signal?.raw_state || "").toUpperCase() === "NO_DATA_AVAILABLE") {
    strangleAdjustmentMemoryState.byKey.set(positionKey, {
      state: "NO_DATA_AVAILABLE",
      pending_up_state: null,
      pending_up_count: 0,
      pending_down_state: null,
      pending_down_count: 0,
      green_recovery_count: 0,
      last_score: 0,
    });
    return {
      ...signal,
      state: "NO_DATA_AVAILABLE",
    };
  }
  const prev = strangleAdjustmentMemoryState.byKey.get(positionKey) || {
    state: "GREEN_ON_PLAN",
    pending_up_state: null,
    pending_up_count: 0,
    pending_down_state: null,
    pending_down_count: 0,
    green_recovery_count: 0,
    last_score: 0,
  };
  const prevState = String(prev.state || "GREEN_ON_PLAN").toUpperCase();
  const rawState = String(signal?.raw_state || "GREEN_ON_PLAN").toUpperCase();
  const prevRank = strangleStateRank(prevState);
  const rawRank = strangleStateRank(rawState);
  const score = Number(signal?.score || 0);
  const minShort = toFractionPercent(signal?.metrics?.min_short_distance_pct);
  const premiumExpansion = toFractionPercent(signal?.metrics?.premium_expansion_pct);
  const touch = toFractionPercent(signal?.metrics?.touch_probability);

  let confirmedState = prevState;
  let pendingUpState = prev.pending_up_state || null;
  let pendingUpCount = prev.pending_up_count || 0;
  let pendingDownState = prev.pending_down_state || null;
  let pendingDownCount = prev.pending_down_count || 0;
  let greenRecoveryCount = prev.green_recovery_count || 0;

  if (rawRank > prevRank) {
    if (signal?.hard_red && rawState === "RED_ADJUST") {
      confirmedState = "RED_ADJUST";
      pendingUpState = null;
      pendingUpCount = 0;
    } else {
      if (pendingUpState === rawState) pendingUpCount += 1;
      else {
        pendingUpState = rawState;
        pendingUpCount = 1;
      }
      if (pendingUpCount >= 2) {
        confirmedState = rawState;
        pendingUpState = null;
        pendingUpCount = 0;
      }
    }
    pendingDownState = null;
    pendingDownCount = 0;
    greenRecoveryCount = 0;
  } else if (rawRank < prevRank) {
    const recoveryOk =
      rawState === "GREEN_ON_PLAN" &&
      score < 30 &&
      Number.isFinite(minShort) &&
      minShort > 0.08 &&
      Number.isFinite(premiumExpansion) &&
      premiumExpansion < 0.12 &&
      Number.isFinite(touch) &&
      touch < 0.35;
    if (rawState === "GREEN_ON_PLAN") {
      greenRecoveryCount = recoveryOk ? greenRecoveryCount + 1 : 0;
      if (greenRecoveryCount >= 2) {
        confirmedState = "GREEN_ON_PLAN";
        greenRecoveryCount = 0;
      }
    } else {
      if (pendingDownState === rawState) pendingDownCount += 1;
      else {
        pendingDownState = rawState;
        pendingDownCount = 1;
      }
      if (pendingDownCount >= 2) {
        confirmedState = rawState;
        pendingDownState = null;
        pendingDownCount = 0;
      }
    }
    pendingUpState = null;
    pendingUpCount = 0;
  } else {
    confirmedState = rawState;
    pendingUpState = null;
    pendingUpCount = 0;
    pendingDownState = null;
    pendingDownCount = 0;
    greenRecoveryCount = rawState === "GREEN_ON_PLAN" ? 0 : greenRecoveryCount;
  }

  strangleAdjustmentMemoryState.byKey.set(positionKey, {
    state: confirmedState,
    pending_up_state: pendingUpState,
    pending_up_count: pendingUpCount,
    pending_down_state: pendingDownState,
    pending_down_count: pendingDownCount,
    green_recovery_count: greenRecoveryCount,
    last_score: score,
  });
  return {
    ...signal,
    state: confirmedState,
  };
}

function applyUnifiedStrangleAdjustmentSignals(report = {}) {
  const tickers = Array.isArray(report?.tickers) ? report.tickers : [];
  const vixPctRaw = firstFinite(
    extractVixDailyChangePctFromReport(report),
    extractVixDailyChangePctFromQuoteStream()
  );
  const vixPct = Number.isFinite(vixPctRaw) ? vixPctRaw / 100 : null;
  const marketSessionOpen = report?.portfolio?.market_session?.is_open;
  const sessionStateRaw = String(
    report?.portfolio?.market_session?.current?.state ||
    report?.portfolio?.market_session?.current?.["state"] ||
    report?.portfolio?.market_session?.current?.data?.state ||
    report?.portfolio?.market_session?.current?.data?.["state"] ||
    ""
  ).toLowerCase();
  const marketClosed = marketSessionOpen === false || sessionStateRaw === "closed";
  const seenKeys = new Set();
  let triggeredCount = 0;
  let noDataCount = 0;
  for (const ticker of tickers) {
    const symbol = String(ticker?.symbol || "").toUpperCase();
    if (!symbol) continue;
    const positions = Array.isArray(ticker?.positions) ? ticker.positions : [];
    const byExpiry = new Map();
    for (const row of positions) {
      const expiryKey = inferPositionExpiryKey(row);
      if (!byExpiry.has(expiryKey)) byExpiry.set(expiryKey, []);
      byExpiry.get(expiryKey).push(row);
    }
    for (const [expiryKey, rows] of byExpiry.entries()) {
      const input = buildUnifiedStrangleInputs({ symbol, expiryKey, rows });
      if (!input) continue;
      const rawSignal = marketClosed
        ? {
            raw_state: "NO_DATA_AVAILABLE",
            score: null,
            hard_red: false,
            hard_triggers: {},
            reason_short: "No data available",
            why_lines: ["Market session closed. Live greeks and risk metrics resume when the market reopens."],
            recovery_line: "State will return automatically once market session is open and live data is flowing.",
            next_action: "No action. Review again during market hours.",
            metrics: {
              no_data_available: true,
              market_closed: true,
            },
          }
        : computeUnifiedStrangleAdjustment(input, vixPct);
      const positionKey = input.key;
      seenKeys.add(positionKey);
      const signal = applyStrangleAdjustmentHysteresis(positionKey, rawSignal);
      if (signal.state === "NO_DATA_AVAILABLE") noDataCount += 1;
      if (signal.state !== "GREEN_ON_PLAN" && signal.state !== "NO_DATA_AVAILABLE") triggeredCount += 1;
      for (const row of rows) {
        row.strangle_adjustment = {
          ...signal,
          position_key: positionKey,
          symbol,
          strategy: "short_strangle",
          dte: input.dte,
          premium_collected_total_usd: Number.isFinite(input.originalPremiumCollectedTotal)
            ? Number(input.originalPremiumCollectedTotal.toFixed(2))
            : null,
          current_premium_to_close_total_usd: Number.isFinite(input.currentPremiumToCloseTotal)
            ? Number(input.currentPremiumToCloseTotal.toFixed(2))
            : null,
        };
      }
      if (signal.state === "RED_ADJUST") ticker.status = "RED";
      else if (signal.state === "AMBER_MONITOR" && String(ticker?.status || "").toUpperCase() === "GREEN") ticker.status = "YELLOW";
    }
  }
  for (const key of [...strangleAdjustmentMemoryState.byKey.keys()]) {
    if (!seenKeys.has(key)) strangleAdjustmentMemoryState.byKey.delete(key);
  }
  report.portfolio = report.portfolio || {};
  report.portfolio.metrics = report.portfolio.metrics || {};
  report.portfolio.metrics.strangle_adjustment = {
    active_positions: triggeredCount,
    no_data_positions: noDataCount,
    hysteresis_cycles_up: 2,
    hysteresis_cycles_recover: 2,
  };
}

function collectUnifiedStrangleAdjustmentSignals(report = {}) {
  const tickers = Array.isArray(report?.tickers) ? report.tickers : [];
  const deduped = new Map();
  for (const ticker of tickers) {
    const symbol = String(ticker?.symbol || "").toUpperCase();
    const positions = Array.isArray(ticker?.positions) ? ticker.positions : [];
    for (const position of positions) {
      const signal = position?.strangle_adjustment;
      if (!signal || typeof signal !== "object") continue;
      const key = String(signal?.position_key || premiumExpansionPositionKey(symbol, position)).trim();
      if (!key) continue;
      const candidate = {
        symbol,
        positionKey: key,
        position,
        signal,
      };
      const prev = deduped.get(key);
      if (!prev || strangleStateRank(candidate.signal?.state) > strangleStateRank(prev.signal?.state)) {
        deduped.set(key, candidate);
      }
    }
  }
  return [...deduped.values()];
}

function buildUnifiedStrangleAdjustmentEmailModel(row) {
  const signal = row?.signal || {};
  const symbol = String(row?.symbol || "").toUpperCase();
  const state = String(signal?.state || "AMBER_MONITOR").toUpperCase();
  const fromState = String(row?.fromState || "GREEN_ON_PLAN").toUpperCase();
  const score = firstFinite(signal?.score);
  const metrics = signal?.metrics || {};
  const dte = firstFinite(signal?.dte, metrics?.dte, row?.position?.dte);
  const strategyLabel = deriveStrategyLabel(row?.position || {});
  const reasonShort = String(signal?.reason_short || "Risk condition updated").trim();
  return {
    symbol,
    subject: `[STRANGLE ${state === "RED_ADJUST" ? "ADJUST" : "MONITOR"}] ${symbol} ${fromState.replaceAll("_", " ")} → ${state.replaceAll("_", " ")}`,
    generatedAt: new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour12: true }),
    strategyLabel,
    fromState,
    state,
    score: Number.isFinite(score) ? Number(score.toFixed(1)) : null,
    dte: Number.isFinite(dte) ? String(Math.round(dte)) : "N/A",
    reasonShort,
    whyLines: Array.isArray(signal?.why_lines) ? signal.why_lines.slice(0, 2) : [],
    nextAction: String(signal?.next_action || "Review and manage risk.").trim(),
    recoveryLine: String(signal?.recovery_line || "Green again when distance and premium expansion recover.").trim(),
    premiumExpansion: Number.isFinite(metrics?.premium_expansion_pct) ? `${metrics.premium_expansion_pct.toFixed(1)}%` : "N/A",
    touch: Number.isFinite(metrics?.touch_probability) ? fmtPercentMaybe(metrics.touch_probability, { digits: 1, fraction: true }) : "N/A",
    minShortDistance: Number.isFinite(metrics?.min_short_distance_pct) ? `${metrics.min_short_distance_pct.toFixed(1)}%` : "N/A",
    minBreakEvenDistance: Number.isFinite(metrics?.min_break_even_distance_pct) ? `${metrics.min_break_even_distance_pct.toFixed(1)}%` : "N/A",
    symmetry: Number.isFinite(metrics?.symmetry_ratio) ? metrics.symmetry_ratio.toFixed(2) : "N/A",
    gammaPressure: Number.isFinite(metrics?.gamma_pressure) ? metrics.gamma_pressure.toFixed(3) : "N/A",
    vixMove: Number.isFinite(metrics?.vix_change_1d_pct) ? fmtSignedNumber(metrics.vix_change_1d_pct, 1) + "%" : "N/A",
  };
}

function buildUnifiedStrangleAdjustmentEmailText(model) {
  return [
    `${model.symbol} strangle adjustment state changed: ${model.fromState} -> ${model.state}.`,
    "",
    `Time: ${model.generatedAt} ET`,
    `Strategy: ${model.strategyLabel}`,
    `DTE: ${model.dte}`,
    `Score: ${model.score === null ? "N/A" : model.score}`,
    "",
    `Reason: ${model.reasonShort}`,
    ...(model.whyLines || []).map((line) => `- ${line}`),
    "",
    `Key metrics: expansion ${model.premiumExpansion}, touch ${model.touch}, short-distance ${model.minShortDistance}, break-even ${model.minBreakEvenDistance}, symmetry ${model.symmetry}, gamma pressure ${model.gammaPressure}, VIX ${model.vixMove}`,
    "",
    `Next action: ${model.nextAction}`,
    `Returns to green: ${model.recoveryLine}`,
    "",
    "This alert is informational and generated by Options Portfolio Monitor.",
  ].join("\n");
}

function buildUnifiedStrangleAdjustmentEmailHtml(model) {
  const stateTone = model.state === "RED_ADJUST"
    ? { bg: "#2f1b20", border: "#a53a4d", text: "#ffb4bf", label: "Adjust" }
    : { bg: "#2b2518", border: "#9b7a2f", text: "#f3dc9f", label: "Monitor" };
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0b1723;font-family:Inter,Segoe UI,Arial,sans-serif;color:#e6eef6;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b1723;padding:24px;">
      <tr>
        <td align="center">
          <table role="presentation" width="680" cellspacing="0" cellpadding="0" style="max-width:680px;background:#111c2b;border:1px solid #244158;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:18px 22px;border-bottom:1px solid #244158;">
                <div style="font-size:12px;color:#9db0c4;letter-spacing:.3px;">OPTIONS PORTFOLIO MONITOR</div>
                <div style="margin-top:6px;font-size:22px;font-weight:700;color:#ffffff;">
                  ${escapeHtml(model.symbol)} state changed
                  <span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${stateTone.bg};color:${stateTone.text};border:1px solid ${stateTone.border};font-size:13px;vertical-align:middle;">
                    ${escapeHtml(model.fromState.replaceAll("_", " "))} → ${escapeHtml(model.state.replaceAll("_", " "))}
                  </span>
                </div>
                <div style="margin-top:8px;font-size:13px;color:#9db0c4;">${escapeHtml(model.generatedAt)} ET · Score ${escapeHtml(String(model.score ?? "N/A"))}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 22px;display:grid;gap:8px;">
                <div style="font-size:17px;font-weight:700;">${escapeHtml(model.symbol)}</div>
                <div style="font-size:14px;color:#b7c7d8;">${escapeHtml(model.strategyLabel)} · ${escapeHtml(model.dte)} DTE</div>
                <div style="padding:12px;border:1px solid #244158;background:#122134;border-radius:10px;">
                  <div style="font-size:13px;color:#9db0c4;font-weight:700;">Why this state</div>
                  <div style="margin-top:6px;font-size:15px;color:#e6eef6;">${escapeHtml(model.reasonShort)}</div>
                  ${(model.whyLines || []).map((line) => `<div style=\"margin-top:4px;font-size:14px;color:#b7c7d8;\">• ${escapeHtml(line)}</div>`).join("")}
                </div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #244158;border-radius:10px;">
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Premium expansion</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.premiumExpansion)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Touch</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.touch)}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Short distance</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.minShortDistance)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Break-even</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.minBreakEvenDistance)}</td></tr>
                  <tr><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Symmetry</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.symmetry)}</td><td style="padding:10px 12px;color:#9db0c4;font-size:13px;">Gamma pressure</td><td style="padding:10px 12px;font-size:13px;">${escapeHtml(model.gammaPressure)}</td></tr>
                </table>
                <div style="padding:12px;border:1px solid #244158;background:#122134;border-radius:10px;">
                  <div style="font-size:13px;color:#9db0c4;font-weight:700;">Next action</div>
                  <div style="margin-top:6px;font-size:15px;color:#e6eef6;">${escapeHtml(model.nextAction)}</div>
                </div>
                <div style="padding:12px;border:1px solid #244158;background:#122134;border-radius:10px;">
                  <div style="font-size:13px;color:#9db0c4;font-weight:700;">What returns it to green</div>
                  <div style="margin-top:6px;font-size:15px;color:#e6eef6;">${escapeHtml(model.recoveryLine)}</div>
                </div>
              </td>
            </tr>
            <tr><td style="padding:14px 22px;border-top:1px solid #244158;font-size:12px;color:#8fa3b8;">This is an automated informational alert from Options Portfolio Monitor.</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

async function maybeSendUnifiedStrangleAdjustmentEmails(previousReport, currentReport, trigger = "unknown") {
  if (isIdleModeActive()) return;
  const settings = resolveSmtpSettings();
  smtpStatusState.last_checked_at = new Date().toISOString();
  if (!settings.configured) return;
  const prevRows = collectUnifiedStrangleAdjustmentSignals(previousReport);
  const nextRows = collectUnifiedStrangleAdjustmentSignals(currentReport);
  if (!nextRows.length) return;
  const prevByKey = new Map(prevRows.map((row) => [row.positionKey, row]));
  const nowMs = Date.now();
  const oneDayMs = 24 * 60 * 60 * 1000;

  for (const row of nextRows) {
    const currentState = String(row?.signal?.state || "GREEN_ON_PLAN").toUpperCase();
    if (currentState !== "AMBER_MONITOR" && currentState !== "RED_ADJUST") continue;
    const prevState = String(prevByKey.get(row.positionKey)?.signal?.state || "GREEN_ON_PLAN").toUpperCase();
    const transition =
      (prevState === "GREEN_ON_PLAN" && (currentState === "AMBER_MONITOR" || currentState === "RED_ADJUST")) ||
      (prevState === "AMBER_MONITOR" && currentState === "RED_ADJUST");
    const currentScore = firstFinite(row?.signal?.score, 0);
    const sent = strangleAdjustmentAlertState.sentByPosition.get(row.positionKey) || null;
    const cooldownPass = !sent || (nowMs - sent.sentAtMs >= oneDayMs);
    const scoreJump = sent ? currentScore - firstFinite(sent.score, 0) : 0;
    const worsened = strangleStateRank(currentState) > strangleStateRank(String(sent?.state || "GREEN_ON_PLAN"));
    const materiallyDifferent = String(sent?.reason || "") !== String(row?.signal?.reason_short || "");
    const shouldSend = transition || (cooldownPass && currentState === "RED_ADJUST" && (materiallyDifferent || scoreJump >= 15)) || worsened;
    if (!shouldSend) continue;

    const model = buildUnifiedStrangleAdjustmentEmailModel({
      ...row,
      fromState: prevState,
    });
    try {
      await sendSmtpEmail({
        host: settings.host,
        port: settings.port,
        username: settings.username,
        password: settings.password,
        from: settings.from,
        to: settings.to,
        subject: model.subject,
        text: buildUnifiedStrangleAdjustmentEmailText(model),
        html: buildUnifiedStrangleAdjustmentEmailHtml(model),
        logger: console,
      });
      strangleAdjustmentAlertState.sentByPosition.set(row.positionKey, {
        sentAtMs: nowMs,
        state: currentState,
        score: currentScore,
        reason: row?.signal?.reason_short || "",
      });
      smtpStatusState.last_ok = true;
      smtpStatusState.last_error = "";
      smtpStatusState.last_test_at = new Date().toISOString();
      smtpStatusState.last_source = "auto";
      console.log(`[alerts] Strangle adjustment email sent (${trigger}) key=${row.positionKey} ${prevState}->${currentState}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      smtpStatusState.last_error = message;
      smtpStatusState.last_source = "auto";
      console.error(`[alerts] Strangle adjustment email failed (${trigger}) key=${row.positionKey}: ${message}`);
    }
  }
}

function normalizeAuthError(message) {
  const raw = String(message || "");
  const lower = raw.toLowerCase();
  if (lower.includes("insufficient scope")) {
    return "OAuth token lacks required scope. Create a new Tastytrade OAuth grant with account-read scope and update TT_REFRESH_TOKEN.";
  }
  if (lower.includes("401") && lower.includes("oauth/token")) {
    return "OAuth token exchange rejected (401). Your TT_REFRESH_TOKEN may be stale for this TT_CLIENT_SECRET. Regenerate OAuth grant + refresh token.";
  }
  if (lower.includes("legacy_session_failed 401")) {
    return "Legacy session login rejected (401). Verify TT_USERNAME/TT_PASSWORD or use OAuth token auth.";
  }
  return raw;
}

function stableSerialize(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => stableSerialize(item));
  if (typeof value !== "object") return value;
  return Object.keys(value)
    .sort()
    .reduce((acc, key) => {
      acc[key] = stableSerialize(value[key]);
      return acc;
    }, {});
}

function stableHash(value) {
  return crypto.createHash("sha256").update(JSON.stringify(stableSerialize(value))).digest("hex");
}

function buildBundleId(bundle) {
  return `bundle_${stableHash(bundle).slice(0, 20)}`;
}

function buildEvaluationId(bundleId) {
  return `eval_${Date.now()}_${String(bundleId || "").slice(-8)}`;
}

function quoteStalenessSeconds() {
  const ts = liveQuoteStream.lastTickAtMs || 0;
  if (!ts) return Number.POSITIVE_INFINITY;
  return (Date.now() - ts) / 1000;
}

function normalizeMode(rawMode) {
  return String(rawMode || "").toLowerCase() === "live" ? "live" : "demo";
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

function zonedNowParts(now = new Date(), timeZone = "America/Chicago") {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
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

function getAppActiveWindowState(now = new Date()) {
  const tz = APP_ACTIVE_TIMEZONE;
  const { weekday, hour, minute } = zonedNowParts(now, tz);
  const minutesNow = hour * 60 + minute;
  const startMinutes = (APP_ACTIVE_START_HOUR * 60);
  const endMinutes = (APP_ACTIVE_END_HOUR * 60);
  const wrapsMidnight = endMinutes <= startMinutes;
  const active = wrapsMidnight
    ? (minutesNow >= startMinutes || minutesNow < endMinutes)
    : (minutesNow >= startMinutes && minutesNow < endMinutes);
  return {
    enabled: APP_IDLE_MODE_ENABLED,
    active: !APP_IDLE_MODE_ENABLED ? true : active,
    inactive: APP_IDLE_MODE_ENABLED ? !active : false,
    timezone: tz,
    weekday,
    hour,
    minute,
    startHour: APP_ACTIVE_START_HOUR,
    endHour: APP_ACTIVE_END_HOUR,
    startLabel: `${String(APP_ACTIVE_START_HOUR).padStart(2, "0")}:00`,
    endLabel: `${String(APP_ACTIVE_END_HOUR).padStart(2, "0")}:00`,
  };
}

function isIdleModeActive(now = new Date()) {
  return getAppActiveWindowState(now).inactive;
}

function isUsRegularSessionOpen(now = new Date()) {
  const { weekday, hour, minute } = etNowParts(now);
  if (!["MON", "TUE", "WED", "THU", "FRI"].includes(weekday)) return false;
  const minutes = hour * 60 + minute;
  return minutes >= 570 && minutes <= 960; // 9:30am-4:00pm ET
}

function marketTapeTtlSeconds(now = new Date()) {
  return isUsRegularSessionOpen(now) ? 15 : 60;
}

function normalizeMarketTapeSymbol(raw = "") {
  const text = String(raw || "").trim().toUpperCase();
  if (!text) return "";
  if (text === "BTC" || text === "BTCUSD" || text === "XBTUSD" || text === "BTC/USD") return "IBIT";
  if (text === "BITCOIN") return "IBIT";
  return text;
}

function parseMarketTapeSymbols(rawSymbols) {
  if (!rawSymbols) return [...MARKET_TAPE_DEFAULT_SYMBOLS];
  const pieces = Array.isArray(rawSymbols) ? rawSymbols : String(rawSymbols || "").split(",");
  const normalized = pieces
    .map((symbol) => normalizeMarketTapeSymbol(symbol))
    .filter(Boolean);
  const unique = [...new Set(normalized)];
  return unique.length ? unique : [...MARKET_TAPE_DEFAULT_SYMBOLS];
}

function marketTapeLabel(symbol) {
  const upper = String(symbol || "").toUpperCase();
  if (upper === "SPX") return "S&P 500";
  if (upper === "NDX") return "Nasdaq";
  if (upper === "GLD") return "GOLD";
  if (upper === "IBIT") return "Bitcoin";
  return upper;
}

function marketTapeName(symbol) {
  const upper = String(symbol || "").toUpperCase();
  if (upper === "SPX") return "S&P 500";
  if (upper === "NDX") return "Nasdaq 100";
  if (upper === "VIX") return "CBOE Volatility Index";
  if (upper === "GLD") return "SPDR Gold Shares";
  if (upper === "IBIT") return "Bitcoin (IBIT)";
  return upper;
}

function matchMarketTapeDetails(symbol) {
  const details = liveQuoteStream.getQuoteDetails(symbol);
  if (details) return details;
  const aliases = [];
  if (symbol === "IBIT") aliases.push("IBIT");
  if (symbol === "SPX") aliases.push(".SPX", "$SPX");
  if (symbol === "NDX") aliases.push(".NDX", "$NDX");
  if (symbol === "VIX") aliases.push(".VIX", "$VIX", "VIX");
  for (const alias of aliases) {
    const byAlias = liveQuoteStream.getQuoteDetails(alias);
    if (byAlias) return byAlias;
  }
  return null;
}

async function waitForMarketTapeData(symbols, timeoutMs = 1200) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const anyReady = symbols.some((symbol) => Boolean(matchMarketTapeDetails(symbol)));
    if (anyReady) return;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

function buildDemoMarketTapePayload(symbols, ttlSeconds) {
  const nowIso = new Date().toISOString();
  const bySymbol = new Map(MARKET_TAPE_DEMO_ITEMS.map((item) => [item.symbol, item]));
  const items = symbols.map((symbol) => {
    const row = bySymbol.get(symbol) || null;
    if (!row) {
      return {
        symbol,
        label: marketTapeLabel(symbol),
        name: marketTapeName(symbol),
        last: null,
        priorClose: null,
        pctChange: null,
        source: "demo",
        status: "unavailable",
        stale: false,
        updatedAt: nowIso,
      };
    }
    return {
      ...row,
      symbol,
      label: marketTapeLabel(symbol),
      name: row.name || marketTapeName(symbol),
      status: "ok",
      stale: false,
      updatedAt: nowIso,
    };
  });
  return {
    asOf: nowIso,
    source: "demo",
    ttlSeconds,
    items,
  };
}

async function buildLiveMarketTapePayload(symbols, ttlSeconds) {
  const client = new TastytradeClient();
  liveQuoteStream.setClient(client);
  await liveQuoteStream.ensureConnected(symbols);
  await waitForMarketTapeData(symbols);
  const now = Date.now();
  const asOfIso = new Date(now).toISOString();
  const staleThresholdMs = ttlSeconds * 3 * 1000;

  const items = symbols.map((symbol) => {
    const details = matchMarketTapeDetails(symbol) || {};
    const bid = firstFiniteNum(details.bid);
    const ask = firstFiniteNum(details.ask);
    const last = firstFiniteNum(details.last);
    const mark = firstFiniteNum(details.mark);
    const mid = Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : firstFiniteNum(details.mid);
    const px = firstFiniteNum(last, mark, mid, bid, ask);
    const priorClose = firstFiniteNum(details.priorClose);
    const pctChange =
      Number.isFinite(px) && Number.isFinite(priorClose) && priorClose !== 0
        ? ((px - priorClose) / priorClose) * 100
        : null;
    const updatedAtMs = Number.isFinite(Number(details.updatedAtMs)) ? Number(details.updatedAtMs) : null;
    const stale = updatedAtMs ? now - updatedAtMs > staleThresholdMs : true;
    return {
      symbol,
      label: marketTapeLabel(symbol),
      name: marketTapeName(symbol),
      last: Number.isFinite(px) ? Number(px.toFixed(4)) : null,
      priorClose: Number.isFinite(priorClose) ? Number(priorClose.toFixed(4)) : null,
      pctChange: Number.isFinite(pctChange) ? Number(pctChange.toFixed(2)) : null,
      source: "tastytrade",
      status: Number.isFinite(pctChange) ? "ok" : "unavailable",
      stale,
      updatedAt: updatedAtMs ? new Date(updatedAtMs).toISOString() : null,
    };
  });

  return {
    asOf: asOfIso,
    source: "live",
    ttlSeconds,
    items,
  };
}

function asFinite(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function firstFiniteNum(...values) {
  for (const value of values) {
    if (value === null || value === undefined) continue;
    if (typeof value === "string" && value.trim() === "") continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function parseStatusFromError(error) {
  const text = String(error instanceof Error ? error.message : error || "");
  const match = text.match(/\b(4\d{2}|5\d{2})\b/);
  return match ? Number(match[1]) : null;
}

function parsePlaygroundSymbol(rawSymbol) {
  const value = String(rawSymbol || "AAPL")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9./-]/g, "");
  return value || "AAPL";
}

function todayYmd() {
  return new Date().toISOString().slice(0, 10);
}

function addDaysYmdSafe(ymd, days) {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

async function runPlaygroundFetch({ client, name, method = "GET", path, fn }) {
  const started = Date.now();
  try {
    const response = await fn();
    return {
      name,
      method,
      path,
      ok: true,
      status: 200,
      duration_ms: Date.now() - started,
      error: null,
      response,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      name,
      method,
      path,
      ok: false,
      status: parseStatusFromError(error),
      duration_ms: Date.now() - started,
      error: normalizeAuthError(message),
      response: null,
    };
  }
}

function extractAccountNumber(value) {
  return String(
    value?.["account-number"] ||
      value?.account_number ||
      ""
  ).trim();
}

function normalizeBalances(rawBalances = {}, selectedAccountNumber = "") {
  const normalized = {
    "account-number": extractAccountNumber(rawBalances) || selectedAccountNumber || null,
    "net-liquidating-value": firstFiniteNum(
      rawBalances["net-liquidating-value"],
      rawBalances["net-liquidation-value"],
      rawBalances["net-liq"],
      rawBalances.net_liq
    ),
    "cash-balance": firstFiniteNum(rawBalances["cash-balance"], rawBalances.cash, rawBalances.cash_balance),
    "equity-buying-power": firstFiniteNum(rawBalances["equity-buying-power"], rawBalances.equity_buying_power),
    "derivative-buying-power": firstFiniteNum(rawBalances["derivative-buying-power"], rawBalances.derivative_buying_power),
    "used-derivative-buying-power": firstFiniteNum(rawBalances["used-derivative-buying-power"], rawBalances.used_derivative_buying_power),
    "pending-cash": firstFiniteNum(rawBalances["pending-cash"], rawBalances.pending_cash),
    "pending-cash-effect": firstFiniteNum(rawBalances["pending-cash-effect"], rawBalances.pending_cash_effect),
  };

  // Preserve original keys for downstream compatibility while injecting parsed numeric sources.
  return {
    ...rawBalances,
    ...Object.fromEntries(
      Object.entries(normalized).map(([k, v]) => [k, v === null ? rawBalances[k] ?? null : v])
    ),
  };
}

function clamp01(value) {
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.min(1, value));
}

function ensureDynamicLimits(report) {
  const dynamic = report?.portfolio?.dynamic_limits || report?.portfolio?.metrics?.dynamic_limits;
  if (dynamic && typeof dynamic === "object") return dynamic;
  const netLiq = asFinite(report?.account?.net_liq_usd, null);
  const netTheta = asFinite(report?.portfolio?.net_theta_usd_per_day, null);
  const status = String(report?.portfolio?.status || "").toUpperCase();
  const bprUsedPct = asFinite(report?.account?.bpr_used_pct_netliq, null);
  const bprMaxPct = status === "RED" ? 0.5 : 0.6;
  const deltaAbsLimit = Number.isFinite(netLiq) && netLiq > 0 ? Math.max(8, netLiq * 0.0004) : null;
  const thetaBandMinPct = 0.001;
  const thetaBandMaxPct = 0.003;
  const thetaRatio = Number.isFinite(netLiq) && Number.isFinite(netTheta) && netLiq > 0 ? netTheta / netLiq : null;
  const thetaBandUsdMin = Number.isFinite(netLiq) && netLiq > 0 ? netLiq * thetaBandMinPct : 0;
  const thetaBandUsdMax = Number.isFinite(netLiq) && netLiq > 0 ? netLiq * thetaBandMaxPct : 0;
  const thetaHardUsd = Number.isFinite(netLiq) && netLiq > 0 ? netLiq * 0.006 : 0;

  return {
    risk_mode: status === "RED" ? "DEFENSIVE" : "NORMAL",
    volatility_regime: Number.isFinite(netLiq) && netLiq > 0 ? "NORMAL" : "UNKNOWN",
    avg_entry_ivr: null,
    bpr_max_pct: bprMaxPct,
    bpr_watch_pct: bprMaxPct - 0.1,
    delta_abs_limit: deltaAbsLimit,
    delta_watch_abs: Number.isFinite(deltaAbsLimit) ? deltaAbsLimit * 0.8 : null,
    short_delta_watch: 0.3,
    short_delta_act_now: 0.35,
    dte_prepare_max: 25,
    dte_hard_min: 21,
    theta: {
      zone: Number.isFinite(netLiq) && netLiq > 0 ? "MODERATE" : "N/A",
      ratio: thetaRatio,
      band_pct: { min: thetaBandMinPct, max: thetaBandMaxPct },
      band_usd: {
        min: thetaBandUsdMin,
        max: thetaBandUsdMax,
      },
      hard_pct: 0.006,
      hard_usd: thetaHardUsd,
      realized_capture_factor: 0.25,
      estimated_realized_usd_per_day:
        Number.isFinite(netTheta) ? netTheta * 0.25 : 0,
      theta_per_bpr: Number.isFinite(netTheta) && Number.isFinite(bprUsedPct) && Number.isFinite(netLiq) && bprUsedPct > 0
        ? netTheta / (bprUsedPct * netLiq)
        : null,
    },
  };
}

function flattenPositionsFromTickers(tickers = []) {
  const rows = [];
  for (const ticker of tickers || []) {
    for (const position of ticker?.positions || []) {
      rows.push({ ...position, symbol: ticker.symbol });
    }
  }
  return rows;
}

function buildGuardrails(report, fetchState = "OK") {
  const dynamic = ensureDynamicLimits(report);
  const positions = flattenPositionsFromTickers(report?.tickers || []);
  const hasPositions = positions.length > 0;
  const account = report?.account || {};
  const portfolio = report?.portfolio || {};

  const delta = asFinite(portfolio.net_beta_weighted_delta, null);
  const bprPct = asFinite(account.bpr_used_pct_netliq, null);
  const theta = asFinite(portfolio.net_theta_usd_per_day, null);
  const maxShortDelta = hasPositions
    ? positions.reduce((max, p) => Math.max(max, asFinite(p.short_strike_abs_delta_max, 0)), 0)
    : null;
  const nearestDte = hasPositions
    ? positions
      .map((p) => asFinite(p.dte, null))
      .filter((v) => Number.isFinite(v))
      .reduce((min, v) => Math.min(min, v), Number.POSITIVE_INFINITY)
    : null;
  const nearestDteValue = Number.isFinite(nearestDte) ? nearestDte : null;

  const rows = [];
  const fetchFailed = fetchState === "FAILED";
  const deltaLimit = asFinite(dynamic?.delta_abs_limit, null);
  const deltaWatch = asFinite(dynamic?.delta_watch_abs, null);
  const deltaCurrent = hasPositions ? delta : 0;
  const absDelta = Number.isFinite(deltaCurrent) ? Math.abs(deltaCurrent) : null;
  rows.push({
    id: "portfolio_delta",
    label: "Portfolio Delta",
    currentValue: deltaCurrent,
    unit: "abs",
    status: fetchFailed || !hasPositions || !Number.isFinite(deltaCurrent) || !Number.isFinite(deltaLimit)
      ? "NA"
      : absDelta > deltaLimit
        ? "FAIL"
        : Number.isFinite(deltaWatch) && absDelta >= deltaWatch
          ? "WATCH"
          : "PASS",
    target: Number.isFinite(deltaLimit) ? { max: deltaLimit } : null,
    proximity: Number.isFinite(absDelta) && Number.isFinite(deltaLimit) && deltaLimit > 0 ? clamp01(absDelta / deltaLimit) : null,
    reason: !hasPositions ? "N/A (no positions)." : "Directional exposure vs dynamic envelope.",
    dependenciesMissing: !hasPositions || !(Number.isFinite(deltaCurrent) && Number.isFinite(deltaLimit)),
  });

  const bprMax = asFinite(dynamic?.bpr_max_pct, null);
  const bprWatch = asFinite(dynamic?.bpr_watch_pct, null);
  rows.push({
    id: "bpr_used",
    label: "BPR Used",
    currentValue: bprPct,
    unit: "%",
    status: fetchFailed || !Number.isFinite(bprPct) || !Number.isFinite(bprMax)
      ? "NA"
      : bprPct > bprMax
        ? "FAIL"
        : Number.isFinite(bprWatch) && bprPct >= bprWatch
          ? "WATCH"
          : "PASS",
    target: Number.isFinite(bprMax) ? { max: bprMax } : null,
    proximity: Number.isFinite(bprPct) && Number.isFinite(bprMax) && bprMax > 0 ? clamp01(bprPct / bprMax) : null,
    reason: "Capital allocation vs current regime limit.",
    dependenciesMissing: !(Number.isFinite(bprPct) && Number.isFinite(bprMax)),
  });

  const shortWatch = asFinite(dynamic?.short_delta_watch, null);
  const shortHard = asFinite(dynamic?.short_delta_act_now, null);
  const shortDeltaCurrent = hasPositions ? maxShortDelta : 0;
  rows.push({
    id: "max_short_delta",
    label: "Max Short Delta",
    currentValue: shortDeltaCurrent,
    unit: "abs",
    status: fetchFailed || !hasPositions || !Number.isFinite(shortDeltaCurrent) || !Number.isFinite(shortHard)
      ? "NA"
      : shortDeltaCurrent > shortHard
        ? "FAIL"
        : Number.isFinite(shortWatch) && shortDeltaCurrent >= shortWatch
          ? "WATCH"
          : "PASS",
    target: Number.isFinite(shortHard)
      ? { max: shortHard, watch: Number.isFinite(shortWatch) ? shortWatch : null }
      : null,
    proximity: Number.isFinite(shortDeltaCurrent) && Number.isFinite(shortHard) && shortHard > 0 ? clamp01(shortDeltaCurrent / shortHard) : null,
    reason: hasPositions ? "Short-leg touch risk proxy." : "N/A (no positions).",
    dependenciesMissing: !hasPositions || !(Number.isFinite(shortDeltaCurrent) && Number.isFinite(shortHard)),
  });

  const dteHardMin = asFinite(dynamic?.dte_hard_min, null);
  const dtePrepareMax = asFinite(dynamic?.dte_prepare_max, null);
  const dteProximity = Number.isFinite(nearestDteValue) && Number.isFinite(dteHardMin) && Number.isFinite(dtePrepareMax)
    ? clamp01((dtePrepareMax - nearestDteValue) / Math.max(1, dtePrepareMax - dteHardMin))
    : null;
  rows.push({
    id: "nearest_dte",
    label: "Nearest DTE",
    currentValue: nearestDteValue,
    unit: "days",
    status: fetchFailed || !Number.isFinite(nearestDteValue) || !Number.isFinite(dteHardMin)
      ? "NA"
      : nearestDteValue <= dteHardMin
        ? "FAIL"
        : Number.isFinite(dtePrepareMax) && nearestDteValue <= dtePrepareMax
          ? "WATCH"
          : "PASS",
    target: Number.isFinite(dteHardMin)
      ? { min: dteHardMin, watch_max: Number.isFinite(dtePrepareMax) ? dtePrepareMax : null }
      : null,
    proximity: dteProximity,
    reason: hasPositions ? "Distance to gamma acceleration zone." : "No open positions.",
    dependenciesMissing: !(Number.isFinite(nearestDteValue) && Number.isFinite(dteHardMin)),
  });

  const thetaBandMin = asFinite(dynamic?.theta?.band_usd?.min, null);
  const thetaBandMax = asFinite(dynamic?.theta?.band_usd?.max, null);
  const thetaHard = asFinite(dynamic?.theta?.hard_usd, null);
  const thetaCurrent = hasPositions ? theta : 0;
  const thetaProximity = Number.isFinite(thetaCurrent) && Number.isFinite(thetaBandMin) && Number.isFinite(thetaBandMax)
    ? thetaCurrent < thetaBandMin
      ? clamp01(thetaCurrent / thetaBandMin)
      : thetaCurrent <= thetaBandMax
        ? clamp01(thetaCurrent / thetaBandMax)
        : Number.isFinite(thetaHard) && thetaHard > 0
          ? clamp01(thetaCurrent / thetaHard)
          : null
    : null;
  rows.push({
    id: "net_theta",
    label: "Net Theta / Day",
    currentValue: thetaCurrent,
    unit: "$",
    status: fetchFailed || !hasPositions || !Number.isFinite(thetaCurrent) || !Number.isFinite(thetaBandMin) || !Number.isFinite(thetaBandMax)
      ? "NA"
      : Number.isFinite(thetaHard) && thetaCurrent > thetaHard
        ? "FAIL"
        : thetaCurrent < thetaBandMin || thetaCurrent > thetaBandMax
          ? "WATCH"
          : "PASS",
    target: Number.isFinite(thetaBandMin) && Number.isFinite(thetaBandMax)
      ? { range: { min: thetaBandMin, max: thetaBandMax }, max: thetaHard }
      : null,
    proximity: thetaProximity,
    reason: hasPositions ? "Income engine output vs volatility-adjusted band." : "N/A (no positions).",
    dependenciesMissing: !hasPositions || !(Number.isFinite(thetaCurrent) && Number.isFinite(thetaBandMin) && Number.isFinite(thetaBandMax)),
  });

  return rows;
}

function makeUnknownBaseReport(mode, errorMessage = "") {
  const now = new Date().toISOString();
  const unknown = {
    timestamp: now,
    source: mode,
    account: {
      net_liq_usd: null,
      bpr_used_usd: null,
      bpr_used_pct_netliq: null,
      drawdown_pct_from_peak: null,
      option_bp_usd: null,
      stock_bp_usd: null,
      option_bp_used_usd: null,
    },
    portfolio: {
      health_score: null,
      status: "UNKNOWN",
      portfolio_confidence: "LOW",
      net_beta_weighted_delta: null,
      net_theta_usd_per_day: null,
      top_drivers: [],
      action_queue: [],
      priority_queue: { act_now: [], prepare: [], maintain: [] },
      alerts: [],
      maintenance_queue: [],
      watch_items: [],
      dynamic_limits: null,
      metrics: {},
    },
    tickers: [],
    pendingOrdersReview: {
      lastPulled: null,
      pendingCount: null,
      pendingOrdersTop5: [],
      pendingOrdersAll: [],
    },
    market_regime: {
      symbol: "SPY",
      trend: "NEUTRAL",
      confidence: "LOW",
      score: null,
      reasons: ["Market regime unavailable."],
      source: {
        realtime: "tastytrade_dxlink",
        history: "massive_aggs_daily",
        history_freshness: "UNAVAILABLE",
      },
    },
    market_alignment: {
      enabled: true,
      evaluated: false,
      portfolio_status_gate: "RED_ONLY",
      misaligned: false,
      alert_eligible: false,
      alert: {
        should_alert: false,
        message: "Alignment tracked. Alerts only trigger in RED states.",
      },
      reasons: ["Insufficient data."],
    },
    partial: false,
    missing_sections: [],
    data_quality: {
      stale_quotes: true,
      missing_greeks: true,
      missing_ivr: true,
      orders_partial: true,
      positions_incomplete: true,
      missing_sections: [],
      skipped_rules: [],
    },
    errors: errorMessage ? [errorMessage] : [],
  };
  unknown.guardrails = buildGuardrails(unknown, "FAILED");
  unknown.guardrails_note = "Data unavailable. Guardrails could not be evaluated.";
  unknown.positions = [];
  unknown.ordersPending = [];
  unknown.meta = {
    mode,
    fetchState: "FAILED",
    lastUpdatedAt: now,
    dataSource: mode.toUpperCase(),
    dataSourceDetails: { missing_sections: [], errors: errorMessage ? [errorMessage] : [] },
  };
  return unknown;
}

function withDashboardContract(baseReport, { mode, fetchState, errors = [] } = {}) {
  const now = new Date().toISOString();
  const report = JSON.parse(JSON.stringify(baseReport || {}));
  const normalizedFetchState = String(fetchState || "OK").toUpperCase();
  const dynamicLimits = ensureDynamicLimits(report);
  applyPremiumExpansionAlerts(report);
  applyUnifiedStrangleAdjustmentSignals(report);
  const positions = flattenPositionsFromTickers(report?.tickers || []);
  const pendingOrders = report?.pendingOrdersReview?.pendingOrdersAll || [];
  const missingSections = Array.isArray(report?.missing_sections) ? report.missing_sections : [];
  const allErrors = [
    ...(Array.isArray(report?.errors) ? report.errors : []),
    ...(errors || []),
  ].filter(Boolean);

  if (missingSections.includes("balances")) {
    report.account = {
      ...(report.account || {}),
      net_liq_usd: null,
      bpr_used_usd: null,
      bpr_used_pct_netliq: null,
      drawdown_pct_from_peak: null,
      option_bp_usd: null,
      stock_bp_usd: null,
      option_bp_used_usd: null,
    };
    report.portfolio = {
      ...(report.portfolio || {}),
      health_score: null,
      status: "UNKNOWN",
      net_beta_weighted_delta: null,
      net_theta_usd_per_day: null,
    };
  }

  if (missingSections.includes("positions")) {
    report.tickers = [];
    report.portfolio = {
      ...(report.portfolio || {}),
      net_beta_weighted_delta: null,
      net_theta_usd_per_day: null,
      health_score: null,
      status: "UNKNOWN",
    };
  }

  if (missingSections.includes("pending_orders")) {
    report.pendingOrdersReview = {
      lastPulled: null,
      pendingCount: null,
      pendingOrdersTop5: [],
      pendingOrdersAll: [],
    };
  }

  report.portfolio = report.portfolio || {};
  report.account = report.account || {};
  report.market_regime = report.market_regime || {
    symbol: "SPY",
    trend: "NEUTRAL",
    confidence: "LOW",
    score: null,
    reasons: ["Market regime unavailable."],
    source: {
      realtime: "tastytrade_dxlink",
      history: "massive_aggs_daily",
      history_freshness: "UNAVAILABLE",
    },
  };
  report.market_alignment = report.market_alignment || {
    enabled: true,
    evaluated: false,
    portfolio_status_gate: "RED_ONLY",
    misaligned: false,
    alert_eligible: false,
    alert: {
      should_alert: false,
      message: "Alignment tracked. Alerts only trigger in RED states.",
    },
    reasons: [],
  };
  report.portfolio.dynamic_limits = dynamicLimits;
  report.portfolio.netLiq = asFinite(report.account.net_liq_usd, null);
  report.portfolio.bprUsedPct = asFinite(report.account.bpr_used_pct_netliq, null);
  report.portfolio.netDelta = asFinite(report.portfolio.net_beta_weighted_delta, null);
  report.portfolio.netTheta = asFinite(report.portfolio.net_theta_usd_per_day, null);
  report.portfolio.healthScore = asFinite(report.portfolio.health_score, null);
  report.portfolio.status = String(report.portfolio.status || "UNKNOWN").toUpperCase();
  report.portfolio.metrics = {
    ...(report.portfolio.metrics || {}),
    dynamic_limits: dynamicLimits,
  };
  report.positions = positions;
  report.ordersPending = pendingOrders;
  report.guardrails = buildGuardrails(report, normalizedFetchState);
  report.guardrails_note = positions.length
    ? null
    : "No open positions. Guardrails reflect cash-only state.";
  report.meta = {
    mode,
    fetchState: normalizedFetchState,
    lastUpdatedAt: report.timestamp || now,
    dataSource: mode.toUpperCase(),
    dataSourceDetails: {
      partial: normalizedFetchState === "PARTIAL",
      missing_sections: missingSections,
      errors: allErrors,
    },
  };
  report.errors = allErrors;
  report.timestamp = report.timestamp || now;
  report.source = mode;
  report.partial = normalizedFetchState === "PARTIAL";
  if (normalizedFetchState === "FAILED") {
    report.portfolio.status = "UNKNOWN";
    report.portfolio.health_score = null;
  } else if (normalizedFetchState === "PARTIAL") {
    const coreMissing =
      missingSections.includes("balances") ||
      missingSections.includes("positions");
    if (coreMissing) {
      report.portfolio.status = "UNKNOWN";
      report.portfolio.health_score = null;
    }
  }
  return report;
}

function buildIdleModeReport(baseReport = null, reason = "") {
  const source = baseReport || lastGoodLiveReport || makeUnknownBaseReport("live", reason || "Idle mode active.");
  const contract = withDashboardContract(source, {
    mode: "live",
    fetchState: "IDLE",
    errors: [],
  });
  const windowState = getAppActiveWindowState();
  contract.meta = {
    ...(contract.meta || {}),
    idle_mode: {
      enabled: windowState.enabled,
      active: false,
      timezone: windowState.timezone,
      start: windowState.startLabel,
      end: windowState.endLabel,
      reason: reason || `Outside active window ${windowState.startLabel}-${windowState.endLabel} ${windowState.timezone}`,
    },
  };
  contract.errors = [];
  contract.partial = false;
  contract.source = "idle";
  return contract;
}

function buildDemoReport() {
  const cloned = JSON.parse(JSON.stringify(sampleReport));
  const report = withDashboardContract(cloned, {
    mode: "demo",
    fetchState: "OK",
    errors: [],
  });
  report.bundle_id = `demo_${RULESET_SHA.slice(0, 12)}`;
  report.report_version = 1;
  report.market_regime = report.market_regime || {
    symbol: "SPY",
    as_of: new Date().toISOString(),
    trend: "BULLISH",
    confidence: "MEDIUM",
    score: 0.68,
    reasons: [
      "Price above SMA200",
      "MA stack bullish (20 > 50 > 200)",
      "SMA50 rising over 10d",
    ],
    stats: {
      spy_vs_50d_pct: 1.8,
      sma50_vs_200d_pct: 2.4,
      rsi14: 58,
    },
    source: {
      realtime: "tastytrade_dxlink",
      history: "massive_aggs_daily",
      history_freshness: "FRESH",
    },
  };
  report.market_alignment = report.market_alignment || {
    enabled: true,
    evaluated: true,
    portfolio_status_gate: "RED_ONLY",
    misaligned: false,
    alert_eligible: false,
    alert: {
      should_alert: false,
      message: "Alignment tracked. Alerts only trigger in RED states.",
    },
    reasons: ["Portfolio status is not RED."],
  };
  return report;
}

function parseCustomSymbols(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map((item) => String(item || "").toUpperCase().trim()).filter(Boolean))];
  }
  if (typeof value === "string") {
    return [...new Set(value.split(",").map((item) => item.toUpperCase().trim()).filter(Boolean))];
  }
  return [];
}

function parseRecommendationFilters(req) {
  const body = req?.body && typeof req.body === "object" ? req.body : {};
  const query = req?.query && typeof req.query === "object" ? req.query : {};
  const rawExplain = body.explain ?? query.explain;
  return {
    universe: String(body.universe || query.universe || "all").toLowerCase(),
    strategy_intent: String(body.strategy_intent || query.strategy_intent || "income").toLowerCase(),
    risk_mode: String(body.risk_mode || query.risk_mode || "normal").toLowerCase(),
    sensitivity_mode: String(
      body.sensitivity_mode ||
      body.idea_sensitivity_mode ||
      query.sensitivity_mode ||
      query.idea_sensitivity_mode ||
      ""
    ).toLowerCase(),
    custom_symbols: parseCustomSymbols(body.custom_symbols || query.custom_symbols || query.symbols),
    explain: rawExplain === true || String(rawExplain || "").toLowerCase() === "true",
  };
}

function parseVolatilityBreadthFilters(req) {
  const body = req?.body && typeof req.body === "object" ? req.body : {};
  const query = req?.query && typeof req.query === "object" ? req.query : {};
  const hideRaw = body.hideEarnings ?? body.hide_earnings ?? query.hideEarnings ?? query.hide_earnings ?? 1;
  const includeCRaw = body.includeC ?? body.include_c_tier ?? query.includeC ?? query.include_c_tier ?? 0;
  const forceRaw = body.force ?? query.force ?? 0;
  return {
    tier: String(body.tier || query.tier || "A+B").toUpperCase(),
    include_c_tier: includeCRaw === true || String(includeCRaw).toLowerCase() === "true" || String(includeCRaw) === "1",
    hide_earnings: !(hideRaw === false || String(hideRaw).toLowerCase() === "false" || String(hideRaw) === "0"),
    group: String(body.group || query.group || "all"),
    order_mode: String(body.order_mode || body.orderMode || query.order_mode || query.orderMode || "group").toLowerCase(),
    force: forceRaw === true || String(forceRaw).toLowerCase() === "true" || String(forceRaw) === "1",
  };
}

function buildRecommendationFailure({ mode, filters, reason, fetchState = "FAILED", errors = [] }) {
  return {
    generated_at: new Date().toISOString(),
    data_source: mode.toUpperCase(),
    fetch_state: fetchState,
    version: "1.0.0",
    ivr_method: (process.env.RECOMMENDER_IVR_METHOD || "rank").toLowerCase() === "percentile" ? "percentile" : "rank",
    filters,
    market_context: {
      vix_now: null,
      vix_5d_pct: null,
      volatility_regime: "UNKNOWN",
    },
    portfolio_context: {
      status: "UNKNOWN",
      bpr_used_pct: null,
      bp_headroom_pct: null,
      net_delta: null,
      risk_mode: String(filters.risk_mode || "normal").toUpperCase(),
    },
    guardrails: {
      limited_mode: true,
      reason: reason || "Live data unavailable.",
    },
    universe: [],
    signals: [],
    rejections: [],
    candidates: [],
    top_ideas: [],
    stale: true,
    errors: [reason, ...(errors || [])].filter(Boolean),
  };
}

async function resolveReportForMode(mode) {
  if (mode === "demo") {
    if (!lastDemoReport) {
      lastDemoReport = buildDemoReport();
    }
    return lastDemoReport;
  }
  if (isIdleModeActive()) {
    const state = getAppActiveWindowState();
    return buildIdleModeReport(
      lastGoodLiveReport,
      `Idle mode active outside ${state.startLabel}-${state.endLabel} ${state.timezone}.`
    );
  }
  if (lastGoodLiveReport) return lastGoodLiveReport;
  const { report, meta } = await computeLiveReport();
  const sectionErrors = Object.values(meta?.section_errors || {}).filter(Boolean);
  const fetchState = meta?.fetch_state || (report?.partial ? "PARTIAL" : "OK");
  return withDashboardContract(report, {
    mode: "live",
    fetchState,
    errors: sectionErrors,
  });
}

async function generateRecommendationsForMode(mode, filters = {}, options = {}) {
  const force = options.force === true;
  if (mode === "demo") {
    return recommendationsService.generate({ mode: "demo", filters, force });
  }
  if (isIdleModeActive()) {
    const state = getAppActiveWindowState();
    return buildRecommendationFailure({
      mode: "live",
      filters,
      reason: `Idle mode active outside ${state.startLabel}-${state.endLabel} ${state.timezone}.`,
      fetchState: "IDLE",
      errors: [],
    });
  }
  const report = await resolveReportForMode("live");
  const fetchState = String(report?.meta?.fetchState || "FAILED").toUpperCase();
  if (fetchState === "FAILED") {
    return buildRecommendationFailure({
      mode: "live",
      filters,
      reason: report?.errors?.[0] || "Unable to load live account data for recommendations.",
      fetchState,
      errors: report?.errors || [],
    });
  }
  const client = new TastytradeClient();
  await client.authenticate();
  return recommendationsService.generate({
    mode: "live",
    client,
    report,
    filters,
    force,
  });
}

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", now: new Date().toISOString() });
});

app.get("/api/alerts/email/status", (_req, res) => {
  smtpStatusState.last_checked_at = new Date().toISOString();
  res.json(getSmtpHealthPayload());
});

app.post("/api/alerts/email/test", async (req, res) => {
  const settings = resolveSmtpSettings();
  const requestedRecipient = String(req.body?.to || "").trim();
  const recipient = requestedRecipient || settings.to;
  const sampleTicker = {
    symbol: String(req.body?.symbol || "CRWV").toUpperCase(),
    status: "RED",
    ticker_bpr_usd: Number(req.body?.bpr_usd ?? 2572),
    ticker_bpr_pct_of_option_bp_used: Number(req.body?.bpr_pct ?? 0.042),
  };
  const samplePosition = {
    strategy: String(req.body?.strategy || "short_strangle"),
    strategy_strike_label: String(req.body?.strike_label || "$75.00P / $115C"),
    dte: Number(req.body?.dte ?? 3),
    short_strike_abs_delta_max: Number(req.body?.short_delta ?? 0.23),
    touch_probability: Number(req.body?.touch ?? 0.451),
    delta_exposure: Number(req.body?.position_delta ?? -12.9),
    gamma_exposure: Number(req.body?.gamma ?? -4.344),
    theta_exposure: Number(req.body?.theta_day ?? 295.6),
    bpr_usd: Number(req.body?.bpr_usd ?? 2572),
    bpr_pct_of_option_bp_used: Number(req.body?.bpr_pct ?? 0.042),
    contract_symbol: String(req.body?.contract || "5 legs"),
    items: [
      {
        tier: "ACT_NOW",
        severity_tier: "CRITICAL",
        message: String(req.body?.triggered_action || "Earnings within 3 days and not intentional. Reduce or close."),
        actions: [String(req.body?.next_action_id || "reduce_or_close_before_earnings")],
      },
    ],
  };
  const sampleAction = extractPositionActionDetails(samplePosition);
  const sampleModel = buildRedAlertEmailModel({
    ticker: sampleTicker,
    position: samplePosition,
    triggeredAction: sampleAction.triggeredAction,
    nextStep: sampleAction.nextStep,
  });

  smtpStatusState.last_checked_at = new Date().toISOString();
  if (!settings.configured) {
    smtpStatusState.last_ok = false;
    smtpStatusState.last_error = "SMTP is not fully configured. Set host, port, username, password, and recipient.";
    smtpStatusState.last_source = "config";
    return res.status(200).json({
      ...getSmtpHealthPayload(),
      message: smtpStatusState.last_error,
    });
  }

  try {
    await sendSmtpEmail({
      host: settings.host,
      port: settings.port,
      username: settings.username,
      password: settings.password,
      from: settings.from,
      to: recipient,
      subject: `[SMTP TEST] ${sampleModel.subject}`,
      text: buildRedAlertText(sampleModel),
      html: buildRedAlertHtml(sampleModel),
      logger: console,
    });
    smtpStatusState.last_ok = true;
    smtpStatusState.last_error = "";
    smtpStatusState.last_test_at = new Date().toISOString();
    smtpStatusState.last_source = "test";
    return res.status(200).json({
      ...getSmtpHealthPayload(),
      message: `Test email sent to ${recipient}.`,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    smtpStatusState.last_ok = false;
    smtpStatusState.last_error = message;
    smtpStatusState.last_test_at = new Date().toISOString();
    smtpStatusState.last_source = "test";
    return res.status(200).json({
      ...getSmtpHealthPayload(),
      message: `SMTP test failed: ${message}`,
    });
  }
});

app.post("/api/positions/close-winner/action", (req, res) => {
  try {
    const positionKey = String(req.body?.position_key || "").trim();
    const action = String(req.body?.action || "snooze_24h").trim().toLowerCase();
    if (!positionKey) {
      return res.status(400).json({ ok: false, error: "position_key is required" });
    }
    const normalizedAction = action === "ignore_cycle" || action === "clear" ? action : "snooze_24h";
    const result = setCloseWinnerControl({
      positionKey,
      action: normalizedAction,
      now: new Date(),
      cycleKey: String(req.body?.cycle_key || latestBundleId || ""),
    });
    if (!result?.ok) {
      return res.status(400).json({ ok: false, error: result?.error || "Unable to update close-winner control" });
    }
    return res.json({
      ok: true,
      position_key: result.position_key,
      action: normalizedAction,
      control: result.control,
    });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/debug/tt-auth", (_req, res) => {
  try {
    const diagnostics = getTastytradeEnvDiagnostics();
    res.json({
      ok: true,
      ...diagnostics,
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

async function handleApiPlayground(req, res) {
  const symbol = parsePlaygroundSymbol(req.body?.symbol || req.query?.symbol);
  const client = new TastytradeClient();
  const generatedAt = new Date().toISOString();

  try {
    await client.authenticate();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return res.status(200).json({
      ok: false,
      generated_at: generatedAt,
      symbol,
      selected_account_number: null,
      summary: { total: 0, ok: 0, failed: 1 },
      results: [],
      error: normalizeAuthError(message),
    });
  }

  const accountNumber =
    (await (async () => {
      try {
        return await client.resolveAccountNumber();
      } catch {
        return String(process.env.TT_ACCOUNT_NUMBER || "").trim() || null;
      }
    })()) || null;

  const accountPath = accountNumber ? `/accounts/${accountNumber}` : "/accounts/{account_number}";
  const marginPath = accountNumber ? `/margin/accounts/${accountNumber}` : "/margin/accounts/{account_number}";
  const fromDate = todayYmd();
  const toDate = addDaysYmdSafe(fromDate, 60);
  const marketSymbols = [...new Set([symbol, "SPY", "QQQ", "VIX", "GLD", "IBIT"])].join(",");

  const calls = [
    {
      name: "customer_accounts",
      method: "GET",
      path: "/customers/me/accounts",
      fn: () => client.apiGet("/customers/me/accounts"),
    },
    {
      name: "balances",
      method: "GET",
      path: `${accountPath}/balances`,
      fn: () => (accountNumber ? client.apiGet(`${accountPath}/balances`) : Promise.reject(new Error("No resolved account"))),
    },
    {
      name: "positions",
      method: "GET",
      path: `${accountPath}/positions`,
      fn: () => (accountNumber ? client.apiGet(`${accountPath}/positions`) : Promise.reject(new Error("No resolved account"))),
    },
    {
      name: "trading_status",
      method: "GET",
      path: `${accountPath}/trading-status`,
      fn: () => (accountNumber ? client.apiGet(`${accountPath}/trading-status`) : Promise.reject(new Error("No resolved account"))),
    },
    {
      name: "margin_requirements",
      method: "GET",
      path: `${marginPath}/requirements`,
      fn: () => (accountNumber ? client.apiGet(`${marginPath}/requirements`) : Promise.reject(new Error("No resolved account"))),
    },
    {
      name: "live_orders",
      method: "GET",
      path: `${accountPath}/orders/live`,
      fn: () => (accountNumber ? client.apiGet(`${accountPath}/orders/live`) : Promise.reject(new Error("No resolved account"))),
    },
    {
      name: "live_complex_orders",
      method: "GET",
      path: `${accountPath}/complex-orders/live`,
      fn: () => (accountNumber ? client.apiGet(`${accountPath}/complex-orders/live`) : Promise.reject(new Error("No resolved account"))),
    },
    {
      name: "market_metrics",
      method: "GET",
      path: `/market-metrics?symbols=${marketSymbols}`,
      fn: () => client.apiGet("/market-metrics", { symbols: marketSymbols }),
    },
    {
      name: "earnings_reports_symbol",
      method: "GET",
      path: `/market-metrics/historic-corporate-events/earnings-reports/${encodeURIComponent(symbol)}`,
      fn: () => client.apiGet(`/market-metrics/historic-corporate-events/earnings-reports/${encodeURIComponent(symbol)}`),
    },
    {
      name: "dividends_symbol",
      method: "GET",
      path: `/market-metrics/historic-corporate-events/dividends/${encodeURIComponent(symbol)}`,
      fn: () => client.apiGet(`/market-metrics/historic-corporate-events/dividends/${encodeURIComponent(symbol)}`),
    },
    {
      name: "equity_session_current",
      method: "GET",
      path: "/market-time/equities/sessions/current",
      fn: () => client.apiGet("/market-time/equities/sessions/current"),
    },
    {
      name: "equity_session_next",
      method: "GET",
      path: "/market-time/equities/sessions/next",
      fn: () => client.apiGet("/market-time/equities/sessions/next"),
    },
    {
      name: "equity_session_previous",
      method: "GET",
      path: `/market-time/equities/sessions/previous?date=${fromDate}`,
      fn: () => client.apiGet("/market-time/equities/sessions/previous", { date: fromDate }),
    },
    {
      name: "equity_sessions_range",
      method: "GET",
      path: `/market-time/sessions?instrument-collection=Equity&from-date=${fromDate}&to-date=${toDate}`,
      fn: () =>
        client.apiGet("/market-time/sessions", {
          "instrument-collection": "Equity",
          "from-date": fromDate,
          "to-date": toDate,
        }),
    },
    {
      name: "equity_holidays",
      method: "GET",
      path: "/market-time/equities/holidays",
      fn: () => client.apiGet("/market-time/equities/holidays"),
    },
    {
      name: "api_quote_tokens",
      method: "GET",
      path: "/api-quote-tokens",
      fn: () => client.apiGet("/api-quote-tokens"),
    },
  ];

  const results = await Promise.all(
    calls.map((call) =>
      runPlaygroundFetch({
        client,
        name: call.name,
        method: call.method,
        path: call.path,
        fn: call.fn,
      })
    )
  );

  const okCount = results.filter((row) => row.ok).length;
  const failedCount = results.length - okCount;
  return res.json({
    ok: failedCount === 0,
    generated_at: generatedAt,
    symbol,
    selected_account_number: accountNumber,
    summary: {
      total: results.length,
      ok: okCount,
      failed: failedCount,
    },
    results,
  });
}

app.post("/api/playground/tastytrade", handleApiPlayground);
app.get("/api/playground/tastytrade", handleApiPlayground);

app.get("/api/report", async (req, res) => {
  const mode = normalizeMode(req.query.mode);
  if (mode === "demo") {
    const demoReport = buildDemoReport();
    lastDemoReport = demoReport;
    return res.json(demoReport);
  }
  if (isIdleModeActive()) {
    const state = getAppActiveWindowState();
    const idleReport = buildIdleModeReport(
      lastGoodLiveReport,
      `Idle mode active outside ${state.startLabel}-${state.endLabel} ${state.timezone}.`
    );
    return res.status(200).json(idleReport);
  }

  try {
    const { report, meta } = await computeLiveReport();
    const sectionErrors = Object.values(meta?.section_errors || {}).filter(Boolean);
    const fetchState = meta?.fetch_state || (report?.partial ? "PARTIAL" : "OK");
    const contract = withDashboardContract(report, {
      mode: "live",
      fetchState,
      errors: sectionErrors,
    });
    const previousLiveReport = lastGoodLiveReport;
    if (String(fetchState).toUpperCase() === "FAILED") {
      lastError = contract.errors?.[0] || "Live data unavailable";
    } else {
      void maybeSendRedTransitionEmails(previousLiveReport, contract, "api-report");
      void maybeSendCloseWinnerEmails(previousLiveReport, contract, "api-report");
      void maybeSendPortfolioThresholdEmails(previousLiveReport, contract, "api-report");
      void maybeSendPremiumCollectionEmails(previousLiveReport, contract, "api-report");
      void maybeSendPremiumExpansionRiskEmails(previousLiveReport, contract, "api-report");
      void maybeSendUnifiedStrangleAdjustmentEmails(previousLiveReport, contract, "api-report");
      lastGoodLiveReport = contract;
      lastError = "";
    }
    return res.json(contract);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    const normalized = normalizeAuthError(message);
    lastError = normalized;
    const failed = makeUnknownBaseReport("live", normalized);
    if (lastGoodLiveReport?.report_version) {
      failed.report_version = lastGoodLiveReport.report_version;
      failed.bundle_id = lastGoodLiveReport.bundle_id || null;
    }
    return res.status(200).json(failed);
  }
});

app.get("/api/market/daily-changes", async (req, res) => {
  const mode = normalizeMode(req.query.mode);
  const symbols = parseMarketTapeSymbols(req.query.symbols);
  const now = new Date();
  if (mode === "live" && isIdleModeActive(now)) {
    const state = getAppActiveWindowState(now);
    const idlePayload = {
      asOf: now.toISOString(),
      source: "idle",
      ttlSeconds: 60,
      window: {
        timezone: state.timezone,
        start: state.startLabel,
        end: state.endLabel,
      },
      items: symbols.map((symbol) => ({
        symbol,
        label: marketTapeLabel(symbol),
        name: marketTapeName(symbol),
        last: null,
        priorClose: null,
        pctChange: null,
        source: "idle",
        status: "idle",
        stale: true,
        updatedAt: now.toISOString(),
      })),
    };
    return res.status(200).json(idlePayload);
  }
  const ttlSeconds = marketTapeTtlSeconds(now);
  const cacheKey = `${mode}:${symbols.join(",")}`;
  if (
    marketTapeCache.payload &&
    marketTapeCache.key === cacheKey &&
    Date.now() < marketTapeCache.expiresAtMs
  ) {
    return res.json(marketTapeCache.payload);
  }

  try {
    const payload =
      mode === "demo"
        ? buildDemoMarketTapePayload(symbols, ttlSeconds)
        : await buildLiveMarketTapePayload(symbols, ttlSeconds);
    marketTapeCache = {
      key: cacheKey,
      payload,
      ttlSeconds,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    };
    return res.json(payload);
  } catch (error) {
    const message = normalizeAuthError(error instanceof Error ? error.message : String(error));
    const failed = {
      asOf: new Date().toISOString(),
      source: mode,
      ttlSeconds,
      items: symbols.map((symbol) => ({
        symbol,
        label: marketTapeLabel(symbol),
        name: marketTapeName(symbol),
        last: null,
        priorClose: null,
        pctChange: null,
        source: mode,
        status: "unavailable",
        stale: true,
        updatedAt: null,
      })),
      error: message,
    };
    return res.status(200).json(failed);
  }
});

app.get("/api/market/signals", async (req, res) => {
  const mode = normalizeMode(req.query.mode);
  const filters = parseRecommendationFilters(req);
  try {
    const payload = await generateRecommendationsForMode(mode, filters);
    return res.json({
      generated_at: payload.generated_at || new Date().toISOString(),
      mode,
      data_source: payload.data_source || mode.toUpperCase(),
      fetch_state: payload.fetch_state || "OK",
      ivr_method: payload.ivr_method || "rank",
      filters: payload.filters || filters,
      market_context: payload.market_context || {},
      universe: payload.universe || [],
      signals: payload.signals || [],
      rejections: payload.rejections || [],
      stale: Boolean(payload.stale),
      errors: payload.errors || [],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const normalized = normalizeAuthError(message);
    return res.status(200).json({
      generated_at: new Date().toISOString(),
      mode,
      data_source: mode.toUpperCase(),
      fetch_state: "FAILED",
      filters,
      market_context: {},
      universe: [],
      signals: [],
      rejections: [],
      stale: true,
      errors: [normalized],
    });
  }
});

app.get("/api/volatility-breadth", async (req, res) => {
  const mode = normalizeMode(req.query.mode);
  const filters = parseVolatilityBreadthFilters(req);
  if (mode === "live" && isIdleModeActive()) {
    const state = getAppActiveWindowState();
    return res.status(200).json({
      generated_at: new Date().toISOString(),
      data_source: "IDLE",
      metadata: {
        universe: "monitored",
        tier: filters.tier,
        include_c_tier: filters.include_c_tier,
        hide_earnings: filters.hide_earnings,
        group_filter: filters.group,
        order_mode: filters.order_mode,
        count: 0,
      },
      summary: {
        regime: "IDLE",
        event_state: "NONE",
        expansion_pct: 0,
        contraction_pct: 0,
        neutral_pct: 1,
        expansion_count: 0,
        contraction_count: 0,
        intensity: 0,
        vix_change_1d_pct: null,
        spy_change_1d_pct: null,
      },
      group_summaries: [],
      tiles: [],
      footer: `Idle mode active outside ${state.startLabel}-${state.endLabel} ${state.timezone}.`,
      errors: [],
    });
  }
  try {
    if (mode === "demo") {
      const payload = await recommendationsService.generateVolatilityBreadth({
        mode: "demo",
        filters,
        force: filters.force,
      });
      return res.json(payload);
    }
    const client = new TastytradeClient();
    await client.authenticate();
    const payload = await recommendationsService.generateVolatilityBreadth({
      mode: "live",
      client,
      filters,
      force: filters.force,
    });
    return res.json(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return res.status(200).json({
      generated_at: new Date().toISOString(),
      data_source: mode.toUpperCase(),
      metadata: {
        universe: "monitored",
        tier: filters.tier,
        include_c_tier: filters.include_c_tier,
        hide_earnings: filters.hide_earnings,
        group_filter: filters.group,
        order_mode: filters.order_mode,
        count: 0,
      },
      summary: {
        regime: "NORMAL",
        event_state: "NONE",
        expansion_pct: 0,
        contraction_pct: 0,
        neutral_pct: 1,
        expansion_count: 0,
        contraction_count: 0,
        intensity: 0,
        vix_change_1d_pct: null,
        spy_change_1d_pct: null,
      },
      group_summaries: [],
      tiles: [],
      footer: "Breadth is quiet. No need to force trades.",
      errors: [normalizeAuthError(message)],
    });
  }
});

app.post("/api/recommendations/generate", async (req, res) => {
  const mode = normalizeMode(req.query.mode || req.body?.mode);
  const filters = parseRecommendationFilters(req);
  try {
    const payload = await generateRecommendationsForMode(mode, filters, { force: true });
    return res.json(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const normalized = normalizeAuthError(message);
    return res.status(200).json(buildRecommendationFailure({
      mode,
      filters,
      reason: normalized,
      fetchState: "FAILED",
      errors: [normalized],
    }));
  }
});

app.get("/api/recommendations/latest", async (req, res) => {
  const mode = normalizeMode(req.query.mode);
  const filters = parseRecommendationFilters(req);
  try {
    if (mode === "demo") {
      const payload = await recommendationsService.generate({
        mode: "demo",
        filters,
      });
      return res.json(payload);
    }
    const payload = await generateRecommendationsForMode("live", filters);
    return res.json(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const normalized = normalizeAuthError(message);
    return res.status(200).json(buildRecommendationFailure({
      mode,
      filters,
      reason: normalized,
      fetchState: "FAILED",
      errors: [normalized],
    }));
  }
});

app.get("/api/recommendations/history", (req, res) => {
  const mode = normalizeMode(req.query.mode);
  const days = Number(req.query.days || 30);
  const rows = recommendationsService.history(days);
  const filtered =
    mode === "live"
      ? rows.filter((row) => String(row?.data_source || "").toUpperCase() === "LIVE")
      : mode === "demo"
        ? rows.filter((row) => String(row?.data_source || "").toUpperCase() === "DEMO")
        : rows;
  res.json({
    mode,
    days: Number.isFinite(days) ? days : 30,
    count: filtered.length,
    items: filtered,
  });
});

app.post("/api/recommendations/feedback", (req, res) => {
  const entry = recommendationsService.feedback(req.body || {});
  res.json({ ok: true, entry });
});

app.get("/api/recommendations/why-not", (req, res) => {
  const symbol = String(req.query.symbol || "").toUpperCase().trim();
  if (!symbol) {
    return res.status(400).json({ ok: false, error: "symbol_required" });
  }
  const result = recommendationsService.whyNotRecommended(symbol);
  if (!result) {
    return res.status(404).json({ ok: false, error: "no_recommendation_history", symbol });
  }
  return res.json({ ok: true, ...result });
});

app.get("/api/debug/connection", async (_req, res) => {
  const probes = [];
  try {
    const client = new TastytradeClient();
    const urls = [
      "https://api.tastytrade.com/sessions/validate",
      "https://api.tastyworks.com/oauth/token",
    ];
    for (const url of urls) {
      try {
        const result = await client.request(url, { method: "GET", headers: { Accept: "application/json" } });
        probes.push({ url, status: result.status, ok: result.status > 0 });
      } catch (error) {
        probes.push({ url, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  } catch {
    // no-op
  }

  res.json({
    source: lastError ? "live_failed" : "live",
    last_error: lastError || null,
    stream_connected: streamActive,
    stream_last_tick_at: streamLastTickAt,
    probes,
    now: new Date().toISOString(),
  });
});

app.get("/api/watchlists", async (_req, res) => {
  try {
    const client = new TastytradeClient();
    await client.authenticate();
    const [watchlists, publicWatchlists] = await Promise.all([
      client.getWatchlists(),
      client.getPublicWatchlists(),
    ]);
    res.json({
      watchlists,
      public_watchlists: publicWatchlists,
      now: new Date().toISOString(),
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/quote-alerts", async (_req, res) => {
  try {
    const client = new TastytradeClient();
    await client.authenticate();
    const alerts = await client.getQuoteAlerts();
    res.json({ alerts, now: new Date().toISOString() });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/monitor-set/sync", async (_req, res) => {
  try {
    const client = new TastytradeClient();
    await client.authenticate();
    const riskySymbols = [
      ...new Set(
        (lastGoodLiveReport?.portfolio?.alerts || [])
          .filter((a) => ["ACT_NOW", "PREPARE"].includes(String(a.tier || "")))
          .flatMap((a) => a.affected_symbols || (a.symbol ? [a.symbol] : []))
          .filter(Boolean)
      ),
    ];
    const existing = await client.getWatchlists();
    const found = existing.find((w) => String(w.name || "").toLowerCase() === MONITOR_WATCHLIST_NAME.toLowerCase());
    const body = {
      name: MONITOR_WATCHLIST_NAME,
      "order-index": Number(found?.["order-index"] || 0),
      "group-name": found?.["group-name"] || "Custom",
      "watchlist-entries": riskySymbols.map((symbol) => ({ symbol })),
    };
    if (found) {
      await client.updateWatchlist(found.name || MONITOR_WATCHLIST_NAME, body);
    } else {
      await client.createWatchlist(body);
    }
    res.json({ watchlist: MONITOR_WATCHLIST_NAME, symbols: riskySymbols, synced_at: new Date().toISOString() });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/quote-alerts/promote", async (req, res) => {
  try {
    const client = new TastytradeClient();
    await client.authenticate();
    const sourceItems = Array.isArray(req.body?.items)
      ? req.body.items
      : lastGoodLiveReport?.portfolio?.alerts || [];
    const created = [];
    for (const item of sourceItems) {
      const symbols = item.affected_symbols?.length ? item.affected_symbols : item.symbol ? [item.symbol] : [];
      for (const symbol of symbols) {
        const threshold = String(req.body?.threshold ?? "0");
        const payload = {
          symbol,
          "dx-symbol": symbol,
          "instrument-type": "Equity",
          field: "Last",
          operator: ">",
          threshold,
          "threshold-numeric": threshold,
          "expires-at": req.body?.expires_at || new Date(Date.now() + 1000 * 60 * 60 * 24 * 7).toISOString(),
        };
        try {
          const alert = await client.createQuoteAlert(payload);
          created.push({ symbol, alert });
        } catch (error) {
          created.push({ symbol, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    res.json({ created_count: created.length, results: created, promoted_at: new Date().toISOString() });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/stream/report", async (req, res) => {
  const mode = normalizeMode(req.query.mode);
  const idleState = getAppActiveWindowState();
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const send = (payload, event = "report") => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  const initialReport =
    mode === "demo"
      ? lastDemoReport || buildDemoReport()
      : isIdleModeActive()
        ? buildIdleModeReport(lastGoodLiveReport, `Idle mode active outside ${idleState.startLabel}-${idleState.endLabel} ${idleState.timezone}.`)
        : lastGoodLiveReport || makeUnknownBaseReport("live", lastError || "Live data not loaded yet.");
  if (initialReport) {
    send(
      {
        report_version: initialReport.report_version || reportVersion,
        bundle_id: initialReport.bundle_id || latestBundleId,
        report: initialReport,
      },
      "report"
    );
  }
  sseClientsByMode[mode].add(send);

  req.on("close", () => {
    sseClientsByMode[mode].delete(send);
  });
});

app.post("/api/pending-orders/refresh", async (req, res) => {
  const mode = normalizeMode(req.query.mode);
  if (mode === "demo") {
    const demo = lastDemoReport || buildDemoReport();
    lastDemoReport = demo;
    return res.json({
      ok: true,
      updated: false,
      pending_count: demo?.pendingOrdersReview?.pendingCount || 0,
      last_pulled: demo?.pendingOrdersReview?.lastPulled || null,
      mode: "demo",
    });
  }
  if (isIdleModeActive()) {
    const state = getAppActiveWindowState();
    return res.json({
      ok: true,
      updated: false,
      pending_count: lastGoodLiveReport?.pendingOrdersReview?.pendingCount || 0,
      last_pulled: lastGoodLiveReport?.pendingOrdersReview?.lastPulled || null,
      mode: "idle",
      message: `Idle mode active outside ${state.startLabel}-${state.endLabel} ${state.timezone}.`,
    });
  }
  try {
    const updated = await refreshPendingOrdersOnly();
    if (!updated) {
      return res.json({
        ok: true,
        updated: false,
        pending_count: lastGoodLiveReport?.pendingOrdersReview?.pendingCount || 0,
        last_pulled: lastGoodLiveReport?.pendingOrdersReview?.lastPulled || null,
        mode: "live",
      });
    }
    return res.json({
      ok: true,
      updated: true,
      pending_count: lastGoodLiveReport?.pendingOrdersReview?.pendingCount || 0,
      last_pulled: lastGoodLiveReport?.pendingOrdersReview?.lastPulled || null,
      mode: "live",
    });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/debug/export/latest", (req, res) => {
  const mode = normalizeMode(req.query.mode);
  const activeReport =
    mode === "demo"
      ? lastDemoReport || buildDemoReport()
      : lastGoodLiveReport || makeUnknownBaseReport("live", lastError || "Live report unavailable");
  res.json({
    evaluation_id: latestEvaluationId || null,
    bundle_id: latestBundleId || null,
    report_version: reportVersion,
    report: activeReport,
    mode,
  });
});

function ivToFraction(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 2 ? n / 100 : n;
}

function parseDate(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toDte(expirationDate) {
  const exp = parseDate(expirationDate);
  if (!exp) return null;
  const now = new Date();
  const ms = exp.setHours(0, 0, 0, 0) - now.setHours(0, 0, 0, 0);
  return Math.max(0, Math.ceil(ms / (1000 * 60 * 60 * 24)));
}

function firstFinite(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function daysUntil(dateText) {
  if (!dateText) return null;
  const d = new Date(dateText);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  const ms = d.setHours(0, 0, 0, 0) - now.setHours(0, 0, 0, 0);
  return Math.ceil(ms / (1000 * 60 * 60 * 24));
}

function toYmd(value) {
  const d = new Date(value || "");
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function addDaysYmd(ymd, days) {
  const base = new Date(`${ymd}T00:00:00.000Z`);
  if (Number.isNaN(base.getTime())) return null;
  base.setUTCDate(base.getUTCDate() + Number(days || 0));
  return base.toISOString().slice(0, 10);
}

function normalizeSessionDate(row) {
  return (
    toYmd(row?.["session-date"]) ||
    toYmd(row?.session_date) ||
    toYmd(row?.["open-at"]) ||
    toYmd(row?.open_at) ||
    toYmd(row?.["start-at"]) ||
    toYmd(row?.start_at) ||
    null
  );
}

function buildSessionCalendar(sessionRows = [], holidayRows = [], today = new Date()) {
  const holidaySet = new Set();
  for (const row of holidayRows || []) {
    const holidays = row?.["market-holidays"] || row?.market_holidays || {};
    for (const key of Object.keys(holidays || {})) {
      const ymd = toYmd(key);
      if (ymd) holidaySet.add(ymd);
    }
  }
  const set = new Set();
  for (const row of sessionRows || []) {
    const ymd = normalizeSessionDate(row);
    if (!ymd || holidaySet.has(ymd)) continue;
    set.add(ymd);
  }
  const sessionDates = [...set].sort();
  return {
    as_of: toYmd(today),
    session_dates: sessionDates,
    session_set: set,
    holiday_set: holidaySet,
  };
}

function tradingDaysBetween(sessionCalendar, fromDate, toDate) {
  if (!sessionCalendar || !Array.isArray(sessionCalendar.session_dates)) return null;
  const fromYmd = toYmd(fromDate);
  const toYmdValue = toYmd(toDate);
  if (!fromYmd || !toYmdValue) return null;
  if (toYmdValue < fromYmd) return null;
  let count = 0;
  for (const ymd of sessionCalendar.session_dates) {
    if (ymd > fromYmd && ymd <= toYmdValue) count += 1;
  }
  return count;
}

function getNearestFutureDays(rows, field) {
  const days = (rows || [])
    .map((row) => daysUntil(row?.[field]))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  return days.length ? days[0] : null;
}

function expectedEarningsDateFromMetric(metric = {}) {
  return (
    metric?.earnings?.["expected-report-date"] ||
    metric?.earnings?.expected_report_date ||
    metric?.["earnings-expected-report-date"] ||
    metric?.earnings_expected_report_date ||
    null
  );
}

function nearestFutureDaysFromMetric(metric = {}) {
  const expectedReportDate = expectedEarningsDateFromMetric(metric);
  const days = daysUntil(expectedReportDate);
  return Number.isFinite(days) && days >= 0 ? days : null;
}

function isShortCallPosition(position) {
  const qty = Number(position?.quantity || 0);
  const symbol = String(position?.symbol || "").toUpperCase();
  return qty < 0 && /C\d/.test(symbol);
}

function sessionIsOpen(currentSession) {
  if (!currentSession || typeof currentSession !== "object") return null;
  const state = String(currentSession.state || "").toUpperCase();
  if (state.includes("OPEN")) return true;
  if (state.includes("CLOSED")) return false;
  const now = Date.now();
  const openAt = Date.parse(currentSession["open-at"] || "");
  const closeAt = Date.parse(currentSession["close-at-ext"] || currentSession["close-at"] || "");
  if (Number.isFinite(openAt) && Number.isFinite(closeAt)) {
    return now >= openAt && now <= closeAt;
  }
  return null;
}

function positionIdFromRaw(position) {
  const symbol = String(
    position["underlying-symbol"] || position.underlying_symbol || position.symbol || "UNKNOWN"
  ).toUpperCase();
  const exp = position["expires-at"] || position.expiration_date || position["expiration-date"] || "NA";
  const type = String(position["instrument-type"] || position.instrument_type || "option").toLowerCase().includes("option")
    ? "option"
    : String(position["instrument-type"] || position.instrument_type || "").toLowerCase().includes("future")
      ? "future"
      : "equity";
  const qty = Number(position.quantity || 0);
  const dte = toDte(position["expiration-date"] || position["expires-at"] || position.expiration_date);
  return `${symbol}-${exp}-${type}-${qty}-dte${dte ?? "NA"}`;
}

function buildPositionIndex(positions) {
  const map = new Map();
  for (const position of positions || []) {
    map.set(positionIdFromRaw(position), position);
  }
  return map;
}

function buildMarginUsageBySymbol(marginReport) {
  const groups = Array.isArray(marginReport?.groups) ? marginReport.groups : [];
  const bySymbol = new Map();
  for (const group of groups) {
    const symbol = String(
      group?.["underlying-symbol"] ||
      group?.underlying_symbol ||
      group?.code ||
      group?.description ||
      ""
    ).toUpperCase().trim();
    if (!symbol) continue;
    const marginRequirement = firstFinite(group?.["margin-requirement"], group?.margin_requirement);
    const buyingPower = firstFinite(group?.["buying-power"], group?.buying_power);
    const existing = bySymbol.get(symbol) || {
      symbol,
      margin_requirement_usd: 0,
      buying_power_usd: 0,
    };
    if (Number.isFinite(marginRequirement)) {
      existing.margin_requirement_usd += Math.abs(marginRequirement);
    }
    if (Number.isFinite(buyingPower)) {
      existing.buying_power_usd += Math.abs(buyingPower);
    }
    bySymbol.set(symbol, existing);
  }
  const summedMarginRequirement = [...bySymbol.values()].reduce(
    (sum, row) => sum + (Number.isFinite(row.margin_requirement_usd) ? row.margin_requirement_usd : 0),
    0
  );
  const summedBuyingPower = [...bySymbol.values()].reduce(
    (sum, row) => sum + (Number.isFinite(row.buying_power_usd) ? row.buying_power_usd : 0),
    0
  );
  return {
    bySymbol,
    total_margin_requirement_usd: firstFinite(
      marginReport?.["margin-requirement"],
      marginReport?.margin_requirement,
      summedMarginRequirement
    ),
    total_buying_power_usd: firstFinite(summedBuyingPower),
  };
}

function normalizeInstrumentSymbol(value) {
  return String(value || "").toUpperCase().replace(/\s+/g, " ").trim();
}

function buildMarginUsageByInstrument(marginReport) {
  const byInstrument = new Map();
  const symbolGroups = Array.isArray(marginReport?.groups) ? marginReport.groups : [];
  for (const symbolGroup of symbolGroups) {
    const strategyGroups = Array.isArray(symbolGroup?.groups) ? symbolGroup.groups : [];
    for (const strategyGroup of strategyGroups) {
      const entries = Array.isArray(strategyGroup?.["position-entries"])
        ? strategyGroup["position-entries"]
        : Array.isArray(strategyGroup?.position_entries)
          ? strategyGroup.position_entries
          : [];
      if (!entries.length) continue;
      const buyingPower = firstFinite(strategyGroup?.["buying-power"], strategyGroup?.buying_power);
      const marginRequirement = firstFinite(strategyGroup?.["margin-requirement"], strategyGroup?.margin_requirement);
      const bpShare = Number.isFinite(buyingPower) ? Math.abs(buyingPower) / entries.length : null;
      const mrShare = Number.isFinite(marginRequirement) ? Math.abs(marginRequirement) / entries.length : null;
      for (const entry of entries) {
        const key = normalizeInstrumentSymbol(entry?.["instrument-symbol"] || entry?.instrument_symbol);
        if (!key) continue;
        const current = byInstrument.get(key) || {
          instrument_symbol: key,
          buying_power_usd: 0,
          margin_requirement_usd: 0,
        };
        if (Number.isFinite(bpShare)) current.buying_power_usd += bpShare;
        if (Number.isFinite(mrShare)) current.margin_requirement_usd += mrShare;
        byInstrument.set(key, current);
      }
    }
  }
  return byInstrument;
}

function enrichPositionsWithMarginUsage(positions, marginReport, balances = {}) {
  const list = Array.isArray(positions) ? positions : [];
  if (!list.length || !marginReport) return list;
  const usageBySymbol = buildMarginUsageBySymbol(marginReport);
  const usageByInstrument = buildMarginUsageByInstrument(marginReport);
  const optionBpUsed = firstFinite(
    balances?.["used-derivative-buying-power"],
    balances?.used_derivative_buying_power,
    usageBySymbol.total_buying_power_usd,
    usageBySymbol.total_margin_requirement_usd
  );

  return list.map((position) => {
    const symbol = String(
      position?.["underlying-symbol"] ||
      position?.underlying_symbol ||
      position?.symbol ||
      ""
    ).toUpperCase().trim();
    const symbolUsage = usageBySymbol.bySymbol.get(symbol);
    const instrumentKey = normalizeInstrumentSymbol(position?.symbol || "");
    const instrumentUsage = usageByInstrument.get(instrumentKey);

    const bprUsd = firstFinite(
      position?.bpr_usd,
      position?.["bpr-usd"],
      instrumentUsage?.buying_power_usd,
      instrumentUsage?.margin_requirement_usd,
      symbolUsage?.buying_power_usd,
      symbolUsage?.margin_requirement_usd
    );
    const marginRequirementUsd = firstFinite(
      position?.margin_requirement_usd,
      instrumentUsage?.margin_requirement_usd,
      symbolUsage?.margin_requirement_usd
    );
    const buyingPowerUsd = firstFinite(
      position?.buying_power_usd,
      instrumentUsage?.buying_power_usd,
      symbolUsage?.buying_power_usd
    );
    const bprPct = Number.isFinite(optionBpUsed) && optionBpUsed > 0 && Number.isFinite(bprUsd)
      ? bprUsd / optionBpUsed
      : null;

    return {
      ...position,
      bpr_usd: Number.isFinite(bprUsd) ? Number(bprUsd.toFixed(2)) : position?.bpr_usd ?? null,
      margin_requirement_usd: Number.isFinite(marginRequirementUsd)
        ? Number(marginRequirementUsd.toFixed(2))
        : position?.margin_requirement_usd ?? null,
      buying_power_usd: Number.isFinite(buyingPowerUsd)
        ? Number(buyingPowerUsd.toFixed(2))
        : position?.buying_power_usd ?? null,
      bpr_pct_of_option_bp_used: Number.isFinite(bprPct)
        ? Number(bprPct.toFixed(4))
        : position?.bpr_pct_of_option_bp_used ?? null,
    };
  });
}

function applyMarginUsageToReport(report, marginReport) {
  if (!report || !marginReport) return;
  const usage = buildMarginUsageBySymbol(marginReport);
  if (!usage.bySymbol.size) return;

  const optionBpUsed = firstFinite(
    report?.account?.option_bp_used_usd,
    report?.account?.bpr_used_usd,
    usage.total_margin_requirement_usd,
    usage.total_buying_power_usd
  );
  if (Number.isFinite(optionBpUsed)) {
    report.account.option_bp_used_usd = Number(optionBpUsed.toFixed(2));
  }
  const denominator =
    Number.isFinite(optionBpUsed) && optionBpUsed > 0
      ? optionBpUsed
      : Number.isFinite(usage.total_margin_requirement_usd) && usage.total_margin_requirement_usd > 0
        ? usage.total_margin_requirement_usd
        : Number.isFinite(usage.total_buying_power_usd) && usage.total_buying_power_usd > 0
          ? usage.total_buying_power_usd
          : null;

  for (const ticker of report?.tickers || []) {
    const symbol = String(ticker?.symbol || "").toUpperCase().trim();
    if (!symbol) continue;
    const symbolUsage = usage.bySymbol.get(symbol);
    if (!symbolUsage) continue;

    const tickerBprUsd = firstFinite(
      symbolUsage.buying_power_usd,
      symbolUsage.margin_requirement_usd,
      ticker?.ticker_bpr_usd
    );
    const tickerBprPct =
      Number.isFinite(denominator) && denominator > 0 && Number.isFinite(tickerBprUsd)
        ? tickerBprUsd / denominator
        : null;

    if (Number.isFinite(tickerBprUsd)) {
      ticker.ticker_bpr_usd = Number(tickerBprUsd.toFixed(2));
      ticker.ticker_buying_power_usd = Number(symbolUsage.buying_power_usd.toFixed(2));
      ticker.ticker_margin_requirement_usd = Number(symbolUsage.margin_requirement_usd.toFixed(2));
    }
    if (Number.isFinite(tickerBprPct)) {
      ticker.ticker_bpr_pct_of_option_bp_used = Number(tickerBprPct.toFixed(4));
    }
    for (const position of ticker?.positions || []) {
      if (Number.isFinite(tickerBprUsd)) {
        position.bpr_usd = Number(tickerBprUsd.toFixed(2));
        position.buying_power_usd = Number(symbolUsage.buying_power_usd.toFixed(2));
        position.margin_requirement_usd = Number(symbolUsage.margin_requirement_usd.toFixed(2));
      }
      if (Number.isFinite(tickerBprPct)) {
        position.bpr_pct_of_option_bp_used = Number(tickerBprPct.toFixed(4));
      }
    }
  }
}

async function buildEventsBySymbol(client, symbols, metricsBySymbol = new Map(), sessionCalendar = null) {
  const out = new Map();
  await Promise.all(
    symbols.map(async (symbol) => {
      const metric = metricsBySymbol.get(symbol) || {};
      const expectedReportDate = toYmd(expectedEarningsDateFromMetric(metric));
      const tradingDaysToEarnings = tradingDaysBetween(sessionCalendar, new Date(), expectedReportDate);
      const metricDays = nearestFutureDaysFromMetric(metric);
      const daysToEarnings = Number.isFinite(tradingDaysToEarnings) ? tradingDaysToEarnings : metricDays;
      try {
        const [dividendRows] = await Promise.all([
          client.getDividends(symbol),
        ]);
        out.set(symbol, {
          // Use market-metrics earnings expected-report-date as source of truth.
          earnings_expected_report_date: expectedReportDate,
          days_to_earnings_api: daysToEarnings,
          days_to_dividend_api: getNearestFutureDays(dividendRows, "occurred-date"),
        });
      } catch {
        out.set(symbol, {
          earnings_expected_report_date: expectedReportDate,
          days_to_earnings_api: daysToEarnings,
          days_to_dividend_api: null,
        });
      }
    })
  );
  return out;
}

function parseOptionSymbol(symbolText) {
  const compact = String(symbolText || "").toUpperCase().replace(/\s+/g, "");
  const match = compact.match(/^([A-Z./]{1,8})(\d{6})([CP])(\d{8})$/);
  if (!match) return null;
  const [, root, yymmdd, cp, strikeRaw] = match;
  const yy = Number(yymmdd.slice(0, 2));
  const mm = yymmdd.slice(2, 4);
  const dd = yymmdd.slice(4, 6);
  const year = 2000 + yy;
  const strike = Number(strikeRaw) / 1000;
  if (!Number.isFinite(strike) || strike <= 0) return null;
  return {
    root,
    expirationDate: `${year}-${mm}-${dd}`,
    isCall: cp === "C",
    strike,
  };
}

function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1 / (1 + p * absX);
  const y = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX));
  return sign * y;
}

function normalCdf(x) {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

function normalPdf(x) {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

function resolvePositionSide(position) {
  const direction = String(position?.["quantity-direction"] || position?.quantity_direction || "").toLowerCase();
  if (direction === "short") return -1;
  if (direction === "long") return 1;
  const qty = Number(position?.quantity || 0);
  return qty < 0 ? -1 : 1;
}

function resolveContracts(position) {
  const qtyRaw = firstFinite(position?.quantity, position?.["quantity"], 0) ?? 0;
  const absContracts = Math.abs(qtyRaw);
  const sideSign = resolvePositionSide(position);
  const signedContracts = absContracts * sideSign;
  return { absContracts, signedContracts };
}

function resolveGreekScale(position) {
  const multiplier = firstFinite(position?.multiplier, position?.["multiplier"], 100) ?? 100;
  const { absContracts, signedContracts } = resolveContracts(position);
  return {
    multiplier,
    absContracts,
    signedContracts,
    scale: signedContracts * multiplier,
  };
}

function deriveGreekRatio(rawValue, explicitRatio, scale) {
  if (Number.isFinite(explicitRatio)) return explicitRatio;
  if (!Number.isFinite(rawValue)) return null;
  if (Math.abs(rawValue) <= 1.5) return rawValue;
  if (Number.isFinite(scale) && Math.abs(scale) > 0) return rawValue / scale;
  return null;
}

function deriveGreekExposure(rawValue, explicitExposure, ratio, scale) {
  if (Number.isFinite(explicitExposure)) return explicitExposure;
  if (Number.isFinite(rawValue) && Math.abs(rawValue) > 1.5) return rawValue;
  if (Number.isFinite(ratio) && Number.isFinite(scale)) return ratio * scale;
  return null;
}

function impliedVolForPosition(metrics, expirationDate) {
  if (!metrics || !expirationDate) return ivToFraction(metrics?.["implied-volatility-index"]);
  const expirations =
    metrics?.["option-expiration-implied-volatilities"] ||
    metrics?.option_expiration_implied_volatilities ||
    [];
  if (Array.isArray(expirations)) {
    const matched = expirations.find((row) => {
      const rowDate = String(row?.["expiration-date"] || row?.expiration_date || "").slice(0, 10);
      return rowDate === expirationDate;
    });
    const byExpiry = ivToFraction(matched?.["implied-volatility"] ?? matched?.implied_volatility);
    if (Number.isFinite(byExpiry) && byExpiry > 0) return byExpiry;
  }
  return ivToFraction(metrics?.["implied-volatility-index"]);
}

function computeBlackScholesGreeks({ underlyingPx, strike, dte, iv, isCall }) {
  if (!Number.isFinite(underlyingPx) || underlyingPx <= 0) return null;
  if (!Number.isFinite(strike) || strike <= 0) return null;
  if (!Number.isFinite(iv) || iv <= 0) return null;
  const t = Math.max(1, Number(dte || 0)) / 365;
  if (!Number.isFinite(t) || t <= 0) return null;
  const sqrtT = Math.sqrt(t);
  const sigmaSqrtT = iv * sqrtT;
  if (!Number.isFinite(sigmaSqrtT) || sigmaSqrtT <= 0) return null;
  const r = Number.isFinite(Number(process.env.RISK_FREE_RATE)) ? Number(process.env.RISK_FREE_RATE) : 0.045;
  const d1 =
    (Math.log(underlyingPx / strike) + (r + 0.5 * iv * iv) * t) / sigmaSqrtT;
  const d2 = d1 - sigmaSqrtT;
  const nd1 = normalPdf(d1);
  const cdfD1 = normalCdf(d1);
  const cdfD2 = normalCdf(d2);
  const cdfNegD1 = normalCdf(-d1);
  const cdfNegD2 = normalCdf(-d2);
  const baseDelta = isCall ? cdfD1 : cdfD1 - 1;
  const thetaPerYear = isCall
    ? (-(underlyingPx * nd1 * iv) / (2 * sqrtT)) - (r * strike * Math.exp(-r * t) * cdfD2)
    : (-(underlyingPx * nd1 * iv) / (2 * sqrtT)) + (r * strike * Math.exp(-r * t) * cdfNegD2);
  const gammaPerShare = nd1 / (underlyingPx * sigmaSqrtT);
  return {
    deltaRatio: baseDelta,
    thetaRatio: thetaPerYear / 365,
    gammaRatio: gammaPerShare,
    shortStrikeAbsDeltaMax: Math.abs(baseDelta),
    touchProbability: Math.min(1, Math.abs(baseDelta) * 2),
  };
}

function enrichPositionsWithEventData(positions, eventsBySymbol, sessionCalendar = null) {
  return (positions || []).map((position) => {
    const symbol = String(position["underlying-symbol"] || position.underlying_symbol || position.symbol || "").toUpperCase();
    if (!symbol) return position;
    const eventData = eventsBySymbol.get(symbol) || {};
    const optionExpiryDate = toYmd(position["expiration-date"] || position["expires-at"] || position.expiration_date);
    const earningsDate = toYmd(eventData.earnings_expected_report_date);
    const todayYmd = toYmd(new Date());
    const earningsBeforeExpiry = Boolean(
      earningsDate &&
      optionExpiryDate &&
      todayYmd &&
      earningsDate >= todayYmd &&
      earningsDate <= optionExpiryDate
    );
    const tradingDaysToEarnings = tradingDaysBetween(sessionCalendar, new Date(), earningsDate);
    const fallbackDaysToEarnings = Number.isFinite(Number(eventData.days_to_earnings_api))
      ? Number(eventData.days_to_earnings_api)
      : null;
    const daysToEarningsRaw = Number.isFinite(tradingDaysToEarnings)
      ? tradingDaysToEarnings
      : fallbackDaysToEarnings;
    const daysToEarnings = earningsBeforeExpiry && Number.isFinite(daysToEarningsRaw)
      ? daysToEarningsRaw
      : null;
    const daysToDividend = Number.isFinite(Number(eventData.days_to_dividend_api))
      ? Number(eventData.days_to_dividend_api)
      : null;
    const exDivRisk = Number.isFinite(daysToDividend) && daysToDividend <= 3 && isShortCallPosition(position);
    return {
      ...position,
      earnings_expected_report_date: earningsDate,
      option_expiry_date: optionExpiryDate,
      has_earnings_before_expiry: earningsBeforeExpiry,
      days_to_earnings: daysToEarnings,
      days_to_dividend: daysToDividend,
      ex_div_assignment_risk: exDivRisk || Boolean(position.ex_div_assignment_risk),
    };
  });
}

function toIso(value) {
  const d = new Date(value || "");
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function deriveSessionContext(currentSession, nextSession) {
  const isOpen = sessionIsOpen(currentSession);
  const nextOpenAt =
    toIso(nextSession?.["open-at"]) ||
    toIso(currentSession?.["next-session"]?.["open-at"]) ||
    null;
  return {
    is_open: isOpen,
    current: currentSession || null,
    next: nextSession || currentSession?.["next-session"] || null,
    next_actionable_session_at: nextOpenAt,
  };
}

function inferActionType(action) {
  const a = String(action || "").toLowerCase();
  if (a.includes("reduce") || a.includes("close") || a.includes("freeze") || a.includes("rebalance")) return "risk_reducing";
  if (a.includes("scan") || a.includes("add") || a.includes("increase")) return "risk_increasing";
  return "neutral";
}

function buildDryRunOrder(actionItem, position) {
  if (!position || !actionItem?.position_id) return null;
  const qty = Math.abs(Number(position.quantity || 0));
  if (!qty) return null;
  const instrumentType = String(position["instrument-type"] || position.instrument_type || "Equity Option");
  const action = Number(position.quantity || 0) < 0 ? "Buy to Close" : "Sell to Close";
  const underlying = String(position["underlying-symbol"] || position.underlying_symbol || position.symbol || "").toUpperCase();
  return {
    "account-number": actionItem?.account_number || "",
    "underlying-symbol": underlying,
    "order-type": "Market",
    "time-in-force": "Day",
    legs: [
      {
        symbol: String(position.symbol || ""),
        "instrument-type": instrumentType,
        quantity: String(qty),
        action,
      },
    ],
  };
}

async function evaluateActionQueueFeasibility(client, report, positionIndex, marginReport, sessionCtx, accountNumber) {
  const out = [];
  for (const item of report?.portfolio?.action_queue || []) {
    const actionType = inferActionType(item.action);
    const deferred = sessionCtx?.is_open === false;
    const position = positionIndex.get(item.position_id || "");
    const dryRunOrder = buildDryRunOrder({ ...item, account_number: accountNumber }, position);
    let feasibility = "unknown";
    let feasibilityReason = "Insufficient data";
    let dryRunErrors = [];
    let symbolMargin = null;

    if (item.symbol) {
      try {
        symbolMargin = await client.getEffectiveMarginRequirement(item.symbol);
      } catch {
        symbolMargin = null;
      }
    }

    if (dryRunOrder) {
      try {
        const dryRun = await client.dryRunMargin(dryRunOrder);
        const errors = dryRun?.errors || [];
        dryRunErrors = Array.isArray(errors) ? errors : [];
        if (dryRunErrors.length) {
          feasibility = "not_feasible";
          feasibilityReason = "Dry-run returned margin validation errors";
        } else {
          feasibility = "feasible";
          feasibilityReason = "Dry-run passed";
        }
      } catch (error) {
        feasibility = actionType === "risk_reducing" ? "likely_feasible" : "unknown";
        feasibilityReason = `Dry-run unavailable: ${error instanceof Error ? error.message : String(error)}`;
      }
    } else if (actionType === "risk_reducing") {
      feasibility = "likely_feasible";
      feasibilityReason = "Risk-reducing action without executable leg payload";
    }

    const maintenanceExcess = firstFinite(
      marginReport?.["maintenance-excess"],
      marginReport?.["maintenance-excess-amount"],
      marginReport?.["excess-liquidity"]
    );
    if (actionType === "risk_increasing" && Number.isFinite(maintenanceExcess) && maintenanceExcess <= 0) {
      feasibility = "not_feasible";
      feasibilityReason = "No maintenance excess for risk-increasing action";
    }

    out.push({
      ...item,
      actionable_now: sessionCtx?.is_open !== false,
      deferred: deferred,
      deferred_reason: deferred ? "Market session closed" : null,
      next_actionable_session_at: deferred ? sessionCtx?.next_actionable_session_at || null : null,
      feasibility,
      feasibility_reason: feasibilityReason,
      dry_run_errors: dryRunErrors,
      effective_margin_requirement: symbolMargin || null,
    });
  }
  return out;
}

function enrichPositionsWithLiveMoves(positions, quotesMap, metricsBySymbol, quoteStream = liveQuoteStream) {
  return positions.map((position) => {
    const underlying = String(
      position["underlying-symbol"] ||
        position.underlying_symbol ||
        position.symbol ||
        ""
    ).toUpperCase();
    if (!underlying) return position;

    const underlyingPx = Number(quotesMap.get(underlying));
    if (!Number.isFinite(underlyingPx) || underlyingPx <= 0) return position;

    const dte =
      toDte(position["expiration-date"] || position["expires-at"] || position.expiration_date) ||
      Number(position["days-to-expiration"] || position.days_to_expiration || 45);
    const metrics = metricsBySymbol.get(underlying) || null;
    const ivFraction = ivToFraction(metrics?.["implied-volatility-index"]);
    const ivx5dChangePct = firstFinite(
      metrics?.["implied-volatility-index-5-day-change"],
      metrics?.implied_volatility_index_5_day_change
    );
    const expectedMove = ivFraction ? underlyingPx * ivFraction * Math.sqrt(Math.max(1, dte) / 365) : null;
    const referencePxRaw =
      Number(position["average-daily-market-close-price"]) ||
      Number(position["close-price"]) ||
      Number(position["average-open-price"]) ||
      Number(position["mark-price"]);
    const referencePx = Number.isFinite(referencePxRaw) && referencePxRaw > 0 ? referencePxRaw : underlyingPx;
    const moveAbs = Math.abs(underlyingPx - referencePx);
    const ratio = expectedMove && expectedMove > 0 ? moveAbs / expectedMove : null;

    const optionMeta = parseOptionSymbol(position.symbol);
    const impliedVol = optionMeta
      ? impliedVolForPosition(metrics, optionMeta.expirationDate)
      : ivFraction;
    const { scale: greekScale } = resolveGreekScale(position);
    const streamerSymbol = String(position["streamer-symbol"] || position.streamer_symbol || "").toUpperCase().trim();
    const streamedGreeks = streamerSymbol
      ? quoteStream?.getQuoteDetails?.(streamerSymbol) || null
      : null;
    const streamDeltaRatio = firstFinite(streamedGreeks?.delta);
    const streamThetaRatio = firstFinite(streamedGreeks?.theta);
    const streamGammaRatio = firstFinite(streamedGreeks?.gamma);
    const streamVegaRatio = firstFinite(streamedGreeks?.vega);
    const streamRhoRatio = firstFinite(streamedGreeks?.rho);
    const streamVolatility = firstFinite(streamedGreeks?.volatility);
    const rawDelta = firstFinite(position.delta, position["delta"]);
    const rawTheta = firstFinite(position.theta, position["theta"]);
    const rawGamma = firstFinite(position.gamma, position["gamma"]);
    const explicitDeltaRatio = firstFinite(position.delta_ratio, position["delta-ratio"]);
    const explicitThetaRatio = firstFinite(position.theta_ratio, position["theta-ratio"]);
    const explicitGammaRatio = firstFinite(position.gamma_ratio, position["gamma-ratio"]);
    const explicitDeltaExposure = firstFinite(position.delta_exposure, position["delta-exposure"]);
    const explicitThetaExposure = firstFinite(position.theta_exposure, position["theta-exposure"]);
    const explicitGammaExposure = firstFinite(position.gamma_exposure, position["gamma-exposure"]);
    const existingDeltaRatio = deriveGreekRatio(rawDelta, explicitDeltaRatio, greekScale);
    const existingThetaRatio = deriveGreekRatio(rawTheta, explicitThetaRatio, greekScale);
    const existingGammaRatio = deriveGreekRatio(rawGamma, explicitGammaRatio, greekScale);
    const syntheticGreeks =
      existingDeltaRatio === null || existingThetaRatio === null || existingGammaRatio === null
        ? computeBlackScholesGreeks({
            underlyingPx,
            strike: optionMeta?.strike,
            dte,
            iv: impliedVol,
            isCall: Boolean(optionMeta?.isCall),
          })
        : null;
    const deltaRatio = firstFinite(streamDeltaRatio, existingDeltaRatio, syntheticGreeks?.deltaRatio);
    const thetaRatio = firstFinite(streamThetaRatio, existingThetaRatio, syntheticGreeks?.thetaRatio);
    const gammaRatio = firstFinite(streamGammaRatio, existingGammaRatio, syntheticGreeks?.gammaRatio);
    const vegaRatio = firstFinite(streamVegaRatio, position.vega_ratio, position["vega-ratio"]);
    const rhoRatio = firstFinite(streamRhoRatio, position.rho_ratio, position["rho-ratio"]);

    const deltaExposure = deriveGreekExposure(rawDelta, explicitDeltaExposure, deltaRatio, greekScale);
    const thetaExposure = deriveGreekExposure(rawTheta, explicitThetaExposure, thetaRatio, greekScale);
    const gammaExposure = deriveGreekExposure(rawGamma, explicitGammaExposure, gammaRatio, greekScale);

    const streamHasAnyGreeks =
      streamDeltaRatio !== null ||
      streamThetaRatio !== null ||
      streamGammaRatio !== null;
    const existingHasCompleteGreeks =
      existingDeltaRatio !== null &&
      existingThetaRatio !== null &&
      existingGammaRatio !== null;

    return {
      ...position,
      live_underlying_price: Number(underlyingPx.toFixed(4)),
      expected_move: expectedMove ? Number(expectedMove.toFixed(4)) : null,
      underlying_move_vs_expected: ratio !== null ? Number(ratio.toFixed(4)) : null,
      ivx_5d_change_pct: ivx5dChangePct !== null ? Number(ivx5dChangePct.toFixed(2)) : null,
      delta: deltaExposure !== null ? Number(deltaExposure.toFixed(4)) : null,
      theta: thetaExposure !== null ? Number(thetaExposure.toFixed(4)) : null,
      gamma: gammaExposure !== null ? Number(gammaExposure.toFixed(6)) : null,
      delta_ratio: deltaRatio !== null ? Number(deltaRatio.toFixed(6)) : null,
      theta_ratio: thetaRatio !== null ? Number(thetaRatio.toFixed(6)) : null,
      gamma_ratio: gammaRatio !== null ? Number(gammaRatio.toFixed(8)) : null,
      vega_ratio: vegaRatio !== null ? Number(vegaRatio.toFixed(6)) : null,
      rho_ratio: rhoRatio !== null ? Number(rhoRatio.toFixed(6)) : null,
      delta_exposure: deltaExposure !== null ? Number(deltaExposure.toFixed(4)) : null,
      theta_exposure: thetaExposure !== null ? Number(thetaExposure.toFixed(4)) : null,
      gamma_exposure: gammaExposure !== null ? Number(gammaExposure.toFixed(6)) : null,
      greeks_volatility: streamVolatility !== null ? Number(streamVolatility.toFixed(6)) : null,
      short_strike_abs_delta_max:
        Number.isFinite(Number(position.short_strike_abs_delta_max))
          ? Number(position.short_strike_abs_delta_max)
          : Number.isFinite(deltaRatio)
            ? Number(Math.abs(deltaRatio).toFixed(4))
            : Number.isFinite(syntheticGreeks?.shortStrikeAbsDeltaMax)
            ? Number(syntheticGreeks.shortStrikeAbsDeltaMax.toFixed(4))
            : null,
      touch_probability:
        Number.isFinite(Number(position.touch_probability))
          ? Number(position.touch_probability)
          : Number.isFinite(deltaRatio)
            ? Number(Math.min(1, Math.abs(deltaRatio) * 2).toFixed(4))
          : Number.isFinite(syntheticGreeks?.touchProbability)
            ? Number(syntheticGreeks.touchProbability.toFixed(4))
            : null,
      greeks_updated_at:
        Number.isFinite(Number(streamedGreeks?.updatedAtMs))
          ? new Date(Number(streamedGreeks.updatedAtMs)).toISOString()
          : position.greeks_updated_at || null,
      greeks_source:
        streamHasAnyGreeks
          ? "dxlink_greeks"
          : existingHasCompleteGreeks
          ? "tastytrade_position"
          : syntheticGreeks
            ? "black_scholes_estimate"
            : "unavailable",
    };
  });
}

function emitSseReport(report, mode = "live") {
  const clients = sseClientsByMode[mode] || new Set();
  for (const send of clients) {
    try {
      send(
        {
          report_version: report?.report_version || reportVersion,
          bundle_id: report?.bundle_id || latestBundleId,
          report,
        },
        "report"
      );
    } catch {
      // dropped connection cleanup happens on close
    }
  }
}

async function bootstrapQuoteStream(client, positions, metricsRows) {
  liveQuoteStream.setClient(client);
  const quoteSymbols = [
    ...new Set(
      positions.flatMap((p) => [
        String(p["underlying-symbol"] || p.underlying_symbol || "").toUpperCase().trim(),
        String(p["streamer-symbol"] || p.streamer_symbol || "").toUpperCase().trim(),
      ]).concat(["SPY", "VIX", ".VIX"]).filter(Boolean)
    ),
  ];
  const metricsBySymbol = new Map(
    (metricsRows || []).map((row) => [String(row.symbol || "").toUpperCase(), row]).filter((row) => row[0])
  );

  await liveQuoteStream.ensureConnected(quoteSymbols);
  streamActive = liveQuoteStream.connected;
  return { quoteSymbols, metricsBySymbol };
}

async function computeLiveReport() {
  const client = new TastytradeClient();
  await client.authenticate();
  const resolvedAccount = await client.resolveAccountNumber();
  const accountResolution = client.getAccountResolution?.() || null;
  const missingSections = [];
  const sectionErrors = {};
  const endpointDiagnostics = {};
  const now = new Date();

  async function safeFetch(section, pathLabel, fn, fallback) {
    const started = Date.now();
    try {
      const data = await fn();
      endpointDiagnostics[section] = {
        path: pathLabel,
        status: 200,
        ok: true,
        duration_ms: Date.now() - started,
        error: null,
      };
      return data;
    } catch (error) {
      missingSections.push(section);
      const errorText = error instanceof Error ? error.message : String(error);
      sectionErrors[section] = errorText;
      endpointDiagnostics[section] = {
        path: pathLabel,
        status: parseStatusFromError(error),
        ok: false,
        duration_ms: Date.now() - started,
        error: errorText,
      };
      return fallback;
    }
  }

  const todayYmd = toYmd(now);
  const sessionsToDate = addDaysYmd(todayYmd, 270);
  const [balancesRaw, positions, accountProfile, tradingStatus, marginReport, currentSession, nextSession, previousSession, equitySessions, equityHolidays] = await Promise.all([
    safeFetch("balances", `/accounts/${resolvedAccount}/balances`, () => client.getBalances(), {}),
    safeFetch("positions", `/accounts/${resolvedAccount}/positions`, () => client.getPositions(), []),
    safeFetch("account_profile", "/customers/me/accounts", () => client.getAccountProfile(), null),
    safeFetch("trading_status", `/accounts/${resolvedAccount}/trading-status`, () => client.getTradingStatus(), null),
    safeFetch("margin_requirements", `/margin/accounts/${resolvedAccount}/requirements`, () => client.getMarginRequirementsReport(), null),
    safeFetch("market_time_current", "/market-time/equities/sessions/current", () => client.getCurrentEquitySession(), null),
    safeFetch("market_time_next", "/market-time/equities/sessions/next", () => client.getNextEquitySession(), null),
    safeFetch("market_time_previous", "/market-time/equities/sessions/previous", () => client.getPreviousEquitySession(todayYmd), null),
    safeFetch(
      "market_time_sessions",
      `/market-time/sessions?instrument-collection=Equity&from-date=${todayYmd}&to-date=${sessionsToDate}`,
      () => client.getEquitySessions({ fromDate: todayYmd, toDate: sessionsToDate }),
      []
    ),
    safeFetch("market_time_holidays", "/market-time/equities/holidays", () => client.getEquityHolidays(), []),
  ]);
  const sessionCalendar = buildSessionCalendar(equitySessions, equityHolidays, now);
  const balances = normalizeBalances(balancesRaw || {}, resolvedAccount);
  const balancesAccountNumber = extractAccountNumber(balances);
  const accountResolutionWarning = accountResolution?.warning ? String(accountResolution.warning) : "";
  const balancesReady =
    !missingSections.includes("balances") &&
    (!balancesAccountNumber || balancesAccountNumber === resolvedAccount);
  if (!balancesReady) {
    if (!missingSections.includes("balances")) {
      missingSections.push("balances");
      sectionErrors.balances = `Balances account mismatch. expected=${resolvedAccount} actual=${balancesAccountNumber || "unknown"}`;
    }
    const failureMessage = `Live balances unavailable for selected account ${resolvedAccount}. ${
      sectionErrors.balances || "Check account mapping and credentials."
    }`;
    const failedReport = makeUnknownBaseReport("live", failureMessage);
    failedReport.account.selected_account_number = resolvedAccount;
    failedReport.account.selected_account_warning = accountResolutionWarning || null;
    failedReport.account_resolution = accountResolution;
    failedReport.missing_sections = [...new Set([...(failedReport.missing_sections || []), ...missingSections])];
    failedReport.data_quality = {
      ...(failedReport.data_quality || {}),
      missing_sections: [...new Set([...(failedReport.data_quality?.missing_sections || []), ...missingSections])],
    };
    failedReport.errors = [
      ...(Array.isArray(failedReport.errors) ? failedReport.errors : []),
      ...(accountResolutionWarning ? [accountResolutionWarning] : []),
    ];
    failedReport.debug = {
      selectedAccountNumber: resolvedAccount,
      accountResolution,
      endpoints: endpointDiagnostics,
      balancesParsed: {
        netLiq: firstFiniteNum(balances["net-liquidating-value"], balances["net-liquidation-value"], balances["net-liq"]),
        cash: firstFiniteNum(balances["cash-balance"]),
        equityBP: firstFiniteNum(balances["equity-buying-power"]),
        derivativeBP: firstFiniteNum(balances["derivative-buying-power"]),
        usedDerivativeBP: firstFiniteNum(balances["used-derivative-buying-power"]),
        pendingCash: firstFiniteNum(balances["pending-cash"]),
        pendingCashEffect: firstFiniteNum(balances["pending-cash-effect"]),
      },
      openPositionsCount: 0,
      tradingStatusSummary: {
        is_closing_only: Boolean(tradingStatus?.["is-closing-only"] ?? tradingStatus?.is_closing_only),
        is_frozen: Boolean(tradingStatus?.["is-frozen"] ?? tradingStatus?.is_frozen),
        has_margin_call: Boolean(
          tradingStatus?.["is-in-margin-call"] ??
            tradingStatus?.is_in_margin_call ??
            tradingStatus?.["is-in-maintenance-call"] ??
            tradingStatus?.is_in_maintenance_call
        ),
      },
    };
    const failedMeta = {
      account_number: resolvedAccount,
      positions_count: 0,
      auth_mode: client.authMode,
      account_profile_found: Boolean(accountProfile),
      trading_status: tradingStatus,
      margin_requirements_report: marginReport,
      market_session: deriveSessionContext(currentSession, nextSession),
      market_session_previous: previousSession,
      market_session_calendar_rows: Array.isArray(equitySessions) ? equitySessions.length : 0,
      stream_connected: liveQuoteStream.connected,
      stream_last_tick_at: streamLastTickAt,
      live_quotes: liveQuoteStream.quoteMap.size,
      bundle_id: null,
      evaluation_id: null,
      report_version: lastGoodLiveReport?.report_version || reportVersion,
      section_errors: sectionErrors,
      partial: false,
      fetch_state: "FAILED",
      selected_account_number: resolvedAccount,
      account_resolution: accountResolution,
      account_resolution_warning: accountResolutionWarning || null,
      endpoint_diagnostics: endpointDiagnostics,
    };
    return { report: failedReport, meta: failedMeta };
  }

  const underlyings = [
    ...new Set(
      (positions || [])
        .map((p) => String(p["underlying-symbol"] || p.underlying_symbol || p.symbol || "").toUpperCase())
        .filter(Boolean)
    ),
  ];
  const marketMetrics = await safeFetch("market_metrics", "/market-metrics", () => client.getMarketMetrics(underlyings), []);
  const marketMetricsBySymbol = new Map(
    (marketMetrics || []).map((row) => [String(row.symbol || "").toUpperCase(), row]).filter((row) => row[0])
  );
  const eventsBySymbol = await safeFetch(
    "events",
    "/market-metrics/historic-corporate-events/dividends + market-metrics earnings",
    () => buildEventsBySymbol(client, underlyings, marketMetricsBySymbol, sessionCalendar),
    new Map()
  );

  let metricsBySymbol = new Map();
  let quoteSymbols = [];
  try {
    const streamSetup = await bootstrapQuoteStream(client, positions || [], marketMetrics || []);
    metricsBySymbol = streamSetup.metricsBySymbol || new Map();
    quoteSymbols = streamSetup.quoteSymbols || [];
    endpointDiagnostics.quote_stream = {
      path: "/api-quote-tokens + dxlink",
      status: 200,
      ok: true,
      duration_ms: null,
      error: null,
    };
  } catch (error) {
    missingSections.push("quote_stream");
    const errorText = error instanceof Error ? error.message : String(error);
    sectionErrors.quote_stream = errorText;
    endpointDiagnostics.quote_stream = {
      path: "/api-quote-tokens + dxlink",
      status: null,
      ok: false,
      duration_ms: null,
      error: errorText,
    };
  }

  const liveEnriched = enrichPositionsWithLiveMoves(
    positions || [],
    liveQuoteStream.quoteMap,
    metricsBySymbol,
    liveQuoteStream
  );
  const eventEnrichedPositions = enrichPositionsWithEventData(
    liveEnriched,
    eventsBySymbol instanceof Map ? eventsBySymbol : new Map(),
    sessionCalendar
  );
  const enrichedPositions = enrichPositionsWithMarginUsage(
    eventEnrichedPositions,
    marginReport,
    balances
  );

  const quoteAgeSeconds = quoteStalenessSeconds();
  const greeksAgeMinutes = quoteAgeSeconds / 60;
  const liveFetchState =
    missingSections.includes("positions") || missingSections.length > 0
      ? "PARTIAL"
      : "OK";
  const dataQualityInput = {
    stale_quotes: Number.isFinite(quoteAgeSeconds) ? quoteAgeSeconds > QUOTE_STALE_SEC : true,
    missing_greeks: (enrichedPositions || []).length > 0 && (enrichedPositions || []).some((p) => {
      const instrumentType = String(p["instrument-type"] || p.instrument_type || "").toLowerCase();
      if (!instrumentType.includes("option")) return false;
      return (
        !Number.isFinite(Number(p.delta_ratio)) ||
        !Number.isFinite(Number(p.theta_ratio)) ||
        !Number.isFinite(Number(p.gamma_ratio))
      );
    }),
    positions_incomplete: (enrichedPositions || []).some((p) => !p.symbol || !(p["expiration-date"] || p["expires-at"])),
    missing_sections: [...new Set(missingSections)],
    quote_age_seconds: Number.isFinite(quoteAgeSeconds) ? Number(quoteAgeSeconds.toFixed(2)) : null,
    greeks_age_minutes: Number.isFinite(greeksAgeMinutes) ? Number(greeksAgeMinutes.toFixed(2)) : null,
    orders_age_seconds: null,
    stale_greeks: Number.isFinite(greeksAgeMinutes) ? greeksAgeMinutes > GREEKS_STALE_MIN : true,
  };

  const evaluationBundle = {
    ruleset_sha: RULESET_SHA,
    account_number: resolvedAccount,
    account_resolution: accountResolution,
    account_resolution_warning: accountResolutionWarning || null,
    balances: balances || {},
    positions: (enrichedPositions || []).slice().sort((a, b) => String(a.symbol || "").localeCompare(String(b.symbol || ""))),
    market_metrics: (marketMetrics || []).slice().sort((a, b) => String(a.symbol || "").localeCompare(String(b.symbol || ""))),
    quotes: [...liveQuoteStream.quoteMap.entries()]
      .map(([symbol, price]) => ({ symbol, price }))
      .sort((a, b) => a.symbol.localeCompare(b.symbol)),
    quote_symbols: quoteSymbols.slice().sort(),
    section_errors: sectionErrors,
    endpoint_diagnostics: endpointDiagnostics,
    fetch_state: liveFetchState,
  };
  const bundleId = buildBundleId(evaluationBundle);
  const evaluationId = buildEvaluationId(bundleId);

  const cached = deterministicReportCache.get(bundleId);
  if (cached?.report) {
    const cloned = JSON.parse(JSON.stringify(cached.report));
    cloned.timestamp = now.toISOString();
    cloned.partial = cached.report.partial;
    cloned.missing_sections = cached.report.missing_sections;
    cloned.evaluation_id = evaluationId;
    latestBundleId = bundleId;
    latestEvaluationId = evaluationId;
    return { report: cloned, meta: cached.meta };
  }

  const report = buildPortfolioReport(
    { balances: balances || {}, positions: enrichedPositions || [] },
    { now: now.toISOString(), cycle_key: bundleId, data_quality: dataQualityInput, allow_default_net_liq: false }
  );
  const sessionContext = deriveSessionContext(currentSession, nextSession);
  const positionIndex = buildPositionIndex(enrichedPositions);
  const feasibleQueue = await evaluateActionQueueFeasibility(
    client,
    report,
    positionIndex,
    marginReport,
    sessionContext,
    resolvedAccount
  );
  report.portfolio.action_queue = feasibleQueue;
  report.portfolio.next_actionable_session = sessionContext.next_actionable_session_at;
  report.portfolio.market_session = sessionContext;
  report.portfolio.events_summary = {
    symbols_with_upcoming_earnings: [...eventsBySymbol.entries()]
      .filter(([, row]) => Number.isFinite(row.days_to_earnings_api))
      .map(([symbol, row]) => ({ symbol, days_to_earnings: row.days_to_earnings_api }))
      .sort((a, b) => a.days_to_earnings - b.days_to_earnings)
      .slice(0, 10),
    symbols_with_upcoming_dividends: [...eventsBySymbol.entries()]
      .filter(([, row]) => Number.isFinite(row.days_to_dividend_api))
      .map(([symbol, row]) => ({ symbol, days_to_dividend: row.days_to_dividend_api }))
      .sort((a, b) => a.days_to_dividend - b.days_to_dividend)
      .slice(0, 10),
  };
  const spyLivePrice = firstFiniteNum(
    liveQuoteStream.quoteMap.get("SPY"),
    liveQuoteStream.quoteMap.get("SPY:CTA"),
    liveQuoteStream.quoteMap.get("SPY{=1d}")
  );
  const marketRegime = await marketRegimeService.evaluate({
    spyLivePrice,
    portfolio: {
      status: String(report?.portfolio?.status || "UNKNOWN").toUpperCase(),
      net_delta: firstFiniteNum(report?.portfolio?.net_beta_weighted_delta, 0),
      net_liq: firstFiniteNum(report?.account?.net_liq_usd, 0),
      delta_envelope: firstFiniteNum(report?.portfolio?.dynamic_limits?.delta_abs_limit, null),
    },
    now: now.toISOString(),
  });
  report.market_regime = marketRegime.market_regime;
  report.market_alignment = marketRegime.market_alignment;
  report.portfolio = report.portfolio || {};
  report.portfolio.metrics = {
    ...(report.portfolio.metrics || {}),
    vix_change_1d_pct: extractVixDailyChangePctFromQuoteStream(),
  };
  const pendingOrdersReview = await safeFetch(
    "pending_orders",
    `/accounts/${resolvedAccount}/orders/live`,
    () =>
      pendingOrdersService.evaluate({
        client,
        accountNumber: resolvedAccount,
        balances,
        report,
        positions: enrichedPositions,
      }),
    {
      lastPulled: now.toISOString(),
      pendingCount: null,
      pendingOrdersTop5: [],
      pendingOrdersAll: [],
      hash: "",
      data_quality: { orders_partial: true, missing_ivr: true },
    }
  );
  lastPendingHash = pendingOrdersReview.hash || "";
  report.pendingOrdersReview = {
    lastPulled: pendingOrdersReview.lastPulled,
    pendingCount: pendingOrdersReview.pendingCount,
    pendingOrdersTop5: pendingOrdersReview.pendingOrdersTop5,
    pendingOrdersAll: pendingOrdersReview.pendingOrdersAll,
  };
  report.data_quality = {
    ...(report.data_quality || {}),
    ...(dataQualityInput || {}),
    missing_ivr: Boolean(pendingOrdersReview?.data_quality?.missing_ivr),
    orders_age_seconds: pendingOrdersReview?.lastPulled
      ? Math.max(0, Math.round((Date.now() - Date.parse(pendingOrdersReview.lastPulled)) / 1000))
      : null,
    orders_partial: Boolean(pendingOrdersReview?.data_quality?.orders_partial),
  };
  if (
    Number.isFinite(report.data_quality.orders_age_seconds) &&
    report.data_quality.orders_age_seconds > ORDERS_STALE_SEC
  ) {
    report.data_quality.orders_partial = true;
  }
  if (report.data_quality.missing_ivr) {
    report.portfolio.portfolio_confidence =
      report.portfolio.portfolio_confidence === "HIGH" ? "MED" : report.portfolio.portfolio_confidence;
  }
  report.partial = missingSections.length > 0;
  report.missing_sections = [...new Set(missingSections)];
  if (report.partial) {
    report.error = `Partial report: ${report.missing_sections.join(", ")}`;
  }
  if (latestBundleId !== bundleId) {
    reportVersion += 1;
  }
  report.bundle_id = bundleId;
  report.report_version = reportVersion;
  report.evaluation_id = evaluationId;
  report.ruleset_sha = RULESET_SHA;

  report.account.selected_account_number = resolvedAccount;
  report.account.selected_account_warning = accountResolutionWarning || null;
  report.account.option_bp_usd = firstFiniteNum(
    balances["derivative-buying-power"],
    balances.derivative_buying_power
  );
  report.account.stock_bp_usd = firstFiniteNum(
    balances["equity-buying-power"],
    balances.equity_buying_power
  );
  report.account.option_bp_used_usd = firstFiniteNum(
    balances["used-derivative-buying-power"],
    balances.used_derivative_buying_power
  );
  applyMarginUsageToReport(report, marginReport);
  report.account_resolution = accountResolution;
  report.errors = [
    ...(Array.isArray(report.errors) ? report.errors : []),
    ...(accountResolutionWarning ? [accountResolutionWarning] : []),
  ];
  report.debug = {
    selectedAccountNumber: resolvedAccount,
    accountResolution,
    endpoints: endpointDiagnostics,
    balancesParsed: {
      netLiq: firstFiniteNum(balances["net-liquidating-value"], balances["net-liquidation-value"], balances["net-liq"]),
      cash: firstFiniteNum(balances["cash-balance"]),
      equityBP: firstFiniteNum(balances["equity-buying-power"]),
      derivativeBP: firstFiniteNum(balances["derivative-buying-power"]),
      usedDerivativeBP: firstFiniteNum(balances["used-derivative-buying-power"]),
      pendingCash: firstFiniteNum(balances["pending-cash"]),
      pendingCashEffect: firstFiniteNum(balances["pending-cash-effect"]),
    },
    openPositionsCount: (enrichedPositions || []).length,
    tradingStatusSummary: {
      is_closing_only: Boolean(tradingStatus?.["is-closing-only"] ?? tradingStatus?.is_closing_only),
      is_frozen: Boolean(tradingStatus?.["is-frozen"] ?? tradingStatus?.is_frozen),
      has_margin_call: Boolean(
        tradingStatus?.["is-in-margin-call"] ??
        tradingStatus?.is_in_margin_call ??
        tradingStatus?.["is-in-maintenance-call"] ??
        tradingStatus?.is_in_maintenance_call
      ),
    },
  };

  const meta = {
    account_number: resolvedAccount,
    positions_count: (positions || []).length,
    auth_mode: client.authMode,
    account_profile_found: Boolean(accountProfile),
    trading_status: tradingStatus,
    margin_requirements_report: marginReport,
    market_session: sessionContext,
    stream_connected: liveQuoteStream.connected,
    stream_last_tick_at: streamLastTickAt,
    live_quotes: liveQuoteStream.quoteMap.size,
    bundle_id: bundleId,
    evaluation_id: evaluationId,
    report_version: reportVersion,
    section_errors: sectionErrors,
    partial: report.partial,
    fetch_state: liveFetchState,
    selected_account_number: resolvedAccount,
    account_resolution: accountResolution,
    account_resolution_warning: accountResolutionWarning || null,
    endpoint_diagnostics: endpointDiagnostics,
  };
  const cachedReport = JSON.parse(JSON.stringify(report));
  deterministicReportCache.set(bundleId, { report: cachedReport, meta });
  if (deterministicReportCache.size > 50) {
    const first = deterministicReportCache.keys().next().value;
    deterministicReportCache.delete(first);
  }
  latestBundleId = bundleId;
  latestEvaluationId = evaluationId;
  lastSnapshot = {
    balances,
    positions: enrichedPositions,
    metricsBySymbol,
    eventsBySymbol,
    marginReport,
    meta,
    bundle_id: bundleId,
    evaluation_id: evaluationId,
  };
  console.log(
    `[evaluation] id=${evaluationId} bundle=${bundleId} version=${reportVersion} partial=${String(report.partial)} status=${report.portfolio?.status || "UNKNOWN"}`
  );
  return { report, meta };
}

async function refreshPendingOrdersOnly() {
  if (!lastSnapshot?.meta?.account_number || !lastGoodLiveReport?.portfolio) return false;
  const client = new TastytradeClient();
  await client.authenticate();
  const pendingOrdersReview = await pendingOrdersService.evaluate({
    client,
    accountNumber: lastSnapshot.meta.account_number,
    balances: lastSnapshot.balances || {},
    report: lastGoodLiveReport,
    positions: lastSnapshot.positions || [],
  });
  if (!pendingOrdersReview.hash || pendingOrdersReview.hash === lastPendingHash) return false;
  lastPendingHash = pendingOrdersReview.hash;
  reportVersion += 1;
  lastGoodLiveReport = {
    ...lastGoodLiveReport,
    pendingOrdersReview: {
      lastPulled: pendingOrdersReview.lastPulled,
      pendingCount: pendingOrdersReview.pendingCount,
      pendingOrdersTop5: pendingOrdersReview.pendingOrdersTop5,
      pendingOrdersAll: pendingOrdersReview.pendingOrdersAll,
    },
    data_quality: {
      ...(lastGoodLiveReport.data_quality || {}),
      missing_ivr: Boolean(pendingOrdersReview?.data_quality?.missing_ivr),
      orders_partial: Boolean(pendingOrdersReview?.data_quality?.orders_partial),
    },
    report_version: reportVersion,
    bundle_id: lastSnapshot.bundle_id || lastGoodLiveReport.bundle_id || null,
    timestamp: new Date().toISOString(),
  };
  lastGoodLiveReport = withDashboardContract(lastGoodLiveReport, {
    mode: "live",
    fetchState: lastGoodLiveReport?.partial ? "PARTIAL" : "OK",
    errors: lastGoodLiveReport?.errors || [],
  });
  emitSseReport(lastGoodLiveReport, "live");
  return true;
}

liveQuoteStream.on("status", ({ connected }) => {
  streamActive = Boolean(connected);
});

liveQuoteStream.on("tick", (tick) => {
  if (isIdleModeActive()) return;
  streamLastTickAt = new Date().toISOString();
  if (!lastSnapshot) return;
  const symbol = String(tick.symbol || "").toUpperCase();
  const impacted = lastSnapshot.positions.some((p) => {
    const underlying = String(p["underlying-symbol"] || p.underlying_symbol || p.symbol || "").toUpperCase();
    const positionSymbol = String(p.symbol || "").toUpperCase();
    const streamerSymbol = String(p["streamer-symbol"] || p.streamer_symbol || "").toUpperCase();
    return underlying === symbol || positionSymbol === symbol || streamerSymbol === symbol;
  });
  if (!impacted) return;
  const enrichedPositions = enrichPositionsWithLiveMoves(
    lastSnapshot.positions,
    liveQuoteStream.quoteMap,
    lastSnapshot.metricsBySymbol || new Map(),
    liveQuoteStream
  );
  const positionsWithMarginUsage = enrichPositionsWithMarginUsage(
    enrichedPositions,
    lastSnapshot.marginReport,
    lastSnapshot.balances || {}
  );
  const streamBundle = {
    ruleset_sha: RULESET_SHA,
    account_number: lastSnapshot?.meta?.account_number || "",
    positions: positionsWithMarginUsage,
    quotes: [...liveQuoteStream.quoteMap.entries()].map(([s, p]) => ({ symbol: s, price: p })).sort((a, b) => a.symbol.localeCompare(b.symbol)),
    trigger_symbol: symbol,
  };
  const bundleId = buildBundleId(streamBundle);
  const report = buildPortfolioReport(
    { balances: lastSnapshot.balances, positions: positionsWithMarginUsage },
    {
      now: new Date().toISOString(),
      cycle_key: bundleId,
      data_quality: {
        stale_quotes: quoteStalenessSeconds() > QUOTE_STALE_SEC,
        missing_greeks: positionsWithMarginUsage.some((p) => {
          const instrumentType = String(p["instrument-type"] || p.instrument_type || "").toLowerCase();
          if (!instrumentType.includes("option")) return false;
          return (
            !Number.isFinite(Number(p.delta_ratio)) ||
            !Number.isFinite(Number(p.theta_ratio)) ||
            !Number.isFinite(Number(p.gamma_ratio))
          );
        }),
        missing_sections: lastGoodLiveReport?.missing_sections || [],
      },
    }
  );
  applyMarginUsageToReport(report, lastSnapshot.marginReport);
  report.source = "live";
  report.portfolio.action_queue = (report.portfolio.action_queue || []).map((item) => ({
    ...item,
    feasibility: item.feasibility || "unknown",
  }));
  report.meta = {
    ...(lastSnapshot.meta || {}),
    stream_connected: streamActive,
    stream_last_tick_at: streamLastTickAt,
    live_quotes: liveQuoteStream.quoteMap.size,
    stream_trigger_symbol: symbol,
  };
  report.bundle_id = bundleId;
  report.report_version = reportVersion + 1;
  report.partial = Boolean(lastGoodLiveReport?.partial);
  report.missing_sections = lastGoodLiveReport?.missing_sections || [];
  report.data_quality = { ...(report.data_quality || {}), ...(lastGoodLiveReport?.data_quality || {}) };
  reportVersion = report.report_version;
  latestBundleId = bundleId;
  report.pendingOrdersReview = lastGoodLiveReport?.pendingOrdersReview || {
    lastPulled: null,
    pendingCount: 0,
    pendingOrdersTop5: [],
    pendingOrdersAll: [],
  };
  report.market_regime = lastGoodLiveReport?.market_regime || report.market_regime;
  report.market_alignment = lastGoodLiveReport?.market_alignment || report.market_alignment;
  report.portfolio = report.portfolio || {};
  report.portfolio.metrics = {
    ...(report.portfolio.metrics || {}),
    vix_change_1d_pct: extractVixDailyChangePctFromQuoteStream(),
  };
  const previousLiveReport = lastGoodLiveReport;
  const nextLiveReport = withDashboardContract(report, {
    mode: "live",
    fetchState: report.partial ? "PARTIAL" : "OK",
    errors: (lastGoodLiveReport?.errors || []),
  });
  lastGoodLiveReport = nextLiveReport;
  void maybeSendRedTransitionEmails(previousLiveReport, nextLiveReport, "stream-tick");
  void maybeSendCloseWinnerEmails(previousLiveReport, nextLiveReport, "stream-tick");
  void maybeSendPortfolioThresholdEmails(previousLiveReport, nextLiveReport, "stream-tick");
  void maybeSendPremiumCollectionEmails(previousLiveReport, nextLiveReport, "stream-tick");
  void maybeSendPremiumExpansionRiskEmails(previousLiveReport, nextLiveReport, "stream-tick");
  void maybeSendUnifiedStrangleAdjustmentEmails(previousLiveReport, nextLiveReport, "stream-tick");
  emitSseReport(nextLiveReport, "live");
});

const pendingOrdersWatcher = setInterval(() => {
  if (isIdleModeActive()) return;
  refreshPendingOrdersOnly().catch(() => {
    // best effort background refresh
  });
}, 15000);

const sseHeartbeat = setInterval(() => {
  const payload = {
    now: new Date().toISOString(),
    report_version: reportVersion,
    bundle_id: latestBundleId || null,
    evaluation_id: latestEvaluationId || null,
  };
  for (const [mode, clients] of Object.entries(sseClientsByMode)) {
    for (const send of clients) {
      try {
        send({ ...payload, mode }, "heartbeat");
      } catch {
        // handled by close listener
      }
    }
  }
}, 15000);

const server = app.listen(port, host, () => {
  console.log(`Portfolio monitor backend running on http://${host}:${port}`);
});

server.on("error", (error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Server failed to start on ${host}:${port}: ${message}`);
});

process.on("SIGINT", () => {
  clearInterval(pendingOrdersWatcher);
  clearInterval(sseHeartbeat);
  liveQuoteStream.close();
  process.exit(0);
});
