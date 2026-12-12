-- QuickSales: stock transfers between shops, approved by the shop that gets them.
-- - A new switch in Settings, "shop_transfers" (Stock group). With it on, a Shop Admin making a return chooses where the
--   goods go: back (to the central store or the Admin, as before) or to another shop. A transfer gets its own number,
--   TRF-0001, and waits for the other shop's Shop Admin to accept or reject it.
-- - The goods leave the sending shop at once (goods in transit, as a return). Accepted: they go into the other shop's
--   stock. Rejected, or cancelled by the sending shop or the Admin while it waits: they go back into the sending shop.
-- - The Admin sees transfers under Returns; the Admin and the warehouse cannot decide or receive them.
-- - The Shop Admin of the receiving shop can see the transfers sent to that shop.
-- Already running QuickSales? Run this file once, after 20270106000001_cdf_commas.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'fc' and pg_get_functiondef(oid) not like '%replace(%') then
    raise exception 'Run supabase/migrations/20270106000001_cdf_commas.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- a return goes back; a transfer goes to another shop (to_shop_id) and waits for that shop to accept it
alter table public.shop_returns add column if not exists kind text not null default 'return';
alter table public.shop_returns drop constraint if exists shop_returns_kind_check;
alter table public.shop_returns add constraint shop_returns_kind_check check (kind in ('return','transfer'));
-- a transfer the other shop rejected (status cancelled, the goods back in the sending shop)
alter table public.shop_returns add column if not exists rejected_at timestamptz;
alter table public.shop_returns add column if not exists rejected_by_name text;
create sequence if not exists public.transfer_seq;
revoke all on sequence public.transfer_seq from anon, authenticated;

-- a Shop Admin sees the returns of the shop, and the transfers sent to it
drop policy if exists r on public.shop_returns; create policy r on public.shop_returns for select to authenticated
  using (app.my_role() in ('admin','whop') or (app.my_role() = 'shopadmin' and (shop_id = app.my_shop() or (kind = 'transfer' and to_shop_id = app.my_shop()))));

-- the Settings switch
create or replace function public.save_settings(p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); r numeric := app.num(p->>'rate'); v numeric := app.num(p->>'vat'); old numeric; c jsonb := '{}'; k text;
  br numeric := app.num(p->>'book_rate'); old_br numeric;
  fe jsonb := '{}'; cur jsonb;
  fb numeric := app.num(p->>'fx_buy_rate'); fs numeric := app.num(p->>'fx_sell_rate'); old_fb numeric; old_fs numeric;
  lm int; old_lm int;
