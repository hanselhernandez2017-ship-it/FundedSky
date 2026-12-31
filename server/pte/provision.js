'use strict';
// Paper Trading Engine (PTE) provisioning: opening the engine account of a new prop account. Plan: /tmp/team/pte/plan.md, 1.5.
//
// enqueue(c, a, { S, req?, actor })   inside the purchase transaction (bridge.openFor, when server/pte/switch.js picks 'pte'). Writes the
//     trade_accounts row (engine 'pte', ext_id fs-<accounts.id>, status 'provisioning', ext_cfg = the AccountConfig) and a
//     pte_provision row holding the full CreateAccountRequest, and marks accounts.engine 'pte'. No network call inside the
//     transaction: a rollback leaves nothing behind. A repeat (retried webhook) returns the existing row with created false.
// run()   the worker (after commit, every 5 s, at boot). Claims due rows with FOR UPDATE SKIP LOCKED and pushes next_at forward, so
//     two app instances (Railway during a deploy) never send the same row at once; then POST /v1/accounts with the stored body
//     (the same body every time, so a retry is a replay, never a second account):
//       201 / 200 replayed   -> activate: trade account 'active', first trade day, outbox 'opened' (bridge delivers it), done.
//       202 pending          -> 'pending' with the commandId; the same body is sent again later (200 replay once it exists).
//       409                  -> GET the account and compare trader, balance and every config field we sent: same -> activate;
//                               not readable yet (404) -> retry; different -> 'failed' + risk alert (never overwritten).
//       422 / 400            -> 'failed' + risk alert, no retry (our config was refused; staff fix and requeue).
//       401/403/429/5xx/timeout/uncertain/not configured -> retry with backoff (5 s doubling, at most 5 minutes); one alert
//                               after ALERT_AT tries. An uncertain POST is safe to repeat: same id and body.
//   Platform API v1 (Dec 31 2026), before the first POST of a row:
//     - the thin-market screen: a body whose tradingProfile has the threshold but no snapshot (config.js draft) is resolved once with
//       POST /v1/trading-profiles/resolve; the answer is saved in the stored body and ext_cfg (audit pte.provision.thin) and that body
//       is sent from then on, so a retry stays a replay. 5xx/429/202/timeout -> retry (nothing created); 400/422 -> 'failed' + alert.
//     - config.validate(final): the API has no preview for a create, so our copy of its rules is the last check; refused -> 'failed'
//       + alert, never posted.
//     - purchaseId o<order>.<account> (one account per purchase and phase on the engine; one order can open several accounts). A
//       funded account with no order of its own uses its evaluation's order (core.rootOrderId); a funded account is never sent without.
//   Every outcome is audited on the FundedSky account (pte.provision.*). Errors are kept as plain sentences with the engine's
//   code; never a header, token or response body.
// verify()   the read-back (gap G4), run by the worker after each pass: every row that is 'done' (opened by 201/200, a 409 match,
//     or the journal's ACCOUNT_CREATED in ingest.js) and not read back yet is claimed (SKIP LOCKED, 60 s lease), its engine account is
//     read (GET /v1/accounts/{id}) and compared with the body we sent, against effectiveConfig (the engine's active terms with its
//     defaults; config only when an older engine sends none): every field we sent (decimals as numbers), plus the rules we do not have
//     that are on although we did not send them (EFFECTIVE_OFF: minTradingDays, inactivityDays, maxPhaseDays, shortHold, ...). Entries
//     are { key, field, sent, held } (key as lane E's reconcile effectiveDiffs). The record is kept (pte_provision.held, verify_diff)
//     for the dashboard and Back Office.
//       same          -> verify 'ok', audit pte.provision.verified.
//       different     -> verify 'mismatch', audit pte.provision.config_mismatch + risk alert. Alert only (owner Q2): the account
//                        stays open and nothing is changed on either side.
//       not readable  -> retried with backoff (404 right after creation, 5xx, not configured); one alert after VERIFY_ALERT_AT
//                        tries; after VERIFY_MAX 'unread' (audited, alert; the nightly reconciliation still compares the config).
//     Never blocks the trader: the account is already active. Each outcome is written once (WHERE verify IS NULL), so a second
//     instance or a retry after a crash never writes a second audit row or alert.
// previewRules(extId, req)   POST /v1/accounts/{id}/rules/preview for a rule change on an open account (nothing changes); see below.
// resolveBody(body)   the thin-market screen for a stored body, no database write (sendOne and tests).
// created(t, accountId, event)   for the ingester (lane 10): ACCOUNT_CREATED seen in the journal activates the same way (idempotent).
// on('active', fn({ acctId, extId, fsAccount }))   after an activation commits (the ingester follows the account from here).

const EventEmitter = require('events');
const db = require('../db');
const ids = require('./ids');
const CFG = require('./config');
const R = require('../rules');

