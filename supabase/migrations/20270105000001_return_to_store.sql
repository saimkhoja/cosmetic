-- QuickSales: with a central store, the Admin decides where goods sent back by a shop go.
-- - decide_return takes a fourth choice, "store": into the central store (its stock and its stock account), as the
--   warehouse's Receive return does. It is refused when there is no central store (features.no_warehouse).
-- - With a central store the Admin can now also send a shop's return back to the supplier, to another shop, or throw it
--   away, as without one. The warehouse still receives returns into the store.
-- - receive_return marks the return as gone into the store (outcome 'store'), as decide_return does.
-- Already running QuickSales? Run this file once, after 20270104000001_decimal_deliveries.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'delivery_items' and column_name = 'received_qty' and data_type = 'numeric') then
    raise exception 'Run supabase/migrations/20270104000001_decimal_deliveries.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

create or replace function public.decide_return(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); x public.shop_returns; dest text := coalesce(p->>'outcome', ''); note text := btrim(coalesce(p->>'note',''));
  sent int; got int; vgot numeric; vshort numeric; bad text; from_shop text; sup public.suppliers; sh public.shops; rid uuid; rno text; what text;
begin
  select * into x from shop_returns where id = (p->>'id')::uuid for update;
  if not found then raise exception 'Return not found'; end if;
  if x.status <> 'pending' then raise exception 'Return % was already %', x.no, x.status; end if;
  if dest not in ('store','supplier','shop','writeoff') then raise exception 'Choose where the goods go: into the central store, back to the supplier, to another shop, or thrown away'; end if;
  if dest = 'store' and app.feature('no_warehouse') then raise exception 'There is no central store: choose back to the supplier, to another shop, or thrown away'; end if;
  select name into from_shop from shops where id = x.shop_id;
  if dest = 'supplier' then
    select * into sup from suppliers where id = (p->>'supplier_id')::uuid and active;
    if not found then raise exception 'Choose the supplier'; end if;
  elsif dest = 'shop' then
    select * into sh from shops where id = (p->>'shop_id')::uuid and active;
    if not found then raise exception 'Choose the shop'; end if;
    if sh.id = x.shop_id then raise exception 'The goods came from %; choose another shop, or cancel the return to put them back', sh.name; end if;
  end if;

  -- what came back
  if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p->'lines') = 'array' then p->'lines' else '[]' end) e
             where coalesce(e->>'qty','') !~ '^\d{1,7}$') then
    raise exception 'Quantities must be whole numbers';
  end if;
  update return_items i set received_qty = coalesce((select (e->>'qty')::int from jsonb_array_elements(case when jsonb_typeof(p->'lines') = 'array' then p->'lines' else '[]' end) e
      where (e->>'product_id')::uuid = i.product_id limit 1), i.qty)
    where i.return_id = x.id;
  select string_agg(pr.name, ', ') into bad from return_items i join products pr on pr.id = i.product_id where i.return_id = x.id and i.received_qty > i.qty;
  if bad is not null then raise exception 'You cannot receive more than was sent: %', bad; end if;
  select sum(qty), sum(received_qty), sum(received_qty * cost_usd), sum((qty - received_qty) * cost_usd) into sent, got, vgot, vshort from return_items where return_id = x.id;
  if got < sent and length(note) < 4 then raise exception 'Some items came back short. Write a short note saying what happened'; end if;
  if got = 0 and dest <> 'writeoff' then raise exception 'Nothing came back: enter what came back, or choose thrown away'; end if;

  if dest = 'supplier' then
    rno := 'RTS-' || lpad(nextval('supplier_return_seq')::text, 4, '0');
    insert into supplier_returns (no, supplier_id, kind, reason, note, created_by_name, from_return_id)
      values (rno, sup.id, 'return', left(x.reason, 60), left(format('From %s, %s', x.no, from_shop) || coalesce(', ' || nullif(note, ''), ''), 160), u.name, x.id)
      returning id into rid;
    insert into supplier_return_items (return_id, product_id, qty, cost_usd)
      select rid, i.product_id, i.received_qty, i.cost_usd from return_items i where i.return_id = x.id and i.received_qty > 0;
    update supplier_returns set value_usd = v.v, amount_usd = v.v
      from (select round(coalesce(sum(qty * cost_usd), 0), 2) v from supplier_return_items where return_id = rid) v where id = rid;
    perform app.post_supplier_return(rid, u.name);
    what := format('back to %s as %s', sup.name, rno);
  elsif dest = 'store' then
    update products pr set wh_qty = pr.wh_qty + i.received_qty, updated_at = now() from return_items i where i.return_id = x.id and pr.id = i.product_id and i.received_qty > 0;
    what := 'into the central store';
  elsif dest = 'shop' then
    insert into shop_stock (shop_id, product_id, qty)
      select sh.id, i.product_id, i.received_qty from return_items i where i.return_id = x.id and i.received_qty > 0
      on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
    what := 'into ' || sh.name;
  else
    what := 'thrown away';
  end if;

  update shop_returns set status = 'received', received_at = now(), received_by_name = u.name, received_note = nullif(note, ''),
    outcome = dest, to_shop_id = sh.id, supplier_return_id = rid where id = x.id;
  -- goods in transit cleared: the other shop's stock, or a loss; a return to supplier clears them with its debit note
  perform app.post('return', current_date, left(format('%s from %s: %s%s', x.no, from_shop, what, coalesce(', ' || nullif(note, ''), '')), 200), x.no, 'return_in', x.id,
    jsonb_build_array(
      jsonb_build_object('account', case when dest = 'shop' then app.shop_acc('INV_SHOP', sh.id) end, 'code', case when dest = 'writeoff' then 'STOCK_ADJ' when dest = 'store' then 'INV_STORE' end,
        'side', 'Dr', 'amount', case when dest = 'supplier' then 0 else round(vgot, 2) end, 'memo', case when dest = 'writeoff' then 'Thrown away, return ' || x.no end),
      jsonb_build_object('code', 'STOCK_ADJ', 'side', 'Dr', 'amount', round(vshort, 2), 'memo', 'Short on return ' || x.no),
      jsonb_build_object('code', 'TRANSIT', 'side', 'Cr', 'amount', case when dest = 'supplier' then 0 else round(vgot, 2) end + round(vshort, 2))), u.name);
  perform app.log(u, format('Return %s from %s: %s of %s units %s%s', x.no, from_shop, got, sent, what, coalesce(', ' || nullif(note, ''), '')));
  return jsonb_build_object('sent', sent, 'received', got, 'supplier_return', rno);
