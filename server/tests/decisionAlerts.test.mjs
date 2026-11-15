import assert from 'node:assert/strict';
import { buildDecisionAlerts, DecisionEmailNotifier } from '../src/lib/decisionAlerts.js';
const now=Date.parse('2026-11-16T16:00:00Z'), time=new Date(now-10000).toISOString();
const item={positionKey:'AMZN|short_strangle|2026-12-07',symbol:'AMZN',strategyLabel:'Short Strangle',verdict:'MANAGE_21_DTE',ruleId:'MANAGE_21_DTE_45_DTE_ENTRY',urgency:'NOW',requiresAction:true,currentDte:21,
 decisionSummary:{action:'Review closing',reason:'Entered at 45 DTE; now at 21 DTE and profitable.',urgencyLabel:'Review this session',freshness:{status:'FRESH',quoteUpdatedAt:time,staleAfterSeconds:900},greeksUpdatedAt:time,metrics:{optionPnlBeforeFees:150,closeCost:650},expectedImpact:{description:'Closing removes exposure.'}}};
const report=(items=[item])=>({mode:'live',account:{selected_account_number:'test-account'},connection:{market:'LIVE',account:'LIVE',accountSyncAt:time,reconciliation:'RECONCILED'},dailyActionItems:{items}});
const alerts=(r=report())=>buildDecisionAlerts(r,{now,dashboardUrl:'https://portfolio.example/'});
let result=alerts();assert.equal(result.length,1);assert.equal(result[0].ruleId,item.ruleId);assert.match(result[0].text,/Rule: MANAGE_21_DTE/);assert.match(result[0].text,/\$150.00/);assert.match(result[0].text,/21/);assert.ok(result[0].text.includes(item.decisionSummary.reason));assert.ok(result[0].reviewUrl.startsWith('https://portfolio.example/#position-'));
assert.equal(decodeURIComponent(new URL(result[0].reviewUrl).hash.slice(1)),`position-${item.positionKey}`);
for (const verdict of ['CLOSE_50_PROFIT','WARNING_RISK_LIMITS','REDUCE_RISK','ADJUST_TESTED_SIDE','MONITOR_PREPARE']) assert.equal(alerts(report([{...item,verdict}]))[0].kind,'POSITION_DECISION');
for (const verdict of ['HOLD','AVOID_ACTION','EXPIRED_OR_CLOSED']) assert.equal(alerts(report([{...item,verdict}])).length,0);
for(const patch of [{mode:'demo'},{mode:'idle'},{mode:'live',meta:{mode:'demo'}}]) assert.equal(alerts({...report(),...patch}).length,0);
for(const patch of [{acknowledged:true},{snoozedUntil:new Date(now+10000).toISOString()},{reviewState:'PENDING_BROKER'}]) assert.equal(alerts(report([{...item,...patch}])).length,0);
for(const patch of [{verdict:'DATA_UNAVAILABLE'},{status:'GREY'},{decisionSummary:null},{decisionSummary:{...item.decisionSummary,greeksUpdatedAt:null}},{decisionSummary:{...item.decisionSummary,freshness:{status:'STALE',quoteUpdatedAt:time}}},{decisionSummary:{...item.decisionSummary,freshness:{status:'FRESH',quoteUpdatedAt:new Date(now-31000).toISOString()}}}]) {
 result=alerts(report([{...item,...patch}])); assert.equal(result.length,1);assert.equal(result[0].kind,'DATA_HEALTH');assert.ok(!result[0].text.includes('Review closing'));assert.ok(!result[0].text.includes('Close now'));
}
for(const patch of [{partial:true},{connection:null},{connection:{...report().connection,reconciliation:'SYNCING'}},{connection:{...report().connection,market:'STALE'}},{connection:{...report().connection,accountSyncAt:null}}]) assert.ok(alerts({...report(),...patch}).every(a=>a.kind==='DATA_HEALTH'));
// One bad position does not hide a valid, unrelated strategy's decision.
result=alerts(report([item,{...item,positionKey:'bad',verdict:'DATA_UNAVAILABLE'}]));assert.equal(result.filter(a=>a.kind==='POSITION_DECISION').length,1);assert.equal(result.filter(a=>a.kind==='DATA_HEALTH').length,1);
assert.match(alerts(report([{...item,decisionSummary:{...item.decisionSummary,reason:'<script>alert("x")</script>'}}]))[0].html,/&lt;script&gt;/);
let sent=[], clock=now;
const notifier=new DecisionEmailNotifier({now:()=>clock,send:async alert=>{sent.push(alert);},cooldownMs:1000});
await Promise.all([notifier.notify(report()),notifier.notify(report())]);assert.equal(sent.length,1);
await notifier.notify(report());assert.equal(sent.length,1);
await notifier.notify(report([{...item,verdict:'WARNING_RISK_LIMITS',ruleId:'WARNING_RISK_LIMITS'}]));assert.equal(sent.length,2);
await notifier.notify({...report(),account:{selected_account_number:'other'}});assert.equal(sent.length,3);
clock+=1001;await notifier.notify(report());assert.equal(sent.length,4);
let failures=0, retryClock=now;const failing=new DecisionEmailNotifier({now:()=>retryClock,send:async()=>{failures++;throw new Error('private SMTP response');}});
assert.equal((await failing.notify(report()))[0].status,'FAILED');await failing.notify(report());assert.equal(failures,1);retryClock+=60001;await failing.notify({...report(),connection:{...report().connection,accountSyncAt:new Date(retryClock).toISOString()},dailyActionItems:{items:[{...item,decisionSummary:{...item.decisionSummary,freshness:{status:'FRESH',quoteUpdatedAt:new Date(retryClock).toISOString()},greeksUpdatedAt:new Date(retryClock).toISOString()}}]}});assert.equal(failures,2);
console.log('final policy decision emails: all passed');

