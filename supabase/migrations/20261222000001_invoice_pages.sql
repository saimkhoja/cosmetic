-- QuickSales: a faster Invoices tab for the Shop Admin, and only today's cash sales can be edited.
-- - invoice_totals: the count and totals of the invoices the Invoices tab shows for a period (and a search), so the tab
--   loads one page of invoices at a time (50 by default, up to 200) and still shows the totals of the whole period.
--   It reads the invoices as the person asking may see them (the same rules as the list).
-- - edit_invoice: a cash sale is edited only on the day it was made (the shop's day, in the time zone of Settings).
--   Older cash sales can still be viewed, reprinted and deleted with a reason. Credit sales (to vendeurs) are not limited.
-- Already running QuickSales? Run this file once, after 20261221000001_arrivals_corrected.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stock_arrivals' and column_name = 'corrected_at') then
    raise exception 'Run supabase/migrations/20261221000001_arrivals_corrected.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- the totals of a shop's invoices from p_from (included) to p_to (not included), optionally only those whose number,
-- customer or cashier has p_find. Runs as the caller: it counts exactly the invoices they can read.
create or replace function public.invoice_totals(p_shop uuid, p_from timestamptz default null, p_to timestamptz default null, p_find text default '')
returns jsonb language sql stable set search_path = public, pg_temp as $$
  with i as (
    select i.total, i.vendeur_id, coalesce(i.credit_usd, i.total / nullif(coalesce(nullif(i.usd_rate, 0), i.rate), 0)) as usd,
      exists (select 1 from invoice_edits e where e.invoice_id = i.id) as edited
    from invoices i
    where i.shop_id = p_shop and (p_from is null or i.t >= p_from) and (p_to is null or i.t < p_to)
      and (coalesce(btrim(p_find), '') = '' or i.no ilike '%' || btrim(p_find) || '%' or i.customer ilike '%' || btrim(p_find) || '%' or i.cashier_name ilike '%' || btrim(p_find) || '%')
  )
  select jsonb_build_object('n', count(*), 'total', coalesce(sum(total), 0), 'usd', round(coalesce(sum(usd), 0), 2),
    'cash', coalesce(sum(total) filter (where vendeur_id is null), 0), 'cash_usd', round(coalesce(sum(usd) filter (where vendeur_id is null), 0), 2),
    'edited', count(*) filter (where edited))
  from i
$$;

create or replace function public.edit_invoice(p_id uuid, p_lines jsonb, p_disc numeric, p_reason text, p_disc_amount bigint default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.profiles := app.req('shopadmin'); inv public.invoices; it record; x jsonb; li public.invoice_items; pr public.products; pc public.product_costs;
  v_piece boolean; v_mult int; v_unit text; v_price bigint; v_cost numeric; changed text[] := '{}';
  v_gross bigint; v_disc bigint; v_total bigint; v_vat bigint; dp numeric := round(coalesce(p_disc, 0), 2);
begin
  select * into inv from invoices where id = p_id and shop_id = u.shop_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  -- a cash sale only on the day it was made (the shop's day): older ones are viewed, reprinted or deleted, not edited.
  -- A credit sale (to a vendeur) can still be edited later
  if inv.vendeur_id is null and (inv.t at time zone (select tz from settings where id = 1))::date <> (now() at time zone (select tz from settings where id = 1))::date then
    raise exception 'Invoice % is from %: only today''s cash sales can be edited', inv.no, to_char((inv.t at time zone (select tz from settings where id = 1))::date, 'DD/MM/YYYY');
  end if;
  if length(btrim(coalesce(p_reason,''))) < 4 then raise exception 'Write a short reason for the change'; end if;
  if dp < 0 or dp > 30 or p_disc_amount < 0 then raise exception 'Discount must be between 0%% and 30%%'; end if;
  if jsonb_typeof(p_lines) <> 'array' then raise exception 'The lines are missing'; end if;
  -- whole quantities, or kg with up to 3 decimals for an item sold by weight (checked once the lines are in)
  if exists (select 1 from jsonb_array_elements(p_lines) e where coalesce(e->>'qty','') !~ '^\d{1,7}(\.\d{1,3})?$') then
    raise exception 'Quantities must be whole numbers';
  end if;
  for it in select i.*, p.pieces_per_set from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id loop
    perform app.give_back(inv.shop_id, it.product_id, it.qty, it.mult, it.piece, it.pieces_per_set);
  end loop;
  for x in select * from jsonb_array_elements(p_lines) loop
    select * into li from invoice_items where invoice_id = p_id and line_no = (x->>'line_no')::int;
    if not found or not (x ? 'mult' or x ? 'piece' or x ? 'unit') then continue; end if;
    v_piece := coalesce((x->>'piece')::boolean, li.piece);
    v_mult := case when v_piece then 0 else coalesce(app.num(x->>'mult')::int, li.mult) end;
    select * into pr from products where id = li.product_id;
    if pr.by_weight then continue; end if;   -- sold by weight: always by the kg
    select * into pc from product_costs where product_id = pr.id;
    v_unit := app.unit_named(pr, x->>'unit', v_mult, v_piece);
    if v_unit = li.unit and v_piece is not distinct from li.piece and v_mult = li.mult then continue; end if;
    v_price := app.unit_price(pr, v_unit, inv.rate);
    if v_price <= 0 then raise exception '% has no price for %', pr.name, v_unit; end if;
    v_cost := case when v_piece then coalesce(pc.cost_usd,0) / greatest(pr.pieces_per_set,1) else coalesce(pc.cost_usd,0) * v_mult end;
    update invoice_items set unit = v_unit, mult = v_mult, piece = v_piece, price = v_price, cost_usd = v_cost where invoice_id = p_id and line_no = li.line_no;
    changed := changed || format('%s %s to %s', li.name, li.unit, v_unit);
  end loop;
  update invoice_items i set qty = trim_scale((e->>'qty')::numeric), line = round(i.price * (e->>'qty')::numeric)::bigint
    from jsonb_array_elements(p_lines) e where i.invoice_id = p_id and i.line_no = (e->>'line_no')::int and (e->>'qty')::numeric > 0;
  delete from invoice_items i where i.invoice_id = p_id and not exists
    (select 1 from jsonb_array_elements(p_lines) e where (e->>'line_no')::int = i.line_no and (e->>'qty')::numeric > 0);
  if exists (select 1 from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id and not p.by_weight and i.qty <> trunc(i.qty)) then
    raise exception 'Quantities must be whole numbers';
  end if;
  if not exists (select 1 from invoice_items where invoice_id = p_id) then raise exception 'Keep at least one line on the invoice'; end if;
  for it in select i.*, p.pieces_per_set from invoice_items i join products p on p.id = i.product_id where i.invoice_id = p_id loop
    perform app.take(inv.shop_id, it.product_id, it.qty, it.mult, it.piece, it.pieces_per_set);
  end loop;
  select sum(line) into v_gross from invoice_items where invoice_id = p_id;
  -- a percentage (the amount rounded to 10 CDF), or an amount whose percentage follows from the new total
  if p_disc_amount is not null then
    if p_disc_amount * 100 > v_gross * 30 then raise exception 'Discount must be between 0%% and 30%%'; end if;
    v_disc := p_disc_amount; dp := case when v_gross > 0 then round(p_disc_amount * 100.0 / v_gross, 2) else 0 end;
  else
    v_disc := (round(v_gross * dp / 1000.0) * 10)::bigint;
  end if;
  v_total := v_gross - v_disc; v_vat := round(v_total * inv.vat_rate / (100 + inv.vat_rate))::bigint;
  update invoices set gross = v_gross, disc_pct = dp, disc = v_disc, total = v_total,
    vat = v_vat, ht = v_total - v_vat, tendered = v_total, change = 0 where id = p_id;
  insert into invoice_edits (invoice_id, by_id, by_name, reason, from_total, to_total) values (p_id, u.id, u.name, btrim(p_reason), inv.total, v_total);
  perform app.log(u, format('Invoice %s edited by %s: %s to %s%s, %s', inv.no, u.name, app.fc(inv.total), app.fc(v_total),
    case when array_length(changed, 1) > 0 then ', unit ' || array_to_string(changed, ', ') else '' end, btrim(p_reason)));
  return jsonb_build_object('from_total', inv.total, 'to_total', v_total);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon;
grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.invoice_totals(uuid, timestamptz, timestamptz, text), public.edit_invoice(uuid, jsonb, numeric, text, bigint) to authenticated;
revoke execute on function public.app_setup(uuid, text, text, jsonb) from authenticated;
