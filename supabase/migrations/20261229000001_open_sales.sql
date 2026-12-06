-- QuickSales: the sales being rung up at the tills, and the parked ones, are kept on the server too, so a sale cannot
-- disappear with a refresh, by clearing the browser or by moving to another device.
-- - open_sales: one row per sale not finished yet (open on a till, or parked), with its lines and total. A finished
--   sale's row goes away; a sale cleared at the till (the Clear button, every item taken off, or a parked sale deleted)
--   stays as "cleared", with who cleared it, and goes in the activity log. The Shop Admin or the Admin can close a sale
--   left open ("abandoned"), with a reason.
-- - open_sales_sync: the till sends the latest state of its sales (it works offline and sends them when it can).
-- - open_sales_mine: on opening the till, the sales this till operator left open and the parked sales of this till come back.
-- - open_sales_list / open_sale_abandon: the Shop Admin's and the Admin's view (Reports).
-- Already running QuickSales? Run this file once, after 20261228000001_sales_cash_credit.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'sales_report' and pg_get_functiondef(oid) like '%limit 3000%') then
    raise exception 'Run supabase/migrations/20261228000001_sales_cash_credit.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

create table if not exists public.open_sales (
  id             uuid primary key,
  shop_id        uuid not null references public.shops(id),
  device_id      uuid references public.devices(id) on delete set null,
  user_id        uuid references public.profiles(id),
  user_name      text not null default '',
  -- open: on a till now; parked: put aside; cleared: taken off at the till; abandoned: closed by the Shop Admin or the Admin
  status         text not null check (status in ('open', 'parked', 'cleared', 'abandoned')),
  customer       text not null default '',
  -- [{pid, ui, qty, name, unit, price, line}]: the till's lines with what they showed
  lines          jsonb not null default '[]',
  disc           jsonb,
  tok            text,
  total          bigint not null default 0,
  items          numeric not null default 0,
  started_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  closed_at      timestamptz,
  closed_by_name text,
  reason         text
);
create index if not exists open_sales_shop_status on public.open_sales (shop_id, status);
create index if not exists open_sales_closed on public.open_sales (closed_at) where closed_at is not null;
-- only through the functions below
alter table public.open_sales enable row level security;

-- the till sends its sales: [{id, status: open|parked|done|cleared, t, customer, lines, disc, tok, total, items, device_id, reason}].
-- The latest state wins; a finished sale (done) is removed; a sale already cleared or abandoned is never opened again
-- (its id comes back in closed).
create or replace function public.open_sales_sync(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin', 'till'); x jsonb; r public.open_sales; st text; sid uuid; dev uuid; n int := 0;
  ln jsonb; cust text; closed uuid[] := '{}';
begin
  if jsonb_typeof(p) <> 'array' then raise exception 'Expected a list of sales'; end if;
  for x in select * from jsonb_array_elements(p) loop
    st := x->>'status';
    if st is null or st not in ('open', 'parked', 'done', 'cleared') or (x->>'id') is null then continue; end if;
    sid := (x->>'id')::uuid;
    select * into r from open_sales where id = sid for update;
    if found and r.shop_id <> u.shop_id then continue; end if;
    -- closed already: the till is told, so it drops a parked sale the Shop Admin closed
    if found and r.status in ('cleared', 'abandoned') then closed := closed || sid; continue; end if;
    ln := case when jsonb_typeof(x->'lines') = 'array' then x->'lines' else '[]'::jsonb end;
    -- a finished sale, or one with nothing on it, is not kept
    if st = 'done' or (st in ('open', 'parked') and jsonb_array_length(ln) = 0) then
      delete from open_sales where id = sid; n := n + 1; continue;
    end if;
    if st = 'cleared' and jsonb_array_length(ln) = 0 then continue; end if;
    if jsonb_array_length(ln) > 500 then raise exception 'A sale has 500 lines at most'; end if;
    dev := (select id from devices where id = nullif(x->>'device_id', '')::uuid and shop_id = u.shop_id);
    cust := left(btrim(coalesce(x->>'customer', '')), 60);
    insert into open_sales as o (id, shop_id, device_id, user_id, user_name, status, customer, lines, disc, tok, total, items, started_at, updated_at, closed_at, closed_by_name, reason)
    values (sid, u.shop_id, dev, u.id, u.name, st, cust, ln, x->'disc', left(x->>'tok', 200), coalesce(round((x->>'total')::numeric), 0), coalesce((x->>'items')::numeric, 0),
      least(now(), coalesce((x->>'t')::timestamptz, now())), now(),
      case when st = 'cleared' then now() end, case when st = 'cleared' then u.name end, case when st = 'cleared' then left(nullif(btrim(x->>'reason'), ''), 200) end)
    on conflict (id) do update set status = excluded.status, customer = excluded.customer, lines = excluded.lines, disc = excluded.disc, tok = excluded.tok,
      total = excluded.total, items = excluded.items, device_id = coalesce(excluded.device_id, o.device_id), user_id = excluded.user_id, user_name = excluded.user_name,
      updated_at = now(), closed_at = excluded.closed_at, closed_by_name = excluded.closed_by_name, reason = excluded.reason;
    if st = 'cleared' then
      perform app.log(u, left(format('At the till: sale for %s cleared without being sold (%s): %s items, %s CDF%s', coalesce(nullif(cust, ''), 'a walk-in customer'),
        coalesce(nullif(btrim(x->>'reason'), ''), 'the Clear button'), coalesce((x->>'items')::numeric, 0), coalesce(round((x->>'total')::numeric), 0),
        coalesce('; ' || (select string_agg(format('%s %s %s', e->>'qty', e->>'unit', e->>'name'), ', ') from jsonb_array_elements(ln) e), '')), 500));
    end if;
    n := n + 1;
  end loop;
  return jsonb_build_object('n', n, 'closed', to_jsonb(closed));
end $$;

-- on opening the till: the sales this till operator left open, and the sales parked on this till or by them
create or replace function public.open_sales_mine(p_device uuid default null) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'status', o.status, 'customer', o.customer, 'lines', o.lines, 'disc', o.disc, 'tok', o.tok,
      'total', o.total, 'items', o.items, 'started_at', o.started_at, 'user_name', o.user_name, 'mine', o.user_id = u.id) order by o.updated_at), '[]')
  from (select * from app.req('shopadmin', 'till')) u
  join open_sales o on o.shop_id = u.shop_id and o.status in ('open', 'parked')
    and (o.user_id = u.id or (p_device is not null and o.device_id = p_device and o.status = 'parked'))
