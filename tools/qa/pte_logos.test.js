'use strict';
// Engine instrument logos (server/pte/logos.js) and their use in server/pte/market.js: node --test tools/qa/pte_logos.test.js
// No database and no outside network: remote reads go through a stand-in request function, the fake engine runs on 127.0.0.1.
const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('dns');
const { EventEmitter } = require('events');
const LG = require('../../server/pte/logos');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(20)]);
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><defs><linearGradient id="g"/></defs><circle r="4" fill="url(#g)"/></svg>');
const dataOf = (type, buf) => 'data:' + type + ';base64,' + buf.toString('base64');

test('pick: the first present usable field, in the documented order', () => {
  assert.deepEqual(LG.FIELDS, ['logoUrl', 'logo', 'iconUrl', 'icon', 'image', 'imageUrl']);
  assert.equal(LG.pick({ logo: 'https://cdn.example.com/b.png', logoUrl: 'https://cdn.example.com/a.png' }).field, 'logoUrl');
  assert.equal(LG.pick({ imageUrl: 'https://cdn.example.com/x.png', icon: { url: 'https://cdn.example.com/i.svg' } }).field, 'icon');
  assert.equal(LG.pick({ icon: { url: 'https://cdn.example.com/i.svg' } }).url, 'https://cdn.example.com/i.svg');
  // a present but unusable field falls through to the next usable one; with none usable the first present is named with the reason
  assert.equal(LG.pick({ logoUrl: 'http://cdn.example.com/a.png', image: 'https://cdn.example.com/b.png' }).field, 'image');
  assert.deepEqual(LG.pick({ logoUrl: 'http://cdn.example.com/a.png' }), { field: 'logoUrl', why: 'not https' });
  assert.deepEqual(LG.pick({ logo: 42 }), { field: 'logo', why: 'not a string or { url }' });
  assert.equal(LG.pick({ base: 'BTC', logo: '' }), null);
  assert.equal(LG.pick(null), null);
});

test('check: https on 443 to public hosts, or small png/svg/webp data addresses', () => {
  for (const u of ['https://cdn.example.com/btc.png', 'https://cdn.example.com:443/a/b.svg?v=2', 'https://8.8.8.8/x.png']) assert.equal(LG.check(u).ok, true, u);
  const bad = {
    'http://cdn.example.com/a.png': 'not https', 'ftp://cdn.example.com/a.png': 'not https', 'https://cdn.example.com:8443/a.png': 'port other than 443',
    'https://u:p@cdn.example.com/a.png': 'address has a user name or password', '//cdn.example.com/a.png': 'not an address',
    '/v1/../admin': 'relative path with characters we do not read', '/v1/x/%2e%2e/y': 'relative path with characters we do not read', '/a//b.png': 'relative path with characters we do not read',
    '/icons/<x>.svg': 'relative path with characters we do not read', '/icons/a.png#frag': 'relative path with characters we do not read',
    'https://localhost/a.png': 'private or local host', 'https://127.0.0.1/a.png': 'private or local host', 'https://10.1.2.3/a.png': 'private or local host',
    'https://169.254.169.254/latest/meta-data': 'private or local host', 'https://[::1]/a.png': 'private or local host', 'https://[fd00:ec2::254]/a': 'private or local host',
    'https://[::ffff:192.168.1.1]/a': 'private or local host', 'https://metadata.google.internal/a': 'private or local host', 'https://printer.local/a.png': 'private or local host',
    'https://intranet/a.png': 'private or local host', 'https://cdn.example.com/a b.png': 'address has spaces or control characters', 'javascript:alert(1)': 'not https'
  };
  for (const [u, why] of Object.entries(bad)) assert.deepEqual(LG.check(u), { ok: false, why }, u);
  // a path on the engine (the engine's iconUrl): kept as an engine address, resolved against the engine base when read
  for (const u of ['/v1/instruments/AAPL-PERP/icon', '/static/logos/btc.png', '/icons/btc.svg?v=2']) assert.deepEqual(LG.check(u), { ok: true, kind: 'engine', url: u }, u);
  assert.equal(LG.pick({ iconUrl: '/v1/instruments/AAPL-PERP/icon' }).kind, 'engine');
  assert.equal(LG.check('https://cdn.example.com/' + 'a'.repeat(2100)).why, 'address too long');
  assert.equal(LG.check(dataOf('image/png', PNG)).kind, 'data');
  assert.equal(LG.check(dataOf('image/svg+xml', SVG)).ok, true);
  assert.equal(LG.check(dataOf('image/gif', PNG)).ok, false);
  assert.equal(LG.check(dataOf('text/html', Buffer.from('<b>x</b>'))).ok, false);
  assert.equal(LG.check(dataOf('image/png', Buffer.alloc(LG.DATA_MAX + 10))).why, 'data address too large');
});

