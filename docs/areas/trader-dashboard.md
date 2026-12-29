# Area: Trader dashboard

**Host:** `app.fundedsky.com` (local `app.fundedsky.localhost`). The single-page app is built into `web/dist/app.html` by `scripts/build-web.js`.

## Files
| What | Where |
|---|---|
| Shell, sidebar, top bar, search, navigation (`go()`, `buyHref()`, palette index) | `web/src/tr_app.js` |
| Accounts list | `tr_pages4.js` (`pAccounts`); empty or new trader in `tr_pages5.js` (`pEmpty`) |
| Account, Journal, Payouts | `tr_pages1.js` |
| Billing, Education, Affiliates (application and dashboard), Resources, Rewards | `tr_pages2.js` |
| Competitions, Support, Settings, Not Found; **routing** (`route()`, deep links `?tab= ?acct= ?tkt= ?order= ?art= ?pay=`), **all click actions** (`case '...'`), drawers, `fitClock` | `tr_pages3.js` |
| Packs and credits | `tr_pages6.js` |
| Account reset checkout `/reset?acct=` | `rs_app.js`, `rs.css` |
| Styles | `tr.css`, `tr_shell.css`, `tr_panel.css`, `tr_light.css` (light theme: `.fsbo.light`), `tr_fix.css` (latest fixes, loaded last) |
| Server data for the app | `server/trader.js`, `server/core.js` |
| Live SkyX figures: Accounts and Account pages read `GET /api/trader/live` every 2 s while visible (paused when hidden), patch equity, rule room, today's loss and Careful, and redraw only when a number moved and no drawer, menu, field or selection is open (a trade account status change reloads the page) | `tr_pages3.js` `liveTick`; `server/trader.js` `live()` / `perpsLive()` (shared with the boot overlay) |

## Conventions
- State is in `S`; `render()` redraws.
  - Tabs write `?tab=` into the address (`replaceState`), so refresh and Back keep them.
  - Pages are `/journal`, `/payouts` and so on; old `/app/...` paths redirect.
- **Top bar layout:** title and search on the left; clock, credits, theme, bell and avatar on the right, 12px apart.
  - The clock keeps its size.
  - `fitClock` shrinks the search box first, then the clock's parts, only when the bar would overflow.
- **Light theme colours:** inside the dashboard, light mode uses `#1565AD` for links and accents (`--sky` in `tr_light.css`). This is a deliberate, slightly darker exception to the `#1C84DE` brand blue, for contrast on white. Don't "fix" it without asking. The logo badge stays `#7CC4FF` with black text.

## How to check
- **Sign in as:** the traders in `tools/dev/test-sessions.local.md` (qa-trader1, qa-trader2; neither is an affiliate in the local database, so both show the affiliate application form). To check an affiliate's view, add one of them in Back Office › Affiliates first. Never use a fixed user id: the local database is made again at times.
- **Coverage:** check each changed page in dark and light at 1440 and 390, and use `fs_theme=light` cookie on `.fundedsky.localhost`.
- **Deep links:** load the page URL fresh, refresh it, and use Back.
- **Logout:** never click Log Out or follow `/logout` with a shared token.
- **Settings › Profile › Discord** (`tr_pages3.js` `dcBlock`; data `FS.DISCORD` from `server/discord.js forTrader`):
  - Hidden until the Discord bot and OAuth are set up.
  - **Link Discord** is a plain link to `/api/discord/start`. The callback returns to `/settings?tab=profile&dc=<result>`; `dcSeen()` shows the toast and removes `dc` from the address.
  - **Unlink** confirms in a drawer (`dcUnlink`). **Share My Wins on Discord** (`dcShare`, `users.discord_share_wins`, off by default) decides whether payout and Just Funded posts name the trader.
  - To test the link flow, use the stand-in (`DISCORD_API_BASE`). Don't let the browser load discord.com: read the 302 from `/api/discord/start` and go to the callback with a stand-in code.
