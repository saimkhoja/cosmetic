-- QuickSales: promo items received from a supplier, and a switch for editing credit sales.
-- - Receive goods: promo items (free from the supplier) are added to the stock with the goods but are not on the bill.
--   They are kept apart (grn_promo_items), valued at the item cost against the purchase price difference, shown on the
--   receipt, and taken back when the receipt is deleted. The bill and its check against the goods leave them out.
-- - Settings: "Edit credit sales from Vendeurs" (credit_edit). On where Vendeurs is on, so nothing changes until the Admin
--   turns it off.
-- Already running QuickSales? Run this file once, after 20261215000001_shift_period_tills.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'shop_tills') then
    raise exception 'Run supabase/migrations/20261215000001_shift_period_tills.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

create table if not exists public.grn_promo_items (
  grn_id       uuid not null references public.grns(id) on delete cascade,
  product_id   uuid not null references public.products(id),
  qty          int not null check (qty > 0),
  std_cost_usd numeric(16,6) not null default 0,
  primary key (grn_id, product_id)
);
alter table public.grn_promo_items enable row level security;
revoke all on public.grn_promo_items from anon, authenticated;
grant select on public.grn_promo_items to authenticated;
drop policy if exists r on public.grn_promo_items; create policy r on public.grn_promo_items for select to authenticated using (app.my_role() in ('admin','whop'));

-- the promo items of a receipt, as lines
create or replace function app.grn_promo_lines(gid uuid) returns table (product_id uuid, qty int)
language sql stable security definer set search_path = public, pg_temp as $$
  select product_id, qty from grn_promo_items where grn_id = gid
$$;

-- editing credit sales from Vendeurs stays as it is where Vendeurs is on
update settings set features = coalesce(features, '{}'::jsonb) || '{"credit_edit": true}'::jsonb
  where id = 1 and coalesce((features->>'vendeurs')::boolean, false) and features->'credit_edit' is null;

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
  perform app.log(u, format('Received %s from %s: %s units%s%s, waiting for the bill', gno, sup.name, n,
    case when pn > 0 then format(' + %s promo units (free, not billed)', pn) else '' end, into_txt));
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
    'promo', (select coalesce(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'name', p.name, 'unit', p.stock_unit, 'qty', i.qty, 'cost', i.std_cost_usd, 'per_carton', p.per_carton) order by p.name), '[]')
      from grn_promo_items i join products p on p.id = i.product_id where i.grn_id = g.id),
    'bill', case when b.id is not null then jsonb_build_object('voucher', b.no, 'bill_no', b.ref, 'bill_date', b.date, 'due_date', sl.due_date, 'currency', sl.currency, 'rate', sl.rate,
      'amount', sl.amount - vat, 'vat', vat) end,
    'locked', app.grn_locked(g),
    'claims', (select count(*) from supplier_returns sr where sr.bill_id = g.bill_voucher_id and sr.kind = 'short' and sr.status <> 'cancelled'));
end $$;

create or replace function public.delete_grn(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','whop'); g public.grns; sup public.suppliers; lk text; x record; why text := btrim(coalesce(p_reason, '')); bno text;
begin
  select * into g from grns where id = p_id for update;
  if not found or g.status = 'cancelled' then raise exception 'Goods receipt not found'; end if;
  if g.status = 'billed' and u.role <> 'admin' then raise exception 'Only the Admin deletes a receipt once its bill is entered'; end if;
  if length(why) < 4 then raise exception 'Write a short reason for deleting this receipt'; end if;
  lk := app.grn_locked(g);
  if lk is not null then raise exception '%', lk; end if;
  select * into sup from suppliers where id = g.supplier_id;
  for x in select product_id, sum(qty)::int as qty from (select product_id, qty from grn_items where grn_id = g.id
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
end $$;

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
  foreach k in array array['customer_optional','barcode','till_sells','cash_change','usd_pay','one_copy','no_warehouse','vendeurs','money_exchange','cash_promo','till_passcode','bill_on_receive','stock_only','credit_edit'] loop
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

create or replace function public.edit_vendeur_sale(p_id uuid, p_lines jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); inv public.invoices; it record; v_gross bigint; v_usd numeric; v_vat bigint; lines text;
begin
  if not app.feature('credit_edit') then raise exception 'Editing credit sales is turned off. The Admin turns it on in Settings'; end if;
  select * into inv from invoices where id = p_id and shop_id = u.shop_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.vendeur_id is null or inv.credit_usd is null then raise exception 'Invoice % is not a credit sale from Vendeurs: edit it from Invoices', inv.no; end if;
  if length(btrim(coalesce(p_reason,''))) < 4 then raise exception 'Write a short reason for the change'; end if;
  if jsonb_typeof(p_lines) <> 'array' then raise exception 'The lines are missing'; end if;
  if exists (select 1 from jsonb_array_elements(p_lines) e where coalesce(e->>'qty','') !~ '^\d{1,7}$') then raise exception 'Quantities must be whole numbers'; end if;
  for it in select i.*, p.pieces_per_set from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id loop
    perform app.give_back(inv.shop_id, it.product_id, it.qty, it.mult, it.piece, it.pieces_per_set);
  end loop;
  update invoice_items i set qty = (e->>'qty')::int, line = i.price * (e->>'qty')::int, line_usd = round(coalesce(i.price_usd, 0) * (e->>'qty')::int, 2)
    from jsonb_array_elements(p_lines) e where i.invoice_id = p_id and i.line_no = (e->>'line_no')::int and (e->>'qty')::int > 0;
  delete from invoice_items i where i.invoice_id = p_id and not exists
    (select 1 from jsonb_array_elements(p_lines) e where (e->>'line_no')::int = i.line_no and (e->>'qty')::int > 0);
  if not exists (select 1 from invoice_items where invoice_id = p_id) then raise exception 'Keep at least one line. To take it all back, delete the invoice'; end if;
  for it in select i.*, p.pieces_per_set from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id loop
    perform app.take(inv.shop_id, it.product_id, it.qty, it.mult, it.piece, it.pieces_per_set);
  end loop;
  select sum(line), sum(coalesce(line_usd, 0)), string_agg(qty || ' ' || unit || ' ' || name, ', ' order by line_no) into v_gross, v_usd, lines from invoice_items where invoice_id = p_id;
  v_vat := round(v_gross * inv.vat_rate / (100 + inv.vat_rate))::bigint;
  perform set_config('app.vendeur_edit', 'on', true);
  update invoices set gross = v_gross, total = v_gross, vat = v_vat, ht = v_gross - v_vat, credit_usd = v_usd where id = p_id;
  perform set_config('app.vendeur_edit', '', true);
  insert into invoice_edits (invoice_id, by_id, by_name, reason, from_total, to_total) values (p_id, u.id, u.name, btrim(p_reason), inv.total, v_gross);
  perform app.log(u, format('Credit sale %s to %s edited by %s: %s to %s (%s). Reason: %s', inv.no, coalesce(inv.customer, ''), u.name,
    app.usd(inv.credit_usd), app.usd(v_usd), coalesce(lines, ''), btrim(p_reason)));
  return jsonb_build_object('no', inv.no, 'from_usd', inv.credit_usd, 'to_usd', v_usd, 'total', v_gross);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.receive_goods(jsonb), public.grn_detail(uuid), public.delete_grn(uuid, text), public.save_settings(jsonb), public.edit_vendeur_sale(uuid, jsonb, text) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
