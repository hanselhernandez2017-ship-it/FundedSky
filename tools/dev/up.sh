#!/bin/bash
# Local stack with the same subdomain layout as production:
#   http://fundedsky.localhost  app.  checkout.  admin.   (server on port 80, Postgres on /tmp:5433)
# Usage: bash tools/dev/up.sh            (extra args go to node, e.g. -r ./mock.js)
# Env you may add: SUMSUB_BASE=http://127.0.0.1:4977 to point Sumsub at a stand-in (non-production only).
set -e
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
pg_isready -h /tmp -p 5433 >/dev/null 2>&1 || { su postgres -c "$PGBIN/pg_ctl -D /tmp/pgdata -l /tmp/pg.log -o '-k /tmp -p 5433' start" >/dev/null 2>&1; sleep 3; }
cd "$(dirname "$0")/../.."
npm run build >/tmp/build.log 2>&1 || { echo "build failed, see /tmp/build.log"; exit 1; }
pkill -f "server/index.js" || true; sleep 1
(env -u STRIPE_SECRET_KEY -u STRIPE_WEBHOOK_SECRET -u RESEND_API_KEY -u RAILWAY_ENVIRONMENT -u RAILWAY_ENVIRONMENT_NAME -u RAILWAY_PROJECT_ID NODE_ENV=development DATABASE_URL=postgres://postgres@localhost:5433/fs PORT=80 ADMIN_EMAILS=admin@example.com PUBLIC_URL=http://fundedsky.localhost BASE_DOMAIN=fundedsky.localhost node "$@" server/index.js >/tmp/srv.log 2>&1 &)
for i in $(seq 1 20); do curl -s -o /dev/null --resolve fundedsky.localhost:80:127.0.0.1 http://fundedsky.localhost/ && break; sleep 1; done
# keep the local test sessions (listed in tools/dev/test-sessions.local.md) from expiring
psql -h /tmp -p 5433 -U postgres fs -tAc "update sessions set expires_at=now()+interval '30 days' where expires_at > now() - interval '60 days'" >/dev/null 2>&1 || true
curl -s -o /dev/null -w "local site %{http_code}\n" --resolve fundedsky.localhost:80:127.0.0.1 http://fundedsky.localhost/
