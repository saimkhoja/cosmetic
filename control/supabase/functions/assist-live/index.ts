// A change went live: tells the client who asked for it, on their phone. Called by .github/workflows/assist-live.yml
// when main is deployed, with the QS-0042 tags found in the merged pull requests. Runs on the CONTROL project,
// with Verify JWT off: the caller proves itself with ASSIST_LIVE_SECRET. See assist/README.md.
//
// Secrets (control project → Edge Functions → Secrets):
//   ASSIST_LIVE_SECRET  long random text, the same as the GitHub secret of that name
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY  the push key pair (assist/README.md says how to make one)
//   VAPID_SUBJECT       e.g. mailto:you@getquicksales.com (push services contact this if something goes wrong)

import { env, rpc, sameSecret } from '../_shared/control.ts';
import { sendPush } from '../_shared/webpush.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Done {
  tag: string; subdomain: string; summary_en: string; summary_client: string; lang: 'gu' | 'en';
  push: { endpoint: string; p256dh: string; auth: string; lang: 'gu' | 'en' }[];
}

export function liveMessage(d: Done, lang: 'gu' | 'en') {
  const what = (lang === d.lang && d.summary_client) || (lang === 'en' ? d.summary_en : d.summary_client || d.summary_en);
  return lang === 'gu'
    ? { title: 'તમારો ફેરફાર હવે લાઈવ છે ✅', body: `${d.tag}: ${what}`, tag: d.tag }
    : { title: 'Your change is live ✅', body: `${d.tag}: ${what}`, tag: d.tag };
}

export async function handle(req: Request): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const secret = env('ASSIST_LIVE_SECRET');
  if (secret.length < 24) return json({ error: 'server', message: 'ASSIST_LIVE_SECRET is not set (24 characters or more)' }, 500);
  if (!sameSecret(req.headers.get('x-assist-secret') ?? '', secret)) return json({ error: 'forbidden' }, 403);
  let body: { tags?: unknown };
  try { body = await req.json(); } catch { return json({ error: 'bad_request' }, 400); }
  const tags = Array.isArray(body.tags) ? [...new Set(body.tags.map(String).map((t) => t.trim().toUpperCase()).filter((t) => /^QS-\d{4,}$/.test(t)))] : [];
  if (!tags.length) return json({ ok: true, live: [] });

  const done = await rpc<Done[]>('assist_mark_live', { p_tags: tags });
  const vapid = { publicKey: env('VAPID_PUBLIC_KEY'), privateKey: env('VAPID_PRIVATE_KEY'), subject: env('VAPID_SUBJECT', 'mailto:hello@getquicksales.com') };
  const report: { tag: string; subdomain: string; sent: number; phones: number }[] = [];
  for (const d of done) {
    let sent = 0;
    for (const p of d.push) {
      if (!vapid.publicKey || !vapid.privateKey) break;
      const r = await sendPush(p, liveMessage(d, p.lang), vapid);
      if (r === 'ok') sent++;
      if (r === 'gone') await rpc('assist_drop_push', { p_endpoint: p.endpoint }).catch(() => undefined);
    }
    if (d.push.length && (!vapid.publicKey || !vapid.privateKey)) console.warn('VAPID keys not set: nobody was told');
    report.push({ tag: d.tag, subdomain: d.subdomain, sent, phones: d.push.length });
  }
  return json({ ok: true, live: report });
}

Deno.serve((req) => handle(req).catch((e) => { console.error(e); return json({ error: 'server' }, 500); }));
