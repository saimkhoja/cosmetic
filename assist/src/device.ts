// The phone's parts: the microphone (hold to talk) and push notifications.

/** The longest recording: Sarvam's quick speech to text takes up to 30 seconds. */
export const MAX_SECONDS = 28;
export const MIN_MS = 600;

/** The recording format this browser makes: Chrome and Android webm/opus, iPhone mp4/aac. */
export function pickMime(isSupported: (t: string) => boolean): string {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) if (isSupported(t)) return t;
  return '';
}

export interface Recording { stop: () => Promise<Blob | null>; cancel: () => void }

/** Starts recording; stop() gives the audio, or null if it was too short. Stops by itself after MAX_SECONDS. */
export async function record(onAutoStop: () => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const mime = typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported ? pickMime((t) => MediaRecorder.isTypeSupported(t)) : '';
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  const started = Date.now();
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise<Blob>((ok) => { rec.onstop = () => ok(new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' })); });
  const release = () => stream.getTracks().forEach((t) => t.stop());
  const timer = setTimeout(onAutoStop, MAX_SECONDS * 1000);
  rec.start();
  return {
    async stop() {
      clearTimeout(timer);
      if (rec.state !== 'inactive') rec.stop();
      const blob = await done;
      release();
      return Date.now() - started < MIN_MS || !blob.size ? null : blob;
    },
    cancel() { clearTimeout(timer); if (rec.state !== 'inactive') rec.stop(); release(); },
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
  const reg = await navigator.serviceWorker.ready;
  return (await reg.pushManager.getSubscription()) && Notification.permission === 'granted' ? 'on' : 'ask';
}

export function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const t = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Asks for permission (from a tap) and subscribes; returns the subscription for the server, or null if refused. */
export async function turnOnPush(vapidPublicKey: string): Promise<PushSubscriptionJSON | null> {
  if (await Notification.requestPermission() !== 'granted') return null;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription() ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapidPublicKey) });
  return sub.toJSON();
}

export async function currentPushEndpoint(): Promise<string | null> {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription())?.endpoint ?? null;
}
