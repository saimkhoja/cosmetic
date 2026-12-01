#!/usr/bin/env bash
# Prepares a throwaway database (the supabase/postgres image) for ops/restore-test.sh, the way a new Supabase
# project is: the login tables first, then the migrations. Used by .github/workflows/restore-test.yml and the tests.
#
#   ops/restore-test-db.sh <backup.dump(.gpg)> <db-url-file of a fresh supabase/postgres container> [client|control]
#
# In a real project, Supabase's login service (GoTrue) creates and updates auth.users and auth.identities. The bare
# image only has an old auth.users and no auth.identities, so a client's backup could not be restored into it. Their
# definitions are taken from the backup itself (the version the client's project had), then the migrations run.
# The control project has no logins: only its migrations (control/migrations).
set -euo pipefail
cd "$(dirname "$0")/.."
IN=${1:?usage: restore-test-db.sh <backup> <db-url-file> [client|control]}; URL_FILE=${2:?db-url-file}; KIND=${3:-client}
[[ $KIND == client || $KIND == control ]] || { echo "kind must be client or control"; exit 2; }
PSQL=${PSQL:-psql}; PG_RESTORE=${PG_RESTORE:-pg_restore}
DB=$(<"$URL_FILE")

if [[ $KIND == control ]]; then
  for f in control/migrations/*.sql; do "$PSQL" "$DB" -X -q -v ON_ERROR_STOP=1 -f "$f"; done
  echo "Control migrations applied."
  exit 0
fi

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
if [[ $IN == *.gpg ]]; then ops/decrypt.sh "$IN" "$TMP/b.dump"; else cp "$IN" "$TMP/b.dump"; fi
# the backup's definitions of auth.users and auth.identities: the tables, their keys and checks, and the auth types
# they may use (no indexes or triggers: not needed to load and count the rows)
"$PG_RESTORE" --list "$TMP/b.dump" > "$TMP/toc.txt"
grep -E '^[0-9]+; [0-9]+ [0-9]+ ((TABLE|CONSTRAINT|FK CONSTRAINT) auth (users|identities) |TYPE auth )' "$TMP/toc.txt" > "$TMP/auth.list" || true
grep -qE ' TABLE auth users ' "$TMP/auth.list" || { echo "The backup has no auth.users definition"; exit 1; }
{ echo "set client_min_messages = warning;"
  echo "drop table if exists auth.identities cascade; drop table if exists auth.users cascade;"
  "$PG_RESTORE" --schema-only --no-owner --no-privileges -L "$TMP/auth.list" -f - "$TMP/b.dump"
} | sed '/^SET transaction_timeout = /d' | "$PSQL" "$DB" -X -q -v ON_ERROR_STOP=1 --single-transaction > /dev/null
echo "Login tables set up as in the backup ($(grep -cE ' TABLE auth ' "$TMP/auth.list") tables)."
ops/migrate.sh "$URL_FILE" apply | tail -1
