/* Landscape chart on a phone (spec §10.8). No remount: the chart's own panel is fixed over the whole screen with CSS, and this
   adds the left (symbol, price, change) and right (Exit) parts of one header row beside the chart's toolbar, plus compact
   Buy / Sell buttons. It turns on by itself when a phone is turned sideways on the Chart tab, or from the rotate button (store
   key 'landscape', which a chart toolbar may set too). iPhone cannot lock orientation, so in portrait it asks to turn the phone. */

import { coinIcon } from '../core/coins.js';
import { h, on, setText, esc } from '../core/dom.js';
import { price, pct, lossPct, pairName } from '../core/format.js';
import { ICON } from '../core/icons.js';
import { mountSlots } from '../core/mounts.js';

export const HANDHELD_LAND = '(orientation: landscape) and (max-height: 500px) and (pointer: coarse)';

/* What the landscape chart says about the account and the market, and which of its Buy / Sell buttons still work. The same
   order as the ticket's reasons (ticket/index.js reason()). block: 'all', 'buy' or 'sell' (close only: the side that would
   open more), or null. -> { tone, text, why, block, act } or null when trading is normal. */
export function landState(ctx, tick, pos) {
  const s = ctx.store.get();
  if (!s.session.signedIn) return { tone: 'sk', text: 'Sign In To Trade', why: 'Watch any market. Sign in to trade it.', block: 'all', act: 'signin' };
  const a = ctx.account();
  if (!a) return { tone: '', text: 'No Account', why: 'Get an account to start trading.', block: 'all' };
  if (a.status === 'breached') return { tone: 'no', text: 'Account Breached \u00b7 Read Only', why: a.statusReason || 'This account is read only.', block: 'all' };
  if (a.status === 'passed') return { tone: 'sk', text: 'Account Passed \u00b7 Read Only', why: a.statusReason || 'This account is read only.', block: 'all' };
  if (a.status === 'halted' && a.haltedUntil) return { tone: 'no', text: 'Daily Loss Reached \u00b7 Until 00:00 UTC', why: 'Trading stops until 00:00 UTC. You can still cancel orders.', block: 'all' };
  if (a.status === 'halted') return { tone: 'wa', text: 'Trading Paused', why: a.statusReason || 'Trading on this account is paused.', block: 'all' };
  const t = tick || {};
  if (t.status === 'halted') return { tone: 'wa', text: 'Market Paused', why: t.statusReason || 'Orders, fills and triggers wait until it reopens.', block: 'all' };
  const c = s.conn;
  if (c && ['reconnecting', 'paused', 'down'].includes(c.state)) return { tone: 'wa', text: 'Prices Paused', why: 'Reconnecting to the price feed. Orders open again when prices return.', block: 'all' };
  if (a.status === 'payout-review' || a.status === 'close-only' || t.status === 'close-only') {
    const why = a.status === 'payout-review' ? 'Payout under review: you can reduce or close positions.' : (t.status === 'close-only' ? t.statusReason : a.statusReason) || 'You can reduce or close positions.';
    return { tone: '', text: (a.status === 'payout-review' ? 'Payout Review \u00b7 ' : '') + 'Close Only', why, block: pos ? (pos.side === 'long' ? 'buy' : 'sell') : 'all' };
  }
  const dl = a.rules && a.rules.dailyLoss;
  const used = dl && dl.limit ? dl.used / dl.limit : 0;
  if (used >= 0.75) return { tone: used >= 0.9 ? 'no' : 'wa', text: 'Daily Loss ' + lossPct(used) + '% Used', why: 'If equity falls to the Daily Loss floor before 00:00 UTC, ' + (dl.action === 'pause' ? 'trading pauses until then.' : a.kind === 'funded' ? 'the account is closed.' : 'the account is breached.'), block: null };
  return null;
}

