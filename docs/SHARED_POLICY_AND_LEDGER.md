# Shared policy and broker ledger

## Runtime

Node.js 22.13 or later is required for built-in SQLite. Restart the backend after updating. The ledger is initialized locally at `server/data/options-position-management/trade_ledger.sqlite`; the database and WAL files are excluded from Git. No broker orders are submitted by this feature.

## Policy

`server/src/lib/riskPolicy.js` owns the mechanical verdict precedence and shared BPR thresholds. Strategy grouping, Greek calculations, and source management signals remain in the rule engine. The position-management adapter normalizes those rows and provides data-quality validation and presentation helpers to the policy. It no longer contains a separate checklist evaluator.

The report exposes `riskPolicy`, and each matched position row receives `policy_decision`, its final management state, reason, and recommended action. `source_management_state` retains the original strategy signal to prevent a previous checklist override becoming its own input on the next refresh. Suggestions to close do not assert that the profit target has already been reached.

Threshold environment variables (set in the process environment before startup):

| Variable | Default | Meaning |
|---|---:|---|
| PORTFOLIO_BPR_CAP | 0.80 | Fixed options BPR/net-liquidity limit |
| PORTFOLIO_BPR_WATCH | 0.70 | Near-limit warning |
| POSITION_DEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ | 0.10 | Defined-risk position limit |
| POSITION_UNDEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ | 0.05 | Undefined-risk position limit |

Capital efficiency, recommendations, pending-order BPR checks, and the frontend concentration display consume the shared thresholds. The existing 80% cap is preserved explicitly as FIXED; this release does not silently change allocation targets. Policy configuration is included in the ruleset hash.

## Ledger and accounting

Live refresh fetches all transaction pages at most once per minute per account. A malformed or nonadvancing page fails the history import; partial histories are not committed. Transactions are persisted under the composite `(account, transaction ID)` identity in SQLite. Imports and reconciliation snapshots are committed together, using WAL and a transaction.

The ledger replays Buy/Sell to Open/Close events into FIFO lots. Partial closes match only the opposite side of an existing lot. P/L uses signed net cash amounts (or gross value minus explicit fees when net value is absent). Cash movements are stored but excluded from trading P/L. Monthly totals are provisional whenever reconciliation is incomplete; dates use the broker event's date representation.

Every complete positions refresh compares signed quantities with replayed open lots. Missing opening history, unsupported inventory events, and quantity differences produce UNRECONCILED status. An unavailable history fetch suppresses fresh ledger entry enrichment. Current account ledger details are exposed by `GET /api/position-management/ledger` and reconciliation status appears in Daily Action Items.

Confirmed entry dates and remaining opening credit are attached only when every leg matches reconciled lots, symbols are not shared across multiple packages, and all matched lots were opened on the same date. Otherwise the existing inferred entry remains explicitly inferred. Broker evidence supersedes lifecycle estimates. Lifecycle files are isolated under `accounts/<account hash>/`; existing unscoped legacy files are preserved and are not automatically attributed to an account.

For tracked packages with broker opening transaction IDs, closing fills plus reconciled zero remaining lots can confirm closure and populate realized P/L. Original transaction IDs provide the audit trail. Existing successful-missing-cycle and manual confirmation behavior remains available.

## Boundaries

This implementation deliberately flags assignments, exercises, expirations, transfers, and ambiguous multi-entry packages for reconciliation rather than inventing a cost basis. It does not yet attribute a roll's successor package to the original trade thesis. FIFO accounting is an application analysis method, not a replacement for broker tax-lot accounting. Broker historical coverage can be limited; unmatched closes remain unresolved instead of being treated as zero-cost gains.

Existing lifecycle history and actions retain their JSON persistence; the broker transaction ledger uses SQLite. Back up both together while the backend is stopped, or use SQLite's backup tooling for the database. Account-scoped lifecycle records start from current reports unless explicitly migrated from a verified legacy account.

## Verification

`npm test` in `server` runs the existing engine, stability, and management suites plus `ledgerPolicy.test.mjs`. New checks cover pagination, duplicate imports, unmatched closes, partial fills after fees, restart persistence, account isolation, cash-flow exclusion, and confirmed-entry enrichment. `npm run build` in `client` validates production compilation. Live broker reconciliation still needs to be checked on the first authenticated refresh.

## Demo decision scenarios

Enable Demo mode to view eight fictional strategy packages generated in `server/src/config/demoPositions.js`. Expirations and market timestamps are relative to the current refresh date. These rows use the normal daily policy and decision-summary builder, without broker calls or lifecycle writes.

