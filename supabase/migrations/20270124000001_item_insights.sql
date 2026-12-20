-- QuickSales: item insights for QS Intelligence (sales and stock forecasting, what to restock, dead stock).
-- One read-only report, item_insights(): for each item, the quantity sold in each of the last weeks, this month so far
-- against the same days of last month, the last two whole months, the stock now, how many days it lasts at the rate of
-- the last 4 weeks, and when it last sold and last came in. QS Intelligence (the clients' help chat) reads it to answer
-- "what should I restock", "what is not moving", "what moved more than usual this week".
-- It runs with the caller's own rights (security invoker): row level security gives a Shop Admin their own shop and
-- the sales they can see, as everywhere in QuickSales; the Admin chooses a shop or gets all of them.
-- Already running QuickSales? Run this file once, after 20270123000001_decimal_returns.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'return_items' and column_name = 'qty' and data_type = 'numeric') then
    raise exception 'Run supabase/migrations/20270123000001_decimal_returns.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

create or replace function public.item_insights(p_shop uuid default null, p_weeks int default 8, p_find text default '')
returns jsonb language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare
  role app_role := app.my_role();
  sid uuid := case when role = 'shopadmin' then app.my_shop() else p_shop end;
  tz text := coalesce((select s.tz from settings s where s.id = 1), 'UTC');
  today date := (now() at time zone tz)::date;
  w int := least(greatest(coalesce(p_weeks, 8), 4), 26);
  m0 date := date_trunc('month', today)::date;             -- this month
  m1 date := (date_trunc('month', today) - interval '1 month')::date;
  m2 date := (date_trunc('month', today) - interval '2 months')::date;
  since date := least(today - 7 * w + 1, m2);
  find text := coalesce(btrim(p_find), '');
