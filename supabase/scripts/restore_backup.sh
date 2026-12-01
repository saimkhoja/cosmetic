#!/usr/bin/env bash
# Restores a SIM backup (a .dump.gpg made by the Backup workflow, or a plain .dump) into a database that has
# SIM's migrations applied but no logins or sales yet: a NEW Supabase project, or a local database.
# A backup of the control project (control/…) goes into a new project with control/migrations applied and no clients.
# It never touches a database that already has logins or invoices, so a live installation cannot be overwritten.
#
#   supabase/scripts/restore_backup.sh <backup.dump.gpg> "<connection string of the new database>"
#   BACKUP_KEY_FILE=~/safe/owner-PRIVATE.asc supabase/scripts/restore_backup.sh …   (a backup encrypted to your key)
#
# Needs: gpg, and pg_restore + psql of PostgreSQL 15 or newer (17 recommended).
# See deploy/DEPLOY.md, section 8.
set -euo pipefail
if [ $# -ne 2 ]; then echo "Usage: $0 <backup.dump.gpg> \"<target connection string>\""; exit 2; fi
IN=$1; TARGET=$2
PSQL=${PSQL:-psql}; PG_RESTORE=${PG_RESTORE:-pg_restore}
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT

if [[ $IN == *.gpg ]]; then
  # BACKUP_KEY_FILE=<your private key file> (backups encrypted to keys), or BACKUP_PASSPHRASE (older backups);
  # with neither, gpg asks (ops/decrypt.sh)
  [[ -n ${BACKUP_KEY_FILE:-}${BACKUP_KEY:-}${BACKUP_PASSPHRASE:-} ]] || echo "Decrypting $IN (gpg asks for the passphrase)..."
  "$(dirname "$0")/../../ops/decrypt.sh" "$IN" "$TMP/backup.dump"
else
  cp "$IN" "$TMP/backup.dump"
fi
"$PG_RESTORE" --list "$TMP/backup.dump" > "$TMP/list.txt"
# a client's backup (SIM), or the control project's (the list of clients, control/README.md)
if grep -q 'TABLE DATA public invoices' "$TMP/list.txt"; then KIND=sim
elif grep -q 'TABLE DATA public tenants' "$TMP/list.txt"; then KIND=control
else echo "This file is not a SIM or control project backup."; exit 1; fi

# the target must have the tables, and nothing in them that matters
if [ $KIND = sim ]; then
  if ! users=$("$PSQL" "$TARGET" -tAc "select (select count(*) from auth.users) || '/' || (select count(*) from public.invoices)" 2>/dev/null); then
    echo "The target has no SIM tables. Run all the files in supabase/migrations on it first (deploy/DEPLOY.md, section 1)."; exit 1
  fi
  if [ "$users" != "0/0" ]; then
    echo "The target already has logins or invoices ($users). Restore only into a new, empty project: nothing was changed."; exit 1
  fi
else
  if ! tenants=$("$PSQL" "$TARGET" -tAc "select count(*) from public.tenants" 2>/dev/null); then
    echo "The target has no control tables. Run the files in control/migrations on it first (control/README.md)."; exit 1
  fi
  if [ "$tenants" != "0" ]; then
    echo "The target already lists $tenants clients. Restore only into a new, empty project: nothing was changed."; exit 1
  fi
fi
# RESTORE_CONFIRM=RESTORE answers for you (ops/restore-test.sh, which restores into a throwaway database)
ok=${RESTORE_CONFIRM:-}
[ -n "$ok" ] || read -r -p "Restore this backup into that database? Type RESTORE to continue: " ok
[ "$ok" = "RESTORE" ] || { echo "Nothing was changed."; exit 1; }

# the migrations seed some rows (settings, ledgers, groups): empty the public tables, then load the backup's rows
"$PSQL" "$TARGET" -v ON_ERROR_STOP=1 -q -c "do \$\$ declare t text; begin
  for t in select format('%I.%I', schemaname, tablename) from pg_tables where schemaname = 'public' loop execute 'truncate table ' || t || ' cascade'; end loop;
end \$\$;" 2>/dev/null
# logins first (profiles point at them), then the data, in one session with triggers and foreign-key checks off
# (the rows were consistent when backed up; Supabase lets the postgres role set this inside a session)
# (pg_restore 17 writes "SET transaction_timeout", which PostgreSQL 15 does not know: that line is left out)
{ echo "set session_replication_role = replica;"
  if [ $KIND = sim ]; then "$PG_RESTORE" --data-only --no-owner --no-privileges --schema=auth --table=users --table=identities -f - "$TMP/backup.dump"; fi
  "$PG_RESTORE" --data-only --no-owner --no-privileges --schema=public -f - "$TMP/backup.dump"
} | sed '/^SET transaction_timeout = /d' | "$PSQL" "$TARGET" -v ON_ERROR_STOP=1 -q --single-transaction > /dev/null

if [ $KIND = sim ]; then
  "$PSQL" "$TARGET" -c "select (select count(*) from public.products) items, (select count(*) from public.invoices) invoices,
    (select count(*) from public.vouchers) vouchers, (select count(*) from public.profiles) logins, (select max(t)::date from public.invoices) last_sale"
  echo "Restored. Point a Vercel preview (or the local app) at this project to look at the data in SIM."
else
  "$PSQL" "$TARGET" -c "select count(*) clients, count(*) filter (where status = 'active') active, max(created_at)::date newest from public.tenants"
  echo "Restored. To use it as the control project: set VITE_CONTROL_URL / VITE_CONTROL_ANON_KEY in Vercel and the CONTROL_PROJECT_REF secret to it."
fi
