-- QuickSales: returns and transfers from the shops with decimal quantities (QS-0001).
-- - New return (the Shop Admin's Returns tab), and counting what came back (Receive return, the Admin's decision), take
--   quantities with up to 3 decimals: kg of items sold by weight (0.5 kg), pcs counted by weight, and cartons that make
--   whole pcs (the app refuses 1.3 ctn of 12). Before, the app dropped the decimals and the server refused them.
-- - return_items (qty, received_qty) keep decimals. Every quantity already stored stays as it is. Stock requests stay in
--   whole numbers.
-- Already running QuickSales? Run this file once, after 20270122000001_loyalty_find_by_phone.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'loyalty_card' and pg_get_functiondef(oid) like '%type the card number%') then
    raise exception 'Run supabase/migrations/20270122000001_loyalty_find_by_phone.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

alter table public.return_items alter column qty type numeric, alter column received_qty type numeric;

-- the quantities counted on arrival: each 0 or more with at most 3 decimals; an item left out counts as all of it
create or replace function app.return_counts(p jsonb) returns table (product_id uuid, qty numeric)
language plpgsql immutable as $$
begin
  if p is null or jsonb_typeof(p) <> 'array' then return; end if;
  if exists (select 1 from jsonb_array_elements(p) e where coalesce(e->>'qty','') !~ '^\d{1,7}(\.\d{1,3})?$') then
    raise exception 'Quantities must be numbers with at most 3 decimals';
  end if;
  return query select distinct on ((e->>'product_id')::uuid) (e->>'product_id')::uuid, (e->>'qty')::numeric from jsonb_array_elements(p) e;
end $$;

create or replace function public.create_return(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); rid uuid; rno text; short text; v numeric; reason text := btrim(coalesce(p->>'reason',''));
  sh public.shops; from_shop text; ord text; tr boolean := coalesce(p->>'to_shop_id', '') <> '';
begin
  if length(reason) < 4 then raise exception 'Write why the goods go %', case when tr then 'to the other shop' else 'back' end; end if;
  if not exists (select 1 from app.qlines(p->'lines')) then raise exception 'Enter a quantity for at least one item'; end if;
  if tr then
    if not app.feature('shop_transfers') then raise exception 'Transfers between shops are not turned on in Settings'; end if;
    select * into sh from shops where id = (p->>'to_shop_id')::uuid and active;
    if not found then raise exception 'Choose the shop'; end if;
    if sh.id = u.shop_id then raise exception 'Choose another shop'; end if;
  end if;
  select string_agg(pr.name || ' (' || trim_scale(coalesce(st.qty,0)::numeric) || ' in shop)', ', ') into short from app.qlines(p->'lines') l join products pr on pr.id = l.product_id
    left join shop_stock st on st.shop_id = u.shop_id and st.product_id = l.product_id where coalesce(st.qty, 0) < l.qty;
  -- a return sends back only what the shop has; a transfer to another shop can go beyond it, on order: the stock goes below 0
  if short is not null and not tr then raise exception 'The shop does not have that many: %', short; end if;
  if tr then
    select string_agg(pr.name || ' ' || '(' || trim_scale((l.qty - greatest(coalesce(st.qty, 0), 0))::numeric) || ')', ', ') into ord from app.qlines(p->'lines') l join products pr on pr.id = l.product_id
      left join shop_stock st on st.shop_id = u.shop_id and st.product_id = l.product_id where coalesce(st.qty, 0) < l.qty;
    insert into shop_stock (shop_id, product_id, qty) select u.shop_id, l.product_id, 0 from app.qlines(p->'lines') l on conflict (shop_id, product_id) do nothing;
  end if;
  select name into from_shop from shops where id = u.shop_id;
  if tr then rno := 'TRF-' || lpad(nextval('transfer_seq')::text, 4, '0');
  else rno := 'RET-' || lpad(nextval('return_seq')::text, 4, '0'); end if;
  insert into shop_returns (no, shop_id, reason, created_by_name, kind, to_shop_id)
    values (rno, u.shop_id, reason, u.name, case when tr then 'transfer' else 'return' end, sh.id) returning id into rid;
  insert into return_items (return_id, product_id, qty, cost_usd)
    select rid, l.product_id, l.qty, coalesce(c.cost_usd, 0) from app.qlines(p->'lines') l left join product_costs c on c.product_id = l.product_id;
  update shop_stock s set qty = s.qty - l.qty from app.qlines(p->'lines') l where s.shop_id = u.shop_id and s.product_id = l.product_id;
  select sum(qty * cost_usd) into v from return_items where return_id = rid;
  perform app.post('return', current_date, case when tr then rno || ' sent by ' || from_shop || ' to ' || sh.name || ': ' || reason else rno || ' sent back by ' || from_shop || ': ' || reason end,
    rno, 'return_out', rid,
    jsonb_build_array(jsonb_build_object('code', 'TRANSIT', 'side', 'Dr', 'amount', round(v, 2)),
                      jsonb_build_object('account', app.shop_acc('INV_SHOP', u.shop_id), 'side', 'Cr', 'amount', round(v, 2))), u.name);
  if tr then perform app.log(u, format('Transfer %s sent to %s, waiting for them to accept it: %s%s', rno, sh.name, reason, coalesce('. On order (beyond the shop stock): ' || ord, '')));
  else perform app.log(u, format('Return %s sent back: %s', rno, reason)); end if;
  return jsonb_build_object('id', rid, 'no', rno);
