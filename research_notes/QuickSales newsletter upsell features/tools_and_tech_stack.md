# Tools and Technology Options for QuickSales Weekly Insight Newsletters ("QuickSales Insights" and "QuickSales Boost")

Research date: 2026-12-10. All prices in USD unless stated.

**Scope update (from the user, via coordinator):** the newsletters/reports will be delivered in **ENGLISH ONLY**. All LLM-narration guidance below assumes English output. French-language generation is not a requirement. The app's users are still French-speaking, so the in-app UI language is a separate matter outside this brief.

Method notes for the report writer:
- Anthropic's pricing page was fetched in full (primary source). Direct fetches of metabase.com and developers.facebook.com were blocked by this research environment's network allowlist, so Metabase and WhatsApp/Meta figures come from web-search results that summarise official and third-party pages. Most other figures also come from search-result summaries, not full-page reads. Where only aggregators or vendor blogs were available, this is flagged.
- Several tools' 2026 prices conflict between sources. Conflicts are listed explicitly rather than resolved.

---

## 1. BI, dashboard and embedded-analytics tools that connect to Postgres/Supabase (cost, scheduled email/PDF, embedding/white-label, VPS self-hosting, multi-tenant fit)

### Takeaway
For a small vendor, the realistic choices are **Metabase Open Source** (free, self-host on the VPS, free "guest embeds" that carry a "Powered by Metabase" badge) or **Apache Superset** (free, but scheduled PDF reports need Celery, Redis, SMTP and a headless browser). Commercial BI (Power BI, Tableau, Metabase Pro, Lightdash, Evidence Studio, Grafana Enterprise) is either per-seat, priced for larger teams, or puts scheduled PDF delivery behind paid tiers. None of them solves WhatsApp delivery or LLM-written narrative and recommendations, so BI should be treated as an optional "interactive dashboard" add-on, not the core of the newsletter engine.

### Cited Findings