const ev = new EventEmitter();
const MAX_BACKOFF = 300e3;
const ALERT_AT = 10;
const CLAIM_SEC = 60;
const r6 = (x) => Math.round(Number(x) * 1e6) / 1e6;
const client = () => require('./client');
const backoffMs = (tries) => Math.min(MAX_BACKOFF, 5000 * 2 ** Math.max(0, tries - 1));
const alert = (text) => require('../integrations').alert('risk', text).catch(() => {});

// Our manual thin markets (trade.cfg thinMarkets: our ids; thinDexes 'xyz': every stock, index and commodity) as engine ids the
// profile lists (an id the engine does not list is left out, so the engine never refuses the request for it)
function thinIdsOf(v) {
  const CLS = require('./classes'); const INS = require('./instruments'); const PR = require('./profile'); const out = new Set();
  for (const id of Array.isArray(v.thinMarkets) ? v.thinMarkets : []) {
    const row = CLS.ofId(INS.canon(id)); const pid = row ? row.base + 'USDT-PERP' : INS.toPte(id);
    if (pid && PR.ofId(pid)) out.add(pid);
  }
  if ((Array.isArray(v.thinDexes) ? v.thinDexes : []).some((d) => String(d).toLowerCase() === 'xyz')) for (const r of Object.values(PR.ROWS)) if (r.fee === 'NON_CRYPTO') out.add(r.id);
  return [...out].sort();
}
// The funded switch (kv pte.funded = { on: true }): OFF unless written exactly so (owner Dec 29 / Dec 31 2026: funded stays on SkyX)
const fundedOn = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && v.on === true;
// What the engine is told, from our engine's settings (kv trade.cfg), so both engines run the same numbers: fees (both pairs),
// position cap, open orders, slippage bound, thin screen; and the funded switch
async function cfgOpts(q) {
  const r = await q.one("SELECT v FROM kv WHERE k='trade.cfg'").catch(() => null); const v = (r && r.v) || {}; const o = {};
  for (const k of ['takerBps', 'makerBps', 'tradfiTakerBps', 'tradfiMakerBps', 'maxPositionNotional', 'minNotional', 'maxOpenOrders', 'maxSlipPct', 'thinVolume', 'thinMaxLev']) if (v[k] != null && v[k] !== '' && Number.isFinite(+v[k]) && +v[k] >= 0) o[k] = +v[k];
  const thin = thinIdsOf(v); if (thin.length) o.thinIds = thin;
  const f = await q.one("SELECT v FROM kv WHERE k='pte.funded'").catch(() => null); o.fundedOnEngine = fundedOn(f && f.v);
  return o;
}

// The engine's purchase key: our order id plus the account id. The engine binds one account per purchaseId and phase, and one order
// can open several accounts in the same phase (a cart, a bundle), so the order id alone would refuse the second one (409).
const purchaseIdOf = (a) => { if (!a || a.order_id == null || a.order_id === '' || !a.id) return null; const s = `o${a.order_id}.${a.id}`; return /^[A-Za-z0-9._:-]{1,64}$/.test(s) ? s : null; };

// The CreateAccountRequest for a FundedSky account and its snapshot (throws on a snapshot the engine must never get).
// resolve: the thin-market screen still to run before the first send (see sendOne)
async function requestFor(q, a, S) {
  const m = CFG.configFor(S, await cfgOpts(q));
  const body = { accountId: ids.account(a.id), traderId: ids.trader(a.user_id), initialBalance: m.initialBalance, config: m.config };
  // an account with no order of its own (a funded account opened by the agreement or staff Fund) carries the order of the evaluation
  // it came from (core.rootOrderId: parent, then Phase 1): o<that order>.<this account>, a key of its own on the engine
  let pid = purchaseIdOf(a);
  if (!pid && a && a.id && (a.order_id == null || a.order_id === '')) pid = purchaseIdOf({ id: a.id, order_id: await require('../core').rootOrderId(q, a) });
  if (pid) body.purchaseId = pid;
  // a funded account is never sent without one (owner Dec 31 2026): the caller (bridge.openFor) opens it on SkyX instead
  else if (S && S.kind === 'funded') throw new Error('a funded account needs a purchaseId (no order found for it or its evaluation)');
  return { body, unsupported: m.unsupported, resolve: m.resolve };
}

async function enqueue(c, a, o = {}) {
  const S = o.S || o.rules; if (!S || S.mode !== 'perps') throw new Error('pte provision: a perps rules snapshot is needed');
  const uid = parseInt(a.user_id, 10); const fsId = String(a.id || '');
  const { body, unsupported } = o.req || await requestFor(c, a, S);
  const start = r6(S.start); const kind = S.kind;
  const ta = await c.one(`INSERT INTO trade_accounts(user_id,kind,fs_account,start_balance,balance,rules,day_start_equity,day_start_at,high_water,engine,ext_id,status,ext_cfg)
    VALUES($1,$2,$3,$4,$4,$5,$4,$6,$4,'pte',$7,'provisioning',$8) ON CONFLICT (fs_account) WHERE fs_account IS NOT NULL DO NOTHING RETURNING *`,
  [uid, kind, fsId, start, JSON.stringify(S), R.utcMidnight(new Date()), body.accountId, JSON.stringify(body.config)]);
  if (!ta) {
    const old = await c.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [fsId]);
    if (!old || old.user_id !== uid) throw Object.assign(new Error('That FundedSky account already has a trade account for another trader.'), { status: 409 });
    return Object.assign(old, { created: false });
  }
  await c.q('INSERT INTO pte_provision(acct_id,ext_id,body) VALUES($1,$2,$3)', [ta.id, body.accountId, JSON.stringify(body)]);
  await c.q("UPDATE accounts SET engine='pte' WHERE id=$1", [fsId]);
  await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [o.actor || null, 'pte.provision.queued', fsId,
    JSON.stringify({ trade: 'T' + ta.id, ext: body.accountId, kind, start, phase: body.config.phase, why: o.why || null, unsupported: unsupported.map((x) => x.rule) })]);
  soon();
  return Object.assign(ta, { created: true });
}

