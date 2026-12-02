#!/usr/bin/env bash
# Tests ops/backup.sh against a filled SIM database and a stand-in for R2 and the off-site bucket (moto_server,
# `pip install "moto[server]"`), with the aws CLI and gpg.
# Usage: ops/tests/backup_test.sh <db-url-file>   (supabase/tests/run.sh calls it)
set -euo pipefail
cd "$(dirname "$0")/../.."
URL_FILE=${1:?db url file}
bad() { echo "FAIL: backup: $*"; exit 1; }
ok() { echo "ok - $*"; }
source ops/tests/lib-s3.sh
s3_available || { echo "moto_server or aws CLI not installed: backup tests skipped"; exit 0; }
T=$(mktemp -d)
start_s3 "$T"
trap 'kill $MOTO_PID 2>/dev/null || true; rm -rf "$T"' EXIT
export R2_BUCKET=r2-test BACKUP_PASSPHRASE='correct horse battery staple'
export BACKUP_KEYS_DIR=$T/no-keys   # the passphrase, as before keys; the key tests below use their own folder
s3() { aws --endpoint-url "$R2_ENDPOINT" "$@"; }
s3 s3 mb s3://r2-test >/dev/null; s3 s3 mb s3://offsite-test >/dev/null
keys() { s3 s3 ls "s3://$1/" --recursive | awk '{print $4}' | sort; }
offsite() { env OFFSITE_ENDPOINT="$R2_ENDPOINT" OFFSITE_BUCKET=offsite-test OFFSITE_ACCESS_KEY_ID=test OFFSITE_SECRET_ACCESS_KEY=test "$@"; }
decrypt() { gpg --quiet --batch --pinentry-mode loopback --passphrase-fd 0 --decrypt --output "$2" "$1" <<< "$BACKUP_PASSPHRASE"; }

# a nightly backup: daily/<folder>/; the month's first regular backup is also its monthly copy
out=$(BACKUP_TIME='2026-11-14 01:17' ops/backup.sh "$URL_FILE" client9 2>&1) || bad "nightly: $out"
grep -q 'No second copy' <<< "$out" || bad "no warning without a second copy: $out"
[[ $(keys r2-test) == $'daily/client9/client9-2026-11-14-0117.dump.gpg\nmonthly/client9/client9-2026-11-14-0117.dump.gpg' ]] || bad "keys: $(keys r2-test)"
s3 s3 cp s3://r2-test/daily/client9/client9-2026-11-14-0117.dump.gpg "$T/a.gpg" --only-show-errors
decrypt "$T/a.gpg" "$T/a.dump" && pg_restore --list "$T/a.dump" > "$T/a.list" && grep -q "TABLE DATA public invoices" "$T/a.list" || bad "the file does not open"
ok "a nightly backup goes to daily/<folder>/ and opens with the passphrase; without a second copy it warns"
out=$(BACKUP_TIME='2026-11-15 01:17' ops/backup.sh "$URL_FILE" client9 2>&1) || bad "second nightly: $out"
[[ $(keys r2-test | grep -c '^monthly/client9/client9-2026-11-') == 1 ]] || bad "a second monthly copy in November: $(keys r2-test)"
ok "the month's first backup becomes its monthly copy (here the 14th, so a late or missed 1st does not matter); later ones do not"

# a new month, with a second copy: daily/ and monthly/, in both buckets, the same bytes
out=$(BACKUP_TIME='2026-12-01 01:17' offsite ops/backup.sh "$URL_FILE" client9 2>&1) || bad "1st: $out"
want=$'daily/client9/client9-2026-12-01-0117.dump.gpg\nmonthly/client9/client9-2026-12-01-0117.dump.gpg'
[[ $(keys offsite-test) == "$want" ]] || bad "off-site keys: $(keys offsite-test)"
[[ $(keys r2-test | grep 2026-12-01) == "$want" ]] || bad "R2 keys: $(keys r2-test)"
s3 s3 cp s3://offsite-test/monthly/client9/client9-2026-12-01-0117.dump.gpg "$T/b.gpg" --only-show-errors
s3 s3 cp s3://r2-test/monthly/client9/client9-2026-12-01-0117.dump.gpg "$T/c.gpg" --only-show-errors
cmp -s "$T/b.gpg" "$T/c.gpg" || bad "the two copies differ"
ok "a new month's first backup also goes to monthly/<folder>/, and the second bucket gets the same files"

