// Where the server may send requests, and which addresses an admin may save in Settings.
// 1. Integration URLs (Settings > Integrations): the payment gateway, the PostHog host and the Slack and Discord webhook
//    addresses are checked against fixed allowlists when saved and again when read (integrations.js cfg and test), so a bad
//    value saved before this check, or written straight into the database, counts as not configured.
// 2. Outgoing webhooks (Settings > Webhooks): addresses that resolve to a private, loopback, link-local, carrier-grade NAT,
//    cloud metadata or other reserved range are refused when saved and again when sent. postJSON connects to the very address
//    it checked (the check runs inside the connection's own DNS lookup), so a name that changes its answer between the check
//    and the connection (DNS rebinding) cannot reach an internal host.
const dns = require('dns');
const net = require('net');
const https = require('https');

// ---------- integration URL allowlists ----------
// NMI's own hosts, NMI white-label gateways (*.transactiongateway.com) and TailoredPay's own domain. A gateway on another host can be
// added with FS_GATEWAY_HOSTS (comma-separated host names, set by the owner in the server settings, never from the back office).
const GATEWAY_HOSTS = ['secure.nmi.com', 'secure.networkmerchants.com'];
const GATEWAY_SUFFIXES = ['.transactiongateway.com', '.tailoredpay.com'];
const extraGateways = () => String(process.env.FS_GATEWAY_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(s));
const gatewayHostOk = (h) => GATEWAY_HOSTS.includes(h) || extraGateways().includes(h) || GATEWAY_SUFFIXES.some((s) => h.endsWith(s) && h.length > s.length);
const POSTHOG_HOSTS = ['us.i.posthog.com', 'eu.i.posthog.com'];

const parse = (v) => { try { return new URL(String(v)); } catch (e) { return null; } };
// A bare https origin: no user name or password, no port other than 443, no path, query or fragment
const bareOrigin = (u) => !!u && u.protocol === 'https:' && !u.username && !u.password && (u.port === '' || u.port === '443') && (u.pathname === '/' || u.pathname === '') && !u.search && !u.hash;