export function initLandscape(root, ctx, openTicket) {
  const mq = matchMedia(HANDHELD_LAND);
  let ui = null;
  let undo = () => {};
  let dismissed = false;

  const wanted = (s) => s.layout === 'phone' && s.screen === 'trade' && s.phoneTab !== 'book' && s.phoneTab !== 'trades' && s.phoneTab !== 'market-info' && (!!s.landscape || (mq.matches && !dismissed));

  function off() {
    undo();
    undo = () => {};
    if (ui) ui.remove();
    ui = null;
    document.documentElement.classList.remove('t2-landon');
    const app = root.querySelector('.t2');
    if (app) app.classList.remove('t2-land', 't2-turn');
  }

  function start() {
    const app = root.querySelector('.t2');
    const m = ctx.market();
    if (!app || !m) return;
    off();
    app.classList.add('t2-land');
    document.documentElement.classList.add('t2-landon');
    ui = h('<div class="t2-landui"><div class="t2-landl"><button class="t2-landm" aria-label="Change market, now ' + esc(pairName(m.id)) + '">' + coinIcon(m, 20) + '<b>' + esc(pairName(m.id)) + '</b>' + ICON.chev + '</button><b class="fig" data-k="p"></b><span class="fig t2-chg" data-k="c"></span>'
      + (ctx.mounts.has('alerts') ? '<button type="button" class="t2-ib t2-landbell" aria-label="Price alerts" title="Price Alerts">' + ICON.bell + '</button>' : '') + '</div>'
      + '<button class="btn sm t2-landx">Exit</button><div class="t2-turnmsg" role="status">Turn Your Phone For A Wider Chart</div>'
      + '<div class="t2-landact">' + (ctx.mounts.has('rulemeter') && ctx.store.get().session.signedIn ? '<div class="t2-rm t2-rmland" data-mount="rulemeter" data-variant="pill"></div>' : '') + '<button type="button" class="t2-landst" id="t2landst" hidden></button><div class="t2-landbs"><button class="t2-buy" data-side="buy" aria-describedby="t2landst">Buy</button><button class="t2-sell" data-side="sell" aria-describedby="t2landst">Sell</button></div></div></div>');
    app.appendChild(ui);
    const unmeter = mountSlots(ui, ctx);
    const left = ui.querySelector('.t2-landl');
    const ro = new ResizeObserver(() => app.style.setProperty('--landl', left.offsetWidth + 'px'));
    ro.observe(left);
    let last = null;
    let tick = null;
    let pos = null;
    let stKey = null;
    const stEl = ui.querySelector('.t2-landst');
    const paintState = () => {
      const st = landState(ctx, tick, pos);
      const key = st ? [st.tone, st.text, st.why, st.block, st.act].join('|') : '';
      if (key === stKey) return;
      stKey = key;
      stEl.hidden = !st;
      stEl.className = 't2-landst' + (st && st.tone ? ' ' + st.tone : '') + (st && st.act ? ' act' : '');
      stEl.disabled = !(st && st.act);
      stEl.textContent = st ? st.text : '';
      stEl.title = st ? st.why : '';
      stEl.setAttribute('aria-label', st ? st.text + '. ' + st.why : '');
      ui.querySelectorAll('.t2-landact [data-side]').forEach((b) => {
        const off = !!st && (st.block === 'all' || st.block === b.dataset.side);
        b.disabled = off;
        b.title = off ? st.why : '';
      });
    };
    let unsubAcct = () => {};
    const watchAcct = () => {
      unsubAcct();
      unsubAcct = () => {};
      pos = null;
      const s = ctx.store.get();
      if (s.session.signedIn && s.accountId) {
        unsubAcct = ctx.engine.subscribe('account', { accountId: s.accountId }, (p) => {
          pos = (p.positions || []).find((x) => x.market === m.id) || null;
          paintState();
        });
      }
      paintState();
    };
    const unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => {
      const was = tick && tick.status;
      tick = t;
      if (t.status !== was) paintState();
      const p = left.querySelector('[data-k="p"]');
      const c = left.querySelector('[data-k="c"]');
      setText(p, price(t.last, m));
      if (last != null && t.last !== last) p.className = 'fig ' + (t.last > last ? 'up' : 'dn');
      last = t.last;
      setText(c, pct(t.change24hPct));
      c.className = 'fig t2-chg ' + (t.change24hPct >= 0 ? 'up' : 'dn');
    });
    const offs = [
      on(ui, 'click', '.t2-landx', () => { if (mq.matches) dismissed = true; ctx.store.set({ landscape: false }); sync(); }),
      on(ui, 'click', '.t2-landm', () => ctx.router.go('markets')),
      on(ui, 'click', '.t2-landbell', () => ctx.sheet({ title: 'Price Alerts', mount: 'alerts', opts: { value: tick ? tick.mark : undefined } })),
      on(ui, 'click', '[data-side]', (e, b) => { if (!b.disabled) openTicket(b.dataset.side); }),
      on(ui, 'click', '.t2-landst.act', () => ctx.signIn()),
      ctx.store.watch(['accountId', 'session'], watchAcct),
      ctx.store.watch(['accounts', 'conn'], paintState)
    ];
    watchAcct();
    undo = () => { unmeter(); offs.forEach((f) => f()); unsub(); unsubAcct(); ro.disconnect(); };
    turn();
  }

  function turn() {
    const app = root.querySelector('.t2');
    if (app) app.classList.toggle('t2-turn', !!ui && innerHeight > innerWidth);
  }

  function sync() {
    const want = wanted(ctx.store.get());
    const have = !!ui && root.contains(ui);
    if (want && !have) start();
    else if (!want && ui) off();
    else turn();
  }

  const rotate = () => {
    if (!mq.matches) dismissed = false;
    sync();
  };
  const escKey = (e) => { if (e.key === 'Escape' && ui && !document.documentElement.classList.contains('t2-locked')) ui.querySelector('.t2-landx').click(); };
  mq.addEventListener('change', rotate);
  addEventListener('resize', turn);
  addEventListener('keydown', escKey);
  const offs = [
    ctx.store.watch(['landscape', 'phoneTab'], sync),
    ctx.store.watch(['market', 'feed'], () => { if (ui) { off(); sync(); } })
  ];

  return {
    /* call after every render of the shell */
    sync,
    reset: () => { off(); ctx.store.set({ landscape: false }); },
    destroy: () => { off(); offs.forEach((f) => f()); mq.removeEventListener('change', rotate); removeEventListener('resize', turn); removeEventListener('keydown', escKey); }
  };
}
