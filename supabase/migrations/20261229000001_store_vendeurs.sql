-- QuickSales: the Admin sells to vendeurs on credit from the central store, and takes their payments.
-- - The Admin keeps the central store's own vendeurs (Vendeurs page, "Central store"): add, edit, delete, New sale,
--   Take a payment, statements and credit sale invoices, the same as a Shop Admin does for a shop's vendeurs. The Shop
--   Admins never see them.
-- - A sale takes the goods out of the central store's stock (not a shop's), at the items' selling prices in USD, and is
--   numbered CS-000001, CS-000002… It is booked to "Sales – Central store", the stock at cost out of "Stock – Central
--   store". A payment goes into "Cash – Central store" (Francs) and "Cash USD – Central store" (dollars).
-- - Whole units only from the central store (no pieces of a set); promo items stay with the shops.
-- - These sales count in the Admin's sales report (All shops); the shop-by-shop reports (stock report, average sales)
--   leave them out.
-- Already running QuickSales? Run this file once, after 20261228000001_sales_cash_credit.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'sales_report' and pg_get_functiondef(oid) like '%limit 3000%') then
    raise exception 'Run supabase/migrations/20261228000001_sales_cash_credit.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- no shop = the central store: its vendeurs, their payments and their credit sales (which have no till)
alter table public.vendeurs alter column shop_id drop not null;
alter table public.vendeur_payments alter column shop_id drop not null;
alter table public.invoices alter column shop_id drop not null;
alter table public.invoices alter column device_id drop not null;
alter table public.invoices drop constraint if exists invoices_store_credit;
alter table public.invoices add constraint invoices_store_credit
  check ((shop_id is not null and device_id is not null) or (shop_id is null and vendeur_id is not null));
create unique index if not exists vendeurs_store_name_key on public.vendeurs (lower(name)) where shop_id is null;

-- the central store's numbering: its credit sales (CS-000001) and payments (CS-VP-00001)
create table if not exists public.store_seq (kind text primary key, n int not null default 0);
alter table public.store_seq enable row level security;
revoke all on public.store_seq from anon, authenticated;

