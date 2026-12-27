// Back office least privilege: which boards each staff role opens, and which part of GET /api/admin/boot each role gets.
// Admins open every board and get the boot data unchanged. Write rights stay where they are (need() on each route,
// STORE_ROLES and LIST_ROLES in admin.js); this file decides reads. The role matrix is written down in docs/areas/back-office.md.
const STAFF = ['support', 'risk', 'finance'];

// Board key (web/admin/pages/<key>.js, /admin/<key>) -> the roles besides admin that use it. Based on each board's write routes:
// a role opens a board when it can do that board's work, or when the board is where it reads what its own work needs.
const BOARDS = {
  home: STAFF, users: STAFF, support: STAFF, team: STAFF, analytics: STAFF, health: STAFF, blog: STAFF, packs: STAFF, compliance: STAFF,
  // Risk > Payouts: Finance denies and sends back payouts; Profitability and Exposure are money questions
  risk: ['risk', 'finance'], platforms: ['risk', 'finance'], insights: ['risk', 'finance'],
  // the blocklist (LIST_ROLES.blocklist) is kept by Risk and Support; the linked-trader data itself (GET /fraud) is Risk's
  fraud: ['risk', 'support'], catalog: ['risk'],
  // Support keeps the refund, order and payout-method tools on Finance; the Overview and Ledger stay Finance's (finance.js)
  finance: ['finance', 'support'], disputes: ['finance', 'support'], affiliates: ['finance'],
  // Risk sends progress announcements (POST /emails/announce)
  emails: ['support', 'risk'], content: ['support'], competitions: ['support', 'risk'], rewards: ['support'], community: ['support'],
  marketing: [], settings: [],
  // Paper Trading Engine controls (web/admin/pages/engine.js): rollout, webhook and account close. Reads for Risk and Finance, like
  // Trading Platforms; server/pte/adminapi.js decides who may change what
  engine: ['risk', 'finance']
};
const opens = (u, b) => !!u && (u.role === 'admin' || (BOARDS[b] || []).includes(u.role));
const boardsOf = (u) => Object.keys(BOARDS).filter((b) => opens(u, b));
// Roles for need(): every role that opens any of these boards
const rolesFor = (...bs) => [...new Set([].concat(...bs.map((b) => BOARDS[b] || [])))];

// Store keys: a role reads a key it may save (STORE_ROLES), plus these reads (first match wins). A key not listed here is read
// only by the roles that may save it, so a new setting starts private.
const STORE_READ = [
  // Investigations (alerts, cases, linked accounts, detection rules, trade notes): Risk only. Support and Finance get the open
  // alerts' short form instead (READ_VIEW), for ticket context and the payout checks.
  [/^risk\.(alerts|cases|clusters|detectors|tstate)$/, []], [/^risk\.costs$/, STAFF], [/^risk\./, ['finance']],
  [/^catalog\.draft$/, ['finance']], [/^catalog\.(versions|labPrice)$/, ['risk']],
  [/^compliance\.(holds|settings)$/, STAFF],
  [/^finance\.tax$/, ['support', 'risk']],
  [/^(analytics\.|health\.|support\.|team\.rules$|affiliates\.tiers$)/, STAFF],
  [/^batches/, ['finance', 'support']], [/^finance\.(rails|suggested)$/, ['support']], [/^affiliates\./, ['finance']], [/^platforms\./, ['risk', 'finance']],
  [/^disputes\./, ['risk', 'support']],
  [/^users\.(kycmeta|datareq)$/, ['support', 'risk']], [/^users\./, STAFF],
  [/^emails\.(rules|tpl|state|brand)$/, ['support', 'risk']],
  [/^rewards\./, ['support']], [/^competitions\./, ['risk']], [/^fraud\./, ['support']]
];
const extraRead = (k) => { const m = STORE_READ.find(([re]) => re.test(k)); return m ? m[1] : []; };
// Short forms for roles that need a piece of a key they may not read whole
const OPEN_ALERT = ['new', 'investigating', 'second'];
const READ_VIEW = {
  'risk.alerts': { roles: ['support', 'finance'], view: (v) => (Array.isArray(v) ? v.filter((x) => x && OPEN_ALERT.includes(x.st)).map((x) => ({ id: x.id, type: x.type, sev: x.sev, st: x.st, sum: x.sum, uids: x.uids, accts: x.accts, first: x.first })) : []) },
  // Team > Approval Rules names the limits that need a second person
  'finance.settings': { roles: STAFF, view: (v) => ({ twoAbove: (v || {}).twoAbove }) },
  'risk.settings': { roles: STAFF, view: (v) => ({ payoutTwo: (v || {}).payoutTwo }) }
};
// The store as this role may read it. writers(k) is admin.js storeRoles.
function storeFor(u, store, writers) {
  if (u.role === 'admin') return store;
  const out = {};
  Object.keys(store).forEach((k) => {
    if (writers(k).includes(u.role) || extraRead(k).includes(u.role)) out[k] = store[k];
    else if (READ_VIEW[k] && READ_VIEW[k].roles.includes(u.role)) out[k] = READ_VIEW[k].view(store[k]);
  });
  return out;
}

