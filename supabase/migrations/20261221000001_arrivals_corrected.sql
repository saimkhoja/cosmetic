-- QuickSales: a corrected supplier receipt always shows its latest quantities to the Shop Admin.
-- Before, the "new stock" notice was corrected with its receipt only while the Shop Admin had not opened it; one already
-- seen kept the first quantities (the shop's stock itself was always corrected). Now:
--  * a receipt corrected (quantities or promo items) updates its notice, seen or not, and marks it corrected;
--  * a notice the Shop Admin had already seen pops up again, so they see the corrected quantities;
--  * notices already there take the quantities of their receipts as they are now; those that differ are marked corrected
--    (and shown again when the receipt was corrected in the last 30 days).
-- Already running QuickSales? Run this file once, after 20261220000001_promo_report_dates.sql. It changes no stock.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'promo_report_range') then
    raise exception 'Run supabase/migrations/20261220000001_promo_report_dates.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

alter table public.stock_arrivals add column if not exists corrected_at timestamptz;

-- a notice takes its receipt's quantities as they are now (goods and promo items); true when they changed
create or replace function app.arrival_follow(p_arrival uuid, p_grn uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare before text; after text;
begin
  select string_agg(product_id || ':' || qty, ',' order by product_id) into before from stock_arrival_items where arrival_id = p_arrival;
  select string_agg(x.product_id || ':' || x.q, ',' order by x.product_id) into after from (
    select product_id, sum(qty)::int q from (select product_id, qty from grn_items where grn_id = p_grn
      union all select product_id, qty from grn_promo_items where grn_id = p_grn) y group by product_id having sum(qty) > 0) x;
  if before is not distinct from after then return false; end if;
  delete from stock_arrival_items where arrival_id = p_arrival;
  insert into stock_arrival_items (arrival_id, product_id, qty)
    select p_arrival, y.product_id, sum(y.qty)::int from (select product_id, qty from grn_items where grn_id = p_grn
      union all select product_id, qty from grn_promo_items where grn_id = p_grn) y group by y.product_id having sum(y.qty) > 0;
  return true;
end $$;

-- the receipt deleted: a notice not yet seen goes; one already seen is marked. Corrected: its notice shows the receipt's
-- quantities now, marked corrected, and is shown to the Shop Admin again
create or replace function app.trg_grn_arrival() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare a record;
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    delete from stock_arrivals where grn_id = new.id and seen_at is null;
    update stock_arrivals set what = left(what || ' (receipt deleted afterwards)', 120) where grn_id = new.id and seen_at is not null and what not like '%(receipt deleted afterwards)';
  elsif new.status <> 'cancelled' and new.edited_at is distinct from old.edited_at then
    for a in select id from stock_arrivals where grn_id = new.id loop
      if app.arrival_follow(a.id, new.id) then
        update stock_arrivals set corrected_at = now(), seen_at = null, seen_by_name = null where id = a.id;
      end if;
    end loop;
  end if;
  return new;
end $$;

-- the notices already there: their receipt's quantities now
do $$ declare a record; begin
  for a in select s.id, s.grn_id, g.edited_at from stock_arrivals s join grns g on g.id = s.grn_id where s.kind = 'goods_in' and g.status <> 'cancelled' loop
    if app.arrival_follow(a.id, a.grn_id) then
      update stock_arrivals set corrected_at = coalesce(a.edited_at, now()),
        seen_at = case when a.edited_at > now() - interval '30 days' then null else seen_at end,
        seen_by_name = case when a.edited_at > now() - interval '30 days' then null else seen_by_name end
      where id = a.id;
    end if;
  end loop;
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
