-- QuickSales: items sold by weight, with quantities in kg up to 3 decimals.
-- - An item can be marked "Sold by weight" (Inventory, the item form). Its pc price is then the price of 1 kg, it is
--   sold by the kg only, and at the till its quantity can have up to 3 decimals: 0.555 kg of apples at 3 000 CDF a kg
--   is 1 665 CDF (the price × the weight, rounded to the Franc). Its stock is in kg, with decimals.
-- - Quantities in the shops' stock and on invoices can now have decimals (whole for every other item, as before).
-- Already running QuickSales? Run this file once, after 20261210000001_till_passcode_names.sql. It changes no amounts.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'till_passcode') then
    raise exception 'Run supabase/migrations/20261210000001_till_passcode_names.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

alter table public.products add column if not exists by_weight boolean not null default false;
-- quantities with decimals: kg of an item sold by weight (every other item stays whole)
alter table public.shop_stock alter column qty type numeric;
alter table public.invoice_items alter column qty type numeric;

-- a sale's quantity: whole (1 or more), or for an item sold by weight kg above 0 with at most 3 decimals
create or replace function app.sale_qty(pr public.products, t text) returns numeric
language plpgsql stable as $$
declare q int;
begin
  if pr.by_weight then
    if coalesce(t, '') !~ '^\d{1,7}(\.\d{1,3})?$' then
      raise exception '%: enter the weight in kg, above 0, with at most 3 decimals (e.g. 0.555)', pr.name;
    end if;
    if t::numeric <= 0 then raise exception '%: enter the weight in kg, above 0, with at most 3 decimals (e.g. 0.555)', pr.name; end if;
    return trim_scale(t::numeric);
  end if;
  q := app.int_or_raise(t, 'Quantity');
  if q < 1 then raise exception 'Quantity must be 1 or more'; end if;
  return q;
end $$;
-- a sale line's unit: an item sold by weight is sold by the kg (its pc price is the price of 1 kg)
create or replace function app.sale_unit(pr public.products, p_unit text, mult int, piece boolean) returns text
language plpgsql stable as $$
begin
  if pr.by_weight then
    if coalesce(piece, false) or coalesce(mult, 1) <> 1 then raise exception '% is sold by weight, by the kg', pr.name; end if;
    return 'kg';
  end if;
  return app.unit_named(pr, p_unit, mult, piece);
end $$;

-- stock out of and back into a shop, for quantities with decimals (a piece of a set stays whole)
drop function if exists app.take(uuid, uuid, int, int, boolean, int);
create or replace function app.take(p_shop uuid, p_product uuid, p_qty numeric, p_mult int, p_piece boolean, p_per int)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare per int := greatest(coalesce(p_per,1),1); n int := p_qty::int;
begin
  insert into shop_stock (shop_id, product_id) values (p_shop, p_product) on conflict do nothing;
  if p_piece then
    update shop_stock set qty = qty - (open_pieces + n) / per, open_pieces = (open_pieces + n) % per
     where shop_id = p_shop and product_id = p_product;
  else
    update shop_stock set qty = qty - p_qty * p_mult where shop_id = p_shop and product_id = p_product;
  end if;
end $$;
drop function if exists app.give_back(uuid, uuid, int, int, boolean, int);
create or replace function app.give_back(p_shop uuid, p_product uuid, p_qty numeric, p_mult int, p_piece boolean, p_per int)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare per int := greatest(coalesce(p_per,1),1); n int := p_qty::int;
begin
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
end $$;

-- the Admin marks an item as sold by weight (or not)
create or replace function public.set_by_weight(p_id uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); pr public.products;
begin
  select * into pr from products where id = p_id for update;
  if not found then raise exception 'Item not found'; end if;
  if coalesce(p_on, false) = pr.by_weight then return; end if;
  if p_on and pr.is_bundle then raise exception '% is a set: a set is not sold by weight', pr.name; end if;
  if p_on and coalesce(pr.price_usd, 0) <= 0 then raise exception 'Give % a pc price first: sold by weight, it is the price of 1 kg', pr.name; end if;
  if not p_on and exists (select 1 from shop_stock where product_id = p_id and qty <> trunc(qty)) then
    raise exception '% has stock with decimals (kg): count it in whole units before it is sold by the pc again', pr.name;
  end if;
  update products set by_weight = coalesce(p_on, false) where id = p_id;
  perform app.log(u, format('%s %s', pr.name, case when p_on then 'is sold by weight (its pc price is the price of 1 kg)' else 'is no longer sold by weight' end));
