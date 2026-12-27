/* SAMPLE trading history for the mock's accounts: about four weeks of closed trades each, with fills, orders and funding, all
   from the seeded generator (same seed, same history). Every fill price is a price of the market's candle history at its time.

   The history is built to END at the account's figures, never the other way round: the caller gives the balance the account
   had at checkpoints, and the balance it gets is exactly start + realized PnL - fees + funding.

   Plan first (which days, how many trades, what each should win or lose), then find for each trade a time and a market whose
   real move gives that result at a believable size; the direction is chosen to make it a win or a loss. The last trade of each
   part takes up the rounding. A plan that would have broken a rule on the way is thrown away and drawn again. */

import { makeRng } from './rng.js';
import { roundTo } from '../adapter.js';

const DAY = 86400000;
const HOUR = 3600000;
const MIN = 60000;
const TRIES = 12;
const MARKET_MIX = [['BTC-USD', 0.4], ['ETH-USD', 0.26], ['SOL-USD', 0.18], ['XRP-USD', 0.05], ['HYPE-USD', 0.05], ['DOGE-USD', 0.03], ['GOLD-USD', 0.03]];

const dayStart = (ms) => Math.floor(ms / DAY) * DAY;

function pickMarket(rng) {
  let u = rng.uniform();
  for (const [id, w] of MARKET_MIX) { u -= w; if (u <= 0) return id; }
  return MARKET_MIX[0][0];
}

/* Daily results for [fromDay .. toDay]: [{ day, nets: [] }] that add up to target, or null when this draw does not fit. */
function plan(rng, cfg, fromDay, toDay, start, target) {
  const R = cfg.start * cfg.risk;
  const days = [];
  for (let d = fromDay; d <= toDay; d += DAY) {
    const weekend = [0, 6].includes(new Date(d).getUTCDay());
    if (rng.uniform() < (weekend ? 0.6 : 0.2)) continue;
    const u = rng.uniform();
    const n = u < 0.28 ? 1 : u < 0.56 ? 2 : u < 0.76 ? 3 : u < 0.88 ? 4 : u < 0.96 ? 5 : 6;
    const nets = [];
    for (let i = 0; i < n; i++) nets.push(rng.uniform() < cfg.winRate ? R * (0.4 + 2 * rng.uniform() * rng.uniform() + 0.6 * rng.uniform()) : -R * (0.35 + 0.95 * rng.uniform()));
    days.push({ day: d, nets });
  }
  if (!days.length) return null;
  /* a part that must end on a win (the trade that reaches the Profit Target) */
  if (cfg.lastWin) { const l = days[days.length - 1].nets; l[l.length - 1] = Math.max(Math.abs(l[l.length - 1]), R * 1.6); }
  const all = days.flatMap((x) => x.nets);
  const won = all.filter((x) => x > 0).reduce((a, x) => a + x, 0);
  const lost = all.filter((x) => x < 0).reduce((a, x) => a + x, 0);
  const rate = all.filter((x) => x > 0).length / all.length;
  if (rate < 0.45 || rate > 0.6) return null;
  const up = target >= won + lost;
  const k = up ? (target - lost) / won : (target - won) / lost;
  if (!(k >= 0.55 && k <= 1.9)) return null;
  let bal = start;
  for (const x of days) {
    const open = bal;
    x.nets = x.nets.map((v) => ((v > 0) === up ? v * k : v));
    for (const v of x.nets) {
      bal += v;
      if (cfg.dailyLoss && open - bal > cfg.dailyLoss * 0.65) return null;
      if (cfg.min && bal < cfg.min) return null;
      if (cfg.max && bal > cfg.max && !(cfg.lastWin && x === days[days.length - 1] && v === x.nets[x.nets.length - 1])) return null;
    }
  }
  return days;
}

/* One closed trade worth `net` after fees and funding, ending in [from, to]. exact: the exit price is solved so the result is
   to the cent. Returns { net, events } or null. */
