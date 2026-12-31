'use strict';
/* Rule changes on an open account in the fake engine: POST /v1/accounts/{id}/rules and POST /v1/accounts/{id}/rules/preview
   (guide "Purchase retries and changes to an existing account", "Preview a rule change", "Migrating terms on a live account",
   "Single-market halt"; openapi RuleChangeRequest, RulesDecision, DataRulesPreview). Test tool only.

   Per account (kept on the account object):
     rulesVersion   starts at 1; each accepted action and the final decision on a scheduled change (automatic rejection included)
                    adds 1; an ordinary rejection leaves it
     scheduled      the one pending NEXT_DAY change (Account.scheduledRules), decided just before the next DAY_ROLLED
     platformPaused PAUSE_TRADING / RESUME_TRADING (operatorPaused is never set here)
     original       the terms at creation (Account.config) once a change has replaced a.config (the active terms the fake enforces)
     ruleReceipts   requestId -> what happened: an identical retry by the same actor is RULES_REPLAYED (a rejected one returns its
                    original error); the same id with another body is 409 RULES_REQUEST_CONFLICT
   Accepted commands are journal events (RULES_APPLIED / RULES_SCHEDULED / RULES_CANCELLED, stream and webhook as usual). An
   ordinary rejection is a sequence-0 RULES_REJECTED item plus the HTTP error (409 or 422); a replay is a sequence-0 RULES_REPLAYED.

   What the fake judges (the real engine checks more; see README "Where the fake assumes"):
     409 RULES_VERSION_CONFLICT  expectedVersion is not the current version
     409 RULES_PENDING           APPLY_NOW or NEXT_DAY while a change is scheduled
     409 RULES_NOT_FOUND         CANCEL_CHANGE without that pending scheduledRequestId
     422 RULES_NOT_APPLICABLE    not ACTIVE (payout review included); an operator's scheduled change (a platform cannot cancel it);
                                 open orders, unless the edit changes only orderPolicy.markets[].halted; open positions, unless the
                                 edit changes only loss thresholds, targets, minimum trading days or the daily loss action; a static
                                 max loss or daily loss limit the equity has already reached */
const { Fail, CONFIG_KEYS } = require('./state');

const ACTIONS = ['APPLY_NOW', 'NEXT_DAY', 'CANCEL_CHANGE', 'PAUSE_TRADING', 'RESUME_TRADING'];
const FIELDS = ['requestId', 'expectedVersion', 'action', 'reason', 'config', 'scheduledRequestId', 'migrateTerms', 'prospectiveThresholds'];
const ID = /^[A-Za-z0-9._:-]{1,64}$/;
const WITH_POSITIONS = ['dailyLossRate', 'dailyLossAmount', 'maxDrawdownRate', 'maxDrawdownAmount', 'profitTargetRate', 'profitTargetAmount', 'minTradingDays', 'dailyLossAction'];
const bad = (m) => new Fail(400, 'BAD_REQUEST', m);
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const sorted = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : Array.isArray(v) ? v.map(sorted) : v);
const canon = (v) => JSON.stringify(sorted(v === undefined ? null : v));
const nextMidnightUs = () => (Math.floor(Date.now() / 86400000) + 1) * 86400000 * 1000;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// the config without any market halt (entries left with only an instrumentId dropped), to tell a halt-only edit apart
function withoutHalts(c) {
  const x = clone(c || {}); const op = x.orderPolicy;
  if (isObj(op) && Array.isArray(op.markets)) {
    op.markets = op.markets.map((m) => { const y = Object.assign({}, m); delete y.halted; return y; }).filter((m) => Object.keys(m).some((k) => k !== 'instrumentId'));
    if (!op.markets.length) delete op.markets;
    if (!Object.keys(op).length) delete x.orderPolicy;
  }
  return x;
}
const changedKeys = (a, b) => [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].filter((k) => canon((a || {})[k]) !== canon((b || {})[k]));
const haltedIn = (c) => new Set(((isObj(c) && isObj(c.orderPolicy) && Array.isArray(c.orderPolicy.markets)) ? c.orderPolicy.markets : []).filter((m) => m && m.halted === true).map((m) => m.instrumentId));

