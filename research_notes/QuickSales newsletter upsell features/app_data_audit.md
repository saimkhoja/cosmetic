# QuickSales app data audit for the "Insights" and "Boost" weekly newsletters

Read-only audit of the repository at /home/user/cosmetic (branch at commit 92957db, migration 79). Every "source" below is a file path relative to the repository root, with line numbers where useful. No live database was available, so nothing here reports real row counts or real client data. "Available", "partial" and "not available" describe what the schema and code capture.

## 1. What data does QuickSales already capture? (tables and columns)

### Takeaway
The data is rich at the transaction level. Every sale line is kept with a timestamp, shop, till, cashier, unit, CDF price, the rate, and the cost at the time of sale. Current stock is held per location. Goods in, deliveries, requests and returns all have item lines. Supplier bills carry due dates and are linked to goods receipts. Vendeurs, their credit and their payments are tracked in full. Three things are missing: a stock-movement ledger, price/cost/rate history tables, and a customer table.

### Cited Findings
**Sales**
- `invoices` (base): `id` (uuid made on the till), `no`, `shop_id`, `device_id` (till), `cashier_id`, `cashier_name`, `t` timestamptz ("time of sale on the till"), `received_at` (server time), `rate`, `vat_rate`, `gross`, `disc_pct`, `disc`, `total`, `vat`, `ht` (CDF bigint), `tendered`, `change`, `printed`, `price_flag` ("a price differed from the price list when synced"). Index `(shop_id, t desc)`. See [supabase/migrations/20261006000001_schema.sql:132-153](supabase/migrations/20261006000001_schema.sql).
- Columns added later to `invoices`:
  - `customer`, `prepared_by_name`, `order_id` ([20261007000001_review_flows.sql:6-8](supabase/migrations/20261007000001_review_flows.sql))
  - `till_printed_at` ([20261011000001_catalogue.sql:304](supabase/migrations/20261011000001_catalogue.sql))
  - `paid_usd`, `paid_cdf`, `change_usd`, `change_cdf` ([20261023000001_usd_payment.sql:7-10](supabase/migrations/20261023000001_usd_payment.sql))
  - `revised_from` ([20261103000001_till_invoices.sql:24](supabase/migrations/20261103000001_till_invoices.sql))
  - `disc_pct` changed to numeric(5,2) ([20261103000002_discount_amount.sql:14](supabase/migrations/20261103000002_discount_amount.sql))
  - `copies` ([20261111000006_one_copy.sql:16](supabase/migrations/20261111000006_one_copy.sql))
  - `usd_rate`, the internal dollar rate at the till ([20261111000008_usd_till_rate.sql:22](supabase/migrations/20261111000008_usd_till_rate.sql))
  - `vendeur_id`, `due_date` ([20261122000002_vendeurs.sql:47-48](supabase/migrations/20261122000002_vendeurs.sql))
  - `credit_usd` ([20261206000001_vendeur_sales.sql:20](supabase/migrations/20261206000001_vendeur_sales.sql))
  - `shop_id` and `device_id` made nullable, for central-store sales to vendeurs ([20261229000001_store_vendeurs.sql:23-24](supabase/migrations/20261229000001_store_vendeurs.sql))
- `invoice_items`: `invoice_id`, `line_no`, `product_id`, `name`, `unit`, `mult` (pcs per unit), `piece` (a piece of a mixed set), `qty`, `price` (CDF per unit), `line` (CDF), `cost_usd` (cost of one unit of the line, snapshotted at sale). See [schema.sql:154-167](supabase/migrations/20261006000001_schema.sql).
  - Added later: `price_usd` and `line_usd` (vendeur credit sales; [20261206000001_vendeur_sales.sql:22-23](supabase/migrations/20261206000001_vendeur_sales.sql)).
  - `qty` became numeric for items sold by weight (kg) ([20261211000001_sold_by_weight.sql:17-18](supabase/migrations/20261211000001_sold_by_weight.sql)).
  - The cost is set as `cost_usd * mult`, or cost ÷ `pieces_per_set` for a piece of a set ([20261211000001_sold_by_weight.sql:72-76 within submit_invoice](supabase/migrations/20261211000001_sold_by_weight.sql)).
  - There is no per-line discount. The discount is held only on the invoice (`disc_pct`, `disc`), and reports pro-rate it as `line * total / gross` ([20261228000001_sales_cash_credit.sql](supabase/migrations/20261228000001_sales_cash_credit.sql), by_category).
- `invoice_edits` stores only `at`, `by_name`, `reason`, `from_total` and `to_total`, not the changed lines ([schema.sql:168-177](supabase/migrations/20261006000001_schema.sql)).
- `sale_orders` hold till-operator orders that the Shop Admin approves or rejects. Columns: `customer`, `items` jsonb, `status` (pending, approved, rejected), `created_at` (the order time), `reviewed_at`, `reason`, `invoice_id`, plus `invoice_no`, `device_id`, `rate`, `total` and `disc` ([20261007000001_review_flows.sql:10-23](supabase/migrations/20261007000001_review_flows.sql); [20261103000001_till_invoices.sql:18-22](supabase/migrations/20261103000001_till_invoices.sql)).
- `open_sales` records unfinished, parked, cleared and abandoned till sales: `lines` jsonb with what the till showed, `total`, `started_at`, `updated_at`, `closed_at` and `reason` ([20261230000001_open_sales.sql:19-38](supabase/migrations/20261230000001_open_sales.sql)).
- `devices` lists the tills per shop (`code` such as T1, plus `name`) ([schema.sql:121-130](supabase/migrations/20261006000001_schema.sql); [20261210000001_till_passcode_names.sql:24](supabase/migrations/20261210000001_till_passcode_names.sql)).
- `shift_closes` holds each printed shift: `shop_id`, `device_id`, `day`, `shift_no`, `from_at`, `to_at`, and the `slip` jsonb ([20261111000005_shifts.sql:23-36](supabase/migrations/20261111000005_shifts.sql)).

**Items**
- `products`: `sku`, `name`, `category` (text), `stock_unit` (pcs or set), `is_bundle`, `per_carton`, `pieces_per_set`, `price_usd` (per pc), `dozen_usd`, `carton_usd`, `piece_usd`, `reorder`, `wh_qty` (central-store stock), `active`, `created_at`, `updated_at` ([schema.sql:42-60](supabase/migrations/20261006000001_schema.sql)).
  - Added later: `half_dozen_usd` and `archived_at` ([20261011000001_catalogue.sql:24-25](supabase/migrations/20261011000001_catalogue.sql)), `barcode` ([20261018000001_supermarket.sql:9](supabase/migrations/20261018000001_supermarket.sql)), `barcodes text[]` holding up to 60 ([20261026000001_multi_barcodes.sql:7](supabase/migrations/20261026000001_multi_barcodes.sql)), and `by_weight` ([20261211000001_sold_by_weight.sql:15](supabase/migrations/20261211000001_sold_by_weight.sql)).