| Ticker | Package | Scenario |
|---|---|---|
| AAPL | Put credit spread | Hold with fresh data |
| MSFT | Iron condor | Review profit-taking close at 60% capture |
| AMZN | Short strangle | Review close or roll at 21 DTE, entered at 45 DTE |
| NVDA | Short strangle | Tested call side; prepare adjustment |
| META | Covered call | Profit-taking on the option; stock remains open |
| GOOGL | Put credit spread | Stale market data suppresses a closing signal |
| TSLA | Short put | Undefined-risk position exceeds the net-liquidity sizing limit |
| TSLA | Call credit spread | Missing Greeks suppress trading recommendations |

Each row includes a demo-scenario caption, primary action, reason, urgency, market-data age, and expected impact. `demoDecisions.test.mjs` checks all eight verdicts, unique strategy identities, and date rollover.

## Simplified position review

The expanded strategy card contains four decision metrics (option profit before fees, credit captured, estimated close cost, and buying power used), a single impact explanation, and closing/action details. A profitable 21-DTE position with confirmed entry data uses “Review closing”; other 21-DTE cases use “Review management plan”. A roll is not presented as a validated candidate without an actual broker analysis.

Risk, individual legs, independent price/Greek freshness, and prior decision history sit in collapsed disclosures. The UI does not infer a “High” gamma classification from expiry alone. History controls are under More; “Record completed close” explicitly records a trade already executed at the broker. Reminders specify 24 hours and history controls are disabled in demo mode.

Urgency uses the broker session context when available. Closed or unknown sessions say “Next trading session” rather than imposing a calendar-day deadline. Market receipt times are not treated as Greek timestamps; missing Greek timestamps display “freshness unverified”.

## Quote validation and broker previews

Live cards require valid bid/ask prices for all option legs. Bid, ask, delta, gamma, theta, and vega retain independent receipt timestamps; a Greek update cannot refresh an old quote. Prices older than 30 seconds or Greeks older than five minutes suppress trading guidance. Unknown times are treated as unavailable. These are receipt times, not exchange timestamps.

`POST /api/position-management/preview` accepts a current positionKey and rebuilds the closing package server-side. It checks broker account selection, current quantities, fresh REST bid/ask prices, and order plus margin dry-runs. The response exposes estimated midpoint/conservative close cost, available fee estimates, broker BP change, and a 30-second expiry. No order is submitted. P/L after all fees remains unavailable until both opening fees and closing fees can be attributed reliably. Preview failures are shown inline; demo mode disables live preview calls.

Daily review filters replace the discipline score. Reviewed/snoozed actions persist using the lifecycle store. Recording a completed close from the card now uses CLOSE_REPORTED, which leaves the trade pending broker confirmation rather than removing it immediately. Broker reconciliation and the existing missing-position confirmation process resolve closure. Manual CLOSED remains a separate explicit API override for existing integrations.

### Simulated preview and pending-close states

Demo cards provide **Simulate closing preview** with fictional midpoint costs, conservative costs, closing fees, and BP changes. AMZN demonstrates a successful preview; MSFT includes a liquidity warning; GOOGL and the TSLA spread demonstrate unavailable-data failures. Results are explicitly marked simulated, expire after 30 seconds, and never invoke broker endpoints.

META starts in **Pending broker confirmation**. Under More, **Simulate completed close** can put another demo card into that display state for the current browser session. Live action/history APIs and persistence are bypassed. Live reports ignore all demo fixtures and controls.

## Compact capital efficiency

Capital Efficiency now shows capital tracked, estimated daily option decay, and the number of strategies needing an efficiency review. The compact list shows strategy, capital, daily decay, and the existing server rating. One review-only filter replaces the previous checkboxes, heatmap, sort controls, score buckets, and duplicated concentration summaries. Expand a row for its explanation and daily decay per $1,000.

Covered strategies use stock capitalAtWork; other option strategies use BPR. Totals include only rows with known theta and a positive capital denominator, with the coverage count shown explicitly. Missing values are not coerced to zero. Missing ratings remain Not rated. If all efficiency rows are unavailable, the module presents a single refresh state rather than six N/A metrics. Demo mode supplies fictional capital/theta values without fabricating risk-adjusted scores.

### Efficiency colors

Rows display ticker, strategy/strikes, and a labeled color badge. Existing server tiers map to green (Elite/Efficient), yellow (Neutral/Monitor), red (Review/Dead capital/High risk low reward), or grey (unrated or missing capital/theta). Efficiency colors remain separate from management urgency. Demo rows now run through the production capital-efficiency scorer using fictional inputs, replacing the previous unrated fixtures; tests cover every color.

