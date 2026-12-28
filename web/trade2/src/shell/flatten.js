/* Close All: cancel every open order and close every position on the account on screen. The ⋯ menu, the positions panel and
   the hotkey all come here. It always asks first, One-Click or not. It is an emergency control, so reconnecting prices do not
   stop it: the server refuses a close it cannot price, and the result says so. The confirm can narrow it to the market on
   screen. The sending order is in flatten-run.js. */

import { esc, on } from '../core/dom.js';
import { size as fmtSize, pairName } from '../core/format.js';
import { landState } from './land.js';
import { runFlatten } from './flatten-run.js';

let busy = false;

const many = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const say = (ctx, title, body, tone = '') => ctx.toast({ title, body, tone, key: 'closeall', ms: tone === 'ok' || !tone ? 5000 : 10000 });

function summary(ctx, r) {
  if (r.stillOpen.length) {
    const list = r.stillOpen.map((x) => pairName(x.market) + (x.message ? ' (' + x.message.replace(/\.$/, '') + ')' : '')).join(', ');
    const why = !r.stillOpen.some((x) => x.message) && r.errors[0] ? ' ' + r.errors[0] : '';
    say(ctx, 'Close All Not Finished', 'Closed ' + r.closed + ' of ' + many(r.positions, 'position') + ' and cancelled ' + many(r.cancelled, 'order') + '. Still open: ' + list + '.' + why + (r.kept ? ' Stop and exit orders on open positions were kept.' : '') + ' Check Positions and Open Orders.', 'no');
  } else if (r.pending.length) {
    say(ctx, 'Close All Not Confirmed', 'The trading engine has not confirmed closing ' + r.pending.map(pairName).join(', ') + ' yet. Check Positions and Open Orders before trying again.', 'wa');
  } else if (r.ordersLeft) {
    say(ctx, 'Close All Not Finished', many(r.ordersLeft, 'order') + (r.ordersLeft === 1 ? ' is' : ' are') + ' still open. ' + (r.errors[0] || '') + ' Check Open Orders.', 'no');
  } else {
    const did = [r.closed ? 'Closed ' + many(r.closed, 'position') : '', r.cancelled ? (r.closed ? 'cancelled ' : 'Cancelled ') + many(r.cancelled, 'order') : ''].filter(Boolean).join(' and ');
    say(ctx, 'Close All Done', (did || 'Nothing was left to close') + '.', 'ok');
  }
}

async function run(ctx, accountId, market) {
  if (busy) return;
  if (ctx.store.get().accountId !== accountId) { say(ctx, 'Nothing Sent', 'The account changed. Press Close All again on the account you want.', 'wa'); return; }
  busy = true;
  say(ctx, 'Closing All', 'Cancelling orders and closing positions.');
  try {
    summary(ctx, await runFlatten(ctx.engine, accountId, { market }));
  } catch (e) {
    console.warn(e);
    say(ctx, 'No Connection', 'Check your positions and open orders before trying again.', 'no');
  }
  busy = false;
}

/* the confirm's text for what is listed; market '' = all markets */
function words(ctx, a, positions, orders) {
  return (market) => {
    const P = market ? positions.filter((p) => p.market === market) : positions;
    const O = market ? orders.filter((o) => o.market === market) : orders;
    const rows = P.map((p) => '<div class="t2-hk"><span>' + esc(pairName(p.market)) + (p.side === 'long' ? ' Long' : ' Short') + '</span><b class="num">' + fmtSize(p.size, ctx.market(p.market)) + '</b></div>').join('');
    const exits = O.some((o) => o.type === 'take-profit' || o.type === 'stop-loss');
    const what = [O.length ? 'cancels ' + many(O.length, 'open order') + (exits ? ' (including Take Profit and Stop Loss)' : '') : '', P.length ? 'closes ' + many(P.length, 'position') + ' at market' : ''].filter(Boolean).join(' and ');
    return 'This ' + what + '. Account: <b>' + esc(a.label) + '</b>, ' + (market ? esc(pairName(market)) + ' only.' : 'all markets.') + (P.length ? ' Positions close at market prices, which can move before they fill.' : '') + rows;
  };
}

/* onlyThis: start with "This Market Only" ticked (the positions table is filtered to it) */
export async function flattenAll(ctx, { onlyThis = false } = {}) {
  if (busy) return;
  if (!ctx.store.get().session.signedIn) { say(ctx, 'Sign In To Trade', 'Sign in to use Close All.', 'wa'); return; }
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
  if (!positions.length && !orders.length) { say(ctx, 'Nothing To Close', 'You have no open positions or orders on this account.'); return; }
  /* only an account that can no longer trade stops it here (close only and payout review still allow closing) */
  if (['breached', 'passed', 'halted'].includes(a.status)) { const st = landState(ctx, null, null); say(ctx, st.text, st.why, 'wa'); return; }
  /* narrowing to the market on screen is only offered when it would leave something else alone */
  const here = ctx.store.get().market;
  const all = positions.concat(orders);
  const canNarrow = all.some((x) => x.market === here) && all.some((x) => x.market !== here);
  let market = canNarrow && onlyThis ? here : '';
  const body = words(ctx, a, positions, orders);
  ctx.sheet({
    title: 'Close All?',
    mount: (el, c, o) => {
      el.innerHTML = '<div class="t2-confirm">' + (canNarrow ? '<label class="tb-check t2-only"><input type="checkbox" data-market' + (market ? ' checked' : '') + '>' + esc(pairName(here)) + ' Only</label>' : '')
        + '<div class="t2-cbody" data-body>' + body(market) + '</div><div class="t2-cbtn"><button class="btn" data-no>Cancel</button><button class="btn sell" data-yes autofocus>Close All</button></div></div>';
      const offs = [
        on(el, 'change', '[data-market]', (e, box) => { market = box.checked ? here : ''; el.querySelector('[data-body]').innerHTML = body(market); }),
        on(el, 'click', '[data-no]', () => o.close()),
        on(el, 'click', '[data-yes]', () => { o.close(); run(ctx, a.id, market); })
      ];
      return () => offs.forEach((f) => f());
    }
  });
}