# a backup taken before a change is never the monthly one; nor a daytime one once the month has its copy
out=$(BACKUP_TIME='2026-12-01 09:30' ops/backup.sh "$URL_FILE" client9 before-update 2>&1) || bad "label: $out"
[[ $(keys r2-test | grep -c monthly/) == 2 ]] || bad "a labelled backup went to monthly/: $(keys r2-test)"
keys r2-test | grep -q '^daily/client9/client9-2026-12-01-0930-before-update.dump.gpg$' || bad "labelled key: $(keys r2-test)"
out=$(BACKUP_TIME='2026-12-01 10:17' ops/backup.sh "$URL_FILE" client9 day 2>&1) || bad "daytime: $out"
keys r2-test | grep -q '^daily/client9/client9-2026-12-01-1017-day.dump.gpg$' || bad "daytime key: $(keys r2-test)"
[[ $(keys r2-test | grep -c monthly/) == 2 ]] || bad "a second monthly copy in December: $(keys r2-test)"
# a month whose nightly runs were all late or dropped: its first daytime backup is the monthly copy (another client)
out=$(BACKUP_TIME='2027-01-02 15:17' ops/backup.sh "$URL_FILE" client7 day 2>&1) || bad "January daytime: $out"
out=$(BACKUP_TIME='2027-01-02 22:40' ops/backup.sh "$URL_FILE" client7 before-zero-stock 2>&1) || bad "January label: $out"
out=$(BACKUP_TIME='2027-01-03 01:17' ops/backup.sh "$URL_FILE" client7 2>&1) || bad "January nightly: $out"
[[ $(keys r2-test | grep '^monthly/client7/') == 'monthly/client7/client7-2027-01-02-1517-day.dump.gpg' ]] || bad "January monthly: $(keys r2-test | grep client7)"
ok "a backup before a change never becomes the monthly copy; a daytime one does when the month has none yet"

# a half set up second copy stops before dumping; a failing second copy fails the job after R2 has its copy
n=$(keys r2-test | wc -l)
if out=$(OFFSITE_BUCKET=x ops/backup.sh "$URL_FILE" client9 2>&1); then bad "ran half set up"; fi
grep -q 'half set up; not set: OFFSITE_ENDPOINT OFFSITE_ACCESS_KEY_ID OFFSITE_SECRET_ACCESS_KEY' <<< "$out" || bad "message: $out"
[[ $(keys r2-test | wc -l) == "$n" ]] || bad "a refused run uploaded something"
if out=$(BACKUP_TIME='2026-11-20 01:17' offsite env OFFSITE_BUCKET=no-such-bucket ops/backup.sh "$URL_FILE" client9 2>&1); then bad "a failed second copy passed"; fi
grep -q 'saved in R2, but the second copy failed' <<< "$out" || bad "message: $out"
keys r2-test | grep -q 'daily/client9/client9-2026-11-20-0117.dump.gpg' || bad "R2 copy missing after the second copy failed"
ok "a half set up second copy is refused; a failing one fails the job, with the R2 copy kept"

# finding the newest backup: in daily/<folder>/ and the old layout <folder>/daily/, by the date in the name
[[ $(ops/find-backup.sh client9) == daily/client9/client9-2026-12-01-1017-day.dump.gpg ]] || bad "newest: $(ops/find-backup.sh client9)"
s3 s3 cp "$T/a.gpg" s3://r2-test/client9/daily/client9-2026-12-02-1928-before-zero-stock.dump.gpg --only-show-errors
s3 s3 cp "$T/a.gpg" s3://r2-test/daily/client9/client9-2026-11-30-1000-before-zero-stock.dump.gpg --only-show-errors
s3 s3 cp "$T/a.gpg" s3://r2-test/daily/client99/client99-2026-12-09-1000.dump.gpg --only-show-errors
[[ $(ops/find-backup.sh client9) == client9/daily/client9-2026-12-02-1928-before-zero-stock.dump.gpg ]] || bad "old layout: $(ops/find-backup.sh client9)"
s3 s3 rm s3://r2-test/client9/daily/client9-2026-12-02-1928-before-zero-stock.dump.gpg --only-show-errors
[[ $(ops/find-backup.sh client9 -before-zero-stock) == daily/client9/client9-2026-11-30-1000-before-zero-stock.dump.gpg ]] || bad "ending"
if out=$(ops/find-backup.sh client8 2>&1); then bad "found a backup of a client with none: $out"; fi
grep -q 'No backup found for client8' <<< "$out" || bad "message: $out"
if ops/find-backup.sh client9 -before-nothing >/dev/null 2>&1; then bad "found a missing ending"; fi
ok "find-backup.sh finds the newest backup (of a kind) in both layouts, and only that client's"

