import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

import { TastytradeClient } from "./lib/tastytradeClient.js";
import { buildPortfolioReport, getRulesetSha } from "./lib/ruleEngine.js";
import { LiveQuoteStream } from "./lib/liveQuoteStream.js";
import { PendingOrdersReviewService } from "./lib/pendingOrdersReview.js";

dotenv.config();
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

let lastGoodReport = sampleReport;
let lastError = "";
let lastSnapshot = null;
let streamActive = false;
let streamLastTickAt = null;
const sseClients = new Set();
const liveQuoteStream = new LiveQuoteStream({ logger: console });
const MONITOR_WATCHLIST_NAME = process.env.MONITOR_WATCHLIST_NAME || "Calm Risk Monitor";
const pendingOrdersService = new PendingOrdersReviewService();
let lastPendingHash = "";
let reportVersion = 0;
let latestBundleId = "";
let latestEvaluationId = "";
const deterministicReportCache = new Map();
const RULESET_SHA = getRulesetSha();
const EVAL_LOG_DIR = path.resolve(__dirname, "../data/evaluations");
const REPLAY_STORE_PATH = path.resolve(__dirname, "../data/replay_bundles.json");
const QUOTE_STALE_SEC = Number(process.env.QUOTE_STALE_SEC || 30);
const GREEKS_STALE_MIN = Number(process.env.GREEKS_STALE_MIN || 5);
const ORDERS_STALE_SEC = Number(process.env.ORDERS_STALE_SEC || 20);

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

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

