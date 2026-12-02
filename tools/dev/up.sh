#!/bin/bash
# Local stack with the same subdomain layout as production:
#   http://fundedsky.localhost  app.  checkout.  admin.   (server on port 80, Postgres on /tmp:5433)
# Usage: bash tools/dev/up.sh            (extra args go to node, e.g. -r ./mock.js)
# Env you may add: SUMSUB_BASE=http://127.0.0.1:4977 to point Sumsub at a stand-in (non-production only).
set -e
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
pg_isready -h /tmp -p 5433 >/dev/null 2>&1 || { su postgres -c "$PGBIN/pg_ctl -D /tmp/pgdata -l /tmp/pg.log -o '-k /tmp -p 5433' start" >/dev/null 2>&1; sleep 3; }
cd "$(dirname "$0")/../.."
# a lane worktree runs its own server on its own port (docs/lanes.md)
[ -f .lane ] && { echo "this is a lane: use bash tools/dev/lane.sh up $(basename "$(pwd)")"; exit 1; }
npm run build >/tmp/build.log 2>&1 || { echo "build failed, see /tmp/build.log"; exit 1; }
# stop only the main server (port 80), never the lane servers (tools/dev/lane.sh, ports 8101-8199): the pid in the pidfile,
# plus any node server/index.js started with PORT=80 (one started before the pidfile existed)
PIDF=/tmp/fs-main-srv.pid
for p in $(cat "$PIDF" 2>/dev/null) $(pgrep -f "server/index.js" || true); do
  [ -r "/proc/$p/environ" ] && tr '\0' ' ' <"/proc/$p/cmdline" | grep -q "server/index.js" && tr '\0' '\n' <"/proc/$p/environ" | grep -qx "PORT=80" && kill "$p" 2>/dev/null || true
done
rm -f "$PIDF"
# email, live chat and analytics stay off in the local database so tests never reach real people (as tools/dev/lane.sh does)
psql -h /tmp -p 5433 -U postgres fs -qtAc "update integrations set enabled=false where id in ('resend','crisp','intercom','posthog')" >/dev/null 2>&1 || true
# wait for port 80 to be free before starting (up to 10 s)
for i in $(seq 1 40); do (exec 3<>/dev/tcp/127.0.0.1/80) 2>/dev/null || break; sleep 0.25; done
(exec 3<>/dev/tcp/127.0.0.1/80) 2>/dev/null && { echo "port 80 is still taken by another process; stop it and rerun"; exit 1; }
(env -u STRIPE_SECRET_KEY -u STRIPE_WEBHOOK_SECRET -u RESEND_API_KEY -u RAILWAY_ENVIRONMENT -u RAILWAY_ENVIRONMENT_NAME -u RAILWAY_PROJECT_ID -u DEV_HOST_PORT NODE_ENV=development DATABASE_URL=postgres://postgres@localhost:5433/fs PORT=80 ADMIN_EMAILS=admin@example.com PUBLIC_URL=http://fundedsky.localhost BASE_DOMAIN=fundedsky.localhost node "$@" server/index.js >/tmp/srv.log 2>&1 & echo $! >"$PIDF")
sleep 1; [ -d "/proc/$(cat "$PIDF")" ] || { echo "server did not start, see /tmp/srv.log"; exit 1; }
for i in $(seq 1 20); do curl -s -o /dev/null --resolve fundedsky.localhost:80:127.0.0.1 http://fundedsky.localhost/ && break; sleep 1; done
# keep the local test sessions (listed in tools/dev/test-sessions.local.md) from expiring
# (sessions are stored by the SHA-256 of their token; a row inserted with a raw token, hashed=false, still works and is hashed by
# the server within 2 minutes to 15 minutes. To add one by hand: insert token=encode(sha256('<token>'::bytea),'hex'), hashed=true)
psql -h /tmp -p 5433 -U postgres fs -tAc "update sessions set expires_at=now()+interval '30 days' where expires_at > now() - interval '60 days'" >/dev/null 2>&1 || true
curl -s -o /dev/null -w "local site %{http_code}\n" --resolve fundedsky.localhost:80:127.0.0.1 http://fundedsky.localhost/