create or replace function app.vnum(p_kind text, p_shop uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if p_shop is null then
    insert into store_seq (kind, n) values (p_kind, 1)
    on conflict (kind) do update set n = store_seq.n + 1 returning store_seq.n into n;
    return 'CS-' || p_kind || '-' || lpad(n::text, 5, '0');
  end if;
  insert into vendeur_seq (kind, shop_id, n) values (p_kind, p_shop, 1)
  on conflict (kind, shop_id) do update set n = vendeur_seq.n + 1 returning vendeur_seq.n into n;
  return (select code from shops where id = p_shop) || '-' || p_kind || '-' || lpad(n::text, 5, '0');
end $$;

-- a shop's ledgers; no shop = the central store: its stock is "Stock – Central store", and its sales and cash get their own
create or replace function app.shop_acc(p_kind text, p_shop uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare a uuid; c text := p_kind || ':' || coalesce(p_shop::text, 'store'); s public.shops; nm text;
begin
  if p_shop is null and p_kind = 'INV_SHOP' then return app.acc('INV_STORE'); end if;
  select id into a from accounts where code = c;
  if a is not null then return a; end if;
  if p_shop is null then
    nm := case p_kind when 'CASH_SHOP' then 'Cash – ' when 'CASH_SHOP_USD' then 'Cash USD – ' else 'Sales – ' end || 'Central store';
  else
    select * into s from shops where id = p_shop;
    nm := case p_kind when 'INV_SHOP' then 'Stock – ' when 'CASH_SHOP' then 'Cash – ' when 'CASH_SHOP_USD' then 'Cash USD – ' else 'Sales – ' end || s.name;
  end if;
  if exists (select 1 from accounts where lower(name) = lower(nm)) then nm := nm || ' (' || coalesce(s.code, 'CS') || ')'; end if;
  insert into accounts (code, name, group_code, currency, shop_id, system)
    values (c, nm, case p_kind when 'INV_SHOP' then 'stock' when 'CASH_SHOP' then 'cash' when 'CASH_SHOP_USD' then 'cash' else 'sales' end,
            case p_kind when 'INV_SHOP' then 'USD' when 'CASH_SHOP_USD' then 'USD' else 'FC' end, p_shop, true)
    on conflict (code) do nothing returning id into a;
  if a is null then select id into a from accounts where code = c; end if;
  return a;
end $$;

-- stock out of (and back into) a shop; no shop = the central store, in whole units
create or replace function app.take(p_shop uuid, p_product uuid, p_qty numeric, p_mult int, p_piece boolean, p_per int)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare per int := greatest(coalesce(p_per,1),1); n int := p_qty::int;
begin
  if p_shop is null then
    if p_piece then raise exception 'Pieces of a set are not sold from the central store: sell whole units'; end if;
    if p_qty * p_mult <> trunc(p_qty * p_mult) then raise exception 'Whole units only from the central store'; end if;
    update products set wh_qty = wh_qty - (p_qty * p_mult)::int where id = p_product;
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
    update products set wh_qty = wh_qty + round(p_qty * p_mult)::int where id = p_product;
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

-- the vendeurs: a Shop Admin's shop; the Admin every shop's and the central store's (p_shop: one shop)
create or replace function public.vendeur_list(p_shop uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin');
begin
  if u.role = 'shopadmin' and not app.feature('vendeurs') then raise exception 'Vendeurs (goods on credit) are not turned on in Settings'; end if;
  return (select coalesce(jsonb_agg((to_jsonb(v) - 'account_id') || jsonb_build_object('shop_name', coalesce(s.name, 'Central store')) || app.vendeur_state(v)
      order by v.active desc, lower(v.name)), '[]')
    from vendeurs v left join shops s on s.id = v.shop_id
    where (u.role = 'admin' and (p_shop is null or v.shop_id = p_shop)) or (u.role = 'shopadmin' and v.shop_id = u.shop_id));
end $$;

create or replace function public.vendeur_statement(p_id uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); v public.vendeurs; tz text; res jsonb;
begin
  select * into v from vendeurs where id = p_id;
  if not found or (u.role = 'shopadmin' and v.shop_id is distinct from u.shop_id) then raise exception 'Vendeur not found'; end if;
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  select settings.tz into tz from settings where id = 1;
  with l as (
    select v.created_at as t, (v.created_at at time zone tz)::date as d, ''::text as no,
      'Opening balance' || case when v.opening_usd > 0 or v.opening_cdf > 0 then ', ' || concat_ws(' + ', case when v.opening_usd > 0 then app.usd(v.opening_usd) end,
        case when v.opening_cdf > 0 then app.fc(v.opening_cdf) || coalesce(' at ' || trim_scale(v.opening_rate), '') end) else '' end as what,
      round(v.opening_value_usd, 2) as dr, 0::numeric as cr, v.opening_balance::bigint as cdf, null::numeric as rate, null::date as due, null::uuid as invoice_id,
      null::jsonb as items
    where v.opening_value_usd > 0
    union all
    select i.t, (i.t at time zone tz)::date, i.no,
      case when i.credit_usd is not null then 'Sale' else 'Goods on credit' end || ', ' || (select coalesce(sum(qty), 0) from invoice_items where invoice_id = i.id) || ' items'
        || case when exists (select 1 from invoice_edits where invoice_id = i.id) then ' (changed)' else '' end,
      coalesce(i.credit_usd, round(i.total / coalesce(i.usd_rate, i.rate), 2)), 0, i.total, coalesce(i.usd_rate, i.rate), i.due_date, i.id,
      -- each item and its amount in USD (after the invoice's discount, at the internal rate of the sale)
      (select jsonb_agg(jsonb_build_object('name', ii.name, 'unit', case when ii.piece then 'piece' else ii.unit end, 'qty', ii.qty,
          'amount', coalesce(ii.line_usd, round(ii.line * i.total::numeric / nullif(i.gross, 0) / coalesce(i.usd_rate, i.rate), 2))) order by ii.line_no)
        from invoice_items ii where ii.invoice_id = i.id)
    from invoices i where i.vendeur_id = v.id
    union all
    select x.at, (x.at at time zone tz)::date, x.no, 'Payment' || app.vp_how(x) || coalesce(', ' || nullif(x.note, ''), ''), 0, round(x.amount_usd, 2), x.amount, null, null, null, null
    from vendeur_payments x where x.vendeur_id = v.id and x.status = 'ok'
  )
  select jsonb_build_object(
    'currency', 'USD',
    'vendeur', (to_jsonb(v) - 'account_id') || jsonb_build_object('shop_name', coalesce((select name from shops where id = v.shop_id), 'Central store')),
    'from', p_from, 'to', p_to,
    'brought_forward', (select coalesce(sum(dr - cr), 0) from l where d < p_from),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('date', d, 'no', no, 'what', what, 'dr', dr, 'cr', cr, 'cdf', cdf, 'rate', rate, 'due', due, 'invoice_id', invoice_id, 'items', items) order by t, no), '[]')
              from l where d between p_from and p_to),
    'total_dr', (select coalesce(sum(dr), 0) from l where d between p_from and p_to),
    'total_cr', (select coalesce(sum(cr), 0) from l where d between p_from and p_to),
    'closing', (select coalesce(sum(dr - cr), 0) from l where d <= p_to),
    'promos', (select coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'no', pr.no, 'date', (pr.t at time zone tz)::date, 'value', pr.value, 'status', pr.status,
        'note', pr.note, 'invoice', (select no from invoices where id = pr.invoice_id),
        'items', (select jsonb_agg(jsonb_build_object('name', i.name, 'unit', i.unit, 'qty', i.qty, 'line', i.line) order by i.line_no) from vendeur_promo_items i where i.promo_id = pr.id))
        order by pr.t), '[]')
      from vendeur_promos pr where pr.vendeur_id = v.id and pr.status <> 'cancelled' and (pr.t at time zone tz)::date between p_from and p_to),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'no', x.no, 'at', x.at, 'amount', round(x.amount_usd, 2), 'amount_cdf', x.amount, 'note', x.note, 'status', x.status, 'by_name', x.by_name,
        'cancel_reason', x.cancel_reason, 'paid_usd', x.paid_usd, 'paid_cdf', x.paid_cdf, 'usd_rate', x.usd_rate, 'change_cdf', x.change_cdf) order by x.at desc), '[]')
      from vendeur_payments x where x.vendeur_id = v.id and (x.at at time zone tz)::date between p_from and p_to),
    'state', app.vendeur_state(v)
  ) into res;
  return res;
