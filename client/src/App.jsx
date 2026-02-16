import { useCallback, useEffect, useMemo, useState } from "react";

import StatusBadge from "./components/StatusBadge.jsx";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:8787";
const BPR_CAP_PCT = 0.6;
const BPR_WARN_PCT = 0.55;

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

function fmtSigned(value, digits = 2) {
  const n = Number(value || 0);
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;
}

function barPct(value, cap) {
  if (!Number.isFinite(value) || !Number.isFinite(cap) || cap <= 0) return 0;
  return Math.max(0, Math.min(100, (value / cap) * 100));
}

function tierLabel(ticker, position) {
  const profit = Number(position?.profit_pct_of_max_profit || 0);
  if (profit >= 0.5) return { label: "LOCK PROFIT", tone: "watch" };
  if (ticker.status === "RED") return { label: "ADJUST", tone: "adjust" };
  if (ticker.status === "ORANGE") return { label: "PREPARE", tone: "prepare" };
  if (ticker.status === "YELLOW") return { label: "WATCH", tone: "watch" };
  return { label: "HOLD", tone: "hold" };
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

function isSafeDte(position) {
  return Number(position?.dte || 999) > 21;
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

function topSymbolAction(queue, symbol) {
  const hit = (queue || []).find((item) => String(item.symbol || "").toUpperCase() === String(symbol || "").toUpperCase());
  if (!hit) return "Hold. No immediate action required.";
  return String(hit.action || "")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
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
  const [pendingRefreshing, setPendingRefreshing] = useState(false);
  const [showAllPending, setShowAllPending] = useState(false);
  const [openGuardrailId, setOpenGuardrailId] = useState("");

  const loadReport = useCallback(async ({ showRefreshing = false } = {}) => {
    if (showRefreshing) setRefreshing(true);
    try {
      const resp = await fetch(`${API_BASE}/api/report`);
      if (!resp.ok) throw new Error(`Request failed (${resp.status})`);
      const json = await resp.json();
      setData(json);
      setError(json.error || "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch report");
    } finally {
      setLoading(false);
      if (showRefreshing) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadReport();
    const interval = setInterval(() => loadReport(), 60000);
    return () => clearInterval(interval);
  }, [loadReport]);

  useEffect(() => {
    const stream = new EventSource(`${API_BASE}/api/stream/report`);
    stream.onmessage = (evt) => {
      try {
        const json = JSON.parse(evt.data || "{}");
        if (json && typeof json === "object") {
          setData(json);
          setError(json.error || "");
        }
      } catch {
        // ignore malformed payload
      }
    };
    return () => stream.close();
  }, []);

  const account = data?.account || {};
  const portfolio = data?.portfolio || {};
  const tickers = data?.tickers || [];
  const alerts = portfolio.alerts || [];
  const actionQueue = portfolio.action_queue || [];
  const pendingReview = data?.pendingOrdersReview || {};
  const pendingTop5 = pendingReview.pendingOrdersTop5 || [];
  const pendingAll = pendingReview.pendingOrdersAll || [];
  const pendingRows = showAllPending ? pendingAll : pendingTop5;

  const bprPct = Number(account.bpr_used_pct_netliq || 0);
  const delta = Number(portfolio.net_beta_weighted_delta || 0);
  const theta = Number(portfolio.net_theta_usd_per_day || 0);
  const health = Number(portfolio.health_score || 0);
  const deltaChange = Number(portfolio.metrics?.delta_change_1d || 0);
  const positions = tickers.flatMap((t) => (t.positions || []).map((p) => ({ ...p, symbol: t.symbol })));
  const profitCandidates = positions.filter((p) => Number(p.profit_pct_of_max_profit || 0) >= 0.5);
  const nearExpiry = positions.filter((p) => Number(p.dte || 999) <= 21);
  const techConcentrationPct = Number(portfolio.tech_bpr_pct_total_bpr || 0);
  const dteCompliantCount = positions.filter((p) => Number(p.dte || 0) >= 30 && Number(p.dte || 0) <= 60).length;
  const dteCompliancePct = positions.length ? dteCompliantCount / positions.length : 1;
  const maxShortDelta = positions.reduce((max, p) => Math.max(max, Number(p.short_strike_abs_delta_max || 0)), 0);
  const nearestDte = positions
    .map((p) => Number(p.dte))
    .filter((dteVal) => Number.isFinite(dteVal))
    .reduce((min, dteVal) => Math.min(min, dteVal), Infinity);
  const nearestDteValue = Number.isFinite(nearestDte) ? nearestDte : null;
  const hasNearTermDte = nearestDteValue !== null && nearestDteValue <= 25;

  const mode = useMemo(() => {
    if (portfolio.status === "RED" || bprPct >= BPR_CAP_PCT || hasNearTermDte || techConcentrationPct >= 0.75) return "DEFENSIVE";
    if (bprPct <= 0.35 && !hasNearTermDte && techConcentrationPct < 0.6) return "AGGRESSIVE";
    return "NORMAL";
  }, [portfolio.status, bprPct, hasNearTermDte, techConcentrationPct]);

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
      value: bprPct <= BPR_CAP_PCT ? "Safe" : "Needs Attention",
      tone: toneFromStatus(bprPct <= BPR_CAP_PCT ? "GREEN" : "RED"),
      icon: bprPct <= BPR_CAP_PCT ? "✔" : "⚠",
    },
    {
      label: "Gamma",
      value: nearExpiry.length ? "Rising Risk" : "Controlled",
      tone: toneFromStatus(nearExpiry.length ? "ORANGE" : "GREEN"),
      icon: nearExpiry.length ? "⚠" : "✔",
    },
    {
      label: "Direction",
      value: Math.abs(delta) <= 20 ? "Balanced" : "Outside Limits",
      tone: toneFromStatus(Math.abs(delta) <= 20 ? "GREEN" : "ORANGE"),
      icon: Math.abs(delta) <= 20 ? "✔" : "⚠",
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
    const deltaStatus = absDelta > 20 ? "fail" : absDelta >= 16 ? "watch" : "pass";
    const deltaMeter = clamp(absDelta / 20);

    const bprStatus = bprPct > BPR_CAP_PCT ? "fail" : bprPct >= 0.5 ? "watch" : "pass";
    const bprMeter = clamp(bprPct / BPR_CAP_PCT);

    const shortDeltaStatus = maxShortDelta > 0.35 ? "fail" : maxShortDelta >= 0.3 ? "watch" : "pass";
    const shortDeltaMeter = clamp(maxShortDelta / 0.35);

    const dteStatus =
      nearestDteValue === null ? "pass" : nearestDteValue <= 21 ? "fail" : nearestDteValue <= 25 ? "watch" : "pass";
    const dteMeter =
      nearestDteValue === null
        ? 0
        : nearestDteValue <= 21
          ? 1
          : nearestDteValue <= 25
            ? 0.8 + clamp((25 - nearestDteValue) / 4) * 0.2
            : clamp((45 - nearestDteValue) / 40, 0, 0.79);

    const thetaStatus = theta > 100 ? "fail" : theta < 25 || theta > 75 ? "watch" : "pass";
    const thetaMeter = theta < 25 ? clamp((25 - theta) / 25) : clamp(theta / 100);

    return [
      {
        id: "delta",
        label: "Portfolio Delta",
        tooltip: "Beta-weighted portfolio delta. Keep absolute value below 20.",
        status: deltaStatus,
        currentLabel: `${delta >= 0 ? "+" : ""}${delta.toFixed(1)}`,
        thresholdLabel: "Limit ±20",
        meter: deltaMeter,
        meterLabel: `${Math.round(deltaMeter * 100)}% of limit`,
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
        tooltip: "Buying power used relative to net liquidity. Keep below 60% to avoid margin stress.",
        status: bprStatus,
        currentLabel: fmtPct(bprPct),
        thresholdLabel: "Limit 60%",
        meter: bprMeter,
        meterLabel: `${Math.round(bprMeter * 100)}% of limit`,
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
        thresholdLabel: "Limit 0.35",
        meter: shortDeltaMeter,
        meterLabel: `${Math.round(shortDeltaMeter * 100)}% of limit`,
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
        tooltip: "Closest expiration across positions. Gamma risk accelerates below 21 DTE.",
        status: dteStatus,
        currentLabel: nearestDteValue === null ? "N/A" : String(nearestDteValue),
        thresholdLabel: "Min 21 DTE",
        meter: dteMeter,
        meterLabel: nearestDteValue === null ? "No expirations" : `${Math.round(dteMeter * 100)}% to limit`,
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
        label: "Net Theta / Day",
        tooltip: "Estimated daily time decay. Optimal in your plan is $25-$75/day.",
        status: thetaStatus,
        currentLabel: fmtUsd(theta),
        thresholdLabel: "Target $25-$75, Hard $100",
        meter: thetaMeter,
        meterLabel:
          thetaStatus === "pass"
            ? "Inside target range"
            : theta < 25
              ? `${Math.round(clamp((25 - theta) / 25) * 100)}% below target`
              : theta > 100
                ? `${Math.round(clamp((theta - 100) / 100) * 100)}% over hard limit`
                : `${Math.round(clamp((theta - 75) / 25) * 100)}% above target`,
        contributors: topTickerBpr.length ? topTickerBpr : ["No major theta contributors detected."],
        recommendation:
          thetaStatus === "fail"
            ? "Reduce high-theta exposure."
            : thetaStatus === "watch"
              ? "Theta is near edge of target. Monitor before adding size."
              : "No action required.",
      },
    ];
  }, [tickers, positions, delta, bprPct, maxShortDelta, nearestDteValue, theta]);

  const passCount = guardrails.filter((g) => g.status === "pass").length;
  const watchCount = guardrails.filter((g) => g.status === "watch").length;
  const failCount = guardrails.filter((g) => g.status === "fail").length;
  const closestGuardrail = [...guardrails].sort((a, b) => b.meter - a.meter)[0];
  const priorityQueue = portfolio.priority_queue || { act_now: [], prepare: [], maintain: [] };

  if (loading && !data) {
    return <main className="app loading">Loading portfolio view...</main>;
  }

  return (
    <main className="app">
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
          <div className="subtle">
            <p>Since Yesterday</p>
            <p>{Math.abs(deltaChange) < 2 ? "No material changes." : "Changes detected."}</p>
            <p>Delta: {delta >= 0 ? "+" : ""}{delta.toFixed(1)} ({trendArrow(-deltaChange)} {Math.abs(deltaChange).toFixed(1)})</p>
            <p>Theta: {fmtUsd(theta)} ({Math.abs(theta - Number(portfolio.metrics?.net_theta || theta)) < 3 ? "Stable" : "Changed"})</p>
            <p>Risk Level: {alerts.length ? "Changed" : "Unchanged"}</p>
          </div>
        </div>
      </section>

      {error ? <div className="banner">{error}</div> : null}

      <section className="metrics-strip">
        <article className="metric-card metric-secondary">
          <p className="metric-label">Net Liquidity</p>
          <p className="metric-value">{fmtUsd(account.net_liq_usd)}</p>
          <p className="metric-helper">Portfolio base capital</p>
        </article>
        <article className="metric-card">
          <p className="metric-label">Capital</p>
          <p className="metric-value">{fmtUsd(account.bpr_used_usd)}</p>
          <p className="metric-helper">{fmtPct(bprPct)} of 60% cap</p>
          <div className="bar"><span style={{ width: `${barPct(bprPct, BPR_CAP_PCT)}%` }} /></div>
        </article>
        <article className="metric-card">
          <p className="metric-label">Direction</p>
          <p className="metric-value">{delta >= 0 ? "+" : ""}{delta.toFixed(1)}</p>
          <p className="metric-helper">Target ±20</p>
          <div className="bar"><span style={{ width: `${barPct(Math.abs(delta), 20)}%` }} /></div>
        </article>
        <article className="metric-card">
          <p className="metric-label">Theta Engine</p>
          <p className="metric-value">{fmtUsd(theta)}</p>
          <p className="metric-helper">Optimal $25-$75</p>
          <div className="bar"><span style={{ width: `${barPct(theta, 75)}%` }} /></div>
        </article>
      </section>

      <section className="panel focus-panel priority-panel">
        <h2>Priority Queue</h2>
        <div className="priority-lanes">
          <article className="priority-lane">
            <h3>Act Now</h3>
            {priorityQueue.act_now?.length ? (
              <ul className="priority-items">
                {priorityQueue.act_now.slice(0, 4).map((item) => (
                  <li key={`${item.rule_id}-${item.symbol || ""}-${item.position_id || ""}`}>
                    <span className={`severity-badge ${severityClass(item.severity_tier)}`}>{item.severity_tier}</span>
                    <span>{item.rule_trigger}</span>
                    <span className="metric-helper">Next: {item.recommended_next_step}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">None</p>
            )}
          </article>
          <article className="priority-lane">
            <h3>Prepare</h3>
            {priorityQueue.prepare?.length ? (
              <ul className="priority-items">
                {priorityQueue.prepare.slice(0, 4).map((item) => (
                  <li key={`${item.rule_id}-${item.symbol || ""}-${item.position_id || ""}`}>
                    <span className={`severity-badge ${severityClass(item.severity_tier)}`}>{item.severity_tier}</span>
                    <span>{item.rule_trigger}</span>
                    <span className="metric-helper">Next: {item.recommended_next_step}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">None</p>
            )}
          </article>
          <article className="priority-lane">
            <h3>Maintain</h3>
            {priorityQueue.maintain?.length ? (
              <ul className="priority-items">
                {priorityQueue.maintain.slice(0, 4).map((item) => (
                  <li key={`${item.rule_id}-${item.symbol || ""}-${item.position_id || ""}`}>
                    <span className={`severity-badge ${severityClass(item.severity_tier)}`}>{item.severity_tier}</span>
                    <span>{item.rule_trigger}</span>
                    <span className="metric-helper">Next: {item.recommended_next_step}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">None</p>
            )}
          </article>
        </div>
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
        {tickers.map((ticker) => {
          const p = ticker.positions?.[0];
          if (!p) return null;
          const badge = tierLabel(ticker, p);
          const profitPct = clamp(Number(p.profit_pct_of_max_profit || 0));
          const isProfitLockCandidate = profitPct >= 0.5;
          const profitFillTone =
            profitPct >= 0.8 ? "teal" : profitPct > 0.6 ? "blue" : profitPct >= 0.4 ? "yellow" : "green";
          const timeRiskMsg = Number(p.dte || 99) < 30 && profitPct >= 0.25 && profitPct < 0.5 && Number(p.short_strike_abs_delta_max || 0) > 0.25;
          const recommendation =
            isProfitLockCandidate
              ? "Close position"
              : topSymbolAction(actionQueue, ticker.symbol);
          return (
            <article key={ticker.symbol} className={`panel snapshot-card snapshot-${badge.tone}`}>
              <div className="snapshot-head">
                <h3>{ticker.symbol}</h3>
                <span className={`ticker-tier tier-${badge.tone}`}>{badge.label}</span>
              </div>
              <p className="subtle">{String(p.structure || "").replaceAll("_", " ")} | {p.dte ?? "N/A"} DTE</p>
              <div className="profit-track">
                <p className="metric-helper">Profit Meter</p>
                <div className="profit-meter-scale">
                  <span>0%</span>
                  <span>25%</span>
                  <span>50%</span>
                  <span>75%</span>
                  <span>100%</span>
                </div>
                <div className="profit-meter">
                  <span className={`profit-meter-fill profit-meter-fill-${profitFillTone}`} style={{ width: `${Math.round(profitPct * 100)}%` }} />
                  <span className="profit-meter-target" />
                </div>
                <p className="metric-helper">
                  {isProfitLockCandidate
                    ? `Reached ${fmtPct(profitPct)} of target (50%)`
                    : `Current ${fmtPct(profitPct)} of max profit`}
                </p>
              </div>
              <div className="snapshot-metrics">
                <span>Short Delta: {Number(p.short_strike_abs_delta_max || 0).toFixed(2)} ({Number(p.short_strike_abs_delta_max || 0) <= 0.2 ? "Safe" : "Watch"})</span>
                <span>Touch: {fmtPct(p.touch_probability)} ({Number(p.touch_probability || 0) < 0.55 ? "Acceptable" : "Watch"})</span>
                <span>Gamma Risk: {gammaLevel(p)}</span>
                <span>DTE Status: {isSafeDte(p) ? "Safe (>21)" : "At Risk"}</span>
              </div>
              {timeRiskMsg ? <p className="overlay-warn">⚠ Profit at Risk Due to Time Compression</p> : null}
              {isProfitLockCandidate ? (
                <div className="lock-profit">
                  <span className="lock-profit-badge">LOCK PROFIT CANDIDATE</span>
                  <p>Reached {fmtPct(profitPct)} of target (50%).</p>
                  <p><strong>Action:</strong> Close position</p>
                </div>
              ) : (
                <div className="ai-reco">
                  <strong>Decision</strong>
                  <p>{recommendation}</p>
                </div>
              )}
            </article>
          );
        })}
      </section>

      <section className="panel guardrails-panel">
        <div className="guardrails-head">
          <div>
            <h2>Daily Rules Check</h2>
            <p className="metric-helper">
              Your portfolio vs your rules. If anything fails, your dashboard cannot be fully Green.
            </p>
          </div>
          <span className="metric-helper">Adjust thresholds in `server/src/config/ruleset.json`</span>
        </div>

        <div className="guardrails-summary">
          <span><strong>Rules Passing:</strong> {passCount}/{guardrails.length}</span>
          <span><strong>Risk Mode:</strong> {mode}</span>
          <span>
            <strong>Closest to breach:</strong>{" "}
            {closestGuardrail ? `${closestGuardrail.label} (${closestGuardrail.currentLabel} of ${closestGuardrail.thresholdLabel.replace("Limit ", "")})` : "N/A"}
          </span>
          <span><strong>Since yesterday:</strong> Delta {trendArrow(-deltaChange)} {Math.abs(deltaChange).toFixed(1)}</span>
        </div>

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

        <p className="guardrail-calm">
          {failCount === 0 && watchCount === 0
            ? "All guardrails are within limits. No action required today."
            : failCount === 0
              ? `${watchCount} guardrail(s) are approaching limits. No immediate action required, review in weekly rebalance.`
              : `${failCount} guardrail(s) are over limits. Action is required today.`}
        </p>
      </section>
    </main>
  );
}
