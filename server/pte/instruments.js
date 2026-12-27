// Paper Trading Engine (PTE): market ids between FundedSky Trade and the engine, and the leverage class of a PTE instrument.
// Pure (no network, no database). Plan: /tmp/team/pte/plan.md, section 2 ("Leverage per market class", "Markets").
//
// Ours (server/trade/instruments.js)        PTE (Instrument.instrumentId, kind PERPETUAL_LINEAR)
//   BTC-PERP                           <->    BTCUSDT-PERP
//   KPEPE-PERP (Hyperliquid kPEPE)     <->    1000PEPEUSDT-PERP   (both are 1,000 PEPE per unit; confirm with the engine team)
//   XYZ-NVDA-PERP (HIP-3 stocks etc.)  <->    no convention: only when the engine's list or an explicit override has it
//
// The engine's instrument list (GET /v1/instruments) is the truth: pass it to map() and every id resolves from Instrument.base and
// .quote. Without a list, toPte() falls back to the <SYM>USDT-PERP convention for main-dex crypto only and returns null for anything
// else, so a stock, index, metal or energy market is never sent to a crypto instrument by guesswork. FUTURE instruments (dated,
// e.g. CME) are not perps and never map to one of our markets.
'use strict';
const rules = require('../rules');

const QUOTES = ['USDT', 'USDC', 'USD'];
// Hyperliquid's k-prefixed coins are 1,000 units of the coin, as Binance-style 1000<SYM> contracts are
const K_PREFIX = /^K([A-Z0-9]{2,})$/;
const ID_RE = /^[A-Z0-9]{1,20}(-[A-Z0-9]{1,20}){1,2}$/;
const PTE_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const up = (s) => String(s == null ? '' : s).trim().toUpperCase();
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// Our main-dex symbol for an engine base ('1000PEPE' -> 'KPEPE', 'BTC' -> 'BTC') and back
const symFromBase = (b) => { b = up(b); return /^1000[A-Z0-9]+$/.test(b) ? 'K' + b.slice(4) : b; };
const baseFromSym = (s) => { s = up(s); const m = K_PREFIX.exec(s); return m && ['KPEPE', 'KSHIB', 'KBONK', 'KFLOKI', 'KLUNC', 'KDOGS', 'KNEIRO'].includes(s) ? '1000' + m[1] : s; };

// Split one of our ids: { dex: '' | 'XYZ', sym } or null
function parseOurs(id) {
  const s = up(id); if (!ID_RE.test(s)) return null; const p = s.split('-'); if (p[p.length - 1] !== 'PERP') return null; p.pop();
  if (p.length === 1) return { dex: '', sym: p[0] }; if (p.length === 2) return { dex: p[0], sym: p[1] }; return null;
}
// An engine instrument (object) or id (string) -> { base, quote, kind } or null. A bare id is read as <BASE><QUOTE>-PERP.
function parsePte(x) {
  if (isObj(x)) {
    const kind = up(x.kind) || 'PERPETUAL_LINEAR'; const base = up(x.base); const quote = up(x.quote);
    if (base && quote) return { base, quote, kind, id: String(x.instrumentId || '') };
    x = x.instrumentId;
  }
  const s = up(x); if (!s || !PTE_ID_RE.test(s) || !s.endsWith('-PERP')) return null;
  const pair = s.slice(0, -5); const q = QUOTES.find((qq) => pair.endsWith(qq) && pair.length > qq.length);
  return q ? { base: pair.slice(0, -q.length), quote: q, kind: 'PERPETUAL_LINEAR', id: String(x) } : null;
}

// Our id for an engine instrument (object or id), or null when it is not one of our perps (FUTURE, unknown shape, or a base that
// is not a valid symbol of ours). overrides: { 'NVDAUSD-PERP': 'XYZ-NVDA-PERP' } wins first (engine id -> our id).
function fromPte(x, overrides) {
  const pid = isObj(x) ? String(x.instrumentId || '') : String(x == null ? '' : x);
  const ov = isObj(overrides) ? overrides : {}; if (pid && ov[pid]) return parseOurs(ov[pid]) ? up(ov[pid]) : null;
  const p = parsePte(x); if (!p || p.kind !== 'PERPETUAL_LINEAR') return null;
  const id = symFromBase(p.base) + '-PERP'; return ID_RE.test(id) ? id : null;
}

// The engine id for one of our ids, or null. list: the engine's instruments (GET /v1/instruments); with it, only an instrument
// that exists and is a perp. Without it: <BASE>USDT-PERP for main-dex crypto only. overrides: { 'XYZ-NVDA-PERP': 'NVDAUSD-PERP' }.
function toPte(ours, list, overrides) {
  const o = parseOurs(ours); if (!o) return null; const key = up(ours);
  const ov = isObj(overrides) ? overrides : {}; const ovk = Object.keys(ov).find((k) => up(k) === key);
  if (ovk) return PTE_ID_RE.test(String(ov[ovk])) ? String(ov[ovk]) : null;
  if (Array.isArray(list)) { const m = map(list); return m.toPte[key] || null; }
  if (o.dex) return null;
  return baseFromSym(o.sym) + 'USDT-PERP';
}

// Both directions from the engine's list: { toPte: { 'BTC-PERP': 'BTCUSDT-PERP' }, fromPte: { ... }, unmapped: [engine ids] }.
// When two engine instruments land on the same id of ours (BTCUSDT-PERP and BTCUSDC-PERP), USDT wins, then USDC, then USD; the
// other is listed in unmapped. overrides as in fromPte (engine id -> our id).
function map(list, overrides) {
  const out = { toPte: {}, fromPte: {}, unmapped: [] }; const rank = {};
  for (const ins of Array.isArray(list) ? list : []) {
    const pid = isObj(ins) ? String(ins.instrumentId || '') : String(ins || ''); if (!pid) continue;
    const ours = fromPte(ins, overrides); const p = parsePte(ins);
    if (!ours) { out.unmapped.push(pid); continue; }
    const r = p ? QUOTES.indexOf(p.quote) : -1; const rr = r < 0 ? 99 : r;
    const prev = out.toPte[ours];
    if (prev && rank[ours] <= rr) { out.unmapped.push(pid); continue; }
    if (prev) { delete out.fromPte[prev]; out.unmapped.push(prev); }
    out.toPte[ours] = pid; out.fromPte[pid] = ours; rank[ours] = rr;
  }
  return out;
}

// Our leverage class (rules.levClass: btc_eth | top10 | crypto | equity | metals_energy | fx) for an engine instrument or id.
// S: a trade snapshot (its own top10 list wins). Unmapped instruments are 'fx' (off), like unknown markets on our engine.
function levClass(x, S, overrides) { const ours = fromPte(x, overrides); return ours ? rules.levClass(ours, S) : 'fx'; }
// The highest leverage this account may use on an engine instrument: our class cap, never above the instrument's maxLeverage.
// 0 = the account cannot trade it. The proxy enforces this (the engine has one account-wide maxLeverage).
function levCap(S, x, overrides) {
  const ours = fromPte(x, overrides); if (!ours) return 0;
  const mx = isObj(x) ? Number(x.maxLeverage) : NaN; const o = parseOurs(ours);
  return rules.levCap(S, Object.assign({ sym: o.sym, dex: o.dex }, o.dex ? {} : { cat: 'crypto' }, Number.isFinite(mx) && mx > 0 ? { maxLev: mx } : {}));
}

module.exports = { QUOTES, parseOurs, parsePte, fromPte, toPte, map, levClass, levCap, symFromBase, baseFromSym };
