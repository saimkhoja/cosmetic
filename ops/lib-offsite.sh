# Sourced by ops/backup.sh and ops/check-offsite.sh: the second (off-site) bucket.
# OFFSITE_ENDPOINT, OFFSITE_BUCKET, OFFSITE_ACCESS_KEY_ID, OFFSITE_SECRET_ACCESS_KEY: all or none.
# OFFSITE_REGION only if the provider needs one and it is not in the address (Backblaze B2's is).

# prints "4" when it is set up, "0" when not; stops when only some are set
offsite_configured() {
  local v n=0 missing=""
  for v in OFFSITE_ENDPOINT OFFSITE_BUCKET OFFSITE_ACCESS_KEY_ID OFFSITE_SECRET_ACCESS_KEY; do
    if [[ -n ${!v:-} ]]; then n=$((n + 1)); else missing="$missing $v"; fi
  done
  if [[ $n -gt 0 && -n $missing ]]; then echo "${GITHUB_ACTIONS:+::error::}The second copy is half set up; not set:$missing" >&2; return 1; fi
  echo "$n"
}

# the aws CLI with the off-site bucket's keys
offsite_aws() {
  local region=${OFFSITE_REGION:-}
  [[ -z $region && $OFFSITE_ENDPOINT =~ s3\.([a-z0-9-]+)\.backblazeb2\.com ]] && region=${BASH_REMATCH[1]}
  AWS_ACCESS_KEY_ID=$OFFSITE_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY=$OFFSITE_SECRET_ACCESS_KEY AWS_DEFAULT_REGION=${region:-us-east-1} \
    aws --endpoint-url "$OFFSITE_ENDPOINT" "$@"
}
