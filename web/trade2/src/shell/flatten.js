/* Flatten All: cancel every open order and close every position on the account on screen. The ⋯ menu, the positions panel and
   the hotkey all come here. It always asks first, One-Click or not, like Close All. It is an emergency control, so
   reconnecting prices do not stop it: the server refuses a close it cannot price, and the result says so. The sending order is
   in flatten-run.js. */

import { esc } from '../core/dom.js';
import { size as fmtSize, pairName } from '../core/format.js';
import { landState } from './land.js';
import { runFlatten } from './flatten-run.js';

let busy = false;

const many = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const say = (ctx, title, body, tone = '') => ctx.toast({ title, body, tone, key: 'flatten', ms: tone === 'ok' || !tone ? 5000 : 10000 });

function summary(ctx, r) {
  if (r.stillOpen.length) {
    const list = r.stillOpen.map((x) => pairName(x.market) + (x.message ? ' (' + x.message.replace(/\.$/, '') + ')' : '')).join(', ');
    const why = !r.stillOpen.some((x) => x.message) && r.errors[0] ? ' ' + r.errors[0] : '';
    say(ctx, 'Flatten All Not Finished', 'Closed ' + r.closed + ' of ' + many(r.positions, 'position') + ' and cancelled ' + many(r.cancelled, 'order') + '. Still open: ' + list + '.' + why + (r.kept ? ' Stop and exit orders on open positions were kept.' : '') + ' Check Positions and Open Orders.', 'no');
  } else if (r.pending.length) {
    say(ctx, 'Flatten All Not Confirmed', 'The trading engine has not confirmed closing ' + r.pending.map(pairName).join(', ') + ' yet. Check Positions and Open Orders before trying again.', 'wa');
  } else if (r.ordersLeft) {
    say(ctx, 'Flatten All Not Finished', many(r.ordersLeft, 'order') + (r.ordersLeft === 1 ? ' is' : ' are') + ' still open. ' + (r.errors[0] || '') + ' Check Open Orders.', 'no');
  } else {
    const did = [r.closed ? 'Closed ' + many(r.closed, 'position') : '', r.cancelled ? (r.closed ? 'cancelled ' : 'Cancelled ') + many(r.cancelled, 'order') : ''].filter(Boolean).join(' and ');
    say(ctx, 'All Flat', (did || 'Nothing was left to close') + '.', 'ok');
  }
}

async function run(ctx, accountId) {
  if (busy) return;
  if (ctx.store.get().accountId !== accountId) { say(ctx, 'Nothing Sent', 'The account changed. Press Flatten All again on the account you want.', 'wa'); return; }
  busy = true;
  say(ctx, 'Flattening', 'Cancelling orders and closing positions.');
  try {
    summary(ctx, await runFlatten(ctx.engine, accountId));
  } catch (e) {
    console.warn(e);
    say(ctx, 'No Connection', 'Check your positions and open orders before trying again.', 'no');
  }
  busy = false;
}

export async function flattenAll(ctx) {
  if (busy) return;
  if (!ctx.store.get().session.signedIn) { say(ctx, 'Sign In To Trade', 'Sign in to use Flatten All.', 'wa'); return; }
  const a = ctx.account();
  if (!a) return;
  let positions;
  let orders;
  try {
    [positions, orders] = await Promise.all([ctx.engine.getPositions(a.id), ctx.engine.getOpenOrders(a.id)]);
  } catch (e) {
    say(ctx, 'No Connection', 'Check your positions and open orders before trying again.', 'no');
    return;
  }
  if (ctx.store.get().accountId !== a.id) return;
  if (!positions.length && !orders.length) { say(ctx, 'Nothing To Flatten', 'You have no open positions or orders on this account.'); return; }
  /* only an account that can no longer trade stops it here (close only and payout review still allow closing) */
  if (['breached', 'passed', 'halted'].includes(a.status)) { const st = landState(ctx, null, null); say(ctx, st.text, st.why, 'wa'); return; }
  const rows = positions.map((p) => '<div class="t2-hk"><span>' + esc(pairName(p.market)) + (p.side === 'long' ? ' Long' : ' Short') + '</span><b class="num">' + fmtSize(p.size, ctx.market(p.market)) + '</b></div>').join('');
  const exits = orders.some((o) => o.type === 'take-profit' || o.type === 'stop-loss');
  const what = [orders.length ? 'cancels ' + many(orders.length, 'open order') + (exits ? ' (including Take Profit and Stop Loss)' : '') : '', positions.length ? 'closes ' + many(positions.length, 'position') + ' at market' : ''].filter(Boolean).join(' and ');
  ctx.confirm({
    title: 'Flatten All?',
    body: 'This ' + what + '. Account: <b>' + esc(a.label) + '</b>, all markets.' + (positions.length ? ' Positions close at market prices, which can move before they fill.' : '') + rows,
    yes: 'Flatten All', no: 'Cancel', tone: 'no',
    onYes: () => run(ctx, a.id)
  });
}
