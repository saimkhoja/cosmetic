// Server reads, cached with TanStack Query. Rows are already filtered by role on the server (RLS).
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, rows, rpc } from '../lib/supabase';
import type { Category, Cost, Delivery, Grn, Invoice, Ledger, Product, Profile, Rank, SaleOrder, Settings, Shop, ShopReturn, PromoReport, StockArrival, StockRequest, StockRow, Supplier, SupplierReturn, SupplierReturnValue, Vendeur } from '../lib/types';
import { asSold } from '../lib/units';
import type { Report } from '../lib/print';

/** Every row of a list, 1 000 at a time (the most the server sends at once). Pages are asked four at a time rather than
 *  one after the other, so a big catalogue on a slow connection waits for a quarter of the round trips. */
export async function all<T>(make: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 4000) {
    const pages = await Promise.all([0, 1, 2, 3].map(async (k) => rows(await make(from + k * 1000, from + k * 1000 + 999))));
    for (const page of pages) {
      out.push(...page);
      if (page.length < 1000) return out;
    }
  }
}
/** The catalogue, costs and stock are big for a large shop: kept 5 minutes and not fetched again just because the
 *  window comes back into view. Saving anything refreshes them at once (useRefresh). They stay in memory for an hour after
 *  the last screen using them closes, so going back to a screen shows them at once (and refreshes them in the background
 *  if older than 5 minutes) rather than downloading thousands of items again before anything appears. */
const BIG = { staleTime: 5 * 60_000, gcTime: 60 * 60_000, refetchOnWindowFocus: false } as const;
export const useSettings = (enabled = true) => useQuery({ queryKey: ['settings'], enabled, queryFn: async () => rows<Settings>(await supabase.from('settings').select('*'))[0] });
export const useShops = () => useQuery({ queryKey: ['shops'], queryFn: async () => rows<Shop>(await supabase.from('shops').select('*').order('name')) });
export const useProducts = () => useQuery({ queryKey: ['products'], ...BIG, queryFn: async () => (await all<Product>((a, b) => supabase.from('products').select('*').order('name').order('id').range(a, b))).map(asSold) });
export const useCosts = (enabled: boolean) => useQuery({ queryKey: ['costs'], enabled, ...BIG, queryFn: () => all<Cost>((a, b) => supabase.from('product_costs').select('*').order('product_id').range(a, b)) });
export const useStock = (shopId?: string | null, enabled = true) => useQuery({
  queryKey: ['stock', shopId ?? 'all'], enabled, staleTime: 60_000, gcTime: 60 * 60_000, refetchOnWindowFocus: false,
  queryFn: () => all<StockRow>((a, b) => { let q = supabase.from('shop_stock').select('*'); if (shopId) q = q.eq('shop_id', shopId); return q.order('shop_id').order('product_id').range(a, b); }),
});
export const useDeliveries = (shopId?: string | null, enabled = true) => useQuery({
  queryKey: ['deliveries', shopId ?? 'all'], enabled, refetchInterval: 30000,
  queryFn: async () => { let q = supabase.from('deliveries').select('*, delivery_items(product_id,qty,price_usd,received_qty), delivery_edits(at,by_name,reason)').order('created_at', { ascending: false }).limit(400); if (shopId) q = q.eq('shop_id', shopId); return rows<Delivery>(await q); },
});
/** One page of a shop's invoices, newest first, from fromISO (included) to toISO (not included), either left open; with a
 *  search, only those whose number, customer or sales person has it. The page is size invoices long (50 to 200). */
