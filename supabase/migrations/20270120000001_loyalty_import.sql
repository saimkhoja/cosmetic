-- QuickSales: loyalty card numbers with letters, the Shop Admin's Loyalty tab, and loyalty cards imported from Excel.
-- - A card number is now 1 to 15 letters and digits, in any mix: SM00160, SMG00142, 82561. Letters are kept in capitals,
--   so smg00142 typed or scanned finds SMG00142. The cards already made keep their numbers.
-- - The Shop Admin lists and searches every card, and makes cards with an opening balance of points, as the Admin does.
--   A card made by a till operator still starts at 0 points.
-- - Import from Excel (the Admin and the Shop Admin): one row per card, with its number, the customer's name and phone,
--   and its opening points. A new number makes a card with those points. A number already in QuickSales updates the
--   card: its name and phone when given, and its opening points, which move its balance by the difference (points earned
--   and used at the till stay). A cell left empty keeps what the card has. First a check of the file (nothing changes),
--   then the import, all of it or none.
-- Already running QuickSales? Run this file once, after 20270119000001_rls_once_per_query.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'shop_stock' and policyname = 'read_shop_stock' and qual like '%SELECT app.my_role()%') then
    raise exception 'Run supabase/migrations/20270119000001_rls_once_per_query.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- a card number: 1 to 15 letters (in capitals) and digits
alter table public.loyalty_cards drop constraint if exists loyalty_cards_no_check;
alter table public.loyalty_cards add constraint loyalty_cards_no_check check (no ~ '^[A-Z0-9]{1,15}$');

-- a card number as typed or scanned: no spaces around it, letters in capitals
create or replace function app.card_no(t text) returns text language sql immutable as $$
  select upper(btrim(coalesce(t, ''))) $$;

