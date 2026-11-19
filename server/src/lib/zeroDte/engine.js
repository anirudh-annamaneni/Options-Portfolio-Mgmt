import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DEFAULTS = Object.freeze({
  target: 0.25,
  width: 5,
  delta: 0.16,
  minDelta: 0.1,
  maxDelta: 0.2,
  riskPct: 0.005,
  dailyLossPct: 0.01,
  maxSpread: 0.4,
  quoteMs: 10000,
  greekMs: 60000,
  ticketMs: 30000,
  slippage: 10,
  momentum: 0.0005,
  rangePct: 0.003,
  vixPoints: 2,
  vixPct: 0.1,
  confirmationMs: 15000,
});
export const number = (v) =>
  v === null || v === undefined || v === ""
    ? null
    : Number.isFinite(Number(v))
      ? Number(v)
      : null;
export const recent = (at, now, ms) =>
  Number.isFinite(Date.parse(at)) &&
  now - Date.parse(at) >= -1000 &&
  now - Date.parse(at) <= ms;
export function clock(now) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(now))
      .map((x) => [x.type, x.value]),
  );
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minute: Number(p.hour) * 60 + Number(p.minute),
  };
}
export class DeskStore {
  constructor(filename) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS spx_sessions (account TEXT, day TEXT, payload TEXT NOT NULL, PRIMARY KEY(account,day));",
    );
  }
  read(account, day) {
    const row = this.db
      .prepare("SELECT payload FROM spx_sessions WHERE account=? AND day=?")
      .get(account, day);
    return row
      ? JSON.parse(row.payload)
      : {
          day,
          trades: [],
          events: [],
          status: "OBSERVING",
          reason: "Waiting for verified market observations.",
        };
  }
  latest(account) {
    const row = this.db
      .prepare(
        "SELECT payload FROM spx_sessions WHERE account=? ORDER BY day DESC LIMIT 1",
      )
      .get(account);
    return row ? JSON.parse(row.payload) : null;
  }
  write(account, state) {
    this.db
      .prepare(
        "INSERT INTO spx_sessions VALUES (?,?,?) ON CONFLICT(account,day) DO UPDATE SET payload=excluded.payload",
      )
      .run(account, state.day, JSON.stringify(state));
  }
  close() {
    this.db.close();
  }
}

