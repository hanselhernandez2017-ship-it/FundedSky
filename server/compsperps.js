// One-time competition and reward fixes for the perps alignment (owner decisions, Dec 21 2026). Each step claims its kv key in the
// same transaction as its changes (a failed run is tried again on the next start, a second run does nothing, two servers starting
// together cannot both run it), writes an audit row, and records what it did in its kv key.
//
// - prizeFix(): the ended "Black Friday Sprint" (C-08) promised a $150K Funded Account to 1st place, a size FundedSky no longer sells,
//   so the prize could never be sent. Owner: it becomes a $200K Classic funded account. Only when C-08 still has that prize and it was
//   not sent; the stored winner record follows, and the winner (if any) is told in their dashboard. (kv migr.comps.c08prize.v1)
// - rewardsClassic(): the "Free $25K Evaluation" reward is for the Classic plan (rewards now carry a plan, content.rewardDef); its
//   saved name and description say so when staff never changed them. (kv migr.rewards.classic.v1)
// - movePerps(compId): a live competition whose entrants still hold futures-era competition accounts (opened before the perps deploy,
//   frozen since: no trade account on FundedSky Trade) moves them to FundedSky Trade. Each such account is closed with the reason
//   MOVED (its result is kept in the audit row) and a fresh competition account opens on FundedSky Trade the normal way (comps.openFor).
//   The earlier result does NOT carry over: a futures balance cannot become a perps balance. This changes the standings, so it runs
//   only for the competition ids the owner lists in COMPS_MOVE_TO_PERPS (for example C-09). (kv migr.comps.perps.<id>.v1)
const db = require('./db');

const C08 = { comp: 'C-08', place: 1, from: 150000, to: 200000, plan: 'classic' };
const C08_KEY = 'migr.comps.c08prize.v1';
const RW_KEY = 'migr.rewards.classic.v1';
const MOVED = 'Moved to FundedSky Trade';
const moveKey = (id) => `migr.comps.perps.${id}.v1`;

