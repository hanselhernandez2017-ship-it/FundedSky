'use strict';
// Fake PTE signed webhooks (dev only). Unlike the real gateway it accepts http and localhost URLs.
//
// Needs from state.js:
//   state.on('event', fn(event))   journal events and sequence-0 platform items
//   state.auth(token)              {role, subject} or null
//   state.tenantId
//
// Use: const hooks = createHooks(state);
//      if (hooks.handle(req, res, url)) return;
//   /v1/webhook (GET, PUT {url, dayRolled?}), /rotate-secret, /test, /deliveries, /deliveries/redrive  (platform role)
//   POST /_fake/webhook {maxAttempts?, retryMs?}            shorten retries to reach 'dead' quickly
//   POST /_fake/webhook/replay {id}                          send one delivery again (duplicate)
//   POST /_fake/webhook/general {tenant?, accountId?, ...}   one general TRADING_MODE_SET, tenantId omitted by default
const crypto = require('crypto');

// v1 guide section 6: lifecycle, rule (RULE_BREACHED, RULES_*), payout, balance, trading control and personal limit events;
// DAY_ROLLED only after PUT /v1/webhook {dayRolled:true}. Fills, funding and orders come from the journal or the stream only.
const TYPES = /^(ACCOUNT_|PHASE_|RULE_|RULES_|PAYOUT_|TRADING_|BALANCE_|PERSONAL_LIMITS_|RISK_FLAG$|DAILY_REPORT$|PING$)/;
const RETRY_MS = [5e3, 15e3, 60e3, 300e3, 900e3, 3600e3];

