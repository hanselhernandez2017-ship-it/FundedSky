// SkyX News, Economic Calendar and Trading Hours: feed parsing, de-duplication, backoff, the calendar providers and the
// exchange hours. No network and no database: fixtures in tools/qa/fixtures/feeds and a fake fetch.
//   node tools/qa/trade_feeds.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '../..');
const PULL = require(path.join(root, 'server/trade/pull'));
const NEWS = require(path.join(root, 'server/trade/news'));
const ECON = require(path.join(root, 'server/trade/econ'));
const fx = (f) => fs.readFileSync(path.join(__dirname, 'fixtures/feeds', f), 'utf8');
// a browser module without imports: drop "export" and collect the names
const src = fs.readFileSync(path.join(root, 'web/trade2/src/feeds/hours-data.js'), 'utf8');
const H = new Function(src.replace(/^export /gm, '') + '\nreturn {' + [...src.matchAll(/^export (?:function|const) (\w+)/gm)].map((x) => x[1]).join(',') + '};')();

const NOW = Date.parse('2026-12-29T12:00:00Z');
const FED = NEWS.SOURCES.find((s) => s.id === 'fed'); const EIA = NEWS.SOURCES.find((s) => s.id === 'eia');
let n = 0; const tests = []; const test = (name, fn) => tests.push([name, fn]);

test('RSS: titles decoded, tracking removed, only https links on the source\'s own domain, no body kept', () => {
  const items = NEWS.toItems(NEWS.parseFeed(fx('rss.xml')), FED, NOW);
  assert.deepStrictEqual(items.map((x) => x.title), ['Sample: Board announces a sample rule & asks for comment', 'Sample: Minutes of a "sample" meeting \u2014 part 2', 'Sample: markup in a title']);
  assert.strictEqual(items[0].url, 'https://www.federalreserve.gov/newsevents/pressreleases/sample1.htm');
  assert.strictEqual(items[1].url, 'https://www.federalreserve.gov/newsevents/sample2.htm');
  assert.strictEqual(items[2].url, 'https://www.federalreserve.gov/newsevents/sample3.htm');
  assert.strictEqual(items[1].time, Date.parse('2026-12-22T19:00:00Z'));
  assert.deepStrictEqual(Object.keys(items[0]).sort(), ['source', 'time', 'title', 'url']);
});
test('Atom: the alternate link and either date', () => {
  const items = NEWS.toItems(NEWS.parseFeed(fx('atom.xml')), EIA, NOW);
  assert.deepStrictEqual(items.map((x) => x.url), ['https://www.eia.gov/todayinenergy/detail.php?id=1', 'https://www.eia.gov/todayinenergy/detail.php?id=2']);
  assert.strictEqual(items[1].time, Date.parse('2026-12-27T18:00:00Z'));
});
test('a page that is not a feed reads as nothing', () => { assert.deepStrictEqual(NEWS.parseFeed('<html><body>Access denied</body></html>'), []); });
test('future and very old items are left out', () => {
  const raw = [{ title: 'a', link: 'https://www.sec.gov/a', date: '2027-01-30T00:00:00Z' }, { title: 'b', link: 'https://www.sec.gov/b', date: '2026-01-01T00:00:00Z' }];
  assert.deepStrictEqual(NEWS.toItems(raw, NEWS.SOURCES.find((s) => s.id === 'sec'), NOW), []);
});
test('dedupe: same address, or same headline within a day; a weekly headline repeats', () => {
  const it = (title, url, time) => ({ source: 'fed', title, url, time: NOW - time });
  const out = NEWS.dedupe([it('One', 'u1', 1000), it('One again', 'u1', 2000), it('Two!', 'u2', 3000), it('two', 'u3', 4000), it('Weekly Report', 'u4', 5000), it('Weekly Report', 'u5', 7 * 86400e3)]);
  assert.deepStrictEqual(out.map((x) => x.url), ['u1', 'u3', 'u4', 'u5']);
});
test('merge keeps older items that left the feed, once', () => {
  const a = { source: 'fed', title: 'a', url: 'ua', time: NOW - 5000 }; const b = { source: 'fed', title: 'b', url: 'ub', time: NOW - 1000 };
  assert.deepStrictEqual(NEWS.merge([a], [b, a], NOW).map((x) => x.url), ['ub', 'ua']);
  assert.deepStrictEqual(NEWS.merge([a], [b], NOW).map((x) => x.url), ['ub', 'ua']);
});

