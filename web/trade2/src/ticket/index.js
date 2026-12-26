/* AREA: ticket (STARTER). Order ticket for the desktop column and the phone sheet (variant 'sheet', opts.side, opts.type).
   It places real orders on the engine so the whole loop works, and shows the spec §6.4 disabled reasons in order.
   The ticket lane builds spec §6: mode row chips, underline type tabs with Stop ▾, Mid / BBO, unit switch, slider with %,
   TP / SL with ROI % / Change % / PnL, liquidation and slippage preview, settings popover, confirm modal (prefs.confirmOrders,
   on by default), idempotent submit (clientId), and the phone sheet's keyboard rules (16px inputs are already set).
   Inputs are built once per market / account / type and never re-rendered on ticks, so focus and typing are safe;
   only the estimate figures update in place. */

import { esc, on, setText } from '../core/dom.js';
import { price, size, usd } from '../core/format.js';
import { roundTo } from '../engine/adapter.js';

const TYPES = [['market', 'Market'], ['limit', 'Limit'], ['stop-market', 'Stop Market'], ['stop-limit', 'Stop Limit']];

function mountTicket(el, ctx, opts) {
  const sheet = opts.variant === 'sheet';
  el.classList.add('tk');
  if (sheet) el.classList.add('tk-sheet');
  const st = { type: opts.type || 'market', side: opts.side || ctx.store.get().ticketSide || 'buy', lev: null, busy: false };
  let tick = null;
  let pay = null;
  let unsubs = [];
  let gen = 0;

  const q = (s) => el.querySelector(s);
  const val = (s) => { const x = q(s); return x && x.value !== '' ? Number(x.value) : null; };

  async function build() {
    unsubs.forEach((f) => f());
    unsubs = [];
    const my = ++gen;
    const s = ctx.store.get();
    const m = ctx.market();
    const a = ctx.account();
    st.lev = a ? await ctx.engine.getLeverage({ accountId: a.id, market: m.id }) : null;
    if (my !== gen) return;
    if (!s.session.signedIn) {
      el.innerHTML = '<div class="tk-out"><p>Watch any market. Sign in to trade it with a free $50,000 Practice account.</p><button class="btn pri" data-act="signin">Sign In To Trade</button><a href="#" data-act="get">Get An Account</a></div>';
      return;
    }
    if (sheet && opts.headerSlot) opts.headerSlot.innerHTML = '<span class="num tk-hp" data-k="hp"></span><button class="btn sm" data-act="lev">' + (st.lev ? (st.lev.marginMode === 'cross' ? 'Cross' : 'Isolated') + ' · ' + st.lev.leverage + '×' : '') + '</button>';
    const isLimit = st.type === 'limit' || st.type === 'stop-limit';
    const isStop = st.type.startsWith('stop');
    el.innerHTML = '<div class="tk-banner" data-banner hidden></div><div class="tk-types" role="tablist" aria-label="Order type">' + TYPES.map(([k, l]) => '<button role="tab" data-type="' + k + '" aria-selected="' + (k === st.type) + '">' + l + '</button>').join('') + '</div>'
      + '<div class="tk-side" role="group" aria-label="Side"><button data-side="buy" aria-pressed="' + (st.side === 'buy') + '">Buy / Long</button><button data-side="sell" aria-pressed="' + (st.side === 'sell') + '">Sell / Short</button></div>'
      + '<div class="tk-kv"><span>Margin · Leverage</span><button class="tk-lev" data-act="lev">' + (st.lev ? (st.lev.marginMode === 'cross' ? 'Cross' : 'Isolated') + ' · ' + st.lev.leverage + '×' : '\u2013') + '</button></div>'
      + '<div class="tk-kv"><span>Available To Trade</span><b class="num" data-k="avail"></b></div>'
      + '<div class="tk-kv"><span>Current Position</span><b class="num" data-k="pos"></b></div>'
      + (isStop ? '<label class="tk-f"><span>Trigger Price (USD)</span><span class="tk-in"><input class="num" data-in="trig" inputmode="decimal" type="number" step="' + m.tick + '" placeholder="Mark ± …"><button data-act="mark" type="button">Mark</button></span></label>' : '')
      + (isLimit ? '<label class="tk-f"><span>Limit Price (USD)</span><span class="tk-in"><input class="num" data-in="price" inputmode="decimal" type="number" step="' + m.tick + '"><button data-act="mid" type="button">Mid</button></span></label>' : '')
      + '<label class="tk-f"><span>Amount (' + esc(m.base) + ')</span><span class="tk-in"><input class="num" data-in="size" inputmode="decimal" type="number" min="0" step="' + m.sizeStep + '" placeholder="0"><em>' + esc(m.base) + '</em></span></label>'
      + '<div class="tk-pcts">' + [25, 50, 75, 100].map((p) => '<button data-pct="' + p + '">' + (p === 100 ? 'Max' : p + '%') + '</button>').join('') + '</div>'
      + '<label class="tk-ck"><input type="checkbox" data-in="ro"> Reduce Only</label>'
      + '<label class="tk-ck"><input type="checkbox" data-in="tpsl"> Take Profit / Stop Loss</label>'
      + '<div class="tk-tpsl" hidden><label class="tk-f"><span>Take Profit</span><span class="tk-in"><input class="num" data-in="tp" inputmode="decimal" type="number" step="' + m.tick + '"></span></label><label class="tk-f"><span>Stop Loss</span><span class="tk-in"><input class="num" data-in="sl" inputmode="decimal" type="number" step="' + m.tick + '"></span></label></div>'
      + (st.type === 'limit' ? '<div class="tk-kv"><span>Time In Force</span><select data-in="tif" aria-label="Time in force"><option value="gtc">Good Till Cancel</option><option value="ioc">Immediate Or Cancel</option><option value="post-only">Post Only</option></select></div>' : '')
      + '<div class="tk-err" role="alert" hidden></div>'
      + '<button class="tk-go ' + st.side + '" data-act="go"></button>'
      + '<div class="tk-est"><div><span>Order Value</span><b class="num" data-k="val"></b></div><div><span>Margin Required</span><b class="num" data-k="mreq"></b></div><div><span>Max Size</span><b class="num" data-k="max"></b></div><div><span>Est. Fee</span><b class="num" data-k="fee"></b></div></div>';
    const tp = s.ticketPrice;
    if (tp != null && q('[data-in="price"]')) { q('[data-in="price"]').value = tp; ctx.store.set({ ticketPrice: null }); }
    paintGo();
    unsubs = [
      ctx.engine.subscribe('ticker', { market: m.id }, (t) => { tick = t; if (opts.headerSlot) setText(opts.headerSlot.querySelector('[data-k="hp"]'), price(t.last, m)); paint(); }),
      a ? ctx.engine.subscribe('account', { accountId: a.id }, (p) => { pay = p; paint(); }) : () => {}
    ];
  }

  function refPrice() {
    const m = ctx.market();
    if (st.type === 'limit' || st.type === 'stop-limit') return val('[data-in="price"]') || (tick && tick.mark) || 0;
    if (st.type === 'stop-market') return val('[data-in="trig"]') || (tick && tick.mark) || 0;
    return tick ? tick.mark : m.tick;
  }

  function maxSize() {
    const m = ctx.market();
    if (!pay || !pay.account || !st.lev) return 0;
    const ref = refPrice();
    if (!ref) return 0;
    return Math.max(0, roundTo(Math.floor(pay.account.available * st.lev.leverage / (ref * (1 + m.takerFee * st.lev.leverage)) / m.sizeStep) * m.sizeStep, m.sizeStep));
  }

  function paint() {
    const m = ctx.market();
    if (!pay || !pay.account) return;
    const a = pay.account;
    const pos = pay.positions.find((p) => p.market === m.id);
    setText(q('[data-k="avail"]'), usd(a.available));
    const pe = q('[data-k="pos"]');
    setText(pe, pos ? (pos.side === 'long' ? 'Long ' : 'Short ') + size(pos.size, m) + ' ' + m.base : 'None');
    if (pe) pe.className = 'num ' + (pos ? (pos.side === 'long' ? 'up' : 'dn') : 'mu');
    const sz = val('[data-in="size"]') || 0;
    const ref = refPrice();
    setText(q('[data-k="val"]'), sz ? usd(sz * ref) : '\u2013');
    setText(q('[data-k="mreq"]'), sz && st.lev ? usd(sz * ref / st.lev.leverage) : '\u2013');
    setText(q('[data-k="max"]'), size(maxSize(), m) + ' ' + m.base);
    setText(q('[data-k="fee"]'), sz ? usd(sz * ref * (st.type === 'limit' ? m.makerFee : m.takerFee)) : '\u2013');
    paintGo();
  }

  /* Spec §6.4: the first reason that applies is the button text; a banner says why. */
  function reason() {
    const m = ctx.market();
    const a = (pay && pay.account) || ctx.account();
    const sz = val('[data-in="size"]');
    const roBox = q('[data-in="ro"]');
    if (!a) return { label: 'No Account', off: true };
    if (a.status === 'breached') return { label: 'Trading Stopped', off: true, banner: ['no', 'Account Breached. ' + (a.statusReason || '')] };
    if (a.status === 'passed') return { label: 'Trading Stopped', off: true, banner: ['sk', 'Account Passed. ' + (a.statusReason || '')] };
    if (a.status === 'halted' && a.haltedUntil) return { label: 'Trading Stopped Until 00:00 UTC', off: true, banner: ['no', 'Daily Loss Limit Reached. Trading stops until 00:00 UTC (' + ctx.fmt.countdown(a.haltedUntil - ctx.now()) + ').'] };
    if (a.status === 'halted') return { label: 'Trading Paused', off: true, banner: ['wa', 'Trading Paused. ' + (a.statusReason || '')] };
    const t = tick || {};
    if (t.status === 'halted') return { label: 'Market Paused', off: true, banner: ['wa', 'Market Paused. ' + (t.statusReason || '')] };
    const closeOnly = a.status === 'payout-review' || a.status === 'close-only' || t.status === 'close-only';
    if (closeOnly && roBox) { roBox.checked = true; roBox.disabled = true; }
    else if (roBox && roBox.disabled) roBox.disabled = false;
    const pos = pay && pay.positions.find((p) => p.market === m.id);
    const banner = closeOnly ? ['mu', 'Close Only. ' + (a.status === 'payout-review' ? 'Payout under review: you can reduce or close positions.' : (t.statusReason || a.statusReason || 'You can reduce or close positions.'))] : null;
    if (closeOnly && !pos) return { label: 'Close Only: No Position', off: true, banner };
    if (!sz) return { label: closeOnly ? 'Reduce Only · Close ' + size(pos.size, m) + ' ' + m.base : 'Enter A Size', off: !closeOnly, banner };
    const label = st.type === 'stop-limit' ? 'Place Stop Limit ' + (st.side === 'buy' ? 'Buy' : 'Sell') : st.type === 'stop-market' ? 'Place Stop ' + (st.side === 'buy' ? 'Buy' : 'Sell') : 'Place ' + (st.side === 'buy' ? 'Buy / Long' : 'Sell / Short') + ' Order';
    return { label: closeOnly ? 'Reduce Only · ' + label : label, off: false, banner };
  }

  function paintGo() {
    const b = q('[data-act="go"]');
    if (!b) return;
    const r = reason();
    setText(b, st.busy ? 'Placing…' : r.label);
    b.disabled = st.busy || r.off;
    b.className = 'tk-go ' + st.side;
    const bn = q('[data-banner]');
    const html = r.banner ? r.banner[1] : '';
    if (bn && bn.textContent !== html) { bn.textContent = html; bn.className = 'tk-banner ' + (r.banner ? r.banner[0] : ''); bn.hidden = !html; }
  }

  function showErr(msg) {
    const e = q('.tk-err');
    if (!e) return;
    e.hidden = !msg;
    e.textContent = msg || '';
  }

  async function submit() {
    const m = ctx.market();
    const a = ctx.account();
    if (!a || st.busy) return;
    showErr('');
    const req = { accountId: a.id, market: m.id, side: st.side, type: st.type, size: val('[data-in="size"]'), reduceOnly: q('[data-in="ro"]').checked };
    if (st.type === 'limit' || st.type === 'stop-limit') req.price = val('[data-in="price"]');
    if (st.type.startsWith('stop')) req.triggerPrice = val('[data-in="trig"]');
    if (q('[data-in="tif"]')) req.tif = q('[data-in="tif"]').value;
    if (q('[data-in="tpsl"]').checked) { req.tp = val('[data-in="tp"]'); req.sl = val('[data-in="sl"]'); }
    if (!req.size) { showErr('Enter an amount.'); q('[data-in="size"]').focus(); return; }
    st.busy = true;
    paintGo();
    const r = await ctx.engine.placeOrder(req);
    st.busy = false;
    paintGo();
    if (!r.ok) { showErr(r.message); return; }
    if (!r.fills || !r.fills.length) ctx.toast({ title: 'Order Placed', body: (st.side === 'buy' ? 'Buy ' : 'Sell ') + size(r.order.size, m) + ' ' + m.base + (r.order.price ? ' at ' + price(r.order.price, m) : '') });
    q('[data-in="size"]').value = '';
    paint();
    if (sheet && opts.close) opts.close();
  }

  async function leverageSheet() {
    const a = ctx.account();
    const m = ctx.market();
    if (!a || !st.lev) return;
    const L = st.lev;
    const close = ctx.sheet({
      title: 'Margin And Leverage · ' + m.id,
      body: '<div class="tk lev"><div class="tk-side" role="group" aria-label="Margin mode"><button data-mm="cross" aria-pressed="' + (L.marginMode === 'cross') + '">Cross</button><button data-mm="isolated" aria-pressed="' + (L.marginMode === 'isolated') + '">Isolated</button></div>'
        + '<label class="tk-f"><span>Leverage (1x to ' + L.max + 'x)</span><span class="tk-in"><input class="num" data-lev type="number" min="1" max="' + L.max + '" step="1" value="' + L.leverage + '"><em>x</em></span></label>'
        + '<input type="range" data-levr min="1" max="' + L.max + '" step="1" value="' + L.leverage + '" aria-label="Leverage" class="tk-range">'
        + '<div class="tk-err" role="alert" hidden></div><button class="btn pri tk-confirm" data-act="lev-ok">Confirm</button></div>'
    });
    const box = document.querySelector('.t2-sheet .tk.lev');
    let mm = L.marginMode;
    box.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-mm]');
      if (b) { mm = b.dataset.mm; box.querySelectorAll('[data-mm]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }
      if (e.target.closest('[data-act="lev-ok"]')) {
        const r = await ctx.engine.setLeverage({ accountId: a.id, market: m.id, leverage: Number(box.querySelector('[data-lev]').value), marginMode: mm });
        if (!r.ok) { const er = box.querySelector('.tk-err'); er.hidden = false; er.textContent = r.message; return; }
        close();
        build();
      }
    });
    box.addEventListener('input', (e) => {
      if (e.target.matches('[data-levr]')) box.querySelector('[data-lev]').value = e.target.value;
      if (e.target.matches('[data-lev]')) box.querySelector('[data-levr]').value = e.target.value;
    });
  }

  build();
  const offHead = opts.headerSlot ? on(opts.headerSlot, 'click', '[data-act="lev"]', leverageSheet) : () => {};
  const offs = [offHead,
    on(el, 'click', '[data-type]', (e, b) => { st.type = b.dataset.type; build(); }),
    on(el, 'click', '[data-side]', (e, b) => {
      st.side = b.dataset.side;
      ctx.store.set({ ticketSide: st.side });
      el.querySelectorAll('[data-side]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      paintGo();
    }),
    on(el, 'click', '[data-pct]', (e, b) => {
      const m = ctx.market();
      const v = roundTo(Math.floor(maxSize() * Number(b.dataset.pct) / 100 / m.sizeStep) * m.sizeStep, m.sizeStep);
      q('[data-in="size"]').value = v || '';
      paint();
    }),
    on(el, 'click', '[data-act="mid"]', () => { if (tick) { q('[data-in="price"]').value = tick.mark; paint(); } }),
    on(el, 'click', '[data-act="mark"]', () => { if (tick) { q('[data-in="trig"]').value = tick.mark; paint(); } }),
    on(el, 'click', '[data-act="go"]', submit),
    on(el, 'click', '[data-act="lev"]', leverageSheet),
    on(el, 'click', '[data-act="signin"]', () => ctx.signIn()),
    on(el, 'click', '[data-act="get"]', (e) => { e.preventDefault(); ctx.toast({ title: 'Not Linked In The Preview', body: 'On the live site this opens the checkout.' }); }),
    on(el, 'input', 'input', paint),
    on(el, 'change', '[data-in="tpsl"]', (e, c) => { q('.tk-tpsl').hidden = !c.checked; }),
    on(el, 'change', '[data-in="ro"]', paintGo),
    on(el, 'keydown', 'input', (e) => { if (e.key === 'Enter') submit(); }),
    ctx.store.watch(['market', 'accountId', 'session'], build),
    ctx.store.watch('ticketPrice', (s) => {
      if (s.ticketPrice == null) return;
      if (st.type !== 'limit' && st.type !== 'stop-limit') { st.type = 'limit'; build(); return; }
      q('[data-in="price"]').value = s.ticketPrice;
      ctx.store.set({ ticketPrice: null });
      paint();
    })
  ];
  return () => { gen++; unsubs.forEach((f) => f()); offs.forEach((f) => f()); };
}

export const MOUNTS = { ticket: mountTicket };
