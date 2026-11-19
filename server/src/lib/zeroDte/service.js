import fs from "node:fs";
import { LiveQuoteStream } from "../liveQuoteStream.js";
import {
  DEFAULTS,
  DeskStore,
  clock,
  number,
  recent,
  normalizeChain,
  scan,
  monitor,
  vixReentry,
  reconcileTicket,
  regime,
  confirmSignal,
} from "./engine.js";
import { ResearchJournal, settingsVersion } from "./research.js";

const iso = (n) => new Date(n).toISOString();
export const SCANNER_FIELDS = {
  Quote: [
    "eventType",
    "eventSymbol",
    "bidPrice",
    "askPrice",
    "bidSize",
    "askSize",
    "bidTime",
    "askTime",
  ],
  Trade: ["eventType", "eventSymbol", "price", "time", "size"],
  Summary: ["eventType", "eventSymbol", "prevDayClosePrice", "dayClosePrice"],
  Greeks: [
    "eventType",
    "eventSymbol",
    "volatility",
    "delta",
    "gamma",
    "theta",
    "rho",
    "vega",
    "time",
  ],
};
export function eventStatus(filename, day, now) {
  try {
    const file = JSON.parse(fs.readFileSync(filename, "utf8")),
      entry = file.sessions?.[day];
    if (
      !entry ||
      entry.verified !== true ||
      !recent(entry.verifiedAt, now, 86400000) ||
      !Array.isArray(entry.blackouts)
    )
      return { eventsVerified: false, eventBlocked: true };
    if (
      entry.blackouts.some(
        (b) =>
          !Number.isFinite(Date.parse(b.from)) ||
          !Number.isFinite(Date.parse(b.to)) ||
          Date.parse(b.to) <= Date.parse(b.from),
      )
    )
      return { eventsVerified: false, eventBlocked: true };
    return {
      eventsVerified: true,
      eventBlocked: entry.blackouts.some(
        (b) => now >= Date.parse(b.from) && now <= Date.parse(b.to),
      ),
    };
  } catch {
    return { eventsVerified: false, eventBlocked: true };
  }
}
export function sessionWindow(session, now) {
  const open = Date.parse(session?.["open-at"]),
    close = Date.parse(session?.["close-at"]);
  const valid =
    Number.isFinite(open) &&
    Number.isFinite(close) &&
    close > open &&
    clock(open).date === clock(now).date &&
    clock(open).minute === 570;
  return {
    sessionVerified: valid && now >= open && now < close,
    open,
    close,
    exitAt: close - 30 * 60000,
  };
}
export async function validateTicket(
  client,
  ticket,
  snapshot,
  now,
  config = DEFAULTS,
  revalidate = null,
) {
  const started = Date.now();
  if (Date.parse(ticket.expiresAt) < now)
    throw new Error("Ticket expired. Refresh the scan.");
  if (
    !ticket.legs.every(
      (l) =>
        l.expiration === clock(now).date &&
        l.settlement === "PM" &&
        l.multiplier === 100,
    )
  )
    throw new Error(
      "Verified same-day PM-settled standard contracts required.",
    );
  const payload = {
    "time-in-force": "Day",
    "order-type": "Limit",
    price: ticket.credit.toFixed(2),
    "price-effect": "Credit",
    legs: ticket.legs.map((l) => ({
      symbol: l.symbol,
      "instrument-type": "Equity Option",
      quantity: 1,
      action: l.side === "SHORT" ? "Sell to Open" : "Buy to Open",
    })),
  };
  const order = await client.dryRunOrder(payload);
  const margin = await client.dryRunMargin({
    ...payload,
    "account-number": snapshot.account,
    "underlying-symbol": "SPX",
    "underlying-instrument-type": "Equity",
  });
  const fees = number(order?.["fee-calculation"]?.["total-fees"]);
  const bp = number(margin?.["change-in-buying-power"]);
  const effect = margin?.["change-in-buying-power-effect"];
  if (
    !order?.order ||
    order.errors?.length ||
    margin?.errors?.length ||
    !margin ||
    fees === null ||
    fees < 0 ||
    bp === null ||
    !["Credit", "Debit"].includes(effect)
  )
    throw new Error(
      "Broker preview is incomplete or rejected; fees and buying-power change must be present.",
    );
  // Opening fees are confirmed by dry-run; exit fees/slippage remain explicit conservative allowances.
  const roundTripFees = fees * 2,
    risk = Math.round((ticket.maxLoss + roundTripFees) * 100) / 100;
  if (
    risk > snapshot.netLiq * config.riskPct ||
    risk > snapshot.availableBp ||
    snapshot.optionsBpr +
      Math.max(risk, effect === "Debit" ? Math.abs(bp) : 0) >
      snapshot.netLiq * snapshot.portfolioCap
  )
    throw new Error(
      "Fee-inclusive structural risk or portfolio buying-power cap exceeded.",
    );
  if (ticket.credit * 100 * ticket.target <= roundTripFees + config.slippage)
    throw new Error(
      "Profit target does not cover estimated round-trip fees and slippage.",
    );
  if (Date.now() - started > config.ticketMs)
    throw new Error("Preview expired while waiting for broker validation.");
  let revalidatedAt = null,
    entryEvidence = null;
  if (revalidate) {
    const fresh = await revalidate(),
      checkedAt = fresh.now;
    if (checkedAt > Date.parse(ticket.expiresAt))
      throw new Error("Ticket expired after preview");
    const check = scan(fresh.snapshot, checkedAt, config);
    if (
      !check.ticket ||
      check.ticket.strategy !== ticket.strategy ||
      check.ticket.legs.some((l, i) => l.symbol !== ticket.legs[i]?.symbol) ||
      check.ticket.credit < ticket.credit
    )
      throw new Error(
        "Signal, contracts, or executable credit changed after preview",
      );
    if (
      risk > fresh.snapshot.netLiq * config.riskPct ||
      risk > fresh.snapshot.availableBp ||
      fresh.snapshot.optionsBpr +
        Math.max(risk, effect === "Debit" ? Math.abs(bp) : 0) >
        fresh.snapshot.netLiq * fresh.snapshot.portfolioCap
    )
      throw new Error("Risk changed after preview");
    revalidatedAt = iso(checkedAt);
    entryEvidence = {
      at: revalidatedAt,
      spot: fresh.snapshot.spot,
      spotAt: fresh.snapshot.spotAt,
      confirmation: fresh.snapshot.confirmation,
      netLiq: fresh.snapshot.netLiq,
      availableBp: fresh.snapshot.availableBp,
      quotes: Object.fromEntries(
        ticket.legs.map((l) => [l.symbol, fresh.snapshot.quotes[l.symbol]]),
      ),
    };
  }
  return {
    ...ticket,
    fees: roundTripFees,
    maxLoss: risk,
    estimatedNetTarget:
      ticket.credit * 100 * ticket.target - roundTripFees - config.slippage,
    validation: {
      status: revalidatedAt ? "VALIDATED" : "PREFLIGHT_ONLY",
      at: iso(now),
      buyingPowerChange: effect === "Debit" ? -Math.abs(bp) : Math.abs(bp),
      warnings: [...(order.warnings || []), ...(margin.warnings || [])],
      exitFeesEstimated: true,
      revalidatedAt,
    },
    payload,
    entryEvidence,
  };
}

