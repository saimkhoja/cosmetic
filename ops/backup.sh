#!/usr/bin/env bash
# Dumps one client's database, checks the dump, encrypts it and uploads it to the backup bucket (and to the second,
# off-site bucket when one is set up). Used by .github/workflows/backup.yml (every night) and migrate.yml (just before
# a database update), zero-stock.yml and restore-on-order.yml (just before they change anything).
#
#   ops/backup.sh <db-url-file> <folder> [label]
#
# Saved as daily/<folder>/<folder>-YYYY-MM-DD-HHMM[-label].dump.gpg; on the 1st of the month the nightly one (no label)
# also goes to monthly/<folder>/. The bucket's rules (ops/r2-rules.mjs) lock daily/ and monthly/ against deletion and
# delete old copies, the same rules for every client.
# Needs: pg_dump/pg_restore 17 (PG_DUMP, PG_RESTORE), gpg, the aws CLI, and BACKUP_PASSPHRASE, AWS_ACCESS_KEY_ID,
# AWS_SECRET_ACCESS_KEY, R2_ENDPOINT, R2_BUCKET. The second copy: OFFSITE_ENDPOINT, OFFSITE_BUCKET,
# OFFSITE_ACCESS_KEY_ID, OFFSITE_SECRET_ACCESS_KEY (and OFFSITE_REGION if the provider needs one), all or none.
# The format is the one supabase/scripts/restore_backup.sh reads.
set -euo pipefail
URL_FILE=${1:?usage: backup.sh <db-url-file> <folder> [label]}; FOLDER=${2:?folder}; LABEL=${3:-}
[[ $FOLDER =~ ^[a-z0-9-]{2,40}$ ]] || { echo "bad folder name: $FOLDER"; exit 2; }
[[ -z $LABEL || $LABEL =~ ^[a-z0-9-]{1,40}$ ]] || { echo "bad label: $LABEL"; exit 2; }
PG_DUMP=${PG_DUMP:-pg_dump}; PG_RESTORE=${PG_RESTORE:-pg_restore}; PSQL=${PSQL:-psql}
err() { echo "${GITHUB_ACTIONS:+::error::}$*" >&2; }
missing=""
for v in BACKUP_PASSPHRASE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY R2_ENDPOINT R2_BUCKET; do [[ -n ${!v:-} ]] || missing="$missing $v"; done
[[ -z $missing ]] || { err "Not set:$missing (GitHub → Settings → Secrets and variables → Actions)"; exit 1; }
# the second copy: all four or none
off_set=0; off_missing=""
for v in OFFSITE_ENDPOINT OFFSITE_BUCKET OFFSITE_ACCESS_KEY_ID OFFSITE_SECRET_ACCESS_KEY; do
  if [[ -n ${!v:-} ]]; then off_set=$((off_set + 1)); else off_missing="$off_missing $v"; fi
done
if [[ $off_set -gt 0 && -n $off_missing ]]; then err "The second copy is half set up; not set:$off_missing"; exit 1; fi
if [[ $off_set == 0 ]]; then echo "${GITHUB_ACTIONS:+::warning::}No second copy: OFFSITE_BUCKET and the other OFFSITE_ secrets are not set (deploy/DEPLOY.md, section 8)."; fi
DB=$(<"$URL_FILE")
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
NOW=${BACKUP_TIME:-now}   # set only by the tests

# a temporary login from the Management API dumps as postgres, like a postgres connection does
role=()
[[ $("$PSQL" "$DB" -XqtAc "select current_user <> 'postgres' and pg_has_role(current_user, 'postgres', 'member')") == t ]] && role=(--role=postgres)

FILE="$FOLDER-$(date -u -d "$NOW" +%Y-%m-%d-%H%M)${LABEL:+-$LABEL}.dump"
"$PG_DUMP" "$DB" "${role[@]}" --format=custom --no-owner --no-privileges \
  --schema=public --schema=app --schema=auth --file="$TMP/$FILE"
# a usable backup: readable, and it has the invoices and the logins
"$PG_RESTORE" --list "$TMP/$FILE" > "$TMP/list.txt"
grep -q 'TABLE DATA public invoices' "$TMP/list.txt" && grep -q 'TABLE DATA auth users' "$TMP/list.txt" \
  || { err "$FOLDER: the dump has no invoices or no logins table"; exit 1; }
echo "Dump: $(du -h "$TMP/$FILE" | cut -f1), $(grep -c 'TABLE DATA' "$TMP/list.txt") tables"

gpg --batch --yes --symmetric --cipher-algo AES256 --pinentry-mode loopback --passphrase-fd 0 \
  --output "$TMP/$FILE.gpg" "$TMP/$FILE" <<< "$BACKUP_PASSPHRASE"

keys=("daily/$FOLDER/$FILE.gpg")
[[ -z $LABEL && $(date -u -d "$NOW" +%d) == 01 ]] && keys+=("monthly/$FOLDER/$FILE.gpg")
for key in "${keys[@]}"; do
  aws s3 cp "$TMP/$FILE.gpg" "s3://$R2_BUCKET/$key" --endpoint-url "$R2_ENDPOINT" --only-show-errors
  echo "Saved $key"
done
if [[ $off_set == 4 ]]; then
  region=${OFFSITE_REGION:-}
  # Backblaze B2 signs with the region in its address (s3.<region>.backblazeb2.com)
  [[ -z $region && $OFFSITE_ENDPOINT =~ s3\.([a-z0-9-]+)\.backblazeb2\.com ]] && region=${BASH_REMATCH[1]}
  for key in "${keys[@]}"; do
    if ! AWS_ACCESS_KEY_ID=$OFFSITE_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY=$OFFSITE_SECRET_ACCESS_KEY AWS_DEFAULT_REGION=${region:-us-east-1} \
         aws s3 cp "$TMP/$FILE.gpg" "s3://$OFFSITE_BUCKET/$key" --endpoint-url "$OFFSITE_ENDPOINT" --only-show-errors; then
      err "$FOLDER: saved in R2, but the second copy failed ($OFFSITE_ENDPOINT, bucket $OFFSITE_BUCKET)"; exit 1
    fi
  done
  echo "Second copy saved in $OFFSITE_BUCKET"
fi
copies=""; [[ $off_set == 4 ]] && copies=" (and the second copy)"
echo "### $FOLDER backup saved: \`${keys[0]}\`$copies" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
