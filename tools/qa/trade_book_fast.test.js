#!/usr/bin/env node
// SkyX order books at Hyperliquid's two l2Book speeds (server/trade/feed.js, hl.js). Hyperliquid's l2Book without `fast` sends 20
// levels every 5 s; with `fast: true` it sends 5 levels every 0.5 s, each frame marked fast:true. Production (Dec 29 2026) asked
// without `fast` and logged "ws raw 0.08/s" per market while bbo ran at ~4/s. These tests drive a stand-in socket that follows those
// rules (times scaled 10x down: 50 ms and 500 ms), show the old subscription starving the book, and pin the fix: both speeds held,
// fast top merged over the deeper levels, per-speed ordering, resubscribe and counters, refusal fallback, and the answers logged.
// Nothing reaches Hyperliquid. No database.
//
//   node --test --test-concurrency=1 tools/qa/trade_book_fast.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.HL_API_URL = 'http://127.0.0.1:9/info';
const HL = require('../../server/trade/hl');
const { Feed } = require('../../server/trade/feed');
const fx = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'hl', n), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 20 levels a side around a mid, 1 apart
const levels = (coin, mid, n) => { const b = [], a = []; for (let i = 0; i < n; i++) { b.push({ px: String(mid - 0.5 - i), sz: '1', n: 1 }); a.push({ px: String(mid + 0.5 + i), sz: '1', n: 1 }); } return [b, a]; };
const frame = (coin, mid, time, n, fast) => ({ channel: 'l2Book', data: Object.assign({ coin, time, levels: levels(coin, mid, n) }, fast ? { fast: true } : {}) });

// a transport whose socket acts like Hyperliquid's: answers subscribe / unsubscribe (echoing nSigFigs and mantissa as null), then
// pushes each l2Book subscription at its speed (fast: 5 levels every fastMs; otherwise 20 levels every deepMs); `refuseFast` answers a
// fast subscription with an error frame instead
function standIn(o = {}) {
  const fastMs = o.fastMs || 50, deepMs = o.deepMs || 500; const sent = []; const socks = []; let mid = 92460.5;
  const T = { name: 'hl-stand-in', sent, socks, info: async (b) => (b.type === 'metaAndAssetCtxs' ? fx(b.dex ? 'meta_xyz.json' : 'meta_main.json') : b.type === 'allMids' ? fx('all_mids.json') : b.type === 'l2Book' ? Object.assign(fx('l2book.json'), { coin: b.coin, time: Date.now() }) : []),
    socket: (h) => { const subs = new Map(); const timers = [];
      const s = { h, open: false, subs,
        send: (x) => { const m = JSON.parse(x); sent.push(m); if (m.method === 'ping') return; const sub = m.subscription; const k = JSON.stringify(sub);
          if (sub.type === 'l2Book' && sub.fast && o.refuseFast) return h.onMessage(JSON.stringify({ channel: 'error', data: 'Invalid subscription ' + JSON.stringify(sub) }));
          h.onMessage(JSON.stringify({ channel: 'subscriptionResponse', data: { method: m.method, subscription: Object.assign({}, sub, sub.type === 'l2Book' ? { nSigFigs: null, mantissa: null } : {}) } }));
          if (m.method === 'unsubscribe') { const t = subs.get(k); if (t) clearInterval(t); subs.delete(k); return; }
          if (sub.type !== 'l2Book' || subs.has(k)) return;
          const push = () => { if (s.open) h.onMessage(JSON.stringify(frame(sub.coin, mid, Date.now(), sub.fast ? 5 : 20, sub.fast))); };
          push(); const t = setInterval(push, sub.fast ? fastMs : deepMs); t.unref(); subs.set(k, t); timers.push(t); },
        close() { if (!s.open) return; s.open = false; for (const t of subs.values()) clearInterval(t); h.onClose('closed by us'); } };
      // allMids every 50 ms keeps the socket "live" and the guard fresh, like Hyperliquid's every-block mids
      const mt = setInterval(() => { if (s.open) h.onMessage(JSON.stringify({ channel: 'allMids', data: { mids: { BTC: String(mid) } } })); }, 50); mt.unref(); timers.push(mt);
      s.stop = () => { for (const t of timers) clearInterval(t); s.open = false; };
      socks.push(s); setTimeout(() => { s.open = true; h.onOpen(); }, 1); return s; } };
  return T;
}
async function ready(o = {}) {
  const lines = []; const T = standIn(o); const F = new Feed(Object.assign({ transport: T, log: (m) => lines.push(m) }, o.feed));
  await F.loadMarkets(); F.started = true; F.connect(); await sleep(10); return { T, F, lines, stop: () => { F.stop(); for (const s of T.socks) s.stop(); } };
}

