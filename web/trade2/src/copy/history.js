/* The Copy column of Order History: what each follower did with a leader's order, or where a follower's order came from. */
import { esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { acctNo } from '../accounts/parts.js';
import { actionsOf, counts, countText, resultLine, laterNote } from './state.js';

/* rows opened by the trader (order ids) */
const open = new Set();
/* an order and the action that copied it are written within this long of each other */
const NEAR_MS = 15000;

export const hasCopyColumn = (ctx) => { const a = ctx.account(); return !!(a && a.copy); };
export function toggleCopyRow(id) { if (open.has(id)) open.delete(id); else open.add(id); }

/* the server names no order on an action yet, so they are matched by market, side, size and time */
function matches(o, x) {
  const d = x.detail || {};
  if (x.market !== o.market || (x.kind !== 'order' && x.kind !== 'close') || Math.abs(Date.parse(x.at) - o.createdAt) >= NEAR_MS) return false;
  if (d.side && d.side !== o.side) return false;
  return d.sz == null || !(o.size > 0) || Math.abs(+d.sz - o.size) <= o.size * 1e-6;
}
export function actionFor(ctx, o) {
  const a = ctx.account();
  const r = a && a.copy && actionsOf(a.copy.group);
  if (!r) return null;
  const far = (x) => Math.abs(Date.parse(x.at) - o.createdAt);
  return r.actions.filter((x) => matches(o, x)).sort((x, y) => far(x) - far(y))[0] || null;
}
/* the toast's link: opens the order that action copied */
export function openAction(ctx, orders, id) {
  for (const o of orders) { const x = actionFor(ctx, o); if (x && x.id === id) open.add(o.id); }
}

export function copyCell(ctx, o) {
  const a = ctx.account();
  const c = a && a.copy;
  if (!c) return '';
  const none = '<span class="mu">\u2014</span>';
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
