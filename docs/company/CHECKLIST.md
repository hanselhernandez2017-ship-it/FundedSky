# Builder Checklist (what reviewers and QA keep sending back)

Read before building. Each line is a real must-fix from past rounds; check your change against every line that applies.

## Money, packs, discounts, payouts
- The 50% maximum discount and the plan price floor apply to every new discount path (codes, cards, Comeback, bundles),
  except free-evaluation rewards, staff codes and the free 5th bundle account. Cite `core.js` capMax/cardTake/cardRoom.
- Refunds must take back everything an order produced, including derived items (trade-up chains), and the refund preview must
  warn about the same items. One flag per item, no duplicates.
- Per-person limits use identity links (`server/identity.js`), not one login. Never show a trader another login's data or
  amounts; show only what is left.
- Priority or speed perks never bypass risk holds. Payout perks only on funded accounts from paid orders.
- A card or rule never changes trading rules; pass/payout stats count free and Comeback accounts separately.
- Saving config must never silently change a card's effect (fx); unknown effects are refused.

## Legal and trader-facing text
- A material change to `server/legal/*.txt` bumps `VERSION` in `server/legaldocs.js` and adds the version to
  `LEGAL_CHANGED_BY` in `server/contentperps.js` (only the changed documents). EFFECTIVE is set by the controller on deploy day.
- Text must match what the code does: dates (e.g. Comeback expiry counts from the fail, not from use), "one code per order"
  (a pack card can apply alongside), what a card does "right away" vs on the next payout.
- No cash-prize claims, no credit prices or "buy" wording while the shop is off, no income claims, no processor names.
- Perps wording, never futures leftovers. Headings and buttons in Title Case.

## Public pages and Back Office content
- Anything shown about packs comes from Back Office config; no hardcoded fallback facts. Inserting Back Office text into HTML
  uses a replacer function (`.replace(x, () => text)`), so `$'`, `$&`, `$$` can't break the page.
- New Back Office fields: validation, length limits, defaults equal to today's text, a one-time migration that keeps staff
  edits and lists them, and an audit diff entry.
- Empty and edge states: no data, nothing on sale, exactly one item ("1 packs"), long unbroken words.

## UI
- Both themes, 1440×900 and 390×844 (and 320 wide for banners), no overflow, no JS or `/api` errors.
- Dialogs trap focus and close on Escape. Gold only on trophies. Brand blue rules from `CLAUDE.md`.
- Content changes keep the existing layout; a new layout only when the owner asked for one.

## Code habits
- No `//` comment inside a one-line function. `node --check` every server file; `new Function` check every browser file.
- Run the suites for what you touched; note pre-existing failures (currently auth_night, finconn, finconn_actions, mk_send,
  perps_review_fix #5) instead of fixing them silently.
