import { spxTradeView } from "../lib/spxTradeView.js";

import { useCallback, useEffect, useState } from "react";
const money = (v) =>
  v == null
    ? "Unavailable"
    : Number(v).toLocaleString("en-US", { style: "currency", currency: "USD" });
const label = (v) =>
  String(v || "")
    .replaceAll("_", " ")
    .toLowerCase();
const titles = {
  range: "Range / target exit",
  tested: "Bullish / tested and outage",
  vix: "Winner / VIX second idea",
};
export default function SpxMorningTrade({ apiBase, demoMode }) {
  const [scenario, setScenario] = useState("range"),
    [step, setStep] = useState(0),
    [playing, setPlaying] = useState(false);
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [orderId, setOrderId] = useState("");
  const [now, setNow] = useState(Date.now());
  const url = `${apiBase}/api/zero-dte?mode=${demoMode ? "demo" : "live"}&scenario=${scenario}&step=${step}`;
  const load = useCallback(
    async (signal) => {
      const r = await fetch(url, { signal });
      if (!r.ok) throw new Error("SPX data unavailable");
      return r.json();
    },
    [url],
  );
  useEffect(() => {
    const controller = new AbortController();
    let live = true,
      flight = false;
    setData(null);
    setError("");
    const refresh = async () => {
      if (flight) return;
      flight = true;
      try {
        const d = await load(controller.signal);
        if (live) {
          setData(d);
          setError("");
        }
      } catch (e) {
        if (live && e.name !== "AbortError")
          setError(
            "Connection unavailable. Do not rely on the previous ticket.",
          );
      } finally {
        flight = false;
      }
    };
    void refresh();
    const timer = setInterval(() => {
      setNow(Date.now());
      void refresh();
    }, 5000);
    return () => {
      live = false;
      controller.abort();
      clearInterval(timer);
    };
  }, [load]);
  useEffect(() => {
    if (!demoMode || !playing) return;
    const t = setInterval(() => setStep((s) => Math.min(7, s + 1)), 2500);
    return () => clearInterval(t);
  }, [playing, demoMode]);
  useEffect(() => {
    if (step >= 7) setPlaying(false);
  }, [step]);
  const act = async (action) => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch(`${apiBase}/api/zero-dte/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setData(d);
    } catch (e) {
      setError(e.message || "Verification failed");
    } finally {
      setBusy(false);
    }
  };
  const stale =
    !demoMode &&
    (!Number.isFinite(Date.parse(data?.asOf)) ||
      now - Date.parse(data.asOf) > 20000);
  const trades = data?.trades || [];
  return (
    <section
      className="panel spx-desk"
      id="spx-morning-trade"
      aria-labelledby="spx-title"
    >
      <header className="spx-head">
        <h2 id="spx-title">SPX Morning Trade</h2>
        <span className="spx-freshness">
          {demoMode
            ? "Demo / simulated fills"
            : stale || error || data?.status === "DATA_UNAVAILABLE"
              ? "Data needs verification"
              : "Server connected"}
        </span>
      </header>
      {error && (
        <p role="alert" className="spx-error">
          {error}
        </p>
      )}
      {!trades.length && (
        <div className="spx-idle">
          <h3>
            {stale
              ? "Waiting for verified data."
              : label(data?.status || "Loading")}
          </h3>
          <p>
            {data?.reason || "Loading the session and verification status."}
          </p>
          {!demoMode && (
            <button
              className="mini-button"
              disabled={busy || !data?.enabled}
              onClick={() => void act("verify")}
            >
              Refresh verification
            </button>
          )}
        </div>
      )}
      {trades.map((ticket, i) => (
        <TradeCard
          key={`${scenario}-${ticket.id}`}
          ticket={ticket}
          second={i === 1}
          demoMode={demoMode}
          busy={busy}
          act={act}
          orderId={orderId}
          setOrderId={setOrderId}
          fresh={
            !stale &&
            !error &&
            data.status !== "DATA_UNAVAILABLE" &&
            ticket.tracking?.status !== "DATA_UNAVAILABLE"
          }
          expired={!demoMode && now > Date.parse(ticket.expiresAt)}
          verification={data.verification}
        />
      ))}
      {demoMode && (
        <details className="position-secondary-details spx-demo-controls">
          <summary>Demo controls / event {step + 1} of 8</summary>
          <div className="spx-demo">
            <label>
              Scenario{" "}
              <select
                aria-label="SPX demo scenario"
                value={scenario}
                onChange={(e) => {
                  setScenario(e.target.value);
                  setStep(0);
                  setPlaying(false);
                }}
              >
                {Object.entries(titles).map(([id, title]) => (
                  <option key={id} value={id}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="mini-button"
              onClick={() => setPlaying((p) => !p)}
            >
              {playing ? "Pause" : "Play"}
            </button>
            <button
              className="mini-button"
              disabled={step >= 7}
              onClick={() => setStep((s) => s + 1)}
            >
              Next event
            </button>
            <button
              className="mini-button"
              onClick={() => {
                setStep(0);
                setPlaying(false);
              }}
            >
              Reset
            </button>
          </div>
          <p className="metric-helper">
            Fictional fixed fixtures. No live orders, account changes, or
            emails.
          </p>
        </details>
      )}
      {!trades.length && data?.verification && (
        <details className="position-secondary-details">
          <summary>Verification details</summary>
          <Verification value={data.verification} />
        </details>
      )}
      {data?.performance && (
        <details className="position-secondary-details spx-research">
          <summary>Forward results / settings validation</summary>
          <p className="metric-helper">{data.performance.note}</p>
          {["broker", "paper"].map((mode) => (
            <div key={mode}>
              <h4>
                {mode === "broker" ? "Broker-confirmed" : "Paper simulation"} /{" "}
                {data.performance[mode].count} closed trades
              </h4>
              <div className="spx-research-metrics">
                <div>
                  <span>Net expectancy / trade</span>
                  <strong>{money(data.performance[mode].netExpectancy)}</strong>
                </div>
                <div>
                  <span>Average win / loss</span>
                  <strong>
                    {money(data.performance[mode].averageWin)} /{" "}
                    {money(data.performance[mode].averageLoss)}
                  </strong>
                </div>
                <div>
                  <span>Closed-trade drawdown</span>
                  <strong>{money(data.performance[mode].maxDrawdown)}</strong>
                </div>
                <div>
                  <span>
                    {mode === "broker"
                      ? "Actual fees"
                      : "Estimated fees & slippage"}
                  </span>
                  <strong>
                    {money(data.performance[mode].executionCosts)}
                  </strong>
                </div>
              </div>
              <p className="metric-helper">{data.performance[mode].evidence}</p>
            </div>
          ))}
          <details>
            <summary>Strategy / target / fixed-settings cohorts</summary>
            {data.performance.cohorts?.length ? (
              data.performance.cohorts.map((c, i) => (
                <p key={i}>
                  {c.mode} / {label(c.strategy)} / {(c.target * 100).toFixed(0)}
                  % target / {c.version}: {c.count} trades,{" "}
                  {money(c.netExpectancy)} net expectancy. {c.evidence}
                </p>
              ))
            ) : (
              <p>
                No completed forward cohorts yet. A missing 20% or 25% cohort is
                not an estimated result.
              </p>
            )}
          </details>
        </details>
      )}
    </section>
  );
}
function Verification({ value }) {
  return (
    <p className="metric-helper">
      {["session", "account", "reconciled", "events", "feed"]
        .map((key) => `${key}: ${value?.[key] ? "verified" : "not verified"}`)
        .join(" / ")}
    </p>
  );
}
function PlanGauge({ gauge, fresh }) {
  const available = fresh && gauge && Number.isFinite(gauge.value);
  const angle =
    -180 +
    180 *
      (available
        ? Math.max(0, Math.min(1.2, gauge.utilization ?? gauge.value)) / 1.2
        : 0);
  return (
    <div
      className={`spx-plan-gauge ${available ? gauge.tone : "neutral"}`}
      role={available ? "meter" : "img"}
      aria-label="Trade plan limit utilization"
      {...(available
        ? {
            "aria-valuemin": 0,
            "aria-valuemax": 100,
            "aria-valuenow": Math.round(gauge.value * 100),
            "aria-valuetext": `${gauge.label}. ${gauge.reason}`,
          }
        : { "aria-label": "Trade plan gauge unavailable" })}
    >
      <svg viewBox="0 0 216 132" aria-hidden="true">
        <path
          className="spx-arc spx-arc-good"
          d="M30 104 A78 78 0 0 1 128.19 28.66"
        />
        <path
          className="spx-arc spx-arc-warn"
          d="M128.19 28.66 A78 78 0 0 1 175.55 65"
        />
        <path
          className="spx-arc spx-arc-bad"
          d="M175.55 65 A78 78 0 0 1 186 104"
        />
        {available && (
          <g
            className="spx-needle"
            style={{ transform: `rotate(${angle}deg)` }}
          >
            <line x1="108" y1="104" x2="170" y2="104" />
            <circle cx="108" cy="104" r="6" />
          </g>
        )}
        <text x="22" y="126">
          On plan
        </text>
        <text x="194" y="126" textAnchor="end">
          Breached
        </text>
      </svg>
      <strong>{available ? gauge.label : "Unavailable"}</strong>
      <span className="metric-helper">Plan limits, not win probability</span>
    </div>
  );
}
function TradeCard({
  ticket: t,
  second,
  demoMode,
  busy,
  act,
  orderId,
  setOrderId,
  fresh,
  expired,
  verification,
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const view = spxTradeView(t, { fresh, demoMode, expired });
  const entry = t.openingCredit ?? t.credit;
  const pnl = view.closed
    ? t.realizedPnl
    : fresh
      ? t.tracking?.estimatedPnl
      : null;
  const target = entry * 100 * t.target;
  const hasGauge = fresh && t.tracking?.planGauge;
  const primary = () => {
    if (view.action === "Track paper trade") void act("paper");
    else setDetailsOpen(true);
  };
  return (
    <article
      className={`spx-ticket spx-review-card ${view.closed ? "spx-closed" : ""}`}
    >
      <div className="spx-trade-identity">
        <span>
          {second ? "Second idea / " : ""}
          {label(t.strategy)} /{" "}
          {t.legs
            .map(
              (l) =>
                `${l.side === "SHORT" ? "Sell" : "Buy"} ${l.strike}${l.type === "PUT" ? "P" : "C"}`,
            )
            .join(" / ")}
        </span>
        <span>
          {view.closed ? "Closed / " : ""}
          {view.fillLabel}
        </span>
      </div>
      <h3 className={`spx-action-headline ${view.tone}`}>{view.headline}</h3>
      {!view.closed ? (
        <div className="spx-gauge-and-reason">
          <PlanGauge
            gauge={t.tracking?.planGauge}
            fresh={fresh && (Boolean(t.openedAt) || !expired)}
          />
          <div>
            <p className="spx-current-reason">{view.reason}</p>
            {hasGauge && t.tracking.planGauge.reason !== view.reason && (
              <p className="metric-helper">{t.tracking.planGauge.reason}</p>
            )}
            {fresh && t.openedAt && t.tracking?.captured != null && (
              <p className="metric-helper">
                Current capture: {(t.tracking.captured * 100).toFixed(1)}% /
                target {(t.target * 100).toFixed(0)}%
              </p>
            )}
          </div>
        </div>
      ) : (
        <p className="spx-current-reason">{view.reason}</p>
      )}
      <div className="spx-metrics">
        <div>
          <span>
            {view.closed
              ? "Net realized P/L"
              : t.openedAt
                ? "Estimated P/L before fees"
                : "Proposed opening credit"}
          </span>
          <strong>
            {money(view.closed || t.openedAt ? pnl : entry * 100)}
          </strong>
        </div>
        <div>
          <span>Profit target / {(t.target * 100).toFixed(0)}% capture</span>
          <strong>{money(target)}</strong>
          <small>Before fees</small>
        </div>
        <div>
          <span>Maximum structural loss</span>
          <strong>{money(t.maxLoss)}</strong>
          <small>Includes fee allowance</small>
        </div>
      </div>
      <div className="spx-primary-action">
        <button className="mini-button" disabled={busy} onClick={primary}>
          {busy ? "Checking..." : view.action}
        </button>
        <span className="metric-helper">
          {demoMode
            ? "Simulation only."
            : t.paper
              ? "Paper tracking only."
              : "No order submitted."}
        </span>
      </div>
      <details
        className="position-secondary-details spx-review-details"
        open={detailsOpen}
        onToggle={(e) => setDetailsOpen(e.currentTarget.open)}
      >
        <summary>{view.closed ? "Trade summary" : "Trade details"}</summary>
        <h4>
          {view.closed
            ? "Confirmed result"
            : t.openedAt
              ? "Exit plan"
              : "Entry plan"}
        </h4>
        <p>
          {t.legs[0]?.expiration} PM / 1 contract.{" "}
          {t.openedAt ? "Actual" : "Proposed"} opening credit:{" "}
          {money(entry * 100)}.
        </p>
        {!view.closed && (
          <>
            <p>
              Target closing debit: {money(entry * (1 - t.target) * 100)} total.
              Loss trigger: {money(entry * 200)} total closing debit. Time exit:
              30 minutes before verified session close.
            </p>
            <p>
              Estimated package closing debit:{" "}
              {fresh
                ? money(
                    t.tracking?.debit == null ? null : t.tracking.debit * 100,
                  )
                : "Unavailable"}
              . Review current quotes at the broker; this app does not submit a
              close.
            </p>
          </>
        )}
        {view.closed && (
          <p>
            Exit reason: {label(t.exitReason)}. Closed{" "}
            {new Date(t.closedAt).toLocaleTimeString("en-US", {
              timeZone: "America/New_York",
            })}{" "}
            ET. Result retained until the next trading session.
          </p>
        )}
        <h4>{t.openedAt ? "Why we entered" : "Why this idea"}</h4>
        <p>{t.reason}</p>
        <p>{t.strikeReason}</p>
        <h4>Validation & data</h4>
        <Verification value={verification} />
        <p>
          {demoMode
            ? "Simulated broker validation"
            : t.validation?.status || "Validation unavailable"}
          . Estimated round-trip fees: {money(t.fees)}. Stops are triggers, not
          guaranteed fills. Quote estimates do not confirm execution.
        </p>
        {t.tracking?.planGauge && (
          <p className="metric-helper">
            Gauge: most-used entry-boundary or loss-trigger allowance; amber
            begins at 70%, breach at 100%. Source: {t.tracking.planGauge.source}
            . Profit capture is separate.
          </p>
        )}
        {!demoMode && (
          <div className="spx-actions">
            <button
              className="mini-button"
              disabled={busy}
              onClick={() => void act("verify")}
            >
              Refresh verification
            </button>
            {!t.openedAt && !view.closed && (
              <>
                <label>
                  Broker opening order ID{" "}
                  <input
                    aria-label="Broker opening order ID"
                    value={orderId}
                    onChange={(e) => setOrderId(e.target.value)}
                    inputMode="numeric"
                    maxLength={30}
                  />
                </label>
                <button
                  className="mini-button"
                  disabled={busy || !orderId || !fresh}
                  onClick={() => void act("attach")}
                >
                  Verify actual fill
                </button>
              </>
            )}
          </div>
        )}
      </details>
    </article>
  );
}
