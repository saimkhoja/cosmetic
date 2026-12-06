-- QuickSales: a vendeur's payment made on an earlier day can be entered with the day it was paid.
-- - vendeur_pay takes "paid_on" (not after today, not before the vendeur was added). The payment then counts on that
--   day, at the end of the day: the vendeur's statement, the Collections, that day's shift end and day end reports and sales report,
--   the cash report and the books (a receipt voucher of that date).
-- - vendeur_payments.entered_at: when such a payment was entered (empty for a payment entered on the day it was paid);
--   the statement and the Collections show it.
-- Already running QuickSales? Run this file once, after 20261230000001_open_sales.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'open_sales') then
    raise exception 'Run supabase/migrations/20261230000001_open_sales.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

alter table public.vendeur_payments add column if not exists entered_at timestamptz;

create or replace function public.vendeur_pay(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); sid uuid := case when u.role = 'admin' then null else u.shop_id end; v public.vendeurs; st jsonb; book numeric; sr numeric; tz text;
  pusd numeric := round(coalesce(app.num(p->>'paid_usd'), 0), 2); pcdf numeric := app.num(p->>'paid_cdf'); rt numeric;
  val numeric; bal numeric; chg bigint := 0; kept bigint; amt_usd numeric; amt bigint; diff numeric; cash jsonb := '[]'; how text;
  pid uuid := gen_random_uuid(); pno text; dev uuid := nullif(p->>'device_id', '')::uuid; pd date; today date; pat timestamptz := now();
