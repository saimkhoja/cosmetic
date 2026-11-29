#!/usr/bin/env bash
# Times the Excel import on a throwaway database (Docker): 6 x 1000 new items with stock, then 1000 updates) and Add stock (1000 lines); the tables'
# statistics refreshed between batches as the live database does on its own
set -euo pipefail
cd "$(dirname "$0")/../.."
NAME=sim-bench-db; PORT=54339
docker rm -f $NAME >/dev/null 2>&1 || true
docker run -d --name $NAME -e POSTGRES_PASSWORD=postgres -p $PORT:5432 supabase/postgres:15.8.1.060 >/dev/null
export PGPASSWORD=postgres
for i in $(seq 1 60); do psql -h 127.0.0.1 -p $PORT -U postgres -tAc 'select 1' >/dev/null 2>&1 && break; sleep 2; done; sleep 3
U=$(mktemp); printf 'postgresql://postgres:postgres@127.0.0.1:%s/postgres' "$PORT" > $U
ops/migrate.sh "$U" apply | tail -1
psql -h 127.0.0.1 -p $PORT -U postgres -q -f supabase/tests/sim_test.sql >/dev/null 2>&1 || true
P="psql -h 127.0.0.1 -p $PORT -U postgres -qtA"
$P -c "create or replace function public.bench_rows(a int, b int, cost numeric) returns jsonb language sql as \$\$
  select jsonb_agg(jsonb_build_object('row', i, 'name', 'Bench item ' || i, 'category', 'Bench ' || (i % 40), 'carton_cost', 24 * cost, 'per_carton', 24,
    'pc', cost * 1.5, 'ctn', 24 * cost * 1.4, 'open_cartons', 2, 'open_pcs', 3, 'sku', 'BN' || i, 'barcode', (7000000000000 + i)::text)) from generate_series(a, b) i \$\$;
  grant execute on function public.bench_rows(int,int,numeric) to authenticated;"
run() { $P -c "set role authenticated" -c "select t.as('00000000-0000-0000-0000-00000000000a')" -c "do \$\$ declare t0 timestamptz := clock_timestamp(); begin perform $1; raise notice '$2: % ms', round(extract(epoch from clock_timestamp() - t0) * 1000); end \$\$" 2>&1 | grep -o "NOTICE.*"; $P -c "analyze products; analyze product_costs; analyze shop_stock"; }
for i in 0 1 2 3 4 5; do run "public.import_products(public.bench_rows($((i*1000+1)), $((i*1000+1000)), 1), 'bench.xlsx')" "import new 1000, batch $((i+1))"; done

run "public.import_products(public.bench_rows(1, 1000, 1.1), 'bench2.xlsx')" "import update 1000 (new cost + stock)"
run "public.stock_in_shops(array(select id from shops where active limit 1), (select jsonb_agg(jsonb_build_object('product_id', id, 'qty', 5)) from (select id from products where name like 'Bench item %' limit 1000) x), '[]'::jsonb, '', 'bench')" "add stock 1000 lines to a shop"
$P -c "select 'vouchers ' || count(*) from vouchers"
docker rm -f $NAME >/dev/null
