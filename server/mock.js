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
const R = require('./rules');
const PQ = require('./trade/payquote');
const bridge = require('./trade/bridge');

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

const FIRST = ['James', 'Mia', 'Lucas', 'Sofia', 'Ethan', 'Ava', 'Noah', 'Isabella', 'Liam', 'Emma', 'Mateo', 'Olivia', 'Arjun', 'Priya', 'Kenji', 'Yuki', 'Daniel', 'Chloe', 'Omar', 'Layla', 'Diego', 'Valentina', 'Kwame', 'Amara', 'Felipe', 'Camila', 'Jonas', 'Elena', 'Marco', 'Giulia', 'Ivan', 'Anya', 'Tomas', 'Lena', 'Ali', 'Sara', 'Chen', 'Mei', 'Jae', 'Hana', 'Ryan', 'Grace', 'Tyler', 'Zoe', 'Andre', 'Nadia', 'Victor', 'Ines', 'Samuel', 'Leah', 'David', 'Hannah', 'Leo', 'Nora', 'Adam', 'Julia', 'Kai', 'Maya', 'Ben', 'Aisha', 'Rafael', 'Lucia', 'Erik', 'Freya', 'Hugo', 'Clara', 'Musa', 'Zainab', 'Ravi', 'Anika', 'Tariq', 'Yasmin', 'Pedro', 'Ana', 'Sean', 'Erin', 'Max', 'Emily', 'Nathan', 'Ella'];
const LAST = ['Smith', 'Garcia', 'Johnson', 'Martinez', 'Brown', 'Lopez', 'Davis', 'Rodriguez', 'Wilson', 'Anderson', 'Patel', 'Sharma', 'Tanaka', 'Sato', 'Kim', 'Park', 'Nguyen', 'Chen', 'Wang', 'Li', 'Mensah', 'Okafor', 'Silva', 'Santos', 'Muller', 'Schmidt', 'Rossi', 'Bianchi', 'Novak', 'Kowalski', 'Ivanov', 'Petrov', 'Hassan', 'Ali', 'Khan', 'Haddad', 'Dubois', 'Martin', 'Bernard', 'Jansen', 'De Vries', 'Andersson', 'Nielsen', 'Murphy', 'Kelly', "O'Brien", 'Walker', 'Young', 'King', 'Wright', 'Scott', 'Green', 'Baker', 'Adams', 'Nelson', 'Hill', 'Campbell', 'Mitchell', 'Roberts', 'Carter', 'Phillips', 'Evans', 'Turner', 'Torres', 'Ramirez', 'Flores', 'Rivera', 'Gomez', 'Diaz', 'Reyes'];
const COUNTRY = [['United States', 30], ['United Kingdom', 8], ['Canada', 6], ['Germany', 4], ['Australia', 4], ['India', 4], ['Nigeria', 3], ['Brazil', 3], ['Mexico', 3], ['France', 2.5], ['Spain', 2.5], ['Italy', 2], ['Netherlands', 2], ['Philippines', 2], ['South Africa', 2], ['Colombia', 2], ['Poland', 1.5], ['Ireland', 1.5], ['Sweden', 1.2], ['Japan', 1.2], ['South Korea', 1.2], ['Singapore', 1], ['United Arab Emirates', 1], ['Ghana', 1], ['Kenya', 1], ['Argentina', 1], ['Chile', 1], ['Portugal', 1], ['Turkey', 1], ['Malaysia', 1], ['Vietnam', 0.8], ['Thailand', 0.8], ['Indonesia', 0.8], ['New Zealand', 0.8], ['Switzerland', 0.7], ['Austria', 0.7], ['Belgium', 0.7], ['Denmark', 0.6], ['Norway', 0.6], ['Finland', 0.5], ['Czech Republic', 0.5], ['Romania', 0.5], ['Greece', 0.5], ['Peru', 0.5], ['Morocco', 0.4], ['Egypt', 0.4]];
// ---- FundedSky Trade history: UTC trading days (weekends too) on perps markets, in the shape the engine and the bridge write ----
// Markets (our ids, server/trade/instruments.js) with a rough sample price and a weight; the leverage cap is the rules' own (rules.levClass)
const MARKETS = [['BTC-PERP', 88000, 26], ['ETH-PERP', 3000, 20], ['SOL-PERP', 135, 12], ['XRP-PERP', 2.1, 6], ['DOGE-PERP', 0.14, 5], ['HYPE-PERP', 28, 5], ['LINK-PERP', 14, 3], ['AVAX-PERP', 22, 3],
  ['XYZ-NVDA-PERP', 175, 6], ['XYZ-TSLA-PERP', 420, 4], ['XYZ-GOLD-PERP', 4200, 5], ['XYZ-CL-PERP', 58, 2], ['XYZ-SPX-PERP', 6900, 3]];
