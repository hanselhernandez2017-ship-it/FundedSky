/* Order book (spec §8.1; phone §10.2). Desktop: asks over bids with Price / Size / Total. Phone: bids left, asks right, bars
   growing out from the centre. Grouping, view and unit are quiet text chips. Rows are built once per market / grouping / size of panel; each update (at most one per frame,
   the engine sends 10 a second) only writes text that changed and clips the depth bars, and never reads
   layout. Pressing a level sets store.ticketPrice. */

import { on, rafThrottle, setText, esc } from '../core/dom.js';
import { price, size, num, orderUsd as usd } from '../core/format.js';
import { menuHtml, bindMenus } from './menu.js';
import { tokens } from '../core/theme.js';
import { roundTo } from '../engine/adapter.js';
import { bookPrefs, setBookPrefs, watchBookPrefs } from './prefs.js';
import { unitOf, unitName, amount, pickPrice, reducedMotion, watchStale } from './common.js';
import { mountDepth } from './depth.js';

const MULTS = [1, 2, 5, 10, 50, 100];
const PHONE_ROWS = 14;
const VIEWS = [['both', 'Bids And Asks'], ['bids', 'Bids Only'], ['asks', 'Asks Only']];

function deskRow(side) {
  return '<div class="bk-r ' + side + '" data-side="' + side + '"><i></i><b></b><span class="num" data-p></span><span class="num" data-s></span><span class="num" data-t></span></div>';
}

function phoneRow(side) {
  const p = '<span class="num" data-p></span>';
  const s = '<span class="num" data-s></span>';
  return '<div class="bk-r ' + side + '" data-side="' + side + '"><i></i><b></b>' + (side === 'bid' ? s + p : p + s) + '</div>';
}

