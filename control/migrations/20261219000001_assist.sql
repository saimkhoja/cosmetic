-- QuickSales Assist (assist/README.md): the clients' help chat. Everything it keeps is here, in the control project;
-- no client database changes. Only the Edge Functions (service_role) use these tables and functions.
--
--   assist_requests   the change requests clients made in the chat, numbered QS-0001…; counted per client per month
--   assist_push       the phones that asked to be told when their change is live (web push subscriptions)
--   assist_usage      messages per client per day, so one client cannot run up the AI bill
--   assist_monthly    (view) change requests per client per month, against the plan's limit

-- 'assist' is the chat's own address (assist.getquicksales.com), so no client may take it.
-- Keep the reserved list in step with app/src/lib/tenant.ts (RESERVED).
create or replace function public.subdomain_problem(s text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case
    when s is null or s !~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$' or s ~ '--' then 'invalid'
    when s in ('www', 'app', 'api', 'admin', 'control', 'mail', 'email', 'smtp', 'ftp', 'status', 'docs', 'help', 'support',
      'billing', 'signup', 'login', 'dashboard', 'static', 'assets', 'cdn', 'dev', 'staging', 'test', 'demo',
      'approve', 'quicksales', 'getquicksales', 'shop', 'shops', 'my', 'account', 'pay', 'secure', 'assist') then 'reserved'
  end
$$;

create table public.assist_requests (
  id             bigint generated always as identity primary key,
  tag            text generated always as ('QS-' || lpad(id::text, 4, '0')) stored unique,
  subdomain      text not null references public.tenants(subdomain) on update cascade on delete cascade,
  business       text not null,                         -- the client's business name when asked
  user_id        uuid not null,                         -- the login in the client's own database
  username       text not null,
  user_name      text not null,
  role           text not null check (role in ('admin', 'shopadmin')),
  shop_name      text,                                  -- the Shop Admin's shop (none for the Admin)
  lang           text not null check (lang in ('gu', 'en')),
  summary_en     text not null check (length(btrim(summary_en)) between 3 and 2000),
  summary_client text not null default '',              -- the same in the client's language, for the "it's live" message
  original       text[] not null check (cardinality(original) between 1 and 20),   -- the client's own words, as typed or spoken
  month          date not null,                         -- first day of the client's month (their time zone)
  counted        boolean not null default true,         -- false: does not count against the plan (e.g. it was a bug)
  status         text not null default 'open' check (status in ('open', 'live', 'declined')),
  created_at     timestamptz not null default now(),
  live_at        timestamptz
);
create index assist_requests_month_idx on public.assist_requests (subdomain, month);

create table public.assist_push (
  endpoint   text primary key check (endpoint ~ '^https://'),
  subdomain  text not null references public.tenants(subdomain) on update cascade on delete cascade,
  user_id    uuid not null,
  p256dh     text not null check (length(p256dh) between 40 and 200),
  auth       text not null check (length(auth) between 16 and 60),
  lang       text not null default 'en' check (lang in ('gu', 'en')),
  created_at timestamptz not null default now()
);
create index assist_push_user_idx on public.assist_push (subdomain, user_id);

create table public.assist_usage (
  subdomain text not null references public.tenants(subdomain) on update cascade on delete cascade,
  day       date not null,
  messages  int not null default 0,
  primary key (subdomain, day)
);

alter table public.assist_requests enable row level security;
alter table public.assist_push     enable row level security;
alter table public.assist_usage    enable row level security;
revoke all on public.assist_requests, public.assist_push, public.assist_usage from anon, authenticated;
grant select, insert, update, delete on public.assist_requests, public.assist_push, public.assist_usage to service_role;

-- The plan includes this many change requests a month (a request with counted = false is not one of them).
create function public.assist_month_limit() returns int language sql immutable as $$ select 15 $$;

-- What you read in the dashboard: change requests per client per month.
create view public.assist_monthly as
  select r.subdomain, t.name as business, r.month,
         count(*) filter (where r.counted)                     as change_requests,
         public.assist_month_limit()                           as included,
         greatest(count(*) filter (where r.counted) - public.assist_month_limit(), 0) as over_limit,
         count(*) filter (where r.status = 'open')             as open,
         count(*) filter (where r.status = 'live')             as live
  from public.assist_requests r join public.tenants t using (subdomain)
  group by r.subdomain, t.name, r.month;
revoke all on public.assist_monthly from anon, authenticated;
grant select on public.assist_monthly to service_role;

/** First day of this month in a time zone (a client's settings.tz); an unknown zone counts as UTC. */
create function public.assist_month_of(p_tz text) returns date
language plpgsql stable set search_path = public, pg_temp as $$
begin
  return date_trunc('month', now() at time zone coalesce(nullif(p_tz, ''), 'UTC'))::date;
exception when others then
  return date_trunc('month', now() at time zone 'UTC')::date;
end $$;

-- Counts one chat message for a client today and says whether it is within the day's allowance.
create function public.assist_use(p_subdomain text, p_daily_limit int) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  insert into public.assist_usage (subdomain, day, messages) values (p_subdomain, (now() at time zone 'UTC')::date, 1)
  on conflict (subdomain, day) do update set messages = public.assist_usage.messages + 1
  returning messages into n;
  return n <= p_daily_limit;
end $$;

-- How many counted change requests the client has made this month.
create function public.assist_used(p_subdomain text, p_tz text) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from public.assist_requests
  where subdomain = p_subdomain and month = public.assist_month_of(p_tz) and counted
$$;

-- Saves a change request and returns its tag and where it stands in the month: {id, tag, used, limit}.
-- One client's requests are numbered one at a time, so two at the same moment cannot both be "the 15th".
create function public.assist_add_request(p jsonb) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.assist_requests; m date; used int;
begin
  if not exists (select 1 from public.tenants where subdomain = p->>'subdomain' and status = 'active') then
    raise exception 'QS:tenant';
  end if;
  perform pg_advisory_xact_lock(hashtext('assist:' || (p->>'subdomain')));
  m := public.assist_month_of(p->>'tz');
  insert into public.assist_requests (subdomain, business, user_id, username, user_name, role, shop_name, lang,
                                      summary_en, summary_client, original, month)
  select p->>'subdomain', t.name, (p->>'user_id')::uuid, p->>'username', p->>'user_name', p->>'role', nullif(p->>'shop_name', ''),
         p->>'lang', btrim(p->>'summary_en'), coalesce(p->>'summary_client', ''),
         array(select jsonb_array_elements_text(p->'original')), m
  from public.tenants t where t.subdomain = p->>'subdomain'
  returning * into r;
  select count(*)::int into used from public.assist_requests where subdomain = r.subdomain and month = m and counted;
  return json_build_object('id', r.id, 'tag', r.tag, 'used', used, 'limit', public.assist_month_limit());
end $$;

-- A phone asks to be told when its changes are live. The same phone signing in as someone else moves to them.
create function public.assist_save_push(p jsonb) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.assist_push (endpoint, subdomain, user_id, p256dh, auth, lang)
  values (p->>'endpoint', p->>'subdomain', (p->>'user_id')::uuid, p->>'p256dh', p->>'auth', coalesce(p->>'lang', 'en'))
  on conflict (endpoint) do update set subdomain = excluded.subdomain, user_id = excluded.user_id,
    p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang, created_at = now()
$$;

-- Forgets a phone: one the push service says is gone (p_user null), or one its own user turned off.
create function public.assist_drop_push(p_endpoint text, p_user uuid default null) returns void
language sql security definer set search_path = public, pg_temp as $$
  delete from public.assist_push where endpoint = p_endpoint and (p_user is null or user_id = p_user)
$$;

-- A merged change went live: marks the open requests with these tags live and returns who to tell.
-- Tags already live (or unknown) return nothing, so running it twice tells nobody twice.
create function public.assist_mark_live(p_tags text[]) returns json
language sql security definer set search_path = public, pg_temp as $$
  with done as (
    update public.assist_requests set status = 'live', live_at = now()
    where tag = any (select upper(btrim(x)) from unnest(p_tags) x) and status = 'open'
    returning id, tag, subdomain, user_id, lang, summary_en, summary_client
  )
  select coalesce(json_agg(json_build_object(
    'tag', d.tag, 'subdomain', d.subdomain, 'summary_en', d.summary_en, 'summary_client', d.summary_client, 'lang', d.lang,
    'push', (select coalesce(json_agg(json_build_object('endpoint', p.endpoint, 'p256dh', p.p256dh, 'auth', p.auth, 'lang', p.lang)), '[]'::json)
             from public.assist_push p where p.subdomain = d.subdomain and p.user_id = d.user_id))
    order by d.id), '[]'::json)
  from done d
$$;

revoke execute on function public.assist_month_limit(), public.assist_month_of(text), public.assist_use(text, int),
  public.assist_used(text, text), public.assist_add_request(jsonb), public.assist_save_push(jsonb),
  public.assist_drop_push(text, uuid), public.assist_mark_live(text[]) from public, anon, authenticated;
grant execute on function public.assist_month_limit(), public.assist_month_of(text), public.assist_use(text, int),
  public.assist_used(text, text), public.assist_add_request(jsonb), public.assist_save_push(jsonb),
  public.assist_drop_push(text, uuid), public.assist_mark_live(text[]) to service_role;
