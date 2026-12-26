/* Market header strip (desktop, spec §3.3), sticky market bar and price block (phone, §10.2) and the Info tab (§10.2-7).
   The "/" and Ctrl/⌘+K search shortcuts live in shell/keys.js, which presses the .mk-pick button. */

import { esc, on, h, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { price, pct, num, funding, clock, compactUsd, tone } from '../core/format.js';
import { paintSpark, paintRange, RANGE_HTML, REFRESH_MS } from './spark.js';
import { mountPicker } from './picker.js';
import { glyph, starBtn, paintStar, toggleFav, STATUS_WORD, TIPS } from './shared.js';
import { bindTips, hideTip } from './tip.js';

/* Live price painter: colour by last tick, up / down arrow, at most one flash per 250ms (none with reduced motion). */
function pricePainter(el, ctx) {
  let last = null;
  let lastFlash = 0;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (m, t) => {
    const p = el.querySelector('[data-k="last"]');
    const a = el.querySelector('[data-k="arrow"]');
    if (!p) return;
    setText(p, price(t.last, m));
    if (last != null && t.last !== last) {
      const up = t.last > last;
      p.classList.toggle('up', up);
      p.classList.toggle('dn', !up);
      if (a) { setText(a, up ? '↑' : '↓'); a.className = up ? 'up' : 'dn'; }
      const prefs = ctx.store.get().prefs || {};
      if (!reduce && prefs.flash !== false && performance.now() - lastFlash > 250) {
        lastFlash = performance.now();
        p.classList.remove('fl-up', 'fl-dn');
        void p.offsetWidth;
        p.classList.add(up ? 'fl-up' : 'fl-dn');
      }
    }
    last = t.last;
  };
}

export function mountHeader(el, ctx, opts) {
  const phone = opts.variant === 'phone';
  el.classList.add(phone ? 'mk-bar' : 'mk-hd');
  let unsub = () => {};
  let pop = null;
  let popUndo = () => {};
  let paintPrice = null;

  function closePop(refocus) {
    if (!pop) return;
    popUndo();
    pop.remove();
    pop = null;
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', escKey, true);
    const b = el.querySelector('.mk-pick');
    if (b) { b.setAttribute('aria-expanded', 'false'); if (refocus) b.focus(); }
  }
  const outside = (e) => { if (pop && !pop.contains(e.target) && !el.querySelector('.mk-pick').contains(e.target)) closePop(); };
  const escKey = (e) => { if (e.key === 'Escape' && pop) { e.stopPropagation(); e.preventDefault(); closePop(true); } };

  function openPop() {
    if (pop) return;
    hideTip();
    pop = h('<div class="mk-pop" role="dialog" aria-label="Choose a market"><section></section></div>');
    el.appendChild(pop);
    el.querySelector('.mk-pick').setAttribute('aria-expanded', 'true');
    popUndo = mountPicker(pop.firstElementChild, ctx, { variant: 'popover', close: () => closePop(true) });
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escKey, true);
  }

  function build() {
    const m = ctx.market();
    unsub();
    closePop();
    hideTip();
    paintPrice = pricePainter(el, ctx);
    if (phone) {
      /* the shell shows the compact price in this bar once the price block has scrolled away */
      el.innerHTML = '<button class="mk-pick" aria-label="Change market, now ' + esc(m.id) + '"><b class="mk-sym">' + esc(m.id) + '</b><span class="mk-lev">' + m.maxLeverage + '×</span>' + ICON.chev + '</button>' + starBtn(ctx, m.id);
      return;
    }
    const stat = (k, label, tip) => '<span tabindex="0" data-tip="' + esc(tip) + '"><span>' + label + '</span><b class="num" data-k="' + k + '"></b></span>';
    el.innerHTML = '<div class="mk-left"><button class="mk-pick" aria-haspopup="dialog" aria-expanded="false" aria-keyshortcuts="/ Control+K" title="Search Markets ( / or Ctrl+K )" aria-label="Change market, now ' + esc(m.id) + '">' + glyph(m) + '<b class="mk-sym" title="' + esc(m.name) + '">' + esc(m.id) + '</b><span class="mk-lev">' + m.maxLeverage + '×</span>' + ICON.chev + '</button>' + starBtn(ctx, m.id) + '<button type="button" class="mk-ib" data-info aria-haspopup="dialog" aria-label="Market info for ' + esc(m.id) + '" title="Market Info">' + ICON.info + '</button></div>'
      + '<div class="mk-px"><b class="num" data-k="last"></b><span data-k="arrow"></span></div>'
      + '<span class="mk-hspk" data-k="spark" title="Last 24 hours"></span>'
      + '<div class="mk-stats">'
      + stat('mark', 'Mark', TIPS.mark)
      + stat('index', 'Oracle', TIPS.index)
      + stat('chg', '24h Change', TIPS.chg)
      + '<span tabindex="0" data-tip="" data-k="rgwrap"><span>24h Range</span><span class="mk-rg num"><b data-k="lo"></b>' + RANGE_HTML + '<b data-k="hi"></b></span></span>'
      + stat('vol', '24h Volume', TIPS.vol)
      + stat('oi', 'Open Interest', TIPS.oi)
      + '<span tabindex="0" data-tip="' + esc(TIPS.fund) + '"><span>Funding / Countdown</span><b class="num"><span data-k="fund"></span> <span class="mu" data-k="cd"></span></b></span>'
      + '<span tabindex="0" data-k="stwrap" data-tip="" hidden><span>Status</span><b data-k="st"></b></span></div>';
    unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => paint(m, t));
  }

  function paint(m, t) {
    const q = (k) => el.querySelector('[data-k="' + k + '"]');
    paintPrice(m, t);
    setText(q('mark'), price(t.mark, m));
    setText(q('index'), price(t.index, m));
    const c = q('chg');
    setText(c, num(t.change24h, m.priceDecimals, true) + ' / ' + pct(t.change24hPct));
    c.className = 'num ' + tone(t.change24h);
    setText(q('lo'), price(t.low24h, m));
    setText(q('hi'), price(t.high24h, m));
    paintRange(el.querySelector('.mk-range'), t);
    q('rgwrap').setAttribute('data-tip', 'Where the price sits between the 24h low ' + price(t.low24h, m) + ' and the 24h high ' + price(t.high24h, m) + '.');
    spark(m, t);
    setText(q('vol'), compactUsd(t.volume24h));
    setText(q('oi'), compactUsd(t.openInterest));
    const f = q('fund');
    setText(f, funding(t.funding));
    f.className = tone(t.funding);
    setText(q('cd'), clock(t.nextFundingAt - ctx.now()));
    q('stwrap').hidden = t.status === 'open';
    q('stwrap').setAttribute('data-tip', t.statusReason || '');
    setText(q('st'), STATUS_WORD[t.status] || '');
    q('st').className = 'wa';
  }

  /* the header sparkline: drawn on the first tick of a market, then every 15 seconds */
  let sparkAt = 0;
  let sparkFor = '';
  function spark(m, t) {
    const box = el.querySelector('[data-k="spark"]');
    if (!box || (sparkFor === m.id && box.childElementCount && performance.now() - sparkAt < REFRESH_MS)) return;
    sparkFor = m.id;
    sparkAt = performance.now();
    paintSpark(ctx, box, m.id, t.last, { w: 96, h: 30 });
  }

  build();
  const offs = [
    ctx.store.watch('market', build),
    ctx.store.watch('favs', () => { el.querySelectorAll('.mk-left > [data-star], :scope > [data-star]').forEach((b) => paintStar(ctx, b)); }),
    on(el, 'click', '.mk-left > [data-star], .mk-bar > [data-star]', (e, b) => toggleFav(ctx, b.dataset.star)),
    on(el, 'click', '[data-info]', () => { closePop(); hideTip(); ctx.sheet({ title: 'Market Info', mount: 'market-info' }); }),
    on(el, 'click', '.mk-left > .mk-pick, .mk-bar > .mk-pick', () => {
      if (phone) { ctx.router.go('markets'); return; }
      if (pop) { closePop(); return; }
      openPop();
    }),
    bindTips(el)
  ];
  return () => { unsub(); closePop(); offs.forEach((f) => f()); };
}

