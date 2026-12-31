/* The editors the tables open: TP / SL, Close At Limit, Edit Order (phone) and the close-at-market confirm.
   Desktop: a popover anchored to the button that opened it. Phone: a bottom sheet. Every editor is a <form>, so Enter saves;
   Escape closes. All checks that matter stay on the engine; the inline messages only save a round trip. */

import { coinIcon } from '../core/coins.js';
import { esc, on, h, trapFocus, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { price, size, usd, tone, TYPE_LABEL, pairName } from '../core/format.js';
import { editFields } from './rows.js';
import { pendingToast } from '../ticket/confirm.js';

const UNIT_KEY = 'fs.t2.tbTpUnit';
const MINUS = /\u2212/g;

/* "1,234.5" or "−11.4" -> number; "" -> null; anything else -> NaN */
export function parseNum(text) {
  const s = String(text).replace(MINUS, '-').replace(/[,\s$%]/g, '');
  if (s === '') return null;
  return Number(s);
}

const fixed = (v, d) => (v == null || !isFinite(v) ? '' : v.toFixed(d));
const floorTo = (v, step, d) => Number((Math.floor(v / step + 1e-9) * step).toFixed(d));
/* thousands separators without rounding what was typed, put back when a price input is left. Never changed on focus: that
   would drop the selection a click or Tab just made. parseNum reads them either way. */
const grouped = (text) => String(text).replace(/,/g, '').replace(/^\d+/, (x) => x.replace(/\B(?=(\d{3})+$)/g, ','));
const separators = (el) => on(el, 'focusout', 'input[data-sep]', (e, i) => { i.value = grouped(i.value); });
/* a TP / SL more than 10 times above or below the mark is a typing mistake */
const MAX_FAR = 10;

export function report(ctx, r) {
  if (r && r.ok === false) {
    const msg = r.message || (r.results || []).filter((x) => !x.ok).map((x) => x.message).join(' ');
    ctx.toast({ title: 'Order Rejected', body: msg, tone: 'no' });
    return false;
  }
  /* not confirmed by the trading engine yet: no success message (the caller stops here) */
  if (r && r.pending) { pendingToast(ctx); return false; }
  return true;
}

/* Runs an engine action; a transport failure becomes a toast instead of an unhandled rejection. */
export async function send(ctx, fn) {
  try {
    return await fn();
  } catch (e) {
    console.warn(e);
    return { ok: false, message: 'No connection. Check your positions and open orders before trying again.' };
  }
}

/* -> { close, el }. mount(el, close) returns a cleanup. */
export function openEditor(ctx, { anchor, title, mount, onClose }) {
  if (ctx.store.get().layout === 'phone') {
    let body = null;
    const close = ctx.sheet({ title, mount: (el, c, o) => { body = el; return mount(el, o.close); }, onClose });
    return { close, el: body };
  }
  const id = 'tbp' + Math.random().toString(36).slice(2, 8);
  const pop = h('<div class="tb-pop" role="dialog" aria-modal="true" aria-labelledby="' + id + '"><div class="tb-ph"><h2 id="' + id + '">' + esc(title) + '</h2><button type="button" class="tb-x" data-x aria-label="Close">' + ICON.close + '</button></div><div class="tb-pb"></div></div>');
  document.body.appendChild(pop);
  const cleanup = mount(pop.querySelector('.tb-pb'), () => close()) || (() => {});
  const place = () => {
    if (!anchor.isConnected) return;
    const a = anchor.getBoundingClientRect();
    const w = pop.offsetWidth;
    const hgt = pop.offsetHeight;
    const below = a.bottom + 6;
    const top = below + hgt <= innerHeight - 8 ? below : Math.max(8, a.top - 6 - hgt);
    pop.style.top = top + 'px';
    pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, a.right - w)) + 'px';
  };
  place();
  anchor.classList.add('on');
  anchor.setAttribute('aria-expanded', 'true');
  const release = trapFocus(pop);
  const first = pop.querySelector('[autofocus]');
  if (first) { first.focus({ preventScroll: true }); if (first.select) first.select(); }
  const ro = window.ResizeObserver ? new ResizeObserver(place) : null;
  if (ro) ro.observe(pop);
  let closed = false;
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const onDown = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target) && !e.target.closest('.t2-toasts')) close(false); };
  const onMove = () => close(false);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onDown, true);
  addEventListener('resize', onMove);
  pop.querySelector('[data-x]').addEventListener('click', () => close());
  function close(refocus = true) {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onDown, true);
    removeEventListener('resize', onMove);
    if (ro) ro.disconnect();
    anchor.classList.remove('on');
    anchor.removeAttribute('aria-expanded');
    cleanup();
    if (refocus !== false) release();
    pop.remove();
    if (onClose) onClose();
  }
  return { close: () => close(false), el: pop };
}

