import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const number = value => value === null || value === undefined || value === '' ? null : (Number.isFinite(Number(value)) ? Number(value) : null);
const key = row => `${row['instrument-type'] || row.instrument_type || ''}|${row.symbol || row.contract_symbol || ''}`;
const signed = (value, effect) => {
  const n = number(value);
  if (n === null) return null;
  return effect === 'Debit' ? -Math.abs(n) : effect === 'Credit' ? Math.abs(n) : n;
};

// Rebuild FIFO lots from immutable broker events. Cash transfers never enter trade P/L.
export function reconcileTransactions(transactions, positions) {
  const lots = new Map();
  const realized = [];
  const issues = [];
  const cashFlows = [];
  const sorted = [...transactions].sort((a, b) => String(a['executed-at'] || a['transaction-date'] || '').localeCompare(String(b['executed-at'] || b['transaction-date'] || '')) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
  for (const tx of sorted) {
    const action = String(tx.action || '');
    if (!/^(Buy|Sell) to (Open|Close)$/.test(action)) {
      cashFlows.push(tx);
      if (tx.symbol && /assignment|exercise|expiration|transfer/i.test(`${tx['transaction-sub-type']} ${tx['transaction-type']}`)) issues.push({ symbol: tx.symbol, reason: 'Non-fill inventory event requires reconciliation', transactionId: tx.id });
      continue;
    }
    const quantity = number(tx.quantity);
    const value = signed(tx.value, tx['value-effect']);
    const time = tx['executed-at'] || tx['transaction-date'];
    if (!(quantity > 0) || value === null || !Number.isFinite(Date.parse(time))) {
      issues.push({ symbol: tx.symbol, reason: 'Invalid fill quantity, cash value, or timestamp', transactionId: tx.id });
      continue;
    }
    const fees = ['commission', 'clearing-fees', 'regulatory-fees'].reduce((sum, field) => sum + Math.abs(number(tx[field]) || 0), 0);
    const net = signed(tx['net-value'], tx['net-value-effect']) ?? (value - fees);
    const instrument = key(tx);
    if (!lots.has(instrument)) lots.set(instrument, []);
    const inventory = lots.get(instrument);
    const side = action.startsWith('Sell') ? 'Short' : 'Long';
    if (action.endsWith('Open')) {
      inventory.push({ id: String(tx.id), symbol: tx.symbol, instrumentType: tx['instrument-type'], side, quantity, remaining: quantity, openedAt: time, grossPerUnit: value / quantity, netPerUnit: net / quantity, orderId: tx['order-id'] || null });
      continue;
    }
    let remaining = quantity;
    for (const lot of inventory) {
      if (!remaining) break;
      if (lot.side === side || lot.remaining <= 0) continue;
      const matched = Math.min(lot.remaining, remaining);
      const pnl = matched * (lot.netPerUnit + net / quantity);
      realized.push({ openingTransactionId: lot.id, closingTransactionId: String(tx.id), symbol: tx.symbol, quantity: matched, openedAt: lot.openedAt, closedAt: time, realizedPnl: pnl, openingCreditDebit: lot.grossPerUnit * matched });
      lot.remaining -= matched;
      remaining -= matched;
    }
    if (remaining) issues.push({ symbol: tx.symbol, reason: 'Closing fill has no matching opening history', transactionId: tx.id, quantity: remaining });
  }
  const openLots = [...lots.values()].flat().filter(lot => lot.remaining > 0);
  const broker = new Map();
  for (const row of positions) {
    const qty = number(row.quantity);
    if (qty === null) { issues.push({ symbol: row.symbol, reason: 'Invalid broker quantity' }); continue; }
    const k = key(row);
    broker.set(k, (broker.get(k) || 0) + Math.abs(qty) * (String(row['quantity-direction']).toLowerCase() === 'short' ? -1 : 1));
  }
  const computed = new Map();
  for (const lot of openLots) {
    const k = `${lot.instrumentType}|${lot.symbol}`;
    computed.set(k, (computed.get(k) || 0) + lot.remaining * (lot.side === 'Short' ? -1 : 1));
  }
  for (const k of new Set([...broker.keys(), ...computed.keys()])) {
    if (Math.abs((broker.get(k) || 0) - (computed.get(k) || 0)) > 1e-8) issues.push({ symbol: k.split('|')[1], reason: 'Fill inventory differs from broker positions', brokerQuantity: broker.get(k) || 0, ledgerQuantity: computed.get(k) || 0 });
  }
  const monthly = {};
  for (const fill of realized) {
    const month = String(fill.closedAt).slice(0, 7);
    monthly[month] = (monthly[month] || 0) + fill.realizedPnl;
  }
  return { status: issues.length ? 'UNRECONCILED' : 'RECONCILED', issues, openLots, realized, monthlyRealizedPnlAfterFees: monthly, nonTradeEvents: cashFlows.length };
}

export class TradeLedger {
  constructor(filename) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS transactions (account TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(account,id)); CREATE TABLE IF NOT EXISTS reconciliation (account TEXT PRIMARY KEY, updated_at TEXT NOT NULL, payload TEXT NOT NULL);');
  }
  read(account) {
    const row = this.db.prepare('SELECT updated_at, payload FROM reconciliation WHERE account=?').get(account);
    return row ? { ...JSON.parse(row.payload), updatedAt: row.updated_at, accountNumber: account } : null;
  }
  ingest(account, transactions, positions, now = new Date()) {
    if (!account || !Array.isArray(transactions) || !Array.isArray(positions)) throw new Error('Complete account history and positions required');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const insert = this.db.prepare('INSERT INTO transactions VALUES (?,?,?) ON CONFLICT(account,id) DO UPDATE SET payload=excluded.payload');
      for (const tx of transactions) {
        if (tx.id === undefined || tx.id === null || (tx['account-number'] && tx['account-number'] !== account)) throw new Error('Transaction identity/account mismatch');
        insert.run(account, String(tx.id), JSON.stringify(tx));
      }
      const history = this.db.prepare('SELECT payload FROM transactions WHERE account=?').all(account).map(row => JSON.parse(row.payload));
      const result = reconcileTransactions(history, positions);
      this.db.prepare('INSERT INTO reconciliation VALUES (?,?,?) ON CONFLICT(account) DO UPDATE SET updated_at=excluded.updated_at,payload=excluded.payload').run(account, now.toISOString(), JSON.stringify(result));
      this.db.exec('COMMIT');
      return this.read(account);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  close() { this.db.close(); }
}

// Confirm entry only when the whole grouped package maps unambiguously to reconciled open lots.
export function enrichReportFromLedger(report, ledger) {
  report.tradeLedger = ledger ? { status: ledger.status, updatedAt: ledger.updatedAt, issues: ledger.issues, monthlyRealizedPnlAfterFees: ledger.monthlyRealizedPnlAfterFees } : { status: 'UNAVAILABLE' };
  if (!ledger || ledger.status !== 'RECONCILED') return;
  const usage = new Map();
  const rows = (report.tickers || []).flatMap(t => t.positions || []);
  const legsFor = row => row.strategy_legs || row.legs || row.view?.strategy_legs || [];
  for (const row of rows) for (const leg of legsFor(row)) {
    const symbol = leg.contract_symbol || leg.symbol;
    usage.set(symbol, (usage.get(symbol) || 0) + 1);
  }
  for (const row of rows) {
    const legs = legsFor(row);
    if (!legs.length || legs.some(leg => usage.get(leg.contract_symbol || leg.symbol) !== 1)) continue;
    const selected = [];
    let valid = true;
    for (const leg of legs) {
      const symbol = leg.contract_symbol || leg.symbol;
      const matching = ledger.openLots.filter(lot => lot.symbol === symbol);
      if (!matching.length || Math.abs(matching.reduce((s,l) => s+l.remaining,0) - Math.abs(Number(leg.quantity))) > 1e-8) { valid = false; break; }
      selected.push(...matching);
    }
    if (!valid) continue;
    const dates = [...new Set(selected.map(lot => lot.openedAt.slice(0,10)))];
    // Different entry dates may represent adjustments; never invent an original package entry.
    if (dates.length !== 1) continue;
    row.confirmed_entry_date = dates[0];
    row.entry_date_source = 'BROKER_FILL_HISTORY';
    const expiry = row.expiration_date || row.expiration_cycle || legs.map(l => l.expiration_date || l['expires-at']).filter(Boolean).sort()[0];
    if (expiry && Number.isFinite(Date.parse(expiry))) {
      row.confirmed_dte_at_entry = Math.round((Date.parse(String(expiry).slice(0,10)) - Date.parse(dates[0])) / 86400000);
      row.dte_at_entry_source = 'BROKER_FILL_HISTORY';
    }
    row.confirmed_opening_credit_usd = selected.filter(l => l.instrumentType === 'Equity Option').reduce((sum,lot) => sum+lot.grossPerUnit*lot.remaining,0);
    row.opening_credit_debit_source = 'BROKER_FILL_HISTORY';
    row.broker_opening_transaction_ids = selected.map(l => l.id);
  }
}
