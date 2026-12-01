// Card-testing defences for buying: rate limits on making and paying orders, and caps on declined cards.
// Counters are kept in the database (rate_counts, one fixed-window counter per key), so a restart or a second app instance never
// hands out fresh limits. Old counters are pruned by automations.
const db = require('./db');
const { clean } = require('./util');
const I = require('./integrations');

const off = () => process.env.QA_NO_LIMIT === '1' && process.env.NODE_ENV !== 'production';
const ipOf = (req) => String((req && req.ip) || '').replace(/^::ffff:/, '');
// Adds one to a counter and returns { n, left } (the count in the current window and the seconds until it ends)
async function bump(k, secs) {
  return db.one(`INSERT INTO rate_counts(k,n,until) VALUES($1, 1, now() + ($2 || ' seconds')::interval)
    ON CONFLICT (k) DO UPDATE SET n = CASE WHEN rate_counts.until <= now() THEN 1 ELSE rate_counts.n + 1 END,
      until = CASE WHEN rate_counts.until <= now() THEN EXCLUDED.until ELSE rate_counts.until END
    RETURNING n, GREATEST(0, EXTRACT(EPOCH FROM (until - now())))::int AS left`, [k, String(secs)]);
}
async function peek(k) { return db.one('SELECT n, GREATEST(0, EXTRACT(EPOCH FROM (until - now())))::int AS left FROM rate_counts WHERE k=$1 AND until > now()', [k]); }
const wait = (secs) => { const m = Math.max(1, Math.ceil(secs / 60)); return m >= 60 ? `${Math.ceil(m / 60)} hour${Math.ceil(m / 60) === 1 ? '' : 's'}` : `${m} minute${m === 1 ? '' : 's'}`; };
const refuse = (res, msg) => res.status(429).json({ error: msg });

// Requests per window: [who, max, seconds]. who: ip (the visitor's address), u (the signed-in trader), o (the order in the address)
const LIMITS = {
  order: [['ip', 60, 3600], ['u', 30, 3600]],
  pay: [['ip', 60, 3600], ['u', 30, 3600], ['o', 15, 3600]],
  packs: [['ip', 300, 3600], ['u', 150, 3600]],
};
// Express middleware for a trader route (req.user is set by then)
// Stripe's confirm step on /pay (paymentIntent in the body) is never limited: it records a charge the bank already approved, and
// a 429 there would leave a paid order the page cannot finish
const limit = (kind) => (req, res, next) => {
  if (off() || (kind === 'pay' && req.body && req.body.paymentIntent)) return next();
  const code = clean(req.params.code || '', 30);
  const keys = LIMITS[kind].map(([who, max, secs]) => [`rl:${kind}:${who}:${who === 'ip' ? ipOf(req) : who === 'u' ? req.user.id : req.user.id + ':' + code}`, max, secs]);
  Promise.all(keys.map(([k, , secs]) => bump(k, secs))).then((got) => {
    const over = got.map((g, i) => (g.n > keys[i][1] ? g.left : -1)).filter((x) => x >= 0);
    if (!over.length) return next();
    console.warn(`[rate limit] ${kind} user=${req.user.id}`);
    refuse(res, `Too many checkout attempts in a short time. Wait ${wait(Math.max(...over))} and try again, or contact support.`);
  }).catch(next);
};

// Declined cards: [who, cap, seconds]. Reaching a cap refuses new card payments for the rest of the window and alerts staff once.
const CAPS = [['o', 3, 86400], ['u', 5, 3600], ['ip', 10, 3600]];
const decKey = (who, o, ip) => (who === 'o' ? 'dec:o:' + o.code : who === 'u' ? 'dec:u:' + o.user_id : 'dec:ip:' + ip);
const capMsg = (who, left) => (who === 'o'
  ? `This order had too many declined payments, so card payments on it are paused for ${wait(left)}. Contact support if you need help.`
  : `Too many declined payments in a short time. For your security, card payments are paused for ${wait(left)}. Contact support if you need help.`);
// Before a card is charged (POST /orders/:code/pay). Stripe's step 2 (paymentIntent in the body) only records a payment the bank
// already approved, so it is never refused here. The visitor's address is saved on the order (meta.payIp), so a decline the
// processor reports later by webhook counts against the same address.
async function payGate(req, res, next) {
  try {
    if (off() || (req.body && req.body.paymentIntent)) return next();
    const ip = ipOf(req); const o = await db.one("UPDATE orders SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('payIp', $3::text) WHERE code=$1 AND user_id=$2 AND status='pending' RETURNING code, user_id", [clean(req.params.code, 30), req.user.id, ip]);
    if (!o) return next(); // not found, paid or cancelled: payOrder gives the right answer
    for (const [who, cap] of CAPS) { if (who === 'ip' && !ip) continue; const c = await peek(decKey(who, o, ip)); if (c && c.n >= cap) { console.warn(`[decline cap] refused ${who} order=${o.code} user=${o.user_id}`); return refuse(res, capMsg(who, c.left)); } }
    next();
  } catch (e) { next(e); }
}
// A card was declined (payments.declined). eventId: the processor's id for this decline, so a repeated webhook counts once.
// Returns the caps this decline reached ([] when none).
async function countDecline(o, eventId) {
  if (eventId && (await bump('decseen:' + eventId, 7 * 86400)).n > 1) return [];
  const ip = String((o.meta && o.meta.payIp) || ''); const hit = [];
  for (const [who, cap, secs] of CAPS) { if (who === 'ip' && !ip) continue; const c = await bump(decKey(who, o, ip), secs); if (c.n === cap) hit.push(who); }
  if (hit.length) {
    const u = await db.one('SELECT tid, email FROM users WHERE id=$1', [o.user_id]).catch(() => null);
    const what = hit.map((w) => ({ o: `3 declines on order ${o.code}`, u: '5 declines by this trader in an hour', ip: `10 declines from ${ip} in an hour` }[w])).join('; ');
    I.alert('decline', `:no_entry: Possible card testing: ${what} (${u ? u.email : 'user ' + o.user_id}). Card payments are paused for them.`, { order: o.code, caps: hit, ip: ip || null, user: u ? { id: u.tid, email: u.email } : null });
    await require('./core').audit(null, 'payment.decline_cap', o.code, { caps: hit, ip: ip || null, user: o.user_id }).catch(() => {});
  }
  return hit;
}
module.exports = { limit, payGate, countDecline, bump, peek, CAPS, LIMITS };
