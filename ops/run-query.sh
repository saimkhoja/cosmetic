#!/usr/bin/env bash
# Runs one of the read-only queries in supabase/scripts/queries on a client's database and prints the result (and puts
# it in the job summary on GitHub). The query runs in a read-only transaction that is rolled back, so it cannot change
# anything. Only the files in that folder can be run; the optional parameter reaches the query as :'param', quoted.
#   ops/run-query.sh <db-url-file> <query name, without .sql> [parameter]
set -euo pipefail
cd "$(dirname "$0")/.."
URL_FILE=${1:?usage: run-query.sh <db-url-file> <query> [parameter]}
NAME=${2:?name the query}
PARAM=${3:-}
DIR=${QUERY_DIR:-supabase/scripts/queries}
[[ $NAME =~ ^[a-z0-9_]+$ && -f "$DIR/$NAME.sql" ]] || { echo "No query called '$NAME'. There are: $(cd "$DIR" && ls *.sql | sed 's/\.sql$//' | tr '\n' ' ')" >&2; exit 1; }
PSQL=${PSQL:-psql}
DB=$(<"$URL_FILE")
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
cat > "$TMP/run.sql" <<SQL
set client_min_messages = warning;
select current_user <> 'postgres' as need_role, pg_has_role(current_user, 'postgres', 'member') as can_role \gset
\if :need_role
  \if :can_role
    set role postgres;
  \endif
\endif
begin transaction read only;
\i '$(realpath "$DIR/$NAME.sql")'
rollback;
SQL
out=$("$PSQL" "$DB" -X -q -v ON_ERROR_STOP=1 -v param="$PARAM" -f "$TMP/run.sql" 2>&1) && rc=0 || rc=$?
echo "$out"
[[ -n ${GITHUB_STEP_SUMMARY:-} ]] && { echo "### $NAME${PARAM:+ ($PARAM)}"; echo '```'; echo "$out"; echo '```'; } >> "$GITHUB_STEP_SUMMARY"
exit "$rc"
