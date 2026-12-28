/* What the "cancel orders" hotkey cancels (shell/trade-keys.js): the market's own orders, never the position's Take Profit, Stop
   Loss or take profit levels, one cancelOrder each (cancelAll would take those too). Only engine calls, no DOM and no imports
   (tools/qa/trade2_pro_tools.test.js). noCancel: an order the engine cannot drop on its own. */

export const hotCancellable = (orders, market) => orders.filter((o) => o.market === market && !o.wholePosition && !o.leg && !o.noCancel);

/* -> { ok: true, cancelled, pending, results: [{ ok: false, message }] (each message once) } */
export async function runCancel(engine, accountId, list) {
  let cancelled = 0;
  let pending = false;
  const errors = new Set();
  for (const o of list) {
    try {
      const r = await engine.cancelOrder({ accountId, orderId: o.id });
      if (r && r.ok === false) errors.add(r.message || 'That order could not be cancelled.');
      else if (r && r.pending) pending = true;
      else cancelled++;
    } catch (e) {
      errors.add('No connection. Check your positions and open orders before trying again.');
    }
  }
  return { ok: true, cancelled, pending, results: [...errors].map((message) => ({ ok: false, message })) };
}
