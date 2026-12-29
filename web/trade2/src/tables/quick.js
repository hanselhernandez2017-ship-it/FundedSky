/* Quick position actions: Close 25 / 50 / 75 / 100%, Reverse and Stop To Break-Even. This file only works out what is allowed
   and draws the buttons (rows.js uses it); quickrun.js sends the orders.
   env = { account, status(market) -> { status, statusReason }, conn }. A reason is '' when the action is allowed, else the
   sentence shown as the button's tooltip (and as a toast or a hint when it is pressed). */

import { esc } from '../core/dom.js';
import { size, price, pairName, usd } from '../core/format.js';
import { floorStep } from '../core/risk.js';
import { flipFrees } from '../ticket/math.js';

export const PARTS = [25, 50, 75, 100];

export function partSize(pos, m, pct) {
  return pct >= 100 ? pos.size : Number(floorStep(pos.size * pct / 100, m.sizeStep).toFixed(m.sizeDecimals));
}

/* the entry price on the market's tick grid: what Break-Even sets the stop to */
export function entryStop(pos, m) {
  return Number((Math.round(pos.entryPrice / m.tick) * m.tick).toFixed(m.priceDecimals));
}

/* why nothing at all can be done with this position right now (the same order as the ticket's reasons) */
function stopped(env, pos) {
  const a = env.account;
  if (!a) return 'No account.';
  if (a.status === 'breached' || a.status === 'passed') return a.statusReason || 'This account is read only.';
  if (a.status === 'halted') return a.statusReason || 'Trading on this account is paused.';
  const t = env.status(pos.market);
  if (t.status === 'halted') return t.statusReason || 'Orders, fills and triggers wait until it reopens.';
  if (env.conn && ['reconnecting', 'paused', 'down'].includes(env.conn.state)) return 'Reconnecting to the price feed. Orders open again when prices return.';
  if (!a.canClose) return 'This account is read only.';
  return '';
}

/* -> { all, parts: { 25, 50, 75, 100 }, limit, reverse, breakeven } */
export function reasons(ctx, env, pos) {
  const m = ctx.market(pos.market);
  const all = stopped(env, pos);
  const parts = {};
  for (const p of PARTS) parts[p] = all || (p < 100 && !(partSize(pos, m, p) >= m.sizeStep) ? p + '% is below the smallest size, ' + m.sizeStep + ' ' + m.base + '.' : '');
  const a = env.account;
  const t = env.status(pos.market);
  let reverse = all;
  if (!reverse && a.status === 'payout-review') reverse = 'Close Only: a payout is under review, so you cannot open a new position.';
  else if (!reverse && a.status === 'close-only') reverse = 'Close Only: ' + (a.statusReason || 'you can reduce or close positions.');
  else if (!reverse && t.status === 'close-only') reverse = t.statusReason || 'This market is close only: you can reduce or close positions.';
  else if (!reverse && !a.canOpen) reverse = 'This account cannot open new positions.';
  else if (!reverse && pos.size * pos.markPrice < m.minNotional) reverse = 'Too small to reverse: a new position must be worth at least $' + m.minNotional + '.';
  else if (!reverse) reverse = reverseMargin(a, pos, m);
  const long = pos.side === 'long';
  const entry = entryStop(pos, m);
  let breakeven = all;
  if (!breakeven && pos.sl && (long ? pos.sl >= entry : pos.sl <= entry)) breakeven = 'Your Stop Loss is already at break-even or better.';
  else if (!breakeven && !(long ? pos.markPrice > entry : pos.markPrice < entry)) breakeven = 'Available once the price is ' + (long ? 'above' : 'below') + ' your entry (' + price(entry, m) + '). Set now, it would trigger at once.';
  return { all, parts, limit: all, reverse, breakeven };
}

/* Reverse is one market order of twice the size: the close fills first and gives back the position's margin (flipFrees), then the
   new side needs its margin, with the taker fee on the whole order. The engine checks the same (engine.js closeFrees) and stays
   the judge (its fill price can differ a little from the mark used here). '' when it fits or the numbers are not known yet. */
function reverseMargin(a, pos, m) {
  const lev = pos.leverage > 0 ? pos.leverage : 0;
  const mark = pos.markPrice;
  const fee = m.takerFee > 0 ? m.takerFee : 0;
  if (!a || a.available == null || !lev || !(mark > 0)) return '';
  const room = a.available + flipFrees(pos, pos.side === 'long' ? 'sell' : 'buy', mark);
  const need = pos.size * mark / lev + 2 * pos.size * mark * fee;
  return need > room + 1e-9 ? 'Not enough margin to reverse: the new position needs about ' + usd(need) + ' with fees, and closing this one leaves ' + usd(Math.max(0, room)) + ' available.' : '';
}

const attrs = (why, tip) => ' title="' + esc(why || tip) + '"' + (why ? ' aria-disabled="true"' : '');

function partButtons(ctx, pos, q, cls) {
  const m = ctx.market(pos.market);
  return PARTS.map((p) => '<button type="button" class="' + cls + '" data-act="part" data-pct="' + p + '" aria-label="Close ' + p + '% of ' + esc(pairName(pos.market)) + ' at market"' + attrs(q.parts[p], 'Close ' + p + '% (' + size(partSize(pos, m, p), m) + ' ' + m.base + ') at market') + '>' + p + '%</button>').join('');
}