**Metabase (open source and cloud)**
- 2026 plans as reported by several third-party pricing summaries: **Open Source** is free, self-hosted, with unlimited users. **Starter** is $100/month with 5 users included, then $6 per extra user ($90/month billed yearly), on managed cloud. **Pro** is $575/month with 10 users included, then $12 per extra user ($517.50/month billed yearly), and adds row-level security, interactive embedding, white-labeling, serialization and usage analytics. **Enterprise** is custom, with embedding priced per tenant or as a flat fee. — [Mammoth](https://mammoth.io/blog/metabase-pricing/); [Coefficient](https://coefficient.io/metabase-pricing); [Databrain](https://www.usedatabrain.com/blog/metabase-pricing). One outlier aggregator lists Starter at $85/user/month and Pro at $500 flat, which conflicts with these figures — [Comparedge](https://comparedge.com/tools/metabase/pricing).
- Embedded viewers count as billed users on Pro, so embedding costs scale with the number of viewers. One source estimates 25 users at $2,380/year on Starter and $8,160/year on Pro (annual billing). — [Mammoth](https://mammoth.io/blog/metabase-pricing/)
- Metabase's own article says embedding is free with **guest embeds**, which work on every edition including open source. — [Metabase: Is Metabase embedding free?](https://www.metabase.com/articles/is-metabase-embedding-free)
- Metabase docs say **static embedding is deprecated in favour of guest embeds**. On the open-source edition, embeds carry a "Powered by Metabase" banner, and removing it requires Pro or Enterprise. — [Metabase static embedding docs](https://metabase.com/docs/latest/embedding/static-embedding); [Metabase guest embedding docs](https://www.metabase.com/docs/latest/embedding/guest-embedding.md)
- Interactive (SSO) embedding, the React embedding SDK and row-level permissions are reported as Pro-and-above features. — [Embeddable on Metabase pricing](https://embeddable.com/blog/metabase-pricing); [Mammoth](https://mammoth.io/blog/metabase-pricing/)
- Starter is described as including "email/Slack alerts". Sources disagree on whether Starter's static embedding carries the badge. — [Mammoth](https://mammoth.io/blog/metabase-pricing/); [Coefficient](https://coefficient.io/metabase-pricing)

**Apache Superset / Preset**
- Open-source Superset can schedule **alerts and reports**. Dashboard reports are delivered as **PDF or PNG**. CSV, XLSX and text formats are only available for individual charts. It requires Celery workers and Celery beat, Redis, and SMTP configuration. — [Superset docs: Alerts & Reports](https://superset.apache.org/docs/installation/alerts-reports)
- Preset (managed Superset): a Starter tier at $0 for up to 5 users, and a paid tier at about $25/user/month billed monthly ($20 billed annually, per older Preset pages). Scheduled email reports and alerts are included on the paid tier. **Embedded dashboards are an add-on** to the base plan, and Enterprise pricing is custom. — [Preset pricing](https://preset.io/pricing/); [Preset docs: Alerts & Reports](https://docs.preset.io/docs/alerts-reports)

**Grafana**
- Scheduled **PDF reports are not available in open-source Grafana**. They require Grafana Enterprise or Grafana Cloud Pro or Advanced, plus the image renderer plugin and SMTP. Current Grafana Cloud docs describe the feature as "public preview". Schedules can be once, hourly, daily, weekly or monthly. — [Grafana v9.1 reporting docs](https://grafana.com/docs/grafana/v9.1/dashboards/create-reports); [Grafana Cloud create reports](https://grafana.com/docs/grafana-cloud/visualizations/dashboards/create-reports/)
- Open-source users resort to third-party plugins to get PDF reports. — [Grafana community thread](https://community.grafana.com/t/how-to-generate-and-schedule-pdf-reports-in-grafana-open-source-edition/158467)

**Looker Studio (Google)**
- Looker Studio can email a **PDF of a report on a schedule**. The email includes a first-page preview and a link. — [Google: Schedule automatic report delivery](https://docs.cloud.google.com/looker/docs/studio/schedule-automatic-report-delivery)
- Free accounts have recipient caps. As summarised from the localized docs: about 200 per day and 800 per month for private accounts, 500 per day and 3,000 per month for Google Workspace, and unlimited on Looker Studio Pro. Multiple schedules per report and per-recipient filtering need Pro. — [Google docs (IT locale)](https://cloud.google.com/looker/docs/studio/schedule-automatic-report-delivery?hl=it)

**Power BI**
- Power BI **Pro rose from $10 to $14 per user per month** and Premium Per User from $20 to $24, effective **1 April 2025**. — [The Register](https://www.theregister.com/2025/04/02/microsoft_power_bi_hikes/); [Microsoft Fabric blog](https://community.fabric.microsoft.com/t5/Power-BI-Updates-Blog/Important-update-to-Microsoft-Power-BI-pricing/ba-p/5174341)

**Tableau**
- Role-based list prices, per user per month, billed annually. **Standard** edition: Creator $75, Explorer $42, Viewer $15. **Enterprise** edition: Creator $115, Explorer $70, Viewer $35. Capacity-based Tableau Cloud pricing is quote-only. — [Tableau pricing](https://tableau.com/pricing); [Tableau Cloud pricing](https://www.tableau.com/pricing/cloud)

**Evidence (evidence.dev)**
- Scheduled reports are **Evidence Studio only**, the hosted platform. Each run is rendered to PDF and sent by email or posted to Slack. — [Evidence docs: Scheduled reports](https://docs.evidence.dev/features/scheduled-reports)
- One aggregator lists an Evidence Team plan at $2,500/month. This is unverified. — [macmyths listing](https://macmyths.com/apps/evidence/)

**Lightdash**
- Emailed scheduled deliveries are available on all Lightdash Cloud plans. — [Lightdash docs: scheduled deliveries](https://docs.lightdash.com/explore/create-scheduled-deliveries)
- Prices conflict between sources. G2 lists Cloud Starter at $800/month and Cloud Pro at $2,400/month. MakerStack (March 2026) cites $30/user/month for Pro. Querio cites a $3,000/month plan. — [G2](https://www.g2.com/products/lightdash/pricing); [MakerStack](https://makerstack.co/reviews/lightdash-review/); [Querio](https://querio.ai/articles/lightdash-pricing-explained)

**Redash**
- Hosted Redash Cloud shut down in 2021. The open-source project remains self-hostable under the BSD 2-Clause licence. — [Basedash](https://www.basedash.com/blog/hosted-redash-shut-down-alternatives)
- Maintenance status is disputed. Some sources describe maintenance mode with roughly one release per year since 2022, while an August 2026 aggregator reports it as "actively maintained" with a last commit on 2026-08-10. — [Redash GitHub discussion #6874](https://github.com/getredash/redash/discussions/6874); [ideaproof](https://ideaproof.io/open-source/project/redash)

**Cube (semantic layer, not a dashboard tool)**
- Cube Core is open source (Apache 2.0 backend, MIT client) and can be self-hosted for free. Cube Cloud adds managed operations, chat, dashboards and embedded surfaces. — [Cube blog: Cube Core and Cube](https://cube.dev/blog/cube-core-and-cube); [Cube pricing](https://cube.dev/pricing)
- Cube Cloud paid-tier prices conflict between sources: $40/$80 per developer per month versus usage-based pricing. Vendr's median enterprise purchase is about $37,200. — [Colrows](https://colrows.com/blogs/cube-pricing/); [Vendr](https://www.vendr.com/marketplace/cube-dev)

### Inferences
- **Fit summary.** This synthesizes the findings above, plus general product knowledge marked "(unverified)".

| Tool | Licence / entry cost | Scheduled email / PDF | Embedding / white-label | Self-host on VPS | Multi-tenant fit for a small vendor |
|---|---|---|---|---|---|
| Metabase OSS | Free | Subscriptions/alerts by email/Slack (OSS availability unverified, see Gaps); not a branded PDF newsletter | Guest embeds free, with badge; white-label needs Pro ($575/mo) | Yes (single JVM/Docker) | Good with guest embeds and locked, signed parameters per shop; no row-level security in OSS |
| Metabase Starter/Pro | $100 / $575 per month + per user | Yes | Pro: white-label, interactive embedding, row-level security | Cloud (Pro can self-host, unverified) | Pro is the "proper" multi-tenant tier, but costly relative to a few clients |
| Superset OSS | Free | PDF/PNG dashboard reports (needs Celery, Redis, SMTP, headless browser) | Embedded SDK exists (unverified); heavy to operate | Yes, but several services | Workable with row-level security, but high ops burden on one VPS |
| Preset | $0 for 5 users; about $20–25/user/mo | Yes (paid tier) | Embedding is a paid add-on | No (SaaS) | Per-seat cost |
| Grafana OSS | Free | No PDF reports in OSS | Public dashboards (unverified) | Yes | Better suited to monitoring than retail BI |
| Looker Studio | Free | Yes, PDF on a schedule (recipient caps) | Link sharing; no white-label | No (SaaS) | Needs a DB reachable from Google (unverified); per-client report copies |
| Power BI | $14/user/mo (Pro) | Subscriptions (details unverified) | Embedded needs capacity SKUs (unverified) | No | Expensive and Windows-centric for this context |
| Tableau | Viewer from $15/user/mo; Creator $75 | Yes (unverified detail) | Embedded pricing separate | Server, licensed | Overkill |
| Evidence | Open-source framework (unverified); Studio for schedules | PDF email in Studio only | Static site | Open-source build yes; schedules no | Code-first; good for templated reports |
| Lightdash | $800+/mo (conflicting) | Yes | Yes | Self-host possible (unverified); expects a dbt project (unverified) | Overkill |
| Redash | Free | Alerts (unverified) | Limited | Yes | Uncertain maintenance |
| Cube Core | Free | N/A (API layer) | N/A | Yes | Useful later as a metrics layer; not needed at first |

- The newsletter itself (English narrative with recommendations, CDF/USD figures, WhatsApp delivery, one branded PDF per shop) is easier to build as a **custom pipeline** (Section 2) than to bend a BI tool's "subscription" email into a paid product. BI subscription emails are generic chart snapshots without narrative, and they are email-only. With English-only output, BI tools' English UIs and emails are no longer a drawback.
- **Metabase OSS on the existing VPS** is the best low-cost add-on for an "interactive dashboard" tier. Signed guest embeds with locked `shop_id`/`tenant_id` parameters give per-client isolation without paying for Pro's row-level security. The "Powered by Metabase" badge is the trade-off. Pro's $575/month base is hard to justify for a handful of clients.
- Power BI, Tableau, Lightdash and Evidence Studio are priced per seat or for teams. They do not fit a low-price subscription sold to small Kinshasa retailers.

### Gaps
- Could not fetch metabase.com/pricing directly (blocked network host). Two points remain unconfirmed from a primary source: whether OSS includes dashboard subscriptions with PDF or attachments, and the exact current Starter/Pro list prices.
- No primary-source 2026 pricing was found for Power BI Embedded, Tableau Embedded, Superset's embedded SDK maturity, or Lightdash self-hosting.
- Whether Looker Studio's PostgreSQL connector can reach a Supabase database (network allow-listing, SSL) was not verified.

---

## 2. Report-generation stack: SQL in Postgres + pg_cron / Supabase scheduled Edge Functions; PDF/PNG generation; chart rendering

### Takeaway
Supabase natively supports **pg_cron + pg_net** to call Edge Functions on a schedule, so the weekly job can live entirely in Supabase. However, Edge Functions have tight limits (about 2 s CPU, 256 MB memory, 150 s/400 s wall clock, no outbound SMTP ports), so **HTML-to-PDF with headless Chromium should run on the VPS**, for example in a Gotenberg Docker container. Charts can be pre-rendered server-side (self-hosted QuickChart, or Chart.js/Vega-Lite into SVG/PNG) and embedded in the HTML before PDF conversion.

### Cited Findings

**Scheduling in Supabase**
- Hosted Supabase supports **pg_cron**. Combined with **pg_net**, it can invoke Edge Functions periodically. Supabase recommends storing the project URL and auth key in **Supabase Vault**. — [Supabase: Scheduling Edge Functions](https://supabase.com/docs/guides/functions/schedule-functions); [Supabase Cron quickstart](https://supabase.com/docs/guides/cron/quickstart)
- Calling `cron.schedule()` again with the same job name replaces the job (upsert). Sub-minute schedules need pg_cron v1.5.0 or later. — [Supabase pg_cron docs](https://supabase.com/docs/guides/database/extensions/pgcron)
- Security caveat: pg_net writes the decrypted key into `net.http_request_queue` until the request is sent, and any role that can log in can read it while it waits. — [Supabase: Scheduling Edge Functions](https://supabase.com/docs/guides/functions/schedule-functions)
- Third-party pages, not verified against official docs, state three more limitations. pg_net does not retry failed requests. Responses are kept in `net._http_response` for about 6 hours. `cron.job_run_details` is never trimmed, so a cleanup job is needed. — [Railway Supabase Cron template](https://railway.com/deploy/supabase-cron--deploy-supabase-cron-jobs)

**Edge Function limits (these decide where PDF rendering can run)**
- **Wall clock:** 150 s on the Free plan, 400 s on paid plans. **CPU time:** 2 s per request (excluding async I/O); one copy of the docs says 200 ms, which conflicts. **Memory:** 256 MB. Exceeding a limit returns HTTP 546. — [Supabase Edge Function limits](https://supabase.com/docs/guides/functions/limits); [Wall-clock KB article](https://supabase.com/docs/guides/troubleshooting/edge-function-wall-clock-time-limit-reached-Nk38bW); [CPU limits KB article](https://supabase.com/docs/guides/troubleshooting/edge-function-cpu-limits)
- **Outgoing connections to ports 25 and 587 are not allowed**, so no direct SMTP; use an HTTP email API. Deno/Node file-system APIs are not available. — [Supabase Edge Function limits](https://supabase.com/docs/guides/functions/limits)

**Supabase cost**
- Pro plan: $25/month. Edge Function invocations: 500,000 included on Free and 2 million on Pro, then $2 per extra million. — [Supabase pricing](https://supabase.com/pricing); [Supabase Edge Functions pricing](https://supabase.com/docs/guides/functions/pricing)
- Supabase's own billing example shows a Pro organization with two Micro-compute projects at $35/month after compute credits. — [Supabase billing docs](https://supabase.com/docs/guides/platform/billing-on-supabase)

**PDF generation**
- **Gotenberg** is an open-source, Docker-based, stateless API. It converts HTML/Markdown to PDF via headless Chromium and Office files via LibreOffice. The current major version is 8. The image is reported at about 669 MiB compressed, and about 480 MiB for the Chromium-only variant. — [Gotenberg on pkg.go.dev](https://pkg.go.dev/github.com/gotenberg/gotenberg/v8@v8.23.0); [ComputingForGeeks Gotenberg guide](https://computingforgeeks.com/gotenberg-html-to-pdf-api/)
- **DocRaptor** (hosted, Prince-based) has no official pricing in these results. Aggregators conflict: one says "from $15/month, 6 tiers up to $1,000/month", another lists Hobby 125 PDFs/month at $19, Basic 1,250 at $49 and Professional 5,000 at $99. — [Capterra](https://www.capterra.com/p/94197/DocRaptor/); [Toolradar](https://toolradar.com/tools/docraptor/pricing)

**Chart images**
- **QuickChart** is open source under a dual licence (GPLv3 or commercial) and can be self-hosted with minimal resources. Hosted pricing is via a sales quote form, and aggregator figures ($40, average $315) are unreliable. — [QuickChart pricing](https://www.quickchart.io/pricing/); [QuickChart GitHub](https://github.com/typpo/quickchart)

### Inferences
- **Recommended pattern:** compute everything in Postgres, render on the VPS:
  1. SQL views and materialized views, plus `SECURITY DEFINER` functions such as `weekly_insights(shop_id, week_start)`, return a single JSON document per shop per week. It holds sales in CDF and USD, categories, top and bottom movers, days-of-cover, reorder suggestions, dead stock, supplier-credit flags, and quiet hours (an hour-of-day × weekday heatmap from sale timestamps).
  2. Supabase Cron, or a plain cron or systemd timer on the VPS, triggers a worker on Monday early morning Kinshasa time (UTC+1).
  3. The worker calls the SQL function, calls the LLM for English narration (Section 3), validates the numbers, and renders an HTML template with inline SVG charts.
  4. The worker POSTs the HTML to Gotenberg on the VPS to get a PDF, stores it in Supabase Storage, and sends it via WhatsApp and email (Section 5).
- Because of Edge Function CPU and memory limits and the lack of a file system, **Puppeteer/Playwright/Chromium should not be planned inside Edge Functions**. Gotenberg, or a small Node service using Playwright, on the existing VPS is the natural home. An Edge Function can still orchestrate (SQL → LLM → HTTP call to the VPS), but a Node/TypeScript worker on the VPS is simpler to debug and avoids the pg_net key-exposure caveat.
- For charts, server-side SVG generation (Vega-Lite → SVG, or Chart.js on node-canvas) avoids an extra service. Self-hosted QuickChart is a convenient alternative if chart PNG URLs are also wanted inside WhatsApp messages. React-PDF (`@react-pdf/renderer`) is an alternative to HTML→Chromium that fits the team's React/TypeScript skills and avoids Chromium entirely. Its existence and licence were not verified in this session.
- Keep the PDF small (1–3 pages, compressed images) because recipients are on unreliable mobile data. See also the WhatsApp size caps in Section 5.

### Gaps
- Not verified this session: React-PDF, Vega-Lite and Chart.js server-side rendering specifics, and Playwright licensing. All are widely used open-source projects, but no 2026 source was retrieved.
- The conflicting Edge Function CPU limit (2 s versus 200 ms) is unresolved.
- No official DocRaptor 2026 price list was retrieved.

---

## 3. Using LLMs (Claude API and alternatives) to turn computed metrics into plain-language explanations (English output only, per updated scope); cost per weekly report; avoiding hallucinated numbers

### Takeaway
At current Anthropic prices (fetched 2026-12-10), narrating one weekly report costs from **under $0.01 (Claude Haiku 5.5) to about $0.07 (Claude Sonnet 5.5) or about $0.13 (Claude Opus 5.5)**. For ten shops with two newsletters each, that is about $0.30–$11 per month, and the Batch API halves it. LLM cost is negligible next to the subscription price. The real engineering work is **guardrails**: compute every number in SQL, pass the model a structured JSON of facts, constrain its output to a schema, and programmatically verify every number it writes.

### Cited Findings

**Anthropic Claude: current models and prices (official page, fetched 2026-12-10)**
- Per million tokens (input / output):
  - **Claude Haiku 5.5:** $0.10 / $0.50 for prompts up to 100k tokens; $0.50 / $2.50 above 100k.
  - **Claude Sonnet 5.5:** $2 / $10.
  - **Claude Opus 5.5:** $4 / $20.
  - Claude Fable 5.2 (top model): $8 / $40.
  - Older models still listed: Sonnet 4.6 at $3 / $15, Haiku 4.5 at $1 / $5.
  
  — [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- **Prompt caching:** 5-minute cache writes cost 1.25× base input, 1-hour writes cost 2×. Cache hits cost 0.05× base on Opus 5.5 and Sonnet 5.5 ($0.20 and $0.10 per MTok) and 0.1× on most other models (Haiku 5.5 hits are $0.01/MTok). — [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- **Batch API:** 50% off input and output. For example, Haiku 5.5 is $0.05 / $0.25, Sonnet 5.5 is $1 / $5 and Opus 5.5 is $2 / $10. Batch and caching discounts stack. — [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- Claude 4.7 and later models use a newer tokenizer that produces about **30% more tokens** for the same text. — [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- There is no free tier. The minimum credit purchase is $5. — [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- A US-only inference option (`inference_geo: "us"`) costs 1.1×. The default global routing costs 1×. — [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- API-behaviour notes below come from Anthropic's Claude API reference bundled with Claude Code (cached 2026-11-03), not an independently fetched public URL:
  - Model IDs are `claude-haiku-5-5`, `claude-sonnet-5-5` and `claude-opus-5-5`.
  - Structured outputs are requested via `output_config: {format: …}` or `strict: true` tool schemas.
  - Assistant-message prefill is no longer supported on current models.
  - Thinking cannot be disabled on Opus 5.5; control it with `effort`, which defaults to `medium`.
  - On Sonnet 5.5, thinking is switched off with `thinking: {type: "between_tools"}`.

**Alternatives (aggregator data only, low confidence)**
- December 2026 aggregators list a range of budget models. "GPT-5 mini" is listed at $0.25 / $2.00 per MTok. Gemini Flash-class models range from $0.25 / $1.50 (Flash-Lite) to $0.75 / $3.75. DeepSeek V4.1 Flash prices differ widely between sources. No Mistral Small price was found. Several model names could not be confirmed against official provider pages. — [BenchLM LLM pricing](https://benchlm.ai/llm-pricing); [MorphLLM](https://www.morphllm.com/llm-api); [Inference.net](https://inference.net/guides/cheapest-llm-api/)
- Those same aggregators place Claude Opus 5.5 at $4 / $20 and Sonnet 5.5 at $2 / $10, which matches Anthropic's page. — [BenchLM LLM pricing](https://benchlm.ai/llm-pricing)

**Hallucination evidence and mitigations**
- Errors in **numbers** are a common hallucination type in data-to-text generation. Tasks that require calculation or comparison are especially error-prone. — [Survey of Hallucination in NLG (arXiv 2202.03629)](https://arxiv.org/pdf/2202.03629)
- A study of LLM summaries of financial reports classifies numeric hallucinations into fabricated numbers, arithmetic errors and context mismatches. It found that the strongest model avoided fabrication mainly by **copying numbers directly from the source**. — [arXiv 2404.06162](https://arxiv.org/pdf/2404.06162)
- Having the model produce code or structured data before writing prose, with strict rules, has been evaluated as a mitigation for data-analytics answers. — [arXiv 2410.20024](https://arxiv.org/pdf/2410.20024.pdf)
- A benchmark-generation paper extracts **every numeric value from generated text and checks it against ground-truth data**, an approach usable for verification. — [StructText (arXiv 2507.21340)](https://arxiv.org/pdf/2507.21340)
- Retrieval grounding reduces but does not eliminate errors in financial reporting, and guardrails "reduce but cannot remove" hallucinations. — [HackerNoon](https://hackernoon.com/when-ai-makes-things-up-the-hallucination-problem-in-financial-reporting); [Domo glossary](https://www.domo.com/glossary/ai-hallucination)

### Inferences
- **Cost per report, worked estimate** (my calculation from Anthropic list prices). Assumptions: about 8,000 input tokens (instructions, style guide and examples about 3,000; metrics JSON about 5,000), about 2,000 visible output tokens (an English narrative of roughly 1,000–1,300 words; this is conservative, since English typically tokenizes more compactly than French), and up to about 3,000 thinking tokens, assumed billed as output.
  - Haiku 5.5: about $0.002 without thinking, about $0.0035 with thinking.
  - Sonnet 5.5: about $0.036 without thinking, about $0.066 with thinking.
  - Opus 5.5: about $0.072 without thinking, about $0.13 with thinking.
  - At 10 shops × 2 newsletters × 4.33 weeks (about 87 reports/month): Haiku about $0.30/month, Sonnet about $5.70/month, Opus about $11/month.
  - The Batch API halves these, and a weekly job has no latency need, so it suits batching. Prompt caching of the shared instruction block across shops in the same run cuts input cost further.
- **Model choice:** with English-only output, the main differentiator between tiers is the quality of judgement in recommendations (reorder, promotion, pricing), not language fluency. Start with **Sonnet 5.5**. Evaluate **Haiku 5.5** on a sample of real weeks, since it is about 20× cheaper and English narration of pre-computed facts is a simple task. Use Opus 5.5 only if Sonnet's recommendations are weak. Write the English in plain, short sentences: readers are French-speaking shop owners reading in a second language, and plain wording is a prompt-level choice, not a model-tier choice (inference).
- **Guardrail design:**
  1. SQL computes all figures, deltas, ranks and thresholds, including CDF/USD conversions at a stored exchange rate.
  2. The LLM receives JSON with stable IDs (for example `fact_id: "top_mover_1"`) and pre-formatted English number strings (for example "CDF 1,250,000" / "FC 1,250,000", "USD 412.50"). Fix one currency convention in the style guide and never let the model reformat numbers.
  3. The output is constrained with structured outputs, e.g. `{headline, sections:[{title, bullets:[{text, fact_ids:[…]}]}], actions:[{type, sku, fact_ids}]}`.
  4. A post-validator extracts every number in the text and rejects or regenerates the output if any number is not present verbatim in the facts.
  5. Recommendations are restricted to a whitelist of action types: reorder, discount dead stock, move product placement, adjust price within ±X%, negotiate supplier credit.
  6. Deterministic fallback: if validation fails twice, send a template-only report with no LLM prose.
- Write the prompt in English. Include a short glossary (units, "CDF" vs "FC" label, SKU and category naming) and a plain-English tone rule: short sentences, no jargon, suited to readers using English as a second language. Tell the model never to compute, convert or round numbers. Keep product names exactly as stored in the database, even when they are in French.

### Gaps
- Official 2026 pricing pages for OpenAI, Google Gemini, Mistral and DeepSeek were not retrieved. Aggregator model names and prices could not be verified.
- No benchmark was found for LLM business-report narration quality (now English-only), for Claude or alternatives. An internal evaluation on real weeks is needed.
- Thinking-token billing (billed as output tokens) is from Anthropic's documentation as reflected in the bundled API reference. The pricing page fetched does not state it explicitly.

---

## 4. Forecasting and statistics libraries (demand forecasting, reorder points, anomaly detection, price elasticity) for small data volumes

### Takeaway
A single cosmetics dealer's per-SKU weekly sales are short and **intermittent** (many zero weeks). That favours simple, robust methods: moving averages or exponential smoothing for fast movers, **Croston/TSB/ADIDA** for intermittent SKUs, and rule-based reorder points. These are available in **Nixtla StatsForecast**, or can be computed directly in SQL. Prophet needs several seasons of strongly seasonal history, and foundation models (TimeGPT) add cost and dependency for little benefit at this scale.

### Cited Findings
- StatsForecast provides models for **intermittent demand**, including CrostonClassic, CrostonOptimized, TSB and ADIDA. ADIDA is described as an aggregate-disaggregate approach. — [StatsForecast CrostonOptimized docs](https://nixtlaverse.nixtla.io/statsforecast/docs/models/CrostonOptimized); [Nixtla: Forecasting intermittent demand](https://www.nixtla.io/docs/use_cases/forecasting_intermittent_demand)
- Nixtla's tutorial compares Croston variants, IMAPA and TSB with **TimeGPT**. Nixtla claims about 14% MAE improvement for TimeGPT over specialised models, which is vendor-reported. — [Nixtla intermittent-demand use case](https://www.nixtla.io/docs/use_cases/forecasting_intermittent_demand); [Nixtla home](https://nixtla.io/)
- The TimeGPT public API documents the models `timegpt-1` and `timegpt-1-long-horizon`. A TimeGPT-2 waitlist is mentioned. **No 2026 TimeGPT price was found.** — [Nixtla llms-full.txt](https://www.nixtla.io/llms-full.txt); [nixtla on PyPI](https://pypi.org/project/nixtla/)
- Prophet's own documentation says it "works best with time series that have strong seasonal effects and several seasons of historical data". — [Prophet R reference manual (CRAN)](https://cran.r-project.org/web/packages/prophet/refman/prophet.html)
- In Nixtla-run benchmarks on the M3/M4 datasets, statistical methods significantly outpaced Prophet in execution time. A blogger notes these are vendor-run and calls for independent evaluation. — [Forecasting benchmarks blog](https://androsaba.github.io/blog/2024/forecasting_benchmarks_practice)
- A 2026 arXiv methodological guide treats Prophet as a reproducible business-forecasting framework compared with ARIMA. Its focus is reproducibility, not accuracy. — [arXiv 2601.05929](https://arxiv.org/html/2601.05929v1)
- **PostgresML** (a Postgres extension for in-database ML including time-series forecasting) published release v2.10.0 in January 2025. Its last listed funding round dates to 2023 (total $4.7M), so its long-term status is uncertain. — [ecosyste.ms package registry](https://packages.ecosyste.ms/api/v1/registries/proxy.golang.org/packages/github.com%2Fpostgresml%2Fpostgresml); [CB Insights](https://www.cbinsights.com/company/postgresml)

### Inferences
- **Realistic approach for QuickSales, in increasing complexity:**
  1. **Pure SQL, phase 1.** Compute an 8–12-week moving average and an exponentially weighted average of daily or weekly sales per SKU per shop. Set `days_of_cover = stock_on_hand / avg_daily_sales`.
     - Reorder point: `ROP = avg_daily_demand × lead_time_days + safety_stock`, where `safety_stock = z × σ_daily × √lead_time` (z ≈ 1.28–1.65 for 90–95% service).
     - Dead stock: no sale in 60/90/180 days, with stock value in CDF/USD.
     - Movers: week-over-week and 4-week-over-4-week change with minimum-volume thresholds.
     - Quiet hours: an hour × weekday matrix of transaction counts versus each shop's median.
     - Anomalies: z-score or median absolute deviation on daily sales per shop/category.
     
     All of this is Postgres-native window-function work and runs in Supabase with no new infrastructure.
  2. **Python worker, phase 2.** Run StatsForecast (CrostonOptimized/TSB/ADIDA for intermittent SKUs, AutoETS for regular ones) weekly on the VPS in a container, and write forecasts back to a Postgres table. StatsForecast is open source and fast on CPU, so it needs no GPU or paid API.
  3. **Price elasticity and promotion lift, phase 3.** Only possible where prices actually varied. A simple log-log regression (scikit-learn or statsmodels) per category, or before/after promotion comparisons with control shops, is realistic. Present the results as "suggestions to test", not precise elasticities. Data volume per SKU will usually be too thin for SKU-level elasticity.
- Prophet, Darts deep models and TimeGPT are not good first choices. Histories are short, many SKUs are intermittent, and TimeGPT adds an external paid dependency and data-sharing considerations. Prophet is more reasonable at category or shop-total level once 2+ years of history exist.
- PostgresML is unlikely to be installable on hosted Supabase (unverified) and its maintenance outlook is uncertain, so avoid it.

### Gaps
- No information was retrieved on Darts (Unit8) in 2026, scikit-learn specifics, or independent accuracy comparisons on small retail data.
- TimeGPT pricing could not be found.
- Whether Supabase allows PostgresML or other ML extensions was not checked.

---

## 5. Delivery channels and their costs/requirements in DR Congo (WhatsApp Business Platform and BSPs, email, SMS)

### Takeaway
WhatsApp is the right primary channel. Meta's **"Rest of Africa" rate is reported at about $0.0225 per marketing template and about $0.004 per utility template** (2026 rate card, via aggregators). A PDF can be sent as a template document header. An important **1 October 2026 change** reportedly ended free utility templates inside the 24-hour window and made service replies billable beyond 1,000/month free per number. Using Meta's Cloud API directly avoids BSP mark-ups; Twilio adds about $0.005/message and 360dialog charges a flat fee per number. Email is a near-free fallback (Resend, Brevo). SMS to DRC costs about $0.03–0.06 per message through African aggregators and suits only short alerts.

### Cited Findings

**DRC context**
- DRC had **34.0 million internet users in January 2025**. Penetration was 27.2% at the start of 2024, with 6.45 million social media users in January 2024. Internet users grew by 1.1 million (+3.2%) between October 2024 and October 2025. — [DataReportal Digital 2025 DRC](https://datareportal.com/reports/digital-2025-democratic-republic-of-the-congo); [DataReportal Digital 2024 DRC](https://datareportal.com/reports/digital-2024-democratic-republic-of-the-congo); [DataReportal Digital 2026 DRC](https://datareportal.com/reports/digital-2026-democratic-republic-of-the-congo)

**WhatsApp Business Platform pricing (Meta)**
- Multiple 2026 summaries of Meta's rate card give the **Rest of Africa rate as $0.0225 per marketing message and $0.0040 per utility/authentication/service message**. Countries without a dedicated row are billed at their regional rate. — [FormBeep](https://formbeep.com/whatsapp-api-pricing/); [dmly.io rate card](https://dmly.io/whatsapp-business-api-pricing-by-country/); [Flowcall (Oct 2026)](https://www.flowcall.co/blog/whatsapp-business-api-pricing)
- Meta updates the USD rate card quarterly (1 January, 1 April, 1 July, 1 October). — [FormBeep](https://formbeep.com/whatsapp-api-pricing/)
- **1 October 2026 change** (third-party reports; details conflict):
  - Utility templates sent inside the 24-hour customer-service window, which had been free since July 2025, are now charged at the utility rate.
  - Free-form service replies became billable beyond a free allowance of **1,000 per business phone number per month**.
  
  — [SendPulse](https://sendpulse.com/blog/whatsapp-service-message-pricing); [respond.io](https://respond.io/blog/whatsapp-pricing-change-2026); [YCloud](https://www.ycloud.com/blog/whatsapp-api-message-pricing-update-effective-october-1-2026); [wha.tools](https://wha.tools/blog/whatsapp-api-pricing-october-2026-24-hour-window). Contradicted by an older Zernio page that lists Rest of Africa service messages as free, which likely predates the change — [Zernio](https://zernio.com/blog/whatsapp-business-api-pricing)
- **PDF attachments:** Meta's document-message reference lists PDF at up to **100 MB**. Template headers can be an image, video, GIF or a **document such as a PDF**. Two vendor help pages cite a **10 MB** cap for PDF template headers, possibly a platform-specific limit. — [Meta: Document messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/document-messages); [Meta: Template components](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components); [Netcore template media sizing](https://emaildocs.netcorecloud.com/docs/whatsapp-template-media-sizing); [MyOperator](https://support.myoperator.com/portal/en/kb/articles/is-there-any-size-limit-on-the-media-files-attached-in-whatsapp-template-messages-22-9-2025)

**BSPs**
- **Twilio:** about $0.005 per WhatsApp message, inbound or outbound, on top of Meta's fee, with no monthly fee.
- **Gupshup self-serve:** about $0.001 per message.
- **360dialog:** reported as a flat fee per number (about €49/number/month on its Regular plan) with no per-message mark-up. One source contradicts this, claiming a mark-up on volume.
- Meta's per-message fee is the same whichever BSP is used.

— Sources (vendor and comparison blogs): [Whapi BSP hidden costs 2026](https://whapi.cloud/blog/whatsapp-bsp-pricing-hidden-costs-2026); [eesel](https://www.eesel.ai/blog/whatsapp-business-api-providers); [2Chat](https://blog.2chat.co/whatsapp-business-api-what-it-actually-costs-in-2026/); [360dialog blog](https://360dialog.com/blog/?p=1403)

**Email (transactional APIs)**
- **Resend:** free tier of 3,000 emails/month, capped at 100/day; Pro is $20/month for 50,000. — [Dupple (Oct 2026)](https://dupple.com/learn/best-transactional-email-services.md)
- **Brevo:** free plan of 300 emails/day, with API access. A third-party page says 150/day, which conflicts. — [Brevo blog](https://www.brevo.com/blog/postmark-alternatives/)
- **Postmark:** 100 emails/month free for testing; $15/month for 10,000. — [Rework](https://resources.rework.com/tools/messaging-sms/best-sendgrid-alternatives)
- **SendGrid:** reportedly **removed its free plan in May 2025** in favour of a 60-day trial. Another source still lists 100/day free. — [DEV Community](https://dev.to/thiago_alvarez_a7561753aa/resend-vs-sendgrid-2026-sendgrid-killed-its-free-tier-now-what-2gh4)

**SMS to DRC**
- No published Africa's Talking SMS rate for DRC was found; its page shows DRC under USSD. Africa's Talking mentions free Sender ID requests and also a $35 setup fee in a separate section. — [Africa's Talking pricing](https://africastalking.com/pricing)
- Third-party and reseller rates: eSMS Africa about **$0.059** per SMS on Vodacom, Airtel and Orange; Beem about **€0.033** flat, with **Sender ID registration required**; BMS lists GHS 0.43–0.62. — [eSMS Africa pricing index](https://esmsafrica.io/sms-pricing); [Beem coverage](https://beem.africa/coverage/); [BMS](https://bms.africa/international-sms-pricing)

### Inferences
- **WhatsApp cost per client is trivial.** Example: 10 shops × 2 recipients × 2 newsletters/week ≈ 173 template messages/month. At the utility rate ($0.004) that is about $0.70/month; at the marketing rate ($0.0225) about $3.90/month. Twilio's mark-up would add about $0.87. A flat-fee BSP like 360dialog (about €49/number/month) would dominate costs at this volume, so **use Meta's Cloud API directly**, which has no BSP fee, or a per-message BSP.
- **Template category matters.** A paid weekly report about the subscriber's own shop data is arguably a "utility" (account update) message. However, the "Boost" newsletter's promotion and pricing suggestions could be read as marketing if worded promotionally. Meta classifies templates and can recategorise them. Keep templates factual, for example: "Your QuickSales weekly report for {{1}} is ready" (English, per updated scope), with the PDF attached. Template language is declared when the template is submitted, so register the templates as English. The cost difference is about 5.6× but small in absolute terms. Meta's category guidelines were not fetched; this needs verifying.
- **Template plus PDF document header** is the right pattern for a "newsletter". Keep the PDF under about 1–2 MB for poor connections, well under the possible 10 MB BSP cap. Add a 3–5-line text summary in the template body, so the key numbers are readable even if the PDF fails to download.
- An **opt-in record** for WhatsApp and a **business-verified Meta account** with a dedicated number are prerequisites. The detailed requirements were not fetched.
- Email (Resend free tier) is a backup copy and an archive. SMS should be reserved for one-line critical alerts, such as "Stock-out on 5 items" (English, per updated scope). At about $0.03–0.06 per SMS, SMS costs roughly 10× a WhatsApp utility message.

### Gaps
- Meta's official WhatsApp pricing page and rate card CSV could not be fetched (blocked host). The DRC "Rest of Africa" figures and the October 2026 changes are from secondary sources only and must be verified before pricing the product.
- Meta's template-category guidelines and business-verification steps for DRC businesses were not retrieved.
- Twilio SMS pricing for DRC, Africa's Talking DRC SMS coverage, and DRC sender-ID regulations were not found.
- No data was found on WhatsApp delivery reliability or PDF download success rates in Kinshasa.

---

## 6. Off-the-shelf "AI retail insights" / inventory-planning SaaS (reference and inspiration)

### Takeaway
The leading inventory-planning SaaS (Prediko, Inventory Planner by Sage) are built for Shopify/e-commerce merchants and priced from about $49 to $120+/month. Retail-data platforms such as Crisp target CPG brands at about $18k/year and up. None integrates with a custom Supabase POS without significant work, so they are useful mainly as **feature and pricing inspiration** (buying tables, reorder alerts, GMV-based pricing).

### Cited Findings
- **Prediko:** Starter is listed at **$49/month** ($42/month annual) for merchants under $100k GMV. It includes buying tables, forecasting, SKU management and inventory alerts. Prediko prices by the merchant's **annual GMV**, not catalogue size, and describes itself as an AI inventory-management app. — [Software Advice](https://www.softwareadvice.com/product/523925-Prediko/); [Dupple (updated 18 Nov 2026)](https://dupple.com/learn/best-ai-inventory-forecasting-tools); [Prediko pricing](https://www.prediko.io/pricing)
- **Inventory Planner (Sage):** Capterra says pricing is quote-based. Dupple lists an Essentials tier at **$119.99/month**. A competitor (Prediko) claims Inventory Planner had sudden price increases, which is unverified. — [Capterra](https://www.capterra.com/p/151776/Inventory-Planner/pricing/); [Dupple](https://dupple.com/learn/best-ai-inventory-forecasting-tools); [Prediko comparison](https://www.prediko.io/inventory-planner-vs-prediko)
- Other tools covered in the same 2026 roundup: Netstock, GMDH, Flowlity, ToolsGroup and Lokad. — [Dupple](https://dupple.com/learn/best-ai-inventory-forecasting-tools)
- **Crisp (CPG retail data platform):** priced on the brand's monthly points of distribution and e-commerce transactions. Software Advice shows a starting price of **$18,000/year** for the 0–50K PODs tier. It recently announced AI agents. — [Crisp pricing](https://gocrisp.com/pricing); [Software Advice](https://www.softwareadvice.com/product/493616-Crisp-Data-Platform/)

### Inferences
- Features worth copying into QuickSales Insights include:
  - "buying tables": a per-SKU suggested order quantity by supplier, with days of cover;
  - stockout and overstock alerts;
  - dead-stock value;
  - "what to reorder this week" lists grouped by supplier, which helps supplier-credit decisions.
- Prediko's GMV-based pricing hints that QuickSales could price tiers by shop count or monthly sales volume rather than per user.
- These tools target US/EU e-commerce (Shopify connectors) and USD-only workflows. CDF/USD dual currency, DRC-local supplier and credit workflows, and WhatsApp delivery are white space that QuickSales can own locally.

### Gaps
- No usable pricing or product information was retrieved for **Toolio, Glew or Daasity**. They are not covered here beyond being named in the brief.
- No African or DRC-focused retail-insights SaaS competitor was found; this was not searched specifically.

---

## 7. Recommended stacks: minimal low-cost stack for a handful of clients, and a more scalable stack

### Takeaway
Build a **custom pipeline on what already exists**:
- Supabase Postgres for metrics, using SQL views and functions;
- Supabase Cron or a VPS cron as the scheduler;
- a small Node/TypeScript worker on the VPS;
- the Claude API for English narration;
- Gotenberg on the VPS for PDF;
- the WhatsApp Cloud API with a PDF template, plus Resend email as fallback.

Incremental running cost is roughly **$0–$40/month** for up to about 10 shops, dominated by Supabase Pro if not already paid. Add Metabase OSS for optional interactive dashboards. Scale later with StatsForecast forecasting, the Batch API and a proper metrics layer.

### Cited Findings
- Supabase Pro costs $25/month and includes 2M Edge Function invocations. — [Supabase pricing](https://supabase.com/pricing); [Supabase Edge Functions pricing](https://supabase.com/docs/guides/functions/pricing)
- pg_cron + pg_net can schedule Edge Function calls. — [Supabase: Scheduling Edge Functions](https://supabase.com/docs/guides/functions/schedule-functions)
- Edge Functions are limited to 2 s CPU, 256 MB memory and 150/400 s wall clock, and block SMTP ports. — [Supabase Edge Function limits](https://supabase.com/docs/guides/functions/limits)
- Gotenberg is a free, self-hosted Docker HTML→PDF API. — [Gotenberg](https://pkg.go.dev/github.com/gotenberg/gotenberg/v8@v8.23.0)
- Claude Haiku 5.5 costs $0.10/$0.50 and Sonnet 5.5 $2/$10 per MTok; the Batch API is 50% off. — [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- WhatsApp Rest of Africa rates are about $0.004 utility and $0.0225 marketing (secondary sources). — [FormBeep](https://formbeep.com/whatsapp-api-pricing/)
- Resend's free tier is 3,000 emails/month. — [Dupple](https://dupple.com/learn/best-transactional-email-services.md)
- Metabase OSS guest embeds are free, with a badge. — [Metabase](https://www.metabase.com/articles/is-metabase-embedding-free)
- StatsForecast includes Croston/TSB/ADIDA. — [StatsForecast docs](https://nixtlaverse.nixtla.io/statsforecast/docs/models/CrostonOptimized)

### Inferences

**A. Minimal stack (vendor with about 3–10 client businesses)**

| Layer | Choice | Est. incremental cost/month |
|---|---|---|
| Metrics | Postgres SQL views and materialized views plus `weekly_insights(shop_id, week)` functions returning JSON; tables `report_runs`, `report_facts`, `subscriptions`, `fx_rates` (CDF/USD) | $0 (existing Supabase; Pro $25 if not already on it) |
| Scheduler | Supabase Cron (pg_cron + pg_net) calling one Edge Function, or a systemd timer/cron on the VPS calling the worker directly (simpler, avoids the pg_net key caveat) | $0 |
| Worker | Node/TypeScript service on the VPS (same skills as the React/TS frontend): fetch facts → call LLM → validate → render HTML → PDF | $0 (existing VPS; may need about 2 GB RAM for Chromium) |
| Narrative | Claude Sonnet 5.5 (or Haiku 5.5 after evaluation) with structured JSON output, an English prompt and a number validator | about $0.30–$6 |
| Charts | Server-side SVG (Vega-Lite/Chart.js) or self-hosted QuickChart | $0 |
| PDF | Gotenberg Docker container on the VPS (or React-PDF to avoid Chromium) | $0 |
| Storage | Supabase Storage for PDFs, plus signed links in the app | Included |
| Delivery | WhatsApp Cloud API direct: approved utility template with PDF document header and a text summary; Resend email fallback; SMS only for critical alerts | about $1–5 WhatsApp; $0 email |
| In-app | "Reports" page in the React app listing past PDFs and the same facts as cards (works offline-ish via cached PDF) | $0 |
| Optional | Metabase OSS on the VPS with guest embeds locked by `shop_id` for an interactive dashboard tier | $0 (badge shown) |

- Total incremental running cost is **well under $50/month** for about 10 shops, so almost all subscription revenue is margin. The main cost is development time.
- Phase 1 analytics are pure SQL: moving-average reorder points, days of cover, dead stock, movers, quiet-hour heatmap, and simple promotion before/after comparisons.

**B. More scalable stack (dozens to hundreds of shops, more analytics depth)**
- **Data:**
  - a separate analytics schema or a Supabase read replica so weekly jobs don't slow the tills;
  - incremental materialized aggregates (daily SKU × shop);
  - optionally dbt/SQLMesh or Cube Core as a metrics layer;
  - a job queue (for example pg-boss or Supabase Queues, both unverified) for per-shop jobs with retries.
- **Forecasting:** a Python container running StatsForecast weekly (Croston/TSB/ADIDA/AutoETS), writing forecasts and reorder suggestions back to Postgres. Add simple elasticity and promotion-lift models later where price variation exists.
- **LLM:**
  - Anthropic Batch API for weekly runs (50% off);
  - prompt caching for shared instructions;
  - an evaluation set of real weeks with automatic number checks;
  - a model mix (Haiku for routine sections, Sonnet for recommendations).
- **Delivery:** WhatsApp Cloud API with multiple numbers, or a BSP if support or tooling is needed. Track per-message delivery and read statuses via webhooks. Add retry and fallback logic: WhatsApp, then email, then SMS link.
- **Dashboards:** Metabase Pro, or Superset with row-level security, if white-label multi-tenant embedded dashboards become a paid tier. Budget about $575+/month for Metabase Pro, or ops time for Superset.
- **Observability:** run logs (`report_runs` status), cost tracking per tenant, and alerting on failed sends.

**Key trade-offs to present**
- **Custom pipeline vs. BI tool subscriptions:** custom gives CDF/USD handling, WhatsApp, branding and LLM narrative with recommendations at near-zero running cost, but needs development. BI subscriptions are faster to set up but email-only, generic and per-seat at the paid tiers.
- **Edge Functions vs. VPS worker:** Edge Functions are serverless and integrated, but their limits rule out Chromium and SMTP. A VPS worker is more flexible, and the VPS already exists.
- **WhatsApp direct vs. BSP:** direct is cheapest. A BSP adds a dashboard, support and sometimes easier onboarding, but adds about $0.005/message or about €49/number/month.
- **LLM model tier:** quality versus cost is a small absolute difference here, so optimise for recommendation quality and number accuracy, not price. English-only output makes cheaper tiers more viable.

### Gaps
- No real QuickSales data volumes (SKUs, transactions per week, number of shops per client) were available to size compute, PDF length or token counts. The estimates above use assumptions.
- WhatsApp onboarding requirements specific to DRC (business verification documents, number provisioning) and Meta's template category enforcement were not verified.
- Local DRC data-protection or e-commerce regulations affecting sending shop data to US-hosted LLM APIs were not researched.