// ---------- activation ----------
// In t: the trade account by PTE id, locked. -> { acctId, extId, fsAccount } when this call activated it, else null
async function activateIn(t, extId, o = {}) {
  const ta = await t.one('SELECT * FROM trade_accounts WHERE ext_id=$1 FOR UPDATE', [extId]); if (!ta) return null;
  await t.q("UPDATE pte_provision SET status='done', last_error=NULL, updated_at=now() WHERE acct_id=$1 AND status <> 'done'", [ta.id]);
  if (ta.status !== 'provisioning') return null;
  const now = new Date();
  // the day's base for the Daily Loss line: the starting balance when the row has none (an account made outside enqueue), so the
  // meter is right from the first minute, before the engine's first DAY_ROLLED
  await t.q("UPDATE trade_accounts SET status='active', ext_status='ACTIVE', day_start_equity=COALESCE(day_start_equity, start_balance), day_start_at=$2, updated_at=now() WHERE id=$1", [ta.id, R.utcMidnight(now)]);
  await t.q('INSERT INTO trade_days(acct_id,day,start_equity) VALUES($1,$2,$3) ON CONFLICT (acct_id,day) DO NOTHING', [ta.id, R.utcDay(now), r6(ta.start_balance)]);
  const S = ta.rules || {};
  await t.q('INSERT INTO trade_events(acct_id,fs_account,kind,key,data) VALUES($1,$2,$3,$4,$5) ON CONFLICT (key) WHERE key IS NOT NULL DO NOTHING', [ta.id, ta.fs_account, 'opened', 'opened:' + ta.fs_account,
    JSON.stringify({ fsAccount: ta.fs_account, kind: ta.kind, start: r6(ta.start_balance), plan: S.plan || null, size: S.size || null, user: ta.user_id, engine: 'pte', ext: extId })]);
  await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['pte.provision.done', ta.fs_account || 'T' + ta.id, JSON.stringify({ trade: 'T' + ta.id, ext: extId, via: o.via || 'create', seq: o.seq != null ? o.seq : undefined })]);
  return { acctId: Number(ta.id), extId, fsAccount: ta.fs_account };
}
function announce(r) {
  if (!r) return;
  try { require('../trade/bridge').drain().catch((e) => console.error('[pte] outbox', e.message)); } catch (e) { /* bridge not loaded */ }
  ev.emit('active', r);
}
async function activate(extId, o) { const r = await db.tx((t) => activateIn(t, extId, o)); announce(r); return r; }
// The ingester saw ACCOUNT_CREATED: same activation, in the ingester's transaction (announce after its commit with the return value)
async function created(t, accountId, event) { return activateIn(t, String(accountId || ''), { via: 'journal', seq: event && event.sequence != null ? Number(event.sequence) : undefined }); }

// ---------- worker ----------
async function note(row, set, msg, audit) {
  const ks = Object.keys(set);
  await db.tx(async (t) => {
    await t.q(`UPDATE pte_provision SET ${ks.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 AND status <> 'done'`, [row.id, ...ks.map((k) => set[k])]);
    if (audit) await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', [audit, row.fs_account || 'T' + row.acct_id, JSON.stringify({ trade: 'T' + row.acct_id, ext: row.ext_id, error: msg || undefined, tries: row.tries })]);
  });
}
const errText = (e) => (e && e.code ? `${e.message} (${e.code}${e.status ? ' ' + e.status : ''})${e.detail ? ': ' + e.detail : ''}` : String((e && e.message) || e)).slice(0, 400);
const decEq = (x, y) => (typeof x === 'string' || typeof x === 'number') && (typeof y === 'string' || typeof y === 'number') && x !== '' && y !== '' && Number.isFinite(Number(x)) && Number(x) === Number(y);
function same(x, y) {
  if (decEq(x, y)) return true;
  if (x && y && typeof x === 'object' && typeof y === 'object') return Object.keys(x).every((k) => same(x[k], y[k]));
  return x === y;
}
// The fields that differ between what we sent and the engine's account (only the fields we sent; the record may add defaults)
function diff(body, acct) {
  const out = [];
  if (!acct || acct.traderId !== body.traderId) out.push('traderId');
  if (!acct || !decEq(acct.initialBalance, body.initialBalance)) out.push('initialBalance');
  const rc = (acct && acct.config) || {};
  for (const k of Object.keys(body.config || {})) if (!same(body.config[k], rc[k])) out.push('config.' + k);
  return out;
}

