#!/usr/bin/env node
// SkyX live order books (server/trade/feed.js, hl.js, api.js stream; server/pte/market.js, tradeapi.js stream): every book over the
// socket reaches the browser within 100 ms, bbo moves the quote, the guard still refuses bad books, a slow REST answer never replaces
// a newer socket book, a quiet subscription is sent again, a reconnect subscribes again, REST takes over (within its budget tier) only
// for a viewed market with no socket book, and one log line a minute says how many books came from where. Nothing reaches
// Hyperliquid or the engine: a scripted socket, fixtures and the local fake engine. No database.
//
//   node --test --test-concurrency=1 tools/qa/trade_book_live.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');

process.env.HL_API_URL = 'http://127.0.0.1:9/info';
const HL = require('../../server/trade/hl');
const { Feed } = require('../../server/trade/feed');
const fx = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'hl', n), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a transport answering from the fixtures; its sockets are driven by hand (push, drop); info calls are recorded with their prio
function scripted(o = {}) {
  const sent = []; const calls = []; const socks = [];
  const T = { name: 'script', sent, calls, socks,
    push: (m) => socks[socks.length - 1].h.onMessage(typeof m === 'string' ? m : JSON.stringify(m)),
    info: async (b, prio) => { calls.push({ type: b.type, coin: b.coin, prio });
      if (b.type === 'l2Book') { if (o.l2Book) return o.l2Book(b); return Object.assign(fx('l2book.json'), { coin: b.coin, time: Date.now() }); }
      return b.type === 'metaAndAssetCtxs' ? fx(b.dex ? 'meta_xyz.json' : 'meta_main.json') : b.type === 'allMids' ? fx('all_mids.json') : []; },
    socket: (h) => { const s = { h, open: false, send: (x) => sent.push(Object.assign(JSON.parse(x), { sock: socks.indexOf(s) })), close() { if (!s.open) return; s.open = false; h.onClose('closed by us'); } };
      socks.push(s); setTimeout(() => { s.open = true; h.onOpen(); }, 1); return s; } };
  return T;
}
const bookMsg = (coin, bid, ask, time) => ({ channel: 'l2Book', data: { coin, time, levels: [[{ px: String(bid), sz: '1.5', n: 2 }, { px: String(bid - 1), sz: '3', n: 4 }], [{ px: String(ask), sz: '0.8', n: 1 }, { px: String(ask + 1), sz: '2', n: 3 }]] } });
async function ready(o) {
  const T = scripted(o); const F = new Feed(Object.assign({ transport: T, log: () => {} }, o && o.feed));
  await F.loadMarkets(); F.started = true; F.connect(); await sleep(10); return { T, F };
}

test('hl: bbo messages are parsed; a side missing is no quote', () => {
  const m = HL.parseMessage(JSON.stringify({ channel: 'bbo', data: { coin: 'BTC', time: 5, bbo: [{ px: '92460', sz: '1', n: 2 }, { px: '92461', sz: '2', n: 1 }] } }));
  assert.deepEqual(m, { kind: 'bbo', bbo: { coin: 'BTC', t: 5, bid: 92460, ask: 92461 } });
  assert.equal(HL.parseMessage({ channel: 'bbo', data: { coin: 'BTC', time: 5, bbo: [null, { px: '1', sz: '1', n: 1 }] } }).kind, 'unknown');
  assert.equal(HL.parseMessage({ channel: 'bbo', data: { coin: 'BTC' } }).kind, 'unknown');
});

