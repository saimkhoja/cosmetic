-- QuickSales: the Admin's reports on vendeurs and on sales by item (Vendeurs and Reports pages, Admin only).
-- - vendeur_collections: the payments vendeurs made between two days, for a shop or every shop.
-- - item_sales: per item and per shop, the pcs sold between two days (every sale, or only the credit sales to vendeurs)
--   and the stock each shop has now. The screen works out the average sales per month and the totals.
-- Already running QuickSales? Run this file once, after 20261226000001_live_prices.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'catalog_version') then
    raise exception 'Run supabase/migrations/20261226000001_live_prices.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- the payments taken from vendeurs between two days (the shop's time zone, both ends included); cancelled ones left out
create or replace function public.vendeur_collections(p_from date, p_to date, p_shop uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); tz text;
begin
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  select settings.tz into tz from settings where id = 1;
  return jsonb_build_object('from', p_from, 'to', p_to, 'shop_id', p_shop, 'payments', (
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'no', x.no, 'at', x.at, 'vendeur_id', x.vendeur_id, 'vendeur', v.name,
        'shop_id', x.shop_id, 'shop_name', s.name, 'amount_usd', round(coalesce(x.amount_usd, x.amount / nullif(x.rate, 0)), 2), 'amount_cdf', x.amount,
        'paid_usd', x.paid_usd, 'paid_cdf', x.paid_cdf, 'by_name', x.by_name) order by x.at), '[]')
    from vendeur_payments x join vendeurs v on v.id = x.vendeur_id join shops s on s.id = x.shop_id
    where x.status = 'ok' and (p_shop is null or x.shop_id = p_shop) and (x.at at time zone tz)::date between p_from and p_to));
end $$;

-- rows: [{product_id, shop_id, sold, stock}]: pcs sold between two days (a piece of a mixed set counts as its share of a
-- set) and the shop's stock now; an item with neither is left out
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
      where (p_shop is null or i.shop_id = p_shop) and (not coalesce(p_credit, false) or i.vendeur_id is not null)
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

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.vendeur_collections(date, date, uuid), public.item_sales(date, date, uuid, boolean) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