// ---------- thin-market screen (POST /v1/trading-profiles/resolve) ----------
// The stored body still needs its volume screen: the profile carries the threshold without a snapshot time. Only a body that was never
// sent is in this state (sendOne resolves before the first POST and saves the answer), so resolving never changes a body the engine saw.
const needsResolve = (body) => { const t = body && body.config && body.config.tradingProfile; return isObj(t) && t.thinVolumeThresholdUsd != null && t.thinSnapshotUs == null; };
const isIds = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
// The engine's answer -> the profile to send unchanged, or null when it is not the profile we asked for
function resolvedProfile(asked, d) {
  const t = d && d.tradingProfile; const PR = require('./profile');
  if (!isObj(t) || t.version !== PR.VERSION || !isIds(t.thinInstrumentIds) || !Number.isInteger(t.thinSnapshotUs) || !isIds(t.volumeThinInstrumentIds)) return null;
  if (!decEq(t.thinVolumeThresholdUsd, asked.thinVolumeThresholdUsd)) return null;
  if (t.thinMaxLeverage != null && t.thinMaxLeverage !== asked.thinMaxLeverage) return null;
  if (!asked.thinInstrumentIds.every((x) => t.thinInstrumentIds.includes(x))) return null;
  return t;
}
// The stored body with the engine's thin-market screen in it -> { body, markets }. No database write. Throws the client's error
// (status 400/422: our request is wrong; anything else may be retried) or BAD_RESPONSE / PENDING (retry).
async function resolveBody(body) {
  const tp = body.config.tradingProfile;
  const asked = { thinVolumeThresholdUsd: tp.thinVolumeThresholdUsd, thinMaxLeverage: tp.thinMaxLeverage, thinInstrumentIds: tp.thinInstrumentIds || [] };
  const r = await client().call('POST', '/v1/trading-profiles/resolve', { as: AS, body: asked, read: true });
  if (r.pending) throw Object.assign(new Error('The engine has not answered the thin-market screen yet'), { code: 'PENDING' });
  const got = resolvedProfile(asked, r.data);
  if (!got) throw Object.assign(new Error('The engine answered the thin-market screen without the profile we asked for'), { code: 'BAD_RESPONSE' });
  const nb = JSON.parse(JSON.stringify(body)); nb.config.tradingProfile = got;
  return { body: nb, markets: Array.isArray(r.data.markets) ? r.data.markets : [] };
}
// -> true when row.body is resolved (by this call or another run), else the outcome of retry / fail
async function resolveFor(row, retry, fail) {
  let res; try { res = await resolveBody(row.body); } catch (e) {
    if (e && (e.status === 400 || e.status === 422)) return fail('the engine refused the thin-market screen: ' + errText(e));
    return retry(e);
  }
  const nb = res.body; const got = nb.config.tradingProfile; const mk = res.markets; const asked = row.body.config.tradingProfile;
  const saved = await db.tx(async (t) => {
    const u = await t.one(`UPDATE pte_provision SET body=$2, updated_at=now() WHERE id=$1 AND status IN ('queued','pending') AND (body->'config'->'tradingProfile'->'thinSnapshotUs') IS NULL RETURNING id`, [row.id, JSON.stringify(nb)]);
    if (!u) return false;
    await t.q('UPDATE trade_accounts SET ext_cfg=$2, updated_at=now() WHERE id=$1', [row.acct_id, JSON.stringify(nb.config)]);
    await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['pte.provision.thin', row.fs_account || 'T' + row.acct_id, JSON.stringify({ trade: 'T' + row.acct_id, ext: row.ext_id,
      threshold: got.thinVolumeThresholdUsd, maxLev: got.thinMaxLeverage != null ? got.thinMaxLeverage : asked.thinMaxLeverage, snapshotUs: got.thinSnapshotUs,
      thin: got.volumeThinInstrumentIds.length, manual: got.thinInstrumentIds.length, unread: mk.filter((m) => m && m.status !== 'FRESH').length, markets: mk.length })]);
    return true;
  });
  if (saved) { row.body = nb; return true; }
  // another run saved its answer first: send that one
  const cur = await db.one('SELECT body FROM pte_provision WHERE id=$1', [row.id]);
  if (cur && !needsResolve(cur.body)) { row.body = cur.body; return true; }
  return retry({ message: 'The thin-market screen could not be saved', code: 'NOT_SAVED' });
}