test('describe: field names, the logo field and counts, never an address', () => {
  const rows = [
    { instrumentId: 'BTCUSDT-PERP', base: 'BTC', logoUrl: 'https://cdn.example.com/btc.png?sig=SECRET' },
    { instrumentId: 'ETHUSDT-PERP', base: 'ETH', logoUrl: 'https://cdn.example.com/eth.png' },
    { instrumentId: 'XUSDT-PERP', base: 'X', logoUrl: 'http://cdn.example.com/x.png' },
    { instrumentId: 'YUSDT-PERP', base: 'Y' },
    { instrumentId: 'AAPL-PERP', base: 'AAPL', iconUrl: '/v1/instruments/AAPL-PERP/icon?sig=SECRET' }
  ];
  const d = LG.describe(rows);
  assert.deepEqual(d.fields, ['instrumentId', 'base', 'logoUrl']);
  assert.equal(d.logoField, 'logoUrl'); assert.deepEqual(d.logoFields, { logoUrl: 3, iconUrl: 1 });
  assert.equal(d.withLogo, 3); assert.deepEqual(d.refused, { 'not https': 1 }); assert.equal(d.total, 5);
  assert.deepEqual(d.sources, { 'https address (public fetch, no credentials)': 2, 'relative path, resolved against engine base': 1 });
  assert.ok(!/https?:\/\/|SECRET|\/v1\//.test(JSON.stringify(d)));
  assert.deepEqual(LG.describe([]), { fields: [], checked: LG.FIELDS, logoField: null, logoFields: {}, withLogo: 0, sources: {}, refused: {}, total: 0 });
});

test('accept: content type and bytes must agree; size limit; SVG without script or outside references', () => {
  assert.equal(LG.accept(PNG, 'image/png').type, 'image/png');
  assert.equal(LG.accept(JPG, 'image/jpeg; charset=binary').type, 'image/jpeg');
  assert.equal(LG.accept(WEBP, 'image/webp').type, 'image/webp');
  assert.equal(LG.accept(SVG, 'image/svg+xml').type, 'image/svg+xml');
  const no = (body, type, re) => assert.throws(() => LG.accept(body, type), (e) => e.code === 'LOGO_REFUSED' && re.test(e.message), type + ' ' + String(body).slice(0, 40));
  no(PNG, 'text/html', /content type/); no(PNG, '', /content type/); no(PNG, 'image/gif', /content type/);
  no(Buffer.from('<html><script>x</script></html>'), 'image/png', /bytes/);
  no(SVG, 'image/png', /bytes/); no(PNG, 'image/svg+xml', /bytes/);
  no(Buffer.concat([PNG, Buffer.alloc(LG.MAX_BYTES)]), 'image/png', /too large/);
  no(Buffer.alloc(0), 'image/png', /empty/);
  for (const s of ['<svg><script>alert(1)</script></svg>', '<svg onload="alert(1)"></svg>', '<svg><foreignObject><div/></foreignObject></svg>',
    '<svg><a href="javascript:alert(1)"><circle/></a></svg>', '<svg><image href="https://evil.example.com/t.png"/></svg>', '<svg><use xlink:href="https://evil.example.com/s.svg#a"/></svg>',
    '<svg><rect style="fill:url(https://evil.example.com/x)"/></svg>', '<!DOCTYPE svg [<!ENTITY x "y">]><svg>&x;</svg>', '<svg><style>@import url(x.css)</style></svg>',
    '<svg><iframe src="x"/></svg>']) no(Buffer.from(s), 'image/svg+xml', /svg with script|bytes/);
  assert.equal(LG.svgSafe('<svg><use href="#a"/><image href="data:image/png;base64,iVBOR"/></svg>'), true);
});

// a stand-in for https.request: routes[url] = { status, headers, body, chunks } or a function; records every request
function fakeRequest(routes, seen) {
  return (opts, onRes) => {
    const req = new EventEmitter(); const url = 'https://' + opts.host + opts.path; seen.push({ url, opts });
    req.destroy = () => { req.destroyed = true; };
    req.end = () => {
      // like a real connection: the host name goes through opts.lookup first (IP literals are not looked up)
      const go = () => {
        const r = typeof routes[url] === 'function' ? routes[url]() : routes[url];
        if (!r) return req.emit('error', Object.assign(new Error('no route ' + url), { code: 'ECONNREFUSED' }));
        if (r.hang) return;
        const res = new EventEmitter(); res.statusCode = r.status || 200; res.headers = r.headers || {}; res.resume = () => {};
        onRes(res);
        setImmediate(() => { for (const c of r.chunks || [r.body || Buffer.alloc(0)]) { if (req.destroyed) return; res.emit('data', c); } if (!req.destroyed) res.emit('end'); });
      };
      if (require('net').isIP(opts.host)) return setImmediate(go);
      opts.lookup(opts.host, {}, (err) => (err ? req.emit('error', err) : go()));
    };
    return req;
  };
}
// DNS answers by host name for the real netguard.guardedLookup (dns.lookup is swapped for the test)
async function withDns(table, fn) {
  const real = dns.lookup;
  dns.lookup = (host, o, cb) => { const a = table[host]; if (!a) return cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })); cb(null, a.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))); };
  try { return await fn(); } finally { dns.lookup = real; }
}

