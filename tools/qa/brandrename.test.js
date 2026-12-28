// server/brandrename.js: the name is replaced once, as a name only, and the stored platform key is left alone.
const test = require('node:test');
const assert = require('node:assert');
const { renamed } = require('../../server/brandrename');
const { platformName } = require('../../server/util');

test('renamed replaces the name and nothing longer', () => {
  assert.equal(renamed('Open FundedSky Trade. FundedSky Trade\'s rules.'), 'Open FundedSky X. FundedSky X\'s rules.');
  assert.equal(renamed('A FundedSky Trader on fundedsky-trade'), 'A FundedSky Trader on fundedsky-trade');
  assert.equal(renamed('{"x":"one\\nFundedSky Trade checks"}'), '{"x":"one\\nFundedSky X checks"}');
});
test('platformName shows the stored key as FundedSky X', () => {
  assert.equal(platformName('FundedSky Trade'), 'FundedSky X');
  assert.equal(platformName('Tradovate'), 'Tradovate');
});

// run() against a lane database only (never the main fs): node --test with DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane>
const DB_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
test('run: once, pages renamed except legal ones, the email legal footer untouched', { skip: !DB_OK && 'set DATABASE_URL to a lane database' }, async () => {
  const db = require('../../server/db'); const B = require('../../server/brandrename');
  const KEYS = [B.KEY, 'content.pages', 'store.emails.brand'];
  const saved = await db.all('SELECT k, v FROM kv WHERE k = ANY($1)', [KEYS]);
  const put = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2::jsonb) ON CONFLICT (k) DO UPDATE SET v=$2::jsonb', [k, JSON.stringify(v)]);
  const get = async (k) => (await db.one('SELECT v FROM kv WHERE k=$1', [k])).v;
  const page = { title: 'On FundedSky Trade', txt: 'Trade on FundedSky Trade.', status: 'Published' };
  try {
    await db.q('DELETE FROM kv WHERE k=$1', [B.KEY]);
    await put('content.pages', { terms: page, 'refund-policy': page, rules: page });
    await put('store.emails.brand', { legal: 'FundedSky Trade is simulated.', name: 'FundedSky Trade' });
    const r = await B.run();
    assert.equal(r.result, 'changed');
    assert.deepEqual(r.skippedLegal.sort(), ['content.pages.refund-policy', 'content.pages.terms', 'store.emails.brand.legal']);
    const pages = await get('content.pages');
    assert.deepEqual(pages.terms, page); assert.deepEqual(pages['refund-policy'], page);
    assert.deepEqual(pages.rules, { title: 'On FundedSky X', txt: 'Trade on FundedSky X.', status: 'Published' });
    assert.deepEqual(await get('store.emails.brand'), { legal: 'FundedSky Trade is simulated.', name: 'FundedSky X' });
    const audit = await db.one("SELECT meta FROM audit WHERE action='content.brandrename' ORDER BY id DESC LIMIT 1");
    assert.ok(JSON.stringify(audit.meta).includes('content.pages.terms'));
    await put('content.pages', { rules: page });
    assert.equal(await B.run(), null);
    assert.deepEqual((await get('content.pages')).rules, page);
  } finally {
    await db.q('DELETE FROM kv WHERE k = ANY($1)', [KEYS]);
    for (const x of saved) await put(x.k, x.v);
    await db.pool.end();
  }
});
