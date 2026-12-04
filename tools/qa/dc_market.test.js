#!/usr/bin/env node
// Tests for the Discord market plugin (server/dc_market.js, lane dc-market). Discord is a local stand-in (DISCORD_API_BASE) and the
// price feed is a FAKE defined here only; nothing ships with prices. Nothing here reaches real Discord.
//
//   node --test tools/qa/dc_market.test.js
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_market.test.js
//
// Covers: off with no feed (nothing posted, one mod log note a week), a connected feed with no fresh prices (one stale note a day),
// the brief window and holidays, the recap time (4:15 PM, early close + 15), stale or missing markets left out, all missing posts nothing, every post claimed once.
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
const et = (day, hm, off = 5) => new Date(`${day}T${hm}:00-0${off}:00`);
const at = (day, hm, off) => DC.etParts(et(day, hm, off));
const to = (ch) => sent.filter((s) => s.ch === ch);
const reset = () => { sent.length = 0; T.did.clear(); P.setFeed(null); return mem(); };

// A fake feed: base prices for the prior day (Mon Nov 30, 2026) and Tue Dec 1. `at` is when the numbers were last updated.
const PC = { ES: 5000, NQ: 18000, CL: 70, GC: 2000 };
function fake(day, hm, over = {}) {
  const t = et(day, hm); const drop = over.drop || []; const age = over.age || {};
  return {
    getQuotes: async (syms) => Object.fromEntries(syms.filter((s) => !drop.includes(s)).map((s) => [s, { last: PC[s] + 10, at: new Date(t.getTime() - (age[s] || 0)) }])),
    getSession: async (s, d) => {
      if (drop.includes(s)) return null;
      if (d === '2026-11-30') return { open: PC[s], high: PC[s] + 5, low: PC[s] - 5, close: PC[s], at: et('2026-11-30', '16:05'), final: true };
      return { open: PC[s], high: PC[s] + 12, low: PC[s] - 3, close: PC[s] + 10, at: new Date(t.getTime() - (age[s] || 0)), final: over.final !== false };
    }
  };
}

test('no feed: nothing to the market channel, one mod log note a week', async () => {
  reset();
  assert.equal(P.setFeed(null), undefined); assert.equal(T.feed(), null);
  assert.equal(await P.clock(C, at('2026-12-01', '08:45')), 1);
  assert.equal(to(CH.market).length, 0); assert.equal(to(CH.mod_log).length, 1);
  assert.equal(to(CH.mod_log)[0].body.embeds[0].title, 'Market Brief Is Waiting for a Price Feed');
  assert.equal(await P.clock(C, at('2026-12-01', '16:15')), 0, 'not again the same day');
  for (const d of ['2026-12-02', '2026-12-03', '2026-12-04']) { assert.equal(await P.clock(C, at(d, '08:50')), 0, d); assert.equal(await P.clock(C, at(d, '16:15')), 0, d); }
  assert.equal(to(CH.mod_log).length, 1, 'one note for the week');
  assert.equal(await P.clock(C, at('2026-12-07', '08:50')), 1, 'next week another');
  assert.equal(to(CH.mod_log)[1].body.embeds[0].title, 'Market Brief Is Waiting for a Price Feed');
});

const title0 = (i = 0) => to(CH.mod_log)[i].body.embeds[0].title;
test('a connected feed that returns nothing or throws: one Market Brief Skipped note a day, never the waiting note', async () => {
  reset(); P.setFeed({ getQuotes: async () => ({}), getSession: async () => null });
  assert.equal(await P.clock(C, at('2026-12-01', '08:50')), 1); assert.equal(to(CH.market).length, 0);
  assert.equal(title0(), 'Market Brief Skipped: Price Data Was Stale'); assert.match(to(CH.mod_log)[0].body.embeds[0].description, /pre-market brief was not posted/);
  assert.equal(await P.clock(C, at('2026-12-01', '09:10')), 0, 'not every minute'); assert.equal(await P.clock(C, at('2026-12-01', '16:15')), 0, 'one a day');
  assert.equal(await P.clock(C, at('2026-12-02', '16:15')), 1, 'the next day'); assert.match(to(CH.mod_log)[1].body.embeds[0].description, /closing recap was not posted/);
  reset(); P.setFeed({ getQuotes: async () => { throw new Error('down'); }, getSession: async () => { throw new Error('down'); } });
  assert.equal(await P.clock(C, at('2026-12-01', '08:50')), 1); assert.equal(to(CH.market).length, 0); assert.equal(to(CH.mod_log).length, 1);
  assert.equal(title0(), 'Market Brief Skipped: Price Data Was Stale');
  reset(); P.setFeed({ getQuotes: async () => ({}) }); assert.equal(T.feed(), null, 'a feed missing a method is not a feed');
});

test('brief: window, content, once', async () => {
  reset(); P.setFeed(fake('2026-12-01', '08:45'));
  assert.equal(await P.clock(C, at('2026-12-01', '08:44')), 0);
  assert.equal(await P.clock(C, at('2026-12-01', '08:45')), 1);
  const e = to(CH.market)[0].body.embeds[0]; assert.equal(e.title, 'Pre-Market Brief'); assert.equal(e.color, 0x7CC4FF);
  for (const s of ['ES', 'NQ', 'CL', 'GC']) assert.match(e.description, new RegExp('\\*\\*' + s + '\\*\\*'));
  assert.match(e.description, /Overnight High 5,012\.00 · Low 4,997\.00/); assert.match(e.description, /Prior Close 5,000\.00 · Now 5,010\.00 \(\+10\.00, \+0\.20%\)/);
  assert.equal(await P.clock(C, at('2026-12-01', '09:00')), 0, 'once'); assert.equal(to(CH.market).length, 1); assert.equal(to(CH.mod_log).length, 0);
  reset(); P.setFeed(fake('2026-12-01', '09:30')); assert.equal(await P.clock(C, at('2026-12-01', '09:30')), 0, 'after the open');
});

