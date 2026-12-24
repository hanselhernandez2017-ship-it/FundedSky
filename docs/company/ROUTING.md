# Routing: who does what, and how fast

The controller routes every request in its first reply using this table, then starts all departments involved **at the same
time**. Nothing waits for another department unless it truly needs its output.

## 1. Route the request
| The request is about… | Lead department → role | Also in the same round | Reviewer? | QA? |
| --- | --- | --- | --- | --- |
| Wording, a typo, a label, small CSS | ENG → junior-dev | SUP if a Help Center article says the same | No | No: controller self-check + screenshots |
| A UI feature in one area | ENG → developer | DES (canvas refresh) | No | Yes |
| A new screen or a new look (only when the owner asks for a new look) | DES → design-lead | — | No | — |
| Prices, discounts, codes, packs, cards, add-ons | ENG → senior-dev | FIN (cost), RISK (abuse), SUP (articles), LEG (claims) | Yes | Yes |
| Payouts, refunds, chargebacks, processors, KYC | PAY → senior-dev | RISK, SUP, LEG | Yes | Yes |
| Sign-in, sessions, routing/subdomains, schema | ENG → senior-dev | — | Yes | Yes |
| Rule engine, trading platform, plan rules | ENG → senior-dev | RISK, SUP | Yes | Yes |
| Help Center, Intercom, Fin, Discord wording | SUP → support-lead | LEG if money or rules | Only if it states money rules | No |
| Terms, policies, legal claims, processor policy | LEG → compliance-lead | ENG (legal files, version bump), SUP | Yes | No |
| Copy, SEO, campaigns, promos content | MKT → marketer | FIN + RISK for promos | No | No |
| Reports, costs, reconciliation | FIN → finance-analyst | — | No | No |
| Abuse, holds, detectors | RISK → risk-analyst (analysis), senior-dev (code) | SUP if traders see it | Code: yes | Code: yes |
| Live settings in an outside app (Intercom, Railway, Vercel, Stripe) | Controller in the owner's browser | The department that owns it | — | — |

If a request touches two rows, run both leads in parallel in separate lanes with separate files.

## 2. Make it fast
1. **Start in the first reply.** Route, create the lanes and launch every department involved at once. Ask the owner only
   when a wrong guess is expensive to undo; otherwise take the sensible default and say which one.
2. **Smallest capable role.** junior-dev for text and small CSS, developer for one-area UI, senior-dev only for money,
   sign-in, schema, routing or cross-area work. Skip the eng-lead plan for anything that fits one lane.
3. **Build it right the first time.** Every builder reads `docs/company/CHECKLIST.md` before starting: it lists what reviewers
   and QA keep sending back. Builders run the tests and take the both-themes, desktop-and-phone screenshots themselves.
4. **Check in parallel, once.** Reviewer and QA start together the moment a lane is ready. Small fixes (wording, a label, a
   comment, an obvious one-liner) the controller applies directly instead of a second round trip; only real logic issues go
   back to the builder, and the re-check covers only the changed part.
5. **Support, Legal and Design ride along.** Their part runs in the same round as the code, not after it, so a change is done
   when it is merged — articles, legal wording and canvas included.
6. **Merge as soon as it passes.** The controller merges each lane when it passes and keeps main deploy-ready; the owner's
   "deploy" ships everything waiting.
7. **Up to 10 agents at once.** Use them when the work splits cleanly; don't split one small change across agents.
