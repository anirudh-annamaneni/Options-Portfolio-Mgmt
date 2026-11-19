import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import {
  DEFAULTS,
  DeskStore,
  monitor,
  scan,
  confirmSignal,
  regime,
  signalKey,
} from "../src/lib/zeroDte/engine.js";
import { fixture, demoState } from "../src/lib/zeroDte/demo.js";
import { validateTicket, ZeroDteService } from "../src/lib/zeroDte/service.js";
import {
  ResearchJournal,
  settingsVersion,
  summarize,
} from "../src/lib/zeroDte/research.js";
import { spxTradeView } from "../../client/src/lib/spxTradeView.js";
const now = Date.parse("2026-11-18T14:45:00Z"),
  iso = (n) => new Date(n).toISOString();
const snapshot = fixture("bull", now),
  ticket = {
    ...scan(snapshot, now).ticket,
    openedAt: iso(now),
    openingCredit: 2.9,
  };
// Wide but valid exit books must not disappear because an entry spread filter fails.
const wide = structuredClone(snapshot);
for (const q of Object.values(wide.quotes)) q.ask = q.bid + 1;
const monitored = monitor(ticket, wide, now);
assert.equal(monitored.exitPricingAvailable, true);
assert.notEqual(monitored.status, "DATA_UNAVAILABLE");
const missing = { ...snapshot, spot: 5994, quotes: {} };
const risk = monitor(ticket, missing, now);
assert.equal(risk.status, "DATA_UNAVAILABLE");
assert.equal(risk.exitPricingAvailable, false);
assert.equal(risk.riskContext.rule, "THESIS_INVALIDATED");
assert.equal(risk.trigger, undefined);
assert.match(
  spxTradeView({ ...ticket, tracking: risk }, { fresh: false }).headline,
  /Boundary breached/,
);
assert.equal(
  monitor(ticket, { ...missing, spotAt: iso(now - 20000) }, now)
    .underlyingFresh,
  false,
);
assert.equal(
  monitor(ticket, { ...missing, exitAt: now, spot: 6012 }, now).riskContext
    .rule,
  "TIME_EXIT",
);
// The closing side needs size; the unused side need not have displayed depth.
const oneSide = structuredClone(snapshot);
for (const l of ticket.legs)
  oneSide.quotes[l.symbol][l.side === "SHORT" ? "bidSize" : "askSize"] = 0;
assert.equal(monitor(ticket, oneSide, now).exitPricingAvailable, true);
const unconfirmed = { ...snapshot, confirmation: null };
assert.equal(scan(unconfirmed, now).status, "OBSERVING");
const r = regime(snapshot);
let confirmation = confirmSignal(null, r, now);
assert.equal(scan({ ...snapshot, confirmation }, now).status, "OBSERVING");
confirmation = confirmSignal(confirmation, r, now + 10000);
confirmation = confirmSignal(confirmation, r, now + 16000);
assert.equal(confirmation.since, now);
assert.equal(confirmation.key, signalKey(r));
assert.equal(confirmSignal(confirmation, { type: "WAIT" }, now + 17000), null);
assert.equal(
  confirmSignal(confirmation, { ...r, upper: 9999 }, now + 17000).since,
  now + 17000,
);
assert.equal(confirmSignal(confirmation, r, now + 40000).since, now + 40000);
const client = {
  accountNumber: "A",
  dryRunOrder: async () => ({
    order: {},
    "fee-calculation": { "total-fees": 4 },
  }),
  dryRunMargin: async () => ({
    "change-in-buying-power": 220,
    "change-in-buying-power-effect": "Debit",
  }),
};
const initial = scan(fixture("range", now), now).ticket,
  s = fixture("range", now);