function createHooks(state, opts = {}) {
  let url = null, dayRolled = false, secret = null, previous = null, lastDeliveredAtMs = null, nextId = 1, maxAttempts = opts.maxAttempts || 15, retryMs = opts.retryMs || RETRY_MS;
  const list = [];
  const newSecret = () => 'whsec_' + crypto.randomBytes(24).toString('hex');
  const previousValid = () => (previous && previous.until > Date.now() ? previous : null);

  function sign(body, t = Math.floor(Date.now() / 1000)) {
    const v1 = (k) => 'v1=' + crypto.createHmac('sha256', k).update(t + '.').update(body).digest('hex');
    return ['t=' + t, v1(secret), ...(previousValid() ? [v1(previous.secret)] : [])].join(',');
  }

  async function attempt(d) {
    clearTimeout(d.timer);
    if (!url) return;
    d.attempts++;
    d.nextAttemptAtMs = null;
    try {
      const r = await fetch(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000), body: d.body,
        headers: { 'content-type': 'application/json', 'x-pte-signature': sign(d.body), 'x-pte-event-id': d.eventId } });
      await r.arrayBuffer();
      if (r.status < 200 || r.status > 299) throw new Error('HTTP ' + r.status);
      d.status = 'DELIVERED';
      d.lastError = null;
      d.deliveredAtMs = lastDeliveredAtMs = Date.now();
    } catch (e) {
      d.lastError = String((e.cause && e.cause.code) || e.message);
      if (d.attempts >= maxAttempts) { d.status = 'DEAD'; return; }
      d.status = 'PENDING';
      const wait = retryMs[Math.min(d.attempts - 1, retryMs.length - 1)];
      d.nextAttemptAtMs = Date.now() + wait;
      d.timer = setTimeout(() => attempt(d), wait);
      d.timer.unref();
    }
  }

  function queue(event) {
    if (!url) return;
    const d = { id: nextId++, eventId: event.eventId, type: event.type, accountId: event.accountId || '', status: 'PENDING', attempts: 0,
      lastError: null, nextAttemptAtMs: Date.now(), deliveredAtMs: null, body: JSON.stringify(event) };
    list.push(d);
    if (list.length > 2000) list.shift();
    d.timer = setTimeout(() => attempt(d), 0);
  }

  state.on('event', (event) => { if (TYPES.test(event.type) || (dayRolled && event.type === 'DAY_ROLLED')) queue(event); });

  const count = (s) => list.filter((d) => d.status === s).length;
  const view = ({ body, timer, ...d }) => d;

  function route(method, path, q, b) {
    if (path === '/v1/webhook' && method === 'GET') {
      return [200, { url, hasSecret: !!secret, previousSecretValidUntilMs: previousValid() ? previous.until : null, pending: count('PENDING'), dead: count('DEAD'), lastDeliveredAtMs, dayRolled }];
    }
    if (path === '/v1/webhook' && method === 'PUT') {
      if (typeof b.url !== 'string' || (b.url && !/^https?:\/\/[^@\s]+$/.test(b.url))) return [400, 'url'];
      // WebhookUrlBody: url, dayRolled (omit to keep the current setting); anything else is refused (additionalProperties false)
      if (Object.keys(b).some((k) => k !== 'url' && k !== 'dayRolled')) return [400, 'unknown field'];
      if (b.dayRolled !== undefined && typeof b.dayRolled !== 'boolean') return [400, 'dayRolled'];
      if (typeof b.dayRolled === 'boolean') dayRolled = b.dayRolled;
      url = b.url || null;
      if (url && !secret) { secret = newSecret(); return [200, { url: b.url, secret }]; }
      return [200, { url: b.url }];
    }
    if (path === '/v1/webhook/rotate-secret' && method === 'POST') {
      const hours = b.overlapHours == null ? 24 : b.overlapHours;
      if (!Number.isInteger(hours) || hours < 0 || hours > 720) return [400, 'overlapHours'];
      previous = secret && hours ? { secret, until: Date.now() + hours * 3600e3 } : null;
      secret = newSecret();
      return [200, { secret, previousSecretValidUntilMs: previous ? previous.until : null }];
    }
    if (path === '/v1/webhook/test' && method === 'POST') {
      const eventId = 'ping-' + crypto.randomUUID();
      queue({ eventId, tenantId: state.tenantId, accountId: '', sequence: 0, tsUs: Date.now() * 1000, type: 'PING', data: {} });
      return [202, { eventId }];
    }
    if (path === '/v1/webhook/deliveries' && method === 'GET') {
      const status = q.get('status'), before = Number(q.get('beforeId')) || Infinity, limit = Math.min(Number(q.get('limit')) || 50, 500);
      return [200, list.filter((d) => (!status || d.status === status.toUpperCase()) && d.id < before).reverse().slice(0, limit).map(view)];
    }
    if (path === '/v1/webhook/deliveries/redrive' && method === 'POST') {
      const dead = list.filter((d) => d.status === 'DEAD' && (b.id == null || d.id === b.id));
      for (const d of dead) { d.status = 'PENDING'; d.attempts = 0; d.nextAttemptAtMs = Date.now(); d.timer = setTimeout(() => attempt(d), 0); }
      return [200, { requeued: dead.length }];
    }
    if (path === '/_fake/webhook' && method === 'POST') {
      if (b.maxAttempts) maxAttempts = b.maxAttempts;
      if (b.retryMs) retryMs = [].concat(b.retryMs);
      return [200, { maxAttempts, retryMs }];
    }
    // { tenant?: 'omit' | 'null' | 'other' | 'same', accountId?, mode?, instrumentId?, sequence? }: one general TRADING_MODE_SET
    // delivery (webhook only, not the journal or the stream). Default 'omit', as production sent them on Dec 28.
    if (path === '/_fake/webhook/general' && method === 'POST') {
      const ev = { eventId: 'gen-' + crypto.randomUUID(), accountId: typeof b.accountId === 'string' ? b.accountId : '', sequence: Number.isInteger(b.sequence) ? b.sequence : 0, tsUs: Date.now() * 1000, type: 'TRADING_MODE_SET',
        data: { mode: 'TRADING_' + (b.mode || 'CLOSE_ONLY'), automatic: true, reason: 'market anomaly', ...(b.instrumentId ? { instrumentId: b.instrumentId } : {}) } };
      const t = b.tenant || 'omit';
      if (t === 'null') ev.tenantId = null; else if (t === 'other') ev.tenantId = 'other-' + state.tenantId; else if (t === 'same') ev.tenantId = state.tenantId;
      if (!url) return [409, 'no webhook url'];
      queue(ev);
      return [202, { eventId: ev.eventId }];
    }
    if (path === '/_fake/webhook/replay' && method === 'POST') {
      const d = list.find((x) => x.id === b.id);
      if (!d) return [404, 'delivery'];
      attempt(d);
      return [200, { ok: true }];
    }
    return [404, 'route'];
  }

  return {
    sign,
    handle(req, res, u) {
      if (!/^\/(v1|_fake)\/webhook(\/|$)/.test(u.pathname)) return false;
      const send = (status, body) => {
        if (typeof body === 'string') body = { error: { code: { 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND' }[status], message: body } };
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (u.pathname.startsWith('/v1/')) {
        const t = /^Bearer (.+)$/.exec(req.headers.authorization || '');
        const who = t && state.auth(t[1]);
        if (!who) { send(401, 'invalid or expired token'); return true; }
        if (who.role !== 'platform') { send(403, 'platform role required'); return true; }
      }
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        let b;
        try { b = JSON.parse(raw || '{}') || {}; } catch { return send(400, 'not JSON'); }
        send(...route(req.method, u.pathname, u.searchParams, b));
      });
      return true;
    },
    close() { list.forEach((d) => clearTimeout(d.timer)); },
  };
}

module.exports = { createHooks };
