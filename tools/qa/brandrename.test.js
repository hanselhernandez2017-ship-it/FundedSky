// server/brandrename.js: the name is replaced once, as a name only, and the stored platform key is left alone.
const test = require('node:test');
const assert = require('node:assert');
const { renamed } = require('../../server/brandrename');
const { platformName } = require('../../server/util');

test('renamed replaces both old names and nothing longer', () => {
  assert.equal(renamed('Open FundedSky Trade. FundedSky Trade\'s rules.'), 'Open SkyX. SkyX\'s rules.');
  assert.equal(renamed('Open FundedSky X. FundedSky X\'s rules, on FundedSky X.'), 'Open SkyX. SkyX\'s rules, on SkyX.');
  assert.equal(renamed('A FundedSky Trader on fundedsky-trade, FundedSky Xtra, FundedSky the firm'), 'A FundedSky Trader on fundedsky-trade, FundedSky Xtra, FundedSky the firm');
  assert.equal(renamed('{"x":"one\\nFundedSky Trade checks","y":"FundedSky X\\n"}'), '{"x":"one\\nSkyX checks","y":"SkyX\\n"}');
});
test('platformName shows the stored key as SkyX', () => {
  assert.equal(platformName('FundedSky Trade'), 'SkyX');
  assert.equal(platformName('Tradovate'), 'Tradovate');
});

// run() against a lane database only (never the main fs): node --test with DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane>
const DB_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
test('run: once, both old names renamed except in legal pages and the email legal footer; votes rekeyed', { skip: !DB_OK && 'set DATABASE_URL to a lane database' }, async () => {
  const db = require('../../server/db'); const B = require('../../server/brandrename');
  const KEYS = [B.KEY, 'content.pages', 'store.emails.brand'];
  const saved = await db.all('SELECT k, v FROM kv WHERE k = ANY($1)', [KEYS]);
  const put = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2::jsonb) ON CONFLICT (k) DO UPDATE SET v=$2::jsonb', [k, JSON.stringify(v)]);
  const get = async (k) => (await db.one('SELECT v FROM kv WHERE k=$1', [k])).v;
  const page = { title: 'On FundedSky Trade', txt: 'Trade on FundedSky X, the FundedSky Trader way.', status: 'Published' };
  const T = 'zz-brandrename-test ';
  const u = await db.one('SELECT id FROM users ORDER BY id LIMIT 1');
  const votes = () => db.all('SELECT title, vote FROM article_votes WHERE user_id=$1 AND title LIKE $2 ORDER BY title', [u.id, '%' + T + '%']);
  try {
    await db.q('DELETE FROM kv WHERE k=$1', [B.KEY]);
    await put('content.pages', { terms: page, 'refund-policy': page, rules: page });
    await put('store.emails.brand', { legal: 'FundedSky Trade is simulated on FundedSky X.', name: 'FundedSky X' });
    await db.q("INSERT INTO article_votes(user_id,title,vote,updated_at) VALUES($1,$2,'up',now()-interval '2 days'),($1,$3,'down',now()-interval '1 day'),($1,$4,'up',now()),($1,$5,'down',now())",
      [u.id, 'FundedSky X ' + T + 'a', 'FundedSky Trade ' + T + 'a', 'SkyX ' + T + 'b', 'FundedSky X ' + T + 'b']);
    const r = await B.run();
    assert.equal(r.result, 'changed');
    assert.deepEqual(r.skippedLegal.sort(), ['content.pages.refund-policy', 'content.pages.terms', 'store.emails.brand.legal']);
    const pages = await get('content.pages');
    assert.deepEqual(pages.terms, page); assert.deepEqual(pages['refund-policy'], page);
    assert.deepEqual(pages.rules, { title: 'On SkyX', txt: 'Trade on SkyX, the FundedSky Trader way.', status: 'Published' });
    assert.deepEqual(await get('store.emails.brand'), { legal: 'FundedSky Trade is simulated on FundedSky X.', name: 'SkyX' });
    /* a: the newest old vote moves, the other stays on its old title; b: the vote already on the new title is kept */
    assert.deepEqual(await votes(), [
      { title: 'FundedSky X ' + T + 'a', vote: 'up' }, { title: 'FundedSky X ' + T + 'b', vote: 'down' },
      { title: 'SkyX ' + T + 'a', vote: 'down' }, { title: 'SkyX ' + T + 'b', vote: 'up' }]);
    const audit = await db.one("SELECT meta FROM audit WHERE action='content.brandrename' ORDER BY id DESC LIMIT 1");
    assert.equal(audit.meta.migration, 'migr.brandskyx.v1');
    assert.ok(JSON.stringify(audit.meta).includes('content.pages.terms'));
    await put('content.pages', { rules: page });
    assert.equal(await B.run(), null);
    assert.deepEqual((await get('content.pages')).rules, page);
  } finally {
    await db.q('DELETE FROM article_votes WHERE user_id=$1 AND title LIKE $2', [u.id, '%' + T + '%']);
    await db.q('DELETE FROM kv WHERE k = ANY($1)', [KEYS]);
    for (const x of saved) await put(x.k, x.v);
    await db.pool.end();
  }
});
