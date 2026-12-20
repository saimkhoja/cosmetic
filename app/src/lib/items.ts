// Item form validation; the same rules run again on the server (app.product_fields).
import { fUSD } from './format';

export interface ItemInput {
  name: string; category: string; is_bundle: boolean;
  carton_cost: number; per_carton: number; pc: number; half: number; dzn: number; ctn: number;
  set_cost: number; set_price: number; pcs: number; piece: number;
  /** Optional net cost of one carton (or one set). When given it is the item's cost; empty (NaN or left out), the gross cost counts. */
  net_cost?: number;
}
/** Whether a net cost was given (an empty box reads as NaN). */
export const hasNet = (n: number | null | undefined): n is number => typeof n === 'number' && !isNaN(n);
/** The cost that counts for one carton (or set): the net cost if given, else the gross cost. */
export const costThatCounts = (gross: number, net?: number | null) => (hasNet(net) ? net : gross);
export function itemProblem(o: ItemInput): string | null {
  if (!o.name.trim()) return 'Enter the item name';
  if (!o.category.trim()) return 'Choose the category';
  if (hasNet(o.net_cost) && o.net_cost < 0) return 'The net cost cannot be negative';
  if (o.is_bundle) {
    if (!(o.set_cost >= 0) || !(o.set_price > 0)) return 'Enter the cost and selling price of one set';
    if (!(o.pcs > 1) || o.pcs % 1 || !(o.piece > 0)) return 'For a mixed set, enter the pieces per set and the last price for one piece';
    return null;
  }
  if (!(o.carton_cost >= 0)) return 'Enter the cost of one carton';
  if (!(o.per_carton >= 1) || o.per_carton % 1) return 'Enter how many pcs are in one carton (1 or more)';
  // one pc per carton: the carton price is the price per pc, as on the server
  const pc = o.pc || (o.per_carton === 1 ? o.ctn || 0 : 0);
  if (pc < 0 || (o.dzn || 0) < 0 || (o.half || 0) < 0 || (o.ctn || 0) < 0) return 'Prices cannot be negative';
  // a carton of 12 (or 6) is the dozen (or half dozen): that price is the carton price, as on the server
  const dzn = o.per_carton === 12 ? 0 : o.dzn || 0, half = o.per_carton === 6 ? 0 : o.half || 0;
  const ctn = o.per_carton === 1 ? 0 : o.ctn || (o.per_carton === 12 ? o.dzn || 0 : o.per_carton === 6 ? o.half || 0 : 0);
  if (!pc && !half && !dzn && !ctn) return 'Enter at least one selling price: per pc, half dozen, dozen or carton';
  return null;
}
/** Selling prices set below the cost: allowed (an item can be sold at a loss), but flagged in red. One line each. */
export function itemBelowCost(o: ItemInput): string[] {
  const out: string[] = [];
  if (o.is_bundle) {
    const c = costThatCounts(o.set_cost, o.net_cost);
    if (o.set_price > 0 && c >= 0 && o.set_price < c - 1e-9) out.push(`Price per set is below the cost of one set (${fUSD(c)})`);
    return out;
  }
  if (!(o.carton_cost >= 0) || !(o.per_carton >= 1)) return out;
  const pc = o.pc || (o.per_carton === 1 ? o.ctn || 0 : 0);
  const eff = costThatCounts(o.carton_cost, o.net_cost), cpc = eff / o.per_carton, dzn = o.per_carton === 12 ? 0 : o.dzn || 0, half = o.per_carton === 6 ? 0 : o.half || 0;
  const ctn = o.per_carton === 1 ? 0 : o.ctn || (o.per_carton === 12 ? o.dzn || 0 : o.per_carton === 6 ? o.half || 0 : 0);
  if (pc > 0 && pc < cpc - 1e-9) out.push(`Price per pc is below the cost of one pc (${fUSD(cpc)})`);
  if (half > 0 && half < cpc * 6 - 1e-9) out.push(`Price per half dozen is below the cost of 6 pcs (${fUSD(cpc * 6)})`);
  if (dzn > 0 && dzn < cpc * 12 - 1e-9) out.push(`Price per dozen is below the cost of 12 pcs (${fUSD(cpc * 12)})`);
  if (ctn > 0 && ctn < eff - 1e-9) out.push(`Price per carton is below the carton cost (${fUSD(eff)})`);
  return out;
}
const CATICON: Record<string, string> = { all: 'grid', skin: 'lotion', hair: 'comb', make: 'lipstick', lip: 'lipstick', frag: 'perfume', perf: 'perfume', bath: 'soap', soap: 'soap', body: 'soap', acc: 'mirror', brush: 'mirror', school: 'doc', station: 'doc', gift: 'gift' };
/** Icon for a category the Admin named: matched on the first word. */
export const catIcon = (c: string) => { const k = c.toLowerCase(); const hit = Object.keys(CATICON).find((x) => k.startsWith(x) || k.includes(' ' + x)); return hit ? CATICON[hit] : 'box'; };
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Expense types in Store upkeep. Each has its own ledger (app.upkeep_acc on the server); Other goes to Other expenses. */
export const UPCATS = ['Rent', 'Electricity & fuel', 'Security', 'Salaries', 'Local staff salary', 'Overtime', 'Journalier (labour)', 'Transport', 'Local transport',
  'Moto expense', 'Maintenance', 'Stationery', 'Food expense', 'Taxes & licences', 'Miscellaneous expense', 'Other'];