- `product_costs` is readable by the Admin only. It holds `carton_cost_usd` (gross, per carton or set), `net_cost_usd` (optional net), and `cost_usd`, "the cost that counts, per pc (or per set): net if given, else gross" ([20261122000001_net_cost.sql:6-8,20-28](supabase/migrations/20261122000001_net_cost.sql); [schema.sql:62-67](supabase/migrations/20261006000001_schema.sql)).
- `categories`: `name`, `seasonal`, `season_months int[]` ([20261011000001_catalogue.sql:6-12](supabase/migrations/20261011000001_catalogue.sql)). Items link to a category by the text in `products.category`, not by a foreign key.

**Stock and its movements**
- Current stock only:
  - `products.wh_qty` holds central-store stock.
  - `shop_stock` holds per-shop stock: `shop_id`, `product_id`, `qty` (numeric since the sold-by-weight migration) and `open_pieces` ([schema.sql:69-75](supabase/migrations/20261006000001_schema.sql)).
  - Stock can go negative ("on order", sold before it was entered) unless the `stock_only` switch is on ([app/src/lib/types.ts](app/src/lib/types.ts) Features; [deploy/DEPLOY.md §7](deploy/DEPLOY.md)).
- No unified stock-movement or stock-ledger table exists. Movements are spread over these tables:
  - `deliveries` / `delivery_items` (`qty`, `received_qty`, `price_usd` at delivery) and `delivery_edits` ([schema.sql:86-118](supabase/migrations/20261006000001_schema.sql); status and `received_at` from [20261007000001_review_flows.sql:34-40](supabase/migrations/20261007000001_review_flows.sql))
  - `stock_requests` / `stock_request_items` (`qty` asked, `approved_qty`, status, `delivery_id`) ([20261016000001_stock_requests.sql:6-26](supabase/migrations/20261016000001_stock_requests.sql))
  - `grns` / `grn_items` (goods in from suppliers: `supplier_id`, `received_at`, `qty`, `std_cost_usd`, `in_cartons`, `shop_id`) ([20261011000002_accounts.sql:118-135](supabase/migrations/20261011000002_accounts.sql))
  - `grn_promo_items` (free goods from the supplier) ([20261216000001_promo_goods_credit_edit.sql:16-22](supabase/migrations/20261216000001_promo_goods_credit_edit.sql))
  - `shop_returns` / `return_items` (shop to store, with `reason`, `outcome` of store, supplier, shop or writeoff, and `cost_usd`) ([accounts.sql:138-156](supabase/migrations/20261011000002_accounts.sql); [20261125000002_shop_returns_decided.sql:24-29](supabase/migrations/20261125000002_shop_returns_decided.sql))
  - `supplier_returns` / `supplier_return_items` (kind `return` or `short`, `grn_id`, `bill_id`, `reason`, `value_usd`, `amount_usd`) ([20261024000001_supplier_returns.sql:10-35](supabase/migrations/20261024000001_supplier_returns.sql))
  - `stock_arrivals` / `stock_arrival_items` (stock added straight into shops, with `grn_id`) ([20261127000002_stock_arrivals.sql:15-31](supabase/migrations/20261127000002_stock_arrivals.sql))
  - the legacy `purchases` table (`product_id`, `qty`, `supplier` text, `at`), which goods in and Excel imports still write to ([20261225000001_price_on_receive.sql:85-86](supabase/migrations/20261225000001_price_on_receive.sql))
  - stock counts, which exist only for the central store (`adjust_stock` writes an 'adjustment' voucher plus an audit_log line; [accounts.sql:596-611](supabase/migrations/20261011000002_accounts.sql)). No function records a count for a shop.

**Suppliers, bills and payments**
- `suppliers`: `name`, `contact`, `phone`, `email`, `address`, `tax_no`, `credit_days` (0-365), `credit_limit`, `currency`, `notes`, `active`, `account_id` ([accounts.sql:55-71](supabase/migrations/20261011000002_accounts.sql)).
- `supplier_items` records which items each supplier supplies, as `(supplier_id, product_id)` ([accounts.sql:72-76](supabase/migrations/20261011000002_accounts.sql)).
- A bill is a `vouchers` row with type 'purchase' and source_type 'bill', whose source_id is the GRN id. The supplier's credit line in `voucher_lines` carries `bill_ref` and `due_date`, where due = bill_date + credit_days unless typed. `grns.bill_voucher_id` points back to the bill ([20261024000001_supplier_returns.sql:154-197](supabase/migrations/20261024000001_supplier_returns.sql), `enter_bill`).
- Payments are 'payment' vouchers allocated bill by bill in `bill_allocations` ([accounts.sql:79-116](supabase/migrations/20261011000002_accounts.sql)). `app.bill_outstanding(bill)` returns what is still owed on a bill ([accounts.sql:698-702](supabase/migrations/20261011000002_accounts.sql)).
- The supplier's own unit price typed on the bill is not persisted per item. `enter_bill` stores only the amount, VAT, currency and rate. Any difference against item cost goes to the 'PPV' (purchase price difference) ledger line for the whole bill. Billed quantities above what was received become a `supplier_returns` row of kind 'short' ([20261024000001_supplier_returns.sql:183-196](supabase/migrations/20261024000001_supplier_returns.sql); README "Supplier's cost on the bill ... It only settles the bill: the item cost does not change", [README.md:44](README.md)).

**Vendeurs (resellers on credit)**
- `vendeurs`: `shop_id` (nullable, for the central store), `name`, `phone`, `address`, `credit_days`, `credit_limit`, `opening_balance`, `active`. Added later: `opening_usd`, `opening_cdf`, `opening_rate`, `credit_limit_usd` and `opening_value_usd` ([20261122000002_vendeurs.sql:28-42](supabase/migrations/20261122000002_vendeurs.sql); [20261201000001_vendeur_opening_usd.sql:15-17](supabase/migrations/20261201000001_vendeur_opening_usd.sql); [20261202000001_usd_credit_grn_edit_cash_promo.sql:16-18](supabase/migrations/20261202000001_usd_credit_grn_edit_cash_promo.sql)).
- Credit sales are `invoices` rows with `vendeur_id`, `due_date` and `credit_usd`.
- `vendeur_payments`: `amount`, `rate`, `paid_usd`, `paid_cdf`, `usd_rate`, `change_cdf`, `amount_usd`, `status`, `at`. `entered_at` was added when back-dated payments became possible ([vendeurs.sql:53-69](supabase/migrations/20261122000002_vendeurs.sql); [20261126000001_vendeur_usd.sql:18-21](supabase/migrations/20261126000001_vendeur_usd.sql); [20261231000001_vendeur_paid_on.sql:16](supabase/migrations/20261231000001_vendeur_paid_on.sql)).

