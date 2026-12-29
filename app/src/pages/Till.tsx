import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../lib/icons';
import { useItemSearch } from '../lib/useItemSearch';
import { useAuth } from '../auth/AuthProvider';
import { rpc, rows, supabase } from '../lib/supabase';
import { asSold, CARTON_PARTS, cartPriced, lineAmount, cashNotes, hotSet, hotSort, overLimit, payment, takeLocal, totals, unitLabel, unitNote, unitsOf, usdNotes, type CartLine, type Disc, type PayIn } from '../lib/units';
import { catIcon, custName, findByCode } from '../lib/items';
import { bookRate, dt, fCDF, fNum, fUSD, ld, roundedBy, tm, toCDF, today } from '../lib/format';
import { orderRef, printHTML, receiptHTML, saleCopies } from '../lib/print';
import { Empty, Modal, Note, Rounded, useAction, useToast } from '../components/ui';
import { DiscFields, discProblem } from '../components/Discount';
import { QtyBox } from '../components/QtyBox';
import { TicketsModal } from '../components/Tickets';
import { Rewards, type RewardsOut } from '../components/Loyalty';
import { useDeliveries, useOrders } from '../data/queries';
import { getDevice, getParked, getSnapshot, nextInvoiceNo, outboxAll, outboxPut, setParked, setSnapshot, type Device, type OutboxEntry, type Parked, type Snapshot } from '../offline/store';
import { isNetworkError, startSync, syncOutbox } from '../offline/sync';
import type { Category, Invoice, Product, Rank, SaleOrder, Settings, Shop, StockRow } from '../lib/types';
import { PromoPicker, promoLines } from './Vendeurs';
import { registerOnce } from '../offline/device';
import { delOpenSale, flushOpen, getOpenSale, queueOpen, serverOpenSales, setOpenSale, type OpenSync, type ServerSale, type SyncLine } from '../offline/opensales';
import { all } from '../data/queries';

/** Tiles drawn at first on the till; more on "Show more". */
const TILES = 60;
/** One item's tile on the till; drawn again only when its stock left, price or Hot mark changes. */
const Tile = memo(function Tile({ p, rate, hot, left: lf, onAdd, only = false, hide = false }: { p: Product; rate: number; hot: boolean; left: number; onAdd: (pid: string) => void; only?: boolean; hide?: boolean }) {
  const us = unitsOf(p);
  return (
    <button className="ptile" onClick={() => onAdd(p.id)}><span className="ptop"><span className="ico"><Icon n={p.is_bundle ? 'gift' : catIcon(p.category)} /></span>
      <span className="tchips">{hot ? <span className="chip hot">Hot</span> : null}{p.is_bundle ? <span className="chip">set + piece</span> : us.length > 1 ? <span className="chip">{us.map((x) => SHORT[x.u] ?? x.u).join(' · ')}</span> : null}</span></span>
      <span className="nm">{p.name}</span><span className="pr">{us.length ? <>{fCDF(toCDF(us[0].usd, rate))}<small> / {us[0].u === 'pcs' ? p.stock_unit : unitLabel(us[0])}</small></> : <small>no price</small>}</span>
      {hide ? null : <span className={`st ${lf <= 0 ? 'neg' : ''}`}>{lf > 0 ? lf + ' in shop' : lf === 0 ? (only ? 'None left' : 'None left, sells on order') : Math.abs(lf) + ' on order'}</span>}</button>
  );
});
const SHORT: Record<string, string> = { 'half dzn': '½ dz', dzn: 'dz', carton: 'ctn', 'half ctn': '½ ctn', 'quarter ctn': '¼ ctn' };
/** A line of the sale: one item in one unit. */
const keyOf = (l: { pid: string; ui: number }) => l.pid + ':' + l.ui;
/** A sale's totals less the loyalty points used (CDF): the VAT follows the new total, as on the server. */
const withPoints = <T extends { total: number; vat: number; ht: number }>(S: T, pts: number, vatRate: number): T => {
  if (!pts) return S;
  const total = S.total - pts, vat = Math.round((total * vatRate) / (100 + vatRate));
  return { ...S, total, vat, ht: total - vat };
};
const r3q = (x: number) => Math.round(x * 1000) / 1000;
type Priced = ReturnType<typeof cartPriced>[number];
// a unit by its name: a half carton can be as many pcs as a dozen (lines saved without a name fall back to their pcs)
const unitKey = (x: { product_id: string; mult: number; piece: boolean; unit?: string }) => `${x.product_id}:${x.piece ? 'piece' : x.unit ?? 'x' + x.mult}`;
const asItem = (l: Priced) => ({ product_id: l.pid, unit: l.u.piece ? 'piece' : l.u.u, mult: l.u.piece ? 0 : l.u.mult, piece: !!l.u.piece, qty: l.qty, price: l.price });
/** The unit of an order line among the item's units today: by name, or by pcs for lines saved without one. */
const unitIndex = (p: Product, it: { mult: number; piece: boolean; unit?: string }) =>
  unitsOf(p).findIndex((u) => (it.piece ? !!u.piece : !u.piece && (it.unit ? u.u === it.unit : u.mult === it.mult && !CARTON_PARTS.includes(u.u))));
/** A line of an order keeps the price printed on the till operator's invoice while it is in the same item and unit. */
const quotedPrices = (lines: Priced[], o: SaleOrder | null | undefined) => {
  const q = new Map((o?.items ?? []).filter((i) => i.price).map((i) => [unitKey(i), i.price!]));
  return q.size ? lines.map((l) => { const p = q.get(unitKey(asItem(l))); return p ? { ...l, price: p } : l; }) : lines;
};
/** The discount the till operator gave on the invoice printed for an order (with the Till passcode). */
const orderDisc = (o: SaleOrder): Disc => (o.disc ? { amount: o.disc } : 0);
/** The shop admin changed the invoice printed at the till: other items, quantities, units or prices, or another discount. */
const changedFrom = (o: SaleOrder, lines: Priced[], disc: number) => {
  const key = (x: { product_id: string; mult: number; piece: boolean; unit?: string; qty: number; price?: number }) => `${unitKey(x)}:${x.qty}:${x.price}`;
  return disc !== (o.disc ?? 0) || lines.map((l) => key(asItem(l))).sort().join() !== o.items.map(key).sort().join();
};

/** Loads the shop's catalogue from the server and keeps it on the device for offline selling. A big catalogue is
 *  downloaded again only when an item changed (or was added, turned off or deleted), and at least every 30 minutes; the
 *  stock, prices' rate and Settings are fresh every time. Pages come four at a time.
 *  Which catalogue it is: the catalogue version, raised with every change to the items (migration 73); a database without
 *  it yet: how many items and the newest change. */
export async function catalogVersion(): Promise<string> {
  const cv = await supabase.from('catalog_version').select('v').eq('id', 1).maybeSingle();
  if (!cv.error && cv.data) return 'v' + String((cv.data as { v: number }).v);
  const ver = await supabase.from('products').select('updated_at', { count: 'exact' }).eq('active', true).order('updated_at', { ascending: false }).limit(1);
  return `${ver.count ?? ''}|${rows<{ updated_at: string }>(ver)[0]?.updated_at ?? ''}`;
}
export async function refreshSnapshot(shopId: string): Promise<Snapshot> {
  const prev = await getSnapshot(shopId).catch(() => undefined);
  const pv = await catalogVersion();
  const keep = !!prev && prev.pv === pv && prev.products.length > 0 && Date.now() - (prev.full_at ?? 0) < 30 * 60_000;
  const [st, sh, pr, cats, ranks, stockRows] = await Promise.all([
    supabase.from('settings').select('*'), supabase.from('shops').select('*').eq('id', shopId),
    keep ? Promise.resolve(prev!.products) : all<Product>((a, b) => supabase.from('products').select('*').eq('active', true).order('name').order('id').range(a, b)).then((l) => l.map(asSold)),
    supabase.from('categories').select('id,name,seasonal,season_months').order('name'),
    rpc<Rank[]>('item_ranks', { p_shop: shopId }).catch(() => [] as Rank[]),
    all<Pick<StockRow, 'product_id' | 'qty' | 'open_pieces'>>((a, b) => supabase.from('shop_stock').select('product_id,qty,open_pieces').eq('shop_id', shopId).order('product_id').range(a, b)),
  ]);
  const stock: Record<string, { qty: number; open_pieces: number }> = {};
  for (const r of stockRows) stock[r.product_id] = { qty: r.qty, open_pieces: r.open_pieces };
  const products = pr, byId = new Map(products.map((p) => [p.id, p]));
  // sales still waiting in the outbox are not in the server stock yet (orders take no stock)
  for (const e of await outboxAll()) if (e.shop_id === shopId && e.kind !== 'order') for (const it of e.payload.items) {
    const p = byId.get(it.product_id); if (!p) continue;
    stock[p.id] = takeLocal(stock[p.id] ?? { qty: 0, open_pieces: 0 }, it.qty, it.mult, it.piece, p.pieces_per_set);
  }
  const snap: Snapshot = { shop: rows<Shop>(sh)[0], settings: rows<Settings>(st)[0], products, stock, at: Date.now(), categories: rows<Category>(cats), ranks, pv, full_at: keep ? prev!.full_at : Date.now() };
  await setSnapshot(snap);
  return snap;
}

/** The shop admin always sells; a till operator only when the Admin turned on "Till operators sell directly". */
const canSell = (isAdmin: boolean, s: Snapshot | null | undefined) => isAdmin || !!s?.settings.features?.till_sells;

