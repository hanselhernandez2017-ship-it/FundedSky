/* The guided first trade (feature 12): six short steps, each a spotlight on one part of the screen, found by data-tour (with a
   plain selector as a second try). A step whose part is not on screen is skipped. On a phone the ticket steps open the order
   sheet. It starts by itself on a signed-in first visit (not with ?freeze or ?demo), and with ?tour=1; Restart Guide in the
   settings starts it again. Done, Skip and Escape set tourDone. */

import { h, trapFocus } from '../core/dom.js';

const STEPS = [
  { title: 'Choose A Market', text: 'Open this list to pick a market.', find: ['[data-tour="market"]', '.mk-pick'], land: '.t2-landm' },
  { title: 'Read The Chart', text: 'Follow the live price here before you trade.', find: ['[data-tour="chart"]', '[data-mount="chart"]'], tab: 'chart' },
  { title: 'Set Your Size', text: 'Enter how much you want to trade.', find: ['[data-tour="size"]', '.tk [data-f="size"]', '[data-tour="ticket"]', '.tk'], sheet: true },
  { title: 'Plan Your Exit', text: 'Turn on TP / SL to set your Take Profit and Stop Loss.', find: ['[data-tour="tpsl"]', '.tk [data-row="tpslck"]'], sheet: true },
  { title: 'Place The Order', text: 'This places your order. You confirm it first unless One-Click Trading is on. All trading here is simulated: no real money is traded.', find: ['[data-tour="submit"]', '.tk [data-act="go"]'], sheet: true },
  { title: 'Track Your Trades', text: 'Your positions and orders show up here.', find: ['[data-tour="positions"]', '[data-mount="tables"]'] }
];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function initTour(root, ctx, { openTicket, closeTicket }) {
  const q = new URLSearchParams(location.search);
  const forced = q.get('tour') === '1';
  const quiet = q.get('freeze') === '1' || q.get('demo') === '1';
  let ui = null;
  let at = 0;
  let target = null;
  let timer = null;
  let release = () => {};
  let sheetOpen = false;
  let moving = false;
  let offered = false;
  let pending = null;

  const phone = () => ctx.store.get().layout === 'phone';
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };

  function lookup(step) {
    const land = document.documentElement.classList.contains('t2-landon');
    /* in the landscape chart only the chart, its header and the order panel are uncovered */
    if (land && !step.sheet && !step.land && !step.tab) return null;
    const list = land && step.land ? [step.land] : step.find;
    const scope = phone() && step.sheet ? [...document.querySelectorAll('.t2-sheet')].pop() : root;
    if (!scope) return null;
    for (const sel of list) {
      const el = [...scope.querySelectorAll(sel)].find(shown);
      if (el) return el;
    }
    return null;
  }

  /* gets the screen ready for a step and returns its element, or null */
  async function prepare(step) {
    if (phone()) {
      if (step.sheet && !sheetOpen) { openTicket('buy'); sheetOpen = true; await wait(340); }
      if (!step.sheet && sheetOpen) { closeTicket(); sheetOpen = false; await wait(280); }
      if (step.tab) ctx.store.set({ phoneTab: step.tab });
      if (!step.sheet) scrollTo(0, 0);
    }
    /* the ticket fills in after it mounts */
    for (let i = 0; i < 8; i++) {
      if (!ui) return null;
      const el = lookup(step);
      if (el) return el;
      await wait(100);
    }
    return null;
  }

  /* a tall panel, or one the sticky header (and the tabs stuck under it) would cover, starts just below them */
  function clearHeader(el) {
    let tall = el.getBoundingClientRect().height > innerHeight * 0.5;
    /* twice: scrolling can change what is stuck */
    for (let i = 0; i < 2; i++) {
      let under = 0;
      for (const bar of root.querySelectorAll('.t2-phd, .t2-phead, .t2-ptabs')) {
        const b = bar.getBoundingClientRect();
        if (b.height && !bar.contains(el) && !el.contains(bar) && b.top < el.getBoundingClientRect().top + 1) under = Math.max(under, b.bottom);
      }
      const top = el.getBoundingClientRect().top;
      if (!tall && top >= under + 8) return;
      scrollBy(0, top - under - 8);
      tall = true;
    }
  }

  async function go(i, dir) {
    if (moving) return;
    moving = true;
    let n = i;
    let el = null;
    while (ui && n >= 0 && n < STEPS.length) {
      el = await prepare(STEPS[n]);
      if (el) break;
      n += dir;
    }
    moving = false;
    if (!ui) return;
    if (!el) {
      if (dir < 0) go(at, 1);
      else end(true);
      return;
    }
    at = n;
    target = el;
    const step = STEPS[n];
    if (phone()) {
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      if (!step.sheet) clearHeader(el);
    } else if (el.closest('.t2-ticket') || matchMedia('(max-width:1023px)').matches) el.scrollIntoView({ block: 'nearest' });
    ui.querySelector('h2').textContent = step.title;
    ui.querySelector('p').textContent = step.text;
    ui.querySelector('.t2-tdots').innerHTML = STEPS.map((x, k) => '<i' + (k === n ? ' class="on"' : '') + '></i>').join('');
    ui.querySelector('.t2-tdots').setAttribute('aria-label', 'Step ' + (n + 1) + ' of ' + STEPS.length);
    ui.querySelector('[data-t="back"]').hidden = n === 0;
    ui.querySelector('[data-t="next"]').textContent = n === STEPS.length - 1 ? 'Done' : 'Next';
    place();
    ui.classList.add('on');
    ui.querySelector('[data-t="next"]').focus({ preventScroll: true });
  }

  function place() {
    if (!ui || !target || moving) return;
    if (!target.isConnected) {
      const again = lookup(STEPS[at]);
      if (!again) return;
      target = again;
    }
    const spot = ui.querySelector('.t2-tspot');
    const card = ui.querySelector('.t2-tcard');
    const vw = document.documentElement.clientWidth;
    const vh = innerHeight;
    const r = target.getBoundingClientRect();
    const pad = 4;
    const gap = 10;
    const ch = card.offsetHeight;
    const cw = card.offsetWidth;
    const left = Math.max(2, r.left - pad);
    const top = Math.max(2, r.top - pad);
    const width = Math.max(24, Math.min(vw - 2, r.right + pad) - left);
    let height = Math.max(24, Math.min(vh - 2, r.bottom + pad) - top);
    const fitsBeside = left - gap - cw >= 8 || left + width + gap + cw <= vw - 8;
    const fitsAbove = top - gap - ch >= 8;
    /* a part as tall as the screen is lit only as far as leaves the card room under it */
    if (!fitsBeside && !fitsAbove && top + height + gap + ch > vh - 8) height = Math.max(60, vh - ch - gap - 8 - top);
    Object.assign(spot.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
    const clampX = (x) => Math.max(8, Math.min(vw - cw - 8, x));
    const clampY = (y) => Math.max(8, Math.min(vh - ch - 8, y));
    let x = clampX(left + width / 2 - cw / 2);
    let y;
    if (top + height + gap + ch <= vh - 8) y = top + height + gap;
    else if (fitsAbove) y = top - gap - ch;
    else if (left - gap - cw >= 8) { x = left - gap - cw; y = clampY(top + height / 2 - ch / 2); }
    else if (left + width + gap + cw <= vw - 8) { x = left + width + gap; y = clampY(top + height / 2 - ch / 2); }
    else y = top + height / 2 > vh / 2 ? 8 : vh - ch - 8;
    card.style.left = x + 'px';
    card.style.top = y + 'px';
  }

  const esc = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    end(true);
  };
  const noScroll = (e) => { if (e.cancelable) e.preventDefault(); };
  /* Back closed the order sheet under the guide */
  const popped = () => setTimeout(() => { if (ui && sheetOpen && !moving && !document.querySelector('.t2-sheet')) { sheetOpen = false; end(true); } }, 300);
  const away = () => end(false);

  function start() {
    if (ui || !ctx.store.get().session.signedIn) return;
    if (ctx.store.get().screen !== 'trade') { ctx.router.go('trade'); setTimeout(start, 200); return; }
    offered = true;
    at = 0;
    target = null;
    ui = h('<div class="t2-tour"><div class="t2-tspot"></div><div class="t2-tcard" role="dialog" aria-modal="true" aria-labelledby="t2tourh"><h2 id="t2tourh"></h2><p aria-live="polite"></p>'
      + '<div class="t2-tfoot"><button type="button" class="t2-tskip" data-t="skip">Skip</button><span class="t2-tdots" role="img"></span><button type="button" class="btn sm" data-t="back">Back</button><button type="button" class="btn sm pri" data-t="next">Next</button></div></div></div>');
    document.body.appendChild(ui);
    document.documentElement.classList.add('t2-touring');
    ui.addEventListener('click', (e) => {
      const b = e.target.closest('[data-t]');
      if (!b || moving) return;
      if (b.dataset.t === 'skip') end(true);
      else if (b.dataset.t === 'back') go(at - 1, -1);
      else if (at === STEPS.length - 1) end(true);
      else go(at + 1, 1);
    });
    ui.addEventListener('touchmove', noScroll, { passive: false });
    ui.addEventListener('wheel', noScroll, { passive: false });
    release = trapFocus(ui);
    addEventListener('keydown', esc, true);
    addEventListener('popstate', popped);
    addEventListener('hashchange', away);
    timer = setInterval(place, 150);
    go(0, 1);
  }

  function end(done) {
    if (!ui) return;
    clearInterval(timer);
    removeEventListener('keydown', esc, true);
    removeEventListener('popstate', popped);
    removeEventListener('hashchange', away);
    const el = ui;
    ui = null;
    moving = false;
    release();
    el.remove();
    document.documentElement.classList.remove('t2-touring');
    if (sheetOpen) { sheetOpen = false; closeTicket(); }
    if (phone()) scrollTo(0, 0);
    if (done) ctx.store.set({ tourDone: true });
  }

  function offer() {
    clearTimeout(pending);
    pending = setTimeout(() => {
      const s = ctx.store.get();
      if (offered || ui || !s.session.signedIn || s.screen !== 'trade') return;
      if (!forced && (quiet || s.tourDone)) return;
      /* a dialog is open, or the phone is sideways where most of the screen is covered: another time */
      const html = document.documentElement.classList;
      if (html.contains('t2-locked') || (!forced && html.contains('t2-landon'))) return;
      start();
    }, 700);
  }

  const offs = [
    ctx.store.watch(['session', 'screen'], offer),
    /* resizing across the phone width rebuilds the screen: find the step again */
    ctx.store.watch('layout', () => { if (ui) { if (sheetOpen) { closeTicket(); sheetOpen = false; } setTimeout(() => { if (ui) go(at, 1); }, 320); } })
  ];
  offer();

  return {
    start,
    destroy() { clearTimeout(pending); end(false); offs.forEach((f) => f()); }
  };
}