end $$;

-- ---------- sales: an item sold by weight by the kg, the line the price × the weight ----------
create or replace function public.submit_invoice(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','till'); iid uuid := (p->>'id')::uuid; ex public.invoices; dv public.devices; s public.shops;
  cashier public.profiles; seq int; r numeric := app.num(p->>'rate'); vr numeric := app.num(p->>'vat_rate'); dp numeric; t timestamptz;
  da bigint := app.num(p->>'disc')::bigint;
  it jsonb; pr public.products; pc public.product_costs; ln int := 0; q numeric; mult int; piece boolean; price bigint; cur bigint; unit text; cost numeric;
  v_gross bigint := 0; v_disc bigint; v_total bigint; v_vat bigint; tend bigint; flag boolean := false;
  cust text := btrim(coalesce(p->>'customer','')); o public.sale_orders; oid uuid := (p->>'order_id')::uuid;
  pusd numeric := round(coalesce(app.num(p->>'paid_usd'), 0), 2); cusd numeric := coalesce(app.num(p->>'change_usd'), 0); pcdf bigint; ccdf bigint; ur numeric;
  sold text; printed text; revised boolean := false;
  vid uuid := nullif(p->>'vendeur_id', '')::uuid; vd public.vendeurs; v_due date; before jsonb; v_promo jsonb;
begin
  if iid is null then raise exception 'Invoice id is missing'; end if;
  select * into ex from invoices where id = iid;
  if found then
    if ex.shop_id <> u.shop_id then raise exception 'Invoice id already used'; end if;
    return jsonb_build_object('status', 'duplicate', 'no', ex.no);
  end if;
  -- a till operator sells only when the Admin turned the switch on, and never approves orders
  if u.role = 'till' then
    if not app.feature('till_sells') then raise exception 'You do not have permission for this action'; end if;
    if oid is not null then raise exception 'Only the shop admin approves orders'; end if;
    -- a discount from a till operator needs the Discount passcode from the Admin (checked below, once the amount is known)
  end if;
  -- goods on credit to a vendeur: the shop admin only, with Vendeurs turned on; the invoice is in the vendeur's name
  if vid is not null then
    if u.role <> 'shopadmin' then raise exception 'Only the shop admin gives goods on credit'; end if;
    if not app.feature('vendeurs') then raise exception 'Vendeurs (goods on credit) are not turned on in Settings'; end if;
    select * into vd from vendeurs where id = vid and shop_id = u.shop_id for update;
    if not found then raise exception 'Vendeur not found'; end if;
    if not vd.active then raise exception 'Vendeur % is inactive', vd.name; end if;
    if pusd > 0 or cusd > 0 then raise exception 'Goods on credit are not paid at the till'; end if;
    cust := vd.name;
    before := app.vendeur_state(vd);
  end if;
  perform app.check_customer(cust);
  select * into dv from devices where id = (p->>'device_id')::uuid and shop_id = u.shop_id for update;
  if not found then raise exception 'This till is not registered for your shop'; end if;
  select * into s from shops where id = u.shop_id;
  if coalesce(p->>'no','') !~ ('^' || s.code || '-' || dv.code || '-\d{6}$') then raise exception 'Invoice number does not match this till'; end if;
  seq := right(p->>'no', 6)::int;
  if oid is not null then
    select * into o from sale_orders where id = oid and shop_id = u.shop_id for update;
    if not found then raise exception 'The order being approved was not found'; end if;
    if o.status <> 'pending' then raise exception 'The order for % was already %', o.customer, o.status; end if;
    -- the invoice the till operator printed keeps its number: approving it never makes a second one
    if o.invoice_no is not null and (p->>'no' is distinct from o.invoice_no or dv.id is distinct from o.device_id) then
      raise exception 'This order was printed at the till as invoice %. Approve it with that number', o.invoice_no;
    end if;
  end if;
  select * into cashier from profiles where id = coalesce((p->>'cashier_id')::uuid, u.id) and shop_id = u.shop_id and role = 'shopadmin';
  if cashier.id is null then cashier := u; end if;
  if r is null or r <= 0 then raise exception 'Exchange rate is missing'; end if;
  if vr is null or vr < 0 or vr > 30 then raise exception 'VAT rate is not valid'; end if;
  -- the discount is a percentage, or an amount in CDF ("disc") whose percentage follows from the total
  dp := round(coalesce(app.num(p->>'disc_pct'), 0), 2);
  if dp < 0 or dp > 30 or da < 0 then raise exception 'Discount must be between 0%% and 30%%'; end if;
  t := coalesce((p->>'t')::timestamptz, now());
  if t > now() + interval '10 minutes' then t := now(); end if;
  if jsonb_typeof(p->'items') <> 'array' or jsonb_array_length(p->'items') = 0 then raise exception 'The sale has no items'; end if;
  insert into invoices (id, no, shop_id, device_id, cashier_id, cashier_name, t, rate, vat_rate, gross, disc_pct, disc, total, vat, ht, tendered, customer, order_id, prepared_by_name)
    values (iid, p->>'no', s.id, dv.id, cashier.id, cashier.name, t, r, vr, 0, dp, 0, 0, 0, 0, 0, cust, oid, o.created_by_name);
  for it in select * from jsonb_array_elements(p->'items') loop
    ln := ln + 1;
    select * into pr from products where id = (it->>'product_id')::uuid;
    if not found then raise exception 'Unknown item on line %', ln; end if;
    select * into pc from product_costs where product_id = pr.id;
    q := app.sale_qty(pr, it->>'qty');   -- whole, or kg with up to 3 decimals for an item sold by weight
    price := app.num(it->>'price')::bigint; if price is null or price <= 0 then raise exception 'Price missing on line %', ln; end if;
    piece := coalesce((it->>'piece')::boolean, false); mult := coalesce(app.num(it->>'mult'), 1)::int;
    unit := app.sale_unit(pr, it->>'unit', mult, piece);
    if piece then mult := 0; cost := coalesce(pc.cost_usd,0) / greatest(pr.pieces_per_set,1);
    else cost := coalesce(pc.cost_usd,0) * mult; end if;
    cur := app.unit_price(pr, unit, r);
    if price <> cur then flag := true; end if;
    insert into invoice_items (invoice_id, line_no, product_id, name, unit, mult, piece, qty, price, line, cost_usd)
      values (iid, ln, pr.id, pr.name, unit, mult, piece, q, price, round(price * q)::bigint, cost);
    v_gross := v_gross + round(price * q)::bigint;
    perform app.take(s.id, pr.id, q, mult, piece, pr.pieces_per_set);
  end loop;
  if da is not null then
    if da * 100 > v_gross * 30 then raise exception 'Discount must be between 0%% and 30%%'; end if;
    v_disc := da; dp := case when v_gross > 0 then round(da * 100.0 / v_gross, 2) else 0 end;
  else
    v_disc := (round(v_gross * dp / 1000.0) * 10)::bigint;
  end if;
  if v_disc > 0 and u.role = 'till' then perform app.use_discount(u, p->>'discount_token', iid); end if;
  v_total := v_gross - v_disc; v_vat := round(v_total * vr / (100 + vr))::bigint;
  -- payment: Francs only, or (with "Accept payment in USD" on) dollars and Francs at the sale's rate
  if pusd < 0 or cusd < 0 or coalesce(app.num(p->>'paid_cdf'), 0) < 0 then raise exception 'Amounts received cannot be negative'; end if;
  if cusd <> trunc(cusd) then raise exception 'Dollars given back must be whole dollars'; end if;
  if (pusd > 0 or cusd > 0) and not app.feature('usd_pay') then raise exception 'Payment in USD is not turned on'; end if;
  -- dollars are worth the INTERNAL rate here, not the sales rate: what the shop gives for a dollar over the counter.
  -- The till sends the rate it used, so a sale made offline keeps the rate of its moment.
  ur := coalesce(app.num(p->>'usd_rate'), (select book_rate from settings where id = 1), r);
  if ur is null or ur <= 0 then raise exception 'Exchange rate for dollars is missing'; end if;
  -- goods on credit count at this internal rate: one typed for a past sale is checked for a typing slip
  if vid is not null and (ur < (select coalesce(nullif(book_rate, 0), rate) from settings where id = 1) / 2 or ur > (select coalesce(nullif(book_rate, 0), rate) from settings where id = 1) * 2) then
    raise exception 'Check the internal rate: % FC is far from the internal rate in Settings', trim_scale(ur);
  end if;
  if vid is not null then
    -- on credit: nothing is paid at the till; the vendeur owes the total, due after their credit days
    if pusd > 0 or cusd > 0 then raise exception 'Goods on credit are not paid at the till'; end if;
    tend := 0; pcdf := 0; ccdf := 0;
    v_due := (t at time zone (select tz from settings where id = 1))::date + vd.credit_days;
  else
    if pusd > 0 then
      pcdf := coalesce(app.num(p->>'paid_cdf'), 0)::bigint;
      tend := pcdf + round(pusd * ur)::bigint;
    else
      tend := coalesce(app.num(p->>'tendered')::bigint, v_total);
      pcdf := tend;
    end if;
    if tend < v_total then raise exception 'Cash received is less than the total'; end if;
    if cusd > pusd then raise exception 'Dollars given back cannot be more than the dollars received'; end if;
    if round(cusd * ur) > tend - v_total then raise exception 'Dollars given back are more than the change'; end if;
    ccdf := (tend - v_total) - round(cusd * ur)::bigint;
  end if;
  -- changed at approval: other lines, quantities, units or prices than printed, or another discount
  if o.invoice_no is not null then
    select string_agg(ii.product_id::text || ':' || ii.unit || ':' || ii.mult || ':' || ii.piece || ':' || trim_scale(ii.qty) || ':' || ii.price, ','
      order by ii.product_id::text, ii.unit, ii.mult, ii.piece, ii.qty, ii.price)
      into sold from invoice_items ii where ii.invoice_id = iid;
    -- the unit by name (a half carton can be as many pcs as a dozen); orders saved before it was kept get it from mult
    select string_agg(y.pid || ':' || y.un || ':' || y.m || ':' || y.pc || ':' || y.q || ':' || y.pr, ',' order by y.pid, y.un, y.m, y.pc, y.q, y.pr)
      into printed from (select x->>'product_id' pid, coalesce(x->>'unit', app.unit_of(px, (x->>'mult')::int, (x->>'piece')::boolean)) un,
        (x->>'mult')::int m, (x->>'piece')::boolean pc, trim_scale((x->>'qty')::numeric) q, (x->>'price')::bigint pr
        from jsonb_array_elements(o.items) x join products px on px.id = (x->>'product_id')::uuid) y;
    revised := v_disc is distinct from coalesce(o.disc, 0) or v_total is distinct from o.total or sold is distinct from printed;
  end if;
  update invoices set gross = v_gross, disc_pct = dp, disc = v_disc, total = v_total, vat = v_vat, ht = v_total - v_vat, tendered = tend, change = case when vid is null then tend - v_total else 0 end, vendeur_id = vid, due_date = v_due,
    paid_usd = pusd, paid_cdf = pcdf, change_usd = cusd::int, change_cdf = ccdf, usd_rate = ur, price_flag = flag,
    revised_from = case when revised then o.total end
    where id = iid;
  update devices set last_seq = greatest(last_seq, seq) where id = dv.id;
  if oid is not null then
    update sale_orders set status = 'approved', reviewed_by_name = cashier.name, reviewed_at = now(), invoice_id = iid where id = oid;
  end if;
  -- promo items given with the goods: from the shop's stock, not on the invoice
  if vid is not null and jsonb_typeof(p->'promo') = 'array' and jsonb_array_length(p->'promo') > 0 then
    v_promo := app.add_promo(u, vd, iid, p->'promo', r, p->>'promo_note');
  end if;
  perform app.log(u, format('Invoice %s for %s, %s, %s%s%s', p->>'no', coalesce(nullif(cust, ''), 'walk-in'),
    case when vid is null then 'cash' else format('on credit%s at %s, due %s%s',
      case when (t at time zone (select tz from settings where id = 1))::date < (now() at time zone (select tz from settings where id = 1))::date
        then ' dated ' || to_char((t at time zone (select tz from settings where id = 1))::date, 'DD/MM/YYYY') else '' end, trim_scale(ur), to_char(v_due, 'DD/MM/YYYY'),
      case when (before->>'balance')::numeric + round(v_total / ur, 2) > vd.credit_limit_usd then format(', over the credit limit of %s', app.usd(vd.credit_limit_usd)) else '' end
      || case when (before->>'overdue')::boolean then format(', %s overdue', app.usd((before->>'overdue_amount')::numeric)) else '' end
      || case when v_promo is not null then format(', promo items %s (%s)', app.fc((v_promo->>'value')::bigint), v_promo->>'no') else '' end) end,
    app.fc(v_total), case when v_disc > 0 then format(', discount %s (%s%%)', app.fc(v_disc), trim_scale(dp)) else '' end,
    case when oid is not null then ' (order from ' || o.created_by_name || ' approved' || case when revised then ', changed from ' || app.fc(o.total) else '' end || ')' else '' end));
  return jsonb_build_object('status', 'ok', 'no', p->>'no', 'total', v_total, 'price_flag', flag, 'revised', revised, 'due_date', v_due, 'promo', v_promo,
    'vendeur', case when vid is not null then app.vendeur_state(vd) end);
end $$;


create or replace function public.submit_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('till','shopadmin'); oid uuid := (p->>'id')::uuid; ex public.sale_orders; cust text := btrim(coalesce(p->>'customer',''));
  it jsonb; pr public.products; items jsonb := '[]'; q numeric; n numeric := 0; piece boolean; mult int; price bigint; un text;
  ino text := nullif(btrim(coalesce(p->>'no','')), ''); dv public.devices; s public.shops; r numeric := app.num(p->>'rate'); vr numeric := app.num(p->>'vat_rate'); tot bigint := 0;
  dp numeric := round(coalesce(app.num(p->>'disc_pct'), 0), 2); da bigint := app.num(p->>'disc')::bigint; v_disc bigint := 0;
begin
  if oid is null then raise exception 'Order id is missing'; end if;
  select * into ex from sale_orders where id = oid;
  if found then
    if ex.shop_id <> u.shop_id then raise exception 'Order id already used'; end if;
    return jsonb_build_object('status', 'duplicate');
  end if;
  perform app.check_customer(cust);
  if jsonb_typeof(p->'items') <> 'array' or jsonb_array_length(p->'items') = 0 then raise exception 'The order has no items'; end if;
  if ino is not null then
    select * into dv from devices where id = (p->>'device_id')::uuid and shop_id = u.shop_id for update;
    if not found then raise exception 'This till is not registered for your shop'; end if;
    select * into s from shops where id = u.shop_id;
    if ino !~ ('^' || s.code || '-' || dv.code || '-\d{6}$') then raise exception 'Invoice number does not match this till'; end if;
    if exists (select 1 from invoices where no = ino) or exists (select 1 from sale_orders where invoice_no = ino) then
      raise exception 'Invoice number % is already used', ino;
    end if;
    if r is null or r <= 0 then raise exception 'Exchange rate is missing'; end if;
    if vr is null or vr < 0 or vr > 30 then raise exception 'VAT rate is not valid'; end if;
  end if;
  for it in select * from jsonb_array_elements(p->'items') loop
    select * into pr from products where id = (it->>'product_id')::uuid;
    if not found then raise exception 'Unknown item in the order'; end if;
    q := app.sale_qty(pr, it->>'qty');
    piece := coalesce((it->>'piece')::boolean, false); mult := coalesce(app.num(it->>'mult'), 1)::int;
    un := app.sale_unit(pr, it->>'unit', mult, piece);
    if piece then mult := 0; end if;
    if ino is not null then
      price := app.num(it->>'price')::bigint;
      if price is null or price <= 0 then raise exception 'Price missing for %', pr.name; end if;
      items := items || jsonb_build_object('product_id', pr.id, 'unit', un, 'mult', mult, 'piece', piece, 'qty', q, 'price', price);
      tot := tot + round(price * q)::bigint;
    else
      items := items || jsonb_build_object('product_id', pr.id, 'unit', un, 'mult', mult, 'piece', piece, 'qty', q);
    end if;
    n := n + q;
  end loop;
  -- a discount on the invoice printed at the till: a till operator needs the Discount passcode from the Admin
  if dp <> 0 or coalesce(da, 0) <> 0 then
    if ino is null then raise exception 'A discount needs the invoice printed at the till'; end if;
    if dp < 0 or dp > 30 or da < 0 or da * 100 > tot * 30 then raise exception 'Discount must be between 0%% and 30%%'; end if;
    if da is not null then v_disc := da; dp := case when tot > 0 then round(da * 100.0 / tot, 2) else 0 end;
    else v_disc := (round(tot * dp / 1000.0) * 10)::bigint; end if;
    if v_disc > 0 and u.role = 'till' then perform app.use_discount(u, p->>'discount_token', oid); end if;
  end if;
  insert into sale_orders (id, shop_id, customer, items, created_by, created_by_name, created_at, invoice_no, device_id, rate, vat_rate, total, disc)
    values (oid, u.shop_id, cust, items, u.id, u.name, least(coalesce((p->>'t')::timestamptz, now()), now()),
            ino, dv.id, case when ino is not null then r end, case when ino is not null then vr end, case when ino is not null then tot - v_disc end, v_disc);
  if ino is not null then
    update devices set last_seq = greatest(last_seq, right(ino, 6)::int) where id = dv.id;
    perform app.log(u, format('Invoice %s for %s printed at the till, waiting for approval, %s items, %s%s', ino, coalesce(nullif(cust, ''), 'walk-in'), n, app.fc(tot - v_disc),
      case when v_disc > 0 then format(', discount %s (%s%%) with the passcode', app.fc(v_disc), trim_scale(dp)) else '' end));
  else
    perform app.log(u, format('Order for %s sent for approval, %s items', coalesce(nullif(cust, ''), 'walk-in'), n));
  end if;
  return jsonb_build_object('status', 'ok');
end $$;


create or replace function public.edit_invoice(p_id uuid, p_lines jsonb, p_disc numeric, p_reason text, p_disc_amount bigint default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); inv public.invoices; it record; x jsonb; li public.invoice_items; pr public.products; pc public.product_costs;
  v_piece boolean; v_mult int; v_unit text; v_price bigint; v_cost numeric; changed text[] := '{}';
  v_gross bigint; v_disc bigint; v_total bigint; v_vat bigint; dp numeric := round(coalesce(p_disc, 0), 2);
begin
  select * into inv from invoices where id = p_id and shop_id = u.shop_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if length(btrim(coalesce(p_reason,''))) < 4 then raise exception 'Write a short reason for the change'; end if;
  if dp < 0 or dp > 30 or p_disc_amount < 0 then raise exception 'Discount must be between 0%% and 30%%'; end if;
  if jsonb_typeof(p_lines) <> 'array' then raise exception 'The lines are missing'; end if;
  -- whole quantities, or kg with up to 3 decimals for an item sold by weight (checked once the lines are in)
  if exists (select 1 from jsonb_array_elements(p_lines) e where coalesce(e->>'qty','') !~ '^\d{1,7}(\.\d{1,3})?$') then
    raise exception 'Quantities must be whole numbers';
  end if;
  for it in select i.*, p.pieces_per_set from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id loop
    perform app.give_back(inv.shop_id, it.product_id, it.qty, it.mult, it.piece, it.pieces_per_set);
  end loop;
  for x in select * from jsonb_array_elements(p_lines) loop
    select * into li from invoice_items where invoice_id = p_id and line_no = (x->>'line_no')::int;
    if not found or not (x ? 'mult' or x ? 'piece' or x ? 'unit') then continue; end if;
    v_piece := coalesce((x->>'piece')::boolean, li.piece);
    v_mult := case when v_piece then 0 else coalesce(app.num(x->>'mult')::int, li.mult) end;
    select * into pr from products where id = li.product_id;
    if pr.by_weight then continue; end if;   -- sold by weight: always by the kg
    select * into pc from product_costs where product_id = pr.id;
    v_unit := app.unit_named(pr, x->>'unit', v_mult, v_piece);
    if v_unit = li.unit and v_piece is not distinct from li.piece and v_mult = li.mult then continue; end if;
    v_price := app.unit_price(pr, v_unit, inv.rate);
    if v_price <= 0 then raise exception '% has no price for %', pr.name, v_unit; end if;
    v_cost := case when v_piece then coalesce(pc.cost_usd,0) / greatest(pr.pieces_per_set,1) else coalesce(pc.cost_usd,0) * v_mult end;
    update invoice_items set unit = v_unit, mult = v_mult, piece = v_piece, price = v_price, cost_usd = v_cost where invoice_id = p_id and line_no = li.line_no;
    changed := changed || format('%s %s to %s', li.name, li.unit, v_unit);
  end loop;
  update invoice_items i set qty = trim_scale((e->>'qty')::numeric), line = round(i.price * (e->>'qty')::numeric)::bigint
    from jsonb_array_elements(p_lines) e where i.invoice_id = p_id and i.line_no = (e->>'line_no')::int and (e->>'qty')::numeric > 0;
  delete from invoice_items i where i.invoice_id = p_id and not exists
    (select 1 from jsonb_array_elements(p_lines) e where (e->>'line_no')::int = i.line_no and (e->>'qty')::numeric > 0);
  if exists (select 1 from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id and not p.by_weight and i.qty <> trunc(i.qty)) then
    raise exception 'Quantities must be whole numbers';
  end if;
  if not exists (select 1 from invoice_items where invoice_id = p_id) then raise exception 'Keep at least one line on the invoice'; end if;
  for it in select i.*, p.pieces_per_set from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id loop
    perform app.take(inv.shop_id, it.product_id, it.qty, it.mult, it.piece, it.pieces_per_set);
  end loop;
  select sum(line) into v_gross from invoice_items where invoice_id = p_id;
  -- a percentage (the amount rounded to 10 CDF), or an amount whose percentage follows from the new total
  if p_disc_amount is not null then
    if p_disc_amount * 100 > v_gross * 30 then raise exception 'Discount must be between 0%% and 30%%'; end if;
    v_disc := p_disc_amount; dp := case when v_gross > 0 then round(p_disc_amount * 100.0 / v_gross, 2) else 0 end;
  else
    v_disc := (round(v_gross * dp / 1000.0) * 10)::bigint;
  end if;
  v_total := v_gross - v_disc; v_vat := round(v_total * inv.vat_rate / (100 + inv.vat_rate))::bigint;
  update invoices set gross = v_gross, disc_pct = dp, disc = v_disc, total = v_total,
    vat = v_vat, ht = v_total - v_vat, tendered = v_total, change = 0 where id = p_id;
  insert into invoice_edits (invoice_id, by_id, by_name, reason, from_total, to_total) values (p_id, u.id, u.name, btrim(p_reason), inv.total, v_total);
  perform app.log(u, format('Invoice %s edited by %s: %s to %s%s, %s', inv.no, u.name, app.fc(inv.total), app.fc(v_total),
    case when array_length(changed, 1) > 0 then ', unit ' || array_to_string(changed, ', ') else '' end, btrim(p_reason)));
  return jsonb_build_object('from_total', inv.total, 'to_total', v_total);
end $$;


-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.set_by_weight(uuid, boolean), public.submit_invoice(jsonb), public.submit_order(jsonb),
  public.edit_invoice(uuid, jsonb, numeric, text, bigint) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
