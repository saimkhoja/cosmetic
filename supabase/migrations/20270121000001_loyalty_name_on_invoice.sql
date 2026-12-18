-- QuickSales: the loyalty card holder's name on the invoice, under the card number.
-- - Each invoice with a loyalty card keeps the card holder's name as it was at the sale (invoices.loyalty_name), so a
--   reprint shows the same name. Invoices already made get the name their card has now.
-- Already running QuickSales? Run this file once, after 20270120000001_loyalty_import.sql.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'loyalty_import') then
    raise exception 'Run supabase/migrations/20270120000001_loyalty_import.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

alter table public.invoices add column if not exists loyalty_name text;

-- the card holder's name, taken when the card is put on the invoice
create or replace function app.trg_invoice_loyalty_name() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.loyalty_card_id is null then new.loyalty_name := null;
  elsif tg_op = 'INSERT' or new.loyalty_card_id is distinct from old.loyalty_card_id then
    new.loyalty_name := nullif((select name from loyalty_cards where id = new.loyalty_card_id), '');
  end if;
  return new;
end $$;
drop trigger if exists invoice_loyalty_name on public.invoices;
create trigger invoice_loyalty_name before insert or update of loyalty_card_id on public.invoices
  for each row execute function app.trg_invoice_loyalty_name();

update public.invoices i set loyalty_name = nullif(c.name, '') from public.loyalty_cards c
  where i.loyalty_card_id = c.id and i.loyalty_name is null and c.name <> '';

revoke execute on all functions in schema app from public, anon;
