// Third-party integrations. Keys are entered in the back office (Settings > Integrations),
// stored encrypted (AES-256-GCM, key from SECRETS_KEY) and read here at call time.
const crypto = require('crypto');
const db = require('./db');
const NG = require('./netguard');
const { HttpError } = require('./util');
const PC = require('./prodcheck');

const KEY = crypto.createHash('sha256').update(process.env.SECRETS_KEY || process.env.DATABASE_URL || 'fundedsky-dev').digest();
// Without SECRETS_KEY the key comes from DATABASE_URL, so anyone who has the database address (or a dump that includes it) can read
// every stored secret and payout destination. In production that is reported loudly at start-up, in the error log and on the
// back office Health board (admin.js /health). The server still starts: refusing would take the site down, and data saved so far
// was encrypted with the DATABASE_URL key. Setting SECRETS_KEY later is safe for reading: dec below falls back to that old key,
// so old values still open (they are written with the new key when next saved). Keyed hashes (mac) do change: payout_methods.dest_hash
// rows saved before no longer match the same wallet or Rise email saved after (duplicate checks miss them until they are saved again),
// and Crisp's user verification signature changes (crisp.js sigFor).
const PROD = process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const keyWarning = () => (!process.env.SECRETS_KEY && PROD ? 'SECRETS_KEY is not set. Stored secrets, payout destinations and tax details are encrypted with a key derived from DATABASE_URL. Set SECRETS_KEY (a long random value) in the server settings.' : '');
if (keyWarning()) console.error('[SECURITY WARNING] ' + keyWarning());
const OLDKEY = process.env.SECRETS_KEY ? crypto.createHash('sha256').update(process.env.DATABASE_URL || 'fundedsky-dev').digest() : null;
const enc = (s) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const e = Buffer.concat([c.update(String(s), 'utf8'), c.final()]); return 'enc:' + Buffer.concat([iv, c.getAuthTag(), e]).toString('base64'); };
const mac = (s) => crypto.createHmac('sha256', KEY).update(String(s)).digest('hex');
const decWith = (k, s) => { const b = Buffer.from(s.slice(4), 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); };
const dec = (s) => { if (!s || !String(s).startsWith('enc:')) return s; try { return decWith(KEY, s); } catch (e) { if (OLDKEY) { try { return decWith(OLDKEY, s); } catch (e2) { /* neither key */ } } return ''; } };

// Discord channel and role maps: [key, label]. Keys are what server/discord.js asks for (ch_payouts, role_funded).
const DC_CHANNELS = [['announcements', 'Announcements'], ['payouts', 'Wins and Payouts'], ['rules_updates', 'Rule Updates'], ['deals', 'Deals'], ['competitions', 'Competitions'], ['funded_news', 'Funded News (funded traders only)'], ['status', 'Status'], ['mod_log', 'Mod Log'], ['support', 'Support (tickets open as private threads here)'], ['rules', 'Rules (the I Agree to the Rules button)'],
  ['calendar', 'Macro Calendar (daily list and event warnings)'], ['market', 'Market Brief and New Trading Day Notices (UTC)'], ['recap', 'Weekly and Monthly Recap'], ['blog_tips', 'Blog and Daily Tip'], ['giveaways', 'Giveaways'], ['live', 'Live Trading Room (a Stage channel)'], ['welcome', 'Welcome']];
DC_CHANNELS.push(['journal', 'Trading Journal (a Forum channel: a daily post)'], ['community', 'Community (the weekly poll and rules quiz)']);
DC_CHANNELS.push(['stats_paid', 'Paid Out Counter (a locked voice channel, renamed daily)'], ['stats_members', 'Members Counter (a locked voice channel, renamed daily)']);
DC_CHANNELS.push(['help_watch', 'Help Center Watch (the bot answers questions here with an article)'], ['help_watch2', 'Help Center Watch 2 (a second channel, optional)']);
// Channel IDs with a default (used while the field is empty): the Welcome channel, where Sky Bot makes the website's permanent
// Join the Discord invite (server/community.js)
const DC_DEFAULTS = { ch_welcome: '1578185583476351006' };
DC_CHANNELS.find(([k]) => k === 'welcome')[1] = 'Welcome (the website\'s Join the Discord invite is made here)';
const DC_ROLES_FIXED = [['member', 'Member'], ['evaluation', 'Evaluation'], ['funded', 'Funded Trader'], ['moderator', 'Moderator (pinged on new tickets)'], ['admin', 'Admin (can dismiss scam flags)'],
  ['paid1', 'Paid Out (first payout)'], ['paid5', 'Paid 5×'], ['paid10', 'Paid 10×'], ['champion', 'Competition Champion'], ['veteran', 'Veteran (first order 6 or more months ago)'], ['live_ping', 'Live Ping (opt-in, pinged before live sessions)']];
// Size roles: one per account size in the catalog (role_size_<dollars>, e.g. role_size_50000), every plan and every size, on sale or
// not, so a trader still holding a size that was taken off sale keeps a role. Also every role_size_<n> that has a role ID saved, even
// once its size is gone from the catalog, so role sync (dc-roles) can still take that role off traders. Built from the default catalog
// at start-up and from the saved catalog and settings each time the settings are read (load), so a new size gets its field without a
// deploy. DC_ROLES is changed in place: discord.js reads it.
const sizeOk = (n) => Number.isInteger(n) && n > 0 && n <= 10000000;
const catSizes = (cat) => { const s = new Set(); for (const p of (cat && cat.plans) || []) for (const z of (p && p.sizes) || []) { const n = Number(z && z.size); if (sizeOk(n)) s.add(n); } return s; };
// The sizes with a role ID saved in the Discord settings (role_size_<n> with a value)
const savedSizes = (config) => new Set(Object.keys(config || {}).map((k) => /^role_size_(\d{1,8})$/.exec(k)).filter((m) => m && String(config[m[0]] || '').trim()).map((m) => Number(m[1])).filter(sizeOk));
// [key, label] for each size: the catalog's, then saved ones no longer in it (labelled so the owner can see why it is still there)
const dcSizeRoles = (cat, config) => { const inCat = catSizes(cat); const all = new Set([...inCat, ...savedSizes(config)]);
  return [...all].sort((a, b) => a - b).map((n) => ['size_' + n, '$' + n / 1000 + 'K Account (size role' + (inCat.has(n) ? '' : ', no longer in the catalog') + ')']); };