export class ZeroDteService {
  constructor({
    client,
    filename,
    calendarFile,
    getPortfolio,
    ledger,
    portfolioCap,
    sendAlert,
    now = Date.now,
    config = {},
    enabled = true,
    stream,
  } = {}) {
    Object.assign(this, {
      client,
      calendarFile,
      getPortfolio,
      ledger,
      portfolioCap,
      sendAlert,
      now,
      enabled,
    });
    this.config = { ...DEFAULTS, ...config };
    if (![0.2, 0.25].includes(this.config.target))
      throw new Error("SPX target must be 0.20 or 0.25");
    this.store = new DeskStore(filename);
    this.research = new ResearchJournal(this.store.db);
    this.market =
      stream ||
      new LiveQuoteStream({
        client,
        eventFields: SCANNER_FIELDS,
        logger: { warn() {} },
      });
    this.history = [];
    this.live = {
      status: enabled ? "OBSERVING" : "DISABLED",
      reason: enabled
        ? "Waiting for the scheduled exchange session."
        : "Enable SPX_0DTE_ENABLED to connect read-only data.",
      trades: [],
    };
    if (enabled && client.accountNumber) {
      const saved = this.store.latest(client.accountNumber);
      if (saved) {
        this.state = saved;
        this.account = client.accountNumber;
        this.live = structuredClone(saved);
      }
    }
    this.market.on("observation", (update) => {
      this.observe(update);
      if (["SPX", "SPY", "VIX"].includes(update.symbol)) this.observeSignal();
      this.scheduleTracking();
    });
    this.market.on("status", ({ connected }) => {
      if (!connected) this.confirmation = null;
      if (
        !connected &&
        this.state?.trades.some((t) => t.openedAt && !t.closedAt)
      ) {
        this.live = {
          ...this.live,
          status: "DATA_UNAVAILABLE",
          reason:
            "Market feed disconnected. Open exposure still exists; verify directly with broker.",
        };
        this.scheduleTracking();
      }
    });
  }
  start() {
    if (!this.enabled) return;
    this.timer = setInterval(() => void this.run(), 10000);
    this.timer.unref?.();
    this.trackingTimer = setInterval(() => this.trackActive(), 1000);
    this.trackingTimer.unref?.();
    void this.run();
  }
  async stop() {
    this.stopping = true;
    clearInterval(this.timer);
    clearInterval(this.trackingTimer);
    clearTimeout(this.trackingDebounce);
    await this.flight;
    await this.alertFlight;
    this.market.close();
    this.store.close();
  }
  capture(now = this.now()) {
    const chain = this.chain || [],
      observed = this.observations(now);
    const s = {
      ...this.context,
      ...observed,
      ...eventStatus(this.calendarFile, clock(now).date, now),
      chain,
      quotes: this.quotes(chain),
    };
    this.observeSignal(now);
    s.confirmation = this.confirmation;
    if (now - (this.fetchedAt || 0) > 30000) {
      s.accountVerified = false;
      s.reconciled = false;
    }
    return s;
  }
  observeSignal(now = this.now()) {
    const observed = this.observations(now);
    this.confirmation =
      observed.feedLive &&
      recent(observed.spotAt, now, this.config.quoteMs) &&
      recent(observed.spy?.at, now, this.config.quoteMs)
        ? confirmSignal(this.confirmation, regime(observed, this.config), now)
        : null;
  }
  scheduleTracking() {
    if (this.stopping) return;
    if (
      this.trackingDebounce ||
      !this.state?.trades.some((t) => t.openedAt && !t.closedAt)
    )
      return;
    this.trackingDebounce = setTimeout(() => {
      this.trackingDebounce = null;
      this.trackActive();
    }, 250);
    this.trackingDebounce.unref?.();
  }
  trackActive() {
    if (this.stopping) return;
    const active = this.state?.trades.find((t) => t.openedAt && !t.closedAt);
    if (!active || !this.context) return;
    const now = this.now();
    try {
      const snapshot = this.capture(now),
        before = active.tracking?.status + ":" + active.tracking?.trigger;
      const planConfig = { ...this.config, ...active.settings };
      active.tracking = monitor(active, snapshot, now, planConfig);
      if (active.paper && active.tracking.status === "EXIT_REVIEW") {
        active.closedAt = iso(now);
        active.closingDebit = active.tracking.debit;
        active.exitReason = active.tracking.trigger;
        active.realizedPnl =
          (active.openingCredit - active.tracking.debit) * 100 -
          active.fees -
          planConfig.slippage;
        active.slippageAllowance = planConfig.slippage;
        active.status = "CLOSED";
      }
      this.state.status = active.closedAt ? "CLOSED" : active.tracking.status;
      this.state.reason = active.closedAt
        ? "Paper package exit simulated; no broker order submitted."
        : active.tracking.reason;
      this.state.asOf = iso(now);
      this.state.verification = {
        ...this.state.verification,
        feed: snapshot.feedLive,
        account: snapshot.accountVerified,
        reconciled: snapshot.reconciled,
      };
      this.live = structuredClone(this.state);
      const changed =
        before !== active.tracking.status + ":" + active.tracking.trigger;
      if (changed || now - (this.lastTrackingWrite || 0) >= 2000) {
        this.research.outcomes(this.account, this.state.trades);
        this.store.write(this.account, this.state);
        this.lastTrackingWrite = now;
      }
      if (!this.alertFlight) {
        this.alertFlight = this.alert()
          .catch(() => {})
          .finally(() => {
            this.alertFlight = null;
          });
      }
    } catch {
      this.live = {
        ...this.live,
        status: "DATA_UNAVAILABLE",
        reason:
          "Monitoring state could not be updated. Verify exposure directly with the broker.",
      };
    }
  }
  async revalidateSnapshot() {
    const [balances, positions, orders] = await Promise.all([
      this.client.getBalances(),
      this.client.getPositions(),
      this.client.getLiveOrders(this.account),
    ]);
    const inventory = (rows) =>
      JSON.stringify(
        rows
          .map((p) => [p.symbol, p.quantity, p["quantity-direction"]])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      );
    if (
      !Array.isArray(positions) ||
      !Array.isArray(orders) ||
      inventory(positions) !== inventory(this.context.positions) ||
      balances["account-number"] !== this.account ||
      orders.some((o) => ["SPX", "SPXW"].includes(o["underlying-symbol"]))
    )
      throw new Error("Holdings or working orders changed after preview");
    const now = this.now(),
      snapshot = this.capture(now);
    const done = this.state.trades.filter((t) => t.closedAt),
      minute = clock(now).minute;
    if (
      !(done.length === 0
        ? minute >= 575 && minute <= 600
        : done.length === 1 &&
          done[0].paper &&
          vixReentry(this.state, this.history, now, this.config).eligible)
    )
      throw new Error("Entry window or second-entry eligibility changed");
    snapshot.netLiq = number(balances["net-liquidating-value"]);
    snapshot.availableBp = number(balances["derivative-buying-power"]);
    if (now - this.fetchedAt > 30000)
      throw new Error("Account reconciliation expired during preview");
    return { now, snapshot };
  }
  observe(update) {
    const now = this.now(),
      day = clock(now).date;
    if (this.observationDay !== day) {
      this.observationDay = day;
      this.buckets = new Map();
      this.spyValue = 0;
      this.spyVolume = 0;
      this.spyFirst = null;
      this.lastTrades = new Map();
      this.history = [];
    }
    const sym = update.symbol;
    if (
      number(update.last) !== null &&
      update.last > 0 &&
      recent(iso(update.tradeTime || 0), now, 10000) &&
      clock(update.tradeTime).minute >= 570
    ) {
      const prior = this.lastTrades.get(sym) || 0;
      if (update.tradeTime <= prior) return;
      this.lastTrades.set(sym, update.tradeTime);
      if (sym === "SPX") {
        const bucket = Math.floor(update.tradeTime / 300000) * 300000;
        const b = this.buckets.get(bucket) || {
          at: bucket,
          open: update.last,
          high: update.last,
          low: update.last,
          close: update.last,
          first: update.tradeTime,
          count: 0,
        };
        b.high = Math.max(b.high, update.last);
        b.low = Math.min(b.low, update.last);
        b.close = update.last;
        b.last = update.tradeTime;
        b.count++;
        this.buckets.set(bucket, b);
      }
      if (sym === "SPY" && update.tradeSize > 0) {
        this.spyFirst ??= update.tradeTime;
        this.spyValue += update.last * update.tradeSize;
        this.spyVolume += update.tradeSize;
        this.spyAt = iso(update.tradeTime);
        this.spyPrice = update.last;
      }
    }
    if (
      sym === "VIX" &&
      number(update.last) > 0 &&
      recent(iso(update.tradeTime || 0), now, 10000)
    ) {
      this.history.push({ at: iso(update.tradeTime), value: update.last });
      this.history = this.history.filter(
        (p) => now - Date.parse(p.at) < 20 * 60000,
      );
    }
  }
  observations(now) {
    const q = this.market.getQuoteDetails("SPX"),
      v = this.market.getQuoteDetails("VIX");
    const opening = clock(now).minute - 570;
    const bars = [...(this.buckets?.values() || [])]
      .filter(
        (b) =>
          b.at + 300000 <= now &&
          b.count >= 2 &&
          b.first - b.at < 15000 &&
          b.last - b.at >= 285000,
      )
      .sort((a, b) => a.at - b.at);
    const uninterrupted =
      bars.length > 0 &&
      clock(bars[0].at).minute === 570 &&
      bars.every((b, i) => i === 0 || b.at - bars[i - 1].at === 300000) &&
      bars.length === Math.floor(opening / 5);
    return {
      spot: q?.last,
      spotAt: this.lastTrades?.get("SPX")
        ? iso(this.lastTrades.get("SPX"))
        : null,
      vix: v?.last,
      vixAt: this.lastTrades?.get("VIX")
        ? iso(this.lastTrades.get("VIX"))
        : null,
      bars: uninterrupted ? bars : [],
      spy: {
        price: this.spyPrice,
        vwap:
          this.spyVolume &&
          clock(this.spyFirst).minute === 570 &&
          this.spyFirst % 60000 <= 15000
            ? this.spyValue / this.spyVolume
            : null,
        at: this.spyAt,
      },
      feedLive:
        this.market.health === "LIVE" && this.market.entitlement === "api",
    };
  }
  quotes(chain) {
    return Object.fromEntries(
      chain.map((l) => {
        const q = this.market.getQuoteDetails(l.streamer);
        return [
          l.symbol,
          q
            ? {
                bid: q.bid,
                ask: q.ask,
                bidSize: q.bidSize,
                askSize: q.askSize,
                bidAt: q.bidTime ? iso(q.bidTime) : null,
                askAt: q.askTime ? iso(q.askTime) : null,
                delta: q.delta,
                greekAt: q.greekTime ? iso(q.greekTime) : null,
              }
            : null,
        ];
      }),
    );
  }
  async run() {
    if (this.stopping) return;
    if (!this.enabled) return;
    if (this.commandBusy) return;
    if (this.flight) return this.flight;
    this.flight = this.cycle()
      .catch(async () => {
        this.live = {
          ...this.live,
          status: "DATA_UNAVAILABLE",
          reason:
            "Broker data or verification failed. No trade recommendation is actionable.",
          asOf: iso(this.now()),
        };
        if (this.state) {
          this.state.status = this.live.status;
          this.state.reason = this.live.reason;
          for (const t of this.state.trades)
            if (!t.closedAt)
              t.tracking = {
                status: "DATA_UNAVAILABLE",
                tone: "neutral",
                reason: this.live.reason,
              };
          await this.alert();
          this.store.write(this.account, this.state);
          this.live = structuredClone(this.state);
        }
      })
      .finally(() => {
        this.flight = null;
      });
    return this.flight;
  }
  async cycle() {
    const now = this.now(),
      { date, minute } = clock(now);
    if (!this.account && (minute < 565 || minute > 975)) {
      await this.client.authenticate();
      this.account = await this.client.resolveAccountNumber();
      this.state =
        this.store.latest(this.account) || this.store.read(this.account, date);
      this.live = structuredClone(this.state);
    }
    if (minute < 565 || minute > 975) {
      this.market.close();
      this.live = {
        ...this.live,
        status: this.live.trades?.some((t) => t.openedAt && !t.closedAt)
          ? "DATA_UNAVAILABLE"
          : this.live.trades?.some((t) => t.closedAt)
            ? "CLOSED"
            : "MARKET_CLOSED",
        reason:
          "Outside the monitoring window. Results retained; any unconfirmed exposure must be checked at the broker.",
        asOf: iso(now),
      };
      return;
    }
    if (!this.account || now - (this.fetchedAt || 0) > 30000) {
      await this.client.authenticate();
      const account = await this.client.resolveAccountNumber();
      if (account !== this.account || !this.state) {
        this.account = account;
        this.state =
          this.store.latest(account) || this.store.read(account, date);
        this.chain = [];
      }
      const [positions, balances, session, orders, transactions, portfolio] =
        await Promise.all([
          this.client.getPositions(),
          this.client.getBalances(),
          this.client.getCurrentEquitySession(),
          this.client.getLiveOrders(account),
          this.client.getTradeHistory(account, {
            startDate: this.state.day,
            endDate: date,
          }),
          this.getPortfolio(),
        ]);
      if (
        !Array.isArray(positions) ||
        !Array.isArray(orders) ||
        !Array.isArray(transactions)
      )
        throw new Error("Incomplete broker snapshot");
      const report = portfolio.report || portfolio;
      const all = (report.tickers || [])
        .flatMap((t) => t.positions || [])
        .filter(
          (p) =>
            !["long_stock", "short_stock"].includes(p.structure) &&
            !["equity", "stock"].includes(
              String(
                p.instrument_type || p["instrument-type"] || "",
              ).toLowerCase(),
            ),
        );
      const values = all.map((p) => number(p.bpr_usd));
      const optionCount = positions.filter(
        (p) => p["instrument-type"] === "Equity Option",
      ).length;
      const ledger = this.ledger.read(account);
      this.context = {
        account,
        positions,
        orders,
        transactions,
        ...sessionWindow(session, now),
        netLiq: number(balances["net-liquidating-value"]),
        availableBp: number(balances["derivative-buying-power"]),
        accountVerified:
          !report.partial &&
          report.mode === "live" &&
          report.account?.selected_account_number === account &&
          balances["account-number"] === account,
        reconciled:
          ledger?.status === "RECONCILED" &&
          recent(ledger.updatedAt, now, 120000),
        optionsBpr:
          values.every((v) => v !== null && v >= 0) &&
          (!optionCount || all.length)
            ? values.reduce((a, b) => a + b, 0)
            : null,
        portfolioCap: this.portfolioCap,
      };
      this.fetchedAt = now;
      for (const t of this.state.trades)
        if (t.orderId && !t.paper && !t.closedAt)
          reconcileTicket(t, transactions, positions, now);
      if (
        this.state.day !== date &&
        this.context.sessionVerified &&
        !this.state.trades.some((t) => t.openedAt && !t.closedAt)
      ) {
        this.state = this.store.read(account, date);
        this.chain = [];
      }
      if (!this.chain.length && this.context.sessionVerified) {
        const payload = await this.client.apiGet("/option-chains/SPX");
        if (!Array.isArray(payload?.data?.items))
          throw new Error("Invalid chain schema");
        const chain = normalizeChain(payload.data.items, date);
        const spot = number(this.market.getQuoteDetails("SPX")?.last);
        this.chain = spot
          ? chain.filter((l) => Math.abs(l.strike - spot) <= 150).slice(0, 240)
          : [];
      }
    }
    const c = this.context;
    if (!c.sessionVerified) {
      this.market.close();
      this.live = {
        ...this.state,
        status: this.state.trades.some((t) => t.openedAt && !t.closedAt)
          ? "DATA_UNAVAILABLE"
          : this.state.trades.some((t) => t.closedAt)
            ? "CLOSED"
            : "MARKET_CLOSED",
        reason:
          "No verified regular trading session is open. Previous results remain; unconfirmed exposure must be checked with the broker.",
        asOf: iso(now),
      };
      return;
    }
    this.market.closedManually = false;
    await this.market.ensureConnected([
      "SPX",
      "SPY",
      "VIX",
      ...this.chain.map((l) => l.streamer),
    ]);
    const scanAt = this.now(),
      s = (this.snapshot = this.capture(scanAt));
    const active = this.state.trades.find((t) => !t.closedAt);
    if (active) {
      const planConfig = { ...this.config, ...active.settings };
      active.tracking = monitor(active, s, scanAt, planConfig);
      if (active.paper && active.tracking.status === "EXIT_REVIEW") {
        active.closedAt = iso(scanAt);
        active.exitReason = active.tracking.trigger;
        active.realizedPnl =
          (active.openingCredit - active.tracking.debit) * 100 -
          active.fees -
          planConfig.slippage;
        active.status = "CLOSED";
        active.closingDebit = active.tracking.debit;
        active.slippageAllowance = planConfig.slippage;
        this.state.status = "CLOSED";
        this.state.reason =
          "Paper exit simulated at conservative package prices, less estimated costs. No broker order submitted.";
      } else if (
        !active.openedAt &&
        (scanAt > Date.parse(active.expiresAt) || active.tracking.trigger)
      ) {
        active.status = "WITHDRAWN";
        active.withdrawnAt = iso(scanAt);
        this.state.lastIdea = active;
        this.state.trades = this.state.trades.filter((t) => t !== active);
        this.state.status = "OBSERVING";
        this.state.reason =
          "Unfilled idea expired or became invalid; no position was assumed.";
      } else {
        this.state.status = active.tracking.status;
        this.state.reason = active.tracking.reason;
      }
    } else {
      const done = this.state.trades.filter((t) => t.closedAt);
      const reentry = vixReentry(this.state, this.history, scanAt, this.config);
      this.state.reentry = reentry;
      const inWindow =
        done.length === 0
          ? clock(scanAt).minute >= 575 && clock(scanAt).minute <= 600
          : done.length === 1 && done[0].paper && reentry.eligible;
      // Live second entries remain disabled until paper evaluation; the demo exercises the same gate.
      const otherExposure =
        c.positions.some(
          (p) =>
            /^SPX/.test(p["underlying-symbol"] || p.symbol) &&
            number(p.quantity) !== 0,
        ) || c.orders.some((o) => /^SPX/.test(o["underlying-symbol"] || ""));
      if (inWindow && !otherExposure) {
        const candidate = scan(s, scanAt, this.config);
        this.research.opportunity(
          this.account,
          s,
          candidate,
          this.config,
          scanAt,
        );
        this.state.status = candidate.status;
        this.state.reason = candidate.reason;
        if (candidate.ticket) {
          try {
            const ticket = await validateTicket(
              this.client,
              candidate.ticket,
              s,
              scanAt,
              this.config,
              () => this.revalidateSnapshot(),
            );
            if (
              Math.max(0, -done.reduce((sum, t) => sum + t.realizedPnl, 0)) +
                ticket.maxLoss >
              s.netLiq * this.config.dailyLossPct
            )
              throw new Error("Daily loss budget");
            this.state.trades.push({
              ...ticket,
              id: `${date}-${done.length + 1}`,
              status: "IDEA_READY",
              paperOnly: done.length > 0,
              settingsVersion: settingsVersion(this.config),
              settings: { ...this.config },
              evaluation: "FORWARD_OBSERVATION",
            });
            this.research.opportunity(
              this.account,
              s,
              {
                status: "VALIDATED",
                reason: candidate.reason,
                ticket: this.state.trades.at(-1),
              },
              this.config,
              this.now(),
              "PREFLIGHT",
            );
            this.state.status = "IDEA_READY";
          } catch {
            this.state.status = "NO_TRADE";
            this.state.reason =
              "Broker preview or fee-inclusive sizing failed. No actionable ticket.";
            this.research.opportunity(
              this.account,
              s,
              { status: "REJECTED", reason: this.state.reason },
              this.config,
              this.now(),
              "PREFLIGHT",
            );
          }
        }
      } else {
        this.state.status = done.length
          ? "CLOSED"
          : minute > 600
            ? "NO_TRADE"
            : "OBSERVING";
        this.state.reason = done.length
          ? reentry.eligible
            ? "First result retained. VIX reassessment qualifies, but live second entries are disabled pending paper evaluation."
            : reentry.reason
          : otherExposure
            ? "Existing SPX position or working order blocks a new idea."
            : "Waiting for the morning entry window; no trade is forced.";
      }
    }
    this.state.asOf = iso(this.now());
    this.state.verification = {
      session: c.sessionVerified,
      account: c.accountVerified,
      reconciled: c.reconciled,
      events: s.eventsVerified,
      feed: s.feedLive,
      quotes: this.chain.length,
      calendarRequired: !s.eventsVerified,
    };
    this.state.market = { spot: s.spot, vix: s.vix, asOf: s.spotAt };
    this.state.orderSubmitted = false;
    this.research.outcomes(this.account, this.state.trades);
    await this.alert();
    this.store.write(this.account, this.state);
    this.live = structuredClone(this.state);
  }
  async alert() {
    if (!this.sendAlert) return;
    const active = this.state.trades.find((t) => !t.closedAt),
      kind =
        active?.tracking?.status === "EXIT_REVIEW"
          ? active.tracking.trigger
          : this.state.status === "IDEA_READY"
            ? "IDEA_READY"
            : this.state.status === "DATA_UNAVAILABLE" && active?.openedAt
              ? "DATA_UNAVAILABLE"
              : null;
    if (!kind) return;
    const key = `${active.id}:${kind}`;
    if (this.state.events.some((e) => e.key === key && e.sentAt)) return;
    if (
      this.state.events.some(
        (e) => e.key === key && this.now() - Date.parse(e.attemptAt) < 60000,
      )
    )
      return;
    const e = { key, attemptAt: iso(this.now()) };
    this.state.events.push(e);
    this.store.write(this.account, this.state);
    try {
      await this.sendAlert({
        subject: `SPX 0DTE: ${kind.replaceAll("_", " ")}`,
        text: `${this.state.reason}\n${active.reason}\nNo order has been submitted. Review fresh broker quotes before acting.`,
      });
      e.sentAt = iso(this.now());
    } catch {
      e.failed = true;
    }
  }
  view() {
    return {
      ...this.live,
      enabled: this.enabled,
      liveSecondEntryEnabled: false,
      mode: "live",
      performance: this.account ? this.research.report(this.account) : null,
    };
  }
  async command(fn) {
    if (this.commandBusy) throw new Error("Another verification is running");
    this.commandBusy = true;
    try {
      if (this.flight) await this.flight;
      return await fn();
    } finally {
      this.commandBusy = false;
    }
  }
  async attach(orderId) {
    return this.command(() => this.attachImpl(orderId));
  }
  async attachImpl(orderId) {
    if (this.flight) await this.flight;
    const now = this.now(),
      active =
        this.state?.trades.find((t) => !t.closedAt) || this.state?.lastIdea;
    if (active?.paper || active?.paperOnly)
      throw new Error("Paper-only ticket");
    if (!active || !/^\d{1,30}$/.test(String(orderId)))
      throw new Error(
        "A current idea and numeric broker opening order ID are required.",
      );
    const tx = await this.client.getTradeHistory(this.account, {
      startDate: this.state.day,
      endDate: this.state.day,
    });
    const matching = tx.filter(
      (t) => String(t["order-id"]) === String(orderId),
    );
    if (
      matching.length !== active.legs.length ||
      matching.some((t) => !active.legs.some((l) => l.symbol === t.symbol))
    )
      throw new Error(
        "Opening order does not exactly match the recommended package.",
      );
    const copy = { ...active, orderId: String(orderId) };
    reconcileTicket(copy, tx, await this.client.getPositions(), now);
    if (!copy.openedAt || !recent(copy.openedAt, now, 86400000))
      throw new Error("Complete same-day broker opening fills are required.");
    if (
      clock(Date.parse(copy.openedAt)).date !== this.state.day ||
      Date.parse(copy.openedAt) < Date.parse(active.createdAt) ||
      !(copy.openingCredit < this.config.width)
    )
      throw new Error("Opening fills do not belong to this idea");
    const openingFees = copy.openingCredit * 100 - copy.openNet;
    if (openingFees < 0) throw new Error("Opening fee reconciliation failed");
    copy.fees = Math.round(openingFees * 200) / 100;
    copy.maxLoss =
      Math.round(
        ((this.config.width - copy.openingCredit) * 100 + copy.fees) * 100,
      ) / 100;
    copy.entryDeviation =
      Date.parse(copy.openedAt) > Date.parse(active.expiresAt) ||
      copy.maxLoss > this.snapshot.netLiq * this.config.riskPct;
    if (!this.state.trades.includes(active)) this.state.trades.push(active);
    Object.assign(active, copy);
    this.state.status = copy.status;
    this.state.reason = "Actual opening fills confirmed by broker history.";
    this.store.write(this.account, this.state);
    this.live = structuredClone(this.state);
    return this.view();
  }
  async paper() {
    return this.command(() => this.paperImpl());
  }
  async paperImpl() {
    if (this.flight) await this.flight;
    const now = this.now(),
      active = this.state?.trades.find((t) => !t.closedAt);
    if (
      !active ||
      active.openedAt ||
      now > Date.parse(active.expiresAt) ||
      !this.snapshot
    )
      throw new Error("Current unfilled idea required");
    if (
      active.settingsVersion &&
      active.settingsVersion !== settingsVersion(this.config)
    )
      throw new Error("Settings changed; generate a new idea");
    const check = scan(this.snapshot, now, this.config);
    if (
      !check.ticket ||
      check.ticket.strategy !== active.strategy ||
      check.ticket.legs.some((l, i) => l.symbol !== active.legs[i]?.symbol)
    )
      throw new Error("Idea no longer qualifies");
    const ticket = await validateTicket(
      this.client,
      check.ticket,
      this.snapshot,
      now,
      this.config,
      () => this.revalidateSnapshot(),
    );
    const filledAt = this.now();
    Object.assign(active, ticket, {
      paper: true,
      openingCredit: ticket.credit,
      openedAt: iso(filledAt),
      status: "OPEN",
      settingsVersion: settingsVersion(this.config),
      settings: { ...this.config },
      evaluation: "FORWARD_OBSERVATION",
    });
    this.snapshot = this.capture(filledAt);
    active.tracking = monitor(active, this.snapshot, filledAt, this.config);
    this.state.status = active.tracking.status;
    this.store.write(this.account, this.state);
    this.live = structuredClone(this.state);
    return this.view();
  }
}
