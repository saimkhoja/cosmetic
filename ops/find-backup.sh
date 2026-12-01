#!/usr/bin/env bash
# Prints the key of a client's newest backup in the bucket, or fails if there is none.
#
#   ops/find-backup.sh <folder> [ending]     e.g. ops/find-backup.sh client2 -before-zero-stock
#
# Without an ending: the newest backup of any kind. Looks in daily/<folder>/ and, for backups saved before the
# bucket layout changed (until the old rule deletes them), <folder>/daily/. The newest is the latest date in the name.
# Needs the aws CLI, R2_ENDPOINT, R2_BUCKET and the R2 keys (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY).
set -euo pipefail
FOLDER=${1:?usage: find-backup.sh <folder> [ending]}; ENDING=${2:-}
[[ $FOLDER =~ ^[a-z0-9-]{2,40}$ ]] || { echo "bad folder name: $FOLDER" >&2; exit 2; }
[[ -z $ENDING || $ENDING =~ ^-[a-z0-9-]{1,40}$ ]] || { echo "bad ending: $ENDING" >&2; exit 2; }
{
  for prefix in "daily/$FOLDER/" "$FOLDER/daily/"; do
    aws s3 ls "s3://$R2_BUCKET/$prefix" --endpoint-url "$R2_ENDPOINT" 2>/dev/null | awk -v p="$prefix" '{print $4 "\t" p $4}' || true
  done
} | grep -E "^$FOLDER-[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}(-[a-z0-9-]+)?\.dump\.gpg	" \
  | { if [[ -n $ENDING ]]; then grep -F -- "$ENDING.dump.gpg	"; else cat; fi; } \
  | sort | tail -1 | cut -f2 | grep . || { echo "No ${ENDING:+$ENDING }backup found for $FOLDER" >&2; exit 1; }
