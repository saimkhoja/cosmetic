// Tests for QuickSales Assist's Edge Functions (assist, assist-live) against the real control database functions.
//   CONTROL_TEST_DB=postgresql://… deno test -A control/tests/assist_functions_test.ts
// The control database is played by psql as service_role (as in functions_test.ts); a client's own Supabase,
// OpenAI, Sarvam and the push service are played here and every request to them is recorded.
import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import { b64u, encrypt, pushEndpointOk, vapidAuth, vapidProblem } from '../supabase/functions/_shared/webpush.ts';

const DB = Deno.env.get('CONTROL_TEST_DB');
if (!DB) throw new Error('Set CONTROL_TEST_DB');

// a VAPID key pair, made here
const vk = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
const VAPID_PUBLIC = b64u.encode(await crypto.subtle.exportKey('raw', vk.publicKey));
const VAPID_PRIVATE = (await crypto.subtle.exportKey('jwk', vk.privateKey)).d!;

Deno.env.set('SUPABASE_URL', 'http://control.test');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'eyJ.test.key');
Deno.env.set('OPENAI_API_KEY', 'sk-test');
Deno.env.set('SARVAM_API_KEY', 'sv-test');
Deno.env.set('VAPID_PUBLIC_KEY', VAPID_PUBLIC);
Deno.env.set('VAPID_PRIVATE_KEY', VAPID_PRIVATE);
Deno.env.set('VAPID_SUBJECT', 'mailto:test@getquicksales.com');
Deno.env.set('ASSIST_LIVE_SECRET', 'live-secret-0123456789abcdefghij');
Deno.env.set('ASSIST_ALLOWED_ORIGIN', 'https://assist.getquicksales.com');

const lit = (v: unknown) => v === null || v === undefined ? 'NULL' : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replaceAll("'", "''")}'`;
async function psql(sql: string) {
  const out = await new Deno.Command('psql', { args: [DB!, '-XqtA', '-v', 'ON_ERROR_STOP=1', '-c', sql], stdout: 'piped', stderr: 'piped' }).output();
  return { ok: out.success, stdout: new TextDecoder().decode(out.stdout).trim(), stderr: new TextDecoder().decode(out.stderr) };
}

// ---- the client's own Supabase -----------------------------------------------------------------------------------
const CLIENT = 'https://asclientaaaaaaaaaaaa.supabase.co';
const USERS: Record<string, { id: string; username: string; name: string; role: string; shop_id: string | null; active: boolean }> = {
  'tok-shopadmin': { id: '22222222-2222-2222-2222-222222222222', username: 'raj', name: 'Raj Patel', role: 'shopadmin', shop_id: '33333333-3333-3333-3333-333333333333', active: true },
  'tok-admin': { id: '44444444-4444-4444-4444-444444444444', username: 'boss', name: 'Mina Shah', role: 'admin', shop_id: null, active: true },
  'tok-till': { id: '55555555-5555-5555-5555-555555555555', username: 'till1', name: 'Till One', role: 'till', shop_id: '33333333-3333-3333-3333-333333333333', active: true },
};
const SETTINGS = { id: 1, rate: 2850, vat: 16, tz: 'Africa/Kinshasa', lock_minutes: 60, point_value: 10,
  features: { loyalty: false, barcode: true, vendeurs: true }, company: { name: 'Shah Cosmetics', phone: '+243 81', nif: '' } };
const SHOPS = [{ id: '33333333-3333-3333-3333-333333333333', name: 'Gombe', code: 'GOM', active: true }, { id: '66666666-6666-6666-6666-666666666666', name: 'Limete', code: 'LIM', active: true }];
const clientCalls: { method: string; path: string }[] = [];
const INVOICES = [{ no: 'GOM-000123', t: '2026-12-18T09:15:00+00:00', rate: 2850, vat_rate: 16, gross: 57000, disc_pct: 10, disc: 5700, points_cdf: 0, total: 51300, vat: 7076, ht: 44224,
  items: [{ name: 'Lipstick Red', qty: 5, price: 11400, line: 57000, cost_usd: 2.1 }], edits: [{ from_total: 57000, to_total: 51300, reason: 'discount added' }] }];

// ---- OpenAI, Sarvam, the push service ------------------------------------------------------------------------------
const aiAnswers: unknown[] = [];
const aiCalls: { model: string; messages: { role: string; content: string; tool_call_id?: string }[]; response_format: { type: string }; tools?: { function: { name: string; parameters: { properties: Record<string, { enum?: string[] }> } } }[]; tool_choice?: string }[] = [];
const sttCalls: { key: string | null; model: string; language: string; size: number; type: string }[] = [];
const pushes: { endpoint: string; headers: Headers; body: Uint8Array<ArrayBuffer> }[] = [];
let pushStatus = 201;
const ttsCalls: Record<string, unknown>[] = [];
const ttsStatus: number[] = [];