function trade(env, rng, net, from, to, opts = {}) {
  const { feed, cfg, busy, now } = env;
  const breach = opts.kind === 'breach';
  let best = null;
  for (let n = 0; n < (opts.exact ? 400 : 60); n++) {
    const id = breach ? ['BTC-USD', 'ETH-USD', 'SOL-USD'][n % 3] : opts.exact && n < 250 ? (n % 2 ? 'BTC-USD' : 'ETH-USD') : pickMarket(rng);
    const m = feed.market(id);
    const exitAt = opts.exitAt || Math.round(from + rng.uniform() * Math.max(0, to - from));
    let hold = Math.round((12 + (breach ? 148 : 348) * Math.pow(rng.uniform(), 1.7)) * MIN);
    if (opts.notBefore != null) hold = Math.min(hold, Math.max(5 * MIN, exitAt - opts.notBefore));
    const entryAt = exitAt - hold;
    if ((busy.get(id) || []).some(([a, b]) => entryAt <= b && exitAt >= a)) continue;
    const inBar = feed.priceAt(id, entryAt);
    const outBar = feed.priceAt(id, exitAt);
    const e = inBar.close;
    let x = outBar.close;
    const move = (x - e) / e;
    /* a win needs a move that clearly beats the fees */
    if (Math.abs(move) < (net > 0 ? 0.002 : 0.0004)) continue;
    const d = (net > 0 ? 1 : -1) * Math.sign(move);
    const maker = rng.uniform() < 0.3;
    const u = rng.uniform();
    const kind = opts.kind || (net > 0 ? (u < 0.45 ? 'take-profit' : 'order') : (u < 0.55 ? 'stop-loss' : 'order'));
    const makerOut = kind === 'order' && net > 0 && rng.uniform() < 0.3;
    const fe = maker ? m.makerFee : m.takerFee;
    const fx = makerOut ? m.makerFee : m.takerFee;
    const rate = feed.state(id).funding;
    const hours = [];
    let per = 0;
    for (let h = Math.ceil((entryAt + 1) / HOUR) * HOUR; h <= exitAt; h += HOUR) {
      const pay = -d * feed.priceAt(id, h).close * rate;
      hours.push([h, pay]);
      per += pay;
    }
    const unit = d * (x - e) - e * fe - x * fx + per;
    if (net * unit <= 0) continue;
    let size = roundTo(net / unit, m.sizeStep);
    const lo = cfg.start * 0.04;
    const hi = cfg.start * (breach ? 4.5 : cfg.maxNotional);
    const fits = size * e >= lo && size * e <= hi;
    size = roundTo(Math.max(lo, Math.min(hi, size * e)) / e, m.sizeStep);
    if (!(size > 0)) continue;
    if (opts.exact) {
      x = roundTo((net / size + d * e + e * fe - per) / (d - fx), m.tick / 100);
      if (x < outBar.low || x > outBar.high) continue;
    }
    /* the breaching trade: the floor is first reached at its close, never on the way */
    if (breach && !opts.loose && dipped(feed, id, d * size, e, entryAt, exitAt, d * size * (x - e))) continue;
    const got = size * (d * (x - e) - e * fe - x * fx + per);
    const c = { id, m, d, size, e, x, entryAt, exitAt, maker, makerOut, kind, fe, fx, rate, hours, got, miss: Math.abs(got - net) };
    if (!best || c.miss < best.miss) best = c;
    if (fits) break;
  }
  if (!best) return null;
  const { id, d, size, e, x, entryAt, exitAt, maker, makerOut, kind, fe, fx, rate, hours } = best;
  if (!busy.has(id)) busy.set(id, []);
  busy.get(id).push([entryAt, exitAt]);
  const side = d > 0 ? 'buy' : 'sell';
  const out = d > 0 ? 'sell' : 'buy';
  const dirName = d > 0 ? 'Long' : 'Short';
  const realized = size * d * (x - e);
  const leverage = leverageFor(best.m, size * e / cfg.start, rng.uniform());
  const triggered = kind === 'take-profit' || kind === 'stop-loss';
  const events = [
    { time: entryAt, order: { market: id, side, type: maker ? 'limit' : 'market', size, price: maker ? e : null, avgFillPrice: e, createdAt: maker ? entryAt - Math.round(2 + rng.uniform() * 20) * MIN : entryAt, updatedAt: entryAt }, fill: { market: id, side, price: e, size, fee: size * e * fe, liquidity: maker ? 'maker' : 'taker', direction: 'Open ' + dirName, time: entryAt } },
    { time: exitAt, order: { market: id, side: out, type: triggered ? kind : makerOut ? 'limit' : 'market', size, price: makerOut ? x : null, triggerPrice: triggered ? x : null, triggered, reduceOnly: true, avgFillPrice: x, createdAt: triggered ? entryAt : exitAt, updatedAt: exitAt }, fill: { market: id, side: out, price: x, size, fee: size * x * fx, liquidity: makerOut ? 'maker' : 'taker', kind, realizedPnl: realized, entryPrice: e, closedSize: size, leverage, direction: 'Close ' + dirName, time: exitAt } }
  ];
  for (const [h, pay] of hours) events.push({ time: h, funding: { market: id, rate, positionSize: size, side: d > 0 ? 'long' : 'short', payment: size * pay, time: h } });
  return { net: realized - size * e * fe - size * x * fx + hours.reduce((a, h) => a + size * h[1], 0), events, at: now };
}

