#!/usr/bin/env bash
# Writes control/supabase/functions/assist/schema.ts: the client database's tables and columns, and its read-only
# reports, as QS Intelligence is told them so it can look up a shop's data. Run it on a database with every client
# migration applied (supabase/tests/run.sh does, with --check, so CI fails when a migration changes them).
# Usage: assist/scripts/build-schema.sh <postgres url> [--check]
set -euo pipefail
cd "$(dirname "$0")/../.."
URL=${1:?usage: build-schema.sh <postgres url> [--check]}
OUT=control/supabase/functions/assist/schema.ts
q() { psql "$URL" -XAtq -v ON_ERROR_STOP=1 -c "$1"; }
tables=$(q "select format('  %s: %s,', table_name, to_json(string_agg(column_name || ' ' || case data_type
    when 'timestamp with time zone' then 'time' when 'character varying' then 'text' when 'USER-DEFINED' then udt_name
    when 'ARRAY' then 'array' when 'double precision' then 'numeric' when 'smallint' then 'integer' else data_type end, ', ' order by ordinal_position)))
  from information_schema.columns c where table_schema = 'public'
    and exists (select 1 from information_schema.tables t where t.table_schema = 'public' and t.table_name = c.table_name and t.table_type = 'BASE TABLE')
  group by table_name order by table_name collate \"C\"")
reports=$(q "select format('  %s: %s,', p.proname, to_json(pg_get_function_arguments(p.oid)))
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.provolatile in ('s', 'i') and p.prokind = 'f' and has_function_privilege('authenticated', p.oid, 'execute')
  order by p.proname collate \"C\"")
new=$(cat <<TS
// Made by assist/scripts/build-schema.sh from the client migrations: do not edit by hand.
// The client database's tables (column type) and its read-only reports (arguments), for QS Intelligence's look-ups.

export const TABLES: Record<string, string> = {
$tables
};

export const REPORTS: Record<string, string> = {
$reports
};
TS
)
if [ "${2:-}" = --check ]; then
  [ "$new" = "$(cat "$OUT")" ] || { echo "$OUT is out of date: run assist/scripts/build-schema.sh <url of a migrated database>"; diff <(echo "$new") "$OUT" | head -20; exit 1; }
  echo "QS Intelligence's schema is up to date"
else
  printf '%s\n' "$new" > "$OUT"; echo "wrote $OUT"
fi
