# QS Intelligence

The app clients see is called **QS Intelligence**. In the code it is "Assist": the `assist/` folder, the `assist` and `assist-live` functions, the `assist_*` tables and the address `assist.getquicksales.com`.

A small app clients add to their phone's Home Screen. One chat screen: they type, or hold the mic and speak, in
Gujarati or English.

- **A how-to question** is answered at once, in their language, from the QuickSales help guide and their shop's own
  settings ("Loyalty is off: the Admin turns it on in Settings → Loyalty"). Assist only *reads* the settings.
- **A change request** ("put the profit on the daily report"): if it is unclear, Assist asks one follow-up question;
  then it saves the request as **QS-0042** with a clean English summary, the shop, who asked and their own words.
- **When that change is live**, the client who asked gets a notification on their phone.
- **15 change requests a month** are included per client business. The 15th gets a warning that it is the last one
  included; from the 16th on, the client is told it is beyond the plan. Requests are still saved and counted.

Only the **Admin** and **Shop Admins** can use it, with their usual QuickSales username and password.

```
phone (assist.getquicksales.com)                     control project (Supabase)                      the client's database
 sign in ──────────────────────────────────────────────────────────────────────────────────────────►  their own login
 message / voice ──► assist function ──► checks the login there, reads settings + shops (GET only) ──►  settings, shops, profiles
                         ├─► Sarvam AI: voice → text (Gujarati, English, mixed)
                         ├─► OpenAI: sorts the message, writes the answer
                         └─► assist_requests (QS-0042), counted per client per month
merged PR "… QS-0042" ──► Vercel deploys main ──► assist-live.yml ──► assist-live function ──► push to the phone
```

## What is where

| What | Where |
|---|---|
| The app (React, Vite, installable) | `assist/src`, `assist/public` (service worker `sw.js` shows the notifications) |
| The chat function: login check, settings, AI, voice, push sign-up | `control/supabase/functions/assist` |
| The help guide the AI answers from | `control/supabase/functions/assist/guide.ts`, **generated** by `assist/scripts/build-guide.mjs` from `README.md` (Roles, What it does, Currency), the tabs in `app/src/components/Layout.tsx` and the Settings switches in `app/src/pages/Admin.tsx`. CI fails if it is out of date: run `node assist/scripts/build-guide.mjs` and commit. |
| "It's live" notifications | `control/supabase/functions/assist-live`, `.github/workflows/assist-live.yml` |
| Requests, the monthly count, phones | `control/migrations/20261219000001_assist.sql` (control project only) |
| Tests | `assist/src/*.test.ts`, `assist/scripts/live-tags.test.mjs`, `control/tests/assist_test.sql`, `control/tests/assist_functions_test.ts` |

**No client database changes.** Everything Assist keeps is in the control project. It reads a client's `settings`,
`shops` and the person's own `profiles` row with **that person's own login**, and the function makes no request to a
client's database but those GETs (`clientGet()` in the function; a test checks it). The AI has no way to change
anything, and is told never to say it did.

## Using it day to day

In the **control project's** SQL Editor:

```sql
-- open change requests, oldest first
select tag, business, user_name, role, shop_name, summary_en, original, created_at
from assist_requests where status = 'open' order by id;

-- change requests per client per month (included: 15)
select * from assist_monthly order by month desc, business;

-- one that should not count against the plan (e.g. it was a bug), or that you will not do
update assist_requests set counted = false where tag = 'QS-0042';
update assist_requests set status = 'declined' where tag = 'QS-0042';
```

**Telling the client it is live:** put the tag in the pull request's title or description (e.g. "Profit per item on
the daily report (QS-0042)"). Once it is merged and live, the client who asked is told. The notification is always in English ("Your change is live ✅", the tag and the English summary), even for a request made in Gujarati. A change to the site is live
when Vercel has deployed main. A change to `supabase/` is live when "Update client databases" has finished. The run
summary lists who was told. To tell by hand: Actions → **Tell clients their change is live** → Run workflow.

**Checking a phone gets notifications:** in the app, menu (the initials) → **Notifications**. It saves the phone and sends
a test notification at once; if that fails, the app says why. A phone that allowed notifications is saved again each
time the app opens. `select subdomain, user_id, lang, created_at from assist_push;` lists the phones saved.

**"Is QS-0042 live?"**: the chat reads the client's own latest requests (tag, summary, status, date it went live) and
answers from them. It never changes them.

How change requests reach you (email, WhatsApp, a list) is **not decided yet**, so for now they wait in
`assist_requests`.

## Setting it up (once, after the pull request is merged)

Merging runs **Update control project**: it adds the tables above to the control project and deploys the `assist` and
`assist-live` functions. It does not touch the clients' databases.

1. **Keys** (control project → Edge Functions → Secrets):

   | Secret | Value |
   |---|---|
   | `OPENAI_API_KEY` | platform.openai.com → API keys |
   | `OPENAI_MODEL` | optional. Default `gpt-4.1-mini` (OpenAI retired `gpt-4.1-nano`). Each message sends the guide (about 13,000 tokens), so roughly $0.005 a message before OpenAI's discount for repeated input. |
   | `SARVAM_API_KEY` | dashboard.sarvam.ai → API keys (speech to text) |
   | `SARVAM_MODEL` | optional. Default `saarika:v2.5` |
   | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | run `npx web-push generate-vapid-keys` once on your computer and paste both. Never change them: every phone would have to turn notifications on again. |
   | `VAPID_SUBJECT` | `mailto:` and your email (push services contact this if something is wrong) |
   | `ASSIST_LIVE_SECRET` | long random text (e.g. `openssl rand -hex 24`) |
   | `ASSIST_ALLOWED_ORIGIN` | optional. Default `https://assist.getquicksales.com` |
   | `ASSIST_DAILY_LIMIT` | optional. Messages per client per day, default 300, so a mistake cannot run up the AI bill |

2. **GitHub** (repository → Settings → Secrets → Actions): `ASSIST_LIVE_SECRET` (the same text) and `CONTROL_URL`
   (`https://<control project ref>.supabase.co`).
3. **Vercel → Add New → Project**, the same repository, **Root Directory `assist`**. Environment variables:
   `VITE_CONTROL_URL` and `VITE_CONTROL_ANON_KEY`, the same as the main app's. **Domains**: `assist.getquicksales.com`.
   `assist` is now a reserved address, so no client can sign up with it.
4. **Give clients the link** `https://assist.getquicksales.com`. They enter their shop address (e.g. `sapcongo`),
   username and password once.
   - **iPhone** (iOS 16.4 or later): Safari → Share → **Add to Home Screen**, then open it from there and tap
     **Turn on** for notifications. iPhone allows notifications only from the Home Screen app.
   - **Android**: Chrome → **Install app** (or ⋮ → Add to Home screen), then **Turn on**.

## Development

```bash
cd assist && npm install
VITE_CONTROL_URL=… VITE_CONTROL_ANON_KEY=… npm run dev   # http://localhost:5174
npm test                                                 # the app's own tests
node scripts/build-guide.mjs                             # after changing README.md, Layout.tsx or Admin.tsx
```

The function tests run with the control project's (`control/tests/run.sh`). They play OpenAI, Sarvam, the push service
and a client's database, so they need no keys.

The microphone and notifications need HTTPS (or localhost).
