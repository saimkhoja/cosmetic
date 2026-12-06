import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: unknown[][] = [];
let answer: () => unknown = () => ({ n: 1, closed: [] });
vi.mock('../lib/supabase', () => ({ rpc: vi.fn(async (_fn: string, a: { p: unknown[] }) => { calls.push(a.p); return answer(); }) }));
Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
const events: string[][] = [];
(globalThis as unknown as { dispatchEvent: (e: Event) => boolean }).dispatchEvent = (e: Event) => { events.push((e as CustomEvent<string[]>).detail); return true; };

const { queueOpen, flushOpen, openWaiting, getOpenSale, setOpenSale, delOpenSale } = await import('./opensales');
const sale = (id: string, status: 'open' | 'parked' | 'done' | 'cleared', qty = 1) => ({ id, status, t: '2026-12-06T10:00:00Z', customer: 'C', disc: 0, total: 100 * qty, items: qty,
  lines: [{ pid: 'p', ui: 0, qty, name: 'Item', unit: 'pcs', price: 100, line: 100 * qty }] });
const settle = () => new Promise((r) => setTimeout(r, 20));

describe('sales not finished', () => {
  beforeEach(async () => { calls.length = 0; events.length = 0; answer = () => ({ n: 1, closed: [] }); await flushOpen(); calls.length = 0; });
  it('keeps the sale on the till for its till operator', async () => {
    await setOpenSale('s', 'u', { id: 'a', t: 't', customer: 'C', lines: [{ pid: 'p', ui: 0, qty: 2 }], dp: 0 });
    expect((await getOpenSale('s', 'u'))?.lines[0].qty).toBe(2);
    expect(await getOpenSale('s', 'other')).toBeUndefined();
    await delOpenSale('s', 'u');
    expect(await getOpenSale('s', 'u')).toBeUndefined();
  });
  it('sends only the latest state of each sale', async () => {
    queueOpen(sale('x', 'open', 1), 10_000); queueOpen(sale('x', 'open', 3), 10_000); queueOpen(sale('y', 'parked'), 10_000);
    await settle(); await flushOpen();
    expect(calls).toHaveLength(1);
    const sent = calls[0] as { id: string; items: number }[];
    expect(sent.map((s) => s.id).sort()).toEqual(['x', 'y']);
    expect(sent.find((s) => s.id === 'x')!.items).toBe(3);
    expect(await openWaiting()).toBe(0);
  });
  it('keeps what could not be sent, and tells the till about sales closed meanwhile', async () => {
    answer = () => { throw new Error('Failed to fetch'); };
    queueOpen(sale('z', 'cleared'), 10_000); await settle(); await flushOpen();
    expect(await openWaiting()).toBe(1);
    answer = () => ({ n: 0, closed: ['z'] });
    await flushOpen();
    expect(await openWaiting()).toBe(0);
    expect(events).toEqual([['z']]);
  });
});