begin
  if not app.feature('vendeurs') then raise exception 'Vendeurs (goods on credit) are not turned on in Settings'; end if;
  select * into v from vendeurs where id = (p->>'vendeur_id')::uuid and shop_id is not distinct from sid for update;
  if not found then raise exception 'Vendeur not found'; end if;
  -- an app from before this update sends the Francs as "amount"
  if pcdf is null and pusd = 0 then pcdf := app.num(p->>'amount'); end if;
  pcdf := coalesce(pcdf, 0);
  if pusd < 0 or pcdf < 0 then raise exception 'Amounts paid cannot be negative'; end if;
  if pcdf <> trunc(pcdf) then raise exception 'Enter the Francs paid as a whole number'; end if;
  if pusd = 0 and pcdf = 0 then raise exception 'Enter the amount paid, in USD or CDF'; end if;
  select rate, coalesce(nullif(book_rate, 0), rate), settings.tz into sr, book, tz from settings where id = 1;
  -- Francs from a vendeur always count at the internal rate (taux interne) of Settings
  rt := round(book, 2);
  if rt is null or rt <= 0 then raise exception 'Enter the taux for the Francs'; end if;
  if rt < book / 2 or rt > book * 2 then raise exception 'Check the exchange rate: % FC is far from the internal rate (% FC)', trim_scale(rt), trim_scale(book); end if;
  -- a payment made on an earlier day and entered now counts on the day it was paid, at the end of that day: the statement, the
  -- collections, that day's shift end and day end reports, the cash report and the books
  today := (now() at time zone tz)::date;
  if nullif(btrim(coalesce(p->>'paid_on', '')), '') is not null then
    begin pd := (p->>'paid_on')::date; exception when others then raise exception 'Check the date paid'; end;
    if pd > today then raise exception 'The date paid cannot be after today'; end if;
    if pd < (v.created_at at time zone tz)::date then raise exception 'The date paid cannot be before % was added (%)', v.name, to_char((v.created_at at time zone tz)::date, 'DD/MM/YYYY'); end if;
    if pd = today then pd := null; else pat := (pd + time '23:59:59') at time zone tz; end if;
  end if;
  st := app.vendeur_state(v); bal := (st->>'balance')::numeric;
  if bal <= 0 then raise exception 'Vendeur % owes nothing', v.name; end if;
  val := round(pusd + pcdf / rt, 2);
  if val > bal then
    -- Francs only: what is owed is collected rounded up to 50 FC, so up to 49 FC over is the rounding, not too much
    if pusd = 0 and pcdf - bal * rt >= 50 then
      raise exception 'Vendeur % owes only % (% at %)', v.name, app.usd(bal), app.fc((ceil(bal * rt / 50) * 50)::bigint), trim_scale(rt);
    end if;
    if pusd > 0 then
      if round(pcdf / rt, 2) >= bal then raise exception 'The Francs alone pay all that % owes (%): take no dollars', v.name, app.usd(bal); end if;
      chg := (floor((val - bal) * rt / 50) * 50)::bigint;   -- the rest, back in Francs
    end if;
  end if;
  kept := pcdf::bigint - chg;
  amt_usd := least(round(pusd + kept / rt, 2), bal);
  amt := kept + round(pusd * rt)::bigint;
  if amt <= 0 then raise exception 'Enter the amount paid, in USD or CDF'; end if;
  if dev is not null and not exists (select 1 from devices where id = dev and shop_id = sid) then dev := null; end if;
  pno := app.vnum('VP', v.shop_id);
  insert into vendeur_payments (id, no, vendeur_id, shop_id, device_id, amount, rate, note, by_name, paid_usd, paid_cdf, usd_rate, change_cdf, amount_usd, at, entered_at)
    values (pid, pno, v.id, v.shop_id, dev, amt, sr, left(btrim(coalesce(p->>'note', '')), 120), u.name, pusd, pcdf::bigint, rt, chg, amt_usd, pat, case when pd is not null then now() end);
  -- the dollars into the shop's USD cash, the Francs kept into its Franc cash, off the vendeur's ledger in USD
  if pusd > 0 then cash := cash || jsonb_build_array(jsonb_build_object('account', app.shop_acc('CASH_SHOP_USD', v.shop_id), 'side', 'Dr', 'amount', pusd, 'currency', 'USD', 'memo', 'Paid in USD')); end if;
  if kept <> 0 then cash := cash || jsonb_build_array(jsonb_build_object('account', app.shop_acc('CASH_SHOP', v.shop_id), 'side', case when kept > 0 then 'Dr' else 'Cr' end,
    'amount', abs(kept), 'currency', 'FC', 'rate', rt)); end if;
  -- what the rounding of the Francs (given back, or collected to the next 50 FC) leaves over
  diff := round(pusd + kept / rt - amt_usd, 2);
  if abs(diff) >= 0.005 then
    cash := cash || jsonb_build_array(jsonb_build_object('code', 'FX_GAIN', 'side', case when diff > 0 then 'Cr' else 'Dr' end, 'amount', abs(diff), 'currency', 'USD', 'memo', 'Rounding of the Francs given back'));
  end if;
  perform app.post('receipt', coalesce(pd, today), format('Payment %s from vendeur %s', pno, v.name) || case when pd is not null then ', entered ' || to_char(today, 'DD/MM/YYYY') else '' end, pno, 'vendeur_payment', pid,
    cash || jsonb_build_array(
      jsonb_build_object('account', v.account_id, 'side', 'Cr', 'amount', amt_usd, 'currency', 'USD', 'memo', nullif(btrim(coalesce(p->>'note', '')), ''))),
    u.name);
  how := concat_ws(' + ', case when pusd > 0 then app.usd(pusd) end, case when pcdf > 0 then app.fc(pcdf::bigint) || ' at ' || trim_scale(rt) end)
    || case when chg > 0 then ', ' || app.fc(chg) || ' given back' else '' end;
  perform app.log(u, format('Payment %s from vendeur %s: %s (%s), %s left to pay', pno, v.name, app.usd(amt_usd), how, app.usd(bal - amt_usd))
    || coalesce('. Paid on ' || to_char(pd, 'DD/MM/YYYY') || ', entered today', ''));
  return jsonb_build_object('id', pid, 'no', pno, 'amount', amt_usd, 'amount_cdf', amt, 'at', pat, 'entered_at', case when pd is not null then now() end, 'by_name', u.name, 'vendeur', v.name, 'before', bal,
    'paid_usd', pusd, 'paid_cdf', pcdf::bigint, 'usd_rate', rt, 'change_cdf', chg, 'state', app.vendeur_state(v));
end $$;


