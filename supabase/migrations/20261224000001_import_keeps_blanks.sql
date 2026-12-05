-- QuickSales: an Excel import keeps what a row leaves empty for an item already in the catalogue.
-- Before, every row needed a cost, pcs per carton and a price, even for an item that has them already, so a file meant
-- only to add opening stock (or change one price) was refused. Now, for an item already in the catalogue (the same code,
-- name or barcode), an empty cell keeps what the item has: its cost (gross and net), pcs per carton, prices and category.
-- A cost per pc with the pcs per carton left empty is multiplied by the item's own pcs per carton. A new item still needs
-- its cost, pcs per carton and a price, as before.
-- Already running QuickSales? Run this file once, after 20261223000001_price_below_cost.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = 'product_fields' and pg_get_functiondef(p.oid) like '%sold at a loss%') then
    raise exception 'Run supabase/migrations/20261223000001_price_below_cost.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- a row of the import for an item already in the catalogue, with its empty cells filled from the item. A cost is kept
-- per pc when the row changes the pcs per carton (the carton cost follows the new count). The net cost is kept only
-- when the app says the cell was empty ("keep"), since an older app sends an empty net cost to mean none.
create or replace function app.import_fill(r jsonb, ex public.products) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare oc public.product_costs; per numeric; k numeric; pcc numeric := app.num(r->>'pc_cost');
begin
  select * into oc from product_costs where product_id = ex.id;
  if btrim(coalesce(r->>'name', '')) = '' then r := r || jsonb_build_object('name', ex.name); end if;
  if btrim(coalesce(r->>'category', '')) = '' then r := r || jsonb_build_object('category', ex.category); end if;
  if app.num(r->>'per_carton') is null then r := r || jsonb_build_object('per_carton', greatest(ex.per_carton, 1)); end if;
  per := app.num(r->>'per_carton');
  k := per / greatest(ex.per_carton, 1);
  if app.num(r->>'carton_cost') is null then
    r := r || jsonb_build_object('carton_cost', case when pcc is not null and pcc >= 0 then pcc * per else oc.carton_cost_usd * k end);
  end if;
  if coalesce(r->'keep', '[]'::jsonb) ? 'net_cost' then r := r || jsonb_build_object('net_cost', oc.net_cost_usd * k); end if;
  if app.num(r->>'pc') is null then r := r || jsonb_build_object('pc', ex.price_usd); end if;
  if app.num(r->>'half') is null then r := r || jsonb_build_object('half', ex.half_dozen_usd); end if;
  if app.num(r->>'dzn') is null then r := r || jsonb_build_object('dzn', ex.dozen_usd); end if;
  if app.num(r->>'ctn') is null then r := r || jsonb_build_object('ctn', ex.carton_usd); end if;
  return r;
end $$;

