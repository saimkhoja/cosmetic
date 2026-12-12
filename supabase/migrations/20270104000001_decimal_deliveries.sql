-- QuickSales: deliveries to shops with decimal quantities, and beyond the central store's stock.
-- - New delivery, Edit delivery, Receive delivery (the shop admin's count) and Add stock to shops take quantities with up
--   to 3 decimals: kg of items sold by weight, pcs counted by weight, and cartons that make whole pcs (the app refuses
--   1.3 ctn of 12). Before, the app dropped the decimals and the server refused them.
-- - More than the central store has can be sent to a shop (the app shows it in red): when the shop receives it, the
--   store stock goes below 0, on order from the supplier, as shop stock already can.
-- - delivery_items (qty, received_qty) and delivery_edits (from_qty, to_qty) keep decimals. Every quantity already stored
--   stays as it is. Stock requests and returns from the shops stay in whole numbers, and a stock request is still approved
--   only for what the store has.
-- Already running QuickSales? Run this file once, after 20270103000001_decimal_goods_in.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = 'qlines') then
    raise exception 'Run supabase/migrations/20270103000001_decimal_goods_in.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

alter table public.delivery_items alter column qty type numeric, alter column received_qty type numeric;
alter table public.delivery_edits alter column from_qty type numeric, alter column to_qty type numeric;

