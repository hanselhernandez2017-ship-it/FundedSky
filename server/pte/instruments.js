// Paper Trading Engine (PTE): market ids between SkyX and the engine, and the leverage class of a PTE instrument.
// Pure (no network, no database). Plan: /tmp/team/pte/plan.md, section 2 ("Leverage per market class", "Markets").
//
// Ours (server/trade/instruments.js)        PTE (Instrument.instrumentId, kind PERPETUAL_LINEAR)
//   BTC-PERP                           <->    BTCUSDT-PERP
//   KPEPE-PERP (Hyperliquid kPEPE)     <->    1000PEPEUSDT-PERP   (both are 1,000 PEPE per unit; confirm with the engine team)
//   XYZ-AAPL-PERP (HIP-3 stocks etc.)  <->    AAPLUSDT-PERP (base AAPL): every live engine instrument is quoted in USDT, stocks
//                                             too, so the class comes from the reviewed market table (server/pte/classes.js), not
//                                             the quote: a base the table classes as a stock, index or commodity is our
//                                             XYZ-<SYM>-PERP (WTIOIL -> XYZ-CL-PERP, SKHY -> XYZ-SKHX-PERP, SP500 -> XYZ-SP500-PERP),
//                                             so its tab, leverage class, maximum leverage and fee class are the same as on our
//                                             engine (owner, Dec 28 2026). A crypto base, or one the table does not know, is
//                                             <SYM>-PERP (SPX = the SPX6900 coin -> SPX-PERP); an unknown base is logged once for
//                                             review. The quote does not matter (AAPL-PERP, AAPLUSD-PERP, AAPLUSDT-PERP map alike).
//                                             An explicit override still wins.
//
// Old ids (before Dec 28 2026 the engine's AAPLUSDT-PERP was our AAPL-PERP, classed as crypto): canon('AAPL-PERP') -> 'XYZ-AAPL-PERP'
// (canon('WTIOIL-PERP') -> 'XYZ-CL-PERP') and aliases('XYZ-AAPL-PERP') -> ['XYZ-AAPL-PERP', 'AAPL-PERP'], so rows and links saved under
// the old id still resolve (trade_fills rows are never rewritten: the table refuses UPDATE). canon is for an id no current list has:
// callers look the id up as it is first (SPX-PERP is a listed crypto market).
//
// The engine's instrument list (GET /v1/instruments) is the truth: pass it to map() and every id resolves from Instrument.base and
// .quote. Without a list, toPte() falls back to the <SYM>USDT-PERP convention for main-dex crypto only and returns null for anything
// else, so a stock, index, metal or energy market is never sent to a crypto instrument by guesswork. FUTURE instruments (dated,
// e.g. CME) are not perps and never map to one of our markets.
'use strict';
const rules = require('../rules');
const INS = require('../trade/instruments');
const CLS = require('./classes');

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

// Our id for a stock, index or commodity: by the engine's market table first (an engine base: 'WTIOIL' -> 'XYZ-CL-PERP'; a crypto base
// such as SPX -> null), else a symbol on the xyz lists ('LLY' -> 'XYZ-LLY-PERP'), else null
const tradfiId = (sym) => { const s = up(sym); if (!s) return null; const r = CLS.ofBase(s); if (r) return r.cat === 'crypto' ? null : r.id; return INS.catOf('xyz', s) ? 'XYZ-' + s + '-PERP' : null; };
// Our current id for any id we ever used for an engine instrument: the old one-part id of a stock, index or commodity
// ('AAPL-PERP', 'WTIOIL-PERP') becomes its xyz id; every other id (crypto, already xyz, not an id) comes back unchanged (upper case when it is an id)
function canon(id) { const o = parseOurs(id); if (!o) return String(id == null ? '' : id); if (!o.dex) { const t = tradfiId(o.sym); if (t) return t; } return up(id); }
// Every id a market of ours may be saved under: [id, old one-part ids] for a current stock, index or commodity id (XYZ-AAPL-PERP ->
// AAPL-PERP; XYZ-CL-PERP -> WTIOIL-PERP, the engine's base), [id] for any other id (a one-part id is never widened: SPX-PERP is a
// crypto market of its own)
function aliases(id) {
  const c = up(id); const o = parseOurs(c); if (!o || o.dex !== 'XYZ') return [String(id == null ? '' : id)];
  const r = CLS.ofId(c); const old = r ? [r.base + '-PERP'] : tradfiId(o.sym) === c ? [o.sym + '-PERP'] : [];
  return [c].concat(old.filter((x) => x !== c && canon(x) === c));
}

