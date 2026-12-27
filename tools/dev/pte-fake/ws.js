'use strict';
// Fake PTE /v1/ws (dev only). Minimal server-side WebSocket, no dependency.
//
// Needs from state.js:
//   state.on('event', fn(event))   every journal event, after it was appended (sequence 0 = outside the journal)
//   state.events(accountId)        that account's journal in sequence order, or null if unknown
//   state.account(accountId)       {traderId} or null
//   state.auth(token)              {role, subject, accounts?, expiresAtMs} or null
// Needs from market.js: createMarket(state), see there.
//
// Use: const stream = createWs(state, market); stream.attach(httpServer);
//      if (stream.handle(req, res, url)) return;   // POST /_fake/gap, /_fake/ws-error
//
// The guide does not give the server frame schemas. This fake sends:
//   {op:'authenticated'} {op:'subscribed',accountId} {op:'unsubscribed',accountId} {op:'event',event}
//   {op:'error',code,message,accountId?}   GAP | SLOW_CONSUMER | TOKEN_EXPIRED | UNAUTHORIZED | FORBIDDEN | NOT_FOUND | BAD_REQUEST | RATE_LIMITED
//   {op:'book'|'ticker',data} {op:'trades',instrumentId,data:[]} {op:'candle',instrumentId,source,interval,data:{...,closed}}
const crypto = require('crypto');
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(opcode, payload) {
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, payload]);
}

// Wraps an upgraded socket: onText(string), send(object), close(code), ping().
function connection(socket, onText, onClose) {
  let buf = Buffer.alloc(0), parts = [], closed = false;
  const write = (op, data) => { if (!closed && !socket.destroyed) socket.write(frame(op, data)); };
  const done = () => { if (closed) return; closed = true; onClose(); };
  const c = {
    send: (o) => write(1, Buffer.from(JSON.stringify(o))),
    ping: () => write(9, Buffer.alloc(0)),
    close(code = 1000) {
      const b = Buffer.alloc(2); b.writeUInt16BE(code); write(8, b); done(); socket.end();
      setTimeout(() => socket.destroy(), 1000).unref();
    },
  };
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (!closed && buf.length >= 2) {
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, at = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
      if (!masked || len > 65536) return c.close(1002);
      if (buf.length < at + 4 + len) return;
      const mask = buf.subarray(at, at + 4), body = Buffer.from(buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + len);
      if (op === 8) return c.close(1000);
      if (op === 9) write(10, body);
      else if (op === 0 || op === 1) { parts.push(body); if (fin) { const t = Buffer.concat(parts).toString(); parts = []; onText(t); } }
    }
  });
  socket.on('error', () => socket.destroy());
  socket.on('close', done);
  return c;
}

