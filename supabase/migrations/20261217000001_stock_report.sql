-- QuickSales: Stock report (Shop stock page, Admin only).
-- For a shop (or every shop) and a period: per item, the stock that came into the shop (deliveries received from the
-- central store, stock added straight into the shop, goods received from a supplier into the shop, and goods sent on to it
-- from another shop's return), the goods the shop sent back (returns, cancelled ones left out) and what it sold (pcs and
-- USD). The screen values the stock at cost and at selling price in USD and works out the totals.
-- Already running QuickSales? Run this file once, after 20261216000001_promo_goods_credit_edit.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'grn_promo_items') then
    raise exception 'Run supabase/migrations/20261216000001_promo_goods_credit_edit.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- rows: [{product_id, in_qty, ret_qty, sold_qty, sold_usd, sold_cost}]; days in the shop time zone, both ends included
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
      where (p_shop is null or i.shop_id = p_shop) and (i.t at time zone tz)::date between p_from and p_to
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
grant execute on function public.stock_report(date, date, uuid) to authenticated;
