// FundedSky Trade: the trader's Risk Settings API (personal risk controls, server/trade/personal.js). Mounted by api.js mount().
// Every route takes acct like the other account routes (Practice by default; another trader's id is a 404). Changes are POSTs,
// so the CSRF origin check applies; each runs in the engine under the account's row lock and is audited there.
//   GET  /api/trade/personal?acct=           -> { personal }                       (engine (PTE) accounts: { personal: { available: false } })
//   POST /api/trade/personal                 { acct, lossLimit?, profitLock?, maxTrades? }  number sets, null removes, missing keeps.
//                                            Stricter applies at once; looser or removed applies at the next 00:00 UTC.
//                                            -> { changes: [{ field, from, to, when: 'now' | 'next_day' | 'cancelled' }], hit, personal }
//   POST /api/trade/personal/cancel          { acct, field? }  cancel a pending loosening (all when no field)
//   POST /api/trade/personal/lock            { acct, duration: '1h' | '4h' | 'day', closePositions?, confirm: 'LOCK' }  Lock Me Out
// No route can shorten or end a lock: only staff can, for a platform error (adminapi.js POST /api/admin/trade/personal/:id/release).
'use strict';

const { bad } = require('../util');
const NA = { available: false, why: 'Risk Settings are not available on this account yet.' };

function mount(app, { h, limit, acctOf, ENG, isPte, bodyOf }) {
  const W = limit(20, 10000, 'trade-personal');
  const refusePte = (a) => { if (isPte(a)) bad(NA.why, 409); };
  app.get('/api/trade/personal', h(async (req, res) => { res.set('Cache-Control', 'no-store'); const a = await acctOf(req); if (isPte(a)) return { personal: NA };
    const st = await ENG().state(a.id); return { personal: st ? st.acct.personal : NA }; }));
  app.post('/api/trade/personal', W, h(async (req) => { const a = await acctOf(req); refusePte(a); const b = bodyOf(req);
    const input = {}; for (const k of ['lossLimit', 'profitLock', 'maxTrades']) if (Object.prototype.hasOwnProperty.call(b, k)) input[k] = b[k];
    return ENG().personal.set(a.id, input, req.user.id); }));
  app.post('/api/trade/personal/cancel', W, h(async (req) => { const a = await acctOf(req); refusePte(a); const b = bodyOf(req); return ENG().personal.cancelPending(a.id, typeof b.field === 'string' ? b.field : null, req.user.id); }));
  app.post('/api/trade/personal/lock', W, h(async (req) => { const a = await acctOf(req); refusePte(a); const b = bodyOf(req); return ENG().personal.lockMeOut(a.id, { duration: b.duration, closePositions: b.closePositions === true, confirm: b.confirm }, req.user.id); }));
}

module.exports = { mount, NA };
