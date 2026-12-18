-- QuickSales: at the till, Rewards finds a loyalty card by its number or by the customer's phone number.
-- - The card number is tried first. If no card has that number, the box is read as a phone number: the card whose
--   phone has the same last 9 digits is found (0904045284, +243 904 045 284 and 904045284 are the same phone).
-- - When several cards share that phone, none is picked: the till operator is asked for the card number.
-- Already running QuickSales? Run this file once, after 20270121000001_loyalty_name_on_invoice.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.columns where table_name = 'invoices' and column_name = 'loyalty_name') then
    raise exception 'Run supabase/migrations/20270121000001_loyalty_name_on_invoice.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- a card by its number or its customer's phone, at the till: null when there is none
create or replace function public.loyalty_card(p_no text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','till','admin'); c public.loyalty_cards; n text := app.card_no(p_no);
  d text := regexp_replace(coalesce(p_no, ''), '\D', '', 'g'); k int;
begin
  if not app.feature('loyalty') then raise exception 'Loyalty cards are not turned on in Settings'; end if;
  if n !~ '^[A-Z0-9]{1,15}$' and length(d) not between 9 and 15 then raise exception 'Type a loyalty card number (1 to 15 letters or digits) or the customer''s phone number'; end if;
  select * into c from loyalty_cards where no = n;
  if found then return app.card_json(c); end if;
  if length(d) < 9 then return null; end if;
  select count(*) into k from loyalty_cards where right(regexp_replace(phone, '\D', '', 'g'), 9) = right(d, 9) and length(regexp_replace(phone, '\D', '', 'g')) >= 9;
  if k > 1 then raise exception '% loyalty cards have the phone %: type the card number', k, p_no; end if;
  if k = 0 then return null; end if;
  select * into c from loyalty_cards where right(regexp_replace(phone, '\D', '', 'g'), 9) = right(d, 9) and length(regexp_replace(phone, '\D', '', 'g')) >= 9;
  return app.card_json(c);
end $$;

revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
grant execute on function public.loyalty_card(text) to authenticated;
