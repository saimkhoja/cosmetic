-- QuickSales: promo items of a receipt can be changed after it is saved, even once its bill is entered.
-- - Goods in → Correct: the promo items (free from the supplier, not on the bill) can be added, changed or taken off.
--   They go into the stock where the receipt's goods went: the central store, or the shop chosen for the receipt (the shop
--   is told what came in). Their voucher at item cost against the purchase price difference follows; the bill does not change.
-- - The Admin can do it on any receipt, billed or not, even when the bill is already paid (the bill is not touched);
--   the warehouse only on receipts still waiting for the bill, as for the rest of a correction.
-- Already running QuickSales? Run this file once, after 20261216000001_promo_goods_credit_edit.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'grn_promo_items') then
    raise exception 'Run supabase/migrations/20261216000001_promo_goods_credit_edit.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- set the promo items of a receipt to the list given (product_id, qty; 0 takes an item off). Returns what changed.
create or replace function app.grn_set_promo(g public.grns, p_promo jsonb, u public.profiles) returns text[]
language plpgsql security definer set search_path = public, pg_temp as $$
declare sup public.suppliers; x record; chg text[] := '{}'; pv numeric; d date; added jsonb := '[]';
begin
  if p_promo is null or jsonb_typeof(p_promo) <> 'array' then raise exception 'The promo items are missing'; end if;
  if exists (select 1 from jsonb_array_elements(p_promo) e where coalesce(app.num(e->>'qty'), -1) < 0 or app.num(e->>'qty') <> trunc(app.num(e->>'qty'))) then
    raise exception 'Promo quantities must be whole numbers of 0 or more';
  end if;
  if exists (select 1 from jsonb_array_elements(p_promo) e where not exists (select 1 from products where id = (e->>'product_id')::uuid)) then
    raise exception 'One of the promo items was not found';
  end if;
  select * into sup from suppliers where id = g.supplier_id;
  for x in
    select coalesce(o.product_id, nn.product_id) as product_id, coalesce(o.qty, 0) as was, coalesce(nn.qty, 0) as now
    from (select product_id, qty from grn_promo_items where grn_id = g.id) o
    full join (select (e->>'product_id')::uuid as product_id, sum(app.num(e->>'qty'))::int as qty from jsonb_array_elements(p_promo) e group by 1) nn on nn.product_id = o.product_id
  loop
    if x.was = x.now then continue; end if;
    -- a new promo item must still be in the catalogue
    if x.was = 0 and not exists (select 1 from products where id = x.product_id and active) then raise exception 'One of the promo items was not found'; end if;
    -- into (or back out of) the central store or the receipt's shop
    perform app.grn_move(g, x.product_id, x.now - x.was);
    chg := chg || format('promo %s %s to %s', (select name from products where id = x.product_id), x.was, x.now);
    if x.now > x.was then added := added || jsonb_build_object('product_id', x.product_id, 'qty', x.now - x.was); end if;
    if x.now = 0 then delete from grn_promo_items where grn_id = g.id and product_id = x.product_id;
    elsif x.was = 0 then insert into grn_promo_items (grn_id, product_id, qty, std_cost_usd)
      values (g.id, x.product_id, x.now, coalesce((select cost_usd from product_costs where product_id = x.product_id), 0));
    else update grn_promo_items set qty = x.now where grn_id = g.id and product_id = x.product_id;
    end if;
    -- the purchase history of the item follows
    delete from purchases where product_id = x.product_id and supplier = sup.name || ' ' || g.no || ' promo';
    if x.now > 0 then insert into purchases (product_id, qty, supplier, by_id, by_name, at) values (x.product_id, x.now, sup.name || ' ' || g.no || ' promo', u.id, u.name, g.received_at); end if;
  end loop;
  if cardinality(chg) = 0 then return chg; end if;
  -- the promo voucher at item cost, corrected in place (same number); with no promo items left it is cancelled
  select coalesce(sum(qty * std_cost_usd), 0) into pv from grn_promo_items where grn_id = g.id;
  if round(pv, 2) = 0 then
    update vouchers set status = 'cancelled', cancel_reason = left(g.no || ': promo items taken off', 120) where source_type = 'grn_promo' and source_id = g.id and status = 'posted';
  else
    select date into d from vouchers where source_type = 'grn_promo' and source_id = g.id and status = 'posted';
    perform app.post('goods_in', coalesce(d, current_date), g.no || ' promo items from ' || sup.name || coalesce(' into ' || (select name from shops where id = g.shop_id), ''), g.no, 'grn_promo', g.id,
      jsonb_build_array(case when g.shop_id is not null then jsonb_build_object('account', app.shop_acc('INV_SHOP', g.shop_id), 'side', 'Dr', 'amount', round(pv, 2))
                             else jsonb_build_object('code', 'INV_STORE', 'side', 'Dr', 'amount', round(pv, 2)) end,
                        jsonb_build_object('code', 'PPV', 'side', 'Cr', 'amount', round(pv, 2), 'memo', 'Promo items, not billed')), u.name);
  end if;
  -- the shop the receipt went into is told what came in
  if g.shop_id is not null and jsonb_array_length(added) > 0 then
    perform app.stock_arrived(g.shop_id, 'goods_in', g.no || ' promo items from ' || sup.name, null, u.name, added);
  end if;
  return chg;
end $$;

-- change the promo items of a receipt: {id, promo: [{product_id, qty}]}. With "lines" the goods, reference, note and bill
-- are corrected first, as edit_grn does, all in one go.
create or replace function public.edit_grn_promo(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','whop'); g public.grns; sup public.suppliers; chg text[]; pv numeric; pn int;
begin
  select * into g from grns where id = (p->>'id')::uuid;
  if not found or g.status = 'cancelled' then raise exception 'Goods receipt not found'; end if;
  if g.status = 'billed' and u.role <> 'admin' then raise exception 'Only the Admin changes a receipt once its bill is entered'; end if;
  if p ? 'lines' then perform public.edit_grn(p - 'promo'); end if;
  select * into g from grns where id = g.id for update;
  chg := app.grn_set_promo(g, p->'promo', u);
  if cardinality(chg) > 0 then
    update grns set edited_by_name = u.name, edited_at = now() where id = g.id;
    select * into sup from suppliers where id = g.supplier_id;
    perform app.log(u, format('Promo items of %s from %s changed: %s', g.no, sup.name, array_to_string(chg, '; ')));
  end if;
  select coalesce(sum(qty * std_cost_usd), 0), coalesce(sum(qty), 0) into pv, pn from grn_promo_items where grn_id = g.id;
  return jsonb_build_object('id', g.id, 'no', g.no, 'changed', cardinality(chg), 'promo_units', pn, 'promo_value', round(pv, 2));
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.edit_grn_promo(jsonb) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
