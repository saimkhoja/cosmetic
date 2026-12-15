#!/usr/bin/env bash
# ops/run-query.sh: a query of the folder runs with its parameter; one that writes is refused and changes nothing;
# a name outside the folder is refused.
#   ops/tests/query_test.sh <db-url-file>
set -euo pipefail
cd "$(dirname "$0")/../.."
URL_FILE=${1:?usage: query_test.sh <db-url-file>}
out=$(ops/run-query.sh "$URL_FILE" supplier_balance "Beauty")
echo "$out" | grep -q 'B. WE OWE (Cr - Dr)' && echo "$out" | grep -q 'Beauty Import SARL' && ! echo "$out" | grep -q 'Old Supplier' \
  || { echo "FAIL: supplier_balance: $out"; exit 1; }
echo "ok - a read-only query runs on a client's database, with its parameter"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
echo "update settings set company = company where id = 1; select 'wrote';" > "$T/writes.sql"
if out=$(QUERY_DIR="$T" ops/run-query.sh "$URL_FILE" writes 2>&1); then echo "FAIL: a write was not refused: $out"; exit 1; fi
echo "$out" | grep -q 'read-only transaction' || { echo "FAIL: writes: $out"; exit 1; }
echo "ok - a query that writes is refused: it runs read only"
if ops/run-query.sh "$URL_FILE" '../migrations/x' >/dev/null 2>&1; then echo "FAIL: a name outside the folder ran"; exit 1; fi
echo "ok - only the queries of the folder can be run"
