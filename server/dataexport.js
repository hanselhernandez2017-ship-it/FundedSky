// Privacy data exports (owner decision, Dec 1). A trader asks for a copy of their data (POST /api/privacy-request); Support,
// Risk or an admin presses Generate Export in Users › Privacy Requests. The file is built here from the trader's own rows only,
// kept in data_exports (the app's disk does not survive a deploy) and offered in the dashboard (Settings › Privacy).
//
// Delivery: the trader presses Download while signed in. That mints a fresh random token (only its SHA-256 is stored, and each
// new one replaces the last), and the file is fetched with it. The download needs both the trader's own session and that token,
// works once, and only until the export expires (7 days after it was made). The file is deleted the moment it is downloaded,
// and an expired one by cleanup() (every automations run). Emails and bell entries never carry the token.
// Staff see generated / downloaded / expired; only an admin can download a trader's file, with a reason, and it is audited.
const crypto = require('crypto');
const db = require('./db');
const { bad } = require('./util');

const DAYS = 7;
const TYPE = 'Copy of My Data';
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const iso = (d) => (d ? new Date(d).toISOString() : null);
const num = (v) => (v == null ? null : Number(v));
const day = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
// Masks: only the last 4 characters of a payout destination are kept
const tail4 = (s) => { const v = String(s || '').trim(); return v ? '••••' + v.slice(-4) : ''; };
// Another person is shown as initials only ("J. D.")
const initials = (first, last) => [first, last].map((x) => (String(x || '').match(/[\p{L}\p{N}]/u) || [''])[0].toUpperCase()).filter(Boolean).map((c) => c + '.').join(' ') || '?';
// Verification codes in email subjects ("Your FundedSky code: 252365") are not copied
const noCodes = (s) => String(s || '').replace(/\d{4,}/g, '••••');
const pick = (o, keys) => { const r = {}; keys.forEach((k) => { if (o && o[k] !== undefined) r[k] = o[k]; }); return r; };

// Audit entries: who did it is shown as a role only, and only these details are copied (never staff names, staff reasons,
// notes, IP addresses or other people's ids)
const AUDIT_KEYS = ['amount', 'from', 'to', 'after', 'before', 'days', 'change', 'floor', 'set', 'was', 'charge', 'code', 'tier', 'card', 'on', 'kind', 'label', 'pct', 'size', 'status', 'fields', 'images', 'image', 'delta', 'value', 'priority', 'points', 'credits', 'type', 'live', 'solve', 'chat', 'req'];
// Settings that are sign-in identifiers or internal flags, not the trader's preferences
const SETTINGS_OUT = ['googleSub', 'mock'];

async function kv(c, k) { const r = await c.one('SELECT v FROM kv WHERE k=$1', [k]); return r ? r.v : null; }

