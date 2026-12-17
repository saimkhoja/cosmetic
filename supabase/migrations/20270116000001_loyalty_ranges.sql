-- QuickSales: the points a sale earns come from ranges the Admin sets (Settings, Loyalty, Points earned ranges).
-- - A range is an invoice amount in CDF, from Start to End (both included), and the points an invoice in it earns,
--   e.g. 20,001 to 100,000 CDF: 5.00 points. The amount is the total paid, after any loyalty points used.
-- - Ranges do not overlap, so an amount is in one range at most. An invoice in no range earns no points.
-- - This replaces "1 point for every N CDF spent". Points already on the cards stay as they are.
-- Already running QuickSales? Run this file once, after 20270115000001_loyalty_opening.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.columns where table_name = 'loyalty_cards' and column_name = 'opening_points') then
    raise exception 'Run supabase/migrations/20270115000001_loyalty_opening.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

create table if not exists public.loyalty_ranges (
  id uuid primary key default gen_random_uuid(),
  start_cdf bigint not null check (start_cdf >= 0),
  end_cdf bigint not null,
  points numeric(12,2) not null check (points >= 0),
  created_at timestamptz not null default now(),
  check (end_cdf >= start_cdf)
);
alter table public.loyalty_ranges enable row level security;
revoke all on public.loyalty_ranges from anon, authenticated;

-- the points an invoice of this total earns: those of the range it falls in, else none
create or replace function app.points_for(p_total bigint) returns numeric
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select points from loyalty_ranges where p_total between start_cdf and end_cdf order by start_cdf limit 1), 0) $$;

-- the ranges, lowest first: the Admin edits them; the till uses them to show the points a sale earns
create or replace function public.loyalty_ranges() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','shopadmin','till');
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'start_cdf', start_cdf, 'end_cdf', end_cdf, 'points', points) order by start_cdf), '[]') from loyalty_ranges);
end $$;

-- a new range (no id) or a range changed: whole CDF amounts, End not below Start, points 0 or more, no overlap
create or replace function public.save_loyalty_range(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); rid uuid := nullif(p->>'id', '')::uuid; old public.loyalty_ranges; x public.loyalty_ranges;
  s numeric := app.num(p->>'start_cdf'); e numeric := app.num(p->>'end_cdf'); pt numeric := app.num(p->>'points');
begin
  if s is null or s < 0 or s <> trunc(s) or s > 1000000000000 then raise exception 'Enter the start of the range in CDF, a whole number of 0 or more'; end if;
  if e is null or e <> trunc(e) or e > 1000000000000 then raise exception 'Enter the end of the range in CDF, a whole number'; end if;
  if e < s then raise exception 'The end of the range (%) is below its start (%)', app.fc(e::bigint), app.fc(s::bigint); end if;
  if pt is null or pt < 0 or round(pt, 2) <> pt or pt > 1000000000 then raise exception 'Enter the points earned, 0 or more, with at most 2 decimals'; end if;
  if rid is not null then
    select * into old from loyalty_ranges where id = rid for update;
    if not found then raise exception 'Range not found'; end if;
  end if;
  select * into x from loyalty_ranges where id is distinct from rid and start_cdf <= e and end_cdf >= s order by start_cdf limit 1;
  if found then raise exception 'This range overlaps % to %: an amount can be in one range only', app.fc(x.start_cdf), app.fc(x.end_cdf); end if;
  if rid is null then
    insert into loyalty_ranges (start_cdf, end_cdf, points) values (s, e, pt) returning * into x;
    perform app.log(u, format('Loyalty range added: %s to %s earns %s points', app.fc(s::bigint), app.fc(e::bigint), app.pts(pt)));
  else
    update loyalty_ranges set start_cdf = s, end_cdf = e, points = pt where id = rid returning * into x;
    perform app.log(u, format('Loyalty range changed: %s to %s earning %s points, now %s to %s earning %s points', app.fc(old.start_cdf), app.fc(old.end_cdf), app.pts(old.points),
      app.fc(s::bigint), app.fc(e::bigint), app.pts(pt)));
  end if;
  return jsonb_build_object('id', x.id, 'start_cdf', x.start_cdf, 'end_cdf', x.end_cdf, 'points', x.points);
end $$;

create or replace function public.delete_loyalty_range(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); x public.loyalty_ranges;
begin
  delete from loyalty_ranges where id = p_id returning * into x;
  if not found then raise exception 'Range not found'; end if;
  perform app.log(u, format('Loyalty range deleted: %s to %s earned %s points', app.fc(x.start_cdf), app.fc(x.end_cdf), app.pts(x.points)));
