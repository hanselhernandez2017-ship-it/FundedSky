# Area: Canvas (design boards)

The owner reviews designs on a canvas artifact before they go live:
- **slug:** `91e7f243-562b-4695-9c1b-b5cdd02b168e`
- **title:** FundedSky
- **files:** `project/<Board>.dc.html`; board positions are in `canvas.json`

## Board files
- **Format:** `<x-dc><helmet>…</helmet>body</x-dc>`, then `<script type="text/x-dc" data-dc-script data-props='{"$preview":...}'>class Component extends DCLogic {...}</script>`.
- **Variants:** dark, `Light`, `Mobile` and `MobileLight`, as separate files.

## Tools
**Session-local:** these live outside the repo and are lost when the session resets. If they're gone, say so and rebuild them before touching the canvas.
- **Trader dashboard boards (56, list in `/tmp/names.txt`):**
  - Rebuild with `FS_APP=/home/claude/fundedsky python3 /tmp/fix/cv6/tools/build_trader.py <names>`.
  - Output goes to `/tmp/fix/cv6/project/`.
  - Heights: `/tmp/phmeasure.py`, `/tmp/totmeasure.py`.
  - Render check: `audit.srv_page(name)` on port 4196 (see `/tmp/fix/cv6/tools/audit.py`).
- **Other boards** (sign-in, checkout, receipts, certificate, back office, `HeroT` home, `WelcomePopup*`):
  - Kept in `/home/claude/canvas/pub/`.
  - `HeroT` is `web/landing2/HeroT.dc.html` plus sample pack data, built by the pack tools below (never copy it over by hand).
  - `WelcomePopup*` boards embed `web/runtime/welcome.js` between `/* The home page welcome popup` and its closing `})();`.

**Durable (kept in `/home/claude/canvas/tools/`):** the pack boards.
- `HeroT` takes pack facts only from Back Office. On the canvas it draws them from `window.__CANVAS_PACKS`, which it reads only
  when `window.__LP` does not exist (so links and theme stay in canvas mode). The website never sets it.
- Rebuild after `HeroT`, `packart.js` or the built-in lineup (`server/packs.js` `DEF`) changes:
  1. `node /home/claude/canvas/tools/make_pack_sample.js <app>` writes `pack_sample.json` (no database: the app's `packsData()` on
     `DEF` and the built-in Catalog: 5 packs, 22 cards, ladder, shop off).
  2. Save the canvas's current `project/PackCard.dc.html` to disk, then
     `node /home/claude/canvas/tools/build_pack_boards.js <app> <that file>` writes `HeroT.dc.html` and `PackCard.dc.html`
     (status card art and card numbers from `web/runtime/packart.js`) to `/home/claude/canvas/pub/project/`.
  3. Publish both. The Home, Packs, Competitions, Affiliates and Blog boards import `HeroT`, so they stay as they are.
- **Board sources:** the small page wrappers (`HeroNew*`, `PacksPage*`, `AffiliatesPage*`, `CompetitionsPage*`, `BlogPage*`,
  `BlogPost*`), `PackCover`, `AdminApp*` and `WelcomePopup*` live in the canvas artifact, not in the repo or `pub/`: read them
  with `read_file` before changing one. The Back Office Packs board and welcome popups carry their own sample data.
- `PackCover` on the canvas has its own built-in names and badges (it ignores the `label` and `badge` props).

**Trader Packs boards (Dec 23, classic layout; in `/home/claude/canvas/tools/`):**
- `PacksClassic*` and `PacksClassicStates*`: static snapshots of the live page. Steps are at the top of `build_packs_classic.py`
  (throwaway database copy, `packs_classic_seed.js`, server on :8111); `shot_packs_classic.py` screenshots them;
  `packs_canvas_index.py` places them in `canvas.json`.