begin
  if r is null or r <= 0 then raise exception 'Enter a valid exchange rate'; end if;
  if v is null or v < 0 or v > 30 then raise exception 'VAT must be between 0 and 30'; end if;
  if br is not null and br <= 0 then raise exception 'Enter a valid internal rate'; end if;
  foreach k in array array['name','address','phone','email','rccm','idnat','nif','footer'] loop
    c := c || jsonb_build_object(k, left(btrim(coalesce(p->'company'->>k, '')), case when k = 'footer' then 100 else 80 end));
  end loop;
  select rate, book_rate, coalesce(features, '{}'::jsonb), fx_buy_rate, fx_sell_rate, lock_minutes into old, old_br, cur, old_fb, old_fs, old_lm from settings where id = 1 for update;
  -- the screen lock: minutes without activity, 0 for never. An older app that does not send it keeps it as it is
  if coalesce(p->>'lock_minutes', '') !~ '^\d{1,4}$' then lm := old_lm; else lm := (p->>'lock_minutes')::int; end if;
  if lm not in (0, 15, 30, 60, 120, 240) then raise exception 'Choose the screen lock time from the list'; end if;
  -- the rates of money changed at the counter: an older app that does not send them keeps them as they are
  fb := coalesce(fb, old_fb); fs := coalesce(fs, old_fs);
  if fb is not null and fb <= 0 or fs is not null and fs <= 0 then raise exception 'Enter valid buying and selling rates for dollars'; end if;
  if fb > fs then raise exception 'The buying rate for dollars (%) cannot be above the selling rate (%)', trim_scale(fb), trim_scale(fs); end if;
  -- a switch the app did not send keeps the value it has. Turning one off still works, because the app sends it as
  -- false; but an app that knows nothing about a switch can no longer turn it off by saving the page.
  foreach k in array array['customer_optional','barcode','till_sells','cash_change','usd_pay','one_copy','no_warehouse','vendeurs','money_exchange','cash_promo','till_passcode','till_passcode_disc','bill_on_receive','stock_only','credit_edit','price_on_receive','shop_transfers'] loop
    fe := fe || jsonb_build_object(k, coalesce((p->'features'->>k)::boolean, coalesce((cur->>k)::boolean, false)));
  end loop;
  -- "discounts only" means nothing without the Till passcode
  if not (fe->>'till_passcode')::boolean then fe := fe || '{"till_passcode_disc": false}'; end if;
  br := coalesce(br, old_br);   -- an older app that does not send the internal rate keeps it as it is
  update settings set rate = r, book_rate = br, vat = v, company = c, features = fe, fx_buy_rate = fb, fx_sell_rate = fs, lock_minutes = lm, updated_at = now() where id = 1;
  if old_fb is distinct from fb or old_fs is distinct from fs then
    perform app.log(u, format('Money exchange rates changed: buying %s to %s, selling %s to %s', trim_scale(old_fb), trim_scale(fb), trim_scale(old_fs), trim_scale(fs)));
  end if;
  if old_lm is distinct from lm then
    perform app.log(u, format('Screen lock changed: %s to %s', case when old_lm = 0 then 'never' else old_lm || ' minutes' end, case when lm = 0 then 'never' else lm || ' minutes' end));
  end if;
  if old <> r then perform app.log(u, format('Sales rate changed %s to %s', old, r)); end if;
  if old_br <> br then perform app.log(u, format('Internal rate changed %s to %s', old_br, br)); end if;
  if old = r and old_br = br then perform app.log(u, 'Settings updated'); end if;
end $$;

-- ---------- the Shop Admin sends goods back, or (switch on) to another shop ----------
-- p: {reason, lines: [{product_id, qty}], to_shop_id (a transfer; empty: a return)}
create or replace function public.create_return(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); rid uuid; rno text; short text; v numeric; reason text := btrim(coalesce(p->>'reason',''));
  sh public.shops; from_shop text; tr boolean := coalesce(p->>'to_shop_id', '') <> '';
begin
  if length(reason) < 4 then raise exception 'Write why the goods go %', case when tr then 'to the other shop' else 'back' end; end if;
  if not exists (select 1 from app.lines(p->'lines')) then raise exception 'Enter a quantity for at least one item'; end if;
  if tr then
    if not app.feature('shop_transfers') then raise exception 'Transfers between shops are not turned on in Settings'; end if;
    select * into sh from shops where id = (p->>'to_shop_id')::uuid and active;
    if not found then raise exception 'Choose the shop'; end if;
    if sh.id = u.shop_id then raise exception 'Choose another shop'; end if;
  end if;
  select string_agg(pr.name || ' (' || coalesce(st.qty,0) || ' in shop)', ', ') into short from app.lines(p->'lines') l join products pr on pr.id = l.product_id
    left join shop_stock st on st.shop_id = u.shop_id and st.product_id = l.product_id where coalesce(st.qty, 0) < l.qty;
  if short is not null then raise exception 'The shop does not have that many: %', short; end if;
  select name into from_shop from shops where id = u.shop_id;
  if tr then rno := 'TRF-' || lpad(nextval('transfer_seq')::text, 4, '0');
  else rno := 'RET-' || lpad(nextval('return_seq')::text, 4, '0'); end if;
  insert into shop_returns (no, shop_id, reason, created_by_name, kind, to_shop_id)
    values (rno, u.shop_id, reason, u.name, case when tr then 'transfer' else 'return' end, sh.id) returning id into rid;
  insert into return_items (return_id, product_id, qty, cost_usd)
    select rid, l.product_id, l.qty, coalesce(c.cost_usd, 0) from app.lines(p->'lines') l left join product_costs c on c.product_id = l.product_id;
  update shop_stock s set qty = s.qty - l.qty from app.lines(p->'lines') l where s.shop_id = u.shop_id and s.product_id = l.product_id;
  select sum(qty * cost_usd) into v from return_items where return_id = rid;
  perform app.post('return', current_date, case when tr then rno || ' sent by ' || from_shop || ' to ' || sh.name || ': ' || reason else rno || ' sent back by ' || from_shop || ': ' || reason end,
    rno, 'return_out', rid,
    jsonb_build_array(jsonb_build_object('code', 'TRANSIT', 'side', 'Dr', 'amount', round(v, 2)),
                      jsonb_build_object('account', app.shop_acc('INV_SHOP', u.shop_id), 'side', 'Cr', 'amount', round(v, 2))), u.name);
  if tr then perform app.log(u, format('Transfer %s sent to %s, waiting for them to accept it: %s', rno, sh.name, reason));
  else perform app.log(u, format('Return %s sent back: %s', rno, reason)); end if;
  return jsonb_build_object('id', rid, 'no', rno);
