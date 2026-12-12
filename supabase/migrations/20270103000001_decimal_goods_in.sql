-- QuickSales: goods in with decimal quantities.
-- - Goods in (Receive goods, and correcting a receipt) takes quantities with up to 3 decimals: kg of items sold by
--   weight, pcs counted by weight, and cartons that make whole pcs (1.5 ctn of 12 = 18 pcs; the app refuses 1.3 ctn).
--   Before, the app dropped the decimals and the server refused them.
-- - The central store stock (products.wh_qty), the receipt lines (grn_items, grn_promo_items), what a shop is told came in
--   (stock_arrival_items), the purchase history (purchases) and supplier returns (supplier_return_items) keep decimals.
--   Shop stock (shop_stock.qty) kept them already. Every quantity already stored stays as it is.
-- - The stock count of the central store takes decimals too. Deliveries, requests and returns stay in whole numbers.
-- Already running QuickSales? Run this file once, after 20270102000001_screen_lock.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'settings' and column_name = 'lock_minutes') then
    raise exception 'Run supabase/migrations/20270102000001_screen_lock.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

alter table public.products alter column wh_qty type numeric;
alter table public.grn_items alter column qty type numeric;
alter table public.grn_promo_items alter column qty type numeric;
alter table public.stock_arrival_items alter column qty type numeric;
alter table public.purchases alter column qty type numeric;
alter table public.supplier_return_items alter column qty type numeric;

-- the lines of goods in: quantities above 0 with at most 3 decimals, summed per item (app.lines stays whole numbers for
-- deliveries, requests and returns)
create or replace function app.qlines(p jsonb) returns table (product_id uuid, qty numeric)
language plpgsql immutable as $$
begin
  if p is null or jsonb_typeof(p) <> 'array' then raise exception 'Enter a quantity for at least one item'; end if;
  if exists (select 1 from jsonb_array_elements(p) e where coalesce(e->>'qty','') !~ '^\d{1,7}(\.\d{1,3})?$') then
    raise exception 'Quantities must be numbers with at most 3 decimals';
  end if;
  return query select (e->>'product_id')::uuid, sum((e->>'qty')::numeric)
    from jsonb_array_elements(p) e where (e->>'qty')::numeric > 0 group by 1;
end $$;

-- functions whose quantity type changes are made again
drop function if exists app.available(uuid, uuid);
drop function if exists app.grn_move(public.grns, uuid, int);
drop function if exists app.grn_promo_lines(uuid);