test('backoff: doubles per failure, at most an hour, honours Retry-After', () => {
  const E = 180000;
  assert.strictEqual(PULL.waitAfter(0, E, 0, () => 0.5), E);
  assert.strictEqual(PULL.waitAfter(1, E), 360000);
  assert.strictEqual(PULL.waitAfter(2, E), 720000);
  assert.strictEqual(PULL.waitAfter(9, E), PULL.MAX_WAIT_MS);
  assert.strictEqual(PULL.waitAfter(1, E, 900000), 900000);
  assert.strictEqual(PULL.waitAfter(1, E, 1e9), PULL.MAX_WAIT_MS);
});
test('an unreachable source is quiet: one log line, held back, then answering again', async () => {
  let t = NOW; let up = false; let calls = 0; const log = []; const state = new Map(); const bodies = [];
  const fetchImpl = async () => { calls++; if (!up) throw new TypeError('fetch failed'); return new Response('ok', { status: 200, headers: { etag: '"v1"' } }); };
  const run = () => PULL.runDue([FED], state, { everyMs: 180000, now: () => t, log: (m) => log.push(m), fetchImpl, rnd: () => 0.5, onBody: (s, b) => { bodies.push(b); return true; } });
  await run(); await run();
  assert.strictEqual(calls, 1); assert.strictEqual(state.get('fed').nextAt, NOW + 360000);
  t += 360000; await run();
  assert.strictEqual(state.get('fed').nextAt, t + 720000); assert.strictEqual(log.length, 1);
  up = true; t += 720000; await run();
  assert.strictEqual(state.get('fed').fails, 0); assert.strictEqual(state.get('fed').etag, '"v1"'); assert.deepStrictEqual(bodies, ['ok']); assert.strictEqual(log.length, 2);
});
test('304 keeps what is held; 429 waits as asked; another site\'s redirect is refused; an empty answer counts as a failure', async () => {
  let sent; const r = await PULL.get(FED, { etag: '"v1"' }, { fetchImpl: async (u, o) => { sent = o.headers; return new Response(null, { status: 304 }); } });
  assert.strictEqual(r.status, 304); assert.strictEqual(sent['if-none-match'], '"v1"');
  await assert.rejects(PULL.get(FED, {}, { fetchImpl: async () => new Response('', { status: 429, headers: { 'retry-after': '120' } }) }), (e) => e.retryAfterMs === 120000);
  for (const to of ['https://evil.example/x', 'http://www.federalreserve.gov/x', 'https://169.254.169.254/']) await assert.rejects(PULL.get(FED, {}, { fetchImpl: async () => new Response(null, { status: 302, headers: { location: to } }) }), /another site/);
  await assert.rejects(PULL.get(FED, {}, { fetchImpl: async () => new Response('x'.repeat(3 * 1024 * 1024)) }), /too large/);
  const state = new Map(); await PULL.runDue([FED], state, { everyMs: 1000, log: () => {}, fetchImpl: async () => new Response('<html></html>'), onBody: () => false });
  assert.strictEqual(state.get('fed').fails, 1);
});
test('nothing is fetched outside production unless asked', () => {
  const old = { ...process.env }; delete process.env.FEEDS_FETCH; delete process.env.FEEDS_BASE; delete process.env.NODE_ENV;
  assert.strictEqual(PULL.enabled(), false);
  process.env.FEEDS_BASE = 'https://evil.example'; assert.strictEqual(PULL.standIn(), ''); assert.strictEqual(PULL.enabled(), false);
  process.env.FEEDS_BASE = 'http://127.0.0.1:9999'; assert.strictEqual(PULL.enabled(), true);
  process.env.NODE_ENV = 'production'; assert.strictEqual(PULL.standIn(), ''); process.env.FEEDS_OFF = '1'; assert.strictEqual(PULL.enabled(), false);
  process.env = old;
});

