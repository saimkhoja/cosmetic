-- QuickSales: the Admin makes loyalty cards too, with an opening balance of points.
-- - In Settings, Loyalty cards, New card: the card number (1 to 15 digits), the customer's name and phone (optional) and
--   the opening points (0 or more, up to 2 decimals): points the customer already had, from a card used before QuickSales.
-- - The card starts with those points: at the till it shows them as its balance, and sales add and use points from there.
-- - Only the Admin gives opening points; a card made at the till starts at 0. The opening points show in the card list.
-- Already running QuickSales? Run this file once, after 20270114000001_loyalty.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'loyalty_new') then
    raise exception 'Run supabase/migrations/20270114000001_loyalty.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

alter table public.loyalty_cards add column if not exists opening_points numeric(14,2) not null default 0;

create or replace function app.card_json(c public.loyalty_cards) returns jsonb language sql stable as $$
  select jsonb_build_object('id', c.id, 'no', c.no, 'name', c.name, 'phone', c.phone, 'points', c.points, 'opening_points', c.opening_points,
    'created_at', c.created_at, 'created_by_name', c.created_by_name, 'last_used_at', c.last_used_at, 'shop_name', (select name from shops where id = c.shop_id)) $$;

-- a new card: at the till, or by the Admin (who can give it an opening balance of points)
create or replace function public.loyalty_new(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','till','admin'); c public.loyalty_cards; n text := btrim(coalesce(p->>'no', ''));
  nm text := left(btrim(coalesce(p->>'name', '')), 60); ph text := btrim(coalesce(p->>'phone', ''));
  op numeric := coalesce(app.num(p->>'opening_points'), 0);
begin
  if not app.feature('loyalty') then raise exception 'Loyalty cards are not turned on in Settings'; end if;
  if n !~ '^\d{1,15}$' then raise exception 'A loyalty card number is 1 to 15 digits'; end if;
  if ph <> '' and (ph !~ '^\+?[0-9 ()-]{6,20}$') then raise exception 'Check the phone number: digits, a + in front if needed'; end if;
  if coalesce(btrim(p->>'opening_points'), '') not in ('', '0') and app.num(p->>'opening_points') is null then raise exception 'Enter the opening points as a number, e.g. 376 or 376.50'; end if;
  if op < 0 or op > 1000000000 or round(op, 2) <> op then raise exception 'Enter the opening points, 0 or more, with at most 2 decimals'; end if;
  if op > 0 and u.role <> 'admin' then raise exception 'Only the Admin gives a card opening points'; end if;
  select * into c from loyalty_cards where no = n;
  if found then raise exception 'Loyalty card % already exists%', n, coalesce(' (' || nullif(c.name, '') || ')', ''); end if;
  insert into loyalty_cards (no, name, phone, shop_id, created_by_name, points, opening_points) values (n, nm, ph, u.shop_id, u.name, op, op) returning * into c;
  if op > 0 then
    insert into loyalty_moves (card_id, points, what, by_name) values (c.id, op, 'Opening balance', u.name);
  end if;
  perform app.log(u, format('Loyalty card %s created%s%s', n, coalesce(' for ' || nullif(nm, ''), ''), case when op > 0 then ', opening balance ' || app.pts(op) || ' points' else '' end));
  return app.card_json(c);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
grant execute on function public.loyalty_new(jsonb), public.loyalty_card(text), public.loyalty_cards(text) to authenticated;
