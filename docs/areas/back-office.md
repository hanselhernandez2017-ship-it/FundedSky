# Area: Back office

**Host:** `admin.fundedsky.com` (local `admin.fundedsky.localhost`). Boards are built by `scripts/build-admin.js` into `web/dist/admin/<key>.html`.

## Files
| What | Where |
|---|---|
| Boards (one per sidebar item) | `web/admin/pages/<key>.js` + `<key>.css`; list, titles and script tags in `web/admin/pages/meta.json` (edit as text, never reformat) |
| Shared helpers | `web/admin/prelude.js` |
| Board shell, deep links, top bar | `web/admin/kit_b.js` (shared board shell: `go`, `DEEP`/`ROUTE` hash deep links); `web/admin/kit_a.js` (`XL()` links); `web/admin/global_live.js` (top bar search, theme, bell, **Trader Dashboard** button) |
| Email designer previews | `web/admin/boards/em_app.js`, `web/admin/css/em.css` |
| API | `server/admin.js` (`/api/admin/...`); roles via `need(req.user, ...)`; affiliates actions `/affiliates/act` (add, decline, withdraw, patch) |

Helpers in `prelude.js`:
- `F.api(path, body, method)`
- `F.paged` (0-based)
- `F.can()`
- `F.mark(hash, push)` / `F.markFrom()` (keep the area in the address)
- `F.userHref`

## Conventions
- **Roles:** admin, support, risk, finance. There is **no** marketing role. Admin-only actions must show a clear "only admins" note to other roles, not an empty list.
- **Moving between areas:**
  - Each board's own `case 'go'` (in `web/admin/pages/<key>.js`, not the shared one in `kit_b.js`) calls `F.markFrom()` then `F.mark(view, true)`, so Back moves between areas. Do the same in any new board.
  - Profile tabs use `#user?id=..&tab=..`.
- **Auditing:** anything that reveals personal data (ID numbers, document photos) asks for a reason and writes to the audit log.
- **Write actions:** confirm in a drawer; never fire on a single click.

