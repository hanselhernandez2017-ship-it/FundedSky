/* Which plans a promotion covers, in words. One rule for every place that says it: the home page, the promo bar, /api/promo,
   the trader dashboard and the sale email (the server requires this file; pages load it as /static/plantext.js, window.FSPLANS).
   - A plan named on a promotion covers that plan and, when it is a family's 1-Step plan (sprint, classic, wide), the family's
     2-Step plan too (core.planCovers). ids() lists every plan on sale that the promotion covers, so a page that checks
     ids().includes(plan) shows the promo price on the 2-Step plan as checkout charges it.
   - Names come from the catalog (a plan's short name, else its name), joined as "A, B and C". A family whose 1-Step and 2-Step
     plans are both covered is named once by its family name ("Classic"); a 2-Step plan covered without its 1-Step plan keeps
     its own name ("Classic 2-Step").
   - The noun is "Evaluations" when every plan in the list is an evaluation plan, "Accounts" when Instant or any other
     non-evaluation plan is in it.
   - An empty list means the promotion applies to every plan (core.priceCart), so it lists every plan on sale.
   plans: the catalog's plans ({ id, short, name, kind, active, family, steps }); list: the promotion's plan ids. */
(function (root) {
  const find = (plans, id) => (plans || []).find((p) => p && p.id === id) || null;
  const onSale = (p) => !!p && p.active !== false;
  // a plan's family (its own id when the catalog says nothing) and whether it is a 2-Step plan
  function family(plans, id) { const p = find(plans, id); return p && typeof p.family === 'string' && p.family ? p.family : id; }
  function two(plans, id) { const p = find(plans, id); return !!p && p.steps === 2; }
  // the plan ids the promotion covers: its own list plus the 2-Step plans on sale of the families it names, or every plan on sale
  // when the list is empty
  function ids(plans, list) {
    if (!(Array.isArray(list) && list.length)) return (plans || []).filter(onSale).map((p) => p.id);
    const out = list.slice();
    (plans || []).forEach((p) => { if (onSale(p) && !out.includes(p.id) && p.id !== family(plans, p.id) && list.includes(family(plans, p.id))) out.push(p.id); });
    return out;
  }
  function name(plans, id) { const p = find(plans, id); return p ? String(p.short || p.name || id).replace(/ Plan$/, '') : String(id).charAt(0).toUpperCase() + String(id).slice(1); }
  // the family's name: its 1-Step plan's name, else the 2-Step plan's name without " 2-Step"
  function famName(plans, f, id) { return find(plans, f) ? name(plans, f) : name(plans, id).replace(/ 2-Step$/, ''); }
  function join(names) { return names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names.join(''); }
  function isEval(plans, id) { const p = find(plans, id); return p ? p.kind === 'evaluation' : id !== 'instant'; }
  function noun(plans, list) { const L = ids(plans, list); return L.length && L.every((id) => isEval(plans, id)) ? 'Evaluations' : 'Accounts'; }
  // one name per family, in the order the plans first appear: "Classic" when both routes are covered, else the plan's own name
  function names(plans, list) {
    const L = ids(plans, list); const out = []; const seen = {};
    L.forEach((id) => { const f = family(plans, id); if (seen[f]) return; seen[f] = 1;
      const same = L.filter((x) => family(plans, x) === f); const one = same.some((x) => !two(plans, x)); const both = one && same.some((x) => two(plans, x));
      out.push(both ? famName(plans, f, id) : name(plans, one ? same.find((x) => !two(plans, x)) : id)); });
    return out;
  }
  function text(plans, list) { return join(names(plans, list)); }
  // "Essential and Prime Evaluations"
  function where(plans, list) { const t = text(plans, list); return (t ? t + ' ' : '') + noun(plans, list); }
  const api = { ids, name, names, join, noun, text, where, family };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.FSPLANS = api;
})(typeof window !== 'undefined' ? window : this);
