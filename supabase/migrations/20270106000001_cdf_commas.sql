-- QuickSales: amounts in Francs are written with commas between thousands (1,234,500 CDF), like the dollar amounts,
-- instead of spaces (1 234 500 CDF).
-- - app.fc, the Francs in the activity log and in messages, writes the commas. What the log already holds stays as it is.
-- Already running QuickSales? Run this file once, after 20270105000001_return_to_store.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'decide_return' and pg_get_functiondef(oid) like '%There is no central store%') then
    raise exception 'Run supabase/migrations/20270105000001_return_to_store.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- money in Francs as written in the activity log and messages
create or replace function app.fc(n bigint) returns text
language sql immutable as $$ select to_char(n, 'FM999,999,999,999,990') || ' CDF' $$;
revoke execute on all functions in schema app from public, anon;
