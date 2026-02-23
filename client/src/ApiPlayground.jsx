import { useCallback, useMemo, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:8787";

function asJson(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function badgeTone(row) {
  if (!row) return "na";
  if (row.ok) return "ok";
  if (Number(row.status) >= 500) return "bad";
  return "warn";
}

export default function ApiPlayground() {
  const [symbol, setSymbol] = useState("AAPL");
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeName, setActiveName] = useState("");
  const [showErrorsOnly, setShowErrorsOnly] = useState(false);

  const run = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${API_BASE}/api/playground/tastytrade`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: String(symbol || "").trim().toUpperCase() }),
      });
      const json = await res.json();
      setPayload(json);
      const first = (json?.results || [])[0];
      setActiveName(first?.name || "");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPayload(null);
      setActiveName("");
    } finally {
      setLoading(false);
    }
  }, [symbol]);

  const filteredResults = useMemo(() => {
    const rows = Array.isArray(payload?.results) ? payload.results : [];
    if (!showErrorsOnly) return rows;
    return rows.filter((row) => !row.ok);
  }, [payload, showErrorsOnly]);

  const activeResult =
    filteredResults.find((row) => row.name === activeName) ||
    filteredResults[0] ||
    null;

  const copyActiveJson = useCallback(async () => {
    if (!activeResult) return;
    try {
      await navigator.clipboard.writeText(asJson(activeResult.response ?? { error: activeResult.error }));
    } catch {
      // no-op
    }
  }, [activeResult]);

  return (
    <div className="api-playground-page">
      <div className="api-playground-head">
        <div>
          <p className="eyebrow">API Playground</p>
          <h1>Tastytrade Request Inspector</h1>
          <p className="muted">
            Postman-style view of key Tastytrade APIs used by the dashboard.
          </p>
        </div>
        <a className="api-back-link" href="/">
          Back to Dashboard
        </a>
      </div>

      <section className="panel api-request-panel">
        <div className="api-request-row">
          <label htmlFor="symbol-input">Symbol</label>
          <input
            id="symbol-input"
            className="api-symbol-input"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value.toUpperCase())}
            placeholder="AAPL"
          />
          <button className="refresh-button" onClick={run} disabled={loading}>
            {loading ? "Running..." : "Send"}
          </button>
          <label className="api-errors-only">
            <input
              type="checkbox"
              checked={showErrorsOnly}
              onChange={(e) => setShowErrorsOnly(e.target.checked)}
            />
            Show errors only
          </label>
        </div>
        <p className="muted api-request-note">
          Endpoint: <code>POST /api/playground/tastytrade</code>
        </p>
      </section>

      {error ? <div className="banner">{error}</div> : null}

      {payload ? (
        <section className="panel api-summary-panel">
          <div className="api-summary-grid">
            <div>
              <p className="metric-label">Symbol</p>
              <p className="metric-value">{payload.symbol || "N/A"}</p>
            </div>
            <div>
              <p className="metric-label">Selected Account</p>
              <p className="metric-value">{payload.selected_account_number || "N/A"}</p>
            </div>
            <div>
              <p className="metric-label">Request Health</p>
              <p className="metric-value">
                {payload.summary?.ok ?? 0}/{payload.summary?.total ?? 0}
              </p>
            </div>
            <div>
              <p className="metric-label">Generated</p>
              <p className="metric-value">{payload.generated_at ? new Date(payload.generated_at).toLocaleTimeString() : "N/A"}</p>
            </div>
          </div>
        </section>
      ) : null}

      <section className="panel api-results-panel">
        <div className="api-results-columns">
          <div className="api-endpoint-list">
            <h2>Requests</h2>
            {loading && !payload ? <p className="muted">Loading...</p> : null}
            {!loading && filteredResults.length === 0 ? (
              <p className="muted">Run a symbol query to load endpoints.</p>
            ) : null}
            {filteredResults.map((row) => (
              <button
                key={row.name}
                className={`api-endpoint-item ${activeResult?.name === row.name ? "active" : ""}`}
                onClick={() => setActiveName(row.name)}
              >
                <div className="api-endpoint-item-top">
                  <strong>{row.name}</strong>
                  <span className={`api-status-badge ${badgeTone(row)}`}>
                    {row.ok ? "OK" : row.status || "ERR"}
                  </span>
                </div>
                <p>
                  <code>{row.method}</code> {row.path}
                </p>
                <small>{Number.isFinite(row.duration_ms) ? `${row.duration_ms}ms` : "N/A"}</small>
              </button>
            ))}
          </div>

          <div className="api-response-viewer">
            <div className="api-response-head">
              <h2>Response</h2>
              <button className="idea-btn" onClick={copyActiveJson} disabled={!activeResult}>
                Copy JSON
              </button>
            </div>
            {activeResult ? (
              <>
                <p className="api-response-meta">
                  <code>{activeResult.method}</code> {activeResult.path}
                </p>
                {activeResult.error ? <div className="banner">{activeResult.error}</div> : null}
                <pre className="api-json-block">
                  {asJson(activeResult.response ?? { error: activeResult.error || "No response" })}
                </pre>
              </>
            ) : (
              <p className="muted">No endpoint selected.</p>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