const FEE = 0.00045; // taker fee per leg
const utc0 = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const dstr = (t) => new Date(t).toISOString().slice(0, 10);
const sig = (v) => Number(Number(v).toPrecision(6));
const MIN = 6e4;

// One round trip (open fill, close fill) whose net result (after both fees) is about `net`, sized on the account's equity
function trip(net, eq, d0, cursor, slot) {
  const m = wpick(MARKETS.map((x) => [x, x[2]])); const id = m[0]; const cap = R.PERPS_LEV[R.levClass(id)] || 3; const lev = ri(Math.min(2, cap), cap);
  let N = Math.max(200, eq * lev * (0.08 + rnd() * 0.45)); let ret = net / N + FEE * 2;
  if (Math.abs(ret) > 0.06) { N = Math.max(200, Math.abs(net) / 0.045); ret = net / N + FEE * 2; }
  const side = rnd() < 0.55 ? 'buy' : 'sell'; const dir = side === 'buy' ? 1 : -1;
  const entry = sig(m[1] * (0.85 + rnd() * 0.3)); const sz = sig(N / entry); const exit = sig(entry * (1 + dir * ret));
  const realized = r2(sz * (exit - entry) * dir); const fo = r2(sz * entry * FEE); const fc = r2(sz * exit * FEE);
  const hold = ri(2, Math.max(3, Math.min(500, Math.floor(slot * 0.6)))); const openAt = d0 + cursor * MIN; const closeAt = openAt + hold * MIN;
  return { id, side, sz, entry, exit, realized, fo, fc, lev, hold, openAt, closeAt, notional: r2(sz * entry), net: r2(realized - fo - fc),
    kind: realized > 0 && rnd() < 0.35 ? 'tp' : realized < 0 && rnd() < 0.4 ? 'sl' : 'close' };
}
// A day's trips that add up to `goal` (net)
function dayTrips(goal, fb, d0, start) {
  const n = Math.abs(goal) < start * 0.0015 ? 1 : ri(1, 4); const w = Array.from({ length: n }, () => 0.4 + rnd()); const sw = w.reduce((s, x) => s + x, 0); const slot = Math.floor(1380 / n);
  let rem = goal; const out = [];
  for (let k = 0; k < n; k++) { const net = k === n - 1 ? rem : goal * w[k] / sw + (n > 1 ? start * 0.002 * gauss() : 0); rem -= net; out.push(trip(net, fb, d0, k * slot + ri(0, Math.floor(slot / 3)), slot)); }
  return out;
}