end $$;

-- the Admin decides, and the warehouse receives, returns only (a transfer is for the other shop)
create or replace function public.decide_return(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); x public.shop_returns; dest text := coalesce(p->>'outcome', ''); note text := btrim(coalesce(p->>'note',''));
  sent numeric; got numeric; vgot numeric; vshort numeric; bad text; from_shop text; sup public.suppliers; sh public.shops; rid uuid; rno text; what text;
begin
  select * into x from shop_returns where id = (p->>'id')::uuid for update;
  if not found then raise exception 'Return not found'; end if;
  if x.status <> 'pending' then raise exception 'Return % was already %', x.no, x.status; end if;
  if x.kind = 'transfer' then raise exception '% is a transfer between shops: % accepts or rejects it', x.no, (select name from shops where id = x.to_shop_id); end if;
  if dest not in ('store','supplier','shop','writeoff') then raise exception 'Choose where the goods go: into the central store, back to the supplier, to another shop, or thrown away'; end if;
  if dest = 'store' and app.feature('no_warehouse') then raise exception 'There is no central store: choose back to the supplier, to another shop, or thrown away'; end if;
  select name into from_shop from shops where id = x.shop_id;
  if dest = 'supplier' then
    select * into sup from suppliers where id = (p->>'supplier_id')::uuid and active;
    if not found then raise exception 'Choose the supplier'; end if;
  elsif dest = 'shop' then
    select * into sh from shops where id = (p->>'shop_id')::uuid and active;
    if not found then raise exception 'Choose the shop'; end if;
    if sh.id = x.shop_id then raise exception 'The goods came from %; choose another shop, or cancel the return to put them back', sh.name; end if;
  end if;

  -- what came back
  update return_items i set received_qty = coalesce((select c.qty from app.return_counts(p->'lines') c where c.product_id = i.product_id), i.qty)
    where i.return_id = x.id;
  select string_agg(pr.name, ', ') into bad from return_items i join products pr on pr.id = i.product_id where i.return_id = x.id and i.received_qty > i.qty;
  if bad is not null then raise exception 'You cannot receive more than was sent: %', bad; end if;
  select sum(qty), sum(received_qty), sum(received_qty * cost_usd), sum((qty - received_qty) * cost_usd) into sent, got, vgot, vshort from return_items where return_id = x.id;
  if got < sent and length(note) < 4 then raise exception 'Some items came back short. Write a short note saying what happened'; end if;
  if got = 0 and dest <> 'writeoff' then raise exception 'Nothing came back: enter what came back, or choose thrown away'; end if;

  if dest = 'supplier' then
    rno := 'RTS-' || lpad(nextval('supplier_return_seq')::text, 4, '0');
    insert into supplier_returns (no, supplier_id, kind, reason, note, created_by_name, from_return_id)
      values (rno, sup.id, 'return', left(x.reason, 60), left(format('From %s, %s', x.no, from_shop) || coalesce(', ' || nullif(note, ''), ''), 160), u.name, x.id)
      returning id into rid;
    insert into supplier_return_items (return_id, product_id, qty, cost_usd)
      select rid, i.product_id, i.received_qty, i.cost_usd from return_items i where i.return_id = x.id and i.received_qty > 0;
    update supplier_returns set value_usd = v.v, amount_usd = v.v
      from (select round(coalesce(sum(qty * cost_usd), 0), 2) v from supplier_return_items where return_id = rid) v where id = rid;
    perform app.post_supplier_return(rid, u.name);
    what := format('back to %s as %s', sup.name, rno);
  elsif dest = 'store' then
    update products pr set wh_qty = pr.wh_qty + i.received_qty, updated_at = now() from return_items i where i.return_id = x.id and pr.id = i.product_id and i.received_qty > 0;
    what := 'into the central store';
  elsif dest = 'shop' then
    insert into shop_stock (shop_id, product_id, qty)
      select sh.id, i.product_id, i.received_qty from return_items i where i.return_id = x.id and i.received_qty > 0
      on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
    what := 'into ' || sh.name;
  else
    what := 'thrown away';
  end if;

  update shop_returns set status = 'received', received_at = now(), received_by_name = u.name, received_note = nullif(note, ''),
    outcome = dest, to_shop_id = sh.id, supplier_return_id = rid where id = x.id;
  -- goods in transit cleared: the other shop's stock, or a loss; a return to supplier clears them with its debit note
  perform app.post('return', current_date, left(format('%s from %s: %s%s', x.no, from_shop, what, coalesce(', ' || nullif(note, ''), '')), 200), x.no, 'return_in', x.id,
    jsonb_build_array(
      jsonb_build_object('account', case when dest = 'shop' then app.shop_acc('INV_SHOP', sh.id) end, 'code', case when dest = 'writeoff' then 'STOCK_ADJ' when dest = 'store' then 'INV_STORE' end,
        'side', 'Dr', 'amount', case when dest = 'supplier' then 0 else round(vgot, 2) end, 'memo', case when dest = 'writeoff' then 'Thrown away, return ' || x.no end),
      jsonb_build_object('code', 'STOCK_ADJ', 'side', 'Dr', 'amount', round(vshort, 2), 'memo', 'Short on return ' || x.no),
      jsonb_build_object('code', 'TRANSIT', 'side', 'Cr', 'amount', case when dest = 'supplier' then 0 else round(vgot, 2) end + round(vshort, 2))), u.name);
  perform app.log(u, format('Return %s from %s: %s of %s units %s%s', x.no, from_shop, trim_scale(got), trim_scale(sent), what, coalesce(', ' || nullif(note, ''), '')));
  return jsonb_build_object('sent', sent, 'received', got, 'supplier_return', rno);