test('feed: every socket book replaces the book and is counted as ws; bad and older books are refused', async () => {
  const { T, F } = await ready(); const ev = []; F.on('book', (id) => ev.push(id));
  for (let i = 0; i < 10; i++) T.push(bookMsg('BTC', 92460 + i, 92461 + i, 1000 + i));
  assert.equal(ev.length, 10); assert.equal(F.book('BTC-PERP').bids[0][0], 92469); assert.equal(F.book('BTC-PERP').src, 'ws');
  const st = F.bk.get('BTC-PERP'); assert.equal(st.ws, 10);
  // the guard: far from the price, crossed, or an empty side
  T.push(bookMsg('BTC', 50000, 50001, 2000)); T.push(bookMsg('BTC', 92470, 92460, 2001)); T.push({ channel: 'l2Book', data: { coin: 'BTC', time: 2002, levels: [[], [{ px: '92461', sz: '1', n: 1 }]] } });
  assert.equal(ev.length, 10); assert.equal(st.rej, 3); assert.equal(F.book('BTC-PERP').bids[0][0], 92469);
  // a REST answer stamped before the socket book held is ignored (the newer book stays)
  F.takeBook(HL.parseBook(bookMsg('BTC', 92400, 92401, 900).data), Date.now(), 'rest');
  assert.equal(F.book('BTC-PERP').bids[0][0], 92469); assert.equal(st.old, 1); assert.equal(st.rest, 0);
  F.takeBook(HL.parseBook(bookMsg('BTC', 92480, 92481, 3000).data), Date.now(), 'rest');
  assert.equal(F.book('BTC-PERP').src, 'rest'); assert.equal(st.rest, 1);
  F.stop();
});

test('feed: bbo moves the quote between books (newer wins), never the book; far or crossed bbo refused', async () => {
  const { T, F } = await ready(); const ev = []; F.on('bbo', (id) => ev.push(id));
  T.push(bookMsg('BTC', 92460, 92461, 1000));
  T.push({ channel: 'bbo', data: { coin: 'BTC', time: 1100, bbo: [{ px: '92463', sz: '1', n: 1 }, { px: '92464', sz: '1', n: 1 }] } });
  assert.deepEqual([F.quote('BTC-PERP').bid, F.quote('BTC-PERP').ask], [92463, 92464]); assert.equal(F.book('BTC-PERP').bids[0][0], 92460); assert.equal(ev.length, 1);
  // an older bbo is ignored; a newer book wins over the bbo
  T.push({ channel: 'bbo', data: { coin: 'BTC', time: 1050, bbo: [{ px: '92450', sz: '1', n: 1 }, { px: '92451', sz: '1', n: 1 }] } }); assert.equal(F.quote('BTC-PERP').bid, 92463);
  T.push(bookMsg('BTC', 92466, 92467, 1200)); assert.deepEqual([F.quote('BTC-PERP').bid, F.quote('BTC-PERP').ask], [92466, 92467]);
  T.push({ channel: 'bbo', data: { coin: 'BTC', time: 1300, bbo: [{ px: '50000', sz: '1', n: 1 }, { px: '50001', sz: '1', n: 1 }] } });
  T.push({ channel: 'bbo', data: { coin: 'BTC', time: 1301, bbo: [{ px: '92470', sz: '1', n: 1 }, { px: '92469', sz: '1', n: 1 }] } });
  assert.equal(F.quote('BTC-PERP').bid, 92466); assert.equal(ev.length, 1);
  // a viewer gets the bbo subscription with the book; a feed that refuses bbo stops being asked for it
  T.sent.length = 0; F.watch('ETH-PERP', 'book', null, true);
  assert.deepEqual(T.sent.map((x) => x.subscription.type + (x.subscription.fast ? ' fast' : '')).sort(), ['bbo', 'l2Book', 'l2Book fast']);
  T.push({ channel: 'error', data: 'Invalid subscription {"type":"bbo","coin":"ETH"}' }); assert.equal(F.bbo, false);
  T.sent.length = 0; F.watch('SOL-PERP', 'book', null, true); assert.deepEqual(T.sent.map((x) => x.subscription.type + (x.subscription.fast ? ' fast' : '')).sort(), ['l2Book', 'l2Book fast']);
  F.unwatch('SOL-PERP', 'book', null, true); F.unwatch('ETH-PERP', 'book', null, true); F.stop();
});