// The path of one account from `from` to `until`. A: { start, maxLine, tLine (evaluation target or null), dll }. outcome: pass | breach | live | funded.
// F (funded accounts only): { rules (rules.rulesFor), a (accounts row), feeCents } so payouts are asked for when the payout quote
// (server/trade/payquote.js, the same code the dashboard uses) says the account is eligible.
// -> { days: [{ day, d0, fb, start, end, trips }], bal, res: null | { fin: 'pass'|'breach', rule, at }, pays }
function genPath(A, outcome, from, until, F) {
  const { start, maxLine, tLine } = A; const dll = A.dll > 0 ? A.dll : start * 0.03; const nowMs = Date.now();
  let bal = start; const days = []; const pays = []; let res = null; let t = utc0(from); const stop = utc0(until); let done = 0;
  let nWant = outcome === 'pass' ? ri(2, 14) : outcome === 'breach' ? ri(1, 12) : outcome === 'funded' ? ri(10, 45) : ri(2, 24);
  const age = (stop - t) / DAY + 1; if (outcome === 'pass' || outcome === 'breach') nWant = Math.max(1, Math.min(nWant, Math.round(age * 0.55)));
  const cush = maxLine + 0.2 * (start - maxLine);
  for (; t <= stop && done < nWant && !res; t += DAY) {
    const wk = [0, 6].includes(new Date(t).getUTCDay()); if (rnd() > (wk ? 0.5 : 0.78)) continue;
    const left = nWant - done; const room = bal - maxLine; const fb = bal; let goal; let fin = null;
    if (outcome === 'pass' && left === 1 && tLine != null) { fin = 'pass'; goal = tLine - bal + ri(5, Math.max(6, Math.round(start * 0.004))); }
    else if (outcome === 'breach' && left === 1) { const m = ri(5, Math.max(6, Math.round(start * 0.003))); fin = 'breach'; goal = room <= dll * 0.97 ? -(room + m) : -(dll + m); }
    else {
      const sd = start * 0.012;
      if (outcome === 'pass' && tLine != null) goal = (tLine - bal) / left * (0.4 + rnd() * 1.1) + sd * 0.3 * gauss();
      else if (outcome === 'breach') goal = -dll * 0.6 * rnd() + sd * 0.25 * gauss();
      else goal = start * (outcome === 'funded' ? 0.0016 : 0.0005) + sd * gauss();
      goal = Math.max(goal, -0.7 * dll);
      if (bal + goal < cush) goal = -Math.max(0, bal - cush) * rnd();
      if (tLine != null && bal + goal > tLine - 0.004 * start) goal = Math.max(0, tLine - 0.004 * start - bal) * rnd();
    }
    goal = r2(goal); const trips = dayTrips(goal, fb, t, start); const end = r2(fb + trips.reduce((s, x) => s + x.net, 0)); bal = end;
    const day = { day: dstr(t), d0: t, fb, start: fb, end, trips }; days.push(day); done++;
    if (fin === 'pass' && tLine != null && end >= tLine) res = { fin: 'pass', rule: 'target', at: trips[trips.length - 1].closeAt };
    else if (fin === 'breach' && (end <= maxLine || end <= fb - dll)) res = { fin: 'breach', rule: end <= maxLine ? 'maxLoss' : 'daily', at: trips[trips.length - 1].closeAt, line: end <= maxLine ? maxLine : r2(fb - dll), fb };
    // a funded trader asks for a payout once the quote says so
    if (F && !res && pays.length < 6 && rnd() < 0.5) {
      const q = payoutQuote(F, A, days, pays, bal, t); const reqAt = t + 23 * 36e5 + ri(0, 50) * MIN;
      if (q && q.eligible && reqAt < nowMs - 36e5) {
        const m = rnd() < 0.6 ? 1 : 0.5 + rnd() * 0.5; let net = Math.floor(q.traderUsdc * m); if (net < q.payoutMin) net = Math.floor(q.traderUsdc);
        if (net >= q.payoutMin) {
          const gross = r2(net / (q.split / 100)); const after = r2(bal - gross); let qj = null; try { qj = JSON.parse(JSON.stringify(q)); } catch (e) { qj = { day: dstr(t) }; } if (qj) qj.day = dstr(t);
          pays.push({ day: dstr(t), reqAt, gross, net, split: q.split, after, number: q.seq, fee: Number(q.feeRefundUsdc) || 0, quote: qj });
          // the hold moves the day's start and end together, so it is never a daily gain or loss
          day.start = r2(day.start - gross); day.end = r2(day.end - gross); bal = after;
        }
      }
    }
  }
  return { days, bal, res, pays };
}
// The payout quote of a funded account on the day `t`, from what the path has so far (days before it closed, today open)
function payoutQuote(F, A, days, pays, bal, t) {
  try {
    const cur = days[days.length - 1];
    const e = { ta: { start_balance: A.start, balance: bal }, pos: [], settings: {}, feeCents: F.feeCents || 0,
      days: days.slice(0, -1).map((d) => ({ day: d.day, start_equity: d.start, end_equity: d.end })).concat([{ day: cur.day, start_equity: cur.start, end_equity: null }]),
      pays: pays.map((p) => ({ status: 'paid', requested_at: new Date(p.reqAt).toISOString(), gross: p.gross, balance_after: p.after, quote: { day: p.day } })) };
    const inp = bridge.inputsFor(F.rules, F.a, e); inp.account.today = cur.day; inp.account.equity = bal;
    return PQ.computeQuote(inp);
  } catch (e) { return null; }
}

// ---- writing it: rows are collected and written in bulk ----
const BUF = {}; let BUFN = 0;
const put = (table, row) => { (BUF[table] = BUF[table] || []).push(row); BUFN++; };
const BULK = {
  days: [['account_id', 'text'], ['day', 'date'], ['pnl', 'numeric'], ['n_trades', 'int'], ['eod_balance', 'numeric'], ['floor', 'numeric'], ['closed', 'bool'], ['start_equity', 'numeric'], ['end_equity', 'numeric']],
  trade_fills: [['acct_id', 'bigint'], ['market', 'text'], ['side', 'text'], ['px', 'numeric'], ['sz', 'numeric'], ['fee', 'numeric'], ['kind', 'text'], ['realized', 'numeric'], ['mark_px', 'numeric'], ['book_px', 'numeric'], ['slip_bps', 'numeric'], ['balance_after', 'numeric'], ['created_at', 'timestamptz']],
  trade_days: [['acct_id', 'bigint'], ['day', 'date'], ['start_equity', 'numeric'], ['end_equity', 'numeric'], ['realized', 'numeric'], ['fees', 'numeric'], ['trades', 'int'], ['volume', 'numeric']],
  trade_positions: [['acct_id', 'bigint'], ['market', 'text'], ['sz', 'numeric'], ['entry_px', 'numeric'], ['lev', 'int'], ['opened_at', 'timestamptz'], ['updated_at', 'timestamptz']],
  trade_events: [['acct_id', 'bigint'], ['fs_account', 'text'], ['kind', 'text'], ['key', 'text'], ['data', 'jsonb'], ['done_at', 'timestamptz'], ['created_at', 'timestamptz']],
  audit: [['actor_id', 'int'], ['action', 'text'], ['target', 'text'], ['meta', 'jsonb'], ['created_at', 'timestamptz']]
};
async function flush() {
  for (const [table, cols] of Object.entries(BULK)) {
    const rows = BUF[table]; if (!rows || !rows.length) continue;
    const sel = cols.map(([, ty], i) => (ty === 'jsonb' ? `$${i + 1}::text[]` : `$${i + 1}::${ty}[]`)); const ex = cols.map(([, ty], i) => (ty === 'jsonb' ? `x${i}::jsonb` : `x${i}`));
    const par = cols.map(([, ty], i) => rows.map((r) => (ty === 'jsonb' && r[i] != null ? JSON.stringify(r[i]) : r[i])));
    await db.q(`INSERT INTO ${table}(${cols.map((c) => `"${c[0]}"`).join(',')}) SELECT ${ex.join(',')} FROM unnest(${sel.join(',')}) AS u(${cols.map((_, i) => 'x' + i).join(',')})${table === 'days' ? ' ON CONFLICT DO NOTHING' : table === 'trade_days' ? ' ON CONFLICT DO NOTHING' : ''}`, par);
    BUF[table] = [];
  }
  BUFN = 0;
}
const iso8 = (t) => new Date(t).toISOString();

