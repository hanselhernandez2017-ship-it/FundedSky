// $0 orders get the normal order receipt ('order' email), once: a free-evaluation code, a reset covered by the Free Reset add-on,
// the same cart sent again, Pay pressed on the paid free order, and a free order finished by the sweeper after a crash
// (payments.sweepUnfulfilled through the automations run). Lane only (lib.js refuses anything else); emails only reach the outbox.
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
const CARD = { card: '4242424242424242', exp: '12/30', cvc: '123' };
const rcpts = (uid, since, code) => sql("SELECT id, subject, body, status FROM outbox WHERE id>$1 AND user_id=$2 AND template='order'" + (code ? ' AND body LIKE $3' : '') + ' ORDER BY id', code ? [since, uid, '%' + code + '%'] : [since, uid]);
(async () => {
  const S = L.suite('12_free_receipt'); const rec = S.rec;
  const t = await L.mkTrader('free'); const t2 = await L.mkTrader('free2');
  const it = (plan, size, qty = 1) => ({ plan, size, platform: 'Tradovate', addons: [], qty });

  // ---- a free-evaluation code makes a $0 order: one receipt showing the code, the discount and $0 (whole dollars, no ".00")
  let ob = await L.maxId('outbox');
  let r = await A(TOK.support, 'POST', '/coupons', { user: t.id, kind: 'free_eval', size: 25000, label: 'Night free 25K' }); const fe = r.json && r.json.code;
  const cartKey = 'nt-free-' + Date.now();
  r = await api('app', 'POST', '/api/orders', { tok: t.tok, body: { items: [it('essential', 25000)], coupon: fe, cartKey } });
  const code = r.json && r.json.code;
  rec('free.order', r.status === 200 && r.json.paid === true && r.json.total === 0, 'free-evaluation code makes a paid $0 order', r.text.slice(0, 200));
  const o = await one('SELECT * FROM orders WHERE code=$1', [code]);
  rec('free.fulfilled', o && o.status === 'paid' && o.provider === 'none' && o.meta.fulfilled === true && (o.meta.accounts || []).length === 1, 'the $0 order is fulfilled with one account', o && { status: o.status, provider: o.provider, meta: o.meta });
  await L.wait(300);
  let rows = await rcpts(t.id, ob, code);
  rec('free.receipt', rows.length === 1, 'exactly one receipt for the $0 order', rows.length);
  const body = (rows[0] || {}).body || '';
  rec('free.receipt.total', /\$0(?![.\d])/.test(body) && /No charge/.test(body), 'receipt shows $0 paid with No charge', body.slice(0, 600));
  rec('free.receipt.discount', /Night free 25K · −\$\d/.test(body), 'receipt names the code that covered it and the amount off', body.slice(0, 600));

  // ---- retries: the same cart again, Pay pressed on the paid free order, the order page: no second receipt
  r = await api('app', 'POST', '/api/orders', { tok: t.tok, body: { items: [it('essential', 25000)], coupon: fe, cartKey } });
  rec('free.retry.cart', r.status === 200 && r.json.paid === true && r.json.code === code, 'the same cart sent again returns the paid order', r.text.slice(0, 200));
  r = await api('checkout', 'POST', `/api/orders/${code}/pay`, { tok: t.tok, body: CARD });
  rec('free.retry.pay', r.status === 200 && r.json.paid === true, 'Pay on the paid free order changes nothing', r.text.slice(0, 200));
  await L.wait(300);
  rows = await rcpts(t.id, ob, code);
  rec('free.retry.once', rows.length === 1, 'still exactly one receipt after the retries', rows.length);
  rec('free.retry.accounts', (await one('SELECT count(*)::int n FROM accounts WHERE order_id=$1', [o.id])).n === 1, 'still one account after the retries');

  // ---- another trader cannot touch it
  r = await api('checkout', 'POST', `/api/orders/${code}/pay`, { tok: t2.tok, body: CARD });
  rec('free.other', r.status === 404 && (await rcpts(t2.id, ob)).length === 0, 'another trader gets 404 and no receipt', r.status);

  // ---- a reset covered by the account's Free Reset add-on: one receipt with the add-on named and $0.00
  const acct = o.meta.accounts[0];
  await sql('UPDATE accounts SET free_resets=1 WHERE id=$1', [acct]);
  ob = await L.maxId('outbox');
  r = await api('app', 'POST', '/api/orders/reset', { tok: t.tok, body: { account: acct } });
  const rcode = r.json && r.json.code;
  rec('reset.free', r.status === 200 && r.json.paid === true && r.json.total === 0, 'reset with the Free Reset add-on is a paid $0 order', r.text.slice(0, 200));
  await L.wait(300);
  rows = await rcpts(t.id, ob, rcode);
  const rb = (rows[0] || {}).body || '';
  rec('reset.receipt', rows.length === 1 && /\$0(?![.\d])/.test(rb) && /Free Reset \(your add-on\) · −\$\d/.test(rb) && /starting balance/.test(rb), 'one reset receipt naming the Free Reset, $0', rows.length + ' ' + rb.slice(0, 600));
  rec('reset.used', (await one('SELECT free_resets FROM accounts WHERE id=$1', [acct])).free_resets === 0, 'the Free Reset was used once');

  // ---- crash between paid and fulfilled: the sweeper fulfils the $0 order and sends its receipt, once
  const scode = 'FS-ORD-NT' + Date.now().toString(36).toUpperCase();
  const lines = [{ kind: 'plan', label: '$25K Essential · Evaluation', amount: 99 }, { kind: 'coupon', label: 'Night sweep free', amount: -99 }];
  const so = await one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,pay_method,provider,meta,created_at,paid_at) VALUES($1,$2,'evaluation',$3,$4,99,99,0,'paid','No charge','none','{}'::jsonb,now()-interval '4 minutes',now()-interval '3 minutes') RETURNING *",
    [scode, t2.id, JSON.stringify(lines), JSON.stringify([{ plan: 'essential', size: 25000, platform: 'Tradovate', addons: [], qty: 1 }])]);
  ob = await L.maxId('outbox');
  r = await A(TOK.admin, 'POST', '/automations/run', {});
  const so2 = await one('SELECT meta FROM orders WHERE id=$1', [so.id]);
  rec('sweep.fulfil', r.status === 200 && so2.meta.fulfilled === true, 'the sweeper fulfils the stranded $0 order', r.status + ' ' + JSON.stringify(so2.meta).slice(0, 200));
  r = await A(TOK.admin, 'POST', '/automations/run', {});
  await L.wait(300);
  rows = await rcpts(t2.id, ob, scode);
  rec('sweep.receipt', rows.length === 1 && /\$0(?![.\d])/.test(rows[0].body) && /Night sweep free · −\$99(?![.\d])/.test(rows[0].body), 'one receipt from the sweeper, not again on the next run', rows.length + ' ' + ((rows[0] || {}).body || '').slice(0, 400));
  rec('sweep.audit', !!(await L.lastAudit('order.fulfil_recovered', scode)), 'the recovery is in the audit log');

  // ---- a paid order still gets exactly one receipt (the paid path is unchanged)
  ob = await L.maxId('outbox');
  const b = await L.buy(t2.tok, [it('essential', 25000)]);
  await L.wait(500);
  rows = await rcpts(t2.id, ob, b.code);
  rec('paid.receipt', b.order && b.order.status === 'paid' && rows.length === 1 && !/No charge/.test(rows[0].body), 'a card order still gets one receipt', rows.length + ' ' + (b.err || ''));
  await S.done();
})().catch(async (e) => { console.error(e); process.exitCode = 1; try { await L.pool.end(); } catch (x) { /* closed */ } });