// Audit rows by the board they belong to (the same areas as Home's activity links). A role sees the rows of boards it opens;
// anything not listed (integrations, keys, webhooks, settings, marketing, Discord) stays with admins.
const AUDIT_BOARDS = [
  [/^approval\./, ['team', 'users']], [/^(store\.team\.(invites|networks|security)|staff\.invite)/, ['settings']], [/^(staff|store\.team)\b/, ['team', 'users']],
  [/^(apikey|integration|webhook|hook|store\.webhooks|settings\.|maint\.|mk\.|discord\.)/, ['settings']],
  [/^(store\.users\.|list\.countries|privacy\.)/, ['users']],
  [/^(store\.risk|risk|ui\.risk)\./, ['risk']], [/^list\.blocklist/, ['risk', 'fraud']], [/^(store\.fraud|fraud)\./, ['fraud']],
  [/^(store\.finance|batch)\./, ['finance']], [/^(store\.disputes|dispute)/, ['disputes', 'risk']],
  [/^(store\.catalog|catalog)\./, ['catalog']], [/^(store\.emails|email|maillist|campaign)\./, ['emails']],
  [/^(store\.support|ticket|list\.macros|review)/, ['support']], [/^(store\.rewards|card|coupon|reward)\./, ['rewards']], [/^packs\./, ['packs', 'users']],
  [/^blog\./, ['blog']], [/^(store\.competitions|competition)\./, ['competitions']], [/^(store\.affiliate|affiliate)/, ['affiliates']],
  [/^(video|seo|content|news|list\.announcements)/, ['content']], [/^list\.incidents/, ['health']],
  [/^(store\.compliance|list\.complaints|list\.docs|compliance)/, ['compliance']], [/^(store\.platforms|platform)/, ['platforms']], [/^(store\.analytics|analytics)/, ['analytics']],
  [/^payout/, ['finance', 'risk', 'users']], [/^(order|refund)/, ['finance', 'disputes', 'users']], [/^(account|trade)|breach/, ['risk', 'users']],
  [/^(ui\.)?(user|kyc)|tax/, ['users']]
];
const auditOk = (u, action) => { if (u.role === 'admin') return true; const m = AUDIT_BOARDS.find(([re]) => re.test(action || '')); return !!m && m[1].some((b) => opens(u, b)); };

// What a role sees of each person in the boot lists. No board reads rise_status, compsAt or the mock marker, so only admins keep
// them. Finance has no identity work (no KYC route), so it gets the check's status and date, not the legal name, age or ID type.
function userFor(u, x) {
  if (u.role === 'admin') return x;
  const y = Object.assign({}, x); delete y.rise_status;
  if (y.settings && typeof y.settings === 'object') { const s = Object.assign({}, y.settings); delete s.compsAt; delete s.mock; y.settings = s; }
  if (u.role === 'finance' && y.kyc) y.kyc = { at: y.kyc.at, provider: y.kyc.provider, country: y.kyc.country, rejectNote: y.kyc.rejectNote, hidden: true };
  return y;
}

// The boot payload for this role. Admins: unchanged.
function bootFor(u, out, writers) {
  if (u.role === 'admin') return Object.assign(out, { boards: boardsOf(u) });
  const o = Object.assign({}, out, { boards: boardsOf(u) });
  o.store = storeFor(u, out.store || {}, writers);
  o.audit = (out.audit || []).filter((a) => auditOk(u, a.action)).slice(0, 300);
  // Service status for the top bar, Home, Health and Community; the error text, checks and notes are for admins (Settings)
  o.integrations = (out.integrations || []).map((x) => ({ id: x.id, name: x.name, cat: x.cat, enabled: x.enabled, status: x.status }));
  delete o.hooks; delete o.staffMfa;
  if (!opens(u, 'affiliates')) delete o.aff;
  o.users = (out.users || []).map((x) => userFor(u, x));
  o.payouts = (out.payouts || []).map((p) => { const y = Object.assign({}, p); delete y.rise; return y; });
  // the simulated-feed settings and payout cycle of each account are read by the Risk and Platforms boards only
  if (!opens(u, 'risk') && !opens(u, 'platforms')) o.accounts = (out.accounts || []).map((x) => { const y = Object.assign({}, x); delete y.sim; delete y.cycle; return y; });
  return o;
}

module.exports = { BOARDS, STAFF, opens, boardsOf, rolesFor, storeFor, auditOk, userFor, bootFor, READ_VIEW };
