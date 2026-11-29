-- QuickSales: the Till passcode for removing items, optional; passcodes up to 15 digits; tills with names.
-- - A switch in Settings → Options → Selling, "Till passcode": with it on, a till operator needs the Till passcode the
--   Admin gives them (Users, the shield on their row; it was the Discount passcode) for a discount, and now also to
--   remove an item from a sale, lower a quantity or clear the sale. The passcode can be typed or scanned from a
--   barcode. With it off, till operators do these freely. Installations where a till operator already has a passcode
--   start with it on (their discounts stay protected); the others start with it off.
-- - Every passcode is 4 to 15 digits (was 12), so one printed as a barcode can be scanned.
-- - A till can be given a name (Reports → Shift end report): the report and the printed slip show it instead of T1.
-- Already running QuickSales? Run this file once, after 20261209000001_faster.sql. It changes no amounts.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_indexes where indexname = 'invoice_items_product') then
    raise exception 'Run supabase/migrations/20261209000001_faster.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- the switch, on where a till operator already has a passcode (once: saving Settings keeps it as the Admin sets it);
-- elsewhere it is not there, which is off
update public.settings set features = coalesce(features, '{}'::jsonb) || '{"till_passcode": true}'::jsonb
  where id = 1 and not coalesce(features, '{}'::jsonb) ? 'till_passcode' and exists (select 1 from public.shop_passcodes where kind = 'discount');

-- a till's name, given by the Admin or its Shop Admin
alter table public.devices add column if not exists name text check (name is null or length(name) between 1 and 30);

-- the Admin sets a passcode: 4 to 15 digits
create or replace function public.set_passcode(p_user uuid, p_kind text, p_code text) returns void
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare u public.profiles := app.req('admin'); t public.profiles; c text := btrim(coalesce(p_code, ''));
  what text := case p_kind when 'invoices' then 'Invoices' when 'day_end' then 'Shift end report' when 'discount' then 'Till' end;
begin
  if what is null then raise exception 'Unknown passcode'; end if;
  select * into t from profiles where id = p_user;
  if p_kind = 'discount' then
    if t.id is null or t.role <> 'till' then raise exception 'The Till passcode is for Till Operator logins'; end if;
  elsif t.id is null or t.role <> 'shopadmin' then raise exception 'Passcodes are for Shop Admin logins'; end if;
  if c = '' then
    delete from shop_passcodes where user_id = p_user and kind = p_kind;
    if found then perform app.log(u, format('%s passcode removed for %s', what, t.username)); end if;
    return;
  end if;
  if c !~ '^[0-9]{4,15}$' then raise exception 'A passcode is 4 to 15 digits'; end if;
  insert into shop_passcodes (user_id, kind, hash, set_by_name) values (p_user, p_kind, crypt(c, gen_salt('bf')), u.name)
    on conflict (user_id, kind) do update set hash = excluded.hash, set_at = now(), set_by_name = excluded.set_by_name, fails = 0, blocked_until = null, open_until = null;
  perform app.log(u, format('%s passcode set for %s', what, t.username));
end $$;


-- Settings: the Till passcode switch is kept like the others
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
  foreach k in array array['customer_optional','barcode','till_sells','cash_change','usd_pay','one_copy','no_warehouse','vendeurs','money_exchange','cash_promo','till_passcode'] loop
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


-- a discount from a till operator needs a passcode entry only with the switch on
create or replace function app.use_discount(u public.profiles, p_token text, p_ref uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g public.discount_grants;
begin
  if not app.feature('till_passcode') then return; end if;
  if p_token ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select * into g from discount_grants where token = p_token::uuid and user_id = u.id for update;
  end if;
  if g.token is null or (g.used_for is not null and g.used_for <> p_ref) then
    raise exception 'A discount needs the Till passcode from the Admin';
  end if;
  update discount_grants set used_for = p_ref where token = g.token;
end $$;

-- the till operator removes an item, lowers a quantity or clears a sale: with the switch on, the Till passcode (typed or
-- scanned) is checked, and what was done goes in the activity log. p_what says what, e.g. "removed 2 pcs Shea lotion".
create or replace function public.till_passcode(p_code text, p_what text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare u public.profiles := app.req('till'); err text;
begin
  if not app.feature('till_passcode') then return jsonb_build_object('ok', true); end if;
  err := app.check_passcode(u, 'discount', p_code);
  if err is not null then return jsonb_build_object('ok', false, 'error', err); end if;
  perform app.log(u, left(format('At the till, with the Till passcode: %s', coalesce(nullif(btrim(p_what), ''), 'changed a sale')), 300));
  return jsonb_build_object('ok', true);
end $$;

-- a till's name: the Admin, or the Shop Admin of its shop; empty takes the name away (it shows as T1 again)
create or replace function public.name_till(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','shopadmin'); d public.devices; n text := nullif(btrim(coalesce(p_name, '')), '');
begin
  select * into d from devices where id = p_id and (u.role = 'admin' or shop_id = u.shop_id) for update;
  if not found then raise exception 'Till not found'; end if;
  if length(n) > 30 then raise exception 'A till name is 30 characters at most'; end if;
  update devices set name = n where id = d.id;
  perform app.log(u, format('Till %s of %s named %s', d.code, (select name from shops where id = d.shop_id), coalesce('"' || n || '"', '(no name)')));
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.set_passcode(uuid, text, text), public.save_settings(jsonb), public.till_passcode(text, text), public.name_till(uuid, text) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