// A Paper Trading Engine trade account is never written here (its rows mirror the engine's journal): refuse it
async function notPte(tid) { const r = await db.one('SELECT engine, fs_account FROM trade_accounts WHERE id=$1', [tid]); if (r && r.engine === 'pte') throw new Error(`mock: ${r.fs_account} is a Trading Engine account; mock history is never written to it`); }
// Write one account's history and set the rows the engine and the bridge would have set. acc: makeAccount's result; P: genPath's;
// o: { at (the account was opened), phase (wanted when still trading: 'active'), closeAt/closeWhy (closed afterwards), pause, openPos }
async function finish(acc, P, o = {}) {
  await notPte(acc.tid);
  const A = acc.A; const nowMs = Date.now(); const today = dstr(nowMs); const d0 = utc0(nowMs); const days = P.days; let bal = P.bal; const fsId = acc.id; const T = acc.tid;
  const last = days.length ? days[days.length - 1] : null; const lastAt = last ? last.trips[last.trips.length - 1].closeAt : o.at;
  let status = 'active'; let phase = 'active'; let why = null; let at = null; const res = P.res;
  if (res && res.fin === 'pass') { status = 'passed'; phase = 'passed'; at = res.at; }
  else if (res && res.fin === 'breach') { status = 'breached'; phase = 'breached'; at = res.at; }
  const usd = (v) => '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (status === 'breached') why = res.rule === 'maxLoss' ? `Max loss: equity fell to ${usd(last.end)}, below the max loss line of ${usd(A.maxLine)} (${usd(A.start - A.maxLine)} max loss)` : `Daily loss: equity fell to ${usd(last.end)}, below the daily loss line of ${usd(res.line)} (${usd(A.dll)} daily loss)`;
  let closedAt = null; let closedWhy = null;
  if (o.closeAt) { status = 'closed'; phase = 'closed'; closedAt = o.closeAt; closedWhy = o.closeWhy || 'Closed'; }
  const live = status === 'active';
  // fills and days (a FundedSky Trade account's trades are its fills: no futures trades rows, which would show every trade twice)
  let hi = A.start; let peak = A.start; let best = 0; let winDays = 0; let cbest = 0; const lastPay = P.pays.length ? P.pays[P.pays.length - 1].day : null;
  for (const d of days) {
    let b = d.fb; let real = 0; let fees = 0; let vol = 0;
    for (const x of d.trips) {
      b = r2(b - x.fo); put('trade_fills', [T, x.id, x.side, x.entry, x.sz, x.fo, 'trade', 0, x.entry, x.entry, r2(rnd() * 1.5), b, iso8(x.openAt)]);
      b = r2(b + x.realized - x.fc); put('trade_fills', [T, x.id, x.side === 'buy' ? 'sell' : 'buy', x.exit, x.sz, x.fc, x.kind, x.realized, x.exit, x.exit, r2(rnd() * 1.5), b, iso8(x.closeAt)]);
      real += x.realized; fees += x.fo + x.fc; vol += x.notional + r2(x.sz * x.exit);
    }
    const pnl = r2(d.end - d.start); peak = Math.max(peak, d.end); best = Math.max(best, pnl); if (!lastPay || d.day > lastPay) { cbest = Math.max(cbest, pnl); if (pnl >= A.start * 0.005) winDays++; }
    put('trade_days', [T, d.day, d.start, d.end, r2(real), r2(fees), d.trips.length * 2, r2(vol)]);
    put('days', [fsId, d.day, pnl, d.trips.length, d.end, A.maxLine, d.day < today, d.start, d.end]);
    hi = Math.max(hi, d.end);
  }
  // today's open day on a live account (a day row with no end, and sometimes a position still open)
  let upd = {}; let lev = {}; const pause = live && o.pause;
  if (live || pause) {
    let fee = 0;
    if (o.openPos && bal > 0) {
      // only on a market the price feed is quoting right now (an entry far from the live mark would be judged by the engine at once)
      const qf = (() => { try { return require('./trade/feed').get(); } catch (e) { return null; } })(); const live = qf ? MARKETS.map((x) => [x, (qf.quote(x[0]) || {})]).filter((x) => x[1].mark > 0 && !x[1].halted) : [];
      if (live.length) {
      const pk = wpick(live.map((x) => [x, x[0][2]])); const m = pk[0]; const cap = R.PERPS_LEV[R.levClass(m[0])] || 3; const lv = ri(1, Math.min(3, cap)); const entry = sig(pk[1].mark); const N = bal * lv * (0.03 + rnd() * 0.12);
      const sz = sig(N / entry); fee = r2(sz * entry * FEE); const side = rnd() < 0.55 ? 'buy' : 'sell'; const openAt = Math.max(d0 + MIN, nowMs - ri(5, 600) * MIN);
      put('trade_fills', [T, m[0], side, entry, sz, fee, 'trade', 0, entry, entry, r2(rnd() * 1.5), r2(bal - fee), iso8(openAt)]);
      put('trade_positions', [T, m[0], side === 'buy' ? sz : -sz, entry, lv, iso8(openAt), iso8(openAt)]); lev[m[0]] = lv; upd.openAt = openAt;
      put('trade_days', [T, today, bal, null, 0, fee, 1, r2(sz * entry)]);
      } else put('trade_days', [T, today, bal, null, 0, 0, 0, 0]);
    } else put('trade_days', [T, today, bal, null, 0, 0, 0, 0]);
    upd.dayStart = bal; bal = r2(bal - fee); upd.fee = fee;
  }
  // payouts
  let paid = 0;
  for (const p of P.pays) {
    const code = 'PO-' + (await db.one("SELECT nextval('seq_payout') n")).n; const review = Math.max(1.5, Math.min(20, 7 + gauss() * 3.2)) * 36e5; const appAt = p.reqAt + review; const recent = appAt > nowMs || p.reqAt > nowMs - 40 * 36e5; /* the last day and a half are still in review */
    const po = await db.one(`INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,method,rail,status,note,requested_at,approved_at,paid_at,balance_after,quote,fee_refund)
      VALUES($1,$2,$3,$4,$5,$6,$7,'Rise',$8,$9,'',$10,$11,$12,$13,$14,$15) RETURNING id`,
    [code, fsId, acc.uid, p.number, p.gross, p.split, p.net, pick(['USDC', 'Bank transfer', 'USDC']), recent ? 'requested' : 'paid', iso8(p.reqAt), recent ? null : iso8(appAt), recent ? null : iso8(appAt + ri(1, 4) * 36e5), p.after, JSON.stringify(p.quote), p.fee]);
    put('trade_events', [T, fsId, 'adjusted', 'adjusted:payout:' + po.id + ':hold', { amount: -p.gross, reason: `Payout ${code} requested`, key: `payout:${po.id}:hold`, shiftDay: true, balanceAfter: p.after, sample: true }, iso8(p.reqAt), iso8(p.reqAt)]);
    P.made = (P.made || []).concat([{ code, amount: p.net, fee: p.fee, recent }]); if (!recent) paid += p.net;
  }
  // events: the terminal one, marked done so the outbox never sends mail or alerts for sample data
  const evAt = at || closedAt || lastAt;
  if (status === 'breached') { put('trade_events', [T, fsId, 'breached', `breached:${T}:1`, { msg: why, rule: res.rule, equity: last.end, day: last.day, sample: true }, iso8(evAt), iso8(evAt)]); put('audit', [null, 'rule.breach', fsId, { reason: why, rule: res.rule, equity: last.end, trade: 'T' + T, sample: true }, iso8(evAt)]); }
  if (status === 'passed' || (status === 'closed' && o.passedAt)) { const pa = o.passedAt || at; put('trade_events', [T, fsId, 'passed', `passed:${T}:1`, { equity: last ? last.end : null, target: A.tLine, day: last ? last.day : null, sample: true }, iso8(pa), iso8(pa)]); put('audit', [null, 'rule.pass', fsId, { equity: last ? last.end : null, target: A.tLine, trade: 'T' + T, sample: true }, iso8(pa)]); }
  if (status === 'closed') put('trade_events', [T, fsId, 'closed', `closed:${T}:1`, { reason: closedWhy, sample: true }, iso8(closedAt), iso8(closedAt)]);
  if (pause) put('trade_events', [T, fsId, 'paused', `paused:${T}:1`, { reason: 'Under review (sample)', sample: true }, iso8(nowMs - ri(1, 5) * DAY), iso8(nowMs - ri(1, 5) * DAY)]);
  // the trade account and the FundedSky account
  const st = pause ? 'paused' : status; const lastTs = upd.openAt || lastAt;
  await db.q(`UPDATE trade_accounts SET status=$2, balance=$3, lev=$4, day_start_equity=$5, day_start_at=$6, high_water=$7, breached_at=$8, passed_at=$9, paused_at=$10, closed_at=$11, closed_reason=$12, created_at=$13, updated_at=$14 WHERE id=$1`,
    [T, st, bal, JSON.stringify(lev), live || pause ? upd.dayStart : last ? last.end : A.start, live || pause ? iso8(d0) : null, Math.max(hi, bal), status === 'breached' ? iso8(at) : null, status === 'passed' || o.passedAt ? iso8(o.passedAt || at) : null, pause ? iso8(nowMs - 3 * DAY) : null,
      closedAt ? iso8(closedAt) : status === 'breached' ? iso8(at) : null, closedWhy || (status === 'breached' ? why : null), iso8(o.at), iso8(Math.max(lastTs, o.at))]);
  await db.q('UPDATE trade_events SET done_at=COALESCE(done_at, created_at), created_at=$2 WHERE acct_id=$1 AND kind=$3', [T, iso8(o.at), 'opened']);
  await db.q(`UPDATE accounts SET created_at=$2, balance=$3, peak_eod=$4, days_traded=$5, last_trade_at=$6, today_date=$7, today_pnl=$8, best_day=$9, phase=$10, breached_at=$11, breach_reason=$12, passed_at=$13, closed_at=$14,
    funded_at=CASE WHEN kind='funded' THEN $2::timestamptz ELSE NULL END, payout_count=$15, paid_total=$16, last_payout_at=$17, cycle_best=$18, cycle_win_days=$19 WHERE id=$1`,
  [fsId, iso8(o.at), bal, peak, days.length, days.length || upd.openAt ? iso8(lastTs) : null, live || pause ? today : last ? last.day : null, live || pause ? -upd.fee : 0, best, phase,
    status === 'breached' ? iso8(at) : null, status === 'breached' ? why : closedWhy, status === 'passed' || o.passedAt ? iso8(o.passedAt || at) : null, closedAt ? iso8(closedAt) : null,
    P.pays.length, paid, P.pays.length ? iso8(P.pays[P.pays.length - 1].reqAt) : null, cbest, winDays]);
  if (BUFN > 25000) await flush();
  return { status: st, phase, bal, last, days: days.length, trips: days.reduce((s, d) => s + d.trips.length, 0), pays: P.pays.length };
}

