-- QuickSales: the shift end report by till operator.
-- - The Shop Admin picks a till operator (by the name the Admin gave them under Users) instead of a till. The report
--   has the sales that person made, on whichever till: their own sales, and the orders they made that the Shop Admin
--   approved. Vendeur payments and money changed count for the person who took them.
-- - Each till operator has their own shifts: printing one starts their next shift, and does not close anyone else's
--   or the combined one. The combined report (every till together) is unchanged.
-- - shop_operators: the till operators and Shop Admins of a shop, with their names.
-- - Vendeur payments and money exchanges now record who took them (by_id). The ones already made get it from the
--   name they were taken under, when only one user has that name.
-- Already running QuickSales? Run this file once, after 20270107000001_shop_transfers.sql. It only fills by_id.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'accept_transfer') then
    raise exception 'Run supabase/migrations/20270107000001_shop_transfers.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- who took a vendeur payment or changed money: the signed-in user
alter table public.vendeur_payments add column if not exists by_id uuid;
alter table public.money_exchanges add column if not exists by_id uuid;
create or replace function app.set_by_id() returns trigger language plpgsql as $$
begin
  if new.by_id is null then new.by_id := auth.uid(); end if;
  return new;
end $$;
drop trigger if exists vendeur_payments_by on public.vendeur_payments;
create trigger vendeur_payments_by before insert on public.vendeur_payments for each row execute function app.set_by_id();
drop trigger if exists money_exchanges_by on public.money_exchanges;
create trigger money_exchanges_by before insert on public.money_exchanges for each row execute function app.set_by_id();
update public.vendeur_payments x set by_id = p.id from public.profiles p
  where x.by_id is null and p.name = x.by_name and (select count(*) from public.profiles q where q.name = x.by_name) = 1;
update public.money_exchanges x set by_id = p.id from public.profiles p
  where x.by_id is null and p.name = x.by_name and (select count(*) from public.profiles q where q.name = x.by_name) = 1;

-- a shift of one till operator: cashier_id (device_id is then empty)
alter table public.shift_closes add column if not exists cashier_id uuid references public.profiles(id);
grant select (cashier_id) on public.shift_closes to authenticated;
create index if not exists shift_closes_op on public.shift_closes (shop_id, cashier_id, to_at desc);

-- who made a sale: the till operator who made the order the Shop Admin approved, else whoever sold it
create or replace function app.sale_operator(p_order uuid, p_cashier uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select created_by from sale_orders where id = p_order), p_cashier)
$$;

drop function if exists public.shift_end_report(text, text, uuid, date, uuid, timestamp, timestamp);
drop function if exists app.shift_slip(uuid, uuid, timestamptz, timestamptz, boolean);