test('hl: l2Book frames keep the fast mark; subscriptionResponse keeps its method', () => {
  assert.equal(HL.parseMessage(frame('BTC', 100, 1, 5, true)).book.fast, true);
  assert.equal(HL.parseMessage(frame('BTC', 100, 1, 20, false)).book.fast, false);
  const a = HL.parseMessage({ channel: 'subscriptionResponse', data: { method: 'unsubscribe', subscription: { type: 'l2Book', coin: 'BTC', fast: true } } });
  assert.equal(a.kind, 'ack'); assert.equal(a.method, 'unsubscribe'); assert.equal(a.sub.fast, true);
  assert.equal(HL.subMsg({ type: 'l2Book', coin: 'BTC', fast: true }), '{"method":"subscribe","subscription":{"type":"l2Book","coin":"BTC","fast":true}}');
});

test('repro: the old subscription (no fast) gets one book every 5 s; with fast the book is fresh every 0.5 s and keeps 20 levels', async () => {
  // before: what production does today
  const A = await ready({ feed: { fastBook: false } }); A.F.watch('BTC-PERP', 'book'); A.F.bookRateFrom = Date.now();
  await sleep(1200); const ra = A.F.bookRows(Date.now()).rows[0];
  assert.ok(A.T.sent.every((m) => !(m.subscription && m.subscription.fast)), 'no fast subscription sent');
  assert.ok(A.F.bk.get('BTC-PERP').raw <= 4, 'only the snapshot and the 5 s pushes: ' + A.F.bk.get('BTC-PERP').raw);
  A.stop();
  // after: the same 1.2 s with the fix
  const B = await ready(); B.F.watch('BTC-PERP', 'book'); B.F.bookRateFrom = Date.now();
  await sleep(1200); const st = B.F.bk.get('BTC-PERP'); const rb = B.F.bookRows(Date.now()).rows[0];
  const subs = B.T.sent.filter((m) => m.method === 'subscribe' && m.subscription.type === 'l2Book').map((m) => JSON.stringify(m.subscription)).sort();
  assert.deepEqual(subs, ['{"type":"l2Book","coin":"BTC","fast":true}', '{"type":"l2Book","coin":"BTC"}']);
  assert.ok(st.rawF >= 18, 'fast frames: ' + st.rawF); assert.ok(st.rawD >= 2 && st.rawD <= 4, 'deep frames: ' + st.rawD);
  assert.ok(rb.raw > ra.raw * 5, `raw a second ${ra.raw} -> ${rb.raw}`);
  const b = B.F.book('BTC-PERP'); assert.equal(b.fast, true); assert.ok(Date.now() - b.t < 150, 'book age ' + (Date.now() - b.t) + ' ms');
  assert.equal(b.bids.length, 20, 'fast top 5 and 15 deeper levels'); assert.equal(b.asks.length, 20);
  const line = B.F.bookReport(); assert.match(line, /BTC-PERP [\d.]+\/s \(ws raw [\d.]+\/s \[fast [\d.]+\/s, deep [\d.]+\/s\], taken/); assert.match(line, /levels 20\/20, deep 0\.\d s old\)/);
  assert.match(line, /\| socket: subscribed allMids 2, l2Book fast 1, l2Book 1|\| socket: subscribed allMids 2, l2Book 1, l2Book fast 1/);
  B.stop();
});