/* ---------- TP / SL (whole position) ---------- */
export function tpslForm(ctx, accountId, pos) {
  return (el, close) => {
    const m = ctx.market(pos.market);
    const long = pos.side === 'long';
    const dir = long ? 1 : -1;
    const margin = pos.size * pos.entryPrice / pos.leverage;
    let mark = pos.markPrice;
    let unit = 'roi';
    try { unit = localStorage.getItem(UNIT_KEY) || 'roi'; } catch (e) { /* private mode */ }
    let busy = false;
    let serverMsg = '';
    /* trailing stop (our engine only): it takes the place of the SL price; the engine moves it, so it is set again, never moved */
    const was = pos.slTrail || null;
    /* take profit levels and their one stop loss: the server refuses a trailing stop on it (engine accounts), so it is off */
    const trailShared = !was && !!ctx.engine.capabilities.levelsNeedSl && !!(pos.tps && pos.tps.length);
    const canTrail = !!ctx.engine.capabilities.trailingStop && !trailShared;
    /* an account whose trailing stop takes no activation price (engine accounts) */
    const canAct = !ctx.engine.capabilities.noTrailActivation;
    let trailOn = canTrail && !!was;
    let trBy = was ? was.by : 'pct';

    /* second field <-> price; positive = in the position's favour */
    const toUnit = (px) => {
      const move = dir * (px - pos.entryPrice);
      if (unit === 'pnl') return move * pos.size;
      const chg = move / pos.entryPrice * 100;
      return unit === 'chg' ? chg : chg * pos.leverage;
    };
    const fromUnit = (v) => {
      const move = unit === 'pnl' ? v / pos.size : (unit === 'chg' ? v : v / pos.leverage) / 100 * pos.entryPrice;
      return Number((Math.round((pos.entryPrice + dir * move) / m.tick) * m.tick).toFixed(m.priceDecimals));
    };
    const shown = (px) => {
      if (!(px > 0)) return '';
      const v = toUnit(px);
      return (v > 0 ? '+' : v < 0 ? '\u2212' : '') + Math.abs(v).toFixed(unit === 'pnl' ? 2 : 1);
    };

    /* rows whose Gain / Loss value cannot become a price */
    const unitBad = {};
    const inRange = (v) => v > 0 && v <= mark * MAX_FAR && v >= mark / MAX_FAR;

    const pair = (k, label, pctLabel, val) => '<div class="tb-pair"><label class="tb-in"><span>' + label + '</span><input class="num" data-px="' + k + '" data-sep inputmode="decimal" autocomplete="off" value="' + grouped(fixed(val, m.priceDecimals)) + '"' + (k === 'tp' && ctx.store.get().layout !== 'phone' ? ' autofocus' : '') + '></label>'
      + '<label class="tb-in tb-in2"><span>' + pctLabel + '</span><input class="num" data-v="' + k + '" inputmode="decimal" autocomplete="off" aria-label="' + pctLabel + ' for ' + label + '"><i data-u></i></label></div><p class="tb-err" data-err="' + k + '" role="alert" hidden></p>';

    el.innerHTML = '<form class="tb-form" novalidate>'
      + '<div class="tb-note"><span>Entire Position · Triggers On Mark</span></div><div class="tb-units" role="group" aria-label="Show target as">' + [['roi', 'ROI %'], ['chg', 'Change %'], ['pnl', 'PnL $']].map(([v, l]) => '<button type="button" class="tb-chip" data-unit="' + v + '">' + l + '</button>').join('') + '</div>'
      /* take profit levels on this position: a take profit saved here replaces them (newest wins) */
      + (pos.tps && pos.tps.length ? '<p class="tb-trnote">Take profit levels: ' + esc(pos.tps.map((x) => 'TP' + x.no + ' ' + price(x.price, m) + ' (' + size(x.size - (x.filled || 0), m) + ' ' + m.base + ')').join(' \u00b7 ')) + '. A take profit saved here replaces them; Remove Both removes them too.' + (ctx.engine.capabilities.levelsNeedSl ? ' Their shared stop loss cannot be changed on its own on this account.' : '') + '</p>' : '')
      + '<div class="tb-sum"><span>Entry Price</span><b class="num">' + price(pos.entryPrice, m) + '</b><span>Mark Price</span><b class="num" data-mark>' + price(mark, m) + '</b></div>'
      + pair('tp', 'TP Price', 'Gain', pos.tp) + '<div data-slpair>' + pair('sl', 'SL Price', 'Loss', pos.sl) + '</div>'
      + (trailShared && ctx.engine.capabilities.trailingStop ? '<label class="tb-ck"><input type="checkbox" disabled aria-describedby="tb-notrail"><span>Trailing Stop</span></label><p class="tb-trnote" id="tb-notrail">Your take profit levels share this stop loss, so it cannot trail. Use Remove Both first.</p>' : '')
      + (canTrail ? '<label class="tb-ck"><input type="checkbox" data-trail' + (trailOn ? ' checked' : '') + '><span>Trailing Stop</span></label>'
        + '<div class="tb-trail" data-trbox' + (trailOn ? '' : ' hidden') + '><div class="tb-pair"><label class="tb-in"><span>Trail By</span><input class="num" data-tr="v" inputmode="decimal" autocomplete="off" value="' + (was ? esc(String(was.value)) : '') + '"></label>'
        + '<div class="tb-units tb-units2" role="group" aria-label="Trailing distance in">' + [['pct', '%'], ['px', 'USD']].map(([v, l]) => '<button type="button" class="tb-chip" data-trby="' + v + '">' + l + '</button>').join('') + '</div></div>'
        + (canAct ? '<label class="tb-in"><span>Activation (Optional)</span><input class="num" data-tr="act" data-sep inputmode="decimal" autocomplete="off" value="' + (was && was.activation ? grouped(fixed(was.activation, m.priceDecimals)) : '') + '"></label>'
          : '<p class="tb-trnote">An activation price is not available on this account: the stop starts trailing at once.</p>')
        + '<p class="tb-err" data-err="trail" role="alert" hidden></p><p class="tb-trnote" data-trnote></p></div>' : '')
      + '<div class="tb-sum"><span>Expected Profit</span><b class="num" data-exp="tp"></b><span>Expected Loss</span><b class="num" data-exp="sl"></b></div>'
      + '<p class="tb-err" data-server role="alert" hidden></p>'
      + '<div class="tb-foot"><button type="button" class="btn tb-red" data-remove' + (pos.tp || pos.sl || (pos.tps && pos.tps.length) ? '' : ' disabled') + '>Remove Both</button><button type="submit" class="btn pri" data-save>Save</button></div></form>';

    const q = (s) => el.querySelector(s);
    const px = (k) => q('[data-px="' + k + '"]');
    const vf = (k) => q('[data-v="' + k + '"]');
    const problem = (k, v) => {
      if (v == null) return '';
      if (!(v > 0)) return 'Enter a price above 0.';
      if (!inRange(v)) return (k === 'tp' ? 'Take profit' : 'Stop loss') + ' is too far from the mark price (' + price(mark, m) + ').';
      const above = (k === 'tp') === long;
      if (above ? v <= mark : v >= mark) return (k === 'tp' ? 'Take profit' : 'Stop loss') + ' must be ' + (above ? 'above' : 'below') + ' the mark price (' + price(mark, m) + ') for a ' + pos.side + '.';
      return '';
    };
    const changed0 = (k) => {
      const v = parseNum(px(k).value);
      const cur = k === 'tp' ? pos.tp : pos.sl;
      return !(v == null && !cur) && fixed(v, m.priceDecimals) !== fixed(cur, m.priceDecimals);
    };
    /* the SL counts as changed when its price changed, or when a trailing stop is being turned into a fixed one (trailing off) */
    const changed = (k) => (k === 'sl' ? !trailOn && (changed0('sl') || !!was) : changed0(k));
    /* the trailing stop typed here: { T, start, bad } (null when off) */
    const trq = (k) => q('[data-tr="' + k + '"]');
    function trailNow() {
      if (!trailOn) return null;
      const v = parseNum(trq('v').value);
      const act = trq('act') ? parseNum(trq('act').value) : null;
      if (v == null) return { T: null, start: null, bad: '' };
      if (!(v > 0) || !isFinite(v)) return { T: null, start: null, bad: 'Enter a trailing distance above zero.' };
      const pct = trBy === 'pct' ? v : v / mark * 100;
      const dist = trBy === 'pct' ? mark * v / 100 : v;
      const start = Number((Math.round((mark - dir * dist) / m.tick) * m.tick).toFixed(m.priceDecimals));
      let bad = '';
      if (pct < 0.1 - 1e-9 || pct > 50 + 1e-9) bad = 'The trailing distance must be between 0.1% and 50%' + (trBy === 'px' ? ' of the price (' + price(mark * 0.001, m) + ' to ' + price(mark * 0.5, m) + ')' : '') + '.';
      else if (act != null && (!(act > 0) || !isFinite(act))) bad = 'Enter an activation price above 0, or leave it empty.';
      else if (act != null && (long ? act <= mark : act >= mark)) bad = 'The activation price must be ' + (long ? 'above' : 'below') + ' the mark price (' + price(mark, m) + ') for a ' + pos.side + '.';
      return { T: { by: trBy, value: v, ...(act != null ? { activation: act } : {}) }, start, bad };
    }
    const trailChanged = (tr) => !!tr && !!tr.T && (!was || was.by !== tr.T.by || +was.value !== +tr.T.value || (was.activation || null) !== (tr.T.activation != null ? tr.T.activation : null));

    function check() {
      let bad = false;
      const found = {};
      const tr = trailNow();
      for (const k of trailOn ? ['tp'] : ['tp', 'sl']) {
        const v = parseNum(px(k).value);
        const typed = v != null && !isFinite(v);
        const msg = unitBad[k] || (typed ? 'Enter a number.' : changed(k) ? problem(k, v) : '');
        found[k] = v;
        const err = q('[data-err="' + k + '"]');
        setText(err, msg);
        err.hidden = !msg;
        px(k).closest('.tb-in').classList.toggle('bad', !!msg);
        px(k).setAttribute('aria-invalid', String(!!msg));
        vf(k).closest('.tb-in').classList.toggle('bad', !!unitBad[k]);
        if (msg) bad = true;
      }
      if (canTrail) {
        q('[data-slpair]').hidden = trailOn;
        q('[data-trbox]').hidden = !trailOn;
        el.querySelectorAll('[data-trby]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.trby === trBy)));
        const msg = tr ? tr.bad : '';
        const err = q('[data-err="trail"]');
        setText(err, msg);
        err.hidden = !msg;
        trq('v').closest('.tb-in').classList.toggle('bad', !!msg && !/activation/.test(msg));
        if (trq('act')) trq('act').closest('.tb-in').classList.toggle('bad', !!msg && /activation/.test(msg));
        if (msg || (tr && !tr.T)) bad = true;
        if (trailOn) found.sl = tr && tr.T && !tr.bad ? tr.start : null;
        setText(q('[data-trnote]'), trailOn ? trailLine(tr) : '');
      }
      /* no figures while either side is invalid */
      for (const k of ['tp', 'sl']) {
        const v = found[k];
        const pnl = !bad && v > 0 ? dir * (v - pos.entryPrice) * pos.size : null;
        const exp = q('[data-exp="' + k + '"]');
        setText(exp, pnl == null ? '\u2013' : usd(pnl, { sign: true }));
        exp.className = 'num ' + tone(pnl);
      }
      setText(q('[data-server]'), serverMsg);
      q('[data-server]').hidden = !serverMsg;
      q('[data-save]').disabled = busy || bad || !(changed('tp') || changed('sl') || (trailOn && trailChanged(tr)));
    }
    /* where the trailing stop is now (as saved) or where a new one starts */
    function trailLine(tr) {
      const up = long ? 'up with each new high' : 'down with each new low';
      const back = long ? 'never down' : 'never up';
      if (was && !trailChanged(tr)) return was.active ? 'Now at ' + price(pos.sl, m) + ' · best mark ' + price(was.best, m) + '. It moves ' + up + ', ' + back + '.' : 'Waits at ' + price(pos.sl, m) + ' until the mark price reaches ' + price(was.activation, m) + ', then moves ' + up + ', ' + back + '.';
      if (!tr || !tr.T || tr.bad) return 'Follows the mark price as it moves your way and never moves back.';
      return tr.T.activation != null ? 'Starts at ' + price(tr.start, m) + '. Once the mark price reaches ' + price(tr.T.activation, m) + ', it moves ' + up + ', ' + back + '.' : 'Starts at ' + price(tr.start, m) + ' and moves ' + up + ' of the mark price, ' + back + '.';
    }
    function syncUnits() {
      el.querySelectorAll('[data-u]').forEach((x) => setText(x, unit === 'pnl' ? '$' : '%'));
      el.querySelectorAll('[data-unit]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.unit === unit)));
      for (const k of ['tp', 'sl']) {
        const v = parseNum(px(k).value);
        unitBad[k] = '';
        vf(k).value = inRange(v) ? shown(v) : '';
      }
    }
    syncUnits();
    check();

    async function save(patch, done) {
      busy = true;
      serverMsg = '';
      check();
      const r = await send(ctx, () => ctx.engine.setPositionTpSl({ accountId, market: pos.market, ...patch }));
      busy = false;
      if (!r.ok) { serverMsg = r.message; check(); return; }
      ctx.toast({ title: done, body: pairName(pos.market), tone: 'ok' });
      close();
    }

    q('form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (q('[data-save]').disabled) return;
      const patch = {};
      for (const k of ['tp', 'sl']) if (changed(k)) patch[k] = parseNum(px(k).value);
      const tr = trailNow();
      if (trailOn && trailChanged(tr)) { delete patch.sl; patch.trail = tr.T; }
      save(patch, 'TP / SL Saved');
    });
    q('[data-remove]').addEventListener('click', () => save({ tp: null, sl: null }, 'TP / SL Removed'));
    const offs = [
      on(el, 'input', '[data-px]', (e, i) => { const k = i.dataset.px; const v = parseNum(i.value); serverMsg = ''; unitBad[k] = ''; vf(k).value = inRange(v) ? shown(v) : ''; check(); }),
      on(el, 'input', '[data-v]', (e, i) => {
        const k = i.dataset.v;
        const raw = i.value.trim();
        let v = parseNum(raw);
        serverMsg = '';
        unitBad[k] = '';
        if (v == null || /^[+\-\u2212]?\.?$/.test(raw)) px(k).value = '';
        else {
          /* an unsigned number means "gain" in the TP row and "loss" in the SL row */
          if (k === 'sl' && !/^[+\-\u2212]/.test(raw)) v = -v;
          const to = isFinite(v) ? fromUnit(v) : NaN;
          if (inRange(to)) px(k).value = grouped(fixed(to, m.priceDecimals));
          else { px(k).value = ''; unitBad[k] = 'That ' + (k === 'tp' ? 'gain' : 'loss') + ' is out of range. Enter a smaller value.'; }
        }
        check();
      }),
      on(el, 'change', '[data-trail]', (e, c) => { trailOn = c.checked; serverMsg = ''; if (!trailOn && was && !parseNum(px('sl').value)) px('sl').value = grouped(fixed(pos.sl, m.priceDecimals)); check(); if (trailOn) trq('v').focus(); }),
      on(el, 'input', '[data-tr]', () => { serverMsg = ''; check(); }),
      on(el, 'click', '[data-trby]', (e, b) => { trBy = b.dataset.trby; serverMsg = ''; check(); }),
      on(el, 'click', '[data-unit]', (e, b) => { unit = b.dataset.unit; try { localStorage.setItem(UNIT_KEY, unit); } catch (err) { /* private mode */ } syncUnits(); check(); }),
      separators(el),
      ctx.engine.subscribe('ticker', { market: pos.market }, (t) => { mark = t.mark; setText(q('[data-mark]'), price(mark, m)); check(); })
    ];
    return () => offs.forEach((f) => f());
  };
}

/* ---------- Close At Limit ---------- */
export function closeLimitForm(ctx, accountId, pos) {
  return (el, close) => {
    const m = ctx.market(pos.market);
    const long = pos.side === 'long';
    let book = null;
    let pct = 100;
    let busy = false;
    let serverMsg = '';
    let touched = false;
    el.innerHTML = '<form class="tb-form" novalidate>'
      + '<div class="tb-note"><span>Reduce Only · ' + (long ? 'Sell' : 'Buy') + ' ' + esc(pairName(pos.market)) + '</span></div>'
      + '<div class="tb-in"><label for="tb-clp">Price</label><input id="tb-clp" class="num" data-px data-sep inputmode="decimal" autocomplete="off"' + (ctx.store.get().layout !== 'phone' ? ' autofocus' : '') + '><button type="button" class="tb-chip" data-mid>Mid</button></div>'
      + '<div class="tb-chips" role="group" aria-label="Share of the position">' + [25, 50, 75, 100].map((p) => '<button type="button" class="tb-chip" data-pct="' + p + '" aria-pressed="' + (p === 100) + '">' + p + '%</button>').join('') + '</div>'
      + '<div class="tb-sum"><span>Size</span><b class="num" data-size></b><span>Est. PnL</span><b class="num" data-est></b></div>'
      + '<p class="tb-hint" data-hint hidden></p><p class="tb-err" data-server role="alert" hidden></p>'
      + '<button type="submit" class="btn pri tb-wide" data-save>Place Close Order</button></form>';
    const q = (s) => el.querySelector(s);
    const input = q('[data-px]');
    const qty = () => (pct === 100 ? pos.size : floorTo(pos.size * pct / 100, m.sizeStep, m.sizeDecimals));
    function check() {
      const v = parseNum(input.value);
      const s = qty();
      const ok = v > 0 && s > 0;
      setText(q('[data-size]'), size(s, m) + ' ' + m.base);
      const est = v > 0 ? (long ? 1 : -1) * (v - pos.entryPrice) * s : null;
      setText(q('[data-est]'), est == null ? '\u2013' : usd(est, { sign: true }));
      q('[data-est]').className = 'num ' + tone(est);
      const now = book && v > 0 && (long ? v <= book.bids[0][0] : v >= book.asks[0][0]);
      setText(q('[data-hint]'), now ? 'This price fills right away at the best available.' : '');
      q('[data-hint]').hidden = !now;
      setText(q('[data-server]'), serverMsg);
      q('[data-server]').hidden = !serverMsg;
      q('[data-save]').disabled = busy || !ok;
    }
    const mid = () => { if (book) input.value = grouped(fixed(book.mid, m.priceDecimals)); };
    check();
    const offs = [
      separators(el),
      ctx.engine.subscribe('book', { market: pos.market, depth: 1 }, (b) => { const first = !book; book = b; if (first && !touched) { mid(); if (document.activeElement === input) input.select(); } check(); }),
      on(el, 'input', '[data-px]', () => { touched = true; serverMsg = ''; check(); }),
      on(el, 'click', '[data-mid]', () => { touched = true; mid(); check(); }),
      on(el, 'click', '[data-pct]', (e, b) => { pct = Number(b.dataset.pct); el.querySelectorAll('[data-pct]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); check(); })
    ];
    q('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (q('[data-save]').disabled) return;
      busy = true;
      check();
      const px = parseNum(input.value);
      const s = qty();
      const r = await send(ctx, () => ctx.engine.closePosition({ accountId, market: pos.market, size: s, type: 'limit', price: px }));
      busy = false;
      if (!r.ok) { serverMsg = r.message; check(); return; }
      if (r.pending) pendingToast(ctx);
      else if (!r.fills || !r.fills.length) ctx.toast({ title: 'Close Order Placed', body: (long ? 'Sell ' : 'Buy ') + size(s, m) + ' ' + m.base + ' @ ' + price(px, m) + ' · Reduce Only', tone: 'ok' });
      close();
    });
    return () => offs.forEach((f) => f());
  };
}

/* ---------- Edit Order (phone; desktop edits in the cell) ---------- */
export function orderForm(ctx, accountId, order) {
  return (el, close) => {
    const m = ctx.market(order.market);
    const partly = order.filled > 0;
    const remaining = Number((order.size - order.filled).toFixed(m.sizeDecimals));
    const start = { price: grouped(fixed(order.price, m.priceDecimals)), triggerPrice: grouped(fixed(order.triggerPrice, m.priceDecimals)), size: grouped(fixed(remaining, m.sizeDecimals)) };
    const labels = { price: 'Limit Price', triggerPrice: 'Trigger (Mark)', size: partly ? 'Remaining Size' : 'Size' };
    const fields = editFields(order);
    let busy = false;
    el.innerHTML = '<form class="tb-form" novalidate><div class="tb-note"><span>' + esc((order.side === 'buy' ? 'Buy ' : 'Sell ') + (TYPE_LABEL[order.type] || order.type) + ' · ' + pairName(order.market)) + '</span></div>'
      + fields.map((f) => '<label class="tb-in"><span>' + labels[f] + '</span><input class="num" data-f="' + f + '" data-sep inputmode="decimal" autocomplete="off" value="' + start[f] + '"></label>').join('')
      + '<p class="tb-err" data-server role="alert" hidden></p><button type="submit" class="btn pri tb-wide" data-save disabled>Save Changes</button></form>';
    const q = (s) => el.querySelector(s);
    const patch = () => {
      const out = {};
      for (const i of el.querySelectorAll('[data-f]')) if (parseNum(i.value) !== parseNum(start[i.dataset.f])) out[i.dataset.f] = parseNum(i.value);
      return out;
    };
    const check = () => {
      const p = Object.values(patch());
      q('[data-save]').disabled = busy || !p.length || !p.every((v) => v > 0);
    };
    const sep = separators(el);
    const off = on(el, 'input', '[data-f]', () => { q('[data-server]').hidden = true; check(); });
    q('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (q('[data-save]').disabled) return;
      busy = true;
      check();
      const r = await send(ctx, () => ctx.engine.modifyOrder({ accountId, orderId: order.id, ...patch() }));
      busy = false;
      if (!r.ok) { setText(q('[data-server]'), r.message); q('[data-server]').hidden = false; check(); return; }
      ctx.toast({ title: 'Order Changed', body: pairName(order.market), tone: 'ok' });
      close();
    });
    return () => { sep(); off(); };
  };
}

/* ---------- Close At Market: one position. Always asks (spec §6.3, §7.1). All positions: shell/flatten.js. ---------- */
export function closeConfirm(ctx, { accountId, market }) {
  ctx.sheet({
    title: 'Close ' + market + ' At Market?',
    mount: (el, c, o) => {
      let pos = null;
      el.innerHTML = '<div class="t2-confirm"><div class="t2-cbody"><p class="tb-lead">This position closes at market. Waiting TP / SL orders on it are cancelled.</p><div class="tb-list"><div data-list></div><div class="tb-li tb-total"><b>Est. PnL</b><b class="num" data-total></b></div></div></div>'
        + '<div class="t2-cbtn"><button class="btn" data-no>Cancel</button><button class="btn sell" data-yes autofocus>Close At Market</button></div></div>';
      const q = (s) => el.querySelector(s);
      const off = ctx.engine.subscribe('account', { accountId }, (p) => {
        pos = p.positions.find((x) => x.market === market) || null;
        if (!pos) { o.close(); return; }
        const html = '<div class="tb-li"><span>' + coinIcon(market, 16) + ' ' + esc(pairName(market)) + ' ' + (pos.side === 'long' ? 'Long' : 'Short') + ' <span class="num">' + size(pos.size, ctx.market(market)) + '</span></span><span class="num ' + tone(pos.unrealizedPnl) + '">' + usd(pos.unrealizedPnl, { sign: true }) + '</span></div>';
        const box = q('[data-list]');
        if (box.innerHTML !== html) box.innerHTML = html;
        setText(q('[data-total]'), usd(pos.unrealizedPnl, { sign: true }));
        q('[data-total]').className = 'num ' + tone(pos.unrealizedPnl);
      });
      q('[data-no]').addEventListener('click', () => o.close());
      q('[data-yes]').addEventListener('click', async () => {
        if (!pos) return;
        o.close();
        report(ctx, await send(ctx, () => ctx.engine.closePosition({ accountId, market })));
      });
      return off;
    }
  });
}
