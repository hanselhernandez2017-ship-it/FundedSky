#!/usr/bin/env node
// Tests for the Discord market plugin (server/dc_market.js, lane dc-market). Discord is a local stand-in (DISCORD_API_BASE) and the
// price feed is a FAKE defined here only; nothing ships with prices. Nothing here reaches real Discord.
//
//   node --test tools/qa/dc_market.test.js
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_market.test.js
//
// Covers: off with no feed (nothing posted, one mod log note a week), a connected feed with no fresh prices (one stale note a day),
// the brief window (08:00 UTC) and the recap window (00:15 UTC) every day of the week with no holidays (perps run 24/7), stale or
// missing markets left out, all missing posts nothing, every post claimed once.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const sent = [];
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { const m = /^\/api\/v10\/channels\/(\d+)\/messages/.exec(req.url) || /^\/channels\/(\d+)\/messages/.exec(req.url); if (m) { try { sent.push({ ch: m[1], body: JSON.parse(b) }); } catch (e) { /* ignore */ } } res.setHeader('content-type', 'application/json'); res.end('{"id":"1"}'); });
});
let DC, P, T;
test.before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + srv.address().port;
  DC = require('../../server/discord'); P = require('../../server/dc_market'); T = P._t;
  require('../../server/integrations').seen = async () => {};
  const H = require('../../server/hooks'); const keepStored = H.stored; H.stored = async (k) => (k === 'discord' ? { botToken: 'unit-test-token' } : keepStored(k));
});
test.after(() => { srv.close(); setTimeout(() => process.exit(0), 50).unref(); });

const CH = { market: '300000000000000002', mod_log: '300000000000000005' };
const C = { botToken: 'unit-test-token', guildId: '111111111111111111', ch_market: CH.market, ch_mod_log: CH.mod_log };
const mem = () => { const S = new Set(); DC.D.claim = async (k) => (S.has(k) ? false : (S.add(k), true)); DC.D.release = async (k) => S.delete(k); return S; };
const utc = (day, hm) => new Date(`${day}T${hm}:00Z`);
const at = (day, hm) => DC.etParts(utc(day, hm));
const to = (ch) => sent.filter((s) => s.ch === ch);
const reset = () => { sent.length = 0; T.did.clear(); P.setFeed(null); return mem(); };

// A fake feed: base prices (Tue Dec 1, 2026 is the day, Mon Nov 30 the prior day). `at` is when the numbers were last updated.
const PC = { 'BTC-PERP': 90000, 'ETH-PERP': 3000, 'SOL-PERP': 150, 'XRP-PERP': 2, 'DOGE-PERP': 0.2, 'HYPE-PERP': 30, 'XYZ-GOLD-PERP': 2000, 'XYZ-CL-PERP': 70, 'XYZ-SPX-PERP': 6000, 'XYZ-NVDA-PERP': 150 };
const prevOf = (d) => new Date(new Date(d + 'T12:00:00Z').getTime() - 864e5).toISOString().slice(0, 10);
const D = (s) => Math.min(10, PC[s] / 10);
function fake(day, hm, over = {}) {
  const t = utc(day, hm); const drop = over.drop || []; const age = over.age || {}; const prior = prevOf(day);
  return {
    getQuotes: async (ids) => Object.fromEntries(ids.filter((s) => !drop.includes(s)).map((s) => [s, { last: PC[s] + D(s), at: new Date(t.getTime() - (age[s] || 0)) }])),
    getSession: async (s, d) => {
      if (drop.includes(s)) return null;
      if (d === prior) return { open: PC[s] - D(s) / 2, high: PC[s] + D(s) / 2, low: PC[s] - D(s) / 2, close: PC[s], at: over.age && over.age[s] ? new Date(t.getTime() - over.age[s]) : utc(prior, '23:59'), final: over.final !== false };
      return { open: PC[s], high: PC[s] + D(s) * 1.2, low: PC[s] - D(s) * 0.3, close: PC[s] + D(s), at: new Date(t.getTime() - (age[s] || 0)), final: over.final !== false };
    }
  };
}

