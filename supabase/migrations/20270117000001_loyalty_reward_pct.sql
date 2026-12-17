-- QuickSales: a reward range gives a percentage of the invoice back in points, as the shops' old system does.
-- - Each range (Start to End, in CDF) has a reward percentage. An invoice earns
--   its total x the percentage of its range / the value of 1 point, rounded to whole points.
--   With 1 point = 90 CDF: 53,001 CDF in 20,001 to 100,000 at 5% earns 53,001 x 5% / 90 = 29.44, so 29 points;
--   530,011 CDF in 400,001 to 700,000 at 10% earns 588.90, so 589 points.
-- - The total is the total paid, after any loyalty points used. An invoice in no range earns no points.
-- - The ranges already made keep their numbers, now read as percentages. Invoices already made keep their points.
-- Already running QuickSales? Run this file once, after 20270116000001_loyalty_ranges.sql.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'save_loyalty_range') then
    raise exception 'Run supabase/migrations/20270116000001_loyalty_ranges.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

do $$ begin
  if exists (select 1 from information_schema.columns where table_name = 'loyalty_ranges' and column_name = 'points') then
    alter table public.loyalty_ranges rename column points to reward_pct;
  end if;
end $$;
update public.loyalty_ranges set reward_pct = 100 where reward_pct > 100;
alter table public.loyalty_ranges drop constraint if exists loyalty_ranges_points_check;
alter table public.loyalty_ranges drop constraint if exists loyalty_ranges_reward_pct_check;
alter table public.loyalty_ranges add constraint loyalty_ranges_reward_pct_check check (reward_pct >= 0 and reward_pct <= 100);

-- the points an invoice of this total earns: total x the reward % of its range / the value of 1 point, to whole points
create or replace function app.points_for(p_total bigint) returns numeric
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select round(p_total * r.reward_pct / 100 / nullif(s.point_value, 0))
    from loyalty_ranges r, settings s where s.id = 1 and p_total > 0 and p_total between r.start_cdf and r.end_cdf order by r.start_cdf limit 1), 0) $$;

-- the ranges, lowest first: the Admin edits them; the till uses them to show the points a sale earns
create or replace function public.loyalty_ranges() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','shopadmin','till');
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'start_cdf', start_cdf, 'end_cdf', end_cdf, 'reward_pct', reward_pct) order by start_cdf), '[]') from loyalty_ranges);
end $$;

-- a new range (no id) or a range changed: whole CDF amounts, End not below Start, a reward of 0% to 100%, no overlap
create or replace function public.save_loyalty_range(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); rid uuid := nullif(p->>'id', '')::uuid; old public.loyalty_ranges; x public.loyalty_ranges;
  s numeric := app.num(p->>'start_cdf'); e numeric := app.num(p->>'end_cdf'); pt numeric := app.num(p->>'reward_pct');
begin
  if s is null or s < 0 or s <> trunc(s) or s > 1000000000000 then raise exception 'Enter the start of the range in CDF, a whole number of 0 or more'; end if;
  if e is null or e <> trunc(e) or e > 1000000000000 then raise exception 'Enter the end of the range in CDF, a whole number'; end if;
  if e < s then raise exception 'The end of the range (%) is below its start (%)', app.fc(e::bigint), app.fc(s::bigint); end if;
  if pt is null or pt < 0 or pt > 100 or round(pt, 2) <> pt then raise exception 'Enter the reward percentage, 0 to 100, with at most 2 decimals'; end if;
  if rid is not null then
    select * into old from loyalty_ranges where id = rid for update;
    if not found then raise exception 'Range not found'; end if;
  end if;
  select * into x from loyalty_ranges where id is distinct from rid and start_cdf <= e and end_cdf >= s order by start_cdf limit 1;
  if found then raise exception 'This range overlaps % to %: an amount can be in one range only', app.fc(x.start_cdf), app.fc(x.end_cdf); end if;
  if rid is null then
    insert into loyalty_ranges (start_cdf, end_cdf, reward_pct) values (s, e, pt) returning * into x;
    perform app.log(u, format('Loyalty range added: %s to %s, reward %s%%', app.fc(s::bigint), app.fc(e::bigint), app.pts(pt)));
  else
    update loyalty_ranges set start_cdf = s, end_cdf = e, reward_pct = pt where id = rid returning * into x;
    perform app.log(u, format('Loyalty range changed: %s to %s, reward %s%%, now %s to %s, reward %s%%', app.fc(old.start_cdf), app.fc(old.end_cdf), app.pts(old.reward_pct),
      app.fc(s::bigint), app.fc(e::bigint), app.pts(pt)));
  end if;
  return jsonb_build_object('id', x.id, 'start_cdf', x.start_cdf, 'end_cdf', x.end_cdf, 'reward_pct', x.reward_pct);
end $$;

create or replace function public.delete_loyalty_range(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); x public.loyalty_ranges;
begin
  delete from loyalty_ranges where id = p_id returning * into x;
  if not found then raise exception 'Range not found'; end if;
  perform app.log(u, format('Loyalty range deleted: %s to %s, reward %s%%', app.fc(x.start_cdf), app.fc(x.end_cdf), app.pts(x.reward_pct)));
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
grant execute on function public.loyalty_ranges(), public.save_loyalty_range(jsonb), public.delete_loyalty_range(uuid) to authenticated;
