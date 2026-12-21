# Two-Step Evaluations + Plan Rename: implementation plan (eng-lead, read only, 2026-12-21)

Scope: every perps plan (today sprint / classic / wide, one-step) is also sold as TWO-STEP (Phase 1 target -> Phase 2 target ->
funded), sizes 5K-200K; the three plans get new display names. Phase A = catalog, rules, engine flow, Back Office, dashboard.
Phase B (only after the owner decides how plans are shown) = checkout, pricing table, public pages.

## 0. What exists today (findings)
- Catalog: `server/catalog.js` PERPS{sprint,classic,wide} -> `perpsRules(plan,size)` = {version, eval, funded}; DEFAULT_CATALOG,
  `perpsPlans()`, `isPerpsPlan`. Stored catalog edited by `web/admin/pages/catalog.js`, validated by `perpsw.catalogErrors`.
- Accounts keep the purchase snapshot `accounts.rs` ({o: planRules[plan][size], ...}); `rules.catFor` merges it back, so later
  catalog edits never change sold accounts. `rules.perpsRules(o,a)` reads `o.eval` for evaluations, `o.funded` for funded.
- Engine: an eval trade account passes when flat at target -> status 'passed' -> outbox 'passed'. Bridge `mirror` sets
  accounts.phase='passed'; `bridge.handle('passed')` -> `sim.afterPass` (bell, 500 points, Passed email, agreementReady, alert).
  Agreement -> `core.signAgreement` -> `core.activateFunded` creates the funded row with `parent_id` = evaluation, `rs` copied,
  `steps` JSON copied. Staff Advance Phase (`perpsw.advance/passIn`) goes through the same outbox row.
- Futures-era "phases" are NOT multi-step evaluations: `syncPhases`/`phasesFor` (planmigr.js) are the eval/funded halves of one
  rule set; `accounts.phase` is the status (active|passed|breached|closed|review); `accounts.steps` is a milestone log
  (passed/agreement/funded). There was never a Phase 2 account. Reusable: the `parent_id` chain + `activateFunded` pattern
  (new row, copied rs/fees/addons, close the parent, idempotent "child exists" guard), the steps log, bridge.openFor,
  reconcile's "passed + has child = closed is fine" rule, mirror's "no reinstate when a child exists" guard.
- Lineage readers that walk ONE parent level: `bridge.feeCents` (Fee Back), `packs.js:486` (paid-order funded accounts),
  `trader.js:133` (bought date), `core.accountsForOrder` (refunds/chargebacks: order_id OR parent of order_id),
  `rules.cbFor` (chargeback stop: ids [a.id, a.parent_id] or a.order_id). A funded account from a two-step is TWO levels below
  the order.
- Catalog page publish (`toCat0`, catalog.js:250-267) rebuilds plans from a fixed key list and planRules sets as
  {version, eval, funded}: any new key (family, steps, eval2) is DROPPED on the next staff publish. Inactive perps plans show as
  Retired and locked (isLocked) - there is no editable Draft state for perps.
- `publicCatalog` (index.js:206) exposes every `active` plan to checkout immediately; `priceCart` refuses inactive plans.
- Display names are also hard-coded or derived from ids: `comps.js:40 planWord` capitalises the plan ID ("classic" -> "Classic"),
  `comps.js:57 prizeFromText` turns a word into a plan id, packs.js card names/desc, compsperps.js, content-seed.json (18),
  blog-seed (slug "perps-rules-sprint-classic-wide-explained"), seo.js /checkout title, emaildefs (1), AdminPacks.dc.html,
  tr_pages3.js, risk.js, rewards.js/competitions.js (admin), mock/seed, scripts/gen-cert-dc.js. seo/landing/HeroT read
  DEFAULT_CATALOG (code), not the stored catalog.

## 1. Data model (recommend Option A)
Option A - a separate plan id per step type, grouped by family (RECOMMENDED):
- plans: `{id:'classic', family:'classic', steps:1, ...}` (existing, unchanged ids) and `{id:'classic2', family:'classic',
  steps:2, name, short, sizes:[{size,price,floor}], addons:['split90','feeBack'], ...}`; same for sprint2, wide2.
  `family` missing = its own id, `steps` missing = 1, so every existing row reads as before.
- planRules['classic2'][size] = { version, mode:'perps', steps:2, eval:{...Phase 1, target/targetPct...},
  eval2:{ targetPct, target [, dllPct, dll, maxLossPct, maxLoss] }  (missing keys inherit eval), funded:{...} }.
