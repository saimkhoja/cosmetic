-- QuickSales: every item can be sold in decimal quantities (e.g. 0.3 kg of tomatoes, 1.5 m of cloth), not only the
-- items marked "Sold by weight". At the till, on an order, on a credit sale to a vendeur and when an invoice or a credit
-- sale is edited, a quantity is above 0 with up to 3 decimals. A piece of a set is still sold whole. The central store
-- stock takes decimals too, so a credit sale from the central store can be 0.5 as well.
-- "Sold by weight" stays as an option: it only shows the item by the kg.
-- Already running QuickSales? Run this file once, after 20270111000001_qs_name.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc p where p.proname = 'delete_account' and pg_get_functiondef(p.oid) like '%used by QS%') then
    raise exception 'Run supabase/migrations/20270111000001_qs_name.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- a sale quantity: above 0 with at most 3 decimals, for every item
create or replace function app.sale_qty(pr public.products, t text) returns numeric
language plpgsql stable as $$
begin
  if coalesce(btrim(t), '') !~ '^\d{1,7}(\.\d{1,3})?$' or btrim(t)::numeric <= 0 then
    raise exception '%: enter a quantity above 0, with at most 3 decimals (e.g. 0.3)', pr.name;
  end if;
  return trim_scale(btrim(t)::numeric);
end $$;

-- stock out of (and back into) a shop or the central store, with decimals; a piece of a set stays whole
create or replace function app.take(p_shop uuid, p_product uuid, p_qty numeric, p_mult int, p_piece boolean, p_per int)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare per int := greatest(coalesce(p_per,1),1); n int := p_qty::int;
begin
  if p_piece and p_qty <> trunc(p_qty) then raise exception 'Pieces of a set are sold whole: % is not a whole number of pieces', trim_scale(p_qty); end if;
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
end $$;
create or replace function app.give_back(p_shop uuid, p_product uuid, p_qty numeric, p_mult int, p_piece boolean, p_per int)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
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
end $$;

create or replace function public.edit_invoice(p_id uuid, p_lines jsonb, p_disc numeric, p_reason text, p_disc_amount bigint default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); inv public.invoices; it record; x jsonb; li public.invoice_items; pr public.products; pc public.product_costs;
  v_piece boolean; v_mult int; v_unit text; v_price bigint; v_cost numeric; changed text[] := '{}';
  v_gross bigint; v_disc bigint; v_total bigint; v_vat bigint; dp numeric := round(coalesce(p_disc, 0), 2);
begin
  select * into inv from invoices where id = p_id and shop_id = u.shop_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  -- a cash sale only on the day it was made (the shop's day): older ones are viewed, reprinted or deleted, not edited.
  -- A credit sale (to a vendeur) can still be edited later
  if inv.vendeur_id is null and (inv.t at time zone (select tz from settings where id = 1))::date <> (now() at time zone (select tz from settings where id = 1))::date then
    raise exception 'Invoice % is from %: only today''s cash sales can be edited', inv.no, to_char((inv.t at time zone (select tz from settings where id = 1))::date, 'DD/MM/YYYY');
  end if;
  if length(btrim(coalesce(p_reason,''))) < 4 then raise exception 'Write a short reason for the change'; end if;
  if dp < 0 or dp > 30 or p_disc_amount < 0 then raise exception 'Discount must be between 0%% and 30%%'; end if;
  if jsonb_typeof(p_lines) <> 'array' then raise exception 'The lines are missing'; end if;
  -- quantities above 0 with up to 3 decimals, for every item (a piece of a set stays whole: checked once the lines are in)
  if exists (select 1 from jsonb_array_elements(p_lines) e where coalesce(e->>'qty','') !~ '^\d{1,7}(\.\d{1,3})?$') then
    raise exception 'Quantities must be numbers above 0, with at most 3 decimals (e.g. 0.3)';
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
  if exists (select 1 from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id and i.piece and i.qty <> trunc(i.qty)) then
    raise exception 'Pieces of a set are sold whole: enter a whole number of pieces';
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

create or replace function public.vendeur_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); sid uuid := case when u.role = 'admin' then null else u.shop_id end; ino text; iid uuid := (p->>'id')::uuid; ex public.invoices; dv public.devices; s public.shops; vd public.vendeurs;
  seq int; ir numeric; book numeric; vr numeric; tz text; t timestamptz; it jsonb; pr public.products; pc public.product_costs; ln int := 0; q numeric; mult int;
  piece boolean; unit text; usd numeric; price bigint; cost numeric; v_gross bigint := 0; v_vat bigint; v_usd numeric := 0; v_due date; before jsonb;
  v_promo jsonb; nopr text;
