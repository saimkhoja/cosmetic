-- QuickSales: sales to vendeurs from the Vendeurs page, at the items' selling prices in USD.
-- - The Shop Admin gives goods on credit from Vendeurs → New sale (no longer from the till): picks the vendeur, the items
--   and quantities. Each line is the item's selling price in USD set by the Admin (pc, dozen, carton…) × the quantity,
--   and the vendeur owes exactly that total: 3 × $15.52 = $46.56. No rounding, no exchange rate in between.
-- - The Francs of the sale (shown and printed, and in the sales books) are those dollars at the internal rate (taux
--   interne), never the sales rate. What a vendeur owes is shown in Francs at the internal rate too, and a vendeur's
--   payment in Francs always counts at the internal rate of Settings.
-- - Sales on credit made at the till before this update keep their amounts.
-- - A sale to a vendeur is not changed from Invoices (its amount is in USD); delete it there and give it again.
-- Already running QuickSales? Run this file once, after 20261205000001_stock_in_with_store.sql. It changes no amounts.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'stock_in_shops' and pg_get_functiondef(oid) like '%with a central store too%') then
    raise exception 'Run supabase/migrations/20261205000001_stock_in_with_store.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- what the vendeur owes for a sale made from Vendeurs (USD at the selling prices); empty for other invoices
alter table public.invoices add column if not exists credit_usd numeric(14,2);
-- each line of such a sale in USD
alter table public.invoice_items add column if not exists price_usd numeric(14,4);
alter table public.invoice_items add column if not exists line_usd numeric(14,2);

-- the selling price in USD of one unit of an item (the USD side of app.unit_price)
create or replace function app.unit_usd(pr public.products, unit text) returns numeric
language sql immutable as $$
  select case unit when 'piece' then pr.piece_usd when 'half dzn' then pr.half_dozen_usd when 'dzn' then pr.dozen_usd
    when 'carton' then pr.carton_usd when 'half ctn' then pr.carton_usd / 2 when 'quarter ctn' then pr.carton_usd / 4 else pr.price_usd end
$$;

-- an invoice on credit is never cash; a sale to a vendeur keeps its amount (it is in USD): delete it and give it again
create or replace function app.trg_invoice_credit() returns trigger
language plpgsql as $$
begin
  if new.vendeur_id is not null then new.tendered := 0; new.change := 0; new.paid_cdf := 0; new.change_cdf := 0; end if;
  if tg_op = 'UPDATE' and old.credit_usd is not null
     and (new.total is distinct from old.total or new.gross is distinct from old.gross or new.disc is distinct from old.disc or new.credit_usd is distinct from old.credit_usd) then
    raise exception 'Invoice % is a sale to a vendeur, in USD: it cannot be changed. Delete it and give the goods again from Vendeurs', old.no;
  end if;
  return new;
end $$;

-- ---------- a sale to a vendeur, from Vendeurs ----------
-- p: {id, no, device_id (this shop's till numbering, as at the till), vendeur_id, t (the day: a past day for a sale
--     entered late), usd_rate (the internal rate; Settings' when missing), items: [{product_id, unit, mult, piece, qty}],
--     promo: [{product_id, qty}], promo_note}
create or replace function public.vendeur_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); iid uuid := (p->>'id')::uuid; ex public.invoices; dv public.devices; s public.shops; vd public.vendeurs;
  seq int; ir numeric; book numeric; vr numeric; tz text; t timestamptz; it jsonb; pr public.products; pc public.product_costs; ln int := 0; q int; mult int;
  piece boolean; unit text; usd numeric; price bigint; cost numeric; v_gross bigint := 0; v_vat bigint; v_usd numeric := 0; v_due date; before jsonb;
  v_promo jsonb; nopr text;