## Account streaming and DXLink recovery

`accountStream.js` connects to Tastytrade's environment-specific account streamer using OAuth access tokens. It waits for a successful connect acknowledgement before heartbeating, refreshes authentication periodically, detects stalled connections, and reconnects with capped exponential backoff and jitter. Only notifications matching the selected account trigger reconciliation. Reconnecting always requests a fresh REST snapshot because messages may have been missed.

Account notifications invalidate cached reports and trigger debounced REST refreshes. Concurrent refresh callers share one in-flight fetch. Events received during a fetch cause a subsequent reconciliation. Notifications do not directly mutate positions, quantities, realized P/L, or closure state. Full successful positions/balances reads establish the displayed account-sync time. A failed refresh leaves the synchronization indicator pending verification.

DXLink reports LIVE only after authentication and feed configuration, with a handshake timeout, inbound-message watchdog, 23-hour quote-token rotation, backoff/jitter, retired-socket guards, and subscription replacement on portfolio refresh. Retired subscriptions and disconnected caches are removed so previously received prices are not treated as newly available. Idle mode closes both sockets; subsequent active live refreshes reconnect them.

A compact indicator beside the mode banner shows market feed state, account stream state, last account-sync time, and ledger reconciliation. Connected & reconciled additionally requires recent account synchronization, fresh position prices/Greeks, and no unavailable strategy decisions. This is a data-readiness indication, not an execution guarantee. Demo connection status is labeled explicitly. No live broker connection was used to verify this change; `streamRecovery.test.mjs` uses injected WebSocket clients to exercise acknowledgement order, account isolation, reconnection, subscription removal, and stale callback rejection.

Official protocol references: https://developer.tastytrade.com/docs/guides/stream-account-updates/ and https://developer.tastytrade.com/docs/concepts/streaming/.

## Dashboard toolbar

The toolbar contains Net Liquidity, Demo Data, and Debug mode. Debug mode defaults off; enabling it reveals Test SMTP Email and Debug Export in both development and production builds. Switching Debug mode on does not send an email or export a report: those actions require their own button clicks.

Priority Queue, Signal Modules (Volatility Breadth/Trade Ideas), and Daily Guardrails panels and toggles have been removed from the dashboard, including their UI state, saved visibility settings, and signal-module fetches. Daily Action Items and the core portfolio risk calculations continue to provide strategy guidance. Broker/risk service APIs remain available internally.

## Broker verification and integration hardening

Debug mode includes **Verify live broker**. `POST /api/debug/broker-verification` checks OAuth, account/position schemas, account-stream acknowledgement, DXLink readiness, option-symbol/Greek coverage, and an available normalized package's order/margin dry-runs. Concurrent verification requests share a run. Results contain stage outcomes only; credentials, account payloads, and raw broker error bodies are excluded. No orders are submitted. With the backend running, `npm run verify:broker --prefix server` invokes the same workflow.

A production read-only verification on 2026-11-15 passed OAuth, account/position retrieval, account subscription, and DXLink readiness. It exposed and fixed a missing Bearer prefix on account-stream auth-token messages. The selected account returned zero positions: option coverage and closing dry-runs were explicitly skipped, making the overall result PARTIAL rather than claiming a full pass. Sanitized acknowledgement shapes are retained as regression fixtures; session identifiers and account details are excluded.

REST GETs and dry-run POSTs have bounded exponential backoff/jitter for 429, server errors, and network failures. Other POSTs are not automatically retried by this wrapper. OAuth token refreshes are shared across concurrent clients with the same credential identity, cached for twelve minutes, and invalidated on a 401. Authentication uses OAuth; legacy session helpers are no longer selected by the authentication path. Order endpoints default to Accept-Version 20261012 unless explicitly overridden; unrelated services retain independent configuration. Live and complex-order lists validate and consume all pages, rejecting incomplete/nonadvancing pagination.

Market ticks are coalesced into 250ms frames, retaining the latest per-symbol update. A frame rebuilds a coherent report for affected portfolio symbols; updates wait during a full broker refresh. Stream lifecycle persistence happens on decision transitions or at a one-minute interval instead of every tick. This initial batching still rebuilds the portfolio report; incremental strategy-only evaluation remains future work.

Greek normalization selects timestamped DXLink per-contract fields, explicitly timestamped broker per-contract fields, or clearly identified estimates. Signed quantity times contract multiplier produces exposure once; stale prior exposure is not reused as if it were a fresh per-contract input. Each field carries value, source, and timestamp into strategy leg details. Ambiguous raw Greek values are not inferred from magnitude. Estimated values have no broker timestamp and cannot satisfy live freshness requirements.

