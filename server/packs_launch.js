// Packs launch lineup (owner, Dec 23 2026). The parts of packs that are new at launch, kept out of packs.js so they read on their own:
//
// - Pools: a card lists the sources it can be drawn from (card.src): 'earned' (checkout rewards, staff grants, trade-ups of earned
//   cards) and 'shop' (packs bought with credits). Cards that change what a funded account pays out are earned only (cardFields).
// - Caps: card.monthCap (all traders, UTC calendar month) and card.personCap (one person across their sign-ups, identity.personIds,
//   UTC month). A capped card is left out of the draw, so the draw falls to another card of the rarity, then the next rarity down
//   (packs.drawOne). Pack openings that can meet a cap take one advisory lock, so two openings cannot both take the last one.
// - Status cards (fx.t 'status'): $0 cosmetics with a slot (cardBack, badge, frame, role, foil). Owned and equipped (users.settings.equip),
//   never used or traded up. A 'role' card records a Discord role entitlement (no Discord sync yet: entitlements in traderData).
// - Sets: collecting every active card of a set shows its badge (derived from the collection, so a refund that takes a card back takes
//   the badge back too). The first completion is noted once (points_log ref 'set:<id>').
// - Trade-up: cfg.tradeUp.n spare cards of one rarity (copies beyond the first: one of every card is always kept) for one random card
//   of the next rarity's normal pool (a status card can come out), up to cfg.tradeUp.top. The cards traded
//   in get status 'traded' and traded_to; the new card keeps from_cards. A refund follows these links (chase) to take back what an
//   order's cards became, and gives back the other cards traded in with them.
// - Comeback Pass (fx.t 'comeback'): used on a failed evaluation, it saves a code for 50% off one evaluation of the same plan and size
//   (the plan id carries the route, 1-Step or 2-Step), valid until 7 days after the failure. For any evaluation bought on a paid order,
//   sale prices, bundles, promo codes and discount cards included (owner, Dec 23 2026); never a free, competition or Comeback account,
//   nor the one account of an order a free-account or Comeback code paid for (paidBy). At most cfg.comeback.perPerson per
//   person in cfg.comeback.perDays days, and only with a verified identity. At checkout it is priced by core.priceCart (cardTake, kind
//   'comeback'), so the plan floor and the 50% total ceiling hold. The account bought with it is marked perks.comeback (onFulfil).
// - Priority Payout (fx.t 'priority'): one payout gets a review target (payouts.priority_due, 24 hours), shown to staff and the trader.
//   Not on a first payout. It changes no hold, check or approval: it is a sort and a target only.
// - Value caps: a split card stops adding once it has added card.valueCap dollars to payouts (perks.splitCap, counted when a payout is
//   paid, onPayoutPaid), and Fast Track lets a first payout through on its eased rules for at most card.valueCap (perks.fastTrack.cap).
//   The quote applies both (rules.cardCaps); requestPayout records what the split card added (payouts.perks.split).
// - migrate(): the one-time update of the saved config (kv migr.packslaunch.v1). migrateWords(): the old "full price" Comeback
//   wording in a saved config, once (kv migr.comebackwords.v1).
const crypto = require('crypto');
const db = require('./db');
const { bad, clean, round2 } = require('./util');

const P = () => require('./packs');
const SOURCES = ['earned', 'shop'];
const SLOTS = ['cardBack', 'badge', 'frame', 'role', 'foil'];
const SLOT_WORDS = { cardBack: 'Card Back', badge: 'Profile Badge', frame: 'Leaderboard Frame', role: 'Discord Role', foil: 'Foil Card' };
// Effects that change what a funded account pays out: never in the shop pool (owner and legal review, Dec 23 2026). freeAddon too:
// a free 90% Split or Fee Back add-on changes the payout (Terms 4.3, Dec 26 2026)
const MONEY_FX = ['split', 'balance', 'fastTrack', 'freeAddon'];
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const whole = (v, d = 0) => Math.max(0, Math.round(num(v, d)));
const fmt = (n) => Number(n).toLocaleString('en-US');
const usd = (v) => '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
const isStatus = (fx) => !!fx && fx.t === 'status';
// The pool a pack draws from: bought with credits is the shop, everything else (checkout, grant) is earned
const packSrc = (source) => (source === 'bought' ? 'shop' : 'earned');

// ---------- config ----------
// The launch fields of one card: what was saved (x), else the built-in card's (d), else the default for its effect
function cardFields(x, d, fx) {
  d = d || {}; const out = {};
  const s = Array.isArray(x.src) ? x.src : Array.isArray(d.src) ? d.src : MONEY_FX.includes(fx && fx.t) ? ['earned'] : SOURCES;
  out.src = SOURCES.filter((k) => s.includes(k));
  if (MONEY_FX.includes(fx && fx.t)) out.src = out.src.filter((k) => k !== 'shop');
  out.monthCap = whole(x.monthCap != null ? x.monthCap : d.monthCap);
  out.personCap = whole(x.personCap != null ? x.personCap : d.personCap);
  const vc = x.valueCap != null ? x.valueCap : d.valueCap; out.valueCap = ['split', 'fastTrack'].includes(fx && fx.t) ? Math.max(0, round2(num(vc))) : 0;
  out.set = clean(x.set != null ? x.set : d.set || '', 30);
  if (isStatus(fx)) { out.cost = 0; }
  return out;
}
function normalizeLaunch(c, v) {
  const D = P().DEF;
  const cb = Object.assign({}, D.comeback, v.comeback && typeof v.comeback === 'object' ? v.comeback : {});
  c.comeback = { perPerson: Math.max(1, whole(cb.perPerson, 1)), perDays: Math.max(1, whole(cb.perDays, 30)), kyc: cb.kyc !== false };
  const tu = Object.assign({}, D.tradeUp, v.tradeUp && typeof v.tradeUp === 'object' ? v.tradeUp : {});
  c.tradeUp = { on: tu.on !== false, n: Math.min(10, Math.max(2, whole(tu.n, 5))), top: ['Uncommon', 'Rare', 'Epic'].includes(tu.top) ? tu.top : 'Epic' };
  const sets = Array.isArray(v.sets) ? v.sets : D.sets; const ids = new Set();
  c.sets = sets.filter((x) => x && x.id && !ids.has(x.id) && ids.add(x.id)).map((x) => ({ id: clean(x.id, 30), name: clean(x.name || x.id, 60), badge: clean(x.badge || (x.name || x.id) + ' Collector', 60), on: x.on !== false }));
  // a card's set must exist
  c.cards.forEach((x) => { if (x.set && !c.sets.some((t) => t.id === x.set)) x.set = ''; });
  return c;
}
// Checked with the rest of the pack settings (packs.checkInput): the launch fields as they were sent
function checkLaunch(v, N) {
  const whole0 = (x) => Number.isInteger(N(x)) && N(x) >= 0;
  (Array.isArray(v.cards) ? v.cards : []).forEach((c) => { if (!c || typeof c !== 'object') return; const nm = clean(c.name || c.id, 60); const fx = c.fx || {};
    if (c.src !== undefined) { if (!Array.isArray(c.src) || c.src.some((k) => !SOURCES.includes(k))) bad(`${nm}: pick where it can be drawn from (earned packs, shop packs or both).`);
      if (MONEY_FX.includes(fx.t) && c.src.includes('shop')) bad(`${nm} changes what a funded account pays out, so it can only be in earned packs, never in packs bought with credits.`); }
    if (c.monthCap !== undefined && !whole0(c.monthCap)) bad(`${nm}: the monthly limit must be a whole number, 0 for no limit.`);
    if (c.personCap !== undefined && !whole0(c.personCap)) bad(`${nm}: the limit per person must be a whole number, 0 for no limit.`);
    if (c.valueCap !== undefined && c.valueCap !== null) { if (!(N(c.valueCap) >= 0 && N(c.valueCap) <= 100000)) bad(`${nm}: the value limit must be from $0 to $100,000.`);
      if (fx.t === 'fastTrack' && N(c.valueCap) > 0 && N(c.valueCap) < 50) bad(`${nm}: the Fast Track limit must be at least the $50 minimum payout, or 0 for no limit.`); }
    if (fx.t === 'status' && !SLOTS.includes(fx.slot)) bad(`${nm}: pick the slot this status item fills.`);
    if (fx.t === 'status' && c.on !== undefined && c.on !== 'status') bad(`${nm}: a status item is owned and equipped, never used on an account. Pick the effect again.`);
    if (fx.t === 'priority' && !(Number.isInteger(N(fx.hours)) && N(fx.hours) >= 1 && N(fx.hours) <= 168)) bad(`${nm}: the review target must be from 1 to 168 hours.`);
    if (fx.t === 'priority' && c.on !== undefined && c.on !== 'funded') bad(`${nm}: Priority Payout works on a funded account. Pick the effect again.`);
    if (fx.t === 'comeback' && !(N(fx.pct) >= 1 && N(fx.pct) <= 50 && Number.isInteger(N(fx.days)) && N(fx.days) >= 1 && N(fx.days) <= 30)) bad(`${nm}: the discount must be 1% to 50% and the window 1 to 30 days.`);
    if (fx.t === 'comeback' && c.on !== undefined && c.on !== 'failed') bad(`${nm}: a Comeback Pass is used on a failed evaluation. Pick the effect again.`);
  });
  if (v.comeback !== undefined && v.comeback !== null) { const b = v.comeback; if (typeof b !== 'object') bad('Comeback Pass settings are not valid.');
    if (b.perPerson !== undefined && !(Number.isInteger(N(b.perPerson)) && N(b.perPerson) >= 1 && N(b.perPerson) <= 10)) bad('Comeback Pass: passes per person must be a whole number from 1 to 10.');
    if (b.perDays !== undefined && !(Number.isInteger(N(b.perDays)) && N(b.perDays) >= 1 && N(b.perDays) <= 365)) bad('Comeback Pass: the window must be a whole number of days from 1 to 365.'); }
  if (v.tradeUp !== undefined && v.tradeUp !== null) { const t = v.tradeUp; if (typeof t !== 'object') bad('Trade-up settings are not valid.');
    if (t.n !== undefined && !(Number.isInteger(N(t.n)) && N(t.n) >= 2 && N(t.n) <= 10)) bad('Trade-up: cards traded in must be a whole number from 2 to 10.');
    if (t.top !== undefined && !['Uncommon', 'Rare', 'Epic'].includes(t.top)) bad('Trade-up: the highest result must be Uncommon, Rare or Epic.'); }
  if (v.sets !== undefined && v.sets !== null && !Array.isArray(v.sets)) bad('Sets must be a list.');
}