async function sendOne(row) {
  const C = client(); const ext = row.ext_id; const as = { role: 'platform', subject: ids.PLATFORM };
  const retry = (e, extra) => note(row, Object.assign({ status: extra && extra.status ? extra.status : row.status, next_at: new Date(Date.now() + backoffMs(row.tries)), last_error: errText(e) }, extra && extra.command_id ? { command_id: extra.command_id } : {}), errText(e),
    row.tries === ALERT_AT ? 'pte.provision.stuck' : null).then(() => { if (row.tries === ALERT_AT) alert(`:warning: Trading Engine account ${ext} (${row.fs_account}) is still not open after ${row.tries} tries: ${errText(e)}. The trader cannot trade it yet.`); return 'retry'; });
  const fail = async (msg) => { await note(row, { status: 'failed', last_error: msg }, msg, 'pte.provision.failed'); alert(`:warning: Trading Engine refused to open ${ext} (${row.fs_account}): ${msg}. Nothing will be retried; fix the cause, then requeue it in Back Office › Trading Engine › Account Opening.`); return 'failed'; };
  if (needsResolve(row.body)) { const k = await resolveFor(row, retry, fail); if (k !== true) return k; }
  const body = row.body;
  // the API has no preview for a create: our copy of its rules is the last check before the account exists
  const problems = CFG.validate(body.config, { final: true });
  if (problems.length) return fail('our account config is not valid for the engine: ' + problems.join('; '));
  let r;
  try { r = await C.call('POST', '/v1/accounts', { as, body, read: false }); } catch (e) {
    if (e && e.status === 409) {
      let g; try { g = await C.call('GET', '/v1/accounts/' + encodeURIComponent(ext), { as }); } catch (e2) { return retry(e2); }
      const d = diff(body, g.data);
      if (d.length) return fail(`an account ${ext} already exists on the engine with a different ${d.join(', ')}`);
      await activate(ext, { via: 'conflict_match' }); return 'active';
    }
    if (e && (e.status === 422 || e.status === 400)) return fail(errText(e));
    return retry(e);
  }
  if (r.pending) return retry({ message: 'The engine accepted the request and is still opening the account', code: 'PENDING' }, { status: 'pending', command_id: r.commandId || null });
  if (r.status === 201 || r.status === 200) {
    const seq = r.data && r.data.event && r.data.event.sequence;
    await activate(ext, { via: r.replayed ? 'replay' : 'create', seq }); return 'active';
  }
  return retry({ message: 'Unexpected answer ' + r.status, code: 'BAD_RESPONSE' });
}

// ---------- read-back (gap G4; owner Q2: alert only) ----------
const VERIFY_ALERT_AT = 10;
const VERIFY_MAX = 40;
const AS = { role: 'platform', subject: ids.PLATFORM };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// A value that switches nothing on: absent, null, false, '', 0 ("0.00"), or a list / object holding only such values
const unset = (v) => v == null || v === false || v === '' || decEq(v, 0) || (Array.isArray(v) ? v.every(unset) : isObj(v) ? Object.values(v).every(unset) : false);
// sent against held, field by field; each entry { key, field, sent, held }: key is the path inside the config (lane E reconcile
// effectiveDiffs uses the same key), field the same path with the record it was read from ('effectiveConfig.' / 'config.')
function walk(src, path, sent, held, out) {
  for (const k of Object.keys(sent)) {
    const s = sent[k]; const h = held[k]; const key = path ? path + '.' + k : k; const field = src + '.' + key;
    if (isObj(s) && isObj(h)) walk(src, key, s, h, out);
    else if (h === undefined && unset(s)) out.omitted.push(field);
    else if (!same(s, h)) out.diffs.push({ key, field, sent: s, held: h === undefined ? null : h });
  }
}
// v1 effectiveConfig is the engine's ACTIVE terms with every default expanded (config is only the original purchase terms), so it is
// what the engine judges by. Its defaults are spelled out, so "anything set that we did not send" would flag them all: instead these
// rules (paths) must be off when we did not send them (a default that switches one on would be a rule we neither show nor judge).
const EFFECTIVE_OFF = ['minTradingDays', 'inactivityDays', 'newsBlackoutSeconds', 'consistencyRate', 'shortHold', 'maxContracts', 'trailingLockProfit', 'uncappedTrailing', 'competitionWindow',
  'fundedPayout', 'profitShareRate', 'payoutRules', 'dailyLossAmount', 'maxDrawdownAmount', 'profitTargetAmount', 'dailyLossRate', 'maxDrawdownRate', 'profitTargetRate', 'payoutsEnabled',
  'schedule.flatByMinute', 'schedule.weekdaysOnly', 'programPolicy.maxPhaseDays', 'programPolicy.payoutBufferRate', 'programPolicy.payoutBufferAmount', 'entryPolicy.requireStopLoss',
  'entryPolicy.maxRiskRate', 'entryPolicy.blockNewsFills', 'entryPolicy.markets', 'behaviorPolicy.maxTradesPerDay', 'behaviorPolicy.minHoldSeconds', 'behaviorPolicy.sizeMultiple',
  'behaviorPolicy.losingAdditions', 'orderPolicy.maxOpenPositions', 'orderPolicy.restrictToListedMarkets', 'feePolicy.markets', 'feePolicy.kinds'];
