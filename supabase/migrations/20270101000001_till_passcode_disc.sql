-- QuickSales: the Till passcode can be asked for discounts only.
-- - Settings → Options → Selling → Till passcode: Off / Discounts only / Discounts and taking items off.
--   "Discounts only" (features.till_passcode_disc, off by default) keeps the passcode for a till operator's discount, and
--   lets them remove an item, lower a quantity, clear a sale or delete a parked sale freely. Installations that use the
--   Till passcode today keep it for everything until the Admin chooses otherwise.
-- - save_settings keeps the new switch.
-- Already running QuickSales? Run this file once, after 20261231000001_vendeur_paid_on.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'vendeur_payments' and column_name = 'entered_at') then
    raise exception 'Run supabase/migrations/20261231000001_vendeur_paid_on.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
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
  foreach k in array array['customer_optional','barcode','till_sells','cash_change','usd_pay','one_copy','no_warehouse','vendeurs','money_exchange','cash_promo','till_passcode','till_passcode_disc','bill_on_receive','stock_only','credit_edit','price_on_receive'] loop
    fe := fe || jsonb_build_object(k, coalesce((p->'features'->>k)::boolean, coalesce((cur->>k)::boolean, false)));
  end loop;
  -- "discounts only" means nothing without the Till passcode
  if not (fe->>'till_passcode')::boolean then fe := fe || '{"till_passcode_disc": false}'; end if;
  br := coalesce(br, old_br);   -- an older app that does not send the internal rate keeps it as it is
  update settings set rate = r, book_rate = br, vat = v, company = c, features = fe, fx_buy_rate = fb, fx_sell_rate = fs, updated_at = now() where id = 1;
  if old_fb is distinct from fb or old_fs is distinct from fs then
    perform app.log(u, format('Money exchange rates changed: buying %s to %s, selling %s to %s', trim_scale(old_fb), trim_scale(fb), trim_scale(old_fs), trim_scale(fs)));
  end if;
  if old <> r then perform app.log(u, format('Sales rate changed %s to %s', old, r)); end if;
  if old_br <> br then perform app.log(u, format('Internal rate changed %s to %s', old_br, br)); end if;
  if old = r and old_br = br then perform app.log(u, 'Settings updated'); end if;
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.save_settings(jsonb) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