CREATE OR REPLACE FUNCTION public.create_deliveries(p_shops uuid[], p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin','whop'); k int; short text; sid uuid; did uuid; dno text; out jsonb := '[]'; r numeric; msg text := '';
begin
  -- keep the order the outlets were picked in, drop repeats
  select array_agg(x order by o) into p_shops from (select x, min(o) o from unnest(p_shops) with ordinality as u(x, o) group by x) d;
  k := coalesce(array_length(p_shops, 1), 0);
  if k = 0 then raise exception 'Pick at least one outlet'; end if;
  if (select count(*) from shops where id = any(p_shops) and active) <> k then raise exception 'One of the outlets was not found'; end if;
  if not exists (select 1 from app.qlines(p_lines)) then raise exception 'Enter a quantity for at least one item'; end if;
  perform 1 from products where id in (select product_id from app.qlines(p_lines)) order by id for update;
  if (select count(*) from products where id in (select product_id from app.qlines(p_lines))) <> (select count(*) from app.qlines(p_lines)) then
    raise exception 'One of the items was not found';
  end if;
  -- more than the store has can be sent: the store stock goes below 0 when it is received (on order from the supplier)
  select rate into r from settings where id = 1;
  foreach sid in array p_shops loop
    dno := 'DEL-' || lpad(nextval('delivery_seq')::text, 4, '0');
    insert into deliveries (no, shop_id, rate, created_by, created_by_name, status) values (dno, sid, r, u.id, u.name, 'pending') returning id into did;
    insert into delivery_items (delivery_id, product_id, qty, price_usd)
      select did, l.product_id, l.qty, p.price_usd from app.qlines(p_lines) l join products p on p.id = l.product_id;
    out := out || jsonb_build_object('id', did, 'no', dno, 'shop_id', sid);
    msg := msg || case when msg = '' then '' else ', ' end || dno || ' to ' || (select name from shops where id = sid);
  end loop;
  perform app.log(u, 'Sent ' || msg || ', waiting for the shop to receive');
  return out;
end $function$;

CREATE OR REPLACE FUNCTION public.edit_delivery(p_id uuid, p_shop uuid, p_lines jsonb, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin','whop'); d public.deliveries; old_prices jsonb; old_qty numeric; new_qty numeric; short text;
begin
  if length(btrim(coalesce(p_reason,''))) < 4 then raise exception 'Write a short reason for the change'; end if;
  select * into d from deliveries where id = p_id for update;
  if not found then raise exception 'Delivery not found'; end if;
  if d.status <> 'pending' then raise exception 'Delivery % was already %; it can no longer be changed', d.no, d.status; end if;
  if not exists (select 1 from shops where id = p_shop and active) then raise exception 'Outlet not found'; end if;
  if not exists (select 1 from app.qlines(p_lines)) then raise exception 'Enter a quantity for at least one item'; end if;
  perform 1 from products where id in (select product_id from delivery_items where delivery_id = p_id union select product_id from app.qlines(p_lines)) order by id for update;
  select coalesce(jsonb_object_agg(product_id, price_usd), '{}'), coalesce(sum(qty),0) into old_prices, old_qty from delivery_items where delivery_id = p_id;
  delete from delivery_items where delivery_id = p_id;
  insert into delivery_items (delivery_id, product_id, qty, price_usd)
    select p_id, l.product_id, l.qty, coalesce((old_prices->>l.product_id::text)::numeric, p.price_usd) from app.qlines(p_lines) l join products p on p.id = l.product_id;
  select sum(qty) into new_qty from delivery_items where delivery_id = p_id;
  update deliveries set shop_id = p_shop, edited_at = now() where id = p_id;
  insert into delivery_edits (delivery_id, by_name, reason, from_shop, from_qty, to_qty) values (p_id, u.name, btrim(p_reason), d.shop_id, old_qty, new_qty);
  perform app.log(u, format('Delivery %s edited by %s%s: %s to %s units, %s', d.no, u.name,
    case when d.shop_id <> p_shop then format(', moved from %s to %s', (select name from shops where id = d.shop_id), (select name from shops where id = p_shop)) else '' end,
    old_qty, new_qty, btrim(p_reason)));
  return jsonb_build_object('negative', 0, 'from_shop', d.shop_id);
end $function$;

CREATE OR REPLACE FUNCTION public.receive_delivery(p_id uuid, p_lines jsonb, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('shopadmin'); d public.deliveries; short text; bad text; sent numeric; got numeric; v_note text := btrim(coalesce(p_note,''));
begin
  select * into d from deliveries where id = p_id and shop_id = u.shop_id for update;
  if not found then raise exception 'Delivery not found'; end if;
  if d.status <> 'pending' then raise exception 'Delivery % was already %', d.no, d.status; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_lines,'[]')) e where coalesce(e->>'qty','') !~ '^\d{1,7}(\.\d{1,3})?$') then
    raise exception 'Quantities must be numbers with at most 3 decimals';
  end if;
  perform 1 from products where id in (select product_id from delivery_items where delivery_id = p_id) order by id for update;
  -- received quantity per line: what was entered, or the sent quantity if the line was left out
  update delivery_items i set received_qty = coalesce((select (e->>'qty')::numeric from jsonb_array_elements(p_lines) e where (e->>'product_id')::uuid = i.product_id), i.qty)
    where i.delivery_id = p_id;
  select string_agg(p.name, ', ') into bad from delivery_items i join products p on p.id = i.product_id where i.delivery_id = p_id and i.received_qty > i.qty;
  if bad is not null then raise exception 'You cannot receive more than was sent: %', bad; end if;
  select sum(qty), sum(received_qty) into sent, got from delivery_items where delivery_id = p_id;
  if got < sent and length(v_note) < 4 then raise exception 'Some items arrived short. Write a short note saying what happened'; end if;
  -- goods sent beyond the store's stock take it below 0 (on order from the supplier)
  update products p set wh_qty = p.wh_qty - i.received_qty, updated_at = now() from delivery_items i where i.delivery_id = p_id and p.id = i.product_id;
  insert into shop_stock (shop_id, product_id, qty) select d.shop_id, i.product_id, i.received_qty from delivery_items i where i.delivery_id = p_id
    on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
  update deliveries set status = 'received', received_at = now(), received_by_name = u.name, received_note = nullif(v_note, '') where id = p_id;
  perform app.log(u, format('Delivery %s received at %s: %s of %s units%s', d.no, (select name from shops where id = d.shop_id), got, sent,
    case when v_note <> '' then ', ' || v_note else '' end));
  return jsonb_build_object('sent', sent, 'received', got);
end $function$;

