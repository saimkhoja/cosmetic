// This computer's till registration for its shop: invoice numbers (SHOP-T1-000123) come from it, at the till and for
// sales to vendeurs from Vendeurs. Registered once with the server, then kept on the device.
import { rpc } from '../lib/supabase';
import { getDevice, setDevice, type Device } from './store';

// one registration at a time per shop, so a double start never makes two tills
const inflight = new Map<string, Promise<Device>>();
export function registerOnce(shopId: string, known: string | null): Promise<Device> {
  if (!inflight.has(shopId)) inflight.set(shopId, (async () => {
    try {
      const r = await rpc<{ id: string; code: string; last_seq: number; shop_code: string }>('register_device', { p_device: known });
      const d = { id: r.id, code: r.code, last_seq: r.last_seq, shop_code: r.shop_code, shop_id: shopId };
      await setDevice(d); return d;
    } finally { inflight.delete(shopId); }
  })());
  return inflight.get(shopId)!;
}
/** This computer's till for the shop: the one kept on it, or registered now (needs the connection). */
export async function deviceFor(shopId: string): Promise<Device> {
  return (await getDevice(shopId)) ?? registerOnce(shopId, null);
}