begin
  if not app.feature('vendeurs') then raise exception 'Vendeurs (goods on credit) are not turned on in Settings'; end if;
  if iid is null then raise exception 'Sale id is missing'; end if;
  select * into ex from invoices where id = iid;
  if found then
    if ex.shop_id <> u.shop_id then raise exception 'Invoice id already used'; end if;
    return jsonb_build_object('status', 'duplicate', 'no', ex.no, 'total', ex.total, 'credit_usd', ex.credit_usd, 'due_date', ex.due_date);
  end if;
  select * into vd from vendeurs where id = (p->>'vendeur_id')::uuid and shop_id = u.shop_id for update;
  if not found then raise exception 'Choose the vendeur'; end if;
  if not vd.active then raise exception 'Vendeur % is inactive', vd.name; end if;
  before := app.vendeur_state(vd);
  select * into dv from devices where id = (p->>'device_id')::uuid and shop_id = u.shop_id for update;
  if not found then raise exception 'This computer is not registered for your shop: open the Till once with the internet on'; end if;
  select * into s from shops where id = u.shop_id;
  if coalesce(p->>'no','') !~ ('^' || s.code || '-' || dv.code || '-\d{6}$') then raise exception 'Invoice number does not match this till'; end if;
  seq := right(p->>'no', 6)::int;
  select coalesce(nullif(book_rate, 0), rate), vat, settings.tz into book, vr, tz from settings where id = 1;
  ir := round(coalesce(app.num(p->>'usd_rate'), book), 2);
  if ir is null or ir <= 0 or ir < book / 2 or ir > book * 2 then raise exception 'Check the internal rate: % FC is far from the internal rate in Settings', trim_scale(ir); end if;
  t := coalesce((p->>'t')::timestamptz, now());
  if t > now() + interval '10 minutes' then t := now(); end if;
  if jsonb_typeof(p->'items') <> 'array' or jsonb_array_length(p->'items') = 0 then raise exception 'Add at least one item'; end if;
  insert into invoices (id, no, shop_id, device_id, cashier_id, cashier_name, t, rate, vat_rate, gross, disc_pct, disc, total, vat, ht, tendered, customer)
    values (iid, p->>'no', s.id, dv.id, u.id, u.name, t, ir, coalesce(vr, 0), 0, 0, 0, 0, 0, 0, 0, vd.name);
  for it in select * from jsonb_array_elements(p->'items') loop
    ln := ln + 1;
    select * into pr from products where id = (it->>'product_id')::uuid;
    if not found then raise exception 'Unknown item on line %', ln; end if;
    select * into pc from product_costs where product_id = pr.id;
    q := app.int_or_raise(it->>'qty', 'Quantity'); if q < 1 then raise exception 'Quantity must be 1 or more'; end if;
    piece := coalesce((it->>'piece')::boolean, false); mult := coalesce(app.num(it->>'mult'), 1)::int;
    unit := app.unit_named(pr, it->>'unit', mult, piece);
    -- the selling price in USD set by the Admin, and the same in Francs at the internal rate
    usd := app.unit_usd(pr, unit);
    if coalesce(usd, 0) <= 0 then raise exception '% has no selling price by the %', pr.name, unit; end if;
    price := round(usd * ir)::bigint;
    if piece then mult := 0; cost := coalesce(pc.cost_usd,0) / greatest(pr.pieces_per_set,1);
    else cost := coalesce(pc.cost_usd,0) * mult; end if;
    insert into invoice_items (invoice_id, line_no, product_id, name, unit, mult, piece, qty, price, line, cost_usd, price_usd, line_usd)
      values (iid, ln, pr.id, pr.name, unit, mult, piece, q, price, price * q, cost, usd, round(usd * q, 2));
    v_gross := v_gross + price * q;
    v_usd := v_usd + round(usd * q, 2);
    perform app.take(s.id, pr.id, q, mult, piece, pr.pieces_per_set);
  end loop;
  v_vat := round(v_gross * coalesce(vr, 0) / (100 + coalesce(vr, 0)))::bigint;
  v_due := (t at time zone tz)::date + vd.credit_days;
  update invoices set gross = v_gross, total = v_gross, vat = v_vat, ht = v_gross - v_vat, vendeur_id = vd.id, due_date = v_due, usd_rate = ir, credit_usd = v_usd
    where id = iid;
  update devices set last_seq = greatest(last_seq, seq) where id = dv.id;
  -- promo items given with the goods: from the shop's stock, not on the invoice, valued at the internal rate
  if jsonb_typeof(p->'promo') = 'array' and jsonb_array_length(p->'promo') > 0 then
    v_promo := app.add_promo(u, vd, iid, p->'promo', ir, p->>'promo_note');
  end if;
  perform app.log(u, format('Sale %s to vendeur %s on credit: %s (%s at %s), due %s%s%s%s', p->>'no', vd.name, app.usd(v_usd), app.fc(v_gross), trim_scale(ir),
    to_char(v_due, 'DD/MM/YYYY'),
    case when (t at time zone tz)::date < (now() at time zone tz)::date then ', dated ' || to_char((t at time zone tz)::date, 'DD/MM/YYYY') else '' end,
    case when (before->>'balance')::numeric + v_usd > vd.credit_limit_usd then format(', over the credit limit of %s', app.usd(vd.credit_limit_usd)) else '' end
      || case when (before->>'overdue')::boolean then format(', %s overdue', app.usd((before->>'overdue_amount')::numeric)) else '' end,
    case when v_promo is not null then format(', promo items %s (%s)', app.fc((v_promo->>'value')::bigint), v_promo->>'no') else '' end));
  return jsonb_build_object('status', 'ok', 'no', p->>'no', 'total', v_gross, 'credit_usd', v_usd, 'usd_rate', ir, 'due_date', v_due, 'promo', v_promo,
    'vendeur', app.vendeur_state(vd));
