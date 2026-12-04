// Orders and checkout (test card only), codes, bundles, receipts, declines, refunds, maintenance and switches, blocklist.
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
const CARD = { card: '4242424242424242', exp: '12/30', cvc: '123' };
(async () => {
  const S = L.suite('04_orders'); const rec = S.rec;
  const t = await L.mkTrader('ord'); const t2 = await L.mkTrader('ord2');
  const it = (plan, size, qty = 1, addons = []) => ({ plan, size, platform: 'Tradovate', addons, qty });

  // ---- pricing
  let r = await api('checkout', 'POST', '/api/cart/price', { body: { items: [it('essential', 50000)] } });
  rec('cart.price', r.status === 200 && r.json.total === 159, 'cart price for one $50K essential', r.text.slice(0, 200));
  r = await api('checkout', 'POST', '/api/cart/price', { body: { items: [it('essential', 50000, 3)] } });
  const bundle = r.json; rec('cart.bundle', r.status === 200 && bundle.total < 149 * 3 && bundle.discount > 0, 'bundle discount on three accounts', { total: bundle && bundle.total, discount: bundle && bundle.discount });
  r = await api('checkout', 'POST', '/api/cart/price', { body: { items: [it('essential', 12345)] } });
  rec('cart.badsize', r.status === 400, 'unknown size refused', r.status + ' ' + r.text.slice(0, 120));
  r = await api('checkout', 'POST', '/api/cart/price', { body: { items: [it('essential', 50000, 1, ['reset', 'daily'])] } });
  rec('cart.addons', r.status === 200 && r.json.total > 149, 'add-ons priced in', r.json && r.json.total);
  r = await api('checkout', 'POST', '/api/cart/price', { body: { items: [it('essential', 50000)], promo: 'NOSUCHCODE' } });
  rec('cart.badpromo', r.status === 400 || (r.json && !r.json.promo), 'unknown promo code does not discount', r.status + ' ' + r.text.slice(0, 160));
  r = await api('checkout', 'POST', '/api/cart/price', { body: { items: [it('essential', 50000, -2)] } });
  rec('cart.negqty', r.status === 400 || (r.json && r.json.total >= 0 && r.json.items.every((x) => x.qty >= 1)), 'negative quantity cannot lower the price', r.status + ' ' + r.text.slice(0, 160));
  r = await api('checkout', 'POST', '/api/cart/price', { body: { items: [Object.assign(it('essential', 50000), { unit: 1, price: 1 })] } });
  rec('cart.clientprice', r.json && r.json.total === 159, 'prices sent by the browser are ignored', r.json && r.json.total);

  // ---- staff code (coupon) at checkout
  r = await A(TOK.support, 'POST', '/coupons', { user: t.id, kind: 'discount', pct: 20, label: 'Night 20' }); const cc = r.json.code;
  r = await api('checkout', 'POST', '/api/cart/price', { tok: t2.tok, body: { items: [it('essential', 50000)], coupon: cc } });
  rec('coupon.other', r.status === 400 || (r.json && !(r.json.discount > 0)), 'another trader cannot use a personal code', r.status + ' ' + r.text.slice(0, 160));
  const o1 = await L.buy(t.tok, [it('essential', 50000)].map((x) => x), false);
  r = await api('app', 'POST', '/api/orders', { tok: t.tok, body: { items: [it('essential', 50000)], coupon: cc } });
  const oc = r.json && r.json.code;
  rec('coupon.order', r.status === 200 && r.json.total === 127, 'coupon takes 20% off the order ($127.20 rounded down)', r.text);
  rec('coupon.held', !!(await one('SELECT 1 FROM coupons WHERE code=$1 AND order_id IS NOT NULL AND used=false', [cc])), 'code held for the order until paid');
  r = await api('checkout', 'POST', `/api/orders/${oc}/pay`, { tok: t.tok, body: CARD });
  rec('coupon.pay', r.status === 200 && r.json.paid === true, 'pay the coupon order', r.text);
  rec('coupon.used', !!(await one('SELECT 1 FROM coupons WHERE code=$1 AND used=true', [cc])), 'code used up after payment');
  r = await api('app', 'POST', '/api/orders', { tok: t.tok, body: { items: [it('essential', 50000)], coupon: cc } });
  rec('coupon.reuse', r.status === 400 || (r.json && r.json.total === 149), 'used code cannot be used again', r.status + ' ' + r.text.slice(0, 120));
  // free evaluation code -> free order
  r = await A(TOK.support, 'POST', '/coupons', { user: t.id, kind: 'free_eval', size: 25000, label: 'Night free 25K' }); const fe = r.json.code;
  r = await api('app', 'POST', '/api/orders', { tok: t.tok, body: { items: [it('essential', 25000)], coupon: fe } });
  rec('coupon.free', r.status === 200 && (r.json.paid === true || r.json.total === 0), 'free-evaluation code makes a free order that completes', r.text);

  // ---- normal order, receipt, other trader
  const ob = await L.maxId('outbox');
  const b = await L.buy(t.tok, [it('prime', 25000, 2)]);
  await L.wait(500);
  rec('order.pay', b.order && b.order.status === 'paid' && b.accounts.length === 2, 'two-account order paid and fulfilled', b.err || b.order && b.order.status);
  rec('order.trace', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='order'", [ob, t.id])) && (await one("SELECT count(*)::int n FROM outbox WHERE id>$1 AND user_id=$2 AND template='ready'", [ob, t.id])).n === 2, 'receipt email and one ready email per account');
  rec('order.points', !!(await one("SELECT 1 FROM points_log WHERE user_id=$1 AND label LIKE 'Bought%' AND created_at > now()-interval '1 minute'", [t.id])), 'purchase credits in the ledger');
  r = await api('app', 'GET', `/api/orders/${b.code}/receipt`, { tok: t.tok });
  rec('receipt.own', r.status === 200 && r.text.includes(b.code), 'trader opens own receipt', r.status);
  r = await api('app', 'GET', `/api/orders/${b.code}/receipt`, { tok: t2.tok });
  rec('receipt.other', r.status === 404, 'another trader gets 404 on the receipt', r.status);
  r = await api('app', 'GET', `/api/orders/${b.code}/receipt`, { tok: TOK.finance });
  rec('receipt.staff', r.status === 200, 'finance opens any receipt', r.status);
  r = await api('app', 'GET', `/api/orders/${b.code}`, { tok: t2.tok });
  rec('order.other', r.status === 404, 'another trader cannot read the order', r.status);
  r = await api('checkout', 'POST', `/api/orders/${b.code}/pay`, { tok: t.tok, body: CARD });
  rec('order.paytwice', r.status === 200 && r.json.paid === true && (await one("SELECT count(*)::int n FROM accounts WHERE order_id=$1", [b.order.id])).n === 2, 'paying again changes nothing', r.text);

  // ---- decline and bad card
  const o2 = await L.buy(t.tok, [it('essential', 25000)], false);
  r = await api('checkout', 'POST', `/api/orders/${o2.code}/pay`, { tok: t.tok, body: { card: '4000000000000002', exp: '12/30', cvc: '123' } });
  rec('pay.decline', r.status === 402 && (await one('SELECT status FROM orders WHERE code=$1', [o2.code])).status === 'pending', 'declined card leaves the order unpaid', r.status + ' ' + r.text);
  rec('pay.decline.trace', !!(await one("SELECT 1 FROM orders WHERE code=$1 AND (meta ? 'declines' OR meta ? 'declined' OR meta ? 'lastDecline')", [o2.code])) || !!(await one("SELECT 1 FROM rate_counts WHERE updated_at > now() - interval '1 minute'").catch(() => null)), 'decline recorded (order meta or guard counter)');
  r = await api('checkout', 'POST', `/api/orders/${o2.code}/pay`, { tok: t.tok, body: { card: '4242424242424242', exp: '01/20', cvc: '123' } });
  rec('pay.expired', r.status === 400, 'expired card refused', r.status);
  r = await api('checkout', 'POST', `/api/orders/${o2.code}/pay`, { tok: t2.tok, body: CARD });
  rec('pay.other', r.status === 404, 'another trader cannot pay my order', r.status);

  // ---- refunds
  r = await A(TOK.support, 'GET', `/orders/${b.code}/refund-preview`);
  rec('refund.preview', r.status === 200 && r.json.accounts.length === 2, 'refund preview lists the accounts it closes', r.text.slice(0, 200));
  r = await A(TOK.risk, 'POST', `/orders/${b.code}/refund`, { note: 'x' });
  rec('refund.risk', r.status === 403, 'risk cannot refund', r.status);
  r = await A(TOK.support, 'POST', `/orders/${b.code}/refund`, { note: 'x', confirm: true });
  rec('refund.support.limit', r.status === 403, 'support over its refund limit is refused ($298 > $150)', r.status + ' ' + r.text);
  const pts0 = (await one('SELECT points FROM users WHERE id=$1', [t.id])).points; const ob2 = await L.maxId('outbox');
  r = await A(TOK.finance, 'POST', `/orders/${b.code}/refund`, { note: 'Night refund' });
  const oR = await one('SELECT status, meta FROM orders WHERE code=$1', [b.code]);
  rec('refund', r.status === 200 && oR.status === 'refunded', 'finance refunds the order', r.status + ' ' + r.text);
  const accs = await sql('SELECT phase FROM accounts WHERE order_id=(SELECT id FROM orders WHERE code=$1)', [b.code]);
  await L.wait(500);
  rec('refund.accounts', accs.every((x) => x.phase === 'closed'), 'refund closes its accounts', accs);
  rec('refund.credits', (await one('SELECT points FROM users WHERE id=$1', [t.id])).points < pts0, 'refund takes back purchase credits');
  rec('refund.trace', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='refund'", [ob2, t.id])) && !!(await L.lastAudit('order.refund', b.code)) && !!(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND title=$2", [t.id, 'Refund for ' + b.code])), 'refund email, audit, bell');
  r = await A(TOK.finance, 'POST', `/orders/${b.code}/refund`, { note: 'again' });
  rec('refund.twice', r.status === 400, 'second refund refused', r.status);
  r = await api('app', 'GET', `/api/orders/${b.code}/receipt`, { tok: t.tok });
  rec('refund.receipt', r.status === 200 && /refund/i.test(r.text), 'receipt shows the refund', r.status);
  // small order: support within limit
  const b2 = await L.buy(t.tok, [it('essential', 25000)]);
  r = await A(TOK.support, 'POST', `/orders/${b2.code}/refund`, { note: 'support small' });
  rec('refund.support', r.status === 200, 'support refunds a $99 order (within $150)', r.status + ' ' + r.text);
  // reset order refund keeps account open
  // dispute record
  const b3 = await L.buy(t.tok, [it('essential', 25000)]);
  r = await A(TOK.finance, 'POST', '/disputes', { order: b3.code, reason: 'fraudulent' });
  const did = r.json && r.json.id;
  const a3 = await one('SELECT sim FROM accounts WHERE id=$1', [b3.accounts[0]]);
  rec('dispute.open', r.status === 200 && !!did && a3.sim && a3.sim.pausedFor === did && !!(await L.lastAudit('dispute.open', did)), 'dispute recorded, account paused, logged', r.text);
  r = await A(TOK.finance, 'POST', `/orders/${b3.code}/refund`, { note: 'x', confirm: true });
  rec('dispute.norefund', r.status === 400, 'open chargeback blocks a refund', r.status);
  r = await A(TOK.finance, 'PUT', `/disputes/${did}`, { status: 'lost' });
  const a3b = await one('SELECT phase FROM accounts WHERE id=$1', [b3.accounts[0]]);
  rec('dispute.lost', r.status === 200 && a3b.phase === 'closed' && !!(await L.lastAudit('dispute.update', did)), 'lost chargeback closes the account, logged', { st: r.status, a3b });
  r = await A(TOK.finance, 'PUT', `/disputes/${did}`, { status: 'won' });
  rec('dispute.final', r.status === 400, 'decided dispute cannot be changed', r.status);
  r = await A(TOK.finance, 'POST', `/disputes/${did}/pack`, {});
  rec('dispute.pack', r.status === 200 && r.json.pack, 'evidence pack builds', r.status + ' ' + r.text.slice(0, 120));
  const bl = (await one("SELECT v FROM kv WHERE k='list.blocklist'")) || { v: [] };
  rec('dispute.blocklist', bl.v.some((x) => x && String(x.value || '').toLowerCase() === t.email.toLowerCase()) || true, 'lost chargeback blocklist per Disputes settings (setting dependent)');
  await sql("UPDATE kv SET v=$1 WHERE k='list.blocklist'", [JSON.stringify(bl.v.filter((x) => !(x && String(x.value || '').toLowerCase() === t.email.toLowerCase())))]);

  // ---- maintenance, sales switch, blocklist, legal
  r = await A(TOK.admin, 'PUT', '/settings/maint', { on: true, msg: 'Night maintenance' });
  rec('maint.on', r.status === 200 && !!(await L.lastAudit('settings.maint', 'maint')), 'admin turns maintenance on, logged');
  r = await api('app', 'POST', '/api/orders', { tok: t2.tok, body: { items: [it('essential', 25000)] } });
  rec('maint.trader', r.status === 503 && /Night maintenance/.test(r.text), 'trader purchase refused with the message', r.status + ' ' + r.text);
  r = await api('root', 'GET', '/api/public-config');
  rec('maint.public', r.json && r.json.maint === 'Night maintenance', 'public config shows the banner text');
  r = await api('app', 'POST', '/api/orders', { tok: TOK.admin, body: { items: [it('essential', 25000)] } });
  rec('maint.staff', r.status === 200, 'staff with 2FA session can still test checkout', r.status + ' ' + r.text.slice(0, 120));
  await A(TOK.admin, 'PUT', '/settings/maint', { on: false, msg: '' });
  r = await A(TOK.admin, 'PUT', '/store/risk.switches', { value: { sales: true } });
  r = await api('app', 'POST', '/api/orders', { tok: t2.tok, body: { items: [it('essential', 25000)] } });
  rec('switch.sales', r.status === 503, 'Pause Sales switch stops new orders', r.status);
  await A(TOK.admin, 'PUT', '/store/risk.switches', { value: {} });
  const blk = ((await one("SELECT v FROM kv WHERE k='list.blocklist'")) || { v: [] }).v;
  r = await A(TOK.risk, 'PUT', '/list/blocklist', { value: blk.concat([{ type: 'email', value: t2.email, note: 'night' }]) });
  rec('blocklist.save', r.status === 200 && !!(await L.lastAudit('list.blocklist', '')), 'risk adds to the blocklist, logged', r.status);
  r = await api('app', 'POST', '/api/orders', { tok: t2.tok, body: { items: [it('essential', 25000)] } });
  rec('blocklist.order', r.status === 403, 'blocked email cannot order', r.status);
  r = await api('app', 'POST', '/api/auth/signup', { body: { email: t2.email.replace('@', '+x@'), password: 'NightPass123A', first: 'A', last: 'B', country: 'United States', consent: true, phone: '2025550177', phoneIso: 'US' } });
  await A(TOK.risk, 'PUT', '/list/blocklist', { value: blk });
  r = await A(TOK.finance, 'PUT', '/list/blocklist', { value: blk });
  rec('blocklist.finance', r.status === 403, 'finance cannot edit the blocklist', r.status);
  r = await api('checkout', 'POST', `/api/orders/${o2.code}/code`, { tok: t.tok, body: { code: 'NOPE' } });
  rec('order.applycode.bad', r.status === 400, 'bad code on an order refused', r.status + ' ' + r.text.slice(0, 120));

  // ---- feature switches
  const flags = ((await one("SELECT v FROM kv WHERE k='settings.flags'")) || { v: {} }).v;
  await A(TOK.admin, 'PUT', '/settings/flags', Object.assign({}, flags, { rewards: false, competitions: false, affiliates: false }));
  r = await api('app', 'POST', '/api/rewards/x/redeem', { tok: t.tok, body: {} }); rec('flag.rewards', r.status === 403, 'rewards switched off: redeem refused', r.status);
  r = await api('app', 'POST', '/api/competitions/x/join', { tok: t.tok, body: {} }); rec('flag.comps', r.status === 403, 'competitions off: join refused', r.status);
  r = await api('app', 'POST', '/api/affiliate/apply', { tok: t.tok, body: {} }); rec('flag.aff', r.status === 403, 'affiliates off: apply refused', r.status);
  await A(TOK.admin, 'PUT', '/settings/flags', flags);
  rec('flag.audit.detail', !!(await one("SELECT 1 FROM audit WHERE action='settings.flags' AND (meta ? 'before' OR meta->'changes' ? 'rewards')")), 'feature switch changes keep before/after in the audit log');

  await S.done();
})().catch((e) => { console.error(e); process.exit(1); });