$$;

-- the Shop Admin (their shop) or the Admin (one shop or every shop): the sales open or parked now, and the ones cleared
-- or abandoned between two days
create or replace function public.open_sales_list(p_from date, p_to date, p_shop uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin', 'shopadmin'); sid uuid; tz text;
begin
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  sid := case when u.role = 'shopadmin' then u.shop_id else p_shop end;
  select settings.tz into tz from settings where id = 1;
  return jsonb_build_object('from', p_from, 'to', p_to, 'shop_id', sid, 'now', now(),
    'open', (select coalesce(jsonb_agg(x order by x.started_at), '[]') from (
      select o.id, o.status, o.shop_id, s.name shop_name, coalesce(d.name, d.code) till, o.user_name, o.customer, o.lines, o.total, o.items, o.started_at, o.updated_at
      from open_sales o join shops s on s.id = o.shop_id left join devices d on d.id = o.device_id
      where o.status in ('open', 'parked') and (sid is null or o.shop_id = sid)) x),
    'closed', (select coalesce(jsonb_agg(x order by x.closed_at desc), '[]') from (
      select o.id, o.status, o.shop_id, s.name shop_name, coalesce(d.name, d.code) till, o.user_name, o.customer, o.lines, o.total, o.items, o.started_at, o.closed_at, o.closed_by_name, o.reason
      from open_sales o join shops s on s.id = o.shop_id left join devices d on d.id = o.device_id
      where o.status in ('cleared', 'abandoned') and (sid is null or o.shop_id = sid) and (o.closed_at at time zone tz)::date between p_from and p_to
      order by o.closed_at desc limit 2000) x));
end $$;

-- the Shop Admin or the Admin closes a sale left open or parked (the till operator walked away, the device is gone)
create or replace function public.open_sale_abandon(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin', 'shopadmin'); r public.open_sales;
begin
  if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'Give the reason'; end if;
  select * into r from open_sales where id = p_id and status in ('open', 'parked') and (u.role = 'admin' or shop_id = u.shop_id) for update;
  if not found then raise exception 'This sale is no longer open'; end if;
  update open_sales set status = 'abandoned', closed_at = now(), closed_by_name = u.name, reason = left(btrim(p_reason), 200), updated_at = now() where id = p_id;
  perform app.log(u, left(format('Sale left %s by %s for %s closed: %s items, %s CDF. Reason: %s', r.status, r.user_name, coalesce(nullif(r.customer, ''), 'a walk-in customer'),
    r.items, r.total, btrim(p_reason)), 500));
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.open_sales_sync(jsonb), public.open_sales_mine(uuid), public.open_sales_list(date, date, uuid), public.open_sale_abandon(uuid, text) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