-- a card by its number, at the till: null when there is none
create or replace function public.loyalty_card(p_no text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','till','admin'); c public.loyalty_cards; n text := app.card_no(p_no);
begin
  if not app.feature('loyalty') then raise exception 'Loyalty cards are not turned on in Settings'; end if;
  if n !~ '^[A-Z0-9]{1,15}$' then raise exception 'A loyalty card number is 1 to 15 letters or digits'; end if;
  select * into c from loyalty_cards where no = n;
  if not found then return null; end if;
  return app.card_json(c);
end $$;

-- a new card: at the till, or by the Admin or a Shop Admin (who can give it an opening balance of points)
create or replace function public.loyalty_new(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin','till','admin'); c public.loyalty_cards; n text := app.card_no(p->>'no');
  nm text := left(btrim(coalesce(p->>'name', '')), 60); ph text := btrim(coalesce(p->>'phone', ''));
  op numeric := coalesce(app.num(p->>'opening_points'), 0);
begin
  if not app.feature('loyalty') then raise exception 'Loyalty cards are not turned on in Settings'; end if;
  if n !~ '^[A-Z0-9]{1,15}$' then raise exception 'A loyalty card number is 1 to 15 letters or digits'; end if;
  if ph <> '' and (ph !~ '^\+?[0-9 ()-]{6,20}$') then raise exception 'Check the phone number: digits, a + in front if needed'; end if;
  if coalesce(btrim(p->>'opening_points'), '') not in ('', '0') and app.num(p->>'opening_points') is null then raise exception 'Enter the opening points as a number, e.g. 376 or 376.50'; end if;
  if op < 0 or op > 1000000000 or round(op, 2) <> op then raise exception 'Enter the opening points, 0 or more, with at most 2 decimals'; end if;
  if op > 0 and u.role not in ('admin', 'shopadmin') then raise exception 'Only the Admin or a Shop Admin gives a card opening points'; end if;
  select * into c from loyalty_cards where no = n;
  if found then raise exception 'Loyalty card % already exists%', n, coalesce(' (' || nullif(c.name, '') || ')', ''); end if;
  insert into loyalty_cards (no, name, phone, shop_id, created_by_name, points, opening_points) values (n, nm, ph, u.shop_id, u.name, op, op) returning * into c;
  if op > 0 then
    insert into loyalty_moves (card_id, points, what, by_name) values (c.id, op, 'Opening balance', u.name);
  end if;
  perform app.log(u, format('Loyalty card %s created%s%s', n, coalesce(' for ' || nullif(nm, ''), ''), case when op > 0 then ', opening balance ' || app.pts(op) || ' points' else '' end));
  return app.card_json(c);
end $$;

-- the cards, newest first, optionally only those whose number, name or phone has p_find: the Admin and the Shop Admins
create or replace function public.loyalty_cards(p_find text default '') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','shopadmin'); f text := btrim(coalesce(p_find, ''));
begin
  return jsonb_build_object(
    'cards', (select coalesce(jsonb_agg(app.card_json(c) order by c.created_at desc, c.no), '[]') from (select * from loyalty_cards c
      where f = '' or c.no like '%' || upper(f) || '%' or c.name ilike '%' || f || '%' or c.phone like '%' || f || '%' order by c.created_at desc, c.no limit 200) c),
    'found', (select count(*) from loyalty_cards c where f = '' or c.no like '%' || upper(f) || '%' or c.name ilike '%' || f || '%' or c.phone like '%' || f || '%'),
    'count', (select count(*) from loyalty_cards), 'points', (select coalesce(sum(points), 0) from loyalty_cards));
end $$;

-- Cards from an Excel file. p_rows: [{row, no, name, phone, opening_points}], at most 5000; a name, phone or opening
-- points left empty (or null) keeps what a card already has (a new card: no name, no phone, 0 points).
-- p_save false: only checks, and says for each row what it would do: new, update (with the card as it is), same or bad.
-- p_save true: makes and updates the cards, all of them or none (any bad row stops the import).
create or replace function public.loyalty_import(p_rows jsonb, p_save boolean default false, p_file text default '') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('admin','shopadmin'); r jsonb; i int := 0; c public.loyalty_cards;
  n text; nm text; ph text; opt text; op numeric; diff numeric; st text; msg text; outs jsonb[] := '{}'; dup jsonb;
  k_new int := 0; k_upd int := 0; k_same int := 0; k_bad int := 0; first_bad text; added numeric := 0;
begin
  if not app.feature('loyalty') then raise exception 'Loyalty cards are not turned on in Settings'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'No cards to import'; end if;
  if jsonb_array_length(p_rows) > 5000 then raise exception 'At most 5000 cards at a time: split the file'; end if;
  -- a number on more than one row: which customer it belongs to is for the person importing to say, so none of them goes
  select coalesce(jsonb_object_agg(d.no, d.rws), '{}') into dup from (
    select app.card_no(e->>'no') as no, string_agg(coalesce(e->>'row', o::text), ', ' order by o) as rws
    from jsonb_array_elements(p_rows) with ordinality as x(e, o) where app.card_no(e->>'no') <> '' group by 1 having count(*) > 1) d;
  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1; st := ''; msg := ''; c := null; diff := 0; op := null;
    n := app.card_no(r->>'no');
    nm := left(regexp_replace(btrim(coalesce(r->>'name', '')), '\s+', ' ', 'g'), 60);
    ph := btrim(coalesce(r->>'phone', ''));
    opt := btrim(coalesce(r->>'opening_points', ''));
    if n = '' then st := 'bad'; msg := 'No card number';
    elsif n !~ '^[A-Z0-9]{1,15}$' then st := 'bad'; msg := format('Card number %s: use 1 to 15 letters or digits', n);
    elsif dup ? n then st := 'bad'; msg := format('Card %s is on more than one row (rows %s): keep one', n, dup->>n);
    elsif ph <> '' and ph !~ '^\+?[0-9 ()-]{6,20}$' then st := 'bad'; msg := format('Check the phone number %s: digits, a + in front if needed', ph);
    elsif opt <> '' and opt !~ '^\d{1,12}(\.\d+)?$' then st := 'bad'; msg := format('Opening points %s: a number of 0 or more', opt);
    elsif opt <> '' and (round(opt::numeric, 2) <> opt::numeric or opt::numeric > 1000000000) then st := 'bad'; msg := format('Opening points %s: at most 2 decimals', opt);
    end if;
    if st = '' then
      if opt <> '' then op := opt::numeric; end if;
      if p_save then select * into c from loyalty_cards where no = n for update; else select * into c from loyalty_cards where no = n; end if;
      if c.id is null then
        st := 'new';
      else
        diff := coalesce(op - c.opening_points, 0);
        if c.points + diff < 0 then
          st := 'bad'; msg := format('Opening points %s to %s would leave card %s at %s points: it has used points since', app.pts(c.opening_points), app.pts(op), n, app.pts(c.points + diff));
        elsif diff = 0 and (nm = '' or nm = c.name) and (ph = '' or ph = c.phone) then st := 'same';
        else st := 'update';
        end if;
      end if;
    end if;
    if st = 'bad' then k_bad := k_bad + 1; first_bad := coalesce(first_bad, format('row %s: %s', coalesce(r->>'row', i::text), msg));
    elsif st = 'new' then k_new := k_new + 1; added := added + coalesce(op, 0);
    elsif st = 'update' then k_upd := k_upd + 1; added := added + diff;
    else k_same := k_same + 1;
    end if;
    if p_save and st = 'new' then
      insert into loyalty_cards (no, name, phone, shop_id, created_by_name, points, opening_points) values (n, nm, ph, u.shop_id, u.name, coalesce(op, 0), coalesce(op, 0)) returning * into c;
      if coalesce(op, 0) > 0 then insert into loyalty_moves (card_id, points, what, by_name) values (c.id, op, 'Opening balance (import)', u.name); end if;
    elsif p_save and st = 'update' then
      update loyalty_cards set name = case when nm = '' then name else nm end, phone = case when ph = '' then phone else ph end,
        opening_points = coalesce(op, opening_points), points = points + diff where id = c.id;
      if diff <> 0 then
        insert into loyalty_moves (card_id, points, what, by_name) values (c.id, diff, format('Opening balance changed from %s to %s (import)', app.pts(c.opening_points), app.pts(op)), u.name);
      end if;
    elsif not p_save then
      outs := array_append(outs, jsonb_build_object('row', r->'row', 'no', n, 'status', st, 'msg', msg,
        'card', case when c.id is null then null else jsonb_build_object('name', c.name, 'phone', c.phone, 'opening_points', c.opening_points, 'points', c.points) end,
        'points_after', case when st = 'new' then coalesce(op, 0) when c.id is not null then c.points + diff end));
    end if;
  end loop;
  if p_save then
    if k_bad > 0 then raise exception 'Nothing was imported: % % with a problem, first %', k_bad, case when k_bad = 1 then 'row' else 'rows' end, first_bad; end if;
    if k_new + k_upd > 0 then
      perform app.log(u, format('Loyalty cards imported%s: %s new, %s updated, %s points added', coalesce(' from ' || nullif(left(btrim(coalesce(p_file, '')), 80), ''), ''), k_new, k_upd, app.pts(added)));
    end if;
  end if;
  return jsonb_build_object('rows', (select coalesce(jsonb_agg(x order by o), '[]') from unnest(outs) with ordinality as t(x, o)),
    'new', k_new, 'updated', k_upd, 'same', k_same, 'bad', k_bad, 'points', added);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
grant execute on function public.loyalty_new(jsonb), public.loyalty_card(text), public.loyalty_cards(text), public.loyalty_import(jsonb, boolean, text) to authenticated;