begin
  if not app.feature('vendeurs') then raise exception 'Vendeurs (goods on credit) are not turned on in Settings'; end if;
  if iid is null then raise exception 'Sale id is missing'; end if;
  select * into ex from invoices where id = iid;
  if found then
    if ex.shop_id is distinct from sid then raise exception 'Invoice id already used'; end if;
    return jsonb_build_object('status', 'duplicate', 'no', ex.no, 'total', ex.total, 'credit_usd', ex.credit_usd, 'due_date', ex.due_date);
  end if;
  select * into vd from vendeurs where id = (p->>'vendeur_id')::uuid and shop_id is not distinct from sid for update;
  if not found then raise exception 'Choose the vendeur'; end if;
  if not vd.active then raise exception 'Vendeur % is inactive', vd.name; end if;
  before := app.vendeur_state(vd);
  if sid is null then
    -- the central store: no till; its own numbering, CS-000001, given here
    if app.feature('no_warehouse') then raise exception 'There is no central store: it is turned off in Settings'; end if;
    insert into store_seq (kind, n) values ('INV', 1) on conflict (kind) do update set n = store_seq.n + 1 returning store_seq.n into seq;
    ino := 'CS-' || lpad(seq::text, 6, '0');
  else
    select * into dv from devices where id = (p->>'device_id')::uuid and shop_id = u.shop_id for update;
    if not found then raise exception 'This computer is not registered for your shop: open the Till once with the internet on'; end if;
    select * into s from shops where id = u.shop_id;
    if coalesce(p->>'no','') !~ ('^' || s.code || '-' || dv.code || '-\d{6}$') then raise exception 'Invoice number does not match this till'; end if;
    seq := right(p->>'no', 6)::int;
    ino := p->>'no';
  end if;
  select coalesce(nullif(book_rate, 0), rate), vat, settings.tz into book, vr, tz from settings where id = 1;
  ir := round(coalesce(app.num(p->>'usd_rate'), book), 2);
  if ir is null or ir <= 0 or ir < book / 2 or ir > book * 2 then raise exception 'Check the internal rate: % FC is far from the internal rate in Settings', trim_scale(ir); end if;
  t := coalesce((p->>'t')::timestamptz, now());
  if t > now() + interval '10 minutes' then t := now(); end if;
  if jsonb_typeof(p->'items') <> 'array' or jsonb_array_length(p->'items') = 0 then raise exception 'Add at least one item'; end if;
  insert into invoices (id, no, shop_id, device_id, cashier_id, cashier_name, t, rate, vat_rate, gross, disc_pct, disc, total, vat, ht, tendered, customer, vendeur_id)
    values (iid, ino, sid, dv.id, u.id, u.name, t, ir, coalesce(vr, 0), 0, 0, 0, 0, 0, 0, 0, vd.name, vd.id);
  for it in select * from jsonb_array_elements(p->'items') loop
    ln := ln + 1;
    select * into pr from products where id = (it->>'product_id')::uuid;
    if not found then raise exception 'Unknown item on line %', ln; end if;
    select * into pc from product_costs where product_id = pr.id;
    q := app.sale_qty(pr, it->>'qty');   -- above 0, up to 3 decimals
    piece := coalesce((it->>'piece')::boolean, false); mult := coalesce(app.num(it->>'mult'), 1)::int;
    unit := app.unit_named(pr, it->>'unit', mult, piece);
    -- the selling price in USD set by the Admin, and the same in Francs at the internal rate
    usd := app.unit_usd(pr, unit);
    if coalesce(usd, 0) <= 0 then raise exception '% has no selling price by the %', pr.name, unit; end if;
    price := round(usd * ir)::bigint;
    if piece then mult := 0; cost := coalesce(pc.cost_usd,0) / greatest(pr.pieces_per_set,1);
    else cost := coalesce(pc.cost_usd,0) * mult; end if;
    insert into invoice_items (invoice_id, line_no, product_id, name, unit, mult, piece, qty, price, line, cost_usd, price_usd, line_usd)
      values (iid, ln, pr.id, pr.name, unit, mult, piece, q, price, round(price * q)::bigint, cost, usd, round(usd * q, 2));
    v_gross := v_gross + round(price * q)::bigint;
    v_usd := v_usd + round(usd * q, 2);
    perform app.take(sid, pr.id, q, mult, piece, pr.pieces_per_set);
  end loop;
  v_vat := round(v_gross * coalesce(vr, 0) / (100 + coalesce(vr, 0)))::bigint;
  v_due := (t at time zone tz)::date + vd.credit_days;
  update invoices set gross = v_gross, total = v_gross, vat = v_vat, ht = v_gross - v_vat, vendeur_id = vd.id, due_date = v_due, usd_rate = ir, credit_usd = v_usd
    where id = iid;
  if sid is not null then update devices set last_seq = greatest(last_seq, seq) where id = dv.id; end if;
  -- promo items given with the goods: from the shop's stock, not on the invoice, valued at the internal rate
  if jsonb_typeof(p->'promo') = 'array' and jsonb_array_length(p->'promo') > 0 then
    if sid is null then raise exception 'Promo items are given by the Shop Admin, from a shop'; end if;
    v_promo := app.add_promo(u, vd, iid, p->'promo', ir, p->>'promo_note');
  end if;
  perform app.log(u, format('Sale %s to vendeur %s on credit%s: %s (%s at %s), due %s%s%s%s', ino, vd.name, case when sid is null then ' from the central store' else '' end, app.usd(v_usd), app.fc(v_gross), trim_scale(ir),
    to_char(v_due, 'DD/MM/YYYY'),
    case when (t at time zone tz)::date < (now() at time zone tz)::date then ', dated ' || to_char((t at time zone tz)::date, 'DD/MM/YYYY') else '' end,
    case when (before->>'balance')::numeric + v_usd > vd.credit_limit_usd then format(', over the credit limit of %s', app.usd(vd.credit_limit_usd)) else '' end
      || case when (before->>'overdue')::boolean then format(', %s overdue', app.usd((before->>'overdue_amount')::numeric)) else '' end,
    case when v_promo is not null then format(', promo items %s (%s)', app.fc((v_promo->>'value')::bigint), v_promo->>'no') else '' end));
  return jsonb_build_object('status', 'ok', 'no', ino, 'total', v_gross, 'credit_usd', v_usd, 'usd_rate', ir, 'due_date', v_due, 'promo', v_promo,
    'vendeur', app.vendeur_state(vd));
