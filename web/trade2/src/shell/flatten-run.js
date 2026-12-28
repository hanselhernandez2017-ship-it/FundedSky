/* What Close All sends, in an order that never takes a protective order off a position that stays open. Only engine calls, no
   DOM and no imports (tools/qa/trade2_pro_tools.test.js). shell/flatten.js asks, calls this and shows the result.
     1. cancel the orders that could open or add to a position (all orders at once when there is no position). Orders against
        a position (TP / SL, reduce-only, and plain stops or limits on the other side) stay until it is closed
     2. close every position at market
     3. cancel what is left, but not on a market whose position is still open or not confirmed
   Every read asks the server again (fresh), and the positions are read once more at the end.
   With `market`, only that market's positions and orders are read, closed and cancelled. */

const isExit = (o) => !!o.reduceOnly || !!o.wholePosition || o.type === 'take-profit' || o.type === 'stop-loss';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function attempt(fn, errors) {
  try {
    const r = await fn();
    if (r && r.ok === false && r.message) errors.push(r.message);
    return r;
  } catch (e) {
    errors.push('No connection.');
    return null;
  }
}

/* could this order open a position or add to one? */
const adds = (o, positions) => {
  if (isExit(o)) return false;
  const p = positions.find((x) => x.market === o.market);
  return !p || o.side === (p.side === 'long' ? 'buy' : 'sell');
};
const fresh = { fresh: true };

/* the engine as seen by a one-market run */
const only = (engine, market) => ({
  getPositions: async (id, o) => (await engine.getPositions(id, o)).filter((x) => x.market === market),
  getOpenOrders: async (id, o) => (await engine.getOpenOrders(id, o)).filter((x) => x.market === market),
  cancelOrder: (r) => engine.cancelOrder(r),
  cancelAll: (r) => engine.cancelAll({ ...r, market }),
  closeAll: async ({ accountId }) => { const r = await engine.closePosition({ accountId, market }); return { ok: r.ok !== false, results: [{ ...r, market }] }; }
});

/* -> { positions, closed, stillOpen: [{ market, message }], pending: [market], cancelled, ordersLeft, kept: bool, errors } */
export async function runFlatten(from, accountId, { delay = 700, market = '' } = {}) {
  const engine = market ? only(from, market) : from;
  const positions = await engine.getPositions(accountId, fresh);
  const orders = await engine.getOpenOrders(accountId, fresh);
  const errors = [];
  const results = new Map();
  if (positions.length) {
    for (const o of orders.filter((x) => adds(x, positions))) await attempt(() => engine.cancelOrder({ accountId, orderId: o.id }), errors);
    const r = await attempt(() => engine.closeAll({ accountId }), errors);
    for (const x of (r && r.results) || []) results.set(x.market, x);
  } else if (orders.length) await attempt(() => engine.cancelAll({ accountId }), errors);
  /* a market the server says it closed may take a moment to leave the list */
  let left = await engine.getPositions(accountId, fresh);
  for (let i = 0; i < 3 && left.some((p) => { const x = results.get(p.market); return x && x.ok !== false && !x.pending; }); i++) {
    await wait(delay);
    left = await engine.getPositions(accountId, fresh);
  }
  const pending = [...results.values()].filter((x) => x.pending).map((x) => x.market);
  let open = new Set(left.map((p) => p.market).concat(pending));
  let now = await engine.getOpenOrders(accountId, fresh);
  if (positions.length && now.length) {
    if (!open.size) await attempt(() => engine.cancelAll({ accountId }), errors);
    else for (const m of [...new Set(now.map((o) => o.market))].filter((x) => !open.has(x))) await attempt(() => engine.cancelAll({ accountId, market: m }), errors);
    now = await engine.getOpenOrders(accountId, fresh);
  }
  /* a slow read can still list what was just cancelled */
  for (let i = 0; i < 3 && now.some((o) => !open.has(o.market)); i++) {
    await wait(delay);
    now = await engine.getOpenOrders(accountId, fresh);
  }
  /* an order can fill before its cancel arrives: what is open now is what gets reported */
  left = await engine.getPositions(accountId, fresh);
  open = new Set(left.map((p) => p.market).concat(pending));
  const all = new Set(positions.map((p) => p.market).concat([...open]));
  const still = new Set(now.map((o) => o.id));
  const stillOpen = left.filter((p) => !pending.includes(p.market)).map((p) => { const x = results.get(p.market); return { market: p.market, message: x && x.ok === false ? x.message : '' }; });
  return {
    positions: all.size,
    closed: [...all].filter((m) => !open.has(m)).length,
    stillOpen,
    pending,
    cancelled: orders.filter((o) => !still.has(o.id)).length,
    ordersLeft: now.filter((o) => !open.has(o.market)).length,
    kept: now.some((o) => open.has(o.market) && !adds(o, left)),
    errors
  };
}
