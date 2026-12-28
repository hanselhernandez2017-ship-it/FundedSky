/* What Flatten All sends, in an order that never takes a Stop Loss off a position that stays open. Only engine calls, no DOM and
   no imports (tools/qa/trade2_pro_tools.test.js). shell/flatten.js asks, calls this and shows the result.
     1. cancel the orders that could open or add to a position (all orders at once when there is no position)
     2. close every position at market
     3. cancel what is left (TP / SL, reduce-only exits), but not on a market whose position is still open or not confirmed */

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

/* -> { positions, closed, stillOpen: [{ market, message }], pending: [market], cancelled, ordersLeft, kept: bool, errors } */
export async function runFlatten(engine, accountId, { delay = 700 } = {}) {
  const [positions, orders] = await Promise.all([engine.getPositions(accountId), engine.getOpenOrders(accountId)]);
  const errors = [];
  const results = new Map();
  if (positions.length) {
    for (const o of orders.filter((x) => !isExit(x))) await attempt(() => engine.cancelOrder({ accountId, orderId: o.id }), errors);
    const r = await attempt(() => engine.closeAll({ accountId }), errors);
    for (const x of (r && r.results) || []) results.set(x.market, x);
  }
  /* the account is read again; a market the server says it closed may take a moment to leave the list */
  let left = positions.length ? await engine.getPositions(accountId) : [];
  for (let i = 0; i < 3 && left.some((p) => { const x = results.get(p.market); return x && x.ok !== false && !x.pending; }); i++) {
    await wait(delay);
    left = await engine.getPositions(accountId);
  }
  const pending = [...results.values()].filter((x) => x.pending).map((x) => x.market);
  const open = new Set(left.map((p) => p.market).concat(pending));
  let now = orders.length || positions.length ? await engine.getOpenOrders(accountId) : [];
  if (now.length) {
    if (!open.size) await attempt(() => engine.cancelAll({ accountId }), errors);
    else for (const m of [...new Set(now.map((o) => o.market))].filter((x) => !open.has(x))) await attempt(() => engine.cancelAll({ accountId, market: m }), errors);
    now = await engine.getOpenOrders(accountId);
    /* a slow read can still list what was just cancelled */
    for (let i = 0; i < 3 && now.some((o) => !open.has(o.market)); i++) {
      await wait(delay);
      now = await engine.getOpenOrders(accountId);
    }
  }
  const still = new Set(now.map((o) => o.id));
  const stillOpen = left.filter((p) => !pending.includes(p.market)).map((p) => { const x = results.get(p.market); return { market: p.market, message: x && x.ok === false ? x.message : '' }; });
  return {
    positions: positions.length,
    closed: positions.filter((p) => !open.has(p.market)).length,
    stillOpen,
    pending,
    cancelled: orders.filter((o) => !still.has(o.id)).length,
    ordersLeft: now.filter((o) => !open.has(o.market)).length,
    kept: now.some((o) => open.has(o.market) && isExit(o)),
    errors
  };
}