const at = (o, p) => p.split('.').reduce((x, k) => (isObj(x) ? x[k] : undefined), o);
// The engine's account against the request we sent -> { diffs, extra, omitted }
//   diffs    fields we sent that the engine holds differently (or not at all): [{ key, field, sent, held }]
//   extra    rules the engine holds that we did not send and that are set: [{ key, field, held }]
//   omitted  fields we sent as off (false / 0) that the record leaves out: the same thing, kept for the record, no alert
// Read from effectiveConfig; from config (the original terms) only when the answer has no effectiveConfig at all (an engine before
// v1). effectiveConfig null means the engine cannot decode the account's program (guide: trading terms then answer 404): a diff.
function compare(body, acct) {
  const out = { diffs: [], extra: [], omitted: [] }; const a = isObj(acct) ? acct : {};
  if (a.traderId !== body.traderId) out.diffs.push({ key: 'traderId', field: 'traderId', sent: body.traderId, held: a.traderId === undefined ? null : a.traderId });
  if (!decEq(a.initialBalance, body.initialBalance)) out.diffs.push({ key: 'initialBalance', field: 'initialBalance', sent: body.initialBalance, held: a.initialBalance === undefined ? null : a.initialBalance });
  const sent = isObj(body.config) ? body.config : {};
  if (a.effectiveConfig === null) { out.diffs.push({ key: '', field: 'effectiveConfig', sent: 'our config', held: null }); return out; }
  const eff = isObj(a.effectiveConfig); const src = eff ? 'effectiveConfig' : 'config'; const held = eff ? a.effectiveConfig : isObj(a.config) ? a.config : {};
  walk(src, '', sent, held, out);
  if (eff) {
    for (const p of EFFECTIVE_OFF) { if (at(sent, p) !== undefined) continue; const h = at(held, p); if (!unset(h)) out.extra.push({ key: p, field: src + '.' + p, held: h }); }
  } else {
    for (const k of Object.keys(held)) if (!Object.prototype.hasOwnProperty.call(sent, k) && !unset(held[k])) out.extra.push({ key: k, field: src + '.' + k, held: held[k] });
  }
  return out;
}
const shown = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 80 ? s.slice(0, 77) + '...' : s; };
function mismatchText(d) {
  const parts = d.diffs.map((x) => `${x.field} is ${x.held == null ? 'missing' : shown(x.held)} (we sent ${shown(x.sent)})`)
    .concat(d.extra.map((x) => `${x.field} is ${shown(x.held)} (we sent nothing)`));
  const txt = parts.slice(0, 8).join('; ') + (parts.length > 8 ? `; and ${parts.length - 8} more` : '');
  return txt.slice(0, 1200);
}