test('feed: a reconnect subscribes every watched book again; a quiet subscription is sent again at most once a minute', async () => {
  const { T, F } = await ready({ feed: { bookResubMs: 200, bookDeepResubMs: 200, bookResubGapMs: 1000, fastBook: false } });
  F.watch('BTC-PERP', 'book', null, true); F.watch('ETH-PERP', 'book');
  T.socks[0].close(); await sleep(1100 + 20);
  const again = T.sent.filter((x) => x.sock === 1 && x.method === 'subscribe').map((x) => x.subscription.type + ':' + (x.subscription.coin || x.subscription.dex || ''));
  for (const k of ['allMids:', 'allMids:xyz', 'l2Book:BTC', 'bbo:BTC', 'l2Book:ETH']) assert.ok(again.includes(k), k + ' after reconnect: ' + again.join(','));
  // BTC books flow, ETH's do not: only ETH is sent again (unsubscribe then subscribe), and only once in the gap
  T.sent.length = 0; const t0 = Date.now();
  while (Date.now() - t0 < 450) { T.push(bookMsg('BTC', 92460, 92461, Date.now())); T.push({ channel: 'allMids', data: { mids: { BTC: '92460.5' } } }); F.bookTick(); await sleep(50); }
  const resub = T.sent.filter((x) => x.subscription && x.subscription.type === 'l2Book');
  assert.deepEqual(resub.map((x) => x.method + ':' + x.subscription.coin), ['unsubscribe:ETH', 'subscribe:ETH']);
  assert.equal(F.bk.get('ETH-PERP').resubs, 1);
  F.stop();
});

test('feed: REST takes over only for a viewed market with no socket book, at most every second, in the poll tier', async () => {
  const { T, F } = await ready({ feed: { bookPollMs: 1000 } });
  F.watch('BTC-PERP', 'book', null, true); F.watch('ETH-PERP', 'book');
  F.bookTick(); await sleep(5);
  let polls = T.calls.filter((c) => c.type === 'l2Book');
  assert.deepEqual(polls.map((c) => c.coin + ':' + c.prio), ['BTC:poll'], 'viewed market only, poll priority');
  assert.equal(F.book('BTC-PERP').src, 'rest');
  F.bookTick(); await sleep(5); assert.equal(T.calls.filter((c) => c.type === 'l2Book').length, 1, 'not again within a second');
  // socket books arriving: no REST at all
  T.calls.length = 0; const t0 = Date.now();
  while (Date.now() - t0 < 1500) { T.push(bookMsg('BTC', 92460, 92461, Date.now())); F.bookTick(); await sleep(100); }
  assert.equal(T.calls.filter((c) => c.type === 'l2Book').length, 0);
  // the budget: 'poll' stops at 35% while fills' own reads (l2Book 75%) and the mids keep their room
  const B = new HL.Budget({ perMin: 100 }); let n = 0; while (B.take({ type: 'l2Book', coin: 'BTC' }, 'poll')) n++;
  assert.equal(n, 17); assert.ok(B.take({ type: 'l2Book', coin: 'BTC' })); assert.ok(B.take({ type: 'allMids' }));
  F.stop();
});

test('feed: the minute line says books per second per watched market and where they came from', async () => {
  const lines = []; const { T, F } = await ready({ feed: { log: (m) => lines.push(m) } });
  F.watch('BTC-PERP', 'book', null, true); F.bookRateFrom = Date.now() - 10000;
  for (let i = 0; i < 50; i++) T.push(bookMsg('BTC', 92460, 92461, 1000 + i));
  F.takeBook(HL.parseBook(bookMsg('BTC', 92460, 92461, 5000).data), Date.now(), 'rest');
  const line = F.bookReport();
  assert.match(line, /^\[trade\] order books, last 10 s \(socket (live|down)\): BTC-PERP 5\.1\/s \(ws raw 5\/s \[fast 0\/s, deep 5\/s, 50 short unmarked\], taken 5\/s; rest 0\.1\/s; 1 viewing; book 0\.0 s old, levels 2\/2\)$/);
  assert.equal(lines.filter((l) => /order books, last/.test(l)).length, 1); const s = F.bookStats(); assert.equal(s.last[0].id, 'BTC-PERP'); assert.equal(s.last[0].ws, 5); assert.equal(s.now[0].ws, 0, 'counters start again');
  F.stop();
});

