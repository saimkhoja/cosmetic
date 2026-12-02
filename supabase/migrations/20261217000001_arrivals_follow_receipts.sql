-- QuickSales: the Shop Admin's "new stock" notice follows the supplier receipt it came from.
-- Without a central store, goods received from a supplier go straight into a shop and its Shop Admin is told (a notice
-- that waits until they open it). Now:
--  * a receipt deleted before the Shop Admin saw its notice: the notice goes too, so they are never told about stock
--    that is no longer there. One they had already seen stays in "Stock received", marked as deleted afterwards.
--  * a receipt corrected before the notice was seen: the notice shows the corrected quantities.
-- Each notice now knows its receipt (grn_id); older ones are matched by their receipt number.
-- Already running QuickSales? Run this file once, after 20261216000001_promo_goods_credit_edit.sql. It changes no stock.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'grn_promo_items') then
    raise exception 'Run supabase/migrations/20261216000001_promo_goods_credit_edit.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

alter table public.stock_arrivals add column if not exists grn_id uuid references public.grns(id) on delete set null;
create index if not exists stock_arrivals_grn on public.stock_arrivals (grn_id) where grn_id is not null;
-- notices from before: their receipt by its number ("GRN-0004 from BELTEXCO")
update public.stock_arrivals a set grn_id = g.id from public.grns g
  where a.kind = 'goods_in' and a.grn_id is null and g.shop_id = a.shop_id and a.what like g.no || ' from %';

-- a new notice of goods from a supplier is tied to its receipt
create or replace function app.trg_arrival_grn() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.kind = 'goods_in' and new.grn_id is null then
    select g.id into new.grn_id from grns g where g.shop_id = new.shop_id and new.what like g.no || ' from %' order by g.received_at desc limit 1;
  end if;
  return new;
end $$;
drop trigger if exists arrival_grn on public.stock_arrivals;
create trigger arrival_grn before insert on public.stock_arrivals for each row execute function app.trg_arrival_grn();

-- the receipt deleted: a notice not yet seen goes; one already seen is marked. Corrected: an unseen notice takes the
-- receipt's quantities as they are now (goods and promo items)
create or replace function app.trg_grn_arrival() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare a record;
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    delete from stock_arrivals where grn_id = new.id and seen_at is null;
    update stock_arrivals set what = left(what || ' (receipt deleted afterwards)', 120) where grn_id = new.id and seen_at is not null and what not like '%(receipt deleted afterwards)';
  elsif new.status <> 'cancelled' and new.edited_at is distinct from old.edited_at then
    for a in select id from stock_arrivals where grn_id = new.id and seen_at is null loop
      delete from stock_arrival_items where arrival_id = a.id;
      insert into stock_arrival_items (arrival_id, product_id, qty)
        select a.id, x.product_id, sum(x.qty)::int from (select product_id, qty from grn_items where grn_id = new.id
          union all select product_id, qty from grn_promo_items where grn_id = new.id) x group by x.product_id having sum(x.qty) > 0;
    end loop;
  end if;
  return new;
end $$;
drop trigger if exists grn_arrival on public.grns;
create trigger grn_arrival after update of status, edited_at on public.grns for each row execute function app.trg_grn_arrival();

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