const realFetch = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith('http://control.test/rest/v1/rpc/')) {
    const fn = url.split('/').pop()!;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const args = Object.entries(body ?? {}).map(([k, v]) => `${k} => ${Array.isArray(v) ? `array[${v.map(lit).join(',')}]::text[]` : lit(v)}`).join(', ');
    const r = await psql(`set role service_role; select coalesce(to_json(public.${fn}(${args}))::text, 'null')`);
    if (!r.ok) return new Response(JSON.stringify({ message: /ERROR:\s+(.*)/.exec(r.stderr)?.[1] ?? r.stderr }), { status: 400 });
    return new Response(r.stdout.split('\n').pop() || 'null', { status: 200 });
  }
  if (url.startsWith(CLIENT)) {
    const path = url.slice(CLIENT.length);
    const h = new Headers(init?.headers);
    clientCalls.push({ method: init?.method ?? 'GET', path });
    const user = USERS[(h.get('Authorization') ?? '').replace('Bearer ', '')];
    if (h.get('apikey') !== 'sb_publishable_asclientaaaaaaaaaaaa' || !user) return new Response('{"message":"JWT expired"}', { status: 401 });
    if (path === '/auth/v1/user') return Response.json({ id: user.id });
    if (path.startsWith('/rest/v1/profiles?')) return Response.json(path.includes(user.id) ? [user] : []);
    if (path.startsWith('/rest/v1/settings?')) return Response.json([SETTINGS]);
    if (path.startsWith('/rest/v1/shops?id=eq.')) return Response.json(SHOPS.filter((s) => path.includes(s.id)));
    if (path.startsWith('/rest/v1/shops?')) return Response.json(SHOPS);
    // the shop's own data, for QS Intelligence's look-ups
    if (path.startsWith('/rest/v1/invoices?')) return Response.json(INVOICES);
    if (path.startsWith('/rest/v1/rpc/item_sales?')) return Response.json({ items: [{ name: 'Lipstick Red', qty: 40, total: 456000, cost_usd: 2.1, profit_usd: 120 }] });
    if (path.startsWith('/rest/v1/rpc/item_insights')) return Response.json({ weeks: 8, columns: ['name', 'weekly'], rows: Array.from({ length: 900 }, (_, i) => [`Item ${i}`, [1, 2, 3, 4, 5, 6, 7, 8]]) });
    if (path.startsWith('/rest/v1/rpc/sales_report')) return Response.json({ message: 'Choose the dates' }, { status: 400 });
    if (path.startsWith('/rest/v1/stock_arrivals?')) return Response.json({ message: 'JWT expired' }, { status: 401 });
    return new Response('not found', { status: 404 });
  }
  if (url === 'https://api.openai.com/v1/chat/completions') {
    assertEquals(new Headers(init?.headers).get('Authorization'), 'Bearer sk-test');
    aiCalls.push(JSON.parse(String(init!.body)));
    const next = aiAnswers.shift() as Record<string, unknown> | undefined;
    if (!next) return Response.json({ error: { message: 'no answer scripted' } }, { status: 500 });
    if (next.tool_calls) return Response.json({ choices: [{ message: { content: null, tool_calls: next.tool_calls } }] });
    return Response.json({ choices: [{ message: { content: JSON.stringify(next) } }] });
  }
  if (url === 'https://api.sarvam.ai/text-to-speech') {
    const b = JSON.parse(String(init!.body));
    ttsCalls.push({ key: new Headers(init?.headers).get('api-subscription-key'), ...b });
    if (ttsStatus.length) { const st = ttsStatus.shift()!; return Response.json({ error: { message: 'refused' } }, { status: st }); }
    return Response.json({ request_id: 't1', audios: ['UklGRiQAAABXQVZF'] });
  }
  if (url === 'https://api.sarvam.ai/speech-to-text') {
    const f = init!.body as FormData;
    sttCalls.push({ key: new Headers(init?.headers).get('api-subscription-key'), model: String(f.get('model')), language: String(f.get('language_code')), size: (f.get('file') as File).size, type: (f.get('file') as File).type });
    return Response.json({ request_id: 'r1', transcript: 'લોયલ્ટી કાર્ડ કેવી રીતે ચાલુ કરું?', language_code: 'gu-IN' });
  }
  if (url.startsWith('https://fcm.googleapis.com/')) {
    pushes.push({ endpoint: url, headers: new Headers(init?.headers), body: new Uint8Array(init!.body as Uint8Array<ArrayBuffer>) });
    return new Response(null, { status: pushStatus });
  }
  return realFetch(input, init);
};

const serve = Deno.serve;
(Deno as unknown as { serve: unknown }).serve = () => ({}) as unknown;
const assist = await import('../supabase/functions/assist/index.ts');
const live = await import('../supabase/functions/assist-live/index.ts');
const data = await import('../supabase/functions/assist/data.ts');
(Deno as unknown as { serve: unknown }).serve = serve;

const ORIGIN = 'https://assist.getquicksales.com';
const call = (token: string, body: unknown, tenant = 'as-fn') => assist.handle(new Request('http://control.test/functions/v1/assist', {
  method: 'POST', body: JSON.stringify(body),
  headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'x-tenant': tenant },
}));
const ai = (kind: string, reply: string, extra: Record<string, string> = {}) =>
  aiAnswers.push({ kind, reply, lang: extra.lang ?? 'en', summary_en: extra.summary_en ?? '', summary_client: extra.summary_client ?? '' });

await psql(`delete from public.tenants where subdomain like 'as-fn%'`);
await psql(`insert into public.tenants (subdomain, name, supabase_url, anon_key) values ('as-fn', 'Shah Cosmetics', '${CLIENT}', 'sb_publishable_asclientaaaaaaaaaaaa')`);
await psql(`insert into public.tenants (subdomain, name, supabase_url, anon_key, status) values ('as-fn-off', 'Off Co', '${CLIENT}', 'sb_publishable_asclientaaaaaaaaaaaa', 'suspended')`);

Deno.test('hello: who is asking, the month so far, the push key', async () => {
  const res = await call('tok-shopadmin', { action: 'hello' });
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assertEquals(await res.json(), { business: 'Shah Cosmetics', name: 'Raj Patel', role: 'shopadmin', shop: 'Gombe', used: 0, limit: 15, vapid_public_key: VAPID_PUBLIC });
});

