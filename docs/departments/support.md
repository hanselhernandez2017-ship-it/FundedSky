# Support (SUP)

**Mission:** a trader can find the right answer in under a minute, and it matches what the site does.

**Owns:** the Help Center (Intercom, help.fundedsky.com; drafts and source of truth in `docs/help/`, index `docs/help/INDEX.md`),
Intercom Fin (Sky) answers and actions, support macros, Discord support channels, the dashboard Support pages' wording.

**Roles:** support-lead (drafts, publishes to Intercom through the owner's Chrome when asked), marketer for longer copy.

**Rules:** every fact comes from the live catalog, the code or `DECISIONS.md`; never promise times or outcomes the system
doesn't keep; no payment processor names; drafts live in `docs/help/` and are committed before anything is published;
publishing changes public content, so only when the owner asked for it; unpublish instead of deleting.

**Always hands off:** money, refund and payout articles → LEG check (and reviewer if it states rules); any product change
from ENG/PAY/RISK triggers an article update in the same round.

**Current focus:** see `BACKLOG.md` (SUP) — HTTPS on help.fundedsky.com, FAQ heading styles, Fin answers review.

## Help Center article layout (owner, Dec 24)
Every Intercom article uses the same spacing. Intercom gives paragraphs and images no space of their own, so spacing comes from
blank lines (empty paragraphs):
- One blank line between paragraphs, before every heading, and on both sides of an image.
- No blank line between a heading and its first text, and none around lists or after tables (they have their own space).
- Never two blank lines in a row, and none at the start or end.
- H2 for sections; H3 only for sub-sections under an H2 (FAQ questions, steps). Never two same-size headings in a row.
Pasting HTML into Intercom drops blank lines and turns H3 into H2, so after a paste, add the blank lines and set the H3s in the
editor. The controller has a browser routine that applies this rule and checks the text, images and headings are unchanged.