// Each rule returns the value to use (normalised) or null when it is not allowed. An empty value means "use the default".
const RULES = {
  gateway: { msg: 'The Gateway URL must be your gateway\'s https address, such as https://secure.nmi.com.',
    ok: (v) => { const u = parse(v); return bareOrigin(u) && gatewayHostOk(u.hostname.toLowerCase()) ? 'https://' + u.hostname.toLowerCase() : null; } },
  posthog: { msg: 'The PostHog host must be https://us.i.posthog.com or https://eu.i.posthog.com.',
    ok: (v) => { const u = parse(v); return bareOrigin(u) && POSTHOG_HOSTS.includes(u.hostname.toLowerCase()) ? 'https://' + u.hostname.toLowerCase() : null; } },
  slack: { msg: 'The Slack webhook address must start with https://hooks.slack.com/services/.',
    ok: (v) => { const s = String(v); const u = parse(s); return /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_/-]+$/.test(s) && u && u.hostname === 'hooks.slack.com' && !u.username && !u.port ? s : null; } },
  discord: { msg: 'The Discord webhook address must start with https://discord.com/api/webhooks/.',
    ok: (v) => { const s = String(v); const u = parse(s); return /^https:\/\/discord(app)?\.com\/api\/webhooks\/[A-Za-z0-9_/-]+$/.test(s) && u && /^discord(app)?\.com$/.test(u.hostname) && !u.username && !u.port ? s : null; } },
  // Trading engine (PTE) base URL: https on port 443 on a public host name or public IP (no localhost, .local, .internal, private
  // or reserved ranges), no user name, password, query or fragment. A path is allowed as a prefix (ptePrefix): requests go to
  // <origin><prefix>/v1/... The name's DNS answer is checked again when connecting (pteCheckHost; the engine client uses guardedLookup).
  pte: { msg: 'The Base URL must be the trading engine\'s public https address, for example https://engine.example.com or https://engine.example.com/v1.',
    ok: (v) => { const u = parse(v); if (!u || /[?#\\]/.test(v) || u.protocol !== 'https:' || u.username || u.password || (u.port !== '' && u.port !== '443') || u.search || u.hash) return null;
      const h = u.hostname.toLowerCase(); const p = ptePrefix(v, u); return publicHost(h) && p != null ? 'https://' + h + p : null; } }
};
// Which integration field follows which rule
const FIELD_RULES = { tailoredpay: { gatewayUrl: 'gateway' }, posthog: { host: 'posthog' }, slack: { webhookUrl: 'slack' }, discord: { webhookUrl: 'discord' }, pte: { gatewayUrl: 'pte' } };
// The rule for one field, or null when the field is not an address
const ruleFor = (id, k) => { const n = (FIELD_RULES[id] || {})[k]; return n ? RULES[n] : null; };
// Check one value: { ok: true, value } with the normalised value, or { ok: false, msg }
function checkField(id, k, v) {
  const r = ruleFor(id, k); if (!r || v == null || v === '') return { ok: true, value: v };
  const out = r.ok(String(v).trim()); return out ? { ok: true, value: out } : { ok: false, msg: r.msg };
}
// ---------- Discord bot API (server/discord.js) ----------
// Every bot, OAuth and interaction follow-up call is built here from a path, so it can only reach https://discord.com/api/v10.
// DISCORD_API_BASE points at a local stand-in for tests on a laptop (http://127.0.0.1:<port> or localhost only); it is ignored in
// production and on Railway.
const DISCORD_API = 'https://discord.com/api/v10';
const IS_PROD = () => process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const discordBase = () => { const s = String(process.env.DISCORD_API_BASE || '').replace(/\/+$/, ''); return !IS_PROD() && /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}(\/[\w/.-]*)?$/.test(s) ? s : DISCORD_API; };
// The full address for an API path such as /channels/123/messages. Refuses anything that is not a plain path (no scheme, host,
// "..", query tricks or spaces): the path is the only part a caller chooses.
function discordUrl(p) {
  const s = String(p || '');
  if (!/^\/[A-Za-z0-9_@\-./]*(\?[A-Za-z0-9_=&%.-]*)?$/.test(s) || /\.\.|\/\//.test(s)) throw refuse('Not a Discord API path.');
  return discordBase() + s;
}

// ---------- Trading engine (PTE) ----------
// The engine's base address: the Base URL saved in Settings > Integrations > Trading Engine. PTE_BASE points at a local stand-in for
// tests on a laptop (http://127.0.0.1:<port> or localhost only, like SUMSUB_BASE); it is ignored in production and on Railway.
// Returns '' when neither is usable.
const pteEnvBase = () => { const s = String(process.env.PTE_BASE || '').replace(/\/+$/, ''); return !IS_PROD() && /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(s) ? s : ''; };
function pteBase(saved) { const env = pteEnvBase(); if (env) return env; const x = checkField('pte', 'gatewayUrl', saved); return x.ok && x.value ? x.value : ''; }
// Before connecting to a saved (not PTE_BASE) engine address: every address its name resolves to now must be public
async function pteCheckHost(base) { if (base === pteEnvBase()) return; await checkHook(base); }

// Script hosts every allowed gateway can serve Collect.js from, for the Content-Security-Policy
const gatewayCsp = () => GATEWAY_HOSTS.concat(extraGateways()).map((h) => 'https://' + h).concat(GATEWAY_SUFFIXES.map((s) => 'https://*' + s));

// ---------- private address guard for outgoing webhooks ----------
const BL = new net.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]].forEach(([a, p]) => BL.addSubnet(a, p, 'ipv4'));
// IPv6 (a separate list: Node's BlockList also matches IPv4 addresses against IPv6 ::ffff: rules): NAT64, discard, Teredo,
// documentation, 6to4, unique local (includes AWS fd00:ec2::254), link-local, old site-local, multicast. Translated forms are
// refused whole rather than decoded.
const BL6 = new net.BlockList();
[['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]].forEach(([a, p]) => BL6.addSubnet(a, p, 'ipv6'));
// The 8 groups of an IPv6 address as numbers (a dotted IPv4 tail becomes the last two groups)
function groups6(a) {
  let s = a; const m = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (m) { const o = m[1].split('.').map(Number); s = s.slice(0, -m[1].length) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16); }
  const [h, t] = s.split('::'); const hp = h ? h.split(':') : []; const tp = t !== undefined && t ? t.split(':') : [];
  const mid = t === undefined ? [] : new Array(8 - hp.length - tp.length).fill('0');
  return hp.concat(mid, tp).map((x) => parseInt(x, 16));
}
// True when the address must not be contacted (anything that is not a plain IP is refused too)
function blockedIp(ip) {
  const a = String(ip || '').replace(/^\[|\]$/g, '').replace(/%.*$/, ''); const f = net.isIP(a);
  if (!f) return true; if (f === 4) return BL.check(a, 'ipv4');
  const g = groups6(a.toLowerCase()); if (g.length !== 8 || g.some((x) => !(x >= 0 && x <= 0xffff))) return true;
  // ::, ::1, IPv4-compatible (::a.b.c.d) and IPv4-mapped (::ffff:a.b.c.d): judged by the IPv4 address inside, or refused
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0 || g[5] === 0xffff)) { if (g[5] === 0 && g[6] === 0) return true; return BL.check([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join('.'), 'ipv4') || g[5] === 0; }
  return BL6.check(a, 'ipv6');
}
const M = { blockedIp };
// The path part of a trading engine Base URL, as the prefix put before /v1/...: '' for none. Trailing slashes and one trailing /v1
// (any case) are dropped, so https://e.com, https://e.com/, https://e.com/v1 and https://e.com/v1/ all give '' and https://e.com/pte/v1/
// gives '/pte'. Each segment is letters, digits and . _ ~ - only; '..' (also written %2e), '//' and anything else is refused (null).
function ptePrefix(raw, u) {
  const rp = String(raw).replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '');
  if (/[\s\x00-\x1f\x7f]/.test(String(raw)) || /\.\.|%2e|%2f|%5c|(^|\/)\.(\/|$)/i.test(rp)) return null;
  const p = u.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
  return /^(\/[A-Za-z0-9._~-]+)*$/.test(p) && !/(^|\/)\.(\/|$)/.test(p) ? p : null;
}
const refuse = (msg) => Object.assign(new Error(msg), { code: 'FS_REFUSED' });
const PRIVATE_MSG = 'This address points to a private or internal network. Use a public https address.';
// A host name or IP literal (u.hostname, lower case) that may be contacted: not a private or reserved IP, not a local-only name
const publicHost = (h) => { const a = String(h || '').replace(/^\[|\]$/g, ''); if (!a) return false; if (net.isIP(a)) return !M.blockedIp(a);
  return /^[a-z0-9.-]+$/.test(a) && a.includes('.') && !/^localhost$|\.localhost$|\.local$|\.internal$|\.localdomain$|\.home\.arpa$/.test(a); };
