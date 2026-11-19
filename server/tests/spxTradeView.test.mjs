import assert from "node:assert/strict";
import { planGauge } from "../src/lib/zeroDte/engine.js";
import { demoState } from "../src/lib/zeroDte/demo.js";
import { spxTradeView } from "../../client/src/lib/spxTradeView.js";
const plan = { entrySpot: 100, lower: 90, upper: 110, credit: 2 };
assert.equal(planGauge(plan, 100, 2).value, 0);
assert.equal(planGauge(plan, 93, 2).tone, "warn");
assert.equal(planGauge(plan, 90, 2).tone, "bad");
assert.equal(planGauge(plan, 110, 2).tone, "bad");
assert.equal(planGauge(plan, 100, 4).source, "loss_trigger");
assert.equal(planGauge(plan, 100, 4).tone, "bad");
assert.equal(planGauge(plan, 100, 1).tone, "good");
assert.equal(planGauge({ ...plan, entrySpot: null }, 100, 2), null);
assert.equal(planGauge({ ...plan, entrySpot: 90 }, 100, 2), null);
const breached = demoState("tested", 3).trades[0];
const view = spxTradeView(breached, { fresh: true, demoMode: true });
assert.equal(view.headline, "Review closing the spread.");
assert.match(view.reason, /5994.00.*5995.00/);
assert.equal(view.fillLabel, "Demo fill");
assert.equal(view.action, "Review closing details");
assert.equal(
  spxTradeView(breached, { fresh: false, demoMode: true }).tone,
  "neutral",
);
const profit = demoState("range", 2).trades[0];
assert.equal(
  spxTradeView(profit, { fresh: true, demoMode: true }).tone,
  "good",
);
assert.match(
  spxTradeView(profit, { fresh: true, demoMode: true }).headline,
  /taking profit/,
);
assert.equal(profit.tracking.planGauge.tone, "good");
const closed = demoState("range", 3).trades[0];
assert.equal(
  spxTradeView(closed, { fresh: false, demoMode: true }).closed,
  true,
);
assert.equal(
  spxTradeView(closed, { fresh: true, demoMode: true }).action,
  "View trade summary",
);
assert.match(
  spxTradeView(demoState("range", 0).trades[0], {
    fresh: true,
    demoMode: true,
    expired: true,
  }).headline,
  /expired/,
);
console.log("SPX plan gauge and compact action presentation: passed");
