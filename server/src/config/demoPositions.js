import { computeCapitalEfficiency } from "../lib/ruleEngine.js";
import { RISK_POLICY } from '../lib/riskPolicy.js';

const DAY = 86_400_000;
const isoDate = (now, days) => new Date(now.getTime() + days * DAY).toISOString().slice(0, 10);

// Fictional, date-relative packages exercise the same policy and summaries as live rows.
export function addMag7DecisionScenarios(report, now = new Date()) {
  const specifications = [
    { symbol:'AAPL', strategy:'put_credit_spread', label:'Put Credit Spread', scenario:'Hold: healthy defined-risk income', strikes:[['PUT',210,'SHORT'],['PUT',200,'LONG']], dte:42, credit:320, close:270, bpr:680, defined:true },
    { symbol:'MSFT', strategy:'iron_condor', label:'Iron Condor', scenario:'Profit target: 60% captured', strikes:[['PUT',420,'SHORT'],['PUT',410,'LONG'],['CALL',500,'SHORT'],['CALL',510,'LONG']], dte:32, credit:500, close:200, bpr:500, defined:true, winner:'STRONG_CLOSE' },
    { symbol:'AMZN', strategy:'short_strangle', label:'Short Strangle', scenario:'Manage at 21 DTE: confirmed 45-DTE entry', strikes:[['PUT',180,'SHORT'],['CALL',240,'SHORT']], dte:21, credit:800, close:650, bpr:3000, entryDte:45 },
    { symbol:'NVDA', strategy:'short_strangle', label:'Short Strangle', scenario:'Tested call: prepare adjustment', strikes:[['PUT',140,'SHORT'],['CALL',190,'SHORT']], dte:35, credit:700, close:850, bpr:3500, shortDelta:0.33, touch:0.55, state:'AMBER_MONITOR', reason:'Call-side delta has expanded to 0.33. Review the untested put only if an adjustment improves the package.' },
    { symbol:'META', strategy:'covered_call', label:'Covered Call', scenario:'Covered-call profit target: stock stays open', strikes:[['CALL',650,'SHORT']], dte:26, credit:400, close:160, bpr:1500, defined:true, winner:'STRONG_CLOSE', shares:100 },
    { symbol:'GOOGL', strategy:'put_credit_spread', label:'Put Credit Spread', scenario:'Stale quotes: refresh before acting', strikes:[['PUT',180,'SHORT'],['PUT',170,'LONG']], dte:38, credit:300, close:120, bpr:700, defined:true, stale:true, winner:'STRONG_CLOSE' },
    { symbol:'TSLA', strategy:'short_put', label:'Short Put', scenario:'Risk limit: position exceeds 5% of net liquidity', strikes:[['PUT',300,'SHORT']], dte:40, credit:900, close:850, bpr:7500, state:'RED_ADJUST', reason:'This undefined-risk position uses 7.5% of demo account net liquidity, above the 5% position limit.' },
    { symbol:'TSLA', strategy:'call_credit_spread', label:'Call Credit Spread', scenario:'Missing Greeks: no trading recommendation', strikes:[['CALL',420,'SHORT'],['CALL',430,'LONG']], dte:30, credit:250, close:180, bpr:750, defined:true, missing:true },
  ];
  const positions = specifications.map(spec => {
    const expiry = isoDate(now, spec.dte);
    const id = `demo-${spec.symbol}-${spec.strategy}-${expiry}`;
    const options = spec.strikes.map(([type,strike,direction]) => ({
      symbol:`${spec.symbol} ${expiry.replaceAll('-','').slice(2)}${type[0]}${String(strike * 1000).padStart(8,'0')}`,
      contract_symbol:`${spec.symbol} ${expiry.replaceAll('-','').slice(2)}${type[0]}${String(strike * 1000).padStart(8,'0')}`,
      instrument_type:'Equity Option', underlying_symbol:spec.symbol, option_type:type, strike,
      quantity:1, quantity_direction:direction, multiplier:100, expiration_date:expiry,
      delta:spec.missing ? null : type === 'CALL' ? 0.16 : -0.16,
      theta:spec.missing ? null : 0.02, gamma:spec.missing ? null : 0.001, vega:spec.missing ? null : 0.1,
    }));
    // Distribute net entry/close amounts across the short legs for consistent package totals.
    const shortCount = options.filter(leg => leg.quantity_direction === 'SHORT').length;
    options.forEach(leg => { leg.average_open_price = leg.quantity_direction === 'SHORT' ? spec.credit / (100 * shortCount) + (options.some(l => l.quantity_direction === 'LONG') ? 1 : 0) : 1;
      leg.mark_price = leg.quantity_direction === 'SHORT' ? spec.close / (100 * shortCount) + (options.some(l => l.quantity_direction === 'LONG') ? 0.5 : 0) : 0.5; });
    const legs = spec.shares ? [{ symbol:spec.symbol, contract_symbol:spec.symbol, instrument_type:'Equity', underlying_symbol:spec.symbol, quantity:100, multiplier:1, quantity_direction:'LONG', delta:1 }, ...options] : options;
    return {
      position_key:id, position_id:id, strategy_group_id:id, underlying_symbol:spec.symbol,
      structure:spec.strategy, strategy_type:spec.strategy, strategy_label:spec.label,
      thesis_label:spec.shares ? 'Income / Theta Harvest' : 'Income / short premium',
      strategy_strike_label:spec.strikes.map(([type,strike,direction]) => `${direction === 'LONG' ? '+' : '-'}${strike}${type[0]}`).join(' / '),
      expiration_date:expiry, expiration_cycle:expiry, dte:spec.dte,
      confirmed_entry_date:isoDate(now, spec.dte - (spec.entryDte || 45)),
      confirmed_dte_at_entry:spec.entryDte || 45, dte_at_entry_source:'USER_ENTERED', entry_date_source:'USER_ENTERED',
      management_state:spec.missing ? 'NO_DATA' : spec.state || 'GREEN_ON_PLAN',
      status_reason:spec.reason || 'Package remains within the demo management plan.',
      next_action:'Continue monitoring the strategy against its management plan.',
      strategy_legs:legs, quantity:1, bpr_usd:spec.bpr, risk_defined:Boolean(spec.defined),
      premium_collected_usd:spec.credit, opening_credit_usd:spec.credit,
      current_close_value_usd:spec.close, current_pnl_usd:spec.credit - spec.close,
      delta_exposure:spec.missing ? null : spec.shares ? 82 : spec.symbol === 'NVDA' ? -20 : 8,
      theta_exposure:spec.missing ? null : ({AAPL:12,MSFT:8,NVDA:24,AMZN:28}[spec.symbol] || 4), gamma_exposure:spec.missing ? null : -0.02, vega_exposure:spec.missing ? null : -8,
      short_strike_abs_delta_max:spec.shortDelta || 0.16, touch_probability:spec.touch || 0.24,
      live_underlying_price: spec.strikes.reduce((sum, leg) => sum + leg[1], 0) / spec.strikes.length,
      greeks_updated_at: spec.missing ? null : new Date(now.getTime() - 20_000).toISOString(),
      expected_move_coverage_min: spec.missing ? null : spec.symbol === 'NVDA' ? 1.1 : 1.5,
      quote_updated_at:new Date(now.getTime() - (spec.stale ? 3_600_000 : 20_000)).toISOString(), quote_stale:Boolean(spec.stale),
      close_winner_signal:{ status:spec.winner || 'NONE', reasons:spec.winner ? ['60% of opening option credit captured in this fictional demo.'] : [] },
      theta_harvest:{ eligible:true, openingCredit:spec.credit, currentMark:spec.close, capturedPremium:Math.max(0,spec.credit-spec.close), harvestPercent:Math.max(0,(spec.credit-spec.close)/spec.credit), targetPercent:0.5 },
      demo_scenario:spec.scenario, items:[],
    };
  });
  report.demo_management_state = { position_controls: {} };
  for (const row of positions) {
    const invalid = row.quote_stale || row.management_state === 'NO_DATA';
    row.demo_closing_preview = invalid ? {
      status:'UNAVAILABLE', simulated:true, orderSubmitted:false,
      error:row.quote_stale ? 'Demo: stale bid/ask quotes; refresh before validating a close.' : 'Demo: broker validation unavailable until required market data is restored.',
    } : {
      status:'VALIDATED', simulated:true, orderSubmitted:false,
      positionKey:row.position_key, createdAt:now.toISOString(), expiresAt:new Date(now.getTime()+30000).toISOString(),
      legs:row.strategy_legs.filter(leg=>['CALL','PUT'].includes(leg.option_type)).map(leg=>({symbol:leg.contract_symbol,quantity:leg.quantity,action:leg.quantity_direction==='SHORT'?'Buy to Close':'Sell to Close'})),
      midpointCloseCost:row.current_close_value_usd,
      conservativeCloseCost:row.current_close_value_usd+20,
      estimatedFees:2.30, estimatedPnlBeforeFees:row.premium_collected_usd-row.current_close_value_usd,
      estimatedPnlAfterFees:null, buyingPowerChange:row.structure === 'covered_call' ? 0 : Math.round(row.bpr_usd*0.9),
      warnings:row.underlying_symbol==='MSFT' ? ['Demo: wide bid/ask spread. Use a limit price and review execution costs.'] : [],
    };
    if (row.underlying_symbol === 'META') {
      report.demo_management_state.position_controls[row.position_key] = {pending_confirmation_at:new Date(now.getTime()-60000).toISOString(),acknowledged_at:now.toISOString()};
      row.demo_scenario = 'Close reported: waiting for broker fill confirmation; stock remains open';
    }
  }
  const bpr = positions.reduce((sum,row) => sum + row.bpr_usd,0);
  report.mode = 'demo';
  report.timestamp = now.toISOString();
  report.account = { net_liq_usd:100000, bpr_used_usd:bpr, options_strategy_bpr_usd:bpr, bpr_used_pct_netliq:bpr/100000, drawdown_pct_from_peak:0 };
  report.tickers = [...new Set(positions.map(row => row.underlying_symbol))].map(symbol => {
    const rows = positions.filter(row => row.underlying_symbol === symbol);
    return { symbol, status:rows.some(row => row.management_state === 'RED_ADJUST') ? 'RED' : 'GREEN', ticker_bpr_usd:rows.reduce((sum,row)=>sum+row.bpr_usd,0), positions:rows };
  });
  report.portfolio = { status:'YELLOW', health_score:85, net_beta_weighted_delta:8, net_theta_usd_per_day:28, alerts:[], action_queue:[], maintenance_queue:[], watch_items:[], top_drivers:[], metrics:{net_liq_usd:100000,total_bpr_usd:bpr}, dynamic_limits:{ bpr_max_pct:RISK_POLICY.bprCap, bpr_watch_pct:RISK_POLICY.bprWatch, delta_abs_limit:40, delta_watch_abs:32 } };
  const valid = positions.filter(row => !row.quote_stale && row.theta_exposure !== null);
  const efficiency = computeCapitalEfficiency({netLiq:100000,totalBpr:bpr,mapped:valid.map(row => ({
    symbol:row.underlying_symbol, strategy:row.structure, strategy_group_id:row.position_key,
    dte:row.dte, expiration_cycle:row.expiration_cycle, bpr:row.bpr_usd, covered_capital_at_work:row.structure === 'covered_call' ? 62000 : 0,
    theta:row.theta_exposure, delta:row.delta_exposure, gamma:row.gamma_exposure,
    touch_probability:row.touch_probability, contracts:1, items:[],
  }))});
  report.capitalEfficiency = {...efficiency,positions:positions.map(row => {
    const rating = efficiency.positions.find(signal => signal.position_key === row.position_key);
    return rating ? {...rating, strategyLabel:row.strategy_label, positionDescription:row.strategy_strike_label, demo:true} : {
      position_key:row.position_key,symbol:row.underlying_symbol,strategyType:row.structure,strategyLabel:row.strategy_label,
      positionDescription:row.strategy_strike_label,bpr:row.bpr_usd,thetaPerDay:null,grade:'N_A',efficiencyTier:'N_A',
      explain:'Market data unavailable; refresh before rating efficiency.',demo:true,
    };
  })};
  report.tradeLedger = { status:'DEMO', updatedAt:now.toISOString(), issues:[], monthlyRealizedPnlAfterFees:{} };
  report.demo_scenarios = specifications.map(spec => ({symbol:spec.symbol, scenario:spec.scenario}));
  return report;
}