// A new account (core.createAccount opens its trade account too). -> { id, uid, row, tid, A }
async function makeAccount(uid, orderId, plan, size, kind, parentId, cat, opt = {}) {
  const id = await core.createAccount(db, { userId: uid, orderId, plan, size, platform: 'FundedSky Trade', addons: opt.addons || [], kind, parentId, rs: opt.rs, fees: opt.fees, comp: opt.comp });
  const row = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); const ta = await db.one('SELECT id, kind, rules, start_balance FROM trade_accounts WHERE fs_account=$1', [id]);
  const S = ta.rules || {}; const start = Number(ta.start_balance); const L = S.lines || {};
  return { id, uid, row, tid: ta.id, tkind: ta.kind, A: { start, maxLine: Number(L.max != null ? L.max : start - Number(S.maxLoss || 0)), tLine: L.target != null ? Number(L.target) : null, dll: Number(S.dll) || 0 } };
}
// Give an account made by core (a purchase) its history: for the demo seed (server/seed.js). outcome: pass | breach | live | funded
async function history(accId, outcome, bought, opt = {}) {
  const row = await db.one('SELECT * FROM accounts WHERE id=$1', [accId]); const ta = await db.one('SELECT id, kind, rules, start_balance FROM trade_accounts WHERE fs_account=$1', [accId]); if (!row || !ta) return null;
  const S = ta.rules || {}; const start = Number(ta.start_balance); const L = S.lines || {};
  const acc = { id: accId, uid: row.user_id, row, tid: ta.id, A: { start, maxLine: Number(L.max != null ? L.max : start - Number(S.maxLoss || 0)), tLine: L.target != null ? Number(L.target) : null, dll: Number(S.dll) || 0 } };
  const cat = await core.catalog(); const F = row.kind === 'funded' ? funded(acc, cat) : null;
  const P = genPath(acc.A, outcome === 'funded' && !F ? 'live' : outcome, bought + DAY / 2, Date.now() - DAY / 2, F);
  const r = await finish(acc, P, Object.assign({ at: bought }, opt)); await flush(); return r;
}
// What genPath needs to ask the payout quote about a funded account
function funded(acc, cat) {
  const fee = Number((acc.row.fees || {}).price) || 0;
  return { rules: R.rulesFor(cat, acc.row), a: acc.row, feeCents: fee > 0 ? Math.round(fee * 100) : 0 };
}


