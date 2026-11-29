-- QuickSales: a barcode may be as short as 1 letter or digit (was 3), up to 32, for shops whose own codes are short
-- (e.g. "5", "27", "s1" on bread, sachets, loose goods). The till, Add stock and the price tickets find them on Enter.
-- Already running QuickSales? Run this file once, after 20261212000001_bulk_fast.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_indexes where indexname = 'products_sku_lower') then
    raise exception 'Run supabase/migrations/20261212000001_bulk_fast.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- the rule on an item's first barcode: 1 to 32 letters, digits or -
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.products'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%barcode%{3,32}%' loop
    execute format('alter table public.products drop constraint %I', c);
  end loop;
end $$;
alter table public.products drop constraint if exists products_barcode_format;
alter table public.products add constraint products_barcode_format check (barcode ~ '^[A-Za-z0-9-]{1,32}$');

-- a barcode as typed or scanned: blank means none
create or replace function app.barcode_of(v text) returns text
language plpgsql immutable as $$
declare b text := nullif(regexp_replace(coalesce(v, ''), '\s+', '', 'g'), '');
begin
  if b is not null and b !~ '^[A-Za-z0-9-]{1,32}$' then raise exception 'Barcode "%" is not valid (1 to 32 letters or digits)', left(b, 40); end if;
  return b;
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