// Write one outcome on a row still unread; false when another run already wrote it (nothing audited twice)
async function verifyWrite(row, set, action, meta) {
  const ks = Object.keys(set);
  return db.tx(async (t) => {
    const u = await t.one(`UPDATE pte_provision SET ${ks.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 AND status='done' AND verify IS NULL RETURNING id`, [row.id, ...ks.map((k) => set[k])]);
    if (!u) return false;
    if (action) await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', [action, row.fs_account || 'T' + row.acct_id, JSON.stringify(Object.assign({ trade: 'T' + row.acct_id, ext: row.ext_id, tries: row.verify_tries }, meta))]);
    return true;
  });
}
async function verifyRetry(row, e) {
  const msg = errText(e); const tries = row.verify_tries; const give = tries >= VERIFY_MAX; const loud = tries === VERIFY_ALERT_AT;
  const set = { verify_next_at: new Date(Date.now() + backoffMs(tries)), verify_error: msg };
  if (give) Object.assign(set, { verify: 'unread', verified_at: new Date() });
  const wrote = await verifyWrite(row, set, give ? 'pte.provision.verify_gave_up' : loud ? 'pte.provision.verify_stuck' : null, { error: msg });
  if (wrote && give) alert(`:warning: Could not read back the rules the Trading Engine holds for ${row.ext_id} (${row.fs_account}) after ${tries} tries: ${msg}. The trader can trade it; we stopped checking it here, the nightly reconciliation still compares its config.`);
  else if (wrote && loud) alert(`:warning: Could not read back the rules the Trading Engine holds for ${row.ext_id} (${row.fs_account}) after ${tries} tries: ${msg}. The trader can trade it; we keep trying for a few hours.`);
  return give ? 'unread' : 'retry';
}
async function verifyOne(row) {
  let g; try { g = await client().call('GET', '/v1/accounts/' + encodeURIComponent(row.ext_id), { as: AS }); } catch (e) { return verifyRetry(row, e); }
  const acct = g && g.data;
  if (!isObj(acct) || !isObj(acct.config)) return verifyRetry(row, { message: 'The engine answered without the account config', code: 'BAD_RESPONSE' });
  const d = compare(row.body, acct); const bad = d.diffs.length > 0 || d.extra.length > 0;
  const held = { traderId: acct.traderId === undefined ? null : acct.traderId, initialBalance: acct.initialBalance === undefined ? null : acct.initialBalance, phase: acct.phase === undefined ? null : acct.phase, config: acct.config,
    effectiveConfig: acct.effectiveConfig === undefined ? undefined : acct.effectiveConfig, rulesVersion: acct.rulesVersion === undefined ? undefined : acct.rulesVersion, readAt: new Date().toISOString() };
  const wrote = await verifyWrite(row, { verify: bad ? 'mismatch' : 'ok', verified_at: new Date(), held: JSON.stringify(held), verify_diff: JSON.stringify(d), verify_error: null },
    bad ? 'pte.provision.config_mismatch' : 'pte.provision.verified', bad ? { diffs: d.diffs, extra: d.extra } : { fields: Object.keys(row.body.config || {}).length });
  if (wrote && bad) alert(`:warning: The Trading Engine holds different rules for ${row.ext_id} (${row.fs_account}) than we sent: ${mismatchText(d)}. The account stays open and nothing was changed; check it in Back Office (owner decision: alert only).`);
  return bad ? 'mismatch' : 'ok';
}
let verifying = null;
// One read-back pass over the opened rows not read yet. -> { checked, ok, mismatch, retry, unread }
function verify(limit = 20) {
  if (verifying) return verifying;
  verifying = (async () => {
    const out = { checked: 0, ok: 0, mismatch: 0, retry: 0, unread: 0 };
    const rows = await db.tx((t) => t.all(`UPDATE pte_provision p SET verify_tries=p.verify_tries+1, verify_next_at=now() + make_interval(secs => $2)
      FROM (SELECT id FROM pte_provision WHERE status='done' AND verify IS NULL AND verify_next_at <= now() ORDER BY verify_next_at LIMIT $1 FOR UPDATE SKIP LOCKED) d
      WHERE p.id=d.id RETURNING p.*, (SELECT fs_account FROM trade_accounts WHERE id=p.acct_id) AS fs_account`, [limit, CLAIM_SEC]));
    for (const row of rows) {
      out.checked++;
      try { out[await verifyOne(row)]++; } catch (e) { out.retry++; console.error(`[pte] read-back ${row.ext_id}: ${errText(e)}`); }
    }
    return out;
  })().finally(() => { verifying = null; });
  return verifying;
}
// The engine's record for the dashboard / Back Office -> { state: 'opening'|'checking'|'ok'|'mismatch'|'unread', held, diff, at, error } | null (no provisioning row)
async function checkOf(acctId, q = db) {
  const r = await q.one('SELECT status, verify, held, verify_diff, verified_at, verify_error FROM pte_provision WHERE acct_id=$1', [acctId]); if (!r) return null;
  return { state: r.verify || (r.status === 'done' ? 'checking' : 'opening'), held: r.held || null, diff: r.verify_diff || null, at: r.verified_at || null, error: r.verify_error || null };
}

// ---------- rule-change preview (POST /v1/accounts/{id}/rules/preview) ----------
// The API previews a change on an existing account only; there is no preview for a create (config.validate is that check, in
// sendOne). This is for rule changes on open accounts (staff rule edits, the thin-list refresh: gap report row H, question 3): our
// copy of the v1 rules first, then the engine's simulation. Changes nothing on either side (the engine keeps no journal entry,
// version or requestId for a preview), so it is safe to repeat.
//   req: { requestId, expectedVersion, action, reason, config? }   the same body /rules takes; config is the FULL new config
// -> { ok: true, outcome, rulesVersion, effectiveUs }               the engine would accept it now (NEXT_DAY: would schedule it)
//    { ok: false, why: 'invalid', problems }                         refused here; nothing was sent
//    { ok: false, why: 'refused', outcome, code, detail, rulesVersion }  the engine would not apply it (applicable false)
//    { ok: false, why: 'error', status, code, message, retry }       no answer to act on: retry false for 4xx (fix the request), true
//                                                                     for 202 / 429 / 5xx / timeout / not configured
const RULE_ACTIONS = ['APPLY_NOW', 'NEXT_DAY', 'CANCEL_CHANGE', 'PAUSE_TRADING', 'RESUME_TRADING'];
function ruleProblems(req) {
  const out = []; const r = isObj(req) ? req : {};
  if (!/^[A-Za-z0-9._:-]{1,64}$/.test(String(r.requestId || ''))) out.push('requestId must be 1 to 64 letters, digits or . _ : -');
  if (!(Number.isInteger(r.expectedVersion) && r.expectedVersion >= 1)) out.push('expectedVersion must be the account\'s current rulesVersion');
  if (!RULE_ACTIONS.includes(r.action)) out.push('action must be one of ' + RULE_ACTIONS.join(', '));
  if (!(typeof r.reason === 'string' && r.reason.trim() && r.reason.length <= 1000)) out.push('a reason of 1 to 1,000 characters is required');
  const needs = r.action === 'APPLY_NOW' || r.action === 'NEXT_DAY';
  if (needs && !isObj(r.config)) out.push(r.action + ' needs the full config');
  if (!needs && r.config !== undefined) out.push(r.action + ' takes no config');
  if (r.action === 'CANCEL_CHANGE' && !/^[A-Za-z0-9._:-]{1,64}$/.test(String(r.scheduledRequestId || ''))) out.push('CANCEL_CHANGE needs the scheduledRequestId of the pending change');
  if (isObj(r.config)) out.push(...CFG.validate(r.config, { final: true }));
  for (const k of Object.keys(r)) if (!['requestId', 'expectedVersion', 'action', 'reason', 'config', 'scheduledRequestId', 'migrateTerms', 'prospectiveThresholds'].includes(k)) out.push('unknown field ' + k);
  return out;
}
async function previewRules(extId, req) {
  const problems = ruleProblems(req);
  if (problems.length) return { ok: false, why: 'invalid', problems };
  let r; try { r = await client().call('POST', '/v1/accounts/' + encodeURIComponent(String(extId || '')) + '/rules/preview', { as: AS, body: req, read: true }); } catch (e) {
    const s = e && e.status; return { ok: false, why: 'error', status: s || null, code: (e && e.code) || null, message: errText(e), retry: !(s >= 400 && s < 500 && s !== 429) };
  }
  if (r.pending) return { ok: false, why: 'error', status: 202, code: 'PENDING', message: 'The engine has not answered the preview yet', retry: true };
  const ev = r.data && r.data.event; const d = ev && ev.type === 'RULES_PREVIEW' && isObj(ev.data) ? ev.data : null;
  if (!d || typeof d.applicable !== 'boolean') return { ok: false, why: 'error', status: r.status, code: 'BAD_RESPONSE', message: 'The engine answered the preview without a decision', retry: true };
  if (d.applicable) return { ok: true, outcome: d.outcome || null, rulesVersion: d.rulesVersion == null ? null : d.rulesVersion, effectiveUs: d.effectiveUs == null ? null : d.effectiveUs };
  return { ok: false, why: 'refused', outcome: d.outcome || null, code: d.code || null, detail: d.detail || null, rulesVersion: d.rulesVersion == null ? null : d.rulesVersion };
}

