// Voice notes go to Sarvam as 16 kHz mono WAV: phones record WebM/Opus (Android) or MP4/AAC (iPhone), and Sarvam
// refuses WebM. The browser decodes its own recording and writes it out again as plain 16-bit PCM.

export const WAV_RATE = 16_000;

/** A WAV file (PCM, 16-bit, mono) of the samples, each from -1 to 1. */
export function encodeWav(samples: Float32Array, rate = WAV_RATE): Blob {
  const data = samples.length * 2;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); v.setUint32(4, 36 + data, true); text(8, 'WAVE');
  text(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  text(36, 'data'); v.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

type Offline = typeof OfflineAudioContext;

/** The recording as 16 kHz mono WAV. Throws if this browser cannot decode its own recording. */
export async function toWav(recording: Blob): Promise<Blob> {
  const Ctx: Offline | undefined = globalThis.OfflineAudioContext
    ?? (globalThis as unknown as { webkitOfflineAudioContext?: Offline }).webkitOfflineAudioContext;
  if (!Ctx) throw new Error('no OfflineAudioContext');
  const decoded = await new Ctx(1, 1, 44_100).decodeAudioData(await recording.arrayBuffer());
  const length = Math.max(1, Math.ceil(decoded.duration * WAV_RATE));
  const ctx = new Ctx(1, length, WAV_RATE);   // one channel: the source is mixed down while it is resampled
  const src = ctx.createBufferSource();
  src.buffer = decoded;
  src.connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  return encodeWav(out.getChannelData(0), WAV_RATE);
}