end $$;

create or replace function public.receive_return(p_id uuid, p_lines jsonb, p_note text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','whop'); x public.shop_returns; sent int; got int; vgot numeric; vshort numeric; bad text; note text := btrim(coalesce(p_note,''));
begin
  select * into x from shop_returns where id = p_id for update;
  if not found then raise exception 'Return not found'; end if;
  if x.status <> 'pending' then raise exception 'Return % was already %', x.no, x.status; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_lines,'[]')) e where coalesce(e->>'qty','') !~ '^\d{1,7}$') then raise exception 'Quantities must be whole numbers'; end if;
  update return_items i set received_qty = coalesce((select (e->>'qty')::int from jsonb_array_elements(p_lines) e where (e->>'product_id')::uuid = i.product_id), i.qty)
    where i.return_id = p_id;
  select string_agg(pr.name, ', ') into bad from return_items i join products pr on pr.id = i.product_id where i.return_id = p_id and i.received_qty > i.qty;
  if bad is not null then raise exception 'You cannot receive more than was sent: %', bad; end if;
  select sum(qty), sum(received_qty), sum(received_qty * cost_usd), sum((qty - received_qty) * cost_usd) into sent, got, vgot, vshort from return_items where return_id = p_id;
  if got < sent and length(note) < 4 then raise exception 'Some items arrived short. Write a short note saying what happened'; end if;
  update products pr set wh_qty = pr.wh_qty + i.received_qty, updated_at = now() from return_items i where i.return_id = p_id and pr.id = i.product_id;
  update shop_returns set status = 'received', received_at = now(), received_by_name = u.name, received_note = nullif(note, ''), outcome = 'store' where id = p_id;
  perform app.post('return', current_date, x.no || ' received in the central store' || coalesce(', ' || nullif(note, ''), ''), x.no, 'return_in', p_id,
    jsonb_build_array(jsonb_build_object('code', 'INV_STORE', 'side', 'Dr', 'amount', round(vgot, 2)),
                      jsonb_build_object('code', 'STOCK_ADJ', 'side', 'Dr', 'amount', round(vshort, 2), 'memo', 'Short on return ' || x.no),
                      jsonb_build_object('code', 'TRANSIT', 'side', 'Cr', 'amount', round(vgot, 2) + round(vshort, 2))), u.name);
  perform app.log(u, format('Return %s received: %s of %s units%s', x.no, got, sent, coalesce(', ' || nullif(note, ''), '')));
  return jsonb_build_object('sent', sent, 'received', got);
end $$;
