#!/usr/bin/env node
// Tests for server/mk_send.js and server/mk_spend.js (docs/plans/marketing-board.md, section 5 C).
//
//   node --test tools/qa/mk_send.test.js                                                     pure tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/mk_send.test.js   also the queue tests
//
// The queue tests run only against a local database (localhost or /tmp, named fs or fs_<lane>) and never with NODE_ENV=production.
// They make one user @mkfixture.local with its own events, touches and outbox rows, switch the Meta and Google integrations on
// with dummy values (not keys), and put everything back at the end. Nothing leaves the machine: the transport is mocked.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');

const SERVER = path.join(__dirname, '..', '..', 'server');
process.env.MK_TRANSPORT = 'mock'; delete process.env.MK_STUB_BASE;
const S = require(path.join(SERVER, 'mk_send.js'));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const DAY = 86400000;

// ---------- hashing (known vectors) ----------
test('sha256 known vectors', () => {
  assert.equal(S.sha('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(S.sha('test@example.com'), '973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b');
});
test('email: trimmed and lowercased; Google removes gmail dots', () => {
  assert.equal(S.hashEmail('  Test@Example.COM ', 'meta'), '973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b');
  assert.equal(S.norm('email', 'John.Doe@Gmail.com', 'google'), 'johndoe@gmail.com');
  assert.equal(S.norm('email', 'John.Doe@googlemail.com', 'google'), 'johndoe@googlemail.com');
  assert.equal(S.norm('email', 'John.Doe@Gmail.com', 'meta'), 'john.doe@gmail.com');
  assert.equal(S.norm('email', 'John.Doe@outlook.com', 'google'), 'john.doe@outlook.com');
  assert.equal(S.hashEmail('not an email', 'meta'), null);
  assert.equal(S.hashEmail('', 'meta'), null);
});
test('phone: E.164; Meta digits only, others with +', () => {
  assert.equal(S.norm('phone', '+1 (555) 555-0124', 'meta'), '15555550124');
  assert.equal(S.norm('phone', '+1 5555550124', 'google'), '+15555550124');
  assert.equal(S.norm('phone', '+44 20 7946 0958', 'tiktok'), '+442079460958');
  assert.equal(S.norm('phone', '0044 20 7946 0958', 'x'), '+442079460958');
  assert.equal(S.norm('phone', '555-555-0124', 'meta', 'United States'), '15555550124');
  assert.equal(S.norm('phone', '555-555-0124', 'meta', 'Germany'), '', 'no country code and not US/CA: left out');
  assert.equal(S.hashPhone('+1 5555550124', 'meta'), sha('15555550124'));
  assert.equal(S.hashPhone('+1 5555550124', 'google'), sha('+15555550124'));
  assert.equal(S.hashPhone('12', 'meta'), null);
});

// ---------- payloads ----------
const NOW = Date.parse('2026-12-01T15:00:00Z');
const AT = new Date(NOW - 2 * 3600000).toISOString();
const ev = { kind: 'purchase', id: 1, tid: 'FS123456', order_code: 'FS-ORD-1', amount: 149, at: AT, currency: 'USD', sourceUrl: 'https://checkout.fundedsky.com/' };
const touch = (platform, click_kind, click_id, agoDays) => ({ vid: 'v1', platform, at: new Date(NOW - agoDays * DAY).toISOString(), click_kind, click_id });
const person = (touches, extra) => Object.assign({ tid: 'FS123456', email: 'Jane.Roe@Gmail.com', phone: '+1 555 555 0199', country: 'United States', visitors: [{ vid: 'v1', consent: 'a1', withdrawn_at: null }], touches }, extra || {});
const OPTS = { now: NOW, windowDays: 28, requireTouch: true };
const noRaw = (o) => { const s = JSON.stringify(o); assert.ok(!/jane|roe|gmail|555|0199/i.test(s), 'no raw email or phone in ' + s); };

test('Meta payload snapshot (purchase, fbclid)', () => {
  const b = S.buildPayload('meta', ev, person([touch('meta', 'fbclid', 'IwAR0abc', 3)]), OPTS);
  assert.equal(b.skip, undefined);
  const e = b.payload.data[0];
  assert.deepEqual(b.payload, { data: [{ event_name: 'Purchase', event_time: Math.floor(Date.parse(AT) / 1000), event_id: 'fs_purchase_FS-ORD-1', action_source: 'website', event_source_url: 'https://checkout.fundedsky.com/',
    user_data: { em: [sha('jane.roe@gmail.com')], ph: [sha('15555550199')], external_id: [sha('FS123456')], fbc: 'fb.1.' + (NOW - 3 * DAY) + '.IwAR0abc' },
    custom_data: { currency: 'USD', value: 149, order_id: 'FS-ORD-1' } }] });
  assert.match(e.user_data.fbc, /^fb\.1\.\d{13}\.IwAR0abc$/);
  noRaw(b.payload);
});
test('Google payload snapshot (purchase, gclid, enhanced conversions, consent)', () => {
  const b = S.buildPayload('google', ev, person([touch('google', 'gclid', 'Cj0KCQ', 1)]), OPTS);
  assert.deepEqual(b.payload, { action: 'purchase', conversion: { conversionDateTime: new Date(Date.parse(AT)).toISOString().replace('T', ' ').replace(/\.\d+Z$/, '+00:00'), orderId: 'FS-ORD-1', consent: { adUserData: 'GRANTED' },
    conversionValue: 149, currencyCode: 'USD', gclid: 'Cj0KCQ', userIdentifiers: [{ hashedEmail: sha('janeroe@gmail.com'), userIdentifierSource: 'FIRST_PARTY' }, { hashedPhoneNumber: sha('+15555550199'), userIdentifierSource: 'FIRST_PARTY' }] } });
  noRaw(b.payload);
});
test('TikTok payload snapshot (signup, ttclid)', () => {
  const b = S.buildPayload('tiktok', Object.assign({}, ev, { kind: 'signup', order_code: null, amount: 0, sourceUrl: 'https://app.fundedsky.com/signup' }), person([touch('tiktok', 'ttclid', 'E.C.P.x', 0.5)]), OPTS);
  assert.equal(b.eventId, 'fs_signup_FS123456');
  assert.deepEqual(b.payload, { data: [{ event: 'CompleteRegistration', event_time: Math.floor(Date.parse(AT) / 1000), event_id: 'fs_signup_FS123456', user: { email: sha('jane.roe@gmail.com'), phone: sha('+15555550199'), external_id: sha('FS123456'), ttclid: 'E.C.P.x' }, page: { url: 'https://app.fundedsky.com/signup' } }] });
  noRaw(b.payload);
});
test('X payload snapshot (purchase, twclid)', () => {
  const b = S.buildPayload('x', ev, person([touch('x', 'twclid', 'tw123', 2)]), OPTS);
  assert.deepEqual(b.payload, { conversion: { conversion_time: new Date(Date.parse(AT)).toISOString(), conversion_id: 'fs_purchase_FS-ORD-1', identifiers: [{ twclid: 'tw123' }, { hashed_email: sha('jane.roe@gmail.com') }, { hashed_phone_number: sha('+15555550199') }], action: 'purchase', value: 149, price_currency: 'USD', number_items: 1 } });
  noRaw(b.payload);
});
test('finalize adds IP and user agent only to the request, and the account ids from Settings', async () => {
  const b = S.buildPayload('meta', ev, person([touch('meta', 'fbclid', 'f', 1)]), OPTS);
  const req = await S.finalize('meta', b.payload, { pixelId: '999', accessToken: 'dummy-token-value' }, { ip: '198.51.100.7', ua: 'UA/1' });
  const body = JSON.parse(req.body);
  assert.equal(body.data[0].user_data.client_ip_address, '198.51.100.7');
  assert.equal(body.data[0].user_data.client_user_agent, 'UA/1');
  assert.equal(b.payload.data[0].user_data.client_ip_address, undefined, 'the stored payload is not changed');
  assert.ok(!req.url.includes('dummy-token-value'), 'the token is in a header, not the URL');
  assert.match(req.url, new RegExp('/' + S.VERSIONS.meta.replace('.', '\\.') + '/999/events$'));
  const x = await S.finalize('x', S.buildPayload('x', ev, person([touch('x', 'twclid', 't', 1)]), OPTS).payload, { pixelId: 'o1', purchaseEventId: 'tw-o1-e1', consumerKey: 'ck', consumerSecret: 'cs', accessToken: 'at', accessSecret: 'as' }, { ip: '198.51.100.7', ua: 'UA/1' });
  assert.match(x.headers.Authorization, /^OAuth oauth_consumer_key="ck".*oauth_signature="[^"]+"/);
  assert.equal(JSON.parse(x.body).conversions[0].event_id, 'tw-o1-e1');
});

// ---------- consent rules ----------
test('skipped without consent, after withdrawal, or without a matching touch', () => {
  const t = [touch('meta', 'fbclid', 'f', 3)];
  assert.match(S.buildPayload('meta', ev, person(t, { visitors: [] }), OPTS).skip, /No cookie consent/);
  assert.match(S.buildPayload('meta', ev, person(t, { visitors: [{ vid: 'v1', consent: 'a1', withdrawn_at: AT }] }), OPTS).skip, /withdrew/);
  assert.match(S.buildPayload('meta', ev, person(t, { visitors: [{ vid: 'v1', consent: 'a1' }, { vid: 'v2', consent: 'a0' }] }), OPTS).skip, /withdrew/);
  assert.match(S.buildPayload('meta', ev, person([touch('google', 'gclid', 'g', 3)]), OPTS).skip, /No Meta visit in the 28 days/);
  assert.match(S.buildPayload('meta', ev, person([touch('meta', 'fbclid', 'f', 30)]), OPTS).skip, /No Meta visit/);
  assert.match(S.buildPayload('meta', ev, person([Object.assign(touch('meta', 'fbclid', 'f', 3), { vid: 'other' })]), OPTS).skip, /No Meta visit/, 'touch of another browser');
  assert.match(S.buildPayload('meta', ev, person([touch('meta', 'fbclid', 'f', -1)]), OPTS).skip, /No Meta visit/, 'a touch after the sale does not count');
  // requireTouch off: consent is still required, the touch is not
  assert.ok(S.buildPayload('meta', ev, person([], {}), Object.assign({}, OPTS, { requireTouch: false })).payload);
  assert.match(S.buildPayload('meta', ev, person([], { visitors: [] }), Object.assign({}, OPTS, { requireTouch: false })).skip, /No cookie consent/);
});
test('test accounts and events past the platform window are skipped', () => {
  assert.match(S.buildPayload('meta', ev, person([touch('meta', 'fbclid', 'f', 1)], { test: true }), OPTS).skip, /Test account/);
  const old = Object.assign({}, ev, { at: new Date(NOW - 8 * DAY).toISOString() });
  assert.match(S.buildPayload('meta', old, person([touch('meta', 'fbclid', 'f', 9)]), OPTS).skip, /7-day window/);
  assert.ok(S.buildPayload('google', old, person([touch('google', 'gclid', 'g', 9)]), OPTS).payload, 'Google keeps 90 days');
});
test('refunds: Google retraction or restatement; other platforms not sent', () => {
  const r = Object.assign({}, ev, { kind: 'refund', amount: -149, purchaseAmount: 149, netAfter: 0 });
  assert.deepEqual(S.buildPayload('google', r, {}, OPTS).payload.adjustment, { adjustmentType: 'RETRACTION', adjustmentDateTime: S.buildPayload('google', ev, person([touch('google', 'gclid', 'g', 1)]), OPTS).payload.conversion.conversionDateTime, orderId: 'FS-ORD-1' });
  const part = S.buildPayload('google', Object.assign({}, r, { amount: -49, netAfter: 100 }), {}, OPTS).payload.adjustment;
  assert.equal(part.adjustmentType, 'RESTATEMENT'); assert.deepEqual(part.restatementValue, { adjustedValue: 100, currencyCode: 'USD' });
  assert.equal(S.buildPayload('google', Object.assign({}, r, { kind: 'chargeback' }), {}, OPTS).eventId, 'fs_chargeback_FS-ORD-1');
  for (const p of ['meta', 'tiktok', 'x']) assert.match(S.buildPayload(p, r, {}, OPTS).skip, /not sent/);
});
test('transport: MK_TRANSPORT is ignored in production', () => {
  const keep = { n: process.env.NODE_ENV, t: process.env.MK_TRANSPORT, s: process.env.MK_STUB_BASE };
  try {
    process.env.MK_TRANSPORT = 'mock'; process.env.NODE_ENV = 'development'; assert.equal(S.transport.mode(), 'mock');
    process.env.MK_TRANSPORT = 'mock-fail'; assert.equal(S.transport.mode(), 'mock-fail');
    delete process.env.MK_TRANSPORT; assert.equal(S.transport.mode(), 'mock', 'outside production nothing goes out by default');
    process.env.MK_STUB_BASE = 'http://127.0.0.1:1'; assert.equal(S.transport.mode(), 'stub');
    process.env.NODE_ENV = 'production'; process.env.MK_TRANSPORT = 'mock'; assert.equal(S.transport.mode(), 'live');
  } finally { process.env.NODE_ENV = keep.n; if (keep.t == null) delete process.env.MK_TRANSPORT; else process.env.MK_TRANSPORT = keep.t; if (keep.s == null) delete process.env.MK_STUB_BASE; else process.env.MK_STUB_BASE = keep.s; if (keep.n == null) delete process.env.NODE_ENV; }
});
test('scrub removes key values from error text', () => {
  assert.equal(S.scrub('bad token dummy-token-value here', { accessToken: 'dummy-token-value', pixelId: '1' }), 'bad token ••• here');
});
test('CSV parser: quotes, commas, CRLF and line numbers', () => {
  const P = require(path.join(SERVER, 'mk_spend.js')).parseCsv;
  const r = P('date,campaign\r\n2026-11-01,"A, B"\r\n\r\n2026-11-02,"say ""hi"""\n');
  assert.deepEqual(r, [{ line: 1, cells: ['date', 'campaign'] }, { line: 2, cells: ['2026-11-01', 'A, B'] }, { line: 4, cells: ['2026-11-02', 'say "hi"'] }]);
});

// ---------- queue tests (local database only) ----------
const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));