Deno.test('only an Admin or Shop Admin of an active client, with a good login', async () => {
  assertEquals((await call('tok-till', { action: 'hello' })).status, 403);
  assertEquals((await (await call('tok-till', { action: 'hello' })).json()).error, 'role');
  assertEquals((await call('tok-nobody', { action: 'hello' })).status, 401);
  assertEquals((await call('tok-admin', { action: 'hello' }, 'as-fn-off')).status, 403);
  assertEquals((await call('tok-admin', { action: 'hello' }, 'as-fn-none')).status, 404);
  const noTenant = await assist.handle(new Request('http://x/', { method: 'POST', body: '{}', headers: { Authorization: 'Bearer tok-admin' } }));
  assertEquals(noTenant.status, 401);
});

Deno.test('a how-to question is answered from the guide and the shop\'s settings, reading only', async () => {
  clientCalls.length = 0; aiCalls.length = 0;
  ai('answer', 'Loyalty is off. Ask your Admin to turn it on in Settings → Loyalty.');
  const res = await call('tok-shopadmin', { action: 'chat', message: 'How do I give loyalty points?', history: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'Hello!' }] });
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { kind: 'answer', lang: 'en', reply: 'Loyalty is off. Ask your Admin to turn it on in Settings → Loyalty.' });
  const sent = aiCalls[0];
  assertEquals(sent.model, 'gpt-4.1-mini');
  assertEquals(sent.response_format.type, 'json_schema');
  const system = sent.messages[0].content;
  assertStringIncludes(system, 'Raj Patel, the Shop Admin of the shop "Gombe" at the business "Shah Cosmetics"');
  assertStringIncludes(system, '"switches_off":["loyalty"]');
  assertStringIncludes(system, '"switches_on":["barcode","vendeurs"]');
  assertStringIncludes(system, '### Settings → Loyalty');               // the generated guide
  assertStringIncludes(system, '"company_details_filled_in":["name","phone"]');
  assertEquals(sent.messages.slice(1).map((m) => m.role), ['user', 'assistant', 'user']);
  assert(clientCalls.length > 0 && clientCalls.every((c) => c.method === 'GET'), 'nothing but GETs to the client\'s database');
  assertEquals((await psql(`select count(*) from public.assist_requests where subdomain = 'as-fn'`)).stdout, '0');
});

Deno.test('an unclear change gets a follow-up question; the answer makes one request with both messages', async () => {
  ai('clarify', 'કયા રિપોર્ટમાં?', { lang: 'gu' });
  const r1 = await (await call('tok-shopadmin', { action: 'chat', message: 'મને રિપોર્ટમાં નફો જોઈએ છે' })).json();
  assertEquals(r1.kind, 'clarify');
  assertEquals(r1.pending, ['મને રિપોર્ટમાં નફો જોઈએ છે']);
  assertEquals((await psql(`select count(*) from public.assist_requests where subdomain = 'as-fn'`)).stdout, '0');

  ai('change', 'આભાર! તમારી વિનંતી મોકલી દીધી છે.', { lang: 'gu', summary_en: 'Show the profit per item on the shop\'s daily sales report.', summary_client: 'દૈનિક રિપોર્ટમાં દરેક વસ્તુનો નફો' });
  const r2 = await (await call('tok-shopadmin', { action: 'chat', message: 'દૈનિક વેચાણ રિપોર્ટમાં', pending: r1.pending })).json();
  assertEquals(r2.kind, 'change');
  assertMatch(r2.request.tag, /^QS-\d{4,}$/);
  assertEquals([r2.request.used, r2.request.limit, r2.request.over, r2.request.last_included], [1, 15, false, false]);
  assertStringIncludes(r2.reply, `વિનંતી ${r2.request.tag} તરીકે નોંધાઈ ગઈ છે (આ મહિને 15 માંથી 1 ફેરફાર)`);
  const row = (await psql(`select row_to_json(r) from (select business, username, user_name, role, shop_name, lang, summary_en, original, status from public.assist_requests where tag = '${r2.request.tag}') r`)).stdout;
  assertEquals(JSON.parse(row), {
    business: 'Shah Cosmetics', username: 'raj', user_name: 'Raj Patel', role: 'shopadmin', shop_name: 'Gombe', lang: 'gu',
    summary_en: 'Show the profit per item on the shop\'s daily sales report.', original: ['મને રિપોર્ટમાં નફો જોઈએ છે', 'દૈનિક વેચાણ રિપોર્ટમાં'], status: 'open',
  });
});

Deno.test('a "change" with no summary is asked about instead of saved', async () => {
  ai('change', 'Thanks!');
  const r = await (await call('tok-admin', { action: 'chat', message: 'change it' })).json();
  assertEquals(r.kind, 'clarify');
  assertEquals((await psql(`select count(*) from public.assist_requests where subdomain = 'as-fn'`)).stdout, '1');
});

Deno.test('the 15th change this month warns the client; the 16th says it is beyond the plan', async () => {
  await psql(`set role service_role; select count(*) from (select public.assist_add_request(jsonb_build_object('subdomain', 'as-fn', 'user_id', '44444444-4444-4444-4444-444444444444',
    'username', 'boss', 'user_name', 'Mina Shah', 'role', 'admin', 'lang', 'en', 'summary_en', 'Filler ' || n, 'original', '["x"]'::jsonb, 'tz', 'Africa/Kinshasa')) from generate_series(1, 13) n) x`);
  ai('change', 'Thanks, passed on.', { summary_en: 'Add a printed barcode to price tickets.', summary_client: 'Barcode on tickets' });
  const r15 = await (await call('tok-admin', { action: 'chat', message: 'Please print the barcode on price tickets' })).json();
  assertEquals([r15.request.used, r15.request.last_included, r15.request.over], [15, true, false]);
  assertStringIncludes(r15.reply, 'This is your 15th change this month, the last one included in your plan.');
  ai('change', 'Thanks.', { summary_en: 'Add a dark logo option.', summary_client: 'Dark logo' });
  const r16 = await (await call('tok-admin', { action: 'chat', message: 'And a dark logo' })).json();
  assertEquals([r16.request.used, r16.request.over], [16, true]);
  assertStringIncludes(r16.reply, 'Your plan includes 15 changes a month; this one is beyond it.');
  assertEquals((await (await call('tok-admin', { action: 'hello' })).json()).used, 16);
});