test('fetchImage: SSRF guard on every hop, redirects, size, timeout', async () => {
  const DNSX = { 'cdn.example.com': ['93.184.216.34'], 'evil.example.com': ['93.184.216.35', '10.0.0.5'], 'rebind.example.com': ['127.0.0.1'], 'v6.example.com': ['fe80::1'] };
  await withDns(DNSX, async () => {
    const seen = [];
    const routes = {
      'https://cdn.example.com/ok.png': { headers: { 'content-type': 'image/png' }, body: PNG },
      'https://cdn.example.com/r1': { status: 302, headers: { location: '/ok.png' } },
      'https://cdn.example.com/to-private': { status: 301, headers: { location: 'https://10.0.0.1/x.png' } },
      'https://cdn.example.com/to-meta': { status: 307, headers: { location: 'https://169.254.169.254/latest' } },
      'https://cdn.example.com/to-http': { status: 302, headers: { location: 'http://cdn.example.com/ok.png' } },
      'https://cdn.example.com/to-evil': { status: 302, headers: { location: 'https://evil.example.com/x.png' } },
      'https://cdn.example.com/loop': { status: 302, headers: { location: '/loop' } },
      'https://cdn.example.com/big': { headers: { 'content-type': 'image/png' }, chunks: [PNG, Buffer.alloc(LG.MAX_BYTES)] },
      'https://cdn.example.com/biglen': { headers: { 'content-type': 'image/png', 'content-length': String(LG.MAX_BYTES + 1) }, body: PNG },
      'https://cdn.example.com/404': { status: 404 },
      'https://cdn.example.com/slow': { hang: true }
    };
    const F = (u, o) => LG.fetchImage(u, Object.assign({ request: fakeRequest(routes, seen) }, o || {}));
    const refused = async (u, re, o) => { await assert.rejects(F(u, o), (e) => e.code === 'LOGO_REFUSED' && re.test(e.message), u); };
    const r = await F('https://cdn.example.com/ok.png');
    assert.equal(r.status, 200); assert.ok(r.body.equals(PNG)); assert.equal(r.type, 'image/png');
    assert.equal(seen[0].opts.port, 443); assert.equal(seen[0].opts.agent, false);
    // no key, token or cookie of ours goes to a logo host
    assert.deepEqual(Object.keys(seen[0].opts.headers).sort(), ['Accept', 'User-Agent']);
    assert.ok((await F('https://cdn.example.com/r1')).body.equals(PNG));
    let n = seen.length; await refused('https://cdn.example.com/to-private', /private/); assert.equal(seen.length, n + 1, 'the private redirect is never requested');
    await refused('https://cdn.example.com/to-meta', /private/);
    await refused('https://cdn.example.com/to-http', /not https/);
    await refused('https://cdn.example.com/to-evil', /private/);
    await refused('https://evil.example.com/x.png', /private/);
    await refused('https://rebind.example.com/x.png', /private/);
    await refused('https://v6.example.com/x.png', /private/);
    await refused('https://cdn.example.com/loop', /too many redirects/);
    await refused('https://cdn.example.com/big', /too large/);
    await refused('https://cdn.example.com/biglen', /too large/);
    await refused('https://cdn.example.com/404', /answered 404/);
    const t0 = Date.now(); await refused('https://cdn.example.com/slow', /timed out/, { timeoutMs: 80 }); assert.ok(Date.now() - t0 < 1000);
    n = seen.length; await refused('https://127.0.0.1/x.png', /private/); await refused('http://cdn.example.com/ok.png', /not https/); assert.equal(seen.length, n);
  });
  // the real https.request with the real guard: a loopback literal and a name resolving to loopback never connect
  await assert.rejects(LG.fetchImage('https://127.0.0.1/x.png', { timeoutMs: 2000 }), (e) => e.code === 'LOGO_REFUSED' && /private/.test(e.message));
  await withDns({ 'cdn.example.com': ['127.0.0.1'] }, () => assert.rejects(LG.fetchImage('https://cdn.example.com/x.png', { timeoutMs: 2000 }), (e) => e.code === 'LOGO_REFUSED' && /private/.test(e.message)));
});