export default function Till() {
  const { profile } = useAuth();
  const toast = useToast(), nav = useNavigate();
  const shopId = profile!.shop_id!, isAdmin = profile!.role === 'shopadmin';
  const [snap, setSnap] = useState<Snapshot | null>(null), [dev, setDev] = useState<Device | null>(null), [problem, setProblem] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]), [dp, setDp] = useState<Disc>(0), [cat, setCat] = useState('All'), [q, setQ] = useState('');
  const [customer, setCustomer] = useState(''), [custDraft, setCustDraft] = useState(''), [editing, setEditing] = useState<SaleOrder | null>(null), [tickets, setTickets] = useState(false);
  const [pick, setPick] = useState<{ pid: string; k: string | null } | null>(null), [check, setCheck] = useState(false), [disc, setDisc] = useState(false), [tok, setTok] = useState<string | null>(null), [askCode, setAskCode] = useState(false), [reject, setReject] = useState<SaleOrder | null>(null);
  // with the Till passcode switch on, a till operator's removing an item, lowering a quantity or clearing the sale waits for the passcode
  const [guard, setGuard] = useState<{ what: string; go: () => void } | null>(null);
  const [last, setLast] = useState<Invoice | null>(null), [view, setView] = useState<Invoice | null>(null), [outbox, setOutbox] = useState<OutboxEntry[]>([]), [flash, setFlash] = useState(false);
  // promo items given free with this cash sale (Shop Admin, with the switch on): sent just after the sale, not invoiced
  const [promoLn, setPromoLn] = useState<Record<string, string>>({}), [promoPick, setPromoPick] = useState(false);
  const [cashFor, setCashFor] = useState<{ total: number; info: string; prints?: boolean; rewards?: boolean; rwOpen?: boolean; go: (pay: PayIn, rw: RewardsOut | null) => Promise<boolean>; cancel: () => void } | null>(null);
  // the highlighted line (n changes on every scan, so the same line flashes and scrolls into view again)
  const [sel, setSel] = useState<{ k: string; n: number } | null>(null), [parked, setParkedList] = useState<Parked[]>([]), [showParked, setShowParked] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const busy = useRef(false), scan = useRef<HTMLInputElement>(null), custIn = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => setSlot(document.getElementById('topslot')), []);
  // the sale on the till: its id and when it started. It is kept on the device with every change and sent to the server
  // until it is sold, parked or cleared, so a refresh brings it back and it cannot disappear unseen
  const uid = profile!.id, saleRef = useRef<{ id: string; t: string }>({ id: crypto.randomUUID(), t: '' }), ending = useRef<null | 'done' | 'parked' | 'cleared'>(null), lastSale = useRef<OpenSync | null>(null);
  const [restored, setRestored] = useState(false), cartRef = useRef(cart), parkedRef = useRef(parked);
  cartRef.current = cart; parkedRef.current = parked;
  useEffect(() => {
    void Promise.all([getParked(shopId).catch(() => [] as Parked[]), getOpenSale(shopId, uid).catch(() => undefined)]).then(([pk, o]) => {
      setParkedList(pk); parkedRef.current = pk;
      if (o?.lines.length) { saleRef.current = { id: o.id, t: o.t }; setCart(o.lines); setDp(o.dp); setCustomer(o.customer); setTok(o.tok ?? null); }
      setRestored(true);
    });
  }, [shopId, uid]);
  // only the sale list scrolls to the highlighted line, never the page
  useEffect(() => {
    const el = sel && document.getElementById('ln-' + sel.k), box = el?.parentElement; if (!el || !box) return;
    const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (r.top < b.top) box.scrollTop -= b.top - r.top + 4; else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 4;
  }, [sel]);
  const startOfDay = useMemo(() => new Date(today() + 'T00:00:00').toISOString(), []);
  const orders = useOrders(isAdmin ? 'pending' : 'all', isAdmin ? undefined : startOfDay);
  const dels = useDeliveries(shopId, isAdmin);

  const loadOutbox = useCallback(() => { void outboxAll().then((l) => setOutbox(l.filter((e) => e.shop_id === shopId))); }, [shopId]);
  const load = useCallback(async () => {
    // what is on the device comes first, so the till sells at once even when the network hangs
    const local = await getSnapshot(shopId), known = await getDevice(shopId);
    if (local) setSnap(local);
    if (known) setDev(known);
    if (!navigator.onLine) {
      if (!local) setProblem('This till has not been connected yet. Connect to the internet once to load the items and register the till.');
      else if (!known) setProblem('Connect to the internet once to register this till.');
      return;
    }
    try {
      const fresh = await refreshSnapshot(shopId); setSnap(fresh);
      // every till registers: the till operator's till numbers the invoices it prints for its orders
      setDev(await registerOnce(shopId, known?.id ?? null));
      setProblem('');
    } catch (e) {
      if (!isNetworkError(e)) setProblem((e as Error).message);
      else if (!local) setProblem('This till has not been connected yet. Connect to the internet once to load the items and register the till.');
      else if (!known) setProblem('Connect to the internet once to register this till.');
    }
  }, [shopId, isAdmin]);
  useEffect(() => {
    void load(); startSync(); loadOutbox(); void flushOpen();
    // the stock as the server has it (the other tills' sales, goods in) every 5 minutes: this till's own sales come off
    // its stock at once, so a shorter wait only loads the database with whole stock lists
    let lastAt = Date.now();
    const fresh = () => { if (!navigator.onLine) return; lastAt = Date.now(); void refreshSnapshot(shopId).then(setSnap).catch(() => {}); };
    const t = setInterval(fresh, 5 * 60_000);
    // a change to the items (a new price…) is heard at once and the items come again within seconds; each till waits a
    // moment of its own so they do not all download at the same instant, and a burst of changes downloads once
    let soon: ReturnType<typeof setTimeout> | undefined;
    const live = supabase.channel('catalog-' + shopId)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'catalog_version' }, () => { clearTimeout(soon); soon = setTimeout(fresh, 1000 + Math.random() * 2000); })
      .subscribe();
    // back on the till's tab: prices and Settings (the invoice message too) as they are now; not again within a minute,
    // so going back and forth between tabs (or the print window) does not download everything each time
    const seen = () => { if (document.visibilityState === 'visible' && Date.now() - lastAt > 60_000) fresh(); };
    document.addEventListener('visibilitychange', seen);
    const on = () => void load();
    const upd = () => { loadOutbox(); void orders.refetch(); };
    addEventListener('online', on); addEventListener('sim-outbox', upd);
    return () => { clearInterval(t); clearTimeout(soon); void supabase.removeChannel(live); document.removeEventListener('visibilitychange', seen); removeEventListener('online', on); removeEventListener('sim-outbox', upd); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, loadOutbox, shopId]);
  // switches from Settings: walk-in sales without a name, and barcode scanning
  const optCust = !!snap?.settings.features?.customer_optional, codes = !!snap?.settings.features?.barcode, ready = !!customer || optCust, sells = canSell(isAdmin, snap), cashIn = !!snap?.settings.features?.cash_change, usdPay = !!snap?.settings.features?.usd_pay, cashStep = cashIn || usdPay;
  useEffect(() => { if (!customer) setTimeout(() => (optCust ? scan : custIn).current?.focus(), 50); }, [customer, optCust]);

  const byId = useMemo(() => new Map((snap?.products ?? []).map((p) => [p.id, p])), [snap]);
  const rate = snap?.settings.rate ?? 0, vat = snap?.settings.vat ?? 0;
  const priced = useMemo(() => cartPriced(cart.filter((l) => byId.has(l.pid)), byId, rate), [cart, byId, rate]);
  const T = totals(priced, dp, vat);
  // a sale as the server keeps it: its lines with names and prices, its total
  const record = (status: OpenSync['status'], o: { id: string; t: string; customer: string; lines: CartLine[]; dp: Disc; tok?: string | null }, reason?: string): OpenSync => {
    const pr = cartPriced(o.lines.filter((l) => byId.has(l.pid)), byId, rate), S = totals(pr, o.dp, vat);
    const lines: SyncLine[] = pr.map((l) => ({ pid: l.pid, ui: l.ui, qty: l.qty, name: l.p.name, unit: l.u.piece ? 'piece' : unitLabel(l.u), price: l.price, line: lineAmount(l.price, l.qty) }));
    return { id: o.id, status, t: o.t || new Date().toISOString(), customer: o.customer, lines, disc: o.dp, tok: o.tok ?? null, total: S.total, items: S.count, device_id: dev?.id ?? null, reason };
  };
  // every change of the sale: kept on the device at once, and sent to the server. When the sale goes, the server is told
  // how: sold, parked, or cleared (the Clear button, or every item taken off one by one)
  useEffect(() => {
    if (!restored || !snap) return;
    if (cart.length) {
      if (!saleRef.current.t) saleRef.current.t = new Date().toISOString();
      const o = { ...saleRef.current, customer, lines: cart, dp, tok };
      void setOpenSale(shopId, uid, o).catch(() => undefined);
      const rec = record('open', o); lastSale.current = rec; queueOpen(rec);
    } else {
      void delOpenSale(shopId, uid).catch(() => undefined);
      const prev = lastSale.current, why = ending.current; lastSale.current = null; ending.current = null;
      if (prev && why !== 'parked') queueOpen({ ...prev, status: why === 'done' ? 'done' : 'cleared', reason: why ? undefined : 'every item taken off the sale' }, why === 'done' ? 1200 : 0);
      if (prev && !why) saleRef.current = { id: crypto.randomUUID(), t: '' };
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, dp, customer, tok, restored, !!snap]);
  // once the till is registered: the parked sales already on the device go to the server too, and the sales this till
  // operator left open elsewhere, or parked on this till, come back (after the browser was cleared, or on another device)
  const pulled = useRef(false);
  useEffect(() => {
    if (!restored || !snap || !dev || pulled.current) return;
    pulled.current = true;
    for (const x of parkedRef.current) queueOpen(record('parked', x));
    void serverOpenSales(dev.id).then((l) => {
      const have = new Set([saleRef.current.id, ...parkedRef.current.map((x) => x.id)]), back = l.filter((x) => !have.has(x.id));
      if (!back.length) return;
      const asParked = (x: ServerSale): Parked => ({ id: x.id, t: x.started_at, customer: x.customer, lines: x.lines.map(({ pid, ui, qty }) => ({ pid, ui, qty })), dp: x.disc ?? 0, total: x.total, count: x.items, by: x.user_name, tok: x.tok });
      const mine = !cartRef.current.length ? back.find((x) => x.status === 'open' && x.mine) : undefined, rest = back.filter((x) => x !== mine);
      if (mine) { const p = asParked(mine); saleRef.current = { id: p.id, t: p.t }; setCart(p.lines); setDp(p.dp); setCustomer(p.customer); setTok(p.tok ?? null); }
      if (rest.length) { const add = rest.map(asParked); saveParked([...parkedRef.current, ...add]); add.forEach((x) => queueOpen(record('parked', x))); }
      toast(`${back.length === 1 ? 'A sale' : back.length + ' sales'} not finished came back${mine ? ': it is on the till' : ''}${rest.length ? `${mine ? ', the rest' : ''} in Parked` : ''}.`, 'warn');
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored, !!snap, dev?.id]);
  // a parked sale the Shop Admin or the Admin closed leaves Parked
  useEffect(() => {
    const f = (e: Event) => { const ids = new Set((e as CustomEvent<string[]>).detail), l = parkedRef.current; if (l.some((x) => ids.has(x.id))) saveParked(l.filter((x) => !ids.has(x.id))); };
    addEventListener('sim-open-closed', f); return () => removeEventListener('sim-open-closed', f);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // the Till passcode (Settings): a till operator needs it for a discount and to take anything off a sale
  const locked = !isAdmin && !!snap?.settings.features?.till_passcode;
  // "Discounts only" (Settings): taking anything off a sale needs no passcode
  const guardOn = locked && !snap?.settings.features?.till_passcode_disc;
  const guarded = (what: string, go: () => void) => { if (guardOn) setGuard({ what, go }); else go(); };
  const lineText = (k: string, n?: number) => { const l = priced.find((x) => keyOf(x) === k); return l ? `${n ?? l.qty} ${unitLabel(l.u)} ${l.p.name}` : 'an item'; };
  // what the sale already takes of each item (pcs), worked out once per change of the sale, not once per tile
  const inCart = useMemo(() => { const m = new Map<string, number>(); for (const l of priced) if (!l.u.piece) m.set(l.pid, (m.get(l.pid) ?? 0) + l.u.mult * l.qty); return m; }, [priced]);
  const left = (p: Product) => (snap?.stock[p.id]?.qty ?? 0) - (inCart.get(p.id) ?? 0);
  // the catalogue in its order (best sellers first), its categories and the "Hot" items: once per catalogue, not per key typed
  const sorted = useMemo(() => hotSort(snap?.products ?? [], snap?.ranks), [snap?.products, snap?.ranks]);
  const hot = useMemo(() => hotSet(snap?.ranks), [snap?.ranks]);
  const cats = useMemo(() => {
    const used = new Set((snap?.products ?? []).map((p) => p.category));
    return ['All', ...(snap?.categories?.length ? snap.categories.map((c) => c.name).filter((c) => used.has(c)) : [...used].sort())];
  }, [snap?.products, snap?.categories]);
  const names = useMemo(() => sorted.map((p) => (p.name + ' ' + p.category).toLowerCase()), [sorted]);
  // the tiles follow the search a moment after the keys (typing never waits for them); a barcode being scanned (digits
  // only) goes straight into the sale on Enter without filtering them, digits typed by hand ("2025") filter after a pause
  const ql = useItemSearch(q, codes).trim().toLowerCase();
  const list = useMemo(() => sorted.filter((p, i) => (cat === 'All' || p.category === cat) && (!ql || names[i].includes(ql))), [sorted, names, cat, ql]);
  // only the first tiles are drawn (a big catalogue would take seconds); "Show more" draws more, a search finds any item
  const [shown, setShown] = useState(TILES);
  useEffect(() => setShown(TILES), [cat, ql]);
  const failed = outbox.filter((e) => e.error);
  // orders already approved on this till but not yet sent are hidden from the review list
  const approvedHere = new Set(outbox.flatMap((e) => (e.kind !== 'order' && e.payload.order_id ? [e.payload.order_id] : [])));
  const toReview = (orders.data ?? []).filter((o) => o.status === 'pending' && !approvedHere.has(o.id));
  const [rq, setRq] = useState('');
  const toReceive = (dels.data ?? []).filter((d) => d.status === 'pending').length;
  const orderTotal = (o: SaleOrder) => o.total ?? o.items.reduce((s, it) => { const p = byId.get(it.product_id); if (!p) return s; const u = unitsOf(p)[unitIndex(p, it)]; return s + (u ? toCDF(u.usd, rate) * it.qty : 0); }, 0);
  // searching the orders waiting for review: customer, invoice number, till operator, an item on it, or the amount.
  // It reads orderTotal, so it has to come after it.
  const rql = rq.trim().toLowerCase();
  const waiting = !rql ? toReview : toReview.filter((o) => [custName(o.customer), o.invoice_no ?? orderRef(o.id), o.created_by_name,
    String(orderTotal(o)), ...o.items.map((i) => byId.get(i.product_id)?.name ?? '')].join(' ').toLowerCase().includes(rql));

  const startCustomer = () => { const c = custDraft.trim().replace(/\s+/g, ' ').slice(0, 60); if (!c) { if (optCust) scan.current?.focus(); else toast('Type the customer name, then press Enter', 'warn'); return; } setCustomer(c); setCustDraft(''); setTimeout(() => scan.current?.focus(), 50); };
  // why the sale leaves the till: sold (or sent for approval), parked, or cleared; the next sale gets a new id
  const resetSale = (why: 'done' | 'parked' | 'cleared' = 'cleared') => { ending.current = why; saleRef.current = { id: crypto.randomUUID(), t: '' }; setCart([]); setDp(0); setTok(null); setCustomer(''); setSel(null); setPromoLn({}); };
  const hi = (k: string) => { setSel((s) => ({ k, n: (s?.n ?? 0) + 1 })); setFlash(true); setTimeout(() => setFlash(false), 600); };
  // "Sell only what is in stock" (Settings): nothing beyond what the shop holds goes into the sale
  const stockOnly = !!snap?.settings.features?.stock_only;
  // till operators see the shop's stock and print price tickets only when the Admin allows it in Settings
  const seeStock = isAdmin || !!snap?.settings.features?.till_stock, tickets0 = isAdmin || !!snap?.settings.features?.till_tickets;
  const noRoom = (pid: string, more: number) => {
    if (!stockOnly || more <= 0) return false;
    const p = byId.get(pid); if (!p) return false;
    const lf = left(p); if (more <= lf + 1e-9) return false;
    const u = p.by_weight ? 'kg' : p.stock_unit, inSale = inCart.get(pid) ?? 0, r3 = (x: number) => Math.round(x * 1000) / 1000;
    toast(!seeStock ? `${p.name}: not enough in the shop` : lf > 0 ? `${p.name}: only ${r3(lf)} more ${u} in the shop` : inSale > 0 ? `${p.name}: the shop has ${r3(inSale)} ${u}, all already in this sale` : `${p.name}: none left in the shop. It cannot be sold until stock comes in`, 'bad');
    return true;
  };
  const lineU = (k: string) => priced.find((x) => keyOf(x) === k)?.u;
  const add = (pid: string, ui?: number) => {
    if (!ready) { toast('Type the customer name first', 'warn'); custIn.current?.focus(); return; }
    const p = byId.get(pid); if (!p) return;
    const us = unitsOf(p);
    if (!us.length) { toast(`${p.name} has no price yet`, 'warn'); return; }
    if (ui === undefined && us.length > 1) { setPick({ pid, k: null }); return; }
    const i = ui ?? 0;
    if (!us[i].piece && noRoom(pid, p.by_weight && cart.some((x) => x.pid === pid && x.ui === i) ? 0 : us[i].mult)) return;
    // a new line goes at the bottom, as on the receipt; scanning it again adds 1 to its line. An item sold by weight
    // comes in at 1 kg and its weight box takes the cursor, to type the weight (scanning it again goes back to that box)
    setCart((c) => { const l = c.find((x) => x.pid === pid && x.ui === i); return l ? (p.by_weight ? c : c.map((x) => (x === l ? { ...x, qty: x.qty + 1 } : x))) : [...c, { pid, ui: i, qty: 1 }]; });
    hi(keyOf({ pid, ui: i }));
    if (p.by_weight) setTimeout(() => { const el = document.getElementById('q-' + keyOf({ pid, ui: i })) as HTMLInputElement | null; el?.focus(); el?.select(); }, 60);
    if (seeStock && !us[i].piece && left(p) - us[i].mult < 0) toast(`${p.name}: selling on order, the shop is ${Math.abs(left(p) - us[i].mult)} short`, 'warn');
  };
  const addRef = useRef(add); addRef.current = add;
  const tap = useCallback((pid: string) => addRef.current(pid), []);
  // a USB scanner types the barcode and presses Enter: the item goes into the sale as 1 pc (or 1 set)
  const scanned = () => {
    const code = q.trim(); if (!codes || !code) return;
    const p = findByCode(snap?.products ?? [], code);
    if (p) { add(p.id, 0); setQ(''); }
    else if (/^\d{6,}$/.test(code)) { toast(`No item has the barcode ${code}`, 'warn'); setQ(''); }
  };
  // removing the highlighted line moves the highlight to the line above it
  const remove = (k: string) => {
    const ks = priced.map(keyOf), at = ks.indexOf(k), nk = ks[at - 1] ?? ks[at + 1];
    setCart((c) => { const n = c.filter((x) => keyOf(x) !== k); if (!n.length) setDp(0); return n; });
    if (!sel || sel.k === k) setSel(nk ? { k: nk, n: (sel?.n ?? 0) + 1 } : null);
  };
  const step = (k: string, d: number) => {
    const l = cart.find((x) => keyOf(x) === k); if (!l) return;
    if (l.qty + d <= 0) { guarded(`removed ${lineText(k)} from the sale`, () => remove(k)); return; }
    const go = () => { setCart((c) => c.map((x) => (keyOf(x) === k ? { ...x, qty: r3q(x.qty + d) } : x))); hi(k); };
    const u = lineU(k); if (d > 0 && u && !u.piece && noRoom(l.pid, u.mult * d)) return;
    if (d < 0) guarded(`lowered ${lineText(k)} to ${r3q(l.qty + d)}`, go); else go();
  };
  // a quantity typed in the line's box, for an item bought many at a time
  const setQty = (k: string, n: number) => {
    const l = cart.find((x) => keyOf(x) === k), go = () => { setCart((c) => c.map((x) => (keyOf(x) === k ? { ...x, qty: n } : x))); hi(k); };
    const u = lineU(k); if (l && u && !u.piece && n > l.qty && noRoom(l.pid, u.mult * (n - l.qty))) return;
    if (l && n < l.qty) guarded(`lowered ${lineText(k)} to ${n}`, go); else go();
  };
  const setUnit = (k: string, ui: number) => {
    const l = cart.find((x) => keyOf(x) === k); if (!l || l.ui === ui) return;
    const p0 = byId.get(l.pid), u0 = lineU(k), u1 = p0 ? unitsOf(p0)[ui] : undefined;
    if (u0 && u1 && !u1.piece && noRoom(l.pid, u1.mult * l.qty - (u0.piece ? 0 : u0.mult * l.qty))) return;
    const nk = keyOf({ pid: l.pid, ui });
    setCart((c) => { const same = c.find((x) => keyOf(x) === nk); return same ? c.flatMap((x) => (keyOf(x) === k ? [] : x === same ? [{ ...x, qty: x.qty + l.qty }] : [x])) : c.map((x) => (keyOf(x) === k ? { ...x, ui } : x)); });
    hi(nk);
  };
  // the arrow keys in the search box walk through the sale, to check it line by line
  const move = (d: number) => {
    const ks = priced.map(keyOf); if (!ks.length) return;
    const at = sel ? ks.indexOf(sel.k) : -1, i = at < 0 ? (d > 0 ? 0 : ks.length - 1) : Math.min(ks.length - 1, Math.max(0, at + d));
    setSel({ k: ks[i], n: (sel?.n ?? 0) + 1 });
  };

  // an order's lines as cart lines, at today's prices; lines whose unit no longer exists are reported
  const orderLines = (o: SaleOrder) => {
    const lines: CartLine[] = [], missing: string[] = [];
    for (const it of o.items) {
      const p = byId.get(it.product_id); if (!p) { missing.push('an item no longer sold'); continue; }
      const ui = unitIndex(p, it);
      if (ui < 0) missing.push(p.name); else lines.push({ pid: p.id, ui, qty: it.qty });
    }
    return { lines, missing };
  };

  // the Admin's Settings: one copy of each invoice (the customer's) instead of two
  const oneCopy = !!snap?.settings.features?.one_copy;
  // the Admin's Settings: the Shop Admin gives promo items free with cash sales
  const cashPromoOn = isAdmin && !!snap?.settings.features?.cash_promo;
  // the Admin's Settings: loyalty cards, with Rewards in the payment window
  const loyaltyOn = !!snap?.settings.features?.loyalty;
  // a dollar at the till is worth the internal rate, not the sales rate the goods are priced at
  const usdRate = snap ? bookRate(snap.settings) : 0;
  // a till operator's discount goes with the token of their Till passcode entry; no discount, nothing is sent
  const tillDisc = (d: Disc, amount: number) => (amount > 0 ? { ...(typeof d === 'number' ? { disc_pct: d } : { disc: amount }), discount_token: tok ?? undefined } : {});
  // till operator: the invoice prints here (customer and shop copies) and goes to the shop admin with the order;
  // nothing is sold and no stock moves until the shop admin approves it, which prints nothing unless it is changed
  const sendOrder = async () => {
    if (busy.current || !priced.length || !ready || !snap) return;
    if (overLimit(T)) { toast(discProblem(dp, T.gross), 'warn'); return; }
    if (!dev) { toast('Connect to the internet once to register this till', 'bad'); return; }
    busy.current = true;
    try {
      const id = crypto.randomUUID(), t = new Date().toISOString(), no = await nextInvoiceNo(dev);
      const items = priced.map((l) => ({ product_id: l.pid, name: l.p.name, unit: l.u.piece ? 'piece' : l.u.u, mult: l.u.piece ? 0 : l.u.mult, piece: !!l.u.piece, qty: l.qty, price: l.price, line: lineAmount(l.price, l.qty) }));
      const inv: Invoice = { id, no, shop_id: shopId, cashier_id: profile!.id, cashier_name: profile!.name, t, rate, vat_rate: vat, gross: T.gross, disc_pct: T.pct, disc: T.disc, total: T.total, vat: T.vat, ht: T.ht,
        tendered: T.total, change: 0, copies: oneCopy ? 1 : 2, printed: oneCopy ? 1 : 2, items, edits: [], synced: false, customer, order_id: id, prepared_by_name: null };
      await outboxPut({ kind: 'order', id, t, shop_id: shopId, tries: 0, total: T.total, created_by: profile!.id,
        payload: { id, customer, t, no, device_id: dev.id, rate, vat_rate: vat, ...tillDisc(dp, T.disc), items: items.map(({ product_id, unit, mult, piece, qty, price }) => ({ product_id, unit, mult, piece, qty, price })) } });
      // sent: the sale kept on the device goes at once, so a crash while printing cannot bring it back to sell again
      void delOpenSale(shopId, uid).catch(() => undefined);
      printHTML(saleCopies(inv, snap.settings.company, snap.shop, false, oneCopy));
      toast(`Invoice ${no} for ${custName(customer)}, ${fCDF(T.total)}, printed and sent to the shop admin for approval.`);
      resetSale('done'); void syncOutbox();
    } finally { busy.current = false; }
  };

  // shop admin: a sale is saved on the device, printed, then sent to the server (works offline too).
  // Approving an order takes the stock and completes the invoice the till operator printed, with its number:
  // nothing prints unless the shop admin changed it (then the corrected invoice prints with the same number).
  // An order from a till with the old app has no invoice yet: it gets one from this till and prints here.
  // with the cash step on, pay is what the customer handed over (Francs and maybe dollars); otherwise the exact total in Francs
  const sell = async (lines: CartLine[], disc: Disc, cust: string, order: SaleOrder | null, pay?: PayIn, rw?: RewardsOut | null) => {
    if (busy.current || !snap || (!cust && !optCust)) return false;
    if (!dev) { toast('Connect to the internet once to register this till', 'bad'); return false; }
    const pr = quotedPrices(cartPriced(lines.filter((l) => byId.has(l.pid)), byId, rate), order);
    if (!pr.length) return false;
    const S = withPoints(totals(pr, disc, vat), rw?.pts_cdf ?? 0, vat), tillInv = order?.invoice_no && order.device_id ? order : null, revised = !!tillInv && changedFrom(tillInv, pr, S.disc);
    if (overLimit(S)) { toast(discProblem(disc, S.gross), 'warn'); return false; }
    busy.current = true;
    try {
      const tend = pay?.tendered ?? S.total, usd = pay && pay.paid_usd > 0 ? pay : null;
      if (tend < S.total) { toast(`Cash received is less than the total, ${fCDF(S.total)}`, 'warn'); return false; }
      const no = tillInv ? tillInv.invoice_no! : await nextInvoiceNo(dev), id = tillInv ? tillInv.id : crypto.randomUUID(), t = new Date().toISOString();
      const items = pr.map((l) => ({ product_id: l.pid, name: l.p.name, unit: l.u.piece ? 'piece' : l.u.u, mult: l.u.piece ? 0 : l.u.mult, piece: !!l.u.piece, qty: l.qty, price: l.price, line: lineAmount(l.price, l.qty) }));
      const inv: Invoice = { id, no, shop_id: shopId, cashier_id: profile!.id, cashier_name: profile!.name, t, rate, vat_rate: vat, gross: S.gross, disc_pct: S.pct, disc: S.disc, total: S.total, vat: S.vat, ht: S.ht, tendered: tend, change: tend - S.total, paid_usd: usd?.paid_usd ?? 0, paid_cdf: usd ? usd.paid_cdf : tend, change_usd: usd?.change_usd ?? 0, change_cdf: tend - S.total - Math.round((usd?.change_usd ?? 0) * (usd?.usd_rate ?? rate)), usd_rate: usd ? usd.usd_rate : null, copies: oneCopy ? 1 : 2, printed: oneCopy ? 1 : 2, items, edits: [], synced: false,
        customer: cust, order_id: order?.id ?? null, prepared_by_name: order?.created_by_name ?? null, revised_from: revised ? tillInv!.total ?? null : null,
        ...(rw ? { loyalty_no: rw.no, loyalty_name: rw.name || null, points_used: rw.points_used, points_cdf: rw.pts_cdf, points_earned: rw.earned, points_balance: rw.balance } : {}) };
      await outboxPut({ id, t, shop_id: shopId, tries: 0, invoice: inv, payload: { id, no, device_id: tillInv ? tillInv.device_id! : dev.id, cashier_id: profile!.id, t, rate, vat_rate: vat, ...(isAdmin ? (typeof disc === 'number' ? { disc_pct: disc } : { disc: S.disc }) : tillDisc(disc, S.disc)), tendered: tend, ...(usd ? { paid_usd: usd.paid_usd, paid_cdf: usd.paid_cdf, change_usd: usd.change_usd, usd_rate: usd.usd_rate } : {}), ...(rw ? { loyalty_no: rw.no, loyalty_name: rw.name || null, points_used: rw.points_used, point_value: rw.point_value } : {}), customer: cust, order_id: order?.id ?? null, items: items.map(({ product_id, unit, mult, piece, qty, price }) => ({ product_id, unit, mult, piece, qty, price })) } });
      // sold: the sale kept on the device goes at once, so a crash while printing cannot bring it back to sell again
      if (!order) void delOpenSale(shopId, uid).catch(() => undefined);
      const stock = { ...snap.stock };
      for (const l of pr) stock[l.pid] = takeLocal(stock[l.pid] ?? { qty: 0, open_pieces: 0 }, l.qty, l.u.piece ? 0 : l.u.mult, !!l.u.piece, l.p.pieces_per_set);
      // promo items with the sale: out of the till's stock now, recorded on the server just after (it needs the connection)
      const promo = cashPromoOn ? promoLines(promoLn) : [];
      for (const l of promo) { const p = byId.get(l.product_id); if (p) stock[p.id] = takeLocal(stock[p.id] ?? { qty: 0, open_pieces: 0 }, l.qty, 1, false, p.pieces_per_set); }
      const next = { ...snap, stock }; setSnap(next); void setSnapshot(next);
      if (!tillInv || revised) printHTML(saleCopies(inv, snap.settings.company, snap.shop, cashStep, oneCopy));
      setLast(inv);
      if (promo.length) {
        if (!navigator.onLine) toast(`Sale ${no} done. The promo items were not recorded: they need the internet connection. Give them again once online.`, 'warn');
        else void rpc<{ no: string; value: number }>('give_cash_promo', { p: { invoice_no: no, rate, lines: promo } })
          .then((r) => toast(`Promo ${r.no} with ${no}: ${promo.reduce((a, l) => a + l.qty, 0)} pcs, free, not invoiced and not in the cash`))
          .catch((e: Error) => toast(`Sale ${no} done, but the promo items were not recorded: ${e.message}`, 'bad'));
      }
      const chg = inv.change > 0 ? ` Change ${changeText(inv)}.` : '';
      toast(tillInv ? (revised ? `Invoice ${no} for ${custName(cust)} changed and approved, ${fCDF(S.total)}.${chg} Printing the corrected invoice; the copy printed at the till is void.` : `Invoice ${no} for ${custName(cust)} approved, ${fCDF(S.total)}.${chg} Sale complete, nothing to print.`)
        : order ? `Order ${orderRef(order.id)} for ${custName(cust)} approved as ${no}, ${fCDF(S.total)}.${chg} Printing the invoice.` : `Sale ${no} for ${custName(cust)} done, ${fCDF(S.total)}.${chg} Printing.`);
      void syncOutbox();
      return true;
    } finally { busy.current = false; }
  };
  // with the cash step on, the payment window asks what the customer hands over; otherwise the sale prints at once
  // with loyalty cards on, the payment window always opens: Rewards is there. F5 on the till opens it at Rewards
  const pay = (rwOpen = false) => {
    if (!priced.length || !ready) return;
    if (!cashStep && !loyaltyOn) { void sell(cart, dp, customer, null).then((ok) => { if (ok) resetSale('done'); }); return; }
    setCashFor({ total: T.total, rewards: loyaltyOn, rwOpen, info: `${custName(customer)} · ${T.count} ${T.count === 1 ? 'item' : 'items'}`, go: async (t, rw) => { const ok = await sell(cart, dp, customer, null, t, rw); if (ok) resetSale('done'); return ok; }, cancel: () => {} });
  };
  const payRef = useRef(pay); payRef.current = pay;
  useEffect(() => {
    if (!loyaltyOn || cashFor) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'F5') { e.preventDefault(); payRef.current(true); } };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [loyaltyOn, cashFor]);
  // approving an order: with the switch on, the cash received is asked first
  const sellOrder = async (lines: CartLine[], d: Disc, o: SaleOrder) => {
    if (!cashStep) return sell(lines, d, o.customer, o);
    const pr = quotedPrices(cartPriced(lines.filter((l) => byId.has(l.pid)), byId, rate), o), S = totals(pr, d, vat), total = S.total;
    if (overLimit(S)) { toast(discProblem(d, S.gross), 'warn'); return false; }
    const prints = !o.invoice_no || changedFrom(o, pr, S.disc);
    return new Promise<boolean>((done) => setCashFor({ total, prints, info: `${o.invoice_no ? 'Invoice ' + o.invoice_no : 'Order ' + orderRef(o.id)} for ${custName(o.customer)}`, go: async (t) => { const ok = await sell(lines, d, o.customer, o, t); if (ok) done(true); return ok; }, cancel: () => done(false) }));
  };
  // a parked sale waits on this till (it survives a restart) while the next customer is served
  const saveParked = (l: Parked[]) => { setParkedList(l); void setParked(shopId, l); };
  // the sale on the till joins Parked under its own id (the server sees the same sale, now parked)
  const withCurrent = (l: Parked[]) => {
    const x: Parked = { id: saleRef.current.id, t: new Date().toISOString(), customer, lines: cart, dp, total: T.total, count: T.count, by: profile!.name, tok };
    queueOpen(record('parked', { ...x, t: saleRef.current.t || x.t }), 0);
    return [...l, x];
  };
  // with the Till passcode on for taking items off (Settings), parking a sale and bringing one back need it too
  const park = () => {
    if (!priced.length) return;
    if (parked.length >= 20) { toast('20 sales are parked already. Finish or delete one first.', 'warn'); return; }
    guarded(`parked the sale for ${custName(customer)}, ${fCDF(T.total)}`, () => {
      saveParked(withCurrent(parked)); toast(`Sale for ${custName(customer)} parked. Open Parked to finish it.`); resetSale('parked');
      setTimeout(() => (optCust ? scan : custIn).current?.focus(), 50);
    });
  };
  const resumeGuarded = (x: Parked) => { setShowParked(false); guarded(`took back the parked sale for ${custName(x.customer)}, ${fCDF(x.total)}`, () => resume(x)); };
  const resume = (x: Parked) => {
    const rest = parked.filter((y) => y.id !== x.id), swap = priced.length > 0;
    saveParked(swap ? withCurrent(rest) : rest); setTok(x.tok ?? null);
    // the parked sale is the sale on the till again, under its own id
    saleRef.current = { id: x.id, t: x.t };
    const lines = x.lines.filter((l) => byId.has(l.pid));
    setCart(lines); setDp(x.dp); setCustomer(x.customer); setShowParked(false);
    setSel(lines.length ? { k: keyOf(lines[lines.length - 1]), n: (sel?.n ?? 0) + 1 } : null);
    toast(`Sale for ${custName(x.customer)} back on the till${swap ? `; the sale for ${custName(customer)} is parked` : ''}`);
    setTimeout(() => scan.current?.focus(), 50);
  };
  const unpark = (x: Parked) => { if (confirm(`Delete the parked sale for ${custName(x.customer)}, ${fCDF(x.total)}? Nothing was sold.`)) guarded(`deleted the parked sale for ${custName(x.customer)}, ${fCDF(x.total)}`, () => { saveParked(parkedRef.current.filter((y) => y.id !== x.id)); queueOpen(record('cleared', x, 'parked sale deleted'), 0); }); };
  const approve = async (o: SaleOrder) => {
    const { lines, missing } = orderLines(o);
    if (missing.length) { toast(`Open the order with Edit: ${missing.join(', ')} can no longer be sold this way`, 'warn'); setEditing(o); return; }
    await sellOrder(lines, orderDisc(o), o);
  };

  if (!snap) return <div className="card"><Empty i={problem ? 'wifioff' : 'refresh'} t={problem || 'Loading the till'} tall /></div>;
  const st = (p: Product) => snap.stock[p.id] ?? { qty: 0, open_pieces: 0 };
  const myUnsent = outbox.filter((e) => e.kind === 'order');
  const myOrders = sells ? [] : (orders.data ?? []).slice(0, 8);

  // the search box, Price check and Tickets sit in the top bar
  const top = slot ? createPortal(<>
    <div className={`hscan ${ready ? '' : 'off'}`}><Icon n="search" /><input id="scan" ref={scan} autoComplete="off" spellCheck={false} placeholder={codes ? 'Scan a barcode or type part of the item name' : 'Type part of the item name, e.g. lotion'} aria-label="Search items" value={q} onChange={(e) => setQ(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); scanned(); } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); } }} />
      {q ? <button className="hclear" onClick={() => { setQ(''); scan.current?.focus(); }} aria-label="Clear the search"><Icon n="x" /></button> : null}</div>
    <button className="hbtn" onClick={() => setCheck(true)} title="Check a price, including the piece price of a set" aria-label="Price check"><Icon n="tag" /><span>Price check</span></button>
    {tickets0 ? <button className="hbtn" onClick={() => setTickets(true)} title="Print price tickets for the shelves" aria-label="Tickets"><Icon n="printer" /><span>Tickets</span></button> : null}
  </>, slot) : null;

  const pos = (
    <div className="pos"><section className="pos-left">
      {customer ? (
        <div className="custbar on"><Icon n="user" /><span className="cn">Customer: <b id="custname">{customer}</b></span>
          <button className="btn sm" onClick={() => { setCustDraft(customer); setCustomer(''); }}><Icon n="edit" /> Change</button></div>
      ) : (
        <form className="custbar" onSubmit={(e) => { e.preventDefault(); startCustomer(); }}><Icon n="user" />
          <input id="cust" ref={custIn} autoComplete="off" placeholder={optCust ? 'Customer name (optional)' : 'New sale: type the customer name and press Enter'} aria-label="Customer name" value={custDraft} maxLength={60} onChange={(e) => setCustDraft(e.target.value)} />
          <button className="btn primary sm"><Icon n="check" /> Start</button></form>
      )}
      <div className="cats">{cats.map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}><Icon n={c === 'All' ? 'grid' : catIcon(c)} /><span>{c}</span></button>)}</div>
      <div className="pgrid">{list.length ? <>{list.slice(0, shown).map((p) => <Tile key={p.id} p={p} rate={rate} hot={hot.has(p.id)} left={left(p)} onAdd={tap} only={stockOnly} hide={!seeStock} />)}
          {list.length > shown ? <button id="tmore" className="ptile more" onClick={() => setShown((n) => n + TILES * 2)}><Icon n="plus" /><span className="nm">Show {Math.min(TILES * 2, list.length - shown)} more</span><span className="st">{list.length - shown} more items{ql ? ' match' : ''}. Type to find one.</span></button> : null}</>
        : <Empty i="search" t={snap.products.length ? 'No items found. Try another word or another category.' : 'No items yet. The Admin adds them in Inventory.'} />}</div>
    </section>
    <section className="cart" id="cart">
      <div className="cart-h"><b><Icon n="cart" /> {sells ? 'Current sale' : 'New order'}</b><span className="chip">{T.count} {T.count === 1 ? 'item' : 'items'}</span>
        {parked.length ? <button id="parked" className="btn sm ghost" onClick={() => setShowParked(true)} title="Sales put aside on this till"><Icon n="pause" /><span className="lbl">Parked</span><em className="badge">{parked.length}</em></button> : null}
        {sells && last ? <button className="btn sm" onClick={() => setView(last)} title={`Last sale ${last.no}, ${fCDF(last.total)}`} aria-label="Last sale"><Icon n="receipt" /><span className="lbl">Last sale</span></button> : null}
        {cart.length || customer ? <button className="iconbtn dark" onClick={() => (cart.length ? guarded(`cleared the sale for ${custName(customer)}: ${T.count} ${T.count === 1 ? 'item' : 'items'}, ${fCDF(T.total)}`, () => resetSale('cleared')) : resetSale())} title="Clear" aria-label="Clear sale"><Icon n="trash" /></button> : null}</div>
      {priced.length ? <div className="lhead" aria-hidden="true"><span>#</span><span>Item</span><span className="c">Qty</span><span className="r">Price</span><span className="r">Amount</span><span /></div> : null}
      <div className="lines">{priced.length ? priced.map((l, i) => { const k = keyOf(l), on = sel?.k === k, short = seeStock && !l.u.piece && st(l.p).qty - (inCart.get(l.pid) ?? 0) < 0, many = unitsOf(l.p).length > 1; return (
        <div key={k} id={'ln-' + k} className={`line ${on ? 'on' : ''} ${on && flash ? 'flash' : ''}`} onClick={() => { if (!on) setSel({ k, n: (sel?.n ?? 0) + 1 }); }}>
          <span className="no">{i + 1}</span>
          <div className="li"><div className="ln">{l.p.name}</div>{many || short || l.u.u !== 'pcs' ? <div className="lp">{many ? <button className="uchip" onClick={() => setPick({ pid: l.pid, k })} title="Change unit">{unitLabel(l.u)} <Icon n="edit" /></button> : l.u.u !== 'pcs' ? <span className="uchip">{unitLabel(l.u)}</span> : null}{short ? <span className="chip warn">on order</span> : null}</div> : null}</div>
          <div className="qty"><button onClick={() => step(k, -1)} aria-label="One less"><Icon n="minus" /></button><QtyBox id={'q-' + k} name={l.p.name} kg={!!l.p.by_weight} whole={!!l.u.piece} qty={l.qty} label={l.p.by_weight ? `Weight in kg of ${l.p.name}` : `Quantity of ${l.p.name}`} onSet={(n) => setQty(k, n)} onDone={() => scan.current?.focus()} /><button onClick={() => step(k, 1)} aria-label="One more"><Icon n="plus" /></button></div>
          <span className="lpr"><small>× </small>{fNum(l.price)}</span>
          <b className="lt">{fNum(lineAmount(l.price, l.qty))}</b>
          <button className="rm" onClick={(e) => { e.stopPropagation(); guarded(`removed ${lineText(k)} from the sale`, () => remove(k)); }} title="Remove from the sale" aria-label="Remove item"><Icon n="x" /></button></div>); })
        : <Empty i={ready ? 'cart' : 'user'} t={ready ? (codes ? 'Scan or tap an item to add it' : 'Tap an item to add it') : 'Start with the customer name'} tall />}</div>
      <div className="totals">
        <div className="tsum"><div className="sumrows"><div className="row"><span>Subtotal</span><span>{fCDF(T.gross)}</span></div>
          {T.disc ? <div className={`row ${overLimit(T) ? 'bad' : ''}`}><span>Discount {T.pct}%</span><span>- {fCDF(T.disc)}</span></div> : null}
          <div className="row muted"><span>Incl. VAT {vat}%</span><span>{fCDF(T.vat)}</span></div></div>
          <div className="grand"><span>{sells ? 'To pay' : 'Order total'}</span><b>{fCDF(T.total)}</b></div></div>
        {cashPromoOn && sells ? <button type="button" id="promobtn" className={`btn sm full ${promoLines(promoLn).length ? 'primary' : 'ghost'}`} style={{ marginBottom: 8 }} onClick={() => setPromoPick(true)} disabled={!priced.length}>
          <Icon n="gift" /> {promoLines(promoLn).length ? `Promo items: ${promoLines(promoLn).reduce((a, l) => a + l.qty, 0)} pcs, free with this sale` : 'Add promo items, free with this sale'}</button> : null}
        <div className="cact three">
          {/* with the Till passcode switch on, the till operator's Discount button is locked: it opens with the Till passcode from the Admin, once per invoice */}
          {<button id="discbtn" className={`btn ${T.disc ? 'primary' : ''}`} onClick={() => (!locked || tok ? setDisc(true) : setAskCode(true))} disabled={!cart.length} title={!locked || tok ? 'Discount on this invoice, as a percentage or an amount' : 'Discount on this invoice: locked, it opens with the Till passcode'} aria-label="Discount on this invoice"><Icon n={!locked || tok ? 'tag' : 'lock'} /><span>{T.disc ? (typeof dp === 'number' ? `${dp}%` : fNum(T.disc)) : 'Discount'}</span></button>}
          <button id="park" className="btn" onClick={park} disabled={!priced.length} title="Put this sale aside and serve the next customer"><Icon n="pause" /><span>Park sale</span></button>
          {sells
            ? <button id="paybtn" className="paybtn cash" onClick={() => pay()} disabled={!priced.length || !ready}><Icon n="cash" /> {cashStep ? 'Take payment' : 'Take cash and print'}</button>
            : <button className="paybtn" onClick={() => void sendOrder()} disabled={!priced.length || !ready}><Icon n="printer" /> Print invoice and send for approval</button>}</div>
        {!sells && (myUnsent.length || myOrders.length) ? <div className="myorders"><div className="code" style={{ margin: '10px 0 4px', fontWeight: 800 }}>My orders today</div>
          {myUnsent.map((e) => <div key={e.id} className="morow"><span>{e.kind === 'order' ? <>{custName(e.payload.customer)}{e.payload.no ? <span className="code"> {e.payload.no}</span> : null}</> : ''}</span><span className="chip warn">{e.error ? 'Not accepted: ' + e.error : 'Not sent yet'}</span></div>)}
          {myOrders.filter((o) => !myUnsent.some((e) => e.id === o.id)).map((o) => <div key={o.id} className="morow"><span>{custName(o.customer)} <span className="code">{o.invoice_no ?? orderRef(o.id)}, {tm(o.created_at)}</span></span>
            {o.status === 'pending' ? <span className="chip">Waiting for approval</span> : o.status === 'approved' ? <span className="chip ok">Approved</span> : <span className="chip bad" title={o.reason ?? ''}>Rejected{o.invoice_no ? ', invoice void' : ''}{o.reason ? ': ' + o.reason : ''}</span>}</div>)}
        </div> : null}
      </div>
    </section></div>
  );

  // with "Till operators sell directly" on, no orders come in: the review panel shows only when something waits
  const review = isAdmin && (!snap.settings.features?.till_sells || toReview.length > 0 || toReceive > 0);

  return (
    <>
      {top}
      {problem ? <Note i="alert" warn>{problem}</Note> : null}
      {failed.length ? <Note i="alert" warn><span>{failed.length} {failed.length > 1 ? 'entries' : 'entry'} could not be saved on the server: {failed[0].error}. {isAdmin ? 'Check the items and prices, then try again.' : 'Tell the shop admin.'} <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => void syncOutbox().then(loadOutbox)}>Try again</button></span></Note> : null}
      {review ? (
        <div className="tillwrap">{pos}
          <aside className="review" aria-label="Orders for review">
            <div className="cart-h"><b><Icon n="receipt" /> For review</b><span className={`chip ${toReview.length ? 'warn' : ''}`}>{rql ? `${waiting.length} of ${toReview.length}` : toReview.length}</span></div>
            {toReview.length ? <div className="rsearch"><div className="search"><Icon n="search" /><input id="rsearch" placeholder="Search the orders waiting" value={rq} onChange={(e) => setRq(e.target.value)} aria-label="Search the orders waiting for review" />
              {rq ? <button className="iconbtn dark" onClick={() => setRq('')} title="Clear the search" aria-label="Clear the search"><Icon n="x" /></button> : null}</div></div> : null}
            <div className="rl">
              {!navigator.onLine ? <Note i="wifioff" warn>Orders from the till operators arrive when the internet is back.</Note> : null}
              {toReview.length && !waiting.length ? <Empty i="search" t={`No order waiting matches "${rq.trim()}"`} /> : null}
              {waiting.length ? waiting.map((o) => (
                <div key={o.id} className={`rcard ${editing?.id === o.id ? 'on' : ''}`}>
                  <div className="rrow"><b title={custName(o.customer)}>{custName(o.customer)}</b><span className="amt">{fCDF(orderTotal(o))}</span></div>
                  <div className="rrow"><span className="code" style={{ flex: 1 }}>{o.invoice_no ?? orderRef(o.id)} · {o.items.reduce((s, i) => s + i.qty, 0)} items · {o.created_by_name.split(' ')[0]}, {tm(o.created_at)}{o.disc ? <> · <b>discount {fCDF(o.disc)}</b></> : null}</span>
                    <button className="rbtn ok" title="Approve this order" aria-label={`Approve order for ${custName(o.customer)}`} onClick={() => void approve(o)}><Icon n="check" /></button>
                    <button className="rbtn bad" title="Reject this order" aria-label={`Reject order for ${custName(o.customer)}`} onClick={() => setReject(o)}><Icon n="x" /></button>
                    <button className="rbtn ed" title="Check and change before approving" aria-label={`Edit order for ${custName(o.customer)}`} onClick={() => setEditing(o)}><Icon n="edit" /></button></div>
                </div>)) : toReview.length ? null : <Empty i="check" t={orders.isLoading ? 'Loading' : 'No orders waiting'} />}
              {toReceive ? <button className="rcard" style={{ width: '100%', textAlign: 'left', cursor: 'pointer', background: 'var(--warn-l)' }} onClick={() => nav('/received')}><b><Icon n="truck" /> {toReceive} deliver{toReceive > 1 ? 'ies' : 'y'} to receive</b><div className="code">From the central store. Open to check and approve.</div></button> : null}
            </div>
          </aside>
        </div>
      ) : pos}

      {pick ? (() => { const p = byId.get(pick.pid)!, s = st(p); return (
        <Modal title={pick.k ? 'Change the unit' : 'How is it sold?'} icon={p.is_bundle ? 'gift' : 'layers'} onClose={() => setPick(null)} foot={<button className="btn" onClick={() => setPick(null)}>Cancel</button>}>
          <p><b>{p.name}</b>{seeStock ? <><br /><span className="code">{s.qty >= 0 ? s.qty : Math.abs(s.qty) + ' on order'} {p.stock_unit} in the shop{p.is_bundle ? `, ${s.open_pieces} pieces sold from an open set` : ''}</span></> : null}</p>
          <div className="ugrid">{unitsOf(p).map((u, i) => ({ u, i })).sort((a, b) => a.u.mult - b.u.mult).map(({ u, i }) => <button key={i} className="ubtn" onClick={() => { setPick(null); if (pick.k) setUnit(pick.k, i); else add(pick.pid, i); }}><b>{unitLabel(u)}</b><span>{unitNote(p, u)}</span><em>{fCDF(toCDF(u.usd, rate))}</em><Rounded by={roundedBy(u.usd, rate)} /></button>)}</div>
          {p.is_bundle ? <Note i="tag">The piece price is the last price set by the Admin. It cannot be changed at the shop.</Note> : null}
        </Modal>); })() : null}
      {check ? <PriceCheck products={snap.products} stock={seeStock ? snap.stock : null} rate={rate} onClose={() => setCheck(false)} /> : null}
      {guard ? <TillPassModal what={guard.what} onOk={() => { const g = guard; setGuard(null); g.go(); scan.current?.focus(); }} onClose={() => setGuard(null)} /> : null}
      {askCode ? <DiscCodeModal onOpen={(t) => { setTok(t); setAskCode(false); setDisc(true); }} onClose={() => setAskCode(false)} /> : null}
      {disc ? <DiscModal v={dp} gross={T.gross} onApply={(v) => { setDp(v); setDisc(false); }} onClose={() => setDisc(false)} /> : null}
      {reject ? <RejectModal o={reject} onClose={() => setReject(null)} onDone={() => { if (editing?.id === reject.id) setEditing(null); setReject(null); void orders.refetch(); }} /> : null}
      {editing ? <OrderEditor o={editing} init={orderLines(editing)} byId={byId} snap={snap} onClose={() => setEditing(null)} onReject={() => { setReject(editing); }} onApprove={async (lines, d) => { if (await sellOrder(lines, d, editing)) setEditing(null); }} /> : null}
      {cashFor ? <CashModal total={cashFor.total} info={cashFor.info} prints={cashFor.prints !== false} rate={rate} usdRate={usdRate} usdPay={usdPay} cash={cashStep} rwFirst={!!cashFor.rwOpen} loyalty={cashFor.rewards && snap ? { pointValue: Number(snap.settings.point_value ?? 10) } : null}
        onClose={() => { cashFor.cancel(); setCashFor(null); }} onPay={async (p, rw) => { if (await cashFor.go(p, rw)) setCashFor(null); }} /> : null}
      {promoPick && snap ? <Modal title="Promo items with this sale" icon="gift" wide onClose={() => setPromoPick(false)} foot={<><button className="btn" onClick={() => { setPromoLn({}); setPromoPick(false); }}>Clear</button><button className="btn primary" id="promook" onClick={() => {
          const short = promoLines(promoLn).find((l) => { const p = byId.get(l.product_id); return !p || l.qty > left(p); });
          if (short) { toast(`Not enough ${byId.get(short.product_id)?.name ?? 'stock'} in the shop for the promo`, 'warn'); return; }
          setPromoPick(false); }}><Icon n="check" /> Done</button></>}>
          <Note i="gift">Free with this cash sale: taken from the stock, not on the invoice. They are recorded when the sale is taken (this needs the connection) and add up in the monthly promo report.</Note>
          {!navigator.onLine ? <Note warn i="wifioff">No connection now: promo items cannot be recorded until the till is online.</Note> : null}
          <PromoPicker products={snap.products} stockOf={(id) => { const p = byId.get(id); return p ? left(p) : 0; }} rate={rate} lines={promoLn} setLines={setPromoLn} />
        </Modal> : null}
      {showParked ? <ParkedModal list={parked} onResume={resumeGuarded} onDelete={unpark} onClose={() => setShowParked(false)} /> : null}
      {tickets && tickets0 ? <TicketsModal products={hotSort(snap.products, snap.ranks)} rate={rate} shopName={snap.shop.name} onClose={() => setTickets(false)} /> : null}
      {view ? <Modal title={'Invoice ' + view.no} icon="receipt" onClose={() => setView(null)} foot={<button className="btn" onClick={() => setView(null)}>Close</button>}><div className="rwrap" dangerouslySetInnerHTML={{ __html: receiptHTML(view, snap.settings.company, snap.shop, { copy: 'client', cash: cashStep }) }} /></Modal> : null}
    </>
  );
}