export function mountBook(el, ctx, opts) {
  const phone = opts.variant === 'phone';
  el.classList.add('bk');
  if (phone) el.classList.add('bk-ph');
  let undo = [];
  let gen = 0;
  let N = 0;

  const stop = () => { undo.forEach((f) => f()); undo = []; };
  /* on the desktop the chips sit in the column's tab bar, on the phone above the book */
  const slot = opts.toolsSlot || null;

  /* levels that fit, the same on both sides: column head 28, spread 40, imbalance 32; what is left over goes to the spread row */
  const fit = () => {
    if (phone) return PHONE_ROWS;
    const row = parseFloat(getComputedStyle(el).getPropertyValue('--row-bk')) || 20;
    const free = (el.clientHeight || 440) - 100;
    const view = bookPrefs().view;
    return Math.max(4, Math.min(60, Math.floor(free / row / (view === 'both' ? 2 : 1))));
  };

  async function build() {
    const my = ++gen;
    const m = ctx.market();
    const first = await ctx.engine.getBook({ market: m.id, depth: 1 });
    if (my !== gen || !first) return;
    stop();
    const P = bookPrefs();
    const bookTick = first.bookTick || m.tick;
    const mult = MULTS.includes(P.group[m.id]) ? P.group[m.id] : 1;
    const step = roundTo(bookTick * mult, m.tick);
    const unit = unitOf(ctx);
    const stepText = (x) => { const s = roundTo(bookTick * x, m.tick).toFixed(m.priceDecimals); return s.includes('.') ? s.replace(/\.?0+$/, '') : s; };
    const depthMode = opts.mode ? opts.mode === 'depth' : P.mode === 'depth';
    const view = phone ? 'both' : P.view;
    N = fit();

    const groups = [['Price Grouping', MULTS.map((x) => ['g' + x, stepText(x), x === mult])]];
    if (!phone) groups.push(['Show', VIEWS.map(([k, l]) => ['v' + k, l, k === view])]);
    const chips = (depthMode ? '' : menuHtml('group', phone ? 'Price Grouping' : 'Grouping And View', stepText(mult), groups))
      + menuHtml('unit', 'Size Unit', unitName(m, unit), [['Size Unit', [['coin', m.base, unit === 'coin'], ['usd', 'USD', unit === 'usd']]]]);
    if (slot) slot.innerHTML = chips;
    const tools = slot ? '' : '<div class="bk-tools"><div class="bk-seg" role="group" aria-label="Book or depth chart"><button data-mode="book" aria-pressed="' + !depthMode + '">Book</button><button data-mode="depth" aria-pressed="' + depthMode + '">Depth</button></div>' + chips + '</div>';

    if (depthMode) {
      el.innerHTML = tools + '<div class="bk-depth"></div>';
      undo.push(mountDepth(el.querySelector('.bk-depth'), ctx, m, bookTick));
      return;
    }

    const mid = '<div class="bk-mid"><b data-last></b><span class="mu" data-mark title="Mark Price"></span><span class="mu" data-spr></span></div>';
    const rows = (side) => (phone ? phoneRow(side) : deskRow(side)).repeat(N);
    const body = phone
      ? '<div class="bk-2h"><div class="bk-h"><span>Bid Size</span><span>Price</span></div><div class="bk-h"><span>Price</span><span>Ask Size</span></div></div>'
        + '<div class="bk-rows bk-2"><div class="bk-bids">' + rows('bid') + '</div><div class="bk-asks">' + rows('ask') + '</div></div>' + mid
      : '<div class="bk-h"><span>Price</span><span>Size</span><span>Total</span></div>'
        + '<div class="bk-rows bk-1">' + (view !== 'bids' ? '<div class="bk-asks">' + rows('ask') + '</div>' : '') + mid + (view !== 'asks' ? '<div class="bk-bids">' + rows('bid') + '</div>' : '') + '<div class="bk-tip" hidden></div></div>';
    el.innerHTML = tools + '<div class="bk-wrap" aria-hidden="true">' + body
      + '<div class="bk-imb"><span class="up" data-ib></span><div><i></i><i></i></div><span class="dn" data-ia></span></div>'
      + '<div class="bk-stale pill wa" hidden></div></div><p class="sr" data-sr></p>';

    /* row 0 is always the best price: asks are drawn bottom-up on the desktop */
    const pick = (side) => {
      const list = [...el.querySelectorAll('.bk-' + side + 's .bk-r')];
      if (side === 'ask' && !phone) list.reverse();
      return list.map((r) => ({ r, bar: r.firstElementChild, dot: r.children[1], p: r.querySelector('[data-p]'), s: r.querySelector('[data-s]'), t: r.querySelector('[data-t]') }));
    };
    const rA = pick('ask');
    const rB = pick('bid');
    const q = (s) => el.querySelector(s);
    const lastEl = q('[data-last]');
    const markEl = q('[data-mark]');
    const sprEl = q('[data-spr]');
    const ib = q('[data-ib]');
    const ia = q('[data-ia]');
    const imb = el.querySelectorAll('.bk-imb i');
    const sr = q('[data-sr]');
    const tip = q('.bk-tip');
    const still = reducedMotion();
    let flashOk = tokens().ok + '38';
    let flashNo = tokens().no + '38';
    let prev = { ask: new Map(), bid: new Map() };
    let mine = [];
    let book = null;
    let lastPx = 0;
    let lastDir = 1;
    let hover = null;
    let srAt = 0;

    /* depth bars are clipped, not scaled, so their corners stay round; they grow from the right, phone asks from the left */
    function bar(node, key, frac) {
      const rest = (100 - frac * 100).toFixed(2) + '%';
      const clip = phone && key === 'ask' ? 'inset(0 ' + rest + ' 0 0 round 0 2px 2px 0)' : 'inset(0 0 0 ' + rest + ' round 2px 0 0 2px)';
      if (node.dataset.c !== clip) { node.dataset.c = clip; node.style.clipPath = clip; }
    }

    function side(list, levels, cum, max, key) {
      const next = new Map();
      for (let i = 0; i < list.length; i++) {
        const x = list[i];
        const lv = levels[i];
        if (!lv) {
          x.r.dataset.price = '';
          setText(x.p, ''); setText(x.s, ''); setText(x.t, '');
          bar(x.bar, key, 0);
          x.dot.className = '';
          continue;
        }
        const [px, qty] = lv;
        x.r.dataset.price = px;
        setText(x.p, price(px, m));
        setText(x.s, amount(qty, px, m, unit));
        if (x.t) setText(x.t, unit === 'usd' ? amount(1, cum[i].usd, m, unit) : size(cum[i].qty, m));
        bar(x.bar, key, cum[i].qty / max);
        next.set(px, qty);
        /* flash only a real change (35% or more) of a level that was already there */
        const was = prev[key].get(px);
        if (!still && was && Math.abs(qty - was) > was * 0.35 && ctx.store.get().prefs.flash && x.s.animate) x.s.animate([{ backgroundColor: key === 'ask' ? flashNo : flashOk }, { backgroundColor: 'transparent' }], 300);
        /* my resting orders: the level at the order price, or the next one further from the spread */
        const inner = i ? levels[i - 1][0] : null;
        x.dot.className = mine.some((o) => o.side === (key === 'ask' ? 'sell' : 'buy') && (key === 'ask' ? o.price <= px && (inner == null ? o.price > px - step : o.price > inner) : o.price >= px && (inner == null ? o.price < px + step : o.price < inner))) ? 'on' : '';
      }
      prev[key] = next;
    }

    const sum = (levels) => {
      let qty = 0;
      let val = 0;
      return levels.map((l) => ({ qty: (qty += l[1]), usd: (val += l[0] * l[1]) }));
    };

    function paintTip() {
      if (!tip) return;
      if (!hover || !book) { tip.hidden = true; return; }
      const list = hover.side === 'ask' ? rA : rB;
      list.forEach((x, i) => x.r.classList.toggle('hl', i < hover.i));
      const levels = (hover.side === 'ask' ? book.asks : book.bids).slice(0, hover.i + 1);
      const c = sum(levels)[hover.i];
      if (!c) { tip.hidden = true; return; }
      tip.hidden = false;
      tip.innerHTML = '<span>Avg. Price</span><b class="num">' + price(c.usd / c.qty, m) + '</b><span>Sum (' + esc(m.base) + ')</span><b class="num">' + size(c.qty, m) + '</b><span>Sum (USD)</span><b class="num">' + usd(c.usd, { d: 0 }) + '</b>';
    }

    const paint = rafThrottle((b) => {
      if (my !== gen) return;
      book = b;
      const A = b.asks.slice(0, N);
      const B = b.bids.slice(0, N);
      const cA = sum(A);
      const cB = sum(B);
      const tA = cA.length ? cA[cA.length - 1].qty : 0;
      const tB = cB.length ? cB[cB.length - 1].qty : 0;
      const max = Math.max(view === 'bids' ? 0 : tA, view === 'asks' ? 0 : tB) || 1;
      side(rA, A, cA, max, 'ask');
      side(rB, B, cB, max, 'bid');
      const pctB = Math.round(tB / (tA + tB || 1) * 100);
      setText(ib, 'B ' + pctB + '%');
      setText(ia, (100 - pctB) + '% S');
      imb[0].style.flexGrow = pctB;
      imb[1].style.flexGrow = 100 - pctB;
      const sp = num(b.spread / b.mid * 100, 3) + '%';
      if (sprEl.dataset.v !== sp) { sprEl.dataset.v = sp; sprEl.innerHTML = '<em>Spread </em>' + sp; }
      const abs = 'Spread ' + price(b.spread, m);
      if (sprEl.title !== abs) sprEl.title = abs;
      if (Date.now() - srAt > 3000 && b.bids[0] && b.asks[0]) { srAt = Date.now(); setText(sr, 'Best Bid ' + price(b.bids[0][0], m) + ', Best Ask ' + price(b.asks[0][0], m)); }
      paintTip();
    });

    undo.push(ctx.engine.subscribe('book', { market: m.id, depth: N, group: mult > 1 ? step : 0 }, paint));
    undo.push(ctx.engine.subscribe('ticker', { market: m.id }, (t) => {
      if (t.last !== lastPx) { lastDir = !lastPx || t.last > lastPx ? 1 : -1; lastPx = t.last; }
      setText(lastEl, price(t.last, m) + (lastDir > 0 ? ' \u2191' : ' \u2193'));
      lastEl.className = lastDir > 0 ? 'up' : 'dn';
      setText(markEl, price(t.mark, m));
    }));
    const acc = ctx.account();
    if (acc && ctx.store.get().session.signedIn) {
      undo.push(ctx.engine.subscribe('account', { accountId: acc.id }, (p) => {
        mine = (p.orders || []).filter((o) => o.market === m.id && o.price && (o.type === 'limit' || (o.type === 'stop-limit' && o.triggered)));
      }));
    }
    const stale = q('.bk-stale');
    undo.push(watchStale(ctx, m.id, (text) => {
      stale.hidden = !text;
      setText(stale, text);
      el.classList.toggle('stale', !!text);
    }));
    undo.push(ctx.store.watch('theme', () => { flashOk = tokens().ok + '38'; flashNo = tokens().no + '38'; }));

    const rowsEl = q('.bk-rows');
    if (tip) {
      const clear = () => { hover = null; tip.hidden = true; rowsEl.querySelectorAll('.hl').forEach((x) => x.classList.remove('hl')); };
      undo.push(on(rowsEl, 'pointerover', '.bk-r', (e, r) => {
        if (e.pointerType !== 'mouse') return;
        clear();
        const list = r.dataset.side === 'ask' ? rA : rB;
        hover = { side: r.dataset.side, i: list.findIndex((x) => x.r === r) };
        const below = r.offsetTop < rowsEl.clientHeight / 2;
        tip.style.top = below ? (r.offsetTop + r.offsetHeight + 4) + 'px' : '';
        tip.style.bottom = below ? '' : (rowsEl.clientHeight - r.offsetTop + 4) + 'px';
        paintTip();
      }));
      rowsEl.addEventListener('pointerleave', clear);
      undo.push(() => rowsEl.removeEventListener('pointerleave', clear));
    }
  }

  /* the price under the finger when it went down: the row may have moved by the time the click arrives */
  let down = null;
  const offs = [
    on(el, 'pointerdown', '.bk-r', (e, r) => { down = { r, price: Number(r.dataset.price) }; }),
    on(el, 'click', '.bk-r', (e, r) => { pickPrice(ctx, down && down.r === r ? down.price : Number(r.dataset.price)); down = null; }),
    bindMenus(slot || el, (key, val) => {
      if (key === 'unit') setBookPrefs({ unit: val });
      else if (val[0] === 'g') setBookPrefs({ group: { ...bookPrefs().group, [ctx.market().id]: Number(val.slice(1)) } });
      else setBookPrefs({ view: val.slice(1) });
    }),
    on(el, 'click', '[data-mode]', (e, b) => { if (bookPrefs().mode !== b.dataset.mode) setBookPrefs({ mode: b.dataset.mode }); }),
    watchBookPrefs((s, patch) => { if (!('zoom' in patch)) build(); }),
    ctx.store.watch(['market', 'accountId', 'session', 'feed'], build)
  ];
  let rt = null;
  const ro = new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => { if ((opts.mode || bookPrefs().mode) !== 'depth' && fit() !== N) build(); }, 120); });
  ro.observe(el);
  build();
  return () => { gen++; stop(); offs.forEach((f) => f()); ro.disconnect(); clearTimeout(rt); if (slot) slot.innerHTML = ''; };
}
