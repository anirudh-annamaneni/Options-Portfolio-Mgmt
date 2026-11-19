# Options Portfolio Management

A local React and Node.js application for monitoring and mechanically managing a Tastytrade options portfolio. It groups broker legs into strategies, evaluates risk and profit-taking signals, tracks trade history, and presents one daily action per position.

The workflow emphasizes short-premium management around 45-DTE entries, 50% profit capture, and 21-DTE review. These are configurable decision-support mechanics, not a guarantee of returns. The current dashboard does not display a monthly return-target widget or automatically submit trades.

## Contents

- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Dashboard](#dashboard)
- [Strategy Grouping and Risk Policy](#strategy-grouping-and-risk-policy)
- [Live Data and Connection Health](#live-data-and-connection-health)
- [Closing Previews and Review Actions](#closing-previews-and-review-actions)
- [Ledger and Persistence](#ledger-and-persistence)
- [Demo Mode](#demo-mode)
- [SPX Morning Trade](#spx-morning-trade)
- [Architecture](#architecture)
- [API Routes](#api-routes)
- [Testing](#testing)
- [Troubleshooting and Limitations](#troubleshooting-and-limitations)
- [Further Documentation](#further-documentation)

## Quick Start

Requires **Node.js 22.13 or later** and npm. The server uses built-in SQLite and WebSocket support. SQLite may emit an experimental-feature warning on some supported Node versions.

```bash
git clone https://github.com/anirudh-annamaneni/Options-Portfolio-Mgmt.git
cd Options-Portfolio-Mgmt
npm ci --prefix server
npm ci --prefix client
```

Start the backend in one terminal:

```bash
cd server
npm run dev
```

Start the frontend in another terminal:

```bash
cd client
npm run dev
```

Open **http://localhost:5173**. The backend defaults to **http://127.0.0.1:8787**. Demo Data defaults on when no previous browser preference exists.

For live mode, configure OAuth credentials first, restart the backend, and turn Demo Data off. Failed live fetches produce explicit unavailable/partial states; they do not silently substitute demo positions.

## Configuration

Use [server/.env.example](server/.env.example) as a configuration reference. A minimal live configuration is:

```dotenv
TT_BASE_URL=https://api.tastyworks.com
TT_ACCOUNT_NUMBER=YOUR_ACCOUNT_NUMBER
TT_REFRESH_TOKEN=YOUR_REFRESH_TOKEN
TT_CLIENT_SECRET=YOUR_CLIENT_SECRET
TT_USER_AGENT=options-portfolio-monitor/1.0
# TT_CLIENT_ID=YOUR_CLIENT_ID
```

Use the client ID if required by your OAuth application. A supplied `TT_ACCESS_TOKEN` is also supported, but a refresh-token setup is preferable for continued operation. Production and certification credentials are separate.

The environment loader searches server/repository environment files and an optional `TT_SOURCE_ENV_FILE`. It scores available files for usable credentials, rather than simply selecting the first file. A legacy fallback searches `~/Documents/TastyTrade/.env`; this location is not required for a new installation. The selected parsed file currently overwrites matching process environment values; avoid conflicting credential definitions across files and the shell. Check `/api/debug/tt-auth` if account or credential selection is unexpected.

**Use OAuth.** Legacy username/password/session code remains in the repository for compatibility, but retired broker session endpoints should not be used for new configurations.

| Setting | Default / purpose |
| --- | --- |
| `HOST`, `PORT` | Backend bind address `127.0.0.1`, port `8787` |
| `VITE_API_BASE` | Frontend API origin; defaults to `http://localhost:8787` |
| `TT_SOURCE_ENV_FILE` | Additional environment-file candidate |
| `TT_ACCEPT_VERSION` | Optional API version header; verify endpoint compatibility before changing |
| `APP_ACTIVE_TIMEZONE` | `America/Chicago` |
| `APP_ACTIVE_START_HOUR`, `APP_ACTIVE_END_HOUR` | Active window: 05:00 to 22:00 |
| `PORTFOLIO_BPR_CAP`, `PORTFOLIO_BPR_WATCH` | Fixed options BPR limits: 0.80 / 0.70 |
| `POSITION_DEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ` | Defined-risk position limit: 0.10 |
| `POSITION_UNDEFINED_RISK_BPR_LIMIT_PCT_NET_LIQ` | Undefined-risk position limit: 0.05 |
| `POSITION_CLOSE_MISSING_CONFIRMATION_CYCLES` | Successful missing-position confirmations before closure: 3 |
| `ALERT_EMAIL_ENABLED` | Email-alert enablement; defaults true |
| `ALERT_EMAIL_SMTP_HOST`, `ALERT_EMAIL_SMTP_PORT` | SMTP connection settings |
| `ALERT_EMAIL_SMTP_USERNAME`, `ALERT_EMAIL_SMTP_PASSWORD` | SMTP authentication |
| `ALERT_EMAIL_FROM`, `ALERT_EMAIL_TO` | Sender and recipient |

Policy modules read some settings at module import time. Set risk-policy overrides in the process environment **before starting Node**; do not assume every override loaded later from an environment file is applied to imported modules.

Never commit credentials or live account state. The server currently contains legacy SMTP defaults; replace/remove those before sharing or deploying it, and configure an explicit sender, password, and recipient. Do not assume an unconfigured email account disables alerts.

## Dashboard

### Toolbar

- **Net Liquidity:** show or mask the displayed account value.
- **Demo Data:** switch between fictional scenarios and broker data.
- **Debug mode:** reveal Test SMTP Email and Debug Export. Defaults off; enabling the switch does not itself send an email or export a file.

Priority Queue, Signal Modules, and Daily Guardrails panels/toggles have been removed. Their underlying risk/service APIs may still exist; the dashboard no longer requests the removed signal modules.

### Portfolio Health and Risk Radar

Summarizes options exposure, BPR, delta, gamma, concentration, strike coverage, and expiration risk. Options BPR comes from strategy allocations and is divided by account net liquidity; standalone stock margin is not included in this options-specific numerator.

Broker account-wide margin restrictions still apply to action validation. The current configured BPR cap is **fixed**, not dynamically adjusted by volatility. The net-liquidity calculation currently uses the broker's net-liquidating value; pending cash is retained separately in normalized balances.

### Daily Action Items

One row per normalized strategy, including multiple independent strategies on the same ticker. Each row presents:

- One primary action, its reason, urgency, and data freshness.
- Expanded option profit, credit captured, estimated close cost, and capital usage.
- Closing/action details and a broker-preview control.
- Collapsed Risk & legs and Decision history sections.

Review filters are **All**, **Needs review**, **Monitoring**, and **Data unavailable**. The former discipline score is no longer displayed.

A profitable position with confirmed qualifying entry DTE can show **Review closing** at 21 DTE. Unknown entry data must not be treated as a confirmed 45-DTE entry. Inferred entry data carries a verification warning. Market-session context distinguishes a current-session review from the next trading session.

### Capital Efficiency

Shows capital tracked, estimated option decay per day, and the number of strategies needing an efficiency review. Compact rows show ticker, strategy/strikes, capital, daily decay, and a labeled rating:

| Color | Existing engine tiers |
| --- | --- |
| Green | Elite / Efficient |
| Yellow | Neutral / Monitor |
| Red | Review / Dead capital / High risk, low reward |
| Grey | Unrated or insufficient capital/theta data |

Expand a row for its explanation and decay per $1,000. Covered calls use covered stock market value as the denominator; other options use BPR. Summary totals identify how many rows have sufficient data. Theta is an estimate, not realized income, and efficiency colors are separate from management urgency.

### Stock Holdings

Standalone equity inventory is listed separately from options strategies, with shares, average price, value, unrealized P/L, and allocation. Shares allocated to covered calls are consumed by the strategy; remaining shares stay here.

The compact empty state distinguishes no holdings, shares grouped with covered strategies, and unavailable broker data. Idle snapshots are labeled, and unverifiable holdings offer a refresh action.

The dashboard also retains the market tape, pending-order review, and contextual portfolio information where applicable.

## Strategy Grouping and Risk Policy

`ruleEngine.js` normalizes broker positions, groups legs, calculates Greeks and strategy metrics, and supplies management signals. Structures include covered calls, strangles, condors, verticals, single-leg premium strategies, and recognized multi-leg/multi-expiry packages such as jade lizards and diagonals.

Covered-call pairing allocates available shares deterministically to short calls, prioritizing nearest expiry and then lower strike. Uncovered contracts and leftover shares remain separate. Grouped deltas and premiums include each allocated leg once.

`riskPolicy.js` owns daily mechanical verdict precedence and shared BPR thresholds. `optionsPositionManagement.js` adapts normalized strategy rows, lifecycle evidence, and data-quality checks into daily decisions; the frontend consumes those decisions rather than independently classifying the trade.

Rules include data unavailability, stale data, sizing limits, close-winner signals, qualifying 21-DTE management, tested sides, directional exposure, and deteriorating risk/reward. A suggested close is distinguished from a confirmed profit-target signal. Policy configuration contributes to the report's ruleset hash.

## Live Data and Connection Health

Two independent broker streams serve different purposes:

1. **DXLink market data:** obtains `/api-quote-tokens`, performs the authentication/feed handshake, and subscribes to Quote, Trade, Summary, and Greeks events. LIVE means feed configuration is complete, not merely that the socket opened.
2. **Account updates:** subscribes to the selected account on the production or certification account streamer. Matching order/position/balance notifications invalidate cached reports and trigger debounced REST reconciliation.

Concurrent live refresh callers share one in-flight fetch. Events received during reconciliation cause a follow-up refresh. REST remains the accounting source of truth; account notifications do not directly rewrite realized P/L or close trades.

Both streams use heartbeat monitoring and reconnect backoff with jitter. DXLink also has handshake timeouts, quote-token rotation, subscription cleanup, and guards against callbacks from retired sockets. Idle mode closes the streams; an active live refresh reconnects them.

Bid, ask, and individual Greek receipt timestamps are tracked independently. Live guidance is suppressed for invalid/missing quotes, prices older than 30 seconds, or Greeks older than five minutes. These are receipt times, not guaranteed exchange-event timestamps.

The frontend receives reports through `/api/stream/report` (SSE) and refreshes the report approximately every **15 seconds** as a fallback. The connection indicator shows market health, account-stream state, last account sync, and reconciliation status. **Connected & reconciled** additionally requires recent account synchronization and fresh position data; it is not an execution guarantee.

Official references: [streaming](https://developer.tastytrade.com/docs/concepts/streaming/), [account updates](https://developer.tastytrade.com/docs/guides/stream-account-updates/), [API release notes](https://developer.tastytrade.com/docs/release-notes/).

## Closing Previews and Review Actions

**Validate closing preview** rechecks the selected account, current broker quantities, and fresh bid/ask quotes. It constructs a closing package and calls:

- `POST /accounts/{account_number}/orders/dry-run`
- `POST /margin/accounts/{account_number}/dry-run`

The result shows midpoint/conservative closing costs, available fee estimates, warnings, and broker-calculated BP change. Previews expire after 30 seconds. Missing, stale, crossed, rejected, or incomplete responses produce an unavailable result. Current BPR is not assumed to equal capital released by closing.

This workflow **does not submit an order**. P/L after all fees remains unavailable until opening and closing fees can be attributed reliably. Execute the actual trade through your broker.

Review actions:

- **Acknowledge:** records review of the recommendation.
- **Remind me in 24h:** persists a snooze.
- **Record completed close:** records `CLOSE_REPORTED`, leaving the trade pending broker confirmation.

Broker fills and reconciliation resolve confirmed closures. The explicit `CLOSED` API action remains available as a manual override for existing integrations.

## Ledger and Persistence

The ledger imports every transaction page, deduplicates by account and transaction ID, and replays opening/closing fills into FIFO lots. It matches partial closes, accounts for known fees, excludes cash transfers from trade P/L, and compares signed lot inventory with current broker positions.

Reconciled, unambiguous packages can receive confirmed opening-credit and entry-date information. Missing opening fills, unsupported inventory events, and quantity mismatches remain unresolved rather than receiving invented cost bases.

Local runtime data lives under `server/data/options-position-management/`:

```text
trade_ledger.sqlite                   Broker transactions and reconciliation
trade_ledger.sqlite-wal / -shm         SQLite runtime files, when present
accounts/<account-hash>/
  position_lifecycle.json              Open lifecycle records and missing counters
  closed_trades.json                   Retained closed-trade records
  management_state.json                Review controls and management memory
  daily_snapshots/YYYY-MM-DD.json      Daily snapshots and recorded actions
```

Legacy unscoped lifecycle JSON files may still exist. They are preserved and are not automatically assigned to a newly selected account. Runtime databases, account folders, and live-state JSON are excluded from Git; reference/example files may be tracked.

Back up SQLite and lifecycle files together while the backend is stopped, or use SQLite backup tooling for an active database. A missing position does not close after one failed cycle: repeated successful full fetches, broker evidence, or explicit manual confirmation govern closure.

## Demo Mode

Demo mode runs fictional positions through the daily-decision workflow and production efficiency scorer. Dates are relative to each refresh.

| Ticker | Strategy | Demonstration |
| --- | --- | --- |
| AAPL | Put credit spread | Hold; green efficiency |
| MSFT | Iron condor | Profit-taking; simulated preview with liquidity warning |
| AMZN | Short strangle | 21-DTE review; successful simulated closing preview |
| NVDA | Short strangle | Tested-side review |
| META | Covered call | Option profit capture; pending broker confirmation |
| GOOGL | Put credit spread | Stale data suppresses guidance and preview |
| TSLA | Short put | Position sizing-limit breach |
| TSLA | Call credit spread | Missing Greeks; unavailable guidance |

**Simulate closing preview** supplies labeled fictional costs and BP changes without calling a broker. **Simulate completed close**, under More, changes the browser-session display only. Other lifecycle controls are disabled in demo mode. Fixtures cover green/yellow/red efficiency and grey missing-data states. Demo data never writes to live account history.

## Architecture

```text
Tastytrade REST + DXLink + account WebSocket
                    |
           server/src/index.js
                    |
   normalization / grouping / strategy intelligence
                    |
       shared policy + lifecycle + SQLite ledger
                    |
            report JSON and SSE
                    |
              React dashboard
```

| File | Responsibility |
| --- | --- |
| `client/src/App.jsx` | Dashboard, refresh/SSE client, review controls, debug tools |
| `client/src/lib/capitalEfficiencyView.js` | Efficiency presentation and denominator handling |
| `server/src/index.js` | API routes, orchestration, data enrichment, refresh coordination |
| `server/src/lib/tastytradeClient.js` | Broker authentication and REST adapter |
| `server/src/lib/liveQuoteStream.js` | DXLink market-data connection and recovery |
| `server/src/lib/accountStream.js` | Account notification stream and recovery |
| `server/src/lib/ruleEngine.js` | Grouping, Greeks, management signals, capital efficiency |
| `server/src/lib/riskPolicy.js` | Mechanical verdict precedence and shared thresholds |
| `server/src/lib/optionsPositionManagement.js` | Decision adaptation and lifecycle persistence |
| `server/src/lib/positionDecisionSummary.js` | Action, urgency, freshness, and impact presentation |
| `server/src/lib/positionPreview.js` | Read-only broker closing validation |
| `server/src/lib/tradeLedger.js` | Transaction ingestion, FIFO matching, reconciliation |
| `server/src/config/demoPositions.js` | Mag7 demo fixtures and simulated preview states |
| `server/src/config/ruleset.json` | Base risk rules and thresholds |

Recommendation, market-regime, watchlist, and quote-alert services remain in the repository even where their former dashboard panels have been removed.

## API Routes

Primary dashboard endpoints:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Server availability |
| GET | `/api/report?mode=demo` or `mode=live` | Portfolio report |
| GET | `/api/stream/report?mode=live` | SSE report updates |
| GET | `/api/market/daily-changes` | Market tape |
| POST | `/api/position-management/preview` | Closing dry-run; accepts `positionKey` |
| POST | `/api/position-management/action` | Record review, reminder, or lifecycle action |
| GET | `/api/position-management/ledger` | Selected-account reconciliation |
| GET | `/api/position-management/history` | Lifecycle and retained closed trades |
| GET | `/api/position-management/daily-log?date=YYYY-MM-DD` | Daily snapshots |
| POST | `/api/pending-orders/refresh` | Refresh pending-order analysis |
| POST | `/api/positions/close-winner/action` | Close-winner controls |
| GET | `/api/alerts/email/status` | SMTP status |
| POST | `/api/alerts/email/test` | Explicitly sends a test email |
| POST | `/api/debug/broker-verification` | Read-only broker/stream/dry-run verification |
| GET | `/api/debug/tt-auth`, `/api/debug/connection` | Connection diagnostics |
| GET | `/api/debug/export/latest` | Diagnostic export |

Additional routes for API playground, recommendations, market signals, volatility breadth, watchlists, quote alerts, and monitor-set synchronization are defined in `server/src/index.js`. Some can modify broker watchlists/alerts or send email; a route being available does not make it read-only.

## Testing

```bash
npm test --prefix server
npm run build --prefix client
```

Ten backend suites cover engine fixtures, stability, management/lifecycle rules, ledger reconciliation, decision summaries, Mag7 scenarios, preview/freshness validation, efficiency presentation, and account/DXLink recovery.

Streaming tests use injected mock WebSockets, and broker previews use mocked responses. Passing tests and a successful frontend build do not replace a live OAuth/market-data/dry-run smoke test. Production build output is generated in `client/dist`; `npm run preview --prefix client` previews that frontend build and still requires the backend.

### Broker Verification

Enable Debug mode and choose **Verify live broker**, or run `npm run verify:broker --prefix server` with the backend running. The workflow checks OAuth, REST account data, both streams, option-data coverage, and available closing dry-runs without submitting orders. Outcomes are PASS, PARTIAL, or FAILED; absent open positions explicitly skip option coverage and dry-runs.

Read-only production verification on November 15, 2026 passed OAuth, account reads, account subscription, and DXLink readiness after correcting account-stream Bearer formatting. The account had no positions, so option coverage and closing dry-runs remain unverified against live contracts.

## Troubleshooting and Limitations

- **Backend unavailable:** check `/api/health`, the configured port, and the Node version.
- **Live authentication fails:** verify OAuth credentials, environment/account selection, and API version settings. Restart after configuration changes.
- **Account reconnecting:** verify the environment-specific streamer host and token. Successful REST fetches alone do not mean the account stream is connected.
- **Data unavailable while market feed is LIVE:** inspect individual leg quotes and Greek freshness. Transport readiness does not imply complete option data.
- **Reconciliation syncing/unresolved:** inspect ledger issues. Missing history, assignments, exercises, expirations, and transfers may require manual investigation.
- **Outside active hours:** the app enters idle mode and may show its last account snapshot. This active window is distinct from actual exchange trading sessions.
- **Efficiency grey:** check missing theta, capital denominator, or rating eligibility. Grey is not a healthy rating.
- **Preview unavailable:** refresh holdings and check quote age, spreads, broker restrictions, contract multipliers, and dry-run response completeness.

Known implementation boundaries:

- Roll successors are not yet attributed to one original trade thesis with cumulative roll P/L.
- Assignment, exercise, expiration, transfer, and ambiguous multi-entry accounting are flagged for reconciliation rather than fully reconstructed.
- Closing previews support standard option packages; adjusted contracts require manual review.
- Account-stream and DXLink recovery have automated coverage, but live broker verification remains an operational step.
- The application is designed for local use. The backend defaults to loopback, but does not provide a full user-authentication layer and enables permissive CORS. Harden access before exposing it remotely.
- Financial amounts are calculated with JavaScript numbers; broker reconciliation and data-source confidence remain important.

## Further Documentation

- [Shared Policy, Ledger, Streaming, and Current UI](docs/SHARED_POLICY_AND_LEDGER.md)
- [Architecture and Feature Guide](docs/ARCHITECTURE_AND_FEATURES.md)
- [Options Position Management Design](docs/OPTIONS_POSITION_MANAGEMENT.md)
- [Architecture diagram](docs/architecture.png)

The detailed architecture/design documents include historical decisions and earlier UI concepts. This README describes the current dashboard; consult the source and current shared-policy guide when older documents differ.

## SPX Morning Trade

The `feature/0DTE_engine` branch adds a recommendation-only SPXW 0DTE desk between Capital Efficiency and Stock Holdings. It scans the morning session for a defined-risk put spread, call spread, or iron condor, explains the triggering evidence, and animates a price-boundary tracker. Broker-confirmed opening fills are required for actual position P/L, and complete closing fills plus flat holdings are required for a final live result. An isolated paper-tracking path is also available.

The existing Demo Data toggle exposes three fixed, step-through scenarios: a condor target exit, a tested bullish spread with an outage, and a VIX-shock reassessment after a winner. Live second entries are disabled; the VIX gate supports paper-only second ideas. No live order is submitted by this feature.

New recommendations require a freshly verified economic-event calendar and usable real-time SPX/SPY/VIX and option data. Missing opening observations, metadata, entitlement, or broker validation block readiness. See [SPX setup, rules, APIs, demos, and limitations](docs/SPX_MORNING_TRADE.md) before using the live scanner. Default delta, timing, and exit settings are research parameters, not a guarantee of profit.

Open positions now have a streaming-driven monitoring path independent of entry filters. New ideas require stable-signal confirmation and a fresh post-preview check. The collapsed **Forward results** panel reports broker and paper outcomes separately, with fixed-settings cohorts and explicit insufficient-evidence labels; it does not invent returns for untested profit targets.
