import assert from 'node:assert/strict';
import { addMag7DecisionScenarios } from '../src/config/demoPositions.js';
import { buildDailyActionItems } from '../src/lib/optionsPositionManagement.js';
const now = new Date('2026-11-15T15:00:00Z');
const report = addMag7DecisionScenarios({},now);
const result = buildDailyActionItems(report,{now});
assert.equal(result.items.length,8);
assert.equal(new Set(result.items.map(item=>item.symbol)).size,7);
assert.equal(new Set(result.items.map(item=>item.positionKey)).size,8);
const find = (symbol, strategy) => result.items.find(item=>item.symbol===symbol && (!strategy || item.strategyType===strategy));
assert.equal(find('AAPL').verdict,'HOLD');
assert.equal(find('MSFT').verdict,'CLOSE_50_PROFIT');
assert.equal(find('MSFT').decisionSummary.expectedImpact.estimatedOptionPnlBeforeFees,300);
assert.equal(find('AMZN').verdict,'MANAGE_21_DTE');
assert.equal(find('NVDA').verdict,'ADJUST_TESTED_SIDE');
assert.match(find('META').decisionSummary.expectedImpact.description,/stock holding open/);
assert.equal(find('GOOGL').ruleId,'BROKER_DATA_STALE');
assert.equal(find('GOOGL').decisionSummary.expectedImpact.estimatedOptionPnlBeforeFees,null);
assert.equal(find('TSLA','short_put').verdict,'WARNING_RISK_LIMITS');
assert.equal(find('TSLA','call_credit_spread').verdict,'DATA_UNAVAILABLE');
for (const item of result.items) {
  assert.ok(item.decisionSummary.action);
  assert.ok(item.decisionSummary.reason);
  assert.ok(item.decisionSummary.urgencyLabel);
  assert.ok(item.decisionSummary.expectedImpact.description);
}
const later = addMag7DecisionScenarios({},new Date('2027-02-15T15:00:00Z'));
assert.equal(later.tickers[0].positions[0].dte,42);
assert.notEqual(later.tickers[0].positions[0].expiration_date,report.tickers[0].positions[0].expiration_date);
console.log('Mag7 demo decisions: all passed');

// Simulated preview results travel through the real checklist without broker calls.
assert.equal(find('AMZN').demoClosingPreview.status,'VALIDATED');
assert.equal(find('AMZN').demoClosingPreview.simulated,true);
assert.equal(find('AMZN').demoClosingPreview.orderSubmitted,false);
assert.equal(find('AMZN').demoClosingPreview.midpointCloseCost,650);
assert.equal(find('AMZN').demoClosingPreview.buyingPowerChange,2700);
assert.equal(find('MSFT').demoClosingPreview.warnings.length,1);
assert.equal(find('GOOGL').demoClosingPreview.status,'UNAVAILABLE');
assert.equal(find('TSLA','call_credit_spread').demoClosingPreview.status,'UNAVAILABLE');
assert.equal(find('META').reviewState,'PENDING_BROKER');
assert.equal(find('META').demoClosingPreview.buyingPowerChange,0);
assert.ok(Date.parse(find('AMZN').demoClosingPreview.expiresAt)>now.getTime());
// Demo controls and fixtures must never override a live report.
const live={...report,mode:'live'};
const liveItems=buildDailyActionItems(live,{now}).items;
assert.notEqual(liveItems.find(item=>item.symbol==='META').reviewState,'PENDING_BROKER');
assert.ok(liveItems.every(item=>item.demoClosingPreview===null));

// Demo efficiency ratings use the production scorer and exercise every color.
const {capitalEfficiencyView}=await import('../../client/src/lib/capitalEfficiencyView.js');
const colors=new Set(capitalEfficiencyView(report.capitalEfficiency.positions).rows.map(row=>row.color));
assert.ok(colors.has('green'));
assert.ok(colors.has('yellow'));
assert.ok(colors.has('red'));
assert.ok(colors.has('grey'));