function RejectModal({ o, onClose, onDone }: { o: SaleOrder; onClose: () => void; onDone: () => void }) {
  const [r, setR] = useState(''), a = useAction(), toast = useToast();
  const go = () => a.run(async () => { await rpc('reject_order', { p_id: o.id, p_reason: r }); toast(`Order for ${custName(o.customer)} rejected`, 'warn'); onDone(); });
  return (
    <Modal title={`Reject the order for ${custName(o.customer)}`} icon="x" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger" disabled={a.busy} onClick={() => void go()}><Icon n="x" /> Reject order</button></>}>
      <p>Sent by {o.created_by_name}. Nothing is sold and no stock moves.{o.invoice_no ? <> The invoice <b>{o.invoice_no}</b> printed at the till becomes void.</> : null} {o.created_by_name.split(' ')[0]} sees the reason on the till.</p>
      <div className="field"><label>Reason</label><input id="rreason" className="input" maxLength={80} value={r} onChange={(e) => setR(e.target.value)} placeholder="e.g. Customer left" autoFocus /></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** stock: null for a till operator who does not see the stock (Settings): the In shop column is left out. */
function PriceCheck({ products, stock, rate, onClose }: { products: Product[]; stock: Snapshot['stock'] | null; rate: number; onClose: () => void }) {
  const [q, setQ] = useState('');
  const hit = findByCode(products, q), list = hit ? [hit] : products.filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 40);
  return (
    <Modal title="Price check" icon="tag" wide onClose={onClose} foot={<button className="btn" onClick={onClose}>Close</button>}>
      <div className="field"><label>Search</label><input className="input" placeholder="Item name or barcode" value={q} onChange={(e) => setQ(e.target.value)} autoFocus /></div>
      {list.length ? <div className="tw"><table className="t"><thead><tr><th>Item</th><th>Unit</th><th className="r">Price</th>{stock ? <th className="r">In shop</th> : null}</tr></thead><tbody>
        {list.flatMap((p) => unitsOf(p).map((u, i) => { const s = stock?.[p.id]?.qty ?? 0; return <tr key={p.id + i}><td>{i === 0 ? <><b>{p.name}</b>{p.is_bundle ? <div className="code">mixed set</div> : null}</> : null}</td><td><span className="uchip">{unitLabel(u)}</span>{u.piece ? <span className="code"> last price</span> : null}</td><td className="r nw"><b>{fCDF(toCDF(u.usd, rate))}</b><Rounded by={roundedBy(u.usd, rate)} /></td>{stock ? <td className="r">{i === 0 ? (s < 0 ? Math.abs(s) + ' on order' : s) : ''}</td> : null}</tr>; }))}
      </tbody></table></div> : <Empty i="search" t="No item matches" />}
    </Modal>
  );
}
/** The payment window: what the customer hands over (Francs, and dollars when allowed), and the change to give. */
/** `cash`: ask what the customer hands over (else the exact total is taken). `loyalty`: Rewards (F5), a loyalty card on the sale. */
function CashModal({ total: total0, info, prints, rate, usdRate, usdPay, cash = true, rwFirst = false, loyalty, onClose, onPay }: { total: number; info: string; prints: boolean; rate: number; usdRate: number; usdPay: boolean; cash?: boolean; rwFirst?: boolean;
  loyalty?: { pointValue: number } | null; onClose: () => void; onPay: (pay: PayIn, rw: RewardsOut | null) => Promise<void> }) {
  const [v, setV] = useState(''), [u, setU] = useState(''), [back, setBack] = useState(false), [busy, setBusy] = useState(false);
  const [rwOpen, setRwOpen] = useState(rwFirst && !!loyalty), [rw, setRw] = useState<{ out: RewardsOut | null; err: string; ptsCdf: number }>({ out: null, err: '', ptsCdf: 0 });
  // the points used come off the total to pay
  const pts = rwOpen ? rw.ptsCdf : 0, total = total0 - pts, rwBad = rwOpen && !!rw.err;
  // F5 opens Rewards (and never reloads the page while the payment window is open)
  useEffect(() => {
    if (!loyalty) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'F5') { e.preventDefault(); setRwOpen(true); setTimeout(() => document.getElementById('rwno')?.focus(), 30); } };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [loyalty]);
  const P = payment(total, rate, cash && usdPay ? u : 0, cash ? v : String(total), back, usdRate), any = cash && (!!u || !!v);
  // a barcode scanned into the box by mistake is far more digits than any amount; and an amount typed wrong (4500 in
  // USD for 4500 CDF) makes change worth more than a $100 note: both are flagged and the sale waits until corrected
  const odd = v.replace(/\D/g, '').length >= 10 || u.replace(/\D/g, '').length >= 10, big = !odd && P.change > Math.round(100 * P.rate);
  const wrong = odd || big;
  const go = () => { if (P.short || wrong || busy || rwBad) return; setBusy(true); void onPay(P.pay, rwOpen ? rw.out : null).finally(() => setBusy(false)); };
  const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
  const rest = P.change - Math.round(P.maxDollars * P.rate);
  return (
    <Modal title="Payment" icon="cash" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn go" id="paygo" disabled={P.short > 0 || wrong || busy || rwBad} onClick={go}><Icon n="cash" /> {prints ? 'Take cash and print' : 'Take cash'}</button></>}>
      <div className="paytotal"><small>{info}</small><b id="paytotal">{fCDF(total)}</b>{pts > 0 ? <small id="paypts">{fCDF(total0)} less {fCDF(pts)} of loyalty points</small> : null}{usdPay ? <small>Due in USD <span id="usddue" className="due">{fUSD(P.due)}</span> · 1 USD = {fCDF(P.rate)}</small> : null}</div>
      {loyalty ? <div className="rwbar">
        <button type="button" id="rwbtn" className={`btn ${rwOpen ? 'primary' : ''}`} onClick={() => { setRwOpen(!rwOpen); if (!rwOpen) setTimeout(() => document.getElementById('rwno')?.focus(), 30); }} aria-expanded={rwOpen}>
          <Icon n="gift" /> Rewards <kbd>F5</kbd></button>
        {rwOpen ? <Rewards total={total0} pointValue={loyalty.pointValue} onChange={setRw} /> : null}</div> : null}
      {cash ? <div className="cashin">
        {usdPay ? <div className="frow">
          <div className="field"><label htmlFor="cashusd">USD received</label><input id="cashusd" className="input" type="number" min="0" step="1" inputMode="decimal" autoComplete="off" value={u} autoFocus onChange={(e) => setU(e.target.value)} onKeyDown={enter} placeholder="0" /></div>
          <div className="field"><label htmlFor="cashin">CDF received</label><input id="cashin" className="input" type="number" min="0" step="10" inputMode="numeric" autoComplete="off" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={enter} placeholder="0" /></div>
        </div> : <div className="field"><label htmlFor="cashin">Cash received (CDF)</label><input id="cashin" className="input" type="number" min="0" step="10" inputMode="numeric" autoComplete="off" value={v} autoFocus onChange={(e) => setV(e.target.value)} onKeyDown={enter} placeholder={String(total)} /></div>}
        <div className="cnotes">{usdPay ? <>
          {usdNotes(P.due).map((n) => <button key={'u' + n} type="button" className={P.usd === n && !v ? 'on' : ''} onClick={() => { setU(String(n)); setV(''); }}>${n}</button>)}
          <button type="button" className={!u && P.cdf === total ? 'on' : ''} onClick={() => { setU(''); setV(String(total)); }}>Exact CDF</button>
        </> : cashNotes(total).map((n) => <button key={n} type="button" className={!u && P.cdf === n ? 'on' : ''} onClick={() => setV(String(n))}>{n === total ? 'Exact' : fCDF(n)}</button>)}</div>
        <div id="cashchange" className={`paychange ${!any ? '' : wrong || P.short ? 'bad' : 'ok'}`}>
          <span>{odd ? 'Check the amount' : any && P.short ? (usdPay ? 'Still to pay' : 'Not enough cash') : 'Change to give'}</span>
          <b>{!any || odd ? '-' : P.short ? (usdPay ? `${fCDF(P.toPay)} (≈ ${fUSD(Math.ceil((P.short / P.rate) * 100) / 100)})` : fCDF(P.toPay)) : P.changeUsd ? `$${P.changeUsd} + ${fCDF(P.changeCdf)}` : fCDF(P.change)}</b></div>
        {big ? <div id="paybig" className="lerr" role="alert"><b>Check the amount received.</b> The change would be {fCDF(P.change)}, more than $100.{usdPay && P.usd ? ` Was ${fNum(P.usd)} typed in USD instead of CDF?` : ''} Correct it to take the cash.</div> : null}
        {any && !odd && P.toPay > P.short ? <div id="payround" className="paynote">Exactly {fCDF(P.short)}, rounded up by {fNum(P.toPay - P.short)} FC</div> : null}
        {usdPay && P.maxDollars > 0 && !wrong ? <button id="dollarsback" type="button" className={`btn sm full ${back ? 'primary' : 'ghost'}`} onClick={() => setBack(!back)}>
          {back ? `Giving $${P.maxDollars} + ${fCDF(rest)}: tap for all in CDF` : `Give dollars back: $${P.maxDollars} + ${fCDF(rest)}`}</button> : null}
      </div> : null}
    </Modal>
  );
}
/** Sales put aside on this till: resume one (the sale on the till is parked in its place) or delete it. */
function ParkedModal({ list, onResume, onDelete, onClose }: { list: Parked[]; onResume: (x: Parked) => void; onDelete: (x: Parked) => void; onClose: () => void }) {
  return (
    <Modal title="Parked sales" icon="pause" wide onClose={onClose} foot={<button className="btn" onClick={onClose}>Close</button>}>
      <p>Resume a sale to finish it. If a sale is on the till, it is parked in its place. Prices are today's.</p>
      {list.length ? <div className="tw"><table className="t"><thead><tr><th>Customer</th><th>Parked</th><th className="r">Items</th><th className="r">Total</th><th /></tr></thead><tbody>
        {[...list].reverse().map((x) => <tr key={x.id}><td><b>{custName(x.customer)}</b></td><td className="nw">{ld(x.t) === today() ? tm(x.t) : dt(x.t)}<div className="code">{x.by}</div></td>
          <td className="r">{x.count}</td><td className="r nw"><b>{fCDF(x.total)}</b></td>
          <td><div className="pact"><button className="btn sm primary" onClick={() => onResume(x)} aria-label={`Resume the sale for ${custName(x.customer)}`}><Icon n="cart" /> Resume</button>
            <button className="rbtn bad" onClick={() => onDelete(x)} title="Delete this parked sale" aria-label={`Delete the parked sale for ${custName(x.customer)}`}><Icon n="trash" /></button></div></td></tr>)}
      </tbody></table></div> : <Empty i="pause" t="No parked sales" />}
    </Modal>
  );
}
/** The change as given: Francs, or whole dollars plus Francs. */
const changeText = (inv: Invoice) => (inv.change_usd ? `$${inv.change_usd} + ${fCDF(inv.change_cdf ?? 0)}` : fCDF(inv.change));
/** With the Till passcode switch on, a till operator types or scans the Till passcode the Admin gave them to take
 *  something off a sale (remove a line, lower a quantity, clear the sale) or for a parked sale (park it, take it back,
 *  delete it); the server checks it
 *  and writes what was done in the activity log. It needs the connection. */