create or replace function app.shift_slip(p_shop uuid, p_device uuid, p_from timestamptz, p_to timestamptz, p_by_sale boolean default false, p_user uuid default null) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with inv as (
    select i.*, coalesce((select e.from_total from invoice_edits e where e.invoice_id = i.id order by e.at, e.id limit 1), i.total) as first_total
    from invoices i
    where i.shop_id = p_shop and (p_device is null or i.device_id = p_device) and (p_user is null or app.sale_operator(i.order_id, i.cashier_id) = p_user)
      and (case when p_by_sale then i.t else i.received_at end) > p_from and (case when p_by_sale then i.t else i.received_at end) <= p_to
  ), ed as (
    select e.from_total, e.to_total from invoice_edits e join invoices i on i.id = e.invoice_id
    where i.shop_id = p_shop and (p_device is null or i.device_id = p_device) and (p_user is null or app.sale_operator(i.order_id, i.cashier_id) = p_user)
      and e.at > p_from and e.at <= p_to and i.vendeur_id is null
  ), vp as (
    -- cash paid by vendeurs for goods taken on credit (in the combined report, and in the till's or the person's own)
    select vendeur_id, amount, paid_usd, paid_cdf - change_cdf as cdf from vendeur_payments
    where shop_id = p_shop and status = 'ok' and (p_device is null or device_id = p_device) and (p_user is null or by_id = p_user) and at > p_from and at <= p_to
  ), fx as (
    -- money changed at the counter: dollars bought (USD in, CDF out) and sold (CDF in, USD out)
    select case when dir = 'buy' then usd else -usd end as usd, case when dir = 'sell' then cdf else -cdf end as cdf from money_exchanges
    where shop_id = p_shop and status = 'ok' and (p_device is null or device_id = p_device) and (p_user is null or by_id = p_user) and at > p_from and at <= p_to
  ), ex as (
    -- expenses the Admin paid from this shop's cash, taken off the drawer (in the report of all tills)
    select case when u.currency = 'USD' then u.amount else 0 end as usd, case when u.currency = 'FC' then u.amount else 0 end as cdf
    from upkeep u join accounts a on a.id = u.from_id join vouchers v on v.id = u.voucher_id and v.status = 'posted'
    where p_device is null and p_user is null and a.shop_id = p_shop and a.code like 'CASH_SHOP%' and u.at > p_from and u.at <= p_to
  ), x as (
    select (select count(*) from inv) n,
      (select coalesce(sum(total), 0) from inv) value_fc,
      (select coalesce(sum(total / coalesce(usd_rate, rate)), 0) from inv) value_usd,   -- the dollars the sales are worth at the till's rate
      (select coalesce(sum(first_total), 0) from inv where vendeur_id is null) + (select coalesce(sum(greatest(0, to_total - from_total)), 0) from ed)
        + (select coalesce(sum(amount), 0) from vp) collected,
      (select coalesce(sum(total), 0) from inv where vendeur_id is not null) on_credit,
      (select coalesce(sum(amount), 0) from vp) vendeur_paid,
      (select coalesce(sum(usd), 0) from fx) fx_usd, (select coalesce(sum(cdf), 0) from fx) fx_cdf, (select count(*) from fx) fx_n,
      (select coalesce(sum(paid_usd), 0) from vp) vendeur_usd, (select coalesce(sum(cdf), 0) from vp) vendeur_cdf,
      (select coalesce(sum(usd), 0) from ex) exp_usd, (select coalesce(sum(cdf), 0) from ex)::bigint exp_cdf, (select count(*) from ex) exp_n,
      (select coalesce(sum(greatest(0, from_total - to_total)), 0) from ed) returned,
      (select coalesce(sum(paid_usd - change_usd), 0) from inv) + (select coalesce(sum(paid_usd), 0) from vp) collected_usd,
      (select coalesce(sum(round((paid_usd - change_usd) * coalesce(usd_rate, rate))), 0) from inv)
        + (select coalesce(sum(amount - cdf), 0) from vp) usd_in_cdf   -- the vendeurs' dollars at the rate they were taken
  )
  select jsonb_build_object('shop_id', s.id, 'shop_name', s.name, 'code', s.code, 'n', x.n, 'value_fc', x.value_fc, 'value_usd', x.value_usd,
    'collected', x.collected, 'returned', x.returned, 'collected_usd', x.collected_usd, 'collected_cdf', (x.collected - x.usd_in_cdf)::bigint,
    'on_credit', x.on_credit, 'vendeur_paid', x.vendeur_paid, 'fx_usd', x.fx_usd, 'fx_cdf', x.fx_cdf, 'fx_n', x.fx_n,
    'vendeur_usd', x.vendeur_usd, 'vendeur_cdf', x.vendeur_cdf, 'exp_usd', x.exp_usd, 'exp_cdf', x.exp_cdf, 'exp_n', x.exp_n,
    -- each vendeur who paid, with the dollars and the Francs kept
    'vendeurs', (select coalesce(jsonb_agg(jsonb_build_object('name', y.name, 'usd', y.usd, 'cdf', y.cdf) order by y.name), '[]') from (
      select v.name, sum(vp.paid_usd) usd, sum(vp.cdf) cdf from vp join vendeurs v on v.id = vp.vendeur_id group by v.name) y))
  from shops s, x where s.id = p_shop
$$;

create or replace function public.shift_end_report(p_code text, p_action text default 'close', p_device uuid default null, p_day date default null, p_shift uuid default null,
  p_from timestamp default null, p_to timestamp default null, p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); err text; tz text; dv public.devices; op public.profiles; today date; prev timestamptz; fr timestamptz; t2 timestamptz := now();
  sc public.shift_closes; n int; sl jsonb; what text; dsum jsonb; vpaid bigint; vusd numeric; vcdf bigint; vlist jsonb; xusd numeric; xcdf bigint; xn int; eusd numeric; ecdf bigint; en int;
  dcode text; oname text;