// The file: the trader's own data only. c is a db or transaction handle.
async function build(c, uid) {
  const u = await c.one('SELECT * FROM users WHERE id=$1', [uid]); if (!u) bad('User not found', 404);
  // Help Center votes are saved as 'ic:<Intercom article id>' (server/support.js): the file shows the article's title
  const hc = await require('./helpcenter').load().catch(() => null); const helpTitle = (t) => { const m = /^ic:(\d+)$/.exec(String(t)); const a = m && hc && hc.articles.find((x) => x.id === m[1]); return a ? a.title : m ? 'Help Center article ' + m[1] : t; };
  const [accts, orders, pays, methods, tickets, notes, plog, packs, cards, coupons, sessions, outbox, votes, ranks, news] = await Promise.all([
    c.all('SELECT * FROM accounts WHERE user_id=$1 ORDER BY created_at', [uid]),
    c.all('SELECT * FROM orders WHERE user_id=$1 ORDER BY created_at', [uid]),
    c.all('SELECT * FROM payouts WHERE user_id=$1 ORDER BY requested_at', [uid]),
    c.all('SELECT * FROM payout_methods WHERE user_id=$1 ORDER BY created_at', [uid]),
    c.all('SELECT * FROM tickets WHERE user_id=$1 ORDER BY created_at', [uid]),
    c.all('SELECT title, body, go, read, created_at FROM notifications WHERE user_id=$1 ORDER BY created_at', [uid]),
    c.all('SELECT label, delta, kind, created_at FROM points_log WHERE user_id=$1 ORDER BY created_at, id', [uid]),
    c.all('SELECT id, pack, name, odds, source, price, status, created_at, opened_at FROM user_packs WHERE user_id=$1 ORDER BY created_at', [uid]),
    c.all('SELECT card, rarity, data, pack_id, status, used_on, used_at, coupon, created_at, revealed_at FROM user_cards WHERE user_id=$1 ORDER BY created_at', [uid]),
    c.all('SELECT code, label, kind, pct, size, used, source, created_at, expires_at FROM coupons WHERE user_id=$1 ORDER BY created_at', [uid]),
    c.all('SELECT ua, ip, created_at, seen_at, expires_at FROM sessions WHERE user_id=$1 ORDER BY created_at', [uid]),
    c.all('SELECT subject, template, status, created_at FROM outbox WHERE user_id=$1 OR lower(to_email)=lower($2) ORDER BY id', [uid, u.email]),
    c.all('SELECT title, vote, updated_at FROM article_votes WHERE user_id=$1 ORDER BY updated_at', [uid]),
    c.all('SELECT comp, day, rk, n, pnl FROM comp_ranks WHERE user_id=$1 ORDER BY comp, day', [uid]),
    c.one('SELECT src, created_at, unsub_at FROM newsletter WHERE lower(email)=lower($1)', [u.email])
  ]);
  const aids = accts.map((a) => a.id); const tids = tickets.map((t) => t.id);
  const [trades, days, oldTrades, oldDays, voided, msgs, files] = await Promise.all([
    c.all('SELECT account_id, ts, day, instrument, side, qty, pnl, hold_min, tag, note, over_limit FROM trades WHERE account_id = ANY($1) ORDER BY ts, id', [aids]),
    c.all('SELECT account_id, day, pnl, n_trades, eod_balance, floor, closed FROM days WHERE account_id = ANY($1) ORDER BY day', [aids]),
    c.all('SELECT account_id, attempt, ts, day, instrument, side, qty, pnl, hold_min, tag, note FROM trades_reset WHERE account_id = ANY($1) ORDER BY ts, id', [aids]),
    c.all('SELECT account_id, attempt, day, pnl, n_trades, eod_balance, floor, closed FROM days_reset WHERE account_id = ANY($1) ORDER BY attempt, day', [aids]),
    c.all('SELECT account_id, ts, day, instrument, side, qty, pnl, hold_min, reason, phase, voided_at FROM trades_void WHERE account_id = ANY($1) ORDER BY ts, id', [aids]),
    // internal staff notes are never shown to the trader, so they are not in the file either
    c.all('SELECT ticket_id, author_id, staff, body, created_at FROM ticket_msgs WHERE ticket_id = ANY($1) AND internal=false ORDER BY created_at, id', [tids]),
    c.all('SELECT f.ticket_id, f.name, f.mime, f.size, f.created_at, f.removed_at FROM ticket_files f JOIN ticket_msgs m ON m.id=f.msg_id WHERE f.ticket_id = ANY($1) AND m.internal=false ORDER BY f.id', [tids])
  ]);
  const by = (rows, k) => { const o = {}; rows.forEach((r) => { (o[r[k]] = o[r[k]] || []).push(r); }); return o; };
  const strip = (rows, k) => rows.map((r) => { const x = Object.assign({}, r); delete x[k]; return x; });
  const tradesBy = by(trades, 'account_id'); const daysBy = by(days, 'account_id'); const oldTBy = by(oldTrades, 'account_id'); const oldDBy = by(oldDays, 'account_id'); const voidBy = by(voided, 'account_id');
  const msgsBy = by(msgs, 'ticket_id'); const filesBy = by(files, 'ticket_id');

  // Payout destinations: the stored one (encrypted) or the masked label, cut to its last 4 characters either way
  // (a label without a destination, like a plain "Rise", gives null rather than four letters of the rail's name)
  const I = require('./integrations'); const dest = (enc, label) => { let d = ''; try { d = enc ? I.dec(enc) : ''; } catch (e) { d = ''; } if (!d) { const m = /·\s*(.+)$/.exec(String(label || '')); d = m ? m[1] : ''; } return tail4(d) || null; };

  // Affiliate and referral data. Referred people appear as initials only; commission orders without the buyer.
  const AFF = require('./affiliates'); const affRow = await AFF.any(uid);
  let affiliate = null;
  if (affRow) {
    const sum = await AFF.summary(uid).catch(() => null); const os = await AFF.orders([uid]).catch(() => []);
    const pays2 = ((await kv(c, 'store.affiliate.payments')) || []).filter((p) => p && p.user === uid);
    affiliate = { code: affRow.code, status: affRow.status, tier: affRow.tier || null, since: affRow.since || null, website: affRow.where || null, pauses: affRow.pauses || [],
      summary: sum ? pick(sum, ['code', 'status', 'tier', 'rate', 'disc', 'sales90', 'sales', 'refunds', 'refundRate', 'revenue', 'earned', 'held', 'paid', 'owed']) : null,
      commissionOrders: os.filter((o) => o.aff === uid).map((o) => ({ paidAt: iso(o.paid_at), total: o.total, status: o.status, refundedAt: iso(o.refunded_at), commission: o.amt })),
      commissionPayments: pays2.map((p) => ({ at: p.at, amount: Number(p.amount) || 0, note: p.note || '' })) };
  }
  const refs = await c.all("SELECT u.first, u.last, u.created_at, EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='paid') bought FROM users u WHERE u.referred_by=$1 ORDER BY u.created_at", [uid]);
  const clickKeys = [u.ref_code, affRow && affRow.code].filter(Boolean).map((x) => 'REFCLICKS.' + String(x).toUpperCase());
  const clicks = {}; (clickKeys.length ? await c.all('SELECT v FROM kv WHERE upper(k) = ANY($1)', [clickKeys]) : []).forEach((r) => Object.entries(r.v || {}).forEach(([d, n]) => { clicks[d] = (clicks[d] || 0) + (+n || 0); }));

  // Requests the trader made: privacy requests and account changes (without the staff member who handled them)
  const dreq = ((await kv(c, 'store.users.datareq')) || []).filter((x) => x && x.uid === uid).map((x) => pick(x, ['id', 'type', 'at', 'st', 'note', 'doneAt']));
  const chg = ((await kv(c, 'store.users.changes')) || []).filter((x) => x && x.uid === uid).map((x) => pick(x, ['id', 'type', 'from', 'to', 'at', 'st']));
  const devices = (await kv(c, 'devices.' + uid)) || [];

  // Audit entries about the trader: their own actions, and staff or system actions on their profile, accounts, orders, payouts
  // and tickets. A numeric target means a user for user.* actions and a ticket for ticket.* ones, so each is matched by its kind.
  // Left out: staff work the trader never sees (internal ticket notes, staff notes on the profile, staff opening the profile).
  const audit = await c.all(`SELECT a.created_at, a.action, a.target, a.meta, a.actor_id, s.role FROM audit a LEFT JOIN users s ON s.id=a.actor_id
    WHERE a.action NOT IN ('ticket.note', 'user.view', 'user.note', 'user.note.delete') AND (a.actor_id=$1 OR a.target=$3
      OR (a.target=$2 AND (a.action LIKE 'user.%' OR a.action LIKE 'ui.user.%' OR a.action LIKE 'privacy.%'))
      OR (a.action LIKE 'approval.%' AND a.target LIKE '%:' || $2)
      OR (a.action LIKE 'account.%' AND a.target = ANY($4)) OR (a.action LIKE 'order.%' AND a.target = ANY($5))
      OR (a.action LIKE 'payout.%' AND a.target = ANY($6)) OR (a.action LIKE 'ticket.%' AND a.target = ANY($7)))
    ORDER BY a.id`, [uid, String(uid), u.tid, aids, orders.map((o) => o.code), pays.map((p) => p.code), tids.map(String)]);
  const who = (a) => (a.actor_id === uid ? 'you' : !a.actor_id ? 'system' : a.role === 'trader' ? 'another user' : a.role || 'staff');
  // "on" is shown only when it is the trader's own thing for that kind of action (another trader's id, as on a refused
  // download, is left out). to/from are dropped on tickets (an assignee is a staff id) and whenever they are a bare id.
  const cardIds = (await c.all('SELECT id FROM user_cards WHERE user_id=$1', [uid])).map((x) => String(x.id));
  const OWN = { 'ticket.': tids.map(String), 'account.': aids, 'order.': orders.map((o) => o.code), 'payout.': pays.map((p) => p.code), 'card.': cardIds,
    'user.': [String(uid), u.tid], 'ui.user.': [String(uid), u.tid], 'privacy.': [String(uid), u.tid].concat(dreq.map((x) => x.id)) };
  const ALL_OWN = new Set([].concat(...Object.values(OWN)));
  const auditOn = (a) => { const k = Object.keys(OWN).find((p) => a.action.startsWith(p)); return (k ? OWN[k].includes(a.target) : ALL_OWN.has(a.target)) ? a.target : null; };
  const auditMeta = (a) => { const m = a.meta; if (!m || typeof m !== 'object' || Array.isArray(m)) return {}; const r = pick(m, AUDIT_KEYS);
    ['to', 'from'].forEach((k) => { if (k in r && (a.action.startsWith('ticket.') || r[k] == null || /^\d+$/.test(String(r[k])))) delete r[k]; }); return r; };

  const settings = Object.assign({}, u.settings || {}); SETTINGS_OUT.forEach((k) => delete settings[k]);
  // readable names (and no "mfa" key names, which are for the sign-in secrets left out below)
  if ('mfaPay' in settings) { settings.twoStepForPayouts = settings.mfaPay; delete settings.mfaPay; }
  const K = u.kyc || {};
  const ORDER_META = ['accounts', 'addons', 'coupon', 'credits', 'creditsAdded', 'earned', 'refundReason', 'canceledWhy', 'lastDecline'];

  return {
    about: {
      generatedAt: new Date().toISOString(), trader: u.tid, format: 'JSON, UTF-8. Dates are ISO 8601 (UTC). Money is in US dollars.',
      leftOut: 'Your sign-in credentials (we only keep a scrambled copy), two-step login keys and backup codes, login and download keys, payment provider references, identity document images, internal staff notes, and other people\'s details (people you referred are shown by initials only).'
    },
    profile: { traderId: u.tid, email: u.email, firstName: u.first, lastName: u.last, country: u.country, phone: u.phone, emailVerified: u.verified, status: u.status, memberSince: iso(u.created_at), lastLogin: iso(u.last_login),
      twoStepLoginOn: !!u.mfa_on, referralCode: u.ref_code || null, referredByAFriend: !!u.referred_by, creditsBalance: u.points, taxFormStatus: u.tax_status, riseStatus: u.rise_status,
      discord: u.discord_id ? { id: u.discord_id, username: u.discord_username, linkedAt: iso(u.discord_linked_at), shareWins: !!u.discord_share_wins, roles: u.discord_roles || [] } : null },
    settings,
    consents: { agreements: u.agreements || {}, marketingEmails: settings.nMkt !== false, newsEmails: settings.nNews !== false, newsletter: news ? { source: news.src, joined: iso(news.created_at), unsubscribed: iso(news.unsub_at) } : null },
    identityCheck: { status: u.kyc_status, provider: K.provider || null, checkedAt: K.at || null, name: K.name || null, dateOfBirth: K.dob || null, country: K.country || null, idType: K.idType || null, idLast4: K.idLast4 || null },
    accounts: accts.map((a) => ({ id: a.id, plan: a.plan, size: a.size, platform: a.platform, kind: a.kind, phase: a.phase, startBalance: num(a.start_bal), balance: num(a.balance), highestEndOfDay: num(a.peak_eod), floor: num(a.floor),
      daysTraded: a.days_traded, bestDay: num(a.best_day), payoutCount: a.payout_count, paidTotal: num(a.paid_total), resets: a.reset_count, freeResets: a.free_resets, addons: a.addons, perks: a.perks, fees: a.fees, steps: a.steps,
      competition: a.comp || null, breachReason: a.breach_reason || null, parentAccount: a.parent_id || null, openedAt: iso(a.created_at), passedAt: iso(a.passed_at), fundedAt: iso(a.funded_at), breachedAt: iso(a.breached_at), closedAt: iso(a.closed_at), resetAt: iso(a.reset_at), reinstatedAt: iso(a.reinstated_at),
      rulesSnapshot: a.rs || null, ruleChangesByRisk: a.ovr || null,
      trades: strip(tradesBy[a.id] || [], 'account_id'), days: strip(daysBy[a.id] || [], 'account_id'),
      earlierAttempts: { trades: strip(oldTBy[a.id] || [], 'account_id'), days: strip(oldDBy[a.id] || [], 'account_id') }, tradesThatDidNotCount: strip(voidBy[a.id] || [], 'account_id') })),
    orders: orders.map((o) => Object.assign({ code: o.code, kind: o.kind, lines: o.lines, items: o.items, subtotal: num(o.subtotal), discount: num(o.discount), total: num(o.total), promoCode: o.promo || null, status: o.status, paymentMethod: o.pay_method,
      createdAt: iso(o.created_at), paidAt: iso(o.paid_at), refundedAt: iso(o.refunded_at) }, pick(o.meta || {}, ORDER_META))),
    payouts: pays.map((p) => ({ code: p.code, account: p.account_id, number: p.number, gross: num(p.gross), split: p.split, amount: num(p.amount), rail: p.rail, destination: dest(p.dest, p.method), status: p.status, batch: p.batch || null, note: p.note || '',
      blockchainTx: p.tx_hash || null, requestedAt: iso(p.requested_at), approvedAt: iso(p.approved_at), paidAt: iso(p.paid_at), deniedAt: iso(p.denied_at), failedAt: iso(p.failed_at) })),
    payoutMethods: methods.map((m) => ({ rail: m.rail, destination: dest(m.dest, m.label), default: m.is_default, usableFrom: iso(m.unlock_at), addedAt: iso(m.created_at) })),
    supportTickets: tickets.map((t) => ({ id: t.id, subject: t.subject, category: t.category, channel: t.channel, status: t.status, priority: t.priority, createdAt: iso(t.created_at), updatedAt: iso(t.updated_at), rating: t.rating || null,
      messages: (msgsBy[t.id] || []).map((m) => ({ from: m.author_id === uid ? 'you' : m.staff ? 'FundedSky support' : m.author_id ? 'FundedSky' : (t.guest_name ? 'you' : 'FundedSky'), at: iso(m.created_at), text: m.body })),
      attachments: (filesBy[t.id] || []).map((f) => (f.removed_at ? { removed: true, at: iso(f.created_at) } : { name: f.name, type: f.mime, bytes: f.size, at: iso(f.created_at) })) })),
    notifications: notes.map((n) => ({ title: n.title, text: n.body, read: n.read, at: iso(n.created_at) })),
    credits: { balance: u.points, history: plog.map((p) => ({ label: p.label, change: p.delta, kind: p.kind, at: iso(p.created_at) })) },
    packs: packs.map((p) => ({ id: p.id, pack: p.pack, name: p.name, odds: p.odds, source: p.source, priceCredits: p.price, status: p.status, at: iso(p.created_at), openedAt: iso(p.opened_at) })),
    cards: cards.map((x) => ({ card: x.card, rarity: x.rarity, details: x.data, fromPack: x.pack_id, status: x.status, usedOn: x.used_on, usedAt: iso(x.used_at), discountCode: x.coupon || null, at: iso(x.created_at), revealedAt: iso(x.revealed_at) })),
    discountCodes: coupons.map((x) => ({ code: x.code, label: x.label, kind: x.kind, percent: num(x.pct), size: x.size, used: x.used, source: x.source, at: iso(x.created_at), expires: iso(x.expires_at) })),
    affiliate,
    referrals: { code: u.ref_code || null, linkClicksByDay: clicks, people: refs.map((r) => ({ name: initials(r.first, r.last), joined: iso(r.created_at), bought: r.bought })) },
    competitions: { entries: settings.comps || {}, ranksByDay: ranks.map((r) => ({ competition: r.comp, day: r.day, rank: r.rk, of: r.n, pnl: num(r.pnl) })) },
    logins: { sessions, devices },
    emailsWeSent: outbox.map((o) => ({ subject: noCodes(o.subject), template: o.template, status: o.status, at: iso(o.created_at) })),
    articleVotes: votes.map((v) => ({ article: helpTitle(v.title), vote: v.vote, at: iso(v.updated_at) })),
    requests: { privacy: dreq, accountChanges: chg },
    activityLog: audit.map((a) => { const on = auditOn(a); const d = auditMeta(a); if (!on) delete d.req; return { at: iso(a.created_at), by: who(a), action: a.action, on, details: d }; })
  };
}