Deno.test('the AI failing is reported, not saved', async () => {
  const before = (await psql(`select count(*) from public.assist_requests`)).stdout;
  const res = await call('tok-admin', { action: 'chat', message: 'hello?' });   // nothing scripted: the AI answers 500
  assertEquals(res.status, 502);
  assertEquals((await res.json()).error, 'ai');
  assertEquals((await psql(`select count(*) from public.assist_requests`)).stdout, before);
  assertEquals((await call('tok-admin', { action: 'chat', message: '   ' })).status, 400);
});

Deno.test('voice: the recording goes to Sarvam, which finds the language', async () => {
  const form = new FormData();
  form.set('action', 'transcribe');
  form.set('file', new File([new Uint8Array(2000)], 'speech.wav', { type: 'audio/wav' }));
  const res = await assist.handle(new Request('http://control.test/functions/v1/assist', { method: 'POST', body: form, headers: { Origin: ORIGIN, Authorization: 'Bearer tok-shopadmin', 'x-tenant': 'as-fn' } }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { text: 'લોયલ્ટી કાર્ડ કેવી રીતે ચાલુ કરું?', lang: 'gu' });
  assertEquals(sttCalls.at(-1), { key: 'sv-test', model: 'saarika:v2.5', language: 'unknown', size: 2000, type: 'audio/wav' });
  // Sarvam refuses a type with parameters ("audio/webm;codecs=opus"), so only the bare type is passed on
  const old = new FormData();
  old.set('action', 'transcribe');
  old.set('file', new File([new Uint8Array(10)], 'speech.mp4', { type: 'audio/mp4;codecs=mp4a.40.2' }));
  assertEquals((await assist.handle(new Request('http://x/', { method: 'POST', body: old, headers: { Authorization: 'Bearer tok-shopadmin', 'x-tenant': 'as-fn' } }))).status, 200);
  assertEquals(sttCalls.at(-1)?.type, 'audio/mp4');
  const big = new FormData();
  big.set('action', 'transcribe');
  big.set('file', new File([new Uint8Array(3_000_001)], 'x.webm'));
  assertEquals((await assist.handle(new Request('http://x/', { method: 'POST', body: big, headers: { Authorization: 'Bearer tok-shopadmin', 'x-tenant': 'as-fn' } }))).status, 413);
});

Deno.test('the day\'s allowance of messages stops a runaway bill', async () => {
  Deno.env.set('ASSIST_DAILY_LIMIT', '1');
  const res = await call('tok-admin', { action: 'chat', message: 'one more' });
  Deno.env.delete('ASSIST_DAILY_LIMIT');
  assertEquals(res.status, 429);
  assertEquals((await res.json()).error, 'busy');
});

// ---- push ---------------------------------------------------------------------------------------------------------

// the phone's side of web push: its key pair and auth secret, and how it opens a message (RFC 8291)
const phone = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
const phonePublic = b64u.encode(await crypto.subtle.exportKey('raw', phone.publicKey));
const phoneAuth = b64u.encode(crypto.getRandomValues(new Uint8Array(16)));
async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>) {
  return new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), data));
}
const cat = (...p: Uint8Array[]): Uint8Array<ArrayBuffer> => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
async function openMessage(body: Uint8Array<ArrayBuffer>) {
  const te = new TextEncoder();
  const salt = body.slice(0, 16), idlen = body[20], asPublic = body.slice(21, 21 + idlen), cipher = body.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, phone.privateKey, 256));
  const uaPublic = b64u.decode(phonePublic);
  const ikm = await hmac(await hmac(b64u.decode(phoneAuth), ecdh), cat(te.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(te.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, cat(te.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), cipher));
  assertEquals(plain.at(-1), 2, 'last record delimiter');
  return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
}