end $$;

-- the Shop Admin of the shop it was sent to accepts a transfer: the goods go into that shop's stock
create or replace function public.accept_transfer(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); x public.shop_returns; from_shop text; to_shop text; n numeric; v numeric;
begin
  select * into x from shop_returns where id = p_id and kind = 'transfer' and to_shop_id = u.shop_id for update;
  if not found then raise exception 'Transfer not found'; end if;
  if x.status <> 'pending' then raise exception 'Transfer % was already %', x.no, case when x.status = 'received' then 'accepted' when x.rejected_at is not null then 'rejected' else 'cancelled' end; end if;
  select name into from_shop from shops where id = x.shop_id;
  select name into to_shop from shops where id = x.to_shop_id;
  update return_items set received_qty = qty where return_id = x.id;
  insert into shop_stock (shop_id, product_id, qty)
    select x.to_shop_id, i.product_id, i.qty from return_items i where i.return_id = x.id
    on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
  update shop_returns set status = 'received', received_at = now(), received_by_name = u.name, outcome = 'shop' where id = x.id;
  select sum(qty), sum(qty * cost_usd) into n, v from return_items where return_id = x.id;
  perform app.post('return', current_date, left(format('%s from %s accepted by %s', x.no, from_shop, to_shop), 200), x.no, 'return_in', x.id,
    jsonb_build_array(jsonb_build_object('account', app.shop_acc('INV_SHOP', x.to_shop_id), 'side', 'Dr', 'amount', round(v, 2)),
                      jsonb_build_object('code', 'TRANSIT', 'side', 'Cr', 'amount', round(v, 2))), u.name);
  perform app.log(u, format('Transfer %s from %s accepted: %s units into %s', x.no, from_shop, trim_scale(n), to_shop));
  return jsonb_build_object('no', x.no, 'units', n);
end $$;

-- ... or rejects it: the goods go back into the shop that sent them
create or replace function public.reject_transfer(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); x public.shop_returns; from_shop text; note text := left(btrim(coalesce(p_reason, '')), 120);
begin
  select * into x from shop_returns where id = p_id and kind = 'transfer' and to_shop_id = u.shop_id for update;
  if not found then raise exception 'Transfer not found'; end if;
  if x.status <> 'pending' then raise exception 'Transfer % was already %', x.no, case when x.status = 'received' then 'accepted' when x.rejected_at is not null then 'rejected' else 'cancelled' end; end if;
  select name into from_shop from shops where id = x.shop_id;
  insert into shop_stock (shop_id, product_id, qty)
    select x.shop_id, i.product_id, i.qty from return_items i where i.return_id = x.id
    on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
  update shop_returns set status = 'cancelled', rejected_at = now(), rejected_by_name = u.name, received_note = nullif(note, '') where id = x.id;
  update vouchers set status = 'cancelled', cancel_reason = left('Transfer rejected' || coalesce(': ' || nullif(note, ''), ''), 200)
    where source_type = 'return_out' and source_id = x.id and status = 'posted';
  perform app.log(u, format('Transfer %s from %s rejected; the goods went back to %s%s', x.no, from_shop, from_shop, coalesce(': ' || nullif(note, ''), '')));
