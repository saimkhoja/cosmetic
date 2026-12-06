// The sale being rung up and the parked sales cannot disappear: the sale on the till is kept on the device with every
// change (a refresh, a hard refresh, a crash or a new version of the app brings it back), and every open, parked,
// finished or cleared sale is sent to the server (migration 77), so the Shop Admin and the Admin see the sales left
// open and the ones cleared without being sold, and a till operator gets their open sales back on another device.
// Offline, what is to be sent waits on the device (only the latest state of each sale) and goes when the connection is back.
import { kvGet, kvSet, kvDel } from './store';
import { rpc } from '../lib/supabase';
import type { CartLine, Disc } from '../lib/units';

/** The sale on the till, as kept on the device for its till operator. */
export interface OpenSale { id: string; t: string; customer: string; lines: CartLine[]; dp: Disc; tok?: string | null }
export const getOpenSale = (shopId: string, userId: string) => kvGet<OpenSale>(`open:${shopId}:${userId}`);
export const setOpenSale = (shopId: string, userId: string, s: OpenSale) => kvSet(`open:${shopId}:${userId}`, s);
export const delOpenSale = (shopId: string, userId: string) => kvDel(`open:${shopId}:${userId}`);

/** A line as sent: what the till needs to put it back, and what the Shop Admin reads. */
export interface SyncLine extends CartLine { name: string; unit: string; price: number; line: number }
/** A sale's latest state for the server. done: sold (or sent for approval), the server forgets it. */
export interface OpenSync {
  id: string; status: 'open' | 'parked' | 'done' | 'cleared'; t: string; customer: string; lines: SyncLine[]; disc: Disc; tok?: string | null;
  total: number; items: number; device_id?: string | null; reason?: string; v?: number;
}
/** A sale from the server, to put back on the till or in Parked. */
export interface ServerSale { id: string; status: 'open' | 'parked'; customer: string; lines: SyncLine[]; disc: Disc | null; tok: string | null; total: number; items: number; started_at: string; user_name: string; mine: boolean }

const KEY = 'osq';
type Queue = Record<string, OpenSync>;
// one change of the queue at a time, so two quick changes do not overwrite each other
let chain: Promise<unknown> = Promise.resolve();
const change = <T,>(f: (q: Queue) => T): Promise<T> => {
  const p = chain.then(async () => { const q = (await kvGet<Queue>(KEY)) ?? {}; const r = f(q); await kvSet(KEY, q); return r; });
  chain = p.catch(() => undefined);
  return p;
};
let seq = 0;
/** Keeps the latest state of a sale to send, and sends it shortly (a burst of changes goes once). */
export function queueOpen(e: OpenSync, ms = 1200) {
  const v = Date.now() * 1000 + (seq++ % 1000);
  dirty = true;
  void change((q) => { q[e.id] = { ...e, v }; }).then(() => schedule(ms));
}
let timer: ReturnType<typeof setTimeout> | undefined, flushing: Promise<void> | null = null, dirty = false;
/** false once the server answered that it has no such function (migration 77 not run): the device keeps the sale only. */
let serverHasIt = true;
const schedule = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void flushOpen(), ms); };
/** Sends what waits. Safe to call at any time; offline it waits for the next call. */
export function flushOpen(): Promise<void> {
  if (!serverHasIt || (typeof navigator !== 'undefined' && !navigator.onLine)) return Promise.resolve();
  if (flushing) return flushing;
  flushing = (async () => {
    dirty = false;
    await chain;
    const q = (await kvGet<Queue>(KEY)) ?? {}, list = Object.values(q);
    if (!list.length) return;
    try {
      const r = await rpc<{ closed?: string[] }>('open_sales_sync', { p: list });
      // sales the Shop Admin or the Admin closed meanwhile: the till drops them from Parked
      if (r?.closed?.length) dispatchEvent(new CustomEvent('sim-open-closed', { detail: r.closed }));
      // what changed again while it was sent stays, to go next time
      await change((n) => { for (const e of list) if (n[e.id]?.v === e.v) delete n[e.id]; });
    } catch (err) {
      if (/could not find the function|does not exist/i.test((err as Error).message)) { serverHasIt = false; await change((n) => { for (const k of Object.keys(n)) delete n[k]; }); }
      else schedule(30_000);
    }
  // what was queued while this was on its way goes next
  })().finally(() => { flushing = null; if (dirty) schedule(300); });
  return flushing;
}
/** How many sales wait to be sent (for tests and the status line). */
export const openWaiting = async () => Object.keys((await kvGet<Queue>(KEY)) ?? {}).length;
/** The sales this till operator left open and the ones parked on this till, from the server; empty when it cannot say. */
export async function serverOpenSales(deviceId: string | null): Promise<ServerSale[]> {
  if (!serverHasIt || !navigator.onLine) return [];
  try { return await rpc<ServerSale[]>('open_sales_mine', { p_device: deviceId }); }
  catch (err) { if (/could not find the function|does not exist/i.test((err as Error).message)) serverHasIt = false; return []; }
}
if (typeof window !== 'undefined') addEventListener('online', () => void flushOpen());
