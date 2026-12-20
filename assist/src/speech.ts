// Answers read aloud. The phone keeps the sound of each answer (Cache Storage), so playing it again costs nothing and
// is not counted; one audio element is used throughout, unlocked by the first touch, so iPhones let it play an answer
// that arrives after a question asked by voice.

const CACHE = 'assist-speech-v1';
const KEEP = 60;
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';

let el: HTMLAudioElement | null = null;
let unlocked = false;
const audio = () => (el ??= new Audio());

/** From a touch: lets this page play sound later without another touch (iPhone). */
export function unlockAudio() {
  if (unlocked || typeof Audio === 'undefined') return;
  const a = audio();
  a.src = SILENT;
  a.play().then(() => { unlocked = true; }, () => undefined);
}

export function base64ToBlob(b64: string, type = 'audio/wav'): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

const keyOf = (id: string) => `/__speech/${encodeURIComponent(id)}`;

export async function kept(id: string): Promise<Blob | null> {
  try { const r = await (await caches.open(CACHE)).match(keyOf(id)); return r ? await r.blob() : null; } catch { return null; }
}

export async function keep(id: string, blob: Blob) {
  try {
    const c = await caches.open(CACHE);
    await c.put(keyOf(id), new Response(blob, { headers: { 'Content-Type': blob.type || 'audio/wav' } }));
    const all = await c.keys();
    for (const old of all.slice(0, Math.max(0, all.length - KEEP))) await c.delete(old);   // oldest first
  } catch { /* no cache: it is fetched again next time */ }
}

let current: string | null = null;
/** Plays a sound; calls onEnd when it ends or is stopped. Returns stop. */
export function play(blob: Blob, onEnd: () => void): () => void {
  const a = audio();
  if (current) URL.revokeObjectURL(current);
  current = URL.createObjectURL(blob);
  let done = false;
  const end = () => { if (!done) { done = true; a.onended = null; a.onerror = null; onEnd(); } };
  a.onended = end; a.onerror = end;
  a.src = current;
  a.play().catch(end);
  return () => { a.pause(); end(); };
}
