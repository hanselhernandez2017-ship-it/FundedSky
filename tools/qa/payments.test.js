#!/usr/bin/env node
// Tests for server/payments.js money paths (nightly review B-F1..F5 and C-5, C-6, Dec 4):
//  - a second payment, or a payment on a cancelled order, is recorded (meta.extraPayments or payReview), alerted and audited, once
//  - switching payment method or cancelling stops the live payment first (Stripe PaymentIntent or page, Confirmo invoice)
//  - a late decline event never touches a paid order or a PaymentIntent Stripe now says succeeded
//  - a refund in Stripe while an order is held for review is recorded, and Approve reads Stripe again and refuses it
//  - part refunds are recorded without closing anything; charge.dispute.closed settles won and lost disputes once, through the same
//    payments.disputeClosed as the staff close, so a webhook and a staff close on one dispute settle it once between them
//  - an order held for review is never cancelled or repriced by a newer order; Approve is refused once a refund is recorded on it
//  - two refunds at once: one claims the order (status 'refunding'), Stripe gets an idempotency key, a failure gives the claim back
//
//   node --test tools/qa/payments.test.js                                                        static checks only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/payments.test.js   also the flows, in process
//
// The flows run server/payments.js in this process against a lane database (fs_<lane> on localhost only; never fs, never
// production or Railway). Stripe and Confirmo are local stand-ins on 127.0.0.1 (STRIPE_BASE, CONFIRMO_BASE, development only);
// keys are dummies, nothing leaves the machine. Staff alerts are captured, not sent. It makes its own traders (qa-pay-*@example.com)
// and leaves their rows in the lane database, like the night suite.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'server', 'payments.js'), 'utf8');

// ---------- static ----------
test('every outbound fetch in payments.js has a timeout', () => {
  const calls = SRC.split('await fetch(').slice(1);
  assert.ok(calls.length >= 3, 'the Confirmo calls are found');
  for (const c of calls) assert.match(c.slice(0, 1200).split('\n')[0], /signal: AbortSignal\.timeout\(\d+\)/, 'fetch without a timeout: ' + c.slice(0, 80));
});
test('Stripe refunds carry an idempotency key', () => {
  const calls = SRC.split('stripe.refunds.create(').slice(1);
  assert.ok(calls.length >= 2);
  for (const c of calls) assert.match(c.split('\n')[0], /idempotencyKey: '(review-)?refund-'/);
});
test('settle never drops a charge on an order that is not pending', () => {
  assert.doesNotMatch(SRC, /cur\.status !== 'pending'\) return null/);
  assert.match(SRC, /if \(cur\.status !== 'pending'\) return how\.free \|\| how\.approved \? null : extraPayment\(c, cur, how\);/);
});
test('the Stripe client has a timeout', () => { assert.match(SRC, /timeout: 20000, maxNetworkRetries: 1/); });

// ---------- flows on a lane database ----------
const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));

