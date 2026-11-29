-- QuickSales: credit sales edited from Vendeurs, and two switches in Settings.
-- - A sale to a vendeur (goods on credit, in USD) can be edited by the Shop Admin: quantities lowered or raised, lines
--   removed. Each line keeps its USD price; what the vendeur owes, the stock and the books follow. The Shop Admin sees
--   the credit sales of the shop under Vendeurs → Credit sale invoices without the Invoices passcode.
-- - The sales report gives cash sales and credit sales apart (and each vendeur's), for Reports → Sales.
-- - Settings → Options: "Enter the bill when goods are received" (the Admin enters the supplier's bill straight after
--   receiving) and "Sell only what is in stock" (the till and credit sales stop at the stock the shop holds).
-- Already running QuickSales? Run this file once, after 20261213000001_short_barcodes.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'products_barcode_format') then
    raise exception 'Run supabase/migrations/20261213000001_short_barcodes.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

create or replace function public.save_settings(p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); r numeric := app.num(p->>'rate'); v numeric := app.num(p->>'vat'); old numeric; c jsonb := '{}'; k text;
  br numeric := app.num(p->>'book_rate'); old_br numeric;
  fe jsonb := '{}'; cur jsonb;
  fb numeric := app.num(p->>'fx_buy_rate'); fs numeric := app.num(p->>'fx_sell_rate'); old_fb numeric; old_fs numeric;
begin
  if r is null or r <= 0 then raise exception 'Enter a valid exchange rate'; end if;
  if v is null or v < 0 or v > 30 then raise exception 'VAT must be between 0 and 30'; end if;
  if br is not null and br <= 0 then raise exception 'Enter a valid internal rate'; end if;
  foreach k in array array['name','address','phone','email','rccm','idnat','nif','footer'] loop
    c := c || jsonb_build_object(k, left(btrim(coalesce(p->'company'->>k, '')), case when k = 'footer' then 100 else 80 end));
  end loop;
  select rate, book_rate, coalesce(features, '{}'::jsonb), fx_buy_rate, fx_sell_rate into old, old_br, cur, old_fb, old_fs from settings where id = 1 for update;
  -- the rates of money changed at the counter: an older app that does not send them keeps them as they are
  fb := coalesce(fb, old_fb); fs := coalesce(fs, old_fs);
  if fb is not null and fb <= 0 or fs is not null and fs <= 0 then raise exception 'Enter valid buying and selling rates for dollars'; end if;
  if fb > fs then raise exception 'The buying rate for dollars (%) cannot be above the selling rate (%)', trim_scale(fb), trim_scale(fs); end if;
  -- a switch the app did not send keeps the value it has. Turning one off still works, because the app sends it as
  -- false; but an app that knows nothing about a switch can no longer turn it off by saving the page.
  foreach k in array array['customer_optional','barcode','till_sells','cash_change','usd_pay','one_copy','no_warehouse','vendeurs','money_exchange','cash_promo','till_passcode','bill_on_receive','stock_only'] loop
    fe := fe || jsonb_build_object(k, coalesce((p->'features'->>k)::boolean, coalesce((cur->>k)::boolean, false)));
  end loop;
  br := coalesce(br, old_br);   -- an older app that does not send the internal rate keeps it as it is
  update settings set rate = r, book_rate = br, vat = v, company = c, features = fe, fx_buy_rate = fb, fx_sell_rate = fs, updated_at = now() where id = 1;
  if old_fb is distinct from fb or old_fs is distinct from fs then
    perform app.log(u, format('Money exchange rates changed: buying %s to %s, selling %s to %s', trim_scale(old_fb), trim_scale(fb), trim_scale(old_fs), trim_scale(fs)));
  end if;
  if old <> r then perform app.log(u, format('Sales rate changed %s to %s', old, r)); end if;
  if old_br <> br then perform app.log(u, format('Internal rate changed %s to %s', old_br, br)); end if;
  if old = r and old_br = br then perform app.log(u, 'Settings updated'); end if;
