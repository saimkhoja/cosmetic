-- QuickSales: the promo report for any period, from a start date to an end date.
-- The Shop Admin chose a month (a month box that some browsers, Safari on a Mac, show as "2026---"). Now the report is
-- for the dates chosen, with This month, Last month, Last 3 months and Last 6 months a click away: the promo items given
-- out in those dates (each item, how many, with cash sales and with credit sales), counted by quantity only.
-- Keep report saves the period's report; Settle closes the promo items of the period that are still open (the promo
-- count of those dates starts again at zero). Reports kept or settled before keep their month.
-- Already running QuickSales? Run this file once, after 20261219000001_arrivals_follow_receipts.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stock_arrivals' and column_name = 'grn_id') then
    raise exception 'Run supabase/migrations/20261219000001_arrivals_follow_receipts.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- the period a report covers (empty for the reports made by month before)
alter table public.promo_reports add column if not exists date_from date;
alter table public.promo_reports add column if not exists date_to date;

-- the promo items of a shop given out between two days (cancelled ones left out): each item and how many, with cash
-- sales and with credit sales, how many are still open, and the cash-sale promos one by one. p_open: only the open ones.
create or replace function app.promo_range(p_shop uuid, p_from date, p_to date, p_open boolean default false) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with z as (select tz from settings where id = 1),
  pr as (
    select p.*, (p.t at time zone (select tz from z))::date as d from vendeur_promos p
    where p.shop_id = p_shop and p.status <> 'cancelled' and (not p_open or p.status = 'open')
      and (p.t at time zone (select tz from z))::date between p_from and p_to
  ), it as (
    select i.product_id, min(i.name) as name, min(i.unit) as unit, sum(i.qty) as qty, 0 as carried,
      coalesce(sum(i.qty) filter (where pr.vendeur_id is null), 0) as cash_qty, coalesce(sum(i.qty) filter (where pr.vendeur_id is not null), 0) as credit_qty,
      coalesce(sum(i.qty) filter (where pr.status = 'open'), 0) as open_qty
    from pr join vendeur_promo_items i on i.promo_id = pr.id group by i.product_id
  )
  select jsonb_build_object('month', date_trunc('month', p_to)::date, 'from', p_from, 'to', p_to,
    'n', (select count(*) from pr), 'open_n', (select count(*) from pr where status = 'open'), 'value', (select coalesce(sum(value), 0) from pr),
    'pcs', (select coalesce(sum(qty), 0) from it), 'carried_pcs', 0, 'open_pcs', (select coalesce(sum(open_qty), 0) from it),
    'cash_pcs', (select coalesce(sum(cash_qty), 0) from it), 'credit_pcs', (select coalesce(sum(credit_qty), 0) from it),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'unit', unit, 'qty', qty, 'carried', carried, 'cash_qty', cash_qty, 'credit_qty', credit_qty, 'open_qty', open_qty)
      order by lower(name)), '[]') from it),
    'cash_promos', (select coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'no', pr.no, 'date', pr.d, 'invoice', pr.invoice_no, 'value', pr.value, 'by_name', pr.by_name, 'status', pr.status,
        'items', (select jsonb_agg(jsonb_build_object('name', i.name, 'unit', i.unit, 'qty', i.qty) order by i.line_no) from vendeur_promo_items i where i.promo_id = pr.id))
      order by pr.t desc), '[]') from pr where pr.vendeur_id is null))
$$;

-- the promo report of a period (vendeurs or promos on cash sales turned on), with the reports kept and settled
create or replace function public.promo_report_range(p_from date, p_to date, p_shop uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); sid uuid; tz text;
begin
  if u.role = 'shopadmin' and not (app.feature('vendeurs') or app.feature('cash_promo')) then raise exception 'Promo items are not turned on in Settings'; end if;
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  sid := case when u.role = 'shopadmin' then u.shop_id else p_shop end;
  if sid is null then raise exception 'Choose the shop'; end if;
  select settings.tz into tz from settings where id = 1;
  return app.promo_range(sid, p_from, p_to) || jsonb_build_object('shop_id', sid, 'shop_name', (select name from shops where id = sid),
    'oldest_open', (select min((t at time zone tz)::date) from vendeur_promos where shop_id = sid and status = 'open'),
    'reports', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'month', r.month, 'from', r.date_from, 'to', r.date_to, 'status', r.status, 'n', r.n, 'total', r.total,
        'by_name', r.by_name, 'at', r.at, 'data', r.data) order by r.at desc), '[]') from (select * from promo_reports where shop_id = sid order by at desc limit 36) r));
end $$;

-- keep the report of a period as it is, or settle it: its open promo items are closed and the count starts again at zero
create or replace function public.close_promo_range(p_from date, p_to date, p_action text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); d jsonb; rid uuid; tz text; what text; today date;
begin
  if not (app.feature('vendeurs') or app.feature('cash_promo')) then raise exception 'Promo items are not turned on in Settings'; end if;
  if p_action not in ('keep', 'settle') then raise exception 'Choose keep or settle'; end if;
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  select settings.tz into tz from settings where id = 1;
  today := (now() at time zone tz)::date;
  if p_from > today then raise exception 'Those dates have not started yet'; end if;
  what := to_char(p_from, 'DD/MM/YYYY') || ' to ' || to_char(least(p_to, today), 'DD/MM/YYYY');
  perform 1 from shops where id = u.shop_id for update;   -- one report at a time per shop
  d := app.promo_range(u.shop_id, p_from, p_to, p_action = 'settle');
  if (d->>'n')::int = 0 then raise exception 'There are no % promo items from %', case when p_action = 'settle' then 'open' else '' end, what; end if;
  if p_action = 'keep' then
    update promo_reports set n = (d->>'n')::int, total = (d->>'value')::bigint, data = d, by_name = u.name, at = now()
      where shop_id = u.shop_id and date_from = p_from and date_to = p_to and status = 'kept' returning id into rid;
    if rid is null then
      insert into promo_reports (shop_id, month, date_from, date_to, status, n, total, data, by_name)
        values (u.shop_id, date_trunc('month', p_to)::date, p_from, p_to, 'kept', (d->>'n')::int, (d->>'value')::bigint, d, u.name) returning id into rid;
    end if;
    perform app.log(u, format('Promo report %s kept: %s promos, %s pieces', what, d->>'n', d->>'pcs'));
  else
    insert into promo_reports (shop_id, month, date_from, date_to, status, n, total, data, by_name)
      values (u.shop_id, date_trunc('month', p_to)::date, p_from, p_to, 'settled', (d->>'n')::int, (d->>'value')::bigint, d, u.name) returning id into rid;
    update vendeur_promos set status = 'settled', report_id = rid, settled_at = now(), settled_by_name = u.name
      where shop_id = u.shop_id and status = 'open' and (t at time zone tz)::date between p_from and p_to;
    delete from promo_reports where shop_id = u.shop_id and date_from = p_from and date_to = p_to and status = 'kept';
    perform app.log(u, format('Promo report %s settled: %s promos, %s pieces; their promo count starts again at zero', what, d->>'n', d->>'pcs'));
  end if;
  return (select to_jsonb(r) from promo_reports r where r.id = rid);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.promo_report_range(date, date, uuid), public.close_promo_range(date, date, text) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
