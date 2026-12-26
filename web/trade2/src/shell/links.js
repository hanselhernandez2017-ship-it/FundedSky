/* Top navigation links. On a FundedSky host (fundedsky.com, fundedsky.localhost and their subdomains) they open the trader
   dashboard on app.<base> (spec §3.2 order: Trade, Dashboard, Accounts, Payouts, Competitions); anywhere else (the single-file preview on a private link) they are inert and say so. */

const PAGES = [['Trade', null, null], ['Dashboard', 'app', '/'], ['Accounts', 'app', '/accounts'], ['Payouts', 'app', '/payouts'], ['Competitions', 'app', '/competitions']];

export function siteBase(sub) {
  const h = location.hostname;
  const m = h.match(/(?:^|\.)(fundedsky\.(?:com|localhost))$/);
  if (!m) return null;
  return location.protocol + '//' + sub + '.' + m[1] + (location.port ? ':' + location.port : '');
}

export function navLinks() {
  return PAGES.map(([label, sub, path]) => {
    const base = sub ? siteBase(sub) : null;
    return { label, href: path == null ? '#/trade' : base ? base + path : '#', current: path == null, inert: path != null && !base };
  });
}
