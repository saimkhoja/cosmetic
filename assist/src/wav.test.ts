import { describe, expect, it } from 'vitest';
import { encodeWav } from './wav';

describe('encodeWav', () => {
  it('writes a 16 kHz mono 16-bit PCM WAV that Sarvam accepts', async () => {
    const blob = encodeWav(new Float32Array([0, 1, -1, 0.5, 2]));
    expect(blob.type).toBe('audio/wav');
    const v = new DataView(await blob.arrayBuffer());
    const str = (at: number, n: number) => String.fromCharCode(...Array.from({ length: n }, (_, i) => v.getUint8(at + i)));
    expect(str(0, 4)).toBe('RIFF');
    expect(str(8, 4)).toBe('WAVE');
    expect(str(12, 4)).toBe('fmt ');
    expect(v.getUint16(20, true)).toBe(1);        // PCM
    expect(v.getUint16(22, true)).toBe(1);        // mono
    expect(v.getUint32(24, true)).toBe(16000);    // sample rate
    expect(v.getUint16(34, true)).toBe(16);       // bits
    expect(str(36, 4)).toBe('data');
    expect(v.getUint32(40, true)).toBe(10);
    expect(v.getUint32(4, true)).toBe(46);
    expect([0, 1, 2, 3, 4].map((i) => v.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 16383, 32767]);
  });

  it('a full-length note stays well under the server\'s 3 MB limit', () => {
    expect(encodeWav(new Float32Array(28 * 16000)).size).toBeLessThan(1_000_000);
  });
});
