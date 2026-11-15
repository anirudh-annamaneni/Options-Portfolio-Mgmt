import { AccountStream } from './accountStream.js';
import { LiveQuoteStream } from './liveQuoteStream.js';
import { buildClosingPreview } from './positionPreview.js';

// Deliberately return contract shapes and stage outcomes, never tokens or account payloads.
export async function verifyBroker({client,position=null,waitMs=12000}) {
  const checks=[];
  const step=async(name,fn)=>{try{const detail=await fn();checks.push({name,status:'PASS',...detail});return true;}catch{checks.push({name,status:'FAIL',reason:'Broker request, contract validation, or stream readiness failed. Check server connection diagnostics.'});return false;}};
  let account,positions=[];
  if(!await step('oauth',async()=>{await client.authenticate();return {};}))return {checks,status:'FAILED',orderSubmitted:false};
  if(!await step('account-and-positions',async()=>{account=await client.resolveAccountNumber();positions=await client.getPositions();if(!Array.isArray(positions))throw new Error();const balances=await client.getBalances();if(!Number.isFinite(Number(balances['net-liquidating-value'])))throw new Error();return {positionCount:positions.length};}))return {checks,status:'FAILED',orderSubmitted:false};
  const accountStream=new AccountStream();
  const market=new LiveQuoteStream({client,logger:{warn(){}}});
  const optionRows=positions.filter(row=>row['instrument-type']==='Equity Option');
  const symbols=optionRows.map(row=>row['streamer-symbol']).filter(Boolean);
  let timeout;
  try {
    const ready=new Promise(resolve=>{
      timeout=setTimeout(resolve,waitMs);
      const finish=()=>{if(accountStream.state==='LIVE' && market.connected && symbols.every(symbol=>market.getQuoteDetails(symbol)?.bidUpdatedAtMs && market.getQuoteDetails(symbol)?.greeksUpdatedAtMs)){clearTimeout(timeout);resolve();}};
      accountStream.on('status',finish);market.on('status',finish);market.on('tick',finish);
    });
    await Promise.all([accountStream.ensureConnected(client,account),market.ensureConnected(symbols.length?symbols:['SPY'])]);
    await ready;
    checks.push({name:'account-subscription',status:accountStream.state==='LIVE'?'PASS':'FAIL'});
    checks.push({name:'dxlink-handshake',status:market.connected?'PASS':'FAIL'});
    checks.push({name:'option-symbol-and-greek-coverage',status:!optionRows.length?'SKIPPED':symbols.length===optionRows.length && symbols.every(symbol=>{const d=market.getQuoteDetails(symbol);return d?.bidUpdatedAtMs && d?.askUpdatedAtMs && d?.deltaUpdatedAtMs && d?.gammaUpdatedAtMs && d?.thetaUpdatedAtMs && d?.vegaUpdatedAtMs;})?'PASS':'FAIL',optionCount:optionRows.length});
    if(position)await step('closing-order-and-margin-dry-run',async()=>{await buildClosingPreview({client,account,position});return {orderSubmitted:false};});
    else checks.push({name:'closing-order-and-margin-dry-run',status:'SKIPPED',reason:'No current normalized strategy available for closing preview.'});
  }catch{checks.push({name:'stream-verification',status:'FAIL'});}finally{clearTimeout(timeout);accountStream.close();market.close();}
  return {checkedAt:new Date().toISOString(),status:checks.some(check=>check.status==='FAIL')?'FAILED':checks.some(check=>check.status==='SKIPPED')?'PARTIAL':'PASS',checks,orderSubmitted:false};
}