/* ---------- phone price block ---------- */
export function mountPrice(el, ctx) {
  el.classList.add('mk-pb');
  let unsub = () => {};
  function build() {
    const m = ctx.market();
    unsub();
    el.innerHTML = '<div class="mk-pbl"><div><b class="num mk-big" data-k="last"></b><span data-k="arrow"></span></div><div class="mk-pbs"><span class="mk-chg num" data-k="chg"></span><span class="mu">Mark <span class="num" data-k="mark"></span></span><span class="pill wa" data-k="st" hidden></span></div><div class="mk-pbr">' + RANGE_HTML + '</div></div>'
      + '<dl class="mk-mini"><dt>24h High</dt><dd class="num" data-k="hi"></dd><dt>24h Low</dt><dd class="num" data-k="lo"></dd><dt>24h Vol</dt><dd class="num" data-k="vol"></dd><dt>Funding</dt><dd class="num" data-k="fund"></dd></dl>';
    const pp = pricePainter(el, ctx);
    unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => {
      const q = (k) => el.querySelector('[data-k="' + k + '"]');
      pp(m, t);
      const c = q('chg');
      setText(c, pct(t.change24hPct));
      c.className = 'mk-chg num ' + (t.change24hPct >= 0 ? 'up' : 'dn');
      setText(q('mark'), price(t.mark, m));
      setText(q('hi'), price(t.high24h, m));
      setText(q('lo'), price(t.low24h, m));
      setText(q('vol'), compactUsd(t.volume24h));
      setText(q('fund'), funding(t.funding));
      paintRange(el.querySelector('.mk-range'), t);
      q('st').hidden = t.status === 'open';
      setText(q('st'), STATUS_WORD[t.status] || '');
    });
  }
  build();
  const off = ctx.store.watch('market', build);
  return () => { unsub(); off(); };
}
