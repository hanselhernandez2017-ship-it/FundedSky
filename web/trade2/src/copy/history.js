/* The Copy column of Order History: what each follower did with a leader's order, or where a follower's order came from. */
import { esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { acctNo } from '../accounts/parts.js';
import { actionsOf, loadActivity, counts, countText, resultLine, laterNote } from './state.js';

/* rows opened by the trader (order ids) */
const open = new Set();
/* an order and the action that copied it are written within this long of each other */
const NEAR_MS = 15000;

/* stopped groups whose activity is being read */
const asked = new Set();
const numOf = (a) => +String(a.id).replace(/^T/, '');
const endedOf = (ctx, a) => ((ctx.store.get().copy || {}).ended || []).filter((g) => (g.leader && g.leader.acct === numOf(a)) || g.followers.some((f) => f.acct === numOf(a)));

export const hasCopyColumn = (ctx) => { const a = ctx.account(); return !!(a && (a.copy || endedOf(ctx, a).length)); };
/* the group the account was in when the order was made: the current one, else a stopped one: { id, role, leaderId } or null */
function groupAt(ctx, o) {
  const a = ctx.account();
  if (!a) return null;
  if (a.copy) {
    const now = ((ctx.store.get().copy || {}).groups || []).find((g) => g.id === a.copy.group);
    if (!now || !now.createdAt || o.createdAt >= Date.parse(now.createdAt) - 1000) return { id: a.copy.group, role: a.copy.role, leaderId: a.copy.leaderId };
  }
  const g = endedOf(ctx, a).find((x) => o.createdAt >= Date.parse(x.createdAt) - 1000 && o.createdAt <= Date.parse(x.endedAt) + NEAR_MS);
  if (!g) return null;
  return { id: g.id, ended: true, role: g.leader && g.leader.acct === numOf(a) ? 'leader' : 'follower', leaderId: g.leader ? g.leader.acct : null };
}
export function toggleCopyRow(id) { if (open.has(id)) open.delete(id); else open.add(id); }

/* by the leader's order the action copied (its id, else the client id); an action that names neither is matched by market, side,
   size and time */
function matches(o, x) {
  const d = x.detail || {};
  if (x.market !== o.market || Math.abs(Date.parse(x.at) - o.createdAt) >= NEAR_MS) return false;
  if (d.side && d.side !== o.side) return false;
  return d.sz == null || !(o.size > 0) || Math.abs(+d.sz - o.size) <= o.size * 1e-6;
}
export function actionFor(ctx, o) {
  const g = groupAt(ctx, o);
  if (!g || g.role !== 'leader') return null;
  const r = actionsOf(g.id);
  if (!r) {
    if (g.ended && !asked.has(g.id)) { asked.add(g.id); loadActivity(ctx, g.id).then((x) => { if (!x) asked.delete(g.id); }); }
    return null;
  }
  const orders = r.actions.filter((x) => x.kind === 'order' || x.kind === 'close');
  const named = orders.find((x) => (x.leaderOrderId && String(x.leaderOrderId) === String(o.id)) || (x.leaderCid && x.leaderCid === o.clientId));
  if (named) return named;
  const far = (x) => Math.abs(Date.parse(x.at) - o.createdAt);
  return orders.filter((x) => !x.leaderOrderId && !x.leaderCid && matches(o, x)).sort((x, y) => far(x) - far(y))[0] || null;
}
/* the toast's link: opens the order that action copied */
export function openAction(ctx, orders, id) {
  for (const o of orders) { const x = actionFor(ctx, o); if (x && x.id === id) open.add(o.id); }
}

export function copyCell(ctx, o) {
  if (!hasCopyColumn(ctx)) return '';
  const none = '<span class="mu">\u2014</span>';
  const c = groupAt(ctx, o);
  if (!c) return none;
  if (c.role === 'follower') {
    if (!/^cp_/.test(o.clientId || '')) return none;
    const L = ctx.account('T' + c.leaderId);
    return '<span class="pill cp-pill line">Copied From ' + esc(L ? acctNo(L) : 'Leader') + '</span>';
  }
  const x = actionFor(ctx, o);
  if (!x) return none;
  const n = counts(x);
  if (x.state !== 'done') return '<span class="pill cp-pill line">Sending Copies</span>';
  if (!n.copied && !n.partly && !n.missed) return '<span class="mu">Nothing To Copy</span>';
  const isOpen = open.has(o.id);
  const note = isOpen ? laterNote(ctx, x) : '';
  return '<span class="cp-res"><button type="button" class="cp-resb" data-act="copyres" aria-expanded="' + isOpen + '"><span class="pill ' + (n.missed || n.partly ? 'wa' : 'ok') + '">' + countText(n) + '</span>' + ICON.chev + '</button>'
    + (isOpen ? '<ul class="t2-tlines">' + x.results.map((r) => resultLine(ctx, x, r)).map((l) => '<li class="' + l.tone + '"><i aria-hidden="true"></i><span class="num">' + esc(l.name) + '</span><span>' + (l.label ? '<b class="cp-why-pill">' + esc(l.label) + '</b>' : '') + esc(l.text) + '</span></li>').join('') + '</ul>' + (note ? '<span class="cp-note2">' + esc(note) + '</span>' : '') : '') + '</span>';
}
