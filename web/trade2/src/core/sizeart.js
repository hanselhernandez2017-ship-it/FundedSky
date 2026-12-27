/* FundedSky account-size badges (web/runtime/sizeart.js, window.FSSIZE). Every build of the page loads that script before the
   app (scripts/build-trade2.js, <!--T2:SIZE--> in index.html): a file on live, inlined in the single-file preview. */

const themeNow = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
let following = false;

/* badges already on screen are redrawn when the theme changes */
function follow() {
  if (following) return;
  following = true;
  new MutationObserver(() => window.FSSIZE.retheme(document.body, themeNow())).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

/* The badge for an account's size, greyed for a breached or closed one. where keeps the gradient ids of the same account apart
   between the places it is drawn (a hidden copy must not own the ids of a visible one). The text beside it says the size. */
export function sizeBadge(a, px, where) {
  if (!window.FSSIZE || !a || !(a.startBalance > 0)) return '';
  follow();
  return window.FSSIZE.sizeBadge(a.startBalance, { px, theme: themeNow(), deco: true, off: a.status === 'breached' || a.status === 'halted', key: where + a.id });
}
