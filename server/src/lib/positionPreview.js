const numeric = value => value === null || value === undefined || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const signed = (value, effect) => { const n=numeric(value); return n === null ? null : effect === 'Debit' ? -Math.abs(n) : effect === 'Credit' ? Math.abs(n) : n; };

export async function buildClosingPreview({ client, account, position, now = new Date(), maxAgeMs = 30000 }) {
  const options=(position.strategy_legs || []).filter(leg => ['PUT','CALL'].includes(String(leg.option_type || '').toUpperCase()));
  if (options.length > 4 || new Set(options.map(leg => leg.contract_symbol || leg.symbol)).size !== options.length) throw new Error('Closing preview requires 1–4 distinct option legs');
  if (!options.length) throw new Error('No identifiable option legs');
  const quantities=new Map();
  const holdings=await client.apiGet(`/accounts/${account}/positions`);
  if (!Array.isArray(holdings?.data?.items)) throw new Error('Broker positions unavailable');
  for (const row of holdings.data.items) quantities.set(row.symbol,{ quantity:numeric(row.quantity), direction:String(row['quantity-direction']).toUpperCase() });
  const quotes=await client.apiGet('/market-data/by-type', {'equity-option':options.map(leg=>leg.contract_symbol || leg.symbol).join(',')});
  if (!Array.isArray(quotes?.data?.items)) throw new Error('Broker quotes unavailable');
  const bySymbol=new Map(quotes.data.items.map(row=>[row.symbol,row]));
  let midpoint=0, conservative=0;
  const legs=options.map(leg=>{
    const symbol=leg.contract_symbol || leg.symbol;
    const quantity=numeric(leg.quantity);
    const direction=String(leg.quantity_direction).toUpperCase();
    const held=quantities.get(symbol);
    if (!(quantity>0) || !['SHORT','LONG'].includes(direction) || !held || held.direction!==direction || held.quantity<quantity) throw new Error('Position changed; refresh before previewing');
    const quote=bySymbol.get(symbol);
    const bid=numeric(quote?.bid),ask=numeric(quote?.ask);
    const age=now.getTime()-Date.parse(quote?.['updated-at']);
    if (bid===null || ask===null || bid<0 || ask<=0 || bid>ask || !Number.isFinite(age) || age< -5000 || age>maxAgeMs || quote['is-trading-halted']) throw new Error('Fresh, valid bid/ask quotes required for every leg');
    const multiplier=numeric(leg.multiplier) ?? 100;
    if (multiplier!==100) throw new Error('Adjusted contracts require manual review');
    const sign=direction==='SHORT'?1:-1;
    midpoint+=sign*(bid+ask)/2*quantity*multiplier;
    conservative+=sign*(direction==='SHORT'?ask:bid)*quantity*multiplier;
    return {symbol,'instrument-type':'Equity Option',quantity,action:direction==='SHORT'?'Buy to Close':'Sell to Close'};
  });
  // Package price is per strategy unit; quantities already express the full requested package.
  const gcd = (a,b) => b ? gcd(b,a%b) : a;
  if (legs.some(leg => !Number.isInteger(leg.quantity))) throw new Error('Whole option contract quantities required');
  const units = legs.reduce((n,leg) => gcd(n,leg.quantity),0);
  const payload={'time-in-force':'Day','order-type':'Limit',price:(Math.abs(midpoint)/(100*units)).toFixed(2),'price-effect':midpoint>=0?'Debit':'Credit',legs};
  const validation=await client.apiPost(`/accounts/${account}/orders/dry-run`,payload);
  const margin=await client.apiPost(`/margin/accounts/${account}/dry-run`,{...payload,'account-number':account,'underlying-symbol':position.underlying_symbol,'underlying-instrument-type':'Equity'});
  const validationData=validation?.data || validation;
  const marginData=margin?.data || margin;
  if (validation?.error || margin?.error || validationData?.errors?.length || marginData?.errors?.length) throw new Error('Broker rejected the proposed closing package');
  if (!validationData?.order || !marginData || !Object.hasOwn(marginData,'change-in-buying-power')) throw new Error('Broker validation response incomplete');
  const feeInfo=validationData['fee-calculation'];
  const fees=numeric(feeInfo?.['total-fees']);
  const credit=numeric(position.confirmed_opening_credit_usd ?? position.premium_collected_usd);
  return {status:'VALIDATED',accountNumber:account,positionKey:position.position_key || position.position_id,createdAt:now.toISOString(),expiresAt:new Date(now.getTime()+maxAgeMs).toISOString(),legs,midpointCloseCost:midpoint,conservativeCloseCost:conservative,estimatedFees:fees,estimatedPnlBeforeFees:credit!==null?credit-midpoint:null,estimatedPnlAfterFees:null,buyingPowerChange:signed(marginData['change-in-buying-power'],marginData['change-in-buying-power-effect']),warnings:validationData.warnings || [],orderSubmitted:false};
}