end $$;


create or replace function public.save_vendeur(p jsonb) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); vid uuid := nullif(p->>'id', '')::uuid; v public.vendeurs; s public.shops; sid uuid;
  n text := btrim(regexp_replace(coalesce(p->>'name', ''), '\s+', ' ', 'g'));
  cd numeric := app.num(p->>'credit_days'); lim numeric := round(app.num(p->>'credit_limit_usd'), 2);
  ou numeric := round(coalesce(app.num(p->>'opening_usd'), 0), 2); oc numeric := app.num(p->>'opening_cdf'); orate numeric; book numeric; sr numeric;
  oval numeric; ob numeric; aname text; aid uuid; chg text[] := '{}'; how text;
begin
  if u.role = 'shopadmin' and not app.feature('vendeurs') then raise exception 'Vendeurs (goods on credit) are not turned on in Settings'; end if;
  sid := case when u.role = 'shopadmin' then u.shop_id else nullif(p->>'shop_id', '')::uuid end;
  if vid is not null then
    select * into v from vendeurs where id = vid for update;
    if not found or (u.role = 'shopadmin' and v.shop_id is distinct from u.shop_id) then raise exception 'Vendeur not found'; end if;
    sid := v.shop_id;
  end if;
  -- no shop: a vendeur of the central store, kept by the Admin
  if sid is not null then
    select * into s from shops where id = sid;
    if not found then raise exception 'Choose the shop'; end if;
  end if;
  if n = '' then raise exception 'Enter the vendeur name'; end if;
  if length(n) > 40 then raise exception 'Vendeur name is too long (40 characters at most)'; end if;
  if cd is null or cd < 0 or cd > 365 or cd <> trunc(cd) then raise exception 'Credit period must be 0 to 365 days'; end if;
  select rate, coalesce(nullif(book_rate, 0), rate) into sr, book from settings where id = 1;
  -- an older app sends the limit in CDF: it becomes dollars at the sales rate
  if lim is null and app.num(p->>'credit_limit') > 0 then lim := round(app.num(p->>'credit_limit') / sr, 2); end if;
  if lim is null or lim <= 0 then raise exception 'Enter the credit limit in USD'; end if;
  -- what the vendeur already owed: dollars, Francs at a taux, or both (an older app sends the Francs as opening_balance)
  if oc is null and ou = 0 then oc := coalesce(app.num(p->>'opening_balance'), 0); end if;
  oc := coalesce(oc, 0);
  if oc < 0 or oc <> trunc(oc) or ou < 0 then raise exception 'Opening balance must be a whole amount of 0 or more'; end if;
  orate := round(coalesce(app.num(p->>'opening_rate'), book), 2);
  if oc > 0 and (orate is null or orate <= 0) then raise exception 'Enter the taux for the Francs owed'; end if;
  if oc > 0 and (orate < book / 2 or orate > book * 2) then raise exception 'Check the rate: % FC is far from the internal rate (% FC)', trim_scale(orate), trim_scale(book); end if;
  oval := ou + case when oc > 0 then oc / orate else 0 end;
  ob := oc + round(ou * orate);
  how := case when ou > 0 and oc > 0 then format(' (%s + %s at %s FC)', app.usd(ou), app.fc(oc::bigint), trim_scale(orate))
              when oc > 0 then format(' (%s at %s FC)', app.fc(oc::bigint), trim_scale(orate)) else '' end;
  if exists (select 1 from vendeurs where shop_id is not distinct from sid and lower(name) = lower(n) and id is distinct from vid) then
    raise exception 'A vendeur called "%" already exists in this %', n, case when sid is null then 'central store' else 'shop' end;
  end if;
  aname := 'Vendeur ' || n || ' (' || coalesce(s.code, 'CS') || ')';
  if exists (select 1 from accounts where lower(name) = lower(aname) and id is distinct from v.account_id) then
    raise exception 'A ledger called "%" already exists', aname;
  end if;
  if vid is null then
    insert into accounts (name, group_code, currency, shop_id, opening_amount, opening_side, opening_currency, opening_rate)
      values (aname, 'debtors', 'FC', sid, round(oval, 2), 'Dr', 'USD', orate) returning id into aid;
    insert into vendeurs (shop_id, name, phone, address, notes, credit_days, credit_limit, credit_limit_usd, opening_balance, opening_usd, opening_cdf, opening_rate,
        opening_value_usd, account_id, created_by_name)
      values (sid, n, left(btrim(coalesce(p->>'phone', '')), 30), left(btrim(coalesce(p->>'address', '')), 80), left(btrim(coalesce(p->>'notes', '')), 200),
        cd::int, round(lim * sr), lim, ob::bigint, ou, oc::bigint, case when oc > 0 or ou > 0 then orate end, round(oval, 4), aid, u.name)
      returning id into vid;
    update accounts set vendeur_id = vid where id = aid;
    perform app.log(u, format('Added vendeur %s (%s): credit %s days, limit %s%s', n, coalesce(s.name, 'Central store'), cd::int, app.usd(lim),
      case when oval > 0 then ', opening balance ' || app.usd(round(oval, 2)) || how else '' end));
  else
    if v.credit_limit_usd <> lim then chg := chg || format('limit %s to %s', app.usd(v.credit_limit_usd), app.usd(lim)); end if;
    if v.credit_days <> cd then chg := chg || format('credit %s to %s days', v.credit_days, cd::int); end if;
    if round(v.opening_value_usd, 2) <> round(oval, 2) or v.opening_usd <> ou or v.opening_cdf <> oc then
      chg := chg || format('opening balance %s to %s%s', app.usd(round(v.opening_value_usd, 2)), app.usd(round(oval, 2)), how);
    end if;
    if v.active <> coalesce((p->>'active')::boolean, v.active) then chg := chg || case when (p->>'active')::boolean then 'made active' else 'made inactive' end; end if;
    update vendeurs set name = n, phone = left(btrim(coalesce(p->>'phone', '')), 30), address = left(btrim(coalesce(p->>'address', '')), 80),
      notes = left(btrim(coalesce(p->>'notes', '')), 200), credit_days = cd::int, credit_limit = round(lim * sr), credit_limit_usd = lim,
      opening_balance = ob::bigint, opening_usd = ou, opening_cdf = oc::bigint, opening_rate = case when oc > 0 or ou > 0 then orate end, opening_value_usd = round(oval, 4),
      active = coalesce((p->>'active')::boolean, active)
      where id = vid;
    -- the opening as a value in USD; one that did not change keeps how it was booked
    if round(v.opening_value_usd, 2) <> round(oval, 2) or v.opening_usd <> ou or v.opening_cdf <> oc then
      update accounts set name = aname, opening_amount = round(oval, 2), opening_currency = 'USD', opening_side = 'Dr', opening_rate = orate where id = v.account_id;
    else
      update accounts set name = aname where id = v.account_id;
    end if;
    perform app.log(u, format('Updated vendeur %s%s', n, case when cardinality(chg) > 0 then ': ' || array_to_string(chg, ', ') else '' end));
  end if;
  return vid;
