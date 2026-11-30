// Mock data for a site that is not open yet: traders, accounts, trades, payouts, competitions, affiliates and featured
// certificates, so every page (website, dashboard, back office) can be seen full before launch.
//
//   MOCK_DATA=seed   creates it once, after the server has started (nothing happens if it is already there)
//   MOCK_DATA=wipe   removes every mock record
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

// Remove every mock record. Tables that point at a user or an account are found from the database itself, so a table added later is covered.
async function wipe() {
  const ids = (await db.all('SELECT id FROM users WHERE email LIKE $1', [LIKE])).map((r) => r.id);
  console.log('[mock] wiping', ids.length, 'traders');
  if (ids.length) {
    const acc = (await db.all('SELECT id FROM accounts WHERE user_id = ANY($1)', [ids])).map((r) => r.id);
    const refs = async (tbl) => db.all(`SELECT c.conrelid::regclass::text t, a.attname col FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum = ANY(c.conkey) WHERE c.confrelid=$1::regclass AND c.contype='f'`, [tbl]);
    await db.q('UPDATE users SET referred_by=NULL WHERE referred_by = ANY($1) AND NOT (id = ANY($1))', [ids]);
    for (let i = 0; i < acc.length; i += 2000) { const part = acc.slice(i, i + 2000);
      for (const r of await refs('accounts')) if (r.t !== 'accounts') await db.q(`DELETE FROM ${r.t} WHERE ${r.col} = ANY($1)`, [part]).catch(() => {});
      await db.q('UPDATE accounts SET parent_id=NULL WHERE parent_id = ANY($1)', [part]); }
    for (let i = 0; i < acc.length; i += 2000) await db.q('DELETE FROM accounts WHERE id = ANY($1)', [acc.slice(i, i + 2000)]);
    const U = (await refs('users')).filter((r) => r.t !== 'users');
    for (let pass = 0; pass < 4; pass++) for (const r of U) await db.q(`DELETE FROM ${r.t} WHERE ${r.col} = ANY($1)`, [ids]).catch(() => {});
    await db.q('DELETE FROM users WHERE id = ANY($1)', [ids]);
    await db.q('DELETE FROM kv WHERE k = ANY($1)', [ids.flatMap((i) => ['did.' + i, 'refowed.' + i])]);
  }
  const idSet = new Set(ids);
  const L = (await getKv('list.affiliates')) || []; await putKv('list.affiliates', L.filter((x) => x && !x.mock && !idSet.has(x.user)));
  const P = (await getKv('store.affiliate.payments')) || []; await putKv('store.affiliate.payments', P.filter((x) => x && !x.mock && !idSet.has(x.user)));
  const C = (await getKv('content.competitions')) || []; await putKv('content.competitions', C.filter((c) => c && !c.mock));
  for (const k of ['store.competitions.winners', 'store.competitions.tiers']) { const W = (await getKv(k)) || {}; const out = {};
    for (const [cid, v] of Object.entries(W)) { if (/^M-/.test(cid)) continue; out[cid] = Array.isArray(v) ? v.filter((w) => !(w && idSet.has(w.uid))) : v; } await putKv(k, out); }
  const F = (await getKv('certs.featured')) || []; await putKv('certs.featured', F.filter((x) => !String(x).startsWith('mock:')));
  await db.q("DELETE FROM kv WHERE k IN ('mock.state','mock.state.error')");
  try { require('./content').reset(); } catch (e) { /* fine */ }
  console.log('[mock] wiped');
}

// Mock accounts that the generator left at or under their floor while still active are closed the way the rules would close them
// (a real account is closed by the rules engine the moment that happens). Safe to run again.
async function repair() {
  const r = await db.all(`UPDATE accounts a SET phase='breached', breached_at=COALESCE(a.last_trade_at, now()), breach_reason='Max loss: balance reached the floor'
    FROM users u WHERE u.id=a.user_id AND u.email LIKE '%@' || $1 AND a.phase='active' AND a.balance <= a.floor RETURNING a.id`, [DOMAIN]);
  if (r.length) console.log(`[mock] closed ${r.length} mock accounts that were under their floor`);
}
async function run() {
  const m = String(process.env.MOCK_DATA || '').trim().toLowerCase(); if (m !== 'seed' && m !== 'wipe') return;
  try { if (m === 'seed') { await seed(); await repair(); } else await wipe(); } catch (e) { console.error('[mock] failed', e); await putKv('mock.state.error', { at: new Date().toISOString(), msg: String(e && e.message) }).catch(() => {}); }
}

module.exports = { run, seed, wipe, repair, DOMAIN };