# the restore test's check of the second copy: there and the same size; missing; old layout; not set up
K=daily/client9/client9-2026-12-01-0117.dump.gpg
s3 s3 cp "s3://r2-test/$K" "$T/k.gpg" --only-show-errors
offsite ops/check-offsite.sh "$K" "$T/k.gpg" | grep -q 'is there' || bad "check-offsite: present"
if out=$(offsite ops/check-offsite.sh daily/client9/client9-2026-11-14-0117.dump.gpg "$T/a.gpg" 2>&1); then bad "a missing second copy passed"; fi
grep -q 'missing from offsite-test' <<< "$out" || bad "message: $out"
echo short > "$T/short"
if offsite ops/check-offsite.sh "$K" "$T/short" >/dev/null 2>&1; then bad "a second copy of another size passed"; fi
offsite ops/check-offsite.sh client9/daily/client9-2026-11-01-0117.dump.gpg "$T/a.gpg" | grep -q 'old layout' || bad "old layout"
ops/check-offsite.sh "$K" "$T/k.gpg" | grep -q 'No second copy set up' || bad "not set up"
ok "check-offsite.sh finds the second copy, and fails when it is missing or of another size"

# keys: made with backup-key.sh; every backup is encrypted to the keys in the folder (+ the client's own)
K=$T/keys; mkdir "$T/priv"
( cd "$T/priv" && BACKUP_KEYS_DIR=$K NEW_KEY_PASSPHRASE='owner key passphrase' "$OLDPWD/ops/backup-key.sh" owner >/dev/null \
  && BACKUP_KEYS_DIR=$K "$OLDPWD/ops/backup-key.sh" ci --ci >/dev/null \
  && BACKUP_KEYS_DIR=$K NEW_KEY_PASSPHRASE='client nine passphrase' "$OLDPWD/ops/backup-key.sh" client9 --client >/dev/null ) || bad "backup-key.sh"
[[ -f $K/owner.asc && -f $K/ci.asc && -f $K/clients/client9.asc ]] || bad "public keys: $(find "$K")"
! grep -rq 'PRIVATE KEY' "$K" && grep -q 'PRIVATE KEY' "$T/priv/owner-PRIVATE.asc" || bad "private halves in the wrong place"
[[ $(stat -c %a "$T/priv/owner-PRIVATE.asc") == 600 ]] || bad "private key file readable by others"
if (cd "$T/priv" && BACKUP_KEYS_DIR=$K NEW_KEY_PASSPHRASE='owner key passphrase' "$OLDPWD/ops/backup-key.sh" owner >/dev/null 2>&1); then bad "a key was overwritten"; fi
if (cd "$T/priv" && BACKUP_KEYS_DIR=$K NEW_KEY_PASSPHRASE='short' "$OLDPWD/ops/backup-key.sh" other >/dev/null 2>&1); then bad "a short passphrase was accepted"; fi
ok "backup-key.sh makes key pairs: public half in the keys folder, private half (mode 600) outside it, never overwritten"

out=$(BACKUP_KEYS_DIR=$K BACKUP_TIME='2026-11-21 01:17' env -u BACKUP_PASSPHRASE ops/backup.sh "$URL_FILE" client9 2>&1) || bad "keys: $out"
grep -q 'Encrypted to 3 key(s): ci,owner,client9' <<< "$out" || bad "output: $out"
BACKUP_KEYS_DIR=$K BACKUP_TIME='2026-11-21 01:17' env -u BACKUP_PASSPHRASE ops/backup.sh "$URL_FILE" client8 >/dev/null 2>&1 || bad "client8"
s3 s3 cp s3://r2-test/daily/client9/client9-2026-11-21-0117.dump.gpg "$T/k9.gpg" --only-show-errors
s3 s3 cp s3://r2-test/daily/client8/client8-2026-11-21-0117.dump.gpg "$T/k8.gpg" --only-show-errors
opens() { rm -f "$T/out.dump"; env -u BACKUP_PASSPHRASE "$@" >/dev/null 2>"$T/err" && pg_restore --list "$T/out.dump" > "$T/out.list" && grep -q 'TABLE DATA public invoices' "$T/out.list"; }
opens BACKUP_KEY_FILE="$T/priv/owner-PRIVATE.asc" BACKUP_PASSPHRASE='owner key passphrase' ops/decrypt.sh "$T/k9.gpg" "$T/out.dump" || bad "owner key: $(cat "$T/err")"
opens BACKUP_KEY="$(cat "$T/priv/ci-PRIVATE.asc")" ops/decrypt.sh "$T/k8.gpg" "$T/out.dump" || bad "CI key: $(cat "$T/err")"
opens BACKUP_KEY_FILE="$T/priv/client9-PRIVATE.asc" BACKUP_PASSPHRASE='client nine passphrase' ops/decrypt.sh "$T/k9.gpg" "$T/out.dump" || bad "client key: $(cat "$T/err")"
ok "a backup is encrypted to every key (no passphrase needed), and the owner's, the CI's and the client's own key each open it"

