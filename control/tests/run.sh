#!/usr/bin/env bash
# Runs the control project tests on a throwaway Supabase Postgres container.
# Needs Docker. Usage: control/tests/run.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
IMG=${SIM_PG_IMAGE:-supabase/postgres:15.8.1.060}
NAME=qs-control-test-db
PORT=${QS_CONTROL_PG_PORT:-54330}
docker rm -f $NAME >/dev/null 2>&1 || true
docker run -d --name $NAME -e POSTGRES_PASSWORD=postgres -p $PORT:5432 $IMG >/dev/null
CONTROL_URL_FILE=$(mktemp)
trap 'docker rm -f $NAME >/dev/null 2>&1 || true; rm -f "$CONTROL_URL_FILE"' EXIT
export PGPASSWORD=postgres
for i in $(seq 1 60); do psql -h 127.0.0.1 -p $PORT -U postgres -tAc 'select 1' >/dev/null 2>&1 && break; sleep 2; done
sleep 3
for f in control/migrations/*.sql; do psql -h 127.0.0.1 -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -f "$f"; done
for t in control/tests/control_test.sql control/tests/assist_test.sql; do
  set +e
  psql -h 127.0.0.1 -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -f "$t" 2>&1 | sed -e 's/^psql:[^:]*:[0-9]*: //' -e '/^\s*$/d'
  rc=${PIPESTATUS[0]}
  set -e
  [ "$rc" = 0 ] || exit "$rc"
done
# the Edge Functions and the provision script, against the same database
export CONTROL_TEST_DB="postgresql://postgres:postgres@127.0.0.1:$PORT/postgres"
node --test ops/tests/provision.test.mjs
if command -v deno >/dev/null; then deno test -A --no-lock control/tests/functions_test.ts control/tests/assist_functions_test.ts; else echo "deno not installed: Edge Function tests skipped"; fi
# the control project's own backup and restore (ops/tests/control_backup_test.sh)
printf '%s' "$CONTROL_TEST_DB" > "$CONTROL_URL_FILE"
ops/tests/control_backup_test.sh "$CONTROL_URL_FILE"