let dcCat = require('./catalog').DEFAULT_CATALOG; let dcConf = {};
const DC_ROLES = DC_ROLES_FIXED.concat(dcSizeRoles(dcCat, dcConf));
// The size-role keys role sync manages (size_<n>: catalog sizes plus saved ones), as of the last settings read
const dcSizeKeys = () => DC_ROLES.filter(([k]) => /^size_\d+$/.test(k)).map(([k]) => k);
function dcFields() {
  return [['botToken', 'Bot Token (Bot > Reset Token)', 'secret', '', null, { sec: 'Developer Portal' }], ['appId', 'Application ID (General Information)', 'text', ''], ['publicKey', 'Public Key (General Information)', 'text', ''], ['clientId', 'OAuth Client ID (OAuth2)', 'text', ''], ['clientSecret', 'OAuth Client Secret (OAuth2)', 'secret'], ['guildId', 'Server ID (right-click the server > Copy Server ID)', 'text', ''],
    ...DC_CHANNELS.map(([k, l], i) => ['ch_' + k, l, 'text', DC_DEFAULTS['ch_' + k] || '', null, Object.assign({ pick: 'channel' }, i ? {} : { sec: 'Channels' })]),
    ...DC_ROLES.map(([k, l], i) => ['role_' + k, l, 'text', '', null, Object.assign({ pick: 'role' }, i ? {} : { sec: 'Roles' })]),
    ['webhookUrl', 'Channel Webhook URL (old setup, used only when no bot token is saved)', 'secret', '', null, { sec: 'Fallback' }]];
}
// The size roles of the saved catalog and the saved Discord settings (either may be left out: the last one seen is kept). DC_ROLES and
// the Discord fields are rebuilt only when the list of sizes changed.
function dcSizesFrom(cat, config) {
  if (cat && Array.isArray(cat.plans) && cat.plans.length) dcCat = cat; if (config) dcConf = config;
  const next = DC_ROLES_FIXED.concat(dcSizeRoles(dcCat, dcConf)); if (next.length === DC_ROLES.length && next.every((x, i) => x[0] === DC_ROLES[i][0])) return false;
  DC_ROLES.splice(0, DC_ROLES.length, ...next); PROVIDERS.discord.fields = dcFields(); return true;
}
// Field types: text (shown), secret (write-only, masked), select
const PROVIDERS = {
  tailoredpay: { name: 'TailoredPay', cat: 'Payments', role: 'Backup card processor', desc: 'Optional. Offered to the buyer when Stripe declines a card. Becomes the main processor only if Stripe is not connected.', docs: 'https://www.tailoredpay.com',
    fields: [['gatewayUrl', 'Gateway URL', 'text', 'https://secure.nmi.com'], ['securityKey', 'Private Security Key', 'secret'], ['tokenizationKey', 'Public Tokenization Key (Collect.js)', 'text'], ['descriptor', 'Statement Descriptor', 'text', 'FUNDEDSKY']] },
  stripe: { name: 'Stripe', cat: 'Payments', role: 'Main card processor', desc: 'Cards on your own checkout page with Stripe\'s secure card fields, plus Apple Pay and Google Pay. Refunds and disputes sync back.', docs: 'https://dashboard.stripe.com/apikeys',
    fields: [['publishableKey', 'Publishable Key (pk_live_ or pk_test_)', 'text'], ['secretKey', 'Secret Key (sk_live_ or sk_test_)', 'secret'], ['webhookSecret', 'Webhook Signing Secret (whsec_)', 'secret'], ['descriptor', 'Statement Descriptor Suffix (optional)', 'text', '']] },
  confirmo: { name: 'Confirmo', cat: 'Payments', role: 'Crypto payments', desc: 'USDC, USDT and other coins at checkout. Settles to your Confirmo balance.', docs: 'https://docs.confirmo.net',
    fields: [['apiKey', 'API Key', 'secret'], ['callbackPassword', 'Callback Password', 'secret'], ['settlement', 'Settlement Currency', 'text', 'USDC']] },
  rise: { name: 'Rise', cat: 'Payouts', role: 'Trader payouts', desc: 'Invites traders to Rise and sends approved payouts from your Rise team.', docs: 'https://docs.riseworks.io',
    fields: [['environment', 'Environment', 'select', 'prod', ['prod', 'stg']], ['riseId', 'Your Rise ID', 'text'], ['privateKey', 'Wallet Private Key (signs payouts)', 'secret'], ['teamNanoid', 'Team ID (te_…)', 'text'], ['webhookSecret', 'Webhook Secret', 'secret']] },
  sumsub: { name: 'Sumsub', cat: 'Identity', role: 'Identity checks', desc: 'ID, selfie and address checks before a trader\'s first payout.', docs: 'https://docs.sumsub.com',
    fields: [['appToken', 'App Token', 'secret'], ['secretKey', 'Secret Key', 'secret'], ['webhookSecret', 'Webhook Secret Key', 'secret'], ['levelName', 'Verification Level', 'text', 'basic-kyc-level']] },
  track1099: { name: 'Track1099', cat: 'Tax', role: 'W-9 and W-8BEN forms', desc: 'Avalara 1099 & W-9 (formerly Track1099). Emails traders their W-9 or W-8BEN before payouts and files 1099-NEC for US traders.', docs: 'https://www.track1099.com/api_tokens',
    fields: [['clientId', 'Client ID (Track1099 > Account > API)', 'text', ''], ['clientSecret', 'Client Secret', 'secret'], ['companyId', 'W-9 Company ID (optional: your first company is used)', 'text', ''], ['environment', 'Environment', 'select', 'prod', ['prod', 'sandbox']]] },
  resend: { name: 'Resend', cat: 'Email', role: 'Every email the system sends', desc: 'Verification codes, receipts, payout updates and support replies.', docs: 'https://resend.com/api-keys',
    fields: [['apiKey', 'API Key (re_…)', 'secret'], ['from', 'From Address', 'text', 'FundedSky <no-reply@fundedsky.com>'], ['replyTo', 'Reply-To', 'text', 'support@fundedsky.com'], ['webhookSecret', 'Webhook Signing Secret (whsec_…)', 'secret']] },
  crisp: { name: 'Crisp', cat: 'Support', role: 'Live chat', desc: 'Chat on the website, checkout and trader dashboard. With an API token, chats land in Support and your replies go back to the chat.', docs: 'https://docs.crisp.chat/guides/rest-api/authentication/website-token/', main: 'websiteId',
    fields: [['websiteId', 'Website ID', 'text'], ['tokenId', 'API Token Identifier (Settings > Workspace Settings > Advanced configuration)', 'text', ''], ['tokenKey', 'API Token Key', 'secret']] },
  // Intercom (server/intercom.js) takes Crisp's place for live chat: when both are on, only Intercom's Messenger loads
  intercom: { name: 'Intercom', cat: 'Support', role: 'Live chat', desc: 'Chat on the website, checkout and trader dashboard, loaded only when a visitor clicks Chat With Us. Chats land in Support and your replies go back to the chat. When Crisp is also on, Intercom is used.', docs: 'https://developers.intercom.com/docs/build-an-integration/learn-more/authentication', main: 'appId',
    fields: [['appId', 'App ID (Settings > Installation > Web, app_id)', 'text'], ['region', 'Region (where your workspace is hosted)', 'select', 'us', ['us', 'eu', 'au']], ['accessToken', 'Access Token (Developer Hub > your app > Authentication)', 'secret'], ['clientSecret', 'Client Secret (Developer Hub > your app > Basic information; signs webhooks)', 'secret'], ['messengerSecret', 'Messenger Security Secret (Settings > Security > Messenger)', 'secret'], ['enforced', 'Messenger Security Enforced (switch to Yes only after turning on Enforce under Messenger Security in Intercom; until then chats are never linked to trader accounts)', 'select', 'No', ['No', 'Yes']], ['adminId', 'Admin ID (the teammate replies from Support are sent as)', 'text', '']] },
  posthog: { name: 'PostHog', cat: 'Analytics', role: 'Website tracking', desc: 'Visits, sources and checkout funnel. With a personal API key, Analytics shows who is on the site right now and what they are doing.', docs: 'https://posthog.com/docs/api/queries', main: 'projectKey',
    fields: [['projectKey', 'Project API Key (phc_…)', 'text'], ['host', 'Host', 'text', 'https://us.i.posthog.com'], ['projectId', 'Project ID (numbers, from PostHog project settings)', 'text', ''], ['personalKey', 'Personal API Key (phx_…, Query Read permission)', 'secret']] },
  searchconsole: { name: 'Google Search Console', cat: 'Analytics', role: 'Search traffic', desc: 'What people search on Google to find the site: clicks, impressions, rankings and top pages, in Analytics > SEO.', docs: 'https://developers.google.com/webmaster-tools/v1/how-tos/authorizing', main: 'serviceKey',
    fields: [['property', 'Property (as Search Console names it)', 'text', 'sc-domain:fundedsky.com'], ['serviceKey', 'Service Account Key (paste the whole .json file)', 'secret']] },
  google: { name: 'Google Sign-In', cat: 'Sign-In', role: 'Continue with Google', desc: 'Lets traders sign up and log in with their Google account. The button shows on Log In and Sign Up once this is turned on.', docs: 'https://console.cloud.google.com/auth/clients',
    fields: [['clientId', 'Client ID (ends in .apps.googleusercontent.com)', 'text'], ['clientSecret', 'Client Secret (GOCSPX-…)', 'secret']] },
  slack: { name: 'Slack', cat: 'Alerts', role: 'Team alerts', desc: 'New orders, payout requests, breaches and tickets posted to a channel.', docs: 'https://api.slack.com/messaging/webhooks',
    fields: [['webhookUrl', 'Incoming Webhook URL', 'secret']] },
  // Discord bot (server/discord.js). The 6th item of a field is { sec } (a heading in the Keys drawer) and { pick } (the drawer can
  // fill it from the server's own channel or role list). Channel and role IDs are picked here, never written into the code.
  // The old Channel Webhook URL still works on its own: payout posts go there (plain text, never naming anyone) when no bot is set up.
  discord: { name: 'Discord', cat: 'Community', role: 'Community server bot', desc: 'Posts payouts, newly funded traders, announcements, rule changes, deals, competitions and status to your Discord server, gives traders their Evaluation and Funded Trader roles, and runs the ticket and rules buttons.', docs: 'https://discord.com/developers/applications', main: 'botToken',
    fields: dcFields() },
  // Ad platforms (server/mk_send.js sends sales and sign-ups, server/mk_spend.js reads daily spend). Only people who accepted
  // analytics cookies and came from that platform are sent, as hashed email and phone.
  meta_capi: { name: 'Meta Conversions API', cat: 'Advertising', role: 'Sales to Facebook and Instagram ads', desc: 'Sends purchases and sign-ups (hashed email and phone, consented visitors only) to Meta, and reads daily ad spend for the Marketing board.', docs: 'https://developers.facebook.com/docs/marketing-api/conversions-api/get-started',
    fields: [['pixelId', 'Pixel (Dataset) ID', 'text'], ['accessToken', 'Conversions API Access Token', 'secret'], ['adAccountId', 'Ad Account ID (act_…, for spend)', 'text', ''], ['testEventCode', 'Test Event Code (optional, for Test Connection)', 'text', '']] },
  google_ads: { name: 'Google Ads', cat: 'Advertising', role: 'Sales to Google ads', desc: 'Uploads purchases and sign-ups as offline conversions with enhanced conversions (consented visitors only), retracts refunds and chargebacks, and reads daily ad spend.', docs: 'https://developers.google.com/google-ads/api/docs/conversions/upload-clicks',
    fields: [['customerId', 'Customer ID (123-456-7890)', 'text'], ['loginCustomerId', 'Manager Account ID (optional)', 'text', ''], ['developerToken', 'Developer Token', 'secret'], ['clientId', 'OAuth Client ID', 'text'], ['clientSecret', 'OAuth Client Secret', 'secret'], ['refreshToken', 'OAuth Refresh Token', 'secret'], ['purchaseAction', 'Purchase Conversion Action ID', 'text', ''], ['signupAction', 'Sign-Up Conversion Action ID (optional)', 'text', '']] },
  tiktok_events: { name: 'TikTok Events API', cat: 'Advertising', role: 'Sales to TikTok ads', desc: 'Sends purchases and sign-ups (hashed email and phone, consented visitors only) to TikTok, and reads daily ad spend.', docs: 'https://business-api.tiktok.com/portal/docs?id=1771100865818625',
    fields: [['pixelCode', 'Pixel Code', 'text'], ['accessToken', 'Events API Access Token', 'secret'], ['advertiserId', 'Advertiser ID (for spend)', 'text', ''], ['testEventCode', 'Test Event Code (optional, for Test Connection)', 'text', '']] },
  x_conversions: { name: 'X Conversions API', cat: 'Advertising', role: 'Sales to X ads', desc: 'Sends purchases and sign-ups (hashed email and phone, consented visitors only) to X. Import X spend as a CSV on the Marketing board.', docs: 'https://developer.x.com/en/docs/x-ads-api/measurement/web-conversions/conversion-api',
    fields: [['adsAccountId', 'Ads Account ID', 'text'], ['pixelId', 'Pixel ID', 'text'], ['purchaseEventId', 'Purchase Event ID (tw-…)', 'text', ''], ['signupEventId', 'Sign-Up Event ID (optional)', 'text', ''], ['consumerKey', 'API Key (Consumer Key)', 'text'], ['consumerSecret', 'API Key Secret (Consumer Secret)', 'secret'], ['accessToken', 'Access Token', 'secret'], ['accessSecret', 'Access Token Secret', 'secret']] },
  // Paper Trading Engine (PTE, server/pte/*). The server exchanges the API Key and Secret for short-lived tokens (POST /v1/auth/tokens).
  // The 6th item { ro: true } marks a value only the server writes (setServerSecret): the Webhook Secret comes back from PUT /v1/webhook
  // when the server registers its webhook, so it is never typed in, never accepted from the back office and only shown as saved or not.
  pte: { name: 'Trading Engine', cat: 'Trading', role: 'Paper Trading Engine (PTE)', desc: 'Runs orders, fills, margin and rule checks for new prop accounts. Only our server talks to it: the keys never reach a browser.', docs: '', main: 'apiKey',
    fields: [['gatewayUrl', 'Base URL (https://, a path such as /v1 is allowed)', 'text', ''], ['environment', 'Environment', 'select', 'sandbox', ['sandbox', 'production']], ['apiKey', 'API Key', 'secret'], ['apiSecret', 'API Secret', 'secret'], ['tenantId', 'Tenant ID', 'text', ''],
      ['webhookSecret', 'Webhook Secret (set by the server when it registers the webhook)', 'secret', '', null, { ro: true }]] }
};
// A field only the server sets (6th item { ro: true })
const roField = (id, k) => { const f = ((PROVIDERS[id] || {}).fields || []).find((x) => x[0] === k); return !!(f && f[5] && f[5].ro); };