CREATE OR REPLACE FUNCTION app.arrival_follow(p_arrival uuid, p_grn uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare before text; after text;
begin
  select string_agg(product_id || ':' || qty, ',' order by product_id) into before from stock_arrival_items where arrival_id = p_arrival;
  select string_agg(x.product_id || ':' || x.q, ',' order by x.product_id) into after from (
    select product_id, sum(qty) q from (select product_id, qty from grn_items where grn_id = p_grn
      union all select product_id, qty from grn_promo_items where grn_id = p_grn) y group by product_id having sum(qty) > 0) x;
  if before is not distinct from after then return false; end if;
  delete from stock_arrival_items where arrival_id = p_arrival;
  insert into stock_arrival_items (arrival_id, product_id, qty)
    select p_arrival, y.product_id, sum(y.qty) from (select product_id, qty from grn_items where grn_id = p_grn
      union all select product_id, qty from grn_promo_items where grn_id = p_grn) y group by y.product_id having sum(y.qty) > 0;
  return true;
end $function$;

CREATE OR REPLACE FUNCTION app.available(p_product uuid, p_except uuid DEFAULT NULL::uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select p.wh_qty - coalesce((select sum(i.qty) from delivery_items i join deliveries d on d.id = i.delivery_id
    where d.status = 'pending' and i.product_id = p.id and d.id is distinct from p_except), 0)
  from products p where p.id = p_product
$function$;

CREATE OR REPLACE FUNCTION app.grn_move(g grns, p_product uuid, p_delta numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare have numeric; pr public.products;
begin
  if p_delta = 0 then return; end if;
  select * into pr from products where id = p_product;
  if g.shop_id is not null then
    select qty into have from shop_stock where shop_id = g.shop_id and product_id = p_product for update;
    if coalesce(have, 0) + p_delta < 0 then
      raise exception 'Only % % of % are left in %: the rest was already sold or sent on, so % cannot take them back', greatest(coalesce(have, 0), 0), pr.stock_unit, pr.name,
        (select name from shops where id = g.shop_id), g.no;
    end if;
    insert into shop_stock (shop_id, product_id, qty) values (g.shop_id, p_product, p_delta)
      on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
  else
    if pr.wh_qty + p_delta < 0 then
      raise exception 'Only % % of % are left in the store: the rest was already sent to the shops or used, so % cannot take them back', greatest(pr.wh_qty, 0), pr.stock_unit, pr.name, g.no;
    end if;
    update products set wh_qty = wh_qty + p_delta, updated_at = now() where id = p_product;
  end if;
end $function$;

CREATE OR REPLACE FUNCTION app.grn_promo_lines(gid uuid)
 RETURNS TABLE(product_id uuid, qty numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select product_id, qty from grn_promo_items where grn_id = gid
$function$;

CREATE OR REPLACE FUNCTION app.grn_set_promo(g grns, p_promo jsonb, u profiles)
 RETURNS text[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare sup public.suppliers; x record; chg text[] := '{}'; pv numeric; d date; added jsonb := '[]';
begin
  if p_promo is null or jsonb_typeof(p_promo) <> 'array' then raise exception 'The promo items are missing'; end if;
  if exists (select 1 from jsonb_array_elements(p_promo) e where coalesce(app.num(e->>'qty'), -1) < 0 or app.num(e->>'qty') <> round(app.num(e->>'qty'), 3)) then
    raise exception 'Promo quantities must be numbers of 0 or more, with at most 3 decimals';
  end if;
  if exists (select 1 from jsonb_array_elements(p_promo) e where not exists (select 1 from products where id = (e->>'product_id')::uuid)) then
    raise exception 'One of the promo items was not found';
  end if;
  select * into sup from suppliers where id = g.supplier_id;
  for x in
    select coalesce(o.product_id, nn.product_id) as product_id, coalesce(o.qty, 0) as was, coalesce(nn.qty, 0) as now
    from (select product_id, qty from grn_promo_items where grn_id = g.id) o
    full join (select (e->>'product_id')::uuid as product_id, sum(app.num(e->>'qty')) as qty from jsonb_array_elements(p_promo) e group by 1) nn on nn.product_id = o.product_id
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
end $function$;

CREATE OR REPLACE FUNCTION app.stock_arrived(p_shop uuid, p_kind text, p_what text, p_note text, p_by text, p_lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare aid uuid;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or not exists (select 1 from app.qlines(p_lines) where qty > 0) then return null; end if;
  insert into stock_arrivals (shop_id, kind, what, note, by_name) values (p_shop, p_kind, left(coalesce(p_what, ''), 120), left(btrim(coalesce(p_note, '')), 160), p_by)
    returning id into aid;
  insert into stock_arrival_items (arrival_id, product_id, qty)
    select aid, l.product_id, sum(l.qty) from app.qlines(p_lines) l where l.qty > 0 group by l.product_id;
  return aid;
end $function$;

CREATE OR REPLACE FUNCTION app.take(p_shop uuid, p_product uuid, p_qty numeric, p_mult integer, p_piece boolean, p_per integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare per int := greatest(coalesce(p_per,1),1); n int := p_qty::int;
begin
  if p_shop is null then
    if p_piece then raise exception 'Pieces of a set are not sold from the central store: sell whole units'; end if;
    update products set wh_qty = wh_qty - p_qty * p_mult where id = p_product;
    return;
  end if;
  insert into shop_stock (shop_id, product_id) values (p_shop, p_product) on conflict do nothing;
  if p_piece then
    update shop_stock set qty = qty - (open_pieces + n) / per, open_pieces = (open_pieces + n) % per
     where shop_id = p_shop and product_id = p_product;
  else
    update shop_stock set qty = qty - p_qty * p_mult where shop_id = p_shop and product_id = p_product;
  end if;
end $function$;

CREATE OR REPLACE FUNCTION app.give_back(p_shop uuid, p_product uuid, p_qty numeric, p_mult integer, p_piece boolean, p_per integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare per int := greatest(coalesce(p_per,1),1); n int := p_qty::int;
begin
  if p_shop is null then
    if p_piece then raise exception 'Pieces of a set are not sold from the central store: sell whole units'; end if;
    update products set wh_qty = wh_qty + p_qty * p_mult where id = p_product;
    return;
  end if;
  insert into shop_stock (shop_id, product_id) values (p_shop, p_product) on conflict do nothing;
  if p_piece then
    update shop_stock set
      qty = qty + case when open_pieces - n >= 0 then 0 else ceil((n - open_pieces)::numeric / per)::int end,
      open_pieces = case when open_pieces - n >= 0 then open_pieces - n
                         else open_pieces - n + ceil((n - open_pieces)::numeric / per)::int * per end
     where shop_id = p_shop and product_id = p_product;
  else
    update shop_stock set qty = qty + p_qty * p_mult where shop_id = p_shop and product_id = p_product;
  end if;
end $function$;

CREATE OR REPLACE FUNCTION public.adjust_stock(p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin'); pr public.products; counted numeric := app.num(p->>'counted'); delta numeric; v numeric;
  reason text := btrim(coalesce(p->>'reason',''));
begin
  if counted is null or counted < 0 or counted <> round(counted, 3) then raise exception 'Counted quantity must be a number of 0 or more, with at most 3 decimals'; end if;
  select * into pr from products where id = (p->>'product_id')::uuid and active for update;
  if not found then raise exception 'Item not found'; end if;
  if length(reason) < 4 then raise exception 'Write a short reason'; end if;
  delta := counted - pr.wh_qty;
  if delta = 0 then raise exception 'The store already has % %', counted, pr.stock_unit; end if;
  update products set wh_qty = counted, updated_at = now() where id = pr.id;
  select abs(delta) * cost_usd into v from product_costs where product_id = pr.id;
  perform app.post('adjustment', current_date, format('Stock count %s: %s to %s %s, %s', pr.name, pr.wh_qty, counted, pr.stock_unit, reason), pr.sku, null, null,
    jsonb_build_array(jsonb_build_object('code', 'INV_STORE', 'side', case when delta > 0 then 'Dr' else 'Cr' end, 'amount', round(coalesce(v,0), 2)),
                      jsonb_build_object('code', 'STOCK_ADJ', 'side', case when delta > 0 then 'Cr' else 'Dr' end, 'amount', round(coalesce(v,0), 2))), u.name);
  perform app.log(u, format('Stock of %s in the central store set from %s to %s: %s', pr.name, pr.wh_qty, counted, reason));
end $function$;

CREATE OR REPLACE FUNCTION public.delete_grn(p_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin','whop'); g public.grns; sup public.suppliers; lk text; x record; why text := btrim(coalesce(p_reason, '')); bno text;
begin
  select * into g from grns where id = p_id for update;
  if not found or g.status = 'cancelled' then raise exception 'Goods receipt not found'; end if;
  if g.status = 'billed' and u.role <> 'admin' then raise exception 'Only the Admin deletes a receipt once its bill is entered'; end if;
  if length(why) < 4 then raise exception 'Write a short reason for deleting this receipt'; end if;
  lk := app.grn_locked(g);
  if lk is not null then raise exception '%', lk; end if;
  select * into sup from suppliers where id = g.supplier_id;
  for x in select product_id, sum(qty) as qty from (select product_id, qty from grn_items where grn_id = g.id
                                                         union all select product_id, qty from grn_promo_items where grn_id = g.id) y group by product_id loop
    perform app.grn_move(g, x.product_id, -x.qty);
    delete from purchases where product_id = x.product_id and supplier in (sup.name || ' ' || g.no, sup.name || ' ' || g.no || ' promo');
  end loop;
  update vouchers set status = 'cancelled', cancel_reason = left(g.no || ' deleted: ' || why, 120) where source_type in ('grn', 'grn_promo') and source_id = g.id and status = 'posted';
  if g.bill_voucher_id is not null then
    select ref into bno from vouchers where id = g.bill_voucher_id;
    -- the bill's own claims for goods not received go with it
    update vouchers set status = 'cancelled', cancel_reason = left('Bill ' || bno || ' cancelled with ' || g.no, 120)
      where id in (select voucher_id from supplier_returns where bill_id = g.bill_voucher_id and kind = 'short' and status <> 'cancelled' and voucher_id is not null);
    delete from bill_allocations where voucher_id in (select voucher_id from supplier_returns where bill_id = g.bill_voucher_id and kind = 'short' and voucher_id is not null);
    update supplier_returns set status = 'cancelled', cancel_reason = left(g.no || ' deleted', 120) where bill_id = g.bill_voucher_id and kind = 'short' and status <> 'cancelled';
    update vouchers set status = 'cancelled', cancel_reason = left(g.no || ' deleted: ' || why, 120) where id = g.bill_voucher_id and status = 'posted';
    delete from bill_allocations where voucher_id = g.bill_voucher_id;
  end if;
  update grns set status = 'cancelled', cancel_reason = left(why, 120), cancelled_by_name = u.name, cancelled_at = now() where id = g.id;
  perform app.log(u, format('Deleted %s from %s%s: %s', g.no, sup.name, case when bno is not null then ' and its bill ' || bno else '' end, why));
  return jsonb_build_object('no', g.no, 'bill', bno);
end $function$;

CREATE OR REPLACE FUNCTION public.edit_grn(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin','whop'); g public.grns; sup public.suppliers; lk text; x record; nl jsonb := coalesce(p->'lines', '[]');
  b jsonb := p->'bill'; cur text; r numeric; amt numeric; vat numeric; bdate date; due date; bno text; std numeric; base_total numeric; diff numeric; lines jsonb;
  oldv numeric; newv numeric; chg text[] := '{}'; n int;
begin
  select * into g from grns where id = (p->>'id')::uuid for update;
  if not found or g.status = 'cancelled' then raise exception 'Goods receipt not found'; end if;
  if g.status = 'billed' and u.role <> 'admin' then raise exception 'Only the Admin corrects a receipt once its bill is entered'; end if;
  lk := app.grn_locked(g);
  if lk is not null then raise exception '%', lk; end if;
  if g.status = 'billed' and exists (select 1 from supplier_returns sr where sr.bill_id = g.bill_voucher_id and sr.kind = 'short' and sr.status <> 'cancelled') then
    raise exception 'The bill for % has a claim for goods billed but not received. Cancel the claim under Returns to supplier first', g.no;
  end if;
  select * into sup from suppliers where id = g.supplier_id;
  if jsonb_typeof(nl) <> 'array' then raise exception 'Enter the items'; end if;
  if exists (select 1 from jsonb_array_elements(nl) e where coalesce(app.num(e->>'qty'), -1) < 0 or app.num(e->>'qty') <> round(app.num(e->>'qty'), 3)) then
    raise exception 'Quantities must be numbers of 0 or more, with at most 3 decimals';
  end if;
  if not exists (select 1 from jsonb_array_elements(nl) e where app.num(e->>'qty') > 0) then
    raise exception 'A receipt needs at least one item. To take it all back, delete it';
  end if;
  if exists (select 1 from jsonb_array_elements(nl) e where not exists (select 1 from products where id = (e->>'product_id')::uuid)) then
    raise exception 'One of the items was not found';
  end if;
  select coalesce(sum(qty * std_cost_usd), 0) into oldv from grn_items where grn_id = g.id;
  -- the stock follows each change of quantity
  for x in
    select coalesce(o.product_id, nn.product_id) as product_id, coalesce(o.qty, 0) as was, coalesce(nn.qty, 0) as now
    from (select product_id, qty from grn_items where grn_id = g.id) o
    full join (select (e->>'product_id')::uuid as product_id, sum(app.num(e->>'qty')) as qty from jsonb_array_elements(nl) e group by 1) nn on nn.product_id = o.product_id
  loop
    if x.was = x.now then continue; end if;
    perform app.grn_move(g, x.product_id, x.now - x.was);
    chg := chg || format('%s %s to %s', (select name from products where id = x.product_id), x.was, x.now);
    if x.now = 0 then delete from grn_items where grn_id = g.id and product_id = x.product_id;
    elsif x.was = 0 then insert into grn_items (grn_id, product_id, qty, std_cost_usd)
      values (g.id, x.product_id, x.now, coalesce((select cost_usd from product_costs where product_id = x.product_id), 0));
    else update grn_items set qty = x.now where grn_id = g.id and product_id = x.product_id;
    end if;
    -- the purchase history of the item follows
    delete from purchases where product_id = x.product_id and supplier = sup.name || ' ' || g.no;
    if x.now > 0 then insert into purchases (product_id, qty, supplier, by_id, by_name, at) values (x.product_id, x.now, sup.name || ' ' || g.no, u.id, u.name, g.received_at); end if;
  end loop;
  perform app.grn_units(g.id, nl);
  if coalesce(btrim(p->>'ref'), g.ref) <> g.ref then chg := chg || format('reference %s to %s', nullif(g.ref, ''), btrim(p->>'ref')); end if;
  update grns set ref = left(btrim(coalesce(p->>'ref', ref)), 60), note = left(btrim(coalesce(p->>'note', note)), 120), edited_by_name = u.name, edited_at = now()
    where id = g.id returning * into g;
  perform app.grn_post(g, u.name);
  select coalesce(sum(qty * std_cost_usd), 0), count(*) into newv, n from grn_items where grn_id = g.id;
  -- the bill, entered again in place (same voucher number): with what was given, or as it was, against the corrected goods
  if g.status = 'billed' and b is null then b := public.grn_detail(g.id)->'bill'; end if;
  if g.status = 'billed' and b is not null then
    cur := coalesce(b->>'currency', 'USD'); r := app.num(b->>'rate'); amt := app.num(b->>'amount'); vat := coalesce(app.num(b->>'vat'), 0);
    bno := btrim(coalesce(b->>'bill_no', '')); bdate := coalesce((b->>'bill_date')::date, current_date);
    if bno = '' then raise exception 'Enter the supplier''s bill number'; end if;
    if amt is null or amt <= 0 then raise exception 'Enter the bill amount'; end if;
    if vat < 0 then raise exception 'VAT cannot be negative'; end if;
    if cur not in ('USD','FC') then raise exception 'Currency must be USD or FC'; end if;
    r := coalesce(r, (select book_rate from settings where id = 1));
    if r <= 0 then raise exception 'Exchange rate must be above zero'; end if;
    due := coalesce((b->>'due_date')::date, bdate + sup.credit_days);
    std := newv;
    base_total := case when cur = 'USD' then amt + vat else (amt + vat) / r end;
    diff := (base_total - case when cur = 'USD' then vat else vat / r end) - round(std, 2);
    lines := jsonb_build_array(jsonb_build_object('account', sup.account_id, 'side', 'Cr', 'amount', amt + vat, 'currency', cur, 'rate', r,
               'bill_ref', bno, 'due_date', due, 'memo', 'Bill ' || bno),
             jsonb_build_object('code', 'VAT_IN', 'side', 'Dr', 'amount', vat, 'currency', cur, 'rate', r, 'memo', 'VAT on bill ' || bno),
             jsonb_build_object('code', 'GRNI', 'side', 'Dr', 'amount', round(std, 2), 'memo', g.no),
             jsonb_build_object('code', 'PPV', 'side', case when diff >= 0 then 'Dr' else 'Cr' end, 'amount', round(abs(diff), 2), 'memo', 'Bill vs item cost, ' || g.no));
    perform app.post('purchase', bdate, 'Bill ' || bno || ' from ' || sup.name || ', ' || g.no, bno, 'bill', g.id, lines, u.name);
    if p->'bill' is not null then chg := chg || format('bill %s, %s %s, due %s', bno, amt + vat, cur, to_char(due, 'DD/MM/YYYY')); end if;
  end if;
  perform app.log(u, format('Corrected %s from %s%s', g.no, sup.name, case when cardinality(chg) > 0 then ': ' || array_to_string(chg, '; ') else '' end));
  return jsonb_build_object('id', g.id, 'no', g.no, 'value', round(newv, 2), 'n', n);
end $function$;

CREATE OR REPLACE FUNCTION public.edit_grn_promo(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin','whop'); g public.grns; sup public.suppliers; chg text[]; pv numeric; pn numeric;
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
end $function$;

CREATE OR REPLACE FUNCTION public.receive_goods(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin','whop'); sup public.suppliers; gid uuid; gno text; v numeric; n numeric; pv numeric := 0; pn numeric := 0;
  promo jsonb := coalesce(p->'promo', '[]'::jsonb);
  direct boolean := app.feature('no_warehouse'); sid uuid := (p->>'shop_id')::uuid; sh public.shops; into_txt text := '';
begin
  select * into sup from suppliers where id = (p->>'supplier_id')::uuid and active;
  if not found then raise exception 'Choose the supplier'; end if;
  if direct then
    select * into sh from shops where id = sid and active;
    if not found then raise exception 'Choose the shop the goods go into'; end if;
    into_txt := ' into ' || sh.name;
  else
    sid := null;   -- with a central store the goods always arrive there
  end if;
  if not exists (select 1 from app.qlines(p->'lines')) then raise exception 'Enter a quantity for at least one item'; end if;
  if (select count(*) from products where active and id in (select product_id from app.qlines(p->'lines'))) <> (select count(*) from app.qlines(p->'lines')) then
    raise exception 'One of the items was not found';
  end if;
  -- promo items: free from the supplier, added to the stock but not on the bill
  if jsonb_typeof(promo) <> 'array' then raise exception 'The promo items are missing'; end if;
  if jsonb_array_length(promo) > 0 and (select count(*) from products where active and id in (select product_id from app.qlines(promo))) <> (select count(*) from app.qlines(promo)) then
    raise exception 'One of the promo items was not found';
  end if;
  gno := 'GRN-' || lpad(nextval('grn_seq')::text, 4, '0');
  insert into grns (no, supplier_id, ref, note, received_by_name, shop_id) values (gno, sup.id, left(btrim(coalesce(p->>'ref','')), 60), left(btrim(coalesce(p->>'note','')), 120), u.name, sid)
    returning id into gid;
  insert into grn_items (grn_id, product_id, qty, std_cost_usd)
    select gid, l.product_id, l.qty, coalesce(c.cost_usd, 0) from app.qlines(p->'lines') l left join product_costs c on c.product_id = l.product_id;
  perform app.grn_units(gid, p->'lines');
  if jsonb_array_length(promo) > 0 then
    insert into grn_promo_items (grn_id, product_id, qty, std_cost_usd)
      select gid, l.product_id, l.qty, coalesce(c.cost_usd, 0) from app.qlines(promo) l left join product_costs c on c.product_id = l.product_id;
  end if;
  if direct then
    insert into shop_stock (shop_id, product_id, qty) select sid, x.product_id, sum(x.qty) from
      (select * from app.qlines(p->'lines') union all select * from app.grn_promo_lines(gid)) x group by x.product_id
      on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
    -- the shop admin is told what came in (promo items with the rest)
    perform app.stock_arrived(sid, 'goods_in', gno || ' from ' || sup.name, p->>'note', u.name, coalesce(p->'lines', '[]'::jsonb) || promo);
  else
    update products pr set wh_qty = pr.wh_qty + x.qty, updated_at = now()
      from (select y.product_id, sum(y.qty) qty from (select * from app.qlines(p->'lines') union all select * from app.grn_promo_lines(gid)) y group by y.product_id) x
      where pr.id = x.product_id;
  end if;
  insert into purchases (product_id, qty, supplier, by_id, by_name) select l.product_id, l.qty, sup.name || ' ' || gno, u.id, u.name from app.qlines(p->'lines') l;
  insert into purchases (product_id, qty, supplier, by_id, by_name) select i.product_id, i.qty, sup.name || ' ' || gno || ' promo', u.id, u.name from grn_promo_items i where i.grn_id = gid;
  -- the promo items in the stock at their item cost, without a bill: they lower the cost of what was bought
  select coalesce(sum(qty * std_cost_usd), 0), coalesce(sum(qty), 0) into pv, pn from grn_promo_items where grn_id = gid;
  if pn > 0 then
    perform app.post('goods_in', current_date, gno || ' promo items from ' || sup.name || into_txt, gno, 'grn_promo', gid,
      jsonb_build_array(case when direct then jsonb_build_object('account', app.shop_acc('INV_SHOP', sid), 'side', 'Dr', 'amount', round(pv, 2))
                             else jsonb_build_object('code', 'INV_STORE', 'side', 'Dr', 'amount', round(pv, 2)) end,
                        jsonb_build_object('code', 'PPV', 'side', 'Cr', 'amount', round(pv, 2), 'memo', 'Promo items, not billed')), u.name);
  end if;
  select sum(qty * std_cost_usd), sum(qty) into v, n from grn_items where grn_id = gid;
  perform app.post('goods_in', current_date, gno || ' from ' || sup.name || coalesce(', ' || nullif(btrim(p->>'ref'), ''), '') || into_txt, gno, 'grn', gid,
    jsonb_build_array(case when direct then jsonb_build_object('account', app.shop_acc('INV_SHOP', sid), 'side', 'Dr', 'amount', round(v, 2))
                           else jsonb_build_object('code', 'INV_STORE', 'side', 'Dr', 'amount', round(v, 2)) end,
                      jsonb_build_object('code', 'GRNI', 'side', 'Cr', 'amount', round(v, 2))), u.name);
  -- the Admin, with "Update selling prices when goods are received" on: new prices per pc typed with the goods
  if jsonb_array_length(coalesce(p->'prices', '[]'::jsonb)) > 0 then perform app.receive_prices(gid, p->'prices', u); end if;
  perform app.log(u, format('Received %s from %s: %s units%s%s, waiting for the bill', gno, sup.name, n,
    case when pn > 0 then format(' + %s promo units (free, not billed)', pn) else '' end, into_txt));
  return jsonb_build_object('id', gid, 'no', gno);
end $function$;

CREATE OR REPLACE FUNCTION public.enter_bill(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin'); g public.grns; sup public.suppliers; cur text := coalesce(p->>'currency', 'USD');
  r numeric := app.num(p->>'rate'); amt numeric := app.num(p->>'amount'); vat numeric := coalesce(app.num(p->>'vat'), 0);
  bdate date := coalesce((p->>'bill_date')::date, current_date); due date; bno text := btrim(coalesce(p->>'bill_no','')); std numeric := 0;
  base_total numeric; diff numeric; lines jsonb; vid uuid; debit uuid := (p->>'account_id')::uuid;
  sv numeric; rid uuid; rno text;
begin
  if (p->>'grn_id') is not null then
    select * into g from grns where id = (p->>'grn_id')::uuid for update;
    if not found then raise exception 'Goods receipt not found'; end if;
    if g.status <> 'awaiting_bill' then raise exception 'The bill for % was already entered', g.no; end if;
    select * into sup from suppliers where id = g.supplier_id;
    select coalesce(sum(qty * std_cost_usd), 0) into std from grn_items where grn_id = g.id;
  else
    select * into sup from suppliers where id = (p->>'supplier_id')::uuid;
    if not found then raise exception 'Choose the supplier'; end if;
    if debit is null or not exists (select 1 from accounts where id = debit and active) then raise exception 'Choose what the bill is for (the ledger to charge)'; end if;
  end if;
  if bno = '' then raise exception 'Enter the supplier''s bill number'; end if;
  if amt is null or amt <= 0 then raise exception 'Enter the bill amount'; end if;
  if vat < 0 then raise exception 'VAT cannot be negative'; end if;
  if cur not in ('USD','FC') then raise exception 'Currency must be USD or FC'; end if;
  r := coalesce(r, (select book_rate from settings where id = 1));
  if r <= 0 then raise exception 'Exchange rate must be above zero'; end if;
  due := coalesce((p->>'due_date')::date, bdate + sup.credit_days);
  base_total := case when cur = 'USD' then amt + vat else (amt + vat) / r end;
  lines := jsonb_build_array(jsonb_build_object('account', sup.account_id, 'side', 'Cr', 'amount', amt + vat, 'currency', cur, 'rate', r,
             'bill_ref', bno, 'due_date', due, 'memo', 'Bill ' || bno),
           jsonb_build_object('code', 'VAT_IN', 'side', 'Dr', 'amount', vat, 'currency', cur, 'rate', r, 'memo', 'VAT on bill ' || bno));
  if g.id is not null then
    -- goods valued at their item cost go to GRNI; the difference with the bill goes to purchase price difference
    diff := (base_total - case when cur = 'USD' then vat else vat / r end) - round(std, 2);
    lines := lines || jsonb_build_array(jsonb_build_object('code', 'GRNI', 'side', 'Dr', 'amount', round(std, 2), 'memo', g.no),
      jsonb_build_object('code', 'PPV', 'side', case when diff >= 0 then 'Dr' else 'Cr' end, 'amount', round(abs(diff), 2), 'memo', 'Bill vs item cost, ' || g.no));
  else
    lines := lines || jsonb_build_array(jsonb_build_object('account', debit, 'side', 'Dr', 'amount', amt, 'currency', cur, 'rate', r, 'memo', coalesce(p->>'narration','')));
  end if;
  vid := app.post('purchase', bdate, 'Bill ' || bno || ' from ' || sup.name || coalesce(', ' || g.no, '') || coalesce(', ' || nullif(btrim(p->>'narration'), ''), ''),
    bno, 'bill', coalesce(g.id, gen_random_uuid()), lines, u.name);
  if g.id is not null then update grns set status = 'billed', bill_voucher_id = vid where id = g.id; end if;
  perform app.log(u, format('Bill %s from %s entered: %s %s, due %s', bno, sup.name, amt + vat, cur, due));
  -- goods on the bill that the warehouse did not receive become a claim against the supplier, set against this bill
  if g.id is not null and jsonb_typeof(p->'billed') = 'array' and jsonb_array_length(p->'billed') > 0 then
  if exists (select 1 from app.qlines(p->'billed') b join grn_items gi on gi.grn_id = g.id and gi.product_id = b.product_id where b.qty > gi.qty) then
    select coalesce(sum((b.qty - gi.qty) * gi.std_cost_usd), 0) into sv
      from app.qlines(p->'billed') b join grn_items gi on gi.grn_id = g.id and gi.product_id = b.product_id where b.qty > gi.qty;
    rno := 'RTS-' || lpad(nextval('supplier_return_seq')::text, 4, '0');
    insert into supplier_returns (no, supplier_id, kind, grn_id, reason, note, value_usd, amount_usd, bill_id, created_by_name)
      values (rno, sup.id, 'short', g.id, 'Billed but not received', 'Bill ' || bno || ', ' || g.no, round(sv, 2), round(sv, 2), vid, u.name) returning id into rid;
    insert into supplier_return_items (return_id, product_id, qty, cost_usd)
      select rid, b.product_id, b.qty - gi.qty, gi.std_cost_usd from app.qlines(p->'billed') b join grn_items gi on gi.grn_id = g.id and gi.product_id = b.product_id where b.qty > gi.qty;
    perform app.post_supplier_return(rid, u.name);
    perform app.log(u, format('Claim %s against %s: billed on %s but not received, %s USD', rno, sup.name, bno, round(sv, 2)));
  end if;
  end if;
  return jsonb_build_object('voucher_id', vid, 'due_date', due, 'claim', rno);
end $function$;

revoke execute on all functions in schema app from public, anon;