test('serve: one read per address, a day in memory, failures remembered, data addresses decoded, cache bounded', async () => {
  let now = 1e12; const reads = []; const logs = [];
  const answers = { 'https://cdn.example.com/sol.png': () => ({ type: 'image/png', body: PNG }), 'https://cdn.example.com/bad.png': () => { throw Object.assign(new Error('answered 500'), { code: 'LOGO_REFUSED' }); }, 'https://cdn.example.com/html': () => ({ type: 'text/html', body: Buffer.from('<html>') }) };
  const L = LG.create({ now: () => now, log: (s) => logs.push(s), fetch: async (u) => { reads.push(u); await new Promise((r) => setTimeout(r, 5)); return answers[u](); } });
  L.setList([['SOL-PERP', { logoUrl: 'https://cdn.example.com/sol.png' }], ['BAD-PERP', { logo: 'https://cdn.example.com/bad.png' }], ['HTML-PERP', { icon: 'https://cdn.example.com/html' }],
    ['SVG-PERP', { image: dataOf('image/svg+xml', SVG) }], ['NONE-PERP', { base: 'NONE' }], ['PRIV-PERP', { logoUrl: 'https://10.0.0.1/a.png' }], ['EVIL-PERP', { logoUrl: dataOf('image/svg+xml', Buffer.from('<svg onload="x()"></svg>')) }]]);
  assert.match(L.url('SOL-PERP'), /^\/api\/trade\/logo\/SOL-PERP\?v=[0-9a-f]{12}$/);
  assert.equal(L.url('NONE-PERP'), null); assert.equal(L.url('PRIV-PERP'), null); assert.equal(L.url('BTC-PERP'), null);
  const [a, b] = await Promise.all([L.serve('SOL-PERP'), L.serve('SOL-PERP')]);
  assert.ok(a.body.equals(PNG) && b.body.equals(PNG)); assert.equal(a.type, 'image/png'); assert.equal(reads.length, 1, 'joined');
  await L.serve('SOL-PERP'); assert.equal(reads.length, 1, 'cached');
  now += 25 * 3600e3; await L.serve('SOL-PERP'); assert.equal(reads.length, 2, 'read again after a day');
  assert.ok(L.url('BAD-PERP'));
  assert.equal(await L.serve('BAD-PERP'), null); assert.equal(await L.serve('BAD-PERP'), null); assert.equal(reads.filter((u) => /bad/.test(u)).length, 1, 'failure remembered');
  assert.equal(L.url('BAD-PERP'), null, 'the list stops offering a logo that just failed');
  now += 11 * 60e3; assert.ok(L.url('BAD-PERP'), 'offered again after 10 minutes'); assert.equal(await L.serve('BAD-PERP'), null); assert.equal(reads.filter((u) => /bad/.test(u)).length, 2, 'retried after 10 minutes');
  assert.equal(logs.filter((s) => /BAD-PERP/.test(s)).length, 1, 'one log line per address and reason');
  assert.equal(await L.serve('HTML-PERP'), null);
  assert.equal((await L.serve('SVG-PERP')).type, 'image/svg+xml');
  assert.equal(await L.serve('EVIL-PERP'), null);
  assert.equal(await L.serve('NONE-PERP'), null);
  // a new address for a market: a new ?v and a new read; a market without a logo any more: none
  const v1 = L.url('SOL-PERP'); answers['https://cdn.example.com/sol2.png'] = answers['https://cdn.example.com/sol.png'];
  L.setList([['SOL-PERP', { logoUrl: 'https://cdn.example.com/sol2.png' }]]);
  assert.notEqual(L.url('SOL-PERP'), v1); await L.serve('SOL-PERP'); assert.equal(reads[reads.length - 1], 'https://cdn.example.com/sol2.png');
  assert.equal(L.url('SVG-PERP'), null); assert.equal(await L.serve('SVG-PERP'), null);
  // at most cacheMax bytes are kept
  const C = LG.create({ cacheMax: PNG.length * 2, fetch: async () => ({ type: 'image/png', body: PNG }), log: () => {} });
  C.setList(['A', 'B', 'C', 'D'].map((s) => [s + '-PERP', { logoUrl: 'https://cdn.example.com/' + s + '.png' }]));
  for (const s of ['A', 'B', 'C', 'D']) await C.serve(s + '-PERP');
  assert.ok(C.stats().bytes <= PNG.length * 2 && C.stats().cached === 2);
  // at most `concurrency` remote reads at once
  let live = 0; let peak = 0;
  const Q = LG.create({ concurrency: 2, log: () => {}, fetch: async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 10)); live--; return { type: 'image/png', body: PNG }; } });
  Q.setList([1, 2, 3, 4, 5, 6].map((i) => ['M' + i + '-PERP', { logoUrl: 'https://cdn.example.com/' + i + '.png' }]));
  await Promise.all([1, 2, 3, 4, 5, 6].map((i) => Q.serve('M' + i + '-PERP')));
  assert.equal(peak, 2);
});

