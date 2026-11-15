import assert from 'node:assert/strict';
import { capitalEfficiencyView } from '../../client/src/lib/capitalEfficiencyView.js';
const result=capitalEfficiencyView([
  {symbol:'A',strategyType:'short_put',bpr:1000,thetaPerDay:2,grade:'EFFICIENT'},
  {symbol:'B',strategyType:'covered_call',bpr:500,capitalAtWork:20000,thetaPerDay:4,grade:'REVIEW'},
  {symbol:'C',strategyType:'short_call',bpr:1000,thetaPerDay:null,grade:'N_A'},
]);
assert.equal(result.capital,21000);
assert.equal(result.theta,6);
assert.equal(result.pricedCount,2);
assert.equal(result.reviewCount,1);
assert.equal(result.unratedCount,1);
assert.equal(result.rows[1].ratio,4/20000);
assert.equal(result.rows[2].theta,null);
assert.equal(result.rows[2].ratio,null);
assert.equal(capitalEfficiencyView([{strategyType:'covered_call',bpr:500,thetaPerDay:2}]).pricedCount,0);
assert.equal(capitalEfficiencyView([]).rows.length,0);
console.log('capital efficiency presentation: all passed');
assert.equal(result.rows[0].color,'green');
assert.equal(result.rows[1].color,'red');
assert.equal(result.rows[2].color,'grey');
assert.equal(capitalEfficiencyView([{thetaPerDay:1,bpr:100,grade:'NEUTRAL'}]).rows[0].color,'yellow');
assert.equal(capitalEfficiencyView([{thetaPerDay:null,bpr:100,grade:'EFFICIENT'}]).rows[0].color,'grey');
