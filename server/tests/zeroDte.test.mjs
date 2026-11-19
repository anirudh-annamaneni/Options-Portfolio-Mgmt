import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import {
  DEFAULTS,
  scan,
  monitor,
  quoteValid,
  regime,
  normalizeChain,
  DeskStore,
  clock,
  reconcileTicket,
  vixReentry,
} from "../src/lib/zeroDte/engine.js";
import { demoState, fixture } from "../src/lib/zeroDte/demo.js";
import {
  eventStatus,
  sessionWindow,
  validateTicket,
  ZeroDteService,
} from "../src/lib/zeroDte/service.js";
const now = Date.parse("2026-11-18T14:45:00Z"),
  iso = (n) => new Date(n).toISOString();
assert.equal(clock(now).minute, 585);
assert.equal(clock(Date.parse("2026-07-09T13:35:00Z")).minute, 575);
assert.equal(scan(fixture("range", now), now).ticket.strategy, "IRON_CONDOR");
assert.equal(
  scan(fixture("bull", now), now).ticket.strategy,
  "PUT_CREDIT_SPREAD",
);
assert.equal(
  scan(fixture("bear", now), now).ticket.strategy,
  "CALL_CREDIT_SPREAD",
);
for (const patch of [
  { feedLive: false },
  { eventsVerified: false },
  { sessionVerified: false },
  { reconciled: false },
  { optionsBpr: null },
  { spotAt: iso(now - 11000) },
  { vixAt: iso(now - 11000) },
  { eventBlocked: true },
])
  assert.equal(
    scan({ ...fixture("range", now), ...patch }, now).status,
    "DATA_UNAVAILABLE",
  );
assert.equal(regime({ ...fixture("range", now), bars: [] }).type, "WAIT");
assert.equal(
  scan({ ...fixture("range", now), netLiq: 1000 }, now).status,
  "NO_TRADE",
);
const q = Object.values(fixture("range", now).quotes)[0];
for (const patch of [
  { bid: null },
  { ask: 0 },
  { ask: q.bid - 1 },
  { bidSize: 0 },
  { delta: 0 },
  { greekAt: iso(now - 61000) },
  { bidAt: iso(now + 10000) },
])
  assert.equal(Boolean(quoteValid({ ...q, ...patch }, now)), false);
assert.equal(
  normalizeChain(
    [
      {
        "expiration-date": "2026-11-18",
        "root-symbol": "SPXW",
        "settlement-type": "AM",
        multiplier: 100,
      },
    ],
    "2026-11-18",
  ).length,
  0,
);
assert.equal(
  sessionWindow(
    { "open-at": "2026-11-18T14:30:00Z", "close-at": "2026-11-18T18:00:00Z" },
    now,
  ).exitAt,
  Date.parse("2026-11-18T17:30:00Z"),
);
assert.equal(
  sessionWindow(
    { "open-at": "2026-11-17T14:30:00Z", "close-at": "2026-11-17T21:00:00Z" },
    now,
  ).sessionVerified,
  false,
);
const s = fixture("range", now),
  t = scan(s, now).ticket;
assert.equal(monitor(t, s, now).estimatedPnl, null);
assert.equal(
  monitor(
    { ...t, openedAt: iso(now), openingCredit: t.credit },
    { ...s, feedLive: false },
    now,
  ).status,
  "DATA_UNAVAILABLE",
);
assert.equal(
  monitor(
    { ...t, openedAt: iso(now), openingCredit: t.credit },
    { ...s, spot: 5990 },
    now,
  ).trigger,
  "THESIS_INVALIDATED",
);
assert.equal(
  monitor(
    { ...t, openedAt: iso(now), openingCredit: t.credit },
    { ...s, exitAt: now },
    now,
  ).trigger,
  "TIME_EXIT",
);
const opened = {
  ...t,
  openedAt: iso(now),
  openingCredit: 2.8,
  openNet: 276,
  orderId: "1",
};
reconcileTicket(opened, [], [], now);
assert.equal(opened.closedAt, undefined);
const clone = structuredClone(opened);
reconcileTicket(clone, [], [{ symbol: t.legs[0].symbol, quantity: 1 }], now);
assert.equal(clone.closedAt, undefined);
for (const id of ["range", "tested", "vix"])
  for (let i = 0; i < 8; i++)
    assert.deepEqual(demoState(id, i), demoState(id, i));