**Promos**
- `vendeur_promos` / `vendeur_promo_items` hold free goods at shop price and cost, linked to a credit invoice. `vendeur_id` is nullable and `invoice_no` is set for promos given with cash sales.
- `promo_reports` is the monthly snapshot (`month`, `date_from`, `date_to`, `data` jsonb, kept or settled) ([vendeurs.sql:72-120](supabase/migrations/20261122000002_vendeurs.sql); [20261202000001_usd_credit_grn_edit_cash_promo.sql:447-448](supabase/migrations/20261202000001_usd_credit_grn_edit_cash_promo.sql); [20261220000001_promo_report_dates.sql:17-18](supabase/migrations/20261220000001_promo_report_dates.sql)).
- No table holds discount campaigns, coupons or time-bound promotions.

**Price, cost and rate history: no dedicated tables**
- Prices:
  - `audit_log` (`at`, `user_id`, `username`, `action` free text) receives "Prices changed for %s: %s to %s" from `save_product` ([20261122000001_net_cost.sql:149-151](supabase/migrations/20261122000001_net_cost.sql)) and "Prices changed for %s at %s: ..." from goods-in pricing ([20261225000001_price_on_receive.sql:35](supabase/migrations/20261225000001_price_on_receive.sql)).
  - Excel imports log one truncated summary line that includes "prices X to Y / cost per pc X to Y" ([20261224000001_import_keeps_blanks.sql:127-143](supabase/migrations/20261224000001_import_keeps_blanks.sql)).
  - The prices actually charged survive per sale in `invoice_items.price` together with `invoices.rate`, and per delivery in `delivery_items.price_usd`.
- Costs:
  - Every change to `product_costs.cost_usd` fires the `cost_books` trigger. It posts an 'adjustment' voucher with narration "Cost of %s changed from %s to %s per %s: stock revalued" and ref = sku, but only when some stock is held, so that the revaluation is non-zero ([accounts.sql:353-380](supabase/migrations/20261011000002_accounts.sql)).
  - Net-cost changes are written to audit_log ([net_cost.sql:152-157](supabase/migrations/20261122000001_net_cost.sql)). A gross carton-cost change made in the item form logs only "Updated item X" ([net_cost.sql:159](supabase/migrations/20261122000001_net_cost.sql)).
  - Implicit cost snapshots exist in `invoice_items.cost_usd`, `grn_items.std_cost_usd`, `return_items.cost_usd` and `supplier_return_items.cost_usd`.
- Rates:
  - `settings` holds `rate` (sales rate) and `book_rate` (internal rate) ([20261022000001_two_rates.sql:8](supabase/migrations/20261022000001_two_rates.sql)), plus `fx_buy_rate` and `fx_sell_rate` ([20261129000001_money_exchange.sql:31-32](supabase/migrations/20261129000001_money_exchange.sql)).
  - Rate changes are logged only as text: "Sales rate changed %s to %s" ([two_rates.sql:33-51](supabase/migrations/20261022000001_two_rates.sql)).
  - Each invoice keeps its own `rate` and `usd_rate`, and each voucher line keeps its `rate`.

**Customers**
- There is no customer table. `invoices.customer` is free text typed at the till (1-60 characters in `sale_orders`) and becomes optional with the `customer_optional` switch ([review_flows.sql:6,13](supabase/migrations/20261007000001_review_flows.sql); [README.md:62](README.md)).
- `money_exchanges.customer` is also free text ([20261129000001_money_exchange.sql:35-55](supabase/migrations/20261129000001_money_exchange.sql)).
- Vendeurs are the only identified buyers: they have an id, phone, credit terms and a ledger.

**Other**
- `upkeep` holds expenses by type, amount, currency and rate ([schema.sql:179-187](supabase/migrations/20261006000001_schema.sql); [20261127000001_upkeep_edit.sql:48-54](supabase/migrations/20261127000001_upkeep_edit.sql)).
- `money_exchanges` records dollars changed at the counter.
- `vouchers`, `voucher_lines`, `accounts` and `account_groups` form a full double-entry ledger, Tally-style ([accounts.sql:8-116](supabase/migrations/20261011000002_accounts.sql)).
- `settings` holds `tz` (default 'Africa/Kinshasa'), `vat`, `company` jsonb (name, address, phone, email, rccm, idnat, nif, footer), `features` jsonb (the feature switches) and `shop_sales_limit_usd` ([schema.sql:9-16](supabase/migrations/20261006000001_schema.sql); [app/src/lib/types.ts:3-31](app/src/lib/types.ts)).
- No column anywhere stores shelf location, aisle, placement, expiry date or lot number. A search of the migrations for expir, shelf, aisle, placement and location found nothing relevant.

### Inferences
- Almost everything needed for sales, velocity, category, stock-on-hand and supplier-payables analysis can be computed in SQL directly from `invoices` + `invoice_items` + `products` + `product_costs` + `shop_stock` + `grns`/`grn_items` + `vouchers`/`voucher_lines`/`bill_allocations`.
- Historical stock levels (for example, stock at the start of last week) are not stored. They would have to be rebuilt by reversing sales, deliveries, arrivals, returns, GRNs, promos and adjustments from today's quantities, which is error-prone. A weekly snapshot table written by the newsletter job itself would be simpler from now on.
- Price and cost history are recoverable only in part: by parsing audit_log and voucher narration text, or by inferring from per-sale snapshots. A small `product_price_history` / `product_cost_history` trigger table would be a cheap prerequisite for the Boost pricing tips.

### Gaps
- Actual row counts, data completeness and how many clients use each optional feature (vendeurs, no_warehouse, barcode, cash_promo, stock_only) cannot be known without database access.
- I did not open every UI screen. Some app-only computed values may not be mentioned here, such as the stock valuation at selling price, which is computed client-side on the Shop stock page.

## 2. Can each "QuickSales Insights" item be powered by existing data?

### Takeaway
Most Insights items are available or mostly available. Two items are partial:
- Reorder suggestions lack supplier lead time, minimum order quantity and per-shop reorder levels.
- The bill-due-versus-unsold-stock advice has a real bill → receipt → item link, but stock is not lot-tracked, so "unsold from this bill" must be estimated (for example, FIFO). Bills entered without a goods receipt carry no items.