test('merge: fast sets the top; deeper levels only beyond a full fast side; each speed ordered on its own clock; stale deep left out', async () => {
  const lines = []; const T = { name: 's', info: async (b) => (b.type === 'metaAndAssetCtxs' ? fx(b.dex ? 'meta_xyz.json' : 'meta_main.json') : fx('all_mids.json')), socket: (h) => { const s = { h, open: true, send() {}, close() {} }; T.s = s; setTimeout(() => h.onOpen(), 1); return s; } };
  const F = new Feed({ transport: T, log: (m) => lines.push(m), bookDeepMaxMs: 300 }); await F.loadMarkets(); F.started = true; F.connect(); await sleep(5);
  F.watch('BTC-PERP', 'book'); const push = (m) => T.s.h.onMessage(JSON.stringify(m)); const ev = []; F.on('book', (id) => ev.push(id));
  push(frame('BTC', 92460.5, 1000, 20, false)); assert.equal(F.book('BTC-PERP').bids.length, 20); assert.equal(F.book('BTC-PERP').fast, false);
  // a fast frame 1 higher: its 5 levels on top, deep levels below its 5th bid / above its 5th ask
  push(frame('BTC', 92461.5, 1100, 5, true)); let b = F.book('BTC-PERP');
  assert.equal(b.bids[0][0], 92461); assert.equal(b.asks[0][0], 92462); assert.equal(b.bids[4][0], 92457); assert.equal(b.bids[5][0], 92456, 'next deep bid below the fast edge');
  assert.ok(b.bids.every((x, i) => i === 0 || x[0] < b.bids[i - 1][0]), 'bids strictly falling'); assert.ok(b.asks.every((x, i) => i === 0 || x[0] > b.asks[i - 1][0]), 'asks strictly rising');
  assert.deepEqual([F.quote('BTC-PERP').bid, F.quote('BTC-PERP').ask], [92461, 92462]);
  // a 20-level frame stamped before the last fast one: taken for depth (not 'older'), the fast top stays
  push(frame('BTC', 92459.5, 1050, 20, false)); b = F.book('BTC-PERP'); const st = F.bk.get('BTC-PERP');
  assert.equal(st.dw.older, undefined); assert.equal(b.bids[0][0], 92461, 'fast top kept'); assert.equal(b.fast, true);
  // an older fast frame is dropped; a 20-level frame newer than the fast top replaces the top
  push(frame('BTC', 92470.5, 1090, 5, true)); assert.equal(st.dw.older, 1); assert.equal(F.book('BTC-PERP').bids[0][0], 92461);
  push(frame('BTC', 92463.5, 1200, 20, false)); b = F.book('BTC-PERP'); assert.equal(b.bids[0][0], 92463); assert.equal(b.fast, false); assert.equal(b.bids.length, 20);
  // a fast side shorter than 5 is the whole side: nothing appended to it
  push({ channel: 'l2Book', data: { coin: 'BTC', time: 1300, fast: true, levels: [levels('BTC', 92463.5, 5)[0], levels('BTC', 92463.5, 3)[1]] } });
  b = F.book('BTC-PERP'); assert.equal(b.asks.length, 3); assert.equal(b.bids.length, 20);
  // deep levels older than bookDeepMaxMs are not shown under a fast top
  await sleep(350); push(frame('BTC', 92463.5, 1400, 5, true)); b = F.book('BTC-PERP'); assert.equal(b.bids.length, 5); assert.equal(b.deepAt, 0);
  assert.equal(ev.length, 6, 'every taken frame emits book (one older fast frame dropped)');
  // a reconnect restarts both clocks
  F.connect(); await sleep(5); push(frame('BTC', 92464.5, 10, 5, true)); assert.equal(F.book('BTC-PERP').bids[0][0], 92464);
  F.stop();
});