test('engine paths: read through the engine transport, a redirect read with no credentials, transient failures retried sooner', async () => {
  let now = 1e12; const eng = []; const pub = []; const logs = [];
  const engine = {
    '/v1/instruments/AAPL-PERP/icon': () => ({ status: 200, type: 'image/svg+xml', body: SVG, url: 'https://engine.example.com/pte/v1/instruments/AAPL-PERP/icon' }),
    '/v1/instruments/MOVED-PERP/icon': () => ({ status: 302, location: 'https://cdn.example.com/moved.png', body: Buffer.alloc(0), url: 'https://engine.example.com/pte/v1/instruments/MOVED-PERP/icon' }),
    '/v1/instruments/REL-PERP/icon': () => ({ status: 302, location: '/files/rel.png', body: Buffer.alloc(0), url: 'https://engine.example.com/pte/v1/instruments/REL-PERP/icon' }),
    '/v1/instruments/GONE-PERP/icon': () => ({ status: 404, body: Buffer.alloc(0), url: 'https://engine.example.com/x' }),
    '/v1/instruments/BUSY-PERP/icon': () => { throw Object.assign(new Error('busy'), { code: 'RATE_LIMITED' }); },
    '/v1/instruments/HTML-PERP/icon': () => ({ status: 200, type: 'text/html', body: Buffer.from('<html>'), url: 'https://engine.example.com/x' })
  };
  const L = LG.create({ now: () => now, log: (s) => logs.push(s),
    engineFetch: async (p, lim) => { eng.push({ p, lim }); return engine[p](); },
    fetch: async (u) => { pub.push(u); return { type: 'image/png', body: PNG }; } });
  L.setList(['AAPL', 'MOVED', 'REL', 'GONE', 'BUSY', 'HTML'].map((s) => [s + '-PERP', { iconUrl: '/v1/instruments/' + s + '-PERP/icon' }]));
  const a = await L.serve('AAPL-PERP');
  assert.equal(a.type, 'image/svg+xml'); assert.deepEqual(eng[0], { p: '/v1/instruments/AAPL-PERP/icon', lim: { maxBytes: LG.MAX_BYTES, timeoutMs: 5000 } });
  assert.equal(pub.length, 0, 'an engine path never goes through the public fetcher');
  await L.serve('AAPL-PERP'); assert.equal(eng.length, 1, 'cached');
  // a redirect from the engine is read by the public guarded fetcher (no credentials), resolved against the engine address
  assert.equal((await L.serve('MOVED-PERP')).type, 'image/png'); assert.equal(pub[0], 'https://cdn.example.com/moved.png');
  await L.serve('REL-PERP'); assert.equal(pub[1], 'https://engine.example.com/files/rel.png');
  assert.equal(await L.serve('GONE-PERP'), null); assert.equal(await L.serve('HTML-PERP'), null);
  assert.ok(logs.some((s) => /GONE-PERP.*engine answered 404/.test(s)) && logs.some((s) => /HTML-PERP.*content type/.test(s)));
  // a rate limit is tried again after a minute, a 404 only after failMs
  assert.equal(await L.serve('BUSY-PERP'), null); assert.ok(logs.some((s) => /BUSY-PERP.*engine rate limited/.test(s)));
  now += 61e3; await L.serve('BUSY-PERP'); await L.serve('GONE-PERP');
  assert.equal(eng.filter((x) => /BUSY/.test(x.p)).length, 2); assert.equal(eng.filter((x) => /GONE/.test(x.p)).length, 1);
  // the real public fetcher behind an engine redirect sends no credentials (only Accept and User-Agent)
  await withDns({ 'cdn.example.com': ['93.184.216.34'] }, async () => {
    const seen = []; const req = fakeRequest({ 'https://cdn.example.com/moved.png': { headers: { 'content-type': 'image/png' }, body: PNG } }, seen);
    const R = LG.create({ log: () => {}, engineFetch: async () => engine['/v1/instruments/MOVED-PERP/icon'](), fetch: (u) => LG.fetchImage(u, { request: req }) });
    R.setList([['MOVED-PERP', { iconUrl: '/v1/instruments/MOVED-PERP/icon' }]]);
    assert.equal((await R.serve('MOVED-PERP')).type, 'image/png');
    assert.equal(seen.length, 1); assert.deepEqual(Object.keys(seen[0].opts.headers).sort(), ['Accept', 'User-Agent']);
  });
});