// Split one of our ids: { dex: '' | 'XYZ', sym } or null
function parseOurs(id) {
  const s = up(id); if (!ID_RE.test(s)) return null; const p = s.split('-'); if (p[p.length - 1] !== 'PERP') return null; p.pop();
  if (p.length === 1) return { dex: '', sym: p[0] }; if (p.length === 2) return { dex: p[0], sym: p[1] }; return null;
}
// Kinds the engine might use for a linear perp (the spec says PERPETUAL_LINEAR; others are read the same, case-insensitive)
const PERP_KINDS = ['PERPETUAL_LINEAR', 'PERPETUAL', 'PERP', 'LINEAR_PERPETUAL'];
const kindOf = (k) => { const s = up(k).replace(/[\s-]+/g, '_'); return !s || PERP_KINDS.includes(s) ? 'PERPETUAL_LINEAR' : s; };
// Instrument statuses that mean "open for trading" (the spec says TRADING); anything else is shown as that status (halted)
const OPEN_STATUS = ['TRADING', 'OPEN', 'ACTIVE'];
const statusOf = (v) => { const s = up(v); return !s || OPEN_STATUS.includes(s) ? 'TRADING' : s; };
// An engine instrument (object) or id (string) -> { base, quote, kind } or null. An object with base and quote is read from those
// (its id can be any shape: BTCUSDT-PERP, BTC-USDT-PERP, BTC_USDT_PERP, BTCUSDT). A bare id is read as <BASE><QUOTE>-PERP,
// <BASE>-<QUOTE>-PERP or <BASE>_<QUOTE>_PERP.
function parsePte(x) {
  if (isObj(x)) {
    const kind = kindOf(x.kind); const base = up(x.base); const quote = up(x.quote);
    if (base && quote) return { base, quote, kind, id: String(x.instrumentId || '') };
    x = x.instrumentId;
  }
  const s = up(x); if (!s || !PTE_ID_RE.test(s)) return null;
  const m = /^(.+)[-_]PERP$/.exec(s); if (!m) return null;
  const parts = m[1].split(/[-_]/);
  if (parts.length === 2) return parts[0] && QUOTES.includes(parts[1]) ? { base: parts[0], quote: parts[1], kind: 'PERPETUAL_LINEAR', id: String(x) } : null;
  if (parts.length !== 1) return null;
  const pair = parts[0]; const q = QUOTES.find((qq) => pair.endsWith(qq) && pair.length > qq.length);
  if (q) return { base: pair.slice(0, -q.length), quote: q, kind: 'PERPETUAL_LINEAR', id: String(x) };
  // a bare <BASE>-PERP id with no quote (AAPL-PERP): only a base the market table or the xyz lists know, read as quoted in USD
  return tradfiId(pair) ? { base: pair, quote: 'USD', kind: 'PERPETUAL_LINEAR', id: String(x) } : null;
}

// An engine base the market table does not know: shown as crypto, one log line per base (Back Office diagnostics lists them too)
const unknownSaid = new Set();
function unknownBase(base, pid) { const b = up(base).slice(0, 30); if (unknownSaid.has(b) || unknownSaid.size > 500) return; unknownSaid.add(b); console.log('[pte] engine base ' + b + ' (' + String(pid).slice(0, 40) + ') is not in the market table (server/pte/classes.js): shown as crypto until it is reviewed'); }

