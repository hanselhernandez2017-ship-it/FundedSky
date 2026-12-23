// Production checks shared by payments, integrations, the simulated feed, the hosts and System Health.
// Everything reads the environment at call time (tests switch NODE_ENV for a moment), and nothing here requires another server file.
// Production: NODE_ENV=production, or running on Railway (its variables are set on every Railway deploy).
const isProd = () => process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const envOn = (k) => ['1', 'true', 'on', 'yes'].includes(String(process.env[k] || '').trim().toLowerCase());
// Test payments (the built-in 4242 card, and processor test or sandbox keys): in production only with ALLOW_TEST_PAYMENTS=1;
// on a development machine unless ALLOW_TEST_PAYMENTS=0
const testAllowed = () => { const v = String(process.env.ALLOW_TEST_PAYMENTS || '').trim(); return v === '1' || v === 'true' || (!isProd() && v !== '0' && v !== 'false'); };
// Stripe keys that take no real money
const stripeTestKey = (k) => /^(sk|rk|pk)_test_/.test(String(k || '').trim());
// NMI's public demo key (its documented test account) answers "approved" without charging anyone
const NMI_DEMO_KEYS = ['6457Thfj624V5r7WUwc5v6a68Zsd6YEm'];
const SANDBOX_WHY = 'This takes no real money, so it is switched off in production. Set ALLOW_TEST_PAYMENTS=1 in the server settings only for a deliberate test.';
// Why a payment or payout service is ignored in production: test keys, a sandbox gateway or Rise staging. '' when it may run.
// c: the saved settings with secrets decrypted (integrations.cfg)
function testModeWhy(id, c) {
  if (!c || !isProd() || testAllowed()) return '';
  if (id === 'stripe' && (stripeTestKey(c.secretKey) || stripeTestKey(c.publishableKey))) return 'Stripe test keys (sk_test_, pk_test_) are saved. ' + SANDBOX_WHY + ' Enter the live keys (sk_live_, pk_live_).';
  if (id === 'rise' && String(c.environment || '').trim().toLowerCase() === 'stg') return 'Rise is set to its staging environment (stg): payouts would be marked paid with nothing sent. ' + SANDBOX_WHY + ' Pick prod.';
  if (id === 'tailoredpay' && (NMI_DEMO_KEYS.includes(String(c.securityKey || '').trim()) || /sandbox/i.test(String(c.gatewayUrl || '')))) return 'TailoredPay has the gateway\'s sandbox or demo key. ' + SANDBOX_WHY;
  return '';
}
// Server settings that make production unsafe or broken. Shown on the Health board and logged at start-up as [SECURITY WARNING].
function envWarnings() {
  if (!isProd()) return [];
  const out = [];
  if (!String(process.env.PUBLIC_URL || '').trim()) out.push('PUBLIC_URL is not set. Email links, Stripe return pages, the Confirmo callback, Secure cookies and HSTS all fall back to http://localhost. Set PUBLIC_URL=https://fundedsky.com in the server settings.');
  else if (!/^https:\/\//.test(process.env.PUBLIC_URL)) out.push('PUBLIC_URL does not start with https://, so sign-in cookies are not marked Secure and HSTS is off.');
  if (!String(process.env.BASE_DOMAIN || '').trim()) out.push('BASE_DOMAIN is not set. Subdomain routing is off and the back office API answers on every host. Set BASE_DOMAIN=fundedsky.com in the server settings.');
  if (String(process.env.ALLOW_TEST_PAYMENTS || '').trim() && testAllowed()) out.push('ALLOW_TEST_PAYMENTS is set in production: the 4242 test card and processor test keys can open real accounts without taking money. Remove it.');
  if (String(process.env.QA_NO_LIMIT || '').trim()) out.push('QA_NO_LIMIT is set in production. It is ignored here, but remove it so a later change cannot switch the rate limits off.');
  if (String(process.env.SEED_DEMO || '').trim() === '1') out.push('SEED_DEMO is set in production: demo traders are added at start-up. Remove it.');
  if (String(process.env.SIM_FEED || '').trim().toLowerCase() === 'on') out.push('SIM_FEED=on in production: futures accounts get simulated trades every minute. Remove it unless that is wanted.');
  return out;
}
module.exports = { isProd, envOn, testAllowed, stripeTestKey, testModeWhy, envWarnings, NMI_DEMO_KEYS };
