#!/usr/bin/env bash
# Proves a backup can be brought back: restores it with supabase/scripts/restore_backup.sh (the same script you would
# use on a bad day) into a throwaway database that has the migrations but no data, then checks that every table has
# exactly as many rows as the backup holds. Used by .github/workflows/restore-test.yml (every month) and the tests.
#
#   ops/restore-test.sh <backup.dump.gpg> <db-url-file of an EMPTY database with the migrations>
#
# MAX_AGE_HOURS: also fail if the backup (the date in its name) is older than that, i.e. the nightly backup stopped.
# Needs what restore_backup.sh needs, and BACKUP_KEY (the private key of ops/backup-keys/ci.asc, in GitHub the
# BACKUP_CI_KEY secret) or BACKUP_KEY_FILE, and/or BACKUP_PASSPHRASE for backups from before the keys.
set -euo pipefail
cd "$(dirname "$0")/.."
IN=${1:?usage: restore-test.sh <backup.dump.gpg> <db-url-file>}; URL_FILE=${2:?db-url-file}
PSQL=${PSQL:-psql}; PG_RESTORE=${PG_RESTORE:-pg_restore}
TARGET=$(<"$URL_FILE")
NAME=$(basename "$IN")
err() { echo "${GITHUB_ACTIONS:+::error::}$NAME: $*" >&2; exit 1; }
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT

# how old: the date and time in the name (UTC), e.g. client2-2026-11-14-0117.dump.gpg
if [[ -n ${MAX_AGE_HOURS:-} ]]; then
  [[ $NAME =~ -([0-9]{4}-[0-9]{2}-[0-9]{2})-([0-9]{2})([0-9]{2})(-[a-z0-9-]+)?\.dump ]] || err "no date in the name"
  taken=$(date -u -d "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}:${BASH_REMATCH[3]}" +%s)
  hours=$(( ($(date -u -d "${RESTORE_TEST_NOW:-now}" +%s) - taken) / 3600 ))
  [[ $hours -le $MAX_AGE_HOURS ]] || err "the newest backup is $hours hours old (more than $MAX_AGE_HOURS): the nightly backup has stopped"
  echo "Backup taken $hours hours ago"
fi

# the plain dump, and the number of rows of each table restore_backup.sh brings back (COPY writes one row per line)
if [[ $IN == *.gpg ]]; then
  [[ -n ${BACKUP_KEY_FILE:-}${BACKUP_KEY:-}${BACKUP_PASSPHRASE:-} ]] || err "cannot be decrypted: set BACKUP_KEY (the BACKUP_CI_KEY secret) or BACKUP_PASSPHRASE"
  ops/decrypt.sh "$IN" "$TMP/b.dump" 2>"$TMP/gpg.err" || err "cannot be decrypted: $(head -c 300 "$TMP/gpg.err")"
else cp "$IN" "$TMP/b.dump"; fi
"$PG_RESTORE" --list "$TMP/b.dump" > /dev/null 2>"$TMP/err" || err "not a readable dump: $(head -c 300 "$TMP/err")"
{ "$PG_RESTORE" --data-only --schema=public -f - "$TMP/b.dump"
  "$PG_RESTORE" --data-only --schema=auth --table=users --table=identities -f - "$TMP/b.dump"
} | awk '/^COPY /{t=$2; n=0; inside=1; next} inside && /^\\\.$/{print t "\t" n; inside=0; next} inside{n++}' \
  | sort > "$TMP/expected.tsv"
[[ -s $TMP/expected.tsv ]] || err "the backup has no tables"

if [[ -z ${COMPARE_ONLY:-} ]]; then   # COMPARE_ONLY: set only by the tests, to check the check
  out=$(RESTORE_CONFIRM=RESTORE supabase/scripts/restore_backup.sh "$TMP/b.dump" "$TARGET" 2>&1) || err "the restore failed: $(tail -5 <<< "$out")"
fi

# the same counts in the restored database
sql=$(awk -F'\t' '{printf "%sselect %s as t, count(*) as n from %s", (NR>1 ? " union all " : ""), "\x27" $1 "\x27", $1}' "$TMP/expected.tsv")
"$PSQL" "$TARGET" -XqtA -F$'\t' -v ON_ERROR_STOP=1 -c "$sql" 2>"$TMP/err" | sort > "$TMP/actual.tsv" || err "cannot count the restored rows: $(head -c 300 "$TMP/err")"
if ! diff -q "$TMP/expected.tsv" "$TMP/actual.tsv" >/dev/null; then
  echo "Table / rows in the backup / rows restored:" >&2
  join -t$'\t' -a1 -e '-' -o 0,1.2,2.2 "$TMP/expected.tsv" "$TMP/actual.tsv" | awk -F'\t' '$2 != $3' >&2
  err "the restored database does not match the backup"
fi
tables=$(wc -l < "$TMP/expected.tsv"); rows=$(awk -F'\t' '{s += $2} END {print s}' "$TMP/expected.tsv")
summary=$({ grep -E '^public\.(invoices|products|vouchers|tenants)	|^auth\.users	' "$TMP/expected.tsv" || true; } | sed 's/^[a-z]*\.//; s/\t/ /' | paste -sd, - | sed 's/,/, /g')
echo "Restored and checked: $tables tables, $rows rows, all as in the backup ($summary)."
echo "### $NAME: restored and checked, $tables tables, $rows rows ($summary)" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