end $$;

create or replace function public.receive_return(p_id uuid, p_lines jsonb, p_note text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','whop'); x public.shop_returns; sent numeric; got numeric; vgot numeric; vshort numeric; bad text; note text := btrim(coalesce(p_note,''));
begin
  select * into x from shop_returns where id = p_id for update;
  if not found then raise exception 'Return not found'; end if;
  if x.status <> 'pending' then raise exception 'Return % was already %', x.no, x.status; end if;
  if x.kind = 'transfer' then raise exception '% is a transfer between shops: % accepts or rejects it', x.no, (select name from shops where id = x.to_shop_id); end if;
  update return_items i set received_qty = coalesce((select c.qty from app.return_counts(coalesce(p_lines, '[]')) c where c.product_id = i.product_id), i.qty)
    where i.return_id = p_id;
  select string_agg(pr.name, ', ') into bad from return_items i join products pr on pr.id = i.product_id where i.return_id = p_id and i.received_qty > i.qty;
  if bad is not null then raise exception 'You cannot receive more than was sent: %', bad; end if;
  select sum(qty), sum(received_qty), sum(received_qty * cost_usd), sum((qty - received_qty) * cost_usd) into sent, got, vgot, vshort from return_items where return_id = p_id;
  if got < sent and length(note) < 4 then raise exception 'Some items arrived short. Write a short note saying what happened'; end if;
  update products pr set wh_qty = pr.wh_qty + i.received_qty, updated_at = now() from return_items i where i.return_id = p_id and pr.id = i.product_id;
  update shop_returns set status = 'received', received_at = now(), received_by_name = u.name, received_note = nullif(note, ''), outcome = 'store' where id = p_id;
  perform app.post('return', current_date, x.no || ' received in the central store' || coalesce(', ' || nullif(note, ''), ''), x.no, 'return_in', p_id,
    jsonb_build_array(jsonb_build_object('code', 'INV_STORE', 'side', 'Dr', 'amount', round(vgot, 2)),
                      jsonb_build_object('code', 'STOCK_ADJ', 'side', 'Dr', 'amount', round(vshort, 2), 'memo', 'Short on return ' || x.no),
                      jsonb_build_object('code', 'TRANSIT', 'side', 'Cr', 'amount', round(vgot, 2) + round(vshort, 2))), u.name);
  perform app.log(u, format('Return %s received: %s of %s units%s', x.no, trim_scale(got), trim_scale(sent), coalesce(', ' || nullif(note, ''), '')));
  return jsonb_build_object('sent', sent, 'received', got);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.create_return(jsonb), public.decide_return(jsonb), public.receive_return(uuid, jsonb, text) to authenticated;
