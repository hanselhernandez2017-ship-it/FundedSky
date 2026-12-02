#!/bin/bash
# Lanes: one worktree, branch, database copy and server port per agent, so up to 10 agents can work side by side.
# Dev tooling only (local copy). See docs/lanes.md.
#   bash tools/dev/lane.sh new <name>            worktree /home/claude/lanes/<name> on branch lane/<name> (from main),
#                                                database fs_<name> (copy of fs), a free port 8101-8199
#   bash tools/dev/lane.sh up <name> [node args] build in the lane and (re)start its server only
#   bash tools/dev/lane.sh down <name>           stop the lane's server
#   bash tools/dev/lane.sh rm <name> [--force]   stop, remove worktree, branch and database (refuses if not merged into main
#                                                or if the worktree has uncommitted changes, unless --force)
#   bash tools/dev/lane.sh list                  name, port, branch, server status, uncommitted files, commits ahead of main
set -e
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
PSQL="psql -h /tmp -p 5433 -U postgres"
# the main working tree, even when this script is run from a lane's own copy
MAIN=$(cd "$(dirname "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)")" && pwd)
LANES=${LANES_DIR:-/home/claude/lanes}
DOMAIN=fundedsky.localhost

die() { echo "lane: $*" >&2; exit 1; }
pg_up() { pg_isready -h /tmp -p 5433 >/dev/null 2>&1 || { su postgres -c "$PGBIN/pg_ctl -D /tmp/pgdata -l /tmp/pg.log -o '-k /tmp -p 5433' start" >/dev/null 2>&1; sleep 3; }; }
# names: lowercase letters and digits, words joined by single hyphens (no _), so every name maps to its own database
check_name() { [[ ${#1} -le 30 && "$1" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || die "lane name must be lowercase letters and digits, words joined by single - (got '$1')"; }
lane_dir() { echo "$LANES/$1"; }
# the lane's database comes from its name only, never from a file; it can never be the main fs database
db_of() {
  local db="fs_${1//-/_}"
  [ "$db" != fs ] && [[ "$db" =~ ^fs_[a-z0-9_]+$ ]] || die "refusing database name '$db'"
  echo "$db"
}
# checks the lane's .lane file and sets PORT and DB (DB from the name; the file must agree)
load() {
  local f fdb; f="$(lane_dir "$1")/.lane"; [ -f "$f" ] || die "no lane '$1' (missing $f)"
  DB=$(db_of "$1") || exit 1
  fdb=$(sed -n 's/^db=//p' "$f"); [ "$fdb" = "$DB" ] || die "$f says db=$fdb, expected $DB; refusing"
  PORT=$(sed -n 's/^port=//p' "$f"); [[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 8101 ] && [ "$PORT" -le 8199 ] || die "$f has port '$PORT', expected 8101-8199; refusing"
}
pidfile() { echo "/tmp/lane-$1-srv.pid"; }
# the pid in the pidfile, only if it is still this lane's node server (a reused pid is ignored)
live_pid() {
  local pf pid; pf=$(pidfile "$1"); [ -f "$pf" ] || return 1; pid=$(cat "$pf")
  [ -n "$pid" ] && [ -d "/proc/$pid" ] || return 1
  tr '\0' ' ' <"/proc/$pid/cmdline" | grep -q "server/index.js" || return 1
  [ "$(readlink "/proc/$pid/cwd")" = "$(lane_dir "$1")" ] || return 1
  echo "$pid"
}
stop() {
  local pid; pid=$(live_pid "$1") || { rm -f "$(pidfile "$1")"; return 0; }
  kill "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do [ -d "/proc/$pid" ] || break; sleep 0.25; done
  [ -d "/proc/$pid" ] && kill -9 "$pid" 2>/dev/null || true
  rm -f "$(pidfile "$1")"
}
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
dirty_count() { git -C "$1" status --porcelain 2>/dev/null | wc -l | tr -d ' '; }

cmd_new() {
  local name=$1; check_name "$name"; local dir; dir=$(lane_dir "$name"); local db; db=$(db_of "$name") || exit 1
  [ -e "$dir" ] && die "$dir already exists"
  git -C "$MAIN" show-ref --verify --quiet "refs/heads/lane/$name" && die "branch lane/$name already exists (git -C $MAIN branch -D lane/$name if it is stale)"
  mkdir -p "$LANES"; pg_up
  # pick the port under a lock so two 'new' at once never take the same one
  exec 9>"$LANES/.lock"; flock 9
  local used port=""; used=$(cat "$LANES"/*/.lane 2>/dev/null | sed -n 's/^port=//p')
  for p in $(seq 8101 8199); do
    grep -qx "$p" <<<"$used" && continue; port_busy "$p" && continue; port=$p; break
  done
  [ -n "$port" ] || die "no free port in 8101-8199"
  git -C "$MAIN" worktree add -q -b "lane/$name" "$dir" main
  printf 'port=%s\ndb=%s\nbranch=lane/%s\n' "$port" "$db" "$name" >"$dir/.lane"
  flock -u 9
  # local-only ignores shared by every worktree: the lane file and the node_modules symlink (.gitignore's node_modules/ skips symlinks)
  local ex="$MAIN/.git/info/exclude"; mkdir -p "$(dirname "$ex")"; touch "$ex"
  for pat in /.lane /node_modules; do grep -qxF "$pat" "$ex" || echo "$pat" >>"$ex"; done
  # database: a copy of fs (createdb -T fails while the main server holds connections, so dump and load)
  $PSQL -tAc "select 1 from pg_database where datname='$db'" | grep -q 1 && die "database $db already exists (dropdb -h /tmp -p 5433 -U postgres --force $db if it is stale)"
  $PSQL -q -c "create database \"$db\"" postgres
  pg_dump -h /tmp -p 5433 -U postgres --no-owner --no-privileges fs | $PSQL -q -v ON_ERROR_STOP=1 "$db" >/dev/null
  # git-ignored local test sessions
  [ -f "$MAIN/tools/dev/test-sessions.local.md" ] && cp "$MAIN/tools/dev/test-sessions.local.md" "$dir/tools/dev/"
  # node_modules: share the main tree's when the dependencies are the same, otherwise install
  if cmp -s "$MAIN/package.json" "$dir/package.json" && { [ ! -f "$MAIN/package-lock.json" ] || cmp -s "$MAIN/package-lock.json" "$dir/package-lock.json"; } && [ -d "$MAIN/node_modules" ]; then
    ln -s "$MAIN/node_modules" "$dir/node_modules"
  else
    (cd "$dir" && npm install --no-audit --no-fund >/tmp/lane-"$name"-npm.log 2>&1) || die "npm install failed, see /tmp/lane-$name-npm.log"
  fi
  echo "lane $name: $dir  branch lane/$name  port $port  db $db"
  echo "start it: bash $MAIN/tools/dev/lane.sh up $name   then http://$DOMAIN:$port"
}

cmd_up() {
  local name=$1; shift; check_name "$name"; load "$name"; local dir; dir=$(lane_dir "$name")
  pg_up
  (cd "$dir" && npm run build >"/tmp/lane-$name-build.log" 2>&1) || die "build failed, see /tmp/lane-$name-build.log"
  stop "$name"
  port_busy "$PORT" && die "port $PORT is taken by another process"
  # same as up.sh: no Stripe, Resend or Railway vars; email, chat and analytics stay off in the lane database
  $PSQL "$DB" -qtAc "update integrations set enabled=false where id in ('resend','crisp','intercom','posthog')" >/dev/null 2>&1 || true
  (cd "$dir" || exit 1; env -u STRIPE_SECRET_KEY -u STRIPE_WEBHOOK_SECRET -u RESEND_API_KEY -u RAILWAY_ENVIRONMENT -u RAILWAY_ENVIRONMENT_NAME -u RAILWAY_PROJECT_ID \
    NODE_ENV=development DATABASE_URL="postgres://postgres@localhost:5433/$DB" PORT="$PORT" ADMIN_EMAILS=admin@example.com \
    PUBLIC_URL="http://$DOMAIN:$PORT" BASE_DOMAIN="$DOMAIN" DEV_HOST_PORT="$PORT" \
    setsid nohup node "$@" server/index.js >"/tmp/lane-$name-srv.log" 2>&1 </dev/null & echo $! >"$(pidfile "$name")")
  for _ in $(seq 1 30); do curl -s -o /dev/null --resolve "$DOMAIN:$PORT:127.0.0.1" "http://$DOMAIN:$PORT/" && break; sleep 1; done
  # keep the local test sessions from expiring
  # (sessions are stored by the SHA-256 of their token; a row inserted with a raw token, hashed=false, still works and is hashed by
  # the server within 2 minutes to 15 minutes. To add one by hand: insert token=encode(sha256('<token>'::bytea),'hex'), hashed=true)
  $PSQL "$DB" -tAc "update sessions set expires_at=now()+interval '30 days' where expires_at > now() - interval '60 days'" >/dev/null 2>&1 || true
  curl -s -o /dev/null -w "lane $name http://$DOMAIN:$PORT %{http_code}\n" --resolve "$DOMAIN:$PORT:127.0.0.1" "http://$DOMAIN:$PORT/" || echo "lane $name not answering, see /tmp/lane-$name-srv.log"
}

cmd_down() { check_name "$1"; load "$1"; stop "$1"; echo "lane $1 stopped"; }

cmd_rm() {
  local name="" force=0
  for a in "$@"; do case "$a" in --force) force=1 ;; *) name=$a ;; esac; done
  check_name "$name"; local dir; dir=$(lane_dir "$name")
  # only a lane that exists (its .lane file or its branch); never drop a database for a name that was never a lane
  if [ -f "$dir/.lane" ]; then load "$name"
  elif git -C "$MAIN" show-ref --verify --quiet "refs/heads/lane/$name"; then DB=$(db_of "$name") || exit 1
  else die "no lane '$name' (no $dir/.lane and no branch lane/$name)"; fi
  if [ $force = 0 ]; then
    [ -d "$dir" ] && [ "$(dirty_count "$dir")" != 0 ] && die "lane $name has $(dirty_count "$dir") uncommitted file(s); commit them on lane/$name and merge, or use --force to throw them away"
    if git -C "$MAIN" show-ref --verify --quiet "refs/heads/lane/$name"; then
      git -C "$MAIN" merge-base --is-ancestor "lane/$name" main || die "lane/$name is not merged into main ($(git -C "$MAIN" rev-list --count main..lane/"$name") commit(s) ahead); merge it or use --force"
    fi
  fi
  stop "$name"
  [ -d "$dir" ] && git -C "$MAIN" worktree remove --force "$dir"
  git -C "$MAIN" worktree prune
  git -C "$MAIN" show-ref --verify --quiet "refs/heads/lane/$name" && git -C "$MAIN" branch -q -D "lane/$name"
  pg_up; PGOPTIONS="-c client_min_messages=warning" $PSQL -q -c "drop database if exists \"$DB\" with (force)" postgres
  rm -f "/tmp/lane-$name-srv.log" "/tmp/lane-$name-build.log" "/tmp/lane-$name-npm.log"
  echo "lane $name removed (worktree, branch lane/$name, database $DB)"
}

cmd_list() {
  printf '%-14s %-6s %-20s %-9s %-12s %s\n' NAME PORT BRANCH STATUS UNCOMMITTED AHEAD
  local f
  for f in "$LANES"/*/.lane; do
    [ -f "$f" ] || continue
    local dir name st ahead; dir=$(dirname "$f"); name=$(basename "$dir")
    ( load "$name" ) 2>/dev/null || { printf '%-14s %-6s %-20s %-9s %-12s %s\n' "$name" "?" "lane/$name" "INVALID" "-" "-  (bad .lane file)"; continue; }
    load "$name"
    if live_pid "$name" >/dev/null; then st=running; else st=stopped; fi
    ahead=$(git -C "$MAIN" rev-list --count "main..lane/$name" 2>/dev/null || echo "?")
    printf '%-14s %-6s %-20s %-9s %-12s %s\n' "$name" "$PORT" "lane/$name" "$st" "$(dirty_count "$dir")" "$ahead"
  done
}

case "${1:-}" in
  new) [ -n "${2:-}" ] || die "usage: lane.sh new <name>"; cmd_new "$2" ;;
  up) [ -n "${2:-}" ] || die "usage: lane.sh up <name>"; shift; cmd_up "$@" ;;
  down) [ -n "${2:-}" ] || die "usage: lane.sh down <name>"; cmd_down "$2" ;;
  rm) shift; [ -n "${1:-}" ] || die "usage: lane.sh rm <name> [--force]"; cmd_rm "$@" ;;
  list|ls) cmd_list ;;
  *) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