let cache = null, at = 0;
async function load() {
  if (cache && Date.now() - at < 10000) return cache;
  const rows = await db.all('SELECT * FROM integrations');
  // Discord size roles follow the saved catalog (a catalog that cannot be read keeps the last list)
  let cat = null; try { cat = await require('./core').catalog(); } catch (e) { /* keeps the catalog sizes it had */ }
  try { dcSizesFrom(cat, (rows.find((r) => r.id === 'discord') || { config: {} }).config || {}); } catch (e) { console.error('[integrations] discord size roles', e.message); }
  const o = {}; rows.forEach((r) => { o[r.id] = r; }); cache = o; at = Date.now(); return o;
}
const bust = () => { cache = null; };
// Decrypted config for server use; null when the integration is off or incomplete
// A saved address that is not on its allowlist (netguard.js: gateway, PostHog host, Slack and Discord) makes the whole
// integration count as not configured, so nothing is sent there and checkout never loads a script from it.
const badField = (id, c) => { for (const k of Object.keys(NG.FIELD_RULES[id] || {})) { const x = NG.checkField(id, k, c[k]); if (!x.ok) return x.msg; } return ''; };
const badSeen = {};
async function cfg(id) {
  const r = (await load())[id]; if (!r || !r.enabled) return null;
  const out = {}; for (const [k, , type, def] of PROVIDERS[id].fields) { const v = r.config[k]; out[k] = type === 'secret' ? dec(v) : (v == null || v === '' ? def || '' : v); }
  // test keys, a sandbox gateway or Rise staging are ignored in production (prodcheck.testModeWhy; ALLOW_TEST_PAYMENTS=1 lets them run)
  const why = badField(id, out) || PC.testModeWhy(id, out);
  if (why) { if (Date.now() - (badSeen[id] || 0) > 600000) { badSeen[id] = Date.now(); console.error(`[integrations] ${id} is treated as off: ${why}`); } return null; }
  for (const k of Object.keys(NG.FIELD_RULES[id] || {})) out[k] = NG.checkField(id, k, out[k]).value;
  return out;
}
async function on(id) { return !!(await cfg(id)); }
// What the back office shows for a saved secret: the last 4 characters, or the account name of a saved Google key file
const keyHint = (v) => { if (/^\s*\{/.test(v)) { try { const j = JSON.parse(v); if (j.client_email) return 'Saved key for ' + j.client_email; } catch (e) { /* not JSON */ } } return '••••' + v.slice(-4); };
// Intercom and Crisp both on: only Intercom's Messenger loads, and both cards say so
// Intercom without Messenger Security confirmed (secret saved and Enforced set to Yes): chats come in as guests, never linked to a trader
const chatNote = (id, rows) => { const on = (k) => !!(rows[k] && rows[k].enabled); const both = on('intercom') && on('crisp');
  const ic = rows.intercom; const unlinked = id === 'intercom' && ic && (!ic.config.messengerSecret || ic.config.enforced !== 'Yes');
  const warn = unlinked ? 'Chats won\'t be linked to trader accounts until Enforce is on: save the Messenger Security Secret, turn on Enforce in Intercom, then set Messenger Security Enforced to Yes.' : '';
  const both1 = !both ? '' : id === 'intercom' ? 'Crisp is also on. Intercom is used for live chat; Crisp\'s chat does not load anywhere.' : id === 'crisp' ? 'Intercom is on, so Crisp\'s chat does not load anywhere. Existing Crisp chats in Support can still be answered.' : '';
  return [warn, both1].filter(Boolean).join(' '); };
// TailoredPay (NMI) has no webhook or read-back yet: a lost answer can charge twice and gateway refunds or chargebacks never sync
const TP_NOTE = 'Not recommended until the gateway sync is built: if the gateway\'s answer is lost the buyer can be charged twice, and refunds, voids and chargebacks made at the gateway never reach FundedSky (log them by hand in Disputes).';
// Safe view for the back office: secrets masked
async function list() {
  const rows = await load();
  // Crisp's webhook key: once an admin made a new one (crisp.js rotateHookKey) only its hash is kept, so the address cannot be shown again
  const crispKey = await require('./crisp').hookKeyInfo().catch(() => null);
  return Object.entries(PROVIDERS).map(([id, p]) => {
    const r = rows[id] || { config: {}, enabled: false };
    const addrBad = NG.FIELD_RULES[id] ? badField(id, Object.fromEntries(Object.keys(NG.FIELD_RULES[id]).map((k) => [k, (p.fields.find((f) => f[0] === k) || [])[2] === 'secret' ? dec(r.config[k] || '') : r.config[k]]))) : '';
    const note0 = chatNote(id, rows); const note1 = addrBad ? ('This service is treated as off until the address is fixed. ' + addrBad + (note0 ? ' ' + note0 : '')) : note0;
    // production: saved test keys are ignored (cfg) and the card says why; TailoredPay is not recommended until it syncs back (audit M1)
    const tm = PC.testModeWhy(id, Object.fromEntries(p.fields.map(([k, , type, def]) => [k, type === 'secret' ? dec(r.config[k] || '') : (r.config[k] == null || r.config[k] === '' ? def || '' : r.config[k])])));
    const note = [tm ? 'Treated as off: ' + tm : '', note1, id === 'tailoredpay' ? TP_NOTE : ''].filter(Boolean).join(' ');
    return { id, name: p.name, cat: p.cat, role: p.role, desc: p.desc, docs: p.docs, enabled: r.enabled, status: r.status || 'off', lastCheck: r.last_check, lastError: r.last_error || '', webhook: id === 'crisp' ? (r.config.tokenKey && !crispKey ? '/api/hooks/crisp?key=' + crispHookKey() : '') : WEBHOOKS[id] || '', hookKeyAt: id === 'crisp' && crispKey ? crispKey.at : undefined, note,
      fields: p.fields.map(([k, label, type, def, opts, x]) => ({ k, label, type, opts: opts || null, sec: (x && x.sec) || undefined, pick: (x && x.pick) || undefined, ro: (x && x.ro) || undefined, value: type === 'secret' ? '' : (r.config[k] ?? def ?? ''), set: type === 'secret' ? !!r.config[k] : undefined, hint: type === 'secret' && r.config[k] ? keyHint(dec(r.config[k]) || '') : '' })) };
  });
}
// Saves the settings and returns what changed for the audit log: old and new values for shown fields, and only
// set, replaced or cleared for secrets (never their values).
// Discord IDs are numbers (17 to 20 digits) and the Public Key is 64 hex characters: anything else is a paste of the wrong value
const dcFieldBad = (k, v, label) => { if (/^(appId|clientId|guildId|ch_|role_)/.test(k) && !/^\d{17,20}$/.test(v)) return `${String(label).replace(/ \(.*$/, '')} should be a Discord ID: 17 to 20 digits. Turn on Developer Mode in Discord (User Settings > Advanced), then right-click and Copy ID.`;
  if (k === 'publicKey' && !/^[0-9a-f]{64}$/i.test(v)) return 'The Public Key is 64 letters and numbers. Copy it from the Developer Portal > General Information.'; return ''; };
async function save(id, body, actor) {
  const p = PROVIDERS[id]; if (!p) throw new HttpError(404, 'Unknown integration');
  const r = (await load())[id] || { config: {} }; const conf = { ...r.config }; const changes = {};
  const short = (x) => String(x == null ? '' : x).slice(0, 200);
  for (const [k, label, type] of p.fields) {
    if (roField(id, k) && (k in (body.config || {}) || (Array.isArray(body.clear) && body.clear.includes(k)))) throw new HttpError(400, `${String(label).replace(/ \(.*$/, '')} is set by the server and cannot be changed here.`);
    if (!(k in (body.config || {}))) continue; let v = String(body.config[k] ?? '').trim();
    const chk = NG.checkField(id, k, v); if (!chk.ok) throw new HttpError(400, chk.msg); if (v) v = chk.value;
    if (id === 'discord' && v) { const why = dcFieldBad(k, v, label); if (why) throw new HttpError(400, why); }
    if (type === 'secret') { if (v) { changes[k] = r.config[k] ? 'replaced' : 'set'; conf[k] = enc(v); } else if (body.clear && body.clear.includes(k) && r.config[k]) { changes[k] = 'cleared'; delete conf[k]; } } else { if (short(r.config[k]) !== short(v)) changes[k] = { from: short(r.config[k]), to: short(v) }; conf[k] = v; }
  }
  // Connecting a service for the first time (its main key saved where none was before) switches it on, so a saved key is a working one.
  // A service someone turned off stays off until they turn it on again.
  const mainKey = p.main || (p.fields.find(([, , type]) => type === 'secret') || p.fields[0] || [])[0];
  const firstConnect = !r.enabled && !r.everOn && mainKey && !r.config[mainKey] && !!conf[mainKey];
  const enabled = body.enabled === undefined ? (!!r.enabled || firstConnect) : !!body.enabled;
  // Production: test keys, a sandbox gateway or Rise staging are refused here too while it is on (cfg ignores any saved before); switching it off or clearing them always saves
  if (enabled) { const plain = Object.fromEntries(p.fields.map(([k, , type, def]) => [k, type === 'secret' ? dec(conf[k] || '') : (conf[k] == null || conf[k] === '' ? def || '' : conf[k])])); const tm = PC.testModeWhy(id, plain); if (tm) throw new HttpError(400, tm); }
  await db.q(`INSERT INTO integrations(id,config,enabled,updated_by,updated_at) VALUES($1,$2,$3,$4,now()) ON CONFLICT (id) DO UPDATE SET config=$2, enabled=$3, updated_by=$4, updated_at=now()`, [id, conf, enabled, actor || null]);
  bust(); try { require('./landing').clear(); if (id === 'discord') require('./community').clear(); } catch (e) { /* the home page picks it up within 30 seconds */ }
  if (!!r.enabled !== enabled) changes.enabled = { from: !!r.enabled, to: enabled };
  // Discord: the moment it is set up is fixed now, so the first payout after setup is posted (server/discord.js markSince)
  if (id === 'discord' && enabled && (conf.botToken || conf.webhookUrl)) await require('./discord').markSince().catch(() => {});
  return changes;
}
// Saves a value only the server sets (a { ro: true } secret, such as the engine's Webhook Secret from PUT /v1/webhook). Empty clears it.
// Returns what changed for the caller's audit log (set, replaced or cleared, never the value).
async function setServerSecret(id, k, v) {
  if (!roField(id, k)) throw new Error('Not a server-set field: ' + id + '.' + k);
  const r = (await load())[id] || { config: {}, enabled: false }; const conf = { ...r.config }; const val = String(v == null ? '' : v);
  const change = val ? (r.config[k] ? 'replaced' : 'set') : (r.config[k] ? 'cleared' : ''); if (val) conf[k] = enc(val); else delete conf[k];
  await db.q(`INSERT INTO integrations(id,config,enabled,updated_at) VALUES($1,$2,$3,now()) ON CONFLICT (id) DO UPDATE SET config=$2, updated_at=now()`, [id, conf, !!r.enabled]);
  bust(); return change ? { [k]: change } : {};
}
async function mark(id, ok, err) { await db.q("UPDATE integrations SET status=$2, last_check=now(), last_error=$3 WHERE id=$1", [id, ok ? 'live' : 'error', err || '']); bust(); }
// Real calls to a service (not only the Test button in Settings) record whether it answered, so Health, Settings, Home's status list and the
// top-bar badges show a service that keeps failing as failing. A change is written at once; the same state again at most every 5 minutes.
const seenAt = {};
async function seen(id, ok, err) { try { const r = (await load())[id]; if (!r || !r.enabled) return; const msg = ok ? '' : String(err || 'Did not answer').slice(0, 300);
  const same = (ok ? r.status === 'live' : r.status === 'error' && (r.last_error || '') === msg); if (same && Date.now() - (seenAt[id] || 0) < 300000) return; seenAt[id] = Date.now(); await mark(id, ok, msg); } catch (e) { /* recording the state never breaks the call itself */ } }

// Crisp web hooks are not signed: the address carries this key instead (server/crisp.js checks it)
const crispHookKey = () => mac('crisp-hook').slice(0, 32);
const WEBHOOKS = { intercom: '/api/hooks/intercom', stripe: '/api/hooks/stripe', confirmo: '/api/hooks/confirmo', sumsub: '/api/hooks/sumsub', rise: '/api/hooks/rise', resend: '/api/hooks/resend' };

// ---------- provider calls ----------
const T = (ms) => AbortSignal.timeout(ms || 15000);
async function nmi(c, params, path = '/api/transact.php') {
  const body = new URLSearchParams({ security_key: c.securityKey, ...params });
  const r = await fetch(c.gatewayUrl.replace(/\/$/, '') + path, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: T(30000) });
  const t = await r.text(); return path.includes('query') ? t : Object.fromEntries(new URLSearchParams(t));
}
function sumsubSign(c, method, path, body) {
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = crypto.createHmac('sha256', c.secretKey).update(ts + method.toUpperCase() + path + (body || '')).digest('hex');
  return { 'X-App-Token': c.appToken, 'X-App-Access-Ts': ts, 'X-App-Access-Sig': sig, 'Content-Type': 'application/json', Accept: 'application/json' };
}
// SUMSUB_BASE: a stand-in Sumsub for tests on a laptop only (never set in production)
const SUMSUB_BASE = process.env.NODE_ENV !== 'production' && process.env.SUMSUB_BASE ? process.env.SUMSUB_BASE : 'https://api.sumsub.com';
async function sumsub(c, method, path, obj) {
  const body = obj ? JSON.stringify(obj) : '';
  const r = await fetch(SUMSUB_BASE + path, { method, headers: sumsubSign(c, method, path, body), body: body || undefined, signal: T() });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.description || j.message || 'Sumsub error ' + r.status), { sumsubStatus: r.status }); return j;
}
// A file from Sumsub (a document photo or selfie): the bytes and their type, never parsed as JSON
async function sumsubFile(c, path) {
  const h = sumsubSign(c, 'GET', path, ''); delete h['Content-Type']; h.Accept = '*/*';
  const r = await fetch(SUMSUB_BASE + path, { headers: h, signal: T() });
  if (!r.ok) { const j = await r.json().catch(() => ({})); const e = new Error(j.description || 'Sumsub error ' + r.status); e.status = r.status; throw e; }
  return { buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') || 'image/jpeg' };
}
let riseClient = null, riseFor = '';
async function rise(c) {
  const sig = c.riseId + c.environment + (c.privateKey || '').slice(-6);
  if (riseClient && riseFor === sig) return riseClient;
  const { RiseApiClient } = await import('@riseworks/sdk');
  riseClient = new RiseApiClient({ environment: c.environment || 'prod', riseIdAuth: { riseId: c.riseId, privateKey: c.privateKey } }); riseFor = sig; return riseClient;
}
// Avalara 1099 & W-9 API (Track1099's current API). A client ID and secret buy a bearer token that lasts about an hour;
// it is kept in memory and renewed a minute before it runs out.
const AV = { prod: { api: 'https://api.avalara.com/avalara1099', id: 'https://identity.avalara.com/connect/token' }, sandbox: { api: 'https://api.sbx.avalara.com/avalara1099', id: 'https://ai-sbx.avlr.sh/connect/token' } };
let avTok = null;
async function avToken(c) {
  const env = AV[c.environment] || AV.prod; const key = c.clientId + '|' + (c.environment || 'prod');
  if (avTok && avTok.key === key && avTok.until > Date.now() + 60000) return avTok.t;
  const r = await fetch(env.id, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret }).toString(), signal: T() });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(r.status === 400 || r.status === 401 ? 'Avalara rejected the Client ID or Client Secret. Create new credentials in Track1099 > Account > API.' : 'Avalara sign-in failed (' + r.status + ')');
  avTok = { key, t: j.access_token, until: Date.now() + (Number(j.expires_in) || 3600) * 1000 }; return avTok.t;
}
async function t1099(c, method, path, obj) {
  const env = AV[c.environment] || AV.prod;
  const go = async () => fetch(env.api + path, { method, headers: { Authorization: 'Bearer ' + (await avToken(c)), 'avalara-version': '2.0', 'Content-Type': 'application/json', Accept: 'application/json' }, body: obj ? JSON.stringify(obj) : undefined, signal: T() });
  let r = await go(); if (r.status === 401) { avTok = null; r = await go(); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = j.errors && (Array.isArray(j.errors) ? j.errors[0] : Object.values(j.errors)[0]); throw new Error((e && (e.detail || e.title || e.message || e[0])) || j.detail || j.title || j.message || 'Avalara 1099 error ' + r.status); }
  return j;
}
// The company forms are requested for: the one set in the back office, else the first company in the account
let avCo = null;
async function t1099Company(c) {
  if (c.companyId) return c.companyId; if (avCo && avCo.key === c.clientId) return avCo.id;
  const j = await t1099(c, 'GET', '/w9/companies?$top=1'); const co = (j.value || [])[0];
  if (!co) throw new Error('Connected, but your Track1099 account has no company yet. Add your company in Track1099 first (Add New Payer).');
  avCo = { key: c.clientId, id: co.id, name: co.name }; return co.id;
}

