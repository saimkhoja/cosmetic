-- QuickSales: changing the bill date of a goods receipt moves the receipt to that day.
-- When the Admin corrects a receipt and gives its bill another date, the goods count as received on that day:
-- the receipt's date, its goods-in voucher (and its promo items' voucher), the items' purchase history and the stock
-- that came into a shop (the stock report) move to it, as the bill already did. The supplier's statement, the payables
-- and the books follow the vouchers. The bill date cannot be after today. The activity log says what moved.
-- Already running QuickSales? Run this file once, after 20270108000001_operator_shifts.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'shop_operators') then
    raise exception 'Run supabase/migrations/20270108000001_operator_shifts.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

CREATE OR REPLACE FUNCTION public.edit_grn(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin','whop'); g public.grns; sup public.suppliers; lk text; x record; nl jsonb := coalesce(p->'lines', '[]');
  b jsonb := p->'bill'; cur text; r numeric; amt numeric; vat numeric; bdate date; due date; bno text; std numeric; base_total numeric; diff numeric; lines jsonb;
  oldv numeric; newv numeric; chg text[] := '{}'; n int; tz text; nd date; od date; nat timestamptz; moved boolean := false;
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
  -- a new bill date moves the whole receipt to that day, as if the goods were received then: the receipt, its goods-in
  -- (and promo) vouchers, the items' purchase history and what the shop was told came in. The bill follows below.
  if g.status = 'billed' and b ? 'bill_date' and nullif(b->>'bill_date', '') is not null then
    select settings.tz into tz from settings where id = 1;
    nd := (b->>'bill_date')::date;
    select date into od from vouchers where id = g.bill_voucher_id;
    if nd is distinct from od then
      if nd > (now() at time zone tz)::date then raise exception 'The bill date cannot be after today'; end if;
      chg := chg || format('bill date %s to %s', to_char(od, 'DD/MM/YYYY'), to_char(nd, 'DD/MM/YYYY'));
      if (g.received_at at time zone tz)::date <> nd then
        nat := least((nd + (g.received_at at time zone tz)::time) at time zone tz, now());
        chg := chg || format('goods received on %s instead of %s', to_char(nd, 'DD/MM/YYYY'), to_char(g.received_at at time zone tz, 'DD/MM/YYYY'));
        update grns set received_at = nat where id = g.id returning * into g;
        update vouchers set date = nd where source_type in ('grn', 'grn_promo') and source_id = g.id and status = 'posted';
        update purchases set at = nat where supplier like '% ' || g.no or supplier like '% ' || g.no || ' promo';
        update stock_arrivals set at = nat where grn_id = g.id;
        moved := true;
      end if;
    end if;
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
  return jsonb_build_object('id', g.id, 'no', g.no, 'value', round(newv, 2), 'n', n, 'moved', moved);
end $function$;

CREATE OR REPLACE FUNCTION public.edit_grn_promo(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.profiles := app.req('admin','whop'); g public.grns; sup public.suppliers; chg text[]; pv numeric; pn numeric; r jsonb;
begin
  select * into g from grns where id = (p->>'id')::uuid;
  if not found or g.status = 'cancelled' then raise exception 'Goods receipt not found'; end if;
  if g.status = 'billed' and u.role <> 'admin' then raise exception 'Only the Admin changes a receipt once its bill is entered'; end if;
  if p ? 'lines' then r := public.edit_grn(p - 'promo'); end if;
  select * into g from grns where id = g.id for update;
  chg := app.grn_set_promo(g, p->'promo', u);
  -- the receipt was moved to another day: its promo voucher too, also one made just now
  if coalesce((r->>'moved')::boolean, false) then
    update vouchers set date = (g.received_at at time zone (select tz from settings where id = 1))::date where source_type = 'grn_promo' and source_id = g.id and status = 'posted';
  end if;
  if cardinality(chg) > 0 then
    update grns set edited_by_name = u.name, edited_at = now() where id = g.id;
    select * into sup from suppliers where id = g.supplier_id;
    perform app.log(u, format('Promo items of %s from %s changed: %s', g.no, sup.name, array_to_string(chg, '; ')));
  end if;
  select coalesce(sum(qty * std_cost_usd), 0), coalesce(sum(qty), 0) into pv, pn from grn_promo_items where grn_id = g.id;
  return jsonb_build_object('id', g.id, 'no', g.no, 'changed', cardinality(chg), 'promo_units', pn, 'promo_value', round(pv, 2));
end $function$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.edit_grn(jsonb), public.edit_grn_promo(jsonb) to authenticated;
