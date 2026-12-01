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
EMPTY=$(<"$T/empty.url")
export BACKUP_PASSPHRASE='restore test passphrase'

# the test database's login tables as a current Supabase project has them (its login service keeps them up to date):
# auth.identities, newer auth.users columns, an auth type. The bare image has only an old auth.users.
psql "$DB" -Xq -v ON_ERROR_STOP=1 <<'SQL'
set client_min_messages = warning;
do $$ begin create type auth.aal_level as enum ('aal1', 'aal2', 'aal3'); exception when duplicate_object then null; end $$;
alter table auth.users add column if not exists phone text, add column if not exists email_confirmed_at timestamptz,
  add column if not exists is_sso_user boolean not null default false, add column if not exists deleted_at timestamptz,
  add column if not exists is_anonymous boolean not null default false;
create table if not exists auth.identities (
  provider_id text not null, user_id uuid not null references auth.users (id) on delete cascade, identity_data jsonb not null,
  provider text not null, last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz,
  email text generated always as (lower(identity_data ->> 'email')) stored,
  id uuid not null default gen_random_uuid() primary key, constraint identities_provider_id_provider_unique unique (provider_id, provider));
insert into auth.identities (provider_id, user_id, identity_data, provider, created_at)
  select id::text, id, jsonb_build_object('sub', id::text, 'email', email), 'email', now() from auth.users on conflict do nothing;
SQL

# a backup made the way ops/backup.sh makes it
F="$T/client9-2026-11-14-0117.dump"
pg_dump "$DB" --format=custom --no-owner --no-privileges --schema=public --schema=app --schema=auth --file="$F"
gpg --batch --yes --symmetric --cipher-algo AES256 --pinentry-mode loopback --passphrase-fd 0 --output "$F.gpg" "$F" <<< "$BACKUP_PASSPHRASE"

# the empty database, prepared the way the restore test workflow does: login tables from the backup, then the migrations
out=$(ops/restore-test-db.sh "$F.gpg" "$T/empty.url" 2>&1) || bad "prepare: $out"
grep -q 'Login tables set up as in the backup (2 tables)' <<< "$out" || bad "prepare output: $out"

out=$(RESTORE_TEST_NOW='2026-11-15 06:00' MAX_AGE_HOURS=36 ops/restore-test.sh "$F.gpg" "$T/empty.url" 2>&1) || bad "restore: $out"
grep -q 'Backup taken 28 hours ago' <<< "$out" && grep -q 'all as in the backup' <<< "$out" || bad "output: $out"
want=$(psql "$DB" -XtAc "select (select count(*) from invoices) || ':' || (select count(*) from auth.users) || ':' || (select count(*) from vouchers) || ':' || (select count(*) from auth.identities)")
[[ $want == *:*:*:[1-9]* ]] || bad "the test data should have identities: $want"
[[ $(psql "$EMPTY" -XtAc "select (select count(*) from invoices) || ':' || (select count(*) from auth.users) || ':' || (select count(*) from vouchers) || ':' || (select count(*) from auth.identities)") == "$want" ]] \
  || bad "restored counts differ from the live database"
ok "a backup with today's Supabase login tables is restored into a prepared empty database, every table as in the backup ($want invoices:logins:vouchers:identities)"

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