export function normalizeChain(rows, day) {
  return rows
    .filter(
      (r) =>
        r["expiration-date"] === day &&
        r["root-symbol"] === "SPXW" &&
        String(r["settlement-type"]).toUpperCase() === "PM" &&
        number(r.multiplier ?? r["shares-per-contract"]) === 100 &&
        r.active === true &&
        r["is-closing-only"] === false &&
        r["exercise-style"] === "European",
    )
    .map((r) => ({
      symbol: r.symbol,
      streamer: r["streamer-symbol"],
      strike: number(r["strike-price"]),
      type: String(r["option-type"]).toUpperCase(),
      multiplier: 100,
      expiration: day,
      settlement: "PM",
    }))
    .filter(
      (r) =>
        r.symbol &&
        r.streamer &&
        r.strike > 0 &&
        ["P", "C", "PUT", "CALL"].includes(r.type),
    )
    .map((r) => ({ ...r, type: r.type.startsWith("P") ? "PUT" : "CALL" }));
}
export function regime(snapshot, config = DEFAULTS) {
  const bars = snapshot.bars || [];
  if (bars.length < 1 || !snapshot.spy || !(snapshot.spy.vwap > 0))
    return {
      type: "WAIT",
      reason:
        "A completed SPX five-minute bar and SPY session VWAP are required.",
    };
  const first = bars[0],
    last = bars.at(-1),
    spot = snapshot.spot;
  if (
    spot > first.high &&
    last.close > last.open &&
    (spot - first.open) / first.open >= config.momentum &&
    snapshot.spy.price > snapshot.spy.vwap
  )
    return {
      type: "PUT_CREDIT_SPREAD",
      lower: first.low,
      upper: null,
      reason: `SPX ${spot.toFixed(2)} is above its opening five-minute high ${first.high.toFixed(2)} with positive momentum; SPY is above its volume-weighted session price.`,
      invalidation: first.low,
    };
  if (
    spot < first.low &&
    last.close < last.open &&
    (first.open - spot) / first.open >= config.momentum &&
    snapshot.spy.price < snapshot.spy.vwap
  )
    return {
      type: "CALL_CREDIT_SPREAD",
      lower: null,
      upper: first.high,
      reason: `SPX ${spot.toFixed(2)} is below its opening five-minute low ${first.low.toFixed(2)} with negative momentum; SPY is below its volume-weighted session price.`,
      invalidation: first.high,
    };
  const high = Math.max(...bars.map((b) => b.high)),
    low = Math.min(...bars.map((b) => b.low));
  if (
    bars.length >= 3 &&
    spot > low &&
    spot < high &&
    (high - low) / spot <= config.rangePct &&
    Math.abs(last.close - first.open) / first.open < config.momentum &&
    Math.abs(snapshot.spy.price / snapshot.spy.vwap - 1) < config.momentum
  )
    return {
      type: "IRON_CONDOR",
      lower: low,
      upper: high,
      reason: `Three or more completed SPX bars remain in a ${(high - low).toFixed(2)}-point range with limited net momentum; SPY is near VWAP.`,
    };
  return {
    type: "WAIT",
    reason:
      "Direction and range checks are not yet aligned. No trade is forced.",
  };
}
export function quoteValid(q, now, config = DEFAULTS, greeks = true) {
  return (
    q &&
    number(q.bid) !== null &&
    number(q.ask) !== null &&
    q.bid >= 0 &&
    q.ask > q.bid &&
    q.ask - q.bid <= config.maxSpread &&
    q.bidSize >= 1 &&
    q.askSize >= 1 &&
    !q.halted &&
    recent(q.bidAt, now, config.quoteMs) &&
    recent(q.askAt, now, config.quoteMs) &&
    (!greeks ||
      (number(q.delta) !== null &&
        Math.abs(q.delta) > 0 &&
        recent(q.greekAt, now, config.greekMs)))
  );
}
export function readiness(s, now) {
  if (!s || !s.sessionVerified || !s.accountVerified || !s.reconciled)
    return "Session, account, or ledger reconciliation is not verified.";
  if (
    !(s.netLiq > 0) ||
    !(s.availableBp > 0) ||
    !(s.portfolioCap > 0) ||
    number(s.optionsBpr) === null ||
    s.optionsBpr < 0
  )
    return "Verified account equity, buying power, options exposure, and risk cap are required.";
  if (!s.eventsVerified || s.eventBlocked)
    return "Economic calendar is unverified or an event blackout is active.";
  if (
    !s.feedLive ||
    !recent(s.spotAt, now, 10000) ||
    !(s.spot > 0) ||
    !recent(s.vixAt, now, 10000) ||
    !(s.vix > 0) ||
    !recent(s.spy?.at, now, 10000)
  )
    return "Fresh SPX, SPY, and VIX observations are required.";
  if (clock(now).minute < 575)
    return "Observing the first completed five-minute bar.";
  return null;
}
export function scan(s, now, config = DEFAULTS) {
  const blocked = readiness(s, now);
  if (blocked) return { status: "DATA_UNAVAILABLE", reason: blocked };
  const r = regime(s, config);
  if (r.type === "WAIT") return { status: "OBSERVING", reason: r.reason };
  if (
    !s.confirmation ||
    s.confirmation.key !== signalKey(r) ||
    !recent(s.confirmation.at, now, 10000) ||
    now - s.confirmation.since < config.confirmationMs
  )
    return {
      status: "OBSERVING",
      reason:
        "Waiting for the directional/range signal to remain valid for the confirmation period.",
    };
  const chain = s.chain || [],
    quotes = s.quotes || {};
  const makeSide = (type) =>
    chain
      .filter(
        (l) =>
          l.type === type &&
          (type === "PUT"
            ? l.strike < Math.min(s.spot, r.lower ?? s.spot)
            : l.strike > Math.max(s.spot, r.upper ?? s.spot)),
      )
      .filter(
        (l) =>
          quoteValid(quotes[l.symbol], now, config) &&
          Math.abs(quotes[l.symbol].delta) >= config.minDelta &&
          Math.abs(quotes[l.symbol].delta) <= config.maxDelta,
      )
      .sort(
        (a, b) =>
          Math.abs(Math.abs(quotes[a.symbol].delta) - config.delta) -
            Math.abs(Math.abs(quotes[b.symbol].delta) - config.delta) ||
          a.strike - b.strike,
      )
      .flatMap((short) => {
        const long = chain.find(
          (l) =>
            l.type === type &&
            l.expiration === short.expiration &&
            l.strike ===
              short.strike + (type === "PUT" ? -config.width : config.width),
        );
        return long && quoteValid(quotes[long.symbol], now, config)
          ? [
              [
                { ...short, side: "SHORT" },
                { ...long, side: "LONG" },
              ],
            ]
          : [];
      });
  const puts = r.type === "CALL_CREDIT_SPREAD" ? [[]] : makeSide("PUT");
  const calls = r.type === "PUT_CREDIT_SPREAD" ? [[]] : makeSide("CALL");
  for (const put of puts)
    for (const call of calls) {
      const legs = [...put, ...call];
      const credit =
        Math.floor(
          legs.reduce(
            (n, l) =>
              n +
              (l.side === "SHORT"
                ? quotes[l.symbol].bid
                : -quotes[l.symbol].ask),
            0,
          ) *
            100 +
            1e-7,
        ) / 100;
      const maxLoss = (config.width - credit) * 100;
      if (
        !(credit > 0 && credit < config.width) ||
        maxLoss > s.netLiq * config.riskPct ||
        maxLoss > s.availableBp ||
        s.optionsBpr + maxLoss > s.netLiq * s.portfolioCap
      )
        continue;
      return {
        status: "CANDIDATE",
        reason: r.reason,
        ticket: {
          strategy: r.type,
          legs,
          credit,
          quantity: 1,
          maxLoss,
          lower: r.lower,
          upper: r.upper,
          reason: r.reason,
          strikeReason: `Short legs target absolute delta ${config.delta}; protected by fixed ${config.width}-point wings beyond observed structure.`,
          target: config.target,
          stopDebit: credit * 2,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + config.ticketMs).toISOString(),
          entrySpot: s.spot,
          orderSubmitted: false,
        },
      };
    }
  return {
    status: "NO_TRADE",
    reason:
      "No delta-qualified, liquid package fits structural risk, support/resistance, and buying-power limits.",
  };
}
export const signalKey = (r) =>
  JSON.stringify([r.type, r.lower ?? null, r.upper ?? null]);
