# SPX Morning Trade

This branch adds an isolated, deterministic, recommendation-only 0DTE desk between Capital Efficiency and Stock Holdings. It does not place live orders. Research defaults are not validated predictors of profitability; daily profits and daily qualified trades are not guaranteed.

## Configuration

Existing Tastytrade OAuth credentials and selected account are reused on the server. No new broker credentials go to the browser.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SPX_0DTE_ENABLED` | `true` | Set `false` to disable the independent worker and read-only scanner connection. |
| `SPX_0DTE_PROFIT_TARGET` | `0.25` | Exactly `0.20` or `0.25`; frozen at entry. |
| `SPX_0DTE_CALENDAR_FILE` | `server/data/options-position-management/spx_events.json` | Explicitly reviewed economic calendar, not a broker-provided economic calendar. |

`server/config/spx-events.example.json` documents the economic-calendar format. The real file is runtime state ignored by Git. Each session needs `verified: true`, a `verifiedAt` less than 24 hours old, and an explicit `blackouts` array with ISO timestamps. Missing, outdated, or malformed entries block new ideas. The example is deliberately unverified. There is no invented economic calendar or external news integration.

## Daily schedule and strategy

All session rules use America/New_York, including daylight-saving time. The worker runs every ten seconds without an open browser; full account refreshes are limited to every thirty seconds. It connects at 9:25 ET, verifies broker session boundaries, and scans from 9:35 through 10:00 ET. Recommendations cannot precede the first fully observed five-minute bar. Expiring PM-settled SPXW contracts with explicit multiplier 100 and broker metadata are the only eligible instruments. Unknown metadata fails closed.

A dedicated instance of the existing LiveQuoteStream owns scanner subscriptions, so portfolio subscription replacement cannot remove them. It shares the existing authenticated client implementation and reconnect machinery, not the portfolio instance's subscription set. The initial bounded contract universe is 150 SPX points either side of observed spot, capped at 240 instruments. REST chain discovery is not a quote-polling loop.

SPX bars are aggregated from timestamped live Trade observations. SPY VWAP is a volume-weighted **live-observed proxy**, not SPX VWAP or consolidated historical VWAP. Opening coverage is required; late startup or missing opening bars prevents an entry. SPY trade sizes and timestamps must exist. SPX or VIX Trade events, quote sizes, broker quote times, and Greek times must be provided by the entitled feed. A connected socket alone does not verify these capabilities. There is no historical candle backfill in this version.

Bullish conditions require a break above the initial bar high, positive latest-bar direction, at least 0.05% net momentum, and SPY above observed VWAP. Bearish conditions mirror these rules. A condor needs at least three contiguous completed bars, a range at most 0.3% of spot, net momentum below 0.05%, and SPY within 0.05% of VWAP. The deterministic explanation quotes the triggering structure. No LLM or probability/confidence percentage is used.

Short legs target absolute 0.16 delta within 0.10–0.20 and must sit beyond the observed support/resistance. Protective wings are fixed at five points. Limit credit uses short bids minus long asks, not assumed midpoint fills. Both sides require displayed size at least one, positive uncrossed bid/ask spreads no wider than 0.40 points, bid/ask ages at most ten seconds, and Greek ages at most sixty seconds. These are explicit research settings in `DEFAULTS`, not market facts.

## Risk and broker validation

A candidate must fit 0.5% of **broker net-liquidating-value**, excluding pending deposits, and available derivative buying power. Existing normalized options BPR plus proposed risk must remain within the app's shared portfolio cap. Standalone stock is excluded from the options exposure sum; broker available buying power still constrains feasibility. The existing ledger must be reconciled and current. Every candidate runs both the order and margin dry-run, which never submit an order.

Opening dry-run fees are doubled as an explicit **estimated** round-trip allowance; closing fees are not broker-confirmed. A $10 slippage allowance reduces displayed expected target profit. The structural cap includes estimated round-trip fees; slippage at an early exit cannot increase the expiry-defined spread payoff loss, although execution costs are uncertain. Reject a package if target profit does not exceed estimated fees plus slippage. Broker previews do not prove an executable fill. Ticket lifetime is thirty seconds; expired/unfilled tickets are withdrawn, not counted as positions.

## Tracker and execution separation

The compact card reads: action headline, semicircular plan gauge and current reason, three metrics, one primary action, then collapsed details. The server gauge measures the largest of adverse movement from entry toward a stored invalidation boundary and premium expansion toward the loss trigger. Amber starts at 70% of an allowance; red starts at its limit. Arc bands and needle use those same thresholds. The numeric utilization is not a win probability. A profit-target trigger has a separate green action headline, not a red danger score. Missing or stale pricing removes the needle and shows neutral status; reduced-motion preferences disable needle animation. Suggested-trade tracking does not claim position P/L. Demo fills are explicitly labeled simulated. Original entry reasoning, broker verification, and demo playback controls are collapsed by default.

`Track paper trade` uses a newly validated conservative entry quote and explicitly labels the fill simulated. A subsequent profit/loss/invalidation/time trigger simulates a package close using short asks minus long bids and subtracts estimated fees/slippage. This is not a queue, partial-fill, or latency simulator and is not sufficient evidence of a trading edge.

To track a real order entered outside this app, supply its broker opening order ID. The server verifies exact contracts, one-unit opening fills, same session, gross credit and fee-inclusive cash. An arbitrary user P/L or a button press cannot confirm closure. Complete matching closing transactions plus confirmed flat holdings are necessary. Partial fills, ambiguous multiple packages, missing fees, and unsupported inventory events remain unconfirmed rather than fabricated. Do not reuse the same contracts in multiple packages while using this exact-package tracker.

Profit capture uses the actual filled credit at the selected 20%/25% target. Loss review triggers at twice actual opening credit as closing debit; thesis invalidation uses the stored opening boundaries. The time exit is thirty minutes before broker regular-session close, including shortened sessions. Stops are review triggers, not guaranteed execution or maximum-loss ceilings. No exit order is placed automatically.

Closed states and realized broker net P/L are retained through refresh/restart and non-trading days, until the next verified exchange session. SQLite keeps previous sessions permanently. Missing positions alone never close a trade; expiration without matching closing fills stays unconfirmed for manual broker verification.

## VIX reassessment

After a confirmed profitable target exit, a rise of both 10% and two VIX points within five minutes starts reassessment during the first two regular-session hours. Two fully observed five-minute intervals must pass without the second making a higher high. Then all entry filters and the daily worst-case loss budget run again. At most two filled entries and one active package are allowed. No reentry after loss; no increased size or loss-recovery sizing.

**Live second entries are disabled.** The same gate can produce a second paper-only idea after a first paper winner. Repeated updates cannot produce a third filled entry. Restart clears observed intraday market evidence, intentionally requiring fresh confirmation rather than claiming continuous coverage.

## Demos

Enable the existing Demo Data toggle. The desk offers three isolated fictional scenarios with Play/Pause, Next event, and Reset:

1. Range morning: condor idea → filled → profit target review → confirmed close.
2. Bullish morning: put spread → approaching support → invalidation → outage → confirmed losing close.
3. First winner: VIX shock → confirmation wait → qualifying second call-spread idea.

Fixtures inject time and broker evidence into the same scanner, tracker, closure reconciliation, and VIX gate. No random data, broker orders, account-state mutations, or emails occur in demo mode. Demo broker validation is explicitly simulated, not represented as a live dry-run.

## Persistence and alerts

`server/data/options-position-management/spx_zero_dte.sqlite` is ignored runtime state. WAL-backed session records are keyed by account and New York session date. They store tickets, fills, outcomes, and alert attempts. Live recommendations/exit reviews and active-position data failures reuse the SMTP sender. Successful alert keys persist across restarts; failed sends retry after one minute. SMTP is at-least-once: a crash after delivery but before recording success can duplicate a message. Never rely on email as an execution guarantee.

## API and tests

- `GET /api/zero-dte`: read-only latest desk state.
- `GET /api/zero-dte?mode=demo&scenario=range|tested|vix&step=0..7`: stateless deterministic demo.
- `POST /api/zero-dte/verify`: single-flight verification/scan, not an order submission.
- `POST /api/zero-dte/paper`: start explicitly simulated tracking of a current validated ticket.
- `POST /api/zero-dte/attach` with `{ "orderId": "123" }`: verify actual broker fills.

Run `npm test --prefix server` and `npm run build --prefix client`. The scanner suite covers strategy selection, stale/missing data, sizing, time exits, closure evidence, restart persistence, calendar verification, demo repeatability, VIX gates, and preview rejection. Live entitlement, exact SPXW metadata, account dry-runs, and provider field availability require a funded broker session and are **not asserted as verified by tests**.

## Official references

- [Tastytrade market streaming](https://developer.tastytrade.com/docs/guides/stream-market-data/)
- [Streaming and account updates](https://developer.tastytrade.com/docs/concepts/streaming/)
- [Multi-leg orders and dry-runs](https://developer.tastytrade.com/docs/guides/multi-leg-spreads/)
- [Cboe SPX contract specifications](https://www.cboe.com/tradable-products/sp-500/spx-options/spx-specifications/)

## Read-only verification on November 18, 2026

Production OAuth and DXLink authentication succeeded with quote-token level `api`. Chain discovery returned 566 same-day SPXW PM contracts after mapping the actual `shares-per-contract: 100` field, checking `active`, European exercise, and `is-closing-only: false`. SPX, SPY, and VIX observations were received. The sampled option feed did **not** establish usable bid/ask source timestamps and displayed sizes during this check; the scanner correctly requires them rather than treating connection success as readiness. No orders, order previews, or test emails were submitted during this verification. Repeat option-book, timestamp freshness, broker preview, and full opening-session coverage checks during a tradable session before relying on live recommendations.

## Monitoring and forward validation (rules V2)

Open-position monitoring is independent of the ten-second scan/REST worker: market observations schedule a coalesced 250 ms evaluation, and a one-second watchdog checks freshness and time exits even when the feed is quiet. This path never waits for a broker refresh. Entry spread-width and Greek requirements are not reused as exit filters. A fresh, uncrossed closing book with size on the executable side can still produce an exit review when the spread has widened. A verified SPX boundary breach or known time deadline remains visible as **informational context** if executable option pricing is missing. No trading instruction, simulated close, or broker closure is fabricated from missing quotes.

Directional/range selection must remain aligned for 15 seconds (`confirmationMs`). Confirmation is updated from SPX/SPY/VIX observations, resets on direction/boundary changes, stale inputs, disconnects, or observation gaps, and is checked again after preview. This is a fixed research setting, not a proven predictor. After order and margin dry-runs finish, the engine rereads holdings, working orders, balances, current stream prices, and signal state. It rejects changed contracts, worse conservative credit, expired tickets, changed inventory, or risk-limit violations. A helper preview without this final check is labeled `PREFLIGHT_ONLY`, not `VALIDATED`. Accepted tickets retain revalidation evidence and a hash of the rules/settings; open plans retain their stored settings through restart.

SQLite now contains `spx_opportunities` and `spx_outcomes`. Observing, no-trade, and rejection states are sampled once per five-minute/status/signal/settings bucket; validated tickets additionally retain their creation identity. Stored inputs include market structure, confirmation, risk inputs, settings, and accepted-ticket quote evidence. Outcomes are idempotent by account and trade identity. Actual closing cash determines net broker P/L and fees. Paper execution costs are explicitly estimates; missing legacy costs stay unavailable.

Expand **Forward results / settings validation** to see observed net expectancy per trade, average win/loss, closed-trade maximum drawdown, and execution costs. Broker and paper summaries never mix. Cohorts separate strategy, 20%/25% target, and settings version. An unobserved target is not assigned a hypothetical return; new trades are observed forward under the settings recorded before entry. Thirty observations only changes the evidence wording, not a profitability approval. There is no automatic parameter optimization, historical backtest, or claim that any configuration has a proven edge. Live second entries remain disabled.