const state = async () => ((await db.one("SELECT v FROM kv WHERE k='mock.state'")) || {}).v || null;
const putKv = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [k, JSON.stringify(v)]);
const getKv = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;

// The plan a competition account is on: Classic (else the first active evaluation plan with that size)
function compPlan(cat, size) {
  const ev = cat.plans.filter((p) => p.active !== false && p.kind !== 'funded'); const p = ev.find((x) => x.id === 'classic' && x.sizes.some((z) => z.size === size)) || ev.find((x) => x.sizes.some((z) => z.size === size)) || ev[0];
  const sz = p.sizes.some((z) => z.size === size) ? size : p.sizes.map((z) => z.size).sort((a, b) => Math.abs(a - size) - Math.abs(b - size))[0];
  return { plan: p.id, size: sz };
}
async function seed() {
  if (await state()) { console.log('[mock] already seeded'); return; }
  // mock history is written straight into trade_accounts, so it must never land on Paper Trading Engine accounts: with the engine
  // switch on (kv pte.mode staff or all) new accounts could open there, so the seed refuses to run
  const pm = await require('./pte/switch').modeOf(db);
  if (pm !== 'off') throw new Error(`mock seed refused: the Trading Engine switch is '${pm}'. Turn it off in Back Office first.`);
  const t0 = Date.now(); const now = Date.now(); const cat = await core.catalog();
  const evalPlans = cat.plans.filter((p) => p.active !== false && p.kind !== 'funded');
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

  // 3. orders, accounts, trades and payouts (Sprint, Classic and Wide at catalog sizes and prices; every account trades on FundedSky Trade)
  console.log('[mock] creating accounts and trades'); let nTrades = 0, nAcc = 0, nPay = 0; const featured = []; const RATE = { Bronze: 10, Silver: 12, Gold: 15 };
  const addonPct = (id) => Number(((cat.addons || {})[id] || {}).pct) || 0;
  for (let ui = 0; ui < users.length; ui++) {
    const u = users[ui]; const buys = rnd() < 0.36 ? 0 : wpick([[1, 78], [2, 16], [3, 6]]); let kyc = false; /* about a third sign up and never buy */
    for (let b = 0; b < buys; b++) {
      const p = wpick(evalPlans.map((x) => [x, x.id === 'classic' ? 50 : x.id === 'sprint' ? 30 : 20])); const size = wpick([[5000, 12], [10000, 18], [25000, 28], [50000, 24], [100000, 13], [200000, 5]]);
      if (!p.sizes.find((z) => z.size === size)) continue; const price = priceOf(p.id, size); const bought = Math.min(now - DAY, u.at + (b * ri(5, 40) + ri(0, 3)) * DAY + ri(1, 8) * 36e5);
      const addons = ['split90', 'feeBack'].filter((x) => rnd() < (x === 'split90' ? 0.2 : 0.3) && cat.addons && cat.addons[x]); const total = r2(price * (1 + addons.reduce((s, x) => s + addonPct(x), 0) / 100));
      const aff = refBy.get(u.id); const comm = aff ? { aff: aff.user, amt: r2(total * RATE.Bronze / 100) } : null; if (aff) aff.n++;
      const lines = [{ label: `${p.short || p.name} $${size / 1000}K`, amount: price }].concat(addons.map((x) => ({ label: cat.addons[x].name, amount: r2(price * addonPct(x) / 100) })));
      const o = await db.one(`INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,pay_method,provider,paid_at,created_at,meta)
        VALUES($1,$2,'evaluation',$3,$4,$5,0,$5,'paid','Card','mock',$6,$6,$7) RETURNING id, code`,
      [await core.ordCode(), u.id, JSON.stringify(lines), JSON.stringify([{ plan: p.id, size, platform: 'FundedSky Trade', addons, qty: 1, unit: price }]), total, new Date(bought).toISOString(), JSON.stringify(Object.assign({ mock: true, fulfilled: true }, comm ? { comm } : {}))]);
      await db.q("INSERT INTO points_log(user_id,label,delta,kind,created_at) VALUES($1,$2,$3,'earned',$4)", [u.id, 'Credits for order ' + o.code, Math.round(total * 5), new Date(bought).toISOString()]);
      await db.q('UPDATE users SET points=points+$2 WHERE id=$1', [u.id, Math.round(total * 5)]);
      // the evaluation
      const a = await makeAccount(u.id, o.id, p.id, size, 'evaluation', null, cat, { addons }); nAcc++;
      const age = (now - bought) / DAY; const outcome = age < 3 ? 'live' : wpick([['breach', 50], ['pass', 22], ['live', 28]]);
      const P = genPath(a.A, outcome, bought + DAY / 2, now - DAY / 2, null); const live = !P.res;
      const eo = { at: bought, pause: live && rnd() < 0.012, openPos: live && age > 1 && rnd() < 0.3 };
      if (P.res && P.res.fin === 'pass') { kyc = true; if (featured.length < 60 && rnd() < 0.04) featured.push('p' + a.id);
        // passed: the funded account that came from it (the passed evaluation closes when it opens, core.activateFunded)
        const fundedAt = P.res.at + ri(1, 3) * DAY;
        if (fundedAt < now - DAY) {
          const f = await makeAccount(u.id, null, p.id, size, 'funded', a.id, cat, { rs: a.row.rs, fees: a.row.fees, addons: R.carriedAddons(a.row.addons) }); nAcc++;
          const fo = wpick([['funded', 62], ['breach', 38]]); const FP = genPath(f.A, fo, fundedAt, now - DAY / 2, fo === 'funded' ? funded(f, cat) : null); const fl = !FP.res;
          const fr = await finish(f, FP, { at: fundedAt, pause: fl && rnd() < 0.015, openPos: fl && rnd() < 0.15 }); nTrades += fr.trips; nPay += fr.pays;
          for (const m of (FP.made || [])) if (featured.length < 60 && !m.recent && m.amount >= 900 && rnd() < 0.12) featured.push('o' + m.code);
          if (featured.length < 60 && rnd() < 0.05) featured.push('f' + f.id);
          eo.closeAt = fundedAt; eo.closeWhy = 'Funded account opened'; eo.passedAt = P.res.at;
        }
      }
      const r = await finish(a, P, eo); nTrades += r.trips;
    }
    if (kyc) await db.q("UPDATE users SET kyc_status='verified' WHERE id=$1", [u.id]);
    if (ui % 1000 === 999) console.log(`[mock] ${ui + 1} traders, ${nAcc} accounts, ${nTrades} trades, ${nPay} payouts`);
  }
  await flush();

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
  const joinComp = async (c, list, from, to, closed) => { let n = 0; const p = compPlan(cat, c.size);
    for (const u of list) { const a = await makeAccount(u.id, null, p.plan, p.size, 'evaluation', null, cat, { comp: c.id }); nAcc++;
      await db.q("UPDATE users SET settings = jsonb_set(jsonb_set(settings, '{comps}', COALESCE(settings->'comps','{}'::jsonb) || jsonb_build_object($2::text, true)), '{compsAt}', COALESCE(settings->'compsAt','{}'::jsonb) || jsonb_build_object($2::text, to_jsonb($3::text))) WHERE id=$1", [u.id, c.id, new Date(from - ri(1, 6) * DAY).toISOString()]);
      // about one in ten registered and never traded
      const P = rnd() < 0.1 ? { days: [], bal: a.A.start, res: null, pays: [] } : genPath(a.A, wpick([['live', 78], ['breach', 22]]), from, to, null);
      const r = await finish(a, P, { at: from, closeAt: closed && !P.res ? to : undefined, closeWhy: 'Competition ended', openPos: !closed && P.days.length && rnd() < 0.2 }); nTrades += r.trips; n++; }
    await flush(); return n; };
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
  R.mock = { traders: U.length, accounts: acc.length, tradeAccounts: 0, affiliates: mockAff.length, orders: orderCodes.length, payouts: payoutCodes.length };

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
  // FundedSky Trade: the trade accounts of mock traders and everything under them (fills, positions, days, funding, orders, events)
  const tacc = (await c.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1) OR fs_account = ANY($2) ORDER BY id FOR UPDATE', [U, acc])).map((r) => r.id);
  R.mock.tradeAccounts = tacc.length;
  // Trading Engine accounts of mock traders: our rows go, the engine keeps its own; staff close them there
  const ptx = (await c.all("SELECT fs_account FROM trade_accounts WHERE id = ANY($1::bigint[]) AND engine='pte'", [tacc])).map((r) => r.fs_account);
  if (ptx.length) flag('owner', `${ptx.length} mock account(s) were on the Trading Engine. Their rows here were removed; close them on the engine too.`, ptx);
  for (const f of fks.filter((x) => x.p === 'trade_accounts' && x.t !== 'trade_accounts')) del(f.t, (await c.q(`DELETE FROM ${f.t} WHERE ${f.col} = ANY($1::bigint[])`, [tacc])).rowCount);
  del('trade_accounts', (await c.q('DELETE FROM trade_accounts WHERE id = ANY($1::bigint[])', [tacc])).rowCount);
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
    [U, acc.concat(payoutCodes, orderCodes, tids, tacc.map((x) => 'T' + x)), ids, userActs, ticketIds])).rowCount);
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
  // the nightly reconcile report can name mock accounts; the next nightly run writes a fresh one
  del('kv trade.reconcile.report', (await c.q("DELETE FROM kv WHERE k='trade.reconcile.report'")).rowCount);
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
  L.push(`  mock: ${R.mock.traders} traders, ${R.mock.accounts} accounts (${R.mock.tradeAccounts || 0} trade accounts), ${R.mock.orders} orders, ${R.mock.payouts} payouts, ${R.mock.affiliates} affiliates`);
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

module.exports = { run, seed, wipe, repair, history, DOMAIN, LIKE, MOCK_WHERE, wipeText };