## Who Opens Which Board (least privilege)
`server/boroles.js` is the one list (`BOARDS`). Admins open everything. A role opens a board when that board holds its work
(the `need()` roles on the board's write routes) or what its own work reads. The boot data, the board's direct reads and the page
itself follow the list: a board a role does not use shows **Not Available for Your Role** (`scripts/build-admin.js` `deny`) before
any of its data is fetched, and Home's tiles, Needs a Person, the bell and Search Everything leave it out.

| Board | Support | Risk | Finance | Why |
|---|---|---|---|---|
| Home, Users, Support, Team, Analytics, Health, Blog, Packs, Compliance | yes | yes | yes | tickets, notes, approvals, incidents, tax requests for every role; Analytics and Health are open to all staff on purpose |
| Risk | no | yes | yes | Finance denies and sends back payouts; it does not see the desk, investigations or detection rules |
| Trading Platforms, Payout Insights | no | yes | yes | handoff and stats (`/risk/stats` risk, finance) |
| Trading Engine | no | yes | yes | engine status and usage; Risk sends tests, redrives and reviews flags; rollout, webhook registration and account controls are admin only |
| Fraud | yes | yes | no | blocklist (`LIST_ROLES.blocklist`); `GET /fraud` stays Risk only |
| Catalog | no | yes | no | `catalog.draft` |
| Finance and Payouts, Chargebacks and Disputes | yes | no | yes | refunds and disputes (finance, support); Overview and Ledger stay Finance only |
| Affiliates | no | no | yes | Pay All Due, `affiliate.payments` |
| Emails | yes | yes | no | Risk sends progress announcements; the email list and suppression list stay Support's |
| Content, Rewards, Community | yes | no | no | support writes |
| Competitions | yes | yes | no | `GET /competitions` support, risk |
| Marketing, Settings | no | no | no | admin only |

Inside boards a role opens, parts that are not its work show a note, never an empty list: Finance on Risk (no desk, alerts, cases,
links, trade search, rules), Support and Finance on Compliance (no Monitoring), Finance on Users (no KYC Reviews, Privacy Requests
or identity details), non-admins on Team (no Invitations or Login and Security).

**Boot size** (`GET /api/admin/boot`): the lists hold the newest 1,500 users, 2,500 accounts, 2,000 orders and 3,000 payouts (plus
everything waiting on a person; Load More raises them; `BO_CAP_*` override). Board pages send `b=<board>`: the built-in content
(`contentDefault`) then comes with the page, and `catalog.versions` goes only to Catalog. At most `BO_BOOT_MAX` (2) boots are built at once.

**Boot data per role** (`bootFor`; admins unchanged apart from `boards`):
- `store`: the keys a role may save (`STORE_ROLES`) plus `STORE_READ`; any new key starts readable only by its writers. Support and
  Finance get the open risk alerts in short form (no evidence); others get only the approval limits from `finance.settings` and `risk.settings`.
- `audit`: only rows of boards the role opens (`AUDIT_BOARDS`); integrations, keys, webhooks, settings, marketing and Discord rows stay with admins.
- `integrations`: status only (no error text); `hooks`, `staffMfa`: admins only; `aff`: Finance.
- `users`: no `rise_status`, `settings.compsAt` or `settings.mock` (no board reads them); Finance gets the identity check's status and date only.
- `accounts`: no `sim` or `cycle` for a role without Risk or Platforms. `outbox` stays for every role (Support context, chargeback evidence).

Direct reads use `needBoard(req.user, ...boards)` in `admin.js` (`/accounts/page`, `/risk/trades`, `/trades`, `/insights/payouts`,
`/users/search`, `/users/stats`, `/users/:id/extra`, `/emails`, `/campaigns`, `/rewards`). Adding a board or a role: change `BOARDS`
first, then the board's notes, and check every role.

## Copy Trading
- **Where:** Trading Platforms › Copy Trading (`#copy`, one group `#copygroup?id=`), and the **Copy Group** card on the account view. Routes: `server/trade/copyadmin.js` (`/api/admin/trade/copy...`).
- **Who:** admin and risk end a group or switch a follower off (reason, audited `trade.staff.copy_*`); finance reads. Support reads the account card only (the board stays closed to Support).
- **Reasons:** the trader sees a fixed sentence; the staff reason is only in the audit row. Result labels come from `labelOf`.
- **Launch switch:** Copy Trading Switch card at the top of the tab (kv `trade.copy` {mode: off | staff | all}, no row = off; `server/trade/copyswitch.js`, `GET/POST /api/admin/trade/copy-switch`). Readers of the board see the mode; only admins change it (confirm drawer + reason, audit `trade.copy.mode`). Off for a trader: SkyX shows no Copy Trading (GET `/api/trade/copy` `enabled:false`), start/add/switch-on/resume answer 403 `copy_off`; a group they still have stays listed so they can pause, switch off, remove or stop, and the fan-out copies only closes, cancels, TP/SL and price moves (opening orders: `copy_off`, "Copying Unavailable").

## How to check
- **Sign in as:** the admin session and the support session for role differences.
- **Coverage:** open the board fresh, with its `#area` deep link, after refresh, and with Back. Dark and light; 1440 and 390.
- **Never click** approve, refund, ban, send or delete on the local copy unless that is the task. Open drawers to check, then Cancel.

## Discord
- **Settings › Integrations › Discord › Keys:**
  - Grouped into Developer Portal, Channels, Roles and Fallback (the field's `sec`).
  - **Load Channels and Roles** saves the drawer, then fills the channel and role fields (`pick`) from `GET /integrations/discord/guild`.
  - The setup addresses (Interactions Endpoint URL, OAuth2 Redirect) come from `discordUrls` in `GET /integrations`.
- **Discord Bot card** (under Connected Services, admins only): Post Status Update, Post Ticket Panel, Post Rules Panel, Register Commands, Check Roles Now (runs in the background; `discord.sync`, then `discord.sync.done` with the count). Each asks first and is audited (`discord.status`, `discord.panel`, `discord.commands`). Other roles see an "only admins" note.
- **Content › Announcements drawer:**
  - **Post to Discord** (`discord`) and **Post to Funded News** (`discordFunded`, only with Who Sees It: Funded Traders). They show only while Discord is connected.
  - Each posts once when the announcement is live (right after Save, or on the 15-minute run for scheduled ones).
- **Catalog publish** posts a "Rule Update" summary to the rule-updates channel when the trader-facing rule tables changed.