### Cited Findings
- **Last week's sales summary: available.**
  - `sales_report(p_from, p_to, p_shop)` already returns:
    - `n`, `total` (CDF), `total_usd`
    - a cash/credit split
    - `disc`, `vat`, `items`, the `edited` count
    - `profit_usd` (Admin only)
    - `by_day`, `top` (15 items), `by_category`, `by_cashier`
    - per-shop `slips`: collected, returned, vendeur payments, FX, expenses
  - See [supabase/migrations/20261228000001_sales_cash_credit.sql:13-120](supabase/migrations/20261228000001_sales_cash_credit.sql).
- **Category-wise reports: available, with one caveat.** `sales_report.by_category` groups by `p.category`, "the item's category now", so re-categorising an item rewrites history ([20261228000001_sales_cash_credit.sql:82-84](supabase/migrations/20261228000001_sales_cash_credit.sql)). Seasonal categories have `seasonal` and `season_months` ([20261011000001_catalogue.sql:6-12](supabase/migrations/20261011000001_catalogue.sql)).
- **What moved vs. what didn't, week over week: available.**
  - `item_sales(p_from, p_to, p_shop, p_credit)` returns pcs sold per shop and item plus current shop stock ([20261229000001_store_vendeurs.sql:493-521](supabase/migrations/20261229000001_store_vendeurs.sql)).
  - `stock_report(p_from, p_to, p_shop)` returns `in_qty`, `ret_qty`, `sold_qty`, `sold_usd` and `sold_cost` per item ([store_vendeurs.sql:523-568](supabase/migrations/20261229000001_store_vendeurs.sql)).
  - Running either twice (this week and last week) gives the comparison.
  - Units are normalised to pcs as `qty * mult`, or `qty / pieces_per_set` for pieces of a set (same functions).
- **Unexpected spikes: available, but baselines are short.**
  - `invoices.t` gives day and hour granularity per item, shop and till.
  - A trailing baseline needs several weeks of history (see section 5).
  - `item_ranks` already computes 30-day sales per item ([20261209000001_faster.sql:28-48](supabase/migrations/20261209000001_faster.sql)).
- **Stock levels: available for now only.**
  - Central store `products.wh_qty`; shops `shop_stock.qty` ([schema.sql:56,69-75](supabase/migrations/20261006000001_schema.sql)).
  - Goods already sent on pending deliveries count as promised ([README.md:37](README.md); `app.available` in [20261007000001_review_flows.sql](supabase/migrations/20261007000001_review_flows.sql)).
  - Negative quantities mean "sold on order" ([deploy/DEPLOY.md §7](deploy/DEPLOY.md)).
  - No historical snapshots are kept.
- **Reorder suggestions for fast movers with low stock: partial.**
  - Available:
    - velocity from `item_ranks` (30 days) and `item_sales`
    - current stock
    - `products.reorder`, a threshold for the central store only. The Admin dashboard lists "Low stock in the store" where `wh_qty <= reorder` ([app/src/pages/Admin.tsx:30,47](app/src/pages/Admin.tsx)). It defaults to 20 in the item form ([app/src/pages/Inventory.tsx:101,179](app/src/pages/Inventory.tsx)) or to per_carton on Excel import ([supabase/migrations/20261006000003_functions.sql:295](supabase/migrations/20261006000003_functions.sql)).
    - `per_carton` as the order multiple
    - `supplier_items`, which says who supplies the item
    - shop demand from `stock_requests` / `stock_request_items` (`qty`, `approved_qty`)
  - Missing:
    - reorder levels per shop
    - supplier lead time. There are no purchase orders, and GRNs record only `received_at`.
    - supplier MOQ and supplier price per item
    - a record of stock-outs or lost sales. Negative stock is the only proxy.
- **Slow or dead stock in the last month: available.**
  - Items with stock above 0 in `products.wh_qty` or `shop_stock.qty` and no `invoice_items` rows in 30 days. Value them at cost (`product_costs.cost_usd`) or at selling price (`products.*_usd` × rate).
  - The last receipt date comes from `grns.received_at`, `purchases.at`, `stock_arrivals.at` or `deliveries.received_at`.
  - Out-of-season categories can be excluded with `item_ranks.in_season` ([20261209000001_faster.sql:30-48](supabase/migrations/20261209000001_faster.sql)).
  - Expiry dates are not available: no column exists.
- **Supplier bill due soon with stock still unsold → reorder, return or ask for more credit: partial, though largely available.**
  - What exists:
    - `payables(p_as_of)` lists, per supplier, each outstanding bill with `bill_ref`, `due_date`, `amount`, `outstanding` and `days_overdue`, plus the supplier's `credit_days` and `phone` ([accounts.sql:808-826](supabase/migrations/20261011000002_accounts.sql)).
    - The link from bill to item: `grns.bill_voucher_id` → `grn_items(product_id, qty, std_cost_usd)` ([20261024000001_supplier_returns.sql:187](supabase/migrations/20261024000001_supplier_returns.sql); [accounts.sql:118-135](supabase/migrations/20261011000002_accounts.sql)).
    - Supplier contact and terms in `suppliers` (credit_days, credit_limit, phone, email).
    - Past returns per supplier in `supplier_returns` (kind 'return' or 'short').
  - Limits:
    - A bill entered without a GRN (supplier plus a ledger to charge) has no item lines ([supplier_returns.sql:165-169](supabase/migrations/20261024000001_supplier_returns.sql)).
    - Stock is fungible: there is no lot or batch tracking, so units "still unsold from this bill" need a FIFO or "sold since received_at" estimate.
    - Supplier return and credit-extension policies are not stored (free-text `notes` only).

### Inferences
- A practical "bill due / unsold" rule:
  1. For each bill with outstanding > 0 and due within N days, take its GRN's items.
  2. Compare each GRN qty with pcs sold since `grns.received_at` across all locations, and with current stock.
  3. Flag items where sell-through is below X%.
  4. Suggest "ask for extension" when the stock value on hand exceeds the outstanding amount, "return" when the item is dead, and "reorder" when sell-through is high and stock is low.
- Reorder quantities can only be heuristic (for example, weeks of cover × velocity, rounded to cartons). Without lead times, any "reorder by date" claim would be invented.

### Gaps
- Whether clients actually enter bills against GRNs, as opposed to bills without goods, and how often, cannot be checked without data.
- Supplier lead times and MOQs: there is nowhere in the app to capture them.

## 3. Can each "QuickSales Boost" item be powered by existing data?

### Takeaway
- Quiet hours and days are computable from `invoices.t` (a timestamptz) per shop and per till, in the configured `settings.tz`. The caveats are till clocks, the approval flow and back-dated credit sales.
- Placement and visibility advice has no data: there is no shelf, view or search log. Only proxies exist.
- Price-increase and cost-drop advice is partial. Current prices, costs and velocity exist, but there is no structured price or cost history and no elasticity or competitor data.
- Typed customer names are too unreliable for customer analytics. Vendeurs are well identified.