- Orders/carts: `items[].plan = 'classic2'` - no new field, priceCart/feesNow/sizeDef/Fee Back/affiliates work unchanged.
- Accounts: `plan='classic2'`, `rs` snapshot holds the whole set (both phases + funded), new column
  `accounts.stage SMALLINT NOT NULL DEFAULT 1` (1 or 2; lifecycle + labels + queries).
  The Phase 2 account's snapshot is "baked": rs.o.eval = merge(eval, eval2), rs.o.eval1 = original eval, rs.o.stage = 2,
  so every existing rule reader (rulesFor, snapshotForTrade, dashboard, Discord /rules, risk) shows Phase 2 numbers with no
  stage logic. Existing accounts/snapshots: untouched (no steps key = one-step).
- Helpers (catalog.js): `familyOf(cat,id)`, `stepsOf(cat,id)`, `variantOf(cat,family,steps)`; rules.js: `isTwoStep(set)`,
  `stageOf(a)`.
Why not Option B (same id, planRules[plan][steps][size] or price2/eval-by-steps on one plan): every price/rule reader keyed
by (plan,size) must learn `steps`; a reader that forgets it silently sells or judges a two-step at one-step price/rules
(money risk). Option A's failure mode is visible and safe: a plan-scoped card/promo that only names 'classic' does not apply
to 'classic2' ("This card is for Classic evaluations") until family matching is added.

## 2. Renaming plans (keep ids)
- Keep ids sprint/classic/wide (and new sprint2/classic2/wide2). Ids live in orders.items, accounts.plan + rs, coupons
  meta.plan, packs fx.plan + saved kv packs config, comps prizes (plan), rewards (plan), promos.plans, catalog Version History,
  ?plan= links, Discord quiz, tests. New ids would need a migration of all of these + old-id aliases forever. Ids are never shown.
- Change only name/short/desc: DEFAULT_CATALOG (catalog.js PERPS) + a one-time `server/planrename.js` (kv migr.planrename.v1,
  claim-before-change, Version History entry "Plan names", only if the stored names are still the old defaults; staff-edited
  names kept and reported) for the stored catalog, saved packs config card names/desc (if untouched), rewards text
  ("Free $25K Classic Evaluation"), saved competition prize labels.
- Code that derives names from ids must read the catalog: comps.js planWord -> catalog short; prizeFromText maps old AND new
  names to ids (old saved texts still parse). Keep blog slugs; retitle content.
- Historic strings stay as sold: order line labels, receipts, issued coupon labels (recommend: rename only unused card labels).
- Do the rename as its own lane AFTER the owner picks names (marketer gives 3 options per plan), independent of two-step.