export const useInvoices = (shopId: string, fromISO: string | null, toISO: string | null, find = '', page = 0, size = 50) => useQuery({
  queryKey: ['invoices', shopId, fromISO, toISO, find, page, size], placeholderData: keepPreviousData,
  queryFn: async () => {
    let q = supabase.from('invoices').select('*, items:invoice_items(line_no,product_id,name,unit,mult,piece,qty,price,line,price_usd,line_usd), edits:invoice_edits(at,by_name,reason,from_total,to_total)').eq('shop_id', shopId);
    if (fromISO) q = q.gte('t', fromISO);
    if (toISO) q = q.lt('t', toISO);
    if (find) q = q.or(`no.ilike.%${find}%,customer.ilike.%${find}%,cashier_name.ilike.%${find}%`);
    const list = rows<Invoice>(await q.order('t', { ascending: false }).order('id').range(page * size, page * size + size - 1));
    list.forEach((i) => { i.items.sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0)); i.edits?.sort((a, b) => a.at.localeCompare(b.at)); i.synced = true; });
    return list;
  },
});
/** The count and totals of the invoices useInvoices pages through (the same period and search), for the whole period. */
export const useInvoiceTotals = (shopId: string, fromISO: string | null, toISO: string | null, find = '') => useQuery({
  queryKey: ['invoices', 'totals', shopId, fromISO, toISO, find], placeholderData: keepPreviousData,
  queryFn: () => rpc<{ n: number; total: number; usd: number; cash: number; cash_usd: number; edited: number }>('invoice_totals', { p_shop: shopId, p_from: fromISO, p_to: toISO, p_find: find }),
});
export const useUsers = (enabled: boolean) => useQuery({ queryKey: ['users'], enabled, queryFn: async () => rows<Profile>(await supabase.from('profiles').select('*').order('created_at')) });
export type PasscodeKind = 'invoices' | 'day_end' | 'discount';
/** Admin only: which passcodes a Shop Admin (Invoices tab, shift end report) or a till operator (discount) has and when they were set; never the passcode. */
export const usePasscodes = (enabled: boolean) => useQuery({ queryKey: ['passcodes'], enabled, queryFn: async () => rows<{ user_id: string; kind: PasscodeKind; set_at: string }>(await supabase.from('shop_passcodes').select('user_id,kind,set_at')) });
/** The shop's tills (T1, T2...), for the shift end report of one till. */
/** A shop's tills (devices), with the name the Admin or Shop Admin gave each (else shown as Till T1). */
/** The shop's tills, each with the username (Users tab) of its till operator: the till user who sold on it last. */
export const useTills = (shopId: string | null | undefined, enabled = true) => useQuery({ queryKey: ['tills', shopId ?? ''], enabled: enabled && !!shopId, queryFn: () => rpc<{ id: string; code: string; user: string | null }[]>('shop_tills', { p_shop: shopId }) });
/** The people who sell in a shop, by the name the Admin gave them: its till operators, then its Shop Admins. */
export interface Operator { id: string; name: string; username: string; role: 'till' | 'shopadmin'; active: boolean }
export const useOperators = (shopId: string | null | undefined, enabled = true) => useQuery({ queryKey: ['operators', shopId ?? ''], enabled: enabled && !!shopId, queryFn: () => rpc<Operator[]>('shop_operators', { p_shop: shopId }) });
export const operatorLabel = (o?: Operator | null) => (o ? `${o.name}${o.role === 'shopadmin' ? ' (Shop Admin)' : ''}${o.active ? '' : ' (inactive)'}` : '');
/** Shift end reports already printed (the shop's, newest first), without their amounts. */
export const useShifts = (enabled = true) => useQuery({ queryKey: ['shifts'], enabled, queryFn: async () => rows<{ id: string; device_id: string | null; cashier_id: string | null; day: string; shift_no: number; from_at: string; to_at: string; closed_by_name: string }>(await supabase.from('shift_closes').select('id,device_id,cashier_id,day,shift_no,from_at,to_at,closed_by_name').order('to_at', { ascending: false }).limit(60)) });
export const useAudit = (enabled = true) => useQuery({ queryKey: ['audit'], enabled, queryFn: async () => rows<{ id: number; at: string; username: string; action: string }>(await supabase.from('audit_log').select('*').order('id', { ascending: false }).limit(300)) });
/** An expense. amount, currency, rate, from_id and voucher_id are kept from the update that made expenses correctable;
 *  an older expense whose voucher was not found has them empty and cannot be corrected. */
