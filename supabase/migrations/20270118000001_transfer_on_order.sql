-- QuickSales: a Shop Admin can send another shop more than the shop holds, on order.
-- - In a transfer between shops, an item can be sent beyond the sending shop's stock. Its stock goes below 0 and
--   shows as "on order" (e.g. 3 on order) until goods come in. A return (sent back) still stops at what the shop has.
-- - The activity log says what went on order. Rejected or cancelled, the goods go back and the stock is as before.
-- Already running QuickSales? Run this file once, after 20270117000001_loyalty_reward_pct.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.columns where table_name = 'loyalty_ranges' and column_name = 'reward_pct') then
    raise exception 'Run supabase/migrations/20270117000001_loyalty_reward_pct.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

create or replace function public.create_return(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); rid uuid; rno text; short text; v numeric; reason text := btrim(coalesce(p->>'reason',''));
  sh public.shops; from_shop text; ord text; tr boolean := coalesce(p->>'to_shop_id', '') <> '';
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
  -- a return sends back only what the shop has; a transfer to another shop can go beyond it, on order: the stock goes below 0
  if short is not null and not tr then raise exception 'The shop does not have that many: %', short; end if;
  if tr then
    select string_agg(pr.name || ' ' || '(' || trim_scale((l.qty - greatest(coalesce(st.qty, 0), 0))::numeric) || ')', ', ') into ord from app.lines(p->'lines') l join products pr on pr.id = l.product_id
      left join shop_stock st on st.shop_id = u.shop_id and st.product_id = l.product_id where coalesce(st.qty, 0) < l.qty;
    insert into shop_stock (shop_id, product_id, qty) select u.shop_id, l.product_id, 0 from app.lines(p->'lines') l on conflict (shop_id, product_id) do nothing;
  end if;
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
  if tr then perform app.log(u, format('Transfer %s sent to %s, waiting for them to accept it: %s%s', rno, sh.name, reason, coalesce('. On order (beyond the shop stock): ' || ord, '')));
  else perform app.log(u, format('Return %s sent back: %s', rno, reason)); end if;
  return jsonb_build_object('id', rid, 'no', rno);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
grant execute on function public.create_return(jsonb) to authenticated;
