/* What the order ticket says about Copy Trading: the leader's strip, the follower's note and the warnings above Buy / Sell.
   The ticket draws the two empty slots and calls paintCopyTicket on each repaint. */
import { esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { pairName } from '../core/format.js';
import { acctNo, nameText } from '../accounts/parts.js';
import { fmtScale } from './pills.js';
import { attempt, changed, groupFor, onCount, accountsWord } from './state.js';

export const COPY_STRIP = '<div data-cp="strip" hidden></div>';
export const COPY_WARN = '<div data-cp="warn" hidden></div>';
/* the leader's positions are read again when older than this */
const POS_MS = 5000;
const leaderPos = new Map();

function put(el, html) {
  if (!el || el.dataset.html === html) return;
  el.dataset.html = html;
  el.innerHTML = html;
  el.hidden = !html;
}

function positionsOf(ctx, id, repaint) {
  let c = leaderPos.get(id);
  if (!c) leaderPos.set(id, c = { at: 0, list: [], busy: false });
  if (!c.busy && Date.now() - c.at > POS_MS) {
    c.busy = true;
    attempt(() => ctx.engine.copyPositions(id)).then((r) => {
      c.busy = false;
      c.at = Date.now();
      if (Array.isArray(r)) { c.list = r; repaint(); }
    });
  }
  return c.list;
}

const warning = (text) => '<div class="cp-warn">' + ICON.warn + '<span>' + text + '</span></div>';

/* opening order on a follower, against the leader's position in that market, and more than closing what this account holds the
   other way. lp: the leader's position (size > 0 is long), own: this account's position in the market or null */
function opposesLeader(order, lp, own) {
  if (!lp || !lp.size || order.reduceOnly || (lp.size > 0) !== (order.side === 'sell')) return false;
  return !(own && (own.side === 'long') === (lp.size > 0) && !(order.size > own.size));
}
/* plain text: the ticket escapes it, the toast escapes its own */
const hedgeText = (no, market) => 'This is opposite to ' + no + '\u2019s ' + pairName(market) + ' position. Opposite positions on your accounts in the same market can count as hedging, which the Terms don\u2019t allow.';

/* The ticket's hedging warning as a toast, for orders sent from the chart and the hotkeys (ticket/confirm.js). It never holds
   the order up. */
export async function warnHedge(ctx, req, own) {
  const a = ctx.account(req.accountId);
  const c = a && a.copy;
  if (!c || c.role !== 'follower' || !c.on || c.status !== 'active' || req.reduceOnly) return;
  const order = { market: req.market, side: req.side, size: req.size, reduceOnly: false };
  const id = 'T' + c.leaderId;
  const list = await attempt(() => ctx.engine.copyPositions(id));
  if (!Array.isArray(list) || !opposesLeader(order, list.find((p) => p.market === order.market), own)) return;
  const L = ctx.account(id);
  ctx.toast({ title: 'Opposite To Your Leader', body: hedgeText(L ? acctNo(L) : 'the leader', order.market), tone: 'wa', ms: 8000, key: 'copy-hedge' });
}

/* order: { market, side 'buy' | 'sell', size, reduceOnly, own: this account's position in the market or null } */
export function paintCopyTicket(root, ctx, order) {
  const a = ctx.account();
  const c = a && a.copy;
  let strip = '';
  let warn = '';
  if (c && c.role === 'leader') {
    const g = groupFor(ctx, a);
    /* the launch switch is off for this trader: the group is winding down (closes still copy, new positions don't) */
    if ((ctx.store.get().copy || {}).enabled === false && c.status !== 'paused') strip = '<div class="cp-strip wa">' + ICON.pause + '<span>Copying limited: only closes are copied for now.</span><button type="button" data-cpact="open">Open Copy Trading</button></div>';
    else if (c.status === 'paused') strip = '<div class="cp-strip wa">' + ICON.pause + '<span>Copying paused. This order stays on this account.</span><button type="button" data-cpact="open">Open Copy Trading</button></div>';
    else if (g) strip = '<div class="cp-strip">' + ICON.copy + '<span>Orders are copied to <b>' + accountsWord(onCount(g)) + '</b></span><button type="button" data-cpact="open">Edit</button></div>';
  } else if (c && c.on && c.status === 'active') {
    const id = 'T' + c.leaderId;
    const L = ctx.account(id);
    const no = L ? acctNo(L) : 'the leader';
    strip = '<div class="cp-note">' + ICON.copy + '<div><b>Follows ' + esc(no) + '</b><p>' + ((ctx.store.get().copy || {}).enabled === false ? 'For now only closes, cancels and TP / SL from ' + esc(L ? nameText(L) + ' (' + no + ')' : 'the leader') + ' are copied here, at ' + fmtScale(c.scale) + '. New positions aren\u2019t.' : 'Orders from ' + esc(L ? nameText(L) + ' (' + no + ')' : 'the leader') + ' are copied here at ' + fmtScale(c.scale) + ', by account size.') + ' This account keeps its own rules. You can still trade here; your own orders stay on this account and aren\u2019t copied back.</p>'
      + '<button type="button" data-cpact="unfollow">Stop Following</button></div></div>';
    warn = warning('Follows ' + esc(no) + '. This order stays on this account and can differ from the leader.');
    const lp = positionsOf(ctx, id, () => paintCopyTicket(root, ctx, order)).find((p) => p.market === order.market);
    if (opposesLeader(order, lp, order.own)) warn += warning(esc(hedgeText(no, order.market)));
  }
  put(root.querySelector('[data-cp="strip"]'), strip);
  put(root.querySelector('[data-cp="warn"]'), warn);
}

export async function copyTicketAct(ctx, name) {
  if (name === 'open') { if (ctx.openCopy) ctx.openCopy(); return; }
  const a = ctx.account();
  if (!a || !a.copy) return;
  const r = await attempt(() => ctx.engine.copyRemove(a.copy.group, a.id));
  if (r && r.ok === false) { ctx.toast({ title: 'Could Not Stop Following', body: r.message, tone: 'no' }); return; }
  await changed(ctx);
  ctx.toast({ title: 'Stopped Following', body: 'Open positions stay on ' + acctNo(a) + '. Copied pending orders are cancelled.' });
}