let running = null;
// One pass over the due rows, then the read-back of the rows that are open. -> { sent, active, retry, failed, verify }
function run(limit = 20) {
  if (running) return running;
  running = (async () => {
    const out = { sent: 0, active: 0, retry: 0, failed: 0 };
    const rows = await db.tx((t) => t.all(`UPDATE pte_provision p SET tries=p.tries+1, next_at=now() + make_interval(secs => $2), updated_at=now()
      FROM (SELECT id FROM pte_provision WHERE status IN ('queued','pending') AND next_at <= now() ORDER BY next_at LIMIT $1 FOR UPDATE SKIP LOCKED) d
      WHERE p.id=d.id RETURNING p.*, (SELECT fs_account FROM trade_accounts WHERE id=p.acct_id) AS fs_account`, [limit, CLAIM_SEC]));
    for (const row of rows) {
      out.sent++;
      try { const k = await sendOne(row); out[k] = (out[k] || 0) + 1; } catch (e) { out.retry++; console.error(`[pte] provision ${row.ext_id}: ${errText(e)}`); }
    }
    // after the sends, so an account opened in this pass is read back in the same pass
    try { out.verify = await verify(limit); } catch (e) { console.error('[pte] read-back', errText(e)); }
    return out;
  })().finally(() => { running = null; });
  return running;
}
// Staff: put a failed row back in the queue (after fixing the cause). -> true when requeued
async function requeue(acctId, actorId) {
  return db.tx(async (t) => {
    const p = await t.one("UPDATE pte_provision SET status='queued', next_at=now(), tries=0, updated_at=now() WHERE acct_id=$1 AND status='failed' RETURNING ext_id", [acctId]); if (!p) return false;
    const ta = await t.one('SELECT fs_account FROM trade_accounts WHERE id=$1', [acctId]);
    await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actorId || null, 'pte.provision.requeue', (ta && ta.fs_account) || 'T' + acctId, JSON.stringify({ trade: 'T' + acctId, ext: p.ext_id })]);
    soon(); return true;
  });
}

const job = (fn) => (db.job ? db.job(fn) : fn());
let timer = null; let stopped = false;
const tick = () => job(() => run()).catch((e) => console.error('[pte] provision', e.message));
// After the purchase commits (enqueue cannot see the commit; a run before it finds nothing and the 5 s timer picks it up)
function soon() { if (stopped || !timer) return; const h = setTimeout(tick, 500); if (h.unref) h.unref(); }
function start() { if (timer) return; stopped = false; timer = setInterval(tick, 5000); if (timer.unref) timer.unref(); const h = setTimeout(tick, 3000); if (h.unref) h.unref(); }
function stop() { stopped = true; if (timer) clearInterval(timer); timer = null; return (running || Promise.resolve()).catch(() => {}); }

module.exports = { enqueue, requestFor, cfgOpts, purchaseIdOf, needsResolve, resolveBody, previewRules, ruleProblems, run, verify, checkOf, compare, created, activate, requeue, diff, start, stop, on: (k, fn) => ev.on(k, fn), off: (k, fn) => ev.off(k, fn), ALERT_AT, VERIFY_ALERT_AT, VERIFY_MAX };
