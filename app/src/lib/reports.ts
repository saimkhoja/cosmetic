// The Admin's vendeur and item reports: debtors by age, collections, and the stock and average sales of each item.
// Worked out here from what the database sends; printed (and saved to Excel) from the HTML made here.
import type { Company, Product, Vendeur } from './types';
import { bookHTML } from './print';
import { dt, esc, fUSD, ld, sum } from './format';

// ---------- dates ----------
export const monthEnd = (d: string) => { const x = new Date(d.slice(0, 8) + '01T12:00:00'); x.setMonth(x.getMonth() + 1, 0); return ld(x); };
/** The first day of the month n months before the one of `t` (0: its own). */
export const monthsBack = (t: string, n: number) => { const x = new Date(t.slice(0, 8) + '01T12:00:00'); x.setMonth(x.getMonth() - n); return ld(x); };
/** Quick periods: this month (to today), last month, the last 3 and 6 whole months. */
export const quickPeriods = (t: string): [string, string, string][] => [['This month', t.slice(0, 8) + '01', t], ['Last month', monthsBack(t, 1), monthEnd(monthsBack(t, 1))],
  ['Last 3 months', monthsBack(t, 3), monthEnd(monthsBack(t, 1))], ['Last 6 months', monthsBack(t, 6), monthEnd(monthsBack(t, 1))]];
/** How many months the dates cover, to average the sales over: whole calendar months are counted as such (1 Sep to
 *  30 Nov is 3); other dates by their days (a month is 30.44 days). Never less than 1. */
