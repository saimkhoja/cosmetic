import type { Product, Rank } from './types';
import { toCDF, up50 } from './format';

export interface Unit { u: string; mult: number; piece?: boolean; usd: number }
/** Parts of a carton: sold at that part of the carton price, carried by name (a half carton can be as many pcs as a dozen). */
export const CARTON_PARTS = ['half ctn', 'quarter ctn'];

/** Selling units for an item. The parts of a carton come last so the units of a sale kept on the till stay the same,
 *  and only when they are a different number of pcs from the units the item already sells (a half carton of 24 is a dozen). */
export function unitsOf(p: Product): Unit[] {
  // sold by weight: by the kg only, at its pc price (the price of 1 kg)
  if (p.by_weight) return [{ u: 'kg', mult: 1, usd: p.price_usd }];
  if (p.is_bundle) return [{ u: 'set', mult: 1, usd: p.price_usd }, { u: 'piece', mult: 0, piece: true, usd: p.piece_usd }];
  const u: Unit[] = p.price_usd > 0 ? [{ u: 'pcs', mult: 1, usd: p.price_usd }] : [];
  if (p.half_dozen_usd > 0 && p.per_carton !== 6) u.push({ u: 'half dzn', mult: 6, usd: p.half_dozen_usd });
  if (p.dozen_usd > 0 && p.per_carton !== 12) u.push({ u: 'dzn', mult: 12, usd: p.dozen_usd });
  if (p.carton_usd > 0) u.push({ u: 'carton', mult: p.per_carton, usd: p.carton_usd });
  // a half carton needs an even number of pcs to the carton; mirrors app.unit_named. The quarter carton is no longer
  // offered; the server still takes it so sales already made with it (or waiting on a till) go through.
  const sold = new Set(u.map((x) => x.mult)), half = p.per_carton / 2;
  if (p.carton_usd > 0 && p.per_carton >= 2 && p.per_carton % 2 === 0 && !sold.has(half)) u.push({ u: 'half ctn', mult: half, usd: p.carton_usd / 2 });
  return u;
}
export const unitLabel = (u: Unit) => (u.piece ? '1 piece' : u.u);
/** Value of one pc (or set) at selling price, from the first unit that has a price. Mirrors app.pc_value. */
export function pcValue(p: Product) {
  if (p.is_bundle || p.price_usd > 0) return p.price_usd;
  if (p.half_dozen_usd > 0) return p.half_dozen_usd / 6;
  if (p.dozen_usd > 0) return p.dozen_usd / 12;
  return p.carton_usd > 0 && p.per_carton > 0 ? p.carton_usd / p.per_carton : 0;
}
/** Stock at selling price: each pc (or set) at its shop price, in Francs as at the till and in dollars. Stock sold on order counts as none. */
export function stockValue(rows: { p: Product; qty: number }[], rate: number) {
  const r = rows.filter((x) => x.qty > 0);
  return { usd: r.reduce((s, x) => s + pcValue(x.p) * x.qty, 0), cdf: r.reduce((s, x) => s + toCDF(pcValue(x.p), rate) * x.qty, 0), lines: r.length, units: r.reduce((s, x) => s + x.qty, 0) };
}
/** Goods of a return or a transfer at selling price, in Francs and dollars. */
export const goodsValue = (lines: { product_id: string; qty: number }[], byId: Map<string, Product>, rate: number) =>
  stockValue(lines.flatMap((i) => { const p = byId.get(i.product_id); return p ? [{ p, qty: Number(i.qty) }] : []; }), rate);
export function unitNote(p: Product, u: Unit) {
  return u.piece ? `single piece from an open ${p.stock_unit}` : u.mult > 1 ? `${u.mult} ${p.stock_unit}` : `single ${p.stock_unit}`;
}
/** "3 ctn + 4 pcs" for carton items, '' otherwise. */
export function ctnTxt(p: Pick<Product, 'is_bundle' | 'per_carton'> & { by_weight?: boolean }, q: number) {
  const per = p.per_carton || 0, a = Math.abs(q || 0);
  if (p.is_bundle || p.by_weight || per < 2 || a < per) return '';
  const c = Math.floor(a / per), r = Math.round((a % per) * 1000) / 1000;
  return `${q < 0 ? '-' : ''}${c} ctn${r ? ` + ${r} pcs` : ''}`;
}

