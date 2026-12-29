// Journal for SkyX (perps) accounts: closed round trips built from trade_fills, in UTC.
// A round trip starts when a market goes from flat to a position and ends when it is flat again (or flips sides).
// P&L of a round trip = the realized P&L of its fills minus their fees. Funding is not split across trips; it is in the day's total.
'use strict';

const EPS = 1e-9;
const TAGS = { tp: 'Take Profit', sl: 'Stop Loss', liquidation: 'Liquidation', breach: 'Breach Close', close: 'Close All' };
// Market id -> what traders see: BTC-PERP -> BTC, XYZ-TSLA-PERP -> TSLA (the instrument symbol, as in server/trade/instruments.js)
function marketLabel(id) {
  const parts = String(id || '').replace(/-PERP$/, '').split('-');
  return parts[parts.length - 1] || String(id || '');
}
const tagOf = (kind) => TAGS[kind] || 'Manual';
const r2 = (v) => Math.round(v * 100) / 100;
const iso = (v) => new Date(v).toISOString();

// 90m, 3h 20m, 2d 4h
function holdLabel(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return m + 'm';
  if (m < 1440) return Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '');
  const h = Math.round(m / 60); return Math.floor(h / 24) + 'd' + (h % 24 ? ' ' + (h % 24) + 'h' : '');
}

// Coins for the list: up to 4 decimals, no trailing zeros
const qtyOf = (v) => Number(Number(v).toFixed(4));

// fills: rows of trade_fills (acct_id, market, side, sz, fee, realized, kind, created_at, id), plus fs for the account id the trader sees.
// Returns closed round trips in time order: { acct, day, ts, ins, side, qty, pnl, hold, holdMin, tag } (holdMin: whole minutes)
function roundTrips(fills) {
  const sorted = fills.slice().sort((a, b) => (a.acct_id === b.acct_id ? Number(a.id) - Number(b.id) : String(a.acct_id).localeCompare(String(b.acct_id))));
  const st = new Map(); const out = [];
  for (const f of sorted) {
    const key = f.acct_id + '|' + f.market; const sz = Number(f.sz); if (!(sz > 0)) continue;
    const delta = f.side === 'buy' ? sz : -sz; let s = st.get(key);
    if (!s) { s = { pos: 0, trip: null }; st.set(key, s); }
    const fee = Number(f.fee) || 0; const re = Number(f.realized) || 0; const ts = new Date(f.created_at);
    if (Math.abs(s.pos) < EPS) { s.pos = 0; s.trip = { openAt: ts, dir: delta > 0 ? 'Long' : 'Short', max: 0, pnl: 0 }; }
    s.trip.pnl += re - fee;
    const next = s.pos + delta;
    s.trip.max = Math.max(s.trip.max, Math.abs(next), Math.abs(s.pos));
    const flat = Math.abs(next) < EPS; const flipped = !flat && Math.sign(next) !== Math.sign(s.pos) && s.pos !== 0;
    if (flat || flipped) {
      const t = s.trip;
      out.push({ acct: f.fs, acctId: f.acct_id, day: iso(ts).slice(0, 10), ts: iso(ts), ins: marketLabel(f.market), side: t.dir, qty: qtyOf(t.max), pnl: r2(t.pnl), hold: holdLabel(ts - t.openAt), holdMin: Math.max(0, Math.round((ts - t.openAt) / 60000)), holdMs: Math.max(0, ts - t.openAt), tag: tagOf(f.kind) });
      s.pos = flat ? 0 : next; s.trip = flat ? null : { openAt: ts, dir: next > 0 ? 'Long' : 'Short', max: Math.abs(next), pnl: 0 };
    } else s.pos = next;
  }
  return out.sort((a, b) => new Date(a.ts) - new Date(b.ts));
}

module.exports = { marketLabel, roundTrips, holdLabel, tagOf };
