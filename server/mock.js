// Mock data for a site that is not open yet: traders, accounts, trades, payouts, competitions, affiliates and featured
// certificates, so every page (website, dashboard, back office) can be seen full before launch.
//
//   MOCK_DATA=seed   creates it once, after the server has started (nothing happens if it is already there)
//   MOCK_DATA=wipe   removes every mock record, in one transaction (see wipe() below for what happens to real rows)
//   MOCK_DATA=wipe-dry   prints exactly what the wipe would delete and change, then rolls back (also: node tools/dev/mock-wipe-dry.js)
//
// Every mock trader has an email at @mock.fundedsky.test and settings.mock = true. Mock competitions have ids starting with
// "M-" and mock: true. Email to *.fundedsky.test addresses is never sent (server/mail.js), and automations skip them.
// The home page counts mock traders on purpose (the point is to see the page full); wipe before opening for business.
const db = require('./db');
const core = require('./core');
const bcrypt = require('bcryptjs');
const { rid } = require('./util');

const DOMAIN = 'mock.fundedsky.test';
const LIKE = '%@' + DOMAIN;
// A mock trader has BOTH marks: the @mock.fundedsky.test address and settings.mock = true (the seed sets both; sign-up and email
// changes refuse *.fundedsky.test addresses). Used as SQL with the users row aliased as `u` and $1 = LIKE.
const MOCK_WHERE = "u.email LIKE $1 AND u.settings->>'mock' = 'true'";
const N_USERS = 10219; // not a round number on purpose