// Connection tests: return a short success message or throw
const TESTS = {
  async tailoredpay(c) { const t = await nmi(c, { report_type: 'profile' }, '/api/query.php'); if (/Authentication Failed|Invalid Security Key/i.test(t)) throw new Error('The gateway rejected the security key.'); if (!c.tokenizationKey) throw new Error('Add the public tokenization key so checkout can collect cards.'); return 'Gateway accepted the security key'; },
  async stripe(c) { const s = require('stripe')(c.secretKey, { timeout: 15000, maxNetworkRetries: 0 }); const b = await s.balance.retrieve(); return `Connected (${c.secretKey.startsWith('sk_live') ? 'live' : 'test'} mode, ${b.available.length} balance currencies)`; },
  async confirmo(c) { const r = await fetch('https://confirmo.net/api/v3/invoices?limit=1', { headers: { Authorization: 'Bearer ' + c.apiKey }, signal: T() }); if (r.status === 401 || r.status === 403) throw new Error('Confirmo rejected the API key.'); if (!c.callbackPassword) throw new Error('Add the callback password so payment webhooks can be verified.'); return 'Confirmo accepted the API key'; },
  async rise(c) { const cl = await rise(c); const me = await cl.me.get(); const teams = await cl.user.getTeams(); const ok = (teams.data.teams || []).some((t) => t.nanoid === c.teamNanoid); if (!ok) throw new Error('Logged in, but the team ID was not found. Teams: ' + (teams.data.teams || []).map((t) => `${t.name} (${t.nanoid})`).join(', ')); return 'Logged in to Rise as ' + ((me.data && (me.data.email || me.data.name)) || 'your account'); },
  async sumsub(c) { await sumsub(c, 'POST', '/resources/accessTokens/sdk', { userId: 'fs-connection-test', levelName: c.levelName, ttlInSecs: 60 }); return 'Sumsub issued a test token for level ' + c.levelName; },
  async track1099(c) { avTok = null; avCo = null; const id = await t1099Company(c); const co = c.companyId ? null : avCo; return `Connected to Avalara 1099 (${c.environment === 'sandbox' ? 'sandbox' : 'live'})${co && co.name ? '. Forms go out for ' + co.name : ''}`; },
  async resend(c) { const r = await fetch('https://api.resend.com/domains', { headers: { Authorization: 'Bearer ' + c.apiKey }, signal: T() }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.message || 'Resend rejected the key'); const d = (j.data || []).map((x) => `${x.name} (${x.status})`).join(', '); return d ? 'Domains: ' + d : 'Connected. Add and verify your sending domain in Resend.'; },
  async crisp(c) { if (!/^[0-9a-f-]{36}$/i.test(c.websiteId)) throw new Error('The website ID looks wrong. Copy it from Crisp > Settings > Website Settings > Setup.');
    if (!c.tokenKey || !c.tokenId) return 'Chat is on for the website, checkout and dashboard. Add the API token to answer chats from Support';
    const r = await fetch('https://api.crisp.chat/v1/website/' + c.websiteId, { headers: require('./crisp').headers(c), signal: T() });
    if (r.status === 401 || r.status === 403) throw new Error('Crisp rejected the API token. Generate a new one in Crisp > Settings > Workspace Settings > Advanced configuration.');
    if (!r.ok) throw new Error('Crisp returned ' + r.status);
    return 'Chat is on, and Support can answer chats. Add the Webhook Address below in Crisp > Settings > Website Settings > Advanced configuration > Web Hooks'; },
  // Intercom: GET /me with the access token (server/intercom.js)
  async intercom(c) { return require('./intercom').test(c); },
  async searchconsole(c) { return require('./gsc').test(c); },
  // Google answers a made-up code with invalid_grant when the ID and secret are right, and invalid_client when they are not
  async google(c) { if (!/\.apps\.googleusercontent\.com$/.test(String(c.clientId || '').trim())) throw new Error('The Client ID should end in .apps.googleusercontent.com.');
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: 'connection-test', client_id: String(c.clientId).trim(), client_secret: c.clientSecret, redirect_uri: require('./google').CALLBACK() }), signal: T() });
    const j = await r.json().catch(() => ({}));
    if (j.error === 'invalid_client' || j.error === 'unauthorized_client') throw new Error('Google did not accept this Client ID and Secret. Copy both again from Google Cloud > Google Auth Platform > Clients.');
    if (j.error === 'redirect_uri_mismatch') throw new Error('Add ' + require('./google').CALLBACK() + ' to Authorized redirect URIs on the Google client.');
    return 'Google accepted the keys. Log In and Sign Up show Continue with Google'; },
  async posthog(c) { if (!/^phc_/.test(c.projectKey)) throw new Error('Project keys start with phc_.');
    if (!c.personalKey) return 'Tracking is on. Add a personal API key and project ID to see live visitors in Analytics';
    if (!/^\d+$/.test(String(c.projectId || '').trim())) throw new Error('Tracking is on, but the project ID should be a number. Find it in PostHog > Settings > Project.');
    await require('./phlive').test(c); return 'Tracking is on, and Analytics can read live visitors'; },
  async slack(c) { const r = await fetch(c.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: ':white_check_mark: FundedSky is connected to this channel.' }), signal: T() }); if (!r.ok) throw new Error('Slack returned ' + r.status); return 'Test message posted'; },
  // Discord: with a bot token, GET /users/@me and a look at every mapped channel and role (server/discord.js test, posts nothing).
  // With only the old webhook address, a test message to that channel as before.
  async discord(c) { if (c.botToken) return require('./discord').test(c);
    if (!c.webhookUrl) throw new Error('Missing: Bot Token');
    const r = await fetch(c.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'FundedSky is connected to this channel.', allowed_mentions: { parse: [] } }), signal: T() }); if (!r.ok) throw new Error('Discord returned ' + r.status); return 'Test message posted. Add a Bot Token to use the FundedSky bot'; },
  // Ad platforms: server/mk_send.js test() (Meta and TikTok test event codes, Google validateOnly, X account read; mock locally)
  async meta_capi(c) { return require('./mk_send').test('meta_capi', c); },
  async google_ads(c) { return require('./mk_send').test('google_ads', c); },
  async tiktok_events(c) { return require('./mk_send').test('tiktok_events', c); },
  async x_conversions(c) { return require('./mk_send').test('x_conversions', c); },
  async pte(c) { return pteTest(c); }
};
// Trading Engine: exchange the key pair for a 60-second platform token, then list instruments with it. Never logs or returns the
// pair, the token or a response body; redirects are not followed. PTE_BASE (a local stand-in) is used only outside production.
// base keeps the saved path prefix (netguard 'pte' rule), so https://engine.example.com/pte calls /pte/v1/auth/tokens.
async function pteTest(c) {
  const base = NG.pteBase(c.gatewayUrl); if (!base) throw new Error('Missing: Base URL');
  const host = new URL(base).host;
  try { await NG.pteCheckHost(base); } catch (e) { throw new Error(e.code === 'FS_REFUSED' ? e.message : 'We could not find ' + host + '. Check the Base URL.'); }
  const call = async (path, opt) => { try { return await fetch(base + path, Object.assign({ redirect: 'manual', signal: T(15000) }, opt)); } catch (e) { throw new Error(e.name === 'TimeoutError' ? 'The trading engine at ' + host + ' did not answer within 15 seconds.' : 'We could not connect to the trading engine at ' + host + '.'); } };
  const basic = 'Basic ' + Buffer.from(String(c.apiKey) + ':' + String(c.apiSecret)).toString('base64');
  const r = await call('/v1/auth/tokens', { method: 'POST', headers: { Authorization: basic, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ role: 'platform', subject: 'fs-backend', ttlSec: 60 }) });
  if (r.status === 401 || r.status === 403) throw new Error('The trading engine did not accept this API Key and Secret. Check both, or ask the engine team for a new pair.');
  if (r.status === 501) throw new Error('The trading engine has key exchange switched off for this tenant. Ask the engine team to turn on API Key access.');
  if (r.status === 429) throw new Error('The trading engine is limiting sign-in attempts. Wait a minute and test again.');
  if (!r.ok) throw new Error('The trading engine answered ' + r.status + ' when exchanging the keys.');
  const j = await r.json().catch(() => ({})); if (!j || typeof j.token !== 'string' || !j.token) throw new Error('The trading engine accepted the keys but did not return a token. Check the Base URL points at the engine\'s API.');
  const ri = await call('/v1/instruments', { headers: { Authorization: 'Bearer ' + j.token, Accept: 'application/json' } });
  if (ri.status === 401 || ri.status === 403) throw new Error('The keys work, but the engine refused the token when listing instruments. Ask the engine team to check the tenant\'s platform role.');
  if (!ri.ok) throw new Error('The keys work, but listing instruments failed (' + ri.status + ').');
  const list = await ri.json().catch(() => null); if (!Array.isArray(list)) throw new Error('The keys work, but the instrument list was not readable.');
  const env = c.environment === 'production' ? 'production' : 'sandbox';
  return `Connected to the trading engine (${env}): the keys work and ${list.length} instrument${list.length === 1 ? ' is' : 's are'} listed${c.tenantId ? '' : '. Add the Tenant ID so engine webhooks can be checked'}`;
}
async function test(id) {
  const r = (await load())[id]; if (!r) throw new Error('Save the settings first.');
  const c = {}; for (const [k, , type, def] of PROVIDERS[id].fields) { const v = r.config[k]; c[k] = type === 'secret' ? dec(v) : (v == null || v === '' ? def || '' : v); }
  const missing = id === 'discord' ? [] : PROVIDERS[id].fields.filter(([k, , type]) => type === 'secret' && !c[k] && !['webhookSecret', 'callbackPassword', 'tokenKey', 'personalKey'].concat(id === 'intercom' ? ['clientSecret', 'messengerSecret'] : []).includes(k)).map((f) => f[1]);
  if (missing.length) { await mark(id, false, 'Missing: ' + missing.join(', ')); throw new Error('Missing: ' + missing.join(', ')); }
  const why = badField(id, c); if (why) { await mark(id, false, why); throw new Error(why); }
  for (const k of Object.keys(NG.FIELD_RULES[id] || {})) c[k] = NG.checkField(id, k, c[k]).value;
  try { let msg = await TESTS[id](c); await mark(id, true, ''); if (!r.enabled) msg = String(msg).replace(/^Tracking is on/, 'The key works') + '. It is switched off: click Turn On to use it.'; return msg; } catch (e) { await mark(id, false, e.message); throw e; }
}