assert.equal(demoState("range", 0).trades[0].openedAt, undefined);
assert.equal(demoState("range", 2).status, "EXIT_REVIEW");
assert.equal(demoState("range", 3).status, "CLOSED");
assert.equal(demoState("range", 3).trades[0].realizedPnl, 76);
assert.equal(demoState("tested", 4).status, "DATA_UNAVAILABLE");
assert.equal(demoState("tested", 5).trades[0].realizedPnl, -91);
assert.equal(demoState("vix", 4).reentry.eligible, false);
assert.equal(demoState("vix", 6).trades.length, 2);
assert.equal(
  vixReentry({ trades: demoState("tested", 5).trades }, [], now).eligible,
  false,
);
assert.equal(
  vixReentry({ trades: demoState("vix", 6).trades }, [], now).eligible,
  false,
);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spx-tests-"));
try {
  const db = path.join(tmp, "desk.sqlite"),
    cal = path.join(tmp, "calendar.json");
  let store = new DeskStore(db);
  const state = {
    day: "2026-11-18",
    trades: demoState("range", 3).trades,
    events: [{ key: "target", sentAt: iso(now) }],
  };
  store.write("A", state);
  store.close();
  store = new DeskStore(db);
  assert.deepEqual(store.read("A", state.day), state);
  assert.equal(store.read("B", state.day).trades.length, 0);
  assert.deepEqual(store.latest("A"), state);
  store.close();
  assert.equal(eventStatus(cal, state.day, now).eventsVerified, false);
  fs.writeFileSync(
    cal,
    JSON.stringify({
      sessions: {
        [state.day]: { verified: true, verifiedAt: iso(now), blackouts: [] },
      },
    }),
  );
  assert.equal(eventStatus(cal, state.day, now).eventsVerified, true);
  fs.writeFileSync(
    cal,
    JSON.stringify({
      sessions: {
        [state.day]: {
          verified: true,
          verifiedAt: iso(now),
          blackouts: [{ from: iso(now - 60000), to: iso(now + 60000) }],
        },
      },
    }),
  );
  assert.equal(eventStatus(cal, state.day, now).eventBlocked, true);
  const client = {
    accountNumber: "A",
    dryRunOrder: async () => ({
      order: {},
      "fee-calculation": { "total-fees": "4" },
    }),
    dryRunMargin: async () => ({
      "change-in-buying-power": "220",
      "change-in-buying-power-effect": "Debit",
    }),
  };
  assert.equal(
    (await validateTicket(client, t, { ...s, account: "A" }, now)).maxLoss,
    228,
  );
  await assert.rejects(() =>
    validateTicket(
      { ...client, dryRunOrder: async () => ({ order: {} }) },
      t,
      { ...s, account: "A" },
      now,
    ),
  );
  await assert.rejects(() =>
    validateTicket(client, t, { ...s, account: "A", netLiq: 10000 }, now),
  );
  await assert.rejects(() =>
    validateTicket(client, { ...t, expiresAt: iso(now - 1) }, s, now),
  );
  const stream = new EventEmitter();
  Object.assign(stream, {
    close() {},
    getQuoteDetails() {},
    health: "DISCONNECTED",
  });
  const service = new ZeroDteService({
    client,
    filename: db,
    calendarFile: cal,
    now: () => now,
    stream,
    enabled: false,
  });
  assert.equal(service.view().enabled, false);
  await service.run();
  await assert.rejects(() => service.attach("1"));
  await service.stop();
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(
  "SPX 0DTE deterministic scanner, monitoring, persistence, demos and validation: passed",
);
// A price reaching a target is a review event, never proof of a broker close.
const winner = demoState("range", 3).trades[0];
const noEvidence = { ...winner, closedAt: undefined, realizedPnl: undefined };
reconcileTicket(noEvidence, [], [], now);
assert.equal(noEvidence.closedAt, undefined);
assert.equal(
  scan({ ...fixture("range", now), chain: [] }, now).status,
  "NO_TRADE",
);
assert.equal(
  scan(fixture("range", now), now, { ...DEFAULTS, target: 0.2 }).ticket.target,
  0.2,
);
assert.equal(
  demoState("range", 3).trades[0].closedAt,
  demoState("range", 7).trades[0].closedAt,
);
// A shock preceding the first exit cannot retroactively justify a second entry.
assert.equal(
  vixReentry(
    {
      trades: [
        { closedAt: iso(now), exitReason: "PROFIT_TARGET", realizedPnl: 10 },
      ],
    },
    [
      { at: iso(now - 600000), value: 20 },
      { at: iso(now - 500000), value: 23 },
    ],
    now,
  ).eligible,
  false,
);
// The production flat-chain schema supplies shares-per-contract, not multiplier.
const brokerContract = {
  active: true,
  "expiration-date": "2026-11-18",
  "root-symbol": "SPXW",
  "settlement-type": "PM",
  "shares-per-contract": 100,
  "exercise-style": "European",
  "is-closing-only": false,
  "option-type": "P",
  symbol: "SPXW 261118P05980000",
  "streamer-symbol": ".SPXW261118P5980",
  "strike-price": "5980",
};
assert.equal(normalizeChain([brokerContract], "2026-11-18").length, 1);
for (const patch of [
  { active: false },
  { "is-closing-only": true },
  { "shares-per-contract": 10 },
  { "exercise-style": "American" },
  { "settlement-type": "AM" },
])
  assert.equal(
    normalizeChain([{ ...brokerContract, ...patch }], "2026-11-18").length,
    0,
  );
assert.equal(demoState("tested", 2).trades[0].tracking.tone, "warn");
