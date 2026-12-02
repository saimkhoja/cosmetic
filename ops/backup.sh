#!/usr/bin/env bash
# Dumps one client's database (or, with BACKUP_KIND=control, the control project), checks the dump, encrypts it and uploads it to the backup bucket (and to the second,
# off-site bucket when one is set up). Used by .github/workflows/backup.yml (every night) and migrate.yml (just before
# a database update), zero-stock.yml and restore-on-order.yml (just before they change anything).
#
#   ops/backup.sh <db-url-file> <folder> [label]
#
# Saved as daily/<folder>/<folder>-YYYY-MM-DD-HHMM[-label].dump.gpg. The month's first regular backup (nightly, no
# label, or daytime, label "day"; not one taken before a change) also goes to monthly/<folder>/: whenever GitHub runs
# it, even if the run planned for the 1st starts late or is dropped. The bucket's rules (ops/r2-rules.mjs) lock daily/ and monthly/ against deletion and
# delete old copies, the same rules for every client.
# Encrypted to the public keys in ops/backup-keys/ (see its README.md), or, while there are none, with BACKUP_PASSPHRASE.
# Needs: pg_dump/pg_restore 17 (PG_DUMP, PG_RESTORE), gpg, the aws CLI, and AWS_ACCESS_KEY_ID,
# AWS_SECRET_ACCESS_KEY, R2_ENDPOINT, R2_BUCKET. The second copy: OFFSITE_ENDPOINT, OFFSITE_BUCKET,
# OFFSITE_ACCESS_KEY_ID, OFFSITE_SECRET_ACCESS_KEY (and OFFSITE_REGION if the provider needs one), all or none.
# The format is the one supabase/scripts/restore_backup.sh reads.
set -euo pipefail
URL_FILE=${1:?usage: backup.sh <db-url-file> <folder> [label]}; FOLDER=${2:?folder}; LABEL=${3:-}
[[ $FOLDER =~ ^[a-z0-9-]{2,40}$ ]] || { echo "bad folder name: $FOLDER"; exit 2; }
[[ -z $LABEL || $LABEL =~ ^[a-z0-9-]{1,40}$ ]] || { echo "bad label: $LABEL"; exit 2; }
PG_DUMP=${PG_DUMP:-pg_dump}; PG_RESTORE=${PG_RESTORE:-pg_restore}; PSQL=${PSQL:-psql}
err() { echo "${GITHUB_ACTIONS:+::error::}$*" >&2; }
# who can open the backup: every public key in ops/backup-keys/ (yours, kept offline, and the restore test's), plus
# ops/backup-keys/clients/<folder>.asc for this client's own backups. No keys yet: the passphrase, as before.
KEYS=${BACKUP_KEYS_DIR:-$(cd "$(dirname "$0")" && pwd)/backup-keys}
shopt -s nullglob; all_keys=("$KEYS"/*.asc); shopt -u nullglob
recipients=("${all_keys[@]}"); [[ -f $KEYS/clients/$FOLDER.asc ]] && recipients+=("$KEYS/clients/$FOLDER.asc")
for k in "${recipients[@]}"; do
  if grep -q 'PRIVATE KEY' "$k"; then err "$k holds a PRIVATE key: it must never be in the repository. Remove it (and treat it as leaked)."; exit 1; fi
done
needed=(AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY R2_ENDPOINT R2_BUCKET); [[ ${#all_keys[@]} == 0 ]] && needed+=(BACKUP_PASSPHRASE)
missing=""
for v in "${needed[@]}"; do [[ -n ${!v:-} ]] || missing="$missing $v"; done
[[ -z $missing ]] || { err "Not set:$missing (GitHub → Settings → Secrets and variables → Actions)"; exit 1; }
source "$(dirname "$0")/lib-offsite.sh"
off_set=$(offsite_configured)   # the second copy: all four OFFSITE_ secrets or none
if [[ $off_set == 0 ]]; then echo "${GITHUB_ACTIONS:+::warning::}No second copy: OFFSITE_BUCKET and the other OFFSITE_ secrets are not set (deploy/DEPLOY.md, section 8)."; fi
DB=$(<"$URL_FILE")
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
NOW=${BACKUP_TIME:-now}   # set only by the tests
KIND=${BACKUP_KIND:-client}   # "control": the control project (the list of clients), not a client's database
[[ $KIND == client || $KIND == control ]] || { err "BACKUP_KIND must be client or control"; exit 2; }

# a temporary login from the Management API dumps as postgres, like a postgres connection does
role=()
[[ $("$PSQL" "$DB" -XqtAc "select current_user <> 'postgres' and pg_has_role(current_user, 'postgres', 'member')") == t ]] && role=(--role=postgres)

FILE="$FOLDER-$(date -u -d "$NOW" +%Y-%m-%d-%H%M)${LABEL:+-$LABEL}.dump"
if [[ $KIND == control ]]; then schemas=(--schema=public); else schemas=(--schema=public --schema=app --schema=auth); fi
"$PG_DUMP" "$DB" "${role[@]}" --format=custom --no-owner --no-privileges "${schemas[@]}" --file="$TMP/$FILE"
# a usable backup: readable, and it has the invoices and the logins (the control project: the list of clients)
"$PG_RESTORE" --list "$TMP/$FILE" > "$TMP/list.txt"
if [[ $KIND == control ]]; then
  grep -q 'TABLE DATA public tenants' "$TMP/list.txt" || { err "$FOLDER: the dump has no tenants table: is this the control project?"; exit 1; }
else
  grep -q 'TABLE DATA public invoices' "$TMP/list.txt" && grep -q 'TABLE DATA auth users' "$TMP/list.txt" \
    || { err "$FOLDER: the dump has no invoices or no logins table"; exit 1; }
fi
echo "Dump: $(du -h "$TMP/$FILE" | cut -f1), $(grep -c 'TABLE DATA' "$TMP/list.txt") tables"

mkdir -m 700 "$TMP/gnupg"
g=(gpg --homedir "$TMP/gnupg" --batch --yes --trust-model always --cipher-algo AES256 --output "$TMP/$FILE.gpg")
for k in "${recipients[@]}"; do g+=(--recipient-file "$k"); done
if [[ ${#all_keys[@]} -gt 0 ]]; then
  "${g[@]}" --encrypt "$TMP/$FILE" 2>"$TMP/gpg.err" || { err "$FOLDER: cannot encrypt to the keys in ops/backup-keys: $(head -c 300 "$TMP/gpg.err")"; exit 1; }
  echo "Encrypted to ${#recipients[@]} key(s): $(for k in "${recipients[@]}"; do basename "$k" .asc; done | paste -sd, -)"
elif [[ ${#recipients[@]} -gt 0 ]]; then
  # only this client's key: it, or the passphrase, opens the backup
  "${g[@]}" --pinentry-mode loopback --passphrase-fd 0 --symmetric --encrypt "$TMP/$FILE" <<< "$BACKUP_PASSPHRASE" 2>"$TMP/gpg.err" \
    || { err "$FOLDER: cannot encrypt: $(head -c 300 "$TMP/gpg.err")"; exit 1; }
  echo "Encrypted with the passphrase and the key clients/$FOLDER"
else
  "${g[@]}" --pinentry-mode loopback --passphrase-fd 0 --symmetric "$TMP/$FILE" <<< "$BACKUP_PASSPHRASE"
  echo "Encrypted with the passphrase (no keys in ops/backup-keys yet)"
fi

keys=("daily/$FOLDER/$FILE.gpg")
if [[ -z $LABEL || $LABEL == day ]]; then
  # no monthly copy for this month yet (listing this month's names in monthly/<folder>/): this one becomes it.
  # If the listing itself fails, the month gets one copy too many, never one too few.
  month_prefix="monthly/$FOLDER/$FOLDER-$(date -u -d "$NOW" +%Y-%m)-"
  have=$(aws s3 ls "s3://$R2_BUCKET/$month_prefix" --endpoint-url "$R2_ENDPOINT" 2>/dev/null || true)
  [[ -z $have ]] && keys+=("monthly/$FOLDER/$FILE.gpg")
fi
for key in "${keys[@]}"; do
  aws s3 cp "$TMP/$FILE.gpg" "s3://$R2_BUCKET/$key" --endpoint-url "$R2_ENDPOINT" --only-show-errors
  echo "Saved $key"
done
if [[ $off_set == 4 ]]; then
  for key in "${keys[@]}"; do
    if ! offsite_aws s3 cp "$TMP/$FILE.gpg" "s3://$OFFSITE_BUCKET/$key" --only-show-errors; then
      err "$FOLDER: saved in R2, but the second copy failed ($OFFSITE_ENDPOINT, bucket $OFFSITE_BUCKET)"; exit 1
    fi
  done
  echo "Second copy saved in $OFFSITE_BUCKET"
fi
copies=""; [[ $off_set == 4 ]] && copies=" (and the second copy)"
echo "### $FOLDER backup saved: \`${keys[0]}\`$copies" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
