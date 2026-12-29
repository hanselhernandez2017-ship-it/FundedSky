/* Multi-chart layout (desktop): one, two or four charts. The first is the main chart (the header, ticket and order book follow
   it). Every other chart has its own market, timeframe, type and indicators, and sends no orders: its "Trade This Market"
   button swaps it into the main chart. Optional synced crosshair; drawings on the same market show on every chart of it.

   An extra chart gets a scoped ctx: its store reads its own market and timeframe, and it never subscribes to candles (that
   would pull the live stream off the main chart) nor polls them: live.js builds its last bar from the stream's mids.
   Saved: fs.t2.chartLayout { n, sync, cells: [{ market, tf }] }. */

import { pairName } from '../core/format.js';
import { coinIcon } from '../core/coins.js';
import { esc } from '../core/dom.js';
import { TFS } from './calc.js';
import { openPop, closePop, loadDrawings } from './ui.js';
import { createLiveBar } from './live.js';

const KEY = 'fs.t2.chartLayout';
/* first-time charts, by asset (market ids differ between engines) */
const START = [{ base: 'ETH', tf: '15m' }, { base: 'SOL', tf: '15m' }, { base: 'BTC', tf: '4h' }];
/* narrower than this the chart area stays a single chart */
const MIN_W = 560;

function load() {
  let v = null;
  try { v = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { v = null; }
  return { n: v && (v.n === 2 || v.n === 4) ? v.n : 1, sync: !v || v.sync !== false, cells: START.map((d, i) => ({ market: null, ...d, ...((v && v.cells && v.cells[i]) || {}) })) };
}
function save(v) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { /* private mode */ }
}

function scoped(ctx, cell, listeners) {
  const real = ctx.store;
  const view = (s) => ({ ...s, market: cell.market, tf: cell.tf });
  const own = ['market', 'tf'];
  const store = {
    get: () => view(real.get()),
    set(patch) {
      const p = { ...(typeof patch === 'function' ? patch(store.get()) : patch) };
      const changed = own.filter((k) => k in p && p[k] !== cell[k]);
      const prev = store.get();
      for (const k of changed) cell[k] = p[k];
      for (const k of own) delete p[k];
      if (Object.keys(p).length) real.set(p);
      if (changed.length) for (const l of [...listeners]) if (l.keys.some((k) => changed.includes(k))) l.fn(store.get(), prev);
    },
    watch(keys, fn) {
      const ks = Array.isArray(keys) ? keys : [keys];
      const l = { keys: ks.filter((k) => own.includes(k)), fn };
      listeners.add(l);
      const rest = ks.filter((k) => !own.includes(k));
      const off = rest.length ? real.watch(rest, (s, prev) => fn(view(s), view(prev))) : () => {};
      return () => { listeners.delete(l); off(); };
    }
  };
  /* the newest bar each history read returned: where a live bar starts from */
  const newest = new Map();
  /* one market's ticker out of the stream's all-market list: no request and no extra stream */
  const watchOne = (market, cb) => ctx.engine.subscribe('tickers', {}, (list) => {
    const t = list.find((x) => x.market === market);
    if (t) cb({ ...t, mark: t.last || t.mark });
  });
  const engine = {
    ...ctx.engine,
    async getCandles(args) {
      const list = await ctx.engine.getCandles(args);
      if (args.before == null && list.length) newest.set(args.market + '|' + args.tf, list[list.length - 1]);
      return list;
    },
    subscribe(channel, params, cb) {
      if (channel === 'ticker') return watchOne(params.market, cb);
      if (channel !== 'candles') return ctx.engine.subscribe(channel, params, cb);
      const live = createLiveBar({ tf: params.tf, onBar: cb, now: () => ctx.now(), fetch: () => ctx.engine.getCandles({ market: params.market, tf: params.tf, limit: 3 }) });
      live.seed(newest.get(params.market + '|' + params.tf));
      const off = watchOne(params.market, (t) => live.price(t.last, Math.floor(ctx.now() / 1000), t.status === 'halted'));
      return () => { live.stop(); off(); };
    }
  };
  return { ...ctx, store, engine, market: (id) => ctx.market(id || cell.market) };
}

