#!/usr/bin/env bash
# Tells a monitoring service (Healthchecks.io, or anything that takes the same pings) that a job ran, so it can warn
# you when it did NOT: a job that never starts (GitHub paused the schedule, Actions is down) sends nothing, and the
# service emails you once the expected ping is late. Used by backup.yml and restore-test.yml.
#
#   ops/ping.sh <ping-url> success|fail [message]
#
# success pings <url>, fail pings <url>/fail; the message goes along as the body (shown in the check's log).
# An empty URL only warns (monitoring not set up). A ping that cannot get through also only warns: the service
# then sees no ping and warns you itself.
set -uo pipefail
URL=${1-}; STATUS=${2:?usage: ping.sh <ping-url> success|fail [message]}; MSG=${3:-}
warn() { echo "${GITHUB_ACTIONS:+::warning::}$*"; }
[[ $STATUS == success || $STATUS == fail ]] || { echo "status must be success or fail"; exit 2; }
if [[ -z $URL ]]; then warn "No monitoring ping URL set (HEALTHCHECK_URL secret): nobody is told if this job stops running."; exit 0; fi
# https only (the tests use a local http server)
[[ $URL =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/[A-Za-z0-9/._~-]*$ || $URL =~ ^http://127\.0\.0\.1:[0-9]+/[A-Za-z0-9/._~-]*$ ]] \
  || { echo "${GITHUB_ACTIONS:+::error::}The ping URL is not an https:// address"; exit 2; }
URL=${URL%/}; [[ $STATUS == fail ]] && URL="$URL/fail"
if curl -fsS -m 15 --retry 3 --retry-delay "${PING_RETRY_DELAY:-5}" --retry-all-errors -o /dev/null --data-raw "${MSG:0:10000}" "$URL"; then
  echo "Monitoring told: $STATUS"
else
  warn "Could not reach the monitoring service; it will report this run as missing."
fi
exit 0
