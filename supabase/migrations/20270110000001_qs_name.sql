-- QuickSales: the app is called QS (QuickSales), no longer SIM. The messages the database gives say QS:
-- - "QS is already set up", "This voucher was made by QS from ...", "This ledger is used by QS and cannot be deleted".
-- - The activity log entry made when an installation was set up now reads "QS set up, Admin account created".
-- Already running QuickSales? Run this file once, after 20270109000001_bill_date_moves_receipt.sql. It changes only that log line.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'edit_grn' and pg_get_functiondef(oid) like '%goods received on%') then
    raise exception 'Run supabase/migrations/20270109000001_bill_date_moves_receipt.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

update public.audit_log set action = 'QS set up, Admin account created' where action = 'SIM set up, Admin account created';

create or replace function public.app_setup(p_user uuid, p_username text, p_name text, p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles; s jsonb;
begin
  if exists (select 1 from profiles) then raise exception 'QS is already set up'; end if;
  perform pg_advisory_xact_lock(4242);
  if exists (select 1 from profiles) then raise exception 'QS is already set up'; end if;
  insert into profiles (id, username, name, role, must_change_password) values (p_user, lower(p_username), btrim(p_name), 'admin', false)
  returning * into u;
  update settings set rate = coalesce(app.num(p->>'rate'), rate), book_rate = coalesce(app.num(p->>'book_rate'), app.num(p->>'rate'), book_rate), vat = coalesce(app.num(p->>'vat'), vat),
    company = coalesce(p->'company', '{}'::jsonb), updated_at = now() where id = 1;
  for s in select * from jsonb_array_elements(coalesce(p->'shops','[]'::jsonb)) loop
    insert into shops (code, name, address) values (upper(btrim(s->>'code')), btrim(s->>'name'), btrim(coalesce(s->>'address','')));
  end loop;
  perform app.log(u, 'QS set up, Admin account created');
end $$;

create or replace function public.cancel_voucher(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); v public.vouchers;
begin
  select * into v from vouchers where id = p_id and status = 'posted' for update;
  if not found then raise exception 'Voucher not found'; end if;
  if length(btrim(coalesce(p_reason,''))) < 4 then raise exception 'Write a short reason'; end if;
  if v.source_type = 'supplier_return' then raise exception 'This debit note follows a return to the supplier; cancel it under Goods in, Returns to supplier'; end if;
  if v.type not in ('payment','receipt','contra','journal','debit_note','credit_note','purchase') then
    raise exception 'This voucher was made by QS from % and follows it; correct the source instead', v.source_type;
  end if;
  -- the bill's own claims for goods not received go with it; anything else set against it must be cancelled first
  if v.type = 'purchase' and exists (select 1 from bill_allocations ba join vouchers dv on dv.id = ba.voucher_id where ba.bill_id = p_id and dv.status = 'posted'
       and not exists (select 1 from supplier_returns sr where sr.voucher_id = dv.id and sr.kind = 'short' and sr.bill_id = p_id)) then
    raise exception 'This bill is already (partly) paid or has a return set against it; cancel that first';
  end if;
  if v.type = 'purchase' then
    update vouchers set status = 'cancelled', cancel_reason = 'Bill ' || v.no || ' cancelled'
      where id in (select voucher_id from supplier_returns where bill_id = p_id and kind = 'short' and status <> 'cancelled' and voucher_id is not null);
    delete from bill_allocations where voucher_id in (select voucher_id from supplier_returns where bill_id = p_id and kind = 'short' and voucher_id is not null);
    update supplier_returns set status = 'cancelled', cancel_reason = 'Bill ' || v.no || ' cancelled' where bill_id = p_id and kind = 'short' and status <> 'cancelled';
  end if;
  update vouchers set status = 'cancelled', cancel_reason = btrim(p_reason) where id = p_id;
  delete from bill_allocations where voucher_id = p_id;
  update grns set status = 'awaiting_bill', bill_voucher_id = null where bill_voucher_id = p_id;
  perform app.log(u, format('Voucher %s cancelled: %s', v.no, btrim(p_reason)));
end $$;

create or replace function public.delete_account(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin'); a public.accounts;
begin
  select * into a from accounts where id = p_id;
  if not found then raise exception 'Ledger not found'; end if;
  if a.system or a.supplier_id is not null then raise exception 'This ledger is used by QS and cannot be deleted'; end if;
  if exists (select 1 from voucher_lines where account_id = p_id) then raise exception 'This ledger has entries; make it inactive instead'; end if;
  delete from accounts where id = p_id;
  perform app.log(u, 'Deleted ledger ' || a.name);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
grant execute on function public.cancel_voucher(uuid, text), public.delete_account(uuid) to authenticated;
