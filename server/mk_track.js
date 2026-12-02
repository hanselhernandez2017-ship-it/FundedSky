// Marketing board: person-level tracking, journeys, tracking links and the ledger (docs/plans/marketing-board.md, lane A).
// A0 foundation: the mounts, the beacon address and the exported names (section 2.2) are here so other lanes can import them.
// Everything that would store or read a person is a stub until lane A lands; the stubs store nothing.
const auth = require('./auth');
const { bad } = require('./util');

// Tracking-link macros each ad platform fills in at click time (used by buildUrl)
const MACROS = {
  meta: { campaign_id: '{{campaign.id}}', adset_id: '{{adset.id}}', ad_id: '{{ad.id}}' },
  google: { campaign_id: '{campaignid}', adset_id: '{adgroupid}', ad_id: '{creative}' },
  tiktok: { campaign_id: '__CAMPAIGN_ID__', adset_id: '__AID__', ad_id: '__CID__' },
  x: null, // X has no click-time macros: the link carries fixed ids
};

// app: the Express app. h: the route wrapper from index.js. limit(n, ms, name): its per-address rate limit.
// Must run before index.js mounts the trader router at /api (which signs in every /api path) and the /api/admin router.
function mount(app, { h, limit }) {
  // Browser beacon (web/runtime/mk.js). Stub: answers 204 and keeps nothing.
  app.post('/api/mk/t', limit(60, 60000, 'mk-beacon'), (req, res) => res.status(204).end());
  // Back office marketing API. Changes share the back office's write cap; reads are not limited (as for /api/admin).
  const writeCap = limit(240, 60000, 'admin-write');
  app.use('/api/admin/mk', (req, res, next) => (req.method === 'GET' ? next() : writeCap(req, res, next)), auth.needStaff, require('./mk_admin').router(h));
}

// Consent for person-level tracking: analytics accepted (fs_consent=a1) and no Global Privacy Control signal
function consentOk(req) {
  const c = auth.parseCookies((req && req.headers && req.headers.cookie) || '');
  const gpc = String((req && req.get ? req.get('sec-gpc') : req && req.headers && req.headers['sec-gpc']) || '').trim() === '1';
  return c.fs_consent === 'a1' && !gpc;
}

const EMPTY = { platform: 'direct', source: 'direct', medium: '', campaign: '', adset: '', ad: '', creative: '', term: '', campaign_id: '', adset_id: '', ad_id: '', click_id: null, click_kind: null, aff_code: null, link_id: null };
// Stubs (lane A fills these in)
function classify() { return Object.assign({}, EMPTY); }
async function record() { return null; }
async function linkUser() { return null; }
async function syncLedger() { return { added: [] }; }
async function journeys({ page } = {}) { return { rows: [], page: Number(page) || 0, more: false }; }
async function journey() { return null; }
function buildUrl() { bad('Tracking links are not ready yet.', 501); }
async function listLinks() { return { rows: [] }; }
async function createLink() { bad('Tracking links are not ready yet.', 501); }
async function deleteLink() { bad('Tracking links are not ready yet.', 501); }
async function forget() { return null; }
async function prune() { return { touches: 0 }; }
function start() {}
async function stop() {}
function routes() {}

module.exports = { mount, consentOk, classify, record, linkUser, syncLedger, journeys, journey, MACROS, buildUrl, listLinks, createLink, deleteLink, forget, prune, start, stop, routes };
