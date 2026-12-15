-- QuickSales: a goods receipt can be moved to another supplier.
-- When the wrong supplier was chosen at the receipt, correcting it (Goods in → the pencil) can choose another one, also
-- once its bill is paid. Everything of the receipt goes to the new supplier and shows in its account:
--  * the receipt, its goods-in (and promo) voucher and the items' purchase history;
--  * its bill, same voucher number, now owed to the new supplier;
--  * the payments made on that bill (and debit notes set against it): the part paid on this bill moves to the new
--    supplier's account in the same voucher; a payment that also paid other bills of the old supplier is split, the
--    rest staying with the old supplier. Payments not set against the bill stay where they are.
-- Not while goods of the receipt are being returned or the bill has a claim for goods not received. Not to an
-- inactive supplier. The activity log says from which supplier to which, and which payments moved.
-- Already running QuickSales? Run this file once, after 20270109000001_bill_date_moves_receipt.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'edit_grn' and pg_get_functiondef(oid) like '%goods received on%') then
    raise exception 'Run supabase/migrations/20270109000001_bill_date_moves_receipt.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- moves a receipt, its vouchers, its bill and what was paid on the bill to another supplier; returns what changed
create or replace function app.grn_change_supplier(g public.grns, p_supplier uuid) returns text[]
language plpgsql security definer set search_path = public, pg_temp as $$
declare osup public.suppliers; nsup public.suppliers; al record; ln public.voucher_lines; left_ numeric; take numeric; amt numeric; paid text[] := '{}';
begin
  select * into osup from suppliers where id = g.supplier_id;
  select * into nsup from suppliers where id = p_supplier;
  if not found then raise exception 'Supplier not found'; end if;
  if nsup.id = osup.id then return '{}'; end if;
  if not nsup.active then raise exception '% is inactive', nsup.name; end if;
  if exists (select 1 from supplier_returns sr where sr.grn_id = g.id and sr.kind = 'return' and sr.status <> 'cancelled') then
    raise exception 'Goods of % are being returned to the supplier. Cancel that return first', g.no;
  end if;
  if g.bill_voucher_id is not null and exists (select 1 from supplier_returns sr where sr.bill_id = g.bill_voucher_id and sr.kind = 'short' and sr.status <> 'cancelled') then
    raise exception 'The bill for % has a claim for goods billed but not received. Cancel the claim under Returns to supplier first', g.no;
  end if;
  -- the bill: same voucher, on the new supplier's account
  if g.bill_voucher_id is not null then
    update voucher_lines set account_id = nsup.account_id where voucher_id = g.bill_voucher_id and account_id = osup.account_id;
    update vouchers set narration = left(replace(narration, ' from ' || osup.name, ' from ' || nsup.name), 200) where id = g.bill_voucher_id;
    -- what was paid on it (payments, debit notes): that part of each voucher moves to the new supplier's account
    for al in select ba.voucher_id, sum(ba.amount_base) amt, v.no from bill_allocations ba join vouchers v on v.id = ba.voucher_id and v.status = 'posted'
              where ba.bill_id = g.bill_voucher_id group by ba.voucher_id, v.no loop
      left_ := al.amt;
      for ln in select * from voucher_lines where voucher_id = al.voucher_id and account_id = osup.account_id and side = 'Dr' order by id loop
        exit when left_ <= 0.000001;
        take := least(left_, ln.base);
        if ln.base - take <= 0.005 then
          update voucher_lines set account_id = nsup.account_id where id = ln.id;   -- all of the line: it changes account
        else
          -- part of the line: split it, the same currency and rate, the voucher still balanced
          amt := round(take * ln.amount / ln.base, 2);
          update voucher_lines set amount = amount - amt, base = base - take where id = ln.id;
          insert into voucher_lines (voucher_id, account_id, side, amount, currency, rate, base, memo, bill_ref, due_date)
            values (ln.voucher_id, nsup.account_id, 'Dr', amt, ln.currency, ln.rate, take, left('Paid on ' || g.no || ', moved from ' || osup.name, 120), ln.bill_ref, ln.due_date);
        end if;
        left_ := left_ - take;
      end loop;
      paid := paid || al.no;
    end loop;
  end if;
  update vouchers set narration = left(replace(narration, ' from ' || osup.name, ' from ' || nsup.name), 200)
    where source_type in ('grn', 'grn_promo') and source_id = g.id and status = 'posted';
  update purchases set supplier = nsup.name || ' ' || g.no where supplier = osup.name || ' ' || g.no;
  update purchases set supplier = nsup.name || ' ' || g.no || ' promo' where supplier = osup.name || ' ' || g.no || ' promo';
  update grns set supplier_id = nsup.id where id = g.id;
  return array[format('supplier %s to %s%s', osup.name, nsup.name,
    case when cardinality(paid) > 0 then ', with the payments ' || array_to_string(paid, ', ') else '' end)];
end $$;

-- the supplier alone, also once the bill is paid (the other corrections are then locked)
create or replace function public.change_grn_supplier(p_id uuid, p_supplier uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin', 'whop'); g public.grns; osup text; chg text[];
begin
  select * into g from grns where id = p_id for update;
  if not found or g.status = 'cancelled' then raise exception 'Goods receipt not found'; end if;
  if g.status = 'billed' and u.role <> 'admin' then raise exception 'Only the Admin corrects a receipt once its bill is entered'; end if;
  select name into osup from suppliers where id = g.supplier_id;
  chg := app.grn_change_supplier(g, p_supplier);
  if cardinality(chg) > 0 then
    update grns set edited_by_name = u.name, edited_at = now() where id = g.id;
    perform app.log(u, format('Corrected %s from %s: %s', g.no, osup, array_to_string(chg, '; ')));
  end if;
  return jsonb_build_object('id', g.id, 'no', g.no, 'changed', cardinality(chg));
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
  -- another supplier, when the wrong one was chosen: everything of the receipt goes to it (app.grn_change_supplier)
  if nullif(p->>'supplier_id', '') is not null and (p->>'supplier_id')::uuid <> g.supplier_id then
    chg := chg || app.grn_change_supplier(g, (p->>'supplier_id')::uuid);
    select * into g from grns where id = g.id;
    select * into sup from suppliers where id = g.supplier_id;
  end if;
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

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.edit_grn(jsonb), public.change_grn_supplier(uuid, uuid) to authenticated;
