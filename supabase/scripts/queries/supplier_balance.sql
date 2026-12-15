-- What makes up "We owe" for the suppliers whose name starts with :'param' (all of them when empty), and the goods
-- received from them, in the central store and each shop. Read only. Run by ops/run-query.sh (Actions → Read-only
-- client query), which sets :'param'.
--  A. every entry on the supplier's account by kind (opening, purchase = bills, payment, debit_note/return, journal...)
--     and side, in USD, with the Francs of the entries made in Francs
--  B. We owe: credits less debits (the Suppliers tab)
--  C. the VAT inside those suppliers' bills
--  D. the goods received at item cost, by place and whether the bill is entered
--  E. the promo goods received free (not on the bills)
with sup as (select id, name from suppliers where name ilike :'param' || '%'),
acc as (select a.id, s.name from accounts a join sup s on s.id = a.supplier_id),
ln as (
  select acc.name, v.type, v.id vid, l.side, l.base, l.currency, l.amount
  from voucher_lines l join vouchers v on v.id = l.voucher_id and v.status = 'posted' join acc on acc.id = l.account_id),
vat as (
  select sum(l.base) usd from voucher_lines l join accounts a on a.id = l.account_id and a.code = 'VAT_IN'
  where l.voucher_id in (select vid from ln where type = 'purchase')),
gi as (
  select s.name, coalesce(sh.name, 'Central store') place, g.status, sum(i.qty * i.std_cost_usd) usd, count(distinct g.id) n
  from grns g join sup s on s.id = g.supplier_id join grn_items i on i.grn_id = g.id left join shops sh on sh.id = g.shop_id
  where g.status <> 'cancelled' group by 1, 2, 3)
select supplier, what, n, usd, francs from (
  select 1 o, name supplier, 'A. ' || type || ' ' || side what, count(distinct vid) n, round(sum(base), 2) usd,
    round(sum(amount) filter (where currency = 'FC'), 0) francs
  from ln group by name, type, side
  union all
  select 2, name, 'B. WE OWE (Cr - Dr)', null, round(sum(case when side = 'Cr' then base else -base end), 2), null from ln group by name
  union all
  select 3, '(all of them)', 'C. VAT inside the bills', null, round(usd, 2), null from vat
  union all
  select 4, name, 'D. goods received at item cost: ' || place || ' (' || status || ')', n, round(usd, 2), null from gi
  union all
  select 5, '(all of them)', 'E. promo goods received (not billed)', count(distinct g.id), round(sum(p.qty * p.std_cost_usd), 2), null
  from grns g join sup s on s.id = g.supplier_id join grn_promo_items p on p.grn_id = g.id where g.status <> 'cancelled'
) x order by o, supplier, what;
