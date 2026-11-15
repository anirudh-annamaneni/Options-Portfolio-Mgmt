import { capitalEfficiencyView } from "./lib/capitalEfficiencyView.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:8787";
const DEMO_MODE_STORAGE_KEY = "portfolioHealth_demoMode";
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

function fmtClock(value) {
  if (!value) return "N/A";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "N/A";
  return d.toLocaleTimeString();
}

function summarizeError(errorText, max = 180) {
  const text = String(errorText || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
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

function gammaLevel(position) {
  const dte = Number(position?.dte || 999);
  const touch = Number(position?.touch_probability || 0);
  if (dte <= 21 || touch >= 0.65) return "High";
  if (dte <= 30 || touch >= 0.55) return "Moderate";
  return "Low";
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

  const [showNetLiquidity, setShowNetLiquidity] = useState(() => {
    try {
      const raw = window.localStorage.getItem(NET_LIQ_VISIBILITY_STORAGE_KEY);
      if (raw === null) return true;
      return raw === "true";
    } catch {
      return true;
    }
  });
  const [debugMode, setDebugMode] = useState(false);
  const [brokerVerification, setBrokerVerification] = useState(null);
  const [verifyingBroker, setVerifyingBroker] = useState(false);
  const [error, setError] = useState("");
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [marketTapeError, setMarketTapeError] = useState("");
  const [pendingRefreshing, setPendingRefreshing] = useState(false);

  const [showRiskContextDetails, setShowRiskContextDetails] = useState(false);
  const [showPortfolioStatusDetails, setShowPortfolioStatusDetails] = useState(false);

  const [smtpHealth, setSmtpHealth] = useState({
    status: "FAIL",
    last_error: "",
    last_checked_at: null,
    recipient: "anirudh.annamaneni1@gmail.com",
  });
  const [smtpTesting, setSmtpTesting] = useState(false);

  const [positionActionBusy, setPositionActionBusy] = useState({});
  const [closingPreviews, setClosingPreviews] = useState({});
  const [demoReportedCloses, setDemoReportedCloses] = useState({});
  const [reviewFilter, setReviewFilter] = useState("all");
  const [capitalEfficiencySort, setCapitalEfficiencySort] = useState("best");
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

  const runBrokerVerification = async () => {
    setVerifyingBroker(true);
    try {
      const response=await fetch(API_BASE + '/api/debug/broker-verification',{method:'POST'});
      if(!response.ok)throw new Error('Verification request failed');
      setBrokerVerification(await response.json());
    } catch { setBrokerVerification({status:'UNAVAILABLE',checks:[]}); }
    finally { setVerifyingBroker(false); }
  };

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

  const requestClosingPreview = async (item) => {
    const key = item.positionKey;
    if (demoMode) {
      const fixture = item.demoClosingPreview || {status:'UNAVAILABLE',simulated:true,error:'Demo preview unavailable'};
      const now = new Date();
      setClosingPreviews(prev => ({...prev,['demo:' + key]:{...fixture,createdAt:now.toISOString(),expiresAt:new Date(now.getTime()+30000).toISOString()}}));
      return;
    }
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
    if (demoMode && actionType === "CLOSED") {
      setDemoReportedCloses(prev => ({...prev,[positionKey]:true}));
      return;
    }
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
  }, [loadReport, demoMode]);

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
    setMarketTapeError("");
  }, [demoMode]);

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

  const pendingReview = data?.pendingOrdersReview || {};
  const pendingTop5 = pendingReview.pendingOrdersTop5 || [];
  const pendingAll = pendingReview.pendingOrdersAll || [];
  const pendingRows = pendingAll.length ? pendingAll : pendingTop5;
  const pendingCountRaw = Number.isFinite(Number(pendingReview.pendingCount))
    ? Number(pendingReview.pendingCount)
    : null;
  const pendingCount = pendingCountRaw === null ? pendingRows.length : pendingCountRaw;
  const hasPendingOrders = pendingCount > 0;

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

  const thetaLimits = dynamicLimits.theta || {};
  const thetaBandMaxUsd = toFinite(thetaLimits?.band_usd?.max);
  const thetaRatio = toFinite(thetaLimits?.ratio);
  const thetaZone = String(thetaLimits?.zone || "N/A").toUpperCase();

  const positions = Array.isArray(data?.positions)
    ? data.positions
    : tickers.flatMap((t) => (t.positions || []).map((p) => ({ ...p, symbol: t.symbol })));
  const hasOpenPositions = positions.length > 0;

  const tradingStatusSummary = data?.debug?.tradingStatusSummary || {};
  const hasTradingRestriction = Boolean(
    tradingStatusSummary.is_closing_only ||
    tradingStatusSummary.is_frozen ||
    tradingStatusSummary.has_margin_call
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

  const noPositionsCleanState =
    !demoMode &&
    fetchState === "OK" &&
    !hasOpenPositions &&
    !hasTradingRestriction &&
    pendingCount === 0;

  const materialDirectionalExposure = (dirExposurePct ?? 0) >= 0.03;

  const showFullRiskContextLayer =
    !isFailedFetch &&
    portfolioStatus === "RED" &&
    regimeMisaligned &&
    materialDirectionalExposure &&
    confidencePass &&
    accelerationWorsening &&
    debounceSatisfied;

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
  const stocksUnavailable = isFailedFetch || (data?.missing_sections || []).includes('positions') || (data?.data_quality?.missing_sections || []).includes('positions') || (!demoMode && !data?.stockHoldings && !data?.stock_holdings);
  const hasCoveredStock = positionCards.some(card => /covered_call|covered_put/i.test(card.position?.structure || card.position?.strategy_type || ''));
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
        positionDescription: row.positionDescription || positionCards.find(card => card.position?.position_key === positionKey || card.positionKey === positionKey)?.position?.strategy_strike_label || "",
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
  }, [capitalEfficiencyData?.positions, capitalEfficiencySort, capitalEfficiencyFilter, closeWinnerByPositionKey, positionCards]);
  const simpleCapital = useMemo(() => capitalEfficiencyView(capitalEfficiencyAllRows), [capitalEfficiencyAllRows]);
  const [showCapitalReviewOnly, setShowCapitalReviewOnly] = useState(false);

  const handleForceRefresh = useCallback(() => {
    loadReport({ showRefreshing: true });
    loadMarketTape();

  }, [loadMarketTape, loadReport]);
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
    setShowRiskContextDetails(showFullRiskContextLayer);
  }, [showFullRiskContextLayer]);

  if (loading && !data) {
    return <main className="app loading">Loading portfolio view...</main>;
  }

  return (
    <main className="app">
      <div className="top-tools">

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
        <label className="demo-toggle" title="Show diagnostic tools">
          <span>Debug mode</span>
          <button type="button" className={`demo-switch ${debugMode ? "on" : "off"}`} role="switch" aria-label="Debug mode" aria-checked={debugMode} onClick={() => setDebugMode(prev => !prev)}><span className="knob" /></button>
        </label>
        {debugMode ? <div className="debug-tools" aria-label="Debug tools">
          <button type="button" className="link-button debug-link" onClick={runSmtpTest} disabled={smtpTesting}>{smtpTesting ? "Testing SMTP..." : "Test SMTP Email"}</button>
          <button type="button" className="link-button debug-link" onClick={exportDebugReport}>Debug Export</button>
          <button type="button" className="link-button debug-link" disabled={verifyingBroker || demoMode} onClick={runBrokerVerification}>{verifyingBroker ? "Verifying broker…" : "Verify live broker"}</button>
        </div> : null}
      </div>

      {debugMode && brokerVerification ? <section className="data-state-banner" role="status"><strong>Broker verification: {brokerVerification.status}</strong><p>No orders submitted.</p><ul>{(brokerVerification.checks || []).map(check=><li key={check.name}>{check.name}: {check.status}{check.reason ? " · " + check.reason : ""}</li>)}</ul></section> : null}
      <section className={`data-state-banner ${dataStateTone}`}>
        {dataStateWithSmtp}
        {data?.connection ? <div className="connection-indicator" role="status" aria-label="Broker connection health">
          <span className={data.connection.safeToReview ? "connection-ready" : "connection-limited"}>{demoMode ? 'Demo connections' : data.connection.safeToReview ? 'Connected & reconciled' : 'Data needs verification'}</span>
          <span>Market: {data.connection.market}</span>
          <span>Account: {data.connection.account}</span>
          <span>Synced: {data.connection.accountSyncAt ? new Date(data.connection.accountSyncAt).toLocaleTimeString() : 'Not confirmed'}</span>
          <span>Reconciliation: {data.connection.reconciliation}</span>
        </div> : null}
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

                        const premiumCollectedUsd = toFinite(
                          card?.premiumCollectedUsd ?? p.premium_collected_usd ?? ticker.premium_collected_usd
                        );

                        const dteBadge = dte !== null ? `${dte} DTE` : "DTE N/A";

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
                        const preview = closingPreviews[(demoMode ? "demo:" : "") + dailyActionItem?.positionKey];
                        const decisionSummary = dailyActionItem?.decisionSummary;
                        const quoteTime = decisionSummary?.freshness?.quoteUpdatedAt;
                        const quoteMs = quoteTime ? Date.parse(quoteTime) : NaN;
                        const quoteAge = Number.isFinite(quoteMs) ? Math.max(0, Math.floor((Date.now() - quoteMs) / 1000)) : null;
                        const freshnessLabel = (decisionSummary?.freshness?.status === "STALE" || (quoteAge !== null && quoteAge > (decisionSummary?.freshness?.staleAfterSeconds ?? 900))) ? "Market data stale" : quoteAge === null ? "Quote time unavailable" : `Market update ${quoteAge < 60 ? `${quoteAge}s` : `${Math.floor(quoteAge / 60)}m`} ago`;
                        const dailyActionItemTone = dailyActionTone(dailyActionItem?.status, dailyActionItem?.verdict);
                        const dailyActionLabel = dailyActionItem
                          ? dailyActionItem?.recommendation || dailyActionShortLabel(dailyActionItem?.verdict, dailyActionItem?.verdictLabel)
                          : "";

                        const canReview = tier !== "GREEN" || Boolean(dailyActionItem);
                        const rowKey = `open-row-${String(card?.positionKey || positionIdKey || `${symbolKey}-${strategyKey || "strategy"}-${String(p.expiration_cycle || p.expiration_date || "NA")}`)}`;
                        const isExpanded = Boolean(expandedOpenPositionRows[rowKey]);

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
                                {(dailyActionItem?.reviewState === "PENDING_BROKER" || (demoMode && demoReportedCloses[dailyActionItem?.positionKey])) ? <span>Pending broker confirmation</span> : dailyActionItem?.acknowledged ? <span>Reviewed</span> : null}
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
                                    <button type="button" className="mini-button" disabled={preview?.status === 'LOADING'} onClick={() => requestClosingPreview(dailyActionItem)}>{preview?.status === 'LOADING' ? 'Checking broker…' : demoMode ? 'Simulate closing preview' : 'Validate closing preview'}</button>
                                    {preview?.error ? <p role="alert">{preview.error}</p> : null}
                                    {preview?.status === 'VALIDATED' ? <div aria-live="polite">
                                      <p>{Date.parse(preview.expiresAt) > Date.now() ? preview.simulated ? 'Simulated validation — demo only' : 'Broker validated' : 'Preview expired — validate again'} · {new Date(preview.createdAt).toLocaleTimeString()}</p>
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
                                    <button type="button" className="mini-button" disabled={Boolean(positionActionBusy[dailyActionItem.positionKey + ':CLOSED']) || (demoMode && (demoReportedCloses[dailyActionItem.positionKey] || dailyActionItem.reviewState === 'PENDING_BROKER'))} onClick={() => runPositionManagementAction(dailyActionItem, 'CLOSED')}>{demoMode ? 'Simulate completed close' : 'Record completed close'}</button>
                                    <p className="metric-helper">Records a completed broker trade in history; does not place an order. Demo simulations stay in this session.</p>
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
                <div><h2>Capital Efficiency</h2><p className="metric-helper">Compare daily option decay with the capital tied up in each strategy.</p></div>
              </div>
              {!simpleCapital.rows.length ? (
                <div className="capital-empty-state"><p>Efficiency data is not available yet.</p><p className="metric-helper">Refresh to load strategy-level capital and theta.</p><button type="button" className="mini-button" disabled={refreshing} onClick={() => loadReport({showRefreshing:true})}>{refreshing ? "Refreshing…" : "Refresh data"}</button></div>
              ) : <>
                <div className="capital-simple-summary">
                  <div><span>Capital tracked</span><strong>{simpleCapital.pricedCount ? fmtUsd(simpleCapital.capital) : "Unavailable"}</strong></div>
                  <div><span>Estimated decay / day</span><strong>{simpleCapital.pricedCount ? fmtUsd(simpleCapital.theta) : "Unavailable"}</strong></div>
                  <div><span>Review efficiency</span><strong>{simpleCapital.reviewCount} strategies</strong></div>
                </div>
                <div className="capital-simple-toolbar">
                  <span className="metric-helper">{simpleCapital.pricedCount} of {simpleCapital.rows.length} strategies have capital and theta data{simpleCapital.unratedCount ? ' · ' + simpleCapital.unratedCount + ' not rated' : ''}</span>
                  <label className="capital-efficiency-toggle"><input type="checkbox" checked={showCapitalReviewOnly} onChange={event => setShowCapitalReviewOnly(event.target.checked)} />Needs review only</label>
                </div>
                <div className="capital-simple-list">
                  {simpleCapital.rows.filter(row=>!showCapitalReviewOnly || row.needsReview).map(row=><details className={`capital-simple-row efficiency-status-${row.color}`} key={row.position_key}>
                    <summary>
                      <div><strong>{row.symbol}</strong><span className="metric-helper">{row.strategyLabel || formatStrategyLabel(row.strategyType)}{row.positionDescription ? " · " + row.positionDescription : ""}</span></div>
                      <div><span className="metric-helper">{row.covered ? "Stock capital" : "Buying power"}</span><strong>{row.capital == null ? "Unavailable" : fmtUsd(row.capital)}</strong></div>
                      <div><span className="metric-helper">Decay / day</span><strong>{row.theta == null ? "Unavailable" : fmtUsd(row.theta)}</strong></div>
                      <span className={`capital-status-chip efficiency-${row.color}`}><span aria-hidden="true">● </span>{row.label}</span>
                    </summary>
                    <div className="capital-simple-explanation">
                      <p>{row.explain || "An efficiency rating is unavailable. Capital and daily decay are shown where known."}</p>
                      <p>Estimated daily decay per $1,000: {row.ratio == null ? "Unavailable" : fmtUsd(row.ratio*1000)}. {row.covered ? "Uses covered stock market value." : "Uses strategy buying power."}</p>
                      <p className="metric-helper">Efficiency describes capital usage. Follow Daily Action Items for trade management.</p>
                    </div>
                  </details>)}
                  {showCapitalReviewOnly && !simpleCapital.reviewCount ? <p className="metric-helper">No rated strategies need an efficiency review.</p> : null}
                </div>
                <details className="position-secondary-details"><summary>How to read this</summary><p className="metric-helper">Green: efficient; yellow: neutral or monitor; red: needs efficiency review. Grey: insufficient data. Colors use the server’s capital efficiency rating, not the position management state. Daily decay is estimated theta, not guaranteed income. Capital tracked includes buying power for options and stock market value for covered strategies. Totals cover only rows with both figures available.</p></details>
              </>}
            </section>
          ) : null}

          <section className={`panel stock-holdings-panel ${!stockHoldingRows.length ? "stock-holdings-empty-panel" : ""}`}>
            <div className="stock-holdings-head">
              <div>
                <h2>Stock Holdings</h2>
                {stockHoldingRows.length ? <p className="metric-helper">Stock inventory tracked separately from options strategies.</p> : null}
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
              <div className="stock-empty-state" role="status">
                <span className="stock-empty-icon" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><path d="m16 5 12 6-12 6-12-6 12-6Zm-12 12 12 6 12-6M4 23l12 6 12-6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg></span>
                <div className="stock-empty-copy">
                  <strong>{stocksUnavailable ? "Stock holdings couldn’t be verified" : hasCoveredStock ? "Your shares are part of covered strategies" : "No standalone stock holdings"}</strong>
                  <p>{stocksUnavailable ? "Refresh account data to check your stock inventory." : hasCoveredStock ? "Covered shares appear with their option strategy. Any remaining shares will appear here." : "Unpaired shares will appear here when held in your account."}</p>
                  {isIdleFetch && !stocksUnavailable ? <span className="metric-helper">Based on the last available account snapshot.</span> : null}
                </div>
                {stocksUnavailable ? <button type="button" className="mini-button" disabled={refreshing} onClick={() => loadReport({showRefreshing:true})}>{refreshing ? "Refreshing…" : "Refresh holdings"}</button> : <span className="stock-empty-badge">{hasCoveredStock ? "Grouped with options" : "No stock inventory"}</span>}
              </div>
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
