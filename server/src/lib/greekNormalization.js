const finite = v => v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
export function normalizePositionGreeks(position, streamed = {}, estimated = {}, now = Date.now()) {
  const quantity=Math.abs(finite(position.quantity) ?? 0);
  const direction=String(position['quantity-direction'] || position.quantity_direction || '').toLowerCase();
  const sign=direction==='short'?-1:direction==='long'?1:finite(position.quantity)<0?-1:1;
  const scale=quantity*(finite(position.multiplier) ?? 100)*sign;
  const result={scale,fields:{}};
  for(const name of ['delta','theta','gamma','vega','rho']) {
    const timestamp=finite(streamed[name+'UpdatedAtMs']);
    const streamValue=finite(streamed[name]);
    const explicit=finite(position[name+'_ratio']);
    const explicitTime=Date.parse(position.greeks_updated_at);
    const brokerFresh=Number.isFinite(explicitTime) && now-explicitTime>=0 && now-explicitTime<=300000 && position.greeks_source==='tastytrade_position';
    let value=null,source='UNAVAILABLE',asOf=null;
    if(streamValue!==null && timestamp!==null && now-timestamp>=0 && now-timestamp<=300000) {value=streamValue;source='DXLINK';asOf=new Date(timestamp).toISOString();}
    else if(explicit!==null && brokerFresh) {value=explicit;source='BROKER_PER_CONTRACT';asOf=new Date(explicitTime).toISOString();}
    else if(finite(estimated[name+'Ratio'])!==null) {value=estimated[name+'Ratio'];source='ESTIMATED';}
    result.fields[name]={perContract:value,exposure:value===null?null:value*scale,source,asOf};
  }
  const sources=new Set(Object.values(result.fields).map(field=>field.source));
  result.source=sources.size===1?[...sources][0]:'MIXED';
  return result;
}