end $$;

-- the Shop Admin reads the shop's credit sales (sales to vendeurs) without the Invoices passcode
drop policy if exists read_invoices on public.invoices;
create policy read_invoices on public.invoices for select to authenticated
  using (app.my_role() = 'admin'
    or (app.my_role() = 'shopadmin' and shop_id = app.my_shop()
      and (vendeur_id is not null or (select app.invoices_open())
        or (total / nullif(rate, 0) <= (select s.shop_sales_limit_usd from public.settings s where s.id = 1)) is not false))
    or (app.my_role() = 'till' and order_id in (select o.id from sale_orders o where o.created_by = auth.uid())));

-- an invoice on credit is never cash; a sale to a vendeur (in USD) changes only through edit_vendeur_sale
create or replace function app.trg_invoice_credit() returns trigger
language plpgsql as $$
begin
  if new.vendeur_id is not null then new.tendered := 0; new.change := 0; new.paid_cdf := 0; new.change_cdf := 0; end if;
  if tg_op = 'UPDATE' and old.credit_usd is not null and coalesce(current_setting('app.vendeur_edit', true), '') <> 'on'
     and (new.total is distinct from old.total or new.gross is distinct from old.gross or new.disc is distinct from old.disc or new.credit_usd is distinct from old.credit_usd) then
    raise exception 'Invoice % is a sale to a vendeur, in USD: it cannot be changed here. Edit it from Vendeurs → Credit sale invoices', old.no;
  end if;
  return new;
end $$;

-- ---------- edit a sale to a vendeur ----------
-- p_lines: [{line_no, qty}] for every line kept (qty 0 or a line left out removes it). Each line keeps its USD price;
-- the Francs are those dollars at the sale's internal rate. Stock, what the vendeur owes and the books follow.
create or replace function public.edit_vendeur_sale(p_id uuid, p_lines jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); inv public.invoices; it record; v_gross bigint; v_usd numeric; v_vat bigint; lines text;
begin
  select * into inv from invoices where id = p_id and shop_id = u.shop_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.vendeur_id is null or inv.credit_usd is null then raise exception 'Invoice % is not a credit sale from Vendeurs: edit it from Invoices', inv.no; end if;
  if length(btrim(coalesce(p_reason,''))) < 4 then raise exception 'Write a short reason for the change'; end if;
  if jsonb_typeof(p_lines) <> 'array' then raise exception 'The lines are missing'; end if;
  if exists (select 1 from jsonb_array_elements(p_lines) e where coalesce(e->>'qty','') !~ '^\d{1,7}$') then raise exception 'Quantities must be whole numbers'; end if;
  for it in select i.*, p.pieces_per_set from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id loop
    perform app.give_back(inv.shop_id, it.product_id, it.qty, it.mult, it.piece, it.pieces_per_set);
  end loop;
  update invoice_items i set qty = (e->>'qty')::int, line = i.price * (e->>'qty')::int, line_usd = round(coalesce(i.price_usd, 0) * (e->>'qty')::int, 2)
    from jsonb_array_elements(p_lines) e where i.invoice_id = p_id and i.line_no = (e->>'line_no')::int and (e->>'qty')::int > 0;
  delete from invoice_items i where i.invoice_id = p_id and not exists
    (select 1 from jsonb_array_elements(p_lines) e where (e->>'line_no')::int = i.line_no and (e->>'qty')::int > 0);
  if not exists (select 1 from invoice_items where invoice_id = p_id) then raise exception 'Keep at least one line. To take it all back, delete the invoice'; end if;
  for it in select i.*, p.pieces_per_set from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id loop
    perform app.take(inv.shop_id, it.product_id, it.qty, it.mult, it.piece, it.pieces_per_set);
  end loop;
  select sum(line), sum(coalesce(line_usd, 0)), string_agg(qty || ' ' || unit || ' ' || name, ', ' order by line_no) into v_gross, v_usd, lines from invoice_items where invoice_id = p_id;
  v_vat := round(v_gross * inv.vat_rate / (100 + inv.vat_rate))::bigint;
  perform set_config('app.vendeur_edit', 'on', true);
  update invoices set gross = v_gross, total = v_gross, vat = v_vat, ht = v_gross - v_vat, credit_usd = v_usd where id = p_id;
  perform set_config('app.vendeur_edit', '', true);
  insert into invoice_edits (invoice_id, by_id, by_name, reason, from_total, to_total) values (p_id, u.id, u.name, btrim(p_reason), inv.total, v_gross);
  perform app.log(u, format('Credit sale %s to %s edited by %s: %s to %s (%s). Reason: %s', inv.no, coalesce(inv.customer, ''), u.name,
    app.usd(inv.credit_usd), app.usd(v_usd), coalesce(lines, ''), btrim(p_reason)));
  return jsonb_build_object('no', inv.no, 'from_usd', inv.credit_usd, 'to_usd', v_usd, 'total', v_gross);