test('BLS calendar file: New York time in both halves of the year, folded lines, grading', () => {
  const ev = ECON.parseIcs(fx('bls.ics'));
  assert.strictEqual(ev.length, 4);
  assert.strictEqual(ev[0].time, Date.parse('2027-01-08T13:30:00Z'));
  assert.strictEqual(ev[2].time, Date.parse('2026-07-10T14:00:00Z'));
  assert.strictEqual(ev[2].name, 'Job Openings and Labor Turnover Survey');
  assert.strictEqual(ev[3].name, 'Sample Release, With A Comma');
  assert.deepStrictEqual(ev.map((x) => ECON.impactOf(x.name)), ['high', 'high', 'medium', 'low']);
});
test('owner list: a time needs a zone, unknown impact is low, text is bounded', () => {
  assert.strictEqual(ECON.ownerEvent({ time: '2027-01-08T08:30', event: 'x' }), null);
  assert.strictEqual(ECON.ownerEvent({ time: '2027-01-08T08:30Z' }), null);
  assert.strictEqual(ECON.ownerEvent(null), null);
  const e = ECON.ownerEvent({ time: '2027-01-08T08:30:00-05:00', event: 'y'.repeat(500), impact: 'huge', currency: 'usd', actual: 3.1, forecast: {} });
  assert.strictEqual(e.impact, 'low'); assert.strictEqual(e.currency, 'USD'); assert.strictEqual(e.actual, '3.1'); assert.strictEqual(e.forecast, ''); assert.ok(e.event.length <= 160);
});
test('calendar: the owner\'s row replaces the BLS one of that day; old and far events left out; sorted', () => {
  const at = (s) => Date.parse(s);
  const out = ECON.combine([
    { id: 'owner', events: [{ time: at('2027-01-08T13:30:00Z'), event: 'Employment Situation', actual: '1' }, { time: at('2026-12-01T00:00:00Z'), event: 'old' }] },
    { id: 'bls', events: [{ time: at('2027-01-13T13:30:00Z'), event: 'Consumer Price Index' }, { time: at('2027-01-08T13:30:00Z'), event: 'employment situation' }, { time: at('2027-06-01T00:00:00Z'), event: 'far' }] }], NOW);
  assert.deepStrictEqual(out.map((e) => [e.event, e.provider]), [['Employment Situation', 'owner'], ['Consumer Price Index', 'bls']]);
});