test('client.assetPath: the base prefix is added once; API paths get the token, others none; unsafe paths refused', () => {
  const C = require('../../server/pte/client');
  assert.deepEqual(C.assetPath('/v1/instruments/AAPL-PERP/icon', 'https://engine.example.com/pte'), { path: '/v1/instruments/AAPL-PERP/icon', api: true });
  assert.deepEqual(C.assetPath('/pte/v1/instruments/AAPL-PERP/icon', 'https://engine.example.com/pte'), { path: '/v1/instruments/AAPL-PERP/icon', api: true });
  assert.deepEqual(C.assetPath('/static/icons/AAPL.svg', 'https://engine.example.com'), { path: '/static/icons/AAPL.svg', api: false });
  assert.deepEqual(C.assetPath('/v1/instruments/AAPL-PERP/icon?v=2', 'http://127.0.0.1:8790'), { path: '/v1/instruments/AAPL-PERP/icon?v=2', api: true });
  for (const p of ['/v1/../admin', '/static/%2e%2e/x', '//evil.example.com/x', 'https://evil.example.com/x', '/a b', '/x#y', '', '/' + 'a'.repeat(2100), '/v1/x\\y']) assert.equal(C.assetPath(p, 'https://engine.example.com/pte'), null, p);
});

test('logo alias: XYZ-AAPL-PERP (our own feed) shows the engine\'s AAPL-PERP logo; crypto never aliases', () => {
  const L = LG.create({ log: () => {}, engineFetch: async () => ({ status: 404 }), fetch: async () => ({}) });
  L.setList([['AAPL-PERP', { iconUrl: '/v1/instruments/AAPL-PERP/icon' }], ['GOLD-PERP', { iconUrl: '/i/gold.svg' }], ['BTC-PERP', { iconUrl: '/i/btc.svg' }], ['SPX-PERP', { iconUrl: '/i/spx.svg' }]]);
  assert.equal(L.url('XYZ-AAPL-PERP'), L.url('AAPL-PERP')); assert.ok(L.url('XYZ-AAPL-PERP'));
  assert.equal(L.url('XYZ-SPX-PERP'), L.url('SPX-PERP'));
  assert.ok(L.has('XYZ-AAPL-PERP'));
  assert.equal(L.url('XYZ-BTC-PERP'), null, 'BTC is not a stock, index or commodity of the dex');
  assert.equal(L.url('XYZ-NVDA-PERP'), null, 'no engine logo for NVDA');
  assert.equal(L.url('ETH-PERP'), null);
  assert.equal(L.url('AAPL'), null);
});

