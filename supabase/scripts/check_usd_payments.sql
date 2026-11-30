-- Read only. The sales where the dollars typed as received are far more than the bill (a typing mistake in
-- "USD received"), for the last 7 days, and the shift end reports printed since.
begin transaction read only;
select tz from settings where id = 1 \gset
\echo '== Sales where the USD received is more than the bill + $100 (last 7 days) =='
select i.no as invoice, s.name as shop, d.code as till, i.cashier_name as cashier,
  to_char(i.t at time zone :'tz', 'DD Mon HH24:MI') as sold_at, to_char(i.received_at at time zone :'tz', 'DD Mon HH24:MI') as synced_at,
  i.total as bill_cdf, round(i.total / coalesce(i.usd_rate, i.rate), 2) as bill_usd, i.paid_usd, i.paid_cdf, i.change_usd, i.change_cdf,
  coalesce(i.usd_rate, i.rate) as usd_rate
from invoices i join shops s on s.id = i.shop_id join devices d on d.id = i.device_id
where i.t > now() - interval '7 days' and i.paid_usd > i.total / coalesce(i.usd_rate, i.rate) + 100
order by i.t;
\echo '== The same, totals per shop and till =='
select s.name as shop, d.code as till, count(*) n, sum(i.paid_usd) usd_typed, sum(round(i.total / coalesce(i.usd_rate, i.rate), 2)) bills_usd, sum(i.change_cdf) change_cdf
from invoices i join shops s on s.id = i.shop_id join devices d on d.id = i.device_id
where i.t > now() - interval '7 days' and i.paid_usd > i.total / coalesce(i.usd_rate, i.rate) + 100
group by 1, 2 order by 1, 2;
\echo '== Shift end reports of the last 3 days =='
select s.name as shop, coalesce(d.code, 'all') as till, c.shift_no, to_char(c.from_at at time zone :'tz', 'DD Mon HH24:MI') as from_at,
  to_char(c.to_at at time zone :'tz', 'DD Mon HH24:MI') as to_at, c.slip->>'n' as invoices, round((c.slip->>'value_usd')::numeric, 2) as value_usd,
  c.slip->>'collected_usd' as collected_usd, c.slip->>'collected_cdf' as collected_cdf, c.closed_by_name
from shift_closes c join shops s on s.id = c.shop_id left join devices d on d.id = c.device_id
where c.to_at > now() - interval '3 days' order by c.to_at;
\echo '== Sales that reached the server more than 10 minutes after they were made (offline tills), last 3 days =='
select s.name as shop, d.code as till, count(*) n, to_char(min(i.t) at time zone :'tz', 'DD Mon HH24:MI') first_sold,
  to_char(max(i.received_at) at time zone :'tz', 'DD Mon HH24:MI') last_synced
from invoices i join shops s on s.id = i.shop_id join devices d on d.id = i.device_id
where i.t > now() - interval '3 days' and i.received_at > i.t + interval '10 minutes' group by 1, 2 order by 1, 2;
\echo '== Super mart GB: sales by till and period (by the time of sale, Kinshasa) =='
select coalesce(d.code, 'ALL') as till, p.label as period, count(i.id) as invoices, coalesce(sum(i.total), 0) as value_cdf,
  round(coalesce(sum(i.total / coalesce(i.usd_rate, i.rate)), 0), 2) as value_usd
from (values ('a 29 Nov 22:27 -> 23:56', timestamp '2026-11-29 22:27', timestamp '2026-11-29 23:56'),
             ('b 29 Nov 23:56 -> 30 Nov 00:00', timestamp '2026-11-29 23:56', timestamp '2026-11-30 00:00'),
             ('c 30 Nov 00:00 -> 16:17', timestamp '2026-11-30 00:00', timestamp '2026-11-30 16:17'),
             ('d 30 Nov 16:17 -> 16:20', timestamp '2026-11-30 16:17', timestamp '2026-11-30 16:20'),
             ('e 30 Nov 16:20 -> 23:59', timestamp '2026-11-30 16:20', timestamp '2026-12-01 00:00')) p(label, f, t)
join shops s on s.name = 'Super mart GB'
join invoices i on i.shop_id = s.id and i.t >= (p.f at time zone :'tz') and i.t < (p.t at time zone :'tz')
left join devices d on d.id = i.device_id
group by grouping sets ((d.code, p.label), (p.label)) order by 1, 2;
\echo '== Super mart GB: each sale from 29 Nov 22:27 to 30 Nov 00:30 =='
select i.no, d.code as till, i.cashier_name, to_char(i.t at time zone :'tz', 'DD Mon HH24:MI:SS') as sold_at,
  to_char(i.received_at at time zone :'tz', 'DD Mon HH24:MI:SS') as synced_at, i.total, round(i.total / coalesce(i.usd_rate, i.rate), 2) as usd, i.paid_usd
from invoices i join shops s on s.id = i.shop_id and s.name = 'Super mart GB' join devices d on d.id = i.device_id
where i.t >= (timestamp '2026-11-29 22:27' at time zone :'tz') and i.t < (timestamp '2026-11-30 00:30' at time zone :'tz') order by i.t;
rollback;
