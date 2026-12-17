-- QuickSales: reading the items, the stock and the other lists asks "who is signed in?" once, not once per row.
-- - Every read rule (row level security) looked up the user's role and shop (app.my_role(), app.my_shop(),
--   auth.uid()) again for every row it checked. A till loading the catalogue and its stock checked thousands of rows,
--   so each page took seconds and kept the database's CPU busy.
-- - Each rule now asks once per query: the same call inside (select …), which Postgres runs one time and reuses.
--   Who can read what does not change: every rule keeps the same conditions, word for word.
-- - A later migration that re-creates one of these rules should keep the (select …) around these calls.
-- Already running QuickSales? Run this file once, after 20270118000001_transfer_on_order.sql. It changes no data.

-- stop at once if the update before this one was not run
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'create_return' and pg_get_functiondef(oid) like '%transfer to another shop can go beyond it%') then
    raise exception 'Run supabase/migrations/20270118000001_transfer_on_order.sql (and every earlier file) first, then this file. supabase/scripts/check_migrations.sql shows what is missing';
  end if;
end $$;

-- everyone signed in
alter policy read_settings   on public.settings   using ((select app.my_role()) is not null);
alter policy read_shops      on public.shops      using ((select app.my_role()) is not null);
alter policy read_products   on public.products   using ((select app.my_role()) is not null);
alter policy read_categories on public.categories using ((select app.my_role()) is not null);

-- the Admin only
alter policy read_costs          on public.product_costs  using ((select app.my_role()) = 'admin');
alter policy read_audit          on public.audit_log      using ((select app.my_role()) = 'admin');
alter policy read_upkeep         on public.upkeep         using ((select app.my_role()) = 'admin');
alter policy read_shop_passcodes on public.shop_passcodes using ((select app.my_role()) = 'admin');
alter policy r on public.accounts         using ((select app.my_role()) = 'admin');
alter policy r on public.account_groups   using ((select app.my_role()) = 'admin');
alter policy r on public.bill_allocations using ((select app.my_role()) = 'admin');
alter policy r on public.vouchers         using ((select app.my_role()) = 'admin');
alter policy r on public.voucher_lines    using ((select app.my_role()) = 'admin');

-- the Admin and the store (warehouse operator)
alter policy read_purchases on public.purchases using ((select app.my_role()) in ('admin','whop'));
alter policy r on public.grns             using ((select app.my_role()) in ('admin','whop'));
alter policy r on public.grn_items        using ((select app.my_role()) in ('admin','whop'));
alter policy r on public.grn_promo_items  using ((select app.my_role()) in ('admin','whop'));
alter policy r on public.suppliers        using ((select app.my_role()) in ('admin','whop'));
alter policy r on public.supplier_items   using ((select app.my_role()) in ('admin','whop'));
alter policy r on public.supplier_returns using ((select app.my_role()) in ('admin','whop'));

-- a user's own profile; the Admin every profile
alter policy read_profiles on public.profiles
  using (id = (select auth.uid()) or (select app.my_role()) = 'admin');

-- a shop's own rows
alter policy read_shop_stock on public.shop_stock
  using ((select app.my_role()) in ('admin','whop') or shop_id = (select app.my_shop()));
alter policy read_devices on public.devices
  using ((select app.my_role()) = 'admin' or shop_id = (select app.my_shop()));
alter policy read_deliveries on public.deliveries
  using ((select app.my_role()) in ('admin','whop') or ((select app.my_role()) = 'shopadmin' and shop_id = (select app.my_shop())));
alter policy r on public.stock_requests
  using ((select app.my_role()) in ('admin','whop') or ((select app.my_role()) = 'shopadmin' and shop_id = (select app.my_shop())));
alter policy r on public.stock_arrivals
  using ((select app.my_role()) = 'admin' or ((select app.my_role()) = 'shopadmin' and shop_id = (select app.my_shop())));
alter policy read_shift_closes on public.shift_closes
  using ((select app.my_role()) = 'admin' or ((select app.my_role()) = 'shopadmin' and shop_id = (select app.my_shop())));
alter policy r on public.shop_returns
  using ((select app.my_role()) in ('admin','whop')
    or ((select app.my_role()) = 'shopadmin' and (shop_id = (select app.my_shop()) or (kind = 'transfer' and to_shop_id = (select app.my_shop())))));
alter policy read_orders on public.sale_orders
  using ((select app.my_role()) = 'admin'
    or ((select app.my_role()) = 'shopadmin' and shop_id = (select app.my_shop()))
    or ((select app.my_role()) = 'till' and created_by = (select auth.uid())));
alter policy read_invoices on public.invoices
  using ((select app.my_role()) = 'admin'
    or ((select app.my_role()) = 'shopadmin' and shop_id = (select app.my_shop())
      and (vendeur_id is not null or (select app.invoices_open())
        or (total / nullif(rate, 0) <= (select s.shop_sales_limit_usd from public.settings s where s.id = 1)) is not false))
    or ((select app.my_role()) = 'till' and order_id in (select o.id from sale_orders o where o.created_by = (select auth.uid()))));

-- The rules that read a list's lines through their parent (delivery_items, invoice_items, return_items…) are unchanged:
-- they check the parent row, whose rule above is now quick.