end $$;

-- ---------- the sales report: cash sales and credit sales apart ----------
create or replace function public.sales_report(p_from date, p_to date, p_shop uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','shopadmin'); sid uuid; tz text; lim numeric; res jsonb;
  keep uuid[] := '{}'; seen int := 0; acc numeric := 0; cur date; r record;
begin
  if p_from is null or p_to is null then raise exception 'Choose the dates'; end if;
  if p_from > p_to then select p_to, p_from into p_from, p_to; end if;
  sid := case when u.role = 'shopadmin' then u.shop_id else p_shop end;
  -- The Shop Admin's figures stop at the shop's daily limit: the day's sales are taken in the order they were made
  -- and counted while they still fit under it, so the total, the list, the categories and the cashiers all agree.
  -- The Admin has no limit, and the shift end report (its own function) always has every sale.
  select settings.tz, case when u.role = 'shopadmin' then settings.shop_sales_limit_usd end into tz, lim from settings where id = 1;
  if lim is not null then
    for r in select i.id, (i.t at time zone tz)::date as d, i.total / nullif(i.rate, 0) as usd from invoices i
      where (sid is null or i.shop_id = sid) and (i.t at time zone tz)::date between p_from and p_to
      order by (i.t at time zone tz)::date, i.t, i.id
    loop
      seen := seen + 1;
      if cur is distinct from r.d then cur := r.d; acc := 0; end if;
      if acc + coalesce(r.usd, 0) <= lim then acc := acc + coalesce(r.usd, 0); keep := keep || r.id; end if;
    end loop;
  end if;
  with inv as (
    select i.*, (i.t at time zone tz)::date as day,
      (select coalesce(sum(qty),0) from invoice_items where invoice_id = i.id) as q,
      (select coalesce(sum(cost_usd * qty),0) from invoice_items where invoice_id = i.id) as cogs,
      case when i.vendeur_id is not null then 0 else coalesce((select e.from_total from invoice_edits e where e.invoice_id = i.id order by e.at, e.id limit 1), i.total)
        + (select coalesce(sum(greatest(0, to_total - from_total)),0) from invoice_edits where invoice_id = i.id) end as col,
      case when i.vendeur_id is not null then 0 else (select coalesce(sum(greatest(0, from_total - to_total)),0) from invoice_edits where invoice_id = i.id) end as ret,
      exists (select 1 from invoice_edits where invoice_id = i.id) as edited
    from invoices i
    where (sid is null or i.shop_id = sid) and (i.t at time zone tz)::date between p_from and p_to
      and (lim is null or i.id = any(keep))
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'shop_id', sid,
    -- true when sales were left out to stay under the limit, so the screen can say the figures stop there
    'capped', lim is not null and seen > coalesce(array_length(keep, 1), 0),
    'n', (select count(*) from inv),
    'total', (select coalesce(sum(total),0) from inv),
    -- sales in dollars: what they are worth at the rate the till takes dollars, so the figure matches the cash
    'total_usd', (select coalesce(sum(total / coalesce(usd_rate, rate)),0) from inv),
    -- cash sales and sales on credit to vendeurs, apart (a credit sale counts at what the vendeur owes in USD)
    'cash', (select jsonb_build_object('n', count(*), 'total', coalesce(sum(total),0), 'usd', coalesce(sum(total / coalesce(usd_rate, rate)),0)) from inv where vendeur_id is null),
    'credit', (select jsonb_build_object('n', count(*), 'total', coalesce(sum(total),0), 'usd', coalesce(sum(coalesce(credit_usd, total / coalesce(usd_rate, rate))),0)) from inv where vendeur_id is not null),
    'by_vendeur', (select coalesce(jsonb_agg(bv order by bv.usd desc), '[]') from (
        select coalesce(v.name, min(inv.customer)) as name, count(*) n, sum(inv.total) total, sum(coalesce(inv.credit_usd, inv.total / coalesce(inv.usd_rate, inv.rate))) usd
        from inv left join vendeurs v on v.id = inv.vendeur_id where inv.vendeur_id is not null group by inv.vendeur_id, v.name) bv),
    'disc', (select coalesce(sum(disc),0) from inv),
    'vat', (select coalesce(sum(vat),0) from inv),
    'items', (select coalesce(sum(q),0) from inv),
    'edited', (select count(*) from inv where edited),
    -- gross profit: the margin of each invoice (sales, VAT included, less the cost of the goods) less the VAT rate on that margin
    'profit_usd', case when u.role = 'admin' then (select coalesce(sum((total / rate - cogs) * (1 - vat_rate / 100)),0) from inv) end,
    'by_day', (select coalesce(jsonb_agg(bd order by bd.day), '[]') from (select day, count(*) n, sum(q) q, sum(disc) d, sum(total) v from inv group by day) bd),
    'top', (select coalesce(jsonb_agg(x order by x.val desc), '[]') from (
        select ii.name, sum(ii.qty) qty, sum(ii.line) val from invoice_items ii join inv on inv.id = ii.invoice_id group by ii.product_id, ii.name order by 3 desc limit 15) x),
    -- sales by category (the item's category now), each with its items: the amount after the invoice's discount,
    -- the pcs sold (pieces of a mixed set apart) and how many of each unit
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', bc.cat, 'val', bc.val, 'pcs', bc.pcs, 'items', bc.items) order by bc.val desc, bc.cat), '[]') from (
        select bi.cat, sum(bi.val)::bigint val, sum(bi.pcs)::bigint pcs,
          jsonb_agg(jsonb_build_object('product_id', bi.product_id, 'name', bi.name, 'val', bi.val, 'pcs', bi.pcs, 'pieces', bi.pieces, 'units', bi.units)
            order by bi.val desc, bi.name) items
        from (
          select bu.cat, bu.product_id, min(bu.name) name, sum(bu.val)::bigint val, sum(bu.pcs)::bigint pcs, sum(bu.pieces)::bigint pieces,
            jsonb_object_agg(bu.unit, bu.qty) units
          from (
            select coalesce(nullif(btrim(p.category), ''), 'No category') cat, ii.product_id, min(ii.name) name, ii.unit, sum(ii.qty) qty,
              coalesce(round(sum(ii.line * inv.total::numeric / nullif(inv.gross, 0))), 0) val,
              sum(case when ii.piece then 0 else ii.qty * ii.mult end) pcs, sum(case when ii.piece then ii.qty else 0 end) pieces
            from invoice_items ii join inv on inv.id = ii.invoice_id join products p on p.id = ii.product_id
            group by 1, 2, 4) bu
          group by bu.cat, bu.product_id) bi
        group by bi.cat) bc),
    'by_cashier', (select coalesce(jsonb_agg(c order by c.v desc), '[]') from (select cashier_name as name, sum(total) v from inv group by cashier_name) c),
    'slips', (select coalesce(jsonb_agg(sl order by sl.shop_name), '[]') from (
        select s.id as shop_id, s.name as shop_name, s.code, count(inv.id) n, coalesce(sum(inv.total),0) value_fc, coalesce(sum(inv.total / coalesce(inv.usd_rate, inv.rate)),0) value_usd,
          coalesce(sum(inv.col),0) + vp.paid collected, coalesce(sum(inv.ret),0) returned,
          coalesce(sum(inv.paid_usd - inv.change_usd),0) + vp.usd collected_usd,
          (coalesce(sum(inv.col - round((inv.paid_usd - inv.change_usd) * coalesce(inv.usd_rate, inv.rate))),0) + vp.cdf)::bigint collected_cdf,
          coalesce(sum(inv.total) filter (where inv.vendeur_id is not null),0) on_credit, vp.paid vendeur_paid, fx.usd fx_usd, fx.cdf fx_cdf, fx.n fx_n,
          vp.usd vendeur_usd, vp.cdf vendeur_cdf, ex.usd exp_usd, ex.cdf exp_cdf, ex.n exp_n,
          (select coalesce(jsonb_agg(jsonb_build_object('name', y.name, 'usd', y.usd, 'cdf', y.cdf) order by y.name), '[]') from (
            select v.name, sum(x.paid_usd) usd, sum(x.paid_cdf - x.change_cdf) cdf from vendeur_payments x join vendeurs v on v.id = x.vendeur_id
            where x.shop_id = s.id and x.status = 'ok' and (x.at at time zone tz)::date between p_from and p_to group by v.name) y) vendeurs
        from shops s left join inv on inv.shop_id = s.id
          -- cash paid by vendeurs for goods taken on credit
          left join lateral (select coalesce(sum(x.amount), 0)::bigint paid, coalesce(sum(x.paid_usd), 0) usd, coalesce(sum(x.paid_cdf - x.change_cdf), 0)::bigint cdf from vendeur_payments x
            where x.shop_id = s.id and x.status = 'ok' and (x.at at time zone tz)::date between p_from and p_to) vp on true
          -- money changed at the counter: net dollars and Francs into the drawer
          left join lateral (select coalesce(sum(case when e.dir = 'buy' then e.usd else -e.usd end), 0) usd,
              coalesce(sum(case when e.dir = 'sell' then e.cdf else -e.cdf end), 0)::bigint cdf, count(*)::int n from money_exchanges e
            where e.shop_id = s.id and e.status = 'ok' and (e.at at time zone tz)::date between p_from and p_to) fx on true
          -- expenses the Admin paid from the shop's cash, taken off the balance
          left join lateral (select coalesce(sum(case when x.currency = 'USD' then x.amount else 0 end), 0) usd,
              coalesce(sum(case when x.currency = 'FC' then x.amount else 0 end), 0)::bigint cdf, count(*)::int n
            from upkeep x join accounts a on a.id = x.from_id join vouchers v on v.id = x.voucher_id and v.status = 'posted'
            where a.shop_id = s.id and a.code like 'CASH_SHOP%' and x.date between p_from and p_to) ex on true
        where (sid is null and s.active) or s.id = sid group by s.id, s.name, s.code, vp.paid, vp.usd, vp.cdf, fx.usd, fx.cdf, fx.n, ex.usd, ex.cdf, ex.n) sl),
    'invoices', (select coalesce(jsonb_agg(v order by v.t desc), '[]') from (
        select id, no, t, shop_id, cashier_name, customer, q as items, disc, total, edited from inv order by t desc limit 300) v)
  ) into res;
  return res;
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.save_settings(p jsonb), public.edit_vendeur_sale(uuid, jsonb, text), public.sales_report(date, date, uuid) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