test('queue: enqueue, dedupe, backoff, dead, window, retry, purge, spend', { skip: DB_OK ? false : 'set DATABASE_URL to a local lane database' }, async (t) => {
  const db = require(path.join(SERVER, 'db.js'));
  const I = require(path.join(SERVER, 'integrations.js'));
  const SP = require(path.join(SERVER, 'mk_spend.js'));
  const tag = crypto.randomBytes(4).toString('hex');
  const DUMMY = 'dummy-not-a-key-' + tag;
  const saved = await db.all("SELECT * FROM integrations WHERE id IN ('meta_capi','google_ads')");
  const savedSettings = await db.one("SELECT v FROM kv WHERE k='mk.settings'");
  const errs = []; const origErr = console.error; console.error = (...a) => { errs.push(a.join(' ')); };
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,phone,country) VALUES($1,$2,'x','+1 555 555 0177','United States') RETURNING id, tid", ['MKS' + tag, `mksend-${tag}@mkfixture.local`]);
  const eids = [];
  const addEvent = async (kind, code, at, amount) => { const r = await db.one('INSERT INTO mk_events(kind,user_id,order_code,amount,at,day,ext_key) VALUES($1,$2,$3,$4,$5,($5::timestamptz AT TIME ZONE \'America/New_York\')::date,$6) RETURNING id', [kind, u.id, code, amount, at, kind + ':' + code]); eids.push(r.id); return r.id; };
  try {
    await db.q("DELETE FROM kv WHERE k='mk.settings'");
    await I.save('meta_capi', { config: { pixelId: '1234567890', accessToken: DUMMY, adAccountId: 'act_111' }, enabled: true });
    await I.save('google_ads', { config: { customerId: '123-456-7890', developerToken: DUMMY, clientId: 'c.apps.googleusercontent.com', clientSecret: DUMMY, refreshToken: DUMMY, purchaseAction: '555' }, enabled: true });
    I.bust();
    const vid = 'ffff' + tag + '0'.repeat(20);
    await db.q("INSERT INTO mk_visitors(vid,user_id,consent) VALUES($1,$2,'a1')", [vid, u.id]);
    await db.q("INSERT INTO mk_touches(vid,user_id,at,day,kind,platform,click_id,click_kind) VALUES($1,$2,now()-interval '2 days',current_date,'click','meta','fbTEST','fbclid')", [vid, u.id]);
    await db.q("INSERT INTO sessions(token,user_id,ua,ip,expires_at,hashed) VALUES($1,$2,'TestUA/9','198.51.100.23',now()+interval '1 day',true)", [sha('mks' + tag), u.id]);
    const buy = await addEvent('purchase', 'MKS-' + tag, new Date(Date.now() - 3600000), 99);

    // the master switch (settings.tracking) is off by default: enqueue writes nothing and drain sends nothing
    assert.deepEqual(await S.enqueue([buy]), { added: 0, skipped: 0, off: true });
    assert.equal((await db.one('SELECT count(*)::int n FROM mk_outbox WHERE mk_event_id=$1', [buy])).n, 0, 'nothing queued while tracking is off');
    assert.equal((await S.drain({ limit: 500 })).off, true);
    await db.q("INSERT INTO kv(k,v) VALUES('mk.settings',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify({ tracking: true })]);

    // enqueue twice -> one row per platform. Meta has a touch; Google has none, so it is skipped with the reason
    const a = await S.enqueue([buy]); const b = await S.enqueue([buy]);
    assert.deepEqual(a, { added: 1, skipped: 1 }); assert.deepEqual(b, { added: 0, skipped: 0 });
    const rows = await db.all('SELECT platform,status,last_error,payload FROM mk_outbox WHERE mk_event_id=$1 ORDER BY platform', [buy]);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].platform, 'google'); assert.equal(rows[0].status, 'skipped'); assert.match(rows[0].last_error, /No Google Ads visit/); assert.equal(rows[0].payload, null);
    assert.equal(rows[1].status, 'queued');
    const stored = JSON.stringify(rows[1].payload);
    assert.ok(!/198\.51\.100\.23|TestUA|mksend|5550177/.test(stored), 'no IP, user agent, raw email or phone stored');

    // mock-fail: 1, 5, 30, 120, 720, 1440 minutes, then dead
    process.env.MK_TRANSPORT = 'mock-fail';
    const meta = await db.one("SELECT id FROM mk_outbox WHERE mk_event_id=$1 AND platform='meta'", [buy]);
    const gaps = [];
    for (let i = 1; i <= 7; i++) {
      await db.q('UPDATE mk_outbox SET next_at=now() WHERE id=$1', [meta.id]);
      await S.drain({ limit: 500 });
      const r = await db.one("SELECT status, attempts, round(extract(epoch FROM next_at-now())/60) AS mins, last_error FROM mk_outbox WHERE id=$1", [meta.id]);
      assert.equal(r.attempts, i);
      if (i < 7) { assert.equal(r.status, 'failed'); gaps.push(Number(r.mins)); } else assert.equal(r.status, 'dead');
      assert.ok(!String(r.last_error).includes(DUMMY));
    }
    assert.deepEqual(gaps, S.BACKOFF_MIN);

    // retry a dead row inside the window -> queued with fresh retries, then mock success sends it
    await S.retry(meta.id);
    assert.deepEqual(await db.one('SELECT status, attempts FROM mk_outbox WHERE id=$1', [meta.id]), { status: 'queued', attempts: 0 });
    process.env.MK_TRANSPORT = 'mock';
    const seen = []; const orig = S.transport.request;
    S.transport.request = async (req) => { seen.push(req); return orig(req); };
    await S.drain({ limit: 500 });
    S.transport.request = orig;
    assert.equal((await db.one('SELECT status FROM mk_outbox WHERE id=$1', [meta.id])).status, 'sent');
    const sentReq = seen.find((x) => x.url.includes('/1234567890/events'));
    const ud = JSON.parse(sentReq.body).data[0].user_data;
    assert.equal(ud.client_ip_address, '198.51.100.23'); assert.equal(ud.client_user_agent, 'TestUA/9'); assert.ok(ud.fbc.endsWith('.fbTEST'));
    assert.ok(!JSON.stringify((await db.one('SELECT payload FROM mk_outbox WHERE id=$1', [meta.id])).payload).includes('198.51.100.23'));
    await assert.rejects(S.retry(meta.id), /already sent/);

    // Google: a part refund waits for the sale, then goes as a RESTATEMENT; the rest of the refund as a RETRACTION
    await db.q("INSERT INTO mk_touches(vid,user_id,at,day,kind,platform,click_id,click_kind) VALUES($1,$2,now()-interval '3 hours',current_date,'click','google','gclTEST','gclid')", [vid, u.id]);
    const gbuy = await addEvent('purchase', 'MKS-G-' + tag, new Date(Date.now() - 1800000), 200);
    const gref = await addEvent('refund', 'MKS-G-' + tag, new Date(Date.now() - 600000), -50);
    await S.enqueue([gbuy, gref], { only: ['google'] });
    await db.q("UPDATE mk_outbox SET next_at=now()+interval '1 hour' WHERE mk_event_id=$1", [gbuy]);
    await S.drain({ limit: 500 });
    assert.match((await db.one('SELECT last_error FROM mk_outbox WHERE mk_event_id=$1', [gref])).last_error, /Waiting for the sale/);
    await db.q('UPDATE mk_outbox SET next_at=now() WHERE mk_event_id = ANY($1::bigint[])', [[gbuy, gref]]);
    const gseen = []; const gorig = S.transport.request;
    S.transport.request = async (req) => { gseen.push(req); return gorig(req); };
    await S.drain({ limit: 500 });
    await db.q('UPDATE mk_outbox SET next_at=now() WHERE mk_event_id=$1', [gref]);
    await S.drain({ limit: 500 });
    const gcb = await addEvent('chargeback', 'MKS-G-' + tag, new Date(), -150);
    await S.enqueue([gcb], { only: ['google'] }); await S.drain({ limit: 500 });
    S.transport.request = gorig;
    const up = gseen.find((x) => x.url.endsWith(':uploadClickConversions'));
    const cv = JSON.parse(up.body).conversions[0];
    assert.equal(cv.gclid, 'gclTEST'); assert.equal(cv.conversionAction, 'customers/1234567890/conversionActions/555'); assert.deepEqual(cv.consent, { adUserData: 'GRANTED' });
    assert.equal(up.headers['developer-token'], DUMMY);
    const adj = gseen.filter((x) => x.url.endsWith(':uploadConversionAdjustments')).map((x) => JSON.parse(x.body).conversionAdjustments[0]);
    assert.deepEqual(adj.map((a) => [a.adjustmentType, a.restatementValue && a.restatementValue.adjustedValue, a.orderId]), [['RESTATEMENT', 150, 'MKS-G-' + tag], ['RETRACTION', undefined, 'MKS-G-' + tag]]);
    assert.deepEqual((await db.all('SELECT status FROM mk_outbox WHERE mk_event_id = ANY($1::bigint[]) ORDER BY mk_event_id', [[gbuy, gref, gcb]])).map((r) => r.status), ['sent', 'sent', 'sent']);
    // full refund, then a chargeback on the same order: Google takes nothing after a retraction
    const g3 = 'MKS-G3-' + tag; const g3buy = await addEvent('purchase', g3, new Date(Date.now() - 1700000), 80);
    await S.enqueue([g3buy], { only: ['google'] }); await S.drain({ limit: 500 });
    const g3ref = await addEvent('refund', g3, new Date(Date.now() - 500000), -80);
    const g3cb = await addEvent('chargeback', g3, new Date(), -80);
    await S.enqueue([g3ref, g3cb], { only: ['google'] });
    assert.equal((await db.one('SELECT payload FROM mk_outbox WHERE mk_event_id=$1', [g3ref])).payload.adjustment.adjustmentType, 'RETRACTION');
    assert.match((await db.one('SELECT last_error FROM mk_outbox WHERE mk_event_id=$1', [g3cb])).last_error, /already retracted/);

    // past the window -> dead at send time; retry refused
    const old = await addEvent('purchase', 'MKS-OLD-' + tag, new Date(Date.now() - 6 * 86400000), 50);
    await db.q("INSERT INTO mk_touches(vid,user_id,at,day,kind,platform,click_id,click_kind) VALUES($1,$2,now()-interval '7 days',current_date,'click','meta','fbOLD','fbclid')", [vid, u.id]);
    await S.enqueue([old], { only: ['meta'] });
    await db.q("UPDATE mk_events SET at=now()-interval '8 days' WHERE id=$1", [old]);
    await S.drain({ limit: 500 });
    const od = await db.one("SELECT id, status, last_error FROM mk_outbox WHERE mk_event_id=$1 AND platform='meta'", [old]);
    assert.equal(od.status, 'dead'); assert.match(od.last_error, /7-day window/);
    await assert.rejects(S.retry(od.id), /window/);

    // test payment providers (test, none, mock) are never sent
    const tcode = 'MKS-T-' + tag;
    await db.q("INSERT INTO orders(code,user_id,kind,status,provider,pay_method,total) VALUES($1,$2,'challenge','paid','test','Card',10)", [tcode, u.id]);
    const tbuy = await addEvent('purchase', tcode, new Date(Date.now() - 1000000), 10);
    await S.enqueue([tbuy], { only: ['meta'] });
    assert.match((await db.one('SELECT status, last_error FROM mk_outbox WHERE mk_event_id=$1', [tbuy])).last_error, /test payment/);

    // Meta without a user agent (no session row): skipped at send time with the reason, not retried until dead
    const nua = await addEvent('purchase', 'MKS-NUA-' + tag, new Date(Date.now() - 900000), 40);
    await S.enqueue([nua], { only: ['meta'] });
    await db.q('DELETE FROM sessions WHERE user_id=$1', [u.id]);
    await S.drain({ limit: 500 });
    const nr = await db.one('SELECT status, payload, last_error FROM mk_outbox WHERE mk_event_id=$1', [nua]);
    assert.equal(nr.status, 'skipped'); assert.equal(nr.payload, null); assert.match(nr.last_error, /user agent/);
    await db.q("INSERT INTO sessions(token,user_id,ua,ip,expires_at,hashed) VALUES($1,$2,'TestUA/9','198.51.100.23',now()+interval '1 day',true)", [sha('mks2' + tag), u.id]);

    // consent withdrawn after queueing: drain skips the queued row, retry refuses the failed one; both lose their payload
    const w1 = await addEvent('purchase', 'MKS-W1-' + tag, new Date(Date.now() - 800000), 60);
    const w2 = await addEvent('purchase', 'MKS-W2-' + tag, new Date(Date.now() - 700000), 70);
    await S.enqueue([w1, w2], { only: ['meta'] });
    await db.q("UPDATE mk_outbox SET status='failed', attempts=2, next_at=now()+interval '1 hour' WHERE mk_event_id=$1", [w2]);
    await db.q("UPDATE mk_visitors SET withdrawn_at=now() WHERE vid=$1", [vid]);
    await S.drain({ limit: 500 });
    const wr = await db.one('SELECT status, payload, last_error FROM mk_outbox WHERE mk_event_id=$1', [w1]);
    assert.equal(wr.status, 'skipped'); assert.equal(wr.payload, null); assert.equal(wr.last_error, 'This person withdrew cookie consent.');
    const w2id = (await db.one('SELECT id FROM mk_outbox WHERE mk_event_id=$1', [w2])).id;
    await assert.rejects(S.retry(w2id), /This person withdrew cookie consent\./);
    assert.deepEqual(await db.one('SELECT status, payload FROM mk_outbox WHERE id=$1', [w2id]), { status: 'skipped', payload: null });

    // withdrawn consent -> skipped
    await db.q("UPDATE mk_visitors SET withdrawn_at=now() WHERE vid=$1", [vid]);
    const su = await addEvent('signup', 'SU-' + tag, new Date(), 0);
    await db.q('UPDATE mk_events SET order_code=NULL WHERE id=$1', [su]);
    await S.enqueue([su], { only: ['meta'] });
    const sk = await db.one("SELECT status, last_error FROM mk_outbox WHERE mk_event_id=$1", [su]);
    assert.equal(sk.status, 'skipped'); assert.match(sk.last_error, /withdrew/);

    // purge: payloads older than 30 days are removed
    await db.q("UPDATE mk_outbox SET created_at=now()-interval '31 days' WHERE id=$1", [meta.id]);
    await S.purge();
    assert.equal((await db.one('SELECT payload FROM mk_outbox WHERE id=$1', [meta.id])).payload, null);

    // connection test (mock) and spend pull (mock rows with mkf-mock account)
    assert.match(await I.test('meta_capi'), /Local test \(mock\)/);
    const pulled = await SP.pull('meta');
    assert.equal(pulled.meta.ok, true); assert.equal(pulled.meta.rows, 1);
    const again = await SP.pull('meta'); assert.equal(again.meta.updated, 1, 'second pull updates the same row');
    // Meta paging: a next page on another host is not followed (the token would go with it)
    const porig = S.transport.request; const hosts = [];
    S.transport.request = async (r) => { hosts.push(new URL(r.url).host); return { status: 200, json: { data: [], paging: { next: 'https://evil.example/next?x=1' } } }; };
    const evil = await SP.pull('meta'); S.transport.request = porig;
    assert.equal(evil.meta.ok, false); assert.match(evil.meta.error, /another host/); assert.deepEqual(hosts, ['graph.facebook.com']);

    // CSV: good lines in, bad lines reported by line number
    const csv = 'date,campaign,adset,ad,spend,impressions,clicks,ad_id\n' + `2026-11-01,MKS ${tag},S1,A1,"$1,234.50",1000,10,mks-${tag}-1\n` + `11/02/2026,MKS ${tag},S1,A1,5,1,1,mks-${tag}-2\n` + `2026-11-03,MKS ${tag},S1,A1,abc,1,1,mks-${tag}-3\n` + `2026-11-01,MKS ${tag},S1,A1,7,1,1,mks-${tag}-1\n` + `2026-11-04,MKS ${tag},S1,A1,8,1.5,1,mks-${tag}-4\n` + `2026-13-01,MKS ${tag},S1,A1,8,1,1,mks-${tag}-5\n`;
    const im = await SP.importCsv(null, 'tiktok', csv);
    assert.equal(im.added, 1); assert.equal(im.skipped, 5);
    assert.deepEqual(im.errors.map((e) => e.line), [3, 4, 5, 6, 7]);
    assert.match(im.errors[0].msg, /YYYY-MM-DD/); assert.match(im.errors[1].msg, /Spend/); assert.match(im.errors[2].msg, /line 2/); assert.match(im.errors[3].msg, /Impressions/);
    assert.equal(Number((await db.one("SELECT spend FROM mk_spend WHERE platform='tiktok' AND ad_id=$1", ['mks-' + tag + '-1'])).spend), 1234.5);
    const im2 = await SP.importCsv(null, 'tiktok', csv.split('\n').slice(0, 2).join('\n'));
    assert.deepEqual([im2.added, im2.updated], [0, 1]);
    await assert.rejects(SP.importCsv(null, 'tiktok', 'day,cost\n2026-11-01,5'), /Missing: campaign, adset, ad, impressions, clicks/);
    // non-USD lines refused per line; a leading = + - @ stripped from names (spreadsheet formula injection)
    const im3 = await SP.importCsv(null, 'tiktok', 'date,campaign,adset,ad,spend,impressions,clicks,ad_id,currency\n' + `2026-11-05,=HYPERLINK("x"),+S,@A,3,1,1,mks-${tag}-6,usd\n` + `2026-11-05,C,S,A,3,1,1,mks-${tag}-7,EUR\n`);
    assert.equal(im3.added, 1); assert.deepEqual(im3.errors.map((e) => e.line), [3]); assert.match(im3.errors[0].msg, /not USD/);
    assert.deepEqual(await db.one("SELECT campaign, adset, ad, campaign_id FROM mk_spend WHERE ad_id=$1", ['mks-' + tag + '-6']), { campaign: 'HYPERLINK("x")', adset: 'S', ad: 'A', campaign_id: 'HYPERLINK("x")' });

    // no key value in anything logged
    assert.ok(!errs.join('\n').includes(DUMMY), 'logs contain no key values');
  } finally {
    console.error = origErr; process.env.MK_TRANSPORT = 'mock';
    await db.q('DELETE FROM mk_outbox WHERE mk_event_id = ANY($1::bigint[])', [eids]);
    await db.q('DELETE FROM mk_events WHERE user_id=$1', [u.id]);
    await db.q('DELETE FROM mk_touches WHERE user_id=$1', [u.id]);
    await db.q('DELETE FROM mk_visitors WHERE user_id=$1', [u.id]);
    await db.q("DELETE FROM mk_spend WHERE account_id='mkf-mock' OR ad_id LIKE $1", ['mks-' + tag + '%']);
    await db.q('DELETE FROM sessions WHERE user_id=$1', [u.id]);
    await db.q('DELETE FROM orders WHERE user_id=$1', [u.id]);
    await db.q('DELETE FROM users WHERE id=$1', [u.id]);
    await db.q("DELETE FROM integrations WHERE id IN ('meta_capi','google_ads')");
    for (const r of saved) await db.q('INSERT INTO integrations(id,config,enabled,status,last_check,last_error,updated_by,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [r.id, r.config, r.enabled, r.status, r.last_check, r.last_error, r.updated_by, r.updated_at]);
    await db.q("DELETE FROM kv WHERE k='mk.spend.last'");
    if (savedSettings) await db.q("INSERT INTO kv(k,v) VALUES('mk.settings',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [savedSettings.v]); else await db.q("DELETE FROM kv WHERE k='mk.settings'");
    I.bust(); await db.pool.end();
  }
});