// ---- small deterministic random, so a re-seed looks the same ----
let S = 20261129;
const rnd = () => { S = (S * 1664525 + 1013904223) >>> 0; return S / 4294967296; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (a) => a[Math.floor(rnd() * a.length)];
const gauss = () => { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const wpick = (pairs) => { const t = pairs.reduce((s, p) => s + p[1], 0); let r = rnd() * t; for (const p of pairs) { r -= p[1]; if (r <= 0) return p[0]; } return pairs[0][0]; };
const r2 = (v) => Math.round(v * 100) / 100;
const DAY = 864e5;
const iso = (d) => new Date(d).toISOString().slice(0, 10);
const isWeekday = (d) => { const w = new Date(d).getUTCDay(); return w !== 0 && w !== 6; };
// the next weekday on or after d (UTC noon)
const weekday = (d) => { let t = new Date(iso(d) + 'T12:00:00Z').getTime(); while (!isWeekday(t)) t += DAY; return t; };

const FIRST = ['James', 'Mia', 'Lucas', 'Sofia', 'Ethan', 'Ava', 'Noah', 'Isabella', 'Liam', 'Emma', 'Mateo', 'Olivia', 'Arjun', 'Priya', 'Kenji', 'Yuki', 'Daniel', 'Chloe', 'Omar', 'Layla', 'Diego', 'Valentina', 'Kwame', 'Amara', 'Felipe', 'Camila', 'Jonas', 'Elena', 'Marco', 'Giulia', 'Ivan', 'Anya', 'Tomas', 'Lena', 'Ali', 'Sara', 'Chen', 'Mei', 'Jae', 'Hana', 'Ryan', 'Grace', 'Tyler', 'Zoe', 'Andre', 'Nadia', 'Victor', 'Ines', 'Samuel', 'Leah', 'David', 'Hannah', 'Leo', 'Nora', 'Adam', 'Julia', 'Kai', 'Maya', 'Ben', 'Aisha', 'Rafael', 'Lucia', 'Erik', 'Freya', 'Hugo', 'Clara', 'Musa', 'Zainab', 'Ravi', 'Anika', 'Tariq', 'Yasmin', 'Pedro', 'Ana', 'Sean', 'Erin', 'Max', 'Emily', 'Nathan', 'Ella'];
const LAST = ['Smith', 'Garcia', 'Johnson', 'Martinez', 'Brown', 'Lopez', 'Davis', 'Rodriguez', 'Wilson', 'Anderson', 'Patel', 'Sharma', 'Tanaka', 'Sato', 'Kim', 'Park', 'Nguyen', 'Chen', 'Wang', 'Li', 'Mensah', 'Okafor', 'Silva', 'Santos', 'Muller', 'Schmidt', 'Rossi', 'Bianchi', 'Novak', 'Kowalski', 'Ivanov', 'Petrov', 'Hassan', 'Ali', 'Khan', 'Haddad', 'Dubois', 'Martin', 'Bernard', 'Jansen', 'De Vries', 'Andersson', 'Nielsen', 'Murphy', 'Kelly', "O'Brien", 'Walker', 'Young', 'King', 'Wright', 'Scott', 'Green', 'Baker', 'Adams', 'Nelson', 'Hill', 'Campbell', 'Mitchell', 'Roberts', 'Carter', 'Phillips', 'Evans', 'Turner', 'Torres', 'Ramirez', 'Flores', 'Rivera', 'Gomez', 'Diaz', 'Reyes'];
const COUNTRY = [['United States', 30], ['United Kingdom', 8], ['Canada', 6], ['Germany', 4], ['Australia', 4], ['India', 4], ['Nigeria', 3], ['Brazil', 3], ['Mexico', 3], ['France', 2.5], ['Spain', 2.5], ['Italy', 2], ['Netherlands', 2], ['Philippines', 2], ['South Africa', 2], ['Colombia', 2], ['Poland', 1.5], ['Ireland', 1.5], ['Sweden', 1.2], ['Japan', 1.2], ['South Korea', 1.2], ['Singapore', 1], ['United Arab Emirates', 1], ['Ghana', 1], ['Kenya', 1], ['Argentina', 1], ['Chile', 1], ['Portugal', 1], ['Turkey', 1], ['Malaysia', 1], ['Vietnam', 0.8], ['Thailand', 0.8], ['Indonesia', 0.8], ['New Zealand', 0.8], ['Switzerland', 0.7], ['Austria', 0.7], ['Belgium', 0.7], ['Denmark', 0.6], ['Norway', 0.6], ['Finland', 0.5], ['Czech Republic', 0.5], ['Romania', 0.5], ['Greece', 0.5], ['Peru', 0.5], ['Morocco', 0.4], ['Egypt', 0.4]];
const INSTR = [['MNQ', 0.8], ['MES', 0.5], ['NQ', 20], ['ES', 12.5], ['CL', 10], ['GC', 10], ['YM', 5], ['RTY', 5]];

// ---- one account's trading: days of trades that end in the outcome asked for ----
// outcome: 'pass' reaches the profit target, 'breach' hits the max loss, 'live' still trading, 'funded' trading toward payouts
function trading(acc, outcome, from, until) {
  const start = Number(acc.start_bal); const maxLoss = start - Number(acc.floor); const target = acc.target || start * 0.06;
  const days = []; let bal = start, peak = start, floor = start - maxLoss; let t = weekday(from); const stop = new Date(until).getTime();
  const nDays = outcome === 'pass' ? ri(acc.minDays || 2, 9) : outcome === 'breach' ? ri(1, 8) : ri(2, 12);
  for (let d = 0; d < nDays && t <= stop; d++) {
    const left = nDays - d; let goal;
    if (outcome === 'pass') goal = Math.max(target * 0.12, (start + target - bal) / left * (0.8 + rnd() * 0.6));
    else if (outcome === 'breach') goal = left === 1 ? -(bal - floor) - ri(20, 150) : maxLoss * (gauss() * 0.22 - 0.12);
    else goal = maxLoss * (gauss() * 0.18 + (outcome === 'funded' ? 0.07 : 0.01));
    const n = ri(1, 3); const trades = []; let sum = 0;
    for (let k = 0; k < n; k++) { const part = k === n - 1 ? goal - sum : goal / n * (0.4 + rnd() * 1.2) + maxLoss * 0.03 * gauss(); sum += r2(part);
      const [ins] = [wpick(INSTR.map((x) => [x[0], 1]))]; const ts = t - 6.5 * 36e5 + ri(0, 380) * 6e4; // 9:30 to 15:50 ET, roughly
      trades.push({ ts: new Date(ts).toISOString(), day: iso(t), ins, side: rnd() < 0.55 ? 'Buy' : 'Sell', qty: ri(1, Math.max(1, Math.round(start / 25000))), pnl: r2(part), hold: ri(1, 95) }); }
    const pnl = r2(trades.reduce((s, x) => s + x.pnl, 0)); bal = r2(bal + pnl); peak = Math.max(peak, bal); floor = Math.min(start, Math.max(floor, peak - maxLoss));
    days.push({ day: iso(t), pnl, n: trades.length, eod: bal, floor, trades });
    if (outcome === 'breach' && bal <= floor) break; if (outcome === 'pass' && bal >= start + target) break;
    t = weekday(t + DAY * ri(1, 2));
  }
  return { days, bal, peak, floor, last: days.length ? days[days.length - 1].day : null };
}

async function insertTrading(accId, tr) {
  const T = tr.days.flatMap((d) => d.trades); if (!T.length) return 0;
  await db.q(`INSERT INTO trades(account_id,ts,day,instrument,side,qty,pnl,hold_min) SELECT $1, * FROM unnest($2::timestamptz[],$3::date[],$4::text[],$5::text[],$6::int[],$7::numeric[],$8::int[])`,
    [accId, T.map((x) => x.ts), T.map((x) => x.day), T.map((x) => x.ins), T.map((x) => x.side), T.map((x) => x.qty), T.map((x) => x.pnl), T.map((x) => x.hold)]);
  await db.q(`INSERT INTO days(account_id,day,pnl,n_trades,eod_balance,floor,closed) SELECT $1, * FROM unnest($2::date[],$3::numeric[],$4::int[],$5::numeric[],$6::numeric[],$7::bool[]) ON CONFLICT DO NOTHING`,
    [accId, tr.days.map((d) => d.day), tr.days.map((d) => d.pnl), tr.days.map((d) => d.n), tr.days.map((d) => d.eod), tr.days.map((d) => d.floor), tr.days.map((d) => d.day < iso(Date.now()))]);
  return T.length;
}

async function makeAccount(uid, orderId, plan, size, kind, parentId, cat) {
  const id = await core.createAccount(db, { userId: uid, orderId, plan, size, platform: pick(['Tradovate', 'Tradovate', 'NinjaTrader', 'TradingView', 'Rithmic']), addons: [], kind, parentId });
  const a = await db.one('SELECT id, start_bal, floor, rs FROM accounts WHERE id=$1', [id]);
  const ev = (a.rs && a.rs.o && a.rs.o.eval) || {}; a.target = Number(ev.target) || size * 0.06; a.minDays = Number(ev.minDays) || 2; return a;
}

const state = async () => ((await db.one("SELECT v FROM kv WHERE k='mock.state'")) || {}).v || null;
const putKv = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [k, JSON.stringify(v)]);
const getKv = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;

async function seed() {
  if (await state()) { console.log('[mock] already seeded'); return; }
  const t0 = Date.now(); const now = Date.now(); const cat = await core.catalog();
  const evalPlans = cat.plans.filter((p) => p.active !== false && p.kind !== 'funded'); const instant = cat.plans.find((p) => p.id === 'instant' && p.active !== false);
  const priceOf = (plan, size) => { const p = cat.plans.find((x) => x.id === plan); const z = p && p.sizes.find((s) => s.size === size); return z ? Number(z.price) : 0; };
  const hash = await bcrypt.hash(rid(24), 6);
  await putKv('mock.state', { at: new Date().toISOString(), status: 'seeding' });
  console.log('[mock] creating traders');

  // 1. traders: more of them recently, spread over the last ~300 days
  const used = new Set(); const U = [];
  for (let i = 0; i < N_USERS; i++) { const f = pick(FIRST), l = pick(LAST); let e; do { e = `${f}.${l}`.toLowerCase().replace(/[^a-z.]/g, '') + ri(1, 9999) + '@' + DOMAIN; } while (used.has(e)); used.add(e);
    U.push({ first: f, last: l, email: e, country: wpick(COUNTRY), at: new Date(now - Math.pow(rnd(), 0.7) * 300 * DAY - ri(1, 23) * 36e5).toISOString() }); }
  const rows = await db.all(`INSERT INTO users(tid,email,pass_hash,first,last,country,role,verified,kyc_status,ref_code,settings,agreements,created_at)
    SELECT 'T-' || q.n, q.e, $1, q.f, q.l, q.c, 'trader', true, 'none', 't' || q.n, '{"mock":true}'::jsonb, jsonb_build_object('terms', q.at), q.at
    FROM (SELECT nextval('seq_tid') n, x.* FROM unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::timestamptz[]) AS x(e,f,l,c,at)) q RETURNING id, created_at`,
  [hash, U.map((u) => u.email), U.map((u) => u.first), U.map((u) => u.last), U.map((u) => u.country), U.map((u) => u.at)]);
  const users = rows.map((r) => ({ id: r.id, at: new Date(r.created_at).getTime() }));

  // 2. affiliates: 60 traders who joined early; about 18% of later traders signed up through one of them
  const early = users.slice().sort((a, b) => a.at - b.at).slice(0, 400); const affs = []; const codes = new Set();
  for (let i = 0; i < 60; i++) { const u = early[ri(0, early.length - 1)]; if (affs.find((a) => a.user === u.id)) continue; const nm = U[users.indexOf(u)]; let code; do { code = (nm.first + nm.last.charAt(0)).toUpperCase().replace(/[^A-Z]/g, '') + ri(1, 99); } while (codes.has(code)); codes.add(code);
    affs.push({ user: u.id, code, status: 'active', tier: 'Bronze', since: new Date(u.at + 5 * DAY).toISOString(), where: 'https://example.com/' + code.toLowerCase(), mock: true, rate: null, n: 0 }); }
  const refBy = new Map(); users.forEach((u) => { if (affs.length && rnd() < 0.18) { const a = pick(affs); if (u.at > new Date(a.since).getTime()) refBy.set(u.id, a); } });
  if (refBy.size) { const ids = [...refBy.keys()]; await db.q('UPDATE users u SET referred_by = x.a FROM unnest($1::int[],$2::int[]) x(id,a) WHERE u.id=x.id', [ids, ids.map((id) => refBy.get(id).user)]); }

  // 3. orders, accounts, trades and payouts
  console.log('[mock] creating accounts and trades'); let nTrades = 0, nAcc = 0, nPay = 0; const featured = []; const RATE = { Bronze: 10, Silver: 12, Gold: 15 };
  for (let ui = 0; ui < users.length; ui++) {
    const u = users[ui]; const buys = rnd() < 0.36 ? 0 : wpick([[1, 78], [2, 16], [3, 6]]); let kyc = false; /* about a third sign up and never buy */
    for (let b = 0; b < buys; b++) {
      const isInst = instant && rnd() < 0.12; const p = isInst ? instant : pick(evalPlans); const size = wpick([[25000, 25], [50000, 40], [100000, 22], [150000, 13]]);
      if (!p.sizes.find((z) => z.size === size)) continue; const price = priceOf(p.id, size); const bought = Math.min(now - DAY, u.at + (b * ri(5, 40) + ri(0, 3)) * DAY + ri(1, 8) * 36e5);
      const aff = refBy.get(u.id); const comm = aff ? { aff: aff.user, amt: r2(price * RATE.Bronze / 100) } : null; if (aff) aff.n++;
      const o = await db.one(`INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,pay_method,provider,paid_at,created_at,meta)
        VALUES($1,$2,$3,$4,$5,$6,0,$6,'paid','Card','mock',$7,$7,$8) RETURNING id, code`,
      [await core.ordCode(), u.id, isInst ? 'instant' : 'evaluation', JSON.stringify([{ label: `${p.short || p.name} $${size / 1000}K`, amount: price }]), JSON.stringify([{ plan: p.id, size, platform: 'Tradovate', addons: [], qty: 1, unit: price }]), price, new Date(bought).toISOString(), JSON.stringify(Object.assign({ mock: true, fulfilled: true }, comm ? { comm } : {}))]);
      await db.q("INSERT INTO points_log(user_id,label,delta,kind,created_at) VALUES($1,$2,$3,'earned',$4)", [u.id, 'Credits for order ' + o.code, Math.round(price * 5), new Date(bought).toISOString()]).catch(() => db.q("INSERT INTO points_log(user_id,label,delta,kind) VALUES($1,$2,$3,'earned')", [u.id, 'Credits for order ' + o.code, Math.round(price * 5)]));
      await db.q('UPDATE users SET points=points+$2 WHERE id=$1', [u.id, Math.round(price * 5)]);
      // the evaluation (or the Instant account)
      const a = await makeAccount(u.id, o.id, p.id, size, isInst ? 'funded' : 'evaluation', null, cat); nAcc++;
      const age = (now - bought) / DAY; let outcome;
      if (isInst) outcome = age < 6 ? 'live' : wpick([['funded', 60], ['breach', 40]]);
      else outcome = age < 4 ? 'live' : wpick([['breach', 52], ['pass', 22], ['live', 26]]);
      const tr = trading(a, outcome === 'funded' ? 'funded' : outcome, bought + DAY / 2, now - DAY / 2); nTrades += await insertTrading(a.id, tr);
      const lastAt = tr.last ? new Date(tr.last + 'T20:00:00Z') : new Date(bought);
      await db.q(`UPDATE accounts SET created_at=$2, balance=$3, peak_eod=$4, floor=$5, days_traded=$6, last_trade_at=$7, today_date=$8, best_day=$9,
        phase=$10, breached_at=$11, breach_reason=$12, passed_at=$13, funded_at=CASE WHEN kind='funded' THEN $2::timestamptz ELSE NULL END WHERE id=$1`,
      [a.id, new Date(bought).toISOString(), tr.bal, Math.max(tr.peak, Number(a.start_bal)), tr.floor, tr.days.length, tr.last ? lastAt.toISOString() : null, tr.last, Math.max(0, ...tr.days.map((d) => d.pnl)),
        outcome === 'breach' && tr.bal <= tr.floor ? 'breached' : outcome === 'pass' ? 'passed' : 'active', outcome === 'breach' && tr.bal <= tr.floor ? lastAt.toISOString() : null, outcome === 'breach' && tr.bal <= tr.floor ? 'Max loss reached' : null, outcome === 'pass' ? lastAt.toISOString() : null]);
      let fundedAcc = isInst && outcome === 'funded' ? a : null; let fundedAt = bought;
      if (outcome === 'pass') { kyc = true; if (featured.length < 60 && rnd() < 0.04) featured.push('p' + a.id);
        // passed: the funded account that came from it
        fundedAt = lastAt.getTime() + ri(1, 3) * DAY; if (fundedAt < now - DAY) { const f = await makeAccount(u.id, null, p.id, size, 'funded', a.id, cat); nAcc++;
          const fo = wpick([['funded', 62], ['breach', 38]]); const ft = trading(f, fo, fundedAt, now - DAY / 2); nTrades += await insertTrading(f.id, ft); const fl = ft.last ? new Date(ft.last + 'T20:00:00Z') : new Date(fundedAt); const br = fo === 'breach' && ft.bal <= ft.floor;
          await db.q(`UPDATE accounts SET created_at=$2, funded_at=$2, balance=$3, peak_eod=$4, floor=$5, days_traded=$6, last_trade_at=$7, today_date=$8, phase=$9, breached_at=$10, breach_reason=$11 WHERE id=$1`,
            [f.id, new Date(fundedAt).toISOString(), ft.bal, Math.max(ft.peak, Number(f.start_bal)), ft.floor, ft.days.length, ft.last ? fl.toISOString() : null, ft.last, br ? 'breached' : 'active', br ? fl.toISOString() : null, br ? 'Max loss reached' : null]);
          // the passed evaluation closes when its funded account opens (core.activateFunded)
          await db.q("UPDATE accounts SET phase='closed', closed_at=$2 WHERE id=$1", [a.id, new Date(fundedAt).toISOString()]);
          if (featured.length < 60 && rnd() < 0.05) featured.push('f' + f.id);
          if (!br) fundedAcc = Object.assign(f, { tr: ft }); }
      } else if (fundedAcc) fundedAcc.tr = tr;
      // payouts on a funded account in profit: reviewed in about 24 hours
      if (fundedAcc && fundedAcc.tr && fundedAcc.tr.last) { kyc = true; const start = Number(fundedAcc.start_bal); let profit = fundedAcc.tr.bal - start; let num = 0; let at = new Date(fundedAcc.tr.days[Math.min(fundedAcc.tr.days.length - 1, 4)].day + 'T21:00:00Z').getTime(); let paidSum = 0;
        while (profit > 300 && num < 3 && at < now - 12 * 36e5) { num++; const gross = r2(Math.min(profit * (0.5 + rnd() * 0.4), start * 0.05)); const split = num === 1 && p.id === 'prime' ? 100 : 90; const amount = r2(gross * split / 100);
          const reqAt = at + ri(0, 10) * 36e5; const review = Math.max(1.5, Math.min(20, 7 + gauss() * 3.2)) * 36e5; /* reviewed in about 7 hours */ const appAt = reqAt + review; const recent = appAt > now;
          const code = 'PO-' + (await db.one("SELECT nextval('seq_payout') n")).n;
          await db.q(`INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,method,rail,status,note,requested_at,approved_at,paid_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,'Rise',$8,$9,'',$10,$11,$12)`, [code, fundedAcc.id, u.id, num, gross, split, amount, pick(['USDC', 'Bank transfer', 'USDC']), recent ? 'requested' : 'paid', new Date(reqAt).toISOString(), recent ? null : new Date(appAt).toISOString(), recent ? null : new Date(appAt + ri(1, 4) * 36e5).toISOString()]);
          nPay++; if (!recent) { paidSum += amount; if (featured.length < 60 && amount >= 900 && rnd() < 0.12) featured.push('o' + code); }
          profit -= gross; at = reqAt + ri(5, 14) * DAY; }
        if (num) await db.q('UPDATE accounts SET payout_count=$2, paid_total=$3, last_payout_at=now() - interval \'2 days\' WHERE id=$1', [fundedAcc.id, num, paidSum]); }
    }
    if (kyc) await db.q("UPDATE users SET kyc_status='verified' WHERE id=$1", [u.id]);
    if (ui % 1000 === 999) console.log(`[mock] ${ui + 1} traders, ${nAcc} accounts, ${nTrades} trades, ${nPay} payouts`);
  }

  // 4. affiliates in the program list, with tiers by sales and some commission already paid out
  const L = ((await getKv('list.affiliates')) || []).filter((x) => x && !x.mock); const pays = ((await getKv('store.affiliate.payments')) || []).filter((x) => x && !x.mock);
  affs.sort((a, b) => b.n - a.n).forEach((a, i) => { a.tier = i < 4 ? 'Gold' : i < 14 ? 'Silver' : 'Bronze'; const earned = a.n * 18; if (earned > 150) pays.push({ user: a.user, amount: r2(earned * 0.6), at: new Date(now - ri(5, 40) * DAY).toISOString(), note: 'Monthly commission', mock: true }); delete a.n; });
  await putKv('list.affiliates', L.concat(affs)); await putKv('store.affiliate.payments', pays);

  // 5. competitions: three that already ended (with winners), and traders in the live and upcoming ones
  console.log('[mock] creating competitions'); const comps = require('./comps');
  const stored = (await getKv('content.competitions')) || (await require('./content').all()).competitions || []; const D = (n) => new Date(now - n * DAY); const day = (d) => iso(d); const txt = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const PAST = [
    { id: 'M-1', n: 'Fall Kickoff Sprint', from: D(78), to: D(74), size: 50000, rule: 'Best return in 5 days', prizes: [{ size: 100000, type: 'funded' }, { size: 50000, type: 'funded' }, { size: 50000, type: 'eval' }, { size: 25000, type: 'eval' }, { size: 25000, type: 'eval' }], n2: 620 },
    { id: 'M-2', n: 'October Consistency Challenge', from: D(58), to: D(31), size: 100000, rule: 'Best profit with no day above 30% of total', prizes: [{ size: 150000, type: 'funded' }, { size: 100000, type: 'funded' }, { size: 50000, type: 'funded' }, { size: 50000, type: 'eval' }, { size: 50000, type: 'eval' }, { size: 25000, type: 'eval' }], n2: 840 },
    { id: 'M-3', n: 'Veterans Day Sprint', from: D(19), to: D(15), size: 25000, rule: 'Best return in 5 days', prizes: [{ size: 50000, type: 'funded' }, { size: 25000, type: 'funded' }, { size: 25000, type: 'eval' }, { size: 25000, type: 'eval' }], n2: 510 }
  ];
  const W = (await getKv('store.competitions.winners')) || {};
  const joinComp = async (c, list, from, to, closed) => { let n = 0; const p = comps.planFor(cat, c.size);
    for (const u of list) { const a = await makeAccount(u.id, null, p.plan, p.size, 'evaluation', null, cat); nAcc++;
      await db.q("UPDATE accounts SET comp=$2, created_at=$3 WHERE id=$1", [a.id, c.id, new Date(from).toISOString()]);
      await db.q("UPDATE users SET settings = jsonb_set(jsonb_set(settings, '{comps}', COALESCE(settings->'comps','{}'::jsonb) || jsonb_build_object($2::text, true)), '{compsAt}', COALESCE(settings->'compsAt','{}'::jsonb) || jsonb_build_object($2::text, to_jsonb($3::text))) WHERE id=$1", [u.id, c.id, new Date(from - ri(1, 6) * DAY).toISOString()]);
      if (rnd() < 0.1) { n++; continue; } // registered, never traded
      const tr = trading(a, wpick([['live', 70], ['breach', 22], ['pass', 8]]), from, to); nTrades += await insertTrading(a.id, tr); const br = tr.bal <= tr.floor;
      await db.q('UPDATE accounts SET balance=$2, peak_eod=$3, floor=$4, days_traded=$5, last_trade_at=$6, today_date=$7, phase=$8, breached_at=$9, breach_reason=$10, closed_at=$11 WHERE id=$1',
        [a.id, tr.bal, Math.max(tr.peak, Number(a.start_bal)), tr.floor, tr.days.length, tr.last ? tr.last + 'T20:00:00Z' : null, tr.last, br ? 'breached' : closed ? 'closed' : 'active', br ? tr.last + 'T20:00:00Z' : null, br ? 'Max loss reached' : closed ? 'Competition ended' : null, closed && !br ? new Date(to).toISOString() : null]);
      n++; }
    return n; };
  const pool = (before, k) => { const L2 = users.filter((u) => u.at < before); const out = new Set(); while (out.size < Math.min(k, L2.length)) out.add(L2[ri(0, L2.length - 1)]); return [...out]; };
  const newList = stored.filter((c) => !c.mock);
  for (const m of PAST) { const c = { id: m.id, n: m.n, st: 'ended', start: txt(m.from), end: txt(m.to), startAt: day(m.from), endAt: day(m.to), size: `$${m.size / 1000}K practice account`, entry: 'Free', players: 0, prizes: m.prizes, prize: comps.prizeText(m.prizes.map((x) => Object.assign({}, x))), rule: m.rule, mock: true };
    newList.push(c); await putKv('content.competitions', newList); require('./content').reset();
    await joinComp({ id: c.id, size: m.size }, pool(m.from.getTime(), m.n2), m.from.getTime(), m.to.getTime(), true);
    const B = await comps.board(c.id); const ranked = B.rows.filter((x) => x.state === 'ranked' && x.pnl > 0); const ord = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');
    W[c.id] = m.prizes.slice(0, ranked.length).map((p, i) => ({ place: ord(i + 1), pos: i + 1, rank: ranked[i].rank, prize: comps.prizeLabel(p), type: p.type, size: p.size, uid: ranked[i].uid, pnl: ranked[i].pnl, status: 'Sent', of: B.total.ranked }));
  }
  await putKv('store.competitions.winners', W);
  // live and upcoming competitions the site already has
  for (const c of stored.filter((x) => !x.mock)) { const s = comps.isLive(c) ? 'live' : comps.isOver(c) ? 'ended' : 'upcoming'; const sz = comps.sizeOf(c); const from = new Date((c.startAt || iso(now)) + 'T12:00:00Z').getTime();
    if (s === 'live') await joinComp({ id: c.id, size: sz }, pool(from, 650), from, now - DAY / 2, false);
    else if (s === 'upcoming') for (const u of pool(now, 380)) await db.q("UPDATE users SET settings = jsonb_set(jsonb_set(settings, '{comps}', COALESCE(settings->'comps','{}'::jsonb) || jsonb_build_object($2::text, true)), '{compsAt}', COALESCE(settings->'compsAt','{}'::jsonb) || jsonb_build_object($2::text, to_jsonb($3::text))) WHERE id=$1", [u.id, c.id, new Date(now - ri(0, 10) * DAY).toISOString()]); }
  require('./content').reset();

  // 6. featured certificates for the home page carousel (staff pick these for real traders)
  const certs = require('./certs'); const F = ((await getKv('certs.featured')) || []).filter((x) => !String(x).startsWith('mock:'));
  await putKv('certs.featured', F.concat(featured.slice(0, 24).map((k) => 'mock:' + certs.certId(k))));

  const st = { at: new Date().toISOString(), status: 'done', users: users.length, accounts: nAcc, trades: nTrades, payouts: nPay, affiliates: affs.length, competitions: PAST.map((p) => p.id), seconds: Math.round((Date.now() - t0) / 1000) };
  await putKv('mock.state', st); console.log('[mock] done', JSON.stringify(st));
  try { require('./landing').clear(); } catch (e) { /* cache expires on its own */ }
}

// ---- Wipe: every mock record goes, in ONE transaction. Any failure rolls the whole wipe back and is thrown (nothing is skipped
// quietly). A dry run does exactly the same work inside the transaction, reports it, and rolls it back.
//
// Mock = users at @mock.fundedsky.test (and everything they own), competitions with ids M-<n>, and entries flagged mock: true.
// Real data is never deleted. The only changes to real rows, each written to the audit log and to kv mock.wipe.report:
//   - real users referred by a mock trader or affiliate: referred_by is cleared (audit 'mock.wipe.referral')
//   - real orders whose commission (meta.comm) went to a mock affiliate: the commission is voided, the old value kept in
//     meta.comm.void (audit 'order.commission.void'; the list is in the report for Finance)
//   - real competitions that had mock entrants: rank history (comp_ranks) is re-ranked among the real entrants; an ended one has its
//     winners and tier table recomputed, unless a prize was already sent: then its winners stay as they are (mock entries removed)
//     and it is flagged for the owner. No prize, credit or payout is ever sent, changed or taken back here.
// Money records that would be lost with a mock user (paid orders from a real payment provider, payouts with a provider reference,
// affiliate payments not created by the seed) are copied into the report and flagged.
const MOCK_COMP = /^M-\d+$/;
const MOCK_ORDER_PROVIDERS = ['mock', 'test', 'none', ''];
const WIPE_KV = ['list.affiliates', 'store.affiliate.payments', 'content.competitions', 'store.competitions.winners', 'store.competitions.tiers',
  'store.competitions.dq', 'certs.featured', 'store.risk.alerts', 'store.compliance.alerts', 'mock.state', 'mock.state.error'];
class DryRun extends Error {}

// The simulated feed (sim.js) locks accounts one by one while it trades; the wipe locks every mock account at once. Holding the
// feed's own lease (kv sim.feed, server/lease.js) for the whole wipe keeps the two from ever waiting on each other: no tick starts
// while the wipe runs, and the wipe waits for a running tick to finish (up to FEED_WAIT_S).
const FEED_WAIT_S = 180;
async function feedLease() {
  const lease = require('./lease'); const until = Date.now() + FEED_WAIT_S * 1000;
  for (;;) {
    const L = await lease.acquire('sim.feed', { staleSec: 55, beatSec: 10, maxSec: 3600 }); if (L) return L;
    if (Date.now() > until) throw new Error(`the simulated feed has been running for over ${FEED_WAIT_S} s; the wipe did not start (nothing was changed). Try again.`);
    await new Promise((r) => setTimeout(r, 3000));
  }
}
// Always on the job pool (server/db.js), wherever it is called from: a script or a test would otherwise get the request pool's 30 s limit
function wipe(opts) { return db.job(() => wipeRun(opts)); }
async function wipeRun(opts) {
  const dry = !!(opts && opts.dry); const out = (opts && opts.log) || console.log;
  let R = null; const L = await feedLease();
  try {
    await db.tx(async (c) => {
      R = await wipeIn(c, dry);
      if (L.lost) throw new Error('lost the simulated feed lease during the wipe; rolled back so the feed and the wipe never overlap');
      if (dry) throw new DryRun('rolled back');
    });
  } catch (e) {
    if (!(e instanceof DryRun)) { console.error('[mock] wipe failed and was rolled back; nothing was changed:', e.message); throw e; }
  } finally { await L.release(); }
  if (!dry) {
    try { require('./content').reset(); } catch (e) { console.error('[mock] content cache reset', e.message); }
    try { require('./landing').clear(); } catch (e) { console.error('[mock] landing cache reset', e.message); }
  }
  out(wipeText(R));
  return R;
}

async function wipeIn(c, dry) {
  const now = new Date().toISOString();
  const R = { mode: dry ? 'dry-run' : 'wipe', at: now, mock: {}, deleted: {}, nulled: {}, real: { referrals: [], commission: [], competitions: [], parentCleared: [] }, flags: [], archive: {} };
  const del = (k, n) => { if (n) R.deleted[k] = (R.deleted[k] || 0) + n; };
  const flag = (kind, text, data) => R.flags.push(Object.assign({ kind, text }, data ? { data } : {}));
  const exists = async (t) => !!(await c.one('SELECT to_regclass($1) r', ['public.' + t])).r;
  const audits = [];
  const audit = (action, target, meta) => audits.push([action, String(target), meta]);
  // a production-sized wipe deletes a few hundred thousand rows in single statements: allow each up to 15 minutes
  await c.q("SET LOCAL lock_timeout = '60s'"); await c.q("SET LOCAL statement_timeout = '15min'");

  // 1. what is mock. Locking the mock users and accounts first makes the simulated feed (and anything else) wait for us.
  const users = await c.all(`SELECT u.id, u.tid, lower(u.email) email FROM users u WHERE ${MOCK_WHERE} ORDER BY u.id FOR UPDATE`, [LIKE]);
  const U = users.map((r) => r.id); const uset = new Set(U); const isMockUid = (v) => uset.has(Number(v));
  const tids = users.map((r) => r.tid).filter(Boolean);
  // rows found by address (no user id) are matched on the mock traders' own addresses, never on the domain alone
  const emails = users.map((r) => r.email);
  const acc = (await c.all('SELECT id FROM accounts WHERE user_id = ANY($1) ORDER BY id FOR UPDATE', [U])).map((r) => r.id); const aset = new Set(acc);
  const K = {}; (await c.all('SELECT k, v FROM kv WHERE k = ANY($1) FOR UPDATE', [WIPE_KV])).forEach((r) => { K[r.k] = r.v; });
  const st = K['mock.state'] || {}; const stComps = new Set(Array.isArray(st.competitions) ? st.competitions : []);
  const isMockComp = (id) => MOCK_COMP.test(String(id)) || stComps.has(String(id));
  const affL = Array.isArray(K['list.affiliates']) ? K['list.affiliates'] : [];
  const mockAff = affL.filter((x) => x && (x.mock || isMockUid(x.user))); const mockAffIds = new Set(mockAff.map((x) => Number(x.user)));
  const orderCodes = (await c.all('SELECT code FROM orders WHERE user_id = ANY($1)', [U])).map((r) => r.code);
  const payoutCodes = (await c.all('SELECT code FROM payouts WHERE user_id = ANY($1) OR account_id = ANY($2)', [U, acc])).map((r) => r.code);
  const couponCodes = (await c.all('SELECT code FROM coupons WHERE user_id = ANY($1)', [U])).map((r) => r.code);
  const ticketIds = (await c.all('SELECT id::text id FROM tickets WHERE user_id = ANY($1)', [U])).map((r) => r.id);
  const half = await c.one("SELECT count(*)::int n FROM users u WHERE u.email LIKE $1 AND COALESCE(u.settings->>'mock', '') <> 'true'", [LIKE]);
  if (half.n) flag('owner', `${half.n} user(s) have an @${DOMAIN} address but are not marked as mock data (settings.mock). They are NOT deleted; check who they are.`);
  R.mock = { traders: U.length, accounts: acc.length, affiliates: mockAff.length, orders: orderCodes.length, payouts: payoutCodes.length };

  // 2. money records that would go with a mock user: copied into the report, and flagged
  const realPaid = await c.all("SELECT code, user_id, total::float total, status, provider, provider_ref, created_at, paid_at, refunded_at FROM orders WHERE user_id = ANY($1) AND paid_at IS NOT NULL AND COALESCE(provider,'') <> ALL($2) ORDER BY id", [U, MOCK_ORDER_PROVIDERS]);
  if (realPaid.length) { R.archive.orders = realPaid; flag('money', `${realPaid.length} paid order(s) of mock users went through a real payment provider. They are deleted with the mock users; the order details are kept in this report (archive.orders). Check them with Finance.`, realPaid.map((o) => ({ code: o.code, provider: o.provider, total: o.total, status: o.status }))); }
  // a payout someone acted on (reviewed, put in a batch, sent to a provider or on chain) is not seed data, even on a mock trader
  const realPayouts = await c.all(`SELECT code, user_id, account_id, amount::float amount, status, method, rail, batch, reviewed_by, provider_ref, tx_hash, requested_at, approved_at, paid_at
    FROM payouts WHERE user_id = ANY($1) AND (COALESCE(provider_ref,'') <> '' OR reviewed_by IS NOT NULL OR COALESCE(tx_hash,'') <> '' OR COALESCE(batch,'') <> '') ORDER BY id`, [U]);
  if (realPayouts.length) { R.archive.payouts = realPayouts; flag('money', `${realPayouts.length} payout(s) of mock users were reviewed, batched or sent (reviewed_by, batch, provider_ref or tx_hash set). They are deleted with the mock users; a copy is kept in this report (archive.payouts).`, realPayouts.map((p) => ({ code: p.code, amount: p.amount, status: p.status, batch: p.batch, reviewedBy: p.reviewed_by, ref: p.provider_ref, tx: p.tx_hash }))); }

  // 3. real users referred by a mock trader or affiliate: the referral is cleared (users.referred_by has a foreign key to users)
  const refs = await c.all(`UPDATE users u SET referred_by = NULL FROM users o WHERE o.id = u.id AND u.referred_by = ANY($1) AND NOT (u.id = ANY($1))
    RETURNING u.id, u.tid, o.referred_by AS was`, [U]);
  for (const r of refs) {
    const isAff = mockAffIds.has(r.was);
    R.real.referrals.push({ user: r.id, tid: r.tid, referredBy: r.was, affiliate: isAff });
    audit('mock.wipe.referral', r.id, { tid: r.tid, referredBy: r.was, mockAffiliate: isAff, note: 'The referrer was mock data. The referral was cleared by the mock wipe; nothing was paid or taken back.' });
  }

  // 4. real orders whose commission went to a mock affiliate: voided (kept in meta.comm.void), listed for Finance
  const comm = await c.all(`UPDATE orders o SET meta = jsonb_set(o.meta, '{comm}', jsonb_build_object('aff', NULL, 'skip', 'mock', 'of', o.meta->'comm'->'aff', 'void', o.meta->'comm', 'voidAt', $2::text))
    WHERE (CASE WHEN o.meta->'comm'->>'aff' ~ '^[0-9]+$' THEN (o.meta->'comm'->>'aff')::int END) = ANY($1) AND NOT (o.user_id = ANY($1))
    RETURNING o.id, o.code, o.user_id, o.status, o.total::float total, o.paid_at, o.meta->'comm'->'void' was`, [U, now]);
  for (const o of comm) {
    const w = o.was || {}; const row = { order: o.code, buyer: o.user_id, status: o.status, total: o.total, paidAt: o.paid_at, affiliate: Number(w.aff), code: w.code || '', rate: w.rate == null ? null : Number(w.rate), amount: w.amt == null ? null : Number(w.amt) };
    R.real.commission.push(row);
    audit('order.commission.void', o.code, Object.assign({ reason: 'The affiliate was mock data (mock wipe). Commission voided; the old value is kept in meta.comm.void.' }, row));
  }
  if (comm.length) flag('finance', `${comm.length} real order(s) had commission recorded for a mock affiliate. It is voided (no affiliate is owed it now). See real.commission.`);
  const refRw = await c.one("SELECT count(*)::int n FROM orders WHERE (CASE WHEN meta->'refReward'->>'to' ~ '^[0-9]+$' THEN (meta->'refReward'->>'to')::int END) = ANY($1) AND NOT (user_id = ANY($1))", [U]);
  if (refRw.n) flag('info', `${refRw.n} real order(s) gave referral credits to a mock trader. Those credits go with the mock trader; nothing to undo.`);
  const pays = Array.isArray(K['store.affiliate.payments']) ? K['store.affiliate.payments'] : [];
  const realPays = pays.filter((x) => x && !x.mock && isMockUid(x.user));
  if (realPays.length) flag('finance', `${realPays.length} affiliate payment record(s) for mock affiliates were not made by the seed (someone paid them). They are kept in store.affiliate.payments.`, realPays);

  // 5. competitions: which real ones had mock entrants (read before anything is deleted)
  const touched = new Set();
  (await c.all('SELECT DISTINCT comp FROM accounts WHERE id = ANY($1) AND comp IS NOT NULL', [acc])).forEach((r) => touched.add(r.comp));
  (await c.all("SELECT DISTINCT jsonb_object_keys(settings->'comps') k FROM users WHERE id = ANY($1) AND jsonb_typeof(settings->'comps')='object'", [U])).forEach((r) => touched.add(r.k));
  (await c.all('SELECT DISTINCT comp FROM comp_ranks WHERE user_id = ANY($1)', [U])).forEach((r) => touched.add(r.comp));
  for (const k of ['store.competitions.winners', 'store.competitions.tiers', 'store.competitions.dq']) for (const [cid, v] of Object.entries(K[k] || {})) if (Array.isArray(v) && v.some((w) => isMockUid(w && typeof w === 'object' ? w.uid : w))) touched.add(cid);
  const realTouched = [...touched].filter((id) => !isMockComp(id)).sort();
  const inMock = await c.one("SELECT count(*)::int n FROM accounts WHERE comp ~ '^M-[0-9]+$' AND NOT (user_id = ANY($1))", [U]);
  if (inMock.n) flag('owner', `${inMock.n} real account(s) are in a mock competition (M-...). They are left as they are; the competition itself is removed.`);

  // 6. delete: accounts and what hangs off them, then everything that points at a mock user, then the users.
  //    Foreign keys are read from the database, so a table added later is covered. A real row that still points at a mock row
  //    (a foreign key with no ON DELETE) stops the wipe with Postgres' error, and the whole transaction rolls back.
  const fks = await c.all(`SELECT k.conrelid::regclass::text t, a.attname col, k.confrelid::regclass::text p, k.confdeltype::text del
    FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1] WHERE k.contype = 'f' AND array_length(k.conkey, 1) = 1`);
  const parentCleared = await c.all('UPDATE accounts SET parent_id = NULL WHERE parent_id = ANY($1) AND NOT (user_id = ANY($2)) RETURNING id', [acc, U]);
  if (parentCleared.length) { R.real.parentCleared = parentCleared.map((r) => r.id); flag('owner', `${parentCleared.length} real account(s) came from a mock account (parent_id). The link was cleared.`, R.real.parentCleared); }
  for (const f of fks.filter((x) => x.p === 'accounts' && x.t !== 'accounts')) {
    if (f.del === 'n' || f.del === 'd') { const n = (await c.one(`SELECT count(*)::int n FROM ${f.t} WHERE ${f.col} = ANY($1)`, [acc])).n; if (n) R.nulled[`${f.t}.${f.col}`] = n; continue; }
    del(f.t, (await c.q(`DELETE FROM ${f.t} WHERE ${f.col} = ANY($1)`, [acc])).rowCount);
  }
  del('accounts', (await c.q('DELETE FROM accounts WHERE id = ANY($1)', [acc])).rowCount);
  // rows a mock user owns (user_id, or a key that deletes with the user) go; other columns (created_by, resolved_by ...) are emptied by Postgres
  const toUsers = fks.filter((x) => x.p === 'users' && x.t !== 'users' && x.t !== 'accounts');
  const own = toUsers.filter((x) => x.col === 'user_id' || x.del === 'a' || x.del === 'r' || x.del === 'c');
  for (const f of toUsers.filter((x) => !own.includes(x))) { const n = (await c.one(`SELECT count(*)::int n FROM ${f.t} WHERE ${f.col} = ANY($1)`, [U])).n; if (n) R.nulled[`${f.t}.${f.col}`] = n; }
  const byTable = new Map(); own.forEach((f) => byTable.set(f.t, (byTable.get(f.t) || []).concat(f.col)));
  for (const t of deleteOrder([...byTable.keys()], fks)) {
    const where = byTable.get(t).map((col) => `${col} = ANY($1)`).join(' OR ');
    del(t, (await c.q(`DELETE FROM ${t} WHERE ${where}`, [U])).rowCount);
  }
  del('users', (await c.q('DELETE FROM users WHERE id = ANY($1)', [U])).rowCount);

  // 7. tables with no foreign key that hold mock rows
  const ids = U.map(String);
  const userActs = '^(user|packs|affiliate|trader|points|mk\\.journey)\\.';
  del('audit', (await c.q(`DELETE FROM audit WHERE actor_id = ANY($1) OR target = ANY($2) OR (target = ANY($3) AND action ~ $4) OR (target = ANY($5) AND action LIKE 'ticket.%')`,
    [U, acc.concat(payoutCodes, orderCodes, tids), ids, userActs, ticketIds])).rowCount);
  del('outbox', (await c.q('DELETE FROM outbox WHERE user_id = ANY($1) OR lower(to_email) = ANY($2)', [U, emails])).rowCount);
  if (await exists('campaign_sends')) del('campaign_sends', (await c.q('DELETE FROM campaign_sends WHERE user_id = ANY($1) OR lower(email) = ANY($2)', [U, emails])).rowCount);
  if (await exists('article_votes')) del('article_votes', (await c.q('DELETE FROM article_votes WHERE user_id = ANY($1)', [U])).rowCount);
  if (await exists('newsletter')) del('newsletter', (await c.q('DELETE FROM newsletter WHERE user_id = ANY($1) OR lower(email) = ANY($2)', [U, emails])).rowCount);
  if (await exists('email_suppressions')) del('email_suppressions', (await c.q('DELETE FROM email_suppressions WHERE lower(email) = ANY($1)', [emails])).rowCount);
  del('tokens', (await c.q('DELETE FROM tokens WHERE lower(email) = ANY($1)', [emails])).rowCount);
  del('tickets (guest)', (await c.q('DELETE FROM tickets WHERE user_id IS NULL AND lower(guest_email) = ANY($1)', [emails])).rowCount);
  if (await exists('mk_events')) {
    const ev = (await c.all('DELETE FROM mk_events WHERE user_id = ANY($1) OR order_code = ANY($2) RETURNING id', [U, orderCodes])).map((r) => r.id); del('mk_events', ev.length);
    const tc = (await exists('mk_touches')) ? (await c.all('DELETE FROM mk_touches WHERE user_id = ANY($1) RETURNING id', [U])).map((r) => r.id) : []; del('mk_touches', tc.length);
    if (await exists('mk_credit')) del('mk_credit', (await c.q('DELETE FROM mk_credit WHERE event_id = ANY($1) OR touch_id = ANY($2)', [ev, tc])).rowCount);
    if (await exists('mk_outbox')) del('mk_outbox', (await c.q('DELETE FROM mk_outbox WHERE mk_event_id = ANY($1)', [ev])).rowCount);
  }
  // auto_sent keys name an account, payout or coupon (any prefix), or a user id (only the prefixes keyed by user)
  const uidKeys = ['kyc', 'winback', 'reviewask', 'affstatement', 'firstbuy', 'abandon1'];
  del('auto_sent', (await c.q("DELETE FROM auto_sent WHERE split_part(key, ':', 2) = ANY($1) OR (split_part(key, ':', 1) = ANY($2) AND split_part(key, ':', 2) = ANY($3))",
    [acc.concat(payoutCodes, couponCodes), uidKeys, ids])).rowCount);

  // 8. kv
  const mockCodes = mockAff.map((x) => 'refclicks.' + String(x.code || '').toUpperCase()).filter((k) => k !== 'refclicks.');
  del('kv (per-user keys, mock affiliate clicks)', (await c.q('DELETE FROM kv WHERE k = ANY($1)', [ids.flatMap((i) => ['did.' + i, 'devices.' + i, 'refowed.' + i, 'note.user.' + i]).concat(mockCodes)])).rowCount);
  const put = async (k, v) => c.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [k, JSON.stringify(v)]);
  const listDel = (k, n) => del(`kv ${k}`, n);
  if (K['list.affiliates']) { const keep = affL.filter((x) => x && !x.mock && !isMockUid(x.user)); listDel('list.affiliates', affL.length - keep.length); await put('list.affiliates', keep); }
  if (K['store.affiliate.payments']) { const keep = pays.filter((x) => x && !x.mock); listDel('store.affiliate.payments', pays.length - keep.length); await put('store.affiliate.payments', keep); }
  if (K['certs.featured']) { const F = K['certs.featured']; const keep = F.filter((x) => !String(x).startsWith('mock:')); listDel('certs.featured', F.length - keep.length); await put('certs.featured', keep); }
  if (Array.isArray(K['store.risk.alerts'])) {
    let gone = 0, trimmed = 0; const keep = [];
    for (const a of K['store.risk.alerts']) {
      const uids = Array.isArray(a && a.uids) ? a.uids : []; const accts = Array.isArray(a && a.accts) ? a.accts : [];
      const mu = uids.filter(isMockUid); const ma = accts.filter((x) => aset.has(x));
      if ((uids.length && mu.length === uids.length) || (!uids.length && accts.length && ma.length === accts.length)) { gone++; continue; }
      if (mu.length || ma.length) { trimmed++; keep.push(Object.assign({}, a, { uids: uids.filter((x) => !isMockUid(x)), accts: accts.filter((x) => !aset.has(x)) })); } else keep.push(a);
    }
    listDel('store.risk.alerts', gone); if (trimmed) R.nulled['store.risk.alerts (mock traders taken out of a shared alert)'] = trimmed; await put('store.risk.alerts', keep);
  }
  if (K['store.compliance.alerts'] && Array.isArray(K['store.compliance.alerts'].list)) {
    const L = K['store.compliance.alerts'].list; const keep = L.filter((x) => !(x && isMockUid(x.uid))); listDel('store.compliance.alerts', L.length - keep.length);
    await put('store.compliance.alerts', Object.assign({}, K['store.compliance.alerts'], { list: keep }));
  }

  // 9. competitions: mock ones go; real ones with mock entrants are re-ranked
  const comps = require('./comps');
  const W = K['store.competitions.winners'] || {}; const TR = K['store.competitions.tiers'] || {}; const DQ = K['store.competitions.dq'] || {};
  for (const obj of [W, TR, DQ]) for (const cid of Object.keys(obj)) if (isMockComp(cid)) { delete obj[cid]; del('kv competition results (mock competitions)', 1); }
  for (const cid of Object.keys(DQ)) if (Array.isArray(DQ[cid])) DQ[cid] = DQ[cid].filter((u) => !isMockUid(u));
  const CL = Array.isArray(K['content.competitions']) ? K['content.competitions'] : [];
  const CLkeep = CL.filter((x) => !(x && (x.mock || isMockComp(x.id)))); listDel('content.competitions', CL.length - CLkeep.length);
  if (K['content.competitions']) await put('content.competitions', CLkeep);
  const shaped = new Map((await comps.list()).map((x) => [x.id, x]));
  if (realTouched.length) {
    const rr = await c.q(`UPDATE comp_ranks r SET rk = x.rk, n = x.n FROM (SELECT comp, user_id, day, rank() OVER (PARTITION BY comp, day ORDER BY pnl DESC)::int rk, count(*) OVER (PARTITION BY comp, day)::int n
      FROM comp_ranks WHERE comp = ANY($1)) x WHERE r.comp = x.comp AND r.user_id = x.user_id AND r.day = x.day AND (r.rk <> x.rk OR r.n <> x.n)`, [realTouched]);
    if (rr.rowCount) R.nulled['comp_ranks (real entrants re-ranked)'] = rr.rowCount;
  }
  for (const cid of realTouched) {
    const cc = shaped.get(cid); const B = await comps.board(cid, c);
    const info = { id: cid, name: cc ? cc.n : '', state: cc ? (comps.isOver(cc) ? 'ended' : comps.isLive(cc) ? 'live' : 'upcoming') : 'not in the list', ranked: B.total.ranked, entrants: B.total.entrants };
    const old = Array.isArray(W[cid]) ? W[cid] : null;
    if (cc && old) {
      const proposed = comps.pickWinners(cc, B); const sent = old.filter((w) => w && w.status === 'Sent');
      if (sent.length) {
        // results are final once a prize went out (the same rule as disqualify): real winners stay exactly as they are
        W[cid] = old.filter((w) => !isMockUid(w && w.uid)); info.winners = 'kept (a prize was already sent)';
        const lostToMock = old.filter((w) => isMockUid(w && w.uid));
        flag('owner', `${cc.n} (${cid}): a prize was already sent, so its winners were not changed. ${lostToMock.length} place(s) held by mock traders were removed${lostToMock.some((w) => w.status === 'Sent') ? ' (some of those prizes were sent to mock traders)' : ''}. The standings without mock traders are in data.proposed; decide whether to award anything.`,
          { comp: cid, sent: sent.map((w) => ({ pos: w.pos, uid: w.uid, prize: w.prize, mock: isMockUid(w.uid) })), removed: lostToMock.map((w) => ({ pos: w.pos, prize: w.prize, status: w.status })), proposed: proposed.map((w) => ({ pos: w.pos, uid: w.uid, prize: w.prize, pnl: w.pnl })) });
      } else {
        // nothing sent yet: the winners are taken again from the real ranking (a winner who keeps a place keeps its record)
        W[cid] = proposed.map((p) => { const o = old.find((w) => w && w.uid === p.uid && w.pos === p.pos); return o ? Object.assign({}, o, { rank: p.rank, pnl: p.pnl, of: p.of }) : p; });
        const fresh = W[cid].filter((p) => !old.some((w) => w && w.uid === p.uid && w.pos === p.pos));
        info.winners = `recomputed: ${W[cid].length} place(s), ${fresh.length} new`;
        if (fresh.length) flag('owner', `${cc.n} (${cid}): ${fresh.length} real trader(s) now hold a prize place. Nobody was told and no prize was sent; send them from Back Office › Competitions when you are ready.`, fresh.map((w) => ({ pos: w.pos, uid: w.uid, prize: w.prize, pnl: w.pnl })));
      }
      if (TR[cid]) TR[cid] = await comps.tierResults(cc, B, c);
    } else if (old) W[cid] = old.filter((w) => !isMockUid(w && w.uid));
    R.real.competitions.push(info);
  }
  for (const [k, v] of [['store.competitions.winners', W], ['store.competitions.tiers', TR], ['store.competitions.dq', DQ]]) if (K[k]) await put(k, v);

  // 10. the record: audit entries, the report in kv, and mock.state goes
  del('kv mock.state', (await c.q("DELETE FROM kv WHERE k IN ('mock.state','mock.state.error')")).rowCount);
  audit('mock.wipe', dry ? 'dry-run' : 'wipe', { mock: R.mock, deleted: R.deleted, nulled: R.nulled, referrals: R.real.referrals.length, commission: R.real.commission, competitions: R.real.competitions, flags: R.flags.map((f) => f.text) });
  await c.q('INSERT INTO audit(actor_id, action, target, meta) SELECT NULL, a, t, m FROM unnest($1::text[], $2::text[], $3::jsonb[]) AS x(a, t, m)',
    [audits.map((a) => a[0]), audits.map((a) => a[1]), audits.map((a) => JSON.stringify(a[2]))]);
  await put('mock.wipe.report', R);
  return R;
}