export function mountArea(mountChart, el, ctx, opts) {
  if (opts.variant === 'phone') return mountChart(el, ctx, opts);
  const saved = load();
  const charts = new Set();
  const bus = {
    add: (a) => charts.add(a),
    remove: (a) => charts.delete(a),
    move(from, at) { if (saved.sync && saved.n > 1) for (const a of charts) if (a !== from) a.show(at); },
    leave(from) { this.move(from, null); },
    saved(from, market) { for (const a of charts) if (a !== from && a.market() === market) a.reloadDrawings(loadDrawings(market)); }
  };
  el.classList.add('chm');
  el.dataset.tour = 'chart';
  const add = () => { const d = document.createElement('div'); d.className = 'chm-cell'; el.appendChild(d); return d; };
  const mainEl = add();
  const offMain = mountChart(mainEl, ctx, {
    ...opts,
    bus,
    multi: {
      layout: () => saved.n,
      setLayout(n) { saved.n = n; save(saved); if (n > 1 && el.clientWidth < MIN_W) ctx.toast({ title: 'Screen Too Narrow', body: 'Widen the window or hide the watchlist to see more than one chart.', tone: 'wa' }); apply(); },
      sync: () => saved.sync,
      setSync(v) { saved.sync = v; save(saved); if (!v) for (const a of charts) a.show(null); }
    }
  });
  const extra = [];

  function pickMarket(anchor, cell, set) {
    const list = ctx.store.get().markets || [];
    const rows = (q) => list.filter((m) => !q || (m.id + ' ' + (m.name || '')).toLowerCase().includes(q)).slice(0, 60).map((m) => '<button class="ch-mi" role="menuitemradio" data-m="' + esc(m.id) + '" aria-checked="' + (m.id === cell.market) + '">' + coinIcon(m, 16) + '<span>' + esc(pairName(m.id)) + '</span></button>').join('') || '<p class="ch-none">No Markets Match</p>';
    const p = openPop(anchor.closest('.ch'), anchor, '<div class="ch-mpick"><label class="ch-search"><input type="search" placeholder="Search Markets" aria-label="Search Markets" autofocus></label><div class="ch-menu" role="menu">' + rows('') + '</div></div>', { cls: 'mpick', label: 'Markets' });
    const inp = p.el.querySelector('input');
    const menu = p.el.querySelector('.ch-menu');
    inp.addEventListener('input', () => { menu.innerHTML = rows(inp.value.trim().toLowerCase()); });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const b = menu.querySelector('[data-m]'); if (b) b.click(); } });
    p.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      closePop();
      set({ market: b.dataset.m });
    });
  }

  function mountCell(i) {
    const cell = saved.cells[i];
    const list = ctx.store.get().markets || [];
    if (!list.some((m) => m.id === cell.market)) cell.market = (list.find((m) => m.base === cell.base) || ctx.market()).id;
    if (!TFS[cell.tf]) cell.tf = '15m';
    const listeners = new Set();
    const c = scoped(ctx, cell, listeners);
    const set = (p) => { c.store.set(p); save(saved); };
    const off0 = c.store.watch(['market', 'tf'], () => save(saved));
    const node = add();
    /* a timeframe typed on this chart (shell/keys.js) */
    const typed = (e) => set({ tf: e.detail });
    node.addEventListener('t2-tf', typed);
    const off = mountChart(node, c, {
      ...opts,
      bus,
      cell: {
        id: 'c' + (i + 2),
        pickMarket: (anchor) => pickMarket(anchor, cell, set),
        promote() {
          const main = ctx.store.get();
          const to = { market: cell.market, tf: cell.tf };
          set({ market: main.market, tf: main.tf });
          ctx.store.set({ tf: to.tf });
          ctx.router.go('trade', to.market);
        }
      }
    });
    extra.push(() => { off0(); off(); node.remove(); });
  }

  let shown = 1;
  function apply() {
    const fits = el.clientWidth >= MIN_W;
    const n = fits ? saved.n : 1;
    /* on the root: the layout menu is put on the page, outside the chart */
    document.documentElement.dataset.chfits = fits ? '1' : '0';
    el.dataset.n = String(n);
    el.dataset.dir = el.clientWidth >= 900 ? 'cols' : 'rows';
    if (n === shown) return;
    closePop();
    while (extra.length > n - 1) extra.pop()();
    while (extra.length < n - 1) mountCell(extra.length);
    shown = n;
  }
  const obs = window.ResizeObserver ? new ResizeObserver(() => apply()) : null;
  if (obs) obs.observe(el);
  apply();

  return () => {
    if (obs) obs.disconnect();
    while (extra.length) extra.pop()();
    offMain();
    mainEl.remove();
    el.classList.remove('chm');
    delete el.dataset.tour;
    delete document.documentElement.dataset.chfits;
    delete el.dataset.n;
    delete el.dataset.dir;
  };
}
