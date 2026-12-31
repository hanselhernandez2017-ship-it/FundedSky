// SkyX: the trader's Risk Settings API (personal risk controls, server/trade/personal.js; engine accounts server/pte/personal.js). Mounted by api.js mount().
// Every route takes acct like the other account routes (Practice by default; another trader's id is a 404). Changes are POSTs,
// so the CSRF origin check applies; each runs in the engine under the account's row lock and is audited there.
//   GET  /api/trade/personal?acct=           -> { personal }                       (engine (PTE) accounts: the engine's confirmed set)
//   POST /api/trade/personal                 { acct, lossLimit?, profitLock?, maxTrades? }  number sets, null removes, missing keeps.
//                                            Stricter applies at once; looser or removed applies at the next 00:00 UTC.
//                                            -> { changes: [{ field, from, to, when: 'now' | 'next_day' | 'cancelled' }], hit, personal }
//   POST /api/trade/personal/cancel          { acct, field? }  cancel a pending loosening (all when no field)
//   POST /api/trade/personal/lock            { acct, duration: '1h' | '4h' | 'day', closePositions?, confirm: 'LOCK' }  Lock Me Out
// No route can shorten or end a lock: only staff can, for a platform error (adminapi.js POST /api/admin/trade/personal/:id/release).
'use strict';

const { bad } = require('../util');
const NA = { available: false, why: 'Risk Settings are not available on this account.' };

function mount(app, { h, limit, acctOf, ENG, isPte, bodyOf, PTE }) {
  const W = limit(20, 10000, 'trade-personal');
  const PP = () => require('../pte/personal');
  // the account's engine state: the figures the firm caps and today's numbers come from
  const ctxOf = async (a) => {
    const st = await PTE().state(a); const A = st.acct; const s = st.sum; const p = A.personal || {};
    return { st, ctx: { kind: a.kind, sod: p.base, equity: s.equity, balance: s.balance, positions: s.positions.length, dll: (a.rules || {}).dll, maxLine: (A.lines || {}).max, dayStartEquity: A.dayStartEquity } };
  };
  const onPte = async (a, fn) => { if (!a.ext_id || a.status === 'provisioning') bad(NA.why, 409); try { return await fn(await ctxOf(a)); } finally { PTE().touch(a.id); } };
  // once the engine holds a Lock Me Out: cancel what would open or add, and close the positions when the trader asked
  const tidy = (a, st) => async (close) => {
    const out = { cancelled: 0, closed: 0, left: 0 };
    const now = await PTE().state(a).catch(() => st);
    for (const o of now.orders.filter((x) => x.status === 'open' && !x.reduceOnly)) { try { await PTE().cancel(a, o.id); out.cancelled++; } catch (e) { /* already gone */ } }
    if (close) for (const p of now.sum.positions) { try { await PTE().closePosition(a, { cid: 'risk-' + require('crypto').randomBytes(10).toString('hex'), market: p.market }); out.closed++; } catch (e) { out.left++; } }
    return out;
  };
  app.get('/api/trade/personal', h(async (req, res) => { res.set('Cache-Control', 'no-store'); const a = await acctOf(req); if (isPte(a)) { const s = await PTE().state(a); return { personal: s.acct.personal || NA }; }
    const st = await ENG().state(a.id); return { personal: st ? st.acct.personal : NA }; }));
  app.post('/api/trade/personal', W, h(async (req) => { const a = await acctOf(req); const b = bodyOf(req);
    const input = {}; for (const k of ['lossLimit', 'profitLock', 'maxTrades']) if (Object.prototype.hasOwnProperty.call(b, k)) input[k] = b[k];
    if (isPte(a)) return onPte(a, ({ ctx }) => PP().set(a, input, ctx, req.user.id));
    return ENG().personal.set(a.id, input, req.user.id); }));
  app.post('/api/trade/personal/cancel', W, h(async (req) => { const a = await acctOf(req); const b = bodyOf(req); const f = typeof b.field === 'string' ? b.field : null; if (isPte(a)) return onPte(a, ({ ctx }) => PP().cancelPending(a, f, ctx, req.user.id)); return ENG().personal.cancelPending(a.id, f, req.user.id); }));
  app.post('/api/trade/personal/lock', W, h(async (req) => { const a = await acctOf(req); const b = bodyOf(req); const input = { duration: b.duration, closePositions: b.closePositions === true, confirm: b.confirm };
    if (isPte(a)) return onPte(a, ({ st, ctx }) => PP().lockMeOut(a, input, ctx, req.user.id, tidy(a, st)));
    return ENG().personal.lockMeOut(a.id, input, req.user.id); }));
}

module.exports = { mount, NA };