**Trader Dashboard boards (`TraderApp*`, all pages, rebuilt Dec 23 from the live app):**
- `bash /home/claude/canvas/tools/trader_db.sh start` (throwaway database copy, sample trader `trader_seed.js`, server on :8111).
- `python3 build_trader_app.py <current TraderApp boards + shared/canvasapp> <out>` then
  `python3 verify_trader_app.py <out> <src> <screenshot dir>` (walks every page, writes page heights into the boards).
- Publish the 4 boards and `shared/{trd,trd-newt,trader}.*`, removing the old hashed files. `trader_db.sh stop` afterwards.
- This replaces the Dec 3 `build_trader.py` route above, and `splice_trader_packs.py` / `verify_trader_packs.py`.

**Checkout boards (`CheckoutApp*`: Choose Your Account and both Payment screens; in `/home/claude/canvas/tools/`):**
- `bash trader_db.sh start`, then `python3 build_checkout.py <dir with the canvas's 4 CheckoutApp boards and shared/acs-checkout.*.js> <out>`
  (reads the built pages in `web/dist` and records the sample answers), then `trader_db.sh stop`.
- Publish the 4 boards and the new `shared/acs-checkout.<hash>.js`, removing the old one. Check with `shot_checkout.py`.
- The bundle's other screens (You're In, Buy Credits, Reset, Receipts) are carried over unchanged by this tool.

## Slim boards (Dec 3)
Back Office, Trader Dashboard and most Sign In and Checkout boards load shared files from `project/shared/` (hashed names:
`fonts.*.css`, `admin.*.css|js`, `trader.*.css|js`) instead of each carrying its own copy (the canvas went from 163 MB to 61 MB).
- Build full-size boards as before, then slim them: `bash /tmp/team/canvas-slim/tools/slim_all.sh --list <list_files json> --canvas <canvas.json>`
  (or `FS_SLIM=1` on the builders). Check with `tools/diff.py`: every board must report `px 0`. Details: `/tmp/team/canvas-slim/NOTES.md`
  (session-local; if it's gone, rebuild the tools before touching these boards).
- Published boards are the slim copies: compare sha256 with the slim output, not `pub/`.
- The canvas is at the 512-file cap: adding boards means removing old ones in the same publish.

## Compact boards (Dec 3)
- Trader Dashboard and Back Office are 4 working boards each (`TraderApp*`, `AdminApp*`): the app's own menu switches pages inside the
  board, routed in memory (a board that changes its own address is stopped by the canvas: "the preview document navigated itself").
- **How the canvas loads files:** it fetches each board's `<head>` files itself and hands them over as `blob:` URLs. The board's own
  address is not the project folder, so a file a board loads LATER (by script) must be resolved against
  `new URL('project/', window.parent.document.baseURI)`, never `./`. `support.js` has no address at all (it's the board's first script).
- Sign In and Checkout are 4 working boards each too (`SignInApp*`, `CheckoutApp*`): each screen is drawn into the board by the canvas runtime,
  with a Screens strip on top. No nested `<iframe>` boards: they don't render on the canvas.
- A board must list in its template (e.g. a hidden `sc-if`) every component its screens import (SizeBadge, PackCover, Certificate),
  or the canvas won't hand them over.
- Check how boards look in the real viewer with the artifact-emulator skill (`/home/claude/canvas/look.sh <page id>` in this session).

## Publishing
1. **Before patching a board you didn't just build:** call `list_files` and compare each board's sha256 with your local copy. Never publish an older copy over a newer board.
2. **Stage:** copy the files to `/home/claude/canvas/pub/`.
3. **Publish:** call `publish_files` with `as: "project/<Board>.dc.html"`, mode patch, `base_version` = the current version.
4. **Batches:** about 9 MB per call (one call fails when too large); chain `base_version` from each result.
5. **Light variants:** these may hard-code colours inline (for example the logo badge). When changing a shared style, grep the Light boards for inline copies, and make sure a replacement only hits the element you mean.

## Rules
- **Asking for review:** design changes the owner wants to "see first" go on the canvas before the live site.
- **Who does it:** publishing many boards is junior-dev work (mechanical); designing a new board is developer work.