test('resubscribe per speed: a quiet fast subscription is sent again; the 20-level one (every 5 s) is not, at the fast threshold', async () => {
  // fast frames never come (the stand-in sends only deep ones, every 120 ms); thresholds: fast 200 ms, deep 400 ms
  const R = await ready({ fastMs: 1e9, deepMs: 120, feed: { bookResubMs: 200, bookDeepResubMs: 400, bookResubGapMs: 5000 } });
  R.F.watch('BTC-PERP', 'book'); await sleep(20);
  for (const s of R.T.socks[0].subs.values()) clearInterval(s); R.T.socks[0].subs.forEach((t, k) => { if (JSON.parse(k).fast) R.T.socks[0].subs.delete(k); });
  // keep deep frames coming, no fast ones
  const t = setInterval(() => R.T.socks[0].h.onMessage(JSON.stringify(frame('BTC', 92460.5, Date.now(), 20, false))), 120);
  R.T.sent.length = 0; const t0 = Date.now(); while (Date.now() - t0 < 700) { R.F.bookTick(); await sleep(50); } clearInterval(t);
  const re = R.T.sent.filter((m) => m.subscription && m.subscription.type === 'l2Book').map((m) => m.method + (m.subscription.fast ? ' fast' : ' deep'));
  assert.deepEqual(re, ['unsubscribe fast', 'subscribe fast']);
  assert.ok(R.lines.some((l) => /Hyperliquid subscriptionResponse \(first of its kind\): \{"method":"unsubscribe","subscription":\{"type":"l2Book","coin":"BTC","fast":true/.test(l)), 'unsubscribe answer logged once');
  R.stop();
});

test('refusal: an invalid fast subscription turns fast off (deep and REST carry on); "Already subscribed" does not', async () => {
  const R = await ready({ refuseFast: true }); R.F.watch('BTC-PERP', 'book', null, true); await sleep(20);
  assert.equal(R.F.fastBook, false); assert.ok(![...R.F.subs.values()].some((s) => s.sub.fast), 'fast subscriptions dropped');
  assert.ok([...R.F.subs.values()].some((s) => s.sub.type === 'l2Book' && !s.sub.fast), 'deep kept');
  R.T.sent.length = 0; R.F.watch('ETH-PERP', 'book'); assert.ok(R.T.sent.every((m) => !m.subscription.fast), 'not asked again');
  assert.match(R.F.bookReport(), /BTC-PERP [\d.]+\/s \(ws raw [\d.]+\/s \[fast off, deep [\d.]+\/s\]/);
  R.F.unwatch('BTC-PERP', 'book', null, true); R.F.unwatch('ETH-PERP', 'book');
  R.stop();
  const Q = await ready(); Q.F.watch('BTC-PERP', 'book'); await sleep(10);
  Q.T.socks[0].h.onMessage(JSON.stringify({ channel: 'error', data: 'Already subscribed: {"type":"l2Book","coin":"BTC","fast":true}' }));
  assert.equal(Q.F.fastBook, true); assert.equal(Q.F.bbo, true);
  Q.stop();
});

test('answers: the first subscriptionResponse of each kind is logged whole, once; the minute line splits subscribed and unsubscribed', async () => {
  const R = await ready(); R.F.watch('BTC-PERP', 'book'); R.F.watch('ETH-PERP', 'book'); await sleep(10);
  const first = R.lines.filter((l) => /first of its kind/.test(l));
  assert.ok(first.some((l) => l.includes('{"method":"subscribe","subscription":{"type":"l2Book","coin":"BTC","fast":true,"nSigFigs":null,"mantissa":null}}')), first.join('\n'));
  assert.equal(first.filter((l) => /"type":"l2Book"/.test(l)).length, 2, 'BTC fast and BTC deep only; ETH has the same shapes');
  R.T.socks[0].send(HL.subMsg({ type: 'l2Book', coin: 'ETH' }, false));
  const line = R.F.bookReport(); assert.match(line, /subscribed allMids 2, (l2Book fast 2, l2Book 2|l2Book 2, l2Book fast 2); unsubscribed l2Book 1/);
  R.stop();
});

// a feed on a hand-driven socket; info answers l2Book with o.rest(body) (throw to fail) and records every call
async function manual(o = {}) {
  const lines = []; const calls = [];
  const T = { name: 's', info: async (b, prio) => { calls.push({ type: b.type, coin: b.coin, prio }); if (b.type === 'l2Book') return o.rest(b); return b.type === 'metaAndAssetCtxs' ? fx(b.dex ? 'meta_xyz.json' : 'meta_main.json') : fx('all_mids.json'); },
    socket: (h) => { const s = { h, open: true, send() {}, close() {} }; T.s = s; setTimeout(() => h.onOpen(), 1); return s; } };
  const F = new Feed(Object.assign({ transport: T, log: (m) => lines.push(m) }, o.feed)); await F.loadMarkets(); F.started = true; F.connect(); await sleep(5);
  F.watch('BTC-PERP', 'book'); calls.length = 0;
  return { F, T, lines, calls, push: (m) => T.s.h.onMessage(JSON.stringify(m)) };
}

test('short unmarked frames: 5 levels without the fast mark never replace the 20-level depth; logged once; 20-level frames unchanged', async () => {
  const { F, lines, push } = await manual();
  push(frame('BTC', 92460.5, 1000, 20, false)); assert.equal(F.book('BTC-PERP').bids.length, 20);
  // an unmarked 5-level frame (as if Hyperliquid stopped marking fast frames): its top, the 20-level levels beyond it
  push(frame('BTC', 92461.5, 1100, 5, false)); let b = F.book('BTC-PERP');
  assert.equal(b.bids[0][0], 92461); assert.equal(b.bids.length, 21, 'its 5 levels and the 16 deeper ones below 92457'); assert.equal(b.fast, true, 'treated as a top');
  push(frame('BTC', 92462.5, 1200, 5, false)); b = F.book('BTC-PERP'); assert.equal(b.bids[0][0], 92462); assert.ok(b.bids.length > 5);
  const said = lines.filter((l) => /without the fast mark/.test(l)); assert.equal(said.length, 1, 'logged once'); assert.match(said[0], /only 5\/5 levels \(BTC\)/);
  const st = F.bk.get('BTC-PERP'); assert.equal(st.short, 2); assert.equal(st.rawD, 3, 'still counted by their (missing) mark');
  F.bookRateFrom = Date.now() - 10000; assert.match(F.bookReport(), /deep 0\.3\/s, 2 short unmarked\]/);
  // a real 20-level frame newer than the top still replaces the whole book
  push(frame('BTC', 92463.5, 1300, 20, false)); b = F.book('BTC-PERP'); assert.equal(b.bids[0][0], 92463); assert.equal(b.fast, false); assert.equal(b.bids.length, 20);
  F.stop();
});

test('depthFor: a walk past the fast top with old depth reads REST first; not when the top covers it, the depth is fresh, or REST fails', async () => {
  let restMid = 92461.5; let fail = false;
  const { F, calls, push } = await manual({ rest: (b) => { if (fail) throw new Error('HTTP 500'); return { coin: b.coin, time: 1050, levels: levels(b.coin, restMid, 20) }; }, feed: { bookDeepStaleMs: 200 } });
  push(frame('BTC', 92460.5, 1000, 20, false)); push(frame('BTC', 92461.5, 1100, 5, true));
  const bound = 92461.5 * 1.05;
  // deep levels fresh (under 200 ms): no read even for a big walk
  let b = await F.depthFor('BTC-PERP', F.book('BTC-PERP'), 'buy', 10, bound); assert.equal(calls.length, 0);
  await sleep(250); push(frame('BTC', 92461.5, 1200, 5, true));
  // the top 5 asks hold 5: a walk of 3 needs no more; a walk beyond the bound inside the top needs no more
  b = await F.depthFor('BTC-PERP', F.book('BTC-PERP'), 'buy', 3, bound); assert.equal(calls.length, 0);
  b = await F.depthFor('BTC-PERP', F.book('BTC-PERP'), 'buy', 10, 92463); assert.equal(calls.length, 0, 'the bound stops the walk inside the top');
  assert.equal(F.needsDepth(F.book('BTC-PERP'), 'sell', 10, null), true); assert.equal(F.needsDepth({ bids: [[1, 1]], asks: [[2, 1]] }, 'sell', 10, null), false, 'a short side has no deeper levels');
  // a walk of 10: one REST read; its answer is older than the fast top, so its levels go under the top (the top stays)
  b = await F.depthFor('BTC-PERP', F.book('BTC-PERP'), 'buy', 10, bound);
  assert.deepEqual(calls.map((c) => c.type + ':' + c.coin + ':' + (c.prio || '')), ['l2Book:BTC:']); assert.equal(b.asks[0][0], 92462, 'fast top kept'); assert.equal(b.asks.length, 20);
  assert.ok(Date.now() - b.deepAt < 50, 'depth fresh'); assert.equal(F.stats.depthReads, 1);
  // fresh now: the next walk reads nothing
  await F.depthFor('BTC-PERP', F.book('BTC-PERP'), 'buy', 10, bound); assert.equal(calls.length, 1);
  // REST failing: the book as it was
  await sleep(250); push(frame('BTC', 92461.5, 1300, 5, true)); fail = true; const before = F.book('BTC-PERP');
  b = await F.depthFor('BTC-PERP', before, 'buy', 10, bound); assert.equal(b, before); assert.equal(calls.length, 2);
  // not a fast book (a 20-level or REST book): never read
  push(frame('BTC', 92461.5, 1400, 20, false)); fail = false; await F.depthFor('BTC-PERP', F.book('BTC-PERP'), 'buy', 100, null); assert.equal(calls.length, 2);
  F.stop();
});