/* Was the open result at some time before the close already as bad as at the close? Looked at every five minutes. */
function dipped(feed, id, qty, entry, from, to, atClose) {
  for (let t = from + 5 * MIN; t < to; t += 5 * MIN) if (qty * (feed.priceAt(id, t).close - entry) <= atClose * 0.97) return true;
  return false;
}

/* A leverage the market allows that covers the trade's size (notional as a share of the start balance). */
function leverageFor(m, share, u) {
  const list = [2, 3, 5, 10].filter((l) => l <= m.maxLeverage && l >= share);
  return list.length ? list[Math.floor(u * list.length)] : m.maxLeverage;
}

/* Places a planned part. windowOf(day) is when its trades may close. The last trade is exact. */
function place(env, rng, days, target, windowOf) {
  const events = [];
  const total = days.reduce((a, x) => a + x.nets.length, 0);
  let done = 0;
  let k = 0;
  let carry = 0;
  for (const x of days) {
    const [from, to, strict] = windowOf(x.day);
    const slot = (to - from) / x.nets.length;
    for (let i = 0; i < x.nets.length; i++) {
      k++;
      const last = k === total;
      const want = last ? target - done : x.nets[i] + carry;
      const a = from + slot * i;
      const t = trade(env, rng, want, a + Math.min(slot * 0.4, 30 * MIN), a + slot - MIN, { exact: last, notBefore: strict ? a : null });
      if (!t) { carry += x.nets[i]; continue; }
      carry = want - t.net;
      done += t.net;
      events.push(...t.events);
    }
  }
  return { events, done };
}

export const netOf = (e) => (e.fill ? (e.fill.realizedPnl || 0) - e.fill.fee : 0) + (e.funding ? e.funding.payment : 0);

/* The open positions' own records: the opening order and fill, and the funding paid every hour since. */
function openRecords(feed, open, now) {
  const events = [];
  const paid = new Map();
  for (const p of open) {
    const m = feed.market(p.market);
    const d = p.side === 'long' ? 1 : -1;
    const side = d > 0 ? 'buy' : 'sell';
    const maker = !!p.limit;
    events.push({ time: p.openedAt, order: { market: p.market, side, type: maker ? 'limit' : 'market', size: p.size, price: maker ? p.entry : null, avgFillPrice: p.entry, createdAt: maker ? p.openedAt - HOUR : p.openedAt, updatedAt: p.openedAt }, fill: { market: p.market, side, price: p.entry, size: p.size, fee: p.size * p.entry * (maker ? m.makerFee : m.takerFee), liquidity: maker ? 'maker' : 'taker', direction: d > 0 ? 'Open Long' : 'Open Short', time: p.openedAt } });
    const rate = feed.state(p.market).funding;
    let sum = 0;
    for (let h = Math.ceil((p.openedAt + 1) / HOUR) * HOUR; h <= now; h += HOUR) {
      const payment = -d * p.size * feed.priceAt(p.market, h).close * rate;
      sum += payment;
      events.push({ time: h, funding: { market: p.market, rate, positionSize: p.size, side: p.side, payment, time: h } });
    }
    paid.set(p.market, sum);
  }
  return { events, paid };
}

