# Working in a lane

A lane gives one agent its own copy of everything, so up to 10 agents can work at once without colliding:

| | Main copy | Lane `<name>` |
|---|---|---|
| Working tree | `/home/claude/fundedsky` | `/home/claude/lanes/<name>` (git worktree) |
| Branch | `main` | `lane/<name>` (from `main` when the lane was made) |
| Server | port 80, `tools/dev/up.sh` | its own port 8101-8199, `tools/dev/lane.sh up <name>` |
| Database | `fs` | `fs_<name>` (a copy of `fs` when the lane was made) |
| Server log | `/tmp/srv.log` | `/tmp/lane-<name>-srv.log` |

The port and database are in `/home/claude/lanes/<name>/.lane`.

Lane names use lowercase letters and digits, with words joined by single hyphens (`promo-bar`, `kyc2`). The database name comes from the lane name (`-` becomes `_`). `lane.sh` refuses a `.lane` file whose database doesn't match, or whose port is outside 8101-8199.

## Commands (run from anywhere)
- `bash /home/claude/fundedsky/tools/dev/lane.sh new <name>` makes the worktree, branch, database and port.
  It also copies `tools/dev/test-sessions.local.md`.
  `node_modules` is shared with the main copy while `package.json` is the same; otherwise it is installed in the lane.
- `lane.sh up <name>` builds in the lane and restarts that lane's server only.
  - Payments, email, chat and analytics are off, as with `up.sh`.
  - Pass node arguments after the name, as with `up.sh`.
- `lane.sh down <name>` stops the lane's server.
- `lane.sh list` shows each lane's port, branch, server status, uncommitted files and commits ahead of `main`.
- `lane.sh rm <name> [--force]` stops the server and deletes the worktree, branch and database.
  - It refuses if the lane has uncommitted files, or if its branch isn't merged into `main`.
  - `--force` throws the work away.

## For the agent working in a lane
- Work only in `/home/claude/lanes/<name>`, and use absolute paths there. Never edit `/home/claude/fundedsky`.
- Start or restart with `lane.sh up <name>`. **Never run `tools/dev/up.sh` in a lane**: it refuses, and it is the main server's script.
- Add the lane's port to every URL. With port 8101:
  - `http://fundedsky.localhost:8101`
  - `http://app.fundedsky.localhost:8101`
  - `http://checkout.fundedsky.localhost:8101`
  - `http://admin.fundedsky.localhost:8101`

  Redirects between hosts keep the port.
- curl: `--resolve app.fundedsky.localhost:8101:127.0.0.1 -b fs_sess=<token> http://app.fundedsky.localhost:8101/...`
- Playwright: the host-resolver args don't change. Use
  `args=['--host-resolver-rules=MAP *.fundedsky.localhost 127.0.0.1, MAP fundedsky.localhost 127.0.0.1']`.
  Set the cookie `fs_sess` on domain `.fundedsky.localhost`, as on the main copy.
  The tokens in `tools/dev/test-sessions.local.md` work in every lane, and cookies ignore the port.
- Database: `psql -h /tmp -p 5433 -U postgres fs_<name>`. For node scripts, `DATABASE_URL=postgres://postgres@localhost:5433/fs_<name>`.
  Changes there don't reach `fs` or other lanes.
- Crawler: `FS_PORT=<port> FS_TRADER_TOKEN=... FS_ADMIN_TOKEN=... python3 tools/qa/crawl.py` (results in `/tmp/crawl-<port>/`).
- **Don't commit, push or deploy.** Leave your changes uncommitted in the lane worktree. Report the lane name and the files.
- The never-follow-`/logout` rule still applies. A logout in a lane deletes the session only in that lane's database.

## For the controller: merging a lane
From `/home/claude/fundedsky`:
1. Review: `git -C /home/claude/lanes/<name> status` and `git -C /home/claude/lanes/<name> diff`.
2. Commit on the lane branch: `git -C /home/claude/lanes/<name> add -A && git -C /home/claude/lanes/<name> commit -m "..."`.
3. Merge into main: `git merge lane/<name>` (resolve any conflicts with other lanes here).
4. Remove the lane: `bash tools/dev/lane.sh rm <name>`. Then `bash tools/dev/up.sh` to see the merge on port 80.

A lane branches from `main` at the moment it is made. To give a running lane later work from main, use
`git -C /home/claude/lanes/<name> merge main` (with the agent stopped).
Schema or data changes made in a lane database stay there. The migration in code is what carries them to `fs`.
