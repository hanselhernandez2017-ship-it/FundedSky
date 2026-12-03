// Risk > Fund (Platforms > Funded Handoff): never opens a funded account past an unsigned agreement or an unpaid activation fee.
// Puts a $149 activation fee on Essential 50K in the LANE catalog for the run and puts the old fee back at the end (then waits out the server's 15-second catalog cache).
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
const appr = (tok, key) => A(tok, 'POST', `/approvals/${encodeURIComponent(key)}/approve`, {});
(async () => {
  const S = L.suite('11_fund'); const rec = S.rec;
  const setFee = (n) => sql("UPDATE catalog SET data = jsonb_set(data, '{plans}', (SELECT jsonb_agg(CASE WHEN p->>'id'='essential' THEN jsonb_set(p, '{sizes}', (SELECT jsonb_agg(CASE WHEN (z->>'size')='50000' THEN z || jsonb_build_object('activation', $1::int) ELSE z END) FROM jsonb_array_elements(p->'sizes') z)) ELSE p END) FROM jsonb_array_elements(data->'plans') p)) WHERE id=1", [n]);
  const was = Number((await one("SELECT z->>'activation' a FROM catalog, jsonb_array_elements(data->'plans') p, jsonb_array_elements(p->'sizes') z WHERE id=1 AND p->>'id'='essential' AND (z->>'size')='50000'") || {}).a) || 0;
  try {
  // a fee on Essential 50K in this lane's catalog only (every live plan has $0 today)
  await setFee(149);
  await L.wait(16000);
  const t = await L.mkTrader('rfund', { kyc: 'verified' });
  const kid = (id) => one('SELECT * FROM accounts WHERE parent_id=$1', [id]);
  const bell = (re, since) => one('SELECT 1 FROM notifications WHERE user_id=$1 AND title ~* $2 AND id>$3', [t.id, re, since || 0]);
  const mail = (tpl, since) => one('SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template=$3', [since, t.id, tpl]);
  const pass = async (id) => { let r = await A(TOK.risk, 'POST', `/accounts/${id}/advance`, { reason: 'riskfund test' });
    if ((await one('SELECT phase FROM accounts WHERE id=$1', [id])).phase !== 'passed') { r = await appr(TOK.admin, 'advance:' + id); if (r.status !== 200) console.log('approve', r.status, r.text); }
    return (await one('SELECT phase FROM accounts WHERE id=$1', [id])).phase === 'passed'; };

  // ---- A. plan with an activation fee
  const b = await L.buy(t.tok, [{ plan: 'essential', size: 50000, platform: 'Tradovate', addons: [], qty: 1 }, { plan: 'prime', size: 50000, platform: 'Tradovate', addons: [], qty: 5 }]);
  const [F1] = b.accounts.filter((x) => /50K/.test(x)); const fees = await sql('SELECT id, plan, fees FROM accounts WHERE id = ANY($1)', [b.accounts]);
  const EF = (fees.find((x) => x.plan === 'essential') || {}).id; const PR = fees.filter((x) => x.plan === 'prime').map((x) => x.id);
  rec('setup', EF && PR.length === 5 && Number(fees.find((x) => x.id === EF).fees.activation) === 149, 'fee account and five no-fee accounts', fees);
  rec('pass.fee', await pass(EF), 'Advance Phase passes the fee account', '');
  let r = await A(TOK.support, 'GET', `/accounts/${EF}/fund`); rec('preview.support', r.status === 403, 'support cannot preview Fund', r.status);
  r = await A(TOK.support, 'POST', `/accounts/${EF}/fund`, { reason: 'x' }); rec('fund.support', r.status === 403, 'support cannot Fund', r.status);
  r = await A(TOK.finance, 'POST', `/accounts/${EF}/fund`, { reason: 'x' }); rec('fund.finance', r.status === 403, 'finance cannot Fund', r.status);
  r = await A(TOK.risk, 'GET', `/accounts/${EF}/fund`);
  rec('preview.fee', r.status === 200 && r.json.fee === 149 && !r.json.opens && r.json.need.join() === 'agreement,fee', 'preview: sign and pay', r.text);
  r = await A(TOK.risk, 'POST', `/accounts/${EF}/fund`, {}); rec('fund.reason', r.status === 400 && /reason/i.test(r.text), 'a reason is required', r.text);
  let ob = await L.maxId('outbox'); let nb = await L.maxId('notifications'); let au = await L.maxId('audit');
  r = await A(TOK.risk, 'POST', `/accounts/${EF}/fund`, { reason: 'Passed review, move on' });
  await L.wait(400);
  rec('fund.fee.unsigned', r.status === 200 && !r.json.funded && r.json.waiting.join() === 'agreement,fee' && !(await kid(EF)), 'unsigned + unpaid: nothing opens', r.text);
  rec('fund.fee.unsigned.tell', !!(await bell('Sign your funded agreement', nb)) && !!(await mail('agreement', ob)), 'trader gets bell and Agreement email', '');
  let aud = await L.auditSince(au, 'account.fund_ask', EF);
  rec('fund.audit.ask', aud && aud.actor_id === 30497 && aud.meta.reason === 'Passed review, move on' && aud.meta.waitingFor.join() === 'agreement,fee', 'audited: who, account, reason, what is missing', aud);
  r = await A(TOK.risk, 'POST', `/accounts/${EF}/fund`, { reason: 'again' }); rec('fund.repeat', r.status === 400 && /already asked/.test(r.text), 'same ask within 15 minutes refused', r.text);
  r = await api('app', 'GET', '/api/trader/boot', { tok: t.tok }); const ta = ((r.json || {}).ACC || []).find((x) => x.id === EF) || {};
  rec('trader.prompt', ta.phase === 'passed' && ta.activation === 149 && !ta.steps.some((x) => x[0] === 'Agreement Signed'), 'dashboard: passed, fee 149, not signed', ta.phase + ' ' + ta.activation);
  ob = await L.maxId('outbox');
  r = await api('app', 'POST', `/api/accounts/${EF}/agreement`, { tok: t.tok, body: {} });
  rec('trader.sign', r.status === 200 && /checkout\/payment\?order=/.test(r.json.checkout || '') && !(await kid(EF)), 'signing sends to checkout, nothing opens', r.text);
  await L.wait(300); rec('trader.sign.actfee', !!(await mail('actfee', ob)), 'Activation Fee Due email', '');
  r = await A(TOK.risk, 'GET', `/accounts/${EF}/fund`); rec('preview.signed', r.json.need.join() === 'fee' && !r.json.opens, 'preview: pay only', r.text);
  ob = await L.maxId('outbox'); nb = await L.maxId('notifications');
  r = await A(TOK.risk, 'POST', `/accounts/${EF}/fund`, { reason: 'Signed, chase fee' });
  await L.wait(400);
  rec('fund.fee.signed', r.status === 200 && r.json.waiting.join() === 'fee' && !(await kid(EF)), 'signed + unpaid: nothing opens', r.text);
  rec('fund.fee.signed.tell', !!(await bell('Pay the activation fee', nb)) && !!(await mail('actfee', ob)), 'bell and Activation Fee Due email', '');
  const code = /order=([^&]+)/.exec(((await api('app', 'POST', `/api/orders/activation`, { tok: t.tok, body: { account: EF } })).json || {}).code ? 'order=' + (await one("SELECT code FROM orders WHERE kind='activation' AND status='pending' AND meta->>'account'=$1 ORDER BY id DESC LIMIT 1", [EF])).code : '')[1];
  const p = await api('checkout', 'POST', `/api/orders/${code}/pay`, { tok: t.tok, body: { card: '4242424242424242', exp: '12/30', cvc: '123' } });
  await L.wait(500); const fk = await kid(EF);
  rec('trader.pay.funded', p.status === 200 && fk && fk.kind === 'funded' && !!fk.steps.activation, 'paying the fee opens the funded account', p.status + ' ' + p.text.slice(0, 200));
  r = await A(TOK.risk, 'POST', `/accounts/${EF}/fund`, { reason: 'x' }); rec('fund.after', r.status === 400 && /already funded/.test(r.text), 'Fund on a funded evaluation refused', r.text);

  // ---- B. plan without an activation fee
  const P1 = PR[0]; rec('pass.nofee', await pass(P1), 'Advance Phase passes a no-fee account', '');
  r = await A(TOK.risk, 'GET', `/accounts/${P1}/fund`); rec('preview.nofee', r.json.fee === 0 && r.json.need.join() === 'agreement', 'preview: sign only', r.text);
  ob = await L.maxId('outbox');
  r = await A(TOK.risk, 'POST', `/accounts/${P1}/fund`, { reason: 'No fee plan' }); await L.wait(300);
  rec('fund.nofee.unsigned', r.status === 200 && r.json.waiting.join() === 'agreement' && !(await kid(P1)) && !!(await mail('agreement', ob)), 'no fee, unsigned: asked to sign, nothing opens', r.text);
  r = await api('app', 'POST', `/api/accounts/${P1}/agreement`, { tok: t.tok, body: {} });
  rec('trader.sign.nofee', r.status === 200 && r.json.funded && !!(await kid(P1)), 'signing alone opens it', r.text);

  // ---- C. already signed, no fee, still passed (a step genuinely done): Fund opens it now
  const P2 = PR[1]; await pass(P2);
  await sql("UPDATE accounts SET steps = steps || jsonb_build_object('agreement', now()::text) WHERE id=$1", [P2]);
  r = await A(TOK.risk, 'GET', `/accounts/${P2}/fund`); rec('preview.ready', r.json.opens === true, 'preview: opens now', r.text);
  ob = await L.maxId('outbox'); au = await L.maxId('audit');
  r = await A(TOK.risk, 'POST', `/accounts/${P2}/fund`, { reason: 'Signed earlier' }); await L.wait(300);
  const k2 = await kid(P2); aud = await L.auditSince(au, 'account.fund', P2);
  rec('fund.ready', r.status === 200 && r.json.funded && k2 && k2.id === r.json.funded && !!(await mail('funded', ob)), 'signed + no fee: opens, Funded email', r.text);
  rec('fund.audit.open', aud && aud.meta.funded === k2.id && aud.meta.reason === 'Signed earlier' && aud.actor_id === 30497, 'audited with funded id and reason', aud);

  // ---- D. signed, fee paid, order never fulfilled: Fund finishes the order (once)
  await sql("UPDATE accounts SET fees = fees || '{\"activation\":149}'::jsonb WHERE id=$1", [PR[2]]); const P3 = PR[2]; await pass(P3);
  await api('app', 'POST', `/api/accounts/${P3}/agreement`, { tok: t.tok, body: {} });
  const ao = await one("SELECT * FROM orders WHERE kind='activation' AND status='pending' AND meta->>'account'=$1 ORDER BY id DESC LIMIT 1", [P3]);
  await sql("UPDATE orders SET status='paid', paid_at=now() WHERE id=$1", [ao.id]);
  r = await A(TOK.risk, 'GET', `/accounts/${P3}/fund`); rec('preview.paid', r.json.opens === true && r.json.paid === ao.code, 'preview: paid order found', r.text);
  r = await A(TOK.risk, 'POST', `/accounts/${P3}/fund`, { reason: 'Paid, stuck' });
  const k3 = await kid(P3); const ao2 = await one('SELECT meta FROM orders WHERE id=$1', [ao.id]);
  rec('fund.paid', r.status === 200 && r.json.funded === (k3 || {}).id && ao2.meta.fulfilled === true && k3.order_id === ao.id, 'opens through the paid order', r.text);
  rec('fund.paid.once', Number((await one('SELECT count(*) n FROM accounts WHERE parent_id=$1', [P3])).n) === 1, 'one funded account only', '');

  // ---- E. race (reviewer): the fee is paid while Fund waits for the account lock. Fund must open it only through fulfilOrder,
  // so the checkout's own fulfilOrder that follows does nothing (already) instead of failing with a charged, unfulfilled order.
  process.env.DATABASE_URL = `postgres://postgres@localhost:5433/${L.DBN}`; const core = require('../../../server/core');
  const lockRow = async (id) => { const c = await L.pool.connect(); await c.query('BEGIN'); await c.query('SELECT 1 FROM accounts WHERE id=$1 FOR UPDATE', [id]); return c; };
  const P4 = PR[3]; await pass(P4); await sql("UPDATE accounts SET fees = fees || '{\"activation\":149}'::jsonb, steps = steps || jsonb_build_object('agreement', now()::text) WHERE id=$1", [P4]);
  await api('app', 'POST', '/api/orders/activation', { tok: t.tok, body: { account: P4 } });
  const ro = await one("SELECT * FROM orders WHERE kind='activation' AND status='pending' AND meta->>'account'=$1 ORDER BY id DESC LIMIT 1", [P4]);
  ob = await L.maxId('outbox'); au = await L.maxId('audit'); const pt = await L.maxId('points_log');
  let lk = await lockRow(P4); let fp = A(TOK.risk, 'POST', `/accounts/${P4}/fund`, { reason: 'race: paid meanwhile' }); await L.wait(800);
  await sql("UPDATE orders SET status='paid', paid_at=now() WHERE id=$1", [ro.id]); await lk.query('COMMIT'); lk.release();
  r = await fp; let k4 = await kid(P4); let fo = null, ferr = ''; try { fo = await core.fulfilOrder(ro.id); } catch (e) { ferr = e.message; }
  const ro2 = await one('SELECT meta FROM orders WHERE id=$1', [ro.id]); await L.wait(400);
  rec('race.paid', r.status === 200 && k4 && r.json.funded === k4.id && k4.order_id === ro.id && ro2.meta.fulfilled === true, 'Fund opens it through the paid order', r.text);
  rec('race.paid.checkout', !ferr && fo && fo.already === true, 'the checkout fulfilOrder after it is a no-op, not an error', ferr || fo);
  rec('race.paid.once', Number((await one('SELECT count(*) n FROM accounts WHERE parent_id=$1', [P4])).n) === 1 && Number((await one("SELECT count(*) n FROM points_log WHERE user_id=$1 AND label='Activation Fee' AND id>$2", [t.id, pt])).n) === 1, 'one funded account, credits once', '');
  rec('race.paid.receipt', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='order' AND to_email=$2", [ob, t.email])), 'receipt email sent (by whoever fulfilled)', '');
  aud = await L.auditSince(au, 'account.fund', P4); rec('race.paid.audit', aud && aud.meta.orderId === ro.id && aud.meta.funded === k4.id && aud.meta.reason === 'race: paid meanwhile', 'audited with the order id', aud);

  // ---- F. race: the trader's signature opens it while Fund waits: Fund does nothing and logs account.fund_noop
  const P5 = PR[4]; await pass(P5); au = await L.maxId('audit');
  lk = await lockRow(P5); fp = A(TOK.risk, 'POST', `/accounts/${P5}/fund`, { reason: 'race: signed meanwhile' }); await L.wait(800);
  const wrap = { q: (q, p) => lk.query(q, p), one: async (q, p) => (await lk.query(q, p)).rows[0] || null, all: async (q, p) => (await lk.query(q, p)).rows };
  const fid5 = await core.activateFunded(wrap, P5, t.id, null); await lk.query('COMMIT'); lk.release();
  r = await fp; aud = await L.auditSince(au, 'account.fund_noop', P5);
  rec('race.noop', r.status === 200 && r.json.funded === fid5 && r.json.already === true && aud && aud.meta.funded === fid5 && !(await L.auditSince(au, 'account.fund', P5)), 'already funded: fund_noop, not account.fund', r.text);
  rec('race.noop.once', Number((await one('SELECT count(*) n FROM accounts WHERE parent_id=$1', [P5])).n) === 1, 'one funded account only', '');
  } finally { await setFee(was); await L.wait(16000); }
  await S.done(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