/* Closed trades given by the caller (prices, size and times), with the funding paid while they were open. */
function fixedRecords(feed, list) {
  const events = [];
  for (const p of list) {
    const m = feed.market(p.market);
    const d = p.side === 'long' ? 1 : -1;
    const side = d > 0 ? 'buy' : 'sell';
    const out = d > 0 ? 'sell' : 'buy';
    const dirName = d > 0 ? 'Long' : 'Short';
    events.push({ time: p.openedAt, order: { market: p.market, side, type: 'market', size: p.size, price: null, avgFillPrice: p.entry, createdAt: p.openedAt, updatedAt: p.openedAt }, fill: { market: p.market, side, price: p.entry, size: p.size, fee: p.size * p.entry * m.takerFee, liquidity: 'taker', direction: 'Open ' + dirName, time: p.openedAt } });
    events.push({ time: p.closedAt, order: { market: p.market, side: out, type: 'limit', size: p.size, price: p.exit, reduceOnly: true, avgFillPrice: p.exit, createdAt: p.openedAt + HOUR, updatedAt: p.closedAt }, fill: { market: p.market, side: out, price: p.exit, size: p.size, fee: p.size * p.exit * m.makerFee, liquidity: 'maker', realizedPnl: p.size * d * (p.exit - p.entry), entryPrice: p.entry, closedSize: p.size, leverage: p.leverage, direction: 'Close ' + dirName, time: p.closedAt } });
    const rate = feed.state(p.market).funding;
    for (let h = Math.ceil((p.openedAt + 1) / HOUR) * HOUR; h <= p.closedAt; h += HOUR) events.push({ time: h, funding: { market: p.market, rate, positionSize: p.size, side: p.side, payment: -d * p.size * feed.priceAt(p.market, h).close * rate, time: h } });
  }
  return events;
}

/* cfg: { start, days (history length), winRate, risk (of start, per trade), maxNotional (× start), dailyLoss, min, max,
          end (balance to finish on), dayStartBalance (balance at 00:00 UTC today), today (nets of today's closed trades),
          lastDay (ms, last day with closed trades; default yesterday), final ({ at, before }: one last trade closing at `at`
          that takes the balance from `before` to end, kind 'breach'), open (positions), fixed (closed trades), lastWin }
   Returns { events, fundingPaid: Map }. */
export function buildHistory(feed, id, cfg, now) {
  const open = openRecords(feed, cfg.open || [], now);
  const today = dayStart(now);
  const given = open.events.concat(fixedRecords(feed, cfg.fixed || []));
  const lastDay = cfg.lastDay != null ? dayStart(cfg.lastDay) : today - DAY;
  const givenNet = (from, to) => given.reduce((a, e) => a + (e.time >= from && e.time < to ? netOf(e) : 0), 0);
  const split = cfg.dayStartBalance != null ? cfg.dayStartBalance : null;
  const pastEnd = cfg.final ? cfg.final.before : split != null ? split : cfg.end;
  const pastTarget = pastEnd - cfg.start - givenNet(0, split != null ? today : Infinity);
  let fallback = null;
  for (let n = 0; n < TRIES * 40; n++) {
    const rng = makeRng(feed.seed + ':acct:' + id + ':' + n);
    const days = plan(rng, cfg, lastDay - (cfg.days - 1) * DAY, lastDay, cfg.start, pastTarget);
    if (!days) continue;
    const busy = new Map();
    for (const p of cfg.open || []) busy.set(p.market, [[p.openedAt, now]]);
    for (const p of cfg.fixed || []) busy.set(p.market, (busy.get(p.market) || []).concat([[p.openedAt, p.closedAt]]));
    const env = { feed, cfg, busy, now };
    const past = place(env, rng, days, pastTarget, (d) => [d + 10 * MIN, d + DAY - 2 * MIN, true]);
    let events = past.events.concat(given);
    if (cfg.final) {
      const t = trade(env, rng, cfg.end - cfg.start - past.done - givenNet(0, Infinity), cfg.final.at, cfg.final.at, { exact: true, exitAt: cfg.final.at, kind: 'breach', notBefore: dayStart(cfg.final.at), loose: n >= TRIES });
      if (!t) continue;
      events = events.concat(t.events);
    } else if (split != null) {
      const target = cfg.end - split - givenNet(today, Infinity);
      const nets = cfg.today.slice();
      const won = nets.filter((x) => x > 0).reduce((a, x) => a + x, 0);
      const lost = nets.filter((x) => x < 0).reduce((a, x) => a + x, 0);
      const k = (target - won) / lost;
      const part = place(env, rng, [{ day: today, nets: nets.map((x) => (x < 0 ? x * k : x)) }], target, () => [Math.min(today + MIN, now - 4 * MIN), now - 2 * MIN, false]);
      events = events.concat(part.events);
    }
    const off = Math.abs(cfg.start + events.reduce((a, e) => a + netOf(e), 0) - cfg.end);
    const ok = off < 0.005 && kept(feed, cfg, events);
    if (ok) return { events, fundingPaid: open.paid };
    if (!fallback || off < fallback.off) fallback = { off, events };
    if (n >= TRIES && fallback) break;
  }
  return { events: fallback ? fallback.events : given, fundingPaid: open.paid };
}