begin
  if role is null or role not in ('admin', 'shopadmin') then raise exception 'You do not have permission for this action' using errcode = '42501'; end if;
  return (
    with sold as (
      -- each line in the item's stock unit (a dozen counts 12 pcs, a piece of a set its share of the set)
      select ii.product_id as pid, (i.t at time zone tz)::date as day,
        case when ii.piece then ii.qty / greatest(p.pieces_per_set, 1) else ii.qty * greatest(ii.mult, 1) end as q,
        ii.line / nullif(i.rate, 0) as usd
      from invoices i join invoice_items ii on ii.invoice_id = i.id join products p on p.id = ii.product_id
      where i.t >= (since::timestamp at time zone tz) and (sid is null or i.shop_id = sid)
    ), wk as (
      select s.pid, g.k, sum(s.q) as q from sold s join generate_series(1, w) as g(k) on s.day between today - 7 * g.k + 1 and today - 7 * (g.k - 1) group by s.pid, g.k
    ), per as (
      select pid,
        (select array_agg(round(coalesce(wk.q, 0), 3) order by g.k desc) from generate_series(1, w) as g(k) left join wk on wk.pid = sold.pid and wk.k = g.k) as weekly,
        sum(q) filter (where day > today - 28) as sold_4w, sum(usd) filter (where day > today - 28) as usd_4w,
        sum(q) filter (where day >= m0) as mtd,
        sum(q) filter (where day >= m1 and day <= m1 + (today - m0) and day < m0) as last_same,
        sum(q) filter (where day >= m1 and day < m0) as last_m,
        sum(q) filter (where day >= m2 and day < m1) as prev_m,
        max(day) as last_sold
      from sold group by pid
    ), came as (
      select a.product_id as pid, max((x.at at time zone tz)::date) as last_in,
        sum(a.qty) filter (where (x.at at time zone tz)::date > today - 7 * w) as in_qty
      from stock_arrival_items a join stock_arrivals x on x.id = a.arrival_id
      where sid is null or x.shop_id = sid group by a.product_id
      union all
      select d.product_id, max((x.received_at at time zone tz)::date), sum(coalesce(d.received_qty, d.qty)) filter (where (x.received_at at time zone tz)::date > today - 7 * w)
      from delivery_items d join deliveries x on x.id = d.delivery_id
      where x.received_at is not null and (sid is null or x.shop_id = sid) group by d.product_id
      union all
      select g.product_id, max((x.received_at at time zone tz)::date), sum(g.qty) filter (where (x.received_at at time zone tz)::date > today - 7 * w)
      from grn_items g join grns x on x.id = g.grn_id
      where x.status <> 'cancelled' and x.received_at is not null and ((sid is null and x.shop_id is null) or x.shop_id = sid) group by g.product_id
    ), came1 as (select pid, max(last_in) as last_in, sum(in_qty) as in_qty from came group by pid),
    stock as (select product_id as pid, sum(qty) as qty from shop_stock where sid is null or shop_id = sid group by product_id),
    rows as (
      select p.name, p.sku, p.category, p.stock_unit,
        round(coalesce(st.qty, 0) + case when sid is null and role = 'admin' then coalesce(p.wh_qty, 0) else 0 end, 3) as stock,
        case when sid is null and role = 'admin' then round(coalesce(p.wh_qty, 0), 3) end as in_central_store,
        p.reorder,
        coalesce(per.weekly, array_fill(0::numeric, array[w])) as weekly,
        round(coalesce(per.sold_4w, 0), 3) as sold_4w, round(coalesce(per.usd_4w, 0), 2) as sales_usd_4w,
        round(coalesce(per.mtd, 0), 3) as this_month, round(coalesce(per.last_same, 0), 3) as last_month_same_days,
        round(coalesce(per.last_m, 0), 3) as last_month, round(coalesce(per.prev_m, 0), 3) as month_before,
        case when coalesce(per.sold_4w, 0) > 0 then greatest(0, round((coalesce(st.qty, 0) + case when sid is null and role = 'admin' then coalesce(p.wh_qty, 0) else 0 end) / (per.sold_4w / 28.0))) end as days_of_stock,
        per.last_sold, c.last_in, round(coalesce(c.in_qty, 0), 3) as came_in,
        coalesce(not cat.seasonal or extract(month from today)::int = any(cat.season_months), true) as in_season
      from products p
        left join per on per.pid = p.id left join came1 c on c.pid = p.id left join stock st on st.pid = p.id
        left join categories cat on cat.name = p.category
      where p.archived_at is null and (p.active or per.pid is not null)
        and (per.pid is not null or coalesce(st.qty, 0) <> 0 or coalesce(c.in_qty, 0) > 0 or (sid is null and role = 'admin' and coalesce(p.wh_qty, 0) <> 0))
        and (find = '' or p.name ilike '%' || find || '%' or p.sku ilike '%' || find || '%' or p.category ilike '%' || find || '%')
    )
    select jsonb_build_object(
      'today', today, 'time_zone', tz, 'shop', coalesce((select name from shops where id = sid), 'all shops' || case when role = 'admin' then ' and the central store' else '' end),
      'weeks', w, 'week_ends', (select jsonb_agg(today - 7 * (g.k - 1) order by g.k desc) from generate_series(1, w) as g(k)),
      'note', 'Quantities in each item''s stock unit. weekly: the quantity sold in each 7-day week, oldest first, the last one ending today. days_of_stock: the stock now divided by the daily sales of the last 4 weeks (empty: nothing sold). came_in: the quantity received in those weeks.',
      'columns', jsonb_build_array('name', 'sku', 'category', 'unit', 'stock', 'in_central_store', 'reorder', 'weekly', 'sold_4w', 'sales_usd_4w', 'this_month',
        'last_month_same_days', 'last_month', 'month_before', 'days_of_stock', 'last_sold', 'last_in', 'came_in', 'in_season'),
      'rows', coalesce((select jsonb_agg(jsonb_build_array(name, sku, category, stock_unit, stock, in_central_store, reorder, weekly, sold_4w, sales_usd_4w, this_month,
        last_month_same_days, last_month, month_before, days_of_stock, last_sold, last_in, came_in, in_season) order by sold_4w desc, stock desc, name) from rows), '[]'))
  );
end $$;
revoke all on function public.item_insights(uuid, int, text) from public, anon;
grant execute on function public.item_insights(uuid, int, text) to authenticated;
