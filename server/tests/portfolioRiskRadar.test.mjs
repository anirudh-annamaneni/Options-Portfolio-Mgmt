import assert from 'node:assert/strict';
import { buildPortfolioRiskRadar } from '../src/lib/portfolioRiskRadar.js';
const now = new Date('2026-11-15T18:00:00Z');
const position = (overrides = {}) => ({ position_key:'a', structure:'short_put', bpr_usd:7500, risk_defined:false, dte:40,
  live_underlying_price:300, delta_exposure:10, gamma_exposure:-2, theta_exposure:4, vega_exposure:-8,
  expected_move_coverage_min:1.5, quote_updated_at:now.toISOString(), greeks_updated_at:now.toISOString(), ...overrides });
const report = positions => ({ account:{net_liq_usd:100000}, tickers:[{symbol:'TSLA', positions}] });
const build = (positions, options={}) => buildPortfolioRiskRadar(report(positions), {now,...options});
const axis = (snapshot,key) => snapshot.axes.find(a => a.key===key);
let snapshot=build([position()]);
assert.equal(axis(snapshot,'concentration').displayValue,'150%');
assert.equal(axis(snapshot,'concentration').score,100);
assert.ok(Math.abs(axis(snapshot,'gamma').rawScore - 0.9) < 1e-9); // 0.5 * 2 * (300 * .01)^2 / 1000 * 100
assert.equal(axis(snapshot,'delta').rawScore,3);
assert.ok(Math.abs(axis(snapshot,'bpr').rawScore - 9.375) < 1e-9);
snapshot=build([position({expected_move_coverage_min:null})]);
assert.equal(axis(snapshot,'coverage').tone,'neutral');
assert.equal(axis(snapshot,'coverage').evaluated,0);
assert.equal(axis(snapshot,'coverage').rawScore,null);
for (const patch of [{quote_stale:true},{quote_invalid:true},{quote_updated_at:null},{greeks_updated_at:null},{greeks_updated_at:'2026-11-15T17:00:00Z'},{delta_exposure:null,gamma_exposure:null},{delta_exposure:0,gamma_exposure:0,theta_exposure:0,vega_exposure:0}]) {
  snapshot=build([position(patch)]);
  assert.equal(axis(snapshot,'gamma').tone,'neutral');
  assert.equal(axis(snapshot,'delta').rawScore,null);
}
snapshot=build([position(),position({position_key:'b',bpr_usd:2500})]);
assert.equal(axis(snapshot,'concentration').displayValue,'200%');
snapshot=build([position(),position({position_key:'b',bpr_usd:2500,risk_defined:true})]);
assert.equal(axis(snapshot,'concentration').displayValue,'175%');
snapshot=build([position({bpr_usd:100,dte:10}),position({position_key:'b',bpr_usd:9900,dte:45})]);
assert.equal(axis(snapshot,'dte').rawScore,1);
snapshot=build([position(),position({position_key:'b',gamma_exposure:2,delta_exposure:-10})]);
assert.equal(axis(snapshot,'gamma').rawScore,0);
assert.equal(axis(snapshot,'delta').rawScore,0);
snapshot=build([position({bpr_usd:null,dte:null})]);
for (const key of ['bpr','concentration','dte']) assert.equal(axis(snapshot,key).rawScore,null);
for (const patch of [{partial:true},{fetch_state:'FAILED'},{mode:'idle'},{missing_sections:['positions']}]) {
  snapshot=buildPortfolioRiskRadar({...report([position()]),...patch},{now});
  assert.ok(snapshot.axes.every(a=>a.tone==='neutral'));
}
assert.ok(build([]).axes.every(a=>a.rawScore===0));
assert.equal(axis(build([position({delta_exposure:0})]),'delta').rawScore,0);
console.log('portfolio risk radar: all passed');
snapshot=build([position({live_underlying_price:null})]);
assert.equal(axis(snapshot,'gamma').rawScore,null);
assert.equal(axis(snapshot,'delta').rawScore,null);
assert.equal(axis(snapshot,'bpr').evaluated,1);
snapshot=build([position(),position({position_key:'stock',structure:'long_stock',instrument_type:'Equity',bpr_usd:20000})]);
assert.equal(axis(snapshot,'bpr').total,1);
const twoSymbols=report([position()]);
twoSymbols.tickers.push({symbol:'AAPL',positions:[position({position_key:'hedge',delta_exposure:-10,gamma_exposure:2})]});
snapshot=buildPortfolioRiskRadar(twoSymbols,{now});
assert.equal(axis(snapshot,'delta').rawScore,6); // Unrelated symbols must not cancel.
assert.ok(axis(snapshot,'gamma').rawScore>0);
snapshot=buildPortfolioRiskRadar({...report([position()]),data_quality:{positions_incomplete:true}},{now});
assert.ok(snapshot.axes.every(a=>a.rawScore===null));