export function confirmSignal(prior, r, now) {
  if (r.type === "WAIT") return null;
  const key = signalKey(r),
    continuous = prior?.key === key && recent(prior.at, now, 15000);
  return {
    key,
    since: continuous ? prior.since : now,
    at: new Date(now).toISOString(),
  };
}
// Presentation of existing plan constraints, not a probability or a new exit rule.
export function planGauge(ticket, spot, debit) {
  const entry = ticket.openingCredit ?? ticket.credit;
  if (
    !(ticket.entrySpot > 0) ||
    !(entry > 0) ||
    number(spot) === null ||
    number(debit) === null
  )
    return null;
  const constraints = [];
  for (const [side, boundary] of [
    ["lower", ticket.lower],
    ["upper", ticket.upper],
  ]) {
    if (number(boundary) === null) continue;
    const distance =
      side === "lower"
        ? ticket.entrySpot - boundary
        : boundary - ticket.entrySpot;
    if (!(distance > 0)) return null;
    const movement =
      side === "lower" ? ticket.entrySpot - spot : spot - ticket.entrySpot;
    const utilization = Math.max(0, movement / distance);
    const breached = side === "lower" ? spot <= boundary : spot >= boundary;
    constraints.push({
      source: `${side}_invalidation`,
      utilization,
      reason: breached
        ? `SPX ${spot.toFixed(2)} is ${side === "lower" ? "below" : "above"} your ${boundary.toFixed(2)} entry boundary.`
        : `SPX ${spot.toFixed(2)} is ${Math.abs(spot - boundary).toFixed(2)} points from your ${boundary.toFixed(2)} entry boundary.`,
    });
  }
  constraints.push({
    source: "loss_trigger",
    utilization: Math.max(0, (debit - entry) / entry),
    reason: `Estimated closing debit is $${(debit * 100).toFixed(2)} against your $${(entry * 200).toFixed(2)} loss trigger.`,
  });
  constraints.sort((a, b) => b.utilization - a.utilization);
  const controlling = constraints[0],
    value = Math.min(1, controlling.utilization);
  return {
    value,
    utilization: controlling.utilization,
    tone: value >= 1 ? "bad" : value >= 0.7 ? "warn" : "good",
    label:
      value >= 1
        ? "Plan breached"
        : value >= 0.7
          ? "Approaching limit"
          : "On plan",
    reason: controlling.reason,
    source: controlling.source,
    constraints,
    description:
      "Most-used price-invalidation or loss-trigger allowance. Not a win probability. Profit targets are separate.",
  };
}
export function monitor(ticket, snapshot, now, config = DEFAULTS) {
  const underlyingFresh =
    snapshot.feedLive &&
    snapshot.spot > 0 &&
    recent(snapshot.spotAt, now, config.quoteMs);
  const breached =
    underlyingFresh &&
    ((ticket.lower != null && snapshot.spot <= ticket.lower) ||
      (ticket.upper != null && snapshot.spot >= ticket.upper));
  const riskContext = breached
    ? {
        rule: "THESIS_INVALIDATED",
        reason: `Boundary breached: SPX ${snapshot.spot.toFixed(2)} crossed your ${(ticket.lower != null && snapshot.spot <= ticket.lower ? ticket.lower : ticket.upper).toFixed(2)} entry boundary.`,
      }
    : now >= snapshot.exitAt
      ? {
          rule: "TIME_EXIT",
          reason: "The stored time-exit deadline has arrived.",
        }
      : null;
  const unavailable = (reason) => ({
    status: "DATA_UNAVAILABLE",
    tone: "neutral",
    reason,
    riskContext,
    underlyingFresh,
    exitPricingAvailable: false,
    asOf: new Date(now).toISOString(),
  });
  if (!underlyingFresh)
    return unavailable(
      "Fresh SPX data is unavailable. Open exposure remains unconfirmed; verify broker data.",
    );
  // Exit monitoring must not inherit entry spread-width or Greek filters.
  const exitQuotes = ticket.legs.every((l) => {
    const q = snapshot.quotes?.[l.symbol];
    return (
      q &&
      number(q.bid) !== null &&
      number(q.ask) !== null &&
      q.bid >= 0 &&
      q.ask >= q.bid &&
      q.ask > 0 &&
      !q.halted &&
      (l.side === "SHORT" ? q.askSize : q.bidSize) >= 1 &&
      recent(q.bidAt, now, config.quoteMs) &&
      recent(q.askAt, now, config.quoteMs)
    );
  });
  if (!exitQuotes)
    return unavailable(
      riskContext
        ? `${riskContext.reason} Exit pricing unavailable; refresh quotes before making a trade decision.`
        : "Exit pricing unavailable. Fresh, uncrossed quotes with displayed size are required; exposure remains open.",
    );
  const debit = ticket.legs.reduce(
    (n, l) =>
      n +
      (l.side === "SHORT"
        ? snapshot.quotes[l.symbol].ask
        : -snapshot.quotes[l.symbol].bid),
    0,
  );
  if (!Number.isFinite(debit) || debit < 0)
    return unavailable(
      "Package pricing is inconsistent; verify broker quotes before acting.",
    );
  const entry = ticket.openingCredit ?? ticket.credit;
  const shortDistance = Math.min(
    ...ticket.legs
      .filter((l) => l.side === "SHORT")
      .map((l) => Math.abs(snapshot.spot - l.strike)),
  );
  const boundaryDistance = Math.min(
    ...[ticket.lower, ticket.upper]
      .filter((v) => v !== null)
      .map((v) => Math.abs(snapshot.spot - v)),
  );
  const trigger =
    debit >= entry * 2
      ? "LOSS_TRIGGER"
      : breached
        ? "THESIS_INVALIDATED"
        : now >= snapshot.exitAt
          ? "TIME_EXIT"
          : debit <= entry * (1 - ticket.target)
            ? "PROFIT_TARGET"
            : null;
  const filled = Boolean(ticket.openedAt);
  return {
    status: filled && trigger ? "EXIT_REVIEW" : filled ? "OPEN" : "IDEA_READY",
    tone: breached
      ? "bad"
      : Math.min(shortDistance, boundaryDistance) <= config.width
        ? "warn"
        : "good",
    reason: trigger
      ? `${trigger.replaceAll("_", " ")}${filled ? " reached; review a package close. No order submitted." : " invalidates this unfilled idea."}`
      : Math.min(shortDistance, boundaryDistance) <= config.width
        ? `${Math.min(shortDistance, boundaryDistance).toFixed(2)} points from the nearest short strike or plan boundary. Monitor; no exit rule has triggered.`
        : "Configured price boundaries remain intact; this is not a guarantee of profit.",
    trigger,
    debit,
    captured: (entry - debit) / entry,
    estimatedPnl: filled ? (entry - debit) * 100 : null,
    spot: snapshot.spot,
    planGauge: planGauge(ticket, snapshot.spot, debit),
    underlyingFresh: true,
    exitPricingAvailable: true,
    riskContext,
    asOf: new Date(now).toISOString(),
  };
}
export function vixReentry(state, history, now, config = DEFAULTS) {
  const first = state.trades[0],
    minute = clock(now).minute;
  if (
    !first?.closedAt ||
    first.exitReason !== "PROFIT_TARGET" ||
    !(first.realizedPnl > 0) ||
    state.trades.length !== 1 ||
    minute < 570 ||
    minute > 690
  )
    return {
      eligible: false,
      reason:
        "Second entry requires one confirmed profitable target exit before 11:30 ET.",
    };
  const points = history.filter((p) => recent(p.at, now, 20 * 60000));
  let shock = null;
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const base = points
      .slice(0, i)
      .filter(
        (b) =>
          Date.parse(p.at) - Date.parse(b.at) <= 300000 &&
          Date.parse(p.at) > Date.parse(b.at),
      )
      .sort((a, b) => a.value - b.value)[0];
    if (
      base &&
      Date.parse(p.at) >= Date.parse(first.closedAt) &&
      p.value - base.value >= config.vixPoints &&
      p.value / base.value - 1 >= config.vixPct
    ) {
      shock = p;
      break;
    }
  }
  if (!shock)
    return {
      eligible: false,
      reason:
        "No qualifying VIX rise of both 10% and 2 points within five minutes.",
    };
  const boundary = Math.ceil(Date.parse(shock.at) / 300000) * 300000;
  const windows = [
    points.filter(
      (p) =>
        Date.parse(p.at) >= boundary && Date.parse(p.at) < boundary + 300000,
    ),
    points.filter(
      (p) =>
        Date.parse(p.at) >= boundary + 300000 &&
        Date.parse(p.at) < boundary + 600000,
    ),
  ];
  if (
    now < boundary + 600000 ||
    windows.some(
      (w) =>
        w.length < 2 || Date.parse(w.at(-1).at) - Date.parse(w[0].at) < 240000,
    )
  )
    return {
      eligible: false,
      reason:
        "VIX shock detected. Waiting for two fully observed five-minute confirmation bars.",
      shockAt: shock.at,
    };
  if (
    Math.max(...windows[1].map((p) => p.value)) >
    Math.max(...windows[0].map((p) => p.value))
  )
    return {
      eligible: false,
      reason: "VIX is still making new highs; no second entry.",
      shockAt: shock.at,
    };
  return {
    eligible: true,
    reason:
      "VIX shock stabilized across two observed five-minute bars; all entry checks must pass again.",
    shockAt: shock.at,
  };
}