// ---------- alerts ----------
// Outgoing webhooks set up in Settings: every alert kind is also an event (order.paid, payout.requested ...)
const EVN = { order: 'order.paid', payout: 'payout.updated', pass: 'account.passed', breach: 'account.breached', dispute: 'dispute.opened', kyc: 'kyc.updated', decline: 'payment.declined', user: 'user.created' };
// Outgoing webhooks (Settings > Webhooks). Each endpoint has its own signing secret, kept apart from the endpoint list:
// X-FundedSky-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the endpoint secret>
const hookId = (h) => h.id || 'wh_' + crypto.createHash('sha256').update(String(h.url) + '|' + String(h.at || '')).digest('hex').slice(0, 12);
const hookSecrets = async () => ((await db.one("SELECT v FROM kv WHERE k='secret.webhooks'")) || {}).v || {};
const hookHost = (u) => String(u).replace(/^https?:\/\//, '').split('/')[0];
async function sendHook(h, ev, payload, secrets) {
  const id = hookId(h); const body = JSON.stringify(payload); const t = Math.floor(Date.now() / 1000); const sec = dec((secrets || {})[id] || '');
  const headers = { 'Content-Type': 'application/json', 'User-Agent': 'FundedSky-Webhooks/1', 'X-FundedSky-Event': ev, 'X-FundedSky-Delivery': payload.id };
  if (sec) headers['X-FundedSky-Signature'] = `t=${t},v1=${crypto.createHmac('sha256', sec).update(t + '.' + body).digest('hex')}`;
  const t0 = Date.now(); let code = 0, err = '';
  // netguard.postJSON refuses private and internal addresses, checked in the connection's own DNS lookup, and follows no redirects
  try { const r = await NG.postJSON(h.url, { headers, body, timeout: 10000 }); code = r.status; } catch (e) { err = e.code === 'FS_REFUSED' ? 'Refused: ' + e.message : e.name === 'TimeoutError' ? 'Timed out after 10 s' : 'Could not connect'; }
  const ok = code >= 200 && code < 300;
  await db.q('INSERT INTO webhook_log(provider,event,ok,detail) VALUES($1,$2,$3,$4)', ['out:' + hookHost(h.url), ev, ok, JSON.stringify({ code, ms: Date.now() - t0, url: h.url, hook: id, delivery: payload.id, err: err || undefined, signed: !!sec })]).catch(() => {});
  return { ok, code, ms: Date.now() - t0, err };
}
// data: the event's fields (order code, amounts, user and so on). Events without data are not sent.
async function outHooks(kind, text, data, only) {
  try { if (!data) return []; const hs = ((await db.one("SELECT v FROM kv WHERE k='store.webhooks.out'")) || {}).v || []; const ev = EVN[kind] || kind; const secrets = await hookSecrets(); const out = [];
    for (const h of hs.filter((x) => (only ? hookId(x) === only : x.on !== false) && (x.events || []).includes(ev))) {
      out.push(await sendHook(h, ev, { id: 'evt_' + crypto.randomBytes(9).toString('hex'), event: ev, at: new Date().toISOString(), data, text: String(text || '').replace(/:[a-z_]+:\s*/g, '') }, secrets));
    }
    return out; } catch (e) { return []; /* never break the caller */ }
}
// Slack reads <...> as links, mentions (<!channel>, <@U123>) and dates, and & starts an entity. Alert texts carry what traders
// typed (ticket subjects, names), so the three are escaped as Slack asks; emoji codes like :moneybag: still work.
const slackEsc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const noEmails = (t) => String(t == null ? '' : t).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email hidden]');
async function alert(kind, text, data) {
  // Webhook endpoints have their own event choice, so they do not follow the alert switches
  if (data) outHooks(kind, text, data);
  try {
    const set = (await db.one("SELECT v FROM kv WHERE k='settings.alerts'")) || { v: {} };
    if (set.v[kind] === false) return;
    // Slack text never carries an email address (traders are named by their id); the signed outgoing webhooks keep the data
    const s = await cfg('slack'); if (s && s.webhookUrl && set.v['slack_' + kind] !== false) fetch(s.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: slackEsc(noEmails(text)) }), signal: T(8000) }).catch(() => {});
  } catch (e) { /* alerts never break the caller */ }
}
// Plain text to the old Discord channel webhook (the fallback server/discord.js uses when no bot token is saved). No mentions ever.
async function announce(text) { try { const d = await cfg('discord'); if (d && d.webhookUrl) return fetch(d.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }), signal: T(8000) }).then((r) => r.ok, () => false); } catch (e) { /* ignore */ } return false; }