function TillPassModal({ what, onOk, onClose }: { what: string; onOk: () => void; onClose: () => void }) {
  const a = useAction(), [code, setCode] = useState('');
  const go = () => a.run(async () => {
    if (!code.trim()) throw new Error('Type or scan the Till passcode');
    if (!navigator.onLine) throw new Error('No internet: the passcode cannot be checked. Ask the Shop Admin, or try again when the connection is back');
    const r = await rpc<{ ok: boolean; error?: string }>('till_passcode', { p_code: code, p_what: what });
    setCode('');
    if (!r.ok) throw new Error(r.error ?? 'Wrong passcode');
    onOk();
  });
  return (
    <Modal title="Till passcode" icon="lock" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="tpassbtn" disabled={a.busy} onClick={() => void go()}><Icon n="unlock" /> Confirm</button></>}>
      <p style={{ marginTop: 0 }}>To go on, type or scan your Till passcode: <b>{what.charAt(0).toUpperCase() + what.slice(1)}</b>.</p>
      <div className="field"><label htmlFor="tpass">Till passcode</label><input id="tpass" className="input" type="password" inputMode="numeric" autoComplete="off" maxLength={15} value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } }} autoFocus /></div>
      <div className="lerr">{a.err}</div>
      <Note i="shield">It goes in the activity log. A barcode scanner can scan a passcode printed as a barcode.</Note>
    </Modal>
  );
}
/** The till operator types the Till passcode the Admin gave; a right one unlocks the discount for this invoice. */
function DiscCodeModal({ onOpen, onClose }: { onOpen: (token: string) => void; onClose: () => void }) {
  const a = useAction(), [code, setCode] = useState('');
  const go = () => a.run(async () => {
    if (!code.trim()) throw new Error('Enter the passcode');
    const r = await rpc<{ ok: boolean; error?: string; token?: string }>('open_discount', { p_code: code });
    setCode('');
    if (!r.ok || !r.token) throw new Error(r.error ?? 'Wrong passcode');
    onOpen(r.token);
  });
  return (
    <Modal title="Discount is locked" icon="lock" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="dcodebtn" disabled={a.busy} onClick={() => void go()}><Icon n="unlock" /> Open discount</button></>}>
      <div className="field"><label htmlFor="dcode">Till passcode</label><input id="dcode" className="input" type="password" inputMode="numeric" autoComplete="off" maxLength={15} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } }} autoFocus /></div>
      <div className="lerr">{a.err}</div>
      <Note i="shield">One passcode entry covers this invoice. It needs the connection.</Note>
    </Modal>
  );
}
/** The discount on the sale being made: a percentage or an amount; typing one works out the other from the total. */
function DiscModal({ v, gross, onApply, onClose }: { v: Disc; gross: number; onApply: (v: Disc) => void; onClose: () => void }) {
  const [d, setD] = useState<Disc>(v), problem = discProblem(d, gross);
  return (
    <Modal title="Discount on this invoice" icon="tag" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="dapply" disabled={!!problem} onClick={() => onApply(d)}><Icon n="check" /> Apply</button></>}>
      <p>The discount applies to this invoice only, not to any item price. Type a percentage or an amount in CDF: the other is worked out from the total, <b style={{ whiteSpace: 'nowrap' }}>{fCDF(gross)}</b>.</p>
      <div className="quick">{[0, 5, 10, 15, 20].map((n) => <button key={n} className={d === n ? 'on' : ''} onClick={() => onApply(n)}>{n ? n + '%' : 'None'}</button>)}</div>
      <DiscFields gross={gross} value={d} onChange={setD} />
    </Modal>
  );
}