test('market.js with the fake engine: relative iconUrl read through the engine transport with the token, absolute https with none, diagnostics show the engine host only', async () => {
  const client = require('../../server/pte/client');
  const market = require('../../server/pte/market');
  const fake = require('../dev/pte-fake/server');
  const F = await fake.start({ port: 0, delayMs: 0, bases: ['BTC', 'ETH', 'SOL'] });
  delete process.env.PTE_BASE;
  client.reset();
  client.setCredentials(async () => ({ gatewayUrl: F.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  // the public fetcher, with a stand-in for https.request: records every request it would send to a third-party host
  const seen = [];
  const routes = { 'https://cdn.example.com/hype.png': { headers: { 'content-type': 'image/png' }, body: PNG } };
  const logos = LG.create({ log: () => {}, fetch: (u) => LG.fetchImage(u, { request: fakeRequest(routes, seen) }) });
  const M = market.create({ logos, offered: null, controls: async () => {}, statusOf: () => 'open', marketStatus: () => ({ all: false, status: {} }), config: async () => ({ minNotional: 10, takerBps: 4.5, makerBps: 1.5 }), ours: null, log: () => {} });
  const add = (b) => fetch(F.url + '/_fake/instrument', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  try {
    await add({ instrumentId: 'HYPEUSDT-PERP', base: 'HYPE', quote: 'USDT', iconUrl: 'https://cdn.example.com/hype.png' });
    await add({ instrumentId: 'AAPL-PERP', base: 'AAPL', quote: 'USD', iconUrl: '/static/icons/AAPL.svg' });
    await add({ instrumentId: 'WIFUSDT-PERP', base: 'WIF', quote: 'USDT', iconUrl: 'http://cdn.example.com/wif.png' });
    const L = await M.markets();
    const by = Object.fromEntries(L.markets.map((r) => [r.id, r]));
    // the engine's AAPL-PERP is our XYZ-AAPL-PERP (server/pte/instruments.js), the id our own feed uses
    for (const id of ['BTC-PERP', 'ETH-PERP', 'SOL-PERP', 'HYPE-PERP', 'XYZ-AAPL-PERP']) assert.match(by[id].logo, new RegExp('^/api/trade/logo/' + id + '\\?v=[0-9a-f]{12}$'), id);
    assert.ok(!by['AAPL-PERP'], 'no crypto AAPL-PERP row');
    assert.ok(by['WIF-PERP'] && !('logo' in by['WIF-PERP']), 'an http logo is refused');
    // relative under the API: from the fake engine, with the platform token
    const s = await logos.serve('SOL-PERP'); assert.equal(s.type, 'image/svg+xml'); assert.match(s.body.toString(), />SOL</);
    // relative outside the API: from the fake engine, with no credentials
    const a = await logos.serve('XYZ-AAPL-PERP'); assert.match(a.body.toString(), />AAPL</);
    // an old address (/api/trade/logo/AAPL-PERP, kept by a browser) still gets the same logo
    assert.equal(logos.url('AAPL-PERP'), by['XYZ-AAPL-PERP'].logo); assert.ok((await logos.serve('AAPL-PERP')).body.equals(a.body));
    assert.deepEqual(F.state.iconReads, [{ path: '/v1/instruments/SOLUSDT-PERP/icon', auth: true }, { path: '/static/icons/AAPL.svg', auth: false }]);
    // absolute https to a third-party host: the public fetcher, no Authorization (only Accept and User-Agent), never the engine
    const h = await withDns({ 'cdn.example.com': ['93.184.216.34'] }, () => logos.serve('HYPE-PERP')); assert.ok(h && h.body.equals(PNG));
    assert.equal(seen.length, 1); assert.equal(seen[0].url, 'https://cdn.example.com/hype.png');
    assert.deepEqual(Object.keys(seen[0].opts.headers).sort(), ['Accept', 'User-Agent']);
    assert.ok(!Object.keys(seen[0].opts.headers).some((k) => /authorization|cookie/i.test(k)));
    assert.equal(F.state.iconReads.length, 2, 'the engine got no request for the third-party logo');
    const inv = await M.inventory();
    const host = new URL(F.url).host;
    assert.equal(inv.instrumentKeys.logoField, 'iconUrl'); assert.deepEqual(inv.instrumentKeys.logoFields, { iconUrl: 6 });
    assert.equal(inv.instrumentKeys.withLogo, 5); assert.deepEqual(inv.instrumentKeys.refused, { 'not https': 1 });
    assert.deepEqual(inv.instrumentKeys.sources, { 'relative path, resolved against engine base': 4, 'https address (public fetch, no credentials)': 1 });
    assert.equal(inv.instrumentKeys.engineBase, host);
    assert.equal(inv.sample[0].iconUrl, '(relative path, resolved against engine base ' + host + '/...)');
    assert.ok(!/\/v1\/instruments\/[A-Z]+USDT-PERP\/icon|static\/icons|cdn\.example\.com\/hype|pte_test/.test(JSON.stringify(inv)));
  } finally { M.stop(); await F.stop(); }
  assert.equal(logos.url('SOL-PERP'), null, 'stop() forgets the list');
});
