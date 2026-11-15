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
