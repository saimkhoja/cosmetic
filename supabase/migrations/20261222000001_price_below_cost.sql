-- QuickSales: a selling price may be set below the cost.
-- The item form, the Excel import and Add stock to shops refused a price below the cost of the unit. Now it is allowed
-- (an item can be sold at a loss, a clearance or a promotion), and the app flags it in red so it is never set by mistake.
-- Already running QuickSales? Run this file once, after 20261221000001_arrivals_corrected.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stock_arrivals' and column_name = 'corrected_at') then
    raise exception 'Run supabase/migrations/20261221000001_arrivals_corrected.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

create or replace function app.product_fields(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  name text := btrim(regexp_replace(coalesce(p->>'name',''), '\s+', ' ', 'g'));
  cat text := btrim(coalesce(p->>'category',''));
  b boolean := coalesce((p->>'is_bundle')::boolean, false);
  cc numeric; per numeric; pc numeric; dz numeric; hz numeric; ctn numeric; cpc numeric;
  sc numeric; sp numeric; pcs numeric; pp numeric;
  net numeric; eff numeric;   -- net cost (empty: none) and the cost that counts, of one carton or one set
begin
  if name = '' then raise exception 'Enter the item name'; end if;
  if length(name) > 60 then raise exception 'Item name is too long (60 characters at most)'; end if;
  if cat = '' then raise exception 'Choose the category'; end if;
  select c.name into cat from categories c where lower(c.name) = lower(cat);
  if cat is null then raise exception 'Category "%" does not exist. The Admin creates categories first', btrim(p->>'category'); end if;
  -- the net cost: as sent; not sent at all (an older app), the item keeps the one it has
  if p ? 'net_cost' then
    net := app.num(p->>'net_cost');
    if net is null and btrim(coalesce(p->>'net_cost', '')) <> '' then raise exception 'Enter a valid net cost, or leave it empty'; end if;
  elsif coalesce(p->>'id', '') <> '' then
    select c.net_cost_usd into net from product_costs c where c.product_id = (p->>'id')::uuid;
  end if;
  if net < 0 then raise exception 'The net cost cannot be negative'; end if;
  if b then
    sc := app.num(p->>'set_cost'); sp := app.num(p->>'set_price'); pcs := app.num(p->>'pcs'); pp := app.num(p->>'piece');
    if sc is null or sc < 0 or sp is null or sp <= 0 then raise exception 'Enter the cost and selling price of one set'; end if;
    eff := coalesce(net, sc);
    if pcs is null or pcs < 2 or pcs <> trunc(pcs) or pp is null or pp <= 0 then
      raise exception 'For a mixed set, enter the pieces per set and the last price for one piece';
    end if;
    return jsonb_build_object('name',name,'category',cat,'stock_unit','set','is_bundle',true,
      'per_carton',0,'pieces_per_set',pcs::int,'price_usd',sp,'dozen_usd',0,'half_dozen_usd',0,'carton_usd',0,'piece_usd',pp,
      'carton_cost_usd',sc,'net_cost_usd',net,'cost_usd',eff);
  end if;
  cc := app.num(p->>'carton_cost'); per := app.num(p->>'per_carton'); pc := coalesce(app.num(p->>'pc'), 0);
  dz := coalesce(app.num(p->>'dzn'), 0); hz := coalesce(app.num(p->>'half'), 0); ctn := coalesce(app.num(p->>'ctn'), 0);
  if cc is null or cc < 0 then raise exception 'Enter the cost of one carton'; end if;
  if per is null or per < 1 or per <> trunc(per) then raise exception 'Enter how many pcs are in one carton (1 or more)'; end if;
  if pc < 0 or dz < 0 or hz < 0 or ctn < 0 then raise exception 'Prices cannot be negative'; end if;
  eff := coalesce(net, cc);
  cpc := eff / per;
  -- a carton of 12 (or 6) is the dozen (or half dozen): that price is the carton price
  if per = 12 then ctn := coalesce(nullif(ctn, 0), dz); dz := 0; end if;
  if per = 6 then ctn := coalesce(nullif(ctn, 0), hz); hz := 0; end if;
  -- one pc per carton: the carton is the pc, so the carton price is the price per pc
  if per = 1 then pc := coalesce(nullif(pc, 0), ctn); ctn := 0; end if;
  if pc = 0 and hz = 0 and dz = 0 and ctn = 0 then raise exception 'Enter at least one selling price: per pc, half dozen, dozen or carton'; end if;
  -- a price below the cost is allowed (the item is sold at a loss); the app flags it in red
  return jsonb_build_object('name',name,'category',cat,'stock_unit','pcs','is_bundle',false,
    'per_carton',per::int,'pieces_per_set',0,'price_usd',pc,'dozen_usd',dz,'half_dozen_usd',hz,'carton_usd',ctn,'piece_usd',0,
    'carton_cost_usd',cc,'net_cost_usd',net,'cost_usd',cpc);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