// ---------- Social links ----------
// Back Office › Settings › Integrations › Social Links: the FundedSky accounts the home page's community section links to
// (server/community.js, GET /api/community). Fields as in PROVIDERS: [key, label, type, default, hosts]. Each value is an https
// address on that platform's own domain with an account path; it is saved without its query and fragment. Saved in kv settings.social
// ({ <key>: url, placeholder: [keys] }). A key never saved uses its default; an empty value hides that platform.
// placeholder: values put in for a preview that the owner has not confirmed. They are never shown in production; an admin confirms
// one by ticking it in Settings or by saving a different address.
const SOCIAL = [['x', 'X', 'url', 'https://x.com/fundedsky', ['x.com', 'twitter.com']], ['instagram', 'Instagram', 'url', '', ['instagram.com']],
  ['facebook', 'Facebook', 'url', '', ['facebook.com']], ['youtube', 'YouTube', 'url', '', ['youtube.com']], ['tiktok', 'TikTok', 'url', '', ['tiktok.com']]];
const SOC_SEG = /^@?[A-Za-z0-9._-]{1,100}$/;
function socialUrl(k, v) {
  const f = SOCIAL.find((x) => x[0] === k); if (!f) return { ok: false, msg: 'Unknown social link.' };
  v = String(v == null ? '' : v).trim(); if (!v) return { ok: true, value: '' };
  const ex = `Enter the ${f[1]} address as https://${f[4][0]}/fundedsky.`;
  if (v.length > 200) return { ok: false, msg: `The ${f[1]} address is too long. ${ex}` };
  let u; try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : 'https://' + v); } catch (e) { return { ok: false, msg: `That is not a web address. ${ex}` }; }
  if (u.protocol !== 'https:') return { ok: false, msg: `The ${f[1]} address must start with https://. ${ex}` };
  const host = u.hostname.toLowerCase();
  if (u.username || u.password || u.port || !f[4].some((d) => host === d || host === 'www.' + d)) return { ok: false, msg: `That is not ${/^[AEIOUX]/.test(f[1]) ? 'an' : 'a'} ${f[1]} address. ${ex}` };
  const segs = u.pathname.split('/').filter(Boolean);
  const fbId = k === 'facebook' && segs.length === 1 && segs[0] === 'profile.php' && /^\d{1,30}$/.test(u.searchParams.get('id') || '');
  if (!segs.length || segs.length > 3 || !segs.every((x) => SOC_SEG.test(x)) || (segs[0] === 'profile.php' && !fbId)) return { ok: false, msg: `Add the account name to the ${f[1]} address. ${ex}` };
  return { ok: true, value: 'https://' + host + '/' + segs.join('/') + (fbId ? '?id=' + u.searchParams.get('id') : '') };
}
// The account name shown on the tile (@fundedsky), or '' when the address has none (a Facebook profile.php link)
function socialHandle(k, url) {
  let segs; try { segs = new URL(url).pathname.split('/').filter(Boolean); } catch (e) { return ''; }
  if (k === 'youtube' && ['channel', 'c', 'user'].includes(segs[0])) segs = segs.slice(1);
  const h = String(segs[0] || '').replace(/^@/, ''); return h && h !== 'profile.php' ? '@' + h : '';
}
const socialRaw = async () => ((await db.one("SELECT v FROM kv WHERE k='settings.social'")) || {}).v || {};
// What Settings shows: each field with its saved value (or default when never saved) and whether it is an unconfirmed placeholder
async function socialList(raw) {
  const v = raw || await socialRaw(); const ph = Array.isArray(v.placeholder) ? v.placeholder : [];
  return SOCIAL.map(([k, label, , def, hosts]) => ({ k, label, def, host: hosts[0], value: k in v ? String(v[k] || '') : def, placeholder: ph.includes(k) && !!(k in v ? v[k] : def) }));
}
// The links the public site may show, in order. Placeholders only outside production, marked as such. raw: kv settings.social (tests)
const isProd = () => process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
async function socialPublic(raw) {
  return (await socialList(raw)).filter((x) => x.value && socialUrl(x.k, x.value).ok && (!x.placeholder || !isProd()))
    .map((x) => ({ k: x.k, name: x.label, url: x.value, handle: socialHandle(x.k, x.value), placeholder: x.placeholder || undefined }));
}
// Saves the links an admin sent (body.links { key: url }, body.confirm [keys]); returns what changed for the audit log
async function socialSave(body) {
  const b = body || {}; const links = b.links && typeof b.links === 'object' ? b.links : {}; const confirm = Array.isArray(b.confirm) ? b.confirm.map(String) : [];
  const was = await socialRaw(); const cur = await socialList(); const next = {}; const changes = {};
  for (const x of cur) {
    let v = x.value; if (x.k in links) { const r = socialUrl(x.k, links[x.k]); if (!r.ok) throw new HttpError(400, r.msg); v = r.value; }
    next[x.k] = v; if (v !== x.value) changes[x.k] = { from: x.value, to: v };
  }
  const ph = (Array.isArray(was.placeholder) ? was.placeholder : []).filter((k) => next[k] && !confirm.includes(k) && !changes[k]);
  const phWas = Array.isArray(was.placeholder) ? was.placeholder : []; const confirmed = phWas.filter((k) => !ph.includes(k));
  if (confirmed.length) changes.placeholderOff = confirmed;
  await db.q("INSERT INTO kv(k,v) VALUES('settings.social',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(Object.assign(next, ph.length ? { placeholder: ph } : {}))]);
  try { require('./community').clear(); require('./landing').clear(); } catch (e) { /* the home page picks it up within 10 minutes */ }
  return changes;
}

module.exports = { setServerSecret, roField, pteTest, noEmails, SOCIAL, socialUrl, socialHandle, socialList, socialPublic, socialSave, DC_DEFAULTS, DC_CHANNELS, DC_ROLES, dcSizeRoles, dcSizesFrom, dcSizeKeys, slackEsc, seen, keyWarning, outHooks, hookId, hookSecrets, EVN, PROVIDERS, cfg, on, list, save, test, alert, announce, nmi, sumsub, sumsubSign, sumsubFile, rise, t1099, t1099Company, enc, dec, mac, WEBHOOKS, bust, crispHookKey };