export function monthsIn(from: string, to: string) {
  if (from > to) [from, to] = [to, from];
  if (from.endsWith('-01') && to === monthEnd(to)) return (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
  const days = (Date.parse(to + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 864e5 + 1;
  return Math.max(1, Math.round((days / 30.4375) * 100) / 100);
}
const dd = (x: string) => new Date(x + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const periodText = (from: string, to: string) => `${dd(from)} to ${dd(to)}`;
const n2 = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------- debtors by age ----------
export const AGES = ['Current', '1-10 days', '11-30 days', '31-60 days', '61-90 days', '91 days and over'] as const;
/** The column of an amount overdue so many days (0: not due yet). */
export const ageCol = (days: number) => (days <= 0 ? 0 : days <= 10 ? 1 : days <= 30 ? 2 : days <= 60 ? 3 : days <= 90 ? 4 : 5);
export interface AgeRow { v: Vendeur; cols: number[]; total: number }
/** Each vendeur that owes something (or is owed), its unpaid sales by how long overdue they are. Money paid in
 *  advance (a balance below zero) shows as Current. */
export function debtors(list: Vendeur[]): AgeRow[] {
  return list.filter((v) => Math.abs(v.balance) > 0.004).map((v) => {
    const cols = AGES.map(() => 0);
    if (v.balance < 0) cols[0] = v.balance;
    else for (const o of v.open ?? []) cols[ageCol(Number(o.days_overdue) || 0)] += Number(o.owed) || 0;
    const r = cols.map((c) => Math.round(c * 100) / 100);
    return { v, cols: r, total: Math.round(sum(r, (c) => c) * 100) / 100 };
  }).sort((a, b) => a.v.name.localeCompare(b.v.name));
}
export function debtorsHTML(c: Company, rows: AgeRow[], where: string, asOf: string, by: string, shops: boolean) {
  const tot = AGES.map((_, i) => sum(rows, (r) => r.cols[i])), all = sum(rows, (r) => r.total);
  const amt = (n: number) => (Math.abs(n) < 0.005 ? '' : n2(n));
  const body = `<table class="t"><thead><tr><th>Vendeur</th>${shops ? '<th>Shop</th>' : ''}${AGES.map((a) => `<th class="r">${a}</th>`).join('')}<th class="r">Total owed</th></tr></thead><tbody>
  ${rows.map((r) => `<tr><td>${esc(r.v.name)}</td>${shops ? `<td>${esc(r.v.shop_name)}</td>` : ''}${r.cols.map((x) => `<td class="r">${amt(x)}</td>`).join('')}<td class="r"><b>${n2(r.total)}</b></td></tr>`).join('') || `<tr><td colspan="${AGES.length + (shops ? 3 : 2)}">No vendeur owes anything</td></tr>`}
  <tr><td><b>TOTAL</b></td>${shops ? '<td></td>' : ''}${tot.map((x) => `<td class="r"><b>${n2(x)}</b></td>`).join('')}<td class="r"><b>${n2(all)}</b></td></tr></tbody></table>
  <p style="margin-top:12px">Amounts in USD. Each unpaid sale counts in the column of how many days it is past its due date (Current: not due yet). ${rows.length} vendeur${rows.length === 1 ? '' : 's'}.</p>`;
  return bookHTML(c, 'Debtors list (ageing)', `${where}, as of ${dd(asOf)}`, body, by);
}

// ---------- collections ----------
export interface Collection { id: string; no: string; at: string; entered_at?: string | null; vendeur_id: string; vendeur: string; shop_id: string; shop_name: string; amount_usd: number; amount_cdf: number; paid_usd: number; paid_cdf: number; by_name: string }
export interface CollectionsData { from: string; to: string; payments: Collection[] }
export function collectionsByVendeur(p: Collection[]) {
  const m = new Map<string, { vendeur: string; shop_name: string; n: number; usd: number }>();
  for (const x of p) { const r = m.get(x.vendeur_id) ?? { vendeur: x.vendeur, shop_name: x.shop_name, n: 0, usd: 0 }; r.n++; r.usd += Number(x.amount_usd) || 0; m.set(x.vendeur_id, r); }
  return [...m.values()].map((r) => ({ ...r, usd: Math.round(r.usd * 100) / 100 })).sort((a, b) => b.usd - a.usd || a.vendeur.localeCompare(b.vendeur));
}
export function collectionsBody(d: CollectionsData, shops: boolean) {
  const byV = collectionsByVendeur(d.payments), total = sum(d.payments, (x) => Number(x.amount_usd) || 0);
  return `<table class="t"><tbody><tr><td><b>Collected from vendeurs</b></td><td class="r"><b>${fUSD(total)}</b></td><td><b>Payments</b></td><td class="r">${d.payments.length}</td><td><b>Vendeurs who paid</b></td><td class="r">${byV.length}</td></tr></tbody></table>
  <h3 style="margin:16px 0 6px">By vendeur</h3>
  <table class="t"><thead><tr><th>Vendeur</th>${shops ? '<th>Shop</th>' : ''}<th class="r">Payments</th><th class="r">Collected USD</th></tr></thead><tbody>
  ${byV.map((r) => `<tr><td>${esc(r.vendeur)}</td>${shops ? `<td>${esc(r.shop_name)}</td>` : ''}<td class="r">${r.n}</td><td class="r"><b>${n2(r.usd)}</b></td></tr>`).join('') || `<tr><td colspan="${shops ? 4 : 3}">No payments in these dates</td></tr>`}
  <tr><td><b>TOTAL</b></td>${shops ? '<td></td>' : ''}<td class="r"><b>${d.payments.length}</b></td><td class="r"><b>${n2(total)}</b></td></tr></tbody></table>
  <h3 style="margin:16px 0 6px">Payments</h3>
  <table class="t"><thead><tr><th>Date</th><th>No.</th><th>Vendeur</th>${shops ? '<th>Shop</th>' : ''}<th>Taken by</th><th class="r">USD</th></tr></thead><tbody>
  ${d.payments.map((x) => `<tr><td>${dt(x.at)}${x.entered_at ? `<div class="small">entered ${dt(x.entered_at)}</div>` : ''}</td><td>${esc(x.no)}</td><td>${esc(x.vendeur)}</td>${shops ? `<td>${esc(x.shop_name)}</td>` : ''}<td>${esc(x.by_name)}</td><td class="r">${n2(Number(x.amount_usd))}</td></tr>`).join('') || `<tr><td colspan="${shops ? 6 : 5}">No payments in these dates</td></tr>`}</tbody></table>`;
}

// ---------- stock and average sales by item ----------
export interface ItemSalesData { from: string; to: string; rows: { product_id: string; shop_id: string; sold: number; stock: number }[] }
export interface ItemRow { id: string; name: string; category: string; per: number; stock: Record<string, number>; sold: Record<string, number> }
/** One row per item, with its stock and pcs sold in each shop. */
export function itemRows(d: ItemSalesData, byId: Map<string, Pick<Product, 'id' | 'name' | 'category' | 'per_carton'>>): ItemRow[] {
  const m = new Map<string, ItemRow>();
  for (const r of d.rows) {
    const p = byId.get(r.product_id);
    const row = m.get(r.product_id) ?? { id: r.product_id, name: p?.name ?? 'Deleted item', category: p?.category ?? '', per: Number(p?.per_carton) || 0, stock: {}, sold: {} };
    row.stock[r.shop_id] = (row.stock[r.shop_id] ?? 0) + (Number(r.stock) || 0);
    row.sold[r.shop_id] = (row.sold[r.shop_id] ?? 0) + (Number(r.sold) || 0);
    m.set(r.product_id, row);
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
}
export interface ItemSalesOpts { title: string; from: string; to: string; shops: { id: string; name: string }[]; cartons: boolean; credit: boolean }
/** The table: an item's stock now and its average sales per month; with more shops, the total first, then each shop. */
export function itemSalesBody(rows: ItemRow[], o: ItemSalesOpts) {
  const months = monthsIn(o.from, o.to), ids = o.shops.map((s) => s.id), many = ids.length > 1;
  const q = (r: ItemRow, n: number) => (o.cartons && r.per > 1 ? n / r.per : n);
  const st = (r: ItemRow, s?: string) => q(r, s ? r.stock[s] ?? 0 : sum(ids, (k) => r.stock[k] ?? 0));
  const av = (r: ItemRow, s?: string) => q(r, s ? r.sold[s] ?? 0 : sum(ids, (k) => r.sold[k] ?? 0)) / months;
  const groups = many ? [undefined, ...ids] : [ids[0]];
  const tot = groups.map((g) => [sum(rows, (r) => st(r, g)), sum(rows, (r) => av(r, g))]);
  const head = many ? `<tr><th rowspan="2">Product name</th><th colspan="2" class="c">Total (${o.shops.map((s) => esc(s.name)).join(' + ')})</th>${o.shops.map((s) => `<th colspan="2" class="c">${esc(s.name)}</th>`).join('')}</tr>
    <tr>${groups.map(() => '<th class="r">Stock qty.</th><th class="r">Avg. sales</th>').join('')}</tr>` : '<tr><th>Product name</th><th class="r">Stock qty.</th><th class="r">Avg. sales</th></tr>';
  const unit = o.cartons ? 'cartons (items without pcs per carton in pcs)' : 'pcs';
  return `<table class="t avgsales"><thead>${head}</thead><tbody>
  ${rows.map((r) => `<tr><td>${esc(r.name)}</td>${groups.map((g, i) => `<td class="r"${many && i === 0 ? ' style="font-weight:700"' : ''}>${n2(st(r, g))}</td><td class="r"${many && i === 0 ? ' style="font-weight:700"' : ''}>${n2(av(r, g))}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${groups.length * 2 + 1}">No stock and no sales</td></tr>`}
  <tr><td><b>TOTAL</b></td>${tot.map(([a, b]) => `<td class="r"><b>${n2(a)}</b></td><td class="r"><b>${n2(b)}</b></td>`).join('')}</tr></tbody></table>
  <p style="margin-top:12px">Stock qty.: the stock in the shop now. Avg. sales: the ${o.credit ? 'credit sales to vendeurs' : 'sales'} from ${periodText(o.from, o.to)} divided by ${months} month${months === 1 ? '' : 's'}. Quantities in ${unit}. ${rows.length} items.</p>`;
}
export const itemSalesHTML = (c: Company, rows: ItemRow[], o: ItemSalesOpts, by: string) =>
  bookHTML(c, o.title, `${o.shops.length > 1 ? 'All shops' : o.shops[0]?.name ?? ''}, ${periodText(o.from, o.to)}`, itemSalesBody(rows, o), by);
