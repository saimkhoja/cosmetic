// The phone's parts: the microphone (hold to talk) and push notifications.

import { toWav } from './wav';

/** The longest recording: Sarvam's quick speech to text takes up to 30 seconds. */
export const MAX_SECONDS = 28;
export const MIN_MS = 600;

/** The recording format this browser makes: Chrome and Android webm/opus, iPhone mp4/aac. */
export function pickMime(isSupported: (t: string) => boolean): string {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) if (isSupported(t)) return t;
  return '';
}

export interface Recording { stop: () => Promise<Blob | null>; cancel: () => void; /** loudness now, 0 to 1, for the waveform */ level: () => number }

/** Starts recording; stop() gives the audio as 16 kHz mono WAV, or null if it was too short. Stops by itself after MAX_SECONDS. */
export async function record(onAutoStop: () => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const mime = typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported ? pickMime((t) => MediaRecorder.isTypeSupported(t)) : '';
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  const started = Date.now();
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise<Blob>((ok) => { rec.onstop = () => ok(new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' })); });
  // the loudness, read by the waveform and the orb (never sent anywhere)
  let ctx: AudioContext | null = null, analyser: AnalyserNode | null = null;
  try {
    ctx = new AudioContext();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
  } catch { /* no level: the waveform rests */ }
  const buf = new Uint8Array(512);
  const level = () => {
    if (!analyser) return 0;
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += ((v - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / buf.length) * 4);
  };
  const release = () => { stream.getTracks().forEach((t) => t.stop()); void ctx?.close().catch(() => undefined); };
  const timer = setTimeout(onAutoStop, MAX_SECONDS * 1000);
  rec.start();
  return {
    async stop() {
      clearTimeout(timer);
      if (rec.state !== 'inactive') rec.stop();
      const blob = await done;
      release();
      if (Date.now() - started < MIN_MS || !blob.size) return null;
      // Sarvam takes WAV, not the phone's WebM; if this browser cannot convert, the original goes and the server says so
      try { return await toWav(blob); } catch (e) { console.warn('voice: could not convert to WAV', e); return blob; }
    },
    cancel() { clearTimeout(timer); if (rec.state !== 'inactive') rec.stop(); release(); },
    level,
  };
}

// ---- push ---------------------------------------------------------------------------------------------------------

export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

export type PushState = 'unsupported' | 'install-first' | 'ask' | 'on' | 'blocked';

export async function pushState(): Promise<PushState> {
  if (isIos() && !isStandalone()) return 'install-first';   // iPhone allows web push only from the Home Screen app
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await worker();
  return (await reg.pushManager.getSubscription()) && Notification.permission === 'granted' ? 'on' : 'ask';
}

/** Why turning notifications on failed, for the person and for us: a short code and the browser's own words. */
export class PushError extends Error { constructor(public code: 'worker' | 'key' | 'subscribe', detail: string) { super(`${code}: ${detail}`); } }

/** The app's service worker, registered if it is not yet; never waits forever (navigator.serviceWorker.ready would). */
export async function worker(timeoutMs = 10_000): Promise<ServiceWorkerRegistration> {
  const sw = navigator.serviceWorker;
  if (!await sw.getRegistration()) await sw.register('/sw.js').catch((e: Error) => { throw new PushError('worker', e.message); });
  let timer = 0;
  const late = new Promise<never>((_, no) => { timer = window.setTimeout(() => no(new PushError('worker', 'the service worker did not start')), timeoutMs); });
  try { return await Promise.race([sw.ready, late]); } finally { clearTimeout(timer); }
}

const sameBytes = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);

export function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const t = b64url.replace(/[^A-Za-z0-9\-_+/]/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Subscribes this phone with our push key; returns the subscription for the server, or null if notifications are not
 *  allowed. `ask`: ask for permission (only from a tap); otherwise only when it was already given. A subscription made
 *  with another key (the key was changed) is replaced. Throws a PushError saying what failed. */
export async function turnOnPush(vapidPublicKey: string, ask = true): Promise<PushSubscriptionJSON | null> {
  const allowed = ask ? await Notification.requestPermission() : Notification.permission;
  if (allowed !== 'granted') return null;
  let key: Uint8Array<ArrayBuffer>;
  try { key = keyBytes(vapidPublicKey); } catch (e) { throw new PushError('key', (e as Error).message); }
  if (key.length !== 65 || key[0] !== 4) throw new PushError('key', `the push key is ${key.length} bytes, not 65`);
  const reg = await worker();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameBytes(sub.options?.applicationServerKey, key)) { await sub.unsubscribe().catch(() => false); sub = null; }
  if (!sub) {
    try { sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); }
    catch (e) { throw new PushError('subscribe', `${(e as Error).name}: ${(e as Error).message}`); }
  }
  return sub.toJSON();
}

export async function currentPushEndpoint(): Promise<string | null> {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription())?.endpoint ?? null;
}