// ---------- caps ----------
const DRAW_LOCK = 73120;
// Comeback Pass: hours after a fail before the pass can be used
const PAUSE_H = 24;
const MONTH0 = "(date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";
// What has been drawn this UTC month of every card with a cap: all traders (month) and this person (person). Takes the draw lock.
async function capState(c, userId, cfg) {
  const capped = cfg.cards.filter((x) => x.active && (x.monthCap > 0 || x.personCap > 0)); const st = { month: {}, person: {}, capped: new Map(capped.map((x) => [x.id, x])) };
  if (!capped.length) return st;
  await c.q('SELECT pg_advisory_xact_lock($1, 0)', [DRAW_LOCK]);
  const ids = capped.map((x) => x.id);
  (await c.all(`SELECT card, count(*)::int n FROM user_cards WHERE card = ANY($1) AND status <> 'revoked' AND created_at >= ${MONTH0} GROUP BY card`, [ids])).forEach((r) => { st.month[r.card] = r.n; });
  const people = capped.some((x) => x.personCap > 0) ? await require('./identity').personIds(userId, c) : [userId];
  (await c.all(`SELECT card, count(*)::int n FROM user_cards WHERE card = ANY($1) AND user_id = ANY($2::int[]) AND status <> 'revoked' AND created_at >= ${MONTH0} GROUP BY card`, [ids, people])).forEach((r) => { st.person[r.card] = r.n; });
  return st;
}
// Cards drawn this UTC month by all traders, per card id (the public Packs page leaves out a card that met its monthly limit)
async function monthDrawn(ids, q) {
  if (!ids.length) return {};
  return Object.fromEntries((await (q || db).all(`SELECT card, count(*)::int n FROM user_cards WHERE card = ANY($1) AND status <> 'revoked' AND created_at >= ${MONTH0} GROUP BY card`, [ids])).map((r) => [r.card, r.n]));
}
const blocked = (st) => new Set([...st.capped.values()].filter((x) => (x.monthCap > 0 && (st.month[x.id] || 0) >= x.monthCap) || (x.personCap > 0 && (st.person[x.id] || 0) >= x.personCap)).map((x) => x.id));
function took(st, id) { if (st.capped.has(id)) { st.month[id] = (st.month[id] || 0) + 1; st.person[id] = (st.person[id] || 0) + 1; } }