end $$;

-- ---------- what vendeurs owe: a sale from Vendeurs counts at its USD; Francs at the internal rate ----------
create or replace function app.vendeur_state(vd public.vendeurs) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare tz text; today date; sr numeric; paid numeric; rest numeric; bal numeric; r record; items jsonb := '[]'; od numeric := 0; oldest date; ow numeric;
  lp public.vendeur_payments;
begin
  select settings.tz, coalesce(nullif(book_rate, 0), rate) into tz, sr from settings where id = 1;   -- Francs at the internal rate
  today := (now() at time zone tz)::date;
  select coalesce(sum(amount_usd), 0) into paid from vendeur_payments where vendeur_id = vd.id and status = 'ok';
  rest := round(paid, 2);
  for r in
    select null::uuid as id, 'Opening balance'::text as no, (vd.created_at at time zone tz)::date as d,
      (vd.created_at at time zone tz)::date + vd.credit_days as due, round(vd.opening_value_usd, 2) as amt, vd.opening_balance::bigint as cdf, vd.created_at as t
    where vd.opening_value_usd > 0
    union all
    select i.id, i.no, (i.t at time zone tz)::date, coalesce(i.due_date, (i.t at time zone tz)::date + vd.credit_days), coalesce(i.credit_usd, round(i.total / coalesce(i.usd_rate, i.rate), 2)), i.total, i.t
    from invoices i where i.vendeur_id = vd.id and i.total > 0
    order by t, no
  loop
    if rest >= r.amt then rest := rest - r.amt; continue; end if;
    ow := r.amt - rest; rest := 0;
    items := items || jsonb_build_object('invoice_id', r.id, 'no', r.no, 'date', r.d, 'due', r.due, 'amount', r.amt, 'amount_cdf', r.cdf, 'owed', ow,
      'days_overdue', greatest(today - r.due, 0));
    if oldest is null or r.due < oldest then oldest := r.due; end if;
    if r.due < today then od := od + ow; end if;
  end loop;
  bal := round(vd.opening_value_usd, 2) + coalesce((select sum(coalesce(credit_usd, round(total / coalesce(usd_rate, rate), 2))) from invoices where vendeur_id = vd.id), 0) - round(paid, 2);
  select * into lp from vendeur_payments where vendeur_id = vd.id and status = 'ok' order by at desc limit 1;
  return jsonb_build_object('currency', 'USD', 'balance', bal, 'balance_cdf', round(bal * sr), 'credit_limit_usd', vd.credit_limit_usd,
    'available', vd.credit_limit_usd - bal, 'over_limit', bal > vd.credit_limit_usd,
    'overdue', od > 0.004, 'overdue_amount', od, 'oldest_due', oldest,
    'days_overdue', case when oldest is not null and oldest < today then today - oldest else 0 end,
    'open', items,
    'last_payment', case when lp.id is not null then jsonb_build_object('no', lp.no, 'at', lp.at, 'amount', round(lp.amount_usd, 2), 'amount_cdf', lp.amount) end,
    'promo_open', (select coalesce(sum(value), 0) from vendeur_promos where vendeur_id = vd.id and status = 'open'),
    'promo_open_n', (select count(*) from vendeur_promos where vendeur_id = vd.id and status = 'open'));
end $$;


create or replace function public.vendeur_statement(p_id uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); v public.vendeurs; tz text; res jsonb;
begin
  select * into v from vendeurs where id = p_id;
  if not found or (u.role = 'shopadmin' and v.shop_id <> u.shop_id) then raise exception 'Vendeur not found'; end if;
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
    'vendeur', (to_jsonb(v) - 'account_id') || jsonb_build_object('shop_name', (select name from shops where id = v.shop_id)),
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
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'no', x.no, 'at', x.at, 'amount', round(x.amount_usd, 2), 'amount_cdf', x.amount, 'note', x.note, 'status', x.status, 'by_name', x.by_name,
        'cancel_reason', x.cancel_reason, 'paid_usd', x.paid_usd, 'paid_cdf', x.paid_cdf, 'usd_rate', x.usd_rate, 'change_cdf', x.change_cdf) order by x.at desc), '[]')
      from vendeur_payments x where x.vendeur_id = v.id and (x.at at time zone tz)::date between p_from and p_to),
    'state', app.vendeur_state(v)
  ) into res;
  return res;
