/* AREA: ticket. The order ticket (spec §6, §10.4) for the desktop column and the phone sheet (variant 'sheet', opts.side,
   opts.type). Files: view.js (markup), math.js (sums that mirror the engine), slider.js, leverage.js, confirm.js (the order
   confirm and One-Click). The gear opens the shell's Trading Settings (shell/settings.js). The inputs are written once per account and market and never re-rendered on ticks, so focus and typing are safe;
   ticks only update figures, the button and the banner.
   Easy-trading round: One-Click (confirm.js), size by risk (unit Risk $ / Risk %), Max Size Inside Limits (core/risk.js ruleSafeInfo),
   order templates (templates.js). */

import { paintCopyTicket, copyTicketAct } from '../copy/ticket.js';
import { esc, on, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { num, price as fmtPrice, size as fmtSize, usd, orderUsd, pairName, openingName } from '../core/format.js';
import { roundTo } from '../engine/adapter.js';
import { floorStep, parseNum, grouped, walkBook, split, maxOpen, flipFrees, estLiq, pctToPrice, priceToPct, depthAt } from './math.js';
import { ticketHtml, chipsHtml, TIPS } from './view.js';
import { slider } from './slider.js';
import { openLeverage } from './leverage.js';
import { openTradingSettings } from '../shell/settings.js';
import { confirmOrder, oneClickAllowed, oneClickOn, setOneClick, pendingToast } from './confirm.js';
import { sizeForRisk, ruleSafeInfo, stopSlip, unitLoss, shownLiq } from '../core/risk.js';
import { templatesHtml, templateAddHtml, bindTemplates, openSaveTemplate } from './templates.js';
import { orderBreachPrice } from '../core/breach.js';

/* What the trader last chose, so reopening the phone sheet keeps it. */
/* unit: null follows the saved Default Size Unit; the ticket's own switch lasts until that setting changes */
/* chd / cht: the chase order's max distance (%) and time limit (minutes), engine defaults 1% / 5 min.
   keep: the size kept after an order for Keep Size / Keep % (prefs.persistSize / persistPct), so the phone sheet reopens with it */
const memo = { type: 'market', stop: 'stop-market', tpsl: false, punit: 'roi', unit: null, def: null, trail: false, trunit: 'pct', lv: 1, be1: false, tr1: false, tr1u: 'pct', chd: '1', cht: '5', keep: null };
/* chase limits (engine.js chaseIn) and max slippage limits (engine.js slipIn; never above the engine's own bound) */
const CHASE_LIM = { maxLo: 0.1, maxHi: 10, ttlLo: 10, ttlHi: 3600 };
const SLIP_LO = 0.1;
const SLIP_HI = 10;

const MINUS = '\u2212';
const DASH = '\u2014';
/* Kept free under 100% so a tick in the price does not push a Max order over the available margin. */
const HEADROOM = 0.995;
const LEV_FIXED = 'Leverage is set by this account\u2019s rules.';

function mountTicket(el, ctx, opts) {
  const phone = opts.variant === 'sheet';
  el.classList.add('tk');
  if (phone) el.classList.add('tk-sheet');
  el.setAttribute('data-tour', 'ticket');
  const caps = ctx.engine.capabilities;
  const prefs = () => ctx.store.get().prefs || {};
  /* One-Click left on for another account (switched while this ticket was closed) goes off */
  if (prefs().oneClick && prefs().oneClickAcct !== ctx.store.get().accountId) setOneClick(ctx, false);
  const defUnit = () => (prefs().sizeUnit === 'usd' ? 'usd' : 'coin');
  const isRisk = (u) => u === 'risk' || u === 'riskp';
  const unitNow = () => { if (memo.def !== defUnit()) { memo.def = defUnit(); memo.unit = null; } return memo.unit || memo.def; };
  const first = opts.type || memo.type;
  const st = {
    type: first === 'stop' || first.startsWith('stop') ? 'stop' : first, stop: first.startsWith('stop-') ? first : memo.stop,
    side: opts.side || ctx.store.get().ticketSide || 'buy', unit: unitNow(), ro: false, tpsl: memo.tpsl, trail: memo.trail, lv: memo.lv, be1: memo.be1, tr1: memo.tr1,
    pct: null, bbo: false, seeded: false, src: { tp: 'price', sl: 'price' }, busy: false, lev: null, autoSide: false
  };
  const head = phone && opts.headerSlot ? opts.headerSlot : null;
  let tick = null;
  let pay = null;
  let book = null;
  let sl = null;
  let unsubs = [];
  let gen = 0;
  let closeConfirm = null;
  let closeChild = null;
  /* this account's fills of the last few seconds ({ id, at, market, side, size }): the engine keeps that depth taken for a few
     seconds (depthMs), so Max At Market leaves it out too */
  const took = [];
  let lastDepth = null;

  const q = (s) => el.querySelector(s);
  const qa = (s) => el.querySelectorAll(s);
  const hq = (s) => (head && head.querySelector(s)) || q(s);
  const input = (k) => q('[data-in="' + k + '"]');
  const read = (k) => { const x = input(k); return x ? parseNum(x.value) : null; };
  const write = (k, v) => { const x = input(k); const g = grouped(v); if (x && x.value !== g && document.activeElement !== x) x.value = g; };
  const force = (k, v) => { const x = input(k); if (x) x.value = grouped(v); };
  const put = (k, v) => { const x = q('[data-k="' + k + '"]'); if (x) setText(x, v); };
  /* what a preview label says when pressed or hovered, beyond the fixed text */
  let extra = {};
  /* take profit level shares the trader typed (level numbers) */
  const lpTyped = new Set();
  const tipText = (k) => TIPS[k] + (extra[k] ? ' ' + extra[k] : '');
  const PRICE_KEYS = ['price', 'trig', 'tp', 'sl', 'tra', 'lv1', 'lv2', 'lv3'];
  /* thousands separators while a field is not being typed in; prices also take the market's decimals */
  function tidy(x) {
    const n = parseNum(x.value);
    if (n == null) return;
    const m = ctx.market();
    x.value = PRICE_KEYS.includes(x.dataset.in) && n > 0 ? num(roundTo(n, m.tick), m.priceDecimals) : grouped(x.value);
  }
  const type = () => (st.type === 'stop' ? st.stop : st.type);
  const signedIn = () => ctx.store.get().session.signedIn;

  async function build() {
    unsubs.forEach((f) => f());
    unsubs = [];
    const my = ++gen;
    const m = ctx.market();
    const a = ctx.account();
    const lev = a ? await ctx.engine.getLeverage({ accountId: a.id, market: m.id }) : null;
    if (my !== gen) return;
    st.lev = lev || { leverage: Math.min(10, m.maxLeverage), max: m.maxLeverage, marginMode: 'cross' };
    /* a remembered order type this account does not offer: Market. The memory stays for an account that has it. */
    if (st.fell) { st.type = memo.type.startsWith('stop') ? 'stop' : memo.type; st.stop = memo.stop; }
    const was = st.type + st.stop;
    if (!caps.orderTypes.includes(type())) st.type = 'market';
    if (!caps.orderTypes.includes(st.stop)) st.stop = caps.orderTypes.find((k) => k.startsWith('stop')) || st.stop;
    st.fell = was !== st.type + st.stop;
    tick = null;
    pay = null;
    book = null;
    st.pct = null;
    st.bbo = false;
    st.seeded = false;
    st.autoSide = false;
    st.ro = false;
    el.innerHTML = ticketHtml(m, caps, phone);
    paintTemplates();
    if (head) head.innerHTML = '<span class="num tk-hp" data-k="hp"></span>' + chipsHtml(true);
    sl = slider(q('[data-slider]'), { min: 0, max: 100, step: 1, label: 'Percent of max size', ticks: [0, 25, 50, 75, 100], snap: 2, text: (v) => v + '%', onInput: setPct });
    if (isRisk(st.unit) && !input('unit').querySelector('[value="' + st.unit + '"]')) { st.unit = 'coin'; memo.unit = null; }
    input('unit').value = st.unit;
    if (input('tif')) input('tif').value = caps.tif.includes(prefs().tif) ? prefs().tif : 'gtc';
    if (input('tpsl')) input('tpsl').checked = st.tpsl;
    if (input('trail')) { input('trail').checked = st.trail; input('trunit').value = memo.trunit; }
    if (input('be1')) { input('be1').checked = st.be1; input('tr1').checked = st.tr1; input('tr1u').value = memo.tr1u; }
    if (!q('.tk-lvls')) st.lv = 1;
    qa('[data-in="punit"]').forEach((x) => { x.value = memo.punit; });
    if (input('chd')) { input('chd').value = memo.chd; input('cht').value = memo.cht; }
    st.slipEdit = false;
    /* Keep Size / Keep %: the size kept from the last order on this account and market (the phone sheet was closed after it) */
    const kp = memo.keep;
    if (kp && a && kp.acct === a.id && kp.market === m.id) {
      if (kp.pct != null && prefs().persistPct) st.refill = kp.pct;
      else if (kp.text && prefs().persistSize && kp.unit === st.unit) input('size').value = kp.text;
    }
    lpTyped.clear();
    paintShape();
    splitLevels();
    takeBookPrice();
    paint();
    unsubs = [
      ctx.engine.subscribe('ticker', { market: m.id }, (t) => { tick = t; follow(); paint(); }),
      ctx.engine.subscribe('book', { market: m.id, depth: caps.maxBookDepth || 40 }, (b) => { book = b; follow(); depthMoved(); }),
      a ? ctx.engine.subscribe('account', { accountId: a.id }, (p) => { pay = p; if (st.refill != null && tick) { const k = st.refill; st.refill = null; setPct(k); } else paint(); }) : () => {},
      a ? ctx.engine.subscribe('events', { accountId: a.id }, tookFill) : () => {}
    ];
  }

  /* Max At Market (our engine; st.lev.maxSlip from the server's limits): what a market order fills right now, by the engine's rule
     (math.js depthAt). null: not known (another order type, Reduce Only, no book, an engine (PTE) account, signed out). */
  function depthNow(m, side) {
    const slip = slipMax();
    const lv = book && (side === 'buy' ? book.asks : book.bids);
    if (!slip || !lv || !lv.length || !signedIn()) return null;
    return depthAt(lv, book.mid, side, slip, takenNow(m.id, side), m.sizeStep);
  }
  function takenNow(market, side) {
    const w = st.lev && st.lev.depthMs;
    const now = Date.now();
    while (took.length && (!w || now - took[0].at >= w)) took.shift();
    return took.reduce((sum, x) => sum + (x.market === market && x.side === side ? x.size : 0), 0);
  }
  /* fills that walked the book (not a liquidation or rule close, which close at the mark) */
  function tookFill(ev) {
    const f = ev && ev.type === 'fill' ? ev.data : null;
    if (!f || f.kind === 'liquidation' || f.kind === 'breach' || took.some((x) => x.id === f.id)) return;
    took.push({ id: f.id, at: Date.now(), market: f.market, side: f.side, size: f.size });
    if (st.lev && st.lev.depthMs) setTimeout(depthMoved, st.lev.depthMs + 50);
    depthMoved();
  }
  /* a new book (or depth given back): repaint only when Max At Market changed */
  function depthMoved() {
    if (type() !== 'market' || st.ro) return;
    const v = depthNow(ctx.market(), st.side);
    if (v !== lastDepth) paint();
  }

  /* Max slippage for market orders (our engine: st.lev.maxSlip, the engine's bound, from /api/trade/limits). The trader's own
     (prefs.maxSlipPct, percent) is used when it is lower; null on an engine (PTE) account, which has no such setting. */
  function slipMax() {
    const bound = st.lev && st.lev.maxSlip;
    if (!bound) return null;
    const own = +prefs().maxSlipPct;
    return own >= SLIP_LO && own / 100 < bound ? own / 100 : bound;
  }
  /* the percent sent with a market order: only when the trader set one below the engine's bound */
  function slipReq() {
    const bound = st.lev && st.lev.maxSlip;
    const v = slipMax();
    return bound && v != null && v < bound ? Math.round(v * 1e6) / 1e4 : null;
  }
  const pctTxt = (f) => num(f * 100, 3).replace(/\.?0+$/, '') + '%';
  /* the chase limits typed, checked as the engine checks them: { maxPct, ttlSec } or { bad } */
  function chaseOf() {
    const d = read('chd');
    const mins = read('cht');
    if (d == null || !(d >= CHASE_LIM.maxLo && d <= CHASE_LIM.maxHi)) return { bad: 'The max distance must be between ' + CHASE_LIM.maxLo + '% and ' + CHASE_LIM.maxHi + '%.', k: 'chd' };
    const ttl = mins == null ? NaN : Math.round(mins * 60);
    if (!(ttl >= CHASE_LIM.ttlLo && ttl <= CHASE_LIM.ttlHi)) return { bad: 'The time limit must be from 0.2 to 60 minutes.', k: 'cht' };
    return { maxPct: Math.round(d * 1e6) / 1e6, ttlSec: ttl };
  }

  /* BBO keeps the price on the best bid (buy) or ask (sell); a fresh Limit ticket starts once at the middle price. */
  function follow() {
    if (!book || !input('price')) return;
    const m = ctx.market();
    const best = st.side === 'buy' ? book.bids[0] : book.asks[0];
    if (st.bbo && best) write('price', best[0].toFixed(m.priceDecimals));
    else if (!st.seeded && type() === 'limit' && !input('price').value) { write('price', roundTo(book.mid, m.tick).toFixed(m.priceDecimals)); st.seeded = true; paint(); }
  }

  /* Which fields the chosen order type and side need. */
  function paintShape() {
    const t = type();
    const show = (sel, v) => { const x = q(sel); if (x) x.hidden = !v; };
    qa('[data-type]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.type === st.type)));
    qa('[data-stop]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.stop === st.stop)));
    qa('[data-side]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.side === st.side)));
    show('.tk-sub', st.type === 'stop');
    show('[data-f="trig"]', st.type === 'stop');
    show('[data-f="price"]', t === 'limit' || t === 'stop-limit');
    show('[data-act="bbo"]', t === 'limit');
    show('[data-act="mid"]', true);
    show('.tk-tifw', t === 'limit');
    show('[data-row="slip"]', t === 'market');
    show('[data-row="chase"]', t === 'chase');
    if (t !== 'market') st.slipEdit = false;
    show('[data-row="slipedit"]', t === 'market' && st.slipEdit);
    show('[data-row="when"]', st.type === 'stop');
  }

  /* Everything the ticket knows right now. */
  function derive() {
    const m = ctx.market();
    const a = (pay && pay.account) || ctx.account();
    const t = type();
    const pos = (pay && pay.positions.find((p) => p.market === m.id)) || null;
    const mark = tick ? tick.mark : 0;
    const limit = t === 'limit' || t === 'stop-limit' ? read('price') : null;
    const trig = st.type === 'stop' ? read('trig') : null;
    const px = limit != null && limit > 0 ? roundTo(limit, m.tick) : null;
    const tg = trig != null && trig > 0 ? roundTo(trig, m.tick) : null;
    /* a chase order rests at the best bid (buy) / ask (sell); a buy may move up by its max distance, and the engine checks margin there */
    const chasePx = t === 'chase' && book && book.bids.length && book.asks.length ? (st.side === 'buy' ? book.bids[0][0] : book.asks[0][0]) : null;
    const ch = t === 'chase' ? chaseOf() : null;
    const ref = px || chasePx || tg || mark;
    const capRef = t === 'chase' && st.side === 'buy' && ch && !ch.bad ? ref * (1 + ch.maxPct / 100) : ref;
    const lev = st.lev ? st.lev.leverage : 1;
    const closeOnly = !!a && (a.status === 'payout-review' || a.status === 'close-only' || (!!tick && tick.status === 'close-only'));
    const ro = closeOnly || st.ro;
    const opposite = !!pos && (pos.side === 'long') !== (st.side === 'buy');
    /* a market order that flips the position: the close fills first and gives its margin back (the engine's closeFrees) */
    const frees = t === 'market' ? flipFrees(pos, st.side, ref) : 0;
    let max = 0;
    if (ro) max = opposite ? pos.size : 0;
    else if (a && st.lev) max = maxOpen({ available: a.available, lev, ref: capRef, fee: m.takerFee, pos, side: st.side, step: m.sizeStep, frees });
    /* the account's position limit in this market (the server's rule, /api/trade/limits): what is left after the open position
       and the orders already waiting on this side. Closing the opposite position is never held back. */
    const marginMax = max;
    const cap = ro ? null : capOf(m, ref, mark);
    let capMax = null;
    if (cap != null) {
      const waiting = ((pay && pay.orders) || []).filter((o) => o.market === m.id && o.side === st.side && !o.reduceOnly).reduce((n, o) => n + Math.max(0, o.size - (o.filled || 0)), 0);
      const held = pos ? (opposite ? -pos.size : pos.size) : 0;
      capMax = Math.max(opposite ? pos.size : 0, floorStep(cap - held - waiting, m.sizeStep));
      max = Math.min(max, capMax);
    }
    /* a market order that opens or adds can be at most Max At Market (closing the opposite position never is held back) */
    const depth = t === 'market' && !ro ? depthNow(m, st.side) : null;
    if (depth != null) max = Math.min(max, Math.max(depth, opposite ? pos.size : 0));
    const typed = read('size');
    const has = typed != null && typed > 0;
    const long = st.side === 'buy';
    const dir = long ? 1 : -1;
    const slip = stopSlip(m, book);
    const funding = tick ? tick.funding || 0 : 0;
    /* a chase order carries no TP / SL on some accounts (caps.noChaseTpSl) */
    let tpslOk = !ro && !(t === 'chase' && caps.noChaseTpSl) && !(opposite && has && !isRisk(st.unit) && unitQty(typed, ref, m) <= pos.size);
    /* the price this order is expected to fill at: the walked book for a market order, the limit, or a stop's trigger plus slippage */
    const entryFor = (n) => {
      if (t === 'market') { const w = n && book ? walkBook(long ? book.asks : book.bids, n) : null; return w && w.avg ? w.avg : mark; }
      if (px) return px;
      if (chasePx) return chasePx;
      return tg ? tg * (1 + dir * slip) : mark;
    };
    const risk = isRisk(st.unit);
    let qty = 0;
    let riskUsd = 0;
    let riskStop = null;
    /* a trailing stop: risk, Max Size Inside Limits and the warnings use where it starts */
    const tr = tpslOk && st.tpsl ? trailOf(ref, long, m, t, px) : null;
    if (risk) {
      riskUsd = has ? (st.unit === 'riskp' ? typed / 100 * (a ? a.balance : 0) : typed) : 0;
      riskStop = tpslOk && st.tpsl ? (tr ? tr.start : tpslPrice({ m, ref, lev, long, qty: 0 }, 'sl')) : null;
      if (riskUsd > 0 && riskStop) {
        const args = { riskUsd, stop: riskStop, step: m.sizeStep, side: st.side, fee: m.takerFee, slip, funding };
        qty = sizeForRisk({ ...args, entry: entryFor(0) }) || 0;
        if (qty && t === 'market') qty = sizeForRisk({ ...args, entry: entryFor(qty) }) || 0;
      }
      /* a risk size that only reduces the opposite position takes no stop */
      if (opposite && qty > 0 && qty <= pos.size) { tpslOk = false; riskStop = null; qty = 0; }
    } else if (has) qty = unitQty(typed, ref, m);
    const sp = split(pos, st.side, qty);
    const crosses = px != null && !!book && (st.side === 'buy' ? px >= book.asks[0][0] : px <= book.bids[0][0]);
    /* Immediate Or Cancel never rests, so it is never maker. A stop limit whose price is already through its trigger fills as
       it triggers, which takes liquidity. */
    const tif = t === 'limit' && input('tif') ? input('tif').value : 'gtc';
    const restsAfterStop = px != null && tg != null && (st.side === 'buy' ? px < tg : px > tg);
    const maker = (t === 'limit' && !crosses && tif !== 'ioc') || (t === 'stop-limit' && restsAfterStop) || t === 'chase';
    const feeRate = maker ? m.makerFee : m.takerFee;
    const walk = t === 'market' && qty && book ? walkBook(st.side === 'buy' ? book.asks : book.bids, qty) : null;
    const fill = walk && walk.avg ? walk.avg : ref;
    const d = { m, a, t, pos, mark, px, tg, ref, capRef, ch, chasePx, lev, closeOnly, ro, opposite, max, frees, marginMax, cap, capMax, depth, has, typed, qty, sp, crosses, maker, feeRate, walk, fill, tpslOk, long, risk, riskUsd, riskStop };
    /* take profit levels take the place of the one take profit */
    d.lvls = tpslOk && st.tpsl && st.lv > 1 ? levelsOf(d) : null;
    d.tp = tpslOk && st.tpsl && !d.lvls ? tpslPrice(d, 'tp') : null;
    d.trail = tr;
    d.sl = risk ? riskStop : tpslOk && st.tpsl ? (tr ? tr.start : tpslPrice(d, 'sl')) : null;
    d.safe = safeFor(d, entryFor, slip, funding);
    return d;
  }

  /* The most one position in this market may be on this account, in coin: its open-interest share, a fixed dollar limit
     (engine markets without open interest) or the most a position may be worth, whichever is smallest. null: none known. */
  function capOf(m, ref, mark) {
    const lim = st.lev || {};
    const list = [];
    if (lim.oiCap) list.push(lim.oiCap);
    else if (lim.oiCapUsd && mark > 0) list.push(lim.oiCapUsd / mark);
    if (lim.maxNotional && ref > 0) list.push(lim.maxNotional / ref);
    return list.length ? Math.min(...list) : null;
  }

  function unitQty(typed, ref, m) {
    return st.unit === 'usd' ? floorStep(typed / (ref || 1), m.sizeStep) : floorStep(typed, m.sizeStep);
  }

  /* Max Size Inside Limits for accounts with rules, and what this order could lose at its stop (Risk review §1). warn: the
     order is bigger than the WARN_SHARE size (over the limit), not merely over the RULE_SHARE helper size. */
  function safeFor(d, entryFor, slip, funding) {
    if (!d.a || !d.a.rules || !pay || !d.tpslOk || !caps.orderTpSl) return null;
    const args = { account: d.a, side: st.side, stop: d.sl, step: d.m.sizeStep, market: d.m, positions: pay.positions, orders: pay.orders, fee: d.m.takerFee, slip, funding, maxSize: d.max, book };
    let info = ruleSafeInfo({ ...args, entry: entryFor(0) });
    if (info.size > 0 && d.t === 'market') info = ruleSafeInfo({ ...args, entry: entryFor(info.size) });
    const out = { info, loss: null, over: 0, warn: false };
    if (info.unit == null || !(d.qty > 0)) return out;
    const e = entryFor(d.qty);
    const u = unitLoss({ side: st.side, entry: e, stop: d.sl, fee: d.m.takerFee, slip, funding });
    if (u == null) return out;
    out.loss = d.sp.increase * u + d.sp.reduce * e * d.m.takerFee + info.other;
    out.over = out.loss - info.room;
    out.warn = info.warnSize != null && d.qty > info.warnSize + d.m.sizeStep / 2;
    return out;
  }

  /* One sentence for the confirm and the line: what the stop could cost against today's room. */
  function safeWarnText(s) {
    if (!s || !s.warn || s.loss == null) return '';
    const left = orderUsd(s.info.room, { d: 0 });
    return s.over > 0
      ? 'At your Stop Loss this order would lose about ' + orderUsd(s.loss, { d: 0 }) + ' with fees and some slippage, ' + orderUsd(s.over, { d: 0 }) + ' more than the ' + left + ' your loss limits leave today. A gap can make it more.'
      : 'At your Stop Loss this order would lose about ' + orderUsd(s.loss, { d: 0 }) + ' with fees and some slippage, of the ' + left + ' your loss limits leave today. A gap can make it more.';
  }

  function tpslPrice(d, kind) {
    const unit = memo.punit;
    if (st.src[kind] === 'pct') {
      const v = read(kind + 'p');
      if (v == null) return null;
      const p = pctToPrice({ unit, v: Math.abs(v), kind, long: d.long, ref: d.ref, lev: d.lev, qty: d.qty });
      return p != null && p > 0 ? roundTo(p, d.m.tick) : null;
    }
    const p = read(kind);
    return p != null && p > 0 ? roundTo(p, d.m.tick) : null;
  }

  /* The trailing stop typed in the ticket (null when it is off): T is what the engine gets ({ by, value, activation? }), start
     where it starts (measured from ref here; from the fill price on the server), bad the first problem with it. */
  function trailOf(ref, long, m, t, px) {
    if (!caps.trailingStop || !st.trail || !input('trd')) return null;
    const v = read('trd');
    if (!(v > 0)) return { T: null, start: null, bad: '' };
    const by = input('trunit').value === 'px' ? 'px' : 'pct';
    const act = read('tra');
    const dist = by === 'pct' ? ref * v / 100 : v;
    const start = ref > 0 ? roundTo(long ? ref - dist : ref + dist, m.tick) : null;
    const pct = by === 'pct' ? v : ref > 0 ? v / ref * 100 : null;
    const what = t === 'market' ? 'mark price' : px ? 'limit price' : 'trigger price';
    let bad = '';
    if (pct != null && (pct < 0.1 - 1e-9 || pct > 50 + 1e-9)) bad = 'The trailing distance must be between 0.1% and 50%' + (by === 'px' && ref > 0 ? ' of the price (' + fmtPrice(ref * 0.001, m) + ' to ' + fmtPrice(ref * 0.5, m) + ')' : '') + '.';
    else if (act > 0 && ref > 0 && (long ? act <= ref : act >= ref)) bad = 'The activation price must be ' + (long ? 'above' : 'below') + ' the ' + what + ' (' + fmtPrice(ref, m) + ') for a ' + (long ? 'long' : 'short') + '.';
    return { T: { by, value: v, ...(act > 0 ? { activation: act } : {}) }, start: start > 0 ? start : null, bad };
  }

  /* The take profit levels typed in the ticket: L [{ price, pct }] (TP1 first; the last level's share is the rest), sizes at this
     order's size, missing (a price not typed yet), bad (the first problem), trail (after TP1: { by, value }), trBad. */
  function levelsOf(d) {
    const m = d.m;
    const n = Math.min(3, st.lv);
    const L = [];
    let used = 0;
    let missing = false;
    for (let i = 1; i <= n; i++) {
      const p = read('lv' + i);
      const price = p != null && p > 0 ? roundTo(p, m.tick) : null;
      if (price == null) missing = true;
      const pct = i < n ? read('lp' + i) : Math.round((100 - used) * 100) / 100;
      if (i < n && pct > 0) used += pct;
      L.push({ price, pct });
    }
    const what = d.t === 'market' ? 'mark price' : d.px ? 'limit price' : 'trigger price';
    let bad = '';
    for (let i = 0; i < n && !bad; i++) {
      const x = L[i];
      if (x.price != null && d.ref && (d.long ? x.price <= d.ref : x.price >= d.ref)) bad = 'Take profit ' + (i + 1) + ' must be ' + (d.long ? 'above' : 'below') + ' the ' + what + ' (' + fmtPrice(d.ref, m) + ') for a ' + (d.long ? 'long' : 'short') + '.';
      else if (i > 0 && x.price != null && L[i - 1].price != null && (d.long ? x.price <= L[i - 1].price : x.price >= L[i - 1].price)) bad = 'Take profit levels must go from the nearest to the farthest (TP1 nearest).';
    }
    if (!bad && L.slice(0, n - 1).some((x) => !(x.pct > 0))) bad = 'Enter a size above 0% for each take profit level.';
    if (!bad && !(L[n - 1].pct > 0)) bad = 'The take profit levels must add up to 100% of the order.';
    const sizes = [];
    let left = d.qty || 0;
    for (let i = 0; i < n; i++) { const z = i === n - 1 ? Math.max(0, Math.round(left / m.sizeStep) * m.sizeStep) : floorStep((d.qty || 0) * (L[i].pct || 0) / 100, m.sizeStep); sizes.push(z); left -= z; }
    if (!bad && d.qty > 0) { const k = sizes.findIndex((z) => !(z > 0)); if (k >= 0) bad = 'Take profit ' + (k + 1) + ' is too small: ' + num(L[k].pct, 2).replace(/\.?0+$/, '') + '% of ' + fmtSize(d.qty, m) + ' ' + m.base + ' is below the smallest size (' + num(m.sizeStep, m.sizeDecimals) + ').'; }
    let trail = null;
    let trBad = '';
    if (st.tr1 && input('tr1d')) {
      const v = read('tr1d');
      const by = input('tr1u').value === 'px' ? 'px' : 'pct';
      const pct = by === 'pct' ? v : d.ref > 0 && v != null ? v / d.ref * 100 : null;
      if (!(v > 0)) trBad = 'Enter a trailing distance above zero.';
      else if (pct != null && (pct < 0.1 - 1e-9 || pct > 50 + 1e-9)) trBad = 'The trailing distance must be between 0.1% and 50%' + (by === 'px' && d.ref > 0 ? ' of the price (' + fmtPrice(d.ref * 0.001, m) + ' to ' + fmtPrice(d.ref * 0.5, m) + ')' : '') + '.';
      else trail = { by, value: v };
    }
    return { L, sizes, missing, bad, trail, trBad, be: !!st.be1 && !!input('be1') };
  }

  function wrongSide(d, kind) {
    const p = d[kind];
    if (p == null || !d.ref) return '';
    const above = (kind === 'tp') === d.long;
    if (above ? p > d.ref : p < d.ref) return '';
    const what = d.t === 'market' ? 'mark price' : d.px ? 'limit price' : 'trigger price';
    return (kind === 'tp' ? 'Take profit' : 'Stop loss') + ' must be ' + (above ? 'above' : 'below') + ' the ' + what + ' (' + fmtPrice(d.ref, d.m) + ') for a ' + (d.long ? 'long' : 'short') + '.';
  }

  const banner = (tone, lead, text) => ({ tone, lead, text });
  const slipPct = () => pctTxt(slipMax() || 0.05);
  const depthText = (d) => (d.depth > 0
    ? 'Max size at market right now is ' + fmtSize(d.depth, d.m) + ' ' + d.m.base + ' (not enough liquidity within ' + slipPct() + '). Lower the size or use a limit order.'
    : 'Not enough liquidity within ' + slipPct() + ' of the price right now. Use a limit order or try again in a moment.');

  /* Spec §6.4: the first reason that applies is the button text; the banner or a line under the field says why. */
  function reason(d) {
    const out = { label: '', off: true, dim: false, banner: null, help: {}, act: 'go' };
    const m = d.m;
    const a = d.a;
    if (!signedIn()) return { ...out, label: 'Sign In To Trade', off: false, dim: true, act: 'signin', banner: banner('sk', '', 'Watch any market. Sign in to trade it with a free $50,000 Practice account.') };
    if (!a) return { ...out, label: 'No Account', dim: true };
    if (a.status === 'breached') return { ...out, label: 'Trading Stopped', dim: true, banner: banner('no', 'Account Breached', a.statusReason || 'This account is read only.') };
    if (a.status === 'passed') return { ...out, label: 'Evaluation Passed', dim: true, banner: banner('sk', 'Account Passed', a.statusReason || 'This account is read only.') };
    if (a.status === 'halted' && a.opening) return { ...out, label: openingName(a), dim: true, banner: banner(a.opening === 'setup' ? 'no' : 'wa', openingName(a), a.statusReason || '') };
    /* an engine halt (stop 'halt') says so; a full pause, a closed account or a liquidated Practice reads Trading Paused */
    if (a.status === 'halted') { const w = a.stop === 'halt' ? 'Trading Halted' : 'Trading Paused'; return { ...out, label: w, dim: true, banner: banner('wa', w, a.statusReason || 'Trading on this account is paused.') }; }
    const t = tick || {};
    if (d.closeOnly) out.banner = banner('mu', 'Close Only', a.status === 'payout-review' ? 'Payout under review. You can cancel orders and reduce or close positions.' : (t.status === 'close-only' ? t.statusReason : a.statusReason) || 'You can reduce or close positions.');
    if (t.status === 'halted') return { ...out, label: 'Market Paused', dim: true, banner: banner('wa', 'Market Paused', t.statusReason || 'Orders, fills and triggers wait until it reopens.') };
    const conn = ctx.store.get().conn;
    if (conn && ['reconnecting', 'paused', 'down'].includes(conn.state)) return { ...out, label: 'Prices Paused', dim: true, banner: banner('wa', 'Prices Paused', 'Reconnecting to the price feed. Orders open again when prices return.') };
    if (!tick || !pay) return { ...out, label: 'Loading\u2026' };
    if (d.closeOnly && !d.pos) return { ...out, label: 'Close Only: No Position', dim: true };
    if (!d.closeOnly) out.banner = dailyWarning(d);
    if (d.closeOnly && !d.opposite) return { ...out, label: 'Close Only: Choose ' + (d.pos.side === 'long' ? 'Sell / Short' : 'Buy / Long') };
    if (d.ro && !d.opposite) return { ...out, label: d.pos ? 'Reduce Only: Choose ' + (d.pos.side === 'long' ? 'Sell / Short' : 'Buy / Long') : 'Reduce Only: No Position' };
    const closeAll = d.closeOnly && !d.has && d.t === 'market';
    if (closeAll) return { ...out, label: 'Reduce Only · Close ' + fmtSize(d.pos.size, m) + ' ' + m.base, off: false, act: 'closeall' };
    if (!d.has) return { ...out, label: d.risk ? 'Enter An Amount To Risk' : 'Enter A Size' };
    if (d.risk && d.t === 'chase' && caps.noChaseTpSl) return { ...out, label: 'Switch Size To Coin Or USD', help: { size: 'Risk sizing needs a Stop Loss, which a chase order cannot carry on this account.' } };
    if (d.risk && !d.tpslOk) return { ...out, label: 'Switch Size To Coin Or USD', help: { size: 'Risk sizing only works for orders that open or add to a position.' } };
    if (d.risk && !d.riskStop) return { ...out, label: 'Add A Stop Loss', help: { size: 'Sizing by risk needs a Stop Loss price.' } };
    if (d.risk && !d.qty && wrongSide(d, 'sl')) return { ...out, label: 'Fix Stop Loss To Continue', help: { sl: wrongSide(d, 'sl') } };
    if (!d.qty) return { ...out, label: 'Below Minimum Size', help: { size: 'The smallest size is ' + num(m.sizeStep, m.sizeDecimals) + ' ' + m.base + '.' } };
    if (!d.ro && d.sp.increase > 0 && d.qty * d.ref < m.minNotional) return { ...out, label: 'Minimum Order ' + orderUsd(m.minNotional, { d: 0 }), help: { size: 'The order must be worth at least ' + orderUsd(m.minNotional, { d: 0 }) + '.' } };
    /* the account's position limit: the server refuses a bigger position, so say so before it is sent */
    if (d.capMax != null && d.sp.increase > 0 && d.qty > d.capMax + m.sizeStep / 2) {
      const lim = st.lev || {};
      const most = lim.oiCapUsd && !lim.oiCap ? orderUsd(lim.oiCapUsd, { d: 0 }) + ' of value' : fmtSize(floorStep(d.cap, m.sizeStep), m) + ' ' + m.base;
      return { ...out, label: 'Above Position Limit', help: { size: 'A position in ' + m.base + ' can be at most ' + most + ' on this account. This order can be up to ' + fmtSize(d.capMax, m) + ' ' + m.base + ' with your open position and waiting orders.' } };
    }
    /* the same refusal as the server's (engine.js maxAtMarketMsg): a market order that opens or adds, bigger than the book holds */
    if (d.depth != null && d.sp.increase > 0 && d.qty > d.depth + m.sizeStep / 2) return { ...out, label: 'Above Max At Market', help: { size: depthText(d) } };
    if (d.ro && d.qty > d.pos.size + m.sizeStep / 2) return { ...out, label: 'Above Position Size', help: { size: 'Reduce Only can close at most ' + fmtSize(d.pos.size, m) + ' ' + m.base + '.' } };
    const need = d.sp.increase * d.capRef / d.lev + d.qty * d.capRef * m.takerFee;
    if (!d.ro && d.sp.increase > 0 && need > a.available + (d.sp.opposite ? d.frees : 0) + 1e-9) {
      const cant = d.marginMax * d.ref < m.minNotional;
      return { ...out, label: cant ? 'Insufficient Margin' : 'Above Max Size', help: { size: cant ? 'Not enough margin: ' + usd(a.available) + ' is available.' : 'Max is ' + fmtSize(d.max, m) + ' ' + m.base + ' with ' + usd(a.available) + ' available at ' + d.lev + '×.' }, banner: cant ? banner('wa', 'Insufficient Margin', 'This order needs ' + usd(need) + ' and ' + usd(a.available) + ' is available. Lower the size, or close a position or an open order.') : out.banner };
    }
    if ((d.t === 'limit' || d.t === 'stop-limit') && !d.px) return { ...out, label: 'Enter A Price' };
    if (st.type === 'stop') {
      if (!d.tg) return { ...out, label: 'Enter A Trigger Price' };
      if (d.long ? d.tg <= d.mark : d.tg >= d.mark) return { ...out, label: 'Fix Trigger Price To Continue', help: { trig: 'A ' + (d.long ? 'buy stop must be above' : 'sell stop must be below') + ' the mark price (' + fmtPrice(d.mark, m) + ').' } };
    }
    if (d.t === 'chase') {
      if (d.ch.bad) return { ...out, label: 'Fix Chase Settings To Continue', help: { chase: d.ch.bad } };
      if (!d.chasePx) return { ...out, label: 'Waiting For The Order Book' };
    }
    if (d.t === 'limit' && input('tif') && input('tif').value === 'post-only' && d.crosses) return { ...out, label: 'Post Only Would Fill Now', help: { price: 'At ' + fmtPrice(d.px, m) + ' this order would fill at once. ' + (d.long ? 'Lower the price below the best ask.' : 'Raise the price above the best bid.') } };
    if (d.lvls) {
      if (d.lvls.missing) return { ...out, label: 'Enter TP Prices' };
      if (d.lvls.bad) return { ...out, label: 'Fix Take Profit Levels To Continue', help: { lvls: d.lvls.bad } };
      if (d.lvls.trBad) return { ...out, label: 'Fix Trailing After TP1 To Continue', help: { tr1: d.lvls.trBad } };
      if (caps.levelsNeedSl && d.sl == null) return { ...out, label: 'Add A Stop Loss', help: { sl: 'Add a stop loss price: the take profit levels share it on this account.' } };
    }
    if (d.trail && d.tpslOk && st.tpsl) {
      if (!d.trail.T) return { ...out, label: 'Enter A Trailing Distance' };
      if (d.trail.bad) return { ...out, label: 'Fix Trailing Stop To Continue', help: { trail: d.trail.bad } };
    }
    const bt = d.tpslOk && st.tpsl ? wrongSide(d, 'tp') : '';
    const bs = d.tpslOk && st.tpsl ? wrongSide(d, 'sl') : '';
    if (bs || bt) return { ...out, label: 'Fix ' + (bs ? 'Stop Loss' : 'Take Profit') + ' To Continue', help: { tp: bt, sl: bs } };
    const label = d.t === 'chase' ? 'Place Chase ' + (d.long ? 'Buy' : 'Sell') : d.t === 'stop-limit' ? 'Place Stop Limit ' + (d.long ? 'Buy' : 'Sell') : d.t === 'stop-market' ? 'Place Stop Market ' + (d.long ? 'Buy' : 'Sell') : 'Place ' + (d.long ? 'Buy / Long' : 'Sell / Short') + ' Order';
    return { ...out, label: d.closeOnly ? 'Reduce Only · ' + (d.long ? 'Close Short' : 'Close Long') : label, off: false };
  }

  /* Near the Daily Loss limit (75% and up): a warning, never a block. */
  function dailyWarning(d) {
    const r = d.a.rules && d.a.rules.dailyLoss;
    if (!r || !r.limit || r.used / r.limit < 0.75) return null;
    const f = r.used / r.limit;
    let text = usd(r.left, { d: 0 }) + ' left today.';
    if (d.sl != null && d.qty && !wrongSide(d, 'sl')) {
      /* the same loss per unit as Max Size Inside Limits: the move, fees, some slippage and funding */
      const u = unitLoss({ side: st.side, entry: d.fill, stop: d.sl, fee: d.m.takerFee, slip: stopSlip(d.m, book), funding: tick ? tick.funding || 0 : 0 });
      const loss = (u != null ? u : Math.abs(d.ref - d.sl)) * d.qty;
      text += ' This order\u2019s Stop Loss would use about ' + usd(loss, { d: 0 }) + (loss >= r.left ? ' with fees and some slippage, more than what is left.' : ' of it, with fees and some slippage.');
    }
    return banner(f >= 0.9 ? 'no' : 'wa', 'Daily Loss ' + Math.floor(f * 100) + '% Used', text);
  }

  function paint() {
    if (!q('[data-act="go"]')) return;
    let d = derive();
    /* close only: start on the side that closes the position (once; the trader can still press the other) */
    if (d.closeOnly && d.pos && !st.autoSide) {
      st.autoSide = true;
      st.side = d.pos.side === 'long' ? 'sell' : 'buy';
      paintShape();
      follow();
      d = derive();
    }
    const r = reason(d);
    const m = d.m;
    publishSize(d);
    paintCopyTicket(el, ctx, { market: m.id, side: st.side, size: d.qty, reduceOnly: !!d.ro, own: d.pos });

    /* mode chips, price in the sheet header */
    const mode = st.lev && st.lev.marginMode === 'isolated' ? 'Isolated' : 'Cross';
    const lev = hq('[data-k="lev"]');
    const mc = hq('[data-k="mode"]');
    if (mc) chip(mc, mode);
    if (lev) chip(lev, (st.lev ? st.lev.leverage : 1) + '×');
    for (const c of [mc, lev]) {
      if (!c) continue;
      if (caps.leverageChange !== false) { c.removeAttribute('aria-disabled'); c.removeAttribute('title'); }
      else { c.setAttribute('aria-disabled', 'true'); c.title = LEV_FIXED; }
    }
    if (head && tick) {
      const hp = head.querySelector('[data-k="hp"]');
      setText(hp, fmtPrice(tick.last, m));
      hp.className = 'num tk-hp ' + ctx.fmt.tone(tick.change24h);
    }

    /* info */
    put('avail', d.a && signedIn() ? usd(d.a.available) : DASH);
    put('bp', d.a && signedIn() && d.a.available != null ? usd(Math.max(0, d.a.available) * d.lev) : DASH);
    const pe = q('[data-k="pos"]');
    setText(pe, d.pos ? (d.pos.side === 'long' ? 'Long ' : 'Short ') + fmtSize(d.pos.size, m) + ' ' + m.base : 'None');
    pe.className = 'num ' + (d.pos ? (d.pos.side === 'long' ? 'up' : 'dn') : 'mu');
    q('[data-row="pos"]').hidden = !d.pos;
    /* Max At Market: market orders that open or add, on our engine */
    lastDepth = d.depth;
    const mxr = q('[data-row="mxm"]');
    /* hidden on an account that cannot trade (close only already has no depth: it is Reduce Only) */
    const mx = d.depth == null || (d.a && ['breached', 'passed', 'halted'].includes(d.a.status)) ? null : Math.min(d.depth, d.max);
    mxr.hidden = mx == null;
    if (mx != null) {
      const me = q('[data-k="mxm"]');
      setText(me, fmtSize(mx, m) + ' ' + m.base);
      me.className = 'num' + (d.qty > mx + m.sizeStep / 2 && d.sp.increase > 0 ? ' wa' : '');
      const tip = TIPS.mxm.replace('5%', slipPct());
      const lab = mxr.querySelector('span');
      if (lab.title !== tip) lab.title = tip;
    }

    /* reduce only, TP / SL */
    const ro = input('ro');
    if (ro) {
      ro.checked = d.ro;
      ro.disabled = d.closeOnly;
      q('[data-k="locked"]').hidden = !d.closeOnly;
    }
    paintTpsl(d, r);

    /* size helpers and slider */
    const under = r.help.size;
    const he = q('[data-help="size"]');
    put('sizelabel', d.risk ? 'Risk' : 'Size');
    let alt = d.qty && st.unit === 'usd' ? '\u2248 ' + fmtSize(d.qty, m) + ' ' + m.base : d.qty && phone ? '\u2248 ' + orderUsd(d.qty * d.ref) : '';
    if (d.risk && d.qty) {
      const value = d.qty * d.ref;
      const need = d.a && d.a.available > 0 ? Math.max(1, Math.ceil(value / d.a.available * 10) / 10) : null;
      alt = '\u2248 ' + fmtSize(d.qty, m) + ' ' + m.base + ' · ' + orderUsd(value, { d: 0 }) + (need ? ' · needs ' + num(need, need < 10 && need % 1 ? 1 : 0) + '\u00d7 leverage' : '');
    }
    setText(he, under || alt);
    he.classList.toggle('no', !!under);
    const askSl = d.risk && d.has && d.tpslOk && !d.riskStop && !r.dim;
    q('[data-act="addsl"]').hidden = !askSl;
    q('.tk-under').hidden = !(under || alt);
    paintSafe(d, r);
    const pct = st.pct != null ? st.pct : d.max > 0 && d.qty ? Math.min(100, Math.round(d.qty / d.max * 100)) : 0;
    sl.set(pct);
    sl.disable(r.dim || !(d.max > 0));
    qa('[data-pct]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.pct) === pct && pct > 0)));
    const bbo = q('[data-act="bbo"]');
    if (bbo) bbo.setAttribute('aria-pressed', String(st.bbo));

    /* field errors */
    ['price', 'trig', 'size', 'tp', 'sl', 'trail', 'lvls', 'tr1'].forEach((k) => {
      const f = q('[data-f="' + ({ trail: 'trd', tr1: 'tr1d' }[k] || k) + '"]');
      if (f) f.classList.toggle('bad', !!r.help[k]);
      if (k === 'size') return;
      const h = q('[data-help="' + k + '"]');
      if (!h) return;
      setText(h, r.help[k] || '');
      h.hidden = !r.help[k];
    });

    /* chase: which of its two fields is wrong, and what it will do (nothing of it under another order type) */
    if (d.t !== 'chase' && input('chd')) { q('[data-help="chase"]').hidden = true; q('[data-k="chasenote"]').hidden = true; }
    if (d.t === 'chase' && input('chd')) {
      for (const k of ['chd', 'cht']) q('[data-f="' + k + '"]').classList.toggle('bad', !!r.help.chase && d.ch.k === k);
      const h = q('[data-help="chase"]');
      setText(h, r.help.chase || '');
      h.hidden = !r.help.chase;
      const note = !r.help.chase && d.chasePx && !d.ch.bad
        ? 'Rests at the best ' + (d.long ? 'bid' : 'ask') + ' (now ' + fmtPrice(d.chasePx, m) + ') and moves ' + (d.long ? 'up' : 'down') + ' with it, never taking. ' + (caps.chaseHolds
          ? 'Cancelled after ' + num(d.ch.ttlSec / 60, 1).replace(/\.0$/, '') + ' min; never moves past ' + fmtPrice(d.long ? d.chasePx * (1 + d.ch.maxPct / 100) : d.chasePx * (1 - d.ch.maxPct / 100), m) + '.'
          : 'Stops past ' + fmtPrice(d.long ? d.chasePx * (1 + d.ch.maxPct / 100) : d.chasePx * (1 - d.ch.maxPct / 100), m) + ' or after ' + num(d.ch.ttlSec / 60, 1).replace(/\.0$/, '') + ' min.')
        : '';
      put('chasenote', note);
      q('[data-k="chasenote"]').hidden = !note;
    }

    /* preview */
    const sized = d.qty > 0 && d.ref > 0 && !r.dim;
    const liq = sized ? shownLiq(estLiq({ market: m, account: d.a, pos: d.pos, side: st.side, qty: d.ro && d.pos ? Math.min(d.qty, d.pos.size) : d.qty, fill: d.t === 'market' ? d.fill : d.ref, lev: d.lev, mode: st.lev.marginMode, feeRate: d.feeRate }), d.mark || d.ref) : null;
    const le = q('[data-k="liq"]');
    setText(le, liq ? fmtPrice(liq, m) : DASH);
    le.classList.toggle('wa', !!liq);
    put('value', sized ? orderUsd(d.qty * d.ref) : DASH);
    put('margin', sized ? orderUsd(d.ro ? 0 : d.sp.increase * d.ref / d.lev) : DASH);
    /* Fees: this order's fee, and the market class's taker / maker rates */
    const rates = num(m.takerFee * 100, 3) + '% / ' + num(m.makerFee * 100, 3) + '%';
    put('fee', sized ? orderUsd(d.qty * d.ref * d.feeRate) + (phone ? '' : ' · ' + rates) : (phone ? DASH : rates));
    const fe = q('[data-tip="fee"]');
    const ft = TIPS.fee + ' Taker ' + num(m.takerFee * 100, 3) + '%, maker ' + num(m.makerFee * 100, 3) + '%; this order pays ' + (d.maker ? 'maker' : 'taker') + '.';
    if (fe.title !== ft) fe.title = ft;
    /* Estimated Breach Price (accounts with loss limits): the same maths as the positions table's Breach Price (core/breach.js) */
    const hasRules = !!(d.a && d.a.rules && (d.a.rules.dailyLoss || d.a.rules.maxLoss));
    q('[data-row="breach"]').hidden = !hasRules;
    if (hasRules) {
      const bq = d.ro && d.pos ? Math.min(d.qty, d.pos.size) : d.qty;
      const bfill = d.t === 'market' ? d.fill : d.ref;
      const bp = sized ? orderBreachPrice({ pos: d.pos, orderSide: st.side, qty: bq, fill: bfill, fee: bq * bfill * d.feeRate, mark: d.mark, equity: d.a.equity, rules: d.a.rules }) : null;
      const be = q('[data-k="breach"]');
      setText(be, bp ? fmtPrice(bp.price, m) : sized ? 'None' : DASH);
      be.className = 'num' + (bp ? ' no' : '');
      /* Daily Loss still updating (today's start not in yet): the estimate is for the Max Loss line only, and says so */
      const dStale = !!(d.a.rules.dailyLoss && d.a.rules.dailyLoss.stale);
      be.title = bp ? (bp.rule === 'daily' ? 'Daily Loss limit' : dStale ? 'Max Loss limit only: today\u2019s Daily Loss line is updating' : 'Max Loss limit') : '';
    }
    const slip = sized && d.walk && book ? Math.abs(d.walk.avg - book.mid) / book.mid : null;
    const slipText = slip == null ? DASH : (d.walk.full ? '' : '> ') + num(slip * 100, 3) + '%';
    const maxText = d.max > 0 && !r.dim ? fmtSize(d.max, m) + ' ' + m.base : DASH;
    /* Slippage: "Est: x% | Max: y%" (Max: the engine's bound or the trader's own, our engine only) */
    const smax = slipMax();
    put('slip', 'Est: ' + slipText + (smax && !phone ? ' |' : ''));
    const sb = q('[data-act="slipmax"]');
    sb.hidden = !smax;
    if (smax) setText(sb, 'Max: ' + pctTxt(smax));
    q('.tk-slip b').classList.toggle('wa', slip != null && !!smax && slip > smax);
    put('max', maxText);
    put('whenop', d.long ? '\u2265' : '\u2264');
    put('when', d.tg ? fmtPrice(d.tg, m) : DASH);
    /* the desktop column has no rows for these two: they are read from the labels */
    extra = phone ? {} : { value: slip == null ? '' : 'Est. slippage: ' + slipText + '.', margin: maxText === DASH ? '' : 'Max size at this leverage: ' + maxText + '.' };
    ['value', 'margin'].forEach((k) => {
      const tip = q('[data-tip="' + k + '"]');
      if (tip.title !== tipText(k)) tip.title = tipText(k);
      const line = q('[data-tipline]');
      if (!line.hidden && line.dataset.tip === k) setText(line, tipText(k));
    });

    const rules = q('[data-k="rules"]');
    if (rules) {
      const rr = d.a && d.a.rules;
      rules.hidden = !rr || !signedIn();
      const fig = (v) => '<span class="num">' + usd(v, { d: 0 }) + '</span>';
      const dl = rr && rr.dailyLoss; const ml = rr && rr.maxLoss;
      const line = rr ? [dl ? 'Daily Loss ' + (dl.stale || dl.left == null ? 'Updating' : fig(Math.floor(dl.left)) + ' left') : '', ml && ml.left != null ? 'Max Loss ' + fig(Math.floor(ml.left)) + ' left' : ''].filter(Boolean).join(' · ') : '';
      if (rules.dataset.v !== line) { rules.dataset.v = line; rules.innerHTML = line; }
    }

    /* banner, button, dimming */
    el.classList.toggle('is-off', r.dim);
    const bn = q('[data-banner]');
    const sig = r.banner ? r.banner.tone + '|' + r.banner.lead + '|' + r.banner.text : '';
    if (bn.dataset.sig !== sig) {
      bn.dataset.sig = sig;
      bn.hidden = !r.banner;
      bn.className = 'tk-banner ' + (r.banner ? r.banner.tone : '');
      bn.innerHTML = r.banner ? (r.banner.tone === 'wa' || r.banner.tone === 'no' ? ICON.warn : ICON.info) + '<div>' + (r.banner.lead ? '<b>' + esc(r.banner.lead) + '</b> ' : '') + '<span>' + esc(r.banner.text) + '</span></div>' : '';
    }
    const b = q('[data-act="go"]');
    const warn = !r.off && r.act === 'go' && !!d.safe && d.safe.warn;
    const oc = oneClickOn(ctx) && !r.dim && r.act !== 'signin';
    let mark = '';
    if (oc && !st.busy) {
      const ok = r.off ? true : oneClickAllowed(ctx, request(d), { ref: d.fill, mark: d.mark, position: d.pos, warn: warn ? 'warn' : '', peek: true }).skip;
      mark = '<small class="tk-ocm">' + (ok ? 'One-Click On · ' + esc(d.a ? d.a.label : '') : 'One-Click On · This Order Asks First') + '</small>';
    }
    const html = st.busy ? '<i class="tk-spin" aria-hidden="true"></i>Placing\u2026' : '<span class="tk-gol">' + (warn ? ICON.warn : '') + esc(r.label) + '</span>' + mark;
    if (b.dataset.html !== html) { b.innerHTML = html; b.dataset.html = html; }
    b.disabled = st.busy || r.off;
    b.dataset.go = r.act;
    b.className = 'tk-go ' + (r.act === 'signin' ? 'pri' : st.side) + (warn ? ' warn' : '') + (mark ? ' oc' : '');
    q('[data-signedout]').hidden = signedIn();
    const sw = q('[data-act="oc"]');
    sw.hidden = !signedIn() || !d.a || d.a.status === 'breached' || d.a.status === 'passed';
    sw.setAttribute('aria-checked', String(oneClickOn(ctx)));
  }

  /* The ticket's current order for hotkeys (Shift+B / Shift+S): store key ticketSize, null when empty. tp / sl are prices
     for `side`; an order on the other side must not reuse them. */
  let lastPub = 'null';
  function publishSize(d) {
    const v = d.a && signedIn() && d.qty > 0 ? { market: d.m.id, accountId: d.a.id, side: st.side, size: d.qty, reduceOnly: d.ro, tp: d.tp != null ? d.tp : null, sl: d.sl != null ? d.sl : null, trail: d.trail && d.trail.T && !d.trail.bad ? d.trail.T : null, levels: levelsReq(d) } : null;
    const k = JSON.stringify(v);
    if (k === lastPub) return;
    lastPub = k;
    ctx.store.set({ ticketSize: v });
  }

  /* The quiet Max Size Inside Limits line under the size, with its caveat always visible (accounts with rules only). */
  function paintSafe(d, r) {
    const box = q('[data-k="safe"]');
    const s = d.safe;
    const show = !!s && signedIn() && !r.dim && !d.closeOnly;
    box.hidden = !show;
    if (!show) return;
    const btn = box.firstElementChild;
    const i = s.info;
    let html;
    let act = '';
    if (i.reason === 'no-stop') { html = 'Add A Stop Loss To See Max Size Inside Limits'; act = 'addsl'; }
    else if (i.size == null) html = esc(i.why);
    else {
      act = i.size > 0 ? 'fill' : '';
      html = 'Max Size Inside Limits <b class="num">' + fmtSize(i.size, d.m) + ' ' + esc(d.m.base) + '</b>';
      if (s.warn) html += ' · ' + (s.over > 0 ? orderUsd(s.over, { d: 0 }) + ' over at your Stop Loss' : 'within ' + orderUsd(-s.over, { d: 0 }) + ' of your limit at your Stop Loss');
      else if (i.reason) html += ' · ' + esc(i.why);
    }
    if (btn.dataset.html !== html) { btn.innerHTML = html; btn.dataset.html = html; }
    btn.dataset.do = act;
    btn.disabled = !act;
    box.classList.toggle('wa', !!s.warn);
    btn.title = s.warn ? safeWarnText(s) + ' ' + TIPS.safe : TIPS.safe;
    const cav = box.querySelector('[data-k="safecav"]');
    if (cav) cav.hidden = i.reason === 'no-stop' || i.reason === 'practice';
  }

  function chip(b, text) {
    if (b.dataset.v === text) return;
    b.dataset.v = text;
    b.innerHTML = esc(text) + ICON.chev;
  }

  function paintTpsl(d, r) {
    const ck = input('tpsl');
    if (!ck) return;
    ck.disabled = !d.tpslOk;
    ck.checked = st.tpsl && d.tpslOk;
    const no = q('[data-help="tpslno"]');
    const why = d.t === 'chase' && caps.noChaseTpSl ? 'A chase order cannot carry TP / SL on this account. Set it on the position once it fills.'
      : st.tpsl && !d.tpslOk ? 'TP / SL applies to orders that open or add to a position.' : '';
    setText(no, why);
    no.hidden = !why;
    const open = st.tpsl && d.tpslOk;
    q('.tk-tpsl').hidden = !open;
    if (!open) return;
    paintTrail(d);
    paintLevels(d);
    const unit = memo.punit;
    for (const kind of ['tp', 'sl']) {
      const p = d[kind];
      if (st.src[kind] === 'pct') write(kind, p != null ? p.toFixed(d.m.priceDecimals) : '');
      const v = p != null ? priceToPct({ unit, price: p, long: d.long, ref: d.ref, lev: d.lev, qty: d.qty }) : null;
      if (st.src[kind] === 'price') write(kind + 'p', v == null ? '' : Math.abs(v).toFixed(unit === 'pnl' ? 2 : 1));
      const neg = v != null ? v < 0 : kind === 'sl';
      const se = q('[data-k="' + kind + 'sign"]');
      setText(se, input(kind + 'p').value === '' ? '' : neg ? MINUS : '+');
      se.className = neg ? 'dn' : 'up';
      input(kind + 'p').placeholder = unit === 'pnl' && !d.qty ? 'Size First' : kind === 'tp' ? 'Gain' : 'Loss';
    }
  }

  /* Shares the trader typed stay; the others split what is left evenly (odd points to the nearer levels), the last level
     taking the rest. */
  function splitLevels() {
    const n = Math.min(3, st.lv);
    if (n < 2) return;
    const own = (i) => i < n && lpTyped.has(i);
    let rest = 100;
    let count = 0;
    for (let i = 1; i <= n; i++) { if (own(i)) rest -= read('lp' + i) || 0; else count++; }
    rest = Math.max(0, rest);
    const base = Math.floor(rest / count);
    let extra = rest - base * count;
    for (let i = 1; i < n; i++) {
      if (own(i)) continue;
      const one = Math.min(1, extra);
      extra -= one;
      force('lp' + i, String(Math.round((base + one) * 100) / 100));
    }
  }

  /* take profit levels: the rows in use, the last one's share (the rest, read only), each level's size, TP1's options */
  function paintLevels(d) {
    const box = q('.tk-lvls');
    if (!box) return;
    const n = d.lvls ? Math.min(3, st.lv) : 0;
    box.hidden = !n;
    q('[data-row="tprow"]').hidden = !!n;
    const add = q('[data-act="addlvl"]');
    add.hidden = n >= 3;
    add.textContent = n ? '+ Add TP3' : '+ Add TP Level';
    for (let i = 1; i <= 3; i++) {
      const row = q('[data-lvl="' + i + '"]');
      row.hidden = i > n;
      const last = i === n;
      const pi = input('lp' + i);
      pi.readOnly = last;
      pi.closest('.tk-lp').setAttribute('aria-readonly', String(last));
      if (last && d.lvls) { const v = d.lvls.L[i - 1].pct; const t = v > 0 ? num(v, 2).replace(/\.?0+$/, '') : '0'; if (pi.value !== t) pi.value = t; }
    }
    const note = q('[data-k="lvlnote"]');
    const text = d.lvls && d.qty > 0 && !d.lvls.bad ? d.lvls.sizes.map((z, i) => 'TP' + (i + 1) + ' closes ' + fmtSize(z, d.m) + ' ' + d.m.base).join(' · ') + '.' : '';
    setText(note, text);
    note.hidden = !text;
    if (input('tr1')) q('.tk-tr1').hidden = !st.tr1;
  }
  /* what the order sends for its levels (null without them, or while they are not valid) */
  function levelsReq(d) {
    const v = d.lvls;
    if (!v || v.missing || v.bad || v.trBad) return null;
    return { tps: v.L.map((x) => ({ price: x.price, pct: x.pct })), beAfterTp1: v.be || undefined, trailAfterTp1: v.trail || undefined };
  }
  const levelsText = (tps, m) => tps.map((x, i) => 'TP' + (i + 1) + ' ' + fmtPrice(x.price, m) + ' \u00b7 ' + num(x.pct, 2).replace(/\.?0+$/, '') + '%').join(' / ');
  const afterText = (lv, m) => [lv.beAfterTp1 ? 'Stop Loss To Break-Even' : '', lv.trailAfterTp1 ? 'Trailing ' + (lv.trailAfterTp1.by === 'pct' ? num(lv.trailAfterTp1.value, 2).replace(/\.?0+$/, '') + '%' : fmtPrice(lv.trailAfterTp1.value, m)) : ''].filter(Boolean).join(' + ');

  /* the trailing stop's part of TP / SL: it takes the place of the SL price, and the line says where it starts */
  function paintTrail(d) {
    const ck = input('trail');
    if (!ck) return;
    const on = !!st.trail;
    ck.checked = on;
    q('.tk-trail').hidden = !on;
    q('[data-row="slrow"]').hidden = on;
    const note = q('[data-k="trailnote"]');
    const tr = d.trail;
    const text = on && tr && tr.start && !tr.bad ? trailNote(tr, d) : '';
    setText(note, text);
    note.hidden = !text;
  }
  function trailNote(tr, d) {
    const up = d.long ? 'up with each new high' : 'down with each new low';
    const back = d.long ? 'never down' : 'never up';
    const start = (d.t === 'market' ? 'Starts near ' : 'Starts at ') + fmtPrice(tr.start, d.m) + (d.t === 'market' ? ' (measured from your fill price)' : '');
    return tr.T.activation ? start + '. Once the mark price reaches ' + fmtPrice(tr.T.activation, d.m) + ', it moves ' + up + ', ' + back + '.' : start + ' and moves ' + up + ' of the mark price, ' + back + '.';
  }
  const trailText = (T, m) => (T.by === 'pct' ? num(T.value, 2).replace(/\.?0+$/, '') + '%' : fmtPrice(T.value, m));

  function showErr(msg) {
    const e = q('.tk-err');
    if (!e) return;
    e.hidden = !msg;
    e.textContent = msg || '';
  }

  /* What to type in the size field for a size in coins, in the current unit. Risk units need the stop; without one the
     field switches to coins. */
  function sizeText(v, d, unit = st.unit) {
    const m = d.m;
    if (!v) return '';
    if (unit === 'usd') return (Math.ceil(v * d.ref * 100) / 100).toFixed(2);
    if (isRisk(unit)) {
      const u = d.sl != null ? unitLoss({ side: st.side, entry: d.ref, stop: d.sl, fee: m.takerFee, slip: stopSlip(m, book), funding: tick ? tick.funding || 0 : 0 }) : null;
      if (u == null) return null;
      const usdRisk = v * u;
      if (unit === 'risk') return (Math.ceil(usdRisk * 100) / 100).toFixed(2);
      return d.a && d.a.balance > 0 ? (Math.ceil(usdRisk / d.a.balance * 100 * 100) / 100).toFixed(2) : null;
    }
    return v.toFixed(m.sizeDecimals);
  }

  /* Fill the size field with a size in coins (presets, Max Size Inside Limits, templates). */
  function fillQty(v, d) {
    let t = sizeText(v, d);
    if (t == null) { st.unit = 'coin'; memo.unit = 'coin'; input('unit').value = 'coin'; t = sizeText(v, d, 'coin'); }
    force('size', t);
  }

  function setPct(p) {
    const d = derive();
    const m = d.m;
    st.pct = p;
    let v = floorStep(d.max * p / 100 * (p === 100 && !d.ro ? HEADROOM : 1), m.sizeStep);
    if (p === 100 && d.ro) v = d.max;
    fillQty(v, d);
    showErr('');
    paint();
  }

  function setUnit(u) {
    const d = derive();
    const before = st.unit;
    st.unit = u;
    memo.unit = u;
    if (d.has && u !== before) {
      const t = d.qty ? sizeText(d.qty, d, u) : null;
      force('size', t == null ? (isRisk(u) && !isRisk(before) ? '' : (d.qty ? sizeText(d.qty, d, 'coin') : '')) : t);
    }
    if (input('unit')) input('unit').value = u;
    paint();
  }

  /* A price pressed in the book or the tape becomes the limit price. */
  function takeBookPrice() {
    const p = ctx.store.get().ticketPrice;
    if (p == null || !input('price')) return;
    const m = ctx.market();
    if (type() !== 'limit' && type() !== 'stop-limit') { st.type = 'limit'; memo.type = 'limit'; paintShape(); }
    st.bbo = false;
    st.seeded = true;
    force('price', Number(p).toFixed(m.priceDecimals));
    ctx.store.set({ ticketPrice: null });
    showErr('');
    paint();
  }

  function request(d) {
    const req = { accountId: d.a ? d.a.id : null, market: d.m.id, side: st.side, type: d.t, size: d.ro && d.pos ? Math.min(d.qty, d.pos.size) : d.qty, reduceOnly: d.ro };
    if (d.t === 'limit' || d.t === 'stop-limit') req.price = d.px;
    if (st.type === 'stop') req.triggerPrice = d.tg;
    if (d.t === 'limit' && input('tif')) req.tif = input('tif').value;
    if (d.t === 'chase' && d.ch && !d.ch.bad) req.chase = { maxPct: d.ch.maxPct, ttlSec: d.ch.ttlSec };
    if (d.t === 'market' && slipReq() != null) req.slip = slipReq();
    if (d.tp != null) req.tp = d.tp;
    const lv = levelsReq(d);
    if (lv) Object.assign(req, lv.beAfterTp1 ? { beAfterTp1: true } : {}, lv.trailAfterTp1 ? { trailAfterTp1: lv.trailAfterTp1 } : {}, { tps: lv.tps });
    /* a trailing stop goes instead of a stop loss price (d.sl is only where it starts) */
    if (d.trail && d.trail.T) req.trail = d.trail.T;
    else if (d.sl != null) req.sl = d.sl;
    return req;
  }

  function confirmRows(d, req) {
    const m = d.m;
    const rows = [];
    if (req.triggerPrice != null) rows.push(['Trigger (Mark ' + (d.long ? '\u2265' : '\u2264') + ')', fmtPrice(req.triggerPrice, m)]);
    if (req.chase) {
      rows.push(['Price', 'Best ' + (d.long ? 'Bid' : 'Ask') + ' \u2248 ' + fmtPrice(d.chasePx, m)]);
      rows.push(['Chase', 'Up to ' + num(req.chase.maxPct, 2).replace(/\.?0+$/, '') + '% · ' + num(req.chase.ttlSec / 60, 1).replace(/\.0$/, '') + ' min']);
    } else rows.push(['Price', req.price != null ? fmtPrice(req.price, m) : 'Market \u2248 ' + fmtPrice(d.fill, m)]);
    if (d.t === 'market' && slipMax()) rows.push(['Max Slippage', pctTxt(slipMax())]);
    rows.push(['Size', fmtSize(req.size, m) + ' ' + esc(m.base) + ' · ' + orderUsd(req.size * d.ref)]);
    rows.push(['Margin', orderUsd(d.ro ? 0 : d.sp.increase * d.ref / d.lev)]);
    if (req.tps) rows.push(['Take Profit Levels', '<span class="up">' + esc(levelsText(req.tps, m)) + '</span>']);
    if (req.tps && (req.beAfterTp1 || req.trailAfterTp1)) rows.push(['After TP1', esc(afterText(req, m))]);
    if (req.tp != null || req.sl != null || req.trail) rows.push(['Take Profit / Stop Loss', '<span class="up">' + (req.tp != null ? fmtPrice(req.tp, m) : req.tps ? 'Levels' : DASH) + '</span> / <span class="dn">' + (req.trail ? 'Trailing' : req.sl != null ? fmtPrice(req.sl, m) : DASH) + '</span>']);
    if (req.trail) rows.push(['Trailing Stop', esc(trailText(req.trail, m)) + (d.trail.start ? ' · starts ' + (d.t === 'market' ? 'near ' : 'at ') + fmtPrice(d.trail.start, m) : '') + (req.trail.activation ? ' · trails from ' + fmtPrice(req.trail.activation, m) : '')]);
    const liq = shownLiq(estLiq({ market: m, account: d.a, pos: d.pos, side: st.side, qty: req.size, fill: d.t === 'market' ? d.fill : d.ref, lev: d.lev, mode: st.lev.marginMode, feeRate: d.feeRate }), d.mark || d.ref);
    rows.push(['Est. Liquidation', liq ? '<span class="wa">' + fmtPrice(liq, m) + '</span>' : DASH]);
    rows.push(['Fee (' + (d.maker ? 'Maker' : 'Taker') + ')', orderUsd(req.size * d.ref * d.feeRate)]);
    return rows;
  }

  /* review: true for keys (Enter never sends an order, even with One-Click on) */
  function submit(review) {
    if (st.busy || closeConfirm) return;
    const d = derive();
    const r = reason(d);
    if (r.act === 'signin') { ctx.signIn(); return; }
    if (r.off) return;
    if (r.act === 'closeall') { st.unit = st.unit === 'usd' ? 'usd' : 'coin'; input('unit').value = st.unit; force('size', sizeText(d.pos.size, d)); paint(); submit(review); return; }
    showErr('');
    const req = request(d);
    const warn = d.safe && d.safe.warn ? safeWarnText(d.safe) : '';
    const sideName = d.ro ? (d.long ? 'Buy / Close Short' : 'Sell / Close Long') : d.long ? 'Buy / Long' : 'Sell / Short';
    const tags = [st.lev.marginMode === 'isolated' ? 'Isolated' : 'Cross', ctx.fmt.TYPE_LABEL[req.type] + (req.tif ? ' · ' + { gtc: 'GTC', ioc: 'IOC', 'post-only': 'Post Only' }[req.tif] : '') + (d.ro ? ' · Reduce Only' : '')];
    confirmOrder(ctx, req, {
      source: 'ticket', ref: d.fill, mark: d.mark, position: d.pos, warn, forceConfirm: review === true,
      title: 'Confirm ' + sideName, pill: (d.long ? (d.ro ? 'Buy' : 'Long ') : (d.ro ? 'Sell' : 'Short ')) + (d.ro ? '' : d.lev + '×'), tags, rows: confirmRows(d, req),
      yes: 'Confirm ' + sideName, onOpen: (c) => { closeConfirm = c; }, onClose: () => { closeConfirm = null; }
    }).then((yes) => { if (yes) send(req); });
  }

  async function send(req) {
    if (st.busy) return;
    const m = ctx.market(req.market);
    st.busy = true;
    paint();
    let r;
    try { r = await ctx.engine.placeOrder(req); }
    catch (e) { r = { ok: false, message: 'No connection. Check your positions and open orders before trying again.' }; }
    st.busy = false;
    if (!r.ok) {
      showErr(r.message);
      ctx.toast({ title: 'Order Rejected', body: r.message, tone: 'no' });
      paint();
      return;
    }
    const o = r.order;
    const what = (req.side === 'buy' ? 'Buy ' : 'Sell ') + fmtSize(o.size, m) + ' ' + m.base;
    if (r.pending) pendingToast(ctx, what);
    /* filled in part (the rest cancelled, or a limit whose rest still waits): the shell's one Partly Filled message says it
       (notify-ui.js, 'partial' event) */
    else if (o.filled > 0 && (o.status === 'cancelled' || o.status === 'partially-filled')) { /* told by the shell */ }
    else if (o.status === 'cancelled') ctx.toast({ title: 'Order Cancelled', body: what + ': ' + (o.reason || 'nothing filled.'), tone: 'wa' });
    else if (!r.fills || !r.fills.length) ctx.toast({ title: 'Order Placed', body: what + (o.price ? ' @ ' + fmtPrice(o.price, m) : '') + (o.triggerPrice ? ' · Trigger ' + fmtPrice(o.triggerPrice, m) : '') + ' · ' + (o.chase ? 'Chase' : ctx.fmt.TYPE_LABEL[o.type]), tone: req.side === 'buy' ? 'ok' : 'sell' });
    /* keep everything but the size, unless Keep % Of Available Margin (the same share of the new available margin, again when the
       account update comes) or Keep Size After An Order (the size as typed) is on */
    const keepPct = prefs().persistPct && st.pct != null ? st.pct : null;
    const a = ctx.account();
    if (keepPct != null) {
      memo.keep = { acct: a ? a.id : null, market: req.market, pct: keepPct };
      st.refill = keepPct;
      setPct(keepPct);
    } else if (prefs().persistSize && input('size').value) {
      memo.keep = { acct: a ? a.id : null, market: req.market, text: input('size').value, unit: st.unit };
      paint();
    } else {
      memo.keep = null;
      force('size', '');
      st.pct = null;
      paint();
    }
    if (phone && opts.close) opts.close();
  }

  /* Max slippage editor (market orders, our engine): 0.1% up to the engine's bound (at most 10%), saved as prefs.maxSlipPct */
  const slipHi = () => Math.min(SLIP_HI, Math.round((st.lev && st.lev.maxSlip ? st.lev.maxSlip : 0) * 1e6) / 1e4);
  function slipHelp() {
    const v = read('slipm');
    const ok = v != null && v >= SLIP_LO && v <= slipHi();
    const h = q('[data-help="slipm"]');
    setText(h, 'From ' + SLIP_LO + '% to ' + num(slipHi(), 2).replace(/\.?0+$/, '') + '%. The part of a market order the book cannot fill within it is not filled; an order that opens or adds is refused instead.');
    h.classList.toggle('no', v != null && !ok);
    q('[data-f="slipm"]').classList.toggle('bad', v != null && !ok);
    return ok ? v : null;
  }
  function editSlip(on) {
    if (on && !slipMax()) return;
    st.slipEdit = on;
    paintShape();
    if (!on) return;
    force('slipm', num(slipMax() * 100, 3).replace(/\.?0+$/, ''));
    slipHelp();
    const x = input('slipm');
    /* the phone sheet: bring it above the sticky Place button */
    if (phone) x.scrollIntoView({ block: 'center' });
    x.focus({ preventScroll: true });
    x.select();
  }
  function saveSlip() {
    const v = slipHelp();
    if (v == null) return;
    /* the engine's own bound is the default: saving it clears the setting */
    const atBound = Math.abs(v - slipHi()) < 1e-9 && slipHi() === Math.round(st.lev.maxSlip * 1e6) / 1e4;
    const next = { ...prefs() };
    if (atBound) delete next.maxSlipPct; else next.maxSlipPct = Math.round(v * 1000) / 1000;
    ctx.store.set({ prefs: next });
    editSlip(false);
    paint();
  }

  /* Open TP / SL and put the caret in the stop loss price (risk sizing and Max Size Inside Limits need a stop). */
  function addStop() {
    if (!input('tpsl')) return;
    st.tpsl = true;
    memo.tpsl = true;
    paint();
    const x = input(st.trail && input('trd') ? 'trd' : 'sl');
    if (x) { x.scrollIntoView({ block: 'nearest' }); x.focus({ preventScroll: true }); }
  }

  function paintTemplates() {
    const box = q('[data-tpls]');
    if (!box) return;
    const items = ctx.store.get().templates || [];
    const html = templatesHtml(items);
    if (box.dataset.html !== html) { box.innerHTML = html; box.dataset.html = html; }
    const add = q('[data-tpladd]');
    const ah = templateAddHtml(items);
    if (add.dataset.html !== ah) { add.innerHTML = ah; add.dataset.html = ah; }
    box.hidden = !items.length;
  }

  function saveTemplate() {
    const d = derive();
    const dist = (p) => (p != null && d.ref > 0 ? Math.round(Math.abs(p - d.ref) / d.ref * 10000) / 100 : null);
    closeChild = openSaveTemplate(ctx, {
      sizeMode: d.risk ? 'risk' : st.unit === 'usd' ? 'usd' : 'coin', riskIn: st.unit === 'riskp' ? 'pct' : 'usd',
      size: d.has ? d.typed : null, usdAt: !d.risk && d.qty ? Math.round(d.qty * d.ref * 100) / 100 : null, market: d.m.id, base: d.m.base,
      leverage: st.lev ? st.lev.leverage : null, type: d.t, tpPct: dist(d.tp), slPct: dist(d.sl)
    });
  }

  /* A template sets type, unit, size, TP / SL distances and leverage. It never picks the side or sends anything. */
  async function applyTemplate(t) {
    const m = ctx.market();
    const a = ctx.account();
    const ty = caps.orderTypes.includes(t.type) ? t.type : 'market';
    st.type = ty.startsWith('stop') ? 'stop' : ty;
    if (st.type === 'stop') st.stop = ty;
    memo.type = ty;
    st.unit = t.sizeMode === 'risk' && input('unit').querySelector('[value="risk"]') ? (t.riskIn === 'pct' ? 'riskp' : 'risk') : t.sizeMode === 'usd' ? 'usd' : 'coin';
    memo.unit = st.unit;
    input('unit').value = st.unit;
    let size = t.size != null ? String(t.size) : '';
    if (st.unit === 'coin' && t.market !== m.id) size = t.usdAt && tick ? floorStep(t.usdAt / tick.mark, m.sizeStep).toFixed(m.sizeDecimals) : '';
    force('size', size);
    const any = t.tpPct != null || t.slPct != null;
    if (input('tpsl')) {
      st.tpsl = any;
      memo.tpsl = any;
      if (any) { memo.punit = 'chg'; qa('[data-in="punit"]').forEach((x) => { x.value = 'chg'; }); }
      for (const k of ['tp', 'sl']) {
        const v = t[k + 'Pct'];
        force(k, '');
        force(k + 'p', v != null ? v.toFixed(2) : '');
        st.src[k] = v != null ? 'pct' : 'price';
      }
    }
    st.pct = null;
    st.bbo = false;
    showErr('');
    paintShape();
    follow();
    paint();
    if (caps.leverageChange === false || !t.leverage || !a || !st.lev || t.leverage === st.lev.leverage || !signedIn()) return;
    const lv = Math.max(1, Math.min(t.leverage, st.lev.max));
    const my = gen;
    const r = lv === st.lev.leverage ? { ok: true } : await ctx.engine.setLeverage({ accountId: a.id, market: m.id, leverage: lv, marginMode: st.lev.marginMode });
    if (my !== gen) return;
    if (r && r.ok) {
      st.lev = (await ctx.engine.getLeverage({ accountId: a.id, market: m.id })) || st.lev;
      if (lv < t.leverage) ctx.toast({ title: 'Leverage Set To ' + lv + '\u00d7', body: pairName(m.id) + ' allows up to ' + st.lev.max + '\u00d7.' });
      paint();
    } else ctx.toast({ title: 'Leverage Not Changed', body: (r && r.message) || 'The leverage could not be changed.', tone: 'wa' });
  }

  function leverage() {
    const a = ctx.account();
    if (!a || !st.lev || !signedIn()) return;
    /* a tap says why (a phone has no tooltip) */
    if (caps.leverageChange === false) { ctx.toast({ title: 'Leverage Is Fixed', body: LEV_FIXED }); return; }
    const m = ctx.market();
    closeChild = openLeverage(ctx, {
      account: a, market: m, lev: st.lev, hasPosition: !!(pay && pay.positions.some((p) => p.market === m.id)),
      onDone: async () => {
        const lv = await ctx.engine.getLeverage({ accountId: a.id, market: m.id });
        if (lv) { st.lev = lv; st.pct = null; paint(); }
      }
    });
  }

  function gear() {
    closeChild = openTradingSettings(ctx);
  }

  const offs = [
    head ? on(head, 'click', '[data-act="lev"]', leverage) : () => {},
    head ? on(head, 'click', '[data-act="gear"]', gear) : () => {},
    on(el, 'click', '[data-act="lev"]', leverage),
    on(el, 'click', '[data-act="gear"]', gear),
    on(el, 'click', '[data-type]', (e, b) => {
      st.type = b.dataset.type;
      memo.type = st.type === 'stop' ? st.stop : st.type;
      showErr('');
      paintShape();
      follow();
      paint();
    }),
    on(el, 'click', '[data-stop]', (e, b) => { st.stop = b.dataset.stop; memo.stop = st.stop; memo.type = st.stop; showErr(''); paintShape(); paint(); }),
    on(el, 'click', '[data-side]', (e, b) => {
      st.side = b.dataset.side;
      st.pct = null;
      ctx.store.set({ ticketSide: st.side });
      showErr('');
      paintShape();
      follow();
      paint();
    }),
    on(el, 'click', '[data-pct]', (e, b) => setPct(Number(b.dataset.pct))),
    on(el, 'click', '[data-act="mid"]', () => {
      const m = ctx.market();
      const k = type() === 'limit' || type() === 'stop-limit' ? 'price' : null;
      if (!k || !book) return;
      st.bbo = false;
      force(k, roundTo(book.mid, m.tick).toFixed(m.priceDecimals));
      paint();
    }),
    on(el, 'click', '[data-act="bbo"]', () => { st.bbo = !st.bbo; follow(); paint(); }),
    on(el, 'click', '[data-act="go"]', () => submit(false)),
    on(el, 'click', '[data-cpact]', (e, b) => copyTicketAct(ctx, b.dataset.cpact)),
    ctx.store.watch(['accounts', 'copy'], () => paint()),
    on(el, 'click', '[data-act="oc"]', () => { closeChild = setOneClick(ctx, !oneClickOn(ctx)); }),
    on(el, 'click', '[data-act="addsl"], [data-do="addsl"]', addStop),
    on(el, 'click', '[data-do="fill"]', () => {
      const d = derive();
      if (!d.safe || !(d.safe.info.size > 0)) return;
      st.pct = null;
      fillQty(d.safe.info.size, d);
      showErr('');
      paint();
    }),
    bindTemplates(ctx, el, { apply: applyTemplate, save: saveTemplate, child: (c) => { closeChild = c; } }),
    on(el, 'click', '[data-act="get"]', (e) => { e.preventDefault(); ctx.toast({ title: 'Not Linked In The Preview', body: 'On the live site this opens the checkout.' }); }),
    on(el, 'click', '[data-tip]', (e, b) => {
      const line = q('[data-tipline]');
      const same = !line.hidden && line.dataset.tip === b.dataset.tip;
      line.hidden = same;
      line.dataset.tip = b.dataset.tip;
      line.textContent = tipText(b.dataset.tip);
    }),
    on(el, 'input', 'input[type="text"]', (e, x) => {
      const clean = x.value.replace(/[^0-9.,]/g, '');
      if (clean !== x.value) x.value = clean;
      const k = x.dataset.in;
      showErr('');
      if (k === 'size') st.pct = null;
      if (k === 'chd' || k === 'cht') memo[k] = x.value;
      if (k === 'slipm') { slipHelp(); return; }
      if (k === 'price') { st.bbo = false; st.seeded = true; }
      if (k === 'tp' || k === 'sl') st.src[k] = 'price';
      if (k === 'tpp' || k === 'slp') st.src[k.slice(0, 2)] = 'pct';
      if (k === 'lp1' || k === 'lp2') {
        const i = Number(k.slice(2));
        if (x.value) lpTyped.add(i); else lpTyped.delete(i);
        if (x.value) splitLevels();
      }
      paint();
    }),
    on(el, 'change', 'select[data-in="unit"]', (e, x) => setUnit(x.value)),
    on(el, 'change', 'select[data-in="tif"]', (e, x) => { ctx.store.set({ prefs: { ...prefs(), tif: x.value } }); showErr(''); paint(); }),
    on(el, 'change', 'select[data-in="punit"]', (e, x) => {
      const d = derive();
      /* keep the prices; only the way the second field reads them changes */
      for (const k of ['tp', 'sl']) { if (d[k] != null) force(k, d[k].toFixed(d.m.priceDecimals)); st.src[k] = 'price'; }
      memo.punit = x.value;
      qa('[data-in="punit"]').forEach((s) => { s.value = x.value; });
      x.focus({ preventScroll: true });
      paint();
    }),
    on(el, 'change', '[data-in="tpsl"]', (e, c) => { st.tpsl = c.checked; memo.tpsl = st.tpsl; paint(); if (st.tpsl && phone) q('.tk-tpsl').scrollIntoView({ block: 'nearest' }); }),
    on(el, 'change', '[data-in="ro"]', (e, c) => { st.ro = c.checked; st.pct = null; showErr(''); paint(); }),
    on(el, 'click', '[data-act="addlvl"]', () => {
      const m = ctx.market();
      if (st.lv < 2) {
        st.lv = 2;
        const tp = read('tp');
        if (tp > 0 && !input('lv1').value) force('lv1', roundTo(tp, m.tick).toFixed(m.priceDecimals));
      } else if (st.lv < 3) st.lv = 3;
      splitLevels();
      memo.lv = st.lv;
      showErr('');
      paint();
      const f = input('lv' + st.lv);
      if (f && !f.value) f.focus({ preventScroll: true });
    }),
    on(el, 'click', '[data-act="rmlvl"]', (e, b) => {
      const k = Number(b.dataset.n);
      /* the rows below move up; down to one level, its price goes back to the one take profit */
      for (let i = k; i < 3; i++) { input('lv' + i).value = input('lv' + (i + 1)).value; input('lp' + i).value = input('lp' + (i + 1)).value; }
      input('lv3').value = '';
      input('lp3').value = '';
      const kept = [...lpTyped].filter((i) => i !== k).map((i) => (i > k ? i - 1 : i));
      lpTyped.clear();
      kept.forEach((i) => lpTyped.add(i));
      st.lv = Math.max(1, st.lv - 1);
      if (st.lv === 1) { if (input('lv1').value) force('tp', input('lv1').value); st.src.tp = 'price'; input('lv1').value = ''; input('lp1').value = ''; lpTyped.clear(); }
      splitLevels();
      memo.lv = st.lv;
      showErr('');
      paint();
    }),
    on(el, 'change', '[data-in="be1"]', (e, c) => { st.be1 = c.checked; memo.be1 = st.be1; paint(); }),
    on(el, 'change', '[data-in="tr1"]', (e, c) => { st.tr1 = c.checked; memo.tr1 = st.tr1; paint(); if (st.tr1 && !input('tr1d').value) input('tr1d').focus({ preventScroll: true }); }),
    on(el, 'change', 'select[data-in="tr1u"]', (e, x) => { memo.tr1u = x.value; paint(); }),
    on(el, 'change', '[data-in="trail"]', (e, c) => { st.trail = c.checked; memo.trail = st.trail; showErr(''); paint(); if (st.trail && input('trd') && !input('trd').value) input('trd').focus({ preventScroll: true }); }),
    on(el, 'change', 'select[data-in="trunit"]', (e, x) => { memo.trunit = x.value; showErr(''); paint(); }),
    /* Enter only opens the confirm: no single key sends an order, One-Click or not (spec §12) */
    on(el, 'keydown', 'input[type="text"]', (e, x) => {
      if (x.dataset.in === 'slipm') { if (e.key === 'Enter') { e.preventDefault(); saveSlip(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); editSlip(false); } return; }
      if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); submit(true); }
    }),
    on(el, 'click', '[data-act="slipmax"]', () => editSlip(!st.slipEdit)),
    on(el, 'click', '[data-act="slipok"]', () => saveSlip()),
    /* commas come out while typing (a tick later, when the selection has settled); the caret or a selected field stays as it was */
    on(el, 'focusin', 'input[type="text"]', (e, x) => setTimeout(() => {
      if (document.activeElement !== x || !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(x.value) || x.value.startsWith('0,')) return;
      const at = [x.selectionStart, x.selectionEnd].map((p) => p - (x.value.slice(0, p).match(/,/g) || []).length);
      x.value = x.value.replace(/,/g, '');
      x.setSelectionRange(at[0], at[1]);
    }, 0)),
    on(el, 'focusout', 'input[type="text"]', (e, x) => { tidy(x); setTimeout(paint, 0); }),
    ctx.store.watch(['market', 'accountId', 'feed'], () => { if (closeConfirm) closeConfirm(); build(); }),
    ctx.store.watch('templates', () => paintTemplates()),
    ctx.store.watch(['session', 'conn', 'accounts'], () => { if (!pay) paint(); }),
    ctx.store.watch(['session', 'conn'], () => paint()),
    ctx.store.watch('ticketPrice', takeBookPrice),
    ctx.store.watch('prefs', () => { const u = unitNow(); if (u !== st.unit && input('unit')) { setUnit(u); memo.unit = null; } else paint(); })
  ];
  const clock = setInterval(() => { if (sl) paint(); }, 1000);
  build();
  return () => {
    gen++;
    clearInterval(clock);
    if (closeConfirm) closeConfirm();
    if (closeChild) closeChild();
    unsubs.forEach((f) => f());
    offs.forEach((f) => f());
    el.removeAttribute('data-tour');
    if (lastPub !== 'null') ctx.store.set({ ticketSize: null });
  };
}

export const MOUNTS = { ticket: mountTicket };