// ---------- status cards and sets ----------
async function statusOf(userId, cfg, q) {
  q = q || db;
  const [rows, u] = await Promise.all([
    q.all("SELECT id, card, rarity, data FROM user_cards WHERE user_id=$1 AND status='ready' AND revealed_at IS NOT NULL AND data->'fx'->>'t'='status' ORDER BY id", [userId]),
    q.one('SELECT settings FROM users WHERE id=$1', [userId])
  ]);
  const eq = ((u && u.settings) || {}).equip || {}; const mine = new Set(rows.map((r) => r.id)); const equipped = {};
  Object.entries(eq).forEach(([slot, id]) => { if (SLOTS.includes(slot) && mine.has(Number(id))) equipped[slot] = Number(id); });
  const owned = rows.map((r) => { const d = r.data || {}; const fx = d.fx || {}; return { uid: r.id, id: r.card, r: r.rarity, name: d.name || r.card, slot: fx.slot, anim: !!fx.anim, style: fx.style || '', equipped: equipped[fx.slot] === r.id }; });
  // equipped: slot -> the item in it ({ uid, id, name, r, anim, style })
  const bySlot = {}; owned.filter((o) => o.equipped).forEach((o) => { bySlot[o.slot] = { uid: o.uid, id: o.id, name: o.name, r: o.r, anim: o.anim, style: o.style }; });
  const entitlements = [...new Set(rows.filter((r) => ((r.data || {}).fx || {}).slot === 'role').map((r) => 'discord:' + (((r.data || {}).fx || {}).role || 'launch')))];
  const sets = await setProgress(userId, cfg, q);
  return { owned, equipped: bySlot, slots: SLOTS, entitlements, badges: sets.filter((s) => s.complete).map((s) => ({ set: s.id, name: s.badge })) };
}
// Equip a status card in its slot, or take it off (on false). One per slot.
async function equip(user, cardId, on) {
  await P().config(); const id = P().rowId(cardId); if (id == null) bad('Card not found', 404);
  return db.tx(async (c) => {
    const x = await c.one('SELECT id, status, data, revealed_at FROM user_cards WHERE id=$1 AND user_id=$2', [id, user.id]); if (!x) bad('Card not found', 404);
    const fx = (x.data || {}).fx || {}; if (!isStatus(fx)) bad('Only status items can be equipped.'); if (x.status !== 'ready') bad('This card is no longer in your collection.'); if (!x.revealed_at) bad('Flip this card over first.');
    const u = await c.one('SELECT settings FROM users WHERE id=$1 FOR UPDATE', [user.id]); const eq = Object.assign({}, ((u && u.settings) || {}).equip || {});
    if (on === false) { if (Number(eq[fx.slot]) === id) delete eq[fx.slot]; } else eq[fx.slot] = id;
    await c.q("UPDATE users SET settings = settings || jsonb_build_object('equip', $2::jsonb) WHERE id=$1", [user.id, JSON.stringify(eq)]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [user.id, 'card.equip', String(id), { slot: fx.slot, on: on !== false, card: (x.data || {}).id }]);
    return { ok: true, slot: fx.slot, equipped: on === false ? null : id };
  });
}
// Per card id: have (unused and revealed copies), spare (copies beyond the first), found (ever revealed and not taken back)
async function collection(userId, q) {
  const rows = await (q || db).all("SELECT card, count(*) FILTER (WHERE status='ready' AND revealed_at IS NOT NULL)::int have, bool_or(revealed_at IS NOT NULL AND status IN ('ready','used','traded')) found FROM user_cards WHERE user_id=$1 GROUP BY card", [userId]);
  return Object.fromEntries(rows.map((r) => [r.card, { have: r.have, spare: Math.max(0, r.have - 1), found: !!r.found }]));
}
// Spare copies that a trade-up would take first: per rarity, unused revealed cards beyond the first copy of each card (no status items)
function spareCounts(cfg, col) {
  const out = {}; cfg.cards.forEach((c) => { if (!col[c.id] || isStatus(c.fx) || c.retired) return; out[c.r] = (out[c.r] || 0) + col[c.id].spare; }); return out;
}
// Equipped status items of these traders, for the leaderboard and the profile: uid -> { badge: { uid, id, name, r }, frame: ..., ... }
async function flairOf(uids, q) {
  const ids = [...new Set((uids || []).map(Number).filter((x) => Number.isInteger(x) && x > 0))]; if (!ids.length) return {};
  if (!(await P().enabled())) return {};
  const rows = await (q || db).all(`SELECT u.id uid, x.id, x.card, x.rarity, x.data->>'name' AS name, e.slot, x.data->'fx'->>'style' AS style, COALESCE((x.data->'fx'->>'anim')::boolean, false) anim
    FROM users u CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(u.settings->'equip')='object' THEN u.settings->'equip' ELSE '{}'::jsonb END) e(slot, cid)
    JOIN user_cards x ON x.id = (CASE WHEN e.cid ~ '^[0-9]{1,9}$' THEN e.cid::int END) AND x.user_id=u.id AND x.status='ready' AND x.data->'fx'->>'t'='status' AND x.data->'fx'->>'slot' = e.slot
    WHERE u.id = ANY($1::int[])`, [ids]);
  const out = {}; rows.forEach((r) => { (out[r.uid] = out[r.uid] || {})[r.slot] = { uid: r.id, id: r.card, name: r.name || r.card, r: r.rarity, style: r.style || '', anim: !!r.anim }; }); return out;
}
// Every set with what this trader has collected of it: a card counts once revealed, while it is not revoked (unused, used or traded in)
async function setProgress(userId, cfg, q) {
  q = q || db; const sets = (cfg.sets || []).filter((s) => s.on); if (!sets.length) return [];
  const have = new Set((await q.all("SELECT DISTINCT card FROM user_cards WHERE user_id=$1 AND revealed_at IS NOT NULL AND status IN ('ready','used','traded')", [userId])).map((r) => r.card));
  return sets.map((s) => { const cards = cfg.cards.filter((x) => x.active && x.set === s.id); const got = cards.filter((x) => have.has(x.id));
    return { id: s.id, name: s.name, badge: s.badge, total: cards.length, owned: got.length, complete: cards.length > 0 && got.length === cards.length, cards: cards.map((x) => ({ id: x.id, r: x.r, name: x.name, owned: have.has(x.id) })) }; });
}
// After cards were revealed or made: note a set's first completion once (history line, bell, audit)
async function setCheck(c, userId, cfg) {
  for (const s of await setProgress(userId, cfg, c)) {
    if (!s.complete) continue;
    const r = await c.one("INSERT INTO points_log(user_id,label,delta,kind,ref) SELECT $1,$2,0,'card',$3 WHERE NOT EXISTS (SELECT 1 FROM points_log WHERE user_id=$1 AND ref=$3) RETURNING id", [userId, clean(`Completed the ${s.name} set: ${s.badge} badge`, 160), 'set:' + s.id]);
    if (r) { await require('./core').notify(c, userId, `${s.badge} badge unlocked`, `You collected every card in the ${s.name} set.`, 'packs');
      await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [userId, 'packs.set', s.id, { badge: s.badge, cards: s.total }]); }
  }
}