// Delete children before the tables they point at (foreign keys with no ON DELETE). Throws on a cycle rather than guessing.
function deleteOrder(tables, fks) {
  const set = new Set(tables); const before = new Map(tables.map((t) => [t, new Set()]));
  for (const f of fks) if ((f.del === 'a' || f.del === 'r') && set.has(f.t) && set.has(f.p) && f.t !== f.p) before.get(f.p).add(f.t);
  const out = []; const done = new Set();
  while (out.length < tables.length) {
    const next = tables.filter((t) => !done.has(t) && [...before.get(t)].every((x) => done.has(x))).sort();
    if (!next.length) throw new Error('mock wipe: foreign keys form a cycle between ' + tables.filter((t) => !done.has(t)).join(', '));
    next.forEach((t) => { done.add(t); out.push(t); });
  }
  return out;
}

function wipeText(R) {
  if (!R) return '[mock] wipe: no report';
  const L = []; const pad = (s, n) => String(s).padEnd(n);
  L.push(R.mode === 'dry-run' ? '[mock] DRY RUN: this is what the wipe would do. Nothing was changed (rolled back).' : '[mock] WIPED. Report saved in kv mock.wipe.report and the audit log (mock.wipe).');
  L.push(`  mock: ${R.mock.traders} traders, ${R.mock.accounts} accounts, ${R.mock.orders} orders, ${R.mock.payouts} payouts, ${R.mock.affiliates} affiliates`);
  L.push('  rows deleted:');
  Object.entries(R.deleted).sort((a, b) => b[1] - a[1]).forEach(([k, n]) => L.push('    ' + pad(k, 48) + n));
  if (Object.keys(R.nulled).length) { L.push('  rows changed, not deleted:'); Object.entries(R.nulled).forEach(([k, n]) => L.push('    ' + pad(k, 48) + n)); }
  L.push(`  real users whose mock referrer was cleared: ${R.real.referrals.length}${R.real.referrals.length ? ' (' + R.real.referrals.slice(0, 20).map((r) => r.tid).join(', ') + (R.real.referrals.length > 20 ? ', ...' : '') + ')' : ''}`);
  L.push(`  real orders with mock-affiliate commission voided (for Finance): ${R.real.commission.length}`);
  R.real.commission.slice(0, 50).forEach((o) => L.push(`    ${pad(o.order, 16)} ${pad(o.status, 9)} total ${pad(o.total, 9)} commission ${o.amount == null ? '-' : o.amount} (code ${o.code || '-'}, affiliate ${o.affiliate})`));
  L.push(`  real competitions re-ranked: ${R.real.competitions.length}`);
  R.real.competitions.forEach((x) => L.push(`    ${pad(x.id, 6)} ${pad(x.state, 9)} ${x.ranked} ranked of ${x.entrants} real entrants${x.winners ? '; winners ' + x.winners : ''}`));
  L.push(`  flags for the owner: ${R.flags.length}`);
  R.flags.forEach((f) => L.push(`    [${f.kind}] ${f.text}`));
  return L.join('\n');
}