module.exports = function mount(route, state) {
  const PLATFORM = ['platform'];
  const ensure = (a) => { if (!a.rulesVersion) a.rulesVersion = 1; if (!a.ruleReceipts) a.ruleReceipts = new Map(); if (a.platformPaused === undefined) a.platformPaused = false; if (a.scheduled === undefined) a.scheduled = null; return a; };

  function shape(b) {
    if (!isObj(b)) throw bad('a JSON object is required');
    for (const k of Object.keys(b)) if (!FIELDS.includes(k)) throw bad('unknown field ' + k);
    for (const k of ['requestId', 'expectedVersion', 'action', 'reason']) if (b[k] === undefined) throw bad(k + ' is required');
    if (typeof b.requestId !== 'string' || !ID.test(b.requestId)) throw bad('requestId has an invalid format');
    if (!Number.isInteger(b.expectedVersion) || b.expectedVersion < 1) throw bad('expectedVersion must be a positive integer');
    if (!ACTIONS.includes(b.action)) throw bad('unknown action');
    if (typeof b.reason !== 'string' || !b.reason.trim() || b.reason.length > 1000) throw bad('reason must be 1 to 1000 characters');
    const replace = b.action === 'APPLY_NOW' || b.action === 'NEXT_DAY';
    if (replace && b.config === undefined) throw bad('config is required for ' + b.action);
    if (!replace && b.config !== undefined) throw bad('omit config for ' + b.action);
    if (b.action === 'CANCEL_CHANGE' && (typeof b.scheduledRequestId !== 'string' || !ID.test(b.scheduledRequestId))) throw bad('scheduledRequestId is required for CANCEL_CHANGE');
    if (b.action !== 'CANCEL_CHANGE' && b.scheduledRequestId !== undefined) throw bad('scheduledRequestId is only for CANCEL_CHANGE');
    if (!replace && (b.migrateTerms !== undefined || b.prospectiveThresholds !== undefined)) throw bad('migrateTerms is only for APPLY_NOW and NEXT_DAY');
    if (b.prospectiveThresholds === true && b.migrateTerms !== true) throw bad('prospectiveThresholds requires migrateTerms=true');
    if (replace) {
      const c = b.config; if (!isObj(c)) throw bad('config must be an object');
      for (const k of Object.keys(c)) if (!CONFIG_KEYS.includes(k)) throw bad('unknown field config.' + k);
      for (const k of ['maxLeverage', 'makerFeeRate', 'takerFeeRate', 'phase']) if (c[k] === undefined) throw bad('config.' + k + ' is required');
      state.checkV1(c, (m) => new Fail(422, 'INVALID_CONFIG', m));
    }
  }

  // why replacing the active terms with cfg cannot happen now, or null
  function blocker(a, cfg) {
    if (a.status !== 'ACTIVE') return a.status === 'PAYOUT_REVIEW' ? 'payout review is in progress' : 'the account is ' + String(a.status).toLowerCase();
    const cur = a.config;
    if (canon(withoutHalts(cur)) === canon(withoutHalts(cfg))) return null;
    if (state.openOrders(a).length) return 'open orders: cancel open orders and protections first';
    if (a.positions.size) { const no = changedKeys(cur, cfg).filter((k) => !WITH_POSITIONS.includes(k)); if (no.length) return 'open positions: only loss thresholds, targets, minimum trading days and the daily loss action can change (' + no.join(', ') + ')'; }
    const eq = state.equity(a); const base = a.limitBase;
    const room = cfg.maxDrawdownAmount ? Number(cfg.maxDrawdownAmount) : cfg.maxDrawdownRate ? Number(cfg.maxDrawdownRate) * base : null;
    if (room !== null && (!cfg.drawdownType || cfg.drawdownType === 'STATIC') && eq <= a.initialBalance - room) return 'already reached: the new max loss is at or above the equity';
    const dl = cfg.dailyLossAmount ? Number(cfg.dailyLossAmount) : cfg.dailyLossRate ? Number(cfg.dailyLossRate) * base : null;
    if (dl !== null && eq <= a.dayStart - dl) return 'already reached: the new daily loss limit is at or above today\'s loss';
    return null;
  }

  const no = (status, code, detail) => ({ kind: 'reject', status, code, detail });
  // the decision on a well-formed command, without changing anything (shared by /rules and /rules/preview)
  function judge(a, b, actor) {
    ensure(a);
    const r = a.ruleReceipts.get(b.requestId);
    if (r) return r.sig === canon(b) && r.actor === actor ? { kind: 'replay', receipt: r } : no(409, 'RULES_REQUEST_CONFLICT', 'requestId ' + b.requestId + ' was used for another command');
    if (b.expectedVersion !== a.rulesVersion) return no(409, 'RULES_VERSION_CONFLICT', 'expectedVersion ' + b.expectedVersion + ' is not the current version ' + a.rulesVersion);
    if (a.status === 'CLOSED') return no(422, 'RULES_NOT_APPLICABLE', 'the account is closed');
    switch (b.action) {
      case 'APPLY_NOW': { if (a.scheduled) return no(409, 'RULES_PENDING', 'a change is scheduled (' + a.scheduled.requestId + '): wait for it or cancel it'); const why = blocker(a, b.config); return why ? no(422, 'RULES_NOT_APPLICABLE', why) : { kind: 'accept', outcome: 'RULES_APPLIED' }; }
      case 'NEXT_DAY': if (a.scheduled) return no(409, 'RULES_PENDING', 'a change is scheduled (' + a.scheduled.requestId + '): wait for it or cancel it');
        if (a.status !== 'ACTIVE') return no(422, 'RULES_NOT_APPLICABLE', a.status === 'PAYOUT_REVIEW' ? 'payout review is in progress' : 'the account is ' + String(a.status).toLowerCase());
        return { kind: 'accept', outcome: 'RULES_SCHEDULED', effectiveUs: nextMidnightUs() };
      case 'CANCEL_CHANGE': if (!a.scheduled || a.scheduled.requestId !== b.scheduledRequestId) return no(409, 'RULES_NOT_FOUND', 'no scheduled change ' + b.scheduledRequestId);
        if (a.scheduled.byOperator) return no(422, 'RULES_NOT_APPLICABLE', 'a platform cannot cancel an operator change');
        return { kind: 'accept', outcome: 'RULES_CANCELLED' };
      default: return { kind: 'accept', outcome: 'RULES_APPLIED' };
    }
  }

  // the decision record (RulesDecision) for an action, after its effect
  const decision = (a, b, actor, extra) => Object.assign({ requestId: b.requestId, expectedVersion: b.expectedVersion, action: b.action, actor, reason: b.reason, byOperator: false,
    rulesVersion: a.rulesVersion, automatic: false, platformPaused: !!a.platformPaused, operatorPaused: false }, b.migrateTerms !== undefined ? { migrateTerms: !!b.migrateTerms } : {},
  b.prospectiveThresholds !== undefined ? { prospectiveThresholds: !!b.prospectiveThresholds } : {}, extra || {});

  // the active terms become cfg: orders in a market that is newly halted are cancelled (account_market_halt), then the rules run
  function setTerms(a, cfg) {
    if (!a.original) a.original = a.config;
    const was = haltedIn(a.config); a.config = clone(cfg); a.current = clone(cfg);
    const now = haltedIn(a.config);
    for (const o of state.openOrders(a)) if (now.has(o.instrumentId) && !was.has(o.instrumentId)) state.cancel(a, o, 'account_market_halt');
    state.checkRules(a);
  }

  function run(a, b, actor, j) {
    const prev = clone(a.config); let ev;
    a.rulesVersion += 1;
    switch (b.action) {
      case 'APPLY_NOW': setTerms(a, b.config); ev = state.push(a, 'RULES_APPLIED', decision(a, b, actor, { config: clone(b.config), previousConfig: prev })); break;
      case 'NEXT_DAY': a.scheduled = decision(a, b, actor, { config: clone(b.config), previousConfig: prev, effectiveUs: j.effectiveUs }); ev = state.push(a, 'RULES_SCHEDULED', clone(a.scheduled)); break;
      case 'CANCEL_CHANGE': a.scheduled = null; ev = state.push(a, 'RULES_CANCELLED', decision(a, b, actor, { scheduledRequestId: b.scheduledRequestId })); break;
      case 'PAUSE_TRADING':
        a.platformPaused = true;
        // every order goes except a protective stop on an open position (the fake's stand-in for a mandatory stop)
        for (const o of state.openOrders(a)) if (!(o.reduceOnly && o.type === 'STOP_MARKET' && a.positions.has(o.instrumentId))) state.cancel(a, o, 'trading_paused');
        ev = state.push(a, 'RULES_APPLIED', decision(a, b, actor)); break;
      default: a.platformPaused = false; ev = state.push(a, 'RULES_APPLIED', decision(a, b, actor)); break;
    }
    a.ruleReceipts.set(b.requestId, { sig: canon(b), actor, sequence: ev.sequence, outcome: ev.type });
    return ev;
  }

  // the scheduled change, just before DAY_ROLLED: checked again, then applied or rejected (automatic: true; the version moves either way)
  state.beforeRoll = (a) => {
    ensure(a); const s = a.scheduled; if (!s) return;
    a.scheduled = null; a.rulesVersion += 1;
    const why = blocker(a, s.config); const base = Object.assign({}, s, { rulesVersion: a.rulesVersion, automatic: true, platformPaused: !!a.platformPaused });
    delete base.effectiveUs;
    if (why) { delete base.config; delete base.previousConfig; state.push(a, 'RULES_REJECTED', Object.assign(base, { code: 'RULES_NOT_APPLICABLE', detail: why })); return; }
    const prev = clone(a.config); setTerms(a, s.config);
    state.push(a, 'RULES_APPLIED', Object.assign(base, { config: clone(s.config), previousConfig: prev, platformPaused: !!a.platformPaused }));
  };

  const rejectedItem = (a, b, actor, j) => state.platformEvent('RULES_REJECTED', decision(a, b, actor, { code: j.code, detail: j.detail }), a.accountId);

  route('POST', '/v1/accounts/{id}/rules', PLATFORM, (c) => {
    const a = ensure(state.requireAccount(c.params.id, c.claims)); const b = c.body; shape(b); const actor = c.claims.subject;
    const j = judge(a, b, actor);
    if (j.kind === 'replay') {
      if (j.receipt.rejected) { const r = j.receipt.rejected; throw new Fail(r.status, r.code, r.detail, rejectedItem(a, b, actor, r)); }
      return { status: 200, body: { event: state.platformEvent('RULES_REPLAYED', { requestId: b.requestId, originalSequence: j.receipt.sequence, outcome: j.receipt.outcome }, a.accountId) } };
    }
    if (j.kind === 'reject') {
      // a revised body under the same id stays a conflict; an identical retry gets this same error back
      if (j.code !== 'RULES_REQUEST_CONFLICT') a.ruleReceipts.set(b.requestId, { sig: canon(b), actor, sequence: 0, outcome: 'RULES_REJECTED', rejected: { status: j.status, code: j.code, detail: j.detail } });
      throw new Fail(j.status, j.code, j.detail, rejectedItem(a, b, actor, j));
    }
    return { status: 200, body: { event: run(a, b, actor, j) } };
  });

  // the same body on a copy: no journal entry, no version, the requestId stays free (guide "Preview a rule change")
  route('POST', '/v1/accounts/{id}/rules/preview', PLATFORM, (c) => {
    const a = ensure(state.requireAccount(c.params.id, c.claims)); const b = c.body; shape(b);
    const j = judge(a, b, c.claims.subject);
    const data = { requestId: b.requestId, applicable: j.kind === 'accept', outcome: j.kind === 'accept' ? j.outcome : j.kind === 'replay' ? 'RULES_REPLAYED' : 'RULES_REJECTED', rulesVersion: a.rulesVersion };
    if (j.kind === 'accept' && j.effectiveUs) data.effectiveUs = j.effectiveUs;
    if (j.kind === 'reject') Object.assign(data, { code: j.code, detail: j.detail });
    return { status: 200, body: { event: { eventId: state.id('ev'), tenantId: state.tenantId, accountId: a.accountId, sequence: 0, tsUs: Date.now() * 1000, type: 'RULES_PREVIEW', data } } };
  });
};
module.exports.haltedIn = haltedIn;
