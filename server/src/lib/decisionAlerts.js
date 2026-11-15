const ACTION_VERDICTS = new Set(['CLOSE_50_PROFIT', 'MANAGE_21_DTE', 'ADJUST_TESTED_SIDE', 'REDUCE_RISK', 'WARNING_RISK_LIMITS', 'MONITOR_PREPARE']);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = value => value === null || value === undefined || !Number.isFinite(Number(value)) ? 'Unavailable' : Number(value).toLocaleString('en-US', {style:'currency', currency:'USD'});
const recent = (time, now, maxAge) => Number.isFinite(Date.parse(time)) && now - Date.parse(time) >= -5000 && now - Date.parse(time) <= maxAge;

// Notification adapter only: verdicts, actions and reasons belong to the final policy output.
export function buildDecisionAlerts(report, { now = Date.now(), dashboardUrl = 'http://localhost:5173/' } = {}) {
  if (report.mode !== 'live' || String(report.meta?.mode || 'live') !== 'live') return [];
  const account = report.account?.selected_account_number || report.account?.account_number;
  if (!account) return [];
  const items = report.dailyActionItems?.items || [];
  const connection = report.connection;
  const feedUnsafe = !Array.isArray(report.dailyActionItems?.items) || report.partial || report.data_quality?.positions_incomplete ||
    ['FAILED','PARTIAL','IDLE'].includes(String(report.meta?.fetchState || report.fetch_state || '').toUpperCase()) ||
    !connection || connection.market !== 'LIVE' || connection.account !== 'LIVE' || connection.reconciliation !== 'RECONCILED' ||
    !recent(connection.accountSyncAt, now, 120000);
  const alerts = [], unavailable = [];
  const url = new URL(dashboardUrl);
  if (!['https:','http:'].includes(url.protocol)) throw new Error('Alert dashboard URL must use HTTP or HTTPS');
  for (const item of items) {
    if (item.verdict === 'EXPIRED_OR_CLOSED') continue;
    const summary = item.decisionSummary;
    const invalid = item.verdict === 'DATA_UNAVAILABLE' || item.status === 'GREY' || !summary ||
      summary.freshness?.status !== 'FRESH' ||
      !recent(summary.freshness?.quoteUpdatedAt, now, 30000) ||
      !recent(summary.greeksUpdatedAt, now, 300000);
    if (feedUnsafe || invalid) { unavailable.push(item); continue; }
    if (!ACTION_VERDICTS.has(item.verdict) || !item.requiresAction || item.urgency === 'INFO' ||
      item.acknowledged || item.reviewState === 'PENDING_BROKER' ||
      (item.snoozedUntil && Date.parse(item.snoozedUntil) > now)) continue;
    if (!item.positionKey || !item.ruleId) continue;
    const reviewUrl = new URL(url);
    reviewUrl.hash = `position-${encodeURIComponent(item.positionKey)}`;
    const lines = [
      `${item.symbol} | ${item.strategyLabel || item.strategyType}`,
      `Action: ${summary.action}`, `Why: ${summary.reason}`,
      `Urgency: ${summary.urgencyLabel || item.urgency}`, `Rule: ${item.ruleId}`,
      `DTE: ${item.currentDte ?? 'Unavailable'}`,
      `Option P/L before fees (estimate): ${money(summary.metrics?.optionPnlBeforeFees)}`,
      `Estimated close cost: ${money(summary.metrics?.closeCost)}`,
      `Quotes as of: ${summary.freshness.quoteUpdatedAt}`, `Greeks as of: ${summary.greeksUpdatedAt}`,
      `Expected impact: ${summary.expectedImpact?.description || 'Review the position for execution impact.'}`,
      `Review position: ${reviewUrl.href}`,
      'Decision support only. No order has been submitted. Estimates exclude fees and slippage.',
    ];
    alerts.push({ account, positionKey:item.positionKey, ruleId:item.ruleId, kind:'POSITION_DECISION',
      key:JSON.stringify([account,item.positionKey]), fingerprint:JSON.stringify([item.ruleId,item.verdict,item.urgency]),
      subject:`[${item.urgency}] ${item.symbol}: ${summary.action}`, lines, reviewUrl:reviewUrl.href });
  }
  // Preserve portfolio-level warnings using the same backend snapshot displayed by the radar.
  const radar = report.portfolioRiskRadar;
  if (!feedUnsafe && recent(radar?.asOf, now, 30000)) {
    for (const axis of radar.axes || []) {
      if (!axis.complete || axis.tone !== 'bad' || !['bpr','concentration','delta','gamma'].includes(axis.key)) continue;
      if (['delta','gamma'].includes(axis.key) && (!recent(axis.oldestQuoteAt,now,30000) || !recent(axis.oldestGreeksAt,now,300000))) continue;
      const lines = [
        'Portfolio risk review', axis.label + ': ' + axis.displayValue,
        axis.helper, 'Source: report.portfolioRiskRadar.axes[' + axis.key + ']',
        'Portfolio warning only. Review individual final position decisions before selecting a trade.',
        'No order has been submitted.', 'Review dashboard: ' + url.href,
      ];
      alerts.push({account,kind:'PORTFOLIO_RISK',key:JSON.stringify([account,'PORTFOLIO_RISK',axis.key]),
        fingerprint:'PORTFOLIO_RISK_BREACH',subject:'[WARNING] Portfolio: ' + axis.label,lines,reviewUrl:url.href});
    }
  }
  if (feedUnsafe || unavailable.length) {
    const lines = ['Portfolio data needs verification.',
      feedUnsafe ? 'Broker feed, account sync, or reconciliation is not verified.' : 'Some positions lack fresh, valid quotes or Greeks.',
      ...unavailable.map(item => `${item.symbol} | ${item.strategyLabel || item.strategyType}: data unavailable`),
      'Refresh broker data and verify quotes before making a trade decision. Trading instructions are suppressed for affected positions.',
      `Review dashboard: ${url.href}`];
    alerts.push({account, kind:'DATA_HEALTH', key:JSON.stringify([account,'DATA_HEALTH']), fingerprint:'DATA_UNAVAILABLE',
      subject:'[INFO] Portfolio data needs verification', lines, reviewUrl:url.href});
  }
  return alerts.map(alert => ({...alert, text:alert.lines.join('\n'), html:`<html><body>${alert.lines.map(line => `<p>${escape(line)}</p>`).join('')}<p><a href="${escape(alert.reviewUrl)}">Review dashboard</a></p></body></html>`}));
}