function readReplayStore() {
  try {
    if (!fs.existsSync(REPLAY_STORE_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(REPLAY_STORE_PATH, "utf-8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeReplayStore(rows) {
  ensureDir(path.dirname(REPLAY_STORE_PATH));
  fs.writeFileSync(REPLAY_STORE_PATH, JSON.stringify(rows, null, 2));
}

function persistEvaluationArtifacts({ evaluationId, bundleId, bundle, report, missingSections = [], partial = false }) {
  try {
    ensureDir(EVAL_LOG_DIR);
    const topMetrics = {
      net_liq_usd: report?.account?.net_liq_usd,
      bpr_used_usd: report?.account?.bpr_used_usd,
      bpr_used_pct_netliq: report?.account?.bpr_used_pct_netliq,
      net_delta: report?.portfolio?.net_beta_weighted_delta,
      net_theta: report?.portfolio?.net_theta_usd_per_day,
      health_score: report?.portfolio?.health_score,
      status: report?.portfolio?.status,
      confidence: report?.portfolio?.portfolio_confidence,
      alerts: (report?.portfolio?.alerts || []).length,
      actions: (report?.portfolio?.action_queue || []).length,
    };
    const summary = {
      evaluation_id: evaluationId,
      bundle_id: bundleId,
      report_version: report?.report_version || 0,
      partial: Boolean(partial),
      missing_sections: missingSections,
      ruleset_sha: report?.ruleset_sha || RULESET_SHA,
      top_metrics: topMetrics,
      actions: report?.portfolio?.action_queue || [],
      rule_outputs: report?.portfolio?.alerts || [],
      data_quality: report?.data_quality || {},
      bundle,
    };
    fs.writeFileSync(path.join(EVAL_LOG_DIR, `${evaluationId}.json`), JSON.stringify(summary, null, 2));

    const replay = readReplayStore();
    replay.unshift({
      bundle_id: bundleId,
      evaluation_id: evaluationId,
      timestamp: report?.timestamp || new Date().toISOString(),
      bundle,
      report,
    });
    writeReplayStore(replay.slice(0, 20));
  } catch {
    // best effort logging
  }
}

function quoteStalenessSeconds() {
  const ts = liveQuoteStream.lastTickAtMs || 0;
  if (!ts) return Number.POSITIVE_INFINITY;
  return (Date.now() - ts) / 1000;
}

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", now: new Date().toISOString() });
});

app.get("/api/report", async (_req, res) => {
  try {
    const { report, meta } = await computeLiveReport();
    report.source = "live";
    report.meta = meta;
    lastGoodReport = report;
    lastError = "";
    res.json(report);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    const normalized = normalizeAuthError(message);
    lastError = normalized;
    res.status(200).json({
      ...lastGoodReport,
      source: "fallback",
      error: normalized,
      error_raw: message,
      timestamp: new Date().toISOString(),
      report_version: lastGoodReport?.report_version || reportVersion,
      bundle_id: lastGoodReport?.bundle_id || latestBundleId || null,
    });
  }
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
    source: lastError ? "fallback" : "live",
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
        (lastGoodReport?.portfolio?.alerts || [])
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
      : lastGoodReport?.portfolio?.alerts || [];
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
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const send = (payload, event = "report") => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  if (lastGoodReport) {
    send(
      {
        report_version: lastGoodReport.report_version || reportVersion,
        bundle_id: lastGoodReport.bundle_id || latestBundleId,
        report: lastGoodReport,
      },
      "report"
    );
  }
  sseClients.add(send);

  req.on("close", () => {
    sseClients.delete(send);
  });
});

app.post("/api/pending-orders/refresh", async (_req, res) => {
  try {
    const updated = await refreshPendingOrdersOnly();
    if (!updated) {
      return res.json({
        ok: true,
        updated: false,
        pending_count: lastGoodReport?.pendingOrdersReview?.pendingCount || 0,
        last_pulled: lastGoodReport?.pendingOrdersReview?.lastPulled || null,
      });
    }
    return res.json({
      ok: true,
      updated: true,
      pending_count: lastGoodReport?.pendingOrdersReview?.pendingCount || 0,
      last_pulled: lastGoodReport?.pendingOrdersReview?.lastPulled || null,
    });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/debug/export/latest", (_req, res) => {
  res.json({
    evaluation_id: latestEvaluationId || null,
    bundle_id: latestBundleId || null,
    report_version: reportVersion,
    report: lastGoodReport,
  });
});

app.get("/api/debug/replay/:bundleId", (req, res) => {
  const bundleId = String(req.params.bundleId || "");
  const replay = readReplayStore();
  const found = replay.find((row) => row.bundle_id === bundleId);
  if (!found) {
    return res.status(404).json({ error: "bundle_not_found", bundle_id: bundleId });
  }
  return res.json({
    replay: true,
    bundle_id: bundleId,
    evaluation_id: found.evaluation_id,
    timestamp: new Date().toISOString(),
    report: found.report,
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

function getNearestFutureDays(rows, field) {
  const days = (rows || [])
    .map((row) => daysUntil(row?.[field]))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  return days.length ? days[0] : null;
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

async function buildEventsBySymbol(client, symbols) {
  const out = new Map();
  await Promise.all(
    symbols.map(async (symbol) => {
      try {
        const [earningsRows, dividendRows] = await Promise.all([
          client.getEarningsReports(symbol),
          client.getDividends(symbol),
        ]);
        out.set(symbol, {
          days_to_earnings_api: getNearestFutureDays(earningsRows, "occurred-date"),
          days_to_dividend_api: getNearestFutureDays(dividendRows, "occurred-date"),
        });
      } catch {
        out.set(symbol, { days_to_earnings_api: null, days_to_dividend_api: null });
      }
    })
  );
  return out;
}

function enrichPositionsWithEventData(positions, eventsBySymbol) {
  return (positions || []).map((position) => {
    const symbol = String(position["underlying-symbol"] || position.underlying_symbol || position.symbol || "").toUpperCase();
    if (!symbol) return position;
    const eventData = eventsBySymbol.get(symbol) || {};
    const daysToEarnings = firstFinite(eventData.days_to_earnings_api, position.days_to_earnings);
    const daysToDividend = firstFinite(eventData.days_to_dividend_api, position.days_to_dividend);
    const exDivRisk = Number.isFinite(daysToDividend) && daysToDividend <= 3 && isShortCallPosition(position);
    return {
      ...position,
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

function enrichPositionsWithLiveMoves(positions, quotesMap, metricsBySymbol) {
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
    const expectedMove = ivFraction ? underlyingPx * ivFraction * Math.sqrt(Math.max(1, dte) / 365) : null;
    const referencePxRaw =
      Number(position["average-daily-market-close-price"]) ||
      Number(position["close-price"]) ||
      Number(position["average-open-price"]) ||
      Number(position["mark-price"]);
    const referencePx = Number.isFinite(referencePxRaw) && referencePxRaw > 0 ? referencePxRaw : underlyingPx;
    const moveAbs = Math.abs(underlyingPx - referencePx);
    const ratio = expectedMove && expectedMove > 0 ? moveAbs / expectedMove : null;

    return {
      ...position,
      live_underlying_price: Number(underlyingPx.toFixed(4)),
      expected_move: expectedMove ? Number(expectedMove.toFixed(4)) : null,
      underlying_move_vs_expected: ratio !== null ? Number(ratio.toFixed(4)) : null,
    };
  });
}

function emitSseReport(report) {
  for (const send of sseClients) {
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
        String(p["underlying-symbol"] || p.underlying_symbol || "").toUpperCase(),
        String(p.symbol || "").toUpperCase(),
      ]).filter(Boolean)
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
  const missingSections = [];
  const sectionErrors = {};
  const now = new Date();

  async function safeFetch(section, fn, fallback) {
    try {
      const data = await fn();
      return data;
    } catch (error) {
      missingSections.push(section);
      sectionErrors[section] = error instanceof Error ? error.message : String(error);
      return fallback;
    }
  }

  const [balances, positions, accountProfile, tradingStatus, marginReport, currentSession, nextSession] = await Promise.all([
    safeFetch("balances", () => client.getBalances(), {}),
    safeFetch("positions", () => client.getPositions(), []),
    safeFetch("account_profile", () => client.getAccountProfile(), null),
    safeFetch("trading_status", () => client.getTradingStatus(), null),
    safeFetch("margin_requirements", () => client.getMarginRequirementsReport(), null),
    safeFetch("market_time_current", () => client.getCurrentEquitySession(), null),
    safeFetch("market_time_next", () => client.getNextEquitySession(), null),
  ]);
  const underlyings = [
    ...new Set(
      (positions || [])
        .map((p) => String(p["underlying-symbol"] || p.underlying_symbol || p.symbol || "").toUpperCase())
        .filter(Boolean)
    ),
  ];
  const marketMetrics = await safeFetch("market_metrics", () => client.getMarketMetrics(underlyings), []);
  const eventsBySymbol = await safeFetch("events", () => buildEventsBySymbol(client, underlyings), new Map());

  let metricsBySymbol = new Map();
  let quoteSymbols = [];
  try {
    const streamSetup = await bootstrapQuoteStream(client, positions || [], marketMetrics || []);
    metricsBySymbol = streamSetup.metricsBySymbol || new Map();
    quoteSymbols = streamSetup.quoteSymbols || [];
  } catch (error) {
    missingSections.push("quote_stream");
    sectionErrors.quote_stream = error instanceof Error ? error.message : String(error);
  }

  const liveEnriched = enrichPositionsWithLiveMoves(positions || [], liveQuoteStream.quoteMap, metricsBySymbol);
  const enrichedPositions = enrichPositionsWithEventData(
    liveEnriched,
    eventsBySymbol instanceof Map ? eventsBySymbol : new Map()
  );

  const quoteAgeSeconds = quoteStalenessSeconds();
  const greeksAgeMinutes = quoteAgeSeconds / 60;
  const dataQualityInput = {
    stale_quotes: Number.isFinite(quoteAgeSeconds) ? quoteAgeSeconds > QUOTE_STALE_SEC : true,
    missing_greeks: (enrichedPositions || []).some(
      (p) => !Number.isFinite(Number(p.delta)) || !Number.isFinite(Number(p.theta)) || !Number.isFinite(Number(p.gamma))
    ),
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
    balances: balances || {},
    positions: (enrichedPositions || []).slice().sort((a, b) => String(a.symbol || "").localeCompare(String(b.symbol || ""))),
    market_metrics: (marketMetrics || []).slice().sort((a, b) => String(a.symbol || "").localeCompare(String(b.symbol || ""))),
    quotes: [...liveQuoteStream.quoteMap.entries()]
      .map(([symbol, price]) => ({ symbol, price }))
      .sort((a, b) => a.symbol.localeCompare(b.symbol)),
    quote_symbols: quoteSymbols.slice().sort(),
    section_errors: sectionErrors,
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
    { now: now.toISOString(), cycle_key: bundleId, data_quality: dataQualityInput }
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
  const pendingOrdersReview = await safeFetch(
    "pending_orders",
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
      pendingCount: 0,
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
  };
  const cachedReport = JSON.parse(JSON.stringify(report));
  deterministicReportCache.set(bundleId, { report: cachedReport, meta });
  if (deterministicReportCache.size > 50) {
    const first = deterministicReportCache.keys().next().value;
    deterministicReportCache.delete(first);
  }
  latestBundleId = bundleId;
  latestEvaluationId = evaluationId;
  persistEvaluationArtifacts({
    evaluationId,
    bundleId,
    bundle: evaluationBundle,
    report: cachedReport,
    partial: report.partial,
    missingSections: report.missing_sections,
  });
  lastSnapshot = {
    balances,
    positions: enrichedPositions,
    metricsBySymbol,
    eventsBySymbol,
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
  if (!lastSnapshot?.meta?.account_number || !lastGoodReport?.portfolio) return false;
  const client = new TastytradeClient();
  await client.authenticate();
  const pendingOrdersReview = await pendingOrdersService.evaluate({
    client,
    accountNumber: lastSnapshot.meta.account_number,
    balances: lastSnapshot.balances || {},
    report: lastGoodReport,
    positions: lastSnapshot.positions || [],
  });
  if (!pendingOrdersReview.hash || pendingOrdersReview.hash === lastPendingHash) return false;
  lastPendingHash = pendingOrdersReview.hash;
  reportVersion += 1;
  lastGoodReport = {
    ...lastGoodReport,
    pendingOrdersReview: {
      lastPulled: pendingOrdersReview.lastPulled,
      pendingCount: pendingOrdersReview.pendingCount,
      pendingOrdersTop5: pendingOrdersReview.pendingOrdersTop5,
      pendingOrdersAll: pendingOrdersReview.pendingOrdersAll,
    },
    data_quality: {
      ...(lastGoodReport.data_quality || {}),
      missing_ivr: Boolean(pendingOrdersReview?.data_quality?.missing_ivr),
      orders_partial: Boolean(pendingOrdersReview?.data_quality?.orders_partial),
    },
    report_version: reportVersion,
    bundle_id: lastSnapshot.bundle_id || lastGoodReport.bundle_id || null,
    timestamp: new Date().toISOString(),
  };
  emitSseReport(lastGoodReport);
  return true;
}

liveQuoteStream.on("status", ({ connected }) => {
  streamActive = Boolean(connected);
});

liveQuoteStream.on("tick", (tick) => {
  streamLastTickAt = new Date().toISOString();
  if (!lastSnapshot) return;
  const symbol = String(tick.symbol || "").toUpperCase();
  const impacted = lastSnapshot.positions.some((p) => {
    const underlying = String(p["underlying-symbol"] || p.underlying_symbol || p.symbol || "").toUpperCase();
    return underlying === symbol || String(p.symbol || "").toUpperCase() === symbol;
  });
  if (!impacted) return;
  const enrichedPositions = enrichPositionsWithLiveMoves(
    lastSnapshot.positions,
    liveQuoteStream.quoteMap,
    lastSnapshot.metricsBySymbol || new Map()
  );
  const streamBundle = {
    ruleset_sha: RULESET_SHA,
    account_number: lastSnapshot?.meta?.account_number || "",
    positions: enrichedPositions,
    quotes: [...liveQuoteStream.quoteMap.entries()].map(([s, p]) => ({ symbol: s, price: p })).sort((a, b) => a.symbol.localeCompare(b.symbol)),
    trigger_symbol: symbol,
  };
  const bundleId = buildBundleId(streamBundle);
  const report = buildPortfolioReport(
    { balances: lastSnapshot.balances, positions: enrichedPositions },
    {
      now: new Date().toISOString(),
      cycle_key: bundleId,
      data_quality: {
        stale_quotes: quoteStalenessSeconds() > QUOTE_STALE_SEC,
        missing_greeks: enrichedPositions.some(
          (p) => !Number.isFinite(Number(p.delta)) || !Number.isFinite(Number(p.theta)) || !Number.isFinite(Number(p.gamma))
        ),
        missing_sections: lastGoodReport?.missing_sections || [],
      },
    }
  );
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
  report.partial = Boolean(lastGoodReport?.partial);
  report.missing_sections = lastGoodReport?.missing_sections || [];
  report.data_quality = { ...(report.data_quality || {}), ...(lastGoodReport?.data_quality || {}) };
  reportVersion = report.report_version;
  latestBundleId = bundleId;
  report.pendingOrdersReview = lastGoodReport?.pendingOrdersReview || {
    lastPulled: null,
    pendingCount: 0,
    pendingOrdersTop5: [],
    pendingOrdersAll: [],
  };
  lastGoodReport = report;
  emitSseReport(report);
});

const pendingOrdersWatcher = setInterval(() => {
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
  for (const send of sseClients) {
    try {
      send(payload, "heartbeat");
    } catch {
      // handled by close listener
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
