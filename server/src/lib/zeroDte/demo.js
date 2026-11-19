import {
  DEFAULTS,
  scan,
  monitor,
  reconcileTicket,
  vixReentry,
  regime,
  signalKey,
} from "./engine.js";
import { summarize, settingsVersion } from "./research.js";
const start = Date.parse("2026-11-18T14:45:00Z");
const iso = (n) => new Date(n).toISOString();
export const DEMOS = [
  { id: "range", label: "Range morning / condor target" },
  { id: "tested", label: "Bullish spread / tested support and outage" },
  { id: "vix", label: "First winner / VIX shock and second idea" },
];
export function fixture(type = "range", now = start) {
  const chain = [
    { strike: 5980, type: "PUT", side: "SHORT" },
    { strike: 5975, type: "PUT", side: "LONG" },
    { strike: 6020, type: "CALL", side: "SHORT" },
    { strike: 6025, type: "CALL", side: "LONG" },
  ].map((l) => ({
    ...l,
    symbol: `SPXW ${l.type} ${l.strike}`,
    streamer: `DEMO-${l.type}-${l.strike}`,
    expiration: "2026-11-18",
    settlement: "PM",
    multiplier: 100,
  }));
  const quotes = Object.fromEntries(
    chain.map((l) => [
      l.symbol,
      {
        bid: l.side === "SHORT" ? (type === "range" ? 2.1 : 3.6) : 0.6,
        ask: l.side === "SHORT" ? (type === "range" ? 2.2 : 3.7) : 0.7,
        bidSize: 10,
        askSize: 10,
        bidAt: iso(now),
        askAt: iso(now),
        greekAt: iso(now),
        delta: (l.type === "PUT" ? -1 : 1) * (l.side === "SHORT" ? 0.16 : 0.1),
      },
    ]),
  );
  const snapshot = {
    sessionVerified: true,
    accountVerified: true,
    reconciled: true,
    eventsVerified: true,
    eventBlocked: false,
    netLiq: 55000,
    availableBp: 40000,
    optionsBpr: 0,
    portfolioCap: 0.8,
    feedLive: true,
    spot: type === "range" ? 6000 : type === "bear" ? 5988 : 6012,
    spotAt: iso(now),
    vix: 20,
    vixAt: iso(now),
    spy: {
      price: type === "range" ? 600 : type === "bear" ? 599 : 601,
      vwap: 600,
      at: iso(now),
    },
    bars:
      type === "range"
        ? [0, 1, 2].map((i) => ({
            open: 6000,
            high: 6005,
            low: 5995,
            close: 6000,
            at: now - (3 - i) * 300000,
          }))
        : [
            {
              open: 6000,
              high: 6005,
              low: 5995,
              close: type === "bear" ? 5990 : 6010,
              at: now - 300000,
            },
          ],
    chain,
    quotes,
    exitAt: Date.parse("2026-11-18T20:30:00Z"),
  };
  snapshot.confirmation = {
    key: signalKey(regime(snapshot)),
    since: now - 20000,
    at: iso(now),
  };
  return snapshot;
}
function fills(ticket, orderId, close = false, now = start, priceFactor = 1) {
  return ticket.legs.map((l, i) => {
    const credit = l.side === "SHORT" ? !close : close;
    const amount =
      (l.side === "SHORT" ? (ticket.legs.length === 4 ? 210 : 360) : 70) *
      priceFactor;
    return {
      id: `${orderId}-${i}`,
      symbol: l.symbol,
      "order-id": orderId,
      "transaction-type": "Trade",
      quantity: 1,
      action:
        l.side === "SHORT"
          ? close
            ? "Buy to Close"
            : "Sell to Open"
          : close
            ? "Sell to Close"
            : "Buy to Open",
      value: amount,
      "value-effect": credit ? "Credit" : "Debit",
      "net-value": credit ? amount - 1 : amount + 1,
      "net-value-effect": credit ? "Credit" : "Debit",
      "executed-at": iso(now),
    };
  });
}
export function demoState(id = "range", step = 0) {
  if (!DEMOS.some((d) => d.id === id)) throw new Error("Unknown demo scenario");
  step = Math.max(0, Math.min(7, Math.floor(Number(step) || 0)));
  let now =
      start + [0, 10000, 60000, 90000, 120000, 300000, 360000, 420000][step],
    s = fixture(id === "tested" ? "bull" : "range", now);
  const result = scan(
    fixture(id === "tested" ? "bull" : "range", start),
    start,
  );
  if (!result.ticket) throw new Error("Invalid deterministic demo fixture");
  const t = {
    ...result.ticket,
    id: "demo-1",
    status: "IDEA_READY",
    fees: 8,
    maxLoss: result.ticket.maxLoss + 8,
    validation: { status: "SIMULATED", at: iso(now) },
  };
  let reason = result.reason,
    status = "IDEA_READY",
    history = [],
    trades = [t],
    reentry;
  if (step >= 1) {
    t.orderId = "100";
    const opening = fills(t, "100", false, start + 10000);
    history = [...opening];
    reconcileTicket(
      t,
      history,
      t.legs.map((l) => ({ symbol: l.symbol, quantity: 1 })),
      now,
    );
  }
  if (id === "tested") {
    if (step >= 2) s.spot = 5996;
    if (step >= 3) s.spot = 5994;
    if (step === 4) s.quotes = {};
    if (step >= 5) {
      history.push(...fills(t, "101", true, start + 300000, 1.3));
      reconcileTicket(t, history, [], now);
      status = "CLOSED";
      reason =
        "Broker-adapter fixture confirms all closing fills and flat holdings. Loss retained; no reentry.";
    }
  } else if (step >= 2) {
    for (const l of t.legs) {
      s.quotes[l.symbol].ask = l.side === "SHORT" ? 1.4 : 0.7;
      s.quotes[l.symbol].bid = l.side === "SHORT" ? 1.3 : 0.4;
    }
    if (step >= 3) {
      history.push(...fills(t, "101", true, start + 90000, 0.7));
      reconcileTicket(t, history, [], now);
      status = "CLOSED";
      reason =
        "Profit-target exit confirmed by deterministic broker-adapter fills. Result remains until the next trading session.";
    }
  }
  if (!t.closedAt) {
    t.tracking = monitor(t, s, now);
    status = t.tracking.status;
    reason = t.tracking.reason;
  }
  if (id === "vix" && step >= 4) {
    const shock = Date.parse("2026-11-18T15:00:00Z");
    now = shock + (step - 4) * 5 * 60000;
    const vh = [
      { at: iso(shock - 240000), value: 20 },
      { at: iso(shock), value: 22.2 },
    ];
    for (let i = 1; i <= 15; i++) {
      const at = shock + i * 60000;
      if (at <= now) vh.push({ at: iso(at), value: 22.15 - i * 0.02 });
    }
    reentry = vixReentry({ trades: [t] }, vh, now);
    reason = reentry.reason;
    if (reentry.eligible) {
      s = fixture("bear", now);
      const candidate = scan(s, now);
      if (
        candidate.ticket &&
        Math.max(0, -t.realizedPnl) + candidate.ticket.maxLoss + 8 <=
          s.netLiq * DEFAULTS.dailyLossPct
      ) {
        const second = {
          ...candidate.ticket,
          id: "demo-2",
          status: "IDEA_READY",
          fees: 8,
          maxLoss: candidate.ticket.maxLoss + 8,
          validation: { status: "SIMULATED", at: iso(now) },
        };
        second.tracking = monitor(second, s, now);
        trades.push(second);
        status = "IDEA_READY";
        reason =
          "VIX shock stabilized; bearish structure qualifies a second call credit spread. First result retained. Maximum two entries; no third ticket.";
      }
    }
  }
  const closed = trades
    .filter((t) => t.closedAt)
    .map((t) => ({
      pnl: t.realizedPnl,
      costs: t.actualFees ?? null,
      closedAt: t.closedAt,
    }));
  return {
    mode: "demo",
    enabled: true,
    day: "2026-11-18",
    status,
    reason,
    trades,
    reentry,
    asOf: iso(now),
    market: { spot: s.spot, vix: s.vix, asOf: iso(now) },
    scenario: id,
    step,
    maxStep: 7,
    scenarios: DEMOS,
    verification: {
      session: true,
      account: true,
      reconciled: true,
      events: true,
      feed: s.feedLive,
    },
    orderSubmitted: false,
    disclaimer:
      "Fictional fixed fixtures, not historical trades. Production scanner, monitor, VIX gates, and fill reconciliation; no live orders or emails.",
    performance: {
      broker: summarize([]),
      paper: summarize(closed),
      cohorts: closed.length
        ? [
            {
              mode: "DEMO",
              strategy: t.strategy,
              target: t.target,
              version: settingsVersion(DEFAULTS),
              ...summarize(closed),
            },
          ]
        : [],
      note: "Fictional demo outcomes only. No historical or live performance is represented. Production journal keeps actual and paper cohorts separate.",
    },
  };
}
