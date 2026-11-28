-- QuickSales: a goods receipt remembers whether each item was counted in cartons or in pcs.
-- Receive goods from a supplier sends, for each item, whether its quantity was typed in cartons; the receipt keeps it
-- (the quantity itself stays in pcs, as before). The Admin's Enter bill then shows that item in cartons, with the
-- price of one carton, and the line total the cartons times that price; an item counted in pcs shows in pcs.
-- Receipts made before this update: an item whose quantity is a whole number of cartons shows in cartons.
-- A correction (Goods in, edit) keeps how each item was counted; a quantity that is no longer whole cartons shows in pcs.
-- Already running QuickSales? Run this file once, after 20261206000001_vendeur_sales.sql. It changes no amounts.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'vendeur_sale') then
    raise exception 'Run supabase/migrations/20261206000001_vendeur_sales.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

alter table public.grn_items add column if not exists in_cartons boolean not null default false;
-- receipts made before: whole cartons show in cartons
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'grn_units') then
    update public.grn_items i set in_cartons = true from public.products p
      where p.id = i.product_id and p.per_carton > 1 and not p.is_bundle and i.qty % p.per_carton = 0;
  end if;
end $$;

-- how each item of a receipt was counted, from the lines sent ("ctn": true or false); an item without it keeps what it
-- had. Cartons only for a whole number of cartons of an item with more than one pc in a carton.
create or replace function app.grn_units(gid uuid, lines jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update grn_items i set in_cartons =
      coalesce((select bool_or(coalesce((e->>'ctn')::boolean, false)) from jsonb_array_elements(coalesce(lines, '[]')) e
                where (e->>'product_id')::uuid = i.product_id and e ? 'ctn'), i.in_cartons)
      and p.per_carton > 1 and not p.is_bundle and i.qty % p.per_carton = 0
    from products p where p.id = i.product_id and i.grn_id = gid;
end $$;

create or replace function public.receive_goods(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','whop'); sup public.suppliers; gid uuid; gno text; v numeric; n int;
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
  gno := 'GRN-' || lpad(nextval('grn_seq')::text, 4, '0');
  insert into grns (no, supplier_id, ref, note, received_by_name, shop_id) values (gno, sup.id, left(btrim(coalesce(p->>'ref','')), 60), left(btrim(coalesce(p->>'note','')), 120), u.name, sid)
    returning id into gid;
  insert into grn_items (grn_id, product_id, qty, std_cost_usd)
    select gid, l.product_id, l.qty, coalesce(c.cost_usd, 0) from app.lines(p->'lines') l left join product_costs c on c.product_id = l.product_id;
  perform app.grn_units(gid, p->'lines');
  if direct then
    insert into shop_stock (shop_id, product_id, qty) select sid, l.product_id, l.qty from app.lines(p->'lines') l
      on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
    -- the shop admin is told what came in
    perform app.stock_arrived(sid, 'goods_in', gno || ' from ' || sup.name, p->>'note', u.name, p->'lines');
  else
    update products pr set wh_qty = pr.wh_qty + l.qty, updated_at = now() from app.lines(p->'lines') l where pr.id = l.product_id;
  end if;
  insert into purchases (product_id, qty, supplier, by_id, by_name) select l.product_id, l.qty, sup.name || ' ' || gno, u.id, u.name from app.lines(p->'lines') l;
  select sum(qty * std_cost_usd), sum(qty) into v, n from grn_items where grn_id = gid;
  perform app.post('goods_in', current_date, gno || ' from ' || sup.name || coalesce(', ' || nullif(btrim(p->>'ref'), ''), '') || into_txt, gno, 'grn', gid,
    jsonb_build_array(case when direct then jsonb_build_object('account', app.shop_acc('INV_SHOP', sid), 'side', 'Dr', 'amount', round(v, 2))
                           else jsonb_build_object('code', 'INV_STORE', 'side', 'Dr', 'amount', round(v, 2)) end,
                      jsonb_build_object('code', 'GRNI', 'side', 'Cr', 'amount', round(v, 2))), u.name);
  perform app.log(u, format('Received %s from %s: %s units%s, waiting for the bill', gno, sup.name, n, into_txt));
  return jsonb_build_object('id', gid, 'no', gno);
end $$;

create or replace function public.grn_detail(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','whop'); g public.grns; b public.vouchers; sl public.voucher_lines; vat numeric := 0;
begin
  select * into g from grns where id = p_id;
  if not found then raise exception 'Goods receipt not found'; end if;
  if g.bill_voucher_id is not null then
    select * into b from vouchers where id = g.bill_voucher_id;
    select * into sl from voucher_lines where voucher_id = b.id and account_id = (select account_id from suppliers where id = g.supplier_id) and side = 'Cr' limit 1;
    select coalesce(sum(amount), 0) into vat from voucher_lines l where l.voucher_id = b.id and l.account_id = app.acc('VAT_IN');
  end if;
  return jsonb_build_object('grn', to_jsonb(g), 'supplier', (select name from suppliers where id = g.supplier_id),
    'shop_name', (select name from shops where id = g.shop_id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'name', p.name, 'unit', p.stock_unit, 'qty', i.qty, 'cost', i.std_cost_usd, 'in_cartons', i.in_cartons, 'per_carton', p.per_carton) order by p.name), '[]')
      from grn_items i join products p on p.id = i.product_id where i.grn_id = g.id),
    'bill', case when b.id is not null then jsonb_build_object('voucher', b.no, 'bill_no', b.ref, 'bill_date', b.date, 'due_date', sl.due_date, 'currency', sl.currency, 'rate', sl.rate,
      'amount', sl.amount - vat, 'vat', vat) end,
    'locked', app.grn_locked(g),
    'claims', (select count(*) from supplier_returns sr where sr.bill_id = g.bill_voucher_id and sr.kind = 'short' and sr.status <> 'cancelled'));
end $$;

create or replace function public.edit_grn(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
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
  if exists (select 1 from jsonb_array_elements(nl) e where coalesce(app.num(e->>'qty'), -1) < 0 or app.num(e->>'qty') <> trunc(app.num(e->>'qty'))) then
    raise exception 'Quantities must be whole numbers of 0 or more';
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
    full join (select (e->>'product_id')::uuid as product_id, sum(app.num(e->>'qty'))::int as qty from jsonb_array_elements(nl) e group by 1) nn on nn.product_id = o.product_id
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
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.receive_goods(jsonb), public.grn_detail(uuid), public.edit_grn(jsonb) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
