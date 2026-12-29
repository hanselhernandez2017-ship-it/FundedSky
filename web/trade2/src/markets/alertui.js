/* The bell in the market header and the Price Alerts sheet (mount name 'alerts', so another area can open it:
   ctx.sheet({ title: 'Price Alerts', mount: 'alerts', opts: { market, value } })). Alerts live in alerts.js. */

import { coinIcon } from '../core/coins.js';
import { esc, on, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { price, usd, orderUsd, num, dateTimeUtc, pairName } from '../core/format.js';
import { allAlerts, addAlert, removeAlert, clearFired, alertWhat, isPnl, isAbove, isHit, hasPosition } from './alerts.js';

const BELL = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 9a5.5 5.5 0 0 1 11 0c0 4.6 1.6 6.2 2.2 6.8a.7.7 0 0 1-.5 1.2H4.8a.7.7 0 0 1-.5-1.2C4.9 15.2 6.5 13.6 6.5 9z"/><path d="M10 20.2a2.3 2.3 0 0 0 4 0"/><path d="M12 7.5v5M9.5 10h5"/></svg>';
const PRICE_STEPS = [-5, -1, 1, 5];
const PNL_STEPS = [-500, -100, 100, 500];

export function bellBtn() {
  return '<button type="button" class="mk-bell" data-bell aria-haspopup="dialog" title="Price Alerts">' + BELL + '<i data-badge hidden></i></button>';
}

export function paintBell(ctx, root) {
  const b = root.querySelector('[data-bell]');
  if (!b) return;
  const id = ctx.store.get().market;
  const n = allAlerts(ctx).filter((a) => a.market === id && !a.firedAt).length;
  const badge = b.querySelector('[data-badge]');
  badge.hidden = !n;
  setText(badge, String(n));
  b.classList.toggle('has', n > 0);
  b.setAttribute('aria-label', 'Price alerts for ' + id + (n ? ', ' + n + ' active' : ''));
}

export function openAlerts(ctx) {
  ctx.sheet({ title: 'Price Alerts', mount: mountAlerts });
}

const parse = (s) => {
  const v = String(s).replace(/[\s,$]/g, '').replace(/\u2212/g, '-');
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(v) ? Number(v) : NaN;
};

export function mountAlerts(el, ctx, opts) {
  const id = opts.market || ctx.store.get().market;
  const m = ctx.market(id);
  const phone = ctx.store.get().layout === 'phone';
  const given = Number(opts.value);
  let type = 'price';
  let dir = 'above';
  let mark = null;
  let pos = null;
  /* true once the trader has typed or picked a value: ticks no longer fill the field */
  let dirty = Number.isFinite(given) && given > 0;
  let listKey = '';

  const seg = (label, items) => '<div class="mk-seg" role="group" aria-label="' + label + '">' + items.map(([attr, v, text]) => '<button type="button" ' + attr + '="' + v + '">' + text + '</button>').join('') + '</div>';

  el.classList.add('mk-al');
  el.innerHTML = '<form novalidate><div class="mk-alm"><b>' + esc(pairName(id)) + '</b><span class="mu">Mark <span class="num" data-k="mark">\u2013</span></span><span class="mu" data-k="pnlw" hidden>PnL <span class="num" data-k="pnl"></span></span></div>'
    + seg('Alert type', [['data-type', 'price', 'Price'], ['data-type', 'pnl', 'Unrealized PnL']])
    + seg('Condition', [['data-dir', 'above', 'Above'], ['data-dir', 'below', 'Below']])
    + '<label class="mk-alin"><span data-k="lab"></span><input type="text" autocomplete="off" spellcheck="false" enterkeyhint="done"' + (phone ? '' : ' autofocus') + '></label>'
    + '<div class="mk-chips" data-k="chips"></div>'
    + '<p class="mk-alerr" role="alert" data-k="err" hidden></p>'
    + '<button type="submit" class="btn pri mk-algo">Create Alert</button>'
    + '<p class="mk-alnote mu" data-k="note"></p></form>'
    + '<div data-k="list"></div>';

  const q = (k) => el.querySelector('[data-k="' + k + '"]');
  const input = el.querySelector('input');

  const current = () => (type === 'pnl' ? (pos ? pos.unrealizedPnl : null) : mark);
  const round = (v) => Number((type === 'pnl' ? v : Math.round(v / m.tick) * m.tick).toFixed(type === 'pnl' ? 2 : m.priceDecimals));
  const field = (v) => v.toFixed(type === 'pnl' ? 2 : m.priceDecimals);

  function error(text) {
    const e = q('err');
    e.hidden = !text;
    setText(e, text || '');
    input.setAttribute('aria-invalid', String(!!text));
  }

  function prefill() {
    if (dirty) return;
    const v = current();
    if (v != null) input.value = field(v);
  }

  function paintForm() {
    el.querySelectorAll('[data-type]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === type)));
    el.querySelectorAll('[data-dir]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.dir === dir)));
    setText(q('lab'), type === 'pnl' ? 'PnL (USD)' : 'Mark Price (USD)');
    input.setAttribute('inputmode', type === 'pnl' ? 'text' : 'decimal');
    q('chips').innerHTML = type === 'pnl'
      ? PNL_STEPS.map((v) => '<button type="button" data-step="' + v + '">' + orderUsd(v, { sign: true, d: 0 }) + '</button>').join('')
      : PRICE_STEPS.map((v) => '<button type="button" data-step="' + v + '">' + num(v, 0, true) + '%</button>').join('');
    setText(q('note'), 'Alerts only notify you. They never place, change or close an order. They work only while this page is open in this browser, and price alerts use the mark price.');
  }

  function paintPos() {
    const b = el.querySelector('[data-type="pnl"]');
    b.disabled = !pos;
    b.title = pos ? '' : 'Needs an open ' + pairName(id) + ' position';
    q('pnlw').hidden = !pos;
    if (pos) {
      setText(q('pnl'), usd(pos.unrealizedPnl, { sign: true }));
      q('pnl').className = 'num ' + (pos.unrealizedPnl >= 0 ? 'up' : 'dn');
    } else if (type === 'pnl') {
      type = 'price';
      dirty = false;
      paintForm();
      prefill();
    }
  }

  function row(a) {
    const mk = ctx.market(a.market);
    const acc = isPnl(a.kind) && a.accountId && a.accountId !== ctx.store.get().accountId ? ctx.account(a.accountId) : null;
    const when = (a.firedAt ? 'Triggered ' + dateTimeUtc(a.firedAt) : 'Created ' + dateTimeUtc(a.createdAt || ctx.now())) + ' UTC';
    return '<li>' + coinIcon(a.market, 24) + '<span class="mk-alt"><b>' + esc(pairName(a.market)) + '</b> <span>' + esc(alertWhat(a, mk)) + '</span><small class="mu">' + esc(when + (acc ? ' \u00b7 ' + acc.label : '') + (!a.firedAt && isPnl(a.kind) && hasPosition(a) === false ? ' \u00b7 No Open Position' : '') + (ctx.listed && !ctx.listed(a.market) ? ' \u00b7 No Longer Offered' : '')) + '</small></span>'
      + '<button type="button" class="mk-aldel" data-del="' + esc(a.id) + '" aria-label="Delete alert, ' + esc(pairName(a.market) + ' ' + alertWhat(a, mk)) + '" title="Delete Alert">' + ICON.close + '</button></li>';
  }

  function paintList() {
    const all = allAlerts(ctx);
    const live = all.filter((a) => !a.firedAt).sort((a, b) => (b.market === id) - (a.market === id) || (b.createdAt || 0) - (a.createdAt || 0));
    const done = all.filter((a) => a.firedAt).sort((a, b) => b.firedAt - a.firedAt);
    q('list').innerHTML = '<div class="mk-alh"><h3>Active' + (live.length ? ' (' + live.length + ')' : '') + '</h3></div>'
      + (live.length ? '<ul>' + live.map(row).join('') + '</ul>' : '<p class="mk-alnone mu">No Active Alerts</p>')
      + (done.length ? '<div class="mk-alh"><h3>Triggered (' + done.length + ')</h3><button type="button" class="btn sm" data-clear>Clear Triggered</button></div><ul class="done">' + done.map(row).join('') + '</ul>' : '');
  }

  function submit(e) {
    e.preventDefault();
    const raw = parse(input.value);
    if (!Number.isFinite(raw) || (type === 'price' && raw <= 0)) { error(type === 'pnl' ? 'Enter a PnL amount in USD.' : 'Enter a price above zero.'); input.focus(); return; }
    const value = round(raw);
    const kind = (type === 'pnl' ? 'pnl-' : '') + dir;
    if (isHit(kind, value, current())) {
      error((type === 'pnl' ? 'Your PnL' : 'The mark') + ' is already ' + (isAbove(kind) ? 'at or above ' : 'at or below ') + (type === 'pnl' ? orderUsd(value, { sign: true }) : price(value, m)) + '. Change the value.');
      input.focus();
      return;
    }
    if (allAlerts(ctx).some((a) => !a.firedAt && a.market === id && a.kind === kind && Number(a.value) === value && (!isPnl(kind) || a.accountId === ctx.store.get().accountId))) { error('You already have this alert.'); return; }
    error('');
    dirty = false;
    addAlert(ctx, { market: id, kind, value, accountId: ctx.store.get().accountId });
    prefill();
    ctx.toast({ title: 'Alert Created', body: id + ' ' + alertWhat({ kind, value }, m), tone: 'ok', key: 'alert-made' });
  }

  /* the side follows the value: above the current mark (or PnL) is "Above", below it is "Below" */
  function follow() {
    const v = parse(input.value);
    const now = current();
    if (Number.isFinite(v) && now != null && v !== now) dir = v > now ? 'above' : 'below';
    el.querySelectorAll('[data-dir]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.dir === dir)));
  }

  paintForm();
  if (dirty) input.value = field(round(given));
  paintList();
  paintPos();
  el.querySelector('form').addEventListener('submit', submit);
  let offAcc = () => {};
  const watchAccount = () => {
    offAcc();
    pos = null;
    paintPos();
    const accountId = ctx.store.get().accountId;
    offAcc = accountId ? ctx.engine.subscribe('account', { accountId }, (s) => {
      pos = ((s && s.positions) || []).find((p) => p.market === id) || null;
      paintPos();
      if (type === 'pnl') prefill();
      /* the list says when a PnL alert has no position to watch */
      const key = String(!!pos);
      if (key !== listKey) { listKey = key; paintList(); }
    }) : () => {};
  };
  watchAccount();
  const offs = [
    ctx.engine.subscribe('ticker', { market: id }, (t) => {
      const first = mark == null;
      mark = t.mark;
      setText(q('mark'), price(t.mark, m));
      if (first && type === 'price') { prefill(); if (dirty) follow(); }
    }),
    ctx.store.watch('alerts', paintList),
    ctx.store.watch('accountId', watchAccount),
    on(el, 'input', 'input', () => { dirty = true; error(''); follow(); }),
    on(el, 'click', '[data-type]', (e, b) => {
      if (b.dataset.type === type) return;
      type = b.dataset.type;
      dirty = false;
      dir = 'above';
      error('');
      paintForm();
      prefill();
    }),
    on(el, 'click', '[data-dir]', (e, b) => { dir = b.dataset.dir; error(''); paintForm(); }),
    on(el, 'click', '[data-step]', (e, b) => {
      const step = Number(b.dataset.step);
      if (type === 'price' && mark == null) return;
      const v = round(type === 'pnl' ? step : mark * (1 + step / 100));
      input.value = field(v);
      dirty = true;
      error('');
      follow();
    }),
    on(el, 'click', '[data-del]', (e, b) => {
      const at = [...el.querySelectorAll('[data-del]')].indexOf(b);
      removeAlert(ctx, b.dataset.del);
      const next = el.querySelectorAll('[data-del]');
      (next[Math.min(at, next.length - 1)] || el.querySelector('.mk-algo')).focus({ preventScroll: true });
    }),
    on(el, 'click', '[data-clear]', () => { clearFired(ctx); el.querySelector('.mk-algo').focus({ preventScroll: true }); })
  ];
  return () => { offAcc(); offs.forEach((f) => f()); };
}