// ---------- trade-up ----------
async function tradeUp(user, body) {
  const PK = P(); await PK.need(); const cfg = await PK.config(); const T = cfg.tradeUp;
  if (!T.on) bad('Trade-ups are switched off right now.');
  // { rarity }: the server picks spare copies first (copies beyond the first of a card, oldest first); { cards: [ids] }: the trader picks
  let list = Array.isArray(body && body.cards) ? body.cards.map((x) => PK.rowId(x)) : null;
  if (!list && body && typeof body.rarity === 'string') list = await pickSpares(user.id, cfg, body.rarity, T.n);
  if (!list || list.some((x) => x == null)) bad(`Pick ${T.n} cards to trade in.`);
  const ids = [...new Set(list)]; if (ids.length !== T.n) bad(`Pick ${T.n} different cards to trade in.`);
  return db.tx(async (c) => {
    await c.one('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user.id]);
    const rows = await c.all('SELECT x.*, p.source AS pack_source FROM user_cards x LEFT JOIN user_packs p ON p.id=x.pack_id WHERE x.id = ANY($1) AND x.user_id=$2 ORDER BY x.id FOR UPDATE OF x', [ids, user.id]);
    if (rows.length !== ids.length) bad('One of those cards is not in your collection.', 404);
    for (const x of rows) { const d = x.data || {}; const fx = d.fx || {}; const nm = d.name || x.card;
      if (x.status !== 'ready') bad(`${nm} was already used, so it can't be traded in.`);
      if (!x.revealed_at) bad('Flip every card over before trading it in.');
      if (isStatus(fx)) bad(`${nm} is a status item. Status items can't be traded in.`);
      const live = cfg.cards.find((k) => k.id === x.card);
      if (PK.RETIRED_FX.includes(fx.t) || (live && live.retired)) bad(`${nm} was retired, so it can't be traded in. It stays in your collection.`); }
    const r = rows[0].rarity; if (rows.some((x) => x.rarity !== r)) bad('Trade in cards of one rarity only.');
    // spares only (owner, Dec 23 2026): one copy of every card always stays in the collection
    const hold = Object.fromEntries((await c.all("SELECT card, count(*)::int n FROM user_cards WHERE user_id=$1 AND card = ANY($2) AND status='ready' AND revealed_at IS NOT NULL GROUP BY card", [user.id, [...new Set(rows.map((x) => x.card))]])).map((x) => [x.card, x.n]));
    const uses = {}; rows.forEach((x) => { uses[x.card] = (uses[x.card] || 0) + 1; });
    for (const [k, n] of Object.entries(uses)) if (n >= (hold[k] || 0)) { const nm = (rows.find((x) => x.card === k).data || {}).name || k; bad(`Trade-ups use spare copies only, so one ${nm} always stays in your collection. Pick ${hold[k] > 1 ? 'at most ' + (hold[k] - 1) + ' of it' : 'another card'}.`); }
    const i = PK.RN.indexOf(r); const top = PK.RN.indexOf(T.top);
    if (i < 0 || i >= top) bad(`${r} cards can't be traded up. Trade-ups go up to ${T.top}.`);
    // a card from a pack bought with credits keeps the result in the shop pool: earned-only cards never come out of shop cards
    const src = rows.some((x) => (x.src || packSrc(x.pack_source || (x.pack_id ? 'bought' : 'grant'))) === 'shop') ? 'shop' : 'earned';
    const st = await capState(c, user.id, cfg); const odds = [0, 0, 0, 0, 0, 0]; odds[i + 1] = 100;
    const cd = PK.drawOne(cfg, odds, { src, blocked: blocked(st), exact: true });
    const made = await c.one("INSERT INTO user_cards(user_id,card,rarity,data,pack_id,revealed_at,src,origin,from_cards) VALUES($1,$2,$3,$4,NULL,now(),$5,'tradeup',$6) RETURNING *", [user.id, cd.id, cd.r, JSON.stringify(cd), src, ids]);
    await c.q("UPDATE user_cards SET status='traded', used_on='Trade-Up', used_at=now(), traded_to=$2 WHERE id = ANY($1)", [ids, made.id]);
    await c.q('INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,0,$3,$4)', [user.id, clean(`Traded ${T.n} ${r} cards for ${cd.r} card ${cd.name}`, 160), 'card', 'tradeup:' + made.id]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [user.id, 'card.tradeup', String(made.id), { in: ids, cards: rows.map((x) => x.card), rarity: r, out: cd.id, src }]);
    await setCheck(c, user.id, cfg);
    return { ok: true, card: Object.assign(PK.pub(Object.assign({ uid: made.id }, cd)), { revealed: true }), traded: ids };
  });
}
async function pickSpares(userId, cfg, rarity, n) {
  if (!P().RN.includes(rarity)) bad('Pick a rarity to trade up.');
  const ok = new Set(cfg.cards.filter((c) => !isStatus(c.fx) && !c.retired).map((c) => c.id));
  const rows = (await db.all("SELECT id, card FROM user_cards WHERE user_id=$1 AND rarity=$2 AND status='ready' AND revealed_at IS NOT NULL AND COALESCE(data->'fx'->>'t','') <> 'status' ORDER BY id", [userId, rarity])).filter((r) => ok.has(r.card));
  // the newest copy of each card is kept; the older copies are spares
  const last = {}; rows.forEach((r) => { last[r.card] = r.id; }); const spares = rows.filter((r) => last[r.card] !== r.id).map((r) => r.id);
  if (spares.length < n) bad(`You have ${spares.length} spare ${rarity} card${spares.length === 1 ? '' : 's'}, and a trade-up takes ${n}. Open more packs to get spares: one copy of every card always stays in your collection.`);
  return spares.slice(0, n);
}
// Where a card traded in ended up: the chain of cards it became (each traded on into the next), the last one, and the other cards
// traded in along the way (with: never the ones on the chain)
async function chase(c, x) {
  const chain = []; const seen = new Set([x.id]); let cur = x;
  while (cur && cur.status === 'traded' && cur.traded_to && !seen.has(cur.traded_to)) {
    const nx = await c.one('SELECT x.*, k.used AS coupon_used FROM user_cards x LEFT JOIN coupons k ON k.code=x.coupon WHERE x.id=$1 FOR UPDATE OF x', [cur.traded_to]);
    if (!nx) break; seen.add(nx.id); chain.push(nx); cur = nx;
  }
  const onChain = new Set([x.id].concat(chain.map((y) => y.id)));
  const withIds = [...new Set(chain.flatMap((y) => y.from_cards || []))].filter((id) => !onChain.has(id));
  return { chain, last: chain[chain.length - 1] || null, withIds };
}
// A card traded in, from a refunded order: when what it became is still unused, that card goes (and anything it was traded into),
// the card itself goes, and the other cards traded in with it come back to their owner. Returns what it did, or null when the end of
// the chain was used (reverseUsed then looks at that card).
async function takeBackTrade(c, x, why, keep) {
  const { chain, last, withIds } = await chase(c, x); if (!last) return null;
  // what it became was already removed by staff: this card goes with it, nothing comes back
  if (last.status === 'revoked') { await c.q("UPDATE user_cards SET status='revoked', used_on=$2 WHERE id = ANY($1) AND status <> 'revoked'", [[x.id].concat(chain.map((y) => y.id)), why]); return { revoked: 1, returned: 0, last }; }
  if (!P().takeable(last) || last.status === 'traded') return null;
  if (last.status === 'used') await c.q('UPDATE coupons SET used=true WHERE code=$1 AND used=false', [last.coupon]);
  await c.q("UPDATE user_cards SET status='revoked', used_on=$2 WHERE id = ANY($1)", [[x.id].concat(chain.map((y) => y.id)), why]);
  // the other cards traded in come back, unless they are being taken back too (keep: ids from the same refund)
  const back = withIds.filter((id) => !(keep && keep.has(id)));
  if (back.length) await c.q("UPDATE user_cards SET status='ready', used_on=NULL, used_at=NULL, traded_to=NULL WHERE id = ANY($1) AND status='traded'", [back]);
  return { revoked: 1 + chain.length, returned: back.length, last };
}

// ---------- Comeback Pass ----------
const KEEP_PAID = 'Keep the card for a paid evaluation.';
// The account an order's free-account code (free_eval) or Comeback code paid for: { id, kind } or null. The same one checkout priced
// (core.priceCart: the first evaluation line of the code's size, and plan when the code has one; a Comeback code: its plan and size)
// and fulfilment marks (onFulfil): the first such account the order opened.
async function paidBy(c, o, cat) {
  const code = o && o.meta && o.meta.coupon; if (!code) return null;
  const k = await c.one("SELECT kind, size, meta FROM coupons WHERE code=$1 AND kind IN ('free_eval','comeback')", [code]); if (!k) return null;
  const m = k.meta || {}; let plan = m.plan || null; const size = k.kind === 'free_eval' ? Number(k.size) || Number(m.size) || 25000 : Number(m.size);
  if (k.kind === 'free_eval') {
    const isEval = (id) => { const p = require('./core').planDef(cat, id); return !!p && p.kind !== 'funded' && id !== 'instant'; };
    const it = (Array.isArray(o.items) ? o.items : []).find((x) => x && Number(x.size) === size && isEval(x.plan) && (!plan || x.plan === plan));
    if (!it) return null; plan = it.plan;
  }
  if (!plan || !(size > 0)) return null;
  const r = await c.one('SELECT id FROM accounts WHERE order_id=$1 AND plan=$2 AND size=$3 AND parent_id IS NULL ORDER BY created_at, id LIMIT 1', [o.id, plan, size]);
  return r ? { id: r.id, kind: k.kind } : null;
}
// Is this failed evaluation one a Comeback Pass can come from? { root, until } or throws the reason in the trader's words
async function comebackFrom(c, user, a, fx, cfg) {
  const PK = P(); const cat = await require('./core').catalog();
  if (PK.prizeOrComp(a)) bad(`${a.id} is a competition ${a.comp ? '' : 'prize '}account, so it can't give a Comeback Pass. ${KEEP_PAID}`);
  if (!PK.eligible('failed', a)) bad('A Comeback Pass is used on an evaluation that failed. Pick one of those.');
  const days = Math.max(1, whole(fx.days, 7)); const at = a.breached_at ? new Date(a.breached_at) : null;
  // a 24-hour pause after a fail (risk review, Dec 23 2026): no instant rebuy while the loss is fresh
  if (at && Date.now() - at.getTime() < PAUSE_H * 36e5) { const from = new Date(at.getTime() + PAUSE_H * 36e5); bad(`A Comeback Pass can be used from 24 hours after the evaluation failed: from ${from.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })} ET for ${a.id}. Keep the card until then.`); }
  if (!at || Date.now() - at.getTime() > days * 864e5) bad(`A Comeback Pass works within ${days} days of failing an evaluation, and ${a.id} failed ${at ? 'more than ' + days + ' days ago' : 'before that'}. Keep the card for another time.`);
  const steps = a.steps && typeof a.steps === 'object' ? a.steps : {}; const rootId = steps.root || a.parent_id || a.id;
  const root = rootId === a.id ? a : await c.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2', [rootId, user.id]);
  if (!root) bad('This evaluation can\'t be used for a Comeback Pass.');
  const perks = Object.assign({}, root.perks || {}, a.perks || {});
  if (perks.comeback) bad(`${a.id} was bought with a Comeback Pass, so it can't give another one. ${KEEP_PAID}`);
  if (perks.fromCard || perks.free || PK.prizeOrComp(root)) bad(`${a.id} was not bought, so it can't give a Comeback Pass. ${KEEP_PAID}`);
  const o = root.order_id ? await c.one('SELECT id, status, total, items, meta FROM orders WHERE id=$1', [root.order_id]) : null;
  if (!o || o.status !== 'paid' || !(Number(o.total) > 0)) bad(`${a.id} was not bought on a paid order, so it can't give a Comeback Pass. ${KEEP_PAID}`);
  if (o.meta && o.meta.chargeback) bad(`${a.id}'s order has a payment dispute, so it can't give a Comeback Pass.`);
  // Any paid evaluation counts, with a sale price, a bundle, a promo code or a discount card on its order (owner, Dec 23 2026). Not
  // the one account on that order a free-account code or a Comeback code paid for (paidBy), even in an order that cost something.
  const by = await paidBy(c, o, cat);
  if (by && by.id === root.id) bad(by.kind === 'comeback' ? `${a.id} was bought with a Comeback Pass, so it can't give another one. ${KEEP_PAID}` : `${a.id} was free with a reward code, so it can't give a Comeback Pass. ${KEEP_PAID}`);
  const plan = require('./core').planDef(cat, root.plan);
  if (!plan || plan.active === false || plan.forSale === false || !require('./core').sizeDef(cat, root.plan, root.size)) bad('That evaluation is not on sale any more, so this card stays in your collection.');
  if (await c.one("SELECT 1 FROM coupons WHERE kind='comeback' AND user_id=$1 AND meta->>'from'=$2 AND NOT (meta ? 'revoked') LIMIT 1", [user.id, a.id])) bad(`A Comeback Pass was already used on ${a.id}.`);
  // never while the trader or the account is under review: an open risk hold, a Compliance hold, a paused account (risk review)
  const held = !!((a.sim && (a.sim.paused || a.sim.pausedFor)) || (root.sim && (root.sim.paused || root.sim.pausedFor)));
  const comp = (((await c.one("SELECT v FROM kv WHERE k='store.compliance.holds'")) || {}).v || []); const scan = await require('./riskscan').blockFor(user.id, '').catch(() => null);
  if (held || (Array.isArray(comp) && comp.includes(user.id)) || scan) bad('A Comeback Pass can\'t be used while your account is being reviewed. Your card stays in your collection.');
  return { root, plan, until: new Date(at.getTime() + days * 864e5) };
}
async function useComeback(c, user, uc, cd, accountId) {
  const cfg = await P().config(); const fx = cd.fx || {}; const L = cfg.comeback;
  const a = await c.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE', [clean(accountId, 40), user.id]);
  if (!a) bad('Pick the evaluation that failed.');
  if (L.kyc) { const u = await c.one('SELECT kyc_status FROM users WHERE id=$1', [user.id]); if (!u || u.kyc_status !== 'verified') bad(u && u.kyc_status === 'submitted' ? 'Your identity check is in review. You can use a Comeback Pass once it is approved.' : 'Verify your identity before using a Comeback Pass. Start it from Settings.', 403); }
  const { root, plan, until } = await comebackFrom(c, user, a, fx, cfg);
  // per person: every sign-up that shares this identity, one at a time (the lowest id is the lock)
  const people = await require('./identity').personIds(user.id, c); await c.q('SELECT pg_advisory_xact_lock($1, $2)', [DRAW_LOCK + 1, Math.min(...people)]);
  const n = (await c.one(`SELECT count(*)::int n FROM coupons WHERE kind='comeback' AND user_id = ANY($1::int[]) AND created_at > now() - ($2 || ' days')::interval AND NOT (meta ? 'revoked') AND (used OR expires_at > now())`, [people, String(L.perDays)])).n;
  if (n >= L.perPerson) bad(`You can use ${L.perPerson === 1 ? 'one Comeback Pass' : L.perPerson + ' Comeback Passes'} every ${L.perDays} days, and you already used ${n === 1 ? 'one' : n}. Keep the card for later.`);
  const code = 'FS-BACK-' + crypto.randomBytes(3).toString('hex').toUpperCase(); const pct = Math.min(50, Math.max(1, num(fx.pct, 50)));
  const meta = { card: cd.id, plan: root.plan, size: Number(root.size), from: a.id, root: root.id };
  await c.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,expires_at,meta) VALUES($1,$2,$3,$4,'comeback','card',$5,$6)", [code, user.id, pct, 'Card: ' + cd.name, until, JSON.stringify(meta)]);
  const K = require('./core').kLabel || ((s) => '$' + s / 1000 + 'K'); const name = require('./catalog').displayName(root.plan, { cat: await require('./core').catalog(), route: true });
  const by = until.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
  return { usedOn: a.id, coupon: code, extra: { code, until: until.toISOString(), plan: root.plan, size: Number(root.size) },
    done: `${pct}% off a new ${K(root.size)} ${name || plan.name} evaluation comes off your next checkout automatically, until ${by}.`, audit: { from: a.id, root: root.id, plan: root.plan, size: Number(root.size), until: until.toISOString() } };
}
// Inside fulfilOrder, after the order's code is used up: the account a Comeback code paid for is marked with where it came from, and
// accounts from an order that cost nothing are marked free (stats count both apart from paid accounts)
async function onFulfil(c, o, made) {
  if (!made || !made.length) return;
  if (!(Number(o.total) > 0)) await c.q("UPDATE accounts SET perks = perks || '{\"free\": true}'::jsonb WHERE id = ANY($1)", [made]);
  const code = o.meta && o.meta.coupon; if (!code) return;
  const k = await c.one("SELECT code, meta FROM coupons WHERE code=$1 AND kind='comeback'", [code]); if (!k) return;
  const m = k.meta || {}; const rows = await c.all('SELECT id, plan, size FROM accounts WHERE id = ANY($1) ORDER BY id', [made]);
  const hit = rows.find((r) => r.plan === m.plan && Number(r.size) === Number(m.size)); if (!hit) return;
  await c.q('UPDATE accounts SET perks = perks || $2 WHERE id=$1', [hit.id, JSON.stringify({ comeback: { from: m.from, root: m.root, code: k.code, card: m.card, order: o.code } })]);
  await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [o.user_id, 'card.comeback', hit.id, { from: m.from, code: k.code, order: o.code }]);
}

