-- QuickSales: the tills show a new price at once, and never miss a change to the items.
-- - catalog_version: one number, raised in the same transaction as any change to the items the tills use (a price, a
--   name, a barcode, a new or deleted item…), not by stock moves in the central store. The till compares it with the one
--   it downloaded the items at.
--   Before, the till compared the newest "changed at" time of the items; that time is when a change started, so a change
--   that took longer than another one made at the same moment could stay unseen for up to 30 minutes.
-- - The tills listen for that number to change (Supabase Realtime) and download the items again within seconds, so a
--   price changed in Inventory, by an Excel import or while receiving goods shows on every till at once. Without a live
--   connection the till still checks every 2 minutes, and when its tab is opened again.
-- Already running QuickSales? Run this file once, after 20261225000001_price_on_receive.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = 'receive_prices') then
    raise exception 'Run supabase/migrations/20261225000001_price_on_receive.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

create table if not exists public.catalog_version (
  id int primary key default 1 check (id = 1),
  v  bigint not null default 0,
  at timestamptz not null default now()
);
insert into public.catalog_version (id) values (1) on conflict (id) do nothing;
alter table public.catalog_version enable row level security;
revoke all on public.catalog_version from anon, authenticated;
grant select on public.catalog_version to authenticated;
drop policy if exists r on public.catalog_version; create policy r on public.catalog_version for select to authenticated using (true);

-- raised once per statement that changed what the tills show; a stock move in the central store (wh_qty) does not count
create or replace function app.trg_catalog_bump() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    if not exists (select 1 from new_rows n join old_rows o on o.id = n.id
                   where (to_jsonb(n) - 'wh_qty' - 'updated_at') is distinct from (to_jsonb(o) - 'wh_qty' - 'updated_at')) then
      return null;
    end if;
  elsif tg_op = 'INSERT' then
    if not exists (select 1 from new_rows) then return null; end if;
  elsif not exists (select 1 from old_rows) then
    return null;
  end if;
  update catalog_version set v = v + 1, at = now() where id = 1;
  return null;
end $$;
drop trigger if exists catalog_bump_ins on public.products;
create trigger catalog_bump_ins after insert on public.products referencing new table as new_rows
  for each statement execute function app.trg_catalog_bump();
drop trigger if exists catalog_bump_upd on public.products;
create trigger catalog_bump_upd after update on public.products referencing old table as old_rows new table as new_rows
  for each statement execute function app.trg_catalog_bump();
drop trigger if exists catalog_bump_del on public.products;
create trigger catalog_bump_del after delete on public.products referencing old table as old_rows
  for each statement execute function app.trg_catalog_bump();

-- the tills hear of a change at once (Supabase Realtime); a database without it (a test one) skips this
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'catalog_version') then
    alter publication supabase_realtime add table public.catalog_version;
  end if;
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