export interface CartLine { pid: string; ui: number; qty: number }
/** A line's amount: the price × the quantity, rounded to the Franc (a weight in kg can have 3 decimals). Mirrors the server. */
export const lineAmount = (price: number, qty: number) => Math.round(price * qty);
/** A weight as typed: kg above 0 with at most 3 decimals, else null. */
export const kgOf = (t: string) => { const s = t.trim().replace(',', '.'); if (!/^\d{1,7}(\.\d{1,3})?$/.test(s)) return null; const n = Number(s); return n > 0 ? Math.round(n * 1000) / 1000 : null; };
/** A quantity as typed, for any item: 0 or more with at most 3 decimals (0.3, 1,5), else 0. */
export const qtyOf = (t: string) => kgOf(t) ?? 0;
/** A count of what came back on a return, as typed: 0 or more, rounded to 3 decimals (0.5 kg; a comma works as the point). */
export const countOf = (t?: string) => Math.min(Math.max(0, Math.round(parseFloat((t ?? '').replace(',', '.')) * 1000) / 1000 || 0), 9999999);
/** A discount on an invoice: a percentage, or an amount in CDF whose percentage follows from the total. */
export type Disc = number | { amount: number };
export const MAX_DISC = 30;
/** The percentage of a discount amount, to 2 decimals, as the server stores it. */
export const pctOf = (amount: number, gross: number) => (gross > 0 ? Math.round((amount * 10000) / gross) / 100 : 0);
/** Totals of a sale: a percentage discount rounded to 10 CDF (or the amount given), VAT included in the price. */
export function totals(lines: { price: number; qty: number }[], d: Disc, vatRate: number) {
  const gross = lines.reduce((s, l) => s + lineAmount(l.price, l.qty), 0);
  const disc = typeof d === 'number' ? Math.round((gross * (d || 0)) / 1000) * 10 : Math.min(gross, Math.max(0, Math.round(d.amount)));
  const total = gross - disc, vat = Math.round((total * vatRate) / (100 + vatRate));
  return { gross, disc, total, vat, ht: total - vat, count: lines.reduce((s, l) => s + (Number.isInteger(l.qty) ? l.qty : 1), 0), pct: typeof d === 'number' ? d || 0 : pctOf(disc, gross) };
}
/** The discount is over the 30% limit (an amount can be after lines are removed). */
export const overLimit = (t: { gross: number; disc: number }) => t.disc * 100 > t.gross * MAX_DISC;
export function cartPriced(cart: CartLine[], byId: Map<string, Product>, rate: number) {
  return cart.map((l) => { const p = byId.get(l.pid)!, u = unitsOf(p)[l.ui] ?? unitsOf(p)[0]; return { ...l, p, u, price: toCDF(u.usd, rate) }; });
}

/** Stock taken by a sold line (pieces of a mixed set open a set when needed). Mirrors app.take on the server. */
export function takeLocal(st: { qty: number; open_pieces: number }, qty: number, mult: number, piece: boolean, per: number) {
  if (piece) { const o = st.open_pieces + qty, k = Math.floor(o / Math.max(per, 1)); return { qty: st.qty - k, open_pieces: o % Math.max(per, 1) }; }
  return { qty: st.qty - qty * mult, open_pieces: st.open_pieces };
}

/** Hot items first: in-season items by units sold in the last 30 days, then the rest; seasonal items out of season last. */
export function hotSort<T extends Pick<Product, 'id' | 'name'>>(list: T[], ranks?: Rank[] | null): T[] {
  if (!ranks?.length) return list;
  const r = new Map(ranks.map((x) => [x.product_id, x]));
  const key = (p: T) => { const x = r.get(p.id); return { s: x ? (x.in_season ? 0 : 1) : 0, n: x ? Number(x.sold_30) : 0 }; };
  return [...list].sort((a, b) => { const x = key(a), y = key(b); return x.s - y.s || y.n - x.n || a.name.localeCompare(b.name); });
}
/** "Hot" when it is among the 12 best sellers of the last 30 days. */
export function hotSet(ranks?: Rank[] | null) {
  return new Set((ranks ?? []).filter((x) => x.in_season && Number(x.sold_30) > 0).sort((a, b) => Number(b.sold_30) - Number(a.sold_30)).slice(0, 12).map((x) => x.product_id));
}
/** Quick amounts for the cash received: the exact total, then the next round 1 000, 5 000 and 10 000 CDF above it. */
export function cashNotes(total: number) {
  const up = (n: number) => Math.ceil(total / n) * n;
  return [...new Set([total, up(1000), up(5000), up(10000)])].filter((n) => n >= total && n > 0);
}
/** Cash handed over at the till, in Francs and (when allowed) dollars at the sale's rate. Mirrors submit_invoice. */
export interface PayIn { tendered: number; paid_usd: number; paid_cdf: number; change_usd: number; usd_rate: number }
/** What the customer hands over. Dollars are worth `usdRate` (the internal rate: what the shop gives for a dollar
 *  over the counter), which can be below the sales rate the goods are priced at, so Francs make up the difference. */
export function payment(total: number, rate: number, usd: number | string, cdf: number | string, dollarsBack = false, usdRate = rate) {
  const ur = usdRate > 0 ? usdRate : rate;
  const u = Math.max(0, Math.round((Number(usd) || 0) * 100) / 100), c = Math.max(0, Math.round(Number(cdf) || 0));
  const value = c + Math.round(u * ur), change = Math.max(0, value - total), short = Math.max(0, total - value);
  // whole dollars that fit in the change, never more than the dollars received
  const maxDollars = ur > 0 ? Math.max(0, Math.min(Math.floor(u), Math.floor(change / ur))) : 0;
  const changeUsd = dollarsBack ? maxDollars : 0, changeCdf = change - Math.round(changeUsd * ur);
  const pay: PayIn = { tendered: value, paid_usd: u, paid_cdf: c, change_usd: changeUsd, usd_rate: ur };
  // toPay: the Francs still to collect, rounded up to the next 50 FC (what the cashier asks for)
  return { usd: u, cdf: c, value, change, short, toPay: up50(short), maxDollars, changeUsd, changeCdf, pay, rate: ur, due: ur > 0 ? Math.ceil((total / ur) * 100) / 100 : 0 };
}
/** USD notes worth offering: the smallest ones that cover what is due, and the common bigger ones. */
export const usdNotes = (due: number) => { const up = [1, 5, 10, 20, 50, 100].filter((n) => n >= due).slice(0, 3); return up.length ? up : [100]; };
/** Margin as a mark-up on cost: cost + margin % = selling price (cost 0.90, price 1.28 -> 42%). Null when there is no cost. */
export const marginPct = (price: number, cost: number) => (cost > 0 ? Math.round(((price - cost) / cost) * 100) : null);
/** An item as the shop sees it: one sold by weight counts its stock in kg. */
export const asSold = <T extends Pick<Product, 'by_weight' | 'stock_unit'>>(p: T): T => (p.by_weight ? { ...p, stock_unit: 'kg' } : p);