// Mock accounts that the generator left at or under their floor while still active are closed the way the rules would close them
// (a real account is closed by the rules engine the moment that happens). Safe to run again.
async function repair() {
  const r = await db.all(`UPDATE accounts a SET phase='breached', breached_at=COALESCE(a.last_trade_at, now()), breach_reason='Max loss: balance reached the floor'
    FROM users u WHERE u.id=a.user_id AND ${MOCK_WHERE} AND a.phase='active' AND a.balance <= a.floor RETURNING a.id`, [LIKE]);
  if (r.length) console.log(`[mock] closed ${r.length} mock accounts that were under their floor`);
}
// MOCK_DATA=seed | wipe | wipe-dry (prints what the wipe would do and changes nothing)
async function run() {
  const m = String(process.env.MOCK_DATA || '').trim().toLowerCase(); if (!['seed', 'wipe', 'wipe-dry'].includes(m)) return;
  try {
    if (m === 'seed') { await seed(); await repair(); } else await wipe({ dry: m === 'wipe-dry' });
  } catch (e) {
    console.error('[mock] failed', e);
    if (m !== 'wipe-dry') await putKv('mock.state.error', { at: new Date().toISOString(), mode: m, msg: String(e && e.message) }).catch((e2) => console.error('[mock] could not record the error', e2.message));
  }
}

module.exports = { run, seed, wipe, repair, DOMAIN, LIKE, MOCK_WHERE, wipeText };