const tipReverse = 'Close this position and open the same size the other way';
const tipBreakeven = 'Stop To Break-Even: move the stop to your entry price. Fees and slippage are not covered.';

/* desktop Close column: the percentages over Limit, Reverse and Break-Even */
export function deskClose(ctx, env, pos, narrow) {
  const q = reasons(ctx, env, pos);
  return '<span class="tb-q"><span class="tb-seg" role="group" aria-label="Close part of ' + esc(pairName(pos.market)) + ' at market">' + partButtons(ctx, pos, q, '') + '</span>'
    + '<span class="tb-seg"><button type="button" data-act="closelim" aria-haspopup="dialog" aria-label="Close ' + esc(pairName(pos.market)) + ' at limit"' + attrs(q.limit, 'Close at a limit price') + '>Limit</button>'
    + '<button type="button" data-act="reverse" aria-label="Reverse ' + esc(pairName(pos.market)) + '"' + attrs(q.reverse, tipReverse) + '>Reverse</button>'
    + '<button type="button" data-act="breakeven" aria-label="Stop to break-even for ' + esc(pairName(pos.market)) + '"' + attrs(q.breakeven, tipBreakeven) + '>' + 'Break-Even' + '</button></span></span>';
}

/* phone: large buttons, with the reasons written out because there is no hover */
export function phoneQuick(ctx, env, pos) {
  const q = reasons(ctx, env, pos);
  const notes = [];
  if (q.all) notes.push(q.all);
  else {
    const low = PARTS.find((p) => q.parts[p]);
    if (low) notes.push(q.parts[low]);
    if (q.reverse) notes.push('Reverse: ' + q.reverse);
    if (q.breakeven) notes.push('Break-Even: ' + q.breakeven);
  }
  return '<div class="tb-quick"><span class="tb-qlabel">Close At Market</span><div class="tb-pseg" role="group" aria-label="Close part of ' + esc(pairName(pos.market)) + ' at market">' + partButtons(ctx, pos, q, '') + '</div>'
    + '<div class="tb-act"><button type="button" class="btn" data-act="reverse"' + attrs(q.reverse, tipReverse) + '>Reverse</button><button type="button" class="btn" data-act="breakeven"' + attrs(q.breakeven, tipBreakeven) + '>Break-Even</button></div>'
    + notes.map((n) => '<p class="tb-hint">' + esc(n) + '</p>').join('') + '</div>';
}

/* Right-click menu on a desktop position row. run(act, pct) is called after the menu closes. -> { close, key } */
export function openMenu(ctx, env, pos, x, y, run, onClose) {
  const q = reasons(ctx, env, pos);
  const m = ctx.market(pos.market);
  const item = (act, label, why, extra, pct) => '<button type="button" role="menuitem" tabindex="-1" data-m="' + act + '"' + (pct ? ' data-pct="' + pct + '"' : '') + attrs(why, label) + '><span>' + label + '</span>' + (extra ? '<small class="num">' + extra + '</small>' : '') + '</button>';
  const el = document.createElement('div');
  el.className = 'tb-menu';
  el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', 'Actions for ' + pos.market);
  el.innerHTML = '<div class="tb-mh">' + esc(pairName(pos.market)) + ' ' + (pos.side === 'long' ? 'Long' : 'Short') + '</div>'
    + PARTS.map((p) => item('part', 'Close ' + p + '%', q.parts[p], size(partSize(pos, m, p), m), p)).join('')
    + item('closelim', 'Close At Limit', q.limit) + '<hr>'
    + item('tpsl', 'TP / SL', env.account && env.account.canClose ? '' : q.all) + item('breakeven', 'Stop To Break-Even', q.breakeven) + item('reverse', 'Reverse', q.reverse);
  document.body.appendChild(el);
  el.style.left = Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8)) + 'px';
  el.style.top = Math.max(8, Math.min(y, innerHeight - el.offsetHeight - 8)) + 'px';
  const items = [...el.querySelectorAll('[role=menuitem]')];
  const back = document.activeElement;
  let closed = false;
  function close(refocus) {
    if (closed) return;
    closed = true;
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    removeEventListener('resize', away);
    removeEventListener('hashchange', away);
    removeEventListener('scroll', away, true);
    el.remove();
    if (refocus && back && back.isConnected && back.focus) back.focus({ preventScroll: true });
    onClose();
  }
  const away = () => close(false);
  const onDown = (e) => { if (!el.contains(e.target)) close(false); };
  const onKey = (e) => {
    const i = items.indexOf(document.activeElement);
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? (i < 0 ? items.length : i) - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null;
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (to != null) { e.preventDefault(); items[(to + items.length) % items.length].focus(); }
  };
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  addEventListener('resize', away);
  addEventListener('hashchange', away);
  addEventListener('scroll', away, true);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]');
    if (!b || b.getAttribute('aria-disabled') === 'true') return;
    close(true);
    run(b.dataset.m, Number(b.dataset.pct) || 0);
  });
  items[0].focus({ preventScroll: true });
  return { close: () => close(false), key: pos.market };
}