create or replace function public.import_products(p_rows jsonb, p_file text default '') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); r jsonb; f jsonb; ok jsonb := '[]'; upd jsonb := '[]'; errs text[] := '{}';
  names text[] := '{}'; skus text[] := '{}'; codes text[] := '{}'; seen uuid[] := '{}'; b text[]; n int := 0; nu int := 0; stock int := 0; q int; s text;
  pid uuid; newcats int := 0; c text; ex public.products; old public.products; nw public.products; oc public.product_costs; nc public.product_costs; changed int := 0;
  val numeric := 0; nstock int := 0; what text[] := '{}';
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'There are no rows to import'; end if;
  if jsonb_array_length(p_rows) > 5000 then raise exception 'Import at most 5000 items at a time'; end if;
  -- categories named in the sheet are created if they don't exist yet
  for c in select distinct btrim(e->>'category') from jsonb_array_elements(p_rows) e where btrim(coalesce(e->>'category','')) <> '' loop
    if length(c) <= 30 and not exists (select 1 from categories where lower(name) = lower(c)) then
      insert into categories (name) values (c); newcats := newcats + 1;
    end if;
  end loop;
  for r in select * from jsonb_array_elements(p_rows) loop
    begin
      s := nullif(btrim(coalesce(r->>'sku','')), '');
      b := app.barcode_list(r->>'barcode');
      -- an item already in the catalogue: by its code, else its name, else one of its barcodes
      ex := null;
      if s is not null then select * into ex from products where active and lower(sku) = lower(s); end if;
      if ex.id is null then select * into ex from products where active and lower(name) = lower(btrim(regexp_replace(coalesce(r->>'name',''), '\s+', ' ', 'g'))); end if;
      if ex.id is null and cardinality(b) > 0 then select * into ex from products where active and barcodes && b order by name limit 1; end if;
      -- what its row leaves empty (cost, prices, pcs per carton, category), it keeps
      if ex.id is not null and not ex.is_bundle then r := app.import_fill(r, ex); end if;
      f := app.product_fields(r);
      q := case when (f->>'is_bundle')::boolean then 0 else app.int_or_raise(r->>'open_cartons','Opening cartons') * (f->>'per_carton')::int end
           + app.int_or_raise(r->>'open_pcs','Opening pcs');
      if ex.id is not null then
        if ex.is_bundle then raise exception '% is a mixed set: change it in the item form', ex.name; end if;
        if ex.id = any(seen) then raise exception '% is on more than one row', ex.name; end if;
        -- the row's barcodes may not belong to another item
        if cardinality(b) > 0 and exists (select 1 from products where barcodes && b and id <> ex.id) then
          raise exception 'a barcode of % belongs to another item', ex.name;
        end if;
        seen := seen || ex.id;
        upd := upd || jsonb_build_object('id', ex.id, 'f', f, 'barcode', array_to_string(b, ';'), 'qty', q,
          'reorder', case when coalesce(r->>'reorder','') = '' then ex.reorder else app.int_or_raise(r->>'reorder','Reorder') end);
        continue;
      end if;
      if lower(f->>'name') = any(names) then raise exception '% is on more than one row', f->>'name'; end if;
      if s is not null and lower(s) = any(skus) then raise exception 'code % is on more than one row', s; end if;
      if cardinality(b) > 0 and b && codes then raise exception 'a barcode of % is on another row', f->>'name'; end if;
      if s is not null and exists (select 1 from products where lower(sku) = lower(s)) then raise exception 'code % belongs to an archived item', s; end if;
      if cardinality(b) > 0 and exists (select 1 from products where barcodes && b) then raise exception 'a barcode of % belongs to an archived item', f->>'name'; end if;
      names := names || lower(f->>'name'); if s is not null then skus := skus || lower(s); end if; codes := codes || b;
      ok := ok || jsonb_build_object('f', f, 'sku', s, 'barcode', array_to_string(b, ';'), 'qty', q,
        'reorder', case when coalesce(r->>'reorder','') = '' then (f->>'per_carton')::int else app.int_or_raise(r->>'reorder','Reorder') end);
    exception when raise_exception then
      errs := errs || format('row %s: %s', coalesce(r->>'row','?'), sqlerrm);
    end;
  end loop;
  if array_length(errs, 1) > 0 then
    raise exception 'Nothing was imported. Fix these rows first: %', array_to_string(errs[1:8], '; ');
  end if;
  -- new items
  for r in select * from jsonb_array_elements(ok) loop
    pid := app.insert_product(r->'f', r->>'sku', (r->>'qty')::int, (r->>'reorder')::int, 'Excel import', u);
    perform app.set_barcode(pid, r->>'barcode');
    -- its opening stock goes into the one voucher of this import, at its cost
    if (r->>'qty')::int > 0 then val := val + (r->>'qty')::int * coalesce((r->'f'->>'cost_usd')::numeric, 0); nstock := nstock + 1; end if;
    n := n + 1; stock := stock + (r->>'qty')::int;
  end loop;
  -- items already in the catalogue: the row's details (not the name or code), new barcodes added, the stock added
  for r in select * from jsonb_array_elements(upd) loop
    pid := (r->>'id')::uuid; f := r->'f';
    select * into old from products where id = pid for update;
    update products set category = f->>'category', stock_unit = f->>'stock_unit', per_carton = (f->>'per_carton')::int,
      price_usd = (f->>'price_usd')::numeric, dozen_usd = (f->>'dozen_usd')::numeric, half_dozen_usd = (f->>'half_dozen_usd')::numeric,
      carton_usd = (f->>'carton_usd')::numeric, reorder = (r->>'reorder')::int, updated_at = now()
    where id = pid returning * into nw;
    select * into oc from product_costs where product_id = pid;
    -- a new cost revalues the stock already held (the cost_books trigger), before the new stock comes in at it
    insert into product_costs (product_id, carton_cost_usd, net_cost_usd, cost_usd)
    values (pid, (f->>'carton_cost_usd')::numeric, (f->>'net_cost_usd')::numeric, (f->>'cost_usd')::numeric)
    on conflict (product_id) do update set carton_cost_usd = excluded.carton_cost_usd, net_cost_usd = excluded.net_cost_usd, cost_usd = excluded.cost_usd
    returning * into nc;
    if coalesce(r->>'barcode', '') <> '' then
      perform app.set_barcode(pid, array_to_string(array(select distinct x from unnest(coalesce(old.barcodes, '{}') || string_to_array(r->>'barcode', ';')) x where x <> ''), ';'));
    end if;
    if (r->>'qty')::int > 0 then
      update products set wh_qty = wh_qty + (r->>'qty')::int where id = pid;
      insert into purchases (product_id, qty, supplier, by_id, by_name) values (pid, (r->>'qty')::int, 'Excel import', u.id, u.name);
      val := val + (r->>'qty')::int * coalesce(nc.cost_usd, 0); nstock := nstock + 1;
      stock := stock + (r->>'qty')::int;
    end if;
    if app.units_text(old) <> app.units_text(nw) or oc.cost_usd is distinct from nc.cost_usd or old.category <> nw.category then
      changed := changed + 1;
      -- the changes go into the one activity line of this import
      if changed <= 40 then what := what || format('%s%s%s', nw.name,
        case when app.units_text(old) <> app.units_text(nw) then format(' prices %s to %s', app.units_text(old), app.units_text(nw)) else '' end,
        case when oc.cost_usd is distinct from nc.cost_usd then format(' cost per pc %s to %s', app.usd(coalesce(oc.cost_usd, 0)), app.usd(nc.cost_usd)) else '' end); end if;
    end if;
    nu := nu + 1;
  end loop;
  -- the stock of the whole import: one opening voucher at cost (store stock against opening balances), not one per item
  if round(val, 2) > 0 then
    perform app.post('opening', current_date, left(format('Opening stock from Excel import: %s items, %s pcs%s', nstock, stock,
        case when coalesce(p_file,'') <> '' then ' (' || left(p_file, 60) || ')' else '' end), 200), 'Excel import', null, null,
      jsonb_build_array(jsonb_build_object('code', 'INV_STORE', 'side', 'Dr', 'amount', round(val, 2)),
                        jsonb_build_object('code', 'OPENING', 'side', 'Cr', 'amount', round(val, 2))), u.name);
  end if;
  perform app.log(u, left(format('Imported from Excel: %s new items, %s items updated%s%s%s%s', n, nu, case when stock > 0 then format(', %s pcs of stock added', stock) else '' end,
    case when newcats > 0 then format(', %s new categories', newcats) else '' end,
    case when coalesce(p_file,'') <> '' then ' (' || left(p_file, 60) || ')' else '' end,
    case when changed > 0 then format('. Prices or costs changed on %s: %s%s', changed, array_to_string(what, '; '), case when changed > 40 then '; …' else '' end) else '' end), 4000));
  return jsonb_build_object('imported', n, 'updated', nu, 'changed', changed, 'stock', stock, 'skipped', '[]'::jsonb, 'new_categories', newcats);
end $$;
alter function public.import_products(jsonb, text) set plan_cache_mode = force_custom_plan;
alter function public.stock_in_shops(uuid[], jsonb, jsonb, text, text) set plan_cache_mode = force_custom_plan;
alter function app.set_barcode(uuid, text) set plan_cache_mode = force_custom_plan;
alter function app.insert_product(jsonb, text, int, int, text, public.profiles) set plan_cache_mode = force_custom_plan;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.import_products(jsonb, text) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;

alter function public.import_products(jsonb, text) set plan_cache_mode = force_custom_plan;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.import_products(jsonb, text) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
