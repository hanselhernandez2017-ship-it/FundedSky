/* History as CSV: the columns, the date range and the file text. No DOM and no imports (tools/qa/trade2_pro_tools.test.js).
   Times are UTC (ISO 8601). Numbers are written plain: no thousands separators, currency signs or exponents. */

const iso = (ms) => (ms ? new Date(ms).toISOString() : '');

export function plain(n) {
  if (n == null || !Number.isFinite(n)) return '';
  const s = String(n);
  return s.indexOf('e') < 0 ? s : n.toFixed(20).replace(/\.?0+$/, '');
}
const money = (n) => (n == null || !Number.isFinite(n) ? '' : plain(Number(n.toFixed(8))));

/* the time a row is filtered and listed by, the same as the History tab */
export const timeOf = (kind, r) => (kind === 'orders' ? r.updatedAt || r.createdAt : r.time) || 0;

const COLUMNS = {
  orders: [['Created (UTC)', (r) => iso(r.createdAt)], ['Updated (UTC)', (r) => iso(r.updatedAt)], ['Order ID', (r) => r.id], ['Client Order ID', (r) => r.clientId], ['Market', (r) => r.market], ['Side', (r) => r.side], ['Type', (r) => r.type], ['Time In Force', (r) => r.tif], ['Reduce Only', (r) => (r.reduceOnly ? 'true' : 'false')], ['Size', (r) => plain(r.size)], ['Filled', (r) => plain(r.filled)], ['Price', (r) => plain(r.price)], ['Trigger Price', (r) => plain(r.triggerPrice)], ['Average Fill Price', (r) => plain(r.avgFillPrice)], ['Status', (r) => r.status], ['Reason', (r) => r.reason], ['Leverage', (r) => plain(r.leverage)]],
  fills: [['Time (UTC)', (r) => iso(r.time)], ['Trade ID', (r) => r.id], ['Order ID', (r) => r.orderId], ['Market', (r) => r.market], ['Side', (r) => r.side], ['Direction', (r) => r.direction], ['Price', (r) => plain(r.price)], ['Size', (r) => plain(r.size)], ['Value', (r) => money(r.price * r.size)], ['Fee', (r) => plain(r.fee)], ['Liquidity', (r) => r.liquidity], ['Realized PnL', (r) => plain(r.realizedPnl)], ['Kind', (r) => r.kind]],
  funding: [['Time (UTC)', (r) => iso(r.time)], ['Market', (r) => r.market], ['Position Side', (r) => r.side], ['Position Size', (r) => plain(r.positionSize)], ['Funding Rate', (r) => plain(r.rate)], ['Payment', (r) => plain(r.payment)]]
};

/* numbers stay numbers; text that a spreadsheet would read as a formula gets a leading quote */
function cell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-[0-9.]+$/.test(s))) s = '\'' + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/* 'YYYY-MM-DD' -> ms at 00:00 UTC, or null */
export function dayStart(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d))) return null;
  const t = Date.parse(d + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d ? t : null;
}

/* rows from `from` to `to` (both days included), oldest first */
export function inRange(kind, rows, from, to) {
  const a = dayStart(from);
  const b = dayStart(to) + 86400e3;
  return rows.filter((r) => { const t = timeOf(kind, r); return t >= a && t < b; }).sort((x, y) => timeOf(kind, x) - timeOf(kind, y));
}

export function toCsv(kind, rows) {
  const cols = COLUMNS[kind];
  return [cols.map((c) => c[0])].concat(rows.map((r) => cols.map((c) => c[1](r)))).map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n';
}