begin
  if p_action not in ('close', 'reprint', 'day', 'period') then raise exception 'Unknown report'; end if;
  if p_device is not null and p_user is not null then raise exception 'Choose a till or a till operator, not both'; end if;
  if p_device is not null then
    select * into dv from devices where id = p_device and shop_id = u.shop_id;
    if not found then raise exception 'This till is not in your shop'; end if;
  end if;
  if p_user is not null then
    select * into op from profiles where id = p_user and shop_id = u.shop_id;
    if not found then raise exception 'This till operator is not in your shop'; end if;
  end if;
  err := app.check_passcode(u, 'day_end', p_code);
  if err is not null then return jsonb_build_object('ok', false, 'error', err); end if;
  select settings.tz into tz from settings where id = 1;
  today := (now() at time zone tz)::date;
  what := coalesce('Till ' || dv.code, op.name, 'all tills');

  if p_action = 'reprint' then
    select * into sc from shift_closes where id = p_shift and shop_id = u.shop_id;
    if not found then raise exception 'That shift end report was not found'; end if;
    select code into dcode from devices where id = sc.device_id;
    select name into oname from profiles where id = sc.cashier_id;
    perform app.log(u, format('Shift end report %s of %s (%s) printed again', sc.shift_no, to_char(sc.day, 'DD/MM/YYYY'), coalesce('Till ' || dcode, oname, 'all tills')));
    return jsonb_build_object('ok', true, 'slip', sc.slip, 'shift_no', sc.shift_no, 'from', sc.from_at, 'to', sc.to_at, 'till', dcode, 'operator', oname, 'reprint', true);
  end if;

  -- a period the Shop Admin chose (Change time): the sales made in it, by the time they were made, like the sales
  -- report. It only prints: no shift is closed, so the shifts still follow one another with nothing counted twice.
  if p_action = 'period' then
    if p_from is null or p_to is null then raise exception 'Choose the start and the end'; end if;
    fr := p_from at time zone tz; t2 := least(p_to at time zone tz, now());
    if fr >= t2 then raise exception 'The start must be before the end'; end if;
    if t2 - fr > interval '31 days' then raise exception 'Choose 31 days or less'; end if;
    sl := app.shift_slip(u.shop_id, p_device, fr, t2, true, p_user);
    perform app.log(u, format('Sales report from %s to %s (%s) printed with the passcode', to_char(fr at time zone tz, 'DD/MM/YYYY HH24:MI'),
      to_char(t2 at time zone tz, 'DD/MM/YYYY HH24:MI'), what));
    return jsonb_build_object('ok', true, 'slip', sl, 'from', fr, 'to', t2, 'till', dv.code, 'operator', op.name, 'period', true);
  end if;

  if p_action = 'day' then
    if p_day is null then raise exception 'Choose the day'; end if;
    select coalesce(sum(amount), 0), coalesce(sum(paid_usd), 0), coalesce(sum(paid_cdf - change_cdf), 0) into vpaid, vusd, vcdf from vendeur_payments
      where shop_id = u.shop_id and status = 'ok' and (p_device is null or device_id = p_device) and (p_user is null or by_id = p_user) and (at at time zone tz)::date = p_day;
    select coalesce(sum(case when dir = 'buy' then usd else -usd end), 0), coalesce(sum(case when dir = 'sell' then cdf else -cdf end), 0), count(*)
      into xusd, xcdf, xn from money_exchanges
      where shop_id = u.shop_id and status = 'ok' and (p_device is null or device_id = p_device) and (p_user is null or by_id = p_user) and (at at time zone tz)::date = p_day;
    select coalesce(jsonb_agg(jsonb_build_object('name', y.name, 'usd', y.usd, 'cdf', y.cdf) order by y.name), '[]') into vlist from (
      select v.name, sum(x.paid_usd) usd, sum(x.paid_cdf - x.change_cdf) cdf from vendeur_payments x join vendeurs v on v.id = x.vendeur_id
      where x.shop_id = u.shop_id and x.status = 'ok' and (p_device is null or x.device_id = p_device) and (p_user is null or x.by_id = p_user)
        and (x.at at time zone tz)::date = p_day group by v.name) y;
    select coalesce(sum(case when x.currency = 'USD' then x.amount else 0 end), 0), coalesce(sum(case when x.currency = 'FC' then x.amount else 0 end), 0), count(*)
      into eusd, ecdf, en from upkeep x join accounts a on a.id = x.from_id join vouchers v on v.id = x.voucher_id and v.status = 'posted'
      where p_device is null and p_user is null and a.shop_id = u.shop_id and a.code like 'CASH_SHOP%' and x.date = p_day;
    with inv as (
      select i.*,
        case when i.vendeur_id is not null then 0 else coalesce((select e.from_total from invoice_edits e where e.invoice_id = i.id order by e.at, e.id limit 1), i.total)
          + (select coalesce(sum(greatest(0, to_total - from_total)),0) from invoice_edits where invoice_id = i.id) end as col,
        case when i.vendeur_id is not null then 0 else (select coalesce(sum(greatest(0, from_total - to_total)),0) from invoice_edits where invoice_id = i.id) end as ret
      from invoices i
      where i.shop_id = u.shop_id and (p_device is null or i.device_id = p_device) and (p_user is null or app.sale_operator(i.order_id, i.cashier_id) = p_user)
        and (i.t at time zone tz)::date = p_day
    )
    select jsonb_build_object('shop_id', s.id, 'shop_name', s.name, 'code', s.code, 'n', count(inv.id),
        'value_fc', coalesce(sum(inv.total),0), 'value_usd', coalesce(sum(inv.total / coalesce(inv.usd_rate, inv.rate)),0),
        'collected', coalesce(sum(inv.col),0) + vpaid, 'returned', coalesce(sum(inv.ret),0),
        'collected_usd', coalesce(sum(inv.paid_usd - inv.change_usd),0) + vusd,
        'collected_cdf', (coalesce(sum(inv.col - round((inv.paid_usd - inv.change_usd) * coalesce(inv.usd_rate, inv.rate))),0) + vcdf)::bigint,
        'on_credit', coalesce(sum(inv.total) filter (where inv.vendeur_id is not null),0), 'vendeur_paid', vpaid, 'fx_usd', xusd, 'fx_cdf', xcdf, 'fx_n', xn,
        'vendeur_usd', vusd, 'vendeur_cdf', vcdf, 'exp_usd', eusd, 'exp_cdf', ecdf, 'exp_n', en, 'vendeurs', vlist)
      into sl from shops s left join inv on inv.shop_id = s.id where s.id = u.shop_id group by s.id, s.name, s.code;
    perform app.log(u, format('Day end report of %s (%s) printed with the passcode', to_char(p_day, 'DD/MM/YYYY'), what));
    return jsonb_build_object('ok', true, 'slip', sl, 'day', p_day, 'till', dv.code, 'operator', op.name);
  end if;

  -- close today's shift: one at a time per shop, so two prints at once never make the same shift twice. Each choice
  -- (all tills, one till, one till operator) has its own shifts.
  perform 1 from shops where id = u.shop_id for update;
  select max(to_at) into prev from shift_closes where shop_id = u.shop_id and device_id is not distinct from p_device and cashier_id is not distinct from p_user;
  -- the first shift starts at the start of the day; after that, where the last one ended (even on an earlier day,
  -- so the sales of a shift that was never printed are not lost)
  fr := coalesce(prev, (today::timestamp at time zone tz));
  sl := app.shift_slip(u.shop_id, p_device, fr, t2, false, p_user);
  select count(*) + 1 into n from shift_closes where shop_id = u.shop_id and device_id is not distinct from p_device and cashier_id is not distinct from p_user and day = today;
  -- From the second shift of the day, the slip also carries the day so far: today's shift slips added up, line by
  -- line, with this one. It is the slips themselves that are added, not the sales counted again, so every line agrees
  -- with the slips the cashier already holds -- even when an invoice of an earlier shift was corrected since: the
  -- correction is in the shift it was made in, as money given back. It is kept inside the slip, so a shift printed
  -- again shows the day as it stood when that shift was printed.
  if n > 1 then
    select jsonb_build_object(
        'n',             (coalesce(sum((slip->>'n')::numeric), 0) + (sl->>'n')::numeric)::int,
        'value_fc',      (coalesce(sum((slip->>'value_fc')::numeric), 0) + (sl->>'value_fc')::numeric)::bigint,
        'value_usd',      coalesce(sum((slip->>'value_usd')::numeric), 0) + (sl->>'value_usd')::numeric,
        'collected',     (coalesce(sum((slip->>'collected')::numeric), 0) + (sl->>'collected')::numeric)::bigint,
        'returned',      (coalesce(sum((slip->>'returned')::numeric), 0) + (sl->>'returned')::numeric)::bigint,
        'collected_usd',  coalesce(sum((slip->>'collected_usd')::numeric), 0) + (sl->>'collected_usd')::numeric,
        'collected_cdf', (coalesce(sum((slip->>'collected_cdf')::numeric), 0) + (sl->>'collected_cdf')::numeric)::bigint,
        'on_credit',     (coalesce(sum((slip->>'on_credit')::numeric), 0) + coalesce((sl->>'on_credit')::numeric, 0))::bigint,
        'vendeur_paid',  (coalesce(sum((slip->>'vendeur_paid')::numeric), 0) + coalesce((sl->>'vendeur_paid')::numeric, 0))::bigint,
        'fx_usd',         coalesce(sum((slip->>'fx_usd')::numeric), 0) + coalesce((sl->>'fx_usd')::numeric, 0),
        'fx_cdf',        (coalesce(sum((slip->>'fx_cdf')::numeric), 0) + coalesce((sl->>'fx_cdf')::numeric, 0))::bigint,
        'vendeur_usd',    coalesce(sum((slip->>'vendeur_usd')::numeric), 0) + coalesce((sl->>'vendeur_usd')::numeric, 0),
        'vendeur_cdf',   (coalesce(sum((slip->>'vendeur_cdf')::numeric), 0) + coalesce((sl->>'vendeur_cdf')::numeric, 0))::bigint,
        'exp_usd',        coalesce(sum((slip->>'exp_usd')::numeric), 0) + coalesce((sl->>'exp_usd')::numeric, 0),
        'exp_cdf',       (coalesce(sum((slip->>'exp_cdf')::numeric), 0) + coalesce((sl->>'exp_cdf')::numeric, 0))::bigint,
        'from', min(from_at), 'shifts', n)
      into dsum
      from shift_closes where shop_id = u.shop_id and device_id is not distinct from p_device and cashier_id is not distinct from p_user and day = today;
    sl := sl || jsonb_build_object('day', dsum);
  end if;
  insert into shift_closes (shop_id, device_id, cashier_id, day, shift_no, from_at, to_at, slip, closed_by, closed_by_name)
    values (u.shop_id, p_device, p_user, today, n, fr, t2, sl, u.id, u.name) returning * into sc;
  perform app.log(u, format('Shift end report %s of %s (%s) printed, %s invoices, %s; a new shift starts', n, to_char(today, 'DD/MM/YYYY'), what, sl->>'n', app.fc((sl->>'value_fc')::bigint)));
  return jsonb_build_object('ok', true, 'slip', sl, 'shift_no', n, 'from', fr, 'to', t2, 'till', dv.code, 'operator', op.name, 'id', sc.id);
end $$;

-- the people who sell in a shop, by the name the Admin gave them (Users tab): its till operators, then its Shop
-- Admins. Someone made inactive stays in the list for two days after their last sale, so their last shift can be printed.
create or replace function public.shop_operators(p_shop uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin', 'shopadmin'); sid uuid := coalesce(p_shop, u.shop_id);
begin
  if u.role <> 'admin' and sid is distinct from u.shop_id then raise exception 'Not your shop'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'username', p.username, 'role', p.role, 'active', p.active)
      order by (p.role = 'till') desc, p.name), '[]')
    from profiles p where p.shop_id = sid and p.role in ('till', 'shopadmin')
      and (p.active or exists (select 1 from invoices i where i.shop_id = sid and i.cashier_id = p.id and i.t > now() - interval '2 days')
        or exists (select 1 from sale_orders o where o.shop_id = sid and o.created_by = p.id and o.created_at > now() - interval '2 days')));
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.shift_end_report(text, text, uuid, date, uuid, timestamp, timestamp, uuid), public.shop_operators(uuid) to authenticated;