// ---------- Priority Payout ----------
async function usePriority(c, a, cd, perks) {
  const fx = cd.fx || {}; const hours = Math.min(168, Math.max(1, whole(fx.hours, 24)));
  if (!(Number(a.payout_count) > 0)) bad(`Priority Payout works from the second payout on, and ${a.id} has not had its first payout yet. Keep the card for later.`);
  if (perks.priority) bad(`${a.id}'s next payout already has priority review.`);
  const open = await c.one("SELECT id, code, number, priority_due FROM payouts WHERE account_id=$1 AND status='requested' ORDER BY id DESC LIMIT 1 FOR UPDATE", [a.id]);
  if (open && open.priority_due) bad(`Payout ${open.code} already has priority review.`);
  if (open && Number(open.number) > 1) {
    const due = (await c.one("UPDATE payouts SET priority_due = now() + ($2 || ' hours')::interval, perks = perks || $3 WHERE id=$1 RETURNING priority_due", [open.id, String(hours), JSON.stringify({ priority: { card: cd.id, hours } })])).priority_due;
    return { msg: `Payout ${open.code} has a ${hours}-hour review target now. It is a target, not a guarantee: every check still applies.`, audit: { payout: open.code, due } };
  }
  perks.priority = { card: cd.id, name: cd.name, hours, at: new Date().toISOString() };
  return { msg: `The next payout you request on ${a.id} gets a ${hours}-hour review target. It is a target, not a guarantee: every check still applies.`, audit: { armed: true } };
}
// requestPayout, after the payout row: a waiting priority on the account goes onto this payout (never a first payout)
async function onPayoutRequest(c, a, po, number) {
  const pr = a.perks && a.perks.priority; if (!pr || !(Number(number) > 1)) return null;
  const hours = Math.min(168, Math.max(1, whole(pr.hours, 24)));
  const due = (await c.one("UPDATE payouts SET priority_due = now() + ($2 || ' hours')::interval, perks = perks || $3 WHERE id=$1 RETURNING priority_due", [po.id, String(hours), JSON.stringify({ priority: { card: pr.card, hours } })])).priority_due;
  await c.q("UPDATE accounts SET perks = perks - 'priority' WHERE id=$1", [a.id]);
  return { due, hours };
}
// A priority payout cancelled by the trader or not approved: the priority goes back to the account for its next request
async function onPayoutClosed(c, p) {
  const pr = p && p.perks && p.perks.priority; if (!pr || !p.priority_due) return;
  await c.q("UPDATE accounts SET perks = perks || jsonb_build_object('priority', $2::jsonb) WHERE id=$1 AND NOT (perks ? 'priority')", [p.account_id, JSON.stringify({ card: pr.card, hours: pr.hours, at: new Date().toISOString(), back: p.code })]);
}
// The split a payout is made at when a capped split card is on the account (qd.splitCap from rules.cardCaps): normally the card's
// split; when the card has less left than it would add, the gross is raised so the trader's amount is the normal split plus what is
// left, never more gross than the quote allowed. -> { gross, split, extra }
function splitGross(net, qd) {
  const s = Number(qd.split); let gross = Math.floor(net * 10000 / s + 1e-7) / 100; const sc = qd.splitCap;
  if (!sc || !(sc.card > sc.base)) return { gross, split: s, extra: 0 };
  let extra = round2(net - gross * sc.base / 100);
  if (extra > sc.left) { gross = Math.min(Math.ceil((net - sc.left) * 10000 / sc.base - 1e-7) / 100, Math.floor(sc.gmax * 100 + 1e-7) / 100); extra = Math.max(0, round2(net - gross * sc.base / 100)); }
  return { gross, split: Math.round(net * 100 / gross), extra: Math.min(extra, sc.left) };
}
// reviewPayout 'pay': what a split card added to this payout counts toward its limit; at the limit the card comes off the account
async function onPayoutPaid(c, a, p) {
  const ex = p.perks && p.perks.split; if (!ex || !(Number(ex.extra) > 0)) return null;
  const row = await c.one('SELECT perks FROM accounts WHERE id=$1', [a.id]); const pk = Object.assign({}, (row && row.perks) || {}); const sc = pk.splitCap;
  if (!sc || typeof sc !== 'object') return null;
  sc.used = round2(num(sc.used) + Number(ex.extra)); let done = false;
  if (sc.used >= num(sc.cap) - 0.005) { done = true; sc.done = new Date().toISOString(); delete pk.splitAdd; delete pk.splitTo; }
  pk.splitCap = sc; await c.q('UPDATE accounts SET perks=$2 WHERE id=$1', [a.id, JSON.stringify(pk)]);
  if (done) {
    await require('./core').notify(c, a.user_id, `${sc.name || 'Your split card'} is used up`, `It added ${usd(sc.used)} to payouts on ${a.id}, its full ${usd(sc.cap)}. The account is back to its normal split.`, 'payouts');
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['card.cap', a.id, { card: sc.card, cap: sc.cap, used: sc.used, payout: p.code }]);
  }
  return { used: sc.used, done };
}
// useCard: a split card while another one is still adding on the account is refused (one split card per account, so the limit is clear)
const splitTaken = (perks) => !!(perks.splitAdd || perks.splitTo);
// useCard, after the effect: the limit the card was drawn with goes onto the account
function capPerk(perks, cd) {
  const fx = cd.fx || {}; const cap = round2(num(cd.valueCap));
  if (fx.t === 'split' && cap > 0) perks.splitCap = { card: cd.id, name: cd.name, cap, used: 0, at: new Date().toISOString() };
  if (fx.t === 'fastTrack' && cap > 0 && perks.fastTrack) perks.fastTrack = Object.assign({}, perks.fastTrack, { cap });
}

