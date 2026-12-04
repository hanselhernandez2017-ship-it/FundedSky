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
