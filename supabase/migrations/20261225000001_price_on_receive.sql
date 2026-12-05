-- QuickSales: the selling price per pc can be changed while receiving goods.
-- - Settings → Stock: "Update selling prices when goods are received". With it on, the Admin's Receive goods window has a
--   "New price per pc" column: a price typed there becomes the item's selling price per pc in Inventory when the goods are
--   saved (the tills take it like any price change). An empty box keeps the price the item has. The cost is not changed.
-- - In the item list, Enter in the search box goes to the item's quantity, Enter there to the next box on its line (the
--   new price, then the unit price of the bill if shown), and Enter in the last one back to the search box.
-- Already running QuickSales? Run this file once, after 20261224000001_import_keeps_blanks.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = 'import_fill') then
    raise exception 'Run supabase/migrations/20261224000001_import_keeps_blanks.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- new selling prices per pc for items of a goods receipt: [{product_id, price}]
create or replace function app.receive_prices(gid uuid, p_prices jsonb, u public.profiles) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare x record; old public.products; nw public.products; g public.grns;
begin
  if not app.feature('price_on_receive') then raise exception 'Updating selling prices at goods in is turned off. The Admin turns it on in Settings'; end if;
  if u.role <> 'admin' then raise exception 'Only the Admin changes selling prices'; end if;
  if jsonb_typeof(p_prices) <> 'array' then raise exception 'The new prices are missing'; end if;
  select * into g from grns where id = gid;
  for x in select (e->>'product_id')::uuid as product_id, e->>'price' as raw, app.num(e->>'price') as price from jsonb_array_elements(p_prices) e loop
    select * into old from products where id = x.product_id and active for update;
    if not found then raise exception 'One of the items was not found'; end if;
    if not exists (select 1 from grn_items where grn_id = gid and product_id = x.product_id) then
      raise exception 'A new price is only for an item received on this receipt (%)', old.name;
    end if;
    if old.is_bundle then raise exception '% is a mixed set: change its price in Inventory', old.name; end if;
    if x.price is null or x.price <= 0 then raise exception 'The new price of % must be a number above 0', old.name; end if;
    if round(x.price, 4) = old.price_usd then continue; end if;
    update products set price_usd = round(x.price, 4), updated_at = now() where id = old.id returning * into nw;
    perform app.log(u, format('Prices changed for %s at %s: %s to %s', nw.name, g.no, app.units_text(old), app.units_text(nw)));
  end loop;
end $$;