// ---------- refunds (packs.onRefund, reverseUsed) ----------
// Cards from these cards' trade-ups that are not in the list yet (the end of each chain), for reverseUsed to look at
async function tradedEnds(c, cards) {
  // several cards traded into one trade-up end in the same card: it is listed once
  const out = []; for (const x of cards) { if (x.status !== 'traded') continue; const { last } = await chase(c, x); if (last && !cards.some((y) => y.id === last.id) && !out.some((y) => y.id === last.id)) out.push(last); }
  return out;
}

// ---------- stats ----------
// Where an account came from, for pass and payout figures: 'comeback' (bought with a Comeback Pass), 'free' (no money paid: a card,
// a free code, a competition or prize, staff), else 'paid'. Read from the account its line started on (steps.root, parent).
// Use with: FROM accounts a ${ORIGIN_JOIN} ... ${ORIGIN} AS org
const ORIGIN_JOIN = "LEFT JOIN accounts ro ON ro.id = COALESCE(a.steps->>'root', a.parent_id, a.id) LEFT JOIN orders oo ON oo.id = ro.order_id";
const ORIGIN = "(CASE WHEN (COALESCE(ro.perks, '{}'::jsonb) ? 'comeback') OR (a.perks ? 'comeback') THEN 'comeback' WHEN oo.id IS NULL OR oo.total <= 0 OR ro.comp IS NOT NULL OR (COALESCE(ro.steps, '{}'::jsonb) ? 'prize') OR (COALESCE(ro.perks, '{}'::jsonb) ? 'fromCard') OR (COALESCE(ro.perks, '{}'::jsonb) ? 'free') OR a.comp IS NOT NULL THEN 'free' ELSE 'paid' END)";
async function originStats(days = 365) {
  const rows = await db.all(`SELECT ${ORIGIN} org, count(*) FILTER (WHERE a.kind='evaluation' AND (a.passed_at IS NOT NULL OR a.breached_at IS NOT NULL))::int done, count(*) FILTER (WHERE a.kind='evaluation' AND a.passed_at IS NOT NULL)::int passed,
    count(*) FILTER (WHERE a.kind='funded')::int funded, count(*) FILTER (WHERE a.kind='funded' AND a.payout_count > 0)::int paid, COALESCE(sum(a.paid_total) FILTER (WHERE a.kind='funded'),0)::float paid_usd
    FROM accounts a ${ORIGIN_JOIN} JOIN users u ON u.id=a.user_id WHERE u.role='trader' AND a.created_at > now() - ($1 || ' days')::interval GROUP BY 1`, [String(days)]);
  return ['paid', 'free', 'comeback'].map((k) => { const r = rows.find((x) => x.org === k) || { done: 0, passed: 0, funded: 0, paid: 0, paid_usd: 0 };
    return { origin: k, finished: r.done, passed: r.passed, passRate: r.done ? round2(r.passed / r.done * 100) : null, funded: r.funded, paidOut: r.paid, payoutRate: r.funded ? round2(r.paid / r.funded * 100) : null, paidUsd: round2(r.paid_usd) }; });
}