CREATE OR REPLACE FUNCTION public.stock_in_shops(p_shops uuid[], p_lines jsonb, p_new jsonb DEFAULT '[]'::jsonb, p_file text DEFAULT ''::text, p_note text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
declare u public.profiles := app.req('admin'); r jsonb; f jsonb; s text; b text[]; pid uuid; q int; errs text[] := '{}';
  names text[] := '{}'; skus text[] := '{}'; codes text[] := '{}'; created int := 0; newcats int := 0; c text;
  sh public.shops; v numeric; n int; units numeric; tz text; what text;
begin
  -- with a central store too: stock bought for a shop goes straight in, without passing through the store
  if p_shops is null or cardinality(p_shops) = 0 then raise exception 'Tick at least one shop'; end if;
  if (select count(*) from shops where active and id = any(p_shops)) <> cardinality(array(select distinct x from unnest(p_shops) x)) then
    raise exception 'One of the shops was not found';
  end if;
  if p_new is null or jsonb_typeof(p_new) <> 'array' then p_new := '[]'; end if;
  if jsonb_array_length(p_new) > 5000 then raise exception 'Import at most 5000 new items at a time'; end if;
  create temp table if not exists stock_in_lines (product_id uuid, qty numeric) on commit drop;
  delete from stock_in_lines where true;   -- the Supabase API refuses a DELETE without WHERE
  -- items already in the catalogue
  insert into stock_in_lines select l.product_id, l.qty from app.qlines(coalesce(p_lines, '[]')) l;
  if exists (select 1 from stock_in_lines l where not exists (select 1 from products p where p.id = l.product_id and p.active)) then
    raise exception 'One of the items was not found';
  end if;
  -- categories named in the file are made if they do not exist yet
  for c in select distinct btrim(e->>'category') from jsonb_array_elements(p_new) e where btrim(coalesce(e->>'category', '')) <> '' loop
    if length(c) <= 30 and not exists (select 1 from categories where lower(name) = lower(c)) then
      insert into categories (name) values (c); newcats := newcats + 1;
    end if;
  end loop;
  -- items not in the catalogue: checked like the item import, then made
  for r in select * from jsonb_array_elements(p_new) loop
    begin
      f := app.product_fields(r);
      s := nullif(btrim(coalesce(r->>'sku', '')), '');
      b := app.barcode_list(r->>'barcode');
      if exists (select 1 from products where active and lower(name) = lower(f->>'name')) or lower(f->>'name') = any(names) then
        raise exception 'an item called "%" already exists', f->>'name';
      end if;
      if s is not null and (exists (select 1 from products where lower(sku) = lower(s)) or lower(s) = any(skus)) then raise exception 'the code % is already used', s; end if;
      if cardinality(b) > 0 and (exists (select 1 from products where barcodes && b) or b && codes) then raise exception 'one of its barcodes is already used'; end if;
      q := case when (f->>'is_bundle')::boolean then 0 else app.int_or_raise(r->>'open_cartons', 'Cartons') * (f->>'per_carton')::int end
           + app.int_or_raise(r->>'open_pcs', 'Pcs');
      names := names || lower(f->>'name'); if s is not null then skus := skus || lower(s); end if; codes := codes || b;
      pid := app.insert_product(f, s, 0, case when coalesce(r->>'reorder', '') = '' then (f->>'per_carton')::int else app.int_or_raise(r->>'reorder', 'Reorder') end,
        '', u);
      perform app.set_barcode(pid, array_to_string(b, ';'));
      created := created + 1;
      if q > 0 then insert into stock_in_lines values (pid, q); end if;
    exception when raise_exception then
      errs := errs || format('row %s: %s', coalesce(r->>'row', '?'), sqlerrm);
    end;
  end loop;
  if array_length(errs, 1) > 0 then
    raise exception 'Nothing was added. Fix these rows first: %', array_to_string(errs[1:8], '; ');
  end if;
  select count(distinct product_id), coalesce(sum(qty), 0) into n, units from stock_in_lines;
  if units = 0 and created = 0 then raise exception 'Enter a quantity for at least one item'; end if;
  select settings.tz into tz from settings where id = 1;
  what := coalesce(nullif(btrim(p_file), ''), 'by hand');
  -- into each shop ticked, booked at cost as opening stock
  for sh in select * from shops where id = any(p_shops) order by name loop
    insert into shop_stock (shop_id, product_id, qty) select sh.id, l.product_id, sum(l.qty) from stock_in_lines l group by l.product_id
      on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
    insert into purchases (product_id, qty, supplier, by_id, by_name)
      select l.product_id, sum(l.qty), left('Stock added to ' || sh.name || ' (' || what || ')', 120), u.id, u.name from stock_in_lines l group by l.product_id;
    select coalesce(sum(l.qty * coalesce(c.cost_usd, 0)), 0) into v from stock_in_lines l left join product_costs c on c.product_id = l.product_id;
    perform app.post('opening', (now() at time zone tz)::date, left(format('Stock added to %s (%s)%s', sh.name, what, coalesce(': ' || nullif(btrim(p_note), ''), '')), 200),
      sh.code, null, null,
      jsonb_build_array(jsonb_build_object('account', app.shop_acc('INV_SHOP', sh.id), 'side', 'Dr', 'amount', round(v, 2)),
                        jsonb_build_object('code', 'OPENING', 'side', 'Cr', 'amount', round(v, 2))), u.name);
    -- the shop admin is told what came in
    perform app.stock_arrived(sh.id, 'stock_in', what, p_note, u.name,
      (select jsonb_agg(jsonb_build_object('product_id', l.product_id, 'qty', l.qty)) from (select product_id, sum(qty) qty from stock_in_lines group by product_id) l where l.qty > 0));
  end loop;
  perform app.log(u, format('Stock added to %s (%s): %s items, %s units each%s%s',
    (select string_agg(name, ', ' order by name) from shops where id = any(p_shops)), what, n, units,
    case when created > 0 then format(', %s new items made', created) else '' end,
    case when newcats > 0 then format(', %s new categories', newcats) else '' end));
  return jsonb_build_object('created', created, 'items', n, 'units', units, 'shops', cardinality(p_shops), 'new_categories', newcats);
end $function$;

CREATE OR REPLACE FUNCTION public.approve_stock_request(p_id uuid, p_lines jsonb DEFAULT NULL::jsonb, p_note text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin','whop'); x public.stock_requests; lines jsonb; made jsonb; did uuid; dno text; edited boolean;
  v_note text := btrim(coalesce(p_note,'')); short text;
begin
  select * into x from stock_requests where id = p_id for update;
  if not found then raise exception 'Request not found'; end if;
  if x.status <> 'pending' then raise exception 'Request % was already %', x.no, x.status; end if;
  if p_lines is null then
    select jsonb_agg(jsonb_build_object('product_id', product_id, 'qty', qty)) into lines from stock_request_items where request_id = p_id and qty > 0;
  else
    if exists (select 1 from jsonb_array_elements(p_lines) e where coalesce(e->>'qty','') !~ '^\d{1,7}$') then raise exception 'Quantities must be whole numbers'; end if;
    select jsonb_agg(e) into lines from jsonb_array_elements(p_lines) e where (e->>'qty')::int > 0;
  end if;
  if lines is null then raise exception 'Nothing to send. Reject the request instead'; end if;
  -- what changed compared with the request
  edited := exists (
    with a as (select product_id pid, qty q from stock_request_items where request_id = p_id),
         b as (select l.product_id pid, l.qty q from app.lines(lines) l)
    select 1 from a full join b using (pid) where coalesce(a.q, 0) <> coalesce(b.q, 0));
  if edited and length(v_note) < 4 then raise exception 'You changed the request. Write a short reason, the shop admin will see it'; end if;
  -- a request is approved only for what the store has (a delivery made by hand can go beyond it, on order)
  select string_agg(p.name, ', ' order by p.name) into short from products p join app.lines(lines) l on l.product_id = p.id where app.available(p.id) < l.qty;
  if short is not null then raise exception 'Not enough in the store (counting deliveries not yet received): %', short; end if;
  made := public.create_deliveries(array[x.shop_id], lines);
  did := (made->0->>'id')::uuid; dno := made->0->>'no';
  insert into stock_request_items (request_id, product_id, qty, approved_qty)
    select p_id, l.product_id, 0, l.qty from app.lines(lines) l
    on conflict (request_id, product_id) do update set approved_qty = excluded.approved_qty;
  update stock_request_items set approved_qty = 0 where request_id = p_id and approved_qty is null;
  update stock_requests set status = 'approved', delivery_id = did, reviewed_by_name = u.name, reviewed_at = now(),
    reason = case when edited then left(v_note, 120) else nullif(left(v_note, 120), '') end where id = p_id;
  perform app.log(u, format('Stock request %s from %s approved%s: %s', x.no, (select name from shops where id = x.shop_id),
    case when edited then ' with changes (' || v_note || ')' else '' end, dno));
  return jsonb_build_object('delivery_id', did, 'delivery_no', dno, 'edited', edited);
end $function$;
