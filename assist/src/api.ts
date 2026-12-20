// Talking to QuickSales: the control project (which database is this shop's, and the assist function) and the
// client's own database (only to sign in).
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Reply } from './chat';

const CONTROL_URL = (import.meta.env.VITE_CONTROL_URL as string | undefined ?? '').replace(/\/+$/, '');
const CONTROL_KEY = import.meta.env.VITE_CONTROL_ANON_KEY as string | undefined ?? '';
export const configured = !!(CONTROL_URL && CONTROL_KEY);

export interface Tenant { subdomain: string; name: string; url: string; key: string }
export interface Hello { business: string; name: string; role: 'admin' | 'shopadmin'; shop: string | null; used: number; limit: number; vapid_public_key: string | null }

export class ApiError extends Error { constructor(public code: string) { super(code); } }

/** "sapcongo", "sapcongo.getquicksales.com" or "https://sapcongo.getquicksales.com/till" → "sapcongo". */
export function shopAddress(input: string): string | null {
  const s = input.trim().toLowerCase().replace(/^https?:\/\//, '').split(/[/?#]/)[0];
  const label = s.split('.')[0];
  return /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(label) && !label.includes('--') ? label : null;
}

export const emailFor = (username: string) => `${username.trim().toLowerCase()}@users.sim.local`;

export async function findTenant(subdomain: string): Promise<Tenant> {
  let res: Response;
  try {
    res = await fetch(`${CONTROL_URL}/rest/v1/rpc/tenant_config`, {
      method: 'POST', headers: { apikey: CONTROL_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_subdomain: subdomain }),
    });
  } catch { throw new ApiError('offline'); }
  const r = await res.json().catch(() => null) as { name: string; url: string; anon_key: string; status: string } | null;
  if (!res.ok) throw new ApiError('server');
  if (!r) throw new ApiError('tenant');
  if (r.status !== 'active') throw new ApiError('suspended');
  return { subdomain, name: r.name, url: r.url.replace(/\/+$/, ''), key: r.anon_key };
}

const clients = new Map<string, SupabaseClient>();
export function clientFor(t: Tenant): SupabaseClient {
  let c = clients.get(t.subdomain);
  if (!c) {
    c = createClient(t.url, t.key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: `qs.assist.auth.${t.subdomain}` } });
    clients.set(t.subdomain, c);
  }
  return c;
}

export async function signIn(t: Tenant, username: string, password: string) {
  const { error } = await clientFor(t).auth.signInWithPassword({ email: emailFor(username), password });
  if (error) throw new ApiError(/fetch|network/i.test(error.message) ? 'offline' : 'login');
}

/** One call to the assist function, with this phone's login to the shop's own database. */
async function assist<T>(t: Tenant, body: Record<string, unknown> | FormData): Promise<T> {
  const { data } = await clientFor(t).auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError('login');
  const form = body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`${CONTROL_URL}/functions/v1/assist`, {
      method: 'POST',
      headers: { apikey: CONTROL_KEY, Authorization: `Bearer ${token}`, 'x-tenant': t.subdomain, ...(form ? {} : { 'Content-Type': 'application/json' }) },
      body: form ? body : JSON.stringify(body),
    });
  } catch { throw new ApiError('offline'); }
  const out = await res.json().catch(() => null) as (T & { error?: string }) | null;
  if (!res.ok || !out) throw new ApiError(out?.error ?? 'server');
  return out;
}

export const hello = (t: Tenant) => assist<Hello>(t, { action: 'hello' });
export const chat = (t: Tenant, message: string, history: unknown[], pending: string[]) => assist<Reply>(t, { action: 'chat', message, history, pending });
export function transcribe(t: Tenant, audio: Blob) {
  const f = new FormData();
  f.set('action', 'transcribe');
  const ext = audio.type.includes('mp4') ? 'm4a' : audio.type.includes('ogg') ? 'ogg' : audio.type.includes('wav') ? 'wav' : 'webm';
  f.set('file', new File([audio], `speech.${ext}`, { type: audio.type || 'audio/webm' }));
  return assist<{ text: string; lang: 'gu' | 'en' }>(t, f);
}
/** A short answer read aloud: a base64 WAV, counted against the client's spoken answers this month. */
export const speak = (t: Tenant, text: string, lang?: string) => assist<{ audio: string; type: string; used: number; limit: number }>(t, { action: 'speak', text, lang });
/** Saves this phone for "it's live" notifications. `test`: the server sends a first notification at once and says how it went. */
export const subscribe = (t: Tenant, subscription: PushSubscriptionJSON, lang: string, test = false) =>
  assist<{ ok: true; test?: 'ok' | 'failed' | 'gone' }>(t, { action: 'subscribe', subscription, lang, test });
export const unsubscribe = (t: Tenant, endpoint: string) => assist<{ ok: true }>(t, { action: 'unsubscribe', endpoint });