### Cited Findings
- **Quiet hours and days: available, with caveats.**
  - `invoices.t` is described in the schema as "time of sale on the till", next to `received_at` (server). Index `invoices_shop_t (shop_id, t desc)` ([schema.sql:138-139,153](supabase/migrations/20261006000001_schema.sql)). `settings.tz` defaults to 'Africa/Kinshasa' ([schema.sql:12](supabase/migrations/20261006000001_schema.sql)).
  - The server accepts the till's `t` and only clamps it if it is more than 10 minutes in the future ([20261211000001_sold_by_weight.sql:153-154](supabase/migrations/20261211000001_sold_by_weight.sql)). A wrong till clock in the past direction is not corrected.
  - For orders approved by the Shop Admin, `invoices.t` is set when the invoice is submitted. The order's own time is kept in `sale_orders.created_at`, which is clamped to now ([sold_by_weight.sql:303-305](supabase/migrations/20261211000001_sold_by_weight.sql)).
  - Credit sales to vendeurs take `t` from the client and can be dated on an earlier day ("dated DD/MM/YYYY") ([20261229000001_store_vendeurs.sql, vendeur_sale lines 35-72](supabase/migrations/20261229000001_store_vendeurs.sql)). They should be excluded from hour-of-day analysis.
  - No footfall, visitor counts or opening hours are stored. Quiet hours can only be derived from transaction counts and values.
- **Offers to fill quiet hours: partial.**
  - Invoice-level discounts (`disc_pct` up to 30%, `disc`) and promo items (`vendeur_promos` with `invoice_no` for cash promos) are recorded and can be analysed by hour.
  - The app has no time-bound offers, coupons, loyalty or happy-hour pricing. Prices are locked and set only by the Admin ([README.md:49](README.md)).
- **Items with potential that need better placement: not available directly.**
  - No shelf or placement data exists (section 1).
  - No product-view, search or price-check logs were found. The till search is local.
  - Proxies that exist:
    - Cross-shop disparity: the same item sells in shop A while shop B holds stock (`item_sales` per shop).
    - High-margin items with low velocity (`product_costs` vs. `products` prices and sales).
    - Items cleared or removed at the till: `open_sales.lines`, and passcode-logged removals in audit_log ([20261230000001_open_sales.sql](supabase/migrations/20261230000001_open_sales.sql); [README.md:54,60](README.md)).
  - The till and inventory lists put the 30-day best sellers first, marked "Hot" ([README.md:32](README.md)), and the till shows only the first 60 tiles ([README.md:47](README.md)). On-screen visibility therefore already favours fast movers.
- **Price increases on very fast movers: partial.**
  - Velocity, current prices per unit (`price_usd`, `half_dozen_usd`, `dozen_usd`, `carton_usd`, `piece_usd`) and cost (`product_costs.cost_usd`) are available, so margins can be computed.
  - Shop prices in CDF are USD × sales rate, rounded up to 50 CDF ([README.md:70](README.md)).
  - A price-below-cost check exists ([20261223000001_price_below_cost.sql](supabase/migrations/20261223000001_price_below_cost.sql)).
  - Missing: a structured price history (audit_log text only), competitor prices and elasticity. History is also too short to measure the effect of past price changes.
- **Price adjustment when the cost price drops: partial.**
  - Only the current cost is stored (`product_costs`).
  - Cost-change events can be reconstructed from:
    - 'adjustment' voucher narrations "Cost of X changed from $A to $B per pcs: stock revalued". These are written only when some stock is held ([accounts.sql:353-380](supabase/migrations/20261011000002_accounts.sql)).
    - `invoice_items.cost_usd` and `grn_items.std_cost_usd` snapshots
    - audit_log text for net-cost and Excel-import changes ([net_cost.sql:149-159](supabase/migrations/20261122000001_net_cost.sql); [import_keeps_blanks.sql:127-143](supabase/migrations/20261224000001_import_keeps_blanks.sql))
  - The supplier's own invoice price per item is not stored. Bills that came in below item cost show only as a credit to PPV for the whole bill ([supplier_returns.sql:176-180](supabase/migrations/20261024000001_supplier_returns.sql)).
- **Customer analytics: not viable for walk-in customers.**
  - `invoices.customer` is free text and optional. No phone, id or loyalty number is captured ([review_flows.sql:6](supabase/migrations/20261007000001_review_flows.sql); [README.md:20,62](README.md)).
  - Vendeurs (resellers) are identified: id, phone, credit sales with item lines, payments, overdue status ([vendeurs.sql:28-69](supabase/migrations/20261122000002_vendeurs.sql)). Vendeur-level insights are viable: top vendeurs, what they buy, overdue amounts, slowing buyers.

### Inferences
- An hour × weekday heatmap per shop (count, value, average basket) is straightforward. To keep it clean:
  - Filter on `vendeur_id is null`.
  - Use only invoices whose `received_at - t` is small, or accept device time.
  - Optionally use `sale_orders.created_at` as the "customer arrived" time for approval-flow shops.
- "Placement" tips would have to be framed as hypotheses built from cross-shop or margin proxies, or the app would need a placement or display field and a promo/position log.
- Cost-drop tips would be far more reliable after adding a cost-history trigger on `product_costs` (old cost, new cost, at, by, source) and a price-history trigger on `products`. Both are low-effort, given the existing `cost_books` and `product_touch` triggers ([20261209000001_faster.sql:20-25](supabase/migrations/20261209000001_faster.sql)).

### Gaps
- Whether till PCs keep accurate clocks, and how many sales go through the approval flow versus direct selling (`till_sells` feature), cannot be checked without data.
- No evidence was found of any log of price-check lookups or ticket printing, so these cannot serve as interest signals.

## 4. What reports and SQL functions exist that the newsletters could reuse?

### Takeaway
QuickSales already has server-side SQL report functions for sales summaries, category sales, item sales with stock, a stock movement report, 30-day hot items, payables with due dates, P&L and books, shift end and day end, vendeur collections and debtors, and promos. These cover the core of "Insights". However, every function checks that the caller is an active Admin (or another named role) through `auth.uid()`. A server-side newsletter job would need to impersonate an Admin or use new service-only functions.

### Cited Findings
- **Sales**
  - `public.sales_report(date, date, uuid)`, roles admin and shopadmin, with Shop Admin figures capped by `shop_sales_limit_usd` ([20261228000001_sales_cash_credit.sql](supabase/migrations/20261228000001_sales_cash_credit.sql)). The UI is "Sales report", "Sales by category" pie ([app/src/components/CategoryChart.tsx](app/src/components/CategoryChart.tsx)) and "Sales: cash and credit" ([app/src/pages/Reports.tsx:170-198](app/src/pages/Reports.tsx); [README.md:51,59](README.md)).
  - `public.invoice_totals` / `open_invoices` serve the invoice list pages ([20261222000001_invoice_pages.sql:104](supabase/migrations/20261222000001_invoice_pages.sql)).