// Only exact, single-unit, broker-filled packages qualify; disappearance alone never closes a trade.
export function reconcileTicket(ticket, transactions, positions, now) {
  const fills = transactions.filter(
    (t) =>
      String(t["order-id"]) === String(ticket.orderId) &&
      t["transaction-type"] === "Trade",
  );
  if (
    fills.some(
      (t) => t["reverses-id"] || !Number.isFinite(Date.parse(t["executed-at"])),
    )
  )
    throw new Error("Reversed or undated fills require manual reconciliation");
  const total = (rows, action) =>
    ticket.legs.every(
      (l) =>
        rows
          .filter(
            (t) =>
              t.symbol === l.symbol &&
              t.action ===
                (l.side === "SHORT"
                  ? action === "open"
                    ? "Sell to Open"
                    : "Buy to Close"
                  : action === "open"
                    ? "Buy to Open"
                    : "Sell to Close"),
          )
          .reduce((n, t) => n + (number(t.quantity) || 0), 0) === 1,
    );
  const cash = (rows) =>
    rows.reduce((sum, t) => {
      const n = number(t["net-value"]);
      if (n === null || !["Credit", "Debit"].includes(t["net-value-effect"]))
        throw new Error("Broker net cash including fees is unavailable");
      return sum + (t["net-value-effect"] === "Credit" ? n : -n);
    }, 0);
  const gross = (rows) =>
    rows.reduce((sum, t) => {
      const n = number(t.value);
      if (n === null || !["Credit", "Debit"].includes(t["value-effect"]))
        throw new Error("Broker gross fill value is unavailable");
      return sum + (t["value-effect"] === "Credit" ? n : -n);
    }, 0);
  if (!ticket.openedAt && total(fills, "open")) {
    ticket.openingCredit = gross(fills) / 100;
    if (!(ticket.openingCredit > 0))
      throw new Error("Expected net credit opening fills");
    ticket.openNet = cash(fills);
    ticket.openedAt = fills
      .map((t) => t["executed-at"])
      .sort()
      .at(-1);
    ticket.status = "OPEN";
  }
  if (!ticket.openedAt || ticket.closedAt) return ticket;
  const closes = transactions.filter(
    (t) =>
      ticket.legs.some((l) => l.symbol === t.symbol) &&
      Date.parse(t["executed-at"]) >= Date.parse(ticket.openedAt) &&
      t["transaction-type"] === "Trade" &&
      /to Close$/.test(t.action),
  );
  const flat = ticket.legs.every(
    (l) =>
      !positions.some((p) => p.symbol === l.symbol && number(p.quantity) !== 0),
  );
  if (total(closes, "close") && flat) {
    const closeGross = -gross(closes);
    ticket.closedAt = closes
      .map((t) => t["executed-at"])
      .sort()
      .at(-1);
    ticket.realizedPnl = ticket.openNet + cash(closes);
    ticket.closingDebit = closeGross / 100;
    ticket.actualFees =
      ticket.openingCredit * 100 - closeGross - ticket.realizedPnl;
    ticket.realizedCapture =
      (ticket.openingCredit * 100 - closeGross) / (ticket.openingCredit * 100);
    ticket.exitReason =
      closeGross <= ticket.openingCredit * 100 * (1 - ticket.target) + 0.001
        ? "PROFIT_TARGET"
        : ticket.tracking?.trigger || "BROKER_CONFIRMED_CLOSE";
    ticket.status = "CLOSED";
    ticket.confirmedAt = new Date(now).toISOString();
  }
  return ticket;
}