// Users › Privacy Requests › Generate Export: builds the file, closes the request and its ticket with a staff message, and tells the trader
async function generate(actor, reqId) {
  const exp = new Date(Date.now() + DAYS * 864e5);
  const out = await db.tx(async (c) => {
    const row = await c.one("SELECT v FROM kv WHERE k='store.users.datareq' FOR UPDATE"); const all = row && Array.isArray(row.v) ? row.v : [];
    const i = all.findIndex((x) => x && x.id === reqId); if (i < 0) bad('Request not found', 404); const r0 = all[i];
    if (r0.type !== TYPE) bad('Only a request for a copy of data gets an export.');
    if (r0.st === 'done') bad('This request is already done.');
    const u = await c.one('SELECT id, email, tid FROM users WHERE id=$1', [r0.uid]); if (!u) bad('User not found', 404);
    if (/@deleted\.fundedsky\.invalid$/i.test(u.email)) bad('This trader\'s personal data was deleted, so there is nothing to export.');
    const file = Buffer.from(JSON.stringify(await build(c, u.id), null, 2), 'utf8');
    const e = await c.one('INSERT INTO data_exports(req_id,user_id,data,size,created_by,expires_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id', [r0.id, u.id, file, file.length, actor.id, exp]);
    const msg = `Your data export is ready. Download it from Settings › Privacy in your dashboard. The download works once and is available until ${day(exp)}. If it runs out, ask for a new copy there.`;
    all[i] = Object.assign({}, r0, { st: 'done', note: `Export generated ${day(new Date())}.`, by: `${actor.first} ${actor.last}`.trim(), doneAt: new Date().toISOString(), exportId: e.id });
    await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='store.users.datareq'", [JSON.stringify(all)]);
    const t = r0.ticket ? await c.one('SELECT id FROM tickets WHERE id=$1 AND user_id=$2 FOR UPDATE', [r0.ticket, r0.uid]) : null;
    if (t) { await c.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,$2,true,$3)', [t.id, actor.id, msg]); await c.q("UPDATE tickets SET status='solved', updated_at=now(), assignee=COALESCE(assignee,$2) WHERE id=$1", [t.id, actor.id]); }
    await require('./core').notify(c, u.id, 'Your data export is ready', `Download it from Settings › Privacy. It works once, until ${day(exp)}.`, 'settings?tab=privacy');
    return { uid: u.id, size: file.length, ticket: t && t.id, note: all[i].note };
  });
  // the email links to the Privacy page; the download itself needs the trader signed in
  require('./mail').t('export', out.uid, { url: `${require('./auth').BASE()}/app#settings?tab=privacy` });
  await require('./core').audit(actor.id, 'privacy.export.generate', String(out.uid), { req: reqId, size: out.size, expires: exp.toISOString(), ticket: out.ticket });
  return { ok: true, note: out.note, expires: exp.toISOString() };
}