end $$;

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
  lno text := nullif(btrim(coalesce(p->>'loyalty_no', '')), ''); pu numeric := coalesce(app.num(p->>'points_used'), 0); lc public.loyalty_cards;
  pv0 numeric; pv numeric; ern numeric; pts_cdf bigint := 0; earned numeric := 0; bal numeric;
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
  v_total := v_gross - v_disc;
  -- a loyalty card: points used come off the total at the value of a point; the total paid earns points
  if lno is not null or pu <> 0 then
    if not app.feature('loyalty') then raise exception 'Loyalty cards are not turned on in Settings'; end if;
    if vid is not null then raise exception 'Loyalty points are for cash sales, not goods on credit'; end if;
    if lno is null then raise exception 'Enter the loyalty card number'; end if;
    select * into lc from loyalty_cards where no = lno for update;
    if not found then raise exception 'Loyalty card % not found', lno; end if;
    if pu < 0 or round(pu, 2) <> pu then raise exception 'Enter the points used, 0 or more, with at most 2 decimals'; end if;
    if pu > lc.points then raise exception 'Card % has only % points: % points cannot be used', lno, app.pts(lc.points), app.pts(pu); end if;
    select point_value, point_earn_cdf into pv0, ern from settings where id = 1;
    -- a sale made offline keeps the value of a point it was made with, never above today's
    pv := least(coalesce(nullif(app.num(p->>'point_value'), 0), pv0), pv0);
    pts_cdf := round(pu * pv)::bigint;
    if pu > 0 and pts_cdf >= v_total then
      raise exception 'Points pay part of a sale, not all of it: use less than % points on %', app.pts(trunc(v_total / pv, 2)), app.fc(v_total);
    end if;
    v_total := v_total - pts_cdf;
    earned := app.points_for(v_total);   -- the points of the range the total paid falls in
    update loyalty_cards set points = points - pu + earned, last_used_at = now() where id = lc.id returning points into bal;
    if pu > 0 then insert into loyalty_moves (card_id, invoice_id, invoice_no, points, what, by_name) values (lc.id, iid, p->>'no', -pu, format('Used on %s (%s off)', p->>'no', app.fc(pts_cdf)), u.name); end if;
    if earned > 0 then insert into loyalty_moves (card_id, invoice_id, invoice_no, points, what, by_name) values (lc.id, iid, p->>'no', earned, format('Earned on %s (%s)', p->>'no', app.fc(v_total)), u.name); end if;
  end if;
  v_vat := round(v_total * vr / (100 + vr))::bigint;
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
    revised_from = case when revised then o.total end,
    loyalty_card_id = lc.id, loyalty_no = lc.no, points_used = pu, points_cdf = pts_cdf, points_earned = earned, points_balance = bal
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
    app.fc(v_total), case when v_disc > 0 then format(', discount %s (%s%%)', app.fc(v_disc), trim_scale(dp)) else '' end
      || case when lc.id is not null then format(', loyalty card %s: %s points used (%s off), %s earned', lc.no, app.pts(pu), app.fc(pts_cdf), app.pts(earned)) else '' end,
    case when oid is not null then ' (order from ' || o.created_by_name || ' approved' || case when revised then ', changed from ' || app.fc(o.total) else '' end || ')' else '' end));
  return jsonb_build_object('status', 'ok', 'no', p->>'no', 'total', v_total, 'price_flag', flag, 'revised', revised, 'due_date', v_due, 'promo', v_promo,
    'vendeur', case when vid is not null then app.vendeur_state(vd) end,
    'points_earned', earned, 'points_balance', bal);
end $$;

create or replace function public.edit_invoice(p_id uuid, p_lines jsonb, p_disc numeric, p_reason text, p_disc_amount bigint default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); inv public.invoices; it record; x jsonb; li public.invoice_items; pr public.products; pc public.product_costs;
  v_piece boolean; v_mult int; v_unit text; v_price bigint; v_cost numeric; changed text[] := '{}';
  v_gross bigint; v_disc bigint; v_total bigint; v_vat bigint; dp numeric := round(coalesce(p_disc, 0), 2); earned numeric; ern numeric;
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
  -- the loyalty points used stay on the invoice (their value comes off again); the points earned follow the new total
  v_total := v_gross - v_disc - inv.points_cdf;
  if inv.points_cdf > 0 and v_total <= 0 then raise exception 'The loyalty points used (%) would pay all of the invoice: keep more on it', app.fc(inv.points_cdf); end if;
  if inv.loyalty_card_id is not null then
    earned := app.points_for(v_total);
    if earned <> inv.points_earned then
      update loyalty_cards set points = points + earned - inv.points_earned where id = inv.loyalty_card_id;
      insert into loyalty_moves (card_id, invoice_id, invoice_no, points, what, by_name) values (inv.loyalty_card_id, p_id, inv.no, earned - inv.points_earned, format('Invoice %s edited', inv.no), u.name);
      update invoices set points_earned = earned where id = p_id;
    end if;
  end if;
  v_vat := round(v_total * inv.vat_rate / (100 + inv.vat_rate))::bigint;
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
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
grant execute on function public.submit_invoice(jsonb), public.edit_invoice(uuid, jsonb, numeric, text, bigint),
  public.loyalty_ranges(), public.save_loyalty_range(jsonb), public.delete_loyalty_range(uuid) to authenticated;