end $$;


create or replace function app.post_invoice(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.invoices; cost numeric; tz text; nusd numeric; ur numeric; fc bigint; cash jsonb; diff numeric := 0;
begin
  select * into i from invoices where id = p_id;
  if i.id is null or i.total <= 0 then return; end if;
  select settings.tz into tz from settings where id = 1;
  select coalesce(sum(cost_usd * qty), 0) into cost from invoice_items where invoice_id = p_id;
  -- the dollars kept, and the rate they were taken at (sales made before this update used the sales rate)
  ur := coalesce(i.usd_rate, i.rate);
  nusd := coalesce(i.paid_usd, 0) - coalesce(i.change_usd, 0);
  if i.vendeur_id is not null then
    -- on credit: the vendeur owes the Francs in USD at the internal rate of the sale; against the sale at the sales rate,
    -- the difference is the exchange on the credit, as for dollars taken at the till
    cash := jsonb_build_array(jsonb_build_object('account', (select account_id from vendeurs where id = i.vendeur_id), 'side', 'Dr', 'amount', coalesce(i.credit_usd, round(i.total / ur, 2)),
      'currency', 'USD', 'memo', case when i.credit_usd is not null then format('Sale on credit at the selling prices in USD (%s CDF at %s)', i.total, trim_scale(ur)) else format('On credit, %s CDF at %s', i.total, trim_scale(ur)) end || coalesce(', due ' || to_char(i.due_date, 'DD/MM/YYYY'), '')));
    diff := coalesce(i.credit_usd, round(i.total / ur, 2)) - i.total / i.rate;
    if abs(diff) >= 0.005 then
      cash := cash || jsonb_build_array(jsonb_build_object('code', 'FX_GAIN', 'side', case when diff > 0 then 'Cr' else 'Dr' end,
        'amount', round(abs(diff), 2), 'currency', 'USD', 'memo', 'Exchange on goods on credit'));
    end if;
  elsif coalesce(i.paid_usd, 0) = 0 then
    cash := jsonb_build_array(jsonb_build_object('account', app.shop_acc('CASH_SHOP', i.shop_id), 'side', 'Dr', 'amount', i.total, 'currency', 'FC', 'rate', i.rate));
  else
    -- the Francs that went with the dollars: the sale less what the dollars were taken for
    fc := i.total - round(nusd * ur)::bigint;
    cash := jsonb_build_array(
      jsonb_build_object('account', app.shop_acc('CASH_SHOP_USD', i.shop_id), 'side', case when nusd >= 0 then 'Dr' else 'Cr' end, 'amount', abs(nusd), 'currency', 'USD', 'memo', 'Paid in USD'),
      jsonb_build_object('account', app.shop_acc('CASH_SHOP', i.shop_id), 'side', case when fc >= 0 then 'Dr' else 'Cr' end, 'amount', abs(fc), 'currency', 'FC', 'rate', i.rate));
    -- a dollar taken in for less than the sales rate leaves the shop better off by the difference: that is the
    -- exchange gain, and booking it keeps the sale, the drawer and the books all right
    diff := round(nusd * (i.rate - ur) / i.rate, 2);
    if abs(diff) >= 0.005 then
      cash := cash || jsonb_build_array(jsonb_build_object('code', 'FX_GAIN', 'side', case when diff > 0 then 'Cr' else 'Dr' end,
        'amount', abs(diff), 'currency', 'USD', 'memo', 'Exchange on dollars'));
    end if;
  end if;
  perform app.post('sales', (i.t at time zone tz)::date, 'Invoice ' || i.no || coalesce(', ' || nullif(i.customer, ''), ''), i.no, 'invoice', i.id,
    cash || jsonb_build_array(
      jsonb_build_object('account', app.shop_acc('SALES_SHOP', i.shop_id), 'side', 'Cr', 'amount', i.ht, 'currency', 'FC', 'rate', i.rate),
      jsonb_build_object('code', 'VAT_OUT', 'side', 'Cr', 'amount', i.vat, 'currency', 'FC', 'rate', i.rate),
      jsonb_build_object('code', 'COGS', 'side', 'Dr', 'amount', round(cost, 2), 'currency', 'USD', 'memo', 'Cost of goods sold'),
      jsonb_build_object('account', app.shop_acc('INV_SHOP', i.shop_id), 'side', 'Cr', 'amount', round(cost, 2), 'currency', 'USD', 'memo', 'Cost of goods sold')),
    i.cashier_name);
end $$;


create or replace function public.vendeur_pay(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); v public.vendeurs; st jsonb; book numeric; sr numeric; tz text;
  pusd numeric := round(coalesce(app.num(p->>'paid_usd'), 0), 2); pcdf numeric := app.num(p->>'paid_cdf'); rt numeric;
  val numeric; bal numeric; chg bigint := 0; kept bigint; amt_usd numeric; amt bigint; diff numeric; cash jsonb := '[]'; how text;
  pid uuid := gen_random_uuid(); pno text; dev uuid := nullif(p->>'device_id', '')::uuid;
begin
  if not app.feature('vendeurs') then raise exception 'Vendeurs (goods on credit) are not turned on in Settings'; end if;
  select * into v from vendeurs where id = (p->>'vendeur_id')::uuid and shop_id = u.shop_id for update;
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
  if dev is not null and not exists (select 1 from devices where id = dev and shop_id = u.shop_id) then dev := null; end if;
  pno := app.vnum('VP', v.shop_id);
  insert into vendeur_payments (id, no, vendeur_id, shop_id, device_id, amount, rate, note, by_name, paid_usd, paid_cdf, usd_rate, change_cdf, amount_usd)
    values (pid, pno, v.id, v.shop_id, dev, amt, sr, left(btrim(coalesce(p->>'note', '')), 120), u.name, pusd, pcdf::bigint, rt, chg, amt_usd);
  -- the dollars into the shop's USD cash, the Francs kept into its Franc cash, off the vendeur's ledger in USD
  if pusd > 0 then cash := cash || jsonb_build_array(jsonb_build_object('account', app.shop_acc('CASH_SHOP_USD', v.shop_id), 'side', 'Dr', 'amount', pusd, 'currency', 'USD', 'memo', 'Paid in USD')); end if;
  if kept <> 0 then cash := cash || jsonb_build_array(jsonb_build_object('account', app.shop_acc('CASH_SHOP', v.shop_id), 'side', case when kept > 0 then 'Dr' else 'Cr' end,
    'amount', abs(kept), 'currency', 'FC', 'rate', rt)); end if;
  -- what the rounding of the Francs (given back, or collected to the next 50 FC) leaves over
  diff := round(pusd + kept / rt - amt_usd, 2);
  if abs(diff) >= 0.005 then
    cash := cash || jsonb_build_array(jsonb_build_object('code', 'FX_GAIN', 'side', case when diff > 0 then 'Cr' else 'Dr' end, 'amount', abs(diff), 'currency', 'USD', 'memo', 'Rounding of the Francs given back'));
  end if;
  perform app.post('receipt', (now() at time zone tz)::date, format('Payment %s from vendeur %s', pno, v.name), pno, 'vendeur_payment', pid,
    cash || jsonb_build_array(
      jsonb_build_object('account', v.account_id, 'side', 'Cr', 'amount', amt_usd, 'currency', 'USD', 'memo', nullif(btrim(coalesce(p->>'note', '')), ''))),
    u.name);
  how := concat_ws(' + ', case when pusd > 0 then app.usd(pusd) end, case when pcdf > 0 then app.fc(pcdf::bigint) || ' at ' || trim_scale(rt) end)
    || case when chg > 0 then ', ' || app.fc(chg) || ' given back' else '' end;
  perform app.log(u, format('Payment %s from vendeur %s: %s (%s), %s left to pay', pno, v.name, app.usd(amt_usd), how, app.usd(bal - amt_usd)));
  return jsonb_build_object('id', pid, 'no', pno, 'amount', amt_usd, 'amount_cdf', amt, 'at', now(), 'by_name', u.name, 'vendeur', v.name, 'before', bal,
    'paid_usd', pusd, 'paid_cdf', pcdf::bigint, 'usd_rate', rt, 'change_cdf', chg, 'state', app.vendeur_state(v));
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.vendeur_sale(jsonb), public.vendeur_pay(jsonb), public.vendeur_statement(uuid, date, date) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