export interface Upkeep { id: string; date: string; category: string; description: string; amount_usd: number; by_name: string; at: string;
  amount: number | null; currency: 'USD' | 'FC' | null; rate: number | null; from_id: string | null; voucher_id: string | null; edited_by_name: string | null; edited_at: string | null }
export const useUpkeep = (enabled = true) => useQuery({ queryKey: ['upkeep'], enabled, queryFn: async () => rows<Upkeep>(await supabase.from('upkeep').select('*').order('date', { ascending: false }).order('at', { ascending: false }).limit(500)) });
export const useReport = (from: string, to: string, shop: string | null, enabled = true) => useQuery({
  queryKey: ['report', from, to, shop], enabled, queryFn: () => rpc<Report>('sales_report', { p_from: from, p_to: to, p_shop: shop }),
});
/** Orders sent by till operators: the shop admin sees the shop's, a till operator only their own (RLS). */
export const useOrders = (status: 'pending' | 'all', sinceISO?: string) => useQuery({
  queryKey: ['orders', status, sinceISO ?? ''], refetchInterval: 15000,
  queryFn: async () => { let q = supabase.from('sale_orders').select('*').order('created_at', { ascending: status === 'pending' }).limit(200); if (status === 'pending') q = q.eq('status', 'pending'); if (sinceISO) q = q.gte('created_at', sinceISO); return rows<SaleOrder>(await q); },
});
export const useCategories = () => useQuery({ queryKey: ['categories'], queryFn: async () => rows<Category>(await supabase.from('categories').select('id,name,seasonal,season_months').order('name')) });
/** Units sold per item in the last 30 days (one shop, or all) and whether it is in season: hot items first. */
export const useRanks = (shopId?: string | null) => useQuery({ queryKey: ['ranks', shopId ?? 'all'], staleTime: 300000, queryFn: () => rpc<Rank[]>('item_ranks', { p_shop: shopId ?? null }) });
export const useSuppliers = (enabled = true) => useQuery({ queryKey: ['suppliers'], enabled, queryFn: async () => rows<Supplier>(await supabase.from('suppliers').select('*, supplier_items(product_id)').order('name')) });
export const useGrns = (enabled = true) => useQuery({ queryKey: ['grns'], enabled, queryFn: async () => rows<Grn>(await supabase.from('grns').select('*, grn_items(product_id,qty,std_cost_usd,in_cartons), grn_promo_items(product_id,qty)').order('received_at', { ascending: false }).limit(300)) });
/** Stock that came into the Shop Admin's shop (no central store), newest first; unseen ones show as a notice. */
export const useArrivals = (enabled = true) => useQuery({ queryKey: ['arrivals'], enabled, refetchInterval: 30000, queryFn: async () => {
  // the newest ones, and every one not seen yet (an older notice shows again when its receipt is corrected)
  const [recent, unseen] = await Promise.all([
    supabase.from('stock_arrivals').select('*, stock_arrival_items(product_id,qty)').order('at', { ascending: false }).limit(40),
    supabase.from('stock_arrivals').select('*, stock_arrival_items(product_id,qty)').is('seen_at', null).order('at', { ascending: false }).limit(40)]);
  const all = new Map([...rows<StockArrival>(recent), ...rows<StockArrival>(unseen)].map((x) => [x.id, x]));
  return [...all.values()].sort((a, b) => b.at.localeCompare(a.at));
} });
export const useReturns = (enabled = true) => useQuery({ queryKey: ['returns'], enabled, refetchInterval: 30000, queryFn: async () => rows<ShopReturn>(await supabase.from('shop_returns').select('*, return_items(product_id,qty,received_qty)').order('created_at', { ascending: false }).limit(300)) });
/** Returns to suppliers and claims for goods billed but not received (no values: the warehouse sees no costs). */
export const useSupplierReturns = (enabled = true) => useQuery({ queryKey: ['sreturns'], enabled, staleTime: 0, refetchInterval: 30000, queryFn: async () => rows<SupplierReturn>(await supabase.from('supplier_returns')
  .select('id,no,supplier_id,kind,grn_id,reason,note,status,voucher_id,bill_id,created_by_name,created_at,settled_by_name,settled_at,cancel_reason,from_return_id,supplier_return_items(product_id,qty)')
  .order('created_at', { ascending: false }).limit(300)) });
