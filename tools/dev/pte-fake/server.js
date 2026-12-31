#!/usr/bin/env node
'use strict';
/* Fake Paper Trading Engine for local tests. See README.md. */
const http = require('http');
const { State, Fail } = require('./state');
const rest = require('./rest');
const { createMarket } = require('./market');
const { createWs } = require('./ws');
const { createHooks } = require('./hooks');

function send(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), ...headers });
  res.end(text);
}
const errorBody = (code, message, event) => ({ error: { code, message }, ...(event ? { event } : {}) });

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (d) => { size += d.length; if (size > 1e6) req.destroy(); else chunks.push(d); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}

function create(opts = {}) {
  const state = new State(opts);
  /* wsLimits: { accounts, markets, candles, perSubject } (default 200, 100, 50, 20 as the engine's defaults) */
  const market = createMarket(state), stream = createWs(state, market, { limits: opts.wsLimits }), hooks = createHooks(state);
  const routes = [];
  /* route(method, '/v1/x/{id}', roles | null for no auth, handler(ctx) -> {status, body}) */
  const route = (method, pattern, roles, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/\{(\w+)\}/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, roles, handler });
  };
  rest(route, state);
  /* open sockets follow /_fake/expire (all subjects only) and /_fake/reset */
  state.on('tokens', (subject) => { if (!subject) stream.error('TOKEN_EXPIRED'); });
  state.on('reset', () => stream.error('SLOW_CONSUMER'));

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://fake');
      const control = url.pathname.startsWith('/_fake/');
      if (!control) state.apiRequests++;
      if (stream.handle(req, res, url) || hooks.handle(req, res, url) || market.handle(req, res, url)) return;
      const raw = await readBody(req);
      /* literal paths win over {placeholders} */
      const found = routes.filter((r) => r.method === req.method && r.re.test(url.pathname)).sort((a, b) => a.keys.length - b.keys.length)[0];
      if (!found) return send(res, 404, errorBody('NOT_FOUND', 'no such route'));
      const match = found.re.exec(url.pathname);

      let claims = null;
      if (found.roles) {
        const h = String(req.headers.authorization || '');
        claims = h.startsWith('Bearer ') ? state.auth(h.slice(7)) : null;
        if (!claims) return send(res, 401, errorBody('UNAUTHORIZED', 'missing or invalid token'));
        if (!found.roles.includes(claims.role)) return send(res, 403, errorBody('FORBIDDEN', 'role lacks permission'));
      }

      const i = control ? -1 : state.faults.findIndex((f) => (!f.method || f.method === req.method) && (!f.path || url.pathname.includes(f.path)));
      const fault = i < 0 ? null : state.faults.splice(i, 1)[0];
      const faulted = () => {
        if (fault.status === 'drop') return req.socket.destroy();
        if (fault.status === 202) return send(res, 202, { status: 'PENDING', commandId: state.id('cmd') });
        if (fault.status === 429) return send(res, 429, errorBody('RATE_LIMITED', 'too many requests'), { 'retry-after': String(fault.retryAfter || 1) });
        return send(res, fault.status, errorBody(fault.code || 'INTERNAL', 'injected fault'));
      };
      /* commit false: the command never reaches the engine */
      if (fault && !fault.commit) return faulted();

      let body;
      if (raw.trim()) {
        try { body = JSON.parse(raw); } catch (e) { throw new Fail(400, 'BAD_REQUEST', 'invalid JSON'); }
      }
      const params = {};
      found.keys.forEach((k, n) => { params[k] = decodeURIComponent(match[n + 1]); });
      let out;
      try {
        out = await found.handler({ req, url, query: url.searchParams, params, body, claims });
      } catch (e) {
        if (fault) return faulted();
        throw e;
      }
      if (fault) return faulted();
      /* raw: a non-JSON body (instrument icons) */
      if (out.raw) { res.writeHead(out.status, { 'content-type': out.type || 'application/octet-stream', 'content-length': out.raw.length }); return res.end(out.raw); }
      send(res, out.status, out.body);
    } catch (e) {
      if (e instanceof Fail) return send(res, e.status, errorBody(e.code, e.message, e.event));
      console.error(e);
      if (!res.headersSent) send(res, 500, errorBody('INTERNAL', 'internal error'));
    }
  });
  stream.attach(server);

  const walker = opts.walkMs ? setInterval(() => state.walk(1), opts.walkMs) : null;
  const stop = () => {
    clearInterval(walker);
    for (const t of state.timers) clearTimeout(t);
    stream.close();
    hooks.close();
    server.close();
    server.closeAllConnections();
  };
  return { server, state, stream, hooks, market, stop };
}

/* resolves once listening; port 0 picks a free one */
function start(opts = {}) {
  const fake = create(opts);
  return new Promise((resolve, reject) => {
    fake.server.once('error', reject);
    fake.server.listen(opts.port === undefined ? 8790 : opts.port, '127.0.0.1', () => {
      const port = fake.server.address().port;
      resolve({ ...fake, port, url: 'http://127.0.0.1:' + port });
    });
  });
}

module.exports = { create, start };

if (require.main === module) {
  const args = process.argv.slice(2);
  const flag = (name, fallback) => { const i = args.indexOf('--' + name); return i < 0 ? fallback : args[i + 1]; };
  start({
    port: Number(flag('port', 8790)),
    delayMs: Number(flag('delay', 100)),
    walkMs: Number(flag('walk', 0)),
    seed: Number(flag('seed', 1)),
    apiKey: flag('key', 'pte_test_key'),
    apiSecret: flag('secret', 'pte_test_secret'),
    tenantId: flag('tenant', 'fake-tenant'),
    wsLimits: { perSubject: Number(flag('ws-connections', 20)) },
  }).then(({ url }) => console.log('fake engine on ' + url));
}