end $$;


create or replace function public.delete_vendeur(p_id uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); v public.vendeurs; st jsonb;
begin
  select * into v from vendeurs where id = p_id for update;
  if not found or (u.role = 'shopadmin' and v.shop_id is distinct from u.shop_id) then raise exception 'Vendeur not found'; end if;
  -- created by mistake: nothing was ever recorded for it, so it goes completely (an opening amount included)
  if not exists (select 1 from invoices where vendeur_id = v.id) and not exists (select 1 from vendeur_payments where vendeur_id = v.id)
     and not exists (select 1 from vendeur_promos where vendeur_id = v.id) and not exists (select 1 from voucher_lines where account_id = v.account_id) then
    delete from vendeurs where id = v.id;
    delete from accounts where id = v.account_id;
    perform app.log(u, format('Deleted vendeur %s (%s)%s', v.name, coalesce((select name from shops where id = v.shop_id), 'Central store'),
      case when v.opening_value_usd > 0 then format(', with the %s it was entered as owing', app.usd(round(v.opening_value_usd, 2))) else '' end));
    return 'deleted';
  end if;
  -- with history: kept, made inactive once it owes nothing
  st := app.vendeur_state(v);
  if abs((st->>'balance')::numeric) >= 0.005 then
    raise exception 'Vendeur % has goods or payments recorded and still owes %. Take the payment first; it is then made inactive, keeping its history', v.name, app.usd((st->>'balance')::numeric);
  end if;
  update vendeurs set active = false where id = v.id;
  perform app.log(u, format('Vendeur %s made inactive (its history is kept)', v.name));
  return 'inactive';
