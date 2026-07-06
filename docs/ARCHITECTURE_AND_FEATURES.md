# Options Portfolio Management - Architecture and Feature Guide

Generated: 2026-07-06

This document explains the purpose, architecture, data flow, and feature set of the Options Portfolio Management application. It is intended as a future enhancement guide: if you need to add a new strategy, alert, metric, UI module, or data source, this doc should help you find the right place in the codebase and understand how the existing pieces fit together.

## Table Of Contents

1. [Purpose Of The App](#purpose-of-the-app)
2. [High-Level Architecture](#high-level-architecture)
3. [Repository Map](#repository-map)
4. [Runtime Data Flow](#runtime-data-flow)
5. [Configuration And Secrets](#configuration-and-secrets)
6. [Tastytrade Authentication](#tastytrade-authentication)
7. [Backend API Surface](#backend-api-surface)
8. [Live Data Fetching And Enrichment](#live-data-fetching-and-enrichment)
9. [Core Report Contract](#core-report-contract)
10. [Rule Engine Overview](#rule-engine-overview)
11. [Position Normalization](#position-normalization)
12. [Options Vs Stock Portfolio Architecture](#options-vs-stock-portfolio-architecture)
13. [Strategy Grouping Engine](#strategy-grouping-engine)
14. [Supported Strategy Types](#supported-strategy-types)
15. [Covered Call Support](#covered-call-support)
16. [Strategy Management States](#strategy-management-states)
17. [Open Positions Feature](#open-positions-feature)
18. [Theta Harvest Progress](#theta-harvest-progress)
19. [Premium Collected And Premium Alerts](#premium-collected-and-premium-alerts)
20. [Capital Efficiency Feature](#capital-efficiency-feature)
21. [Close Winner / Profit Capture Feature](#close-winner--profit-capture-feature)
22. [Portfolio Health](#portfolio-health)
23. [Portfolio Risk Radar](#portfolio-risk-radar)
24. [Metrics Cards](#metrics-cards)
25. [Stock Holdings Module](#stock-holdings-module)
26. [Pending Orders Review](#pending-orders-review)
27. [Email Alert System](#email-alert-system)
28. [Market Tape, Market Regime, And Recommendations](#market-tape-market-regime-and-recommendations)
29. [Frontend Architecture](#frontend-architecture)
30. [State, Stability, Cooldowns, And Anti-Noise Logic](#state-stability-cooldowns-and-anti-noise-logic)
31. [Demo Mode And Idle Mode](#demo-mode-and-idle-mode)
32. [Testing](#testing)
33. [Deployment Notes](#deployment-notes)
34. [Security Notes](#security-notes)
35. [Troubleshooting](#troubleshooting)
36. [Enhancement Guide](#enhancement-guide)

---

## Purpose Of The App

This repository is a React + Node.js dashboard for monitoring a Tastytrade options portfolio.

The core product goal is:

- Track all option strategies in a Tastytrade account.
- Normalize raw broker positions into strategy-level rows.
- Separate standalone stock holdings from options risk.
- Calculate option-only risk, delta, BPR usage, theta, concentration, and capital efficiency.
- Detect actionable management situations without creating false alarms.
- Send email alerts for important portfolio and strategy events.
- Present a calm, institutional-style dashboard for daily portfolio review.

The app is not simply a position viewer. It is a portfolio risk and strategy-management layer on top of Tastytrade data.

Key design principles visible in `server/src/config/ruleset.json`:

- `signal_over_noise`
- `risk_over_tasks`
- `actionable_alerts_only_by_default`
- `calm_dashboard`

---

## High-Level Architecture

The app has two main processes:

- Backend: Node.js + Express server under `server/`
- Frontend: React + Vite app under `client/`

The backend owns:

- Tastytrade authentication.
- Broker API calls.
- Quote streaming setup.
- Data normalization.
- Strategy grouping.
- Rule evaluation.
- Risk calculations.
- Email alerting.
- Report generation.

The frontend owns:

- Dashboard rendering.
- Polling and Server-Sent Events subscription.
- UI filters and local toggles.
- User-triggered actions like refresh, SMTP test, debug export, and close-winner controls.

```mermaid
flowchart TD
  A["React Dashboard"] -->|GET /api/report| B["Express Backend"]
  A -->|SSE /api/stream/report| B
  A -->|POST actions| B

  B --> C["TastytradeClient"]
  C --> D["Tastytrade REST API"]
  C --> E["Tastytrade quote tokens"]
  E --> F["dxLink quote stream"]

  B --> G["Rule Engine"]
  G --> H["Strategy grouping"]
  G --> I["Portfolio metrics"]
  G --> J["Risk states"]
  G --> K["Capital efficiency"]
  G --> L["Stock holdings"]

  B --> M["SMTP Email Client"]
  M --> N["Gmail SMTP"]

  B --> O["Recommendations / Market services"]
  O --> P["Market metrics / Massive optional data"]
```

---

## Repository Map

Top-level structure:

```text
Options-Portfolio-Mgmt/
  README.md
  docs/
    architecture.png
    architecture.svg
    generate_architecture.py
    premium-expansion-ui-mock.svg
  server/
    package.json
    .env.example
    src/
      index.js
      config/
        tastytradeEnv.js
        ruleset.json
        sampleReport.json
      lib/
        tastytradeClient.js
        liveQuoteStream.js
        ruleEngine.js
        pendingOrdersReview.js
        recommendationsService.js
        marketRegimeService.js
        smtpEmailClient.js
    tests/
      ruleEngine.test.mjs
      stability.test.mjs
      fixtures/golden_report.json
  client/
    package.json
    vite.config.js
    index.html
    src/
      main.jsx
      App.jsx
      ApiPlayground.jsx
      styles.css
      components/
        AlertsList.jsx
        MetricCard.jsx
        StatusBadge.jsx
        TickerCard.jsx
      lib/
        actionGuidance.js
```

Primary source-of-truth files:

| Area | Main file |
| --- | --- |
| Backend orchestration and API routes | `server/src/index.js` |
| Tastytrade env loading | `server/src/config/tastytradeEnv.js` |
| Tastytrade API client | `server/src/lib/tastytradeClient.js` |
| Rule engine and all core calculations | `server/src/lib/ruleEngine.js` |
| Pending orders analysis | `server/src/lib/pendingOrdersReview.js` |
| SMTP delivery | `server/src/lib/smtpEmailClient.js` |
| React dashboard | `client/src/App.jsx` |
| App styling | `client/src/styles.css` |
| Declarative thresholds and rule configuration | `server/src/config/ruleset.json` |

---

## Runtime Data Flow

A live dashboard refresh follows this path:

1. The frontend calls `GET /api/report?mode=live`.
2. `server/src/index.js` creates a `TastytradeClient`.
3. The client authenticates using access token, refresh token, or legacy credentials.
4. The server fetches balances, positions, margin requirements, account profile, trading status, market time, market metrics, and corporate events.
5. The server obtains Tastytrade quote tokens and starts or refreshes the live quote stream.
6. Raw positions are enriched with quotes, greeks, IV metrics, events, margin/BPR data, expected move data, and session context.
7. `buildPortfolioReport()` in `ruleEngine.js` normalizes all positions.
8. The strategy grouping engine combines raw legs into strategy-level rows.
9. Pure equity positions are separated into `stockHoldings` unless consumed into a covered call.
10. The rule engine calculates option-only portfolio metrics, risk states, capital efficiency, close-winner signals, and stock holdings summary.
11. `server/src/index.js` wraps the report with metadata and pushes it to SSE subscribers.
12. Email alert functions evaluate transitions and send alerts when needed.
13. The React UI renders the report.

Simplified sequence:

```mermaid
sequenceDiagram
  participant UI as React UI
  participant API as Express API
  participant TT as Tastytrade API
  participant QS as Quote Stream
  participant RE as Rule Engine
  participant SMTP as Gmail SMTP

  UI->>API: GET /api/report?mode=live
  API->>TT: Authenticate
  API->>TT: Fetch balances, positions, margin, metrics, events
  API->>QS: Bootstrap live quotes/greeks
  QS-->>API: Quote and greek snapshots
  API->>RE: buildPortfolioReport()
  RE-->>API: Portfolio report JSON
  API->>SMTP: Send transition alerts if needed
  API-->>UI: Report JSON
  API-->>UI: SSE report updates
```

---

## Configuration And Secrets

Configuration is loaded by `server/src/config/tastytradeEnv.js`.

The loader searches for env files in a ranked order:

1. `TT_SOURCE_ENV_FILE`, if set.
2. `.env.local`, `.env`, `.env.credentials`, `.env.secrets` in the current working directory.
3. The same file names in `server/`.
4. The same file names in the repository root.
5. A legacy shared file under `~/Documents/TastyTrade/.env`.

The env loader chooses the best env file based on credential presence, then maps aliases like `TASTYTRADE_REFRESH_TOKEN` or `TASTYWORKS_USERNAME` into canonical `TT_*` names.

Important env values:

| Variable | Purpose |
| --- | --- |
| `TT_BASE_URL` | Tastytrade API base URL. Defaults to `https://api.tastytrade.com`. |
| `TT_ACCOUNT_NUMBER` | Account number to monitor. Required for live mode. |
| `TT_ACCESS_TOKEN` | Optional direct bearer token. |
| `TT_REFRESH_TOKEN` | Preferred OAuth refresh token. |
| `TT_CLIENT_ID` | Optional OAuth client id. |
| `TT_CLIENT_SECRET` | Required for refresh-token flow in most configurations. |
| `TT_USERNAME` / `TT_PASSWORD` | Legacy login fallback if enabled. |
| `TT_ENABLE_LEGACY_LOGIN` | Enables legacy session auth. Defaults false. |
| `ALERT_EMAIL_*` | Gmail SMTP settings. |
| `APP_IDLE_MODE_ENABLED` | Enables idle banner/report behavior. |
| `APP_ACTIVE_START_HOUR` / `APP_ACTIVE_END_HOUR` | Active window in `APP_ACTIVE_TIMEZONE`. Current server defaults are 5 and 22. |
| `PORT` | Backend port, default `8787`. |

Environment diagnostics are exposed at `GET /api/debug/tt-auth` without printing secret values.

---

## Tastytrade Authentication

Authentication is handled by `server/src/lib/tastytradeClient.js`.

Credential loading happens in this order:

1. If `TT_ACCESS_TOKEN` exists, use it directly.
2. Else if `TT_REFRESH_TOKEN` exists, use OAuth refresh-token flow.
3. Else if legacy login is enabled and username/password are present, use legacy `/sessions` login.
4. Else throw a clear missing-credentials error.

The client retries a request once after a 401 by re-authenticating.

The client also validates API hosts at startup. Allowed hosts include:

- `api.tastytrade.com`
- `api.cert.tastytrade.com`
- `api.tastyworks.com`
- `api.cert.tastyworks.com`

This protects against accidentally pointing credentials at a wrong host.

Important client methods:

| Method | Purpose |
| --- | --- |
| `authenticate()` | Resolve an access token. |
| `resolveAccountNumber()` | Validate and resolve account number. |
| `getBalances()` | Fetch account balances. |
| `getPositions()` | Fetch open positions. |
| `getTradingStatus()` | Fetch restrictions/trading state. |
| `getMarginRequirements()` | Fetch margin requirements. |
| `getMarketMetrics()` | Fetch IV/IVR/market metrics. |
| `getQuoteTokens()` | Get dxLink quote stream credentials. |
| `getCurrentEquitySession()` | Fetch current market session state. |
| `getLiveOrders()` | Fetch live/pending orders. |

---

## Backend API Surface

Routes are defined in `server/src/index.js`.

Core routes:

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/health` | GET | Backend health check. |
| `/api/report` | GET | Main dashboard report. Supports `mode=live` and `mode=demo`. |
| `/api/stream/report` | GET | Server-Sent Events stream for report updates. |
| `/api/debug/tt-auth` | GET | Credential/env diagnostics without secrets. |
| `/api/debug/connection` | GET | Latest connection/fetch diagnostics. |
| `/api/debug/export/latest` | GET | Latest debug export. |
| `/api/alerts/email/status` | GET | SMTP health/status. |
| `/api/alerts/email/test` | POST | Send test email. |
| `/api/positions/close-winner/action` | POST | Snooze/ignore/act on close-winner signal. |
| `/api/pending-orders/refresh` | POST | Refresh pending order review. |
| `/api/market/daily-changes` | GET | Market tape for SPX, NDX, VIX, GLD, IBIT. |
| `/api/market/signals` | GET | Market signal context. |
| `/api/volatility-breadth` | GET | IV expansion/contraction breadth ideas. |
| `/api/recommendations/generate` | POST | Generate trade ideas. |
| `/api/recommendations/latest` | GET | Latest generated ideas. |
| `/api/recommendations/history` | GET | Recommendation history facade. |
| `/api/recommendations/feedback` | POST | Record idea feedback. |
| `/api/recommendations/why-not` | GET | Explain why a symbol was not recommended. |
| `/api/watchlists` | GET | Fetch watchlists. |
| `/api/quote-alerts` | GET | Fetch quote alerts. |
| `/api/monitor-set/sync` | POST | Sync monitor-set watchlist. |
| `/api/quote-alerts/promote` | POST | Promote symbols into broker quote alerts. |
| `/api/playground/tastytrade` | GET/POST | Ad hoc Tastytrade API playground. |

---

## Live Data Fetching And Enrichment

The live report path is implemented in `computeLiveReport()` in `server/src/index.js`.

The backend fetches or derives:

- Balances.
- Open positions.
- Account profile.
- Trading status.
- Margin requirements.
- Current, previous, next, and calendar market sessions.
- Market holidays.
- Market metrics by underlying.
- Earnings and dividend events.
- Live quote and greek snapshots.
- Pending orders.
- Market regime and alignment.

The enrichment layer adds fields such as:

- `delta_exposure`
- `theta_exposure`
- `gamma_exposure`
- `live_underlying_price`
- `entry_ivr`
- `ivx5d_ch_pct`
- `expected_move_pct`
- `expected_move_coverage_min`
- `days_to_earnings`
- `has_earnings_before_expiry`
- margin/BPR attribution

Data quality flags track missing or stale information:

- stale quotes
- missing IVR
- missing greeks
- incomplete positions
- partial orders data
- missing broker sections

A key rule: missing live greeks should not create false red alerts. Strategy management has an explicit `NO_DATA` state for cases where all relevant greek/risk metrics are zero or unavailable.

---

## Core Report Contract

`GET /api/report` returns the primary dashboard JSON.

Major top-level sections:

| Field | Purpose |
| --- | --- |
| `meta` | Fetch state, mode, timestamps, idle status, SMTP status. |
| `account` | Net liquidity, buying power, BPR usage, account metadata. |
| `portfolio` | Option-only portfolio status, metrics, alerts, queues, dynamic limits. |
| `tickers` | Strategy-level option rows grouped under ticker objects. |
| `positions` | Flattened position rows for UI compatibility. |
| `capitalEfficiency` | Strategy-level capital efficiency analysis. |
| `stockHoldings` | Standalone equity inventory, excluded from options analytics. |
| `pendingOrdersReview` | Pending order risk review. |
| `market_regime` | SPY/market regime context. |
| `market_alignment` | Alignment between market regime and portfolio direction. |
| `data_quality` | Data completeness and staleness signals. |
| `debug` | Diagnostics for troubleshooting. |

The report intentionally separates options and standalone stock. Covered calls are the exception: covered shares are consumed into a covered-call strategy row, and any leftover shares remain in `stockHoldings`.

---

## Rule Engine Overview

The rule engine lives in `server/src/lib/ruleEngine.js` and is the most important file in the repository.

It owns:

- Raw position normalization.
- Option contract parsing.
- Equity/option separation.
- Strategy grouping.
- Covered-call share allocation.
- Strategy-level metrics.
- Per-strategy management states.
- Option-only portfolio metrics.
- Open position risk scoring.
- Dynamic guardrail calculation.
- Capital efficiency.
- Close-winner / profit capture signals.
- Stock holdings summary.
- Panic suppression.
- Stability and cooldown behavior.

Important exported function:

```js
buildPortfolioReport({ balances, positions }, options)
```

This function is the central report builder. Most future enhancements should either:

- Add fields during normalization.
- Add grouping logic in `buildStrategyGroupsForSymbol()`.
- Add management logic in `computeStrategyManagement()`.
- Add portfolio metrics after strategy rows are built.
- Add frontend rendering in `client/src/App.jsx`.

---

## Position Normalization

Raw Tastytrade rows are mapped into normalized internal rows inside `buildPortfolioReport()`.

For each raw position, the engine derives:

- underlying symbol
- instrument type
- option type
- quantity direction
- expiration and DTE
- strike
- contracts
- multiplier
- average open price
- mark/close price
- BPR
- delta/theta/gamma exposure
- touch probability
- IV and event context
- initial rule items

The engine treats:

- `instrument-type = Equity Option` as option data.
- `instrument-type = Equity` as stock data.

Equity rows do not get option rule evaluation. They are later either consumed into covered calls or moved to the Stock Holdings module.

---

## Options Vs Stock Portfolio Architecture

The app is an options portfolio monitor first.

The rule engine builds two parallel views:

1. `optionsPortfolio`
2. `stockHoldingsPortfolio`

Option-only sections:

- Portfolio Health
- Portfolio Risk Radar
- BP Usage
- Options Net Delta
- Theta Yield
- Open Positions
- Capital Efficiency
- Option alerts
- Strategy management states

Standalone stock-only section:

- Stock Holdings

Hard rule:

```text
instrument-type = Equity must not contribute to option-only metrics.
```

Standalone stock is excluded from:

- options open positions
- options net delta
- options BPR usage
- options concentration
- options capital efficiency
- options risk radar
- options theta yield
- options strategy risk

Exception:

- If stock is paired with a short call, the consumed shares become part of a `covered_call` strategy package.
- Leftover shares remain in Stock Holdings.

---

## Strategy Grouping Engine

Strategy grouping is implemented in these functions:

- `buildStrategyMappedRows(mappedRows)`
- `buildStrategyGroupsForSymbol(symbol, rows)`
- `aggregateStrategyRow(symbol, group, sequence)`

The grouping flow is:

1. Group normalized rows by underlying symbol.
2. Build strategy packages for that symbol.
3. Aggregate each package into one strategy row.
4. Split aggregated rows into option strategies and long stock rows.
5. Use option strategies for portfolio metrics.
6. Use long stock rows for Stock Holdings.

Current grouping precedence:

1. Covered calls.
2. Jade Lizard packages.
3. Earnings IV Crush packages.
4. Same-expiry strategy grouping.
5. Iron condors.
6. Short strangles.
7. Credit spreads.
8. Single-leg options.
9. Diagonal strangles across expiries.
10. Leftover stock.

This precedence matters. Covered calls must be detected before short strangles so that covered short calls are not incorrectly absorbed into another options package.

---

## Supported Strategy Types

The engine currently supports or recognizes these normalized strategy types:

| Strategy key | Display label | Notes |
| --- | --- | --- |
| `covered_call` | Covered Call | Long shares plus short call. |
| `short_strangle` | Short Strangle | Short put plus short call, usually same expiry. |
| `diagonal_strangle` | Diagonal Strangle | Short put plus short call with different expiries. |
| `iron_condor` | Iron Condor | Four-leg defined-risk condor. |
| `put_credit_spread` | Put Credit Spread | Short put plus long lower put. |
| `call_credit_spread` | Call Credit Spread | Short call plus long higher call. |
| `short_put` | Short Put | Single short put. |
| `short_call` | Short Call | Single short call. |
| `long_put` | Long Put | Single long put. |
| `long_call` | Long Call | Single long call. |
| `jade_lizard` | Jade Lizard | Short put plus short call spread. |
| `earnings_iv_crush` | Earnings IV Crush Strategy | Event-driven front-end premium harvest package. |
| `long_stock` | Long Stock | Standalone shares, stock module only. |
| `other` | Options Strategy | Fallback. |

Strategy labels and thesis labels come from:

- `strategyDisplayLabel()`
- `strategyThesisLabel()`
- `buildStrategyLabel()`

Examples:

```text
AMD Covered Call - Income / Theta Harvest - 100 shares + short 195C
SOFI Jade Lizard - Neutral to Slightly Bullish - 14P / 17C + long call
MU Earnings IV Crush Strategy - Earnings Premium Harvest - 500C vs 390P
NEM Diagonal Strangle - Neutral - 90P / 110C across expiries
```

---

## Covered Call Support

Covered calls are handled at strategy grouping time.

Eligibility:

- Same underlying.
- Long equity shares exist.
- Short call option exists.
- `floor(longShares / 100) >= shortCallContracts` for fully covered calls.
- Partial coverage is supported.

Pairing policy:

1. Pair long shares with short calls.
2. Nearest DTE short call first.
3. If same expiry, lowest strike first.
4. Only consume the covered share quantity needed.
5. Leave leftover short calls as uncovered calls.
6. Leave leftover shares as long stock.

Covered call metrics:

- premium collected = short call credit only
- stock value is not treated as option premium
- capital at work = market value of covered shares
- net delta = stock delta plus short call delta
- theta/gamma = combined package greeks
- BPR = option BPR, while capital efficiency uses stock capital at work

Covered call UI row format:

```text
META  Covered Call - Income / Theta Harvest - 100 shares + short 615C - 9 DTE - Premium $307
```

Covered call status logic is intentionally separate from short strangle logic. It tracks call proximity, DTE, assignment/roll pressure, and option premium capture instead of strangle symmetry.

---

## Strategy Management States

Every strategy row gets a management state from `computeStrategyManagement()`.

Possible states:

| State | UI tier | Meaning |
| --- | --- | --- |
| `GREEN_ON_PLAN` | Green | Thesis intact, no immediate action. |
| `AMBER_MONITOR` | Yellow | Monitor or prepare action soon. |
| `RED_ADJUST` | Red | Action required now. |
| `NO_DATA` | Grey | Live greeks/risk metrics unavailable; suppress false alerts. |

The UI maps these to badges:

- On plan
- Monitor
- Adjust
- No data available

Important behavior:

- Portfolio-level red conditions do not automatically turn individual strategy rows red.
- Missing greeks do not create red states.
- Earnings before expiry is not automatically red.
- Earnings within 2 days can downgrade a green strategy to `AMBER_MONITOR`.
- Strategy-aware logic is used for Jade Lizard and Earnings IV Crush.

Each strategy row also exposes:

- `action_urgency`
- `status_reason`
- `next_action`
- `green_recovery`
- `why_not_red`
- `premium_expansion_pct`
- `current_close_value_usd`
- `current_pnl_usd`

These fields power the expanded Open Positions details.

---

## Open Positions Feature

The Open Positions section is rendered in `client/src/App.jsx` from `data.tickers[*].positions`.

Key behavior:

- Shows option strategies only.
- Excludes pure stock rows.
- Shows one row per strategy package, not one row per option leg.
- Supports multiple strategies on the same ticker.
- Sorts rows primarily by premium collected, then severity/DTE/ticker.
- Green rows remain compact.
- Yellow/red/grey rows can be reviewed/expanded.

Collapsed row fields:

- check/state icon
- ticker
- strategy label
- thesis label
- key strikes/structure
- DTE
- premium collected
- earnings badge, if present
- management state badge
- optional review/hide button

Expanded details can show:

- status reason
- next action
- why this is not red
- what returns it to green
- BPR/touch/delta/theta/gamma
- gamma risk
- contract/leg count
- leg details
- rule actions and next steps

Open positions intentionally use calm language. The app avoids showing multiple warning chips on the collapsed row unless they are intentionally compact and actionable.

---

## Theta Harvest Progress

Theta Harvest Progress is the premium decay progress feature for short-premium and covered-call option income positions.

Concept:

```text
progress = (opening_credit - current_mark_to_close) / opening_credit
```

Fields needed per strategy:

- opening credit
- current mark to close
- captured premium
- remaining premium
- harvest percent

The intended UI is a thin progress bar under each supported open position row.

Recommended interpretation:

| Harvest percent | Meaning |
| --- | --- |
| 0% to 24% | Early decay. |
| 25% to 49% | Harvesting. |
| 50% to 74% | Profit target reached. |
| 75%+ | Most premium collected. |

The app already has the data primitives to support this:

- `premium_collected_usd`
- `current_close_value_usd`
- `current_pnl_usd`

Supported first-class strategies should include:

- short strangles
- short puts
- short calls
- credit spreads
- iron condors
- covered calls, as option premium progress only

For covered calls, this should track the short-call option premium progress, not the stock P/L.

---

## Premium Collected And Premium Alerts

Premium collected is calculated at strategy level by summing option legs:

- short option credit contributes positive premium
- long option debit contributes negative premium
- stock legs are excluded from option premium

This is exposed as:

```text
premium_collected_usd
```

The backend includes alert support for:

1. 50% premium collection.
2. Premium expansion risk.

### 50% Premium Collection Alert

Purpose:

- Alert when a short-premium strategy has captured the configured profit target.

Default threshold:

```text
ALERT_PREMIUM_COLLECTION_THRESHOLD=0.5
```

Email cooldown:

```text
ALERT_EMAIL_PREMIUM_COLLECTION_COOLDOWN_MS=86400000
```

### Premium Expansion Risk Alert

Purpose:

- Detect when current mark-to-close expands materially relative to original credit and VIX does not explain the move.

Core formula:

```text
premiumExpansion = (currentPremiumToClose - originalPremium) / originalPremium
```

Default trigger configuration:

| Env var | Default |
| --- | --- |
| `ALERT_PREMIUM_EXPANSION_THRESHOLD` | `0.18` |
| `ALERT_PREMIUM_EXPANSION_VIX_MAX_PCT` | `10` |
| `ALERT_PREMIUM_EXPANSION_MIN_DTE` | `6` |
| `ALERT_PREMIUM_EXPANSION_TOUCH_MIN` | `0.35` |
| `ALERT_PREMIUM_EXPANSION_SHORT_DELTA_MIN` | `0.25` |

This prevents false alerts when broad volatility expansion explains premium expansion.

---

## Capital Efficiency Feature

Capital Efficiency is computed in `computeCapitalEfficiency()` in `ruleEngine.js` and rendered in the Capital Efficiency section of `App.jsx`.

Goal:

- Rank strategy rows by how effectively they convert capital into theta while controlling risk.

Inputs:

- strategy type
- DTE
- BPR or capital at work
- theta/day
- delta
- gamma
- touch probability
- concentration
- IV shock
- earnings context

Core metric:

```text
thetaROBP = abs(theta_per_day) / capital_at_work
```

Display:

```text
Theta/BPR %/day = thetaROBP * 100
```

For normal short-premium strategies:

```text
capital_at_work = BPR
```

For covered calls:

```text
capital_at_work = market value of covered shares
```

This prevents covered calls from looking artificially efficient or inefficient based only on option margin.

Capital Efficiency output includes:

- score
- grade
- thetaROBP
- thetaROBP display percent
- carry score
- risk penalty
- risk components
- drivers
- explanation
- next steps
- close-winner signal context

UI buckets:

- Efficient: score 65+
- Neutral: score 50-64 or N/A
- Monitor: score 35-49
- Review: score < 35
- Dead capital
- High risk / low reward

UI controls:

- Hide Neutral
- Hide Review
- Close winners only
- Sort by best efficiency, worst efficiency, or largest BPR waste
- Heatmap legend

Summary cards:

- Portfolio Theta/BPR
- Weighted Score
- Efficient capital percentage
- Dead capital dollars
- High risk / low reward dollars
- Total BPR

---

## Close Winner / Profit Capture Feature

Close-winner logic lives in `computeCloseWinnerSignals()`.

Goal:

- Detect winners that are no longer worth holding.
- Reduce tail risk.
- Free up buying power.

Core conditions:

- Profit captured at or above target, usually 50%.
- Plus at least one confirmation:
  - remaining theta is low
  - gamma is rising
  - DTE is inside the management window

Statuses:

| Status | Meaning |
| --- | --- |
| `NONE` | No signal. |
| `INFO` | Quiet badge only. |
| `SUGGEST_CLOSE` | Consider closing winner. |
| `STRONG_CLOSE` | Strong close/harvest signal. |

Noise controls:

- Intentional earnings hold can suppress signals.
- Stressed positions can suppress close-winner prompts.
- Snooze and ignore controls are stored in rule engine memory.
- Email only sends for eligible statuses and cooldown rules.

Frontend action route:

```text
POST /api/positions/close-winner/action
```

---

## Portfolio Health

Portfolio Health is the top-level dashboard status.

It is options-only and should not include standalone stock positions.

It summarizes whether the options portfolio is:

- Healthy
- Monitor
- Action Needed
- Unknown

Portfolio status considers:

- BPR usage versus dynamic limit
- options net delta versus dynamic envelope
- time/gamma risk
- position touch probability
- concentration
- data availability
- trading restrictions

The UI intentionally shows one calm status badge rather than many warning pills.

---

## Portfolio Risk Radar

The Portfolio Risk Radar is an options-only compact visualization of risk dimensions.

Axes:

1. Delta Utilization
2. Gamma Risk
3. BPR Usage
4. Concentration
5. Strike Coverage
6. Time / DTE Risk

Each axis is normalized to a 0-100 risk score.

Interpretation:

- Center = safe.
- Middle ring = monitor.
- Outer ring = risk zone.

The radar details cards show axis values and context, such as:

- Net delta versus envelope.
- High gamma positions count.
- BPR usage versus cap.
- Top symbol concentration.
- Weak strike coverage count.
- Positions inside 21 DTE.

Current dynamic limits from `computeDynamicLimits()` include:

- BPR max percentage: currently 80% in code.
- Delta absolute limit: `max(40, netLiq * 0.0004)`.

The frontend tone should show BPR usage as green when it is within the configured cap.

---

## Metrics Cards

The main metric cards below the risk radar are:

1. Net Liquidity
2. BP Usage
3. Direction / Options Net Delta
4. Theta Yield

Important behavior:

- Net Liquidity is hidden as `$$$` unless the Net Liquidity toggle is enabled.
- Direction should reflect options-only net delta, excluding standalone stock.
- Theta Yield should reflect options theta, not stock inventory.
- BP Usage should reflect options/margin usage, not stock market value.

---

## Stock Holdings Module

Stock Holdings is rendered separately below Capital Efficiency.

Backend source:

```text
buildStockHoldingsSummary(stockRows, netLiq)
```

Frontend source:

```text
stockHoldingsData = data.stockHoldings
```

Purpose:

- Track standalone equity inventory separately from options strategies.
- Prevent pure stock positions from distorting options analytics.

Stock row fields:

- ticker
- share quantity
- average open price
- last price
- market value
- cost basis
- unrealized P/L
- stock-only delta
- allocation percentage of stock book
- allocation percentage of account, if net liquidity is available

Current stock row tone logic in `client/src/App.jsx`:

| Unrealized P/L percent | Tone |
| --- | --- |
| `>= 2%` | Green |
| `>= 0.4%` and `< 2%` | Yellow |
| `< 0.4%` | Red |

Example:

```text
GOOG 300 shares - Avg $287.77 - Last $289 - Value $86,676 - P/L $346 - 0.40%
```

Standalone stock should never appear as:

```text
GOOG Long Stock - Options Strategy
```

If that happens, the issue is in strategy grouping or frontend option filtering.

---

## Pending Orders Review

Pending Orders Review is implemented by `server/src/lib/pendingOrdersReview.js`.

Purpose:

- Evaluate live/pending orders before they become new risk.

It fetches live orders and analyzes:

- order status
- underlying
- inferred strategy
- DTE
- IVR quality
- duplicate exposure
- expected BP/theta/delta impact
- dry-run margin impact, if available
- eligible universe membership

UI behavior:

- Hide the entire Pending Orders section when there are no pending orders.
- Show all pending orders when at least one exists.
- Include refresh button, last pulled time, and pending count.

Endpoint:

```text
POST /api/pending-orders/refresh
```

---

## Email Alert System

Email alerts are sent through `server/src/lib/smtpEmailClient.js`.

The implementation is a direct SMTP client using Node `net` and `tls`, not Nodemailer.

SMTP config uses env variables:

| Variable | Purpose |
| --- | --- |
| `ALERT_EMAIL_ENABLED` | Enables/disables email. |
| `ALERT_EMAIL_SMTP_HOST` | SMTP host. |
| `ALERT_EMAIL_SMTP_PORT` | SMTP port. |
| `ALERT_EMAIL_SMTP_USERNAME` | SMTP username. |
| `ALERT_EMAIL_SMTP_PASSWORD` | SMTP password or app password. |
| `ALERT_EMAIL_FROM` | Sender. |
| `ALERT_EMAIL_TO` | Recipient. |

Email routes:

- `GET /api/alerts/email/status`
- `POST /api/alerts/email/test`

Alert types implemented in `server/src/index.js` include:

1. Red/open-position state transitions.
2. Close-winner / profit harvest signals.
3. Portfolio threshold alerts.
4. Net delta crossing threshold.
5. VIX daily move threshold.
6. 50% premium collection.
7. Premium expansion risk.

Alert anti-spam state is stored in in-memory maps, such as:

- `redAlertState`
- `closeWinnerAlertState`
- `portfolioThresholdAlertState`
- `premiumCollectionAlertState`
- `premiumExpansionAlertState`

Because these are in-memory, alerts reset when the backend restarts.

---

## Market Tape, Market Regime, And Recommendations

### Market Tape

Route:

```text
GET /api/market/daily-changes
```

Default symbols:

- SPX
- NDX
- VIX
- GLD
- IBIT

The frontend renders these as Market cards.

### Market Regime

Implemented by `server/src/lib/marketRegimeService.js`.

Purpose:

- Evaluate SPY market context.
- Calculate market regime and trend.
- Compare portfolio direction to market direction.

It can use Massive/Polygon-style daily bars if configured.

### Recommendations

Implemented by `server/src/lib/recommendationsService.js`.

Purpose:

- Generate IV dislocation and trade idea candidates.
- Explain why a symbol was not recommended.
- Support feedback collection.

Current service is instantiated with:

```js
new RecommendationsService({ persist: false })
```

So recommendation persistence is intentionally disabled.

---

## Frontend Architecture

Main frontend file:

```text
client/src/App.jsx
```

App responsibilities:

- Fetch `/api/report`.
- Subscribe to `/api/stream/report` via EventSource.
- Poll SMTP status.
- Poll market tape.
- Render all dashboard modules.
- Maintain UI-only toggles in local storage.
- Render detail expansions.
- Trigger backend actions.

Important frontend constants/state:

- `API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:8787"`
- demo mode toggle
- priority queue toggle
- signal modules toggle
- daily guardrails toggle
- net liquidity toggle
- open-position filter
- capital efficiency filters
- expanded row state

Main render order:

1. Top toolbar.
2. Live/fetch/SMTP banner.
3. Portfolio Health.
4. Portfolio Risk Radar.
5. Metric cards.
6. Market cards.
7. Optional signal modules/recommendations.
8. Open Positions.
9. Capital Efficiency.
10. Stock Holdings.
11. Pending Orders Review.

The frontend contains several client-side derived summaries, including:

- portfolio health state
- concentration summary
- strategy health metrics
- risk radar tone
- stock holding tone
- capital efficiency bucket rendering

---

## State, Stability, Cooldowns, And Anti-Noise Logic

The app includes several anti-noise mechanisms.

### Rule engine memory

`ruleEngine.js` keeps in-memory state for:

- close-winner memory
- close-winner controls
- hysteresis
- open position risk EMA
- breach streaks

There are test helpers to reset state:

```js
resetEngineStateForTests()
```

### Panic suppression

`applyPanicSuppression()` reduces false alarms, especially for:

- normal-volatility early-cycle positions
- earnings before expiry as a standalone scare alert
- maintenance-only findings
- weak or missing greeks

### Stability

Signals can require repeated cycles before promotion, unless a hard trigger is hit.

### Cooldowns

Email and rule alert cooldowns prevent repetitive alerts for the same condition.

### No-data state

If all greeks/risk metrics for a strategy are zero or unavailable, the app should show:

```text
No data available
```

It should not show red earnings risk or adjust states based on missing data.

---

## Demo Mode And Idle Mode

### Demo mode

The frontend can request demo data through:

```text
GET /api/report?mode=demo
```

The backend returns a sample report derived from `server/src/config/sampleReport.json`.

### Idle mode

The backend has an idle-mode feature controlled by:

- `APP_IDLE_MODE_ENABLED`
- `APP_ACTIVE_TIMEZONE`
- `APP_ACTIVE_START_HOUR`
- `APP_ACTIVE_END_HOUR`

Current server defaults are:

```text
APP_ACTIVE_TIMEZONE=America/Chicago
APP_ACTIVE_START_HOUR=5
APP_ACTIVE_END_HOUR=22
```

When idle mode is active, the backend may return an idle report based on the last good report. If the desired product behavior is to always fetch and display open positions while only suppressing live greeks/active alerting, then the code path to revisit is:

```text
server/src/index.js -> /api/report -> isIdleModeActive() -> buildIdleModeReport()
```

---

## Testing

Backend tests are under `server/tests/`.

Run:

```bash
cd server
npm test
```

Test files:

| File | Purpose |
| --- | --- |
| `server/tests/ruleEngine.test.mjs` | Rule engine behavior and feature cases. |
| `server/tests/stability.test.mjs` | Deterministic output, golden report, and stability properties. |
| `server/tests/fixtures/golden_report.json` | Golden snapshot fixture. |

Tests currently cover:

- green/yellow/red portfolio states
- BPR breaches
- DTE risk
- short delta risk
- profit-taking as maintenance rather than red risk
- close-winner signals
- capital efficiency behavior
- missing greeks not causing critical alerts
- deterministic report output

Frontend build:

```bash
cd client
npm run build
```

---

## Deployment Notes

The app is a split frontend/backend application.

Local development:

```bash
# terminal 1
cd server
npm install
npm run dev

# terminal 2
cd client
npm install
npm run dev
```

Default URLs:

- backend: `http://localhost:8787`
- frontend: `http://localhost:5173`

For hosted deployment, the frontend needs `VITE_API_BASE` pointing at the deployed backend URL.

AWS Amplify can host the frontend easily. The backend requires a Node runtime, such as:

- AWS App Runner
- AWS Elastic Beanstalk
- ECS/Fargate
- Lambda/API Gateway with adaptation work
- EC2 or Lightsail

If using Amplify only, either:

1. Deploy the React app in Amplify and host the Express backend separately.
2. Convert backend APIs to Amplify-supported serverless functions.

Do not expose Tastytrade or SMTP secrets to the browser. They must remain backend-only environment variables.

---

## Security Notes

Important security points:

- Do not commit `server/.env`.
- Do not commit Tastytrade tokens, usernames, passwords, account numbers, or Gmail app passwords.
- Do not expose `TT_*` or `ALERT_EMAIL_*` values to the frontend.
- Keep `VITE_*` variables limited to non-secret browser-safe configuration.
- Use provider environment variables in deployment platforms.
- Rotate any credential that was ever committed or shared in chat/logs/screenshots.

Codebase caveat:

- `server/src/index.js` currently has fallback default alert email values in code. For production or public sharing, remove hardcoded defaults and require SMTP values from environment variables only.

---

## Troubleshooting

### Live data unavailable

Check:

```text
GET /api/debug/tt-auth
GET /api/debug/connection
GET /api/health
```

Common causes:

- Missing `TT_ACCOUNT_NUMBER`.
- Missing or stale `TT_REFRESH_TOKEN`.
- Missing `TT_CLIENT_SECRET`.
- Legacy login disabled while only username/password are set.
- Wrong `TT_BASE_URL` or OAuth token URL.
- Network/DNS/TLS issue.

### Gmail SMTP shows FAIL

Check:

```text
GET /api/alerts/email/status
POST /api/alerts/email/test
```

Common causes:

- Missing app password.
- Password contains spaces and was not normalized.
- Wrong SMTP port/secure setting.
- Gmail account blocks app password usage.

### Stock appears in Open Positions

Check:

- `buildStrategyGroupsForSymbol()` in `ruleEngine.js`.
- `isLongStockStrategyRow()` and stock/options split in `buildPortfolioReport()`.
- Frontend `isOptionPosition()` filter in `App.jsx`.

Pure equity rows must end up in `stockHoldings`, not `tickers[*].positions`.

### A position is red with no reason

Check strategy row fields:

- `management_state`
- `management_tier`
- `status_reason`
- `next_action`
- `why_not_red`
- `strategy_legs`

If all greeks are zero, it should be `NO_DATA`, not red.

### Capital Efficiency shows N/A or zero theta

Check:

- strategy is supported by `capitalEfficiencySupportsStrategy()`
- denominator is above minimum threshold
- theta is positive/non-zero
- greeks were fetched successfully
- covered call uses `covered_capital_at_work`

### Idle banner appears outside active window

Check:

- `APP_IDLE_MODE_ENABLED`
- `APP_ACTIVE_TIMEZONE`
- `APP_ACTIVE_START_HOUR`
- `APP_ACTIVE_END_HOUR`
- `/api/report` idle-mode branch in `server/src/index.js`

---

## Enhancement Guide

Use this section as a map for future changes.

### Add a new strategy type

Edit:

```text
server/src/lib/ruleEngine.js
```

Likely functions:

- `buildStrategyGroupsForSymbol()`
- `aggregateStrategyRow()`
- `strategyDisplayLabel()`
- `strategyThesisLabel()`
- `buildStrategyLabel()`
- `computeStrategyManagement()`
- `capitalEfficiencySupportsStrategy()`

Then update frontend display if needed in:

```text
client/src/App.jsx
```

Add tests in:

```text
server/tests/ruleEngine.test.mjs
```

### Add a new risk rule

Options:

1. Add declarative rule config in `server/src/config/ruleset.json` if it fits the existing rule evaluator.
2. Add custom logic in `ruleEngine.js` if it needs strategy-specific context.

For strategy-level state, prefer `computeStrategyManagement()` over per-leg alerts.

### Add a new email alert

Edit:

```text
server/src/index.js
```

Pattern:

1. Add alert state map.
2. Add env threshold/cooldown constants.
3. Add a send function near the existing alert functions.
4. Call it after `computeLiveReport()` in `/api/report`.
5. Include plaintext and HTML email bodies.
6. Add cooldown and material-change checks.

### Add a new UI module

Edit:

```text
client/src/App.jsx
client/src/styles.css
```

If the module requires backend data, add fields to the report in:

```text
server/src/lib/ruleEngine.js
```

or orchestration metadata in:

```text
server/src/index.js
```

### Add new broker data

Edit:

```text
server/src/lib/tastytradeClient.js
server/src/index.js
```

Pattern:

1. Add client method.
2. Fetch inside `computeLiveReport()` via `safeFetch()`.
3. Add the data to enrichment or report output.
4. Include diagnostics in debug export if useful.

### Improve idle mode behavior

Edit:

```text
server/src/index.js
```

Target functions:

- `isIdleModeActive()`
- `buildIdleModeReport()`
- `/api/report` route
- `/api/stream/report` route

A likely future improvement is to always fetch positions and stock holdings, but suppress live greeks, active risk escalation, and email alerting outside the active window.

### Improve stock holdings

Edit:

```text
server/src/lib/ruleEngine.js -> buildStockHoldingsSummary()
client/src/App.jsx -> Stock Holdings render block
```

Possible additions:

- total account allocation
- stock-specific concentration warnings
- covered-call candidate suggestions
- stock-only P/L history
- realized P/L

### Improve capital efficiency

Edit:

```text
server/src/lib/ruleEngine.js -> computeCapitalEfficiency()
client/src/App.jsx -> Capital Efficiency section
```

Possible additions:

- harvest percentage column
- remaining premium column
- strategy family filters
- earnings trade filter
- capped-risk filter
- undefined-risk filter
- management-heavy score

---

## Final Mental Model

Think of the app as three layers:

1. Broker ingestion layer
   - Authenticate with Tastytrade.
   - Fetch positions, balances, margin, metrics, events, and quotes.

2. Strategy intelligence layer
   - Convert raw broker legs into strategy packages.
   - Separate options from stock.
   - Calculate risk, capital efficiency, premium capture, and management states.

3. Calm dashboard layer
   - Show the few things that matter.
   - Keep green strategies compact.
   - Expand yellow/red/grey strategies only when review is needed.
   - Send alerts only on meaningful state changes.

The most important architectural rule is:

```text
Evaluate strategies, not isolated legs.
```

The second most important rule is:

```text
Standalone stock is not options risk.
```

Those two rules keep the app aligned with how the portfolio is actually managed.
