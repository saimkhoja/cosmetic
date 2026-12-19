// Web push without a library: the message is encrypted for the phone (RFC 8291, aes128gcm) and the request is signed
// with our VAPID key (RFC 8292), using only WebCrypto. Phones get it from their own push service (Google, Apple,
// Mozilla, Microsoft); a 404 or 410 from it means the phone unsubscribed.

const enc = new TextEncoder();
/** Bytes WebCrypto accepts (backed by a plain ArrayBuffer). */
type Bytes = Uint8Array<ArrayBuffer>;

export const b64u = {
  encode(buf: ArrayBuffer | Uint8Array): string {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (const x of b) s += String.fromCharCode(x);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(s: string): Bytes {
    const t = s.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  },
};

const concat = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

/** The push services we send to. A subscription naming any other host is refused when it is saved. */
export const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/];
export function pushEndpointOk(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((r) => r.test(u.hostname));
  } catch { return false; }
}

export interface Subscription { endpoint: string; p256dh: string; auth: string }
export interface Vapid { publicKey: string; privateKey: string; subject: string }

/** A key as pasted into the secrets: spaces, line breaks and quotes around it are dropped. */
export const cleanKey = (s: string | undefined) => (s ?? '').replace(/["'\s]/g, '');

/** What is wrong with a VAPID key pair ('' when nothing): the public key is 65 bytes starting 0x04, the private 32. */
export function vapidProblem(publicKey: string, privateKey?: string): string {
  try {
    const pub = b64u.decode(publicKey);
    if (pub.length !== 65 || pub[0] !== 4) return 'VAPID_PUBLIC_KEY is not a public key (paste the "Public Key" line of npx web-push generate-vapid-keys)';
  } catch { return 'VAPID_PUBLIC_KEY is not base64url text'; }
  if (privateKey === undefined) return '';
  try {
    if (b64u.decode(privateKey).length !== 32) return 'VAPID_PRIVATE_KEY is not a private key (paste the "Private Key" line)';
  } catch { return 'VAPID_PRIVATE_KEY is not base64url text'; }
  return '';
}

/** The push key pair from the secrets, cleaned; null (with the reason in the logs) when it is missing or wrong. */
export function vapidFrom(get: (name: string) => string | undefined): Vapid | null {
  const v = { publicKey: cleanKey(get('VAPID_PUBLIC_KEY')), privateKey: cleanKey(get('VAPID_PRIVATE_KEY')), subject: (get('VAPID_SUBJECT') ?? '').trim() || 'mailto:hello@getquicksales.com' };
  if (!v.publicKey || !v.privateKey) { console.warn('VAPID keys not set: no notifications'); return null; }
  const problem = vapidProblem(v.publicKey, v.privateKey);
  if (problem) { console.error(problem); return null; }
  return v;
}

/** Encrypts a payload for one subscription: the request body, as RFC 8291 says. `salt` and `local` only for tests. */
export async function encrypt(sub: Subscription, payload: Uint8Array, opts: { salt?: Bytes; local?: CryptoKeyPair } = {}) {
  const uaPublic = b64u.decode(sub.p256dh), authSecret = b64u.decode(sub.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('bad subscription keys');
  const local = opts.local ?? await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  // IKM = HKDF(auth_secret, ecdh, "WebPush: info" 0 ua_public as_public, 32)
  const prkKey = await hmac(authSecret, ecdh);
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const rs = 4096;
  const header = concat(salt, new Uint8Array([rs >>> 24, (rs >>> 16) & 255, (rs >>> 8) & 255, rs & 255, asPublic.length]), asPublic);
  return concat(header, cipher);
}

/** The VAPID Authorization header for a push service (its origin is the token's audience). */
export async function vapidAuth(endpoint: string, v: Vapid, now = Math.floor(Date.now() / 1000)) {
  const pub = b64u.decode(v.publicKey);
  if (pub.length !== 65) throw new Error('VAPID_PUBLIC_KEY must be an uncompressed P-256 key (65 bytes, base64url)');
  const jwk = { kty: 'EC', crv: 'P-256', d: v.privateKey, x: b64u.encode(pub.slice(1, 33)), y: b64u.encode(pub.slice(33, 65)), ext: true };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o: unknown) => b64u.encode(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: now + 12 * 3600, sub: v.subject })}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64u.encode(sig)}, k=${v.publicKey}`;
}

/** Sends one notification. Returns 'ok', 'gone' (unsubscribed: forget it) or 'failed'. */
export async function sendPush(sub: Subscription, message: unknown, v: Vapid): Promise<'ok' | 'gone' | 'failed'> {
  if (!pushEndpointOk(sub.endpoint)) return 'gone';
  try {
    const body = await encrypt(sub, enc.encode(JSON.stringify(message)));
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: { Authorization: await vapidAuth(sub.endpoint, v), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '604800', Urgency: 'normal' },
      body,
    });
    if (res.status === 404 || res.status === 410) return 'gone';
    if (!res.ok) { console.error(`push to ${new URL(sub.endpoint).host} failed: HTTP ${res.status} ${await res.text()}`); return 'failed'; }
    return 'ok';
  } catch (e) {
    console.error('push failed:', (e as Error).message);
    return 'failed';
  }
}