end $$;


create or replace function public.cancel_vendeur_payment(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); x public.vendeur_payments;
begin
  select * into x from vendeur_payments where id = p_id for update;
  if not found or (u.role = 'shopadmin' and x.shop_id is distinct from u.shop_id) then raise exception 'Payment not found'; end if;
  if x.status <> 'ok' then raise exception 'Payment % is already cancelled', x.no; end if;
  if length(btrim(coalesce(p_reason, ''))) < 4 then raise exception 'Write a short reason for cancelling this payment'; end if;
  update vendeur_payments set status = 'cancelled', cancel_reason = left(btrim(p_reason), 120), cancelled_by_name = u.name, cancelled_at = now() where id = p_id;
  update vouchers set status = 'cancelled', cancel_reason = left('Payment cancelled: ' || btrim(p_reason), 120)
    where source_type = 'vendeur_payment' and source_id = p_id and status = 'posted';
  perform app.log(u, format('Payment %s from vendeur %s (%s) cancelled: %s', x.no, (select name from vendeurs where id = x.vendeur_id), app.fc(x.amount), btrim(p_reason)));
end $$;


create or replace function public.vendeur_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); sid uuid := case when u.role = 'admin' then null else u.shop_id end; ino text; iid uuid := (p->>'id')::uuid; ex public.invoices; dv public.devices; s public.shops; vd public.vendeurs;
  seq int; ir numeric; book numeric; vr numeric; tz text; t timestamptz; it jsonb; pr public.products; pc public.product_costs; ln int := 0; q int; mult int;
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
    q := app.int_or_raise(it->>'qty', 'Quantity'); if q < 1 then raise exception 'Quantity must be 1 or more'; end if;
    piece := coalesce((it->>'piece')::boolean, false); mult := coalesce(app.num(it->>'mult'), 1)::int;
    unit := app.unit_named(pr, it->>'unit', mult, piece);
    -- the selling price in USD set by the Admin, and the same in Francs at the internal rate
    usd := app.unit_usd(pr, unit);
    if coalesce(usd, 0) <= 0 then raise exception '% has no selling price by the %', pr.name, unit; end if;
    price := round(usd * ir)::bigint;
    if piece then mult := 0; cost := coalesce(pc.cost_usd,0) / greatest(pr.pieces_per_set,1);
    else cost := coalesce(pc.cost_usd,0) * mult; end if;
    insert into invoice_items (invoice_id, line_no, product_id, name, unit, mult, piece, qty, price, line, cost_usd, price_usd, line_usd)
      values (iid, ln, pr.id, pr.name, unit, mult, piece, q, price, price * q, cost, usd, round(usd * q, 2));
    v_gross := v_gross + price * q;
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