const claim = (c, key) => c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [key]);
const done = (c, key, rep) => c.q("UPDATE kv SET v = v || $2::jsonb, updated_at=now() WHERE k=$1", [key, JSON.stringify(Object.assign({ state: 'done' }, rep))]);
const kvOf = async (c, k) => { const r = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [k]); return r ? r.v : undefined; };
const kvSet = (c, k, v) => c.q('INSERT INTO kv(k,v,updated_at) VALUES($1,$2,now()) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [k, JSON.stringify(v)]);
const audit = (c, action, target, meta) => c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', [action, target, JSON.stringify(meta)]);

// ---- C-08: $150K funded 1st prize -> $200K Classic funded
async function prizeFix() {
  const CO = require('./comps'); const core = require('./core');
  const res = await db.tx(async (c) => {
    if (!(await claim(c, C08_KEY))) return null;
    const L = await kvOf(c, 'content.competitions'); const k = Array.isArray(L) ? L.findIndex((x) => x && x.id === C08.comp) : -1;
    const skip = async (why) => { await done(c, C08_KEY, { result: 'skipped', why }); return { result: 'skipped', why }; };
    if (k < 0) return skip(`${C08.comp} is not in the saved competitions`);
    const comp = L[k];
    // the prize list as every screen reads it (an old entry with only the words gets its list worked out the same way)
    const shaped = (await CO.list()).find((x) => x.id === C08.comp); const P = (Array.isArray(comp.prizes) ? comp.prizes : (shaped && shaped.prizes) || []).map((p, i) => CO.cleanPrize(p, i));
    const p0 = P[C08.place - 1];
    if (!p0 || p0.type !== 'funded' || Number(p0.size) !== C08.from) return skip(`${C08.comp} no longer has the $150K funded prize for 1st place`);
    const W = (await kvOf(c, 'store.competitions.winners')) || {}; const ws = Array.isArray(W[C08.comp]) ? W[C08.comp] : []; const wi = ws.findIndex((w) => w && Number(w.pos) === C08.place);
    const w = wi >= 0 ? ws[wi] : null;
    if (w && w.status === 'Sent') return skip('the 1st place prize was already sent');
    const from = `$${C08.from / 1000}K Funded Account`;
    P[C08.place - 1] = { type: 'funded', size: C08.to, plan: C08.plan }; const to = CO.prizeLabel(P[C08.place - 1]);
    L[k] = Object.assign({}, comp, { prizes: P, prize: CO.prizeText(P) }); await kvSet(c, 'content.competitions', L);
    let winner = null;
    if (w && w.type === 'funded' && Number(w.size) === C08.from) {
      ws[wi] = Object.assign({}, w, { size: C08.to, plan: C08.plan, prize: to, was: w.prize }); W[C08.comp] = ws; await kvSet(c, 'store.competitions.winners', W); winner = w.uid;
      await core.notify(c, w.uid, `Your ${comp.n || 'competition'} prize is now a ${to}`, `We no longer offer $150K accounts, so your ${w.place || '1st'} place prize was upgraded from a ${w.prize || from} to a ${to} on FundedSky Trade. We will send it once the checks are done.`, 'competitions');
    }
    const rep = { result: 'changed', comp: C08.comp, place: C08.place, from, to, winner };
    await audit(c, 'competition.prize_fix', C08.comp, Object.assign({ migration: C08_KEY, why: 'Owner decision Dec 21 2026: $150K accounts are retired; 1st place gets a $200K Classic funded account instead.' }, rep));
    await done(c, C08_KEY, rep); return rep;
  });
  if (res) { try { require('./content').reset(); } catch (e) { /* the content cache expires within 20 seconds */ } }
  return res;
}

// ---- Rewards: the free evaluation reward names the Classic plan
const RW_OLD = { n: 'Free $25K Evaluation', d: 'Any plan, $25K size.' }; const RW_NEW = { n: 'Free $25K Classic Evaluation', d: 'Classic plan, $25K size.' };
async function rewardsClassic() {
  const res = await db.tx(async (c) => {
    if (!(await claim(c, RW_KEY))) return null;
    const L = await kvOf(c, 'content.rewards'); const out = { result: 'unchanged', renamed: [], kept: [] };
    if (Array.isArray(L)) {
      const next = L.map((r) => { if (!r || typeof r !== 'object') return r; const free = r.type === 'free_eval' || (!r.type && r.id === 'r4'); if (!free) return r;
        if (String(r.n || '').trim() !== RW_OLD.n) { out.kept.push(`${r.id} ${r.n}`); return r; }
        out.renamed.push(r.id); return Object.assign({}, r, { n: RW_NEW.n, d: String(r.d || '').trim() === RW_OLD.d ? RW_NEW.d : r.d, plan: 'classic' }); });
      if (out.renamed.length) { await kvSet(c, 'content.rewards', next); out.result = 'changed'; await audit(c, 'content.rewards.classic', 'content', Object.assign({ migration: RW_KEY }, out)); }
    }
    await done(c, RW_KEY, out); return out;
  });
  if (res) { try { require('./content').reset(); } catch (e) { /* the content cache expires within 20 seconds */ } }
  return res;
}

// ---- A live competition's futures-era accounts move to FundedSky Trade (only for ids the owner lists)
async function movePerps(compId) {
  const CO = require('./comps'); const core = require('./core'); const B = require('./trade/bridge'); const M = require('./mock');
  const id = String(compId || '').trim(); if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/.test(id)) return null; const key = moveKey(id);
  if (await db.one('SELECT 1 FROM kv WHERE k=$1', [key])) return null;
  const comp = (await CO.list()).find((x) => x.id === id); const cat = await core.catalog();
  const stop = async (why) => { await db.q("INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING", [key, JSON.stringify({ at: new Date().toISOString(), state: 'done', result: 'skipped', why })]); return { result: 'skipped', why }; };
  if (!comp) return stop(`${id} is not in the competitions list`);
  if (!CO.isLive(comp) || (comp.endAt && comp.endAt < CO.todayUTC())) return stop(`${id} is not live`);
  try { CO.planFor(cat, CO.sizeOf(comp), comp.plan); } catch (e) { return stop(e.message); }
  // the competition's own lock (comps.locked takes the same advisory lock): no start, end or disqualification runs while it moves
  const res = await db.tx(async (c) => {
    await c.q('SELECT pg_advisory_xact_lock(hashtext($1))', ['comp:' + id]);
    if (!(await claim(c, key))) return null;
    const rows = await c.all(`SELECT a.* FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.comp=$1 AND a.phase IN ('active','review') AND u.status='active'
      AND NOT EXISTS (SELECT 1 FROM trade_accounts t WHERE t.fs_account=a.id) AND NOT (${M.MOCK_WHERE.replace('$1', '$2')}) ORDER BY a.id FOR UPDATE OF a`, [id, M.LIKE]);
    const moved = []; const skipped = [];
    for (const a of rows) {
      if (B.isPerps(cat, a)) { skipped.push({ account: a.id, why: 'already a FundedSky Trade account (the bridge opens it)' }); continue; }
      const start = Number(a.start_bal), bal = Number(a.balance); const trades = (await c.one('SELECT count(*)::int n FROM trades WHERE account_id=$1', [a.id])).n;
      const result = { account: a.id, plan: a.plan, size: Number(a.size), start, balance: bal, pnl: Math.round((bal - start) * 100) / 100, trades, phase: a.phase };
      await c.q("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason=$2 WHERE id=$1", [a.id, MOVED]);
      // the new account: the same steps as a trader joining (comps.openFor inside this transaction), kind 'comp' on FundedSky Trade
      const p = CO.planFor(cat, CO.sizeOf(comp), comp.plan);
      const nid = await core.createAccount(c, { userId: a.user_id, plan: p.plan, size: p.size, platform: p.platform, addons: [], comp: id });
      await c.q('UPDATE accounts SET comp=$2 WHERE id=$1', [nid, id]);
      await audit(c, 'competition.move_perps', id, { migration: key, uid: a.user_id, from: result, to: { account: nid, plan: p.plan, size: p.size, platform: p.platform } });
      await core.notify(c, a.user_id, `${comp.n} moved to FundedSky Trade`, `Your competition account ${a.id} was on the old futures feed, which has stopped. Your new free ${'$' + p.size / 1000}K Classic competition account ${nid} is ready on FundedSky Trade and starts from its full balance. Trade it to climb the leaderboard.`, 'competitions');
      moved.push({ uid: a.user_id, from: a.id, to: nid, pnl: result.pnl });
    }
    const rep = { result: moved.length ? 'moved' : 'nothing to move', comp: id, moved, skipped };
    await done(c, key, rep); return rep;
  });
  return res;
}

// Boot: the two fixes always; the move only for the competitions listed in COMPS_MOVE_TO_PERPS (comma separated ids)
async function run(env = process.env) {
  const out = {};
  try { out.prize = await prizeFix(); } catch (e) { console.error('[comps] C-08 prize fix', e.message); }
  try { out.rewards = await rewardsClassic(); } catch (e) { console.error('[comps] rewards plan', e.message); }
  for (const id of String(env.COMPS_MOVE_TO_PERPS || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    try { out['move:' + id] = await movePerps(id); } catch (e) { console.error('[comps] move ' + id + ' to FundedSky Trade', e.message); }
  }
  return out;
}

module.exports = { prizeFix, rewardsClassic, movePerps, run, MOVED, C08, C08_KEY, RW_KEY, moveKey };