-- the receipt saves the new prices with the goods, all in one go
create or replace function public.receive_goods(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','whop'); sup public.suppliers; gid uuid; gno text; v numeric; n int; pv numeric := 0; pn int := 0;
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
  if not exists (select 1 from app.lines(p->'lines')) then raise exception 'Enter a quantity for at least one item'; end if;
  if (select count(*) from products where active and id in (select product_id from app.lines(p->'lines'))) <> (select count(*) from app.lines(p->'lines')) then
    raise exception 'One of the items was not found';
  end if;
  -- promo items: free from the supplier, added to the stock but not on the bill
  if jsonb_typeof(promo) <> 'array' then raise exception 'The promo items are missing'; end if;
  if jsonb_array_length(promo) > 0 and (select count(*) from products where active and id in (select product_id from app.lines(promo))) <> (select count(*) from app.lines(promo)) then
    raise exception 'One of the promo items was not found';
  end if;
  gno := 'GRN-' || lpad(nextval('grn_seq')::text, 4, '0');
  insert into grns (no, supplier_id, ref, note, received_by_name, shop_id) values (gno, sup.id, left(btrim(coalesce(p->>'ref','')), 60), left(btrim(coalesce(p->>'note','')), 120), u.name, sid)
    returning id into gid;
  insert into grn_items (grn_id, product_id, qty, std_cost_usd)
    select gid, l.product_id, l.qty, coalesce(c.cost_usd, 0) from app.lines(p->'lines') l left join product_costs c on c.product_id = l.product_id;
  perform app.grn_units(gid, p->'lines');
  if jsonb_array_length(promo) > 0 then
    insert into grn_promo_items (grn_id, product_id, qty, std_cost_usd)
      select gid, l.product_id, l.qty, coalesce(c.cost_usd, 0) from app.lines(promo) l left join product_costs c on c.product_id = l.product_id;
  end if;
  if direct then
    insert into shop_stock (shop_id, product_id, qty) select sid, x.product_id, sum(x.qty) from
      (select * from app.lines(p->'lines') union all select * from app.grn_promo_lines(gid)) x group by x.product_id
      on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
    -- the shop admin is told what came in (promo items with the rest)
    perform app.stock_arrived(sid, 'goods_in', gno || ' from ' || sup.name, p->>'note', u.name, coalesce(p->'lines', '[]'::jsonb) || promo);
  else
    update products pr set wh_qty = pr.wh_qty + x.qty, updated_at = now()
      from (select y.product_id, sum(y.qty) qty from (select * from app.lines(p->'lines') union all select * from app.grn_promo_lines(gid)) y group by y.product_id) x
      where pr.id = x.product_id;
  end if;
  insert into purchases (product_id, qty, supplier, by_id, by_name) select l.product_id, l.qty, sup.name || ' ' || gno, u.id, u.name from app.lines(p->'lines') l;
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
end $$;

-- the new switch is kept when saved
create or replace function public.save_settings(p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); r numeric := app.num(p->>'rate'); v numeric := app.num(p->>'vat'); old numeric; c jsonb := '{}'; k text;
  br numeric := app.num(p->>'book_rate'); old_br numeric;
  fe jsonb := '{}'; cur jsonb;
  fb numeric := app.num(p->>'fx_buy_rate'); fs numeric := app.num(p->>'fx_sell_rate'); old_fb numeric; old_fs numeric;
begin
  if r is null or r <= 0 then raise exception 'Enter a valid exchange rate'; end if;
  if v is null or v < 0 or v > 30 then raise exception 'VAT must be between 0 and 30'; end if;
  if br is not null and br <= 0 then raise exception 'Enter a valid internal rate'; end if;
  foreach k in array array['name','address','phone','email','rccm','idnat','nif','footer'] loop
    c := c || jsonb_build_object(k, left(btrim(coalesce(p->'company'->>k, '')), case when k = 'footer' then 100 else 80 end));
  end loop;
  select rate, book_rate, coalesce(features, '{}'::jsonb), fx_buy_rate, fx_sell_rate into old, old_br, cur, old_fb, old_fs from settings where id = 1 for update;
  -- the rates of money changed at the counter: an older app that does not send them keeps them as they are
  fb := coalesce(fb, old_fb); fs := coalesce(fs, old_fs);
  if fb is not null and fb <= 0 or fs is not null and fs <= 0 then raise exception 'Enter valid buying and selling rates for dollars'; end if;
  if fb > fs then raise exception 'The buying rate for dollars (%) cannot be above the selling rate (%)', trim_scale(fb), trim_scale(fs); end if;
  -- a switch the app did not send keeps the value it has. Turning one off still works, because the app sends it as
  -- false; but an app that knows nothing about a switch can no longer turn it off by saving the page.
  foreach k in array array['customer_optional','barcode','till_sells','cash_change','usd_pay','one_copy','no_warehouse','vendeurs','money_exchange','cash_promo','till_passcode','bill_on_receive','stock_only','credit_edit','price_on_receive'] loop
    fe := fe || jsonb_build_object(k, coalesce((p->'features'->>k)::boolean, coalesce((cur->>k)::boolean, false)));
  end loop;
  br := coalesce(br, old_br);   -- an older app that does not send the internal rate keeps it as it is
  update settings set rate = r, book_rate = br, vat = v, company = c, features = fe, fx_buy_rate = fb, fx_sell_rate = fs, updated_at = now() where id = 1;
  if old_fb is distinct from fb or old_fs is distinct from fs then
    perform app.log(u, format('Money exchange rates changed: buying %s to %s, selling %s to %s', trim_scale(old_fb), trim_scale(fb), trim_scale(old_fs), trim_scale(fs)));
  end if;
  if old <> r then perform app.log(u, format('Sales rate changed %s to %s', old, r)); end if;
  if old_br <> br then perform app.log(u, format('Internal rate changed %s to %s', old_br, br)); end if;
  if old = r and old_br = br then perform app.log(u, 'Settings updated'); end if;
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.receive_goods(jsonb) to authenticated;
grant execute on function public.save_settings(jsonb) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