// The parsed URL when it is a usable outgoing webhook address, else throws a plain-English error
function hookUrl(url) {
  const u = parse(url); if (!u || u.protocol !== 'https:' || !u.hostname || u.username || u.password || /\s/.test(String(url))) throw refuse('Use a full https address.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && M.blockedIp(host)) throw refuse(PRIVATE_MSG);
  if (!net.isIP(host) && (/^localhost$|\.localhost$|\.local$|\.internal$|\.localdomain$/i.test(host) || !host.includes('.'))) throw refuse(PRIVATE_MSG);
  return u;
}
// DNS lookup that refuses the whole name when any of its addresses is private. Used as the connection's own lookup.
function guardedLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  dns.lookup(hostname, { all: true, verbatim: true, family: (options && options.family) || 0 }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length) return cb(refuse('This address has no IP address.'));
    if (addrs.some((x) => M.blockedIp(x.address))) return cb(refuse(PRIVATE_MSG));
    if (options && options.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}
// Check an address when it is saved: the format, then every address the name resolves to now
async function checkHook(url) {
  const u = hookUrl(url); const host = u.hostname.replace(/^\[|\]$/g, ''); if (net.isIP(host)) return u;
  await new Promise((res, rej) => guardedLookup(host, { all: true }, (e) => (e ? rej(e.code === 'FS_REFUSED' ? e : refuse('We could not find this address. Check the host name.')) : res())));
  return u;
}
// POST a body to an outgoing webhook address. Resolves to { status } (redirects are not followed); rejects on a refused address,
// a connection error or the timeout.
function postJSON(url, { headers, body, timeout } = {}) {
  return new Promise((resolve, reject) => {
    let u; try { u = hookUrl(url); } catch (e) { return reject(e); }
    const host = u.hostname.replace(/^\[|\]$/g, ''); let done = false;
    const fin = (fn, v) => { if (done) return; done = true; clearTimeout(tm); fn(v); };
    const req = https.request({ host, servername: net.isIP(host) ? undefined : host, port: u.port || 443, path: u.pathname + u.search, method: 'POST', agent: false, lookup: guardedLookup,
      headers: Object.assign({}, headers || {}, { 'Content-Length': Buffer.byteLength(body || '') }) }, (res) => { res.resume(); fin(resolve, { status: res.statusCode }); });
    const tm = setTimeout(() => { req.destroy(Object.assign(new Error('Timed out'), { name: 'TimeoutError' })); }, timeout || 10000);
    req.on('error', (e) => fin(reject, e));
    req.end(body || '');
  });
}

module.exports = { ptePrefix, pteBase, pteEnvBase, pteCheckHost, publicHost, discordUrl, discordBase, DISCORD_API, RULES, FIELD_RULES, ruleFor, checkField, gatewayCsp, POSTHOG_HOSTS, blockedIp, hookUrl, checkHook, postJSON, guardedLookup, PRIVATE_MSG, _m: M };
