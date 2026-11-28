-- QuickSales: faster for a big catalogue and many sales (a supermarket).
-- - The best sellers of the last 30 days (item_ranks, read by every till every 2 minutes and by the Home and Stock
--   pages) went through every sale line once per item: with 8 000 items and 150 000 sale lines it took over a minute
--   (on the live site it was stopped after 8 seconds, every time, and slowed everything else). It now adds the sale
--   lines up once: under a tenth of a second, the same result.
-- - Indexes: a sale line's item (used when an item is changed or deleted), sales by date across shops (reports for all
--   shops), and the newest change to the items: every change to an item now stamps it, and the till checks that to
--   download the catalogue only when it changed.
-- Already running QuickSales? Run this file once, after 20261208000001_footer_100.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'save_settings' and pg_get_functiondef(oid) like '%then 100 else 80%') then
    raise exception 'Run supabase/migrations/20261208000001_footer_100.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

create index if not exists invoice_items_product on public.invoice_items (product_id);
create index if not exists invoices_t on public.invoices (t desc);
create index if not exists products_updated on public.products (updated_at desc);
-- every change to an item stamps it, so the till sees that the catalogue changed (a price, a name, a barcode…)
create or replace function app.trg_product_touch() returns trigger
language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
drop trigger if exists product_touch on public.products;
create trigger product_touch before update on public.products for each row execute function app.trg_product_touch();

-- the best sellers of the last 30 days: every sale line of those days added up once (not item by item), each in pcs
-- (or sets; a piece of a set is that part of a set)
create or replace function public.item_ranks(p_shop uuid default null) returns table (product_id uuid, sold_30 numeric, in_season boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','whop','shopadmin','till'); sid uuid := case when u.role in ('shopadmin','till') then u.shop_id else p_shop end;
  m int := extract(month from now() at time zone (select tz from settings where id = 1))::int;
begin
  return query
  with sold as (
    select ii.product_id as pid, sum(case when ii.piece then ii.qty::numeric else ii.qty * greatest(ii.mult, 1) end) filter (where not ii.piece) as whole,
      sum(ii.qty::numeric) filter (where ii.piece) as pieces
    from invoices i join invoice_items ii on ii.invoice_id = i.id
    where i.t > now() - interval '30 days' and (sid is null or i.shop_id = sid)
    group by ii.product_id
  )
  select p.id, coalesce(s.whole, 0) + coalesce(s.pieces / greatest(p.pieces_per_set, 1), 0),
    coalesce(not c.seasonal or m = any(c.season_months), true)
  from products p left join sold s on s.pid = p.id left join categories c on c.name = p.category
  where p.active;
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.item_ranks(uuid) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