test('brief: weekends and full closes skipped, early close days still post', async () => {
  reset(); P.setFeed(fake('2026-12-05', '08:50')); assert.equal(await P.clock(C, at('2026-12-05', '08:50')), 0);
  reset(); P.setFeed(fake('2026-12-25', '08:50')); assert.equal(await P.clock(C, at('2026-12-25', '08:50')), 0, 'Christmas'); assert.equal(sent.length, 0);
  reset(); P.setFeed(fake('2026-11-27', '08:50')); assert.equal(await P.clock(C, at('2026-11-27', '08:50')), 1, 'day after Thanksgiving');
  assert.equal(T.prevDay('2026-12-01', require('../../server/calendar').calendar(et('2026-12-01', '09:00'))), '2026-11-30');
  assert.equal(T.prevDay('2026-12-28', require('../../server/calendar').calendar(et('2026-12-28', '09:00'))), '2026-12-24', 'skips Christmas and the weekend');
});

test('brief: stale or missing markets are left out; all missing posts nothing', async () => {
  reset(); P.setFeed(fake('2026-12-01', '08:50', { age: { CL: 11 * 60000 }, drop: ['GC'] }));
  assert.equal(await P.clock(C, at('2026-12-01', '08:50')), 1); const d = to(CH.market)[0].body.embeds[0].description;
  assert.match(d, /\*\*ES\*\*/); assert.match(d, /\*\*NQ\*\*/); assert.doesNotMatch(d, /\*\*CL\*\*|\*\*GC\*\*/);
  reset(); P.setFeed(fake('2026-12-01', '08:50', { age: { ES: 3600e3, NQ: 3600e3, CL: 3600e3, GC: 3600e3 } }));
  assert.equal(await P.clock(C, at('2026-12-01', '08:50')), 1); assert.equal(to(CH.market).length, 0); assert.equal(to(CH.mod_log).length, 1);
  assert.equal(title0(), 'Market Brief Skipped: Price Data Was Stale', 'all stale: the stale note');
  reset(); const f = fake('2026-12-01', '08:50'); const q = f.getQuotes; f.getQuotes = async (s) => { const r = await q(s); r.ES.last = NaN; r.NQ.last = null; r.CL.last = '70'; delete r.GC; return r; };
  P.setFeed(f); await P.clock(C, at('2026-12-01', '08:50')); assert.equal(to(CH.market).length, 0, 'bad numbers are not posted');
});

test('recap: 4:15 PM, early close plus 15, content, once', async () => {
  reset(); P.setFeed(fake('2026-12-01', '16:15'));
  assert.equal(await P.clock(C, at('2026-12-01', '16:14')), 0); assert.equal(sent.length, 0);
  assert.equal(await P.clock(C, at('2026-12-01', '16:15')), 1);
  const e = to(CH.market)[0].body.embeds[0]; assert.equal(e.title, 'Closing Recap');
  assert.match(e.description, /Close 5,010\.00 · \+10\.00 \(\+0\.20%\)/); assert.match(e.description, /Day High 5,012\.00 · Low 4,997\.00/); assert.match(e.description, /\*\*GC\*\*/);
  assert.equal(await P.clock(C, at('2026-12-01', '16:40')), 0, 'once');
  reset(); P.setFeed(fake('2026-12-01', '17:31')); assert.equal(await P.clock(C, at('2026-12-01', '17:31')), 0, 'too late');
  reset(); P.setFeed(fake('2026-11-27', '13:30')); assert.equal(await P.clock(C, at('2026-11-27', '13:29')), 0);
  assert.equal(await P.clock(C, at('2026-11-27', '13:30')), 1, 'early close 1:15 PM + 15'); assert.equal(to(CH.market)[0].body.embeds[0].title, 'Early Close Recap');
});

test('recap: a session not final or stale leaves the market out; negative change shows a minus', async () => {
  reset(); P.setFeed(fake('2026-12-01', '16:15', { final: false })); await P.clock(C, at('2026-12-01', '16:15')); assert.equal(to(CH.market).length, 0); assert.equal(to(CH.mod_log).length, 1);
  reset(); const f = fake('2026-12-01', '16:15', { age: { NQ: 50 * 60000 } }); P.setFeed(f); await P.clock(C, at('2026-12-01', '16:15'));
  assert.doesNotMatch(to(CH.market)[0].body.embeds[0].description, /\*\*NQ\*\*/);
  reset(); const g = fake('2026-12-01', '16:15'); const s = g.getSession; g.getSession = async (sym, d) => { const r = await s(sym, d); if (d !== '2026-11-30') r.close = PC[sym] - 20; return r; };
  P.setFeed(g); await P.clock(C, at('2026-12-01', '16:15')); assert.match(to(CH.market)[0].body.embeds[0].description, /Close 4,980\.00 · -20\.00 \(-0\.40%\)/);
});

test('unset market channel is skipped quietly; plugin is registered', async () => {
  reset(); P.setFeed(fake('2026-12-01', '08:50')); assert.equal(await P.clock({ ...C, ch_market: '' }, at('2026-12-01', '08:50')), 0); assert.equal(sent.length, 0);
  assert.ok(DC.MODS.includes('dc_market'));
});
