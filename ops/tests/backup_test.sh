#!/usr/bin/env bash
# Tests ops/backup.sh against a filled SIM database and a stand-in for R2 and the off-site bucket (moto_server,
# `pip install "moto[server]"`), with the aws CLI and gpg.
# Usage: ops/tests/backup_test.sh <db-url-file>   (supabase/tests/run.sh calls it)
set -euo pipefail
cd "$(dirname "$0")/../.."
URL_FILE=${1:?db url file}
bad() { echo "FAIL: backup: $*"; exit 1; }
ok() { echo "ok - $*"; }
if ! command -v moto_server >/dev/null || ! command -v aws >/dev/null; then
  [[ -n ${CI:-} ]] && bad "moto_server and the aws CLI are needed"
  echo "moto_server or aws CLI not installed: backup tests skipped"; exit 0
fi
T=$(mktemp -d)
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
moto_server -p "$PORT" > "$T/moto.log" 2>&1 & MOTO=$!
trap 'kill $MOTO 2>/dev/null || true; rm -rf "$T"' EXIT
for _ in $(seq 1 50); do curl -s "http://127.0.0.1:$PORT" >/dev/null && break; sleep 0.2; done

export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION=us-east-1 AWS_EC2_METADATA_DISABLED=true
export R2_ENDPOINT=http://127.0.0.1:$PORT R2_BUCKET=r2-test BACKUP_PASSPHRASE='correct horse battery staple'
s3() { aws --endpoint-url "$R2_ENDPOINT" "$@"; }
s3 s3 mb s3://r2-test >/dev/null; s3 s3 mb s3://offsite-test >/dev/null
keys() { s3 s3 ls "s3://$1/" --recursive | awk '{print $4}' | sort; }
offsite() { env OFFSITE_ENDPOINT="$R2_ENDPOINT" OFFSITE_BUCKET=offsite-test OFFSITE_ACCESS_KEY_ID=test OFFSITE_SECRET_ACCESS_KEY=test "$@"; }
decrypt() { gpg --quiet --batch --pinentry-mode loopback --passphrase-fd 0 --decrypt --output "$2" "$1" <<< "$BACKUP_PASSPHRASE"; }

# a nightly backup: daily/<folder>/, nothing in monthly/ except on the 1st
out=$(BACKUP_TIME='2026-11-14 01:17' ops/backup.sh "$URL_FILE" client9 2>&1) || bad "nightly: $out"
grep -q 'No second copy' <<< "$out" || bad "no warning without a second copy: $out"
[[ $(keys r2-test) == 'daily/client9/client9-2026-11-14-0117.dump.gpg' ]] || bad "keys: $(keys r2-test)"
s3 s3 cp s3://r2-test/daily/client9/client9-2026-11-14-0117.dump.gpg "$T/a.gpg" --only-show-errors
decrypt "$T/a.gpg" "$T/a.dump" && pg_restore --list "$T/a.dump" | grep -q 'TABLE DATA public invoices' || bad "the file does not open"
ok "a nightly backup goes to daily/<folder>/ and opens with the passphrase; without a second copy it warns"

# the 1st of the month, with a second copy: daily/ and monthly/, in both buckets, the same bytes
out=$(BACKUP_TIME='2026-12-01 01:17' offsite ops/backup.sh "$URL_FILE" client9 2>&1) || bad "1st: $out"
want=$'daily/client9/client9-2026-12-01-0117.dump.gpg\nmonthly/client9/client9-2026-12-01-0117.dump.gpg'
[[ $(keys offsite-test) == "$want" ]] || bad "off-site keys: $(keys offsite-test)"
[[ $(keys r2-test | grep 2026-12-01) == "$want" ]] || bad "R2 keys: $(keys r2-test)"
s3 s3 cp s3://offsite-test/monthly/client9/client9-2026-12-01-0117.dump.gpg "$T/b.gpg" --only-show-errors
s3 s3 cp s3://r2-test/monthly/client9/client9-2026-12-01-0117.dump.gpg "$T/c.gpg" --only-show-errors
cmp -s "$T/b.gpg" "$T/c.gpg" || bad "the two copies differ"
ok "on the 1st it also goes to monthly/<folder>/, and the second bucket gets the same files"

# a backup with a label (before an update) is never the monthly one
out=$(BACKUP_TIME='2026-12-01 09:30' ops/backup.sh "$URL_FILE" client9 before-update 2>&1) || bad "label: $out"
[[ $(keys r2-test | grep -c monthly/) == 1 ]] || bad "a labelled backup went to monthly/"
keys r2-test | grep -q '^daily/client9/client9-2026-12-01-0930-before-update.dump.gpg$' || bad "labelled key: $(keys r2-test)"
ok "a labelled backup goes to daily/ only"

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
[[ $(ops/find-backup.sh client9) == daily/client9/client9-2026-12-01-0930-before-update.dump.gpg ]] || bad "newest: $(ops/find-backup.sh client9)"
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

# bad names, missing secrets
if ops/backup.sh "$URL_FILE" '../x' >/dev/null 2>&1; then bad "bad folder accepted"; fi
if out=$(env -u R2_BUCKET ops/backup.sh "$URL_FILE" client9 2>&1); then bad "ran without R2_BUCKET"; fi
grep -q 'Not set: R2_BUCKET' <<< "$out" || bad "message: $out"
ok "bad folder names and missing secrets are refused"
echo "backup.sh: all tests passed"
