/* The editors the tables open: TP / SL, Close At Limit, Edit Order (phone) and the close-at-market confirm.
   Desktop: a popover anchored to the button that opened it. Phone: a bottom sheet. Every editor is a <form>, so Enter saves;
   Escape closes. All checks that matter stay on the engine; the inline messages only save a round trip. */

import { esc, on, h, trapFocus, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { price, size, usd, tone, TYPE_LABEL } from '../core/format.js';
import { editFields } from './rows.js';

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

export function report(ctx, r) {
  if (r && r.ok === false) {
    const msg = r.message || (r.results || []).filter((x) => !x.ok).map((x) => x.message).join(' ');
    ctx.toast({ title: 'Order Rejected', body: msg, tone: 'no' });
    return false;
  }
  return true;
}

/* Runs an engine action; a transport failure becomes a toast instead of an unhandled rejection. */
export async function send(ctx, fn) {
  try {
    return await fn();
  } catch (e) {
    console.warn(e);
    return { ok: false, message: 'No connection. Please try again.' };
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

    const pair = (k, label, pctLabel, val) => '<div class="tb-pair"><label class="tb-in"><span>' + label + '</span><input class="num" data-px="' + k + '" inputmode="decimal" autocomplete="off" value="' + fixed(val, m.priceDecimals) + '"' + (k === 'tp' && ctx.store.get().layout !== 'phone' ? ' autofocus' : '') + '></label>'
      + '<label class="tb-in tb-in2"><span>' + pctLabel + '</span><input class="num" data-v="' + k + '" inputmode="decimal" autocomplete="off" aria-label="' + pctLabel + ' for ' + label + '"><i data-u></i></label></div><p class="tb-err" data-err="' + k + '" role="alert" hidden></p>';

    el.innerHTML = '<form class="tb-form" novalidate>'
      + '<div class="tb-note"><span>Entire Position · Triggers On Mark</span><select class="tb-sel" data-unit aria-label="Show target as"><option value="roi">ROI %</option><option value="chg">Change %</option><option value="pnl">PnL $</option></select></div>'
      + '<div class="tb-sum"><span>Entry Price</span><b class="num">' + price(pos.entryPrice, m) + '</b><span>Mark Price</span><b class="num" data-mark>' + price(mark, m) + '</b></div>'
      + pair('tp', 'TP Price', 'Gain', pos.tp) + pair('sl', 'SL Price', 'Loss', pos.sl)
      + '<div class="tb-sum"><span>Expected Profit</span><b class="num" data-exp="tp"></b><span>Expected Loss</span><b class="num" data-exp="sl"></b></div>'
      + '<p class="tb-err" data-server role="alert" hidden></p>'
      + '<div class="tb-foot"><button type="button" class="btn tb-red" data-remove' + (pos.tp || pos.sl ? '' : ' disabled') + '>Remove Both</button><button type="submit" class="btn pri" data-save>Save</button></div></form>';

    const q = (s) => el.querySelector(s);
    const px = (k) => q('[data-px="' + k + '"]');
    const vf = (k) => q('[data-v="' + k + '"]');
    q('[data-unit]').value = unit;

    const problem = (k, v) => {
      if (v == null) return '';
      if (!(v > 0)) return 'Enter a price above 0.';
      const above = (k === 'tp') === long;
      if (above ? v <= mark : v >= mark) return (k === 'tp' ? 'Take profit' : 'Stop loss') + ' must be ' + (above ? 'above' : 'below') + ' the mark price (' + price(mark, m) + ') for a ' + pos.side + '.';
      return '';
    };
    const changed = (k) => {
      const v = parseNum(px(k).value);
      const cur = k === 'tp' ? pos.tp : pos.sl;
      return !(v == null && !cur) && fixed(v, m.priceDecimals) !== fixed(cur, m.priceDecimals);
    };

    function check() {
      let bad = false;
      for (const k of ['tp', 'sl']) {
        const v = parseNum(px(k).value);
        const msg = changed(k) ? problem(k, v) : '';
        const err = q('[data-err="' + k + '"]');
        setText(err, msg);
        err.hidden = !msg;
        px(k).closest('.tb-in').classList.toggle('bad', !!msg);
        px(k).setAttribute('aria-invalid', String(!!msg));
        if (msg) bad = true;
        const pnl = v > 0 ? dir * (v - pos.entryPrice) * pos.size : null;
        const exp = q('[data-exp="' + k + '"]');
        setText(exp, pnl == null ? '\u2013' : usd(pnl, { sign: true }));
        exp.className = 'num ' + tone(pnl);
      }
      setText(q('[data-server]'), serverMsg);
      q('[data-server]').hidden = !serverMsg;
      q('[data-save]').disabled = busy || bad || !(changed('tp') || changed('sl'));
    }
    function syncUnits() {
      el.querySelectorAll('[data-u]').forEach((x) => setText(x, unit === 'pnl' ? '$' : '%'));
      for (const k of ['tp', 'sl']) vf(k).value = shown(parseNum(px(k).value));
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
      ctx.toast({ title: done, body: pos.market, tone: 'ok' });
      close();
    }

    q('form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (q('[data-save]').disabled) return;
      const patch = {};
      for (const k of ['tp', 'sl']) if (changed(k)) patch[k] = parseNum(px(k).value);
      save(patch, 'TP / SL Saved');
    });
    q('[data-remove]').addEventListener('click', () => save({ tp: null, sl: null }, 'TP / SL Removed'));
    const offs = [
      on(el, 'input', '[data-px]', (e, i) => { serverMsg = ''; vf(i.dataset.px).value = shown(parseNum(i.value)); check(); }),
      on(el, 'input', '[data-v]', (e, i) => {
        const k = i.dataset.v;
        const raw = i.value.trim();
        let v = parseNum(raw);
        serverMsg = '';
        if (v == null) px(k).value = '';
        else if (isFinite(v)) {
          /* an unsigned number means "gain" in the TP row and "loss" in the SL row */
          if (k === 'sl' && !/^[+\-\u2212]/.test(raw)) v = -v;
          px(k).value = fixed(fromUnit(v), m.priceDecimals);
        }
        check();
      }),
      on(el, 'change', '[data-unit]', (e, s) => { unit = s.value; try { localStorage.setItem(UNIT_KEY, unit); } catch (err) { /* private mode */ } syncUnits(); }),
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
      + '<div class="tb-note"><span>Reduce Only · ' + (long ? 'Sell' : 'Buy') + ' ' + esc(pos.market) + '</span></div>'
      + '<div class="tb-in"><label for="tb-clp">Price</label><input id="tb-clp" class="num" data-px inputmode="decimal" autocomplete="off"' + (ctx.store.get().layout !== 'phone' ? ' autofocus' : '') + '><button type="button" class="tb-chip" data-mid>Mid</button></div>'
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
    const mid = () => { if (book) input.value = fixed(book.mid, m.priceDecimals); };
    check();
    const offs = [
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
      if (!r.fills || !r.fills.length) ctx.toast({ title: 'Close Order Placed', body: (long ? 'Sell ' : 'Buy ') + size(s, m) + ' ' + m.base + ' @ ' + price(px, m) + ' · Reduce Only', tone: 'ok' });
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
    const start = { price: fixed(order.price, m.priceDecimals), triggerPrice: fixed(order.triggerPrice, m.priceDecimals), size: fixed(remaining, m.sizeDecimals) };
    const labels = { price: 'Limit Price', triggerPrice: 'Trigger (Mark)', size: partly ? 'Remaining Size' : 'Size' };
    const fields = editFields(order);
    let busy = false;
    el.innerHTML = '<form class="tb-form" novalidate><div class="tb-note"><span>' + esc((order.side === 'buy' ? 'Buy ' : 'Sell ') + (TYPE_LABEL[order.type] || order.type) + ' · ' + order.market) + '</span></div>'
      + fields.map((f) => '<label class="tb-in"><span>' + labels[f] + '</span><input class="num" data-f="' + f + '" inputmode="decimal" autocomplete="off" value="' + start[f] + '"></label>').join('')
      + '<p class="tb-err" data-server role="alert" hidden></p><button type="submit" class="btn pri tb-wide" data-save disabled>Save Changes</button></form>';
    const q = (s) => el.querySelector(s);
    const patch = () => {
      const out = {};
      for (const i of el.querySelectorAll('[data-f]')) if (i.value !== start[i.dataset.f]) out[i.dataset.f] = parseNum(i.value);
      return out;
    };
    const check = () => {
      const p = Object.values(patch());
      q('[data-save]').disabled = busy || !p.length || !p.every((v) => v > 0);
    };
    const off = on(el, 'input', '[data-f]', () => { q('[data-server]').hidden = true; check(); });
    q('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (q('[data-save]').disabled) return;
      busy = true;
      check();
      const r = await send(ctx, () => ctx.engine.modifyOrder({ accountId, orderId: order.id, ...patch() }));
      busy = false;
      if (!r.ok) { setText(q('[data-server]'), r.message); q('[data-server]').hidden = false; check(); return; }
      ctx.toast({ title: 'Order Changed', body: order.market, tone: 'ok' });
      close();
    });
    return off;
  };
}

/* ---------- Close At Market: one position or all listed ones. Always asks (spec §6.3, §7.1). ----------
   markets: the position markets to close; all: true when that is every position on the account. */
export function closeConfirm(ctx, { accountId, markets, all, single, scope }) {
  ctx.sheet({
    title: single ? 'Close ' + markets[0] + ' At Market?' : 'Close All ' + (scope ? scope + ' ' : '') + 'Positions?',
    mount: (el, c, o) => {
      let list = [];
      el.innerHTML = '<div class="t2-confirm"><div class="t2-cbody"><p class="tb-lead" data-lead></p><div class="tb-list"><div data-list></div><div class="tb-li tb-total"><b>' + (single ? 'Est. PnL' : 'Est. Total PnL') + '</b><b class="num" data-total></b></div></div></div>'
        + '<div class="t2-cbtn"><button class="btn" data-no>Cancel</button><button class="btn sell" data-yes autofocus>' + (single ? 'Close At Market' : 'Close All At Market') + '</button></div></div>';
      const q = (s) => el.querySelector(s);
      const off = ctx.engine.subscribe('account', { accountId }, (p) => {
        list = p.positions.filter((x) => all || markets.includes(x.market));
        if (!list.length) { o.close(); return; }
        const n = list.length;
        setText(q('[data-lead]'), (n === 1 ? 'This position closes' : n === 2 ? 'Both positions close' : 'All ' + n + ' positions close') + ' at market. Waiting TP / SL orders on ' + (n === 1 ? 'it are' : 'them are') + ' cancelled.');
        const html = list.map((x) => { const m = ctx.market(x.market); return '<div class="tb-li"><span>' + esc(x.market) + ' ' + (x.side === 'long' ? 'Long' : 'Short') + ' <span class="num">' + size(x.size, m) + '</span></span><span class="num ' + tone(x.unrealizedPnl) + '">' + usd(x.unrealizedPnl, { sign: true }) + '</span></div>'; }).join('');
        const box = q('[data-list]');
        if (box.innerHTML !== html) box.innerHTML = html;
        const total = list.reduce((a, x) => a + x.unrealizedPnl, 0);
        setText(q('[data-total]'), usd(total, { sign: true }));
        q('[data-total]').className = 'num ' + tone(total);
      });
      q('[data-no]').addEventListener('click', () => o.close());
      q('[data-yes]').addEventListener('click', async () => {
        const ids = list.map((x) => x.market);
        if (!ids.length) return;
        o.close();
        if (all && !single) { report(ctx, await send(ctx, () => ctx.engine.closeAll({ accountId }))); return; }
        for (const market of ids) report(ctx, await send(ctx, () => ctx.engine.closePosition({ accountId, market })));
      });
      return off;
    }
  });
}
