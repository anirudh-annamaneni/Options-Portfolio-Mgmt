# Options Position Management

## Purpose

The Options Position Management feature turns the portfolio dashboard into a mechanical, probability-based decision system for open options trades. It evaluates each strategy-level option position once per report cycle, produces a daily verdict, and records lifecycle snapshots so closed trades can be retained for future performance analysis.

## Table of Contents

1. [Dashboard Placement](#dashboard-placement)
2. [Backend Data Flow](#backend-data-flow)
3. [Position Data Model](#position-data-model)
4. [Daily Action Item Contract](#daily-action-item-contract)
5. [Mechanical Rule Engine](#mechanical-rule-engine)
6. [Lifecycle Logging](#lifecycle-logging)
7. [Closed Trade Retention](#closed-trade-retention)
8. [API Endpoints](#api-endpoints)
9. [Frontend UI](#frontend-ui)
10. [Testing](#testing)
11. [Future Broker Integration](#future-broker-integration)

## Dashboard Placement

The frontend renders a new `Daily Action Items` section between the `Market` tape and `Open Positions`.

The section answers one question:

> For today, here are the positions that need action, why they need action, and what mechanical rule triggered the recommendation.

It shows all option positions, with action-required positions sorted before hold/no-change rows.

## Backend Data Flow

1. Tastytrade data is fetched in `/api/report` through the existing live report flow.
2. `buildPortfolioReport()` normalizes positions, strategy groupings, risk metrics, capital efficiency, stock holdings, and option-only portfolio metrics.
3. `attachDailyActionItemsToReport()` calls `buildDailyActionItems(report)`.
4. The resulting `dailyActionItems` object is attached to the report.
5. For live reports, `PositionLifecycleStore.record()` persists the latest lifecycle snapshot.
6. The frontend consumes `report.dailyActionItems` directly.

Core module:

```text
server/src/lib/optionsPositionManagement.js
```

## Position Data Model

Each managed option position is normalized from existing strategy-level rows in `report.tickers[*].positions[*]`.

Tracked fields include:

- `positionKey`
- `underlyingSymbol`
- `strategyType`
- `strategyLabel`
- `thesisLabel`
- `entryDate`
- `expirationDate`
- `dteAtEntry`
- `currentDte`
- `legs[]`
- `totalCreditDebit`
- `currentMarketValue`
- `unrealizedPnl`
- `realizedPnl`
- `plPctOfMaxProfit`
- `greeks.delta/theta/gamma/vega`
- `betaWeightedDelta`
- `probabilityOfProfit`
- `probabilityITM`
- `touchProbability`
- `buyingPowerUsed`
- `maxRisk`
- `notes`
- `managementHistory`

The service is deliberately report-driven. It does not call Tastytrade directly, which keeps it mockable and broker-agnostic.

## Daily Action Item Contract

`dailyActionItems` is attached to every report:

```json
{
  "version": "1.0.0",
  "generatedAt": "2026-03-20T15:00:00.000Z",
  "tradingDate": "2026-03-20",
  "objective": "For today...",
  "summary": {
    "total": 10,
    "actionRequired": 2,
    "hold": 8,
    "closeAt50Profit": 1,
    "manage21Dte": 1,
    "adjustTestedSide": 0,
    "reduceRisk": 0,
    "warnings": 0,
    "dataUnavailable": 0
  },
  "items": [],
  "actionItems": [],
  "holdItems": []
}
```

Each item contains:

- `symbol`
- `strategyType`
- `strategyLabel`
- `verdict`
- `verdictLabel`
- `status` (`GREEN`, `YELLOW`, `RED`, `GREY`)
- `urgency` (`NONE`, `INFO`, `SOON`, `NOW`)
- `ruleId`
- `reason`
- `recommendedAction`
- `triggeredRules[]`
- `premium`
- `pnl`
- `greeks`
- `probabilities`
- `risk`

## Mechanical Rule Engine

The rule engine applies deterministic Tastytrade-style management principles.

Rule priority:

1. `EXPIRED_OR_CLOSED`
2. `WARNING_RISK_LIMITS`
3. `LOSS_THRESHOLD_CREDIT_RECEIVED`
4. `PROFIT_50_PERCENT`
5. `MANAGE_21_DTE_45_DTE_ENTRY`
6. `TESTED_SIDE_STRANGLE_STRADDLE`
7. `HIGH_POSITION_DELTA`
8. `GAMMA_VS_THETA_DETERIORATION`
9. `DATA_UNAVAILABLE`
10. `NO_CHANGE_NEEDED`

Supported verdicts:

- `Hold`
- `Close at 50% profit`
- `Close/manage at 21 DTE for 45 DTE trades`
- `Adjust tested side`
- `Reduce risk`
- `Avoid action / no change needed`
- `Warning: position exceeds risk limits`
- `Data unavailable`
- `Expired/closed position`

Current rule thresholds:

- Close winners: profit captured >= 50% of opening credit / max profit.
- 21 DTE management: entry DTE between 35 and 60, current DTE <= 21.
- Tested side: touch probability >= 45% or max short strike delta >= 0.30 for strangle-like structures.
- High delta: absolute position delta >= 40.
- Concentration warning: position BPR share >= 18% of tracked option BPR.
- Near-expiry tested warning: DTE <= 7 and touch probability >= 45%.
- Loss threshold: unrealized loss >= opening credit received.
- Gamma/theta deterioration: DTE <= 14 and gamma risk rises relative to theta carry.

## Lifecycle Logging

Lifecycle state is persisted under:

```text
server/data/options-position-management/
```

Files:

```text
position_lifecycle.json
closed_trades.json
daily_snapshots/YYYY-MM-DD.json
```

Daily snapshots track:

- timestamp
- phase (`starting`, `intraday`, `closing`)
- underlying symbol
- strategy type
- option prices
- greeks
- DTE
- unrealized P/L
- P/L percent
- theta decay captured
- harvest percent
- verdict
- recommended action
- action taken
- reason for action
- triggering rule ID

The store writes the latest daily snapshot per position and maintains phase-specific snapshots when reports are generated during different parts of the day.

## Closed Trade Retention

If a previously tracked `positionKey` disappears from the open-position feed, it is moved from `open_trades` to `closed_trades` with:

- `closedAt`
- last known model fields
- management history
- close reason

This provides permanent closed-trade history for future performance analytics and rule feedback loops.

## API Endpoints

### `GET /api/report`

Returns the normal dashboard report plus:

```json
{
  "dailyActionItems": {},
  "position_management": {}
}
```

### `GET /api/position-management/history`

Returns current lifecycle state and closed trades:

```json
{
  "lifecycle": {},
  "closedTrades": {}
}
```

### `GET /api/position-management/daily-log?date=YYYY-MM-DD`

Returns daily snapshots for the requested trading date.

## Frontend UI

Frontend files:

```text
client/src/App.jsx
client/src/styles.css
```

The `Daily Action Items` section displays:

- positions count
- action-required count
- close 50% count
- 21 DTE management count
- adjust tested side count
- reduce-risk count
- warnings count

Each row shows:

- symbol
- strategy label
- verdict pill
- DTE
- P/L percent of max profit
- premium harvest percent
- BPR
- rule ID
- reason
- recommended action

## Testing

New tests live in:

```text
server/tests/optionsManagement.test.mjs
```

Covered cases:

- 50% profit target
- 21 DTE management for 45 DTE-style entries
- tested side adjustment
- high delta risk
- loss threshold
- expired/closed position handling
- lifecycle persistence and closed-trade retention

Run server tests:

```bash
cd server
npm test
```

## Future Broker Integration

The module is intentionally provider-agnostic. To plug in another broker later, produce the same report-level strategy rows and fields consumed by `buildDailyActionItems()`.

Recommended future provider interface:

```js
class BrokerPositionProvider {
  async getOpenPositions() {}
  async getQuotes(symbols) {}
  async getOptionGreeks(contracts) {}
  async getTradeHistory(accountNumber) {}
  async getBuyingPower(accountNumber) {}
}
```

The rule engine should continue to consume normalized report data, not broker-specific payloads.
