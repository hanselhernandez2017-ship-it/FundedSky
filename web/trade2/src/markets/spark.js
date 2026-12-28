/* Small SVG charts shared by markets/ and accounts/: sparklines, the 24h range bar and the equity mini-graph. SVG takes its
   colours from CSS variables, so a theme switch needs no redraw. Market history comes from engine.getSparks (one request for many
   rows) or engine.getCandles (1h bars); rows repaint every 15 seconds with the live price on the last point. */

export const REFRESH_MS = 15000;

const cache = new Map();

/* values -> "x,y x,y ..." inside w x h with 1.5px of breathing room. */
function points(values, w, h, lo, hi) {
  const span = hi - lo || 1;
  const step = values.length > 1 ? w / (values.length - 1) : 0;
  return values.map((v, i) => (i * step).toFixed(1) + ',' + (h - 1.5 - (v - lo) / span * (h - 3)).toFixed(1)).join(' ');
}

/* A line with a soft fill under it. opts: { w, h, tone: 'up'|'dn', guides: [{ value, cls }] } (guides are dashed lines). */
export function sparkSvg(values, { w = 64, h = 22, tone = 'up', guides = [] } = {}) {
  if (!values || values.length < 2) return '';
  const all = values.concat(guides.map((g) => g.value));
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const flat = hi === lo;
  const pts = points(values, w, h, flat ? lo - 1 : lo, flat ? hi + 1 : hi);
  const lines = guides.map((g) => { const y = (h - 1.5 - (g.value - lo) / (hi - lo || 1) * (h - 3)).toFixed(1); return '<line class="' + g.cls + '" x1="0" y1="' + y + '" x2="' + w + '" y2="' + y + '"/>'; }).join('');
  return '<svg class="spk ' + tone + '" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true">' + lines
    + '<polygon points="0,' + h + ' ' + pts + ' ' + w + ',' + h + '"/><polyline points="' + pts + '"/></svg>';
}

/* History cache: feed|id|bars -> { at, p, ok, fails }. A loaded series is reused for SERIES_MS (hourly bars barely move; the
   painter puts the live price on the last point). A failed or empty read is retried after 15 s, doubling to 2 min, never on every
   redraw. */
const SERIES_MS = 60000;
const FAIL_MS = 15000;
const FAIL_MAX_MS = 120000;
const BATCH = 40;

/* Engines with getSparks(ids) (the live one: GET /api/trade/sparks) get one request for every row asked for in the same moment,
   in chunks of BATCH; ids the server is still loading are asked for again 4 s later. Others read 1h candles per market. */
let queue = new Map();
let flushTimer = null;
function flush(ctx) {
  flushTimer = null;
  const all = [...queue.entries()];
  queue = new Map();
  for (let i = 0; i < all.length; i += BATCH) {
    const part = all.slice(i, i + BATCH);
    ctx.engine.getSparks(part.map((x) => x[0])).then((r) => {
      const got = (r && r.sparks) || {};
      const pend = new Set((r && r.pending) || []);
      for (const [id, waiters] of part) {
        if (got[id]) waiters.forEach((w) => w.resolve(got[id]));
        else if (pend.has(id) && waiters[0].tries < 3) waiters.forEach((w) => { w.tries++; setTimeout(() => ask(ctx, id, w), 4000); });
        else waiters.forEach((w) => w.resolve(null));
      }
    }, () => part.forEach(([, waiters]) => waiters.forEach((w) => w.resolve(null))));
  }
}
function ask(ctx, id, w) {
  if (!queue.has(id)) queue.set(id, []);
  queue.get(id).push(w);
  if (!flushTimer) flushTimer = setTimeout(() => flush(ctx), 30);
}
function fetchSeries(ctx, id, bars) {
  if (ctx.engine.getSparks && bars <= 24) {
    return new Promise((resolve) => ask(ctx, id, { resolve, tries: 0 })).then((v) => (v && v.length > 1 ? v.slice(-(bars + 1)) : []));
  }
  return ctx.engine.getCandles({ market: id, tf: '1h', limit: bars })
    .then((c) => (c.length ? [c[0].open].concat(c.map((b) => b.close)) : []));
}

/* The last `bars` closes of a market, starting at the first bar's open. Resolves to [] when history can't be loaded. */
export function marketSeries(ctx, id, bars = 24) {
  /* each engine has its own history: the live engine names the one on screen (none for our own feed and the preview) */
  const feed = (ctx.engine.feedKey && ctx.engine.feedKey()) || '';
  const key = feed + '|' + id + '|' + bars;
  const hit = cache.get(key);
  const now = performance.now();
  if (hit && (hit.pending || now - hit.at < (hit.ok ? SERIES_MS : Math.min(FAIL_MAX_MS, FAIL_MS * 2 ** (hit.fails - 1))))) return hit.p;
  const e = { at: now, ok: false, fails: hit && !hit.ok ? hit.fails + 1 : 1, pending: true, p: null };
  e.p = fetchSeries(ctx, id, bars).catch(() => []).then((v) => {
    e.pending = false;
    e.at = performance.now();
    e.ok = v.length > 1;
    if (e.ok) e.fails = 0;
    return v;
  });
  if (cache.size > 2000) cache.clear();
  cache.set(key, e);
  return e.p;
}

/* Puts a sparkline into el. The last point is the live price, so its direction matches the 24h change beside it. */
export function paintSpark(ctx, el, id, last, opts = {}) {
  if (!el) return;
  marketSeries(ctx, id, opts.bars || 24).then((v) => {
    if (!el.isConnected || v.length < 2) return;
    const s = v.slice();
    if (last != null) s[s.length - 1] = last;
    const html = sparkSvg(s, { ...opts, tone: s[s.length - 1] >= s[0] ? 'up' : 'dn' });
    if (el.spkHtml !== html) { el.spkHtml = html; el.innerHTML = html; }
  });
}

/* 24h low to high with a marker at the current price. */
export const RANGE_HTML = '<span class="mk-range" aria-hidden="true"><i></i><em></em></span>';

export function paintRange(el, t) {
  if (!el) return;
  const span = t.high24h - t.low24h;
  const at = span > 0 ? Math.max(0, Math.min(1, (t.last - t.low24h) / span)) : 0.5;
  const x = (at * 100).toFixed(1) + '%';
  el.firstElementChild.style.width = x;
  el.lastElementChild.style.left = x;
}