if opens BACKUP_KEY_FILE="$T/priv/client9-PRIVATE.asc" BACKUP_PASSPHRASE='client nine passphrase' ops/decrypt.sh "$T/k8.gpg" "$T/out.dump"; then bad "client9's key opened client8's backup"; fi
grep -q 'None of the keys given opens' "$T/err" || bad "message: $(cat "$T/err")"
if opens BACKUP_PASSPHRASE="$BACKUP_PASSPHRASE" ops/decrypt.sh "$T/k9.gpg" "$T/out.dump"; then bad "the old passphrase opened a key-encrypted backup"; fi
if opens BACKUP_KEY_FILE="$T/priv/owner-PRIVATE.asc" BACKUP_PASSPHRASE=wrong ops/decrypt.sh "$T/k9.gpg" "$T/out.dump"; then bad "a wrong key passphrase worked"; fi
[[ ! -e $T/out.dump ]] || bad "a failed decrypt left a file"
ok "a client's key does not open another client's backup; the old passphrase, or a wrong key passphrase, opens nothing"

# older passphrase backups still open, through the same script (what restore-on-order and the restore test use)
opens BACKUP_PASSPHRASE="$BACKUP_PASSPHRASE" ops/decrypt.sh "$T/a.gpg" "$T/out.dump" || bad "old backup: $(cat "$T/err")"
# only a client key, no general keys yet: the passphrase or that key opens it
mkdir -p "$T/only-client/clients"; cp "$K/clients/client9.asc" "$T/only-client/clients/"
out=$(BACKUP_KEYS_DIR=$T/only-client BACKUP_TIME='2026-11-22 01:17' ops/backup.sh "$URL_FILE" client9 2>&1) || bad "client key only: $out"
grep -q 'passphrase and the key clients/client9' <<< "$out" || bad "client key only: $out"
s3 s3 cp s3://r2-test/daily/client9/client9-2026-11-22-0117.dump.gpg "$T/c9.gpg" --only-show-errors
opens BACKUP_PASSPHRASE="$BACKUP_PASSPHRASE" ops/decrypt.sh "$T/c9.gpg" "$T/out.dump" || bad "passphrase: $(cat "$T/err")"
opens BACKUP_KEY_FILE="$T/priv/client9-PRIVATE.asc" BACKUP_PASSPHRASE='client nine passphrase' ops/decrypt.sh "$T/c9.gpg" "$T/out.dump" || bad "client key: $(cat "$T/err")"
# what the workflows set: the CI key and the old passphrase together open both kinds
for f in "$T/k9.gpg" "$T/a.gpg"; do
  opens BACKUP_KEY="$(cat "$T/priv/ci-PRIVATE.asc")" BACKUP_PASSPHRASE="$BACKUP_PASSPHRASE" ops/decrypt.sh "$f" "$T/out.dump" || bad "CI key + passphrase on $f: $(cat "$T/err")"
done
ok "older passphrase backups still open, also with the CI key set; with only a client key, the passphrase or that key opens it"

# a private key in the keys folder stops the backup; without keys the passphrase is required
cp "$T/priv/ci-PRIVATE.asc" "$K/oops.asc"
if out=$(BACKUP_KEYS_DIR=$K ops/backup.sh "$URL_FILE" client9 2>&1); then bad "ran with a private key in the folder"; fi
grep -q 'holds a PRIVATE key' <<< "$out" || bad "message: $out"
rm "$K/oops.asc"
if out=$(env -u BACKUP_PASSPHRASE ops/backup.sh "$URL_FILE" client9 2>&1); then bad "ran with no keys and no passphrase"; fi
grep -q 'Not set: BACKUP_PASSPHRASE' <<< "$out" || bad "message: $out"
ok "a private key in the keys folder is refused; with no keys the passphrase is required"

# bad names, missing secrets
if ops/backup.sh "$URL_FILE" '../x' >/dev/null 2>&1; then bad "bad folder accepted"; fi
if out=$(env -u R2_BUCKET ops/backup.sh "$URL_FILE" client9 2>&1); then bad "ran without R2_BUCKET"; fi
grep -q 'Not set: R2_BUCKET' <<< "$out" || bad "message: $out"
ok "bad folder names and missing secrets are refused"
echo "backup.sh: all tests passed"