create or replace function public.vendeur_pay(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); sid uuid := case when u.role = 'admin' then null else u.shop_id end; v public.vendeurs; st jsonb; book numeric; sr numeric; tz text;
  pusd numeric := round(coalesce(app.num(p->>'paid_usd'), 0), 2); pcdf numeric := app.num(p->>'paid_cdf'); rt numeric;
  val numeric; bal numeric; chg bigint := 0; kept bigint; amt_usd numeric; amt bigint; diff numeric; cash jsonb := '[]'; how text;
  pid uuid := gen_random_uuid(); pno text; dev uuid := nullif(p->>'device_id', '')::uuid;
begin
  if not app.feature('vendeurs') then raise exception 'Vendeurs (goods on credit) are not turned on in Settings'; end if;
  select * into v from vendeurs where id = (p->>'vendeur_id')::uuid and shop_id is not distinct from sid for update;
  if not found then raise exception 'Vendeur not found'; end if;
  -- an app from before this update sends the Francs as "amount"
  if pcdf is null and pusd = 0 then pcdf := app.num(p->>'amount'); end if;
  pcdf := coalesce(pcdf, 0);
  if pusd < 0 or pcdf < 0 then raise exception 'Amounts paid cannot be negative'; end if;
  if pcdf <> trunc(pcdf) then raise exception 'Enter the Francs paid as a whole number'; end if;
  if pusd = 0 and pcdf = 0 then raise exception 'Enter the amount paid, in USD or CDF'; end if;
  select rate, coalesce(nullif(book_rate, 0), rate), settings.tz into sr, book, tz from settings where id = 1;
  -- Francs from a vendeur always count at the internal rate (taux interne) of Settings
  rt := round(book, 2);
  if rt is null or rt <= 0 then raise exception 'Enter the taux for the Francs'; end if;
  if rt < book / 2 or rt > book * 2 then raise exception 'Check the exchange rate: % FC is far from the internal rate (% FC)', trim_scale(rt), trim_scale(book); end if;
  st := app.vendeur_state(v); bal := (st->>'balance')::numeric;
  if bal <= 0 then raise exception 'Vendeur % owes nothing', v.name; end if;
  val := round(pusd + pcdf / rt, 2);
  if val > bal then
    -- Francs only: what is owed is collected rounded up to 50 FC, so up to 49 FC over is the rounding, not too much
    if pusd = 0 and pcdf - bal * rt >= 50 then
      raise exception 'Vendeur % owes only % (% at %)', v.name, app.usd(bal), app.fc((ceil(bal * rt / 50) * 50)::bigint), trim_scale(rt);
    end if;
    if pusd > 0 then
      if round(pcdf / rt, 2) >= bal then raise exception 'The Francs alone pay all that % owes (%): take no dollars', v.name, app.usd(bal); end if;
      chg := (floor((val - bal) * rt / 50) * 50)::bigint;   -- the rest, back in Francs
    end if;
  end if;
  kept := pcdf::bigint - chg;
  amt_usd := least(round(pusd + kept / rt, 2), bal);
  amt := kept + round(pusd * rt)::bigint;
  if amt <= 0 then raise exception 'Enter the amount paid, in USD or CDF'; end if;
  if dev is not null and not exists (select 1 from devices where id = dev and shop_id = sid) then dev := null; end if;
  pno := app.vnum('VP', v.shop_id);
  insert into vendeur_payments (id, no, vendeur_id, shop_id, device_id, amount, rate, note, by_name, paid_usd, paid_cdf, usd_rate, change_cdf, amount_usd)
    values (pid, pno, v.id, v.shop_id, dev, amt, sr, left(btrim(coalesce(p->>'note', '')), 120), u.name, pusd, pcdf::bigint, rt, chg, amt_usd);
  -- the dollars into the shop's USD cash, the Francs kept into its Franc cash, off the vendeur's ledger in USD
  if pusd > 0 then cash := cash || jsonb_build_array(jsonb_build_object('account', app.shop_acc('CASH_SHOP_USD', v.shop_id), 'side', 'Dr', 'amount', pusd, 'currency', 'USD', 'memo', 'Paid in USD')); end if;
  if kept <> 0 then cash := cash || jsonb_build_array(jsonb_build_object('account', app.shop_acc('CASH_SHOP', v.shop_id), 'side', case when kept > 0 then 'Dr' else 'Cr' end,
    'amount', abs(kept), 'currency', 'FC', 'rate', rt)); end if;
  -- what the rounding of the Francs (given back, or collected to the next 50 FC) leaves over
  diff := round(pusd + kept / rt - amt_usd, 2);
  if abs(diff) >= 0.005 then
    cash := cash || jsonb_build_array(jsonb_build_object('code', 'FX_GAIN', 'side', case when diff > 0 then 'Cr' else 'Dr' end, 'amount', abs(diff), 'currency', 'USD', 'memo', 'Rounding of the Francs given back'));
  end if;
  perform app.post('receipt', (now() at time zone tz)::date, format('Payment %s from vendeur %s', pno, v.name), pno, 'vendeur_payment', pid,
    cash || jsonb_build_array(
      jsonb_build_object('account', v.account_id, 'side', 'Cr', 'amount', amt_usd, 'currency', 'USD', 'memo', nullif(btrim(coalesce(p->>'note', '')), ''))),
    u.name);
  how := concat_ws(' + ', case when pusd > 0 then app.usd(pusd) end, case when pcdf > 0 then app.fc(pcdf::bigint) || ' at ' || trim_scale(rt) end)
    || case when chg > 0 then ', ' || app.fc(chg) || ' given back' else '' end;
  perform app.log(u, format('Payment %s from vendeur %s: %s (%s), %s left to pay', pno, v.name, app.usd(amt_usd), how, app.usd(bal - amt_usd)));
  return jsonb_build_object('id', pid, 'no', pno, 'amount', amt_usd, 'amount_cdf', amt, 'at', now(), 'by_name', u.name, 'vendeur', v.name, 'before', bal,
    'paid_usd', pusd, 'paid_cdf', pcdf::bigint, 'usd_rate', rt, 'change_cdf', chg, 'state', app.vendeur_state(v));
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