function createWs(state, market, opts = {}) {
  const conns = new Set();
  const limits = { accounts: 200, markets: 100, candles: 50, perSubject: 20, ...opts.limits };

  function serve(socket, headerToken) {
    const s = { who: null, subs: new Map(), markets: new Map(), candles: new Map(), skip: new Map() };
    const c = connection(socket, onText, () => { conns.delete(s); clearTimeout(authTimer); clearTimeout(expiry); });
    s.c = c;
    conns.add(s);
    const err = (code, message, accountId) => c.send({ op: 'error', code, message, accountId });
    const fail = (code, message, close) => { err(code, message); c.close(close); };
    const authTimer = setTimeout(() => fail('UNAUTHORIZED', 'no auth frame within the time limit', 4401), opts.authMs || 10000);
    let expiry;
    s.expire = () => fail('TOKEN_EXPIRED', 'token expired', 4401);
    function auth(token) {
      const who = token && state.auth(token);
      if (!who) return fail('UNAUTHORIZED', 'invalid or expired token', 4401);
      if ([...conns].filter((x) => x.who && x.who.subject === who.subject).length >= limits.perSubject) return fail('RATE_LIMITED', 'too many connections', 4429);
      s.who = who;
      clearTimeout(authTimer);
      clearTimeout(expiry);
      if (who.expiresAtMs) expiry = setTimeout(s.expire, Math.max(0, who.expiresAtMs - Date.now()));
      c.send({ op: 'authenticated' });
    }
    function allowed(accountId) {
      const a = state.account(accountId);
      if (!a) return false;
      if (s.who.role === 'trader') return a.traderId === s.who.subject || (s.who.accounts || []).includes(accountId);
      return true;
    }
    function onText(text) {
      let m;
      try { m = JSON.parse(text); } catch { return err('BAD_REQUEST', 'not JSON'); }
      if (!m || typeof m !== 'object') return err('BAD_REQUEST', 'not an object');
      if (m.op === 'auth') return auth(m.token);
      if (!s.who) return fail('UNAUTHORIZED', 'authenticate first', 4401);
      const id = m.accountId;
      if (m.op === 'subscribe') {
        if (!allowed(id)) return err(state.account(id) ? 'FORBIDDEN' : 'NOT_FOUND', 'account not available', id);
        if (!s.subs.has(id) && s.subs.size >= limits.accounts) return err('RATE_LIMITED', 'account subscription limit', id);
        const journal = state.events(id) || [];
        const last = journal.length ? journal[journal.length - 1].sequence : 0;
        const replay = m.afterSeq == null ? [] : journal.filter((e) => e.sequence > m.afterSeq);
        s.subs.set(id, last);
        s.skip.delete(id);
        c.send({ op: 'subscribed', accountId: id });
        for (const event of replay) c.send({ op: 'event', event });
      } else if (m.op === 'unsubscribe') {
        s.subs.delete(id);
        c.send({ op: 'unsubscribed', accountId: id });
      } else if (m.op === 'subscribeMarket' || m.op === 'subscribeCandles') {
        const candles = m.op === 'subscribeCandles';
        const channel = candles ? 'candle' : m.channel;
        const map = candles ? s.candles : s.markets;
        const sub = candles
          ? { channel, instrumentId: m.instrumentId, source: m.source || 'last', interval: m.interval || '1m' }
          : { channel, instrumentId: m.instrumentId, depth: m.depth || 20 };
        const bad = market.check(sub);
        if (bad) return err('BAD_REQUEST', bad);
        const key = [channel, sub.instrumentId, sub.source, sub.interval].join('|');
        if (!map.has(key) && map.size >= (candles ? limits.candles : limits.markets)) return err('RATE_LIMITED', 'market subscription limit');
        map.set(key, sub);
        c.send({ op: 'subscribed', channel, instrumentId: sub.instrumentId });
        push(s, sub);
      } else if (m.op === 'unsubscribeMarket' || m.op === 'unsubscribeCandles') {
        const candles = m.op === 'unsubscribeCandles';
        const key = [candles ? 'candle' : m.channel, m.instrumentId, candles ? m.source || 'last' : undefined, candles ? m.interval || '1m' : undefined].join('|');
        (candles ? s.candles : s.markets).delete(key);
        c.send({ op: 'unsubscribed', channel: candles ? 'candle' : m.channel, instrumentId: m.instrumentId });
      } else err('BAD_REQUEST', 'unknown op');
    }
    if (headerToken) auth(headerToken);
  }

  function push(s, sub) {
    const id = sub.instrumentId;
    if (sub.channel === 'book') s.c.send({ op: 'book', data: market.book(id, sub.depth) });
    else if (sub.channel === 'ticker') s.c.send({ op: 'ticker', data: market.ticker(id) });
    else if (sub.channel === 'trades') s.c.send({ op: 'trades', instrumentId: id, data: market.trades(id, 3).reverse() });
    else {
      const k = market.candles(id, { source: sub.source, interval: sub.interval, limit: 2 });
      const now = k[k.length - 1];
      // the previous candle is sent once more, closed, when the interval rolls
      if (sub.open && sub.open < now.openTime && k.length > 1) s.c.send({ op: 'candle', instrumentId: id, source: sub.source, interval: sub.interval, data: { ...k[0], closed: true } });
      sub.open = now.openTime;
      s.c.send({ op: 'candle', instrumentId: id, source: sub.source, interval: sub.interval, data: { ...now, closed: false } });
    }
  }

  state.on('event', (event) => {
    for (const s of conns) {
      const id = event.accountId;
      if (!s.subs.has(id)) continue;
      // already covered by the replay
      if (event.sequence > 0 && event.sequence <= s.subs.get(id)) continue;
      if (event.sequence > 0) s.subs.set(id, event.sequence);
      if (event.sequence > 0 && s.skip.get(id) > 0) { s.skip.set(id, s.skip.get(id) - 1); continue; }
      s.c.send({ op: 'event', event });
    }
  });

  const timers = [
    setInterval(() => { for (const s of conns) for (const sub of [...s.markets.values(), ...s.candles.values()]) push(s, sub); }, opts.marketMs || 250),
    setInterval(() => { for (const s of conns) s.c.ping(); }, opts.pingMs || 20000),
  ];
  timers.forEach((t) => t.unref());

  const api = {
    attach(server) {
      server.on('upgrade', (req, socket) => {
        const key = req.headers['sec-websocket-key'];
        if (new URL(req.url, 'http://x').pathname !== '/v1/ws' || !key) return socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        const h = /^Bearer (.+)$/.exec(req.headers.authorization || '');
        serve(socket, h && h[1]);
      });
    },
    // next n live events of the account are not sent, so the client sees a jump in sequence
    skip(accountId, n = 1) { for (const s of conns) if (s.subs.has(accountId)) s.skip.set(accountId, n); },
    // code: GAP | SLOW_CONSUMER | TOKEN_EXPIRED. GAP drops that account's subscription, the others close the socket.
    error(code, accountId) {
      for (const s of [...conns]) {
        if (accountId && !s.subs.has(accountId)) continue;
        if (code === 'TOKEN_EXPIRED') { s.expire(); continue; }
        s.c.send({ op: 'error', code, message: 'fake ' + code, accountId });
        if (code === 'GAP') s.subs.delete(accountId); else s.c.close(1013);
      }
    },
    handle(req, res, url) {
      if (req.method !== 'POST' || (url.pathname !== '/_fake/gap' && url.pathname !== '/_fake/ws-error')) return false;
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        let b = {};
        try { b = JSON.parse(raw || '{}'); } catch { res.writeHead(400); return res.end(); }
        // /_fake/gap {accountId, skip?: n} drops n events silently; without skip it sends a GAP error
        if (url.pathname === '/_fake/gap') { if (b.skip) api.skip(b.accountId, b.skip); else api.error('GAP', b.accountId); }
        else api.error(b.code || 'SLOW_CONSUMER', b.accountId);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
      return true;
    },
    close() { timers.forEach(clearInterval); for (const s of [...conns]) s.c.close(1001); },
  };
  return api;
}

module.exports = { createWs };