// Why an engine instrument does not map to one of our perps, or { ours } (unclassed: true for a base the table does not know) when
// it does. For the diagnostics page and map().
function explain(x, overrides) {
  const pid = isObj(x) ? String(x.instrumentId || '') : String(x == null ? '' : x);
  if (!pid) return { reason: 'no instrumentId' };
  const ov = isObj(overrides) ? overrides : {};
  if (ov[pid]) return parseOurs(ov[pid]) ? { ours: up(ov[pid]) } : { reason: 'override ' + String(ov[pid]).slice(0, 40) + ' is not an id of ours' };
  const p = parsePte(x);
  if (!p) return { reason: isObj(x) ? 'cannot read base/quote (base ' + JSON.stringify(x.base == null ? null : String(x.base).slice(0, 20)) + ', quote ' + JSON.stringify(x.quote == null ? null : String(x.quote).slice(0, 20)) + ', id not <BASE><QUOTE>-PERP)' : 'id is not <BASE><QUOTE>-PERP' };
  if (p.kind !== 'PERPETUAL_LINEAR') return { reason: 'kind ' + p.kind.slice(0, 30) + ' is not a linear perpetual' };
  // the class is the market table's (server/pte/classes.js), whatever the quote; a base it does not know is crypto, logged once
  const row = CLS.ofBase(p.base); if (!row) unknownBase(p.base, pid);
  const id = row ? row.id : symFromBase(p.base) + '-PERP';
  return ID_RE.test(id) ? Object.assign({ ours: id }, row ? {} : { unclassed: true }) : { reason: 'base ' + p.base.slice(0, 30) + ' is not a valid symbol of ours' };
}

// Our id for an engine instrument (object or id), or null when it is not one of our perps (FUTURE, unknown shape, or a base that
// is not a valid symbol of ours). overrides: { 'NVDAUSD-PERP': 'XYZ-NVDA-PERP' } wins first (engine id -> our id).
function fromPte(x, overrides) { return explain(x, overrides).ours || null; }

// The engine id for one of our ids, or null. list: the engine's instruments (GET /v1/instruments); with it, only an instrument
// that exists and is a perp. Without it: <BASE>USDT-PERP for main-dex crypto only. overrides: { 'XYZ-NVDA-PERP': 'NVDAUSD-PERP' }.
function toPte(ours, list, overrides) {
  const o0 = parseOurs(ours); if (!o0) return null; const key = canon(ours); const o = parseOurs(key);
  const ov = isObj(overrides) ? overrides : {}; const ovk = Object.keys(ov).find((k) => up(k) === key) || Object.keys(ov).find((k) => up(k) === up(ours));
  if (ovk) return PTE_ID_RE.test(String(ov[ovk])) ? String(ov[ovk]) : null;
  // the id as it is first (SPX-PERP can be a listed crypto market), then the current id of an old one (AAPL-PERP)
  if (Array.isArray(list)) { const m = map(list); return m.toPte[up(ours)] || m.toPte[key] || null; }
  if (o.dex) return null;
  return baseFromSym(o.sym) + 'USDT-PERP';
}

// Both directions from the engine's list: { toPte: { 'BTC-PERP': 'BTCUSDT-PERP' }, fromPte: { ... }, unmapped: [engine ids],
// skipped: [{ pteId, reason }] }. When two engine instruments land on the same id of ours (BTCUSDT-PERP and BTCUSDC-PERP), USDT
// wins, then USDC, then USD; the other is listed in unmapped. overrides as in fromPte (engine id -> our id).
function map(list, overrides) {
  const out = { toPte: {}, fromPte: {}, unmapped: [], skipped: [] }; const rank = {};
  const skip = (pteId, reason) => { out.unmapped.push(pteId); out.skipped.push({ pteId, reason }); };
  for (const ins of Array.isArray(list) ? list : []) {
    const pid = isObj(ins) ? String(ins.instrumentId || '') : String(ins || '');
    const ex = explain(ins, overrides); if (!pid) { out.skipped.push({ pteId: '', reason: ex.reason }); continue; }
    const ours = ex.ours; const p = parsePte(ins);
    if (!ours) { skip(pid, ex.reason); continue; }
    const r = p ? QUOTES.indexOf(p.quote) : -1; const rr = r < 0 ? 99 : r;
    const prev = out.toPte[ours];
    if (prev && rank[ours] <= rr) { skip(pid, 'duplicate of ' + ours + ': ' + prev + ' kept (USDT, then USDC, then USD)'); continue; }
    if (prev) { delete out.fromPte[prev]; skip(prev, 'duplicate of ' + ours + ': ' + pid + ' kept (USDT, then USDC, then USD)'); }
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

module.exports = { QUOTES, PERP_KINDS, kindOf, statusOf, parseOurs, parsePte, explain, fromPte, toPte, map, levClass, levCap, symFromBase, baseFromSym, tradfiId, canon, aliases };
