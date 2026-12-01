/* Which plans a promotion covers, in words. One rule for every place that says it: the home page, the promo bar, /api/promo,
   the trader dashboard and the sale email (the server requires this file; pages load it as /static/plantext.js, window.FSPLANS).
   - Names come from the catalog (a plan's short name, else its name), joined as "A, B and C".
   - The noun is "Evaluations" when every plan in the list is an evaluation plan, "Accounts" when Instant or any other
     non-evaluation plan is in it.
   - An empty list means the promotion applies to every plan (core.priceCart), so it lists every plan on sale.
   plans: the catalog's plans ({ id, short, name, kind, active }); list: the promotion's plan ids. */
(function (root) {
  const find = (plans, id) => (plans || []).find((p) => p && p.id === id) || null;
  // the plan ids the promotion covers: its own list, or every plan on sale when the list is empty
  function ids(plans, list) { return Array.isArray(list) && list.length ? list.slice() : (plans || []).filter((p) => p && p.active !== false).map((p) => p.id); }
  function name(plans, id) { const p = find(plans, id); return p ? String(p.short || p.name || id).replace(/ Plan$/, '') : String(id).charAt(0).toUpperCase() + String(id).slice(1); }
  function join(names) { return names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names.join(''); }
  function isEval(plans, id) { const p = find(plans, id); return p ? p.kind === 'evaluation' : id !== 'instant'; }
  function noun(plans, list) { const L = ids(plans, list); return L.length && L.every((id) => isEval(plans, id)) ? 'Evaluations' : 'Accounts'; }
  function text(plans, list) { return join(ids(plans, list).map((id) => name(plans, id))); }
  // "Essential and Prime Evaluations"
  function where(plans, list) { const t = text(plans, list); return (t ? t + ' ' : '') + noun(plans, list); }
  const api = { ids, name, join, noun, text, where };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.FSPLANS = api;
})(typeof window !== 'undefined' ? window : this);