### Portfolio risk radar: validated exposure snapshot

`server/src/lib/portfolioRiskRadar.js` consumes normalized strategy rows after daily
policy decisions and publishes `report.portfolioRiskRadar`. The client does not
recalculate exposures or strategy classification. Every axis includes coverage,
source timestamps, calculation text, and contributing strategies. Any missing
required input or incomplete/unreconciled position feed makes that axis neutral;
missing coverage is never a zero-risk observation. Bid/ask freshness is 30 seconds,
Greek freshness is five minutes. The client also ages out snapshots and sources
between fetches. Unknown axes have no plotted point or filled polygon.

- Delta: signed strategy delta times underlying price times a price shock, netted
  within each symbol; absolute symbol exposures are summed. This is not claimed
  to be beta-weighted delta, probability of loss, or VaR.
- Gamma: adverse signed `0.5 * gamma * priceMove^2`, netted within each symbol.
  These local estimates exclude volatility changes, jumps, fees and slippage.
  Position exposures already contain quantity and contract multipliers.
- Shock and budget default to 1% price move and 1% of account net liquidity.
  Configure `RADAR_PRICE_SHOCK_PCT` and `RADAR_SHOCK_BUDGET_PCT_NET_LIQ` as fractions.
  These are configurable monitoring budgets, not empirically calibrated loss limits.
- Options BPR: normalized strategy BPR divided by net liquidity and the policy cap;
  standalone stock inventory is excluded. BPR is not maximum possible loss.
- Concentration: aggregate all strategies per symbol, summing each strategy's
  utilization of its defined/undefined position cap. For mixed strategies this is
  a conservative shared-budget measure, not a broker margin-netting calculation.
- Coverage and DTE: BPR-weighted exposure shares, not equal-weight position counts.
  DTE includes strategies at or inside 21 days; coverage uses the existing 1.3x
  expected-move field. Neither percentage independently generates a trade instruction.

Cards show uncapped utilization (e.g. 150%); only chart geometry is capped. Expand
“Calculation & positions” for attribution. The MAG7 demo includes fictional prices,
Greek timestamps and coverage, alongside deliberate stale and missing-data states.
`portfolioRiskRadar.test.mjs` covers missing inputs, independent freshness, incomplete
feeds, symbol hedges, mixed concentration caps and size-weighted DTE exposure.

### Final-decision email notifications

`decisionAlerts.js` is a presentation/delivery adapter over
`report.dailyActionItems.items`, not another trading rule engine. Automatic email
calls from REST reports, account-stream reconciliation and market frames use one
`DecisionEmailNotifier`. Previous ticker-RED, winner-score, raw premium and VIX
notification builders are no longer called by automatic delivery.

Eligible final verdicts: profit-taking, 21-DTE management, tested-side adjustment,
risk reduction, position risk-limit warnings and monitor/prepare. Email action,
reason and urgency copy comes from `decisionSummary`; rule ID, estimated P/L,
close cost, source timestamps and a position review link accompany it. No order is
submitted and no margin release is promised. Inferred entry warnings are preserved
from the policy instead of assuming a confirmed 45-DTE entry.

Only live, reconciled account reports with recent account sync, bid/ask quotes
(30 seconds) and Greeks (five minutes) can produce trading guidance. Unknown,
stale or partial data produces one informational data-health email per account,
without copying trading instructions from blocked decisions. Demo/idle reports,
hold/closed verdicts, acknowledged or snoozed actions, and closes pending broker
confirmation do not produce position-action emails. Connection health updates
also evaluate data warnings during the active window.

`ALERT_DASHBOARD_URL` must point to the user's accessible dashboard. The default is
local development only. `ALERT_EMAIL_DECISION_COOLDOWN_MS` defaults to one day;
`ALERT_EMAIL_DATA_HEALTH_COOLDOWN_MS` to one hour. Changed rule/verdict/urgency can
notify before the old cooldown expires. In-flight sends are deduplicated per
account/position; SMTP failures wait at least one minute before another attempt
and are exposed as failed SMTP health. All paths use the existing SMTP settings.

Delivery cooldowns are currently process-local: this milestone does not implement
a durable outbox, scheduled digest, or restart-safe delivery history. Those remain
separate reliability work. `decisionAlerts.test.mjs` uses mocked delivery only;
no real SMTP messages are sent by tests.

Portfolio-level warnings remain available through the same dispatcher: they consume
complete, fresh radar axes already marked `bad` for BPR, concentration, delta or
gamma, rather than re-evaluating raw market thresholds. These emails identify their
source axis and request portfolio review without inventing per-position instructions.