// ---------- cost report ----------
// Expected planning cost of one pack drawn from a source: three draws, each rarity's chance times the average cost of the cards that
// source can draw there (a rarity with none falls down, then up, as drawOne does). Caps are left out, so this is the most it costs.
function expCost(cfg, odds, src) {
  const pool = (r) => cfg.cards.filter((c) => c.active && c.r === P().RN[r] && (c.src || []).includes(src));
  const avg = (k) => { let r = k; while (r >= 0 && !pool(r).length) r--; if (r < 0) { r = k; while (r < 6 && !pool(r).length) r++; } const L = r < 6 ? pool(r) : []; return L.length ? L.reduce((s, c) => s + num(c.cost), 0) / L.length : 0; };
  return round2(3 * odds.reduce((s, o, i) => s + (num(o) / 100) * avg(i), 0));
}
function costReport(cfg) {
  const rate = require('./rewardprice').rateOf(cfg);
  const packs = cfg.packs.map((p) => { const price = round2(p.price / rate); const shop = expCost(cfg, p.odds, 'shop'); const earned = expCost(cfg, p.odds, 'earned');
    return { id: p.id, name: p.name, credits: p.price, usd: price, shop, earned, shopPct: price ? round2(shop / price * 100) : null, earnedPct: price ? round2(earned / price * 100) : null }; });
  const ladder = cfg.ladder.tiers.map((t) => { const cost = round2(t.packs.reduce((s, k) => s + ((packs.find((x) => x.id === k) || {}).earned || 0), 0) + t.credits / rate);
    return { n: t.n, min: t.min || 0, packs: t.packs, cost, pct: t.min ? round2(cost / t.min * 100) : null }; });
  return { rate, packs, ladder, note: 'Planning cost from each card\'s cost field (finance model, base case, with value limits), before monthly and per-person limits. Price in dollars at the best credit rate.' };
}

// ---------- the one-time update of the saved config ----------
// Saved settings (kv packs.config) still holding an earlier built-in value take the launch one: cards (packs-prelaunch.json, the
// built-in lineup before launch), pack odds and blurbs, the checkout reward steps. A card or pack staff edited is kept as it is and
// listed (the launch fields of the built-in card still apply to it when it is read, normalize). Always, whatever was saved: the $500
// Balance Card is switched off (held), buying credits and shop packs is switched off (rules.shop), and each checkout reward step's
// smallest order is raised to the launch minimum where it was lower (never lowered). New cards are added. Packs traders hold keep
// their odds (user_packs.odds); a changed pack gets a new version. Claimed in the same transaction as the change: a failed run is tried
// again on the next start, a second run does nothing. Audit entry 'packs.launch', report in kv migr.packslaunch.v1.
const LAUNCH_MIGR = 'migr.packslaunch.v1';
// The limit in a kept card's own text: "for good" and "Permanent" go, the limit sentence is added (a card's text holds 200 characters)
function limitWords(x, d) {
  const cap = '$' + Number(d.valueCap).toLocaleString('en-US'); const isFt = (x.fx || {}).t === 'fastTrack';
  let desc = String(x.desc || d.desc || '').replace(/,?\s*for good\b/gi, '').replace(/\s+\./g, '.').trim();
  const add = isFt ? ` Up to ${cap} when only these eased rules allow the payout.` : ` Until it has added ${cap} to your payouts, then the normal split applies.`;
  if (!desc.includes(cap)) desc = (desc + add).trim(); if (desc.length > 200) desc = String(d.desc);
  const uses = isFt ? (x.uses || d.uses) : /permanent/i.test(String(x.uses || '')) || !x.uses ? 'Up to ' + cap : x.uses;
  return { desc, uses };
}
const LAUNCH_MIN = (n) => (n <= 2 ? 125 : n === 3 ? 150 : n === 4 ? 275 : 500);
async function migrate() {
  const canon = require('./edu').canon; const PRE = require('./packs-prelaunch.json'); const PK = P(); const DEF = PK.DEF;
  const strip = (x) => { const o = Object.assign({}, x); delete o.active; delete o.retired; delete o.offSale; return o; };
  const norm1 = (x) => strip(PK.normalize({ cards: [x] }).cards[0]);
  const same = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === 6 && a.every((x, i) => Math.abs(Number(x) - Number(b[i])) < 1e-9);
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [LAUNCH_MIGR]); if (!claim) return null;
    const row = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [PK.KEY]);
    const rep = { added: [], replaced: [], already: [], kept: [], held: null, odds: [], oddsAlready: [], oddsKept: [], tags: [], ladder: null, shop: null, holders: {} };
    let changed = false;
    if (row && row.v && typeof row.v === 'object') {
      const v = row.v; v.cards = Array.isArray(v.cards) ? v.cards : [];
      for (const d of DEF.cards.filter((x) => x.active)) {
        const i = v.cards.findIndex((x) => x && x.id === d.id); const x = i >= 0 ? v.cards[i] : null;
        if (!x) { v.cards.push(JSON.parse(JSON.stringify(d))); rep.added.push(d.id); changed = true; continue; }
        // compared as they read (normalize): a config saved from the Back Office carries every field, a built-in copy only some
        if (canon(norm1(x)) === canon(norm1(d))) { rep.already.push(d.id); continue; }
        const pre = PRE.cards.find((y) => y.id === d.id);
        if (pre && canon(norm1(x)) === canon(norm1(pre))) { v.cards[i] = Object.assign(JSON.parse(JSON.stringify(d)), { active: d.active && x.active !== false }); rep.replaced.push(d.id); changed = true; continue; }
        const k = { id: d.id, name: x.name || d.id, why: pre ? 'edited by staff' : 'a card with this id was added by staff', limits: 'the launch pools and limits of the built-in card apply' };
        // a kept payout card gets its dollar limit into its own words, so it never still promises "for good"
        if (['split', 'fastTrack'].includes((x.fx || {}).t) && d.valueCap > 0) { const t = limitWords(x, d); if (t.desc !== x.desc || t.uses !== x.uses) { x.desc = t.desc; x.uses = t.uses; k.desc = t.desc; changed = true; } }
        rep.kept.push(k);
      }
      // the $500 Balance Card: held, whatever staff set (cards traders already hold are not touched)
      const m = v.cards.find((x) => x && x.id === 'mcash');
      if (m) { rep.held = { id: 'mcash', name: m.name || '$500 Balance Card', wasActive: m.active !== false }; if (m.active !== false) { m.active = false; changed = true; } }
      // cards staff added that are not in the launch lineup: kept as they are
      v.cards.forEach((x) => { if (x && x.id && !DEF.cards.some((d) => d.id === x.id) && x.active !== false && !PK.RETIRED_FX.includes((x.fx || {}).t)) rep.kept.push({ id: x.id, name: x.name || x.id, why: 'card added by staff, not in the launch lineup' }); });
      (Array.isArray(v.packs) ? v.packs : []).forEach((p) => {
        if (!p || !p.id) return; const d = DEF.packs.find((y) => y.id === p.id); const pre = PRE.packs.find((y) => y.id === p.id);
        if (!d || !pre) { rep.oddsKept.push({ id: p.id, name: p.name || p.id, odds: p.odds, why: 'pack added by staff' }); return; }
        if (same(p.odds, d.odds)) rep.oddsAlready.push(p.id);
        else if (same(p.odds, pre.odds)) { rep.odds.push({ id: p.id, name: p.name || p.id, from: p.odds, to: d.odds }); p.odds = d.odds.slice(); p.ver = Math.max(1, Math.round(num(p.ver, 1))) + 1; changed = true; }
        else rep.oddsKept.push({ id: p.id, name: p.name || p.id, odds: p.odds, why: 'odds edited by staff' });
        if (p.tag === pre.tag && d.tag !== pre.tag) { p.tag = d.tag; rep.tags.push(p.id); changed = true; }
      });
      if (v.ladder && typeof v.ladder === 'object' && Array.isArray(v.ladder.tiers)) {
        const bare = (t) => ({ n: t.n, packs: t.packs || [], credits: t.credits || 0, min: t.min || 0 });
        if (canon(v.ladder.tiers.map(bare)) === canon(DEF.ladder.tiers.map(bare))) rep.ladder = { result: 'already' };
        else if (canon(v.ladder.tiers.map(bare)) === canon(PRE.ladder.tiers.map(bare))) { v.ladder.tiers = JSON.parse(JSON.stringify(DEF.ladder.tiers)); rep.ladder = { result: 'replaced', tiers: v.ladder.tiers.map((t) => `${t.n}: from $${t.min}`) }; changed = true; }
        else { const raised = []; v.ladder.tiers.forEach((t) => { if (!t || !(Number(t.n) >= 1)) return; const want = LAUNCH_MIN(Number(t.n)); if (!(Number(t.min) >= want)) { raised.push({ n: t.n, from: Number(t.min) || 0, to: want }); t.min = want; } });
          rep.ladder = { result: raised.length ? 'kept, minimums raised' : 'kept', why: 'reward steps edited by staff', raised }; if (raised.length) changed = true; }
      }
      v.rules = v.rules && typeof v.rules === 'object' ? v.rules : {}; rep.shop = { was: v.rules.shop === true };
      if (v.rules.shop !== false) { v.rules.shop = false; changed = true; }
      if (changed) await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [PK.KEY, JSON.stringify(v)]);
    }
    // cards traders hold that keep the terms they were drawn with (for the owner: no limit on these)
    rep.holders = (await c.one("SELECT count(*) FILTER (WHERE card='mcash')::int balance, count(*) FILTER (WHERE data->'fx'->>'t' IN ('split','fastTrack') AND NOT (data ? 'valueCap'))::int \"payoutNoLimit\" FROM user_cards WHERE status='ready'")) || {};
    const result = !row ? 'none' : rep.kept.length || rep.oddsKept.length || (rep.ladder && /^kept/.test(rep.ladder.result)) ? 'partial' : changed ? 'replaced' : 'unchanged';
    await c.q("UPDATE kv SET v = v || jsonb_build_object('state', 'done', 'result', $2::text, 'report', $3::jsonb), updated_at=now() WHERE k=$1", [LAUNCH_MIGR, result, JSON.stringify(rep)]);
    if (result !== 'none') await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['packs.launch', 'packs', JSON.stringify(Object.assign({ migration: LAUNCH_MIGR, result }, rep))]);
    return Object.assign({ result }, rep);
  });
  if (res) { await PK.config(true); try { require('./landing').clear(); } catch (e) { /* refreshes within 30 seconds */ } if (res.kept.length || res.oddsKept.length) console.log(`[migr] packs launch: ${res.kept.length} staff card(s) and ${res.oddsKept.length} pack odds kept (${LAUNCH_MIGR})`); }
  return res;
}