- **Item and stock**
  - `public.item_sales(...)` feeds "Stock and average sales" (average per month per item and shop) and "credit sales by item" in Collections ([20261229000001_store_vendeurs.sql:493](supabase/migrations/20261229000001_store_vendeurs.sql); [app/src/components/AdminReports.tsx:96-136](app/src/components/AdminReports.tsx); [app/src/lib/reports.ts:73-104](app/src/lib/reports.ts); [README.md:52](README.md)).
  - `public.stock_report(...)` gives in, returned and sold quantities and values per item ([store_vendeurs.sql:523](supabase/migrations/20261229000001_store_vendeurs.sql)).
  - `public.item_ranks(uuid)` gives 30-day sales per item and in-season status ([20261209000001_faster.sql:28](supabase/migrations/20261209000001_faster.sql)).
  - The Admin dashboard has a "Low stock in the store" card ([app/src/pages/Admin.tsx:30,47](app/src/pages/Admin.tsx)).
  - Shop stock valuation at cost and at selling price, the stock count sheet and the valuation print are on the Shop stock page ([README.md:31,35](README.md)).
- **Books**
  - `profit_loss(date, date)`, `balance_sheet(date)`, `trial_balance`, `day_book`, `account_statement`, `ledger_list` and `cash_book` (daily cash report per shop) ([accounts.sql:764-806](supabase/migrations/20261011000002_accounts.sql); [20261129000001_money_exchange.sql:437](supabase/migrations/20261129000001_money_exchange.sql)).
  - `payables(date)` lists supplier bills by age with due dates and outstanding amounts ([accounts.sql:808-826](supabase/migrations/20261011000002_accounts.sql)).
- **Shift and day end**
  - `shift_end_report` (stored in `shift_closes`) ([20261215000001_shift_period_tills.sql:190](supabase/migrations/20261215000001_shift_period_tills.sql)) and `day_end_report` ([20261111000003_shop_passcodes.sql:115](supabase/migrations/20261111000003_shop_passcodes.sql)).
- **Vendeurs**
  - `vendeur_list`, `vendeur_statement` and `vendeur_collections` (payments over dates, plus average credit sales per month by item over more than a month) ([20261231000001_vendeur_paid_on.sql:145](supabase/migrations/20261231000001_vendeur_paid_on.sql); [README.md:58](README.md)).
  - The debtors aging buckets (Current, 1-10, 11-30, 31-60, 61-90, 91+) are computed client-side in `app/src/lib/reports.ts` (`AGES`, `debtors()`, `debtorsHTML`) ([app/src/lib/reports.ts:27-52](app/src/lib/reports.ts)).
- **Promos**
  - `promo_report` (monthly) and `promo_report_range` ([20261202000001_usd_credit_grn_edit_cash_promo.sql:553](supabase/migrations/20261202000001_usd_credit_grn_edit_cash_promo.sql); [20261220000001_promo_report_dates.sql:102](supabase/migrations/20261220000001_promo_report_dates.sql)).
- **Other**
  - `open_sales_list` (not-finished and cleared sales), `exchange_list` (money exchange), `supplier_return_values` and `grn_detail`.
- **Access model**
  - `app.req(roles…)` selects the profile where `id = auth.uid() and active` and raises "You do not have permission" otherwise ([supabase/migrations/20261006000003_functions.sql:5-13](supabase/migrations/20261006000003_functions.sql)).
  - `item_sales`, `stock_report`, `profit_loss` and `payables` require 'admin' ([store_vendeurs.sql:493-496,523-526](supabase/migrations/20261229000001_store_vendeurs.sql); [accounts.sql:764-767,808-811](supabase/migrations/20261011000002_accounts.sql)).
- **Output formats**
  - Report HTML builders are plain TypeScript functions that return HTML strings: `itemSalesHTML`, `debtorsHTML`, `collectionsBody` and others in `app/src/lib/reports.ts`, plus the print layouts in `app/src/lib/print.ts` (54 KB).
  - Excel output is a hand-rolled .xlsx writer in `app/src/lib/excel.ts` / `xlsx.ts` ([app/src/lib/excel.ts:23,83-86](app/src/lib/excel.ts)).

### Inferences
- The newsletter's numeric core can reuse:
  - `sales_report` for the summary, by-category and by-day figures
  - `item_sales` / `stock_report` for movers, non-movers and dead stock
  - `item_ranks` for fast movers
  - `payables` for bills due
  - `vendeur_collections` / `vendeur_list` for credit
- A job connected straight to Postgres, for example through the temporary DB login in `ops/clients.mjs`, would have to set the JWT claims to the Admin's uuid inside a transaction so that `auth.uid()` resolves. Alternatively, a parallel set of `newsletter_*` SQL functions could be granted only to service_role.
- The pure HTML builders in `lib/reports.ts` could be imported into a Node job to render email bodies in the app's existing style.

### Gaps
- I did not read the full bodies of `shift_end_report`, `cash_book`, `vendeur_collections` or `promo_report`. Their exact JSON shapes should be confirmed before reuse.

## 5. How much history exists, and what data-quality issues matter?

### Takeaway
- Expect short histories: weeks to a few months per client.
  - The system's first schema migration is labelled 2026-10-06.
  - Each client wipes test transactions at go-live.
  - Only two clients are documented.
- The main data-quality risks:
  - till-clock timestamps and late offline sync
  - invoices edited in place and hard-deleted
  - negative "on order" stock and stock resets
  - category as it is now, not at the time of sale
  - two different CDF→USD bases
  - net vs. gross cost revaluations