end $$;

-- the sending shop (or the Admin) cancels a return or a transfer while it waits
create or replace function public.cancel_return(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','admin'); x public.shop_returns; what text;
begin
  select * into x from shop_returns where id = p_id and (u.role = 'admin' or shop_id = u.shop_id) for update;
  if not found then raise exception 'Return not found'; end if;
  what := case when x.kind = 'transfer' then 'Transfer' else 'Return' end;
  if x.status <> 'pending' then raise exception '% % was already %', what, x.no, case when x.status = 'received' and x.kind = 'transfer' then 'accepted' when x.rejected_at is not null then 'rejected' else x.status end; end if;
  if length(btrim(coalesce(p_reason,''))) < 4 then raise exception 'Write a short reason'; end if;
  insert into shop_stock (shop_id, product_id, qty)
    select x.shop_id, i.product_id, i.qty from return_items i where i.return_id = x.id
    on conflict (shop_id, product_id) do update set qty = shop_stock.qty + excluded.qty;
  update shop_returns set status = 'cancelled', received_note = btrim(p_reason) where id = p_id;
  update vouchers set status = 'cancelled', cancel_reason = what || ' cancelled: ' || btrim(p_reason) where source_type = 'return_out' and source_id = p_id and status = 'posted';
  perform app.log(u, format('%s %s cancelled: %s', what, x.no, btrim(p_reason)));
end $$;

-- the Admin decides, and the warehouse receives, returns only (a transfer is for the other shop)
create or replace function public.decide_return(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); x public.shop_returns; dest text := coalesce(p->>'outcome', ''); note text := btrim(coalesce(p->>'note',''));
  sent int; got int; vgot numeric; vshort numeric; bad text; from_shop text; sup public.suppliers; sh public.shops; rid uuid; rno text; what text;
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
  if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p->'lines') = 'array' then p->'lines' else '[]' end) e
             where coalesce(e->>'qty','') !~ '^\d{1,7}$') then
    raise exception 'Quantities must be whole numbers';
  end if;
  update return_items i set received_qty = coalesce((select (e->>'qty')::int from jsonb_array_elements(case when jsonb_typeof(p->'lines') = 'array' then p->'lines' else '[]' end) e
      where (e->>'product_id')::uuid = i.product_id limit 1), i.qty)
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
  perform app.log(u, format('Return %s from %s: %s of %s units %s%s', x.no, from_shop, got, sent, what, coalesce(', ' || nullif(note, ''), '')));
  return jsonb_build_object('sent', sent, 'received', got, 'supplier_return', rno);
end $$;

create or replace function public.receive_return(p_id uuid, p_lines jsonb, p_note text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','whop'); x public.shop_returns; sent int; got int; vgot numeric; vshort numeric; bad text; note text := btrim(coalesce(p_note,''));
begin
  select * into x from shop_returns where id = p_id for update;
  if not found then raise exception 'Return not found'; end if;
  if x.status <> 'pending' then raise exception 'Return % was already %', x.no, x.status; end if;
  if x.kind = 'transfer' then raise exception '% is a transfer between shops: % accepts or rejects it', x.no, (select name from shops where id = x.to_shop_id); end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_lines,'[]')) e where coalesce(e->>'qty','') !~ '^\d{1,7}$') then raise exception 'Quantities must be whole numbers'; end if;
  update return_items i set received_qty = coalesce((select (e->>'qty')::int from jsonb_array_elements(p_lines) e where (e->>'product_id')::uuid = i.product_id), i.qty)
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
  perform app.log(u, format('Return %s received: %s of %s units%s', x.no, got, sent, coalesce(', ' || nullif(note, ''), '')));
  return jsonb_build_object('sent', sent, 'received', got);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.save_settings(jsonb) to authenticated;
grant execute on function public.accept_transfer(uuid), public.reject_transfer(uuid, text) to authenticated;