/** The most barcodes one item can have (the database allows the same, in app.barcode_list). */
export const MAX_BARCODES = 60;
/** An item's barcodes: all of them, or the single one an older database keeps. */
export const barcodesOf = (p: { barcode?: string | null; barcodes?: string[] | null }) => (p.barcodes?.length ? p.barcodes : p.barcode ? [p.barcode] : []);
/** Barcodes as typed or imported: separated by , ; or | (or new lines), spaces removed, repeats dropped. */
export const splitBarcodes = (v: string) => [...new Set(v.split(/[,;|\n\r]+/).map((x) => x.replace(/\s+/g, '')).filter(Boolean))];
/** A scanned or typed code: the item with that barcode (any of its barcodes), else the item with that QS code.
 *  Upper and lower case find the same barcode (QS-0003): the exact spelling wins if two barcodes differ only in case. */
export const findByCode = <T extends { sku: string; barcode?: string | null; barcodes?: string[] | null }>(products: T[], code: string): T | undefined => {
  const c = code.replace(/\s+/g, ''); if (!c) return undefined;
  const x = codeIndex(products), lc = c.toLowerCase();
  return x.code.get(c) ?? x.codeCi.get(lc) ?? x.sku.get(lc);
};
/** Whether an item has this barcode, in upper or lower case. */
export const hasBarcode = (p: { barcode?: string | null; barcodes?: string[] | null }, code: string) => {
  const lc = code.toLowerCase(); return barcodesOf(p).some((b) => b.toLowerCase() === lc);
};
// Lookups by barcode and code, built once per list of items (the same list object is reused while it does not change), so
// a scan finds its item at once however big the catalogue: the first item in the list wins, as a search from the top would.
type Indexed = { code: Map<string, unknown>; codeCi: Map<string, unknown>; sku: Map<string, unknown> };
const codeCache = new WeakMap<object, Indexed>();
function codeIndex<T extends { sku?: string; barcode?: string | null; barcodes?: string[] | null }>(products: T[]): { code: Map<string, T>; codeCi: Map<string, T>; sku: Map<string, T> } {
  let x = codeCache.get(products);
  if (!x) {
    x = { code: new Map(), codeCi: new Map(), sku: new Map() };
    for (const p of products) {
      for (const b of barcodesOf(p)) {
        if (!x.code.has(b)) x.code.set(b, p);
        const l = b.toLowerCase(); if (!x.codeCi.has(l)) x.codeCi.set(l, p);
      }
      const k = p.sku?.toLowerCase(); if (k && !x.sku.has(k)) x.sku.set(k, p);
    }
    codeCache.set(products, x);
  }
  return x as { code: Map<string, T>; codeCi: Map<string, T>; sku: Map<string, T> };
}
/** The lowercase text each item is searched by (name, code, category, barcodes), built once per list of items. */
const textCache = new WeakMap<object, string[]>();
export function searchTexts<T extends { name: string; sku: string; category: string; barcode?: string | null; barcodes?: string[] | null }>(all: T[]): string[] {
  let t = textCache.get(all);
  if (!t) { t = all.map((p) => (p.name + ' ' + p.sku + ' ' + p.category + ' ' + barcodesOf(p).join(' ')).toLowerCase()); textCache.set(all, t); }
  return t;
}
/** How a sale or order without a customer name is shown. */
export const custName = (c?: string | null) => c || 'Walk-in';
/** A barcode scanned into a quantity box by mistake: the item it names and the digits typed before it, or null. */
export const scanInQty = <T extends { barcode?: string | null; barcodes?: string[] | null }>(products: T[], v: string): { qty: string; p: T } | null => {
  const s = v.replace(/\s+/g, '');
  const x = codeIndex(products);
  for (let i = 0; i + 6 <= s.length && /^\d*$/.test(s.slice(0, i)); i++) { const c = s.slice(i), p = x.code.get(c) ?? x.codeCi.get(c.toLowerCase()); if (p) return { qty: s.slice(0, i), p }; }
  return null;
};
/** Rows of a goods in, delivery or return list in a fixed order that never changes when a quantity is typed.
 *  A search puts its matches first; the rest follow. Rows with a quantity are always kept. */
export function pickList<T extends { id: string; name: string; sku: string; category: string; barcode?: string | null; barcodes?: string[] | null }>(all: T[], shown: (p: T) => boolean, keep: (p: T) => boolean, q: string, max = 200) {
  const ql = q.trim().toLowerCase(), tx = ql ? searchTexts(all) : [];
  const hits = ql ? all.filter((_, i) => tx[i].includes(ql)).slice(0, max) : [], ids = new Set(hits.map((p) => p.id));
  let n = hits.length;
  const rest = all.filter((p) => !ids.has(p.id) && (keep(p) || (shown(p) && n++ < max)));
  return { hits, rest };
}