export class DecisionEmailNotifier {
  constructor({ send, now = Date.now, cooldownMs = 86400000, healthCooldownMs = 3600000, dashboardUrl } = {}) {
    this.send=send; this.now=now; this.cooldownMs=cooldownMs; this.healthCooldownMs=healthCooldownMs; this.dashboardUrl=dashboardUrl;
    this.sent=new Map(); this.inFlight=new Set(); this.retryAfter=new Map();
  }
  async notify(report) {
    const alerts=buildDecisionAlerts(report,{now:this.now(),dashboardUrl:this.dashboardUrl});
    const results=[];
    for (const alert of alerts) {
      const prior=this.sent.get(alert.key), cooldown=alert.kind==='DATA_HEALTH' ? this.healthCooldownMs : this.cooldownMs;
      if ((this.retryAfter.get(alert.key) || 0) > this.now() || this.inFlight.has(alert.key) || (prior?.fingerprint===alert.fingerprint && this.now()-prior.at<cooldown)) continue;
      this.inFlight.add(alert.key);
      try {
        // A prior SMTP send may have waited long enough for this candidate to become stale.
        const current=buildDecisionAlerts(report,{now:this.now(),dashboardUrl:this.dashboardUrl}).find(candidate=>candidate.key===alert.key && candidate.fingerprint===alert.fingerprint);
        if (!current) continue;
        await this.send(current);
        this.retryAfter.delete(alert.key);
        this.sent.set(alert.key,{fingerprint:alert.fingerprint,at:this.now()});
        results.push({key:alert.key,status:'SENT'});
      } catch {
        this.retryAfter.set(alert.key,this.now()+60000);
        // Do not expose credentials or SMTP response bodies in status responses.
        results.push({key:alert.key,status:'FAILED'});
      } finally { this.inFlight.delete(alert.key); }
    }
    return results;
  }
}
