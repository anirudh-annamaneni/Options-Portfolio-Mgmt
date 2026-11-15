const finite = value => value == null || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null;

// Preserve the server rating; presentation never invents an efficiency score.
export function capitalEfficiencyView(rows = []) {
  const mapped = rows.map(row => {
    const covered = /covered_call|covered_put/i.test(row.strategyType || '');
    const theta = finite(row.thetaPerDay);
    const capital = covered ? finite(row.capitalAtWork) : finite(row.bpr);
    const tier = String(row.efficiencyTier || row.grade || 'N_A').toUpperCase();
    const dataReady = theta !== null && capital > 0;
    const color = !dataReady ? 'grey' : ['ELITE','EFFICIENT'].includes(tier) ? 'green' : ['NEUTRAL','MONITOR'].includes(tier) ? 'yellow' : ['REVIEW','DEAD_CAPITAL','HIGH_RISK_LOW_REWARD'].includes(tier) ? 'red' : 'grey';
    const needsReview = color === 'red';
    const label = color === 'green' ? 'Efficient' : color === 'yellow' ? 'Monitor efficiency' : color === 'red' ? 'Review efficiency' : 'Not rated';
    return {...row, theta, capital, covered, needsReview, label, color, ratio:theta !== null && capital > 0 ? theta / capital : null};
  });
  const known = mapped.filter(row => row.theta !== null && row.capital > 0);
  return {
    rows:mapped,
    capital:known.reduce((sum,row) => sum+row.capital,0),
    theta:known.reduce((sum,row) => sum+row.theta,0),
    pricedCount:known.length,
    reviewCount:mapped.filter(row=>row.needsReview).length,
    unratedCount:mapped.filter(row=>row.label==='Not rated').length,
  };
}
