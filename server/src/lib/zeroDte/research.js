import { createHash } from "node:crypto";
export const settingsVersion = (config) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "SPX_RULES_V2",
        Object.entries(config).sort(([a], [b]) => a.localeCompare(b)),
      ]),
    )
    .digest("hex")
    .slice(0, 12);
export function summarize(rows) {
  const ordered = rows
    .filter((r) => Number.isFinite(r.pnl))
    .sort((a, b) => a.closedAt.localeCompare(b.closedAt));
  const wins = ordered.filter((r) => r.pnl > 0),
    losses = ordered.filter((r) => r.pnl < 0),
    sum = ordered.reduce((n, r) => n + r.pnl, 0);
  let equity = 0,
    peak = 0,
    drawdown = 0;
  for (const r of ordered) {
    equity += r.pnl;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
  }
  return {
    count: ordered.length,
    netExpectancy: ordered.length ? sum / ordered.length : null,
    averageWin: wins.length
      ? wins.reduce((n, r) => n + r.pnl, 0) / wins.length
      : null,
    averageLoss: losses.length
      ? losses.reduce((n, r) => n + r.pnl, 0) / losses.length
      : null,
    maxDrawdown: ordered.length ? drawdown : null,
    executionCosts:
      ordered.length && ordered.every((r) => Number.isFinite(r.costs))
        ? ordered.reduce((n, r) => n + r.costs, 0)
        : null,
    evidence:
      ordered.length < 30
        ? "Insufficient observations; settings are unvalidated."
        : "Forward observations available; this does not establish a durable edge.",
  };
}
export class ResearchJournal {
  constructor(db) {
    this.db = db;
    db.exec(
      "CREATE TABLE IF NOT EXISTS spx_opportunities(account TEXT, event_key TEXT, at TEXT, payload TEXT NOT NULL, PRIMARY KEY(account,event_key)); CREATE TABLE IF NOT EXISTS spx_outcomes(account TEXT, trade_key TEXT, payload TEXT NOT NULL, PRIMARY KEY(account,trade_key));",
    );
  }
  opportunity(account, snapshot, result, config, now, stage = "SCAN") {
    const at = new Date(now).toISOString(),
      version = settingsVersion(config);
    const key = JSON.stringify([
      Math.floor(now / 300000),
      stage,
      result.status,
      snapshot.confirmation?.key || null,
      version,
      stage === "PREFLIGHT" && result.ticket ? result.ticket.createdAt : null,
    ]);
    const payload = {
      at,
      stage,
      status: result.status,
      reason: result.reason,
      version,
      settings: { ...config },
      evaluation: "FORWARD_OBSERVATION",
      inputs: {
        spot: snapshot.spot,
        vix: snapshot.vix,
        spy: snapshot.spy,
        bars: snapshot.bars,
        confirmation: snapshot.confirmation,
        netLiq: snapshot.netLiq,
        availableBp: snapshot.availableBp,
        optionsBpr: snapshot.optionsBpr,
      },
      ticket: result.ticket || null,
    };
    this.db
      .prepare("INSERT OR IGNORE INTO spx_opportunities VALUES (?,?,?,?)")
      .run(account, key, at, JSON.stringify(payload));
  }
  outcomes(account, trades) {
    for (const t of trades) {
      if (!t.closedAt || !Number.isFinite(t.realizedPnl)) continue;
      const mode = t.paper ? "PAPER" : "BROKER";
      const key = JSON.stringify([mode, t.orderId || t.id, t.openedAt]);
      const row = {
        mode,
        strategy: t.strategy,
        target: t.target,
        version: t.settingsVersion || "LEGACY_UNVERSIONED",
        settings: t.settings || null,
        pnl: t.realizedPnl,
        costs: t.paper
          ? Number.isFinite(t.slippageAllowance)
            ? t.fees + t.slippageAllowance
            : null
          : (t.actualFees ?? null),
        closedAt: t.closedAt,
        openedAt: t.openedAt,
        exitReason: t.exitReason,
        openingCredit: t.openingCredit,
        closingDebit: t.closingDebit ?? null,
        entryDeviation: t.entryDeviation || false,
      };
      this.db
        .prepare(
          "INSERT INTO spx_outcomes VALUES (?,?,?) ON CONFLICT(account,trade_key) DO UPDATE SET payload=excluded.payload",
        )
        .run(account, key, JSON.stringify(row));
    }
  }
  report(account) {
    const rows = this.db
      .prepare("SELECT payload FROM spx_outcomes WHERE account=?")
      .all(account)
      .map((r) => JSON.parse(r.payload));
    const cohorts = new Map();
    for (const row of rows) {
      const key = JSON.stringify([
        row.mode,
        row.strategy,
        row.target,
        row.version,
      ]);
      if (!cohorts.has(key)) cohorts.set(key, []);
      cohorts.get(key).push(row);
    }
    return {
      broker: summarize(rows.filter((r) => r.mode === "BROKER")),
      paper: summarize(rows.filter((r) => r.mode === "PAPER")),
      cohorts: [...cohorts.values()].map((group) => ({
        mode: group[0].mode,
        strategy: group[0].strategy,
        target: group[0].target,
        version: group[0].version,
        ...summarize(group),
      })),
      opportunityCount: this.db
        .prepare("SELECT COUNT(*) AS n FROM spx_opportunities WHERE account=?")
        .get(account).n,
      note: "Broker-confirmed and simulated outcomes are separate. Only forward observations at the recorded settings version; no hypothetical 20%/25% results or profitability guarantees.",
    };
  }
}
