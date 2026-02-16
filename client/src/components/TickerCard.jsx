import StatusBadge from "./StatusBadge.jsx";

function fmtPct(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "N/A";
  return `${(Number(v) * 100).toFixed(1)}%`;
}

export default function TickerCard({ ticker }) {
  return (
    <section className="ticker-card">
      <header className="ticker-header">
        <h3>{ticker.symbol}</h3>
        <StatusBadge status={ticker.status} />
      </header>

      <p className="ticker-bpr">BPR: ${Number(ticker.ticker_bpr_usd || 0).toLocaleString()}</p>

      <div className="positions-grid">
        {ticker.positions.map((position) => {
          const riskItems = (position.items || []).filter((i) => i.group === "RISK" && ["ACT_NOW", "PREPARE"].includes(i.tier));
          return (
            <article key={position.position_id} className="position-card">
              <div className="position-top">
                <code>{position.position_id}</code>
                <span className="structure">{position.structure}</span>
              </div>
              <div className="position-metrics">
                <span>DTE: {position.dte ?? "N/A"}</span>
                <span>Short Delta: {position.short_strike_abs_delta_max ?? "N/A"}</span>
                <span>Touch: {fmtPct(position.touch_probability)}</span>
                <span>P/L vs Max: {fmtPct(position.profit_pct_of_max_profit)}</span>
              </div>

              {riskItems.length ? (
                <ul className="alerts-list">
                  {riskItems.map((item, idx) => (
                    <li key={`${item.rule_id}-${idx}`} className={`alert alert-${String(item.tier).toLowerCase()}`}>
                      <strong>{item.tier}</strong>
                      <span>{item.message}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">No immediate risk alerts.</p>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
