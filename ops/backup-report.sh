#!/usr/bin/env bash
# The end of every Backup run (.github/workflows/backup.yml): tells the monitoring service that a full backup succeeded.
#
# The check there (Healthchecks.io, HEALTHCHECK_URL) expects at least one such ping a day, and emails you when a day
# passes without one. GitHub often starts scheduled runs hours late, and drops a waiting run when a newer one queues,
# so the check counts any run that backed up every client, whenever it ran:
#   - the nightly run, or one started by hand for every client;
#   - a daytime run, when BACKUP_DAYTIME is "all".
# A run that fails pings nothing: GitHub emails you about it at once, and the check warns if the day ends without
# a successful one. A run for some clients only (by hand, or a daytime list) pings nothing either.
#
# Environment (set by the workflow): PING_URL, LISTED and DONE (the client-list and backup jobs' results), ONLY (the
# client asked for by hand), SCHEDULE (the cron line that started the run), DAYTIME (BACKUP_DAYTIME), COUNT, RUN.
set -uo pipefail
DAYTIME_CRON='17 10,15 * * *'
only=$(echo "${ONLY:-}" | tr -d ' ')
daytime=$(echo "${DAYTIME:-}" | tr -d ' ' | tr A-Z a-z)
if [[ -n $only ]]; then
  echo "Run for $only only: not a full backup, the monitoring service is not told."; exit 0
fi
if [[ ${SCHEDULE:-} == "$DAYTIME_CRON" && $daytime != all ]]; then
  echo "Daytime run for some clients only (BACKUP_DAYTIME=${DAYTIME:-}): the monitoring service is not told."; exit 0
fi
if [[ ${LISTED:-} != success || ${DONE:-} != success ]]; then
  echo "${GITHUB_ACTIONS:+::warning::}Not every backup succeeded (client list: ${LISTED:-?}, backups: ${DONE:-?}): the monitoring service is not told. It warns if the day ends without a successful backup."
  exit 0
fi
exec "$(dirname "$0")/ping.sh" "${PING_URL:-}" success "Backup of ${COUNT:-?} databases succeeded. ${RUN:-}"