### Cited Findings
- **History**
  - The first migration is `20261006000001_schema.sql` ("SIM Smart Invoice Management: core schema"). Migration file labels run up to `20270101000001`, which is after today's date (2026-12-10), so the labels are sequence numbers, not reliable dates ([supabase/migrations/](supabase/migrations/)).
  - The local git clone is shallow (`git rev-parse --is-shallow-repository` = true). Its first visible commit is dated 2026-11-28 (PR #76) and the last 2026-12-08, so the start date of the project cannot be confirmed from git.
  - `supabase/scripts/reset_go_live.sql` clears "invoices, orders, deliveries, goods in, returns ..., supplier bills, payments, every voucher, all stock" when a client goes live ([deploy/DEPLOY.md §7, lines 389-402](deploy/DEPLOY.md)).
  - "The live database keeps all data for ever" ([deploy/DEPLOY.md:423](deploy/DEPLOY.md)).
  - DEPLOY.md lists Client 1, not yet moved to the shared site, and Client 2 (`sapcongo.getquicksales.com`) ([deploy/DEPLOY.md:236-239](deploy/DEPLOY.md)).
- **Offline tills**
  - Sales are queued in an IndexedDB outbox and sent oldest-first when the connection returns ([app/src/offline/sync.ts:1-25](app/src/offline/sync.ts); [README.md:48](README.md)).
  - Shift reports deliberately count by arrival, so "a sale sent late from a till that was offline goes in the next shift" ([README.md:56](README.md)).
  - `invoices.t` is device time; `received_at` is server time ([schema.sql:138-139](supabase/migrations/20261006000001_schema.sql)).
- **Edits and deletes**
  - `edit_invoice` changes lines in place, and `invoice_edits` keeps only the totals and a reason ([schema.sql:168-177](supabase/migrations/20261006000001_schema.sql)).
  - A cash sale can be edited only on its day. Credit sales can be edited later when `credit_edit` is on ([README.md:53](README.md)).
  - `delete_invoice` deletes the invoice row and its vouchers outright. Only an audit_log text line remains ([20261015000001_shop_changes.sql:154-172](supabase/migrations/20261015000001_shop_changes.sql)).
  - Figures for a past week can therefore change after a newsletter has been sent.
- **Stock integrity**
  - Negative "on order" stock is possible.
  - The "Clear all stock of one client" workflow exists "when a client's stock figures are wrong" ([deploy/DEPLOY.md:404-419](deploy/DEPLOY.md); [.github/workflows/zero-stock.yml](.github/workflows/zero-stock.yml)).
  - Shops have no stock-count adjustment function. Only the central store's `adjust_stock` exists ([accounts.sql:596](supabase/migrations/20261011000002_accounts.sql)).
- **Categories:** reports use the category as it is now ([sales_cash_credit.sql:82-84](supabase/migrations/20261228000001_sales_cash_credit.sql)).
- **Cost**
  - `cost_usd` is the net cost when one is set, otherwise the gross cost. Changing either revalues stock through an adjustment voucher ([README.md:26](README.md); [net_cost.sql:6-8](supabase/migrations/20261122000001_net_cost.sql)).
  - `invoice_items.cost_usd` freezes cost at the time of sale. Margins across a cost change mix the two bases.
- **Multi-currency**
  - Prices and costs are stored in USD. Invoices are in CDF with `rate` (sales rate) and `usd_rate` (internal rate at the till).
  - `sales_report.total_usd` divides by `coalesce(usd_rate, rate)`, but `profit_usd` uses `total / rate` ([sales_cash_credit.sql:54-58,71](supabase/migrations/20261228000001_sales_cash_credit.sql)).
  - Vendeur credit is kept in USD (`credit_usd`, `line_usd`) ([README.md:57](README.md)).
  - Changing the sales rate reprices every CDF price at once ([README.md:70](README.md)), so CDF price trends are confounded by rate changes.
- **Visibility rules**
  - The Shop Admin's sales figures stop at a daily limit (`settings.shop_sales_limit_usd`, default 347 USD) that the owner deliberately sets ([README.md:53](README.md); [20261111000002_shop_sales_limit.sql:16](supabase/migrations/20261111000002_shop_sales_limit.sql)).
  - Cost prices are hidden from everyone but the Admin ([schema.sql:62](supabase/migrations/20261006000001_schema.sql) comment; [README.md:18](README.md)).
- **Other quirks**
  - Central-store vendeur sales have `invoices.shop_id` null ([store_vendeurs.sql:23](supabase/migrations/20261229000001_store_vendeurs.sql)).
  - Weight items have fractional kg quantities ([sold_by_weight.sql:17-18](supabase/migrations/20261211000001_sold_by_weight.sql)).
  - Pieces of mixed sets are sold separately (`piece`, `open_pieces`).
  - `price_flag` marks invoices whose price differed from the price list ([schema.sql:152](supabase/migrations/20261006000001_schema.sql)).

### Inferences
- The newsletter job should:
  - run with a buffer, or report "data received by" using `received_at`
  - exclude or flag weeks with large late arrivals
  - state that edits and deletes after sending are not reflected
- With only weeks of history, "spike" and "week over week" logic needs minimum-volume thresholds, and the first issues should avoid claims based on seasonality.
- **Audience matters.** Sending full sales totals or costs to a Shop Admin would contradict the owner-configured sales cap and the cost secrecy. The newsletter should go only to the business owner or Admin, unless a filtered per-shop edition is designed.
- Use USD consistently, and pick one conversion (preferably `coalesce(usd_rate, rate)`, as the sales report does).

### Gaps
- Real go-live dates, invoice volumes, how often invoices are edited or deleted, offline lag distributions and the number of active clients are unknown without database or control-project access.

## 6. What infrastructure exists for scheduled jobs, email, WhatsApp/SMS, PDF and multi-tenant delivery?

### Takeaway
- **One database per client.** Each client is a separate Supabase project. A central "control" project lists the tenants with their project refs and signup contacts (email, phone, language).
- **Cross-client scheduled jobs.** GitHub Actions cron workflows already loop over every client through `ops/clients.mjs`, using temporary Management-API DB logins. This pattern suits a weekly newsletter.
- **Email.** Resend is already integrated, but only for signup and provisioning mail.
- **Not present:** WhatsApp or SMS APIs, pg_cron or scheduled Edge Functions, and server-side PDF generation.

### Cited Findings
- **Tenancy**
  - "Each client has their own Supabase project (their data, logins and backups are completely separate), but every client uses the same website", served at `*.getquicksales.com` ([deploy/DEPLOY.md:227-233](deploy/DEPLOY.md); [control/README.md](control/README.md)).
  - The control `tenants` table has `subdomain`, `name`, `supabase_url`, `anon_key`, `project_ref`, `backup_name`, `status` (provisioning, active, suspended) and `contact` jsonb ([control/migrations/20261122000001_tenants.sql:7-24](control/migrations/20261122000001_tenants.sql)).
  - Signup collects business, name, email, phone, subdomain, number of shops, note and `lang` ([control/supabase/functions/signup/index.ts:65-82](control/supabase/functions/signup/index.ts)).
  - Each approved client is a new Supabase Pro project, "about $10/month" ([deploy/DEPLOY.md:386](deploy/DEPLOY.md)).
  - Client 1 is "not moved yet (still its own ….vercel.app project)" ([deploy/DEPLOY.md:238](deploy/DEPLOY.md)).
- **Cross-client access**
  - `ops/clients.mjs` provides `list` (the clients from the control project) and `db-url <ref>`, a temporary database login through the Supabase Management API, so "no client's database password is stored anywhere" ([ops/clients.mjs:1-20](ops/clients.mjs)).
  - It is used by `migrate.yml` and `backup.yml` ([.github/workflows/migrate.yml](.github/workflows/migrate.yml); [.github/workflows/backup.yml](.github/workflows/backup.yml)).
- **Scheduling**
  - `backup.yml` runs on cron `17 1 * * *` (02:17 Kinshasa) plus daytime runs. `restore-test.yml` runs monthly. The others are manual or push-triggered ([.github/workflows/backup.yml:16-19](.github/workflows/backup.yml); [.github/workflows/restore-test.yml:8-9](.github/workflows/restore-test.yml)).
  - "GitHub pauses scheduled jobs in a repository that has had no commit for 60 days", and scheduled runs often start hours late ([deploy/DEPLOY.md:489](deploy/DEPLOY.md); [backup.yml header](.github/workflows/backup.yml)).
  - No `pg_cron`, `pg_net` or scheduled Edge Function was found. The client projects' Edge Functions are only `setup` and `admin-users` ([supabase/functions/](supabase/functions/); [supabase/config.toml](supabase/config.toml)).
- **Email**
  - Resend is called by fetch from `control/supabase/functions/signup/index.ts:51-53`, from `approve`, and from `ops/provision.mjs:130-148`, using `RESEND_API_KEY` and `MAIL_FROM`, with the domain getquicksales.com verified in Resend ([deploy/DEPLOY.md:338-372](deploy/DEPLOY.md)).
  - Staff logins use synthetic emails that are "never mailed" ([supabase/functions/admin-users/index.ts:43-45](supabase/functions/admin-users/index.ts)).
  - Recipients would therefore come from `tenants.contact`, or from `settings.company.email` / `phone` in each client DB.
- **WhatsApp/SMS**
  - The only WhatsApp feature is a `wa.me` click-to-chat link on the landing page (`VITE_CONTACT_WHATSAPP`) ([app/src/landing/Landing.tsx:13-15](app/src/landing/Landing.tsx); [deploy/DEPLOY.md:375](deploy/DEPLOY.md)).
  - The signup form labels the phone field "Téléphone (WhatsApp)" ([app/src/landing/i18n.ts:34](app/src/landing/i18n.ts)).
  - No SMS or WhatsApp Business API integration exists.
- **PDF and Excel**
  - Reports are printed or saved as PDF through the browser (`window.print()` in [app/src/lib/print.ts:14](app/src/lib/print.ts)). The app's runtime dependencies are only supabase-js, react-query, idb, react, react-dom and react-router-dom ([app/package.json](app/package.json)).
  - Excel files are built client-side ([app/src/lib/excel.ts](app/src/lib/excel.ts)).
- **Hosting:** a shared Vercel project, or a VPS with Docker and Caddy ([deploy/Dockerfile](deploy/Dockerfile), [deploy/Caddyfile](deploy/Caddyfile), [deploy/DEPLOY.md §3](deploy/DEPLOY.md)).
- **Secrets:** none were found in the repository. Only `app/.env.example` is present, and `ops/backup-keys/` holds public GPG keys (`owner.asc`, `ci.asc`). All real secrets are referenced as GitHub or Supabase secrets.

### Inferences
- The lowest-friction build is a new GitHub Actions workflow (or an external worker) that:
  - runs weekly per active client from `ops/clients.mjs list`
  - computes the metrics over a `db-url`
  - renders HTML
  - sends through Resend
  - optionally attaches a server-rendered PDF, which needs a new dependency
- A per-client subscription flag (paid add-on) could live in `control.tenants`, for example in a new column or in `contact`/settings jsonb.
- WhatsApp delivery would need a new integration, such as the WhatsApp Business Cloud API or a provider. Given the "(WhatsApp)" phone field and the Kinshasa market, it is likely the preferred channel.
- GitHub's cron delays and the 60-day pause make it a shaky base for a paid, time-sensitive product. A dedicated scheduler (Supabase scheduled function, Cloudflare/Vercel cron, or a VPS cron) may be more dependable.

### Gaps
- I did not verify how `approve`/provision emails are templated in French vs. English beyond `signup` (`const fr = d.lang !== 'en'`).
- No information was found on whether clients consented to receiving marketing or analytic emails.

## 7. What is the UI language, and how is currency handled?

### Takeaway
- **App language.** The working app UI is in English. Printed invoices and receipts mix in French (FACTURE MODIFIÉE, VENTE À CRÉDIT, ÉCHÉANCE, Reçu, Taux). The public landing page and signup are bilingual, French by default, and record each client's language.
- **Currency.** Money is stored in USD. Francs (CDF, whole numbers) are shown alongside, derived from two editable rates.

### Cited Findings
- **Language**
  - UI strings in the pages are English, for example "Sales report", "Day end report", "Cash sales", "Credit sales to vendeurs" ([app/src/pages/Reports.tsx:67-198](app/src/pages/Reports.tsx)). Dates and numbers use the en-GB and en-US locales ([app/src/lib/format.ts:11-17](app/src/lib/format.ts)).
  - Printed invoices include French: "VENTE À CRÉDIT · ÉCHÉANCE", "FACTURE MODIFIÉE", "Reçu", "Taux" ([app/src/lib/print.ts:105](app/src/lib/print.ts); README "FACTURE MODIFIÉE", [README.md:38](README.md)).
  - The landing i18n has full French and English strings ([app/src/landing/i18n.ts](app/src/landing/i18n.ts)). Signup emails are French unless `lang === 'en'` ([control/supabase/functions/signup/index.ts:76,111](control/supabase/functions/signup/index.ts)).
- **Currency**
  - "All cost and selling prices are stored in USD. Francs are shown as CDF everywhere."
  - The sales rate sets shop prices as USD × rate, rounded up to 50 CDF. The internal rate is used for bills, expenses and USD at the till.
  - "Each invoice keeps its Franc prices and the rate of its sale."
  - See [README.md:66-78](README.md).
  - Schema comment: "Money: USD as numeric, Francs (FC) as whole bigint" ([schema.sql:2](supabase/migrations/20261006000001_schema.sql)).
  - Voucher lines are in USD or FC, with `rate` and `base` in USD ("USD is the balancing currency") ([accounts.sql:95-107](supabase/migrations/20261011000002_accounts.sql); [README.md:46](README.md)).
  - Number format: spaces as thousands separators ([app/src/lib/format.ts:11](app/src/lib/format.ts)).

### Inferences
- The newsletter should probably be in French by default, with English optional per `tenants.contact.lang`. Figures should be shown in USD with CDF alongside, matching the app's dual display (the "Dual2" KPI tiles in [Reports.tsx](app/src/pages/Reports.tsx)).
- Category and item names are typed by clients and will appear as-is (typically French).

### Gaps
- The app has no in-app language switch. Whether the owner wants French-only newsletters is a business decision, not something the code answers.
