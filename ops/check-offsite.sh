#!/usr/bin/env bash
# Checks that the second (off-site) bucket has a backup too, the same size as the copy from R2.
#
#   ops/check-offsite.sh <key> <local copy of the file>
#
# Without the OFFSITE_ secrets it only warns. Backups saved before the bucket layout changed (<folder>/daily/…)
# were never copied off-site, so they are not checked.
set -euo pipefail
source "$(dirname "$0")/lib-offsite.sh"
KEY=${1:?usage: check-offsite.sh <key> <file>}; FILE=${2:?file}
n=$(offsite_configured)
if [[ $n == 0 ]]; then echo "${GITHUB_ACTIONS:+::warning::}No second copy set up (OFFSITE_ secrets): not checked."; exit 0; fi
case "$KEY" in daily/*|monthly/*) ;; *) echo "$KEY is in the old layout, from before the second copy: not checked."; exit 0;; esac
size=$(offsite_aws s3api head-object --bucket "$OFFSITE_BUCKET" --key "$KEY" --query ContentLength --output text 2>/dev/null) \
  || { echo "${GITHUB_ACTIONS:+::error::}The second copy of $KEY is missing from $OFFSITE_BUCKET" >&2; exit 1; }
local_size=$(stat -c %s "$FILE")
[[ $size == "$local_size" ]] || { echo "${GITHUB_ACTIONS:+::error::}The second copy of $KEY is $size bytes, R2's is $local_size" >&2; exit 1; }
echo "The second copy of $KEY is there ($size bytes, the same as R2's)."
