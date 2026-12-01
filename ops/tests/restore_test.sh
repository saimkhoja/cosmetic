#!/usr/bin/env bash
# Tests ops/restore-test.sh (and with it supabase/scripts/restore_backup.sh): a backup of the filled test database is
# restored into a second, empty database with the migrations, and checked row for row.
# Usage: ops/tests/restore_test.sh <db-url-file of the filled database>   (supabase/tests/run.sh calls it). Needs Docker.
set -euo pipefail
cd "$(dirname "$0")/../.."
URL_FILE=${1:?db url file}; DB=$(<"$URL_FILE")
bad() { echo "FAIL: restore test: $*"; exit 1; }
ok() { echo "ok - $*"; }
IMG=${SIM_PG_IMAGE:-supabase/postgres:15.8.1.060}; NAME=sim-restore-test-db
T=$(mktemp -d)
docker rm -f $NAME >/dev/null 2>&1 || true
# Docker picks a free port: a fixed one can be taken by any other connection on the machine (as on GitHub's runners)
docker run -d --name $NAME -e POSTGRES_PASSWORD=postgres -p 127.0.0.1::5432 "$IMG" >/dev/null
PORT=$(docker port $NAME 5432/tcp | head -1 | sed 's/.*://')
trap 'docker rm -f $NAME >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
for _ in $(seq 1 60); do PGPASSWORD=postgres psql -h 127.0.0.1 -p $PORT -U postgres -tAc 'select 1' >/dev/null 2>&1 && break; sleep 2; done
sleep 3
printf 'postgresql://postgres:postgres@127.0.0.1:%s/postgres' "$PORT" > "$T/empty.url"
ops/migrate.sh "$T/empty.url" apply > /dev/null
EMPTY=$(<"$T/empty.url")
export BACKUP_PASSPHRASE='restore test passphrase'

# a backup made the way ops/backup.sh makes it
F="$T/client9-2026-11-14-0117.dump"
pg_dump "$DB" --format=custom --no-owner --no-privileges --schema=public --schema=app --schema=auth --file="$F"
gpg --batch --yes --symmetric --cipher-algo AES256 --pinentry-mode loopback --passphrase-fd 0 --output "$F.gpg" "$F" <<< "$BACKUP_PASSPHRASE"

out=$(RESTORE_TEST_NOW='2026-11-15 06:00' MAX_AGE_HOURS=36 ops/restore-test.sh "$F.gpg" "$T/empty.url" 2>&1) || bad "restore: $out"
grep -q 'Backup taken 28 hours ago' <<< "$out" && grep -q 'all as in the backup' <<< "$out" || bad "output: $out"
want=$(psql "$DB" -XtAc "select (select count(*) from invoices) || ':' || (select count(*) from auth.users) || ':' || (select count(*) from vouchers)")
[[ $(psql "$EMPTY" -XtAc "select (select count(*) from invoices) || ':' || (select count(*) from auth.users) || ':' || (select count(*) from vouchers)") == "$want" ]] \
  || bad "restored counts differ from the live database"
ok "a backup is restored into an empty database and every table has the backup's rows ($want invoices:logins:vouchers)"

# the check notices a table that does not match
psql "$EMPTY" -Xqc "delete from public.audit_log where id = (select min(id) from public.audit_log)" >/dev/null
if out=$(COMPARE_ONLY=1 ops/restore-test.sh "$F.gpg" "$T/empty.url" 2>&1); then bad "a missing row was not noticed"; fi
grep -q 'does not match the backup' <<< "$out" && grep -qE '^public\.audit_log' <<< "$out" || bad "mismatch output: $out"
ok "a table with a row missing after the restore fails the check, and is named"

# the restore script refuses a database that already has data
if out=$(ops/restore-test.sh "$F.gpg" "$T/empty.url" 2>&1); then bad "restored over data"; fi
grep -q 'already has logins or invoices' <<< "$out" || bad "output: $out"
ok "a database that already has data is never restored over"

# too old, wrong passphrase, damaged file
if out=$(RESTORE_TEST_NOW='2026-11-17 06:00' MAX_AGE_HOURS=36 ops/restore-test.sh "$F.gpg" "$T/empty.url" 2>&1); then bad "an old backup passed"; fi
grep -q 'is 76 hours old (more than 36): the nightly backup has stopped' <<< "$out" || bad "age output: $out"
if out=$(BACKUP_PASSPHRASE=wrong ops/restore-test.sh "$F.gpg" "$T/empty.url" 2>&1); then bad "a wrong passphrase passed"; fi
grep -q 'cannot be decrypted' <<< "$out" || bad "passphrase output: $out"
mkdir "$T/damaged"; head -c 5000 "$F" > "$T/damaged/client9-2026-11-14-0117.dump"
if out=$(ops/restore-test.sh "$T/damaged/client9-2026-11-14-0117.dump" "$T/empty.url" 2>&1); then bad "a damaged file passed"; fi
grep -q 'not a readable dump' <<< "$out" || bad "damaged output: $out"
ok "a backup that is too old, cannot be decrypted, or is damaged fails"
echo "restore-test.sh: all tests passed"