Deno.test('web push: a message only the phone can open, and a VAPID signature that checks', async () => {
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/xyz', p256dh: phonePublic, auth: phoneAuth };
  assertEquals(await openMessage(await encrypt(sub, new TextEncoder().encode('{"a":"નમસ્તે"}'))), { a: 'નમસ્તે' });
  const h = await vapidAuth(sub.endpoint, { publicKey: VAPID_PUBLIC, privateKey: VAPID_PRIVATE, subject: 'mailto:x@y.z' }, 1_000_000);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
  assertEquals(m[4], VAPID_PUBLIC);
  assertEquals(JSON.parse(new TextDecoder().decode(b64u.decode(m[2]))), { aud: 'https://fcm.googleapis.com', exp: 1_000_000 + 43200, sub: 'mailto:x@y.z' });
  assert(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, vk.publicKey, b64u.decode(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`)));
  assert(pushEndpointOk('https://web.push.apple.com/abc') && pushEndpointOk('https://updates.push.services.mozilla.com/wpush/v2/x'));
  assert(!pushEndpointOk('https://evil.test/x') && !pushEndpointOk('http://fcm.googleapis.com/x') && !pushEndpointOk('https://fcm.googleapis.com:8443/x'));
});

Deno.test('a phone subscribes; only real push services are accepted', async () => {
  const bad = await call('tok-shopadmin', { action: 'subscribe', lang: 'gu', subscription: { endpoint: 'https://evil.test/x', keys: { p256dh: phonePublic, auth: phoneAuth } } });
  assertEquals(bad.status, 400);
  const ok = await call('tok-shopadmin', { action: 'subscribe', lang: 'gu', subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/raj-phone', keys: { p256dh: phonePublic, auth: phoneAuth } } });
  assertEquals(ok.status, 200);
  assertEquals((await psql(`select lang || '|' || user_id from public.assist_push where endpoint = 'https://fcm.googleapis.com/fcm/send/raj-phone'`)).stdout, 'gu|22222222-2222-2222-2222-222222222222');
});

const livePost = (body: unknown, secret = 'live-secret-0123456789abcdefghij') =>
  live.handle(new Request('http://control.test/functions/v1/assist-live', { method: 'POST', body: JSON.stringify(body), headers: { 'x-assist-secret': secret } }));

Deno.test('assist-live: a merged tag tells the person who asked, in English, once', async () => {
  const tag = (await psql(`select tag from public.assist_requests where subdomain = 'as-fn' and username = 'raj' order by id limit 1`)).stdout;
  assertEquals((await livePost({ tags: [tag] }, 'wrong-secret')).status, 403);
  pushes.length = 0;
  const res = await livePost({ tags: [tag.toLowerCase(), 'QS-99999', 'not-a-tag'] });
  assertEquals(res.status, 200);
  assertEquals((await res.json()).live, [{ tag, subdomain: 'as-fn', sent: 1, phones: 1 }]);
  assertEquals(pushes.length, 1);
  assertEquals(pushes[0].endpoint, 'https://fcm.googleapis.com/fcm/send/raj-phone');
  assertEquals(pushes[0].headers.get('Content-Encoding'), 'aes128gcm');
  assertMatch(pushes[0].headers.get('Authorization')!, /^vapid t=.+, k=/);
  assertEquals(await openMessage(pushes[0].body), { title: 'Your change is live ✅', body: `${tag}: Show the profit per item on the shop's daily sales report.`, tag });
  assertEquals((await psql(`select status from public.assist_requests where tag = '${tag}'`)).stdout, 'live');
  // the next deploy of the same commit tells nobody again
  assertEquals((await (await livePost({ tags: [tag] })).json()).live, []);
  assertEquals(pushes.length, 1);
});

Deno.test('assist-live: a phone the push service says is gone is forgotten', async () => {
  ai('change', 'Thanks.', { summary_en: 'Add a shop phone number on receipts.', summary_client: 'Phone on receipts' });
  const r = await (await call('tok-shopadmin', { action: 'chat', message: 'put our phone number on receipts' })).json();
  pushStatus = 410;
  const out = await (await livePost({ tags: [r.request.tag] })).json();
  pushStatus = 201;
  assertEquals(out.live[0].sent, 0);
  assertEquals((await psql(`select count(*) from public.assist_push where endpoint = 'https://fcm.googleapis.com/fcm/send/raj-phone'`)).stdout, '0');
});

Deno.test('turning notifications on sends a first one at once, so the phone shows the whole way works', async () => {
  pushes.length = 0;
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/saim-phone', keys: { p256dh: phonePublic, auth: phoneAuth } };
  const res = await call('tok-admin', { action: 'subscribe', lang: 'en', subscription: sub, test: true });
  assertEquals(await res.json(), { ok: true, test: 'ok' });
  assertEquals(pushes.length, 1);
  assertEquals(await openMessage(pushes[0].body), { title: 'Notifications are on ✅', body: 'We will tell you here when your change is live.', tag: 'assist-welcome' });
  // opening the app again only re-saves the phone, quietly
  assertEquals(await (await call('tok-admin', { action: 'subscribe', lang: 'en', subscription: sub })).json(), { ok: true });
  assertEquals(pushes.length, 1);
  // a phone the push service no longer knows: the app hears it, and it is not kept
  pushStatus = 410;
  assertEquals((await (await call('tok-admin', { action: 'subscribe', lang: 'en', subscription: sub, test: true })).json()).test, 'gone');
  pushStatus = 201;
  assertEquals((await psql(`select count(*) from public.assist_push where endpoint = '${sub.endpoint}'`)).stdout, '0');
});

Deno.test('the push key is cleaned of spaces and quotes; a wrong one is not handed to phones', async () => {
  Deno.env.set('VAPID_PUBLIC_KEY', ` "${VAPID_PUBLIC}"\n`);
  assertEquals((await (await call('tok-admin', { action: 'hello' })).json()).vapid_public_key, VAPID_PUBLIC);
  Deno.env.set('VAPID_PUBLIC_KEY', VAPID_PRIVATE);   // the private half pasted by mistake
  assertEquals((await (await call('tok-admin', { action: 'hello' })).json()).vapid_public_key, null);
  assertEquals((await (await call('tok-admin', { action: 'subscribe', lang: 'en', test: true,
    subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: phonePublic, auth: phoneAuth } } })).json()).test, 'failed');
  Deno.env.set('VAPID_PUBLIC_KEY', VAPID_PUBLIC);
  assertEquals(vapidProblem(VAPID_PUBLIC, VAPID_PRIVATE), '');
  assertMatch(vapidProblem(VAPID_PUBLIC, VAPID_PUBLIC), /PRIVATE/);
});

