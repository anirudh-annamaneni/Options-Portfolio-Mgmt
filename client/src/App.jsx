import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import StatusBadge from "./components/StatusBadge.jsx";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:8787";

function clamp(value, min = 0, max = 1) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function fmtUsd(v) {
  return `$${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

function fmtPct(v) {
  return `${(Number(v || 0) * 100).toFixed(1)}%`;
}

function fmtPctFixed(v, digits = 1) {
  return `${(Number(v || 0) * 100).toFixed(digits)}%`;
}

function fmtSigned(value, digits = 2) {
  const n = Number(value || 0);
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;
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

function toneFromStatus(status) {
  const s = String(status || "").toUpperCase();
  if (s === "RED") return "bad";
  if (s === "ORANGE" || s === "YELLOW") return "warn";
  return "good";
}

function checklistLine(ok, text) {
  return `${ok ? "✓" : "•"} ${text}`;
}

function gammaLevel(position) {
  const dte = Number(position?.dte || 999);
  const touch = Number(position?.touch_probability || 0);
  if (dte <= 21 || touch >= 0.65) return "High";
  if (dte <= 30 || touch >= 0.55) return "Moderate";
  return "Low";
}

function trendArrow(value) {
  if (value > 0) return "↑";
  if (value < 0) return "↓";
  return "→";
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
    title: "Profit Progress",
    value: `Profit: ${fmtPct(profitPct)} (Target 50%)${profitPct >= 0.5 ? " ✔" : ""}`,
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

export default function App() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [pendingRefreshing, setPendingRefreshing] = useState(false);
  const [showAllPending, setShowAllPending] = useState(false);
  const [openGuardrailId, setOpenGuardrailId] = useState("");
  const [showGuardrailBreakdown, setShowGuardrailBreakdown] = useState(false);
  const [showMaintenanceLane, setShowMaintenanceLane] = useState(false);
  const latestReportVersionRef = useRef(0);
  const latestBundleIdRef = useRef("");

  const applyIncomingReport = useCallback((payload) => {
    const wrappedReport = payload?.report && typeof payload.report === "object" ? payload.report : payload;
    if (!wrappedReport || typeof wrappedReport !== "object") return;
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
    setError(wrappedReport.error || "");
  }, []);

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
      const resp = await fetch(`${API_BASE}/api/report`);
      if (!resp.ok) throw new Error(`Request failed (${resp.status})`);
      const json = await resp.json();
      applyIncomingReport(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch report");
    } finally {
      setLoading(false);
      if (showRefreshing) setRefreshing(false);
    }
  }, [applyIncomingReport]);

  useEffect(() => {
    loadReport();
    const interval = setInterval(() => loadReport(), 60000);
    return () => clearInterval(interval);
  }, [loadReport]);

  useEffect(() => {
    const stream = new EventSource(`${API_BASE}/api/stream/report`);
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
  }, [applyIncomingReport]);

  useEffect(() => {
    setShowErrorDetails(false);
  }, [error]);

  const account = data?.account || {};
  const portfolio = data?.portfolio || {};
  const tickers = data?.tickers || [];
  const alerts = portfolio.alerts || [];
  const pendingReview = data?.pendingOrdersReview || {};
  const pendingTop5 = pendingReview.pendingOrdersTop5 || [];
  const pendingAll = pendingReview.pendingOrdersAll || [];
  const pendingRows = showAllPending ? pendingAll : pendingTop5;

  const bprPct = Number(account.bpr_used_pct_netliq || 0);
  const delta = Number(portfolio.net_beta_weighted_delta || 0);
  const theta = Number(portfolio.net_theta_usd_per_day || 0);
  const health = Number(portfolio.health_score || 0);
  const deltaChange = Number(portfolio.metrics?.delta_change_1d || 0);
  const netLiq = Number(account.net_liq_usd || 0);
  const dynamicLimits = portfolio.dynamic_limits || {};

  const bprCapPct = Number(dynamicLimits.bpr_max_pct || 0.6);
  const bprWatchPct = Number(dynamicLimits.bpr_watch_pct || Math.max(0.45, bprCapPct - 0.1));
  const deltaLimitAbs = Number(dynamicLimits.delta_abs_limit || Math.max(10, netLiq * 0.0004 || 20));
  const deltaWatchAbs = Number(dynamicLimits.delta_watch_abs || deltaLimitAbs * 0.8);
  const shortDeltaWatch = Number(dynamicLimits.short_delta_watch || 0.3);
  const shortDeltaActNow = Number(dynamicLimits.short_delta_act_now || 0.35);
  const dtePrepareMax = Number(dynamicLimits.dte_prepare_max || 25);
  const dteHardMin = Number(dynamicLimits.dte_hard_min || 21);
  const thetaLimits = dynamicLimits.theta || {};
  const thetaBandMinUsd = Number(thetaLimits?.band_usd?.min || netLiq * 0.002);
  const thetaBandMaxUsd = Number(thetaLimits?.band_usd?.max || netLiq * 0.003);
  const thetaHardUsd = Number(thetaLimits?.hard_usd || Math.max(netLiq * 0.006, thetaBandMaxUsd * 1.2));
  const thetaRatio = Number(thetaLimits?.ratio || (netLiq > 0 ? theta / netLiq : 0));
  const thetaZone = String(thetaLimits?.zone || "MODERATE").toUpperCase();
  const volatilityRegime = String(dynamicLimits.volatility_regime || "NORMAL").toUpperCase();
  const positions = tickers.flatMap((t) => (t.positions || []).map((p) => ({ ...p, symbol: t.symbol })));
  const profitCandidates = positions.filter((p) => Number(p.profit_pct_of_max_profit || 0) >= 0.5);
  const nearExpiry = positions.filter((p) => Number(p.dte || 999) <= dteHardMin);
  const techConcentrationPct = Number(portfolio.tech_bpr_pct_total_bpr || 0);
  const dteCompliantCount = positions.filter((p) => Number(p.dte || 0) >= 30 && Number(p.dte || 0) <= 60).length;
  const dteCompliancePct = positions.length ? dteCompliantCount / positions.length : 1;
  const maxShortDelta = positions.reduce((max, p) => Math.max(max, Number(p.short_strike_abs_delta_max || 0)), 0);
  const nearestDte = positions
    .map((p) => Number(p.dte))
    .filter((dteVal) => Number.isFinite(dteVal))
    .reduce((min, dteVal) => Math.min(min, dteVal), Infinity);
  const nearestDteValue = Number.isFinite(nearestDte) ? nearestDte : null;
  const hasNearTermDte = nearestDteValue !== null && nearestDteValue <= dtePrepareMax;

  const mode = useMemo(() => {
    if (dynamicLimits.risk_mode) return String(dynamicLimits.risk_mode).toUpperCase();
    if (portfolio.status === "RED" || bprPct >= bprCapPct || hasNearTermDte || techConcentrationPct >= 0.75) return "DEFENSIVE";
    if (bprPct <= Math.max(0.3, bprWatchPct - 0.1) && !hasNearTermDte && techConcentrationPct < 0.6) return "AGGRESSIVE";
    return "NORMAL";
  }, [dynamicLimits.risk_mode, portfolio.status, bprPct, bprCapPct, bprWatchPct, hasNearTermDte, techConcentrationPct]);

  const refreshPendingOrders = useCallback(async () => {
    setPendingRefreshing(true);
    try {
      await fetch(`${API_BASE}/api/pending-orders/refresh`, { method: "POST" });
      await loadReport();
    } finally {
      setPendingRefreshing(false);
    }
  }, [loadReport]);

  const riskPills = [
    {
      label: "Capital",
      value: bprPct <= bprCapPct ? "Safe" : "Needs Attention",
      tone: toneFromStatus(bprPct <= bprCapPct ? "GREEN" : "RED"),
      icon: bprPct <= bprCapPct ? "✔" : "⚠",
    },
    {
      label: "Gamma",
      value: nearExpiry.length ? "Rising Risk" : "Controlled",
      tone: toneFromStatus(nearExpiry.length ? "ORANGE" : "GREEN"),
      icon: nearExpiry.length ? "⚠" : "✔",
    },
    {
      label: "Direction",
      value: Math.abs(delta) <= deltaLimitAbs ? "Balanced" : "Outside Limits",
      tone: toneFromStatus(Math.abs(delta) <= deltaLimitAbs ? "GREEN" : "ORANGE"),
      icon: Math.abs(delta) <= deltaLimitAbs ? "✔" : "⚠",
    },
    {
      label: "Execution",
      value: "Within Plan",
      tone: toneFromStatus("GREEN"),
      icon: "✔",
    },
  ];

  const guardrails = useMemo(() => {
    const topTickerBpr = [...tickers]
      .sort((a, b) => Number(b.ticker_bpr_usd || 0) - Number(a.ticker_bpr_usd || 0))
      .slice(0, 2)
      .map((t) => `${t.symbol}: ${fmtUsd(t.ticker_bpr_usd)}`);
    const topShortDeltaPositions = [...positions]
      .sort((a, b) => Number(b.short_strike_abs_delta_max || 0) - Number(a.short_strike_abs_delta_max || 0))
      .slice(0, 2)
      .map((p) => `${p.symbol} ${String(p.structure || "").replaceAll("_", " ")} (${Number(p.short_strike_abs_delta_max || 0).toFixed(2)})`);
    const nearestDtePositions = [...positions]
      .sort((a, b) => Number(a.dte || 999) - Number(b.dte || 999))
      .slice(0, 2)
      .map((p) => `${p.symbol} ${String(p.structure || "").replaceAll("_", " ")} (${p.dte ?? "N/A"} DTE)`);

    const absDelta = Math.abs(delta);
    const deltaStatus = absDelta > deltaLimitAbs ? "fail" : absDelta >= deltaWatchAbs ? "watch" : "pass";
    const deltaMeter = clamp(absDelta / deltaLimitAbs);

    const bprStatus = bprPct > bprCapPct ? "fail" : bprPct >= bprWatchPct ? "watch" : "pass";
    const bprMeter = clamp(bprPct / bprCapPct);

    const shortDeltaStatus = maxShortDelta > shortDeltaActNow ? "fail" : maxShortDelta >= shortDeltaWatch ? "watch" : "pass";
    const shortDeltaMeter = clamp(maxShortDelta / shortDeltaActNow);

    const dteStatus =
      nearestDteValue === null ? "pass" : nearestDteValue <= dteHardMin ? "fail" : nearestDteValue <= dtePrepareMax ? "watch" : "pass";
    const dteMeter =
      nearestDteValue === null
        ? 0
        : nearestDteValue <= dteHardMin
          ? 1
          : nearestDteValue <= dtePrepareMax
            ? 0.8 + clamp((dtePrepareMax - nearestDteValue) / Math.max(1, dtePrepareMax - dteHardMin)) * 0.2
            : clamp((45 - nearestDteValue) / 40, 0, 0.79);

    const thetaStatus = theta > thetaHardUsd ? "fail" : theta < thetaBandMinUsd || theta > thetaBandMaxUsd ? "watch" : "pass";
    const thetaMeter = thetaHardUsd > 0 ? clamp(theta / thetaHardUsd) : 0;

    return [
      {
        id: "delta",
        label: "Portfolio Delta",
        tooltip: "Beta-weighted portfolio delta measured against a net-liquidity-scaled envelope.",
        status: deltaStatus,
        currentLabel: `${delta >= 0 ? "+" : ""}${delta.toFixed(1)}`,
        thresholdLabel: `Dynamic envelope ±${deltaLimitAbs.toFixed(1)}`,
        meter: deltaMeter,
        meterLabel: `${Math.round(deltaMeter * 100)}% of envelope`,
        contributors: topShortDeltaPositions.length ? topShortDeltaPositions : ["No major directional contributors detected."],
        recommendation:
          deltaStatus === "fail"
            ? "Rebalance directional exposure now."
            : deltaStatus === "watch"
              ? "Approaching delta cap. Avoid directional adds."
              : "No action required.",
      },
      {
        id: "bpr",
        label: "BPR Used",
        tooltip: "Buying power used relative to net liquidity with volatility-adjusted cap.",
        status: bprStatus,
        currentLabel: fmtPct(bprPct),
        thresholdLabel: `Vol-adjusted cap ${fmtPct(bprCapPct)}`,
        meter: bprMeter,
        meterLabel: `${Math.round(bprMeter * 100)}% of envelope`,
        contributors: topTickerBpr.length ? topTickerBpr : ["No open ticker-level BPR contributors."],
        recommendation:
          bprStatus === "fail"
            ? "Reduce largest positions and freeze new trades."
            : bprStatus === "watch"
              ? "Approaching BPR cap. Keep new size small."
              : "No action required.",
      },
      {
        id: "short_delta",
        label: "Max Short Delta",
        tooltip: "Absolute delta of short option legs, a proxy for touch risk.",
        status: shortDeltaStatus,
        currentLabel: maxShortDelta.toFixed(2),
        thresholdLabel: `Watch ${shortDeltaWatch.toFixed(2)} / Hard ${shortDeltaActNow.toFixed(2)}`,
        meter: shortDeltaMeter,
        meterLabel: `${Math.round(shortDeltaMeter * 100)}% of envelope`,
        contributors: topShortDeltaPositions.length ? topShortDeltaPositions : ["No short-option delta contributors found."],
        recommendation:
          shortDeltaStatus === "fail"
            ? "Adjust challenged side or reduce size."
            : shortDeltaStatus === "watch"
              ? "Monitor closely and prepare roll plan."
              : "No action required.",
      },
      {
        id: "nearest_dte",
        label: "Nearest DTE",
        tooltip: "Closest expiration across positions. Gamma risk accelerates inside the active acceleration zone.",
        status: dteStatus,
        currentLabel: nearestDteValue === null ? "N/A" : String(nearestDteValue),
        thresholdLabel: `Acceleration zone ≤ ${dteHardMin} DTE`,
        meter: dteMeter,
        meterLabel: nearestDteValue === null ? "No expirations" : `${Math.round(dteMeter * 100)}% to envelope`,
        contributors: nearestDtePositions.length ? nearestDtePositions : ["No open option expirations tracked."],
        recommendation:
          dteStatus === "fail"
            ? "Close or roll positions inside 21 DTE."
            : dteStatus === "watch"
              ? "Prepare close/roll plan for near-term expiry."
              : "No action required.",
      },
      {
        id: "theta",
        label: "Theta Yield",
        tooltip: "Net theta measured as a net-liquidity yield with volatility-regime target bands.",
        status: thetaStatus,
        currentLabel: `${fmtPctFixed(thetaRatio, 3)} (${thetaZone})`,
        thresholdLabel: `Band ${fmtUsd(thetaBandMinUsd)}-${fmtUsd(thetaBandMaxUsd)} | Hard ${fmtUsd(thetaHardUsd)}`,
        meter: thetaMeter,
        meterLabel:
          thetaStatus === "pass"
            ? "Inside target range"
            : theta < thetaBandMinUsd
              ? `${Math.round(clamp((thetaBandMinUsd - theta) / Math.max(thetaBandMinUsd, 1)) * 100)}% below band`
              : theta > thetaHardUsd
                ? `${Math.round(clamp((theta - thetaHardUsd) / Math.max(thetaHardUsd, 1)) * 100)}% over hard limit`
                : `${Math.round(clamp((theta - thetaBandMaxUsd) / Math.max(thetaBandMaxUsd, 1)) * 100)}% above band`,
        contributors: topTickerBpr.length ? topTickerBpr : ["No major theta contributors detected."],
        recommendation:
          thetaStatus === "fail"
            ? "Reduce high-theta exposure."
            : thetaStatus === "watch"
              ? "Theta is near edge of target. Monitor before adding size."
              : "No action required.",
      },
    ];
  }, [
    tickers,
    positions,
    delta,
    bprPct,
    maxShortDelta,
    nearestDteValue,
    theta,
    deltaLimitAbs,
    deltaWatchAbs,
    bprCapPct,
    bprWatchPct,
    shortDeltaWatch,
    shortDeltaActNow,
    dteHardMin,
    dtePrepareMax,
    thetaBandMinUsd,
    thetaBandMaxUsd,
    thetaHardUsd,
    thetaRatio,
    thetaZone,
  ]);

  const passCount = guardrails.filter((g) => g.status === "pass").length;
  const watchCount = guardrails.filter((g) => g.status === "watch").length;
  const failCount = guardrails.filter((g) => g.status === "fail").length;
  const closestGuardrail = [...guardrails].sort((a, b) => b.meter - a.meter)[0];
  const priorityQueue = portfolio.priority_queue || { act_now: [], prepare: [], maintain: [] };
  const isGreenPortfolio = String(portfolio.status || "").toUpperCase() === "GREEN";
  const hasUrgencyQueue = (priorityQueue.act_now?.length || 0) > 0 || (priorityQueue.prepare?.length || 0) > 0;
  const showPriorityColumns =
    hasUrgencyQueue ||
    !isGreenPortfolio ||
    (showMaintenanceLane && (priorityQueue.maintain?.length || 0) > 0);
  const guardrailsClean = failCount === 0 && watchCount === 0;
  const hasOpenPositions = positions.length > 0;
  const closestGuardrailSummary = closestGuardrail
    ? `${closestGuardrail.label} (${Math.round(closestGuardrail.meter * 100)}% of envelope)`
    : "N/A";

  useEffect(() => {
    setShowGuardrailBreakdown(!guardrailsClean);
    if (guardrailsClean) setOpenGuardrailId("");
  }, [guardrailsClean]);

  if (loading && !data) {
    return <main className="app loading">Loading portfolio view...</main>;
  }

  return (
    <main className="app">
      {error ? (
        <section className="banner banner-collapsible">
          <div className="banner-line">
            <strong>Live data issue:</strong> {summarizeError(error)}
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

      <section className="hero-card">
        <div className="hero-left">
          <p className="eyebrow">Daily Review Summary</p>
          <h1>Portfolio Health: {health} / 100</h1>
          <div className="hero-status-row">
            <StatusBadge status={portfolio.status || "UNKNOWN"} />
            <span className="mode-pill">Mode: {mode}</span>
          </div>
          <p className="hero-decision">
            {alerts.length ? "Portfolio needs focused action today." : "Portfolio is stable. No action required today."}
          </p>
          <div className="micro-grid">
            {riskPills.map((pill) => (
              <span key={pill.label} className={`micro ${pill.tone}`}>
                {pill.icon} {pill.label} {pill.value}
              </span>
            ))}
          </div>
          <div className="compliance-inline">
            <span>{checklistLine(dteCompliancePct >= 0.6, `45 DTE Rule: ${Math.round(dteCompliancePct * 100)}% compliant`)}</span>
            <span>{checklistLine(nearExpiry.length === 0, "21 DTE Rule: No positions near expiration")}</span>
            <span>{checklistLine(profitCandidates.length >= 0, `50% Profit Rule: ${profitCandidates.length} candidate(s)`)}</span>
          </div>
        </div>
        <div className="hero-right">
          <button type="button" className="refresh-button" onClick={() => loadReport({ showRefreshing: true })} disabled={refreshing}>
            {refreshing ? "Refreshing..." : "Force Refresh"}
          </button>
          {import.meta.env.DEV ? (
            <button type="button" className="refresh-button" onClick={exportDebugReport}>
              Debug Export
            </button>
          ) : null}
          <div className="subtle">
            <p>Since Yesterday</p>
            <p>{Math.abs(deltaChange) < 2 ? "No material changes." : "Changes detected."}</p>
            <p>Delta: {delta >= 0 ? "+" : ""}{delta.toFixed(1)} ({trendArrow(-deltaChange)} {Math.abs(deltaChange).toFixed(1)})</p>
            <p>Theta: {fmtUsd(theta)} ({Math.abs(theta - Number(portfolio.metrics?.net_theta || theta)) < 3 ? "Stable" : "Changed"})</p>
            <p>Risk Level: {alerts.length ? "Changed" : "Unchanged"}</p>
          </div>
        </div>
      </section>

      <section className="metrics-strip">
        <article className="metric-card metric-secondary">
          <p className="metric-label">Net Liquidity</p>
          <p className="metric-value">{fmtUsd(account.net_liq_usd)}</p>
          <p className="metric-helper">Portfolio base capital</p>
        </article>
        <article className="metric-card">
          <p className="metric-label">Capital</p>
          <p className="metric-value">{fmtUsd(account.bpr_used_usd)}</p>
          <p className="metric-helper">{fmtPct(bprPct)} of {fmtPct(bprCapPct)} vol-adjusted cap</p>
          <div className="bar"><span style={{ width: `${barPct(bprPct, bprCapPct)}%` }} /></div>
        </article>
        <article className="metric-card">
          <p className="metric-label">Direction</p>
          <p className="metric-value">{delta >= 0 ? "+" : ""}{delta.toFixed(1)}</p>
          <p className="metric-helper">Dynamic envelope ±{deltaLimitAbs.toFixed(1)}</p>
          <div className="bar"><span style={{ width: `${barPct(Math.abs(delta), deltaLimitAbs)}%` }} /></div>
        </article>
        <article className="metric-card">
          <p className="metric-label">Theta Yield</p>
          <p className="metric-value">{fmtUsd(theta)}</p>
          <p className="metric-helper">{fmtPctFixed(thetaRatio, 3)} ({thetaZone} zone)</p>
          <div className="bar"><span style={{ width: `${barPct(theta, thetaBandMaxUsd)}%` }} /></div>
        </article>
      </section>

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
            <strong>System Stable</strong>
            <span>No priority actions today.</span>
            {priorityQueue.maintain?.length ? (
              <button type="button" className="link-button" onClick={() => setShowMaintenanceLane((v) => !v)}>
                {showMaintenanceLane ? "Hide Maintenance" : `Show Maintenance (${priorityQueue.maintain.length})`}
              </button>
            ) : null}
          </div>
        )}
      </section>

      <section className="panel pending-panel">
        <div className="pending-header">
          <h2>Pending Orders Review (Top 5)</h2>
          <div className="pending-controls">
            <button type="button" className="refresh-button" onClick={refreshPendingOrders} disabled={pendingRefreshing}>
              {pendingRefreshing ? "Refreshing..." : "Refresh"}
            </button>
            <span className="metric-helper">Last pulled: {pendingReview.lastPulled ? new Date(pendingReview.lastPulled).toLocaleTimeString() : "N/A"}</span>
            <span className="metric-helper">Pending: {pendingReview.pendingCount || 0}</span>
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
                    <span className="chip">If filled Δ {fmtSigned(row.post_fill_deltas?.after?.net_delta - row.post_fill_deltas?.before?.net_delta, 2)}</span>
                    <span className="chip">If filled θ {fmtSigned(row.post_fill_deltas?.after?.net_theta - row.post_fill_deltas?.before?.net_theta, 2)}</span>
                    <span className="chip">If filled BPR {fmtSigned((row.post_fill_deltas?.after?.bpr_used_pct - row.post_fill_deltas?.before?.bpr_used_pct) * 100, 1)}%</span>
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
        {pendingAll.length > 5 ? (
          <button type="button" className="link-button" onClick={() => setShowAllPending((v) => !v)}>
            {showAllPending ? `Show top 5` : `View all (${pendingAll.length})`}
          </button>
        ) : null}
      </section>

      <section className="snapshot-grid">
        {hasOpenPositions ? (
          tickers.map((ticker) => {
            const p = ticker.positions?.[0];
            if (!p) return null;
            const tier = tierFromTickerStatus(ticker.status);
            const isGreenTier = tier === "GREEN";
            const profitPct = clamp(Number(p.profit_pct_of_max_profit || 0));
            const isProfitLockCandidate = profitPct >= 0.5;
            const primarySignal = primarySignalByTier({
              tier,
              position: p,
              profitPct,
              shortDeltaActNow,
              shortDeltaWatch,
            });
            const decisionLine = decisionByTier({ tier, isProfitLockCandidate });
            const buttonConfig = actionButtonByTier({ tier, isProfitLockCandidate });
            const shortDelta = Number(p.short_strike_abs_delta_max || 0);
            const touch = Number(p.touch_probability || 0);
            const dte = Number(p.dte || 999);
            const riskBarPct = barPct(shortDelta, shortDeltaActNow);
            const compactMetricsGreen = `Short Δ ${shortDelta.toFixed(2)} · Touch ${fmtPct(touch)} · DTE ${Number.isFinite(dte) ? dte : "N/A"}`;
            const structureLabel = String(p.structure || "").replaceAll("_", " ").toLowerCase();
            const autoExpanded = tier !== "GREEN";
            const greenOutcome = isProfitLockCandidate ? "Profit target reached ✔" : "On plan ✔";
            const showActionButton = !isGreenTier || isProfitLockCandidate;

            const riskSnapshotContent = (
              <div className="risk-snapshot-grid">
                <span>Short Delta: {shortDelta.toFixed(2)}{tier === "YELLOW" && shortDelta >= shortDeltaWatch ? " (Rising)" : ""}</span>
                <span>Touch: {fmtPct(touch)}</span>
                <span>Gamma Risk: {gammaLevel(p)}</span>
                <span>DTE: {Number.isFinite(dte) ? dte : "N/A"}</span>
              </div>
            );

            return (
              <article key={ticker.symbol} className={`panel snapshot-card snapshot-tier-${tier.toLowerCase()}`}>
                <div className="snapshot-head">
                  <h3>{ticker.symbol}</h3>
                  {showActionButton ? (
                    <button type="button" className={`tier-action-button tone-${buttonConfig.tone}`}>
                      {buttonConfig.label}
                    </button>
                  ) : null}
                </div>
                <p className="subtle">{structureLabel} · {p.dte ?? "N/A"} DTE</p>

                {isGreenTier ? (
                  <>
                    <p className="green-outcome">{greenOutcome}</p>
                    <p className="compact-risk-line">{compactMetricsGreen}</p>
                    <details className="risk-snapshot-details tier-green">
                      <summary>Risk Snapshot</summary>
                      {riskSnapshotContent}
                    </details>
                  </>
                ) : (
                  <>
                    <div className="primary-signal">
                      <p className="metric-helper">{primarySignal.title}</p>
                      <div className="risk-primary-bar">
                        <span style={{ width: `${riskBarPct}%` }} />
                      </div>
                      <p className="signal-value">{primarySignal.value}</p>
                    </div>
                    <p className={`decision-line decision-${tier.toLowerCase()}`}>{decisionLine}</p>
                    <div className={`risk-snapshot-expanded tier-${tier.toLowerCase()}`}>
                      <p className="metric-helper">
                        {autoExpanded ? "Risk Snapshot (auto-expanded)" : "Risk Snapshot"}
                      </p>
                      {riskSnapshotContent}
                    </div>
                  </>
                )}
              </article>
            );
          })
        ) : (
          <article className="panel empty-positions-card">
            <div className="empty-positions-icon">🛡</div>
            <h3>No open positions</h3>
            <p>Your portfolio is currently flat. Risk exposure: None.</p>
            <div className="empty-positions-metrics">
              <span>Net Delta: {fmtSigned(0, 1)}</span>
              <span>BPR Used: {fmtPct(0)}</span>
              <span>Theta: {fmtUsd(0)}</span>
            </div>
          </article>
        )}
      </section>

      <section className="panel guardrails-panel">
        <div className="guardrails-head">
          <div>
            <h2>Daily Guardrails</h2>
            <p className="metric-helper">
              Your portfolio vs your rules. If anything fails, your dashboard cannot be fully Green.
            </p>
          </div>
          <button
            type="button"
            className="link-button guardrails-toggle"
            onClick={() => setShowGuardrailBreakdown((v) => !v)}
          >
            {showGuardrailBreakdown ? "Hide rule breakdown" : "View rule breakdown"}
          </button>
        </div>

        <div className="guardrails-summary">
          <span>
            <strong>{guardrailsClean ? "All guardrails within limits ✓" : "Guardrails require review"}</strong>
          </span>
          <span>
            <strong>Closest to limit:</strong> {closestGuardrailSummary}
          </span>
          <span><strong>Rules Passing:</strong> {passCount}/{guardrails.length}</span>
          <span><strong>Volatility Regime:</strong> {volatilityRegime}</span>
        </div>

        {showGuardrailBreakdown || !guardrailsClean ? (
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
                    <div className="guardrail-meter">
                      <span className={`meter-${rule.status}`} style={{ width: `${Math.round(rule.meter * 100)}%` }} />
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
          {failCount === 0 && watchCount === 0
            ? "Portfolio operating inside defined risk boundaries."
            : failCount === 0
              ? `${watchCount} guardrail(s) are approaching limits. No immediate action required, review in weekly rebalance.`
              : `${failCount} guardrail(s) are over limits. Action is required today.`}
        </p>
      </section>
    </main>
  );
}