/* Replays the history with open trades valued along the way: no rule was broken before the account's last event. */
function kept(feed, cfg, events) {
  const curve = replay(feed, cfg.start, events, null);
  let day = null;
  let top = 0;
  let peak = cfg.start;
  for (let i = 0; i < curve.length; i++) {
    const [t, equity, balance] = curve[i];
    if (cfg.final && t >= cfg.final.at) break;
    if (dayStart(t) !== day) { day = dayStart(t); top = Math.max(equity, balance); }
    peak = Math.max(peak, balance);
    if (cfg.dailyLoss && top - equity >= cfg.dailyLoss * 0.9) return false;
    if (cfg.maxLoss && equity <= (cfg.trailing ? Math.min(cfg.start, peak - cfg.maxLoss) : cfg.start - cfg.maxLoss)) return false;
  }
  return true;
}

/* [[ms, equity, balance], …] from fills and funding, oldest first: hourly, plus every record. until = last hour drawn. */
function replay(feed, start, events, until) {
  const list = events.filter((e) => e.fill || e.funding).sort((a, b) => a.time - b.time);
  if (!list.length) return [];
  const end = until != null ? until : list[list.length - 1].time;
  const times = new Set(list.map((e) => e.time));
  for (let t = Math.floor(list[0].time / HOUR) * HOUR; t <= end; t += HOUR) times.add(t);
  const pos = new Map();
  const out = [];
  let bal = start;
  let i = 0;
  for (const t of [...times].sort((a, b) => a - b)) {
    for (; i < list.length && list[i].time <= t; i++) {
      bal += netOf(list[i]);
      const f = list[i].fill;
      if (!f) continue;
      const m = feed.market(f.market);
      const d = f.side === 'buy' ? 1 : -1;
      const p = pos.get(f.market) || { qty: 0, entry: 0 };
      if (!p.qty || Math.sign(p.qty) === d) {
        p.entry = (Math.abs(p.qty) * p.entry + f.size * f.price) / (Math.abs(p.qty) + f.size);
        p.qty += d * f.size;
      } else {
        const rest = f.size - Math.abs(p.qty);
        p.qty += d * f.size;
        if (rest > m.sizeStep / 2) p.entry = f.price;
      }
      if (Math.abs(p.qty) < m.sizeStep / 2) pos.delete(f.market); else pos.set(f.market, p);
    }
    let upnl = 0;
    if (pos.size) for (const [market, p] of pos) upnl += p.qty * (feed.priceAt(market, t).close - p.entry);
    out.push([t, bal + upnl, bal]);
  }
  return out;
}

/* The account's equity over time, from its own records; the last point is the live account. */
export function equityHistory(ledger, feed, now, accountId) {
  const acc = ledger.raw(accountId);
  if (!acc) return [];
  const t = now();
  const events = acc.fills.map((f) => ({ time: f.time, fill: f })).concat(acc.funding.map((u) => ({ time: u.time, funding: u })));
  const out = replay(feed, acc.startBalance, events, t - 1);
  if (!out.length) return [[t - DAY, acc.startBalance, acc.startBalance], [t, ledger.values(accountId).equity, acc.balance]];
  return [[out[0][0] - HOUR, acc.startBalance, acc.startBalance]].concat(out.filter((p) => p[0] < t), [[t, ledger.values(accountId).equity, acc.balance]]);
}
