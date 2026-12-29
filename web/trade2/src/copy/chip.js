/* The chip beside the account selector (desktop) and under the account bar (phone); it opens Copy Trading. */
import { ICON } from '../core/icons.js';
import { esc } from '../core/dom.js';
import { acctNo } from '../accounts/parts.js';
import { groupFor, onCount } from './state.js';

export function mountChip(el, ctx, opts) {
  el.classList.add('cp-chipslot');
  if (opts.variant === 'phone') el.classList.add('ph');
  let html = null;
  const paint = () => {
    const a = ctx.account();
    const c = a && a.copy;
    let next = '';
    let cls = '';
    let icon = ICON.copy;
    const limited = (ctx.store.get().copy || {}).enabled === false;
    if (c && c.status === 'paused' && (c.role === 'leader' || c.on)) { next = 'Copying Paused'; cls = 'wa'; icon = ICON.pause; }
    /* the launch switch is off for this trader: closes still copy, new positions don't (panel.js says so in full) */
    else if (c && limited && (c.role === 'leader' || c.on)) { next = 'Copying Limited'; cls = 'wa'; }
    else if (c && c.role === 'leader') { const g = groupFor(ctx, a); if (g) { const n = onCount(g); next = 'Copying To ' + n + (n === 1 ? ' Account' : ' Accounts'); cls = 'sk'; } }
    else if (c && c.on) { const L = ctx.account('T' + c.leaderId); next = 'Follows ' + (L ? acctNo(L) : 'Leader'); }
    const out = next ? '<button type="button" class="cp-chip ' + cls + '" aria-haspopup="dialog" title="' + esc(next) + '" aria-label="Copy Trading: ' + esc(next) + '">' + icon + '<span>' + esc(next) + '</span>' + ICON.chev + '</button>' : '';
    if (out === html) return;
    html = out;
    el.innerHTML = out;
    el.hidden = !out;
  };
  paint();
  const off = ctx.store.watch(['accounts', 'accountId', 'copy'], paint);
  const click = () => { if (ctx.openCopy) ctx.openCopy(); };
  el.addEventListener('click', click);
  return () => { off(); el.removeEventListener('click', click); };
}
