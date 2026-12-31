/* Market header strip (desktop, spec §3.3), sticky market bar and price block (phone, §10.2) and the Info tab (§10.2-7).
   The "/" and Ctrl/⌘+K search shortcuts live in shell/keys.js, which presses the .mk-pick button. */

import { coinIcon } from '../core/coins.js';
import { esc, on, h, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { price, pct, num, funding, clock, compactUsd, tone, pairName } from '../core/format.js';
import { paintRange, RANGE_HTML } from './spark.js';
import { mountPicker } from './picker.js';
import { glyph, starBtn, paintStar, toggleFav, STATUS_WORD, TIPS, accountMaxLev } from './shared.js';
import { bindTips, hideTip } from './tip.js';
import { bellBtn, paintBell, openAlerts } from './alertui.js';

/* Live price painter: colour by last tick (by the 24h direction until the first one), at most one flash per 250ms (none with reduced motion). */
function pricePainter(el, ctx) {
  let last = null;
  let lastFlash = 0;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (m, t) => {
    const p = el.querySelector('[data-k="last"]');
    if (!p) return;
    setText(p, price(t.last, m));
    if (last == null) p.classList.add(t.change24hPct >= 0 ? 'up' : 'dn');
    else if (t.last !== last) {
      const up = t.last > last;
      p.classList.toggle('up', up);
      p.classList.toggle('dn', !up);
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
  /* whole stats are dropped, least needed first, until the rest fit beside the price; the fade is only a last resort */
  const DROP = ['[data-k="index"]', '[data-k="oi"]', '[data-k="rgwrap"]', '[data-k="vol"]', '[data-k="mark"]'];
  const over = (s) => s.scrollWidth > s.clientWidth + 1;
  function fitStats(reset) {
    const s = el.querySelector('.mk-stats');
    if (!s) return;
    if (reset) { el.classList.remove('tight'); el.querySelectorAll('.x').forEach((n) => n.classList.remove('x')); }
    if (over(s)) el.classList.add('tight');
    for (const sel of DROP) {
      if (!over(s)) break;
      const k = s.querySelector(sel);
      const box = k && (k.matches('[data-k="rgwrap"]') ? k : k.closest('.mk-stats>span'));
      if (box) box.classList.add('x');
    }
    const ic = el.querySelector('.mk-left>.mk-ic');
    if (ic && over(s)) ic.classList.add('x');
    s.classList.toggle('ovf', over(s));
  }
  const fit = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fitStats(true)) : null;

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
  const outside = (e) => { if (pop && !pop.contains(e.target) && !e.target.closest('.mk-pick,.mk-left>.mk-ic')) closePop(); };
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

  /* "Up To" is the account's cap on this market, asked again when the account changes */
  let levAsk = 0;
  function paintLev() {
    const m = ctx.market();
    const mine = ++levAsk;
    accountMaxLev(ctx, m).then((max) => {
      const n = el.querySelector('[data-levmax]');
      if (mine === levAsk && n) setText(n, max + '×');
    });
  }

  function build() {
    const m = ctx.market();
    unsub();
    closePop();
    hideTip();
    paintPrice = pricePainter(el, ctx);
    if (phone) {
      /* the shell shows the compact price in this bar once the price block has scrolled away */
      el.innerHTML = '<button class="mk-pick" data-tour="market" aria-label="Change market, now ' + esc(pairName(m.id)) + '">' + coinIcon(m, 20) + '<b class="mk-sym">' + esc(pairName(m.id)) + '</b>' + ICON.chev + '<span class="mk-lev" data-levmax>' + m.maxLeverage + '×</span></button>' + bellBtn();
      paintBell(ctx, el);
      paintLev();
      return;
    }
    const stat = (k, label, tip) => '<span tabindex="0" data-tip="' + esc(tip) + '"><span>' + label + '</span><b data-k="' + k + '"></b></span>';
    el.innerHTML = '<div class="mk-left">' + glyph(m) + '<div class="mk-id"><div class="mk-l1"><button class="mk-pick" data-tour="market" aria-haspopup="dialog" aria-expanded="false" aria-keyshortcuts="/ Control+K" title="Search Markets ( / or Ctrl+K )" aria-label="Change market, now ' + esc(pairName(m.id)) + '"><b class="mk-sym" title="' + esc(m.name) + '">' + esc(pairName(m.id)) + '</b>' + ICON.chev + '</button>' + starBtn(ctx, m.id) + bellBtn() + '<span class="pill wa" tabindex="0" data-k="st" data-tip="" hidden></span></div>'
      + '<button type="button" class="mk-sub" data-info aria-haspopup="dialog" aria-label="Market info for ' + esc(pairName(m.id)) + '" title="Market Info">Perpetual · Up To <span data-levmax>' + m.maxLeverage + '×</span></button></div></div>'
      + '<div class="mk-px"><b data-k="last"></b><span data-k="chg"></span></div>'
      + '<div class="mk-stats">'
      + stat('mark', 'Mark', TIPS.mark)
      + stat('index', 'Oracle', TIPS.index)
      + stat('vol', '24h Volume', TIPS.vol)
      + stat('oi', 'Open Interest', TIPS.oi)
      + '<span tabindex="0" data-tip="' + esc(TIPS.fund) + '"><span>Funding / Next</span><b><span data-k="fund"></span> <span class="mu mk-cd">· <span data-k="cd"></span></span></b></span>'
      + '<span tabindex="0" data-tip="" data-k="rgwrap"><span>24h Range</span><b class="mk-rg"><span data-k="lo"></span>' + RANGE_HTML + '<span data-k="hi"></span></b></span></div>';
    paintBell(ctx, el);
    paintLev();
    if (fit) { fit.disconnect(); [el, el.querySelector('.mk-left'), el.querySelector('.mk-px')].forEach((n) => fit.observe(n)); }
    unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => paint(m, t));
  }

  function paint(m, t) {
    const q = (k) => el.querySelector('[data-k="' + k + '"]');
    paintPrice(m, t);
    setText(q('mark'), price(t.mark, m));
    setText(q('index'), price(t.index, m));
    const c = q('chg');
    setText(c, num(t.change24h, m.priceDecimals, true) + ' · ' + pct(t.change24hPct));
    c.className = tone(t.change24h);
    setText(q('lo'), price(t.low24h, m));
    setText(q('hi'), price(t.high24h, m));
    paintRange(el.querySelector('.mk-range'), t);
    q('rgwrap').setAttribute('data-tip', 'Where the price sits between the 24h low ' + price(t.low24h, m) + ' and the 24h high ' + price(t.high24h, m) + '.');
    setText(q('vol'), compactUsd(t.volume24h));
    setText(q('oi'), compactUsd(t.openInterest));
    const f = q('fund');
    setText(f, funding(t.funding));
    f.className = tone(t.funding);
    setText(q('cd'), clock(t.nextFundingAt - ctx.now()));
    const st = q('st');
    st.hidden = t.status === 'open';
    st.setAttribute('data-tip', t.statusReason || '');
    setText(st, STATUS_WORD[t.status] || '');
    const s = el.querySelector('.mk-stats');
    if (s && over(s)) fitStats(false);
  }

  build();
  const offs = [
    ctx.store.watch(['market', 'feed'], build),
    ctx.store.watch(['accountId', 'session', 'accounts'], paintLev),
    ctx.store.watch('alerts', () => paintBell(ctx, el)),
    on(el, 'click', '[data-bell]', () => { closePop(); hideTip(); openAlerts(ctx); }),
    ctx.store.watch('favs', () => { el.querySelectorAll('.mk-left [data-star]').forEach((b) => paintStar(ctx, b)); }),
    on(el, 'click', '.mk-left [data-star]', (e, b) => toggleFav(ctx, b.dataset.star)),
    on(el, 'click', '[data-info]', () => { closePop(); hideTip(); ctx.sheet({ title: 'Market Info', mount: 'market-info' }); }),
    on(el, 'click', '.mk-left .mk-pick, .mk-left > .mk-ic, .mk-bar > .mk-pick', () => {
      if (phone) { ctx.router.go('markets'); return; }
      if (pop) { closePop(); return; }
      openPop();
    }),
    bindTips(el)
  ];
  return () => { if (fit) fit.disconnect(); unsub(); closePop(); offs.forEach((f) => f()); };
}

/* ---------- phone price block ---------- */
export function mountPrice(el, ctx) {
  el.classList.add('mk-pb');
  let unsub = () => {};
  function build() {
    const m = ctx.market();
    unsub();
    el.innerHTML = '<div class="mk-pbl"><div><b class="mk-big" data-k="last"></b></div><div class="mk-pbs"><span class="mk-chg" data-k="chg"></span><span class="mu">· Mark <span data-k="mark"></span></span><span class="pill wa" data-k="st" hidden></span></div></div>'
      + '<dl class="mk-mini"><dt>24h High</dt><dd data-k="hi"></dd><dt>24h Low</dt><dd data-k="lo"></dd><dt>24h Vol</dt><dd data-k="vol"></dd><dt>Funding</dt><dd data-k="fund"></dd></dl>';
    const pp = pricePainter(el, ctx);
    unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => {
      const q = (k) => el.querySelector('[data-k="' + k + '"]');
      pp(m, t);
      const c = q('chg');
      setText(c, pct(t.change24hPct));
      c.className = 'mk-chg ' + (t.change24hPct >= 0 ? 'up' : 'dn');
      setText(q('mark'), price(t.mark, m));
      setText(q('hi'), price(t.high24h, m));
      setText(q('lo'), price(t.low24h, m));
      setText(q('vol'), compactUsd(t.volume24h));
      setText(q('fund'), funding(t.funding));
      q('fund').className = tone(t.funding);
      q('st').hidden = t.status === 'open';
      setText(q('st'), STATUS_WORD[t.status] || '');
    });
  }
  build();
  const off = ctx.store.watch(['market', 'feed'], build);
  return () => { unsub(); off(); };
}
