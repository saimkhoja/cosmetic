-- QuickSales: the sales report says, for each invoice, whether it was a cash sale or goods on credit to a vendeur (with
-- the vendeur's name) and its value in USD, so the Sales window lists the cash sales, the credit sales or both, and the
-- printed sales report has cash and credit together with the totals at the end. It lists up to 3000 invoices (was 300).
-- Already running QuickSales? Run this file once, after 20261227000001_vendeur_reports.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'item_sales') then
    raise exception 'Run supabase/migrations/20261227000001_vendeur_reports.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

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
    -- each invoice says whether it was a cash sale or goods on credit (and to which vendeur), with its value in USD as the
    -- totals count it; up to 3000, newest first (the totals always cover every invoice)
    'invoices', (select coalesce(jsonb_agg(v order by v.t desc), '[]') from (
        select inv.id, inv.no, inv.t, inv.shop_id, inv.cashier_name, inv.customer, inv.q as items, inv.disc, inv.total, inv.edited,
          inv.vendeur_id, vn.name as vendeur,
          round(case when inv.vendeur_id is not null and inv.credit_usd is not null then inv.credit_usd
            else inv.total / nullif(coalesce(inv.usd_rate, inv.rate), 0) end, 2) as usd
        from inv left join vendeurs vn on vn.id = inv.vendeur_id order by inv.t desc limit 3000) v)
  ) into res;
  return res;
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.sales_report(date, date, uuid) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
