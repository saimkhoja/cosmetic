import { createClient } from '@supabase/supabase-js';
import { connection } from './tenant';
import { TOKEN_REFUSED } from './clock';

// main.tsx has already decided which client's database this is (the build's own project, or the one
// the control project gave for this address) before this file is loaded.
const conn = connection();
const url = conn?.url, key = conn?.key;
export const configured = !!(url && key);
// A request the server refuses because the login token expired ("JWT expired": the token was not renewed in time,
// for example after the computer slept, or the device clock is wrong) gets a fresh token and is sent once more, so
// the person sees the result instead of the error. One renewal serves every request refused at the same moment.
let renewing: Promise<string | null> | null = null;
const freshToken = () => (renewing ??= supabase.auth.refreshSession()
  .then(({ data }) => data.session?.access_token ?? null, () => null)
  .finally(() => { setTimeout(() => { renewing = null; }, 2000); }));
async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init);
  const where = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (res.status !== 401 || !/\/(rest|functions)\/v1\//.test(where)) return res;
  let body = '';
  try { body = await res.clone().text(); } catch { return res; }
  if (!TOKEN_REFUSED.test(body)) return res;
  const token = await freshToken();
  if (!token) return res;
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set('Authorization', `Bearer ${token}`);
  return fetch(input, { ...init, headers });
}
export const supabase = createClient(url || 'http://localhost:54321', key || 'missing-anon-key', {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'sim-auth' },
  global: { fetch: apiFetch },
});
export const LOGIN_DOMAIN = 'users.sim.local';
export const emailFor = (username: string) => `${username.trim().toLowerCase()}@${LOGIN_DOMAIN}`;

/** Calls a database function and throws its readable message on failure. */
export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(cleanError(error.message));
  return data as T;
}
export async function invoke<T = unknown>(fn: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(fn, { body });
  if (error) {
    // the request never got a readable answer: offline, or the function is missing or blocked
    if (error.name === 'FunctionsFetchError' || error.name === 'FunctionsRelayError') {
      if (!navigator.onLine) throw new Error('No connection to the server. Try again when the internet is back.');
      throw new Error(`The server function "${fn}" could not be reached. In Supabase, check under Edge Functions that "${fn}" is deployed with exactly that name and that "Verify JWT" is off for it. If you set the SIM_ALLOWED_ORIGIN secret, it must be this site's address (${location.origin}). Opening ${url ?? ''}/functions/v1/${fn} in the browser should show "Method not allowed".`);
    }
    let msg = error.message;
    try { const j = await (error as { context?: Response }).context?.json(); if (j?.error) msg = j.error; else if (j?.message) msg = `${fn}: ${j.message}`; } catch { /* keep message */ }
    throw new Error(msg);
  }
  return data as T;
}
export const cleanError = (m: string) => (/Failed to fetch|NetworkError|Load failed/i.test(m) ? 'No connection to the server. Try again when the internet is back.' : m);
/** Throws on a query error; returns rows. */
export function rows<T>(r: { data: T[] | null; error: { message: string } | null }): T[] {
  if (r.error) throw new Error(cleanError(r.error.message));
  return r.data ?? [];
}