// One-time (owner, Dec 23 2026: a Comeback Pass works after any paid evaluation, not only one bought at full price): the saved Comeback
// Pass text and the Second Chance section text take the new built-in words only while they still hold the old built-in ones; text staff
// edited is kept and listed. Cards traders hold are not touched (the rule only got wider). Claimed in the same transaction as the
// change: a failed run is tried again on the next start. Audit entry 'packs.comeback', report in kv migr.comebackwords.v1.
const WORDS_MIGR = 'migr.comebackwords.v1';
const OLD_WORDS = {
  card: 'Failed an evaluation you bought at full price? 50% off the same plan, size and route within 7 days. One per person every 30 days. Verified identity needed.',
  kind: '{items}: money off another try after a failed evaluation you bought at full price. The card says how long you have.'
};
async function migrateWords() {
  const PK = P(); const d = PK.DEF.cards.find((x) => x.id === 'rcomeback'); const dk = PK.DEF.kinds['Second Chance'];
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [WORDS_MIGR]); if (!claim) return null;
    const row = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [PK.KEY]); const rep = { replaced: [], already: [], kept: [] }; let changed = false;
    if (row && row.v && typeof row.v === 'object') {
      const v = row.v; const x = (Array.isArray(v.cards) ? v.cards : []).find((y) => y && y.id === 'rcomeback');
      if (!x || !x.desc || x.desc === d.desc) rep.already.push('card');
      else if (x.desc === OLD_WORDS.card) { x.desc = d.desc; rep.replaced.push('card'); changed = true; }
      else rep.kept.push({ what: 'card', id: 'rcomeback', name: x.name || d.name, text: x.desc, why: 'edited by staff' });
      const k = v.kinds && typeof v.kinds === 'object' ? v.kinds['Second Chance'] : null;
      // a section's text equal to the built-in one is not saved (packs.storedKinds), so the old built-in text goes and the new one applies
      if (!k || !k.text || k.text === dk.text) rep.already.push('section');
      else if (k.text === OLD_WORDS.kind) { delete k.text; rep.replaced.push('section'); changed = true; }
      else rep.kept.push({ what: 'section', kind: 'Second Chance', text: k.text, why: 'edited by staff' });
      if (changed) await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [PK.KEY, JSON.stringify(v)]);
    }
    const result = !row ? 'none' : rep.kept.length ? 'partial' : changed ? 'replaced' : 'unchanged';
    await c.q("UPDATE kv SET v = v || jsonb_build_object('state', 'done', 'result', $2::text, 'report', $3::jsonb), updated_at=now() WHERE k=$1", [WORDS_MIGR, result, JSON.stringify(rep)]);
    if (changed || rep.kept.length) await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['packs.comeback', 'packs', JSON.stringify(Object.assign({ migration: WORDS_MIGR, result }, rep))]);
    return Object.assign({ result }, rep);
  });
  if (res && (res.replaced.length || res.kept.length)) { await PK.config(true); try { require('./landing').clear(); } catch (e) { /* refreshes within 30 seconds */ } if (res.kept.length) console.log(`[migr] Comeback Pass words: ${res.kept.length} staff text(s) kept (${WORDS_MIGR})`); }
  return res;
}

module.exports = { monthDrawn, collection, spareCounts, flairOf, pickSpares, SOURCES, SLOTS, SLOT_WORDS, MONEY_FX, packSrc, isStatus, cardFields, normalizeLaunch, checkLaunch, capState, blocked, took, statusOf, equip, setProgress, setCheck, tradeUp, chase, takeBackTrade, tradedEnds,
  comebackFrom, useComeback, onFulfil, usePriority, onPayoutRequest, onPayoutClosed, splitGross, onPayoutPaid, splitTaken, capPerk, ORIGIN, ORIGIN_JOIN, originStats, expCost, costReport, LAUNCH_MIGR, LAUNCH_MIN, migrate, WORDS_MIGR, OLD_WORDS, migrateWords, paidBy };