const live = (e) => e && !e.downloaded_at && !e.removed_at && new Date(e.expires_at) > new Date();
const stateOf = (e) => (e.downloaded_at ? 'downloaded' : live(e) ? 'ready' : 'expired');

// Settings › Privacy: the newest export, or the open request
async function forTrader(uid) {
  const open = ((await kv(db, 'store.users.datareq')) || []).find((x) => x && x.uid === uid && x.type === TYPE && x.st !== 'done');
  const e = await db.one('SELECT created_at, expires_at, downloaded_at, removed_at FROM data_exports WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [uid]);
  if (open && (!e || new Date(open.at) > new Date(e.created_at))) return { st: 'requested', at: day(open.at), due: day(new Date(open.at).getTime() + 30 * 864e5) };
  if (!e) return { st: 'none' };
  return { st: stateOf(e), made: day(e.created_at), expires: day(e.expires_at), downloaded: e.downloaded_at ? day(e.downloaded_at) : '' };
}

// Download button: a fresh one-time token for the trader's live export. Only its hash is kept; a new one replaces the old.
async function link(user) {
  const t = crypto.randomBytes(32).toString('base64url');
  const r = await db.q('UPDATE data_exports SET token_hash=$2 WHERE id=(SELECT id FROM data_exports WHERE user_id=$1 AND downloaded_at IS NULL AND removed_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1)', [user.id, hash(t)]);
  if (!r.rowCount) bad('There is no data export ready to download. Ask for a new copy below.', 404);
  return { url: '/api/privacy/export/download', t };
}

// POST /api/privacy/export/download with { t } in the body (signed in; never in the address, so it stays out of logs). The export is claimed, marked used and its file deleted in one
// transaction before it is sent, so two downloads at once can never both get it.
async function download(req, res) {
  const no = (code, error) => res.status(code).set('Cache-Control', 'no-store').json({ error });
  const t = String((req.body || {}).t || ''); if (!/^[A-Za-z0-9_-]{40,64}$/.test(t)) return no(404, 'This download link is not valid. Open Settings › Privacy and press Download again.');
  const r = await db.tx(async (c) => {
    const e = await c.one('SELECT id, req_id, user_id, data, size, expires_at, downloaded_at, removed_at FROM data_exports WHERE token_hash=$1 FOR UPDATE', [hash(t)]);
    if (!e) return { code: 404 };
    if (e.user_id !== req.user.id) return { code: 404, other: e.user_id, req: e.req_id };
    if (e.downloaded_at) return { code: 410, msg: 'This export was already downloaded. Each copy downloads once. Ask for a new copy in Settings › Privacy.' };
    if (!live(e) || !e.data) return { code: 410, msg: 'This export has expired. Ask for a new copy in Settings › Privacy.' };
    await c.q('UPDATE data_exports SET downloaded_at=now(), removed_at=now(), data=NULL WHERE id=$1', [e.id]);
    return { e };
  });
  if (r.code) {
    // someone signed in as another person used this trader's link: kept for the owner and Support to see
    if (r.other) await require('./core').audit(req.user.id, 'privacy.export.refused', String(r.other), { req: r.req, why: 'not the owner' });
    return no(r.code, r.msg || 'This download link is not valid. Open Settings › Privacy and press Download again.');
  }
  await require('./core').audit(req.user.id, 'privacy.export.download', String(req.user.id), { req: r.e.req_id, size: r.e.size });
  send(res, r.e.data, `fundedsky-data-${req.user.tid}-${new Date().toISOString().slice(0, 10)}.json`);
}
function send(res, buf, name) {
  res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(buf.length), 'Content-Disposition': `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
  res.end(buf);
}

// Back office: the state of each request's export (never the file)
async function staffList() {
  const rows = await db.all('SELECT req_id, user_id, size, created_at, expires_at, downloaded_at, removed_at FROM data_exports ORDER BY created_at DESC LIMIT 2000');
  return { rows: rows.map((e) => ({ req: e.req_id, user: e.user_id, size: e.size, st: stateOf(e), made: iso(e.created_at), expires: iso(e.expires_at), downloaded: iso(e.downloaded_at), hasFile: !e.removed_at })) };
}
// Admins only, with a reason: the file itself (it stays available to the trader). Sent as an attachment by the route (send).
async function adminFile(actor, reqId, reason) {
  const e = await db.one('SELECT id, user_id, data, size, expires_at, downloaded_at, removed_at FROM data_exports WHERE req_id=$1', [reqId]); if (!e) bad('No export was made for this request.', 404);
  if (!live(e) || !e.data) bad('This export\'s file is gone: it was downloaded by the trader or it expired.', 410);
  const u = await db.one('SELECT tid FROM users WHERE id=$1', [e.user_id]);
  await require('./core').audit(actor.id, 'privacy.export.staff_download', String(e.user_id), { req: reqId, reason, size: e.size });
  return { name: `fundedsky-data-${(u || {}).tid || e.user_id}.json`, data: e.data };
}

// Files of downloaded or expired exports are deleted (the row stays, so staff still see what happened)
async function cleanup() {
  const r = await db.q('UPDATE data_exports SET data=NULL, removed_at=COALESCE(removed_at, now()) WHERE data IS NOT NULL AND (downloaded_at IS NOT NULL OR expires_at <= now())');
  return r.rowCount;
}
async function readyFor(uid) { return !!(await db.one('SELECT 1 FROM data_exports WHERE user_id=$1 AND downloaded_at IS NULL AND removed_at IS NULL AND expires_at > now() LIMIT 1', [uid])); }

module.exports = { build, generate, forTrader, link, download, send, staffList, adminFile, cleanup, readyFor, TYPE, DAYS };