create or replace function public.vendeur_collections(p_from date, p_to date, p_shop uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); tz text;
begin
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  select settings.tz into tz from settings where id = 1;
  return jsonb_build_object('from', p_from, 'to', p_to, 'shop_id', p_shop, 'payments', (
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'no', x.no, 'at', x.at, 'vendeur_id', x.vendeur_id, 'vendeur', v.name,
        'shop_id', x.shop_id, 'shop_name', coalesce(s.name, 'Central store'), 'amount_usd', round(coalesce(x.amount_usd, x.amount / nullif(x.rate, 0)), 2), 'amount_cdf', x.amount,
        'paid_usd', x.paid_usd, 'paid_cdf', x.paid_cdf, 'by_name', x.by_name) order by x.at), '[]')
    from vendeur_payments x join vendeurs v on v.id = x.vendeur_id left join shops s on s.id = x.shop_id
    where x.status = 'ok' and (p_shop is null or x.shop_id = p_shop) and (x.at at time zone tz)::date between p_from and p_to));
end $$;


create or replace function public.item_sales(p_from date, p_to date, p_shop uuid default null, p_credit boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); tz text;
begin
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  select settings.tz into tz from settings where id = 1;
  return (
    with sold as (
      select i.shop_id, ii.product_id,
        sum(case when ii.piece then ii.qty / greatest(coalesce(p.pieces_per_set, 1), 1)::numeric else ii.qty * ii.mult end) qty
      from invoices i join invoice_items ii on ii.invoice_id = i.id join products p on p.id = ii.product_id
      where i.shop_id is not null and (p_shop is null or i.shop_id = p_shop) and (not coalesce(p_credit, false) or i.vendeur_id is not null)
        and (i.t at time zone tz)::date between p_from and p_to
      group by i.shop_id, ii.product_id
    ),
    st as (
      select ss.shop_id, ss.product_id, ss.qty from shop_stock ss join shops s on s.id = ss.shop_id
      where ss.qty <> 0 and s.active and (p_shop is null or ss.shop_id = p_shop)
    ),
    k as (select shop_id, product_id from sold union select shop_id, product_id from st)
    select jsonb_build_object('from', p_from, 'to', p_to, 'shop_id', p_shop, 'credit', coalesce(p_credit, false),
      'rows', coalesce(jsonb_agg(jsonb_build_object('product_id', k.product_id, 'shop_id', k.shop_id,
        'sold', round(coalesce(sold.qty, 0), 2), 'stock', coalesce(st.qty, 0))), '[]'))
    from k left join sold on sold.shop_id = k.shop_id and sold.product_id = k.product_id
      left join st on st.shop_id = k.shop_id and st.product_id = k.product_id
  );