end $$;

create or replace function public.edit_vendeur_sale(p_id uuid, p_lines jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); inv public.invoices; it record; v_gross bigint; v_usd numeric; v_vat bigint; lines text;
begin
  if u.role <> 'admin' and not app.feature('credit_edit') then   -- the switch is for the Shop Admins
    raise exception 'Editing credit sales is turned off. The Admin turns it on in Settings'; end if;
  select * into inv from invoices where id = p_id and shop_id is not distinct from (case when u.role = 'admin' then null else u.shop_id end) for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.vendeur_id is null or inv.credit_usd is null then raise exception 'Invoice % is not a credit sale from Vendeurs: edit it from Invoices', inv.no; end if;
  if length(btrim(coalesce(p_reason,''))) < 4 then raise exception 'Write a short reason for the change'; end if;
  if jsonb_typeof(p_lines) <> 'array' then raise exception 'The lines are missing'; end if;
  if exists (select 1 from jsonb_array_elements(p_lines) e where coalesce(e->>'qty','') !~ '^\d{1,7}(\.\d{1,3})?$') then raise exception 'Quantities must be numbers above 0, with at most 3 decimals (e.g. 0.3)'; end if;
  for it in select i.*, p.pieces_per_set from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id loop
    perform app.give_back(inv.shop_id, it.product_id, it.qty, it.mult, it.piece, it.pieces_per_set);
  end loop;
  update invoice_items i set qty = trim_scale((e->>'qty')::numeric), line = round(i.price * (e->>'qty')::numeric)::bigint, line_usd = round(coalesce(i.price_usd, 0) * (e->>'qty')::numeric, 2)
    from jsonb_array_elements(p_lines) e where i.invoice_id = p_id and i.line_no = (e->>'line_no')::int and (e->>'qty')::numeric > 0;
  delete from invoice_items i where i.invoice_id = p_id and not exists
    (select 1 from jsonb_array_elements(p_lines) e where (e->>'line_no')::int = i.line_no and (e->>'qty')::numeric > 0);
  if exists (select 1 from invoice_items where invoice_id = p_id and piece and qty <> trunc(qty)) then raise exception 'Pieces of a set are sold whole: enter a whole number of pieces'; end if;
  if not exists (select 1 from invoice_items where invoice_id = p_id) then raise exception 'Keep at least one line. To take it all back, delete the invoice'; end if;
  for it in select i.*, p.pieces_per_set from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id loop
    perform app.take(inv.shop_id, it.product_id, it.qty, it.mult, it.piece, it.pieces_per_set);
  end loop;
  select sum(line), sum(coalesce(line_usd, 0)), string_agg(trim_scale(qty) || ' ' || unit || ' ' || name, ', ' order by line_no) into v_gross, v_usd, lines from invoice_items where invoice_id = p_id;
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
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
grant execute on function public.edit_invoice(uuid, jsonb, numeric, text, bigint), public.vendeur_sale(jsonb), public.edit_vendeur_sale(uuid, jsonb, text) to authenticated;