if (!DB_OK) test('payment flows (skipped: set DATABASE_URL to a local fs_<lane> database)', { skip: true }, () => {});
else {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const rid = () => crypto.randomBytes(5).toString('hex');
  // ---- Stripe and Confirmo stand-ins ----
  const ST = { pis: {}, sessions: {}, refunds: [], refundKeys: {}, refundFail: null, refundDelay: 0, invoices: {}, invCreated: 0, piCreated: 0 };
  const charge = (pi) => pi.latest_charge;
  function mkPi(order, cents, status, extra) {
    const id = 'pi_qa_' + rid(); const ch = { id: 'ch_qa_' + rid(), object: 'charge', amount: cents, amount_refunded: 0, refunded: false, disputed: false, payment_intent: id, payment_method_details: { card: { brand: 'visa', last4: '4242', fingerprint: 'fp_' + id } } };
    ST.pis[id] = Object.assign({ id, object: 'payment_intent', status: status || 'succeeded', amount: cents, amount_received: status === 'succeeded' || !status ? cents : 0, currency: 'usd', client_secret: id + '_secret', metadata: { order } , latest_charge: ch }, extra || {});
    return ST.pis[id];
  }
  const err = (res, code, type, message, scode) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { type, code: scode, message } })); };
  const ok = (res, o) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Request-Id': 'req_qa' }); res.end(JSON.stringify(o)); };
  const piOut = (pi, expand) => Object.assign({}, pi, { latest_charge: expand ? pi.latest_charge : pi.latest_charge.id });
  const stub = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; }); req.on('end', async () => {
      const u = new URL(req.url, 'http://x'); const f = new URLSearchParams(body); const p = u.pathname; const expand = /latest_charge/.test(decodeURIComponent(u.search + body));
      let m;
      // Confirmo
      if (req.method === 'POST' && p === '/api/v3/invoices') { const j = JSON.parse(body || '{}'); const id = 'inv_qa_' + rid(); ST.invCreated++; ST.invoices[id] = { id, status: 'active', reference: j.reference, url: 'http://127.0.0.1/confirmo/' + id, merchantAmount: { amount: j.invoice.amount, currency: 'USD' } }; return ok(res, ST.invoices[id]); }
      if ((m = /^\/api\/v3\/invoices\/([^/]+)$/.exec(p))) { const inv = ST.invoices[m[1]]; return inv ? ok(res, inv) : err(res, 404, 'not_found', 'no invoice'); }
      // Stripe
      if (req.method === 'POST' && p === '/v1/payment_intents') { ST.piCreated++; const pi = mkPi(f.get('metadata[order]'), Number(f.get('amount')), 'requires_payment_method'); return ok(res, piOut(pi, false)); }
      if ((m = /^\/v1\/payment_intents\/([^/]+)\/cancel$/.exec(p))) { const pi = ST.pis[m[1]]; if (!pi) return err(res, 404, 'invalid_request_error', 'No such payment_intent', 'resource_missing');
        if (!['requires_payment_method', 'requires_confirmation', 'requires_action', 'requires_capture'].includes(pi.status)) return err(res, 400, 'invalid_request_error', 'You cannot cancel this PaymentIntent because it has a status of ' + pi.status, 'payment_intent_unexpected_state');
        pi.status = 'canceled'; return ok(res, piOut(pi, false)); }
      if ((m = /^\/v1\/payment_intents\/([^/]+)$/.exec(p))) { const pi = ST.pis[m[1]]; return pi ? ok(res, piOut(pi, expand)) : err(res, 404, 'invalid_request_error', 'No such payment_intent', 'resource_missing'); }
      if ((m = /^\/v1\/charges\/([^/]+)$/.exec(p))) { const pi = Object.values(ST.pis).find((x) => charge(x).id === m[1]); return pi ? ok(res, charge(pi)) : err(res, 404, 'invalid_request_error', 'No such charge', 'resource_missing'); }
      if (req.method === 'POST' && p === '/v1/checkout/sessions') { const id = 'cs_qa_' + rid(); ST.sessions[id] = { id, object: 'checkout.session', status: 'open', payment_status: 'unpaid', url: 'http://127.0.0.1/stripe/' + id, metadata: { order: f.get('metadata[order]') } }; return ok(res, ST.sessions[id]); }
      if ((m = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(p))) { const s = ST.sessions[m[1]]; if (!s) return err(res, 404, 'invalid_request_error', 'No such session', 'resource_missing'); if (s.status !== 'open') return err(res, 400, 'invalid_request_error', 'not open'); s.status = 'expired'; return ok(res, s); }
      if ((m = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(p))) { const s = ST.sessions[m[1]]; return s ? ok(res, s) : err(res, 404, 'invalid_request_error', 'No such session', 'resource_missing'); }
      if (req.method === 'POST' && p === '/v1/refunds') {
        const key = req.headers['idempotency-key'] || ''; if (key && ST.refundKeys[key]) return ok(res, ST.refundKeys[key]);
        if (ST.refundDelay) await wait(ST.refundDelay);
        if (ST.refundFail) return err(res, 402, 'card_error', ST.refundFail, 'refund_failed');
        const pi = ST.pis[f.get('payment_intent')]; if (!pi) return err(res, 404, 'invalid_request_error', 'No such payment_intent', 'resource_missing');
        const ch = charge(pi); const amt = f.get('amount') ? Number(f.get('amount')) : ch.amount - ch.amount_refunded;
        if (ch.refunded || amt <= 0) return err(res, 400, 'invalid_request_error', 'Charge has already been refunded.', 'charge_already_refunded');
        ch.amount_refunded += amt; ch.refunded = ch.amount_refunded >= ch.amount;
        const r = { id: 're_qa_' + rid(), object: 'refund', amount: amt, payment_intent: pi.id, status: 'succeeded', key }; ST.refunds.push(r); if (key) ST.refundKeys[key] = r; return ok(res, r);
      }
      err(res, 404, 'invalid_request_error', 'stub: no route ' + req.method + ' ' + p);
    });
  });

  let P, I, H, db, core, stripeLib; const ALERTS = []; const saved = {};
  const SECRET = 'whsec_qa_' + rid();
  test.before(async () => {
    await new Promise((r) => stub.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + stub.address().port;
    process.env.STRIPE_BASE = base; process.env.CONFIRMO_BASE = base; process.env.STRIPE_SECRET_KEY = 'sk_test_qa_dummy'; process.env.STRIPE_WEBHOOK_SECRET = SECRET; process.env.ALLOW_TEST_PAYMENTS = '1';
    db = require(path.join(ROOT, 'server', 'db.js')); I = require(path.join(ROOT, 'server', 'integrations.js')); H = require(path.join(ROOT, 'server', 'hooks.js')); core = require(path.join(ROOT, 'server', 'core.js'));
    const cfg0 = I.cfg; I.cfg = async (id) => (id === 'stripe' ? { secretKey: 'sk_test_qa_dummy', publishableKey: 'pk_test_qa_dummy' } : id === 'confirmo' ? { apiKey: 'qa-dummy', settlement: '' } : id === 'tailoredpay' ? null : cfg0(id));
    const st0 = H.stored; H.stored = async (id) => (id === 'stripe' ? { secretKey: 'sk_test_qa_dummy', webhookSecret: SECRET } : id === 'confirmo' ? { apiKey: 'qa-dummy', callbackPassword: 'qa-pw' } : st0(id));
    I.alert = (kind, text, data) => { ALERTS.push({ kind, text, data }); };
    P = require(path.join(ROOT, 'server', 'payments.js')); stripeLib = require('stripe')('sk_test_qa_dummy');
    saved.ds = await db.one("SELECT v FROM kv WHERE k='store.disputes.settings'");
    await db.q("INSERT INTO kv(k,v) VALUES('store.disputes.settings',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify({ cbPause: true, cbBlock: false, autoEv: false, cbEmail: false })]);
  });
  test.after(async () => {
    if (saved.ds) await db.q("UPDATE kv SET v=$1 WHERE k='store.disputes.settings'", [JSON.stringify(saved.ds.v)]); else await db.q("DELETE FROM kv WHERE k='store.disputes.settings'");
    await db.q("DELETE FROM webhook_events WHERE provider='stripe' AND event_id LIKE 'evt_qa_%'").catch(() => {});
    stub.close(); await db.end();
  });

  async function trader(tag) {
    const t = 'T-QA' + rid().toUpperCase(); const email = `qa-pay-${tag}-${rid()}@example.com`;
    return db.one("INSERT INTO users(tid,email,pass_hash,first,last,country,verified) VALUES($1,$2,'x','Qa','Pay','United States',true) RETURNING *", [t, email]);
  }
  const ITEM = [{ plan: 'classic', size: 50000, addons: [], qty: 1 }];
  const order = async (u) => { const r = await P.createOrder(u, { items: ITEM }); return db.one('SELECT * FROM orders WHERE code=$1', [r.code]); };
  const get = (code) => db.one('SELECT * FROM orders WHERE code=$1', [code]);
  const audits = (action, target) => db.all('SELECT * FROM audit WHERE action=$1 AND target=$2 ORDER BY id', [action, target]);
  const cents = (o) => Math.round(Number(o.total) * 100);
  async function hook(type, object, id) {
    const ev = { id: id || 'evt_qa_' + rid(), object: 'event', type, data: { object } }; const payload = JSON.stringify(ev);
    const req = { body: Buffer.from(payload), headers: { 'stripe-signature': stripeLib.webhooks.generateTestHeaderString({ payload, secret: SECRET }) }, ip: '127.0.0.1' };
    const res = { code: 200, body: null, status(c) { this.code = c; return this; }, send(b) { this.body = b; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
    await P.webhook(req, res); return Object.assign(res, { evId: ev.id });
  }
  const piEvent = (pi) => Object.assign({}, pi, { latest_charge: pi.latest_charge.id });
  const payTest = async (o) => P.markPaid(o, 'test', 'test_' + rid(), 'Test Card', null, { amount: cents(o), currency: 'usd' });

  // ---------- B-F1 / C-5 ----------
  test('F1: a second payment on a paid order is recorded once, alerted and audited', async () => {
    const u = await trader('extra'); const o = await order(u);
    assert.equal(await payTest(o), 'paid');
    const pi = mkPi(o.code, cents(o)); ALERTS.length = 0;
    let r = await hook('payment_intent.succeeded', piEvent(pi)); assert.equal(r.code, 200);
    let cur = await get(o.code);
    assert.equal(cur.status, 'paid'); assert.equal(cur.provider, 'test', 'the order keeps the payment that paid it');
    assert.equal((cur.meta.extraPayments || []).length, 1);
    const x = cur.meta.extraPayments[0]; assert.equal(x.provider, 'stripe'); assert.equal(x.ref, pi.id); assert.equal(x.amount, Number(o.total)); assert.equal(x.currency, 'USD'); assert.ok(x.at); assert.equal(x.orderStatus, 'paid');
    assert.ok(ALERTS.some((a) => a.kind === 'order' && a.data.status === 'extra_payment' && a.data.providerRef === pi.id));
    assert.equal((await audits('order.extra_payment', o.code)).length, 1);
    // the same payment again: a new event id (checkout.session.completed for it) and the same event id again
    r = await hook('checkout.session.completed', { id: 'cs_qa_' + rid(), object: 'checkout.session', payment_status: 'paid', payment_intent: pi.id, amount_total: cents(o), currency: 'usd', metadata: { order: o.code } });
    assert.equal(r.code, 200);
    r = await hook('payment_intent.succeeded', piEvent(pi), r.evId);
    cur = await get(o.code); assert.equal(cur.meta.extraPayments.length, 1, 'recorded once'); assert.equal((await audits('order.extra_payment', o.code)).length, 1);
    // its refund in Stripe marks that entry
    pi.latest_charge.amount_refunded = pi.amount; pi.latest_charge.refunded = true;
    r = await hook('charge.refunded', pi.latest_charge); assert.equal(r.code, 200);
    cur = await get(o.code); assert.equal(cur.status, 'paid', 'the order itself is not refunded'); assert.equal(cur.meta.extraPayments[0].refunded, Number(o.total));
  });

  test('F1: a payment on a cancelled order goes back to review (pending, payReview.afterCancel), once', async () => {
    const u = await trader('cancel'); const o = await order(u);
    await db.q("UPDATE orders SET status='canceled', meta = meta || '{\"canceledWhy\":\"Account already reset\"}' WHERE id=$1", [o.id]);
    const pi = mkPi(o.code, cents(o)); ALERTS.length = 0;
    await hook('payment_intent.succeeded', piEvent(pi));
    let cur = await get(o.code);
    assert.equal(cur.status, 'pending'); assert.ok(cur.meta.payReview && cur.meta.payReview.afterCancel); assert.equal(cur.meta.payReview.ref, pi.id); assert.match(cur.meta.payReview.why, /cancelled \(Account already reset\)/);
    assert.ok(ALERTS.some((a) => a.data && a.data.status === 'review' && a.data.afterCancel));
    assert.equal((await audits('order.extra_payment', o.code)).length, 1); assert.equal((await audits('order.payreview', o.code)).length, 1);
    await hook('payment_intent.succeeded', piEvent(pi));
    cur = await get(o.code); assert.equal(cur.status, 'pending'); assert.equal((await audits('order.payreview', o.code)).length, 1, 'a repeat changes nothing');
    // Finance approves it: Stripe is read again (succeeded, not refunded) and the order is paid
    const staff = await db.one("SELECT id FROM users WHERE role IN ('admin','finance') ORDER BY id LIMIT 1");
    const r = await P.reviewOrder(staff.id, o.code, 'approve', 'qa');
    assert.equal(r.status, 'paid'); assert.equal((await get(o.code)).status, 'paid');
  });

  test('F1: another payment while an order is held for review is recorded; the held one again is not', async () => {
    const u = await trader('held'); const o = await order(u);
    const pi1 = mkPi(o.code, cents(o) - 100);
    await hook('payment_intent.succeeded', piEvent(pi1));
    let cur = await get(o.code); assert.ok(cur.meta.payReview, 'wrong amount held for review'); assert.ok(!cur.meta.extraPayments);
    await hook('payment_intent.succeeded', piEvent(pi1)); cur = await get(o.code); assert.ok(!cur.meta.extraPayments, 'the held payment again is not extra');
    const pi2 = mkPi(o.code, cents(o)); await hook('payment_intent.succeeded', piEvent(pi2));
    cur = await get(o.code); assert.equal(cur.status, 'pending'); assert.equal(cur.meta.payReview.ref, pi1.id); assert.equal(cur.meta.extraPayments.length, 1); assert.equal(cur.meta.extraPayments[0].ref, pi2.id);
  });

  test('F1: a Confirmo payment on an order cancelled with its invoice still open is held, not dropped', async () => {
    const u = await trader('crypto'); const o = await order(u);
    const r = await P.payOrder(u, o.code, { method: 'crypto' }, {}); assert.ok(r.redirect);
    const cur0 = await get(o.code); assert.equal(cur0.provider, 'confirmo'); const inv = ST.invoices[cur0.provider_ref];
    // the order is cancelled (a reprice that fails, packs switched off, a newer order): the invoice cannot be stopped
    await db.q("UPDATE orders SET status='canceled' WHERE id=$1", [o.id]);
    inv.status = 'paid'; const raw = JSON.stringify(inv); const sig = crypto.createHash('sha256').update(raw + 'qa-pw', 'utf8').digest('hex');
    const res = { status() { return this; }, send() { return this; }, json(b) { this.body = b; return this; } };
    await P.confirmoHook({ body: Buffer.from(raw), headers: { 'bp-signature': sig } }, res);
    const cur = await get(o.code); assert.equal(cur.status, 'pending'); assert.equal(cur.meta.payReview.provider, 'confirmo'); assert.equal(cur.meta.payReview.ref, inv.id);
  });

  test('F1: switching payment method stops the live payment first, or refuses', async () => {
    const u = await trader('switch'); const o = await order(u);
    let r = await P.payOrder(u, o.code, { method: 'card' }, {}); assert.ok(r.clientSecret);
    const pi1 = (await get(o.code)).provider_ref; assert.match(pi1, /^pi_qa_/);
    r = await P.payOrder(u, o.code, { method: 'crypto' }, {}); assert.ok(r.redirect);
    assert.equal(ST.pis[pi1].status, 'canceled', 'the PaymentIntent was cancelled before the invoice');
    const inv = (await get(o.code)).provider_ref; assert.match(inv, /^inv_qa_/);
    // the invoice is open: card is refused, crypto shows the same invoice again
    await assert.rejects(P.payOrder(u, o.code, { method: 'card' }, {}), (e) => e.status === 409 && /crypto payment/.test(e.message));
    const n = ST.invCreated; r = await P.payOrder(u, o.code, { method: 'crypto' }, {}); assert.equal(r.redirect, ST.invoices[inv].url); assert.equal(ST.invCreated, n, 'no second invoice');
    // Confirmo says it expired (the webhook was missed): card goes ahead
    ST.invoices[inv].status = 'expired'; r = await P.payOrder(u, o.code, { method: 'card' }, {}); assert.ok(r.clientSecret);
    assert.equal((await get(o.code)).meta.cryptoStatus, 'expired');
    // a PaymentIntent being processed cannot be stopped: a hosted page or crypto is refused
    const pi2 = (await get(o.code)).provider_ref; ST.pis[pi2].status = 'processing';
    await assert.rejects(P.payOrder(u, o.code, { method: 'crypto' }, {}), (e) => e.status === 409 && /already on its way/.test(e.message));
    await assert.rejects(P.payOrder(u, o.code, { method: 'stripe' }, {}), (e) => e.status === 409);
    // Stripe hosted page after a cancellable PaymentIntent: the PaymentIntent is cancelled, the page made
    ST.pis[pi2].status = 'requires_payment_method'; r = await P.payOrder(u, o.code, { method: 'stripe' }, {}); assert.ok(r.redirect); assert.equal(ST.pis[pi2].status, 'canceled');
    const cs = (await get(o.code)).provider_ref; assert.match(cs, /^cs_qa_/);
    r = await P.payOrder(u, o.code, { method: 'card' }, {}); assert.ok(r.clientSecret); assert.equal(ST.sessions[cs].status, 'expired', 'the open Checkout page was expired');
  });

  // Resets: the live lineup is FundedSky Trade only, and its evaluations cannot be reset (the reset-order paths stay for older
  // accounts). A reset is refused before any order is made.
  test('F1: a reset is refused on a FundedSky Trade evaluation, and no reset order is made', async () => {
    const u = await trader('reset'); const o = await order(u); await payTest(o);
    const acct = (await get(o.code)).meta.accounts[0]; assert.ok(acct);
    await assert.rejects(P.createResetOrder(u, { account: acct }), /cannot be reset/);
    assert.equal((await db.one("SELECT count(*)::int n FROM orders WHERE user_id=$1 AND kind='reset'", [u.id])).n, 0);
  });

  // ---------- launch audit F3: production with no processor ----------
  test('no processor and no test payments: card mode is off, a card is refused with 503 and nothing opens', async () => {
    const c0 = I.cfg; const e0 = process.env.ALLOW_TEST_PAYMENTS; const k0 = process.env.STRIPE_SECRET_KEY;
    I.cfg = async (id) => (['stripe', 'tailoredpay', 'confirmo'].includes(id) ? null : c0(id)); delete process.env.STRIPE_SECRET_KEY; process.env.ALLOW_TEST_PAYMENTS = '0';
    try {
      const m = await P.refreshMode(); assert.equal(m.card, 'off'); assert.equal(m.live, false); assert.equal(P.mode(), 'off');
      const u = await trader('off'); const o = await order(u);
      await assert.rejects(P.payOrder(u, o.code, { method: 'card', card: '4242 4242 4242 4242', exp: '12 / 40', cvc: '123' }, {}), (e) => e.status === 503 && /not available/.test(e.message));
      const cur = await get(o.code); assert.equal(cur.status, 'pending'); assert.ok(!cur.meta.accounts);
      process.env.ALLOW_TEST_PAYMENTS = '1'; assert.equal((await P.refreshMode()).card, 'test'); assert.equal(P.mode(), 'test');
    } finally { I.cfg = c0; if (e0 == null) delete process.env.ALLOW_TEST_PAYMENTS; else process.env.ALLOW_TEST_PAYMENTS = e0; process.env.STRIPE_SECRET_KEY = k0; await P.refreshMode(); }
  });
  test('the payment pages show no card fields or test-card text when card mode is off', () => {
    for (const f of ['Payment.dc.html', 'PaymentLoggedIn.dc.html']) {
      const h = fs.readFileSync(path.join(ROOT, 'web', 'pages', f), 'utf8');
      assert.match(h, /const cardOff = cfg\.card === 'off'/, f); assert.match(h, /Payments are unavailable right now\./, f);
      assert.match(h, /disabled="\{\{ payDis \}\}"/, f); assert.doesNotMatch(h, /st\.cfg \|\| \{ card: 'test' \}/, f + ': no test-mode default before the settings load');
    }
    const g = fs.readFileSync(path.join(ROOT, 'web', 'pages', 'Payment.dc.html'), 'utf8');
    assert.ok(g.indexOf("pm === 'none'") < g.indexOf("DC.api('/api/auth/signup'"), 'the guest page stops before the sign-up');
    const pj = fs.readFileSync(path.join(ROOT, 'web', 'runtime', 'pay.js'), 'utf8'); assert.doesNotMatch(pj, /P\.cfg = \{ card: 'test' \}/);
  });

  // ---------- B-F2 ----------
  test('F2: a late decline is ignored on a paid order and when Stripe says the PaymentIntent succeeded', async () => {
    const u = await trader('decl'); const o = await order(u); await payTest(o); ALERTS.length = 0;
    const pi = mkPi(o.code, cents(o), 'requires_payment_method', { last_payment_error: { message: 'Your card was declined.' } });
    await hook('payment_intent.payment_failed', piEvent(pi));
    let cur = await get(o.code); assert.ok(!cur.meta.lastDecline); assert.ok(!cur.meta.payfailSent); assert.ok(!ALERTS.some((a) => a.kind === 'decline'));
    const o2 = await order(u); const pi2 = mkPi(o2.code, cents(o2), 'succeeded', { last_payment_error: { message: 'Your card was declined.' } });
    await hook('payment_intent.payment_failed', Object.assign(piEvent(pi2), { status: 'requires_payment_method' }));
    cur = await get(o2.code); assert.ok(!cur.meta.lastDecline, 'Stripe now says it succeeded'); assert.ok(!ALERTS.some((a) => a.kind === 'decline'));
    const pi3 = mkPi(o2.code, cents(o2), 'requires_payment_method', { last_payment_error: { message: 'Your card was declined.' } });
    await hook('payment_intent.payment_failed', piEvent(pi3));
    cur = await get(o2.code); assert.equal(cur.meta.lastDecline, 'Your card was declined.'); assert.ok(ALERTS.some((a) => a.kind === 'decline' && a.data.order === o2.code));
  });

  // ---------- B-F3 ----------
  test('F3: a refund in Stripe on a held order is recorded and Approve is refused', async () => {
    const u = await trader('rvref'); const o = await order(u);
    const pi = mkPi(o.code, cents(o) + 500); await hook('payment_intent.succeeded', piEvent(pi));
    assert.ok((await get(o.code)).meta.payReview);
    pi.latest_charge.amount_refunded = pi.amount; pi.latest_charge.refunded = true;
    await hook('charge.refunded', pi.latest_charge);
    let cur = await get(o.code); assert.equal(cur.status, 'pending'); assert.equal(cur.meta.refundedAtProcessor.cents, pi.amount); assert.equal(cur.meta.payReview.charged.refunded, pi.amount);
    assert.equal((await audits('order.review_refunded', o.code)).length, 1);
    await hook('charge.refunded', pi.latest_charge); assert.equal((await audits('order.review_refunded', o.code)).length, 1, 'once');
    await assert.rejects(P.reviewOrder(null, o.code, 'approve', 'qa'), /already refunded/);
    // Refund closes it without sending a second refund
    const n = ST.refunds.length; const r = await P.reviewOrder(null, o.code, 'refund', 'qa'); assert.ok(r.manual); assert.equal(ST.refunds.length, n);
    cur = await get(o.code); assert.equal(cur.status, 'canceled');
  });
  test('F3: Approve reads the PaymentIntent again even when no refund event arrived', async () => {
    const u = await trader('rvref2'); const o = await order(u);
    const pi = mkPi(o.code, cents(o) + 500); await hook('payment_intent.succeeded', piEvent(pi));
    pi.latest_charge.amount_refunded = 500;
    await assert.rejects(P.reviewOrder(null, o.code, 'approve', 'qa'), /already refunded in Stripe/);
    const cur = await get(o.code); assert.equal(cur.status, 'pending'); assert.equal(cur.meta.refundedAtProcessor.cents, 500);
    const o2 = await order(u); const pi2 = mkPi(o2.code, cents(o2) + 500); await hook('payment_intent.succeeded', piEvent(pi2));
    pi2.latest_charge.disputed = true; await assert.rejects(P.reviewOrder(null, o2.code, 'approve', 'qa'), /disputed/);
  });

  // ---------- B-F4 ----------
  test('F4: a part refund in Stripe is recorded without closing anything; the rest refunds the order', async () => {
    const u = await trader('part'); const o = await order(u); const pi = mkPi(o.code, cents(o));
    await hook('payment_intent.succeeded', piEvent(pi)); let cur = await get(o.code); assert.equal(cur.status, 'paid'); const acct = cur.meta.accounts[0];
    pi.latest_charge.amount_refunded = 5000; ALERTS.length = 0;
    await hook('charge.refunded', pi.latest_charge); await hook('charge.refunded', pi.latest_charge);
    cur = await get(o.code); assert.equal(cur.status, 'paid'); assert.equal(cur.meta.processorRefunded.cents, 5000);
    assert.equal((await db.one('SELECT phase FROM accounts WHERE id=$1', [acct])).phase, 'active');
    assert.equal((await audits('order.partial_refund', o.code)).length, 1); assert.ok(ALERTS.some((a) => a.data && a.data.status === 'partial_refund'));
    pi.latest_charge.amount_refunded = pi.amount; pi.latest_charge.refunded = true;
    await hook('charge.refunded', pi.latest_charge);
    cur = await get(o.code); assert.equal(cur.status, 'refunded'); assert.equal((await db.one('SELECT phase FROM accounts WHERE id=$1', [acct])).phase, 'closed');
  });

  test('F4: after a part refund in Stripe, a Finance refund sends, states and records only the rest', async () => {
    const M = require(path.join(ROOT, 'server', 'mail.js')); const t0 = M.t; const MAILS = []; M.t = (k, uid, vars) => { MAILS.push({ k, uid, vars }); };
    try {
      const u = await trader('part2'); const o = await order(u); const pi = mkPi(o.code, cents(o));
      await hook('payment_intent.succeeded', piEvent(pi)); pi.latest_charge.amount_refunded = 5000;
      await hook('charge.refunded', pi.latest_charge);
      const left = Math.round(Number(o.total) * 100 - 5000) / 100; const usd = require(path.join(ROOT, 'server', 'util.js')).usd;
      const pv = await P.refundPreview(o.code); assert.equal(pv.refundable, left); assert.equal(pv.processorRefunded, 50);
      // the receipt and the Back Office order list show the part refund while the order stays paid
      let cur = await get(o.code); let html = P.receiptHtml({ o: cur, u, co: {}, staff: false });
      assert.match(html, /of it was refunded/); assert.match(html, /class="rfd"><td>Refunded/);
      const n = ST.refunds.length;
      const r = await P.refund(null, o.code, 'qa rest', { confirm: true }); assert.ok(r.ok);
      assert.equal(ST.refunds.length - n, 1); const sent = ST.refunds[ST.refunds.length - 1]; assert.equal(sent.amount, Math.round(left * 100), 'Stripe is asked for the rest only, by amount');
      cur = await get(o.code); assert.equal(cur.status, 'refunded'); assert.equal(Number(cur.meta.refundAmount), left, 'the ledger records what this refund sent');
      const mail = MAILS.find((x) => x.k === 'refund' && x.uid === u.id); assert.ok(mail); assert.equal(mail.vars.amount, usd(left));
      const bell = await db.one("SELECT body FROM notifications WHERE user_id=$1 AND title LIKE 'Refund for %' ORDER BY id DESC LIMIT 1", [u.id]); assert.ok(bell.body.startsWith(usd(left) + ' is on its way back'), bell.body);
      const au = await audits('order.refund', o.code); assert.equal(au.length, 1); assert.equal(Number(au[0].meta.amount), left); assert.equal(Number(au[0].meta.processorRefunded), 50);
      html = P.receiptHtml({ o: cur, u, co: {}, staff: false }); assert.equal((html.match(/class="rfd"/g) || []).length, 2, 'both refunds on the receipt');
      // without a part refund, the refund is the whole total and Stripe gets no amount (the rest of the charge)
      const o2 = await order(u); const pi2 = mkPi(o2.code, cents(o2)); await hook('payment_intent.succeeded', piEvent(pi2));
      assert.equal((await P.refundPreview(o2.code)).refundable, Number(o2.total));
      await P.refund(null, o2.code, 'qa', { confirm: true }); assert.ok(!(await get(o2.code)).meta.refundAmount);
      assert.equal(ST.refunds[ST.refunds.length - 1].key, 'refund-' + o2.code);
    } finally { M.t = t0; }
  });

  test('F4: charge.dispute.closed lost settles once; won reopens the paused accounts', async () => {
    const u = await trader('dlost'); const o = await order(u); const pi = mkPi(o.code, cents(o)); await hook('payment_intent.succeeded', piEvent(pi));
    let cur = await get(o.code); const acct = cur.meta.accounts[0]; const earned = cur.meta.earned != null ? Number(cur.meta.earned) : Math.floor(Number(cur.total));
    const dp = { id: 'dp_qa_' + rid(), object: 'dispute', amount: cents(o), charge: pi.latest_charge.id, payment_intent: pi.id, reason: 'fraudulent', status: 'needs_response' };
    await hook('charge.dispute.created', dp);
    assert.equal((await db.one('SELECT v FROM kv WHERE k=$1', ['dispute.' + dp.id])).v.status, 'open');
    assert.equal((await db.one('SELECT sim FROM accounts WHERE id=$1', [acct])).sim.paused, true);
    const pts0 = (await db.one('SELECT points FROM users WHERE id=$1', [u.id])).points;
    await hook('charge.dispute.closed', Object.assign({}, dp, { status: 'lost' }));
    await hook('charge.dispute.closed', Object.assign({}, dp, { status: 'lost' }));
    const v = (await db.one('SELECT v FROM kv WHERE k=$1', ['dispute.' + dp.id])).v; assert.equal(v.status, 'lost'); assert.equal(v.closedVia, 'stripe');
    assert.equal((await db.one('SELECT phase FROM accounts WHERE id=$1', [acct])).phase, 'closed');
    assert.equal((await get(o.code)).meta.chargeback, 'lost');
    const pts1 = (await db.one('SELECT points FROM users WHERE id=$1', [u.id])).points; assert.equal(pts0 - pts1, Math.min(earned, pts0), 'credits the order earned taken back once');
    const au = await audits('dispute.update', dp.id); assert.equal(au.length, 1); assert.equal(au[0].meta.via, 'stripe'); assert.equal(au[0].meta.status, 'lost');
    // won (and an inquiry closed with no chargeback) reopens
    const u2 = await trader('dwon'); const o2 = await order(u2); const pi2 = mkPi(o2.code, cents(o2)); await hook('payment_intent.succeeded', piEvent(pi2));
    const acct2 = (await get(o2.code)).meta.accounts[0];
    const dp2 = { id: 'dp_qa_' + rid(), object: 'dispute', amount: cents(o2), charge: pi2.latest_charge.id, payment_intent: pi2.id, reason: 'general', status: 'needs_response' };
    await hook('charge.dispute.created', dp2); assert.equal((await db.one('SELECT sim FROM accounts WHERE id=$1', [acct2])).sim.paused, true);
    await hook('charge.dispute.closed', Object.assign({}, dp2, { status: 'won' }));
    const a2 = await db.one('SELECT phase, sim FROM accounts WHERE id=$1', [acct2]); assert.equal(a2.phase, 'active'); assert.ok(!a2.sim.paused);
    assert.equal((await db.one('SELECT v FROM kv WHERE k=$1', ['dispute.' + dp2.id])).v.status, 'won');
    assert.ok((await db.one('SELECT reinstated_at FROM accounts WHERE id=$1', [acct2])).reinstated_at, 'the inactivity clock restarts (reinstated_at)');
    // a staff close before the processor's result: kept; a different result is raised
    ALERTS.length = 0; await db.q("UPDATE kv SET v = v || '{\"status\":\"accepted\"}' WHERE k=$1", ['dispute.' + dp2.id]);
    await hook('charge.dispute.closed', Object.assign({}, dp2, { status: 'warning_closed' }));
    const v2 = (await db.one('SELECT v FROM kv WHERE k=$1', ['dispute.' + dp2.id])).v; assert.equal(v2.status, 'accepted'); assert.equal(v2.processorStatus, 'warning_closed');
    assert.ok(ALERTS.some((a) => a.kind === 'dispute' && /says won/.test(a.text))); assert.equal((await audits('dispute.processor_result', dp2.id)).length, 1);
  });

  test('F4: a dispute closed whose opening event never arrived is recorded, then closed', async () => {
    const u = await trader('dlate'); const o = await order(u); const pi = mkPi(o.code, cents(o)); await hook('payment_intent.succeeded', piEvent(pi));
    const dp = { id: 'dp_qa_' + rid(), object: 'dispute', amount: cents(o), charge: pi.latest_charge.id, payment_intent: pi.id, reason: 'fraudulent', status: 'lost' };
    await hook('charge.dispute.closed', dp);
    assert.equal((await db.one('SELECT v FROM kv WHERE k=$1', ['dispute.' + dp.id])).v.status, 'lost');
  });

  test('F4: a webhook close and a staff close on the same dispute settle only once', async () => {
    const staff = await db.one("SELECT id FROM users WHERE role IN ('admin','finance') ORDER BY id LIMIT 1");
    for (const first of ['both', 'staff', 'stripe']) {
      const u = await trader('dboth'); const o = await order(u); const pi = mkPi(o.code, cents(o)); await hook('payment_intent.succeeded', piEvent(pi));
      const cur = await get(o.code); const acct = cur.meta.accounts[0]; const earned = cur.meta.earned != null ? Number(cur.meta.earned) : Math.floor(Number(cur.total));
      const dp = { id: 'dp_qa_' + rid(), object: 'dispute', amount: cents(o), charge: pi.latest_charge.id, payment_intent: pi.id, reason: 'fraudulent', status: 'needs_response' };
      await hook('charge.dispute.created', dp);
      const pts0 = (await db.one('SELECT points FROM users WHERE id=$1', [u.id])).points;
      const staffClose = () => P.disputeClosed(dp.id, 'lost', staff.id, { via: 'staff' });
      const stripeClose = () => hook('charge.dispute.closed', Object.assign({}, dp, { status: 'lost' }));
      if (first === 'both') await Promise.all([staffClose(), stripeClose()]);
      else if (first === 'staff') { assert.ok(!(await staffClose()).already); await stripeClose(); }
      else { await stripeClose(); assert.equal((await staffClose()).already, true, 'a staff close after the webhook finds it decided'); }
      const v = (await db.one('SELECT v FROM kv WHERE k=$1', ['dispute.' + dp.id])).v; assert.equal(v.status, 'lost'); assert.equal(v.processorStatus, 'lost', 'the processor result is kept next to the staff close');
      assert.equal((await audits('dispute.update', dp.id)).length, 1, first + ': one close');
      const pts1 = (await db.one('SELECT points FROM users WHERE id=$1', [u.id])).points; assert.equal(pts0 - pts1, Math.min(earned, pts0), first + ': credits taken back once');
      assert.equal((await db.one('SELECT phase FROM accounts WHERE id=$1', [acct])).phase, 'closed');
      assert.equal((await audits('dispute.processor_result', dp.id)).length, 0, 'the same result is not raised');
    }
  });

  test('F3: Approve and a refund in Stripe at the same moment: settle refuses the approval once a refund is recorded', async () => {
    const u = await trader('race'); const o = await order(u);
    const pi = mkPi(o.code, cents(o) + 500); await hook('payment_intent.succeeded', piEvent(pi));
    const held = await get(o.code); assert.ok(held.meta.payReview);
    // charge.refunded recorded between reviewOrder's own Stripe read and settle's row lock
    await db.q("UPDATE orders SET meta = meta || jsonb_build_object('refundedAtProcessor', $2::jsonb) WHERE id=$1", [held.id, JSON.stringify({ cents: pi.amount, amount: pi.amount / 100, full: true })]);
    const rv = held.meta.payReview; const staff = await db.one("SELECT id FROM users WHERE role IN ('admin','finance') ORDER BY id LIMIT 1");
    await assert.rejects(P.markPaid(held, rv.provider, rv.ref, rv.method, rv.fp || null, rv.charged, staff.id), (e) => e.status === 409 && /already refunded/.test(e.message));
    const cur = await get(o.code); assert.equal(cur.status, 'pending'); assert.ok(cur.meta.payReview); assert.ok(!cur.meta.accounts, 'no accounts opened');
    // the other order: Approve went through first, then the refund event arrives: the order is refunded as a paid one
    const o2 = await order(u); const pi2 = mkPi(o2.code, cents(o2) + 500); await hook('payment_intent.succeeded', piEvent(pi2));
    assert.equal((await P.reviewOrder(staff.id, o2.code, 'approve', 'qa')).status, 'paid');
    pi2.latest_charge.amount_refunded = pi2.amount; pi2.latest_charge.refunded = true;
    await hook('charge.refunded', pi2.latest_charge); assert.equal((await get(o2.code)).status, 'refunded');
  });

  // ---------- C-6 ----------
  test('C-6: two refunds at once: one goes through, with an idempotency key; the other is refused', async () => {
    const u = await trader('dbl'); const o = await order(u); const pi = mkPi(o.code, cents(o)); await hook('payment_intent.succeeded', piEvent(pi));
    ST.refundDelay = 300; const n = ST.refunds.length;
    const rs = await Promise.allSettled([P.refund(null, o.code, 'qa one', { confirm: true }), P.refund(null, o.code, 'qa two', { confirm: true })]);
    ST.refundDelay = 0;
    assert.equal(rs.filter((x) => x.status === 'fulfilled').length, 1); const no = rs.find((x) => x.status === 'rejected'); assert.equal(no.reason.status, 409);
    assert.equal(ST.refunds.length - n, 1); assert.equal(ST.refunds[ST.refunds.length - 1].key, 'refund-' + o.code);
    const cur = await get(o.code); assert.equal(cur.status, 'refunded'); assert.ok(!cur.meta.refunding);
    assert.equal((await audits('order.refund', o.code)).length, 1);
    // the processor's event for our own refund changes nothing
    await hook('charge.refunded', pi.latest_charge); assert.equal((await audits('order.refund', o.code)).length, 1);
  });
  test('C-6: a processor failure gives the claim back; a stuck claim can be taken again and Stripe returns the same refund', async () => {
    const u = await trader('fail'); const o = await order(u); const pi = mkPi(o.code, cents(o)); await hook('payment_intent.succeeded', piEvent(pi));
    ST.refundFail = 'Refund failed at the bank';
    await assert.rejects(P.refund(null, o.code, 'qa', { confirm: true }), /Refund failed/);
    ST.refundFail = null;
    let cur = await get(o.code); assert.equal(cur.status, 'paid'); assert.ok(!cur.meta.refunding); assert.equal((await audits('order.refund_failed', o.code)).length, 1);
    // a claim from a server that stopped mid-refund: refused while fresh, taken again after 10 minutes
    await db.q("UPDATE orders SET status='refunding', meta = meta || jsonb_build_object('refunding', jsonb_build_object('at', now())) WHERE id=$1", [o.id]);
    await assert.rejects(P.refund(null, o.code, 'qa', { confirm: true }), /being refunded/);
    await hook('charge.refunded', pi.latest_charge).then((r) => assert.equal(r.code, 200, 'nothing refunded at Stripe yet: no amount, nothing to do'));
    await db.q("UPDATE orders SET meta = jsonb_set(meta, '{refunding,at}', to_jsonb(now() - interval '20 minutes')) WHERE id=$1", [o.id]);
    const r = await P.refund(null, o.code, 'qa', { confirm: true }); assert.ok(r.ok);
    cur = await get(o.code); assert.equal(cur.status, 'refunded');
    assert.equal(ST.refunds[ST.refunds.length - 1].key, 'refund-' + o.code + '-t1', 'a new key after the refusal Stripe answered');
  });
}