create or replace function public.vendeur_statement(p_id uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); v public.vendeurs; tz text; res jsonb;
begin
  select * into v from vendeurs where id = p_id;
  if not found or (u.role = 'shopadmin' and v.shop_id is distinct from u.shop_id) then raise exception 'Vendeur not found'; end if;
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  select settings.tz into tz from settings where id = 1;
  with l as (
    select v.created_at as t, (v.created_at at time zone tz)::date as d, ''::text as no,
      'Opening balance' || case when v.opening_usd > 0 or v.opening_cdf > 0 then ', ' || concat_ws(' + ', case when v.opening_usd > 0 then app.usd(v.opening_usd) end,
        case when v.opening_cdf > 0 then app.fc(v.opening_cdf) || coalesce(' at ' || trim_scale(v.opening_rate), '') end) else '' end as what,
      round(v.opening_value_usd, 2) as dr, 0::numeric as cr, v.opening_balance::bigint as cdf, null::numeric as rate, null::date as due, null::uuid as invoice_id,
      null::jsonb as items
    where v.opening_value_usd > 0
    union all
    select i.t, (i.t at time zone tz)::date, i.no,
      case when i.credit_usd is not null then 'Sale' else 'Goods on credit' end || ', ' || (select coalesce(sum(qty), 0) from invoice_items where invoice_id = i.id) || ' items'
        || case when exists (select 1 from invoice_edits where invoice_id = i.id) then ' (changed)' else '' end,
      coalesce(i.credit_usd, round(i.total / coalesce(i.usd_rate, i.rate), 2)), 0, i.total, coalesce(i.usd_rate, i.rate), i.due_date, i.id,
      -- each item and its amount in USD (after the invoice's discount, at the internal rate of the sale)
      (select jsonb_agg(jsonb_build_object('name', ii.name, 'unit', case when ii.piece then 'piece' else ii.unit end, 'qty', ii.qty,
          'amount', coalesce(ii.line_usd, round(ii.line * i.total::numeric / nullif(i.gross, 0) / coalesce(i.usd_rate, i.rate), 2))) order by ii.line_no)
        from invoice_items ii where ii.invoice_id = i.id)
    from invoices i where i.vendeur_id = v.id
    union all
    select x.at, (x.at at time zone tz)::date, x.no, 'Payment' || app.vp_how(x) || coalesce(', ' || nullif(x.note, ''), ''), 0, round(x.amount_usd, 2), x.amount, null, null, null, null
    from vendeur_payments x where x.vendeur_id = v.id and x.status = 'ok'
  )
  select jsonb_build_object(
    'currency', 'USD',
    'vendeur', (to_jsonb(v) - 'account_id') || jsonb_build_object('shop_name', coalesce((select name from shops where id = v.shop_id), 'Central store')),
    'from', p_from, 'to', p_to,
    'brought_forward', (select coalesce(sum(dr - cr), 0) from l where d < p_from),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('date', d, 'no', no, 'what', what, 'dr', dr, 'cr', cr, 'cdf', cdf, 'rate', rate, 'due', due, 'invoice_id', invoice_id, 'items', items) order by t, no), '[]')
              from l where d between p_from and p_to),
    'total_dr', (select coalesce(sum(dr), 0) from l where d between p_from and p_to),
    'total_cr', (select coalesce(sum(cr), 0) from l where d between p_from and p_to),
    'closing', (select coalesce(sum(dr - cr), 0) from l where d <= p_to),
    'promos', (select coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'no', pr.no, 'date', (pr.t at time zone tz)::date, 'value', pr.value, 'status', pr.status,
        'note', pr.note, 'invoice', (select no from invoices where id = pr.invoice_id),
        'items', (select jsonb_agg(jsonb_build_object('name', i.name, 'unit', i.unit, 'qty', i.qty, 'line', i.line) order by i.line_no) from vendeur_promo_items i where i.promo_id = pr.id))
        order by pr.t), '[]')
      from vendeur_promos pr where pr.vendeur_id = v.id and pr.status <> 'cancelled' and (pr.t at time zone tz)::date between p_from and p_to),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'no', x.no, 'at', x.at, 'entered_at', x.entered_at, 'amount', round(x.amount_usd, 2), 'amount_cdf', x.amount, 'note', x.note, 'status', x.status, 'by_name', x.by_name,
        'cancel_reason', x.cancel_reason, 'paid_usd', x.paid_usd, 'paid_cdf', x.paid_cdf, 'usd_rate', x.usd_rate, 'change_cdf', x.change_cdf) order by x.at desc), '[]')
      from vendeur_payments x where x.vendeur_id = v.id and (x.at at time zone tz)::date between p_from and p_to),
    'state', app.vendeur_state(v)
  ) into res;
  return res;
end $$;


create or replace function public.vendeur_collections(p_from date, p_to date, p_shop uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); tz text;
begin
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  select settings.tz into tz from settings where id = 1;
  return jsonb_build_object('from', p_from, 'to', p_to, 'shop_id', p_shop, 'payments', (
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'no', x.no, 'at', x.at, 'entered_at', x.entered_at, 'vendeur_id', x.vendeur_id, 'vendeur', v.name,
        'shop_id', x.shop_id, 'shop_name', coalesce(s.name, 'Central store'), 'amount_usd', round(coalesce(x.amount_usd, x.amount / nullif(x.rate, 0)), 2), 'amount_cdf', x.amount,
        'paid_usd', x.paid_usd, 'paid_cdf', x.paid_cdf, 'by_name', x.by_name) order by x.at), '[]')
    from vendeur_payments x join vendeurs v on v.id = x.vendeur_id left join shops s on s.id = x.shop_id
    where x.status = 'ok' and (p_shop is null or x.shop_id = p_shop) and (x.at at time zone tz)::date between p_from and p_to));
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.vendeur_pay(jsonb), public.vendeur_statement(uuid, date, date), public.vendeur_collections(date, date, uuid) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