// Exercise actual policy-produced MAG7 decisions; never send email from the demo report.
const { addMag7DecisionScenarios } = await import('../src/config/demoPositions.js');
const { buildDailyActionItems } = await import('../src/lib/optionsPositionManagement.js');
const demo=addMag7DecisionScenarios({},new Date(now));
const checklist=buildDailyActionItems(demo,{now:new Date(now)});
const policyReport={...report(checklist.items)};
const policyAlerts=alerts(policyReport);
const amzn=checklist.items.find(row=>row.symbol==='AMZN');
const amznEmail=policyAlerts.find(row=>row.positionKey===amzn.positionKey);
assert.equal(amznEmail.ruleId,amzn.ruleId);
assert.ok(amznEmail.text.includes(amzn.decisionSummary.action));
assert.ok(amznEmail.text.includes(amzn.decisionSummary.reason));
assert.equal(policyAlerts.filter(row=>row.positionKey===amzn.positionKey).length,1);
assert.equal(policyAlerts.filter(row=>row.kind==='DATA_HEALTH').length,1);
assert.equal(alerts({...demo,dailyActionItems:checklist}).length,0);
const { readFileSync } = await import('node:fs');
const index=readFileSync(new URL('../src/index.js',import.meta.url),'utf8');
for (const name of ['maybeSendRedTransitionEmails','maybeSendCloseWinnerEmails','maybeSendPremiumCollectionEmails','maybeSendPremiumExpansionRiskEmails','maybeSendPortfolioThresholdEmails']) {
 assert.equal((index.match(new RegExp(name+'\\(', 'g')) || []).length,1,`${name} must have no remaining automatic call sites`);
}
assert.ok(index.includes('maybeSendDecisionEmails(contract)'));
assert.ok(index.includes('maybeSendDecisionEmails(nextLiveReport)'));
const radarReport={...report([]),portfolioRiskRadar:{asOf:time,axes:[{key:'bpr',label:'Options BPR Usage',displayValue:'110%',tone:'bad',complete:true,helper:'Options BPR exceeds configured cap.'}]}};
assert.equal(alerts(radarReport)[0].kind,'PORTFOLIO_RISK');
assert.equal(alerts({...radarReport,partial:true})[0].kind,'DATA_HEALTH');
assert.equal(alerts({...radarReport,portfolioRiskRadar:{...radarReport.portfolioRiskRadar,asOf:new Date(now-40000).toISOString()}}).length,0);
