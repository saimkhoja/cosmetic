#!/usr/bin/env bash
# Tests the control project's backup: ops/backup.sh with BACKUP_KIND=control saves it to daily/control/, and
# ops/restore-test.sh (restore_backup.sh) brings it back, every client listed, into an empty control database.
# Usage: ops/tests/control_backup_test.sh <db-url-file of the control test database>   (control/tests/run.sh calls it)
# Needs Docker, and moto_server with the aws CLI (ops/tests/lib-s3.sh).
set -euo pipefail
cd "$(dirname "$0")/../.."
URL_FILE=${1:?db url file}; DB=$(<"$URL_FILE")
bad() { echo "FAIL: control backup: $*"; exit 1; }
ok() { echo "ok - $*"; }
source ops/tests/lib-s3.sh
s3_available || { echo "moto_server or aws CLI not installed: control backup tests skipped"; exit 0; }
IMG=${SIM_PG_IMAGE:-supabase/postgres:15.8.1.060}; NAME=qs-control-restore-db
T=$(mktemp -d)
docker rm -f $NAME >/dev/null 2>&1 || true
# Docker picks a free port: a fixed one can be taken by any other connection on the machine (as on GitHub's runners)
docker run -d --name $NAME -e POSTGRES_PASSWORD=postgres -p 127.0.0.1::5432 "$IMG" >/dev/null
PORT=$(docker port $NAME 5432/tcp | head -1 | sed 's/.*://')
start_s3 "$T"
trap 'kill $MOTO_PID 2>/dev/null || true; docker rm -f $NAME >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
export R2_BUCKET=r2-test BACKUP_PASSPHRASE='control backup test' BACKUP_KEYS_DIR=$T/no-keys
aws --endpoint-url "$R2_ENDPOINT" s3 mb s3://r2-test >/dev/null

psql "$DB" -Xq -v ON_ERROR_STOP=1 -c "insert into public.tenants (subdomain, name, supabase_url, anon_key, project_ref, backup_name)
  values ('bkp-a', 'Backup A', 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co', repeat('k', 40), 'aaaaaaaaaaaaaaaaaaaa', 'bkp-a'),
         ('bkp-b', 'Backup B', 'https://bbbbbbbbbbbbbbbbbbbb.supabase.co', repeat('k', 40), null, null)"
want=$(psql "$DB" -XtAc "select count(*) || ':' || string_agg(subdomain, ',' order by subdomain) from public.tenants")

out=$(BACKUP_KIND=control BACKUP_TIME='2026-12-01 01:17' ops/backup.sh "$URL_FILE" control 2>&1) || bad "backup: $out"
keys=$(aws --endpoint-url "$R2_ENDPOINT" s3 ls s3://r2-test/ --recursive | awk '{print $4}' | sort | paste -sd' ')
[[ $keys == 'daily/control/control-2026-12-01-0117.dump.gpg monthly/control/control-2026-12-01-0117.dump.gpg' ]] || bad "keys: $keys"
ok "the control project is backed up to daily/control/ (and monthly/control/ on the 1st)"

# a client's checks refuse the control project, and the control checks refuse a client's database
if out=$(ops/backup.sh "$URL_FILE" control 2>&1); then bad "backed up the control project as a client"; fi
grep -q 'no invoices or no logins table' <<< "$out" || bad "message: $out"
if BACKUP_KIND=other ops/backup.sh "$URL_FILE" control >/dev/null 2>&1; then bad "an unknown kind was accepted"; fi
ok "a dump without the expected tables is refused"

# restored into an empty control project: every client is back
for _ in $(seq 1 60); do PGPASSWORD=postgres psql -h 127.0.0.1 -p $PORT -U postgres -tAc 'select 1' >/dev/null 2>&1 && break; sleep 2; done
sleep 3
printf 'postgresql://postgres:postgres@127.0.0.1:%s/postgres' "$PORT" > "$T/empty.url"
aws --endpoint-url "$R2_ENDPOINT" s3 cp s3://r2-test/daily/control/control-2026-12-01-0117.dump.gpg "$T/" --only-show-errors
# prepared the way the restore test workflow does
ops/restore-test-db.sh "$T/control-2026-12-01-0117.dump.gpg" "$T/empty.url" control | grep -q 'Control migrations applied' || bad "prepare"
out=$(ops/restore-test.sh "$T/control-2026-12-01-0117.dump.gpg" "$T/empty.url" 2>&1) || { echo "$out"; bad "restore"; }
grep -q 'all as in the backup' <<< "$out" || bad "output: $out"
[[ $(psql "$(cat "$T/empty.url")" -XtAc "select count(*) || ':' || string_agg(subdomain, ',' order by subdomain) from public.tenants") == "$want" ]] \
  || bad "restored tenants differ"
[[ $(psql "$(cat "$T/empty.url")" -XtAc "select tenant_config('bkp-a')->>'url'") == 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co' ]] || bad "tenant_config after the restore"
ok "the control backup restores into an empty control project with every client ($want), and the app's lookup works"
if out=$(RESTORE_CONFIRM=RESTORE supabase/scripts/restore_backup.sh "$T/control-2026-12-01-0117.dump.gpg" "$(cat "$T/empty.url")" 2>&1); then bad "restored over a filled control project"; fi
grep -q 'already lists' <<< "$out" || bad "message: $out"
ok "a control project that already lists clients is never restored over"

psql "$DB" -Xqc "delete from public.tenants where subdomain in ('bkp-a', 'bkp-b')"
echo "control backup: all tests passed"