Deno.test('the chat knows where the client\'s requests stand ("is it live?")', async () => {
  const live = (await psql(`select tag from public.assist_requests where subdomain = 'as-fn' and status = 'live' order by id limit 1`)).stdout;
  ai('answer', `Yes, ${live} is live.`);
  const r = await (await call('tok-admin', { action: 'chat', message: `is ${live} live?` })).json();
  assertEquals(r.kind, 'answer');
  const system = aiCalls.at(-1)!.messages[0].content;
  const mine = JSON.parse(/<your_requests>\n([\s\S]*)\n<\/your_requests>/.exec(system)![1]) as { tag: string; status: string; live_since: string | null; summary: string }[];
  const it = mine.find((x) => x.tag === live)!;
  assertEquals(it.status, 'live');
  assert(it.live_since);
  assert(mine.every((x) => /^QS-\d{4,}$/.test(x.tag)));
  assertEquals(mine.length, Number((await psql(`select count(*) from public.assist_requests where subdomain = 'as-fn'`)).stdout));
  // nothing is saved for a question about a request
  assertEquals(r.request, undefined);
});

// ---- questions about the shop's own data ----------------------------------------------------------------------------

let callNo = 0;
const lookFor = (...calls: [string, Record<string, unknown>][]) =>
  aiAnswers.push({ tool_calls: calls.map(([name, args]) => ({ id: `call_${++callNo}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
const toolOut = (n: number) => aiCalls.at(-1)!.messages.filter((m) => m.role === 'tool').slice(-n).map((m) => JSON.parse(m.content));

Deno.test('data: a bill is looked up with the Shop Admin\'s own login, read only, without costs', async () => {
  clientCalls.length = 0; aiCalls.length = 0;
  lookFor(['read_table', { table: 'invoices', select: 'no,t,rate,vat_rate,gross,disc_pct,disc,points_cdf,total,vat,ht,items:invoice_items(*),edits:invoice_edits(*)', filters: [{ column: 'no', op: 'eq', value: 'GOM-000123' }], order: null, limit: null }]);
  ai('answer', 'Gross 57 000 − discount 5 700 = 51 300 CDF.');
  const r = await (await call('tok-shopadmin', { action: 'chat', message: 'Why is bill GOM-000123 51 300 and not 57 000?' })).json();
  assertEquals(r, { kind: 'answer', lang: 'en', reply: 'Gross 57 000 − discount 5 700 = 51 300 CDF.' });
  assertEquals(aiCalls.length, 2);
  // the look-up: a GET with the person's login, as PostgREST reads it
  const looked = clientCalls.filter((x) => x.path.startsWith('/rest/v1/invoices?'));
  assertEquals(looked.map((x) => x.method), ['GET']);
  assertEquals(decodeURIComponent(looked[0].path), '/rest/v1/invoices?select=no,t,rate,vat_rate,gross,disc_pct,disc,points_cdf,total,vat,ht,items:invoice_items(*),edits:invoice_edits(*)&no=eq.GOM-000123&limit=200');
  assert(clientCalls.every((x) => x.method === 'GET'), 'nothing but GETs to the client\'s database');
  // what the AI read back: the bill, without the cost of its lines
  const [out] = toolOut(1);
  assertEquals(out.rows, 1);
  assertEquals(out.data[0].total, 51300);
  assertEquals(out.data[0].items[0], { name: 'Lipstick Red', qty: 5, price: 11400, line: 57000 });
  // the second call carries the look-up, answered under its id
  assertEquals(aiCalls[1].messages.at(-1)!.tool_call_id, `call_${callNo}`);
  // the Shop Admin is offered their shop's tables and reports, not the books or costs
  const tables = aiCalls[0].tools!.find((t) => t.function.name === 'read_table')!.function.parameters.properties.table.enum!;
  const reports = aiCalls[0].tools!.find((t) => t.function.name === 'run_report')!.function.parameters.properties.report.enum!;
  assert(tables.includes('invoices') && tables.includes('stock_arrivals') && tables.includes('shop_stock'));
  for (const t of ['product_costs', 'vouchers', 'accounts', 'audit_log', 'shop_passcodes', 'open_sales', 'shift_closes']) assert(!tables.includes(t), t);
  assert(reports.includes('item_insights') && reports.includes('sales_report') && reports.includes('vendeur_list'));
  for (const r of ['item_sales', 'item_ranks', 'stock_report', 'vendeur_collections', 'profit_loss', 'balance_sheet', 'setup_needed']) assert(!reports.includes(r), r);
  const system = aiCalls[0].messages[0].content;
  assertStringIncludes(system, '<your_data>');
  assertStringIncludes(system, 'invoice_items: invoice_id uuid, line_no integer');
  assert(!/cost_usd/.test(/<your_data>([\s\S]*)<\/your_data>/.exec(system)![1]), 'no cost columns for a Shop Admin');
  assertStringIncludes(system, 'never costs or profit');
  assertStringIncludes(system, 'in the shop\'s time zone Africa/Kinshasa (UTC+01:00)');
});

Deno.test('data: the Admin runs a report; costs show for the Admin only', async () => {
  clientCalls.length = 0; aiCalls.length = 0;
  lookFor(['run_report', { report: 'item_sales', args: [{ name: 'p_from', value: '2026-12-01' }, { name: 'p_to', value: '2026-12-19' }, { name: 'p_shop', value: 'null' }] }]);
  ai('answer', 'Lipstick Red sold most: 40.');
  assertEquals((await (await call('tok-admin', { action: 'chat', message: 'what sells most this month?' })).json()).reply, 'Lipstick Red sold most: 40.');
  const looked = clientCalls.filter((x) => x.path.startsWith('/rest/v1/rpc/'));
  assertEquals(looked, [{ method: 'GET', path: '/rest/v1/rpc/item_sales?p_from=2026-12-01&p_to=2026-12-19' }]);
  assertEquals(toolOut(1)[0].result.items[0].profit_usd, 120);
  const reports = aiCalls[0].tools!.find((t) => t.function.name === 'run_report')!.function.parameters.properties.report.enum!;
  assert(reports.includes('profit_loss') && !reports.includes('setup_needed'));
  assertStringIncludes(/<your_data>([\s\S]*)<\/your_data>/.exec(aiCalls[0].messages[0].content)![1], 'cost_usd');
  // a Shop Admin: QuickSales keeps that report for the Admin, and nothing of cost or profit shows, at any depth
  lookFor(['run_report', { report: 'item_sales', args: [{ name: 'p_from', value: '2026-12-01' }, { name: 'p_to', value: '2026-12-19' }] }]);
  ai('answer', 'ok');
  await call('tok-shopadmin', { action: 'chat', message: 'what sells most?' });
  assertEquals(toolOut(1)[0].error, 'No report "item_sales"');
  assertEquals(data.hideFor('shopadmin', { items: [{ name: 'A', cost_usd: 1, lines: [{ unit_cost: 2, qty: 3 }] }], profit_usd: 9, n: 1 }), { items: [{ name: 'A', lines: [{ qty: 3 }] }], n: 1 });
  assertEquals(data.hideFor('admin', { profit_usd: 9 }), { profit_usd: 9 });
});

Deno.test('data: a look-up that is not allowed or goes wrong is told to the AI, never sent', async () => {
  clientCalls.length = 0; aiCalls.length = 0;
  lookFor(
    ['read_table', { table: 'product_costs', select: '*', filters: [], order: null, limit: null }],
    ['read_table', { table: 'invoices', select: 'no,items:invoice_items(cost_usd)', filters: [], order: null, limit: null }],
    ['read_table', { table: 'invoices', select: '*', filters: [{ column: 'select', op: 'eq', value: 'x' }], order: null, limit: null }],
    ['run_report', { report: 'vendeur_list', args: [{ name: 'p_evil', value: '1' }] }],
    ['run_report', { report: 'sales_report', args: [] }],
    ['delete_everything', {}],
  );
  ai('answer', 'I could not look that up.');
  await call('tok-shopadmin', { action: 'chat', message: 'show me costs' });
  assertEquals(toolOut(6).map((o) => o.error), [
    'No table "product_costs" to read', 'Costs and profit are shown to the Admin only', 'Bad column "select"',
    'vendeur_list takes p_shop, not "p_evil"', 'Choose the dates', 'No tool "delete_everything"',
  ]);
  // only the report that was allowed reached the client, and as a GET
  assertEquals(clientCalls.filter((x) => x.path.startsWith('/rest/v1/rpc/') || x.path.startsWith('/rest/v1/product_costs')), [{ method: 'GET', path: '/rest/v1/rpc/sales_report' }]);
});

Deno.test('data: the look-ups stop after a few rounds and the AI must answer', async () => {
  aiCalls.length = 0;
  for (let i = 0; i < assist.LOOKUPS.rounds; i++) lookFor(['read_table', { table: 'invoices', select: 'no', filters: [], order: 't.desc', limit: 5 }]);
  ai('answer', 'Here is what I found.');
  assertEquals((await (await call('tok-admin', { action: 'chat', message: 'dig deep' })).json()).reply, 'Here is what I found.');
  assertEquals(aiCalls.length, assist.LOOKUPS.rounds + 1);
  assertEquals(aiCalls.slice(0, -1).map((x) => x.tool_choice), Array(assist.LOOKUPS.rounds).fill('auto'));
  assertEquals(aiCalls.at(-1)!.tool_choice, 'none');
});

Deno.test('data: a login that ran out during a look-up asks to sign in again', async () => {
  lookFor(['read_table', { table: 'stock_arrivals', select: '*', filters: [], order: null, limit: null }]);
  const res = await call('tok-shopadmin', { action: 'chat', message: 'how many arrivals?' });
  assertEquals(res.status, 401);
  assertEquals((await res.json()).error, 'login');
  aiAnswers.length = 0;
});

Deno.test('a fix that still fails is not repeated: the chat offers to pass the fault on, and "yes" saves it', async () => {
  aiCalls.length = 0;
  const history = [
    { role: 'user', text: 'Shop return does not accept 0.5 kg of tomatoes' },
    { role: 'assistant', text: 'Tick "Sold by weight" on the item, then type 0.5 in New return.' },
  ];
  const offer = 'I checked: the item is sold by weight, and New return should take 0.5 kg. This looks like a fault in QuickSales. Shall I send this to the QuickSales team as a change request so they fix it?';
  ai('clarify', offer);
  const r1 = await (await call('tok-shopadmin', { action: 'chat', message: 'It is already ticked and I typed 0.5, still "Enter a quantity for at least one item"', history })).json();
  assertEquals(r1, { kind: 'clarify', lang: 'en', reply: offer, pending: ['It is already ticked and I typed 0.5, still "Enter a quantity for at least one item"'] });
  const system = aiCalls[0].messages[0].content;
  assertStringIncludes(system, 'do NOT give the same steps again');
  assertStringIncludes(system, 'Do not wait for them to ask for it');
  assertStringIncludes(system, 'If your previous message offered to pass a problem on and they agree');
  ai('change', 'Thanks, passed on.', { summary_en: 'Shop Admin → Returns → New return refuses 0.5 kg of an item sold by weight ("Enter a quantity for at least one item"). Accept decimal kg quantities.', summary_client: 'Returns: accept 0.5 kg' });
  const r2 = await (await call('tok-shopadmin', { action: 'chat', message: 'yes', pending: r1.pending, history: [...history, { role: 'user', text: r1.pending[0] }, { role: 'assistant', text: offer }] })).json();
  assertEquals(r2.kind, 'change');
  const saved = JSON.parse((await psql(`select json_build_object('summary', summary_en, 'original', original) from public.assist_requests where tag = '${r2.request.tag}'`)).stdout);
  assertStringIncludes(saved.summary, 'New return refuses 0.5 kg');
  assertEquals(saved.original, ['It is already ticked and I typed 0.5, still "Enter a quantity for at least one item"', 'yes']);
});

Deno.test('insights: restock and dead stock advice starts from item_insights, with room for a long list', async () => {
  aiCalls.length = 0; clientCalls.length = 0;
  lookFor(['run_report', { report: 'item_insights', args: [{ name: 'p_weeks', value: '8' }] }]);
  ai('answer', 'Restock Item 1.');
  await call('tok-shopadmin', { action: 'chat', message: 'what should I restock for next month, and what is dead stock?' });
  assertEquals(clientCalls.filter((x) => x.path.startsWith('/rest/v1/rpc/')), [{ method: 'GET', path: '/rest/v1/rpc/item_insights?p_weeks=8' }]);
  const [out] = toolOut(1);
  assertEquals(out.result.rows.length, 900);                 // ~40 000 characters: more than other look-ups may return
  const shopSystem = aiCalls[0].messages[0].content;
  assertStringIncludes(shopSystem, 'INSIGHTS AND DECISIONS');
  assertStringIncludes(shopSystem, 'Supplier bills and credit are kept by the Admin');
  assert(!shopSystem.includes('payables gives'), 'no supplier credit for a Shop Admin');
  aiCalls.length = 0;
  ai('answer', 'ok');
  await call('tok-admin', { action: 'chat', message: 'a supplier bill is due, should I reorder?' });
  assertStringIncludes(aiCalls[0].messages[0].content, 'payables gives each supplier\'s unpaid bills');
});

Deno.test('speech: the answer carries a short spoken summary', async () => {
  aiAnswers.push({ kind: 'answer', reply: 'Rice: 42 bags sold this month.\n- week 1: 10\n- week 2: 32', lang: 'en', spoken: 'Rice sold most this month, 42 bags. The details are on the screen.', summary_en: '', summary_client: '' });
  aiCalls.length = 0;
  const r = await (await call('tok-admin', { action: 'chat', message: 'what sold most?' })).json();
  assertEquals(r.spoken, 'Rice sold most this month, 42 bags. The details are on the screen.');
  assertStringIncludes(aiCalls[0].messages[0].content, 'Always write "spoken"');
  assertEquals((aiCalls[0].response_format as unknown as { json_schema: { schema: { required: string[] } } }).json_schema.schema.required.includes('spoken'), true);
});

Deno.test('speech: read aloud by Sarvam, counted per client per month, text only past the limit', async () => {
  await psql(`delete from public.assist_speech where subdomain = 'as-fn'`);
  Deno.env.set('ASSIST_SPEECH_MONTHLY', '2');
  ttsCalls.length = 0;
  const res = await call('tok-shopadmin', { action: 'speak', text: 'Rice sold most this month, 42 bags.', lang: 'en' });
  assertEquals(await res.json(), { audio: 'UklGRiQAAABXQVZF', type: 'audio/wav', used: 1, limit: 2 });
  assertEquals(ttsCalls[0], { key: 'sv-test', text: 'Rice sold most this month, 42 bags.', target_language_code: 'en-IN', model: 'bulbul:v4-flash', speech_sample_rate: 22050 });
  // Gujarati words are read in Gujarati; a model Sarvam does not know falls back to bulbul:v3
  ttsStatus.push(400);
  const gu = await (await call('tok-shopadmin', { action: 'speak', text: 'ચોખા સૌથી વધુ વેચાયા.', lang: 'en' })).json();
  assertEquals(gu.used, 2);
  assertEquals(ttsCalls.slice(1).map((x) => [x.model, x.target_language_code]), [['bulbul:v4-flash', 'gu-IN'], ['bulbul:v3', 'gu-IN']]);
  // the month's limit: text only, and Sarvam is not called
  const over = await call('tok-shopadmin', { action: 'speak', text: 'One more.' });
  assertEquals(over.status, 429);
  assertEquals(await over.json(), { error: 'speech_limit', used: 2, limit: 2 });
  assertEquals(ttsCalls.length, 3);
  // Sarvam failing (e.g. no credits) is not counted
  Deno.env.set('ASSIST_SPEECH_MONTHLY', '3');
  ttsStatus.push(402);
  const failed = await call('tok-shopadmin', { action: 'speak', text: 'Again.' });
  assertEquals(failed.status, 502);
  assertEquals((await failed.json()).error, 'tts');
  assertEquals((await psql(`select spoken from public.assist_speech where subdomain = 'as-fn'`)).stdout, '2');
  assertEquals((await call('tok-shopadmin', { action: 'speak', text: '  ' })).status, 400);
  Deno.env.delete('ASSIST_SPEECH_MONTHLY');
});

Deno.test('data: the shop\'s clock and the schema the AI is told', () => {
  assertEquals(assist.shopClock('Africa/Kinshasa', new Date('2026-12-31T23:30:00Z')), { zone: 'Africa/Kinshasa', day: '2027-01-01', offset: '+01:00' });
  assertEquals(assist.shopClock('Asia/Kolkata', new Date('2026-12-20T00:00:00Z')).offset, '+05:30');
  assertEquals(assist.shopClock('Not/AZone', new Date('2026-12-20T12:00:00Z')), { zone: 'UTC', day: '2026-12-20', offset: '+00:00' });
});

Deno.test('clean up', async () => {
  await psql(`delete from public.tenants where subdomain like 'as-fn%'`);
});
