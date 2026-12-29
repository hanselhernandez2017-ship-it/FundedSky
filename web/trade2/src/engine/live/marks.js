/* The account state moved to newer marks, between the server's own states (the stream's `marks` event: { market: mark } for the
   markets the streamed account holds, at most 10 times a second, the mark the server's own figures use).

   remark(st, marks) -> a new state (the same shape as server/trade/engine.js state()) with each held position's mark, unrealized P&L,
   value, margin, maintenance, ROE and liquidation price, the account's P&L, equity, margin used, free margin, maintenance, leverage
   and health, the rule figures (left, used, progress) and the Risk Settings figures (today, lossLeft, profitLeft) worked out at
   those marks. st itself when no mark moved. Pure: nothing here fetches.

   The formulas are the server's, line for line, so the screen moves with the price and the next server state agrees with it:
     positions and totals    server/trade/engine.js summary() (our engine) and server/pte/tradeapi.js remark() / totals() (engine
                             accounts): u = sz x (mark - entry), value = |sz| x mark, margin = value / lev, maintenance = value x mmr,
                             liquidation from equity less the total maintenance. Equity keeps the server's own difference from P&L
                             (balance on our engine; the engine's funding and fees on an engine account): equity = equity0 - upnl0 + upnl.
     rule figures            server/rules.js perpsCheck() and engine.js rulesView(): the lines (floors) are the server's and never
                             move with the price here; left = equity - floor, used = limit - left, target left = line - equity.
     Risk Settings           server/trade/personal.js viewOf(): today = equity - base.
   tools/qa/trade_live_marks.test.js checks this file against the server's own functions. Nothing here decides anything: a breach,
   a liquidation or a lock is the server's, and its next state replaces this one. */

const r6 = (x) => Math.round(x * 1e6) / 1e6;
const r2 = (x) => Math.round(x * 100) / 100;
const num = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);

/* the rule view (engine.js rulesView shape) at equity eq */
function rulesAt(R, eq) {
  if (!R || typeof R !== 'object') return R;
  const out = Object.assign({}, R);
  const used = (lim, left) => (lim != null && left != null ? r2(Math.max(0, lim - left)) : null);
  if (R.dailyLoss && num(R.dailyLoss.floor) != null) {
    const left = r2(eq - num(R.dailyLoss.floor));
    out.dailyLoss = Object.assign({}, R.dailyLoss, { left, used: used(num(R.dailyLoss.limit), left) });
  }
  if (R.maxLoss && num(R.maxLoss.floor) != null) {
    const left = r2(eq - num(R.maxLoss.floor));
    out.maxLoss = Object.assign({}, R.maxLoss, { left, used: used(num(R.maxLoss.limit), left) });
  }
  /* a target measured on the closed balance (engine accounts, basis 'closed') does not move with the price: only what is left at
     today's prices (equityLeft) does */
  if (R.profitTarget && num(R.profitTarget.line) != null && R.profitTarget.basis === 'closed') {
    out.profitTarget = Object.assign({}, R.profitTarget, { equityLeft: r2(Math.max(0, num(R.profitTarget.line) - eq)) });
  } else if (R.profitTarget && num(R.profitTarget.line) != null) {
    const left = r2(Math.max(0, num(R.profitTarget.line) - eq));
    const tg = num(R.profitTarget.target);
    out.profitTarget = Object.assign({}, R.profitTarget, { left, progress: tg != null ? r2(Math.max(0, Math.min(tg, tg - left))) : null });
  }
  return out;
}

/* perpsCheck's left ({ daily, max, target }) from its lines at equity eq; closed: the target is on the closed balance (kept as sent) */
function leftAt(lines, left, eq, closed) {
  if (!lines || typeof lines !== 'object') return left;
  const L = (k) => num(lines[k]);
  return {
    daily: L('daily') != null ? r2(eq - L('daily')) : null,
    max: L('max') != null ? r2(eq - L('max')) : null,
    target: closed ? (left ? left.target : null) : L('target') != null ? r2(Math.max(0, L('target') - eq)) : null
  };
}

/* Risk Settings (personal.js viewOf) at equity eq */
function personalAt(P, eq) {
  if (!P || !P.available || num(P.base) == null) return P;
  const today = r2(eq - num(P.base));
  return Object.assign({}, P, {
    today,
    lossLeft: num(P.lossLimit) != null ? r2(num(P.lossLimit) + today) : null,
    profitLeft: num(P.profitLock) != null ? r2(num(P.profitLock) - today) : null
  });
}

export function remark(st, marks) {
  const S = st && st.sum;
  const ps = S && Array.isArray(S.positions) ? S.positions : [];
  if (!ps.length || !marks) return st;
  let moved = false;
  const pos = ps.map((p) => {
    const mk = num(marks[p.market]);
    if (!(mk > 0) || mk === p.mark) return Object.assign({}, p);
    moved = true;
    const n = Math.abs(p.sz) * mk;
    const u = p.sz * (mk - p.entry);
    return Object.assign({}, p, { mark: mk, upnl: r6(u), notional: r6(n), margin: r6(n / p.lev), roe: n ? r6(u / (n / p.lev)) : 0, maint: r6(n * p.mmr) });
  });
  if (!moved) return st;
  const upnl = pos.reduce((t, p) => t + p.upnl, 0);
  const equity = S.equity - S.upnl + upnl;
  let used = 0, maint = 0, ntl = 0;
  for (const p of pos) { used += p.margin; maint += p.maint; ntl += p.notional; }
  for (const p of pos) {
    const others = equity - maint;
    let liq = null;
    if (p.sz > 0) liq = p.mark - others / (p.sz * (1 - p.mmr));
    else if (p.sz < 0) liq = p.mark + others / (-p.sz * (1 + p.mmr));
    p.liqPx = liq != null && liq > 0 && Number.isFinite(liq) ? liq : null;
  }
  const reserved = num(S.reserved) || 0;
  const health = equity > 0 ? Math.max(0, Math.min(1, 1 - maint / equity)) : 0;
  const sum = Object.assign({}, S, {
    upnl: r6(upnl), equity: r6(equity), used: r6(used), maint: r6(maint), free: r6(equity - used - reserved), notional: r6(ntl),
    lev: equity > 0 ? r6(ntl / equity) : 0, health: r6(health), positions: pos
  });
  const A = st.acct || {};
  const eq = sum.equity;
  const acct = Object.assign({}, A);
  if (A.rules) acct.rules = rulesAt(A.rules, eq);
  if (A.lines && A.left) acct.left = leftAt(A.lines, A.left, eq, !!(A.rules && A.rules.profitTarget && A.rules.profitTarget.basis === 'closed'));
  if (A.personal) acct.personal = personalAt(A.personal, eq);
  return Object.assign({}, st, { sum, acct });
}