## 3. Two-step flow (engine/bridge/emails/dashboard/BO; payouts unaffected)
Recommend: Phase 2 is a NEW account (new FS id + new trade account), like activateFunded, not the same account reset.
(Same-account reset would mix Phase 1 and 2 fills/days/Journal/best day, fake a balance "adjustment", cycle 'passed' back to
'active' against engine guards, and trade_fills are immutable.)
1. Engine: no change. Phase 1 and Phase 2 are ordinary 'eval' trade accounts, each with its own target in its snapshot.
2. Pass of a stage-1 account of a two-step set: mirror sets phase 'passed' as today. `bridge.handle('passed')`: if
   isTwoStep(rs) && stage 1 -> `core.openPhase2(c, fs)` instead of `sim.afterPass`. NOT inside the onTx mirror (engine
   re-entrancy: openProp inside the engine's own locked tx).
3. `core.openPhase2(c, a)` (idempotent: child exists -> return it): lock a; createAccount({plan, size, kind:'evaluation',
   stage:2, parentId:a.id, orderId:a.order_id, fees:a.fees, addons:a.addons, rs:baked}) -> bridge.openFor opens T<id>;
   phase 1 -> 'closed', steps.phase2=<id>; Phase 2 steps = {root:<phase1 id>, phase1:{passed}}; no traderCaps check
   (replaces phase 1); bell + email 'phase2' ("You passed Phase 1 - your Phase 2 account <id> is ready"); audit
   account.phase2; Discord syncSoon. Sweep `bridge.openMissingPhase2()` at boot + nightly for passed stage-1 rows without
   a child (outbox failure cover).
4. Guards (money): signAgreement, agreementReady, automations agreeremind, staffFund/fundState, activateFunded, Funded Handoff
   list refuse/skip stage-1 two-step accounts ("Pass Phase 2 first"). Phase 2's pass runs today's afterPass -> agreement ->
   activateFunded (funded.parent_id = Phase 2; activateFunded already copies steps, so steps.root reaches the funded row).
5. Lineage: Phase 2 copies order_id + fees, so feeCents, packs paid-order check, accountsForOrder (refund/chargeback close),
   trader.js bought-date all work unchanged. `rules.cbFor` adds `(a.steps||{}).root` to its ids (else an open chargeback would
   NOT stop payouts on the funded account).
6. Labels: trade/api.js labelOf "Classic 50K Two-Step - Phase 2"; snapshotForTrade adds stage/steps (display only).
7. Dashboard (trader.js, tr_pages*): "Two-Step - Phase 1 of 2 / Phase 2 of 2", both targets on the rules card, timeline
   Phase 1 Passed -> Phase 2 Started -> Passed -> Funded, a passed stage-1 card says "Opening Phase 2" and links the child.
8. Emails (emaildefs.json): new 'phase2' template; 'ready' rules_line for two-step; 'passed' unchanged (Phase 2 pass).
9. Back Office: account views show plan family + step type + stage and link Phase 1 <-> Phase 2 <-> Funded; Advance Phase on
   a stage-1 account opens Phase 2 (same outbox path); Risk "Perps Rules in Force" has a Phase 2 column; reconcile unchanged.
10. Payouts/payquote/Fee Back/affiliates: unchanged (funded block of the set; one evaluation fee, refunded once).
Comps (never pass), competition prizes and free-evaluation rewards: stay One-Step Classic (owner to confirm).

## 4. Back Office Catalog page (web/admin/pages/catalog.js) - must ship with or before the two-step data
- Plans list grouped by family: one row per family with One-Step and Two-Step columns (price per size each), status per variant.
- Rule drawer for a two-step set: Phase 1 (target, daily, max, leverage, OI), Phase 2 (target; optional own daily/max - "same
  as Phase 1" by default), Funded (unchanged editor). Dollar fields recomputed from size as today.
- An editable Draft state for perps plans (today !active = Retired + locked): Draft = saved, validated, not sold, not in
  publicCatalog. Live = sold. Retired = read only (unchanged).
- toCat0/fromCat must carry family, steps, eval2 (and any unknown plan/set keys from LIVE) - else a publish strips Phase 2.
- checks() mirrors server validators: Phase 2 target > 0, Phase 2 daily <= max, two-step needs eval2 at every active size.
- Name editing: name/short/desc per family (both variants share the display name; the step type is a label, not part of name).
- Server (perpsw.js): perpsSetErrors validates eval2; catalogErrors validates Draft plans too and REFUSES a save that removes
  steps/eval2/family from a plan that has them (protects against an old page in an open tab).
- Canvas Catalog boards: rebuild after (design team, not blocking).

## 5. Phase B - checkout and public pages (after the owner decides presentation; not in Phase A)
- Design-lead options for the plan picker: One-Step / Two-Step toggle + family cards; do it together with the pending landing
  pricing-table redesign (same component).
- Main.dc.html (toggle maps to plan id; `?plan=classic&steps=2` -> classic2; old `?plan=classic` stays one-step),
  Payment/Confirmed labels, publicCatalog (family, steps, eval2 rules), priceCart labels ("$50K Classic - Two-Step
  Evaluation"), plan-scoped cards/promos/free_eval/bundle ladder matched by family (owner decisions 5-6), rulespage.js
  two-step tables, seo.js/landing/HeroT, help/edu/blog copy, legal (terms say "one-step"? -> lawyer), Discord quiz Phase 2.
- Flip two-step plans Draft -> Live in Back Office.

## 6. Lanes (Phase A). No two lanes in a wave share a file.
Wave 1 (spec in section 1 is the contract):
 1. twostep-catalog - senior-dev - server/catalog.js (two-step defs as Draft, helpers), NEW server/lineup2step.js (one-time
    add to stored catalog, kv migr.lineup2step.v1, Version History), server/index.js (one boot line), server/perpsw.js
    (validators, refuse-strip), tests tools/qa/lineup_2step.test.js. Done: fresh + migrated DB both have 3 Draft two-step
    plans; catalogErrors passes; publicCatalog/priceCart still show only the 3 one-step plans; publish without eval2 refused.
 2. twostep-rules - senior-dev - server/rules.js (isTwoStep, stageOf, baked-snapshot builder `phase2Snap(rs)`, cbFor root,
    snapshotForTrade stage), server/schema.sql (+ migrate.js if needed: accounts.stage), tests in tools/qa/perps_rules.test.js.
    Done: one-step outputs byte-identical (existing tests green); a stage-2 baked account reads Phase 2 target everywhere.
Wave 2:
 3. twostep-flow - senior-dev (depends 1,2) - server/core.js (createAccount stage, openPhase2, agreement/fund guards),
    server/trade/bridge.js (handle passed, openMissingPhase2 in boot/nightly), server/automations.js (agreeremind skip),
    server/trade/api.js (labelOf), tests NEW tools/qa/twostep_flow.test.js (main server stopped, --test-concurrency=1).
 4. twostep-board - senior-dev (depends 1) - web/admin/pages/catalog.js only. QA: admin, both themes (fs_admin_theme), 1440/390.
Wave 3:
 5. twostep-dash - developer (depends 3) - server/trader.js, web/src/tr_pages*.js. QA two traders, both themes, 1440/390.
 6. twostep-bo-views - developer (depends 3) - server/admin.js (row stage/family/links), web/admin/pages/users.js,
    platforms.js (Funded Handoff), risk.js (Phase 2 column).
 7. twostep-emails - developer (depends 3 for the template key) - server/emaildefs.json (load/dump ensure_ascii=False),
    server/mail.js samples, Emails board sample.
 8. twostep-mock - developer (depends 3) - server/mock.js, server/seed.js (two-step accounts at every stage; MOCK_DATA only).
Rename (any time after the owner picks names; after wave 1 because catalog.js is shared): plan-rename - developer
 (comps.js parsing makes it reviewer work) - catalog.js PERPS names, NEW server/planrename.js, comps.js, compsperps.js,
 packs.js card text, content-seed.json, seo.js, AdminPacks.dc.html, tr_pages3.js, risk.js labels, emaildefs (if 7 is merged),
 gen-cert-dc.js. Copy-only files can be split to a junior-dev.

Reviewer sign-off: 1, 2, 3, 4 (rules, prices, schema, payouts lineage), 7 (trader emails), rename (prizes, packs config,
catalog). Controller self-check: 5, 6, 8. QA in parallel with the reviewer: 3-6 end to end.

Tests that must exist before any deploy:
- one-step accounts/snapshots unchanged (perps_rules, lineup_perps, trade_bridge, perps_writers green);
- buy classic2 (lane DB with the plan set Live) -> pass Phase 1 (engine at target, flat) -> Phase 2 opened once (retry the
  outbox row and run the sweep: still one child), Phase 1 closed, no agreement/afterPass email/points on Phase 1;
- staff Advance Phase on stage 1 -> Phase 2; signAgreement/staffFund on stage 1 refused;
- Phase 2 pass -> agreement -> funded; funded rules = set's funded block; Fee Back = order share of the Phase 1 price;
- open chargeback on the order -> payouts stopped on the funded account; refund closes Phase 1, Phase 2 and funded;
- traderCaps: Phase 2 opens at the eval cap; reconcile reports 0 drift; catalog page publish keeps eval2/family/steps;
- breach on Phase 2 -> breach email, no reset offered.

## 7. Risks
- Catalog page strips Phase 2 on publish (lane 4 + server refusal in lane 1).
- Funded account opened after Phase 1 only (guards in lane 3 + tests).
- Chargeback not stopping funded payouts (cbFor root, lane 2).
- Two-step plans leaking to checkout before Phase B (Draft = inactive; publicCatalog/priceCart unchanged).
- Rename leaves "Classic" in derived/saved strings (comps planWord, saved prize labels, packs kv config, rewards kv).
- Deploy order: schema column + lineup2step at boot; no data change for existing accounts.

## 8. Owner decisions (recommended answer)
1. Two-step rules and prices per plan and size. Recommend finance-analyst models it; starting draft: same daily/max loss as
   the one-step plan, Phase 1 8% (Sprint 7%), Phase 2 5% (Sprint 4%), price about 10% below the one-step, same funded terms.
2. Plan names: 3 options per plan from the marketer; ids stay.
3. Phase 2 = a new account (recommended) rather than the same account reset.
4. Phase 2 opens automatically on the Phase 1 pass, no agreement or KYC (recommended).
5. Plan cards/rewards/promos naming a plan apply to both step types of that plan (recommended); free-evaluation rewards and
   competition prizes stay One-Step Classic (recommended).
6. Bundle ladder counts One-Step and Two-Step of the same plan together (recommended).
7. Phase 1 pass: bell + email only; credits and certificate on the final pass (recommended).
8. Phase 2: no time limit, no minimum days, same as one-step (recommended).