const ok = await validateTicket(
  client,
  initial,
  s,
  now,
  DEFAULTS,
  async () => ({ now, snapshot: s }),
);
assert.equal(ok.validation.status, "VALIDATED");
assert.equal(ok.validation.revalidatedAt, iso(now));
assert.equal(
  (await validateTicket(client, initial, s, now)).validation.status,
  "PREFLIGHT_ONLY",
);
for (const changed of [
  { ...s, eventBlocked: true },
  { ...s, feedLive: false },
  { ...s, netLiq: 10000 },
  { ...s, confirmation: null },
])
  await assert.rejects(() =>
    validateTicket(client, initial, s, now, DEFAULTS, async () => ({
      now,
      snapshot: changed,
    })),
  );
const worse = structuredClone(s);
worse.quotes[initial.legs[0].symbol].bid -= 0.1;
await assert.rejects(() =>
  validateTicket(client, initial, s, now, DEFAULTS, async () => ({
    now,
    snapshot: worse,
  })),
);
await assert.rejects(() =>
  validateTicket(client, initial, s, now, DEFAULTS, async () => ({
    now: now + 40000,
    snapshot: s,
  })),
);
assert.equal(settingsVersion(DEFAULTS), settingsVersion({ ...DEFAULTS }));
assert.notEqual(
  settingsVersion(DEFAULTS),
  settingsVersion({ ...DEFAULTS, target: 0.2 }),
);
const stats = summarize([
  { pnl: 50, costs: 8, closedAt: "1" },
  { pnl: -100, costs: 8, closedAt: "2" },
  { pnl: 25, costs: 8, closedAt: "3" },
]);
assert.equal(stats.netExpectancy, -25 / 3);
assert.equal(stats.maxDrawdown, 100);
assert.equal(stats.executionCosts, 24);
assert.equal(stats.averageLoss, -100);
assert.equal(summarize([]).netExpectancy, null);
assert.equal(
  summarize([{ pnl: 3, costs: null, closedAt: "1" }]).executionCosts,
  null,
);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spx-reliability-"));
try {
  const file = path.join(tmp, "state.sqlite");
  let store = new DeskStore(file),
    journal = new ResearchJournal(store.db);
  journal.opportunity(
    "A",
    s,
    { status: "OBSERVING", reason: "confirm" },
    DEFAULTS,
    now,
  );
  journal.opportunity(
    "A",
    s,
    { status: "OBSERVING", reason: "confirm" },
    DEFAULTS,
    now + 1000,
  );
  const winner = {
    ...demoState("range", 3).trades[0],
    settingsVersion: settingsVersion(DEFAULTS),
    settings: { ...DEFAULTS },
  };
  journal.outcomes("A", [winner]);
  journal.outcomes("A", [winner]);
  journal.outcomes("A", [
    {
      ...winner,
      paper: true,
      id: "paper",
      orderId: undefined,
      slippageAllowance: 10,
    },
  ]);
  const report = journal.report("A");
  assert.equal(report.broker.count, 1);
  assert.equal(report.paper.count, 1);
  assert.equal(report.opportunityCount, 1);
  assert.equal(report.cohorts.length, 2);
  assert.equal(journal.report("B").broker.count, 0);
  store.close();
  store = new DeskStore(file);
  journal = new ResearchJournal(store.db);
  assert.equal(journal.report("A").broker.count, 1);
  store.close();
  const stream = new EventEmitter();
  Object.assign(stream, {
    health: "LIVE",
    entitlement: "api",
    close() {},
    getQuoteDetails() {},
  });
  const service = new ZeroDteService({
    client,
    filename: file,
    now: () => now,
    enabled: false,
    stream,
  });
  service.account = "A";
  service.state = {
    day: "2026-11-18",
    trades: [{ ...ticket, id: "active" }],
    events: [],
  };
  service.context = {};
  service.capture = () => missing;
  service.flight = Promise.resolve();
  service.trackActive();
  assert.equal(
    service.state.trades[0].tracking.riskContext.rule,
    "THESIS_INVALIDATED",
  );
  assert.equal(service.state.trades[0].closedAt, undefined);
  await service.alertFlight;
  service.flight = null;
  await service.stop();
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(
  "SPX exit monitoring, stable confirmation, post-preview checks, forward cohorts and restart isolation: passed",
);