/** Admin only: what each return or claim is worth and what the supplier credits. */
export const useSupplierReturnValues = (enabled = true) => useQuery({ queryKey: ['sreturns', 'values'], enabled, staleTime: 0, refetchInterval: 30000, queryFn: () => rpc<SupplierReturnValue[]>('supplier_return_values') });
/** Ledgers the signed-in user may open, with balances in USD (Dr positive). */
export const useLedgers = (enabled = true) => useQuery({ queryKey: ['ledgers'], enabled, queryFn: () => rpc<Ledger[]>('ledger_list') });
/** Stock requests from the shops: the shop admin sees the shop's, the warehouse and Admin all (RLS). */
export const useStockRequests = (enabled = true) => useQuery({ queryKey: ['requests'], enabled, refetchInterval: 30000, queryFn: async () => rows<StockRequest>(await supabase.from('stock_requests').select('*, stock_request_items(product_id,qty,approved_qty)').order('created_at', { ascending: false }).limit(300)) });
/** After a change, refresh everything that may show it. */
/** The Shop Admin's vendeurs (the Admin: every shop's), with what each owes. Needs the connection. */
export const useVendeurs = (enabled = true) => useQuery({ queryKey: ['vendeurs'], enabled, staleTime: 0, queryFn: () => rpc<Vendeur[]>('vendeur_list', { p_shop: null }) });
/** Money changed at the counter between two days: the Shop Admin's shop, or for the Admin one shop or all (null). */
export interface MoneyExchange { id: string; no: string; shop_id: string; shop_name: string; dir: 'buy' | 'sell'; usd: number; cdf: number; rate: number; book_rate: number; gain_usd: number;
  customer: string; note: string; status: 'ok' | 'cancelled'; by_name: string; at: string; cancel_reason: string | null; cancelled_by_name: string | null }
export interface ExchangeList { list: MoneyExchange[]; bought_usd: number; sold_usd: number; cdf_in: number; cdf_out: number; gain_usd: number; n: number }
export const useExchanges = (from: string, to: string, shop: string | null) => useQuery({ queryKey: ['exchanges', from, to, shop], staleTime: 0, queryFn: () => rpc<ExchangeList>('exchange_list', { p_from: from, p_to: to, p_shop: shop }) });
/** The promo report of a period: the promo items given out from one day to another, by quantity. */
export const usePromoRange = (from: string, to: string, enabled = true, shop: string | null = null) => useQuery({ queryKey: ['vendeurs', 'promo', 'range', from, to, shop], enabled: enabled && !!from && !!to, staleTime: 0, queryFn: () => rpc<PromoReport>('promo_report_range', { p_from: from, p_to: to, p_shop: shop }) });
export const usePromoReport = (month: string, enabled = true) => useQuery({ queryKey: ['vendeurs', 'promo', month], enabled, staleTime: 0, queryFn: () => rpc<PromoReport>('promo_report', { p_month: month }) });
export function useRefresh() {
  const qc = useQueryClient();
  return (...keys: string[]) => Promise.all((keys.length ? [...keys, 'ledgers', 'books'] : ['products', 'costs', 'stock', 'deliveries', 'invoices', 'report', 'audit', 'orders', 'ledgers', 'books', 'grns', 'returns', 'ranks', 'requests', 'sreturns']).map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

/** How a till is shown: its till operator's username and its code ("caisse1 (T4)"), or "Till T4" before anyone sold on it. */
export const tillLabel = (t?: { code: string; user?: string | null } | null) => (t ? (t.user ? `${t.user} (${t.code})` : `Till ${t.code}`) : '');