end $$;


create or replace function public.stock_report(p_from date, p_to date, p_shop uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); tz text;
begin
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  select settings.tz into tz from settings where id = 1;
  return (
    with
    inn as (
      -- deliveries from the central store, as received by the shop
      select i.product_id, coalesce(i.received_qty, i.qty)::numeric qty from deliveries d join delivery_items i on i.delivery_id = d.id
        where d.status = 'received' and (p_shop is null or d.shop_id = p_shop) and (d.received_at at time zone tz)::date between p_from and p_to
      union all
      -- stock added straight into the shop, and goods from a supplier received into the shop
      select i.product_id, i.qty::numeric from stock_arrivals a join stock_arrival_items i on i.arrival_id = a.id
        where (p_shop is null or a.shop_id = p_shop) and (a.at at time zone tz)::date between p_from and p_to
      union all
      -- another shop's return sent on to this shop
      select i.product_id, coalesce(i.received_qty, i.qty)::numeric from shop_returns r join return_items i on i.return_id = r.id
        where r.outcome = 'shop' and r.to_shop_id is not null and (p_shop is null or r.to_shop_id = p_shop)
          and (coalesce(r.received_at, r.created_at) at time zone tz)::date between p_from and p_to
    ),
    ret as (
      select i.product_id, i.qty::numeric qty from shop_returns r join return_items i on i.return_id = r.id
        where r.status <> 'cancelled' and (p_shop is null or r.shop_id = p_shop) and (r.created_at at time zone tz)::date between p_from and p_to
    ),
    sold as (
      select ii.product_id,
        sum(case when ii.piece then ii.qty / greatest(coalesce(p.pieces_per_set, 1), 1) else ii.qty * ii.mult end) qty,
        sum(coalesce(ii.line_usd, ii.line::numeric * i.total / nullif(i.gross, 0) / nullif(coalesce(i.usd_rate, i.rate), 0), 0)) usd,
        sum(ii.cost_usd * ii.qty) cost
      from invoices i join invoice_items ii on ii.invoice_id = i.id join products p on p.id = ii.product_id
      where i.shop_id is not null and (p_shop is null or i.shop_id = p_shop) and (i.t at time zone tz)::date between p_from and p_to
      group by ii.product_id
    ),
    ids as (select product_id from inn union select product_id from ret union select product_id from sold)
    select jsonb_build_object('from', p_from, 'to', p_to, 'shop_id', p_shop, 'rows', coalesce(jsonb_agg(jsonb_build_object(
      'product_id', ids.product_id,
      'in_qty', coalesce((select sum(qty) from inn where inn.product_id = ids.product_id), 0),
      'ret_qty', coalesce((select sum(qty) from ret where ret.product_id = ids.product_id), 0),
      'sold_qty', coalesce(s.qty, 0), 'sold_usd', round(coalesce(s.usd, 0), 2), 'sold_cost', round(coalesce(s.cost, 0), 2))), '[]'))
    from ids left join sold s on s.product_id = ids.product_id
  );
end $$;


-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.vendeur_list(uuid), public.vendeur_statement(uuid, date, date), public.save_vendeur(jsonb), public.delete_vendeur(uuid),
  public.cancel_vendeur_payment(uuid, text), public.vendeur_sale(jsonb), public.vendeur_pay(jsonb), public.edit_vendeur_sale(uuid, jsonb, text),
  public.vendeur_collections(date, date, uuid), public.item_sales(date, date, uuid, boolean), public.stock_report(date, date, uuid) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