const ex = (id) => H.EXCHANGES.find((e) => e.id === id);
const st = (id, iso) => H.statusAt(ex(id), Date.parse(iso));
const iso = (ms) => new Date(ms).toISOString().slice(0, 16) + 'Z';
const holidayDates = (id, y) => { const out = []; for (let t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1); t += 86400e3) { const h = ex(id).hours(t, y); if (h.holiday && !h.list.length) out.push(new Date(t).toISOString().slice(5, 10)); } return out; };
test('2027 holidays by rule', () => {
  assert.deepStrictEqual(holidayDates('nyse', 2027), ['01-01', '01-18', '02-15', '03-26', '05-31', '06-18', '07-05', '09-06', '11-25', '12-24']);
  assert.deepStrictEqual(holidayDates('lse', 2027), ['01-01', '03-26', '03-29', '05-03', '05-31', '08-30', '12-27', '12-28']);
  assert.deepStrictEqual(holidayDates('euronext', 2027), ['01-01', '03-26', '03-29']);
  assert.deepStrictEqual(holidayDates('cme', 2027), ['01-01', '03-26', '12-24']);
  assert.ok(!holidayDates('nyse', 2028).includes('12-31'));
});
test('NYSE: pre-market, open, after hours, closed, early close', () => {
  let s = st('nyse', '2026-12-29T12:00:00Z'); assert.deepStrictEqual([s.label, s.verb, iso(s.at)], ['Pre-Market', 'Opens', '2026-12-29T14:30Z']);
  s = st('nyse', '2026-12-29T15:00:00Z'); assert.deepStrictEqual([s.label, s.verb, iso(s.at)], ['Open', 'Closes', '2026-12-29T21:00Z']);
  s = st('nyse', '2026-12-29T22:00:00Z'); assert.deepStrictEqual([s.label, iso(s.at)], ['After Hours', '2026-12-30T01:00Z']);
  s = st('nyse', '2027-01-02T12:00:00Z'); assert.deepStrictEqual([s.label, iso(s.at)], ['Closed', '2027-01-04T14:30Z']);
  s = st('nyse', '2027-01-01T15:00:00Z'); assert.deepStrictEqual([s.label, s.holiday], ['Holiday', 'New Year\u2019s Day']);
  s = st('nyse', '2026-11-27T15:00:00Z'); assert.strictEqual(iso(s.at), '2026-11-27T18:00Z');
});
test('London moves with British summer time, Sydney with its own', () => {
  assert.strictEqual(iso(st('lse', '2027-01-05T09:00:00Z').at), '2027-01-05T16:30Z');
  assert.strictEqual(iso(st('lse', '2027-07-06T09:00:00Z').at), '2027-07-06T15:30Z');
  assert.strictEqual(iso(st('asx', '2027-01-05T00:00:00Z').at), '2027-01-05T05:00Z');
  assert.strictEqual(iso(st('asx', '2027-07-06T01:00:00Z').at), '2027-07-06T06:00Z');
});
test('lunch breaks', () => {
  let s = st('tse', '2027-01-05T03:00:00Z'); assert.deepStrictEqual([s.label, iso(s.at)], ['Lunch Break', '2027-01-05T03:30Z']);
  s = st('hkex', '2027-01-05T04:30:00Z'); assert.deepStrictEqual([s.label, iso(s.at)], ['Lunch Break', '2027-01-05T05:00Z']);
});
test('CME: open overnight as one stretch, daily break, weekend, holiday halt', () => {
  let s = st('cme', '2026-12-29T02:00:00Z'); assert.deepStrictEqual([s.label, iso(s.at)], ['Extended Hours', '2026-12-29T22:00Z']);
  s = st('cme', '2026-12-29T16:00:00Z'); assert.deepStrictEqual([s.label, iso(s.at)], ['Open', '2026-12-29T22:00Z']);
  s = st('cme', '2026-12-29T22:30:00Z'); assert.deepStrictEqual([s.label, iso(s.at)], ['Closed', '2026-12-29T23:00Z']);
  s = st('cme', '2027-01-02T12:00:00Z'); assert.deepStrictEqual([s.label, iso(s.at)], ['Closed', '2027-01-03T23:00Z']);
  s = st('cme', '2027-01-18T17:00:00Z'); assert.strictEqual(iso(s.at), '2027-01-18T18:00Z');
  s = st('cme', '2026-12-31T23:30:00Z'); assert.strictEqual(s.label, 'Closed');
});
test('bars stay inside the day and "in" times round up', () => {
  const from = Date.parse('2026-12-29T05:00:00Z');
  for (const e of H.EXCHANGES) for (const b of H.bars(e, from, from + 86400e3)) assert.ok(b.left >= 0 && b.width > 0 && b.left + b.width <= 1 + 1e-9, e.id);
  assert.strictEqual(H.until(1), '1m'); assert.strictEqual(H.until(5 * 3600e3 + 48 * 60e3), '5h 48m'); assert.strictEqual(H.until(50 * 3600e3), '2d 2h');
});

(async () => {
  for (const [name, fn] of tests) { try { await fn(); n++; } catch (e) { console.error('FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; } }
  console.log(n + ' of ' + tests.length + ' passed');
})();
