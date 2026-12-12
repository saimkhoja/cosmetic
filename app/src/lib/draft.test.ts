// Unsaved goods in and deliveries kept on the device.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { anyQty, clearDraft, hasDraft, loadDraft, saveDraft } from './draft';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });

describe('drafts', () => {
  beforeEach(() => store.clear());
  it('keeps a draft per user and kind until cleared', () => {
    saveDraft('goods-in', 'u1', { ref: 'INV-1' });
    expect(loadDraft<{ ref: string }>('goods-in', 'u1')?.v.ref).toBe('INV-1');
    expect(hasDraft('goods-in', 'u2')).toBe(false);
    expect(hasDraft('delivery', 'u1')).toBe(false);
    clearDraft('goods-in', 'u1');
    expect(hasDraft('goods-in', 'u1')).toBe(false);
  });
  it('forgets a draft after 7 days, and keeps nothing without a user', () => {
    store.set('qs-draft:delivery:u1', JSON.stringify({ at: Date.now() - 8 * 864e5, v: {} }));
    expect(loadDraft('delivery', 'u1')).toBeNull();
    saveDraft('delivery', undefined, {});
    expect(store.size).toBe(0);
  });
  it('a damaged draft is ignored', () => {
    store.set('qs-draft:goods-in:u1', '{not json');
    expect(loadDraft('goods-in', 'u1')).toBeNull();
  });
  it('anyQty: something typed', () => {
    expect(anyQty({ a: { n: '' } })).toBe(false);
    expect(anyQty({ a: { n: '' }, b: { n: '0.5' } })).toBe(true);
  });
});
