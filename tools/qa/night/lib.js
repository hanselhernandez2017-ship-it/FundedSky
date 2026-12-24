// Night back-end test helpers (lane betest only). Never points at fundedsky.com: every request goes to 127.0.0.1 on the lane port.
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { Pool } = require('pg');

const LANE = fs.readFileSync(__dirname + '/../../../.lane', 'utf8');
const PORT = +(/port=(\d+)/.exec(LANE) || [])[1];
const DBN = (/db=(\w+)/.exec(LANE) || [])[1];
if (!PORT || !/^fs_/.test(DBN || '')) throw new Error('not a lane');
const pool = new Pool({ connectionString: `postgres://postgres@localhost:5433/${DBN}` });
const sql = async (q, p) => (await pool.query(q, p)).rows;
const one = async (q, p) => (await sql(q, p))[0] || null;

const HOST = { root: 'fundedsky.localhost', app: 'app.fundedsky.localhost', checkout: 'checkout.fundedsky.localhost', admin: 'admin.fundedsky.localhost' };
function api(host, method, path, opt = {}) {
  return new Promise((resolve, reject) => {
    // unsafe requests name our own page as their origin (the server refuses cross-site changes since the secauth merge)
    const headers = Object.assign({ Host: HOST[host] + ':' + PORT, 'User-Agent': 'fs-nighttest/1.0 node' }, /^(GET|HEAD|OPTIONS)$/.test(method) ? {} : { Origin: 'http://' + HOST[host] + ':' + PORT }, opt.headers || {});
    let data = null;
    if (opt.raw != null) { data = Buffer.isBuffer(opt.raw) ? opt.raw : Buffer.from(String(opt.raw)); if (!headers['Content-Type']) headers['Content-Type'] = 'application/json'; }
    else if (opt.body !== undefined) { data = Buffer.from(JSON.stringify(opt.body)); headers['Content-Type'] = 'application/json'; }
    if (data) headers['Content-Length'] = data.length;
    const ck = []; if (opt.tok) ck.push('fs_sess=' + opt.tok); if (opt.cookie) ck.push(opt.cookie); if (ck.length) headers.Cookie = ck.join('; ');
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path, headers }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => { const buf = Buffer.concat(chunks); const text = buf.toString('utf8'); let json = null; try { json = JSON.parse(text); } catch (e) { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, text, json, buf }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
const tokHash = (t) => crypto.createHash('sha256').update(t).digest('hex');
async function mkSession(userId, opt = {}) { const t = 'nt' + crypto.randomBytes(16).toString('hex'); await sql("INSERT INTO sessions(token,hashed,user_id,ua,ip,expires_at,mfa) VALUES($1,true,$2,'nighttest','127.0.0.1',now()+interval '2 days',$3)", [tokHash(t), userId, !!opt.mfa]); return t; }

// TOTP (RFC 6238), same as server/mfa.js
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32dec = (s) => { let bits = ''; for (const c of String(s).replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(c); if (v < 0) continue; bits += v.toString(2).padStart(5, '0'); } const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
function totp(secret, off = 0) { const step = Math.floor(Date.now() / 30000) + off; const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac('sha1', b32dec(secret)).update(c).digest(); const o = h[h.length - 1] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0'); }

// Results: one JSON line per check in results/<suite>.jsonl
const RES = __dirname + '/results'; fs.mkdirSync(RES, { recursive: true });
function suite(name) {
  const file = `${RES}/${name}.jsonl`; fs.writeFileSync(file, '');
  let pass = 0, fail = 0;
  const rec = (id, ok, what, detail) => { if (ok) pass++; else fail++; const line = { id, ok: !!ok, what, detail: detail === undefined ? undefined : detail }; fs.appendFileSync(file, JSON.stringify(line) + '\n'); console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${what}${!ok && detail !== undefined ? ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400) : ''}`); return ok; };
  const done = async () => { console.log(`\n${name}: ${pass} pass, ${fail} fail`); await pool.end(); };
  return { rec, done };
}
const lastAudit = (action, target) => one('SELECT * FROM audit WHERE action=$1' + (target != null ? ' AND target=$2' : '') + ' ORDER BY id DESC LIMIT 1', target != null ? [action, String(target)] : [action]);
const auditSince = (id, action, target) => one('SELECT * FROM audit WHERE id>$1 AND action=$2' + (target != null ? ' AND target=$3' : '') + ' ORDER BY id DESC LIMIT 1', target != null ? [id, action, String(target)] : [id, action]);
const maxId = async (t) => Number((await one(`SELECT COALESCE(max(id),0) m FROM ${t}`)).m);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Session tokens of the local test users: NT_<ROLE>_TOKEN (NT_ADMIN_TOKEN, ..., NT_TRADER1_TOKEN), else the table in
// tools/dev/test-sessions.local.md (git-ignored, made with the local database; the first trader row is trader1, the second trader2).
// No tokens are written here: they change when the local database is made again.
const TOK = (() => {
  const out = {}; let rows = [];
  try { rows = fs.readFileSync(__dirname + '/../../dev/test-sessions.local.md', 'utf8').split('\n').map((l) => l.split('|').map((c) => c.trim())).filter((c) => c.length >= 5 && /^[a-z]+$/.test(c[1]) && c[3] && c[3] !== 'Token'); } catch (e) { rows = []; }
  let n = 0; for (const c of rows) { const k = c[1] === 'trader' ? 'trader' + (++n) : c[1]; if (!out[k]) out[k] = c[3]; }
  for (const k of ['admin', 'support', 'risk', 'finance', 'trader1', 'trader2']) { const v = process.env['NT_' + k.toUpperCase() + '_TOKEN']; if (v) out[k] = v; }
  return out;
})();
// A fresh trader (example.com address, so emails land in the outbox), confirmed, with a session. opt.kyc: 'verified' etc.
async function mkTrader(tag, opt = {}) {
  const email = `nt-${tag}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}@example.com`; const pw = 'NightPass' + Math.random().toString(36).slice(2, 6) + '9Z';
  const r = await api('app', 'POST', '/api/auth/signup', { body: { email, password: pw, first: 'Night', last: tag.replace(/[^A-Za-z]/g, '') || 'Tester', country: opt.country || 'United States', consent: true, phone: '2025550' + String(Math.floor(Math.random() * 900) + 100), phoneIso: 'US' } });
  if (r.status !== 200) throw new Error('signup ' + r.status + ' ' + r.text);
  const u = await one('SELECT * FROM users WHERE email=$1', [email]);
  await sql('UPDATE users SET verified=true' + (opt.kyc ? ', kyc_status=$2' : '') + ' WHERE id=$1', opt.kyc ? [u.id, opt.kyc] : [u.id]);
  const tok = await mkSession(u.id); return Object.assign(u, { tok, pw, email });
}
async function buy(tok, items, pay = true) {
  const o = await api('app', 'POST', '/api/orders', { tok, body: { items } }); if (o.status !== 200 || !o.json.code) return { err: o.status + ' ' + o.text };
  if (!pay) return { code: o.json.code, total: o.json.total };
  const p = await api('checkout', 'POST', `/api/orders/${o.json.code}/pay`, { tok, body: { card: '4242424242424242', exp: '12/30', cvc: '123' } });
  const row = await one('SELECT * FROM orders WHERE code=$1', [o.json.code]);
  return { code: o.json.code, pay: p.status, payText: p.text, order: row, accounts: (row.meta && row.meta.accounts) || [] };
}
module.exports = { mkTrader, buy, api, sql, one, pool, mkSession, totp, suite, lastAudit, auditSince, maxId, wait, TOK, PORT, DBN, tokHash };
