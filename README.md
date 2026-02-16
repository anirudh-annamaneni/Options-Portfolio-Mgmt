# Tastytrade Options Portfolio Dashboard

React + Node dashboard for 45-DTE portfolio monitoring with your rule engine.

## What this does
- Pulls account balances + positions from Tastytrade API.
- Uses `/api-quote-tokens` to connect to live quote streaming and update risk state on ticks.
- Evaluates portfolio/ticker/position rules from `server/src/config/ruleset.json`.
- Returns a report JSON at `GET /api/report`.
- Streams live report updates via Server-Sent Events at `GET /api/stream/report`.
- Displays status, alerts, recommendations, and per-ticker position risk in a React dashboard.
- Adds margin feasibility checks for action queue items via margin requirements + dry-run endpoints.
- Adds event-risk enrichment from earnings/dividend corporate events.
- Adds market-session awareness with deferred actions outside session.
- Adds watchlist/quote-alert workflow endpoints for monitor-set sync and alert promotion.

## Credentials
The backend reads credentials from your existing repo file by default:
- `/Users/poojanarayanan/Documents/TastyTrade/.env`

No credentials are printed in logs or hard-coded in this project.

## Run
1. Backend:
   ```bash
   cd /Users/poojanarayanan/Documents/GitHub/Options-Portfolio-Mgmt/server
   npm install
   npm run dev
   ```
2. Frontend:
   ```bash
   cd /Users/poojanarayanan/Documents/GitHub/Options-Portfolio-Mgmt/client
   npm install
   npm run dev
   ```
3. Open `http://localhost:5173`.

## Notes
- If API auth fails, the backend serves the last good report or sample report and includes an `error` field.
- You can override credentials by setting env vars in `server/.env` (see `server/.env.example`).
- Dashboard header now shows `Data source: LIVE` or `Data source: FALLBACK`.
- Dashboard subscribes to tick stream and refreshes automatically on quote updates; 1-minute polling remains as fallback safety.

## New API routes
- `GET /api/stream/report`: SSE stream of live report updates on quote ticks.
- `GET /api/watchlists`: Fetch user and public watchlists.
- `GET /api/quote-alerts`: Fetch quote alerts.
- `POST /api/monitor-set/sync`: Sync PREPARE/ACT_NOW symbols into monitor watchlist.
- `POST /api/quote-alerts/promote`: Promote risk symbols into broker-native quote alerts.

## Live data troubleshooting
If you see fallback data, check these:
- Start backend first and verify `http://localhost:8787/api/health` is reachable.
- Check `http://localhost:8787/api/debug/connection` for the latest error.
- Ensure `TT_SOURCE_ENV_FILE` points to a valid `.env` with:
  - `TT_CLIENT_ID`
  - `TT_CLIENT_SECRET`
  - `TT_ACCOUNT_NUMBER`
  - `TT_REFRESH_TOKEN` (recommended) or `TT_ACCESS_TOKEN`
- Confirm the OAuth grant has account-read scopes and is not stale.

## Architecture diagram
- PNG: `/Users/poojanarayanan/Documents/GitHub/Options-Portfolio-Mgmt/docs/architecture.png`