test('no feed: nothing to the market channel, one mod log note a week', async () => {
  reset();
  assert.equal(P.setFeed(null), undefined); assert.equal(T.feed(), null, 'the local replay feed makes up prices, so it is never used');
  assert.equal(await P.clock(C, at('2026-12-01', '08:00')), 1);
  assert.equal(to(CH.market).length, 0); assert.equal(to(CH.mod_log).length, 1);
  assert.equal(to(CH.mod_log)[0].body.embeds[0].title, 'Market Brief Is Waiting for a Price Feed');
  assert.equal(await P.clock(C, at('2026-12-02', '00:15')), 0, 'not again the same week');
  for (const d of ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']) { assert.equal(await P.clock(C, at(d, '08:30')), 0, d); assert.equal(await P.clock(C, at(d, '00:20')), 0, d); }
  assert.equal(to(CH.mod_log).length, 1, 'one note for the week');
  assert.equal(await P.clock(C, at('2026-12-07', '08:10')), 1, 'next week another');
  assert.equal(to(CH.mod_log)[1].body.embeds[0].title, 'Market Brief Is Waiting for a Price Feed');
  assert.doesNotMatch(JSON.stringify(to(CH.mod_log)[0].body), /Settings › Integrations|ES, NQ/);
});

const title0 = (i = 0) => to(CH.mod_log)[i].body.embeds[0].title;
test('a connected feed that returns nothing or throws: one Market Brief Skipped note a day, never the waiting note', async () => {
  reset(); P.setFeed({ getQuotes: async () => ({}), getSession: async () => null });
  assert.equal(await P.clock(C, at('2026-12-01', '08:10')), 1); assert.equal(to(CH.market).length, 0);
  assert.equal(title0(), 'Market Brief Skipped: Price Data Was Stale'); assert.match(to(CH.mod_log)[0].body.embeds[0].description, /daily market brief was not posted/);
  assert.equal(await P.clock(C, at('2026-12-01', '08:40')), 0, 'not every minute'); assert.equal(await P.clock(C, at('2026-12-01', '12:00')), 0, 'outside the window');
  assert.equal(await P.clock(C, at('2026-12-02', '00:20')), 1, 'the next day'); assert.match(to(CH.mod_log)[1].body.embeds[0].description, /daily recap was not posted/);
  reset(); P.setFeed({ getQuotes: async () => { throw new Error('down'); }, getSession: async () => { throw new Error('down'); } });
  assert.equal(await P.clock(C, at('2026-12-01', '08:10')), 1); assert.equal(to(CH.market).length, 0); assert.equal(to(CH.mod_log).length, 1);
  assert.equal(title0(), 'Market Brief Skipped: Price Data Was Stale');
  reset(); P.setFeed({ getQuotes: async () => ({}) }); assert.equal(T.feed(), null, 'a feed missing a method is not a feed');
});

test('brief: window 08:00 to 09:00 UTC, perps content, once', async () => {
  reset(); P.setFeed(fake('2026-12-01', '08:00'));
  assert.equal(await P.clock(C, at('2026-12-01', '07:59')), 0);
  assert.equal(await P.clock(C, at('2026-12-01', '08:00')), 1);
  const e = to(CH.market)[0].body.embeds[0]; assert.equal(e.title, 'Daily Market Brief'); assert.equal(e.color, 0x7CC4FF);
  for (const s of ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'HYPE', 'GOLD', 'CL', 'SPX', 'NVDA']) assert.match(e.description, new RegExp('\\*\\*' + s + '\\*\\*'), s);
  assert.doesNotMatch(e.description, /\*\*(ES|NQ|GC)\*\*|CME|Globex|holiday|ET\b/i);
  assert.match(e.description, /Bitcoin/); assert.match(e.description, /Markets trade 24\/7/); assert.match(e.description, /next funding <t:\d+:R>/);
  assert.match(e.description, /Prior Day Close 90,000\.00 · Now 90,010\.00 \(\+10\.00, \+0\.01%\)/); assert.match(e.description, /Day High 90,012\.00 · Low 89,997\.00/);
  assert.match(e.description, /Prior Day Close 0\.2000 · Now 0\.2200/, 'small prices keep their decimals');
  assert.equal(await P.clock(C, at('2026-12-01', '08:30')), 0, 'once'); assert.equal(to(CH.market).length, 1); assert.equal(to(CH.mod_log).length, 0);
  reset(); P.setFeed(fake('2026-12-01', '09:00')); assert.equal(await P.clock(C, at('2026-12-01', '09:00')), 0, 'after the window');
});

test('brief and recap: weekends and holidays are normal days (24/7), the day is the UTC day', async () => {
  for (const d of ['2026-12-05', '2026-12-06', '2026-12-25', '2026-11-26', '2027-01-01']) {
    reset(); P.setFeed(fake(d, '08:20')); assert.equal(await P.clock(C, at(d, '08:20')), 1, d + ' brief'); assert.equal(to(CH.market)[0].body.embeds[0].title, 'Daily Market Brief');
    reset(); P.setFeed(fake(d, '00:20')); assert.equal(await P.clock(C, at(d, '00:20')), 1, d + ' recap'); assert.equal(to(CH.market)[0].body.embeds[0].title, 'Daily Recap');
  }
  const cal = require('../../server/calendar');
  assert.deepEqual(cal.calendar(utc('2026-12-01', '09:00')), [], 'no market holidays'); assert.equal(cal.holidayShut('2026-12-25', 12, 0), false);
  assert.equal(cal.nextFunding(utc('2026-12-01', '08:00')).toISOString(), '2026-12-01T09:00:00.000Z', 'funding is hourly, on the hour');
  assert.equal(cal.nextFunding(utc('2026-12-01', '08:59')).toISOString(), '2026-12-01T09:00:00.000Z');
  assert.equal(cal.fundingTimes(utc('2026-12-01', '00:00'), utc('2026-12-01', '23:59')).length, 24);
  assert.equal(cal.nextDayStart(utc('2026-12-31', '23:30')).toISOString(), '2027-01-01T00:00:00.000Z');
});