/** The shop admin checks and changes an order in its own window; the sale being made on the till stays as it is. */
function OrderEditor({ o, init, byId, snap, onClose, onReject, onApprove }: { o: SaleOrder; init: { lines: CartLine[]; missing: string[] }; byId: Map<string, Product>; snap: Snapshot; onClose: () => void; onReject: () => void; onApprove: (lines: CartLine[], dp: Disc) => Promise<void> }) {
  const [lines, setLines] = useState<CartLine[]>(init.lines), [dp, setDp] = useState<Disc>(() => orderDisc(o)), [q, setQ] = useState(''), [busy, setBusy] = useState(false);
  const rate = snap.settings.rate, priced = quotedPrices(cartPriced(lines.filter((l) => byId.has(l.pid)), byId, rate), o), T = totals(priced, dp, snap.settings.vat);
  const ref = o.invoice_no ? 'Invoice ' + o.invoice_no : 'Order ' + orderRef(o.id), prints = !o.invoice_no || changedFrom(o, priced, T.disc), problem = discProblem(dp, T.gross);
  const ql = q.trim().toLowerCase(), found = ql ? snap.products.filter((p) => p.name.toLowerCase().includes(ql)).slice(0, 8) : [];
  const chg = (i: number, d: number) => setLines((c) => c.flatMap((l, k) => (k !== i ? [l] : l.qty + d <= 0 ? [] : [{ ...l, qty: r3q(l.qty + d) }])));
  const unit = (i: number, ui: number) => setLines((c) => c.map((l, k) => (k === i ? { ...l, ui } : l)));
  const add = (p: Product) => { setLines((c) => { const l = c.find((x) => x.pid === p.id && x.ui === 0); return l ? c.map((x) => (x === l ? { ...x, qty: x.qty + 1 } : x)) : [...c, { pid: p.id, ui: 0, qty: 1 }]; }); setQ(''); };
  return (
    <Modal title={`${ref} for ${custName(o.customer)}`} icon="receipt" wide onClose={onClose} foot={<><button className="btn danger" onClick={onReject}><Icon n="x" /> Reject</button><span className="sp" /><button className="btn" onClick={onClose}>Close</button>
      <button className="btn primary" id="oapprove" disabled={!priced.length || busy || !!problem} onClick={() => { setBusy(true); void onApprove(lines, dp).finally(() => setBusy(false)); }}><Icon n={prints ? 'printer' : 'check'} /> {prints ? 'Approve and print' : 'Approve'} {fCDF(T.total)}</button></>}>
      <p>{o.invoice_no
        ? <>Invoice {o.invoice_no}, printed at the till by {o.created_by_name} at {tm(o.created_at)}. Approved as it is, the sale is complete and nothing prints. {o.disc ? <b>The till operator gave a discount of {fCDF(o.disc)} with the Till passcode. </b> : null}If you change quantities or units, add or remove items or change the discount, the corrected invoice prints here with the same number and the copy printed at the till is void. The stock goes down on approval.</>
        : <>Order {orderRef(o.id)}, prepared by {o.created_by_name} at {tm(o.created_at)}. Change quantities or units, add or remove items, then approve: the invoice prints here and the stock goes down.</>}</p>
      {init.missing.length ? <Note i="alert" warn>Not added: {init.missing.join(', ')}. The unit or item is no longer sold.</Note> : null}
      <div className="tw"><table className="t"><thead><tr><th>Item</th><th>Unit</th><th className="r">Price</th><th style={{ width: 150 }}>Qty</th><th className="r">Line</th></tr></thead><tbody>
        {priced.map((l, i) => <tr key={l.pid + ':' + l.ui}><td><b>{l.p.name}</b><div className="code">{snap.stock[l.pid]?.qty ?? 0} in shop</div></td>
          <td><select className="input" style={{ minHeight: 40 }} value={l.ui} onChange={(e) => unit(i, Number(e.target.value))} aria-label="Unit">{unitsOf(l.p).map((u, k) => <option key={k} value={k}>{unitLabel(u)}</option>)}</select></td>
          <td className="r">{fCDF(l.price)}</td><td><div className="qty"><button onClick={() => chg(i, -1)} aria-label="One less"><Icon n="minus" /></button><QtyBox name={l.p.name} kg={!!l.p.by_weight} whole={!!l.u.piece} qty={l.qty} label={l.p.by_weight ? `Weight in kg of ${l.p.name}` : `Quantity of ${l.p.name}`} onSet={(n) => setLines((c) => c.map((x, j) => (j === i ? { ...x, qty: n } : x)))} /><button onClick={() => chg(i, 1)} aria-label="One more"><Icon n="plus" /></button></div></td><td className="r"><b>{fCDF(lineAmount(l.price, l.qty))}</b></td></tr>)}
      </tbody></table></div>
      <div className="search" style={{ maxWidth: 'none', margin: '12px 0 6px' }}><Icon n="search" /><input placeholder="Add an item" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {found.length ? <div className="mchips">{found.map((p) => <button key={p.id} className="chip" onClick={() => add(p)}>+ {p.name}</button>)}</div> : null}
      <div style={{ marginTop: 12 }}><DiscFields id="odisc" gross={T.gross} value={dp} onChange={setDp} /></div>
      <div className="field" style={{ marginTop: 10 }}><label>Total</label><div style={{ fontSize: 22, fontWeight: 900 }}>{fCDF(T.total)}</div><span className="hint">{T.disc ? `after ${fCDF(T.disc)} discount (${T.pct}%), ` : ''}VAT included {fCDF(T.vat)}</span></div>
    </Modal>
  );
}
