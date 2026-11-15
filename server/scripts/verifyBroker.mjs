const origin=process.env.VERIFY_API_BASE || 'http://127.0.0.1:8787';
try {
  const response=await fetch(`${origin}/api/debug/broker-verification`,{method:'POST',signal:AbortSignal.timeout(60000)});
  if(!response.ok)throw new Error();
  const report=await response.json();
  console.log(JSON.stringify(report,null,2));
  process.exitCode=report.status==='PASS'?0:1;
}catch{console.error('Verification unavailable. Start the backend and configure live OAuth credentials.');process.exitCode=1;}
