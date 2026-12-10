# Insight methods for the "QuickSales Insights" and "QuickSales Boost" weekly newsletters (cosmetics wholesale/retail, Kinshasa)

Scope note for the report writer: the cited findings below come from web sources found in this session. Formulas and thresholds marked "proposed default" under Inferences are my synthesis for a small, multi-shop cosmetics dealer. They are starting points to calibrate on the client's own data, not published benchmarks. Two hosts could not be fetched in this session (flora.insead.edu, en.wikipedia.org), so the INSEAD eye-tracking shelf paper and the full Wikipedia safety-stock page were not read directly.

---

## 1. Week-over-week movers and anomaly detection ("what moved, what didn't, unexpected spikes")

### Takeaway
Do not compare last week only with the week before. Compare each item/category with a robust baseline: the median of the last 4–8 comparable weeks. Flag "unexpected" movement with a median/MAD-based modified z-score (|z| > 3.5 is the standard cutoff), and add minimum-volume and minimum-percentage filters so small-number noise is never reported. Payday and holiday effects are real and large, so they should be labelled as expected, not shown as anomalies.

### Cited Findings
- NIST's Engineering Statistics Handbook gives the Iglewicz–Hoaglin modified z-score, Mi = 0.6745 × (xi − median) / MAD, and says values with |Mi| > 3.5 should be labelled potential outliers. — [NIST/SEMATECH e-Handbook, Detection of Outliers](https://itl.nist.gov/div898/handbook/eda/section3/eda35h.htm)
- NIST notes that the ordinary z-score is misleading in small samples, because the maximum attainable z-score is bounded by (n−1)/√n. The mean and standard deviation are also distorted by the outliers you are trying to detect, which is why median/MAD versions are preferred. — [NIST e-Handbook](https://itl.nist.gov/div898/handbook/eda/section3/eda35h.htm); [Springer chapter on outlier detection](https://link.springer.com/content/pdf/10.1007/978-3-319-43742-2_14.pdf)
- Implementations differ in scaling convention. One open-source tool (hyperfine) uses 1.4826 × MAD with a much larger threshold, so you need to check the convention before copying a threshold. A Python implementation replaces a zero MAD with a tiny positive number. — [hyperfine outlier_detection.rs](https://docs.rs/crate/hyperfine/1.18.0/source/src/outlier_detection.rs); [GitHub gist](https://gist.github.com/Szuuuken/1c9fc3ab9d08d6a12bad5b929cbb5a46)
- Comparing only a promotion week with the prior week misses seasonality and the post-promotion dip. A counterfactual baseline is needed. — [Circana, "How to tell if a promotion drove real growth"](https://www.circana.com/post/how-to-tell-if-a-promotion-drove-real-growth)
- Payday effect. Stephens found that UK household consumption is "excessively sensitive" to paycheck receipt, and that US spending rises right after Social Security checks arrive, in both amount and likelihood of purchase. — [Stephens, NBER WP 9356 (RePEc)](https://econpapers.repec.org/RePEc:nbr:nberwo:9356); [Stephens, "3rd of tha Month", NBER WP 9135](https://www.nber.org/system/files/working_papers/w9135/w9135.pdf)
- Gelman et al. (2014) reportedly found that total spending rises about 70% above the daily average on the day a regular paycheck arrives. I saw this only in a search summary of the related literature and did not verify it against the original paper. — [Payday literature review, SSRN 3296822](https://publikationen.ub.uni-frankfurt.de/opus4/files/47634/SSRN-id3296822.pdf)
- Kinshasa-specific seasonality: January is described as a hard month because holiday spending has drained reserves, and trade "tourne au ralenti" (runs slowly). — [allAfrica, "Après les fêtes, les Kinois se serrent la ceinture" (Jan 2025)](https://fr.allafrica.com/stories/202501230166.html)
- Most Congolese salaries are paid in francs and there have been salary arrears, which affects when customers have cash. — [eNCA/AFP, DR Congo currency drops](https://www.enca.com/business/it-hurts-dr-congo-currency-drops-amid-war-spending-arrears-payments)

### Inferences
- **Proposed default baseline.** For each SKU × shop, take the median weekly units over the previous 8 complete weeks, or 4 weeks if history is short. Exclude weeks flagged as promo or stockout weeks, where closing stock = 0 for more than 2 days, so the baseline reflects normal demand. For day-level views, use the same weekday (e.g., the last 8 Saturdays).
- **Proposed default anomaly rule. All three conditions must hold:**
  1. Modified z-score |Mi| ≥ 3.5, computed over the 8-week window (current week vs. baseline median/MAD).
  2. Absolute change ≥ a volume floor, e.g., ≥ 6 units, ≥ 1 dozen, or ≥ US$50 of revenue. This keeps "1 → 3 units = +200%" out of the newsletter.
  3. Relative change ≥ ±50% vs. baseline median.
  - If MAD = 0, which is common for slow items that sell 0 most weeks, fall back to a Poisson check. Flag if P(X ≥ observed | λ = 8-week mean) < 1%. (Poisson tail test is general statistics knowledge, not from a fetched source.)
- **Seasonality labels instead of false alarms.** Tag weeks that contain month-end/payday, public holidays, Christmas/New Year, and the January slowdown. Show spikes in those weeks as "expected (fin du mois)". Payday timing for Kinshasa (public vs. private sector, and arrears) should be learned from the client's own data, e.g., average sales by day-of-month over 6–12 months.
- **"What moved / what didn't" lists, proposed:**
  - **Top risers / fallers:** rank by absolute revenue or margin change vs. baseline, not by % change. % change favours tiny items.
  - **"Stopped selling":** A/B items with baseline ≥ 1 unit/week and 0 units this week while stock > 0. This may signal a placement, price or stock-location problem.
  - **"Unexpected spike":** passes the rule above and is not explained by a promo or a seasonal tag. Ask the owner to check whether it was one big vendeur order (concentration check: if one customer accounts for > 50% of the spike, label it "one large order", not "trend").
- **Wholesale noise.** In a dealer that sells by carton to vendeurs, one carton order can create a fake "trend". Run anomaly detection separately on retail (piece) sales and wholesale (dozen/carton) sales, or count distinct buyers as well as units.
- **How to present to the owner (example):** "Crème X: 46 pièces vendues cette semaine contre 15 d'habitude (×3). Raison probable: 1 vendeur a pris 30 pièces. Action: vérifier si c'est une nouvelle demande avant de recommander." ("Cream X: 46 pieces sold this week vs. 15 usually (×3). Likely reason: one vendeur took 30 pieces. Action: check whether this is new demand before reordering.") Confidence: low if driven by one buyer, high if spread across many tickets/shops.

### Gaps
- No Kinshasa-specific study was found on payday timing, civil-servant pay dates, or the size of month-end spikes in retail sales. This must be calibrated from the client's own history.
- No authoritative DRC public-holiday calendar was retrieved in this session. The report writer should list official holidays from a government source before hard-coding them.
- I found no source on minimum history length for robust anomaly detection with weekly retail data. The 4–8 week window is a practitioner convention, not a cited standard.

---

## 2. Inventory analytics: ABC/XYZ, cover, reorder point and safety stock, sell-through, stock-to-sales, dead stock, GMROI, turnover, intermittent demand

### Takeaway
A small dealer needs only a handful of explainable metrics:
- ABC (by revenue and by gross margin) and XYZ (weekly demand CV) to segment items.
- Weeks of cover vs. lead time to trigger reorders.
- A simple reorder point with z-based safety stock.
- Sell-through and GMROI to judge whether stock earns its keep.
- Age-based slow/dead-stock tiers.

For items that sell in fewer than about 3 of every 4 weeks, the Syntetos–Boylan ADI/CV² test shows they are "intermittent/lumpy". Standard formulas mis-state their need, so Croston-type rates or simple min/max rules should be used instead.

### Cited Findings
**Reorder point and safety stock**
- Reorder point = (average daily usage × lead time) + safety stock. — [Shopify, Safety stock](https://www.shopify.com/blog/safety-stock)
- Safety stock for demand variability = Z × σ(demand) × √(lead time). — [Amazon Business, Safety stock](https://business.amazon.com/en/blog/safety-stock)
- Safety stock for lead-time variability (Heizer & Render) = Z × σ(lead time) × average demand. It is useful when supplier lead times vary but ignores demand changes. — [Shopify, Safety stock](https://www.shopify.com/blog/safety-stock)
- Z values: 1.29 for a 90% cycle service level, 1.65 for 95%, 2.33 for 99%. — [NC State SCM Initiative, Safety stock](https://scm.ncsu.edu/scm-articles/article/safety-stock)
- In Excel, Z = NORMSINV(service level), e.g., NORMSINV(95%) = 1.65. — [Wikipedia, Safety stock](https://www.Wikipedia.org/wiki/Buffer_stock)
- Simple rule of thumb: safety stock = (max daily usage × max lead time) − (avg daily usage × avg lead time). It works for steady demand. — [Shopify, Safety stock](https://www.shopify.com/blog/safety-stock)

**Weeks of supply / days of cover**
- Weeks of supply = on-hand units ÷ average weekly units sold, usually averaged over the last 4, 8 or 12 weeks. A forward version uses forecast demand instead. — [Inventory Planner, Weeks of supply](https://inventory-planner.com/weeks-of-supply); [RetailBoss glossary](https://retailboss.co/retail-glossary/weeks-of-supply/); [QuickBooks, Weeks on hand](https://quickbooks.intuit.com/r/inventory/weeks-on-hand-formula/)
- Days inventory outstanding = average inventory ÷ COGS × 365. You can substitute 90 days for a quarter. — [Shopify, Days inventory outstanding](https://www.shopify.com/blog/days-inventory-outstanding)

**ABC and XYZ segmentation**
- ABC class thresholds vary by objective. — [Wikipedia, ABC analysis](https://www.wikipedia.org/wiki/ABC_analysis)
- XYZ thresholds are not standardized:
  - An IEOR course page uses CV < 0.5 = X, 0.5–1.0 = Y, ≥ 1.0 = Z, and calls the thresholds industry-dependent. — [neoprimate IEOR notes, XYZ](https://neoprimate.github.io/IEOR/supply-chain/classification/xyz/index.html)
  - Mecalux uses X ≤ 10%, Y 10–25%, Z > 25%, and says limits are set per company. — [Mecalux, ABC XYZ](https://www.mecalux.com/blog/abc-xyz)
  - SCM Dojo also places the X cutoff at 0.5. — [SCM Dojo, ABC-XYZ guide](https://www.scmdojo.com/blog/abc-xyz-analysis-complete-guide/)

**Intermittent demand (Syntetos–Boylan, Croston)**
- The Syntetos–Boylan–Croston (2005, JORS) categorization uses the average inter-demand interval (ADI) and squared CV of non-zero demand sizes (CV²), with cutoffs ADI = 1.32 and CV² = 0.49. Quadrants: smooth (ADI < 1.32, CV² < 0.49), intermittent (ADI ≥ 1.32, CV² < 0.49), erratic (ADI < 1.32, CV² ≥ 0.49), lumpy (both high). — [Syntetos, Boylan & Croston 2005 (Salford repository)](https://salford-repository.worktribe.com/output/1474812/on-the-categorization-of-demand-patterns); [arXiv 2504.05894, model-based demand classification](https://arxiv.org/html/2504.05894v1); [SAJIE paper](https://scielo.org.za/pdf/sajie/v21n2/11.pdf)
- Croston's method smooths demand sizes and inter-demand intervals separately with two simple exponential smoothing steps. — [SAJIE paper](https://scielo.org.za/pdf/sajie/v21n2/11.pdf); [arXiv 2504.05894](https://arxiv.org/html/2504.05894v1)

**Sell-through, stock-to-sales, GMROI**
- Sell-through rate = units sold ÷ units received, typically over ~30 days. Example: 50,000 sold / 75,000 received ≈ 66.6%. — [Shopify, Inventory formulas](https://shopify.com/retail/inventory-formulas)
- Stock-to-sales ratio = inventory value ÷ sales value for the period. — [Shopify, Inventory formulas](https://shopify.com/retail/inventory-formulas)
- GMROI = gross margin ÷ average inventory at cost. Above 1 means stock earns more than it costs, below 1 means a loss. — [Shopify, GMROI](https://www.shopify.com/blog/gmroi); [QuickBooks, GMROI](https://quickbooks.intuit.com/r/article/gmroi-formulas-calculations-for-inventory-analysis-methods)
- Published GMROI benchmarks (2021) are category-specific, e.g., ~2.56 for family clothing and ~2.50 for furniture. They are only meaningful within a niche. — [Shopify, GMROI](https://www.shopify.com/blog/gmroi)

**Slow and dead stock thresholds**
- Thresholds vary by industry:
  - Slow-moving: roughly 90–180+ days. — [Tally Solutions glossary](https://tallysolutions.com/glossary/slow-moving-inventory/)
  - Dead: typically not called dead until ~180 days. — [Shopify, Slow-moving inventory](https://www.shopify.com/in/blog/slow-moving-inventory)
  - Grocers may flag at 30 days, furniture retailers at 180+. — [Red Stag Fulfillment](https://redstagfulfillment.com/how-to-identify-slow-moving-inventory)
  - Example rule: zero sales in 180 days with stock on hand. — [Finale Inventory](https://www.finaleinventory.com/?p=12987)
- Obsolete or dead inventory is stock the business no longer expects to sell because demand has dried up. — [NetSuite, Obsolete inventory](https://www.netsuite.com/portal/resource/articles/inventory-management/obsolete-inventory.shtml)

### Inferences
**Proposed defaults for this business.** Weekly review, weekly data, 1 warehouse plus N shops.

- **ABC.** Rank SKUs by trailing-13-week revenue (USD-equivalent). Classes: A = cumulative top 80%, B = next 15%, C = last 5%. Run a second ABC on gross margin. An item that is A on revenue but C on margin is a "volume driver, low profit" item and a candidate for a price check (see section 4). These cut-offs are a common Pareto convention, not a cited standard.
- **XYZ.** CV = σ/μ of weekly units over 13–26 weeks. X < 0.5, Y 0.5–1.0, Z > 1.0, following the IEOR convention, which suits noisy weekly retail data better than Mecalux's 10%/25% bands. For items with ADI ≥ 1.32 (selling in fewer than about 3 of 4 weeks), skip XYZ and use the Syntetos–Boylan class.
- **Weeks of cover (WoC).**
  - WoC = (on-hand + on-order not yet received) ÷ average weekly units sold over the last 8 weeks.
  - Use a trimmed or median average so one big vendeur order does not inflate it.
  - Compute at each shop and at network level (warehouse + shops).
- **Reorder point / order-up-to level (periodic weekly review).** This is a general inventory-textbook formula, not taken from a fetched source.
  - Order-up-to S = d̄ × (L + R) + SS
  - SS = z × σ_d × √(L + R)
  - where d̄ = average weekly demand, σ_d = weekly SD, L = supplier lead time in weeks, R = review period (1 week).
  - If lead time is unreliable (imports, port delays, road closures in rainy season), use SS = z × √((L+R) × σ_d² + d̄² × σ_L²). This combined formula is the standard textbook version from general knowledge. I could not fetch the full Wikipedia page to cite it.
  - Order quantity = S − (on-hand + on-order). Round up to supplier pack (dozen/carton).
  - Service levels: z ≈ 1.65 (95%) for A-X/A-Y items, 1.29 (90%) for B, about 0.84 (80%) for C. Do not hold safety stock for Z/lumpy C items; reorder only to firm vendeur orders.
- **Fast mover with low stock (newsletter trigger).** Flag when:
  - the item is A or B class,
  - weekly sales are at or above the 8-week median,
  - WoC < (L + R + 1 week buffer),
  - and no open purchase order covers it.
  
  Present as "Reorder X cartons now. At the current pace you run out in ~N days, and the supplier needs M days."
- **Slow/dead stock tiers (from last month's data; tighter than generic retail because cosmetics expire and cash is scarce):**
  - Slow: WoC > 12 weeks, or sell-through < 25% within 30 days of receipt.
  - Dormant: no sale in 30 days at that shop while other shops still sell it. This is a transfer candidate (section 7).
  - Dead: no sale in 60–90 days anywhere in the network. Clearance, bundle, return to supplier, or write-off.
  
  Rank by tied-up cash (units × unit cost), not by units, and show the top 10.
- **Turnover and GMROI per category.**
  - Inventory turnover = COGS (13 weeks, annualized) ÷ average inventory at cost.
  - GMROI = gross margin ÷ average inventory at cost.
  - Show these monthly rather than weekly; they move slowly. Use them to tell the owner which categories "pay rent" (GMROI well above 1) and which tie up cash.
- **Intermittent items.**
  - Croston forecast = smoothed non-zero demand size ÷ smoothed interval.
  - The Syntetos–Boylan approximation (SBA) multiplies this by (1 − α/2) to reduce Croston's known bias. This correction is from general knowledge, not a fetched source.
  - In practice, for a few hundred slow cosmetics SKUs, a min/max rule is easier to explain. For example, "keep 1 dozen in the warehouse, 2–3 pieces per shop, reorder when warehouse hits 0".
- **Owner presentation example:** "Vous avez 2 400 $ bloqués dans 14 articles qui n'ont rien vendu depuis 60 jours" ("You have $2,400 tied up in 14 items that haven't sold anything in 60 days"). Plain words like "argent bloqué" (money tied up) and "jours de stock" (days of stock) work better than "GMROI" and "WoC".

### Gaps
- No cosmetics/beauty-specific GMROI, turnover, or sell-through benchmark was found. Do not present industry comparisons to the owner without one.
- No source was found on supplier lead-time variability for Kinshasa imports (e.g., via Matadi port or overland). The client must record order date vs. receipt date to estimate L and σ_L.
- The SBA correction factor and combined demand/lead-time safety-stock formula come from general knowledge. The relevant pages could not be fetched (en.wikipedia.org blocked in this session).
- US Census inventory-to-sales ratios surfaced only in a search summary without a primary link, so they are not used here.

---

## 3. Supplier credit decisions: reorder vs. return vs. request an extension when a bill is due and stock is unsold

### Takeaway
Tie each supplier bill to the stock it bought. Compare (a) how much of that stock is sold or likely to sell before the due date with (b) the amount due. Use sell-through and weeks of cover to choose:
- **Reorder:** stock is selling fast.
- **Pay and hold:** stock is selling on plan.
- **Request extension:** stock is selling, but slower than the credit term.
- **Return/swap:** sale-or-return or consignment terms exist and the item is not moving.
- **Clear:** no return possible.

Supplier credit (DPO) is free financing that offsets days of inventory and days of vendeur credit in the cash conversion cycle.

### Cited Findings
- Cash conversion cycle: CCC = DIO + DSO − DPO.
  - DIO = average inventory ÷ COGS × 365.
  - DPO = average accounts payable ÷ COGS × 365.
  - Sources differ on whether DSO uses total revenue or credit sales.
  - Shopify's worked example: 48.7 + 21.9 − 25.6 ≈ 45 days.
  
  — [Seeking Alpha, CCC](https://seekingalpha.com/article/4520581-cash-conversion-cycle-definition-formula); [Shopify, Cash conversion cycle](https://www.shopify.com/blog/cash-conversion-cycle); [Zoho, CCC guide](https://www.zoho.com/books/academy/financial-management/cash-conversion-cycle-guide.html)
- A higher DPO gives a free source of short-term financing. Xero warns the aim is to optimize DPO while keeping good standing with vendors. — [Shopify, CCC](https://www.shopify.com/blog/cash-conversion-cycle); [Xero, CCC](https://www.xero.com/us/guides/cash-conversion-cycle/)
- Leaner inventory (lower DIO) and faster collections (lower DSO) shorten the cycle. — [AFP, Cash conversion cycle](https://www.financialprofessionals.org/training-resources/resources/articles/Details/cash-conversion-cycle-what-is-it-and-how-can-you-improve-it)
- **Sale or return (SOR):** the retailer pays only once goods are sold. It shifts unsold-stock risk from the retailer to the supplier, and unsold items can be returned. — [Global Sources, What is Sale or Return](https://www.globalsources.com/knowledge/what-is-sale-or-return-sor)
- **Consignment:** goods remain the consignor's (supplier's) inventory until sold and are not in the retailer's ending inventory. — [NetSuite, Consignment inventory](https://www.netsuite.com/portal/resource/articles/inventory-management/consignment-inventory.shtml); [Wikipedia, Consignment agreement](https://en.wikipedia.org/wiki/Consignment_agreement)
- Consignment/SOR agreements should specify:
  - freight costs,
  - insurance/damage/loss liability,
  - how long the retailer keeps stock,
  - commission or margin,
  - what happens to unsold stock (return after a set period, swap for new stock, or discount with approval).
  
  — [Lightspeed, Consignment inventory](https://www.lightspeedhq.com/blog/what-is-consignment-inventory/); [Sprintlaw, Consignment agreement](https://www.sprintlaw.co.uk/articles/what-is-a-consignment-agreement)

### Inferences
**Proposed "bill due soon" decision rule**, run weekly for every supplier invoice due in the next 14–21 days.

1. **Link bill to items.** For each line on the bill, compute:
   - units received,
   - units sold since receipt, network-wide,
   - sell-through % = sold ÷ received,
   - days since receipt,
   - current WoC.
2. **Cash coverage ratio** = (revenue already collected from these items + expected revenue from forecast sales until due date) ÷ amount due.
   - Expected revenue = avg daily units × days to due × avg net selling price.
   - Subtract the share sold on vendeur credit that won't be collected by the due date (use the vendeur's average days-to-pay; see section 7).
3. **Decision matrix (proposed thresholds, calibrate per supplier):**

| Situation | Signal | Recommended action |
|---|---|---|
| Selling fast | Sell-through ≥ 60% within 30 days and WoC < L + R + 1 | **Pay on time and reorder.** Good payment history strengthens the next negotiation. |
| On plan | Sell-through 30–60%, WoC 4–12 weeks, coverage ratio ≥ 1 | **Pay, do not reorder yet** |
| Slow but moving | Sell-through 15–30%, item sold in ≥ 3 of last 4 weeks, WoC ≤ 2× credit term, not near expiry | **Request extension** (e.g., +15–30 days). Show the supplier the sell-through figures and propose a partial payment. |
| Not moving, returnable | Sell-through < 15–20% after 30–45 days, or no sale in 30 days, and SOR/consignment/swap terms exist | **Return or swap** for a faster-moving SKU from the same supplier |
| Not moving, not returnable | Same as above, no return terms | **Pay** (protect credit) **and clear stock:** transfer to the best shop, bundle with a fast mover, offer to vendeurs at a small discount, use as a "quiet hour" offer |
| Coverage ratio < 0.5 across the whole supplier | Cash risk | **Prioritize:** list which bills to pay first (critical suppliers of A items) and which to negotiate |

4. **Negotiation framing for Kinshasa.** Supplier credit there is often relationship-based and informal (inference; no source found). The newsletter should give the owner a one-line "argument". Example: "Nous avons vendu 40% en 3 semaines, nous demandons 15 jours de plus et payons 50% aujourd'hui" ("We sold 40% in 3 weeks. We are asking for 15 more days and paying 50% today").
   - Ask new suppliers for SOR or consignment on new/untested lines in particular. SOR shifts the risk of an unproven product to the supplier.
5. **Track per supplier:** DPO actually achieved, number of extensions requested and granted, return rate, lead time. Over time this shows which suppliers are "financing partners" and which are cash drains.
6. **Currency caution.** If the bill is in USD and sales are in CDF, a franc depreciation between sale and payment raises the real cost of the bill. Show coverage in USD-equivalent at today's rate (section 7).

### Gaps
- No source was found on how Kinshasa or Central African cosmetics wholesalers typically structure supplier credit, SOR or consignment, or how often extensions are granted. Practices are likely informal; this would need interviews with the client.
- No empirical benchmark was found for "acceptable" sell-through before requesting an extension or return. The thresholds above are proposals.

---

## 4. Pricing: raise price slightly on fast movers; pass on cost decreases; elasticity with sparse data; psychological price points; bundles; risks of automated advice

### Takeaway
Small price moves are the most powerful profit lever: about +8% operating profit per 1% price at constant volume, according to McKinsey. But elasticity estimated from a small retailer's history is unreliable and usually biased toward looking more price-sensitive than it really is. Price advice should therefore be:
- framed as a small, reversible test (one shop vs. control shops, 2–4 weeks),
- limited to fast movers with stockouts or low cover that are not price-comparison items,
- explained with a break-even volume rule.

Cost decreases are normally passed on slowly ("rockets and feathers"). Deliberately passing them on for visible, price-sensitive items can win volume and trust.

### Cited Findings
**Size of the price lever**
- McKinsey's economics show a 1% price increase with stable volume raises operating profit by about 8%. That is nearly 50% more impact than a 1% fall in variable costs. — [McKinsey Quarterly, "The power of pricing"](https://www.mckinsey.com/capabilities/operations/our-insights/the-power-of-pricing)
- A later McKinsey analysis puts the figure at 8.7% operating profit for a 1% price increase with no volume loss. — [McKinsey, "Using big data to make better pricing decisions"](https://www.mckinsey.com/capabilities/growth-marketing-and-sales/our-insights/using-big-data-to-make-better-pricing-decisions)
- For distributors, McKinsey estimates a 1% price increase yields about a 22% increase in EBITDA. — [McKinsey, "Pricing: Distributors' most powerful value-creation lever"](https://www.mckinsey.com/business-functions/marketing-and-sales/our-insights/pricing-distributors-most-powerful-value-creation-lever)
- Kantar attributes a ">10%" figure to McKinsey, which conflicts with McKinsey's own 8–8.7%. — [Kantar](https://www.kantar.com/Inspiration/Brands/What-if-price-not-volume-is-your-biggest-growth-opportunity)
- Price cuts rarely pay. A search summary of McKinsey's pricing work says a 5% price cut needs an 18.5% volume increase just to break even. — [McKinsey Quarterly, "The power of pricing"](https://www.mckinsey.com/capabilities/operations/our-insights/the-power-of-pricing). I did not read the full article; the 18.5% figure implies a ~32% contribution margin.

**Elasticity from sparse data**
- In a large-scale grocery pricing experiment, elasticities estimated from observational (historical) price changes were systematically more negative than those from randomized prices:
  - Test stores moved from −2.05 (observational) to −0.34 (experimental).
  - Control stores were −1.63 to −1.97.
  - Historical price changes reflect demand conditions, which biases naive estimates.
  
  — [Kellogg, "Prices are endogenous: evidence from a large-scale pricing field experiment" (2024)](https://www.kellogg.northwestern.edu/faculty/research/detail/2024/prices-are-endogenous-evidence-from-a-large-scale-pricing/); [MSI Report 24-139](https://thearf-org-unified-admin.s3.amazonaws.com/MSI_Report_24-139.pdf)
- A practical method is to compare log-quantity and log-price averages per product-store over a control period and a test period, using control stores in a difference-in-differences design. Small random price variation avoids the bias. — [MSI Report 24-139](https://thearf-org-unified-admin.s3.amazonaws.com/MSI_Report_24-139.pdf); [Kellogg 2024](https://www.kellogg.northwestern.edu/faculty/research/detail/2024/prices-are-endogenous-evidence-from-a-large-scale-pricing/)

**Fairness and cost pass-through**
- Kahneman, Knetsch & Thaler (1986): 82% of respondents judged it unfair for a store to raise snow-shovel prices from $15 to $20 after a snowstorm. Exploiting demand surges or shortages is seen as unfair. Passing on cost increases is generally seen as acceptable. — [Kahneman, Knetsch & Thaler, "Fairness as a Constraint on Profit Seeking", AER 1986](https://eml.berkeley.edu/~saez/course131/Kahneman-FairnessConstraintProfit-1986.pdf)
- A recent replication: 56.3% found demand-driven price increases unacceptable vs. 45.7% for supply (cost)-driven increases. — [arXiv 2403.07617](https://arxiv.org/pdf/2403.07617)
- "Rockets and feathers": firms raise prices faster after cost increases than they cut them after decreases (Bacon 1991). Peltzman (2000) found asymmetry in 242 product markets. The phenomenon imposes an extra cost on consumers. — [Wikipedia, Asymmetric price transmission](https://Www.wikipedia.org/wiki/Asymmetric_price_transmission); [FTC working paper on asymmetric pass-through](https://www.ftc.gov/sites/default/files/documents/reports/asymmetric-pass-through-u.s.gasoline-prices/wp302_0.pdf); [World Bank, Bacon & Kojima](https://openknowledge.worldbank.org/server/api/core/bitstreams/5662ddc7-ae0e-5e4a-9816-01828d623e62/content)
- One explanation is menu costs: retailers do not adjust prices for small cost changes. — [Loy et al., Asymmetric cost pass-through (AgEcon)](https://ageconsearch.umn.edu/record/212156/)

**Psychological price points and multi-buy**
- Anderson & Simester (2003) field experiments: $9 price endings increased demand in all three experiments. The effect was stronger for new items and weaker when "Sale" cues were present. — [Kellogg, "Effects of $9 price endings on retail sales"](https://www.kellogg.northwestern.edu/faculty/research/detail/2003/effects-of-9-price-endings-on-retail-sales-evidence); [MIT DSpace PDF](https://dspace.mit.edu/bitstream/handle/1721.1/28682/59006092-MIT.pdf)
- Multi-unit pricing ("3 for $3" vs. "1 for $1") increased average sales by over 30% in 12 of 13 categories, across 89 grocery stores. This is anchoring on purchase quantity (Wansink, Kent & Hoch, JMR 1998). — [Newswise/University of Illinois release](https://newswise.com/articles/supermarket-displays-that-doubled-sales); [EconBiz record of JMR 1998 paper](https://www.econbiz.de/Record/an-anchoring-and-adjustment-model-of-purchase-quantity-decisions-wansink-brian/10006671486)

### Inferences
**Break-even rules to show the owner (simple arithmetic, not from a source).** With gross margin m (as a fraction of price):
- **Price increase:** for a price increase of Δp, volume can fall by up to Δp ÷ (m + Δp) before gross profit drops. Example: margin 25%, +5% price means you can lose up to 16.7% of units and still earn the same.
- **Price cut:** a price cut of Δp needs a volume increase of Δp ÷ (m − Δp). Example: margin 25%, −5% price needs +25% units. At 32% margin, −5% needs ≈ +18.5%, matching the McKinsey figure.

**Proposed "raise price slightly" rule (QuickSales Boost).** Flag an item when all of these hold:
- A-class by units,
- X or Y demand (stable),
- stocked out or WoC < lead time at least twice in the last 8 weeks, or sells out of a delivery faster than the reorder cycle,
- not a "known-value item" vendeurs compare across dealers (owner tags these once),
- current gross margin below the category median.

Suggested move:
- Smallest step to the next natural price point. In CDF this usually means the next round 500 or 1,000 FC step. In USD, +$0.25/+$0.50 per piece, or a few % per dozen/carton.
- Test in one shop for 2–4 weeks, with other shops as control.
- Roll back if units fall more than the break-even volume loss.

**Proposed "pass on cost decrease" rule.** When a supplier cost falls ≥ 5%, or the franc strengthens enough that the USD cost of CDF-priced goods falls, flag:
- **Visible, price-sensitive items** (B/C margin rank, high unit volume, vendeur-compared): pass on most of the decrease. Promote it as "nouveau prix" (new price) to vendeurs. Expected outcome: volume growth and goodwill.
- **Inelastic or specialty items:** keep the margin.

Tell the owner the trade-off in money: "Baisser de 5% coûte ~X $/semaine si les volumes ne bougent pas; il faut +Y% de volume pour gagner plus" ("Cutting 5% costs ~X $/week if volumes don't change; you need +Y% volume to come out ahead").

**Fairness framing.** Because customers punish demand-driven increases more than cost-driven ones:
- Do not recommend raising prices during visible shortages or on items vendeurs depend on.
- Prefer framing increases around cost/currency.
- Phase increases in quietly at reorder time.

**Price-ladder consistency (margin leakage).** Check that:
- piece price × 12 ≥ dozen price ≥ carton price ÷ (pieces per carton ÷ 12),
- and each level stays above cost + minimum margin.

Inconsistent ladders let customers buy cheaply at the wrong level. This is a common data-entry error when moving between piece/dozen/carton units.

**Charm pricing in CDF.** 9-ending evidence comes from US catalogues. In Kinshasa, prices in CDF are typically round, because large-denomination notes are used and small change is scarce. Charm endings may be impractical. Test multi-buy or round-number bundles ("3 pour 10 000 FC") instead. The claim about notes and change is an inference; no source was fetched.

**Bundles/multi-buy.** Use "2 + 1 offert" (buy 2, get 1 free) or "3 pour X" mainly to:
- move slow/expiring stock attached to a fast mover,
- increase units per vendeur order.

Check the result against the margin of the free unit.

**Risks of automated price advice to flag in the product:**
- Observational elasticity is biased (per the Kellogg study).
- Unit-of-measure errors (piece vs. dozen) can generate absurd suggestions.
- Competitor reaction and vendeur defection are invisible in the data.
- Fairness backlash.
- Currency moves can masquerade as demand changes.

Mitigations:
- Always present price advice as "suggestion to test", never as an automatic change.
- Cap the step (e.g., ≤ 5–8%).
- Require owner confirmation.
- Report the test result back in a later newsletter.

### Gaps
- No study was found on price elasticity of cosmetics in Sub-Saharan African or Kinshasa markets. No source was found on how Kinshasa consumers perceive price endings or round prices.
- The 1998 multi-unit study is co-authored by Brian Wansink. From general knowledge (not verified in this session), Cornell found research misconduct in some of his later work in 2018, and several papers were retracted. Verify that the 1998 JMR paper is not among them before citing it prominently.
- A more recent supermarket field study (+19.5% units for multi-unit vs. equal single-unit discounts) appeared in search snippets, but its source could not be pinned down, so it is excluded.
- No competitor-price data source for Kinshasa was identified. Any "competitor price" rule needs manual price checks by staff.

---

## 5. Promotions and quiet periods: dayparting from timestamps, limited-time offers, promo lift and cannibalisation, using promo items

### Takeaway
Build a weekday × hour heatmap of transactions and revenue per shop from invoice timestamps. Use the median over 8 weeks to find recurring quiet slots. Offer limited-time deals in those slots, using slow or overstocked items or supplier-funded promo items, not A-class fast movers.

Measure each promotion against a baseline, with other shops as controls. Promotions in general raise the volume of the promoted item but can lose money through:
- discounts given to customers who would have bought anyway,
- cannibalisation,
- pull-forward.

Off-peak incentives do shift some demand, but the evidence is mostly from restaurants and delivery platforms.

### Cited Findings
**Promotion measurement**
- Promotion measurement starts with a counterfactual baseline. Gross lift = promoted sales − baseline. — [Umbrex, Retail promotion incrementality decomposition](https://umbrex.com/?p=389391)
- An inaccurate baseline compromises every downstream metric. — [Talon.One, Measure promotion ROI](https://www.talon.one/blog/measure-promotion-roi)
- Cannibalisation: a deal on one SKU or pack size can pull volume from the brand's other SKUs. Measuring at portfolio/category level is more honest than measuring the promoted item alone. — [Circana](https://www.circana.com/post/how-to-tell-if-a-promotion-drove-real-growth)
- Pull-forward shows up as a post-promotion dip below baseline. — [Circana](https://www.circana.com/post/how-to-tell-if-a-promotion-drove-real-growth)
- A promotion can show strong lift yet lose money because the discount subsidizes buyers who would have paid full price. — [Umbrex, Baseline–incremental promotion decomposition](https://umbrex.com/?p=402685)
- Test conclusions by varying baseline assumptions and recovery-window length, and report ranges rather than point estimates. — [Umbrex](https://umbrex.com/?p=402685)
- Halo (lift to complementary items) is hard to quantify reliably. McKinsey describes basket-based approaches that need years of transaction data. — [McKinsey Periscope, promotions article (PDF)](https://www.mckinsey.com/capabilities/growth-marketing-and-sales/solutions/periscope/our-insights/articles/~/media/257314199D824FCF923EBD127DA527F8.ashx)

**Off-peak incentives**
- Happy hour is described as a way to generate revenue in times of day when business is slow. — [University of Houston, Happy Hour case (Cox)](https://www.bauer.uh.edu/cox/Documents/3.%20Third%20Quiz/Chapter%208/Happy%20Hour.docx)
- Stated preference: more than three-quarters of 367 restaurant respondents said they would accept an incentive to dine off-peak. — [Susskind et al., Cornell](https://ecommons.cornell.edu/bitstream/handle/1813/71857/Susskind16_An_Evaluation_of_Guests__Preferred_Incentives_to_Shift_Time_Variable_Demand_in_Restaurants.pdf)
- Observed behaviour, food delivery: within-day and across-day price variation from a dynamic pricing algorithm increased transactions in low-demand periods relative to peak. — [MacKay, Svartbäck & Ekholm, NBER conference paper](https://conference.nber.org/conf_papers/f177662/f177662.pdf)
- Observed behaviour, restaurant reservations: diners move reservations to cheaper off-peak hours within the same day. — [Univ. of Tokyo CIRJE working paper 2025](https://www.cirje.e.u-tokyo.ac.jp/research/workshops/emf/paper2025/emf0728.pdf)
- Practitioner caution: "limited-time" offers that run continuously erode trust. — [Voucherify blog (practitioner opinion)](https://www.voucherify.io/blog/field-tested-happy-hours-ideas-that-will-boost-your-sales)

### Inferences
**Quiet-slot detection (proposed).**
- For each shop, compute the median number of tickets and median revenue per (weekday, hour) over the last 8 weeks, counting only open hours.
- Quiet slot = bottom 20–25% of slots on both measures, recurring in ≥ 5 of 8 weeks.
- Show it as a simple heatmap or a sentence: "Mardi et mercredi 13h–15h: 40% de ventes en moins que la moyenne" ("Tuesday and Wednesday 1–3pm: 40% fewer sales than average").

**Caveat.** Timestamps measure transactions, not footfall. A quiet slot may mean few visitors (fix with offers or messaging to vendeurs) or visitors who don't buy (fix with staff or display). The data cannot distinguish them. Ask shop staff.

**Offer design (proposed rules for "QuickSales Boost"):**
- **Items.** Choose from the slow/dead list (section 2), near-expiry items, or supplier-funded promo items. Avoid A-class fast movers; discounting them mostly subsidizes buyers who would come anyway.
- **Mechanic.** A fixed small set (2–5 items) for a fixed window, e.g., "Heure creuse 13h–15h: 2+1 sur ces 3 articles" (Quiet hour 1–3pm: buy 2, get 1 free on these 3 items).
  - Communicate by WhatsApp/SMS to vendeurs and regular customers. This is an inference about Kinshasa channels; no source was fetched.
  - Rotate the items, and run it for a set number of weeks so the "limited" message stays credible.
- **Guardrail.** Discount depth ≤ the item's margin. Promo price must stay ≥ cost unless the item is dead or expiring stock.
- **Measuring lift (proposed, small-data friendly):**
  - Incremental units = promo-slot units − baseline units for the same slot over the prior 4–8 weeks.
  - Use another shop without the offer as a control (difference-in-differences): (test shop after − before) − (control shop after − before).
  - Check cannibalisation: sales of non-promoted items in the same category and the same slot.
  - Check pull-forward: the item's sales in the 2 weeks after.
  - Incremental gross profit = incremental units × promo margin − baseline units × discount per unit.
  - Report as a range with a confidence label, e.g., "probablement positif" (probably positive), "pas clair" (unclear).
- **Promo items (supplier-funded or free goods).** Track separately:
  - attach rate (share of tickets containing a promo item that also contain a full-price item),
  - whether promo stock is being "sold" or given away as intended.
  
  Promo items given at zero price can hide margin leakage or theft (section 7).
- **Kinshasa context (inference, unverified).** Midday heat and rain showers during the rainy season (Oct–May) may create weather-driven quiet periods. Correlating hourly sales with rain days would need external weather data, which was not researched in depth.

### Gaps
- No rigorous field experiment on off-peak or happy-hour discounts in non-food retail was found. Evidence is restaurant and food-delivery based.
- No data was found on Kinshasa shop footfall patterns by time of day or on the effect of rain on retail visits.
- No guidance was found on minimum test duration for small-shop promotions. 2–4 weeks with a control shop is a proposal.

---

## 6. Merchandising and placement: finding "high-potential" items, eye-level/near-till evidence, cross-merchandising with market basket analysis

### Takeaway
Placement effects are real but smaller and less consistent than retail folklore suggests:
- Drèze, Hoch & Purk found about 4–6% gains from better shelf management.
- Some studies find eye-level or middle shelves win. Others find position matters little once minimum facings are met.

So the newsletter should propose placement changes as small tests on a few "high-potential" items, chosen by data:
- items that sell well where they are visible or available but poorly elsewhere,
- items with high margin, high repeat or strong basket links but low exposure.

Use simple association rules (support, confidence, lift) on retail invoices to suggest which items to display together. Use minimum-count filters, because small baskets produce coincidental rules.

### Cited Findings
**Shelf placement evidence**
- Drèze, Hoch & Purk (1994, Journal of Retailing) found modest sales and profit gains (about 4%) from customized shelf sets and 5–6% changes from shelf reorganization. — [Drèze, Hoch & Purk, "Shelf Management and Space Elasticity" (UPenn repository)](https://repository.upenn.edu/handle/20.500.14332/39417)
- A later eye-tracking paper interprets the Drèze et al. work as showing that shelf position has limited influence on brand sales, and that extra facings add little once the minimum needed to avoid stockouts is met. I saw this only in a search summary; the paper could not be fetched. — [Drèze, Hoch & Purk (UPenn)](https://repository.upenn.edu/handle/20.500.14332/39417)
- Van Nierop et al. report that location has a large impact on sales, and that in most categories products perform best at eye level. — [Van Nierop et al., shelf optimization paper (Marketing Science, RUG)](https://www.rug.nl/staff/j.e.m.van.nierop/shelf%20paper%20in%20mks%20(articles%20in%20advance).pdf)
- An Icelandic in-store experiment found the middle shelf associated with the highest share of purchases, contrary to the idea that eye level dominates. — [Sigurdsson, Saevarsson & Foxall, in-store brand placement experiment (PMC)](https://pmc.ncbi.nlm.nih.gov/articles/PMC2741065)
- Relative position next to competing products has a secondary effect beyond position itself. — [Van Nierop et al.](https://www.rug.nl/staff/j.e.m.van.nierop/shelf%20paper%20in%20mks%20(articles%20in%20advance).pdf)

**Association rules**
- Support = how often a rule applies. Very low support may be chance and is used to filter rules. — [Tan, Steinbach & Kumar, Association Analysis chapter (UMN)](https://www-users.cse.umn.edu/~kumar001/dmbook/ch5_association_analysis.pdf)
- Confidence = reliability, e.g., confidence({Milk, Diapers} → Beer) = 2/3. — [Tan, Steinbach & Kumar](https://www-users.cse.umn.edu/~kumar001/dmbook/ch5_association_analysis.pdf)
- Lift = observed co-occurrence ÷ expected under independence. Lift = 1 means independent; > 1 means positive association. — [Wikipedia, Association rule learning](https://www.wikipedia.org/wiki/FP-growth); [UTK Data Lab, Association rules](https://datalab.utk.edu/bas474/chapters/AssociationRules.html)
- Practical workflow: set minimum support and confidence, then sort or filter by lift. One tutorial uses lift > 1.5. — [UTK Data Lab](https://datalab.utk.edu/bas474/chapters/AssociationRules.html); [Towards Data Science, market basket intro](https://towardsdatascience.com/a-gentle-introduction-on-market-basket-analysis-association-rules-fa4b986a40ce)

**Cosmetics and theft**
- Cosmetics are a frequent theft target because of high price relative to small size. — [CosmeticsDesign, Beauty industry hit by rise in shoplifting](https://www.cosmeticsdesign.com/Article/2013/11/14/Beauty-industry-in-Americas-hit-by-a-rise-in-shoplifting)
- This matters for "near-till/visible" placement: the most visible spots for small high-value items should also be the most supervised (inference).

### Inferences
**"High-potential" score (proposed; any 2+ signals → candidate):**
1. **Cross-shop gap.** The item's rate of sale per week in its best shop is ≥ 3× its rate in other shops with similar total sales, and it is in stock in those shops. This suggests a visibility or staff-recommendation difference.
2. **Margin rank high, volume rank low.** Top-third gross margin % in its category, bottom-half units.
3. **Basket magnet.** Appears in rules with lift ≥ 1.5 and ≥ 10–20 co-occurring tickets as the antecedent of A-class items (it "brings" other purchases).
4. **Response to past display.** Sales rose ≥ 50% in weeks after it was moved to the counter/front, compared with control shops (requires staff to log placement changes).
5. **New item.** Received < 8 weeks ago with sell-through on track (≥ 30% in first 30 days) but not yet visible. Anderson & Simester found new items respond more to price cues; new items are also unknown to customers.

**Placement suggestions to output:**
- "Move to counter/near till" for small impulse items (lip balm, small fragrances, hair accessories).
- "Eye level/middle shelf" for high-margin skincare.
- "Display next to [fast mover]" for pairs with high lift.

Each suggestion should be a 2-week test in one shop, compared with another shop.

**Basket analysis practicalities for this business:**
- Run on retail tickets only. Wholesale vendeur invoices with 20–50 lines would create spurious associations.
- Thresholds: minimum co-occurrence count ≥ 10–20 tickets over 8–13 weeks (rather than a % support, which is hard to explain), confidence ≥ 20–30%, lift ≥ 1.5.
- Show at most 3 pairs per week, in plain words: "1 client sur 3 qui achète le lait de corps X achète aussi le savon Y — placez-les ensemble" ("1 in 3 customers who buy body lotion X also buy soap Y — place them together").
- For vendeur (wholesale) data, use "customers who buy X also buy Y" at customer level (over a month) to suggest "upsell lists" to sales staff.

**Expected-impact framing.** Placement changes should be presented as small, uncertain gains (single-digit % on the item or category, per Drèze et al.), not as dramatic boosts.

### Gaps
- No cosmetics-specific placement study (eye-level, near-till, testers) with measured effect sizes was retrieved. The INSEAD eye-tracking paper on facings and shelf position (Chandon et al.) could not be fetched (flora.insead.edu blocked).
- No evidence was found on merchandising in informal or semi-formal African cosmetics shops, where layouts, counters-only service and staff-mediated selling differ from self-service Western stores. Where customers do not self-serve, staff recommendation may matter more than shelf position (inference).
- No source was found for small-data minimum-support thresholds for association rules. The counts above are proposals.

---

## 7. Other high-value insights the owner has not asked for

### Takeaway
For a multi-shop, credit-heavy, dual-currency cosmetics dealer, the biggest extra wins are likely:
1. Shop-to-shop and warehouse-to-shop stock transfers before reordering.
2. A vendeur credit aging list with "who to chase / who to stop crediting".
3. Currency-driven margin leakage: CDF prices not updated after franc depreciation.
4. Expiry or age risk for cosmetics.
5. Shrink and stock-count variance plus discount/override monitoring.
6. Cash vs. credit vs. mobile-money mix.
7. Seasonality awareness (January slump, festive season, dry vs. rainy season).

### Cited Findings
**Stock transfers / rebalancing**
- Store rebalancing moves stock among stores or between stores and warehouses to improve sell-through and availability. It is worth doing when demand differences between locations exceed the cost of moving goods. Rebalancing slow-moving staples can be poor value when movement costs erode margin. — [Racklify, What is store rebalancing](https://racklify.com/encyclopedia/what-is-store-rebalancing-goals-metrics-and-when-to-apply/)
- Vendor guidance suggests transfers when rate-of-sale gaps between stores persist for 7–10 days. — [Increff, Inter-store and warehouse transfers](https://www.increff.com/solution/inter-store-warehouse-transfers)
- Rank moves by service risk avoided vs. transfer cost; proactive rebalancing is cheaper than reactive. — [AIMMS, How to approach inventory rebalancing](https://www.aimms.com/story/how-to-approach-inventory-rebalancing/)
- LS Central uses a redistribution matrix with transfer cost, distance and duration between locations. — [LS Retail, Store stock redistribution](https://help.lsretail.com/lscentral110/Content/LS%20Retail/Replenishment/Store%20Stock%20Redistribution/Store%20Stock%20Redistribution.htm)

**Vendeur credit (accounts receivable aging)**
- Standard AR aging buckets: current, 1–30, 31–60, 61–90, 90+ days past due. Businesses can customize them. — [NetSuite, AR aging](https://www.netsuite.com/portal/resource/articles/accounting/accounts-receivable-aging.shtml); [Stripe, Ageing report](https://stripe.com/en-ch/resources/more/what-is-an-aging-report-what-is-in-one-and-how-to-use-it)
- An illustrative accounting example assigns collection probabilities of 99% (0–30), 95% (31–60), 85% (61–90) and 5% (90+). These are textbook illustrations, not benchmarks. — [Lumen Learning, AR aging analysis](https://courses.lumenlearning.com/suny-clinton-financialaccounting/chapter/accounts-receivable-aging-analysis/)
- A recurring 90+ pattern can mean credit terms are too generous for certain customers. Aging reports support credit-policy decisions. — [Ramp, AR aging report](https://ramp.com/blog/accounts-payable/ar-aging-report); [Fit Small Business](https://fitsmallbusiness.com/aging-of-accounts-receivable-report/)

**Shrink**
- NRF average shrink rose to 1.6% of sales in FY2022 (1.57% vs. 1.44% in 2021; five-year average ~1.5%). — [NRF, National Retail Security Survey 2023](https://nrf.com/research/national-retail-security-survey-2023); [Retail Dive](https://www.retaildive.com/news/retail-shrink-theft-changed-little-in-2022-nrf/694844/)
- Critics say the NRF survey samples are non-representative. — [NBC DFW / CNBC](https://www.nbcdfw.com/news/business/money-report/retail-theft-isnt-actually-increasing-much-major-industry-study-finds/3346565/?amp=1)
- NRF said it would not publish its annual shrink report in 2024. — [Glossy, Beauty shrink](https://www.glossy.co/beauty/how-concerned-should-retailers-be-about-shrink/)
- Health and beauty are among the most-targeted categories. A 2011 survey put cosmetics/perfume/health & beauty/pharmacy among the highest average shrink rates, about 1.79%. — [CSO Online, global shrink](https://www.csoonline.com/article/533124/investigations-forensics-theft-shrink-rates-rise-globally.html); [CosmeticsDesign](https://www.cosmeticsdesign.com/Article/2013/11/14/Beauty-industry-in-Americas-hit-by-a-rise-in-shoplifting)

**Currency (CDF/USD)**
- The DRC economy has been described as more than 85% dollarized, while most salaries are paid in francs. The franc depreciated ~15% against the dollar in one year (official rate passing 2,320 CDF/USD at the time of the AFP report; date unclear). — [eNCA/AFP](https://www.enca.com/business/it-hurts-dr-congo-currency-drops-amid-war-spending-arrears-payments)
- Kinshasa traders report "profit margins are being eaten away by the dollar rate" as wholesale costs climb. — [Africanews, DR Congo traders decry rising inflation (2016)](https://www.africanews.com/2016/04/19/dr-congo-s-traders-decry-rising-inflation//)
- In 2025 the government announced it would impose use of the franc in economic transactions, though many keep holding dollars for lack of trust in the franc. — [allAfrica, "Le pays impose le franc au détriment du dollar" (Oct 2025)](https://fr.allafrica.com/stories/202510140098.html)
- A 2025 study finds that 2024 reforms produced a lasting reduction in dollarization (−9.5 percentage points) and a smaller exchange-rate pass-through to inflation. — [Université de Liège ORBi article](https://orbi.uliege.be/bitstream/2268/350386/1/Article%2b16%2bRANDY.pdf)
- November 2026 reporting describes rising food prices squeezing households and traders in DRC. — [allAfrica (Nov 2026)](https://fr.allafrica.com/stories/202611090416.html)

**Payments mix (mobile money)**
- A June 2026 study (Target Sarl) reported 77% mobile-money account ownership in major DRC cities, 65% in Kinshasa. Regulator data show ~34.2M subscriptions, 34.8% national penetration at end-2025. Methodology unverified. — [The EastAfrican opinion piece](https://theeastafrican.co.ke/tea/opinion/columnists/drc-fintech-problem-is-no-longer-access-it-is-fragmentation-5575280)
- Older GSMA research describes DRC as predominantly cash-based. Small businesses then paid suppliers in cash but said they would prefer mobile money. — [GSMA, Mobile money in the DRC](https://www.gsma.com/mobilefordevelopment/region/sub-saharan-africa-region/mobile-money-in-the-drc-new-research-on-finding-the-right-trigger-for-customer-adoption/)

**Cosmetics expiry**
- Under EU Regulation 1223/2009 Art. 19, a date of minimum durability is mandatory only for cosmetics with durability ≤ 30 months. Products lasting > 30 months instead show a period-after-opening (PAO, open-jar symbol). — [UK legislation.gov.uk, Reg. 1223/2009 Art. 19](https://www.legislation.gov.uk/eur/2009/1223/article/19/data.pdf); [HPRA, Cosmetic products labelling](https://www.hpra.ie/regulation/cosmetics/labelling-and-claims/cosmetic-products-labelling); [Cosmetics Europe, Understanding the label](https://cosmeticseurope.eu/about-cosmetics/understanding-the-label/)
- The EC Q&A phrases this as "30 months or more", an edge-case discrepancy. A product should not show both an expiry date and PAO. — [European Commission docsroom](https://ec.europa.eu/docsroom/documents/13051/attachments/1/translations/en/renditions/native)

**Seasonality**
- Kinshasa has a dry season roughly June–September and a rainy season October–May, with wetter peaks in March–April and November–December. June–August is the coolest period. — [Climates to Travel, Kinshasa](https://climatestotravel.com/climate/democratic-republic-congo/kinshasa)
- January post-holiday slowdown in Kinshasa commerce. — [allAfrica (Jan 2025)](https://fr.allafrica.com/stories/202501230166.html)

### Inferences
**A. Transfer before you reorder (proposed rule).**
- For each SKU, if shop A has WoC > 12 weeks (or no sale in 30 days) and shop B has WoC < 2 weeks with ≥ 1 unit/week, suggest moving min(A's excess above 4 weeks, B's need to reach 4–6 weeks).
- Include the warehouse as a source.
- Only suggest moves where the value moved exceeds a minimum, e.g., $20 or one dozen, so the transfer cost and effort are justified.
- Present as a "liste de transferts" (transfer list) of at most 5–10 lines.

**B. Vendeur credit panel (proposed):**
- Aging per vendeur in USD-equivalent.
- "À relancer cette semaine" (to chase this week): ranked by amount × days overdue.
- "Stop crédit" flag: any balance > 60 days, or the vendeur's current balance > their average monthly purchases × 1.5.
- DSO trend and share of sales on credit per shop.
- Credit-limit suggestion: about 2–4 weeks of the vendeur's average purchases, raised only after on-time repayment. This is a proposal; no source tied limits to aging.
- Expected-loss estimate using bucket probabilities from the client's own repayment history, not the textbook 99/95/85/5 numbers.

**C. Currency margin-leakage check.**
- Store every sale and cost in both currencies at the transaction-date rate.
- Weekly flag: items priced in CDF where (CDF price ÷ this week's rate) < USD landed cost × (1 + minimum margin).
- Also report "croissance réelle" (real growth): week-over-week growth in USD-equivalent, not just in CDF. Otherwise depreciation looks like growth.
- Show the rate used, and the price-list update lag in days since the last CDF price revision.

**D. Expiry and age.**
- Record the expiry/best-before date at receipt where it exists.
- For PAO-only products (no expiry date on pack), record the receipt and manufacture date and use age since receipt.
- Weekly list: items expiring within 90/180 days with WoC longer than time-to-expiry. These go to clearance, transfer, quiet-hour offers, or return to supplier.
- Kinshasa heat may shorten real shelf life of some cosmetics (inference; not researched).
- DRC labelling and expiry rules were not researched; the EU rule is used only as a reference.

**E. Shrink and stock-count variance.**
- After each count: variance by SKU and shop in value.
- Flag shops with variance > ~1.5–2% of the period's sales (NRF average as a rough yardstick, not a cosmetics-specific or African benchmark).
- Flag SKUs with repeated negative variance, especially small high-value items (perfumes, premium creams).

**F. Discount and override monitoring.**
- Per shop/cashier: average discount %, number of manual price overrides, sales below cost, "free" promo items issued vs. promo stock received, voids/returns.
- Flag outliers using the modified z-score across cashiers or shops.

**G. Payments mix.**
- Weekly share of cash, mobile money, bank and credit sales per shop, in USD-equivalent.
- Rising credit share plus rising aging is an early warning for cash crunch before supplier bills fall due (links to section 3).

**H. Seasonality.**
- Build a simple monthly index from the client's own history: month's sales ÷ average month.
- Pre-warn about the January slowdown (reduce orders in December for slow lines) and the December festive peak (stock up A items, gift sets, fragrances).
- Note: the effect of dry vs. rainy season on skincare mix is a hypothesis to test, not a cited fact.

**I. Category/supplier concentration.** Share of revenue and margin from top 5 suppliers and top 10 vendeurs. Losing one large vendeur, or a supplier stockout, is a major risk worth a monthly line.

### Gaps
- No reliable Kinshasa-specific data was found on: vendeur default rates; typical reseller credit terms; shrink rates in African cosmetics retail; counterfeit or expired cosmetics prevalence; DRC cosmetics labelling and expiry regulations.
- No source was found on the effect of rainy season or school calendar on cosmetics demand in Kinshasa.
- Exchange-rate figures found are partly undated or older. The report writer should not quote a current CDF/USD rate from these notes.
- The mobile-money figures come from a single opinion article citing a study whose methodology could not be checked.

---

## 8. How to present insights to a non-technical owner (insight → why → action → impact; confidence; top 3–5 actions)

### Takeaway
Each newsletter item should be one short card:
- **What happened** (plain number vs. "usual")
- **Why it matters** (money at stake)
- **What to do** (one concrete action with a quantity or price)
- **Expected impact** (a money range, not a point)
- **Confidence** (high / medium / low, with the reason)

Cap each newsletter at 3–5 ranked actions. Put everything else in an appendix table.

Evidence on promotion measurement supports reporting ranges and stress-testing baselines. Evidence on fairness supports careful wording of price advice.

### Cited Findings
- Report ranges rather than precise figures, and test whether conclusions survive different baseline, recovery-window and cannibalisation assumptions. — [Umbrex, Baseline–incremental promotion decomposition](https://umbrex.com/?p=402685)
- Naive week-vs-prior-week comparisons mislead because they miss seasonality and post-event dips. — [Circana](https://www.circana.com/post/how-to-tell-if-a-promotion-drove-real-growth)
- Elasticities from historical price data are biased (too elastic), which argues for presenting price suggestions as tests, not certainties. — [Kellogg 2024 pricing field experiment](https://www.kellogg.northwestern.edu/faculty/research/detail/2024/prices-are-endogenous-evidence-from-a-large-scale-pricing/)
- Customers judge cost-driven price increases as fairer than demand-driven ones, so the "why" line of a price card matters. — [Kahneman, Knetsch & Thaler 1986](https://eml.berkeley.edu/~saez/course131/Kahneman-FairnessConstraintProfit-1986.pdf); [arXiv 2403.07617](https://arxiv.org/pdf/2403.07617)

### Inferences
**Ranking actions (proposed).** Score each candidate action as:

Score = expected money impact (USD, mid-point) × confidence weight (high 1.0, medium 0.6, low 0.3) × urgency (due within 7 days 1.5, otherwise 1.0)

Take the top 3–5 across both newsletters. Always include at least one "cash" action (bill due, vendeur to chase) if any exists.

**Confidence rules (proposed):**
- **High:** ≥ 8 weeks history, spread over many tickets/shops, no stockout distortion.
- **Medium:** 4–8 weeks, or driven by a few customers.
- **Low:** < 4 weeks, a single large order, a new item, or a price/promo suggestion not yet tested.

**Card template (French, since the owner is in Kinshasa):**

> **Rupture proche: Crème éclaircissante X (Boutique Gambela)**
> Ce qui se passe: 3 jours de stock, vend 2 douzaines/semaine (normal: 1,5).
> Pourquoi c'est important: ~180 $ de marge/semaine en jeu.
> Action: commander 4 cartons chez Fournisseur Y aujourd'hui (délai 10 jours) ou transférer 1 carton du dépôt.
> Impact attendu: éviter 150–250 $ de ventes perdues.
> Confiance: élevée (8 semaines de données, 37 clients différents).

(English: "Stockout soon: Lightening cream X (Gambela shop). What's happening: 3 days of stock, selling 2 dozen/week (normal: 1.5). Why it matters: ~$180 of margin/week at stake. Action: order 4 cartons from Supplier Y today (10-day lead time) or transfer 1 carton from the warehouse. Expected impact: avoid $150–250 of lost sales. Confidence: high (8 weeks of data, 37 different customers).")

**Newsletter structure (proposed):**
- **QuickSales Insights:**
  1. Headline numbers (sales, margin, tickets, average ticket, in USD-equivalent and CDF, vs. 8-week median).
  2. Top 3 actions.
  3. Category table.
  4. Risers/fallers/spikes.
  5. Reorder list.
  6. Slow/dead list with cash tied up.
  7. Supplier bills due with recommended decision.
  8. Vendeur collections.
- **QuickSales Boost:**
  1. Top 3 growth actions.
  2. Quiet slots and suggested offer.
  3. High-potential items and placement test.
  4. Price-test suggestions (raise / pass on decrease).
  5. Bundle pairs from basket analysis.
  6. Results of last week's tests, which closes the loop and builds trust.

**Explainability rules:**
- Always show "vs. usual" (the 8-week median), not just vs. last week.
- Use money and days, not ratios: "argent bloqué" (money tied up), "jours de stock" (days of stock).
- Show the reason an item was flagged.
- Never auto-apply price changes.

**Feedback loop.** Track whether the owner followed each action and what happened. After 8–12 weeks, use this to tune thresholds per business, e.g., if spike alerts are ignored, tighten |z| to 4.

### Gaps
- No empirical study was found on the optimal number of recommendations per report, or on how small-business owners in emerging markets respond to automated insight newsletters. The 3–5 limit and the confidence weighting are design proposals.
- No research was done on owner literacy, language preference (French vs. Lingala) or delivery channel (WhatsApp vs. email/PDF) for Kinshasa merchants. These should be validated with the client.