test('brief: stale or missing markets are left out; all missing posts nothing', async () => {
  reset(); P.setFeed(fake('2026-12-01', '08:10', { age: { 'XYZ-CL-PERP': 11 * 60000 }, drop: ['XYZ-GOLD-PERP'] }));
  assert.equal(await P.clock(C, at('2026-12-01', '08:10')), 1); const d = to(CH.market)[0].body.embeds[0].description;
  assert.match(d, /\*\*BTC\*\*/); assert.match(d, /\*\*ETH\*\*/); assert.doesNotMatch(d, /\*\*CL\*\*|\*\*GOLD\*\*/);
  reset(); P.setFeed(fake('2026-12-01', '08:10', { age: Object.fromEntries(Object.keys(PC).map((k) => [k, 3600e3])) }));
  assert.equal(await P.clock(C, at('2026-12-01', '08:10')), 1); assert.equal(to(CH.market).length, 0); assert.equal(to(CH.mod_log).length, 1);
  assert.equal(title0(), 'Market Brief Skipped: Price Data Was Stale', 'all stale: the stale note');
  reset(); const f = fake('2026-12-01', '08:10'); const q = f.getQuotes; f.getQuotes = async (s) => { const r = await q(s); for (const k of Object.keys(r)) r[k].last = k === 'BTC-PERP' ? NaN : k === 'ETH-PERP' ? null : k === 'SOL-PERP' ? '150' : r[k].last; delete r['XRP-PERP']; for (const k of ['DOGE-PERP', 'HYPE-PERP', 'XYZ-GOLD-PERP', 'XYZ-CL-PERP', 'XYZ-SPX-PERP', 'XYZ-NVDA-PERP']) delete r[k]; return r; };
  P.setFeed(f); await P.clock(C, at('2026-12-01', '08:10')); assert.equal(to(CH.market).length, 0, 'bad numbers are not posted');
});

test('recap: 00:15 to 01:15 UTC for the day that just ended, content, once', async () => {
  reset(); P.setFeed(fake('2026-11-30', '23:59'));
  assert.equal(await P.clock(C, at('2026-12-01', '00:14')), 0); assert.equal(sent.length, 0);
  assert.equal(await P.clock(C, at('2026-12-01', '00:15')), 1);
  const e = to(CH.market)[0].body.embeds[0]; assert.equal(e.title, 'Daily Recap'); assert.equal(e.color, 0x7CC4FF);
  assert.match(e.description, /Open 90,000\.00 · Close 90,010\.00 \(\+10\.00, \+0\.01%\)/); assert.match(e.description, /Day High 90,012\.00 · Low 89,997\.00/); assert.match(e.description, /\*\*GOLD\*\*/);
  assert.equal(await P.clock(C, at('2026-12-01', '00:40')), 0, 'once');
  reset(); P.setFeed(fake('2026-11-30', '23:59')); assert.equal(await P.clock(C, at('2026-12-01', '01:15')), 0, 'too late');
});

test('recap: a session not final or stale leaves the market out; negative change shows a minus', async () => {
  reset(); P.setFeed(fake('2026-11-30', '23:59', { final: false })); await P.clock(C, at('2026-12-01', '00:20')); assert.equal(to(CH.market).length, 0); assert.equal(to(CH.mod_log).length, 1);
  reset(); const f = fake('2026-12-01', '00:20', { age: { 'ETH-PERP': 50 * 60000 } }); P.setFeed(f); await P.clock(C, at('2026-12-01', '00:20'));
  assert.doesNotMatch(to(CH.market)[0].body.embeds[0].description, /\*\*ETH\*\*/);
  reset(); const g = fake('2026-12-01', '00:20'); const s = g.getSession; g.getSession = async (sym, d) => { const r = await s(sym, d); r.close = PC[sym] - (sym === 'BTC-PERP' ? 20 : 0); return r; };
  P.setFeed(g); await P.clock(C, at('2026-12-01', '00:20')); assert.match(to(CH.market)[0].body.embeds[0].description, /Close 89,980\.00 \(-15\.00, -0\.02%\)/);
});

test('the FundedSky Trade feed adapter is off without a live Hyperliquid feed; unset market channel is skipped quietly; plugin is registered', async () => {
  assert.equal(T.tradeFeed(), null, 'local runs use the replay feed: no made-up prices');
  reset(); P.setFeed(fake('2026-12-01', '08:10')); assert.equal(await P.clock({ ...C, ch_market: '' }, at('2026-12-01', '08:10')), 0); assert.equal(sent.length, 0);
  assert.ok(DC.MODS.includes('dc_market'));
});
