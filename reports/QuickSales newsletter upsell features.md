# Sell QuickSales clients weekly decisions, not dashboards

QuickSales can build both newsletters mostly from data and code it already has. The product clients will pay for is a short list of ranked decisions, each labelled with the money at stake and delivered on WhatsApp. It should not be another dashboard. The app already records every sale line with its time, shop, till and cost at sale. It holds current stock per shop and supplier bills with due dates linked to the goods they paid for. Existing SQL reports already cover most of the numbers "Insights" needs ([sales_report](../supabase/migrations/20261228000001_sales_cash_credit.sql); [item_sales, stock_report](../supabase/migrations/20261229000001_store_vendeurs.sql)). Reorder and supplier-credit advice will be estimates until lead times and return terms are recorded. The right tools are a custom weekly pipeline: SQL rules in Postgres, a small worker on the existing VPS, Claude to write plain English with every number checked by code, and WhatsApp plus a light PDF to deliver it. Running it costs a few dollars per client per month ([Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing); [WhatsApp rate card summary](https://formbeep.com/whatsapp-api-pricing/)). The big POS vendors now give AI chat and weekly summary emails away free. The paid money sits in reorder and forecasting features, at **$25–$120+ a month** in mature markets ([Loyverse](https://loyverse.com/pricing); [Inventory Planner](https://inventory-planner.com/essentials)). So QuickSales should sell decisions with one-tap actions, then send a monthly statement of what the applied actions earned. "Boost" has the weakest data and evidence, so launch it as small, measured tests bundled with Insights. Price both in the tens of dollars per business, prepaid by mobile money. The main risks are not technical: short data histories, English comprehension among French-first owners, and interest that fades within a few months.

**Recommendations at a glance** (a strategy plan only: nothing has been built or merged)

| Question | Recommendation |
|---|---|
| Which tools? | SQL rules in QuickSales' own Postgres → a Node/TypeScript worker on the VPS, run by cron → Claude Haiku or Sonnet for plain-English text, checked by a number validator → WhatsApp Cloud API, plus a Gotenberg PDF and an email copy through Resend. Metabase Open Source only as an optional dashboard tier. |
| What makes it worth a monthly fee? | 3–5 ranked actions per issue, each with money at stake, a reason, a confidence word and a one-tap button. Supplier-credit and vendeur-credit decisions that global tools do not offer. A monthly "results" statement in dollars. |
| How to keep it simple? | One WhatsApp screen in plain English: a headline, 3 numbers, the top 3 actions and buttons. Insights on Monday at 7–8 am, Boost on Thursday at 7–8 am, and at most 1 alert a day. |
| What price? | Test about $15–40 a month for Insights and $10–25 for Boost, with the bundle 20–30% cheaper and about $5–10 per extra shop. Prepaid by mobile money, with a 4-week free trial. A free basic English weekly snapshot for every client. |
| In what order? | Insights first (its data is ready). Then action buttons and the results statement. Then Boost as measured tests. Then question-and-answer and dashboards. |

## A custom pipeline on the existing stack costs a few dollars a month

Most of the build already exists. The report functions cover sales by day, category and cashier, item sales with stock, 30-day hot items and supplier payables with due dates ([payables](../supabase/migrations/20261011000002_accounts.sql); [item_ranks](../supabase/migrations/20261209000001_faster.sql)). Resend email is already set up for the getquicksales.com domain ([DEPLOY.md](../deploy/DEPLOY.md)). `ops/clients.mjs` already loops over every client's separate Supabase project with temporary database logins ([clients.mjs](../ops/clients.mjs)). Two gaps need closing:

- **Admin-only report functions.** Every report function checks that the caller is an active Admin through `auth.uid()` ([functions.sql](../supabase/migrations/20261006000003_functions.sql)). A server job therefore needs new `newsletter_*` functions that only the service role can call.
- **An unreliable scheduler.** GitHub pauses scheduled jobs in a repository with **no commit for 60 days** and often starts them hours late ([DEPLOY.md](../deploy/DEPLOY.md)). That is fine for backups but too shaky for a paid Monday-morning product. Schedule on the VPS, or with Supabase Cron (pg_cron + pg_net), which can call functions on a timer ([Supabase](https://supabase.com/docs/guides/functions/schedule-functions)).

| Layer | Recommended tool | Why | Approx. running cost |
|---|---|---|---|
| Metrics | Postgres views and service-only SQL functions returning one JSON document per shop per week | Reuses the existing reports. No new infrastructure. | $0 |
| Statistics | SQL window functions first. **Nixtla StatsForecast** (Croston/TSB/ADIDA) later for items that sell irregularly | Built for intermittent demand ([StatsForecast](https://nixtlaverse.nixtla.io/statsforecast/docs/models/CrostonOptimized)). Prophet needs "several seasons" of history ([Prophet](https://cran.r-project.org/web/packages/prophet/refman/prophet.html)), which clients do not have. | $0 |
| Narrative | **Claude Haiku 5.5** ($0.10/$0.50 per million tokens) or **Sonnet 5.5** ($2/$10). The Batch API halves both ([Anthropic](https://platform.claude.com/docs/en/about-claude/pricing)) | Under $0.01 (Haiku) to about $0.07 (Sonnet) per report | ~$0.30–6 a month for ~10 shops |
| Charts | Server-side SVG (Vega-Lite or Chart.js), or self-hosted QuickChart ([GitHub](https://github.com/typpo/quickchart)) | One small image per message | $0 |
| PDF | **Gotenberg** Docker container on the VPS ([Gotenberg](https://pkg.go.dev/github.com/gotenberg/gotenberg/v8@v8.23.0)) | Edge Functions are capped at about 2 s of CPU and 256 MB of memory and cannot use SMTP ([Supabase limits](https://supabase.com/docs/guides/functions/limits)), so headless Chrome cannot run there | $0 |
| Delivery | **WhatsApp Cloud API** used directly, at about **$0.004–0.005 per utility message** and **$0.022–0.026 per marketing message** ([FormBeep](https://formbeep.com/whatsapp-api-pricing/); [Gallabox](https://docs.gallabox.com/pricing-and-billing/whatsapp-pricing/rate-card.md)). Resend email as the archive copy (3,000 a month free) ([Dupple](https://dupple.com/learn/best-transactional-email-services.md)). SMS for critical alerts only (about $0.03–0.06 each) ([eSMS Africa](https://esmsafrica.io/sms-pricing)) | Avoids reseller mark-ups | ~$1–5 a month |
| Dashboards (optional upsell) | **Metabase Open Source** with free "guest embeds" locked to each client's shop, which show a "Powered by Metabase" badge ([Metabase](https://www.metabase.com/articles/is-metabase-embedding-free)) | Pro, which removes the badge, costs about $575 a month ([Mammoth](https://mammoth.io/blog/metabase-pricing/)), too much for a handful of clients | $0 |

Off-the-shelf BI tools do not fit as the core. Superset's scheduled PDF reports need Celery, Redis and SMTP ([Superset](https://superset.apache.org/docs/installation/alerts-reports)). Open-source Grafana has no PDF reports ([Grafana](https://grafana.com/docs/grafana-cloud/visualizations/dashboards/create-reports/)). Power BI costs **$14 per user per month** ([The Register](https://www.theregister.com/2025/04/02/microsoft_power_bi_hikes/)), and Tableau Creator licences cost **$75** ([Tableau](https://tableau.com/pricing)). All of these send generic chart snapshots by email, with no narrative, no CDF/USD logic and no WhatsApp. Looker Studio can email a PDF on a schedule for free ([Google](https://docs.cloud.google.com/looker/docs/studio/schedule-automatic-report-delivery)), which makes it a handy tool for the owner's own ad-hoc analysis, not for the product. Inventory-planning SaaS such as Prediko ($49 and up) and Inventory Planner ($119.99) is built around Shopify ([Prediko](https://www.prediko.io/pricing); [Inventory Planner](https://inventory-planner.com/essentials)). Borrow its ideas instead: a per-supplier "buying table" and the dollar value of dead stock.

The LLM needs firm guardrails. Wrong numbers are a common failure when models write from data ([survey](https://arxiv.org/pdf/2202.03629)). The strongest models avoid it mainly by **copying numbers straight from the source** ([arXiv 2404.06162](https://arxiv.org/pdf/2404.06162)). So:

1. SQL computes every figure, including CDF/USD conversions.
2. The model receives pre-formatted numbers tagged with IDs.
3. The model's output must follow a fixed schema.
4. A validator rejects any number that does not appear in the facts.
5. If validation fails twice, the job sends a template-only report.

One open question: whether DRC rules allow sending shop data to a US-hosted model API was not researched. Sending only aggregates, never customer names, limits the exposure.

## The data already answers most Insights questions; Boost needs tests

### Insights: everything is computable, but reorder and supplier credit need estimates

The table gives starting rules. Calibrate them on each client's own data.

| Owner's ask | Data status | Default rule |
|---|---|---|
| Last week's summary, sales, category reports | **Ready.** `sales_report` returns totals, cash/credit split, discounts, profit (Admin only), by day, top 15 and by category ([source](../supabase/migrations/20261228000001_sales_cash_credit.sql)) | Compare with the "usual" week (the median of the last 4–8 weeks), not only last week. Rank winners and losers by money gained or lost, not by %. Note: reports use an item's *current* category, so re-categorising an item rewrites history. |
| What moved last week but not this week | **Ready** (`item_sales` and `stock_report` over two periods) | "Stopped selling": the item usually sells at least 1 a week, sold 0 this week and still has stock. This points to a stock-location, price or display problem. |
| Unexpected big movers | **Ready, but history is short** | Flag only if all three hold: a modified z-score of at least 3.5, the NIST outlier cutoff ([NIST](https://itl.nist.gov/div898/handbook/eda/section3/eda35h.htm)); a change of at least 6 units or $50; and a change of at least ±50% vs usual. Check retail and vendeur carton sales separately. Label "one large order" when a single buyer drives the spike. Tag paydays and holidays as expected ([Circana](https://www.circana.com/post/how-to-tell-if-a-promotion-drove-real-growth)). |
| Stock levels and reorder for fast movers | **Partial.** No supplier lead time, minimum order or per-shop reorder level. The only reorder threshold is for the central store ([schema](../supabase/migrations/20261006000001_schema.sql)) | Weeks of stock = stock on hand ÷ average weekly sales over the last 8 weeks ([Inventory Planner](https://inventory-planner.com/weeks-of-supply)). Reorder point = daily sales × lead time + safety stock, where safety stock = z × σ × √lead time, with z = 1.65 for 95% ([Shopify](https://www.shopify.com/blog/safety-stock); [NC State](https://scm.ncsu.edu/scm-articles/article/safety-stock)). Round up to cartons. Never print a "reorder by" date until real lead times are recorded. |
| Not moving for a month: do not reorder | **Ready** | Dormant: no sale for 30 days at one shop while others sell it, so transfer it. Dead: no sale for 60–90 days anywhere, so clear it, bundle it or return it. Rank by cash tied up (units × cost), e.g. "You have $2 400 tied up in 14 products with no sale for 60 days". Grocers flag slow stock at 30 days and furniture shops at 180+ ([Red Stag](https://redstagfulfillment.com/how-to-identify-slow-moving-inventory)). Cosmetics and scarce cash justify the tight end. |
| Supplier credit due with stock unsold | **Partial.** `payables` lists bills, due dates and amounts still owed, and each bill links to its goods-receipt items ([supplier_returns.sql](../supabase/migrations/20261024000001_supplier_returns.sql)). But stock is not tracked by batch, bills entered without a goods receipt have no items, and return terms are not stored | For each bill due in 14–21 days: sell-through of that bill's items since receipt, weeks of stock left, and cash coverage = (sales already made + expected sales before the due date) ÷ amount due. Then apply the matrix below. |

The supplier-credit decision is the most valuable and most local item, because it turns supplier credit into free financing for the business ([Shopify on the cash cycle](https://www.shopify.com/blog/cash-conversion-cycle)). The thresholds are proposals to calibrate per supplier:

| Situation | Signal | Recommendation |
|---|---|---|
| Selling fast | Sell-through ≥ 60% in 30 days and stock runs out before the next delivery | **Pay on time and reorder** |
| On plan | Sell-through 30–60%, coverage ≥ 1 | **Pay, do not reorder yet** |
| Slow but moving | Sell-through 15–30%, sold in at least 3 of the last 4 weeks | **Ask for an extension** of 15–30 days, with a part payment. Provide a ready-to-forward message the owner can edit, quoting the sell-through figure. |
| Not moving, returnable | Sell-through < 15–20% after 30–45 days, with sale-or-return or swap terms | **Return or swap** for a faster product. Sale-or-return moves unsold-stock risk to the supplier ([Global Sources](https://www.globalsources.com/knowledge/what-is-sale-or-return-sor)). |
| Not moving, not returnable | Same signal, no return terms | **Pay to protect the credit line, then clear the stock** (transfer, bundle, vendeur offer, quiet-hour offer) |
| Supplier-wide coverage < 0.5 | Cash risk | **Rank which bills to pay first** (suppliers of top products) and which to negotiate |

Five cheap data additions would turn most "partial" items into "ready":

1. A weekly stock snapshot written by the newsletter job. Today only current stock exists, so past stock levels must be rebuilt backwards.
2. Price- and cost-history trigger tables. Today cost changes survive only as voucher narration text ([accounts.sql](../supabase/migrations/20261011000002_accounts.sql)).
3. Supplier fields for lead time (order date vs receipt date), minimum order and return terms.
4. An expiry date captured at goods receipt. Under the EU rule, cosmetics lasting 30 months or less must carry a date ([Reg. 1223/2009 Art. 19](https://www.legislation.gov.uk/eur/2009/1223/article/19/data.pdf)).
5. A stock-count function for shops, not only the central store.

History is the hard limit. The system's first migration dates from October 2026, and each client's go-live script wipes test transactions ([DEPLOY.md](../deploy/DEPLOY.md)), so expect weeks of data, not years. Every early card should therefore carry a confidence word and avoid seasonal claims.

### Boost: the evidence supports small tests, not confident advice

| Owner's ask | Data status | Default rule | Evidence and caveat |
|---|---|---|---|
| Quiet hours and limited-item offers | **Ready, with caveats.** Each sale is time-stamped by the till ([schema](../supabase/migrations/20261006000001_schema.sql)). Wrong till clocks are not corrected, and vendeur credit sales can be back-dated, so leave them out ([store_vendeurs.sql](../supabase/migrations/20261229000001_store_vendeurs.sql)). The app has no time-limited offers or coupons yet. | Weekday × hour heatmap per shop over 8 weeks. A quiet slot is in the bottom 20–25% on both tickets and sales in at least 5 of 8 weeks. Offer 2–5 slow or supplier-funded promo items, never top sellers, for a fixed number of weeks. | Off-peak discounts do shift demand, but the evidence comes from food delivery and restaurants ([NBER paper](https://conference.nber.org/conf_papers/f177662/f177662.pdf)). Promotions can show lift yet lose money by subsidising people who would have bought anyway ([Umbrex](https://umbrex.com/?p=402685)). Measure against a control shop. |
| Better placement for items with potential | **Missing.** No shelf, view or search data. The till already puts 30-day best sellers first ([README](../README.md)). | Flag a "high-potential" item when 2 or more signals hold: it sells ≥ 3× better in one shop than in similar shops; it has high margin but low volume; it is often bought together with top sellers (lift ≥ 1.5 on at least 10–20 shared tickets ([Tan et al.](https://www-users.cse.umn.edu/~kumar001/dmbook/ch5_association_analysis.pdf))); or it is new and selling on track. Present each change as a 2-week test in one shop. | Gains are modest, about **4–6%** from better shelf management ([Drèze, Hoch & Purk](https://repository.upenn.edu/handle/20.500.14332/39417)). Studies disagree on whether eye level or the middle shelf wins ([Van Nierop et al.](https://www.rug.nl/staff/j.e.m.van.nierop/shelf%20paper%20in%20mks%20%28articles%20in%20advance%29.pdf); [Sigurdsson et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC2741065)). |
| Slight price rise on very fast movers | **Partial.** Price, cost and sales speed exist. Price history and elasticity do not. | Candidates are stable top sellers that run out repeatedly, are not prices vendeurs compare across dealers, and have a margin below their category's. Raise by the smallest round step, capped at 5–8%. Test in one shop for 2–4 weeks and roll back if units fall more than break-even. Break-even volume loss = Δp ÷ (margin + Δp): at a 25% margin, +5% can lose 16.7% of units and still earn the same. | A 1% price rise at stable volume lifts operating profit by about **8%** ([McKinsey](https://www.mckinsey.com/capabilities/operations/our-insights/the-power-of-pricing)). Elasticities estimated from past sales are badly biased: **−2.05 estimated vs −0.34 measured in an experiment** ([Kellogg 2024](https://www.kellogg.northwestern.edu/faculty/research/detail/2024/prices-are-endogenous-evidence-from-a-large-scale-pricing/)). 82% of people judge rises during a demand surge unfair ([Kahneman et al.](https://eml.berkeley.edu/~saez/course131/Kahneman-FairnessConstraintProfit-1986.pdf)), so never raise prices during visible shortages. |
| Adjust prices when cost drops | **Partial.** Only the current cost is stored. | When cost falls ≥ 5%: pass most of the drop on for visible, price-sensitive items and tell vendeurs "new price"; keep the margin on specialty items. A price cut needs volume growth of Δp ÷ (margin − Δp) to break even. | Sellers usually pass on cost rises fast and cost drops slowly ("rockets and feathers") ([FTC](https://www.ftc.gov/sites/default/files/documents/reports/asymmetric-pass-through-u.s.gasoline-prices/wp302_0.pdf)). Passing drops on deliberately builds trust. |

Every price card must be a suggestion that the owner confirms. The app should never change prices on its own. Add a check that piece, dozen and carton prices stay consistent with each other and above cost, because unit mix-ups produce absurd advice.

### Seven decisions the owner did not ask for, but should get

| Decision | Why it matters | Rule |
|---|---|---|
| **Transfer before you reorder** | Moving idle stock between shops beats buying more when sales-speed gaps last 7–10 days ([Increff](https://www.increff.com/solution/inter-store-warehouse-transfers)) | Shop A has > 12 weeks of stock, shop B < 2 weeks: move enough to give B 4–6 weeks. Include the warehouse. Minimum $20 or 1 dozen per move. |
| **Vendeurs to chase, and vendeurs to stop crediting** | Vendeur credit, payments and due dates are fully recorded ([vendeurs.sql](../supabase/migrations/20261122000002_vendeurs.sql)). 90+ day patterns mean terms are too generous ([NetSuite](https://www.netsuite.com/portal/resource/articles/accounting/accounts-receivable-aging.shtml)) | Chase list ranked by amount × days overdue. "Stop credit" when a balance is > 60 days old or > 1.5 × the vendeur's average monthly purchases. |
| **Currency margin leak** | CDF deposits were only **12.82%** of bank deposits at end-2025 ([Actualite.cd](https://actualite.cd/index.php/2026/03/01/rdc-les-depots-en-francs-congolais-ne-representent-que-1282-du-total-fin-decembre-2025)). Franc moves hide real growth | Report growth in USD terms. Flag products whose CDF price ÷ today's rate is below cost plus the minimum margin. |
| **April 2027 dollar-cash ban** | From **9 April 2027**, cash payments in foreign currency are banned in DRC ([Actualite.cd](https://actualite.cd/2026/11/29/interdiction-des-paiements-commerciaux-en-especes-en-dollars-et-de-leur-importation)) | Monthly line: "X% of your sales were paid in dollar cash." The till already records `paid_usd`. |
| **Leaks: discounts, overrides, promo goods, count gaps** | Beauty is among the most-stolen retail categories ([CosmeticsDesign](https://www.cosmeticsdesign.com/Article/2013/11/14/Beauty-industry-in-Americas-hit-by-a-rise-in-shoplifting)). US average shrink was **1.6%** of sales ([NRF](https://nrf.com/research/national-retail-security-survey-2023)) | Flag cashiers or shops that are outliers on discount %, price overrides, cleared sales or promo items issued vs received ([open_sales](../supabase/migrations/20261230000001_open_sales.sql)). |
| **Expiry risk** | Cosmetics expire, and the app stores no expiry date today | Once dates are captured: products expiring before their stock runs out go to clearance, transfer or return. |
| **Seasonal warnings** | Kinshasa trade slows in January after holiday spending ([allAfrica](https://fr.allafrica.com/stories/202501230166.html)) | Cut December orders for slow lines and stock up top products before the festive peak. Build a monthly index from the client's own data once 12 months exist. |

## Three ranked actions on WhatsApp keep it simple

WhatsApp should carry both newsletters. In DRC, the government's own SME assistant runs on WhatsApp ([ACP](https://acp.cd/business/entrepreneuriat-presentation-du-fonctionnement-dun-assistant-virtuel-sur-la-creation-dune-entreprise/)), and merchant tools such as BukuWarung chose it as "our merchants' preferred channel" for daily and weekly reports ([Twilio](https://customers.twilio.com/en-us/bukuwarung)). Benchmarks favour WhatsApp over email:

- **WhatsApp:** median campaign open rate of **72%** across 382 brands ([Chatarmin](https://chatarmin.com/en/blog/whats-app-vs-email.md)), and a median read rate of **63%** across 355 small-business accounts ([SendPulse](https://sendpulse.com/blog/broadcast-benchmarks)).
- **Email:** about **37%** opens for Africa ([MailerLite](https://www.mailerlite.com/blog/email-marketing-benchmarks)).

Kinshasa users complain that their data bundles run out early ([allAfrica](https://fr.allafrica.com/stories/202611210234.html)). So the message text must work on its own. The PDF, a "See details" web page and the email copy are optional extras. WhatsApp's own limits shape the design: **3 reply buttons** of at most 20 characters each ([Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages)), list menus of 10 rows ([Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages)), a 1,024-character template body ([Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/direct-send/supported-features-and-limits/)), and in-chat forms called Flows ([Meta Flows](https://developers.facebook.com/docs/whatsapp/flows)).

Every issue follows one fixed pattern:

1. A one-sentence headline that states the point of the week and what is at stake ([Knaflic](https://www.storytellingwithdata.com/blog/2014/02/whats-big-idea)).
2. Three key numbers, each with an arrow and a comparison to "usual".
3. At most three actions, ranked by money at stake.
4. Buttons.

Shopify caps its proactive suggestions at **5 at a time** ([Shopify](https://help.shopify.com/en/manual/ai-powered-tools/sidekick/pulse)). An illustrative Insights card (fictional figures):

> **Stock running out: Cream X 250 ml (Shop Matete)**
> What happened: 5 days of stock left. You sell 14 a day (usual: 11).
> Why: about $180 of profit a week is at stake.
> Do this: order 4 cartons from Supplier Y, or move 1 carton from the warehouse.
> Expected gain: you avoid $150–250 of lost sales.
> Confidence: Sure (8 weeks of data, 37 different customers).
> [Approve order] [See details] [Not useful]

Use only one chart per message: a horizontal bar chart or a 7-day sparkline. People judge length and position quickly but read angles and areas poorly, so avoid pies ([NN/g](https://www.nngroup.com/articles/dashboards-preattentive/)). Always repeat the chart's number in the text.

**Write in global English for French-first readers.** French, not English, is Kinshasa's business language ([Wikipedia](https://en.wikipedia.org/wiki/Languages_of_the_Democratic_Republic_of_the_Congo)). Follow these rules:

- **Sentences:** at most about 20 words, built subject-verb-object, with no idioms ([Microsoft style guide](https://learn.microsoft.com/en-us/style-guide/global-communications/writing-tips); [ASD-STE100](https://asd-europe.org/standards-specifications/simplified-technical-english)).
- **One word per idea.** Always write "stock", never also "inventory"; "days of stock left", never "cover".
- **Numbers as digits** ([NN/g](https://www.nngroup.com/articles/web-writing-show-numbers-as-numerals/)).
- **Thousands grouped with spaces**, e.g. "12 450 000 FC" and "$1 200". A French reader can take a comma or a dot for a decimal mark ([NIST](https://www.nist.gov/document/j-032-writing-si)).
- **Currency always labelled**, with the exchange rate and its date stated.
- **Dates written as "Mon 8 Dec"**, never as all-number dates.
- **Product names exactly as typed in QuickSales.**

The evidence favours this format. Simple rules of thumb beat full accounting training for small-business owners ([Drexler et al.](https://www.aeaweb.org/articles?id=10.1257/app.6.2.1)). Specific reminders raised saving by **16%**, while generic reminders had no significant effect ([Karlan et al.](https://www.nber.org/papers/w16205)).

**Timing.** Send Insights on Monday at 7–8 am, before shops open and before supplier runs. Send Boost on Thursday at 7–8 am, in time for weekend offers. Toast's fixed-schedule weekly email is the model ([Toast](https://support.toasttab.com/en/article/Weekly-Performance-Summary-Email-FAQs)). Allow at most one bundled alert a day, with only three types on by default: a top product about to run out, an unusual sales drop at a shop, and a supplier bill due within 48 hours. In older surveys, **37% of users would disable notifications at 2–5 a week** ([MarketingProfs/Localytics](https://www.marketingprofs.com/charts/2018/33486/how-many-mobile-push-notifications-are-too-many)).

**Build trust into every card.** People accept an imperfect algorithm far more readily when they can adjust its output, even slightly ([Dietvorst et al.](https://marketing.wharton.upenn.edu/wp-content/uploads/2020/07/Dietvorst-Overcoming-Algorithm-Aversion.pdf)). So:

- **Let the owner adjust quantities** with [−]/[+] buttons or a Flow.
- **State confidence in plain words:** "Sure", "Check first" or "Estimate".
- **Make "Not useful" ask for a reason** ("Already done", "Wrong numbers", "Didn't understand") and mute that card type for 30 days, as Google Ads does ([Google](https://support.google.com/google-ads/answer/10169817?hl=en)).
- **Report results 2–4 weeks later**, with the caveat that other things may also have helped.
- **Send the newsletter to the owner only.** Costs are hidden from everyone but the Admin, and Shop Admin sales figures are deliberately capped ([README](../README.md); [shop_sales_limit](../supabase/migrations/20261111000002_shop_sales_limit.sql)). A cost-free edition per shop manager can come later.

Two later additions:

- **Questions without typing.** Start with a 10-row list menu of common questions ("Sales yesterday", "Low stock", "Money I owe suppliers"). Later add free-text English questions answered by an LLM. Each answer should state the period and shops it used. About 60% of Square AI questions are about daily operations ([Square](https://squareup.com/us/en/press/square-ai-beta-insights)).
- **Audio summaries as an optional output.** A Nairobi field study found voice *input* breaks on background speech, mixed languages and slang ([Microsoft Research](https://www.microsoft.com/en-us/research/publication/dukawalla-voice-interfaces-for-small-businesses-in-africa/)).

## Clients pay for proven money, not for charts

| Benchmark | Price | What the money buys |
|---|---|---|
| Square AI, Shopify Sidekick, ToastIQ | **Free** with the POS ([Square](https://squareup.com/us/en/press/square-ai-open-beta); [Shopify](https://apps.shopify.com/built-in-features/sidekick); [Toast](https://pos.toasttab.com/au/products/toast-iq)) | AI chat over your data is now standard |
| Toast weekly performance email | Free ([Toast](https://support.toasttab.com/en/article/Weekly-Performance-Summary-Email-FAQs)) | A summary alone is a retention feature, not a product |
| Loyverse Advanced Inventory | **$25 per store per month**, or $250 a year ([Loyverse](https://loyverse.com/pricing)) | Inventory tools as a per-store add-on |
| Square Plus → Premium | **+$100 per location per month** ([Square](https://squareup.com/us/en/press/unified-pricing-and-packaging)) | Advanced reporting |
| Prediko / Inventory Planner | $49–349 / $119.99 a month ([GetApp](https://www.getapp.com/operations-management-software/a/prediko/); [Inventory Planner](https://inventory-planner.com/essentials)) | Forecasting and buying recommendations |
| Bumpa (Nigeria) | ₦15,000 a quarter for Starter, roughly $3 a month at ~₦1,500/$; free plan ended Nov 2025 ([Bumpa](https://getbumpa.com/blog/bumpas-new-subscription-updates); [Bumpa support](https://support.getbumpa.com/support/solutions/articles/150000216385-bumpa-free-plan-phase-out-effective-19th-november-2025-)) | African small businesses do pay, at much lower price points |
| US fractional CFO | $3,000–10,000 a month ([NerdWallet](https://www.nerdwallet.com/article/small-business/fractional-cfo)) | A "virtual analyst" anchor, but compare locally with a stock controller's salary |

Two lessons follow. First, generic AI chat cannot be sold, but recommendations that move stock and cash can. Lightspeed markets its paid Insights with outcome claims (**26% fewer days out of stock** for top sellers, a vendor claim) rather than with charts ([Lightspeed](https://www.lightspeedhq.com/au/pos/retail/analytics/)). It is also moving to "insights to action", where the merchant approves each change ([Lightspeed](https://www.lightspeedhq.com/news/lightspeed-ai-expands-from-insights-to-action-with-new-agentic-capabilities-for-retail/)). Second, Western prices of $50–150 per store will meet resistance. In Francophone Africa, the top barrier to AI adoption is lack of skills (53%), ahead of cost (34%), and concern about cost *rises* among firms that already use AI ([ITC/CPCCAF via Socialnetlink](https://www.socialnetlink.org/2026/12/10/ai-smes-francophone-africa-itc-cpccaf-2026/)). Renewals will therefore be judged on visible value. No neutral data measures DRC willingness to pay, so the bands below are hypotheses to test with interviews and real offers.

| Tier (proposal) | Contents | Test price |
|---|---|---|
| **Weekly Snapshot** (free, every client) | English summary: sales vs usual, top 5 products, 3 low-stock alerts | $0. It builds the habit, as Toast's free email does. |
| **Insights** | Ranked actions, reorder and transfer lists, dead stock with cash tied up, supplier bills with pay/extend/return advice, vendeur chase list, monthly results statement | ~$15–40 per business per month |
| **Boost** | Quiet-hour offer, one placement or price test a week, results of last week's tests | ~$10–25 a month, sold mainly in the bundle |
| **Bundle** (default) | Insights + Boost | 20–30% below the sum of the two |
| **Premium** | Bundle + a 30-minute monthly review call + dashboard access | A high anchor that makes the bundle look affordable |
| Extra shops | Base price covers the warehouse and 1 shop | ~$5–10 per extra shop |

**Billing.** Billing design matters as much as the price:

- **Payment methods.** Sell prepaid monthly, quarterly and annual plans, payable by M-Pesa, Orange Money and Airtel Money. These hold **40.1%, 34.4% and 23.8%** of the DRC market ([WeeTracker](https://weetracker.com/?p=91606)) and can be collected through one aggregator such as MaishaPay ([Fintech Times](https://thefintechtimes.com/the-democratic-republic-of-the-congo-drcs-fintech-in-2026/)). Also accept USD bank invoices.
- **Annual discount.** Make annual plans "2 months free", the most common SaaS annual discount (16.7%) ([Recurly](https://recurly.com/research/saas-benchmarks-for-subscription-plans)).
- **No reliance on auto-debit.** Use reminders and a grace period instead. Failed payments show up as churn but can be recovered ([Africa Acquisition](https://www.africaacquisition.com/blog/how-to-value-an-african-saas-business)).
- **Trial.** Run a 4-week trial on the client's real data and ask for a commitment at week 4. Trials that require a payment method convert at **25–35%**, against **4–6%** without one ([ChartMogul](https://chartmogul.com/reports/saas-conversion-report/)).

**Running cost.** Two WhatsApp newsletters a week cost about $0.04–0.23 per owner per month, and LLM text costs cents per report. Nearly all subscription revenue is therefore margin.

Three features turn the newsletter into something clients keep paying for.

- **A monthly "QuickSales results" message.** For example: "You applied 9 of 14 actions in November. Estimated benefit: $1 240. Subscription: $30." Use conservative estimates of stock-outs avoided, dead stock cleared and promo profit. Owners struggle to prove return on investment: 70% report "metric anxiety" ([Mailchimp](https://mailchimp.com/business-owners-ai-survey/)). No vendor found sends such a statement, so it is an open niche.
- **The action log as a warning signal.** The share of recommendations acted on is the best early sign of churn. Call clients whose act rate falls, or send them a simpler format.
- **A data-access guarantee.** Clients keep read-only access and Excel export even after they stop paying. Kippa's users lost their records when the app went dark ([TechCabal](https://techcabal.com/2024/02/23/kippa-users-left-in-the-dark/)), and promising otherwise removes a real fear.

## Build in four phases, starting with one pilot client

| Phase | Scope | Move on when |
|---|---|---|
| **0. Groundwork** | Interview 3–5 owners, including the Kinshasa cosmetics dealer: what they decide weekly, and how they handle supplier credit and returns. Run an English comprehension test on a sample card. Agree recipients (owner only). Verify the Meta business account and register **English utility templates**. Add the five data fields above, service-only `newsletter_*` SQL functions and a subscription flag on the client record ([tenants](../control/migrations/20261122000001_tenants.sql)). | Owners understand the card and name decisions they would act on |
| **1. Insights MVP** | SQL rules plus a fixed English template (no LLM yet). WhatsApp text, a 1–2 page PDF and an email copy. A human checks each issue before it is sent in the first weeks. Free for the pilot client for 4 weeks. | People read it and tap "See details". "Wrong numbers" feedback is rare. |
| **2. Close the loop and launch paid tiers** | Buttons that do work: "Approve order" creates a draft purchase order (a new feature, since QuickSales has no purchase orders today) plus a supplier message the owner can forward. "Not useful" asks for a reason. Add the action log, the monthly results statement and the Boost MVP (quiet-hour offer plus one test a week). Turn on mobile-money billing. | The pilot pays, and the act rate holds after 8 weeks |
| **3. Smarter text and answers** | Claude narration with the number validator. A "Quick questions" list menu, then free-text questions. StatsForecast for slow, irregular items. Alerts capped at 1 a day. | The validator pass rate is high, and no complaints about invented numbers |
| **4. Premium** | Metabase dashboard tier, basket analysis for bundles and placement, price tests with control shops, optional English audio summary, cost-free editions for shop managers | Enough clients to justify the extra support |

| Risk | Mitigation |
|---|---|
| Owners misread English | Plain-English rules, fixed labels, test with real owners, track "Didn't understand" taps |
| Data errors: till clocks, late offline sync, invoices edited or deleted after sending, negative "on order" stock ([schema](../supabase/migrations/20261006000001_schema.sql)) | Stamp each issue "data received by", flag weeks with late uploads, leave back-dated vendeur sales out of hourly analysis |
| Short history | Confidence words, minimum-volume filters, no seasonal claims until a year of data exists |
| Interest fades: in a Kenyan SMS programme, gains vanished by 12 months as engagement dropped ([Mehmood 2024](https://www.theigc.org/sites/default/files/2025-03/Mehmood-Working-Paper-September-2024.pdf)) | Only the client's own numbers, a rotating "spotlight", the monthly results statement, and cutting alert types with low act rates |
| Meta reclassifies Boost as "marketing" (about 5–6× the cost, different opt-in rules) | Keep templates factual ("Your weekly report is ready") and verify Meta's category rules |
| Bad automatic price advice | Test-only suggestions, steps capped at 5–8%, owner confirmation, results reported back |

## Conclusion

QuickSales' advantage is local, not technical. Global tools do not combine supplier bills linked to the goods they bought, vendeur credit, two currencies and WhatsApp delivery. QuickSales already holds that ledger. The April 2027 dollar-cash ban gives it a timely reason to start the conversation with clients now. The most valuable thing to build is not the newsletter itself but the action log behind it. Once every recommendation is tagged, approved and measured, the subscription can show what it earned. Thresholds can then tune themselves to each client, and Boost can move from plausible guesses to the client's own evidence.

That sets the order: Insights first, because its data and its willingness-to-pay precedents are strongest. Boost earns its price through tests it can prove. The real open questions can only be answered by a 4-week pilot with the cosmetics dealer, not by more desk research: how well owners read English, what they will pay, and which decisions they actually act on.
