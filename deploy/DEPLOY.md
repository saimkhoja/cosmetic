# Deploying QuickSales

QuickSales has two parts:

| Part | Where it runs | What it holds |
|---|---|---|
| **Database, logins and server functions** | Your **Supabase Cloud** project | All data, passwords (hashed by Supabase), access rules |
| **Web app** (what people open in the browser) | Your **VPS**, served by Caddy with automatic HTTPS | Only the app files; no data, no secrets |

You need a computer with **Git**, **Node.js 22** and the **Supabase CLI** (`npm i -g supabase` or see supabase.com/docs/guides/cli) for step 1, and the VPS for step 3.

> **Keys.** The Supabase *anon* key is public by design and goes into the web app. The *service_role* key must **never** be put in the app, in `deploy/.env`, in chat or in Git: only Supabase's own Edge Functions use it, and Supabase gives it to them automatically.

---

## 1. Set up the Supabase project (once)

Use an **empty** project (no tables of your own yet). There are two ways; pick one.

### Option A: from the Supabase dashboard, nothing to install

1. **Database.** Dashboard → **SQL Editor** → **New query**. Paste the whole content of each file below and press **Run**, one file at a time, in this order. Each should end with "Success. No rows returned".
   1. `supabase/migrations/20261006000001_schema.sql`
   2. `supabase/migrations/20261006000002_rls.sql`
   3. `supabase/migrations/20261006000003_functions.sql`
   4. `supabase/migrations/20261007000001_review_flows.sql` (orders approved by the shop admin, customer names, deliveries received by the shop)
   5. `supabase/migrations/20261011000001_catalogue.sql` (categories made by the Admin, half dozen and optional carton prices, deleting and archiving items, hot items first, the till printing approved orders)
   6. `supabase/migrations/20261011000002_accounts.sql` (book keeping: suppliers, goods in and bills, payments, returns from shops, ledgers, statements and reports)
   7. `supabase/migrations/20261015000001_shop_changes.sql` (price per pc optional, changing the unit when editing an invoice, deleting an invoice or a supplier)
   8. `supabase/migrations/20261015000002_statement_order.sql` (statements and the day book list same-day entries in the order they were made)
   9. `supabase/migrations/20261016000001_stock_requests.sql` (the shop admin orders stock; the warehouse approves, edits or rejects the request)
   10. `supabase/migrations/20261018000001_supermarket.sql` (two switches in Settings, both off until the Admin turns them on: the customer name optional, and barcode scanning)
   11. `supabase/migrations/20261019000001_till_sells.sql` (a third switch: till operators sell directly, without the shop admin's approval; the activity log writes amounts in CDF)
   12. `supabase/migrations/20261020000001_cash_change.sql` (a fourth switch: the cashier enters the cash received; the till shows the change and the receipt prints both)
   13. `supabase/migrations/20261022000001_two_rates.sql` (two exchange rates: the sales rate for prices, tickets and tills, and the internal rate for suppliers, expenses and vouchers; the internal rate starts equal to today's rate)
   14. `supabase/migrations/20261023000001_usd_payment.sql` (a fifth switch: the till accepts payment in USD, CDF or both; change in CDF or whole dollars plus CDF; the day end slip shows Collected USD)
   15. `supabase/migrations/20261024000001_supplier_returns.sql` (returns to suppliers, and claims for goods a bill charges for but the warehouse did not receive)
   16. `supabase/migrations/20261025000001_one_per_carton.sql` (an item can come one pc per carton: pcs in one carton takes 1 or more)
   17. `supabase/migrations/20261026000001_multi_barcodes.sql` (an item can have several barcodes when Barcode scanning is on; also fixes the Admin's values of returns to suppliers)
   18. `supabase/migrations/20261103000001_till_invoices.sql` (the till operator's till prints the invoice when sending an order, with its own number, instead of the order slip; the shop admin's approval completes that same invoice without printing it again, unless the order was changed first)
   19. `supabase/migrations/20261103000002_discount_amount.sql` (a discount can be given as an amount in CDF as well as a percentage; the percentage of an amount is worked out from the total)
   20. `supabase/migrations/20261103000003_carton_parts.sql` (items with a carton price also sell by the half carton, at half the carton price, when it is a different number of pcs from their other units)
   21. `supabase/migrations/20261103000004_category_sales.sql` (the sales report lists each category's sales and the items sold in it, for the category chart on the Reports page)
   22. `supabase/migrations/20261107000001_more_barcodes.sql` (an item can have up to 60 barcodes instead of 10)
   23. `supabase/migrations/20261111000001_profit_on_margin.sql` (gross profit on the Reports page = sales less the cost of the goods, less 16% VAT on that margin)
   24. `supabase/migrations/20261111000002_shop_sales_limit.sql` (a limit on the sales the Shop Admin is shown: a sale worth more than 347 USD does not show in the Shop Admin's invoices, search, sales figures, report or day end slip; nothing changes for the Admin)
   25. `supabase/migrations/20261111000003_shop_passcodes.sql` (passcodes the Admin gives a Shop Admin under Users: one opens the Shop Admin's locked Invoices tab, with every invoice of the shop; the other prints the shift end report, with every sale of the day)
   26. `supabase/migrations/20261111000004_till_discount.sql` (a Discount passcode the Admin gives a till operator under Users: it unlocks the Discount button on their till, for one invoice per entry; the Shop Admin sees the discount on the order and approves it as printed)
   27. `supabase/migrations/20261111000005_shifts.sql` (shift end reports: printing today's report closes the shift and the next one starts fresh; for every till together or one till; a printed shift can be printed again; the day's sales stay combined)
   28. `supabase/migrations/20261111000006_one_copy.sql` (a switch in Settings → Till options: print one copy of each invoice, the customer's, instead of two; off by default)
   29. `supabase/migrations/20261111000007_no_warehouse.sql` (a switch in Settings → Options: no central store, so goods received from a supplier go straight into a shop you choose and the store-to-shop tabs are hidden; off by default)
   30. `supabase/migrations/20261111000008_usd_till_rate.sql` (a customer's dollars are valued at the internal rate, not the sales rate, so the Francs handed over with them are collected, printed and shown on the shift end report; the difference is booked as an exchange gain)
   31. `supabase/migrations/20261111000009_daily_sales_limit.sql` (the Shop Admin's sales figures stop at the shop's daily limit: the day's sales are counted while they fit under 347 USD, instead of only hiding single sales above it; the shift end report still has every sale)
   32. `supabase/migrations/20261111000010_usd_at_till_rate.sql` (sales in dollars are counted at the rate the till takes dollars, so the shift end report's Invoice Value USD ties with Collected USD and the Admin's sales in dollars match the cash)
   33. `supabase/migrations/20261111000011_keep_switches.sql` (saving Settings no longer turns off a switch the page did not send, so an older app still cached on a computer cannot switch off Accept payment in USD or any other option; changes no data)
   34. `supabase/migrations/20261111000012_shift_day_total.sql` (from the second shift of the day, the shift end report ends with a Total of the day line: today's shift slips added up; changes no data)
   35. `supabase/migrations/20261122000001_net_cost.sql` (an optional net cost beside the gross cost of each item: when the Admin enters one, it is the item's cost everywhere; left empty, the gross cost counts. Existing items keep their gross cost; changes no costs)
   36. `supabase/migrations/20261122000002_vendeurs.sql` (a switch in Settings → Options → Selling, off by default: the Shop Admin keeps vendeurs who take goods on credit, takes their payments, gives promo items from the stock and keeps or settles the monthly promo report (items and pieces given out); the shift end report counts goods on credit apart from the cash; changes no data)
   37. `supabase/migrations/20261122000003_shop_stock_in.sql` (with no central store, Shop stock's Add stock to shops window adds stock straight into the shops ticked, typed by hand or from an Excel file in the item template: items not in the catalogue are created from the file; booked at cost as opening stock; changes no data)
   38. `supabase/migrations/20261122000004_delete_vendeur.sql` (a vendeur created by mistake, with nothing recorded, can be deleted even when an amount owed was typed; changes no data)
   39. `supabase/migrations/20261123000001_stock_in_fix.sql` (Add stock to shops, typed or from Excel, works on the live sites: it failed with "DELETE requires a WHERE clause"; changes no data)
   40. `supabase/migrations/20261125000001_round_50.sql` (shop prices in Francs are rounded up to the next 50 FC instead of the nearest 10: 4 220 becomes 4 250, 4 260 becomes 4 300; past invoices keep their prices; changes no data)
   41. `supabase/migrations/20261125000002_shop_returns_decided.sql` (without a central store, the Admin decides where a shop's returned goods go: back to the supplier, to another shop, or thrown away)
   42. `supabase/migrations/20261126000001_vendeur_usd.sql` (vendeurs pay in dollars, Francs or both: the dollars count at the internal rate unless the Shop Admin types the taux agreed; dollars worth more than is owed get the rest back in Francs; the shift end report counts the vendeurs' dollars in Collected USD; changes no amounts)
   43. `supabase/migrations/20261127000001_upkeep_edit.sql` (eight more expense types in Store upkeep, each with its own ledger: Miscellaneous expense, Journalier (labour), Moto expense, Local staff salary, Stationery, Food expense, Local transport, Overtime; the Admin can correct an expense after saving it, and its payment voucher follows; changes no amounts)
   44. `supabase/migrations/20261127000002_stock_arrivals.sql` (without a central store, the Shop Admin is told when the Admin adds stock to their shop or receives goods into it: a notice with the items, quantities and selling prices)
   45. `supabase/migrations/20261128000001_upkeep_delete.sql` (the Admin can delete an expense in Store upkeep, with a reason: its payment voucher is cancelled and the activity log keeps what it was; changes no data)
   46. `supabase/migrations/20261129000001_money_exchange.sql` (money exchange at the shop counter, a switch in Settings → Options → Payment: the Shop Admin buys or sells dollars at the buying and selling rates set in Settings, booked between the shop's two cash ledgers with the margin as exchange gain; the shift end report and day end slip show the vendeurs' payments in USD and CDF, the money exchanged and the expenses paid from the shop's cash, taken off the balance; the Admin's daily cash report of a shop on Reports; changes no amounts)
   47. `supabase/migrations/20261130000001_round_50_fix.sql` (a round price stays round: the price is taken to the nearest 10 FC first, as it always was, then up to the next 50 FC, so 3 000 stays 3 000 instead of becoming 3 050 over a fraction of a Franc; changes no data)
   48. `supabase/migrations/20261201000001_vendeur_opening_usd.sql` (a vendeur's opening balance in USD, CDF or both: the dollars at the internal rate unless another taux is typed; changes no amounts)
   49. `supabase/migrations/20261202000001_usd_credit_grn_edit_cash_promo.sql` (vendeurs owe in USD: credit limit, balances, payments and statements in dollars; goods in corrected or deleted, waiting for the bill or billed, with stock and both vouchers following; promo items on cash sales, a switch in Settings, with the monthly promo report split into cash and credit; changes no amounts)
   50. `supabase/migrations/20261203000001_credit_at_internal_rate.sql` (a sale on credit counts in USD at the internal rate of its sale, existing ones too, booked again with the same voucher numbers)
   51. `supabase/migrations/20261204000001_import_updates_items.sql` (Inventory → Import from Excel also updates items already in the catalogue: category, prices, costs and new barcodes from the row, and adds its cartons and pcs to the store as opening stock; changes no data)
   52. `supabase/migrations/20261205000001_stock_in_with_store.sql` (Shop stock → Add stock to shops, typed or from Excel, also with a central store; changes no data)
   53. `supabase/migrations/20261206000001_vendeur_sales.sql` (goods on credit are given from Vendeurs → New sale, at the items' selling prices in USD: the vendeur owes exactly price × quantity; the Francs, a vendeur's balance in Francs and payments in Francs all at the internal rate; changes no amounts)
   54. `supabase/migrations/20261207000001_grn_units.sql` (a goods receipt remembers whether each item was counted in cartons or pcs; Enter bill shows it that way, with a unit price per carton or per pc; changes no amounts)
   55. `supabase/migrations/20261208000001_footer_100.sql` (the message at the bottom of invoices may be up to 100 characters; changes no data)
   56. `supabase/migrations/20261209000001_faster.sql` (faster with a big catalogue and many sales: the best sellers of the last 30 days are added up in one go, and three indexes; changes no data)
   57. `supabase/migrations/20261210000001_till_passcode_names.sql` (an optional Till passcode in Settings: with it on, a till operator needs it for a discount and to remove an item, lower a quantity or clear a sale; passcodes up to 15 digits; tills can be named for the shift end report; changes no amounts)
   58. `supabase/migrations/20261211000001_sold_by_weight.sql` (items sold by weight: the pc price is the price of 1 kg and the till takes the weight with up to 3 decimals, e.g. 0.555 kg; stock and invoice quantities can have decimals; changes no amounts)
   59. `supabase/migrations/20261212000001_bulk_fast.sql` (faster Excel import with a big catalogue: an index on the item code, and one opening-stock voucher and one activity line per import instead of one per item; changes no data)
   60. `supabase/migrations/20261213000001_short_barcodes.sql` (a barcode may be as short as 1 letter or digit, was 3; changes no data)
   61. `supabase/migrations/20261214000001_credit_edit_switches.sql` (credit sales edited from Vendeurs and seen there without the passcode; cash and credit sales apart in the sales report; Settings switches "Enter the bill when goods are received" and "Sell only what is in stock"; changes no data)
   62. `supabase/migrations/20261215000001_shift_period_tills.sql` (shift end report: Change time prints the sales of a chosen period without closing the shift; tills shown by their till operator's username; changes no data)
   63. `supabase/migrations/20261216000001_promo_goods_credit_edit.sql` (promo items received from a supplier: in the stock, not on the bill; Settings switch "Edit credit sales from Vendeurs", on where Vendeurs is on; changes no data)
   64. `supabase/migrations/20261217000001_grn_promo_edit.sql` (promo items of a receipt can be added, changed or taken off after it is saved, even once its bill is entered: Goods in → Correct; changes no data)
   65. `supabase/migrations/20261218000001_stock_report.sql` (Stock report on the Shop stock page: stock that came into a shop over a period, its returns and sales, valued in USD; changes no data)
   66. `supabase/migrations/20261219000001_arrivals_follow_receipts.sql` (the Shop Admin's new-stock notice follows its supplier receipt: deleted with it when not yet seen, corrected with it; changes no stock)
   67. `supabase/migrations/20261220000001_promo_report_dates.sql` (the promo report for any period, from a start date to an end date, kept or settled for that period; changes no data)
   68. `supabase/migrations/20261221000001_arrivals_corrected.sql` (a corrected supplier receipt always shows its latest quantities to the Shop Admin, and its notice shows again; changes no stock)
   69. `supabase/migrations/20261222000001_invoice_pages.sql` (Invoices tab: one page at a time with the totals of the period, and a period of dates; only today's cash sales can be edited (credit sales at any time); changes no data)
   70. `supabase/migrations/20261223000001_price_below_cost.sql` (a selling price may be set below the cost; the app flags it in red; changes no data)
   71. `supabase/migrations/20261224000001_import_keeps_blanks.sql` (Excel import: for an item already in the catalogue, an empty cost, price, pcs per carton or category keeps what the item has; changes no data)
   72. `supabase/migrations/20261225000001_price_on_receive.sql` (Settings switch "Update selling prices when goods are received": the Admin types a new selling price per pc in Receive goods; changes no data)
   73. `supabase/migrations/20261226000001_live_prices.sql` (the tills show a new price within seconds, and never miss a change to the items; changes no data)
   74. `supabase/migrations/20261227000001_vendeur_reports.sql` (the Admin's debtors, collections and average sales reports; changes no data)
   75. `supabase/migrations/20261228000001_sales_cash_credit.sql` (Reports: the Sales window lists the cash sales, the credit sales or both; the printed sales report has cash and credit together with the totals at the end; changes no data)
   76. `supabase/migrations/20261229000001_store_vendeurs.sql` (the Admin sells to the central store's own vendeurs on credit from the central store's stock and takes their payments; changes no data)
   77. `supabase/migrations/20261230000001_open_sales.sql` (the sale being rung up and the parked sales are kept through a refresh and on the server; sales cleared without being sold are listed under Reports and in the activity log; changes no data)
   78. `supabase/migrations/20261231000001_vendeur_paid_on.sql` (a vendeur's payment made on an earlier day is entered with the day it was paid, and counts on that day: statement, collections, shift end and cash reports, books)
   79. `supabase/migrations/20270101000001_till_passcode_disc.sql` (the Till passcode can be asked for discounts only: Settings → Selling → Till passcode)
   80. `supabase/migrations/20270102000001_screen_lock.sql` (Settings → Screen lock: the time without activity before the screen locks, 15 minutes to 4 hours, or never; 1 hour until changed; changes no data)
   81. `supabase/migrations/20270103000001_decimal_goods_in.sql` (goods in with decimal quantities: kg, pcs by weight, and cartons that make whole pcs)
   82. `supabase/migrations/20270104000001_decimal_deliveries.sql` (deliveries and Add stock to shops with decimal quantities; more than the central store has can be sent, on order)
   83. `supabase/migrations/20270105000001_return_to_store.sql` (with a central store the Admin decides where a shop's return goes: into the store, back to the supplier, to another shop, or thrown away)
   84. `supabase/migrations/20270106000001_cdf_commas.sql` (amounts in Francs in the activity log written with commas, 1,234,500 CDF, like the dollar amounts)
   85. `supabase/migrations/20270107000001_shop_transfers.sql` (stock transfers between shops: a Shop Admin sends goods to another shop as TRF-0001, and that shop's Shop Admin accepts or rejects them; a switch in Settings)
   86. `supabase/migrations/20270108000001_operator_shifts.sql` (the shift end report by till operator: the Shop Admin picks a person by name instead of a till, and each person has their own shifts)
   87. `supabase/migrations/20270109000001_bill_date_moves_receipt.sql` (changing the bill date of a goods receipt moves the receipt to that day: goods-in voucher, purchase history and the stock report follow)
   88. `supabase/migrations/20270110000001_grn_change_supplier.sql` (a goods receipt can be moved to another supplier when the wrong one was chosen, also with a paid bill: its goods-in voucher, bill, the payments on that bill and purchase history follow)
   89. `supabase/migrations/20270111000001_qs_name.sql` (the database's messages say QS, the app's name, instead of SIM)
   90. `supabase/migrations/20270112000001_decimal_sales.sql` (every item can be sold in decimals, e.g. 0.3, not only items sold by weight)
   91. `supabase/migrations/20270113000001_till_switches.sql` (two Settings switches, off by default: till operators see the stock, till operators print price tickets)
   92. `supabase/migrations/20270114000001_loyalty.sql` (loyalty cards and points, a Settings switch off by default)
   93. `supabase/migrations/20270115000001_loyalty_opening.sql` (the Admin makes loyalty cards with an opening balance of points)
   94. `supabase/migrations/20270116000001_loyalty_ranges.sql` (points earned come from invoice amount ranges the Admin sets)
   95. `supabase/migrations/20270117000001_loyalty_reward_pct.sql` (each range gives a reward percentage: total x % / the value of 1 point, in whole points)
   96. `supabase/migrations/20270118000001_transfer_on_order.sql` (a Shop Admin can transfer more than the shop holds to another shop, on order)
   97. `supabase/migrations/20270119000001_rls_once_per_query.sql` (the read rules ask who is signed in once per query, not once per row: faster tills; changes no data)
   98. `supabase/migrations/20270120000001_loyalty_import.sql` (loyalty card numbers with letters and digits, e.g. SM00160; the Shop Admin's Loyalty tab; loyalty cards imported from Excel)
   99. `supabase/migrations/20270121000001_loyalty_name_on_invoice.sql` (the loyalty card holder's name printed on the invoice under the card number)
   100. `supabase/migrations/20270122000001_loyalty_find_by_phone.sql` (Rewards at the till finds a loyalty card by its number or by the customer's phone number)
   101. `supabase/migrations/20270123000001_decimal_returns.sql` (returns and transfers from the shops take decimals: 0.5 kg of an item sold by weight)
   102. `supabase/migrations/20270124000001_item_insights.sql` (a read-only report of each item's weekly sales, stock and days of stock, for QS Intelligence's restock and dead stock advice)
   103. `supabase/migrations/20270125000001_loyalty_use_earned.sql` (a loyalty card can use the points a sale earns on that same sale, with its balance; using all of them leaves zero; changes no data)

   **Already running QuickSales?** Run only the files you have not run yet, in order (for example only 18 to 103). Run it **before** the new app goes live. They keep your data:
   - the categories your items already use are kept, so nothing breaks; edit or add more under **Inventory → Categories**;
   - the stock already in the store and in each shop is booked once, at cost, as the opening stock of the books (voucher OPN-00001). Sales, deliveries and expenses from before are not booked; the books start on the day you run file 6;
   - enter the opening balances (cash in hand, bank, capital, what you owe each supplier) under **Accounts → Ledgers** and **Accounts → Suppliers**.

   **Check what an installation has.** Run `supabase/scripts/check_migrations.sql` in the SQL Editor: it lists files 10 to 100 as done or MISSING and changes nothing. Never skip a file: each one rebuilds some functions from the newest version it knows, and those use what the earlier files added (for example the Reports page fails with "column inv.paid_usd does not exist", and sales fail too, when 14 was skipped). Files 18 to 21 stop with a message naming the file to run first. If one was missed, run it and then every later file again, in order (they are safe to run twice): with 14 to 17 missing, run 14, 15, 16, 17, then 18, 19, 20, 21.

   To check, run this in a new query. It should return `35 tables, 55 functions`:
   ```sql
   select (select count(*) from information_schema.tables where table_schema = 'public') || ' tables, ' ||
          (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in
            ('setup_needed','app_setup','save_settings','save_shop','mark_password_changed','save_product','import_products',
             'create_deliveries','edit_delivery','register_device','submit_invoice','edit_invoice','record_reprint','add_upkeep',
             'sales_report','submit_order','reject_order','receive_delivery','cancel_delivery','save_category','delete_category',
             'delete_product','restore_product','item_ranks','record_till_print','save_supplier','receive_goods','enter_bill',
             'post_voucher','cancel_voucher','save_account','delete_account','adjust_stock','create_return','cancel_return',
             'receive_return','account_statement','ledger_list','trial_balance','profit_loss','balance_sheet','day_book','payables',
             'delete_invoice','delete_supplier','create_stock_request','cancel_stock_request','reject_stock_request',
             'approve_stock_request','set_passcode','open_invoices','close_invoices','day_end_report','open_discount','shift_end_report')) || ' functions' as result;
   ```
2. **Edge Functions.** Dashboard → **Edge Functions** → **Deploy a new function** → **Via Editor**, twice:
   - Name **`setup`**: replace the sample code with the content of `supabase/functions/setup/index.ts`, then **Deploy**.
   - Name **`admin-users`**: the same with `supabase/functions/admin-users/index.ts`.
   - For **each** function, open its **Details** (or Settings) and turn **Verify JWT** (sometimes "Enforce JWT verification") **off**, then save. `setup` must work before anyone has a login, and `admin-users` checks the Admin's login itself.
3. **Check both functions.** Open `https://YOUR-REF.supabase.co/functions/v1/setup` in the browser, then the same with `admin-users` at the end. Each must show `{"error":"Method not allowed"}`. That means it is deployed and reachable. If you see:
   - `Missing authorization header` or `Invalid JWT`: **Verify JWT** is still on for that function. Turn it off and save.
   - `Requested function was not found`: the name is not exactly `setup` / `admin-users`. Deploy it again with the right name.
   - `BOOT_ERROR`: the code was not pasted completely. Paste the whole file again and deploy.
4. Continue with **Auth settings** below.

### Option B: with the Supabase CLI on your computer

```bash
supabase login                                   # opens the browser
supabase link --project-ref YOUR-PROJECT-REF     # the ref is in the project URL: https://YOUR-PROJECT-REF.supabase.co
supabase db push                                 # creates the tables, access rules and functions
supabase functions deploy setup --no-verify-jwt
supabase functions deploy admin-users --no-verify-jwt
```

### Auth settings (both options)

1. **Authentication → Sign In / Providers → Email**: keep Email enabled, turn **Confirm email off**.
2. **Authentication → Sign In / Providers**: turn **Allow new users to sign up off**. Only the Admin creates logins, through QuickSales.
3. **Authentication → Sign In / Providers → Email → Password requirements**: minimum length **10**, require **letters and digits**.
4. **Authentication → URL Configuration → Site URL**: `https://your-domain` (from step 3; you can set it later).
5. Optional, once the site is live: in **Edge Functions → Secrets** add `SIM_ALLOWED_ORIGIN` = `https://your-site-address`, so the functions only answer your site. Several addresses can be separated by commas; a trailing `/` does not matter.
6. **Billing**: the Pro plan includes daily database backups. Recommended for real business data.

### Keys for the web app

**Project Settings → API Keys**. You need the **Project URL** (`https://YOUR-PROJECT-REF.supabase.co`) and the **publishable** key (`sb_publishable_…`), or on older projects the **anon** key. Both are public by design. Do **not** use the **secret** / **service_role** key anywhere in QuickSales.

## 2. Try it on your computer (optional)

```bash
cd app
cp .env.example .env.local       # put your project URL and anon key in it (Settings → API)
npm install
npm run dev                      # open http://localhost:5173
```

The first visit shows the **Set up QuickSales** screen; see step 4. Anything you create here goes into the real project, so you can also do the setup from the VPS later instead.

## 3a. Or host the web app free on Vercel (no server needed)

The app is static files, so Vercel's free plan works well until you have a VPS. The settings are in `app/vercel.json`.

1. Sign in at **vercel.com** with your GitHub account (Hobby plan, free).
2. **Add New → Project**, then **Import** the `saimkhoja/cosmetic` repository. If it isn't listed, click **Adjust GitHub App Permissions** and allow this repository.
3. On the configure screen:
   - **Root Directory**: click **Edit** and choose **`app`**. This one matters.
   - **Framework Preset**: Vite. Build and output settings come from `vercel.json`; leave them as they are.
   - **Environment Variables**: add `VITE_SUPABASE_URL` = `https://YOUR-REF.supabase.co` and `VITE_SUPABASE_ANON_KEY` = your publishable (or anon) key. Keep the `VITE_` prefix (the app only receives variables named with it) and leave **Sensitive** off: both values are public by design, so Vercel's "public prefix" warning can be ignored. A Sensitive variable cannot be switched back; remove it and add it again.
4. Click **Deploy**. After a minute or two you get a link like `https://cosmetic-xxxx.vercel.app`.
5. In Supabase, set **Authentication → URL Configuration → Site URL** to that link. Optionally add the Edge Function secret `SIM_ALLOWED_ORIGIN` with the same link.

If the setup screen says a server function **could not be reached** (or "Failed to send a request to the Edge Function"), do the function check in section 1, Option A, step 3. Also make sure any `SIM_ALLOWED_ORIGIN` secret is this site's address.

Every push to `main` deploys again automatically. If you change an environment variable later, redeploy (Deployments → ⋯ → Redeploy) because the values are built into the app.

## 3. Put the web app on the VPS

A small VPS is enough (1 vCPU, 1–2 GB RAM, Ubuntu 24.04): it only serves files.

1. Point your domain (for example `name.getquicksales.com`) at the VPS: an **A record** with the VPS IP address.
2. On the VPS, install Docker: `curl -fsSL https://get.docker.com | sh`
3. Get the code and settings:
   ```bash
   git clone https://github.com/saimkhoja/cosmetic.git sim && cd sim
   cp deploy/.env.example deploy/.env
   nano deploy/.env       # SIM_DOMAIN, VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY
   ```
4. Build and start:
   ```bash
   docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
   ```
   Caddy gets the HTTPS certificate by itself within a minute (ports 80 and 443 must be open).

**Updating** after new code: `git pull && docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build`.
If the update has new files in `supabase/migrations/`, run `supabase db push` from your computer first. Tills pick up the new app automatically the next time they are online.

## 4. First run

1. Open `https://your-domain`. The **Set up QuickSales** screen appears (only on an empty project).
2. Enter your name, the Admin username and a strong password, the company details shown on invoices, the exchange rate, VAT and the shops with their 3-letter codes.
3. You are signed in as Admin. Next:
   - **Inventory → Categories** to make the categories (mark seasonal ones such as school items with the months they sell).
   - **Inventory → Import from Excel** to load the catalogue (download the template there), or add items one by one. A category named in the sheet that does not exist yet is created.
   - **Accounts → Suppliers** to add the suppliers with their credit days and the items each one supplies, and **Accounts → Ledgers** for the opening balances (cash, bank, capital).
   - **Users → Create login** for the warehouse operator, each shop admin and each till operator. Give each person their username and first password; QuickSales makes them choose their own at their first sign-in.
   - **Deliveries → New delivery** to put stock into the shops.

## 5. Setting up each till

- Open `https://your-domain` in **Chrome** on the till PC and sign in **while online** once. This loads the items onto the till and registers it (it gets a till code such as T1; invoice numbers look like `GOM-T1-000123`).
- Chrome menu → **Install QuickSales** to put it on the desktop like an app.
- **One-tap printing**: by default the browser shows its print dialog. To print straight to the receipt printer, set it as the Windows default printer and start Chrome with `--kiosk-printing`, for example a desktop shortcut to
  `"C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=https://your-domain/till`
  Close every Chrome window before using the shortcut: the flag only takes effect when Chrome starts fresh.
- **Auto-cut**: invoices and day end slips print on an 80 mm page as long as the receipt, one page per copy (customer and shop). Install the printer maker's Windows driver (not "Generic / Text Only") and in the printer's **Printing preferences** set the paper to the 80 mm roll and **Paper cut** to cut at the end of each page (on some drivers "Cut each page" or "Page end cut"; on Xprinter, *Printer Settings → Paper Cutter: Cut paper per page* and *Paper Saving: Both*, set under Advanced → Printing Defaults so it applies to every Windows user). Each copy is a page, so cutting per job would leave the copies joined. Each copy then prints and is cut just under its last line, with no print window.
- **Price tickets on the receipt printer** (shelf, big and small tickets) work the same way: each ticket is a page of its own, upright, with the ticket at its top and white paper below. With **Paper saving** on (Xprinter: *Paper Saving: Both*) the white is skipped and the paper is cut just under the ticket; without it, each ticket takes about 8 cm of roll. Print from **Chrome** (not Safari), and in Chrome's print window, under **More settings**, untick **Headers and footers**, so no date or web address is printed around the ticket. Each ticket is also sent as a print job of its own, so a printer that cuts only at the end of a job (Epson *Feed and Cut: Document[Feed, Cut]*) still cuts under every ticket. Without `--kiosk-printing` the print window comes up once per ticket; **Stop printing** in the tickets window skips the rest. The 50 x 30 mm label printer still takes all the tickets in one job.
- **Without internet** the till keeps selling and printing. Sales are kept on the till and sent automatically when the connection returns; the pill at the top shows how many are waiting. Do not clear the browser data on a till that shows sales waiting.

## 6. Clients on getquicksales.com (one site, a database each)

Each client has **their own Supabase project** (their data, logins and backups are completely separate), but every client
uses **the same website**: one Vercel project answers for `*.getquicksales.com`, and the address picks the database.
`sapcongo.getquicksales.com` asks the **control project** (a short list of clients, see `control/README.md`) where
sapcongo's database is, and the device remembers the answer so it also opens offline.

So a new client needs **no Vercel project, no DNS record and no build**, and one push to `main` updates every client's site.

| Client | Address | Backup name |
|---|---|---|
| Client 1 | not moved yet (still its own `….vercel.app` project) | `client1` |
| Client 2 | `https://sapcongo.getquicksales.com` | `client2` |

### 6a. Setting up the shared site (once)

1. **Control project**: set it up as in `control/README.md` (a new Supabase project, one SQL file). Write down its URL and public key.
2. **Vercel → Add New → Project** → import `saimkhoja/cosmetic`, Root Directory `app`, name e.g. `quicksales`.
   Environment variables: `VITE_CONTROL_URL` and `VITE_CONTROL_ANON_KEY` = the **control** project's values.
   **Do not** set `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` here: they would send every address to that one database.
3. **Wildcard domain.** Vercel can only give `*.getquicksales.com` HTTPS when it runs the domain's DNS:
   1. Vercel → **Domains** → add `getquicksales.com`. Before changing anything at the registrar, open its DNS page there
      and **copy every record that is not a QuickSales site** (email MX and TXT records above all) into Vercel → Domains →
      `getquicksales.com` → **DNS Records**. Records you leave behind stop working when the nameservers move.
   2. At the registrar, change the **nameservers** to the two Vercel shows. This can take up to a day; Vercel then shows the domain as valid.
   3. In the `quicksales` project → **Settings → Domains → Add** `*.getquicksales.com`.
   Subdomains already added to a client's old Vercel project (such as `sapcongo`) keep going to that project: a named
   subdomain wins over the wildcard. That is how the existing clients move one at a time (6c).
4. **Try it** before moving anyone: add a test row with `control/scripts/add_tenant.sql` for a throwaway subdomain (e.g.
   `trial1`) pointing at a **new, empty** Supabase project, open `https://trial1.getquicksales.com`: the **Set up QuickSales** screen
   appears. An address no client has shows "No shop at this address".

### 6b. Adding a client by hand

New clients normally come through the signup form (6d), which does all of this by itself. By hand:


1. **New Supabase project** in the client's name, in the same Supabase account as the others. Do only the **Auth settings**
   of section 1 by hand. Set **Site URL** to `https://<subdomain>.getquicksales.com`.
2. **Control project → SQL Editor**: `control/scripts/add_tenant.sql` with the subdomain, business name, the new project's
   URL, public key, **ref** and a **backup name** (e.g. `client3`). The address works straight away.
3. **GitHub → Actions → Update client databases → Run workflow**: mode **apply**, client = the subdomain, tick
   **Also deploy the Edge Functions**. It runs every migration file on the empty database and deploys `setup` and
   `admin-users` with Verify JWT off. (Instead of pasting the files into the SQL Editor; don't do both.)
4. **Backups**: nothing to do. The nightly backup picks the client up by itself (into `daily/<backup name>/`), and the
   bucket's rules (section 8) already cover it.
5. Send the client `https://<subdomain>.getquicksales.com`. The **Set up QuickSales** screen asks for their name, Admin
   username and password, company details, rate, VAT and their shops (section 4). Their Admin then creates the other logins.

Features they need are turned on under **Settings → Till options**:
- **Customer name optional**: walk-in sales and orders without typing a name. The invoice then has no Client line, and lists show "Walk-in".
- **Till operators sell directly**: the till operator takes the cash and prints the invoice without the shop admin approving an order. Only the shop admin gives discounts; the invoice names the till operator as the Sales Person.
- **Enter the cash received**: under "To pay" the cashier types the amount the customer gives (or taps Exact or a round note); the till shows the change to give and won't print until the cash covers the total. The receipt prints "Cash received" and "Change".
- **Accept payment in USD (and CDF)**: the till shows what is due in USD at the sales rate; the cashier enters the dollars and/or Francs received (or taps a note), sees what is still due or the change, and can give whole dollars back with the rest in CDF. The receipt shows Paid USD, Paid CDF, the rate and the change; the dollars go to the shop's "Cash USD" ledger and the day end slip shows Collected USD and Collected CDF.
   - **Barcode scanning** (several barcodes per item, "+ Add another barcode" in the item form; several in one Excel cell separated with ;): a Barcode field in the item form and a `Barcode` column in the Excel template. At the till a USB scanner (it works as a keyboard, no driver needed) scans into the search box: the item goes into the sale as 1 pc, and the unit can be changed in the cart. Price check finds barcodes too.

### 6c. Moving an existing client onto the shared site

**Client 2 (`sapcongo.getquicksales.com`)**: the address stays the same, so the tills keep everything they hold on the device.
1. Add sapcongo to the control project (`add_tenant.sql`, with client 2's URL and public key; backup name `client2`).
2. In client 2's **old** Vercel project → **Settings → Domains**, remove `sapcongo.getquicksales.com`. The wildcard now answers
   for it within a minute or two. Open it: it shows the client's normal sign-in page.
3. Keep the old Vercel project for a week as a way back (add the domain to it again), then delete it.

**Client 1** (still on its `….vercel.app` address): add it to the control project with its new subdomain, then follow
*Changing a client's address* below: a new address is a new site to the browser.

### Changing a client's address

No data is touched; items, stock, invoices, logins and Settings all stay in the client's Supabase project.

1. **Control project**: `update public.tenants set subdomain = 'newname' where subdomain = 'oldname';` (or add the client with
   `add_tenant.sql` if it was not listed yet). The new address works straight away.
2. **Supabase** (the client's project): **Authentication → URL Configuration → Site URL** = the new address. If `SIM_ALLOWED_ORIGIN`
   is set (Edge Functions → Secrets), list the new address and, during the changeover, the old one too, separated by a comma.
3. **Tills.** What a till keeps on the device does not follow to a new address. On each till, while still on the **old** address:
   nothing waiting to send, no parked sales. Then sign in **online** at the new address (the till registers again with a new code,
   e.g. T3, and its invoice numbers continue under that code), install the app from it, and point the `--kiosk-printing` shortcut
   at `https://new-address/till`.
4. **Only when every till has moved**: leave only the new address in `SIM_ALLOWED_ORIGIN`. A client that had its own Vercel
   project: set its old `….vercel.app` domain to **Redirect to** the new address (308) instead of deleting that project.
   Vercel only redirects to a domain of the same project, so when the new address is on the shared site the redirect is
   in `app/vercel.json` instead (`redirects`, matched on the old host; client 1: `cosmetic-live-app.vercel.app` →
   `karishma.getquicksales.com`). It leaves the app's own files (`/assets/`, `sw.js`, `workbox-…`) unredirected, so a device
   that still has the old address saved keeps updating instead of getting stuck.

### Updating every client

A push to `main` updates everyone:

- **The site**: the shared Vercel project redeploys, for every client at once.
- **The databases**: if the push adds a file to `supabase/migrations` (or changes `supabase/functions`), the
  **Update client databases** workflow (`.github/workflows/migrate.yml`) runs for every client in the control project:
  it backs up the database to R2 (`daily/<folder>/…-before-update.dump.gpg`), runs only the new files, each in its own
  transaction, and records them (Supabase → Database → Migrations shows them). Changed functions are deployed after.
  Clients run side by side; one failing does not stop the others.
- Check **GitHub → Actions → Update client databases**: each client is a line with a summary. A red client is left
  exactly as before the file that failed (that file is rolled back; the ones before it stay). Fix the file in a new commit.

Rules for migration files, which the workflow enforces:
- **Never run a migration file by hand in the SQL Editor any more.** The workflow keeps the record of what ran; a file
  run by hand is not in it, and would run a second time.
- A new file always gets a **newer number** than every file before it (`YYYYMMDDhhmmss_name.sql`, today's date). A file
  older than one a client already has is refused, because it could put back older versions of functions.
- The app must keep working on a database that has not got the newest file yet, as before.

To see what a run would do without changing anything: **Run workflow** with mode **plan**. The first time each existing
client is seen, it is checked with `supabase/scripts/check_migrations.sql` and recorded as complete (it was set up by hand).

**Looking into a client's figures.** **Actions → Read-only client query → Run workflow**: the client's subdomain, a query
(the files in `supabase/scripts/queries`) and, if it takes one, a parameter. The result is in the run's summary. The query
runs in a read-only transaction that is rolled back, so it never changes anything, and only the queries in that folder
can run. `supplier_balance` breaks down what the Suppliers tab shows as *We owe* (opening balance, bills, payments,
returns, VAT) next to the goods received at item cost in the central store and each shop; its parameter is the start of
the supplier name.

### 6d. Signups on getquicksales.com (setting up once)

`getquicksales.com` shows the landing page (French and English) with a signup form. Each signup emails you a link;
**Approve** on that page sets the client up by itself (their own Supabase project, the migrations, the functions) and
emails them their address, in about 5 minutes. How it works: `control/README.md`, *Signups from getquicksales.com*.

1. **Email (Resend).** Sign up at resend.com → **Domains → Add domain** `getquicksales.com`. Resend shows a few DNS records
   (TXT and MX for a `send` name, a DKIM TXT): add each in Vercel → **Domains → getquicksales.com → DNS Records**, then
   **Verify** in Resend. **API Keys → Create** (permission *Sending access*): copy it.
2. **A GitHub token that can start the setup workflow.** GitHub → your avatar → **Settings → Developer settings →
   Personal access tokens → Fine-grained tokens → Generate new token**: name `quicksales-approve`, expiry 1 year,
   **Only select repositories** → `saimkhoja/cosmetic`, **Repository permissions → Actions: Read and write**. Nothing else.
3. **A Supabase token that can create projects.** supabase.com → **Access Tokens → Generate new token**, name
   `github-quicksales-provision`, longest expiry, **Organization** = the organization of your clients, and only:

   | Group | Permission | Access |
   |---|---|---|
   | Account and organization | Organization Projects | Read-write (creates the client's project) |
   | Project | Project Settings | Read-write |
   | Application services | Auth Config | Read-write (the sign-in settings) |
   | Application services | API Keys | Read (the client's public key) |
   | Application services | Edge Functions | Read-write |
   | Application services | Edge Function Secrets | Read-write (`SIM_ALLOWED_ORIGIN`) |
   | Database | Database | Read-write |
   | Database | Connection Pooling | Read |

4. **Control project → Edge Functions → Secrets** (Add new secret), all of them:

   | Name | Value |
   |---|---|
   | `APPROVE_SECRET` | 40 or more random characters (e.g. from a password manager). It signs the approval links. |
   | `RESEND_API_KEY` | from step 1 |
   | `OWNER_EMAIL` | your email: new signups arrive here |
   | `MAIL_FROM` | `QuickSales <hello@getquicksales.com>` |
   | `SITE_DOMAIN` | `getquicksales.com` |
   | `SIGNUP_ALLOWED_ORIGIN` | `https://getquicksales.com,https://www.getquicksales.com` |
   | `GITHUB_DISPATCH_TOKEN` | from step 2 |
   | `GITHUB_REPO` | `saimkhoja/cosmetic` |

5. **GitHub → Settings → Secrets and variables → Actions → New repository secret**:
   `SUPABASE_PROVISION_TOKEN` (step 3), `RESEND_API_KEY`, `OWNER_EMAIL`, `MAIL_FROM` (same values as in step 4).
   The `SUPABASE_ACCESS_TOKEN` from section 8 must also have **Edge Functions: Read-write**, to deploy the control
   project's functions.
6. **Vercel → `quicksales` project → Settings → Environment Variables**: `VITE_CONTACT_WHATSAPP` = your WhatsApp number
   with the country code, digits only (e.g. `243810000000`), and optionally `VITE_CONTACT_EMAIL`. **Settings → Domains**:
   `getquicksales.com` and `www.getquicksales.com` must be on this project (www redirecting to getquicksales.com).
   Then **Deployments → ⋯ → Redeploy**.
7. **Merge.** The **Update control project** workflow then applies the new control migration and deploys `signup` and
   `approve` to the control project. Check it is green under GitHub → Actions.
8. **Test it** with a throwaway name (e.g. `essai-1`) and your own email: the thank-you message, two emails, **Approve**,
   the **Set up a new client** run in GitHub → Actions (about 5 minutes), the welcome email, and the address opening on
   **Set up QuickSales**. Then remove the test: delete project `qs-essai-1` in Supabase, and in the control project's SQL
   Editor `delete from public.tenants where subdomain = 'essai-1';`.

Each approved client is a new Supabase project in your organization (about $10/month on the Pro plan). The ready email
confirms their backups start the next night; the bucket's rules (section 8) already cover them.

## 7. Going live: clearing the test data

When a client has finished setting up and testing and starts selling for real, `supabase/scripts/reset_go_live.sql` clears the test data.

- **It clears:** invoices, orders, deliveries, goods in, returns (from the shops and to suppliers), stock requests, upkeep, supplier bills, payments, every voucher, all stock (store and shops), the opening balances, and the registered tills.
- **It keeps:** items with their prices, cost prices and barcodes, categories, suppliers, ledger names, shops, logins and passwords, settings and the activity log.

It is not a migration and never runs on its own.

1. **Back up** the database (section 8).
2. On every till, check that the pill at the top shows **nothing waiting to send**.
3. Supabase → **SQL Editor** → paste the whole file → **Run**. The result at the end must show 0 invoices, 0 vouchers and 0 stock, plus the number of items, logins, shops and suppliers kept.
4. On **every till PC**, clear the QuickSales site data once: in Chrome, click the icon left of the address → **Site settings** → **Delete data**. Then sign in again **while online**. The till registers again as T1, T2… and invoices restart at `000001`.
5. Enter the real starting stock through **Goods in** (or the stock count button in Inventory), and the opening balances (cash, bank, capital, what is owed to each supplier) under **Accounts → Ledgers** and **Accounts → Suppliers**.

### Clearing all stock but keeping the sales

When a client's stock figures are wrong and they want to start counting again without losing their sales, **Actions → Clear all stock of one client** sets every quantity in the central store and in every shop to 0.

- **It keeps:** every invoice and sale, reports and shift reports, vendeurs, the books so far, items with their prices and costs, suppliers, logins and settings.
- **It books** the value removed, at cost, as a stock adjustment (one entry per place), so the stock ledgers keep matching. Stock sold on order (negative) set to 0 is booked the other way round.
- **It refuses** while a delivery or a return to the store is still on its way: receive or cancel it in the app first.

1. On every till, check that the pill at the top shows **nothing waiting to send** (a sale still on a till would take stock afterwards).
2. Run the workflow with the client's subdomain and **plan**: the summary shows, place by place, how many items and units would be cleared and their value at cost. Nothing changes.
3. Run it again with **apply** and the subdomain typed again in **confirm**. It backs the database up first (`<folder>-…-before-zero-stock`), then clears the stock in one transaction.
4. Enter the real stock through **Goods in**, **Add stock to shops** (no central store) or deliveries.

**Putting the on-order stock back.** If the client wants to keep the quantities that were *on order* (below zero: sold before the stock was entered), **Actions → Put back on-order stock from a backup** reads them from the backup taken just before the clean-up (by default the client's newest `…-before-zero-stock` backup) and adds them back. Physical stock stays cleared, and sales made since are kept (the old figure is added to today's). The value goes back as a stock adjustment. Run it with **plan** first, then **apply** with the subdomain in **confirm** (it backs up first, as `…-before-on-order`). The same backup can only be put back once.

The same script, `supabase/scripts/zero_stock.sql`, can be run by hand in the client's SQL Editor; it only changes anything with `\set apply true` (psql) and otherwise shows the plan and rolls back.

## 8. Backups and exporting data

The live database keeps all data for ever: every invoice and voucher from the first day stays in it. Backups are for getting back to an earlier state: after a mistake, a deletion noticed late, or when a client asks for the data as it was on a given date.

- **Supabase Pro** takes a daily backup and keeps the last 7 days (Dashboard → Database → Backups). Good for "undo yesterday".
  For a busy client, the **Point in Time Recovery** add-on (Dashboard → Database → Backups → PITR; a paid add-on, see Supabase pricing) can go back to any minute of the last days.
- **The QuickSales nightly backup** (`.github/workflows/backup.yml`) keeps much more. Every night at 02:17 Kinshasa time it dumps every client's database (data, settings, logins) **and the control project** (the list of clients), encrypts each and stores it in Cloudflare R2, and in a second, off-site bucket:
  - **daily** copies (`daily/<backup name>/…`) for 31 days;
  - each month's first backup (`monthly/<backup name>/…`) for 7 years;
  - copies are **locked**: nobody can delete or change them for 30 days (monthly ones: a year), not even with a leaked key;
  - optional **daytime** backups at 11:17 and 16:17 for the clients you choose, so a bad day loses hours, not a day;
  - a **monitoring service** emails you if a whole day passes without a successful backup (failed, or never run);
  - every month (the 3rd) the **Restore test** restores each newest backup into a throwaway database and checks every table, so you know the backups really come back.
  - It costs a few cents a month; R2's first 10 GB are free.

### Setting up the nightly backup (once)

1. **Cloudflare R2.** Sign up at cloudflare.com, then go to **R2 Object Storage** and create a bucket, e.g. `sim-backups`.
   - **Manage R2 API Tokens → Create API token**: permission **Object Read & Write**, limited to that bucket. Copy the **Access Key ID**, the **Secret Access Key** and the **S3 endpoint** (`https://<account-id>.r2.cloudflarestorage.com`).
   - **The bucket's rules** (locks and clean-up, the same for every client): on your own computer, with Node 20+:
     1. Cloudflare → **My Profile → API Tokens → Create Token → Custom token**, permission **Account · Workers R2 Storage · Edit**. Copy it.
     2. ```bash
        CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=<account id> R2_BUCKET=sim-backups node ops/r2-rules.mjs
        ```
        shows what it would set; run it again with `apply` at the end to set it.
     3. **Delete that token** (My Profile → API Tokens). It can remove the locks, so it must not stay anywhere, GitHub included.
     The numbers can be changed with `R2_KEEP_MONTHLY_DAYS` (`0` = keep for ever), `R2_KEEP_DAILY_DAYS`, `R2_LOCK_DAILY_DAYS`, `R2_LOCK_MONTHLY_DAYS` (top of `ops/r2-rules.mjs`).
     Old rules made by hand for `client1/daily/` etc. are kept: they clean up the backups saved before the folders changed. Delete them after a month.
2. **A second, off-site copy** (recommended). Create a bucket with another provider, e.g. **Backblaze B2** (S3-compatible and inexpensive):
   bucket with **Object Lock** on and a default retention of 30 days, and an application key limited to that bucket.
   In B2, a **lifecycle rule** of 31 days for `daily/` and 2557 days for `monthly/` mirrors R2's.
3. **The database address (optional, not needed with `SUPABASE_ACCESS_TOKEN` below).** In client 1's Supabase project, click **Connect** and copy the **Session pooler** URI, then put in the database password. (If you don't know the password, reset it under Project Settings → Database. QuickSales doesn't use it.)
4. **Encryption keys.** Backups are encrypted to the public keys in `ops/backup-keys/`; only the matching private keys open them (`ops/backup-keys/README.md`):
   ```bash
   ops/backup-key.sh owner        # yours: asks for a passphrase; keep owner-PRIVATE.asc off the computer, in two places
   ops/backup-key.sh ci --ci      # for the monthly restore test: its PRIVATE file goes in the BACKUP_CI_KEY secret
   ```
   Commit the two `.asc` files it puts in `ops/backup-keys/`. **Without your private key and its passphrase no backup can be opened, by you or anyone else.**
   Until there are keys, backups use the `BACKUP_PASSPHRASE` secret (a long passphrase, written down and kept off the computer). Keep that secret even after adding keys, as long as older backups are kept: it still opens them.
5. **Monitoring.** At healthchecks.io (free), add a check **Backup**: **Cron** `17 1 * * *`, time zone UTC, grace time **18 hours**; copy its ping URL.
   GitHub often starts scheduled runs hours late, so every successful run for all clients (nightly, by hand, or daytime with
   `BACKUP_DAYTIME` = `all`) counts, and the check warns only when a day ends with none. A failed run is emailed by GitHub at once.
   Add a second check **Restore test**: cron `43 3 3 * *`, grace 1 day. Each emails you when a run fails, or when no run came at all.
6. **GitHub secrets.** In the repository on GitHub, go to **Settings → Secrets and variables → Actions → New repository secret**, and add these:

   | Name | Value |
   |---|---|
   | `SUPABASE_ACCESS_TOKEN` | supabase.com → your avatar → **Account preferences → Access Tokens → Generate new token**. It can reach every project in your account, so keep it only here. |
   | `CONTROL_PROJECT_REF` | the control project's ref (the part before `.supabase.co`) |
   | `CLIENT1_DB_URL` | optional: the Session pooler URI from step 3. Without it, the workflows use a temporary login from Supabase (no password stored). |
   | `BACKUP_PASSPHRASE` | the passphrase (step 4), while there are no keys, and for older backups |
   | `BACKUP_CI_KEY` | the whole text of `ci-PRIVATE.asc` (step 4); without it the restore test cannot open backups made with keys |
   | `R2_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` |
   | `R2_ACCESS_KEY_ID` | from step 1 |
   | `R2_SECRET_ACCESS_KEY` | from step 1 |
   | `R2_BUCKET` | `sim-backups` |
   | `OFFSITE_ENDPOINT` | the second bucket's S3 address, e.g. `https://s3.eu-central-003.backblazeb2.com` |
   | `OFFSITE_BUCKET`, `OFFSITE_ACCESS_KEY_ID`, `OFFSITE_SECRET_ACCESS_KEY` | its bucket name and key (step 2) |
   | `HEALTHCHECK_URL` | the **Backup** check's ping URL (step 5) |
   | `HEALTHCHECK_RESTORE_TEST_URL` | the **Restore test** check's ping URL |

   Under **Variables** (same page, the Variables tab): `BACKUP_DAYTIME` = the subdomains to back up during the day too, separated by commas (or `all`); empty = none. `OFFSITE_REGION` only if the second provider needs one that is not in its address.
7. **Test it now.** GitHub → **Actions → Backup → Run workflow**. After a minute or two the run is green and says `client1 backup saved: daily/client1/client1-2026-…dump.gpg`; the file shows in both buckets, and the Backup check at healthchecks.io turns green. Then **Actions → Restore test → Run workflow**: each client's line ends "restored and checked". A red run sends an email to the repository owner; the log says which step failed (for example a secret that isn't set).
8. **Which clients.** Every client in the control project (active or switched off) with a `project_ref` is backed up,
   each in its own job, into the folder named by its `backup_name` (e.g. `daily/client2/`); the control project into `daily/control/`.
   A new client needs only its row in the control project. A client whose `<BACKUP NAME>_DB_URL`
   secret exists (e.g. `CLIENT2_DB_URL`) is reached with it; the others through a temporary login.

GitHub pauses scheduled jobs in a repository that has had **no commit for 60 days**. It emails a warning first, and healthchecks.io warns you the day the backup stops; re-enable the job under **Actions → Backup** with one click (or make any commit). A backup can also be taken at any moment with **Run workflow**.

### Getting data back, or giving it to the client

1. In Cloudflare R2 (or the second bucket, if R2 is unavailable), open the bucket, go to `daily/client1/` or `monthly/client1/`, and download the file for the date you need (`client1-YYYY-MM-DD-HHMM.dump.gpg`). Backups from before the folders changed are in `client1/daily/` and `client1/monthly/`.
2. Create a **new, empty** Supabase project and run all the files in `supabase/migrations` on it (section 1). Don't do the setup screen. (For the control project: a new project with `control/migrations`.)
3. On a computer with PostgreSQL 17 tools (`psql`, `pg_restore`) and `gpg`, run:
   ```bash
   BACKUP_KEY_FILE=~/safe/owner-PRIVATE.asc supabase/scripts/restore_backup.sh client1-2026-11-01-0117.dump.gpg "<Session pooler URI of the NEW project>"
   ```
   It asks for the key's passphrase (for a backup from before the keys, leave out `BACKUP_KEY_FILE=…` and give the backup passphrase), then for the word `RESTORE`, and ends with the number of items, invoices, vouchers and logins, and the date of the last sale. It refuses any database that already has logins or invoices, so a live installation can't be overwritten by mistake.
4. To look at that data in QuickSales: in Vercel, open the project's **Deployments**, pick the latest, choose **Redeploy** with the new project's URL and key as environment variables (or create a separate Vercel project for it). Everyone signs in with the passwords they had on that date. Reports, statements and the books show the data as it was, and can be printed or saved as PDF for the client.
5. To **replace** a damaged live installation, restore into a new project as above, check it, then point client 1's Vercel project at the new project's URL and key, and redeploy.

To give a client their own backups: make them a key (`ops/backup-key.sh client1 --client`), commit `ops/backup-keys/clients/client1.asc`, and hand them `client1-PRIVATE.asc`. Backups from then on open with it, and only that client's.

For a quick copy without the nightly job: `pg_dump "<Session pooler URI>" --format=custom --schema=public --schema=app --schema=auth -f sim-backup.dump`.

## 9. Checking the build yourself

```bash
supabase/tests/run.sh                    # database rules and functions (needs Docker)
cd app && npm test && npx tsc -b         # app unit tests and type check
supabase/local/start.sh                  # local Supabase-compatible stack on http://127.0.0.1:54321
# then build the app against it and run the end-to-end test:
#   VITE_SUPABASE_URL=http://127.0.0.1:54321 VITE_SUPABASE_ANON_KEY=<ANON_KEY printed by start.sh> npx vite build
#   npx vite preview --port 4173 & npx playwright test
```