// ---------- raw socket frames, drop reasons, and the socket winning over REST ----------
test('feed: socket books at 5 a second interleaved with REST answers stamped 1.5 s later are all taken (the socket wins)', async () => {
  const { T, F } = await ready(); F.watch('BTC-PERP', 'book', null, true); F.bookRateFrom = Date.now() - 10000;
  const t0 = 1796418000000;
  for (let i = 0; i < 50; i++) {
    T.push(bookMsg('BTC', 92460 + (i % 5), 92461 + (i % 5), t0 + i * 200));
    // a REST read every third book, its Hyperliquid time 1.5 s ahead of the socket's
    if (i % 3 === 0) F.takeBook(HL.parseBook(bookMsg('BTC', 92470, 92471, t0 + i * 200 + 1500).data), Date.now(), 'rest');
  }
  const st = F.bk.get('BTC-PERP'); assert.equal(st.raw, 50); assert.equal(st.ws, 50, 'every socket book taken'); assert.equal(F.book('BTC-PERP').src, 'ws');
  // each REST answer is taken (newer than the socket book held), and the socket book 200 ms later replaces it, 1.3 s "behind"
  assert.equal(st.rest, 17); assert.equal(st.behind, 17, 'counted as taken behind a REST time'); assert.equal(st.behindMax, 1300);
  // a REST answer older than the book held is still ignored
  F.takeBook(HL.parseBook(bookMsg('BTC', 92400, 92401, t0).data), Date.now(), 'rest'); assert.deepEqual(st.dr, { older: 1 }); assert.equal(F.book('BTC-PERP').src, 'ws');
  const r = F.bookRows(Date.now()).rows[0]; assert.ok(r.ws >= 4.5, 'taken a second: ' + r.ws); assert.equal(r.raw, 5);
  const line = F.bookReport(); assert.match(line, /BTC-PERP [\d.]+\/s \(ws raw 5\/s \[fast 0\/s, deep 5\/s, 50 short unmarked\], taken 5\/s; rest 1\.7\/s, dropped: older 1; 17 socket books taken behind a REST time \(by up to 1\.3 s\); 1 viewing/);
  F.stop();
});

test('feed: live, a socket at 5 books a second with REST answers 1.5 s ahead: at least 4.5 taken a second, and REST stops', async () => {
  const { T, F } = await ready({ l2Book: (b) => Object.assign(fx('l2book.json'), { coin: b.coin, time: Date.now() + 1500 }) });
  F.watch('BTC-PERP', 'book', null, true); F.bookTick(); await sleep(5);
  assert.equal(T.calls.filter((c) => c.type === 'l2Book').length, 1, 'one REST read before the socket sends');
  F.bookRateFrom = Date.now(); let bid = 92460; let run = true;
  const pump = (async () => { while (run) { bid = bid === 92470 ? 92460 : bid + 1; T.push(bookMsg('BTC', bid, bid + 1, Date.now())); T.push({ channel: 'allMids', data: { mids: { BTC: String(bid + 0.5) } } }); await sleep(200); } })();
  const tick = setInterval(() => F.bookTick(), 100);
  await sleep(3000); run = false; await pump; clearInterval(tick);
  const r = F.bookRows(Date.now()).rows[0];
  assert.ok(r.ws >= 4.5, 'socket books taken a second: ' + r.ws + ' (raw ' + r.raw + ', dropped ' + JSON.stringify(r.wsDropped) + ')');
  assert.equal(T.calls.filter((c) => c.type === 'l2Book').length, 1, 'no REST poll while socket books flow');
  F.stop();
});

test('feed: every drop reason is counted per market and printed; xyz coin keys; unknown coins; acks and error frames', async () => {
  const lines = []; const { T, F } = await ready({ feed: { log: (m) => lines.push(m), fastBook: false } });
  F.watch('BTC-PERP', 'book', null, true); F.watch('XYZ-NVDA-PERP', 'book'); F.bookRateFrom = Date.now() - 10000;
  T.push({ channel: 'subscriptionResponse', data: { method: 'subscribe', subscription: { type: 'l2Book', coin: 'BTC' } } });
  T.push({ channel: 'subscriptionResponse', data: { method: 'subscribe', subscription: { type: 'bbo', coin: 'BTC' } } });
  T.push(bookMsg('BTC', 92460, 92461, 2000));
  T.push(bookMsg('BTC', 92460, 92461, 2000));
  T.push(bookMsg('BTC', 92462, 92463, 2000));
  T.push(bookMsg('BTC', 92461, 92462, 1999));
  T.push(bookMsg('BTC', 50000, 50001, 2001));
  T.push(bookMsg('BTC', 92470, 92460, 2002));
  T.push({ channel: 'l2Book', data: { coin: 'BTC', time: 2003, levels: [[], [{ px: '92461', sz: '1', n: 1 }]] } });
  T.push({ channel: 'l2Book', data: { coin: 'BTC', levels: [[]] } });
  T.push({ channel: 'l2Book', data: { levels: [[]] } });
  T.push(bookMsg('xyz:NVDA', 181.3, 181.4, 2000)); T.push(bookMsg('NVDA', 181.3, 181.4, 2000));
  T.push({ channel: 'error', data: 'Invalid subscription {"type":"l2Book","coin":"NOPE"}' });
  const st = F.bk.get('BTC-PERP');
  assert.equal(st.raw, 8); assert.equal(st.ws, 2, 'the first book, and the same time with a new top');
  assert.deepEqual(st.dw, { duplicate: 1, older: 1, guard: 1, crossed: 1, empty: 1, unreadable: 1 });
  assert.equal(F.bk.get('XYZ-NVDA-PERP').ws, 1, 'xyz books are keyed xyz:NVDA, as subscribed');
  assert.deepEqual(T.sent.filter((x) => x.subscription && x.subscription.type === 'l2Book').map((x) => x.subscription.coin).sort(), ['BTC', 'xyz:NVDA']);
  const line = F.bookReport();
  assert.match(line, /BTC-PERP 0\.2\/s \(ws raw 0\.8\/s \[fast off, deep 0\.8\/s\], taken 0\.2\/s, dropped: duplicate 0\.1\/s, older 0\.1\/s, guard 0\.1\/s, crossed 0\.1\/s, empty 0\.1\/s, unreadable 0\.1\/s; rest 0\/s; 1 viewing/);
  assert.match(line, /XYZ-NVDA-PERP 0\.1\/s \(ws raw 0\.1\/s \[fast off, deep 0\.1\/s\], taken 0\.1\/s; rest 0\/s; 0 viewing/);
  assert.match(line, / \| socket: subscribed l2Book 1, bbo 1; errors 1 \(last: "Invalid subscription \{\\"type\\":\\"l2Book\\",\\"coin\\":\\"NOPE\\"\}"\); books for coins we do not list: \(unreadable\) 1, NVDA 1$/);
  // the next minute starts from zero
  assert.equal(F.bookStats().notes.errors, 0); assert.equal(F.bookStats().now[0].raw, 0);
  // a reconnect restarts the socket clock: the new socket's first book is taken even with an earlier time
  T.socks[0].close(); await sleep(1100 + 20); T.push(bookMsg('BTC', 92464, 92465, 1500)); assert.equal(F.book('BTC-PERP').bids[0][0], 92464);
  F.stop();
});

test('feed: frames that arrive but are dropped do not trigger a resubscribe; a viewed book polls REST only after 2 s without socket books', async () => {
  const { T, F } = await ready({ feed: { bookResubMs: 200, bookDeepResubMs: 200, bookResubGapMs: 1000, bookWsQuietMs: 600, fastBook: false } });
  F.watch('BTC-PERP', 'book', null, true); T.push(bookMsg('BTC', 92460, 92461, Date.now())); T.sent.length = 0; T.calls.length = 0;
  const t0 = Date.now();
  // the same book again and again: raw frames, all duplicates, nothing taken; the book itself gets older than 1 s
  while (Date.now() - t0 < 500) { T.push(bookMsg('BTC', 92460, 92461, F.bk.get('BTC-PERP').d.hlT)); T.push({ channel: 'allMids', data: { mids: { BTC: '92460.5' } } }); F.bookTick(); await sleep(50); }
  assert.equal(T.sent.filter((x) => x.subscription && x.subscription.type === 'l2Book').length, 0, 'no resubscribe while frames arrive');
  assert.equal(T.calls.filter((c) => c.type === 'l2Book').length, 0, 'no REST within the quiet window');
  await sleep(650); F.bookTick(); await sleep(5);
  assert.equal(T.calls.filter((c) => c.type === 'l2Book').length, 1, 'REST once the socket has taken no book for the quiet window');
  F.stop();
});

// ---------- the stream (server/trade/api.js) with a socket sending 5 books a second ----------
test('stream: a socket at 5 books a second gives the browser at least 4 fresh books a second (and a quote with each)', async () => {
  const feedMod = require('../../server/trade/feed'); const { T, F } = await ready();
  feedMod.set(F);
  const express = require('express'); const app = express();
  const h = (fn) => async (req, res) => { try { res.json(await fn(req, res)); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
  require('../../server/trade/api').mount(app, { h, limit: () => (q, s, n) => n() });
  const srv = http.createServer(app); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
  let run = true; let bid = 92460;
  const pump = (async () => { while (run) { bid += 1; T.push(bookMsg('BTC', bid, bid + 1, Date.now())); await sleep(200); } })();
  const got = { book: [], q: 0 };
  const req = http.get({ host: '127.0.0.1', port, path: '/api/trade/stream?m=BTC-PERP', headers: { host: 'trade.fundedsky.localhost' } }, (res) => {
    assert.equal(res.statusCode, 200); let buf = '';
    res.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const blk = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = (blk.match(/^event: (.*)$/m) || [])[1]; const d = (blk.match(/^data: (.*)$/m) || [])[1];
      if (ev === 'book') { const b = JSON.parse(d); got.book.push({ at: Date.now(), age: Date.now() - b.t, src: b.src }); } else if (ev === 'q') got.q++; } });
  });
  await sleep(600); const from = got.book.length; const t0 = Date.now(); await sleep(3000); const span = (Date.now() - t0) / 1000;
  run = false; await pump; req.destroy(); await sleep(50); srv.close(); F.stop();
  const L = got.book.slice(from); const rate = L.length / span;
  assert.ok(rate >= 4, `books a second through the stream: ${rate.toFixed(2)}`);
  assert.ok(L.every((x) => x.age < 150), 'each book under 150 ms old when it arrives: ' + L.map((x) => x.age).join(','));
  assert.ok(L.every((x) => x.src === 'ws'));
  assert.ok(got.q >= got.book.length, 'a quote with each book');
});

// ---------- engine (PTE) accounts: server/pte/market.js against the local fake engine ----------
test('engine: socket books are used; a viewed book the socket leaves alone is read over REST about once a second', async () => {
  const client = require('../../server/pte/client'); const fake = require('../dev/pte-fake/server'); const market = require('../../server/pte/market');
  const E = await fake.start({ port: 0, delayMs: 0, bases: ['BTC', 'ETH'] });
  delete process.env.PTE_BASE; client.setCredentials(async () => ({ gatewayUrl: E.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  const lines = [];
  const M = market.create({ offered: null, controls: async () => {}, statusOf: () => 'open', marketStatus: () => ({ all: false, status: {} }), config: async () => ({}), ours: null, lingerMs: 50, checkMs: 100, info: (m) => lines.push(m) });
  try {
    await M.markets(); const seen = []; const off = M.watch('BTC-PERP', { onBook: (b) => seen.push(b) });
    await sleep(2500);
    const st = M.streamStats().books.now.find((x) => x.id === 'BTC-PERP');
    assert.ok(st && seen.length, 'books reached the viewer');
    // either the engine streams books, or REST fills in: never slower than about one a second, never above bookPollMax a second
    assert.ok(st.ws + st.rest >= 0.8, `books a second ${st.ws} ws + ${st.rest} rest`);
    if (st.ws >= 1) assert.ok(st.rest <= 0.5, 'REST stays quiet while the socket sends books');
    assert.ok(st.rest <= 1.6, 'REST at most about once a second: ' + st.rest);
    off();
  } finally { M.stop(); await E.stop(); }
});
