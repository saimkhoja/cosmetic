import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Icon } from '../lib/icons';
import { downloadExcel } from '../lib/excel';
import { useAuth } from '../auth/AuthProvider';
import { useArrivals, useDeliveries, useInvoices, useInvoiceTotals, useOrders, useProducts, useRanks, useRefresh, useReport, useSettings, useShops, useStock, useStockRequests } from '../data/queries';
import { rpc } from '../lib/supabase';
import { ctnTxt, hotSet, hotSort, lineAmount, qtyOf, pcValue, stockValue, totals, unitLabel, unitsOf, type Disc } from '../lib/units';
import { TicketsModal } from '../components/Tickets';
import { ArrivalsModal } from '../components/StockArrivals';
import { dt, fCDF, fUSD, ld, sum, tm, toCDF, today } from '../lib/format';
import { printHTML, receiptHTML, stockCountHTML } from '../lib/print';
import { Dual2, Empty, Head, Kpi, Modal, Note, Tile, useAction, useToast } from '../components/ui';
import { DiscFields, discProblem } from '../components/Discount';
import { outboxAll } from '../offline/store';
import { MIN_QUERY, serverTerm } from '../lib/search';
import type { Invoice, Product } from '../lib/types';
import { findByCode, hasBarcode, searchTexts } from '../lib/items';

export function ShopHome() {
  const { profile } = useAuth(), nav = useNavigate();
  const sid = profile!.shop_id!;
  const shops = useShops(), rep = useReport(today(), today(), sid), stock = useStock(sid), products = useProducts(), dels = useDeliveries(sid);
  const shop = shops.data?.find((s) => s.id === sid), r = rep.data;
  // with vendeurs, goods on credit are sales but not cash, and the vendeurs' payments are cash: the day slip has both
  const vendeursOn = !!useSettings().data?.features?.vendeurs, slip = r?.slips?.[0];
  const cash = vendeursOn && slip ? Number(slip.collected) - Number(slip.returned) : r?.total ?? 0, onCredit = Number(slip?.on_credit ?? 0);
  // Francs of the day in USD, at the day's own rate (its sales in USD over its sales in Francs)
  const rate0 = useSettings().data?.rate || 1, usdOf = (v: number) => (r && r.total ? (v * r.total_usd) / r.total : v / rate0);
  const byId = new Map((products.data ?? []).map((p) => [p.id, p]));
  const low = (stock.data ?? []).filter((x) => x.qty <= 5 && byId.has(x.product_id)).sort((a, b) => a.qty - b.qty);
  const lastDel = dels.data?.find((d) => d.status === 'received');
  const toReceive = (dels.data ?? []).filter((d) => d.status === 'pending').length, toReview = (useOrders('pending').data ?? []).length;
  const myReqs = (useStockRequests().data ?? []).filter((r) => r.status === 'pending').length;
  return (
    <>
      <Head t={`Good ${new Date().getHours() < 12 ? 'morning' : 'afternoon'}, ${profile!.name.split(' ')[0]}`} s={`${shop?.name ?? ''}, ${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}`} />
      <div className="kpis">
        <Kpi i="chart" l="Sales today" tone="ok"><Dual2 b={fUSD(r?.total_usd ?? 0)} s={`${fCDF(r?.total ?? 0)} · ${r?.n ?? 0} invoices${r?.capped ? ' · up to the shop limit' : ''}`} /></Kpi>
        <Kpi i="cash" l="Cash taken"><Dual2 b={fUSD(usdOf(cash))} s={`${fCDF(cash)} · cash only${vendeursOn && onCredit ? ` · ${fUSD(r?.credit?.usd ?? usdOf(onCredit))} on credit` : ''}${r?.capped ? ' · up to the shop limit' : ''}`} /></Kpi>
        <Kpi i="edit" l="Invoices edited today" tone={r?.edited ? 'warn' : ''}><Dual2 b={r?.edited ?? 0} s="by the shop admin" /></Kpi>
        <Kpi i="alert" l="Items running low" tone={low.length ? 'bad' : ''}><Dual2 b={low.length} s="5 or fewer left" /></Kpi>
      </div>
      <div className="tiles"><Tile i="cart" l={<>Open till{toReview ? <em>{toReview} to review</em> : null}</>} onClick={() => nav('/till')} /><Tile i="receipt" l="Invoices" onClick={() => nav('/invoices')} /><Tile i="truck" l={<>Deliveries{toReceive ? <em>{toReceive} to receive</em> : null}</>} onClick={() => nav('/received')} /><Tile i="plus" l={<>Order stock{myReqs ? <em>{myReqs} waiting</em> : null}</>} onClick={() => nav('/requests')} /><Tile i="chart" l="Sales report" onClick={() => nav('/reports')} /></div>
      <div className="card p0"><div style={{ padding: '16px 16px 0' }}><h3><Icon n="alert" /> Running low or on order</h3></div>
        {low.length ? <><div className="tw"><table className="t"><tbody>{low.slice(0, 30).map((x) => <tr key={x.product_id}><td><b>{byId.get(x.product_id)!.name}</b></td><td className="r"><span className={`chip ${x.qty > 0 ? 'warn' : 'bad'}`}>{x.qty > 0 ? x.qty + ' left' : x.qty < 0 ? Math.abs(x.qty) + ' on order' : 'None left'}</span></td></tr>)}</tbody></table></div>
          <Note i="truck" style={{ margin: '12px 16px' }}>The central store sees this list and sends stock directly.{lastDel ? <> Last delivery received: <b>{lastDel.no}</b> on {dt(lastDel.received_at ?? lastDel.created_at)}.</> : null}</Note></> : <Empty i="check" t="Stock levels look good" />}</div>
    </>
  );
}

/** Rows of the shop's stock drawn at first; more on "Show more". A big catalogue (thousands of items) took seconds to
 *  draw, and again on every letter typed in the search. */
const STOCK_ROWS = 100;
export function ShopStock() {
  const { profile } = useAuth();
  const sid = profile!.shop_id!;
  const products = useProducts(), stock = useStock(sid), settings = useSettings(), ranks = useRanks(sid), shops = useShops();
  const [tickets, setTickets] = useState(false), [q0, setQ] = useState('');
  const arrivals = useArrivals(), [received, setReceived] = useState(false);
  const rate = settings.data?.rate ?? 0;
  // worked out once per download, not on every letter typed: the same list each time also keeps its search texts cached
  const at = useMemo(() => new Map((stock.data ?? []).map((r) => [r.product_id, r])), [stock.data]), hot = useMemo(() => hotSet(ranks.data), [ranks.data]);
  const live = useMemo(() => hotSort((products.data ?? []).filter((p) => p.active), ranks.data), [products.data, ranks.data]);
  // the search follows the typing without holding it up: the list catches up when the typing pauses
  const qd = useDeferredValue(q0), ql = qd.trim().toLowerCase();
  // a scanned (or typed) barcode shows that item alone; otherwise the name, code, category or part of a barcode
  const code = qd.replace(/\s+/g, ''), hit = code ? findByCode(live, code) : undefined, byCode = hit && hasBarcode(hit, code) ? hit : undefined;
  const list = useMemo(() => { if (byCode) return [byCode]; if (!ql) return live; const tx = searchTexts(live); return live.filter((_, i) => tx[i].includes(ql)); }, [live, ql, byCode]);
  // the first rows only are drawn; "Show more" draws more, and the search finds any item
  const [shown, setShown] = useState(STOCK_ROWS);
  useEffect(() => setShown(STOCK_ROWS), [ql]);
  const countSheet = () => stockCountHTML(settings.data?.company ?? {}, shops.data?.find((x) => x.id === sid)?.name ?? 'Shop', profile!.name, [...live].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)).map((p) => ({ p, qty: at.get(p.id)?.qty ?? 0 })));
  const { v, low } = useMemo(() => ({ v: stockValue(live.map((p) => ({ p, qty: at.get(p.id)?.qty ?? 0 })), rate), low: live.filter((p) => at.has(p.id) && at.get(p.id)!.qty <= 5).length }), [live, at, rate]);
  return (
    <>
      <Head t="Shop stock" s={`Prices come from the Admin and are locked. ${settings.data?.features?.stock_only ? 'Items with none left cannot be sold (Settings: sell only what is in stock).' : 'Items can still be sold when stock reaches zero; the shortage shows here in red.'} Best sellers of the last 30 days come first.`}
        a={<><button className="btn ghost" onClick={() => downloadExcel(countSheet(), 'Stock count sheet')}><Icon n="download" /> Excel</button><button className="btn ghost" onClick={() => printHTML(countSheet())}><Icon n="printer" /> Print stock count sheet</button>
          {arrivals.data?.length ? <button className="btn" id="stockrecv" onClick={() => setReceived(true)}><Icon n="download" /> Stock received</button> : null}
          <button className="btn primary" onClick={() => setTickets(true)}><Icon n="tag" /> Price tickets</button></>} />
      <div className="kpis" id="stockvalue"><Kpi i="tag" l="Stock at selling price" tone="ok"><Dual2 b={fUSD(v.usd)} s={`${fCDF(v.cdf)} · ${v.lines} items, ${v.units} units in the shop`} /></Kpi>
        <Kpi i="alert" l="Items running low" tone={low ? 'bad' : ''}><Dual2 b={low} s="5 or fewer left" /></Kpi></div>
      <div className="toolbar"><div className="search"><Icon n="search" /><input id="stockq" placeholder="Search by name, code or category, or scan a barcode" aria-label="Search items or scan a barcode" autoComplete="off" spellCheck={false} value={q0}
        onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.select(); } }} /></div>
        {byCode ? <span className="chip ok" id="stockscan"><Icon n="check" /> Barcode {code}: {byCode.name}</span> : null}</div>
      <div className="card p0"><div className="tw">{list.length ? <table className="t"><thead><tr><th>Item</th><th>Category</th><th>Sold as</th><th className="r">In shop</th><th className="r">Value</th><th>Prices</th></tr></thead><tbody>
        {list.slice(0, shown).map((p) => { const s = at.get(p.id), q = s?.qty ?? 0; return <tr key={p.id}><td><b>{p.name}</b>{hot.has(p.id) ? <> <span className="chip hot">Hot</span></> : null}<div className="code">{p.sku}{p.is_bundle ? `, set of ${p.pieces_per_set}${s?.open_pieces ? `, ${s.open_pieces} pieces already sold from an open set` : ''}` : ''}</div></td><td>{p.category}</td>
          <td>{unitsOf(p).map((u, k) => <span key={k}><span className="uchip">{unitLabel(u)}</span> </span>)}</td>
          <td className="r"><span className={`chip ${q < 0 ? 'bad' : q <= 5 ? 'warn' : 'ok'}`}>{q < 0 ? Math.abs(q) + ' on order' : q}</span>{q > 0 && ctnTxt(p, q) ? <div className="code">{ctnTxt(p, q)}</div> : null}</td>
          <td className="r nw">{q > 0 ? <><b>{fUSD(pcValue(p) * q)}</b><div className="code">{fCDF(toCDF(pcValue(p), rate) * q)}</div></> : <b>-</b>}</td>
          <td>{unitsOf(p).map((u, k) => <div key={k} style={{ whiteSpace: 'nowrap' }}><Icon n="lock" /> <b>{fCDF(toCDF(u.usd, rate))}</b> <span className="code">per {unitLabel(u)}</span></div>)}</td></tr>; })}
        {list.length > shown ? <tr><td colSpan={6}><button className="btn sm" id="stockmore" onClick={() => setShown((n) => n + STOCK_ROWS)}>Show {Math.min(STOCK_ROWS, list.length - shown)} more</button> <span className="code">{list.length - shown} more items{ql ? ' match' : ''}. Search to find any item.</span></td></tr> : null}
      </tbody></table> : <Empty i="box" t={products.isLoading ? 'Loading' : 'No items found'} />}</div></div>
      {received ? <ArrivalsModal list={arrivals.data ?? []} onClose={() => setReceived(false)} /> : null}
      {tickets ? <TicketsModal products={live} rate={rate} shopName={shops.data?.find((x) => x.id === sid)?.name ?? ''} onClose={() => setTickets(false)} /> : null}
    </>
  );
}

/** How long the Invoices tab stays open after the passcode (the server allows 30 minutes). */
const OPEN_MS = 29 * 60000;

/** The Shop Admin's Invoices tab is locked: it opens with the passcode the Admin gave, lists every invoice of the shop
 *  (also those above the limit on the sales shown) and locks again on leaving the tab, with Lock, or when its time is over. */
export function Invoices() {
  const qc = useQueryClient(), a = useAction();
  const [open, setOpen] = useState(false), [code, setCode] = useState('');
  const opened = useRef(false), here = useRef(false);
  const forget = () => { qc.removeQueries({ queryKey: ['invoices'] }); qc.removeQueries({ queryKey: ['gsearch'] }); };
  const lock = () => { opened.current = false; setOpen(false); forget(); void rpc('close_invoices').catch(() => undefined); };
  // leaving the tab locks it (the short wait tells a real leave from React re-running effects in development)
  useEffect(() => { here.current = true; return () => { here.current = false; setTimeout(() => { if (!here.current && opened.current) { opened.current = false; forget(); void rpc('close_invoices').catch(() => undefined); } }, 150); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!open) return; const t = setTimeout(lock, OPEN_MS); return () => clearTimeout(t); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = () => a.run(async () => {
    if (!code.trim()) throw new Error('Enter the passcode');
    const r = await rpc<{ ok: boolean; error?: string }>('open_invoices', { p_code: code });
    setCode('');
    if (!r.ok) throw new Error(r.error ?? 'Wrong passcode');
    forget(); opened.current = true; setOpen(true);
  });
  if (open) return <InvoiceList onLock={lock} />;
  return (
    <>
      <Head t="Invoices" />
      <div className="card" id="invlock" style={{ maxWidth: 460 }}>
        <h3><Icon n="lock" /> Invoices are locked</h3>
        <form onSubmit={(e) => { e.preventDefault(); void go(); }}>
          <div className="field"><label htmlFor="pcode">Passcode</label><input id="pcode" className="input" type="password" inputMode="numeric" autoComplete="off" maxLength={15} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus /></div>
          <div className="lerr">{a.err}</div>
          <button className="btn primary" id="pcodebtn" disabled={a.busy}><Icon n="unlock" /> Open invoices</button>
        </form>
        <Note i="shield" style={{ marginTop: 14 }}>The tab locks again when you leave it, and after 30 minutes. It needs the connection. The till, the last sale and the reports work without it.</Note>
      </div>
    </>
  );
}

function InvoiceList({ onLock }: { onLock: () => void }) {
  const { profile } = useAuth();
  const sid = profile!.shop_id!;
  // opened from the global search: every date, and the box holds the invoice number
  const [params] = useSearchParams();
  const [f, setF] = useState<'today' | 'week' | 'all' | 'range'>(params.get('f') === 'all' ? 'all' : 'today'), [s, setS] = useState(params.get('s') ?? ''), [view, setView] = useState<Invoice | null>(null), [edit, setEdit] = useState<Invoice | null>(null), [del, setDel] = useState<Invoice | null>(null);
  // a period of dates: Search shows from the start date to the end date; with no end date, the start date only
  const [d1, setD1] = useState(''), [d2, setD2] = useState(''), [range, setRange] = useState<{ a: string; b: string } | null>(null), [rerr, setRerr] = useState('');
  const dayStart = (d: string) => new Date(d + 'T00:00:00').toISOString(), nextDay = (d: string) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + 1); return x.toISOString(); };
  // worked out once per choice (not on every render, which would load the list again each time)
  const since = useMemo(() => (f === 'range' && range ? dayStart(range.a) : f === 'all' || f === 'range' ? null : new Date(f === 'today' ? new Date(today() + 'T00:00:00').getTime() : Date.now() - 7 * 864e5).toISOString()), [f, range]); // eslint-disable-line react-hooks/exhaustive-deps
  const until = useMemo(() => (f === 'range' && range ? nextDay(range.b) : null), [f, range]); // eslint-disable-line react-hooks/exhaustive-deps
  const searchDates = () => {
    if (!d1) { setRerr('Choose the start date'); return; }
    if (d2 && d2 < d1) { setRerr('The end date is before the start date'); return; }
    setRerr(''); setRange({ a: d1, b: d2 || d1 }); setF('range');
  };
  // a search looks through every invoice of the shop on the server, not only the page loaded
  const [find, setFind] = useState(serverTerm(s));
  useEffect(() => { const t = setTimeout(() => setFind(serverTerm(s)), 300); return () => clearTimeout(t); }, [s]);
  // one page at a time, 50 invoices by default (up to 200): a long period loads fast and its totals still count all of it
  const [page, setPage] = useState(0), [size, setSize] = useState(50);
  const term = find.length >= MIN_QUERY ? find : '';
  useEffect(() => setPage(0), [f, range, term, size]);
  const inv = useInvoices(sid, since, until, term, page, size), tot = useInvoiceTotals(sid, since, until, term), shops = useShops(), settings = useSettings(), refresh = useRefresh(), toast = useToast();
  const oneDay = f === 'today' || (f === 'range' && range?.a === range?.b);
  // a cash sale can be edited only on its day (older ones are viewed, reprinted or deleted); a credit sale at any time
  const editable = (i: Invoice) => !!i.synced && (!!i.vendeur_id || ld(i.t) === today());
  const [waiting, setWaiting] = useState<Invoice[]>([]);
  useEffect(() => { const upd = () => void outboxAll().then((l) => setWaiting(l.flatMap((e) => (e.shop_id === sid && e.kind !== 'order' ? [e.invoice] : [])))); upd(); addEventListener('sim-outbox', upd); return () => removeEventListener('sim-outbox', upd); }, [sid]);
  const shop = shops.data?.find((x) => x.id === sid);
  const q = s.trim().toLowerCase();
  // invoices saved on this device and not sent yet: not on the server, so shown (and counted) apart, on the first page
  const local = useMemo(() => {
    const ids = new Set((inv.data ?? []).map((i) => i.id));
    const at = (t: string) => new Date(t).getTime();
    return waiting.filter((w) => !ids.has(w.id) && (!since || at(w.t) >= at(since)) && (!until || at(w.t) < at(until))
      && (!q || w.no.toLowerCase().includes(q) || w.cashier_name.toLowerCase().includes(q) || (w.customer ?? '').toLowerCase().includes(q)));
  }, [inv.data, waiting, q, since, until]);
  const list = useMemo(() => [...(page === 0 ? local : []), ...(inv.data ?? [])], [local, inv.data, page]);
  const pending = local.length, n = tot.data?.n ?? 0, pages = Math.max(1, Math.ceil(n / size));
  // an invoice in USD: a credit sale at what the vendeur owes, a cash sale at the rate the till took dollars
  const invUsd = (i: Invoice) => (i.credit_usd != null ? Number(i.credit_usd) : i.total / (Number(i.usd_rate || i.rate) || 1));
  const T = { n: n + local.length, cdf: (tot.data?.total ?? 0) + sum(local, (i) => i.total), usd: Number(tot.data?.usd ?? 0) + sum(local, invUsd),
    cash: (tot.data?.cash ?? 0) + sum(local.filter((i) => !i.vendeur_id), (i) => i.total), cashUsd: Number(tot.data?.cash_usd ?? 0) + sum(local.filter((i) => !i.vendeur_id), invUsd), edited: tot.data?.edited ?? 0 };
  const dup = async (i: Invoice) => {
    if (!shop || !settings.data) return;
    try { if (i.synced) await rpc('record_reprint', { p_id: i.id }); printHTML(receiptHTML(i, settings.data.company, shop, { copy: 'client', dup: true, cash: !!settings.data.features?.cash_change })); await refresh('invoices', 'audit'); }
    catch (e) { toast((e as Error).message, 'bad'); }
  };
  return (
    <>
      <Head t="Invoices" s="Find any sale, edit it if something was wrong, or print a duplicate. Cash sales can be edited only on the day they were made; credit sales at any time. The tab locks again when you leave it." a={<button className="btn ghost" id="invlockbtn" onClick={onLock}><Icon n="lock" /> Lock</button>} />
      <div className="toolbar"><div className="seg">{([['today', 'Today'], ['week', '7 days'], ['all', 'All']] as const).map(([k, l]) => <button key={k} className={f === k ? 'on' : ''} onClick={() => setF(k)}>{l}</button>)}</div>
        <div className="search"><Icon n="search" /><input placeholder={`Invoice number or customer, e.g. ${shop?.code ?? 'GOM'}-T1-000005`} value={s} onChange={(e) => setS(e.target.value)} /></div></div>
      <form className="toolbar" id="invdates" style={{ alignItems: 'flex-end', flexWrap: 'wrap', gap: 8 }} onSubmit={(e) => { e.preventDefault(); searchDates(); }}>
        <div className="field" style={{ margin: 0 }}><label htmlFor="invd1">Start date</label><input id="invd1" className="input" type="date" max={today()} value={d1} onChange={(e) => setD1(e.target.value)} /></div>
        <div className="field" style={{ margin: 0 }}><label htmlFor="invd2">End date <span className="code">(optional)</span></label><input id="invd2" className="input" type="date" min={d1 || undefined} max={today()} value={d2} onChange={(e) => setD2(e.target.value)} /></div>
        <button className={`btn ${f === 'range' ? 'primary' : ''}`} id="invdgo"><Icon n="search" /> Search</button>
        {f === 'range' && range ? <span className="chip ok">{range.a === range.b ? range.a.split('-').reverse().join('/') : `${range.a.split('-').reverse().join('/')} to ${range.b.split('-').reverse().join('/')}`}</span> : null}
        {rerr ? <span className="lerr" style={{ margin: 0 }}>{rerr}</span> : null}
      </form>
      <div className="kpis">
        <Kpi i="receipt" l="Total"><Dual2 b={fUSD(T.usd)} s={`${fCDF(T.cdf)} · ${T.n} invoices`} /></Kpi>
        <Kpi i="cash" l="Cash taken" tone="ok"><Dual2 b={fUSD(T.cashUsd)} s={`${fCDF(T.cash)} · cash only`} /></Kpi>
        <Kpi i="edit" l="Edited" tone={T.edited ? 'warn' : ''}><Dual2 b={T.edited} s="cash sales: today's only" /></Kpi>
        <Kpi i={pending ? 'clock' : 'cloud'} l="Sent to server" tone={pending ? 'warn' : 'ok'}><Dual2 b={pending ? pending + ' waiting' : 'All sent'} s={pending ? 'Will send when online' : 'Up to date'} /></Kpi>
      </div>
      <div className="card p0">{list.length ? <div className="tw"><table className="t"><thead><tr><th>Invoice</th><th>Time</th><th>Customer</th><th>Cashier</th><th className="r">Items</th><th className="r">Discount</th><th className="r">Total</th><th>Printing</th><th>Server</th><th /></tr></thead><tbody>
        {list.map((i) => <tr key={i.id}><td><b>{i.no}</b>{i.revised_from != null ? <> <span className="chip warn" title={`Printed at the till for ${fCDF(i.revised_from)}`}>Changed at approval</span></> : null}{i.edits?.length ? <> <span className="chip warn">Edited</span></> : null}</td><td style={{ whiteSpace: 'nowrap' }}>{oneDay ? tm(i.t) : dt(i.t)}</td><td>{i.customer || '-'}</td><td>{i.cashier_name}{i.prepared_by_name ? <div className="code">prepared by {i.prepared_by_name}</div> : null}</td><td className="r">{sum(i.items, (x) => x.qty)}</td>
          <td className="r">{i.disc ? fCDF(i.disc) : '-'}</td><td className="r"><b>{fCDF(i.total)}</b></td>
          <td>{i.printed > (i.copies ?? 2) ? <span className="chip warn">{i.printed - (i.copies ?? 2)} duplicate{i.printed - (i.copies ?? 2) > 1 ? 's' : ''}</span> : <span className="chip"><Icon n="lock" /> {(i.copies ?? 2) === 1 ? '1 copy' : '2 copies'}</span>}</td>
          <td>{i.synced ? <span className="chip ok"><Icon n="cloud" /> Sent</span> : <span className="chip warn"><Icon n="clock" /> Waiting</span>}</td>
          <td><div className="act"><button title="View invoice" onClick={() => setView(i)}><Icon n="eye" /></button>{editable(i) ? <button title="Edit invoice" onClick={() => setEdit(i)}><Icon n="edit" /></button> : null}<button title="Print duplicate" onClick={() => void dup(i)}><Icon n="printer" /></button>{i.synced ? <button title="Delete invoice" onClick={() => setDel(i)}><Icon n="trash" /></button> : null}</div></td></tr>)}
      </tbody></table></div> : <Empty i="receipt" t={inv.isLoading ? 'Loading' : 'No invoices for this period'} />}
        {n > 0 ? <div id="invpager" style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', padding: '10px 16px', borderTop: '1px solid var(--line)' }}>
          <span className="code">{page * size + 1}–{Math.min(n, page * size + size)} of {n}{inv.isFetching ? ' · loading' : ''}</span>
          <label className="code" htmlFor="invsize">Per page</label><select id="invsize" className="input" style={{ width: 'auto', minHeight: 36, padding: '0 8px' }} value={size} onChange={(e) => setSize(Number(e.target.value))}>{[50, 100, 150, 200].map((k) => <option key={k} value={k}>{k}</option>)}</select>
          <button className="btn sm" id="invprev" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="code">Page {page + 1} of {pages}</span>
          <button className="btn sm" id="invnext" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button></div> : null}</div>
      {view && shop && settings.data ? <Modal title={'Invoice ' + view.no} icon="receipt" onClose={() => setView(null)} foot={<><button className="btn" onClick={() => setView(null)}>Close</button>{editable(view) ? <button className="btn ghost" onClick={() => { setEdit(view); setView(null); }}><Icon n="edit" /> Edit invoice</button> : null}<button className="btn primary" onClick={() => void dup(view)}><Icon n="printer" /> Print duplicate</button></>}>
        <div className="rwrap" dangerouslySetInnerHTML={{ __html: receiptHTML(view, settings.data.company, shop, { copy: 'client', dup: true, cash: !!settings.data.features?.cash_change }) }} />
        {view.revised_from != null ? <Note i="edit" warn>Changed by the shop admin before approving it: the till printed {fCDF(view.revised_from)}{view.prepared_by_name ? ` (prepared by ${view.prepared_by_name})` : ''}, the sale is {fCDF(view.total)}. The copy printed at the till is void.</Note> : null}
        {view.edits?.length ? <Note i="edit" warn>Edited {view.edits.length} time{view.edits.length > 1 ? 's' : ''}. Last change by {view.edits.at(-1)!.by_name} on {dt(view.edits.at(-1)!.at)}: {view.edits.at(-1)!.reason}</Note> : null}
        {view.synced && !editable(view) ? <Note i="lock">Only today's cash sales can be edited. This one can still be reprinted or deleted with a reason.</Note> : null}
        {!view.synced ? <Note i="clock" warn>Saved on this device. It will be sent to the server when the internet is available; it can be edited after that.</Note> : null}
      </Modal> : null}
      {edit ? <EditInvoice inv={edit} onClose={() => setEdit(null)} /> : null}
      {del ? <DeleteInvoice inv={del} onClose={() => setDel(null)} /> : null}
    </>
  );
}

export function DeleteInvoice({ inv, onClose }: { inv: Invoice; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction();
  const [r, setR] = useState('');
  const go = () => a.run(async () => { await rpc('delete_invoice', { p_id: inv.id, p_reason: r }); await refresh('invoices', 'stock', 'report', 'audit', 'orders', 'vendeurs'); toast(`Invoice ${inv.no} deleted. Its stock is back in the ${inv.shop_id ? 'shop' : 'central store'}.`, 'warn'); onClose(); });
  return (
    <Modal title={'Delete invoice ' + inv.no} icon="trash" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Back</button><button className="btn danger" id="delbtn" disabled={a.busy} onClick={() => void go()}><Icon n="trash" /> Delete invoice</button></>}>
      <p><b>{inv.customer || 'No customer name'}</b>, {inv.credit_usd != null ? fUSD(Number(inv.credit_usd)) + ' on credit' : fCDF(inv.total)}, {sum(inv.items, (x) => x.qty)} items, {dt(inv.t)}.</p>
      <Note i="alert" warn>The invoice is removed completely: its items go back into the {inv.shop_id ? 'shop' : 'central store'} stock and it no longer counts in sales, reports, the day end slip or the books. The activity log keeps a record of it and the reason. This cannot be undone.</Note>
      <div className="field"><label>Reason</label><input id="dreason" className="input" maxLength={80} value={r} onChange={(e) => setR(e.target.value)} placeholder="e.g. Entered twice by mistake" autoFocus /></div><div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** The discount an invoice was given, as it was entered: its percentage when that gives its amount, otherwise the amount. */
const discOfInvoice = (inv: Invoice): Disc => (!inv.disc ? 0 : Math.round((inv.gross * Number(inv.disc_pct)) / 1000) * 10 === inv.disc ? Number(inv.disc_pct) : { amount: inv.disc });

function EditInvoice({ inv, onClose }: { inv: Invoice; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction(), products = useProducts();
  const byId = new Map((products.data ?? []).map((p) => [p.id, p]));
  const [qty, setQty] = useState(inv.items.map((i) => String(i.qty))), [dp, setDp] = useState<Disc>(() => discOfInvoice(inv)), [reason, setReason] = useState('');
  // unit chosen per line: -1 keeps the unit it was sold in (and its price); otherwise an index into the item's units today
  const [ui, setUi] = useState<number[]>(inv.items.map(() => -1));
  const opts = (p: Product | undefined) => (p ? unitsOf(p) : []);
  const line = (k: number) => {
    const it = inv.items[k], p = byId.get(it.product_id), u = ui[k] >= 0 ? opts(p)[ui[k]] : undefined;
    const price = u ? toCDF(u.usd, inv.rate) : it.price, q = qtyOf(qty[k]);   // decimals for every item (a piece of a set stays whole: the server says so)
    return { ...it, unit: u ? (u.piece ? 'piece' : u.u) : it.unit, mult: u ? (u.piece ? 0 : u.mult) : it.mult, piece: u ? !!u.piece : it.piece, price, qty: q, changed: !!u && ((u.piece ? 'piece' : u.u) !== (it.piece ? 'piece' : it.unit) || (u.piece ? 0 : u.mult) !== it.mult) };
  };
  const lines = inv.items.map((_, k) => line(k)).filter((l) => l.qty > 0);
  const T = totals(lines, dp, inv.vat_rate), d = T.total - inv.total;
  const save = () => a.run(async () => {
    if (!lines.length) throw new Error('Keep at least one line on the invoice');
    if (reason.trim().length < 4) throw new Error('Write a short reason for the change');
    const problem = discProblem(dp, T.gross); if (problem) throw new Error(problem);
    await rpc('edit_invoice', { p_id: inv.id, p_lines: inv.items.map((it, k) => { const l = line(k); return l.changed ? { line_no: it.line_no, qty: l.qty, unit: l.unit, mult: l.mult, piece: l.piece } : { line_no: it.line_no, qty: l.qty }; }), p_disc: typeof dp === 'number' ? dp : 0, ...(typeof dp === 'number' ? {} : { p_disc_amount: T.disc }), p_reason: reason });
    await refresh('invoices', 'stock', 'report', 'audit'); toast('Invoice updated. Print a duplicate if the customer needs it.'); onClose();
  });
  return (
    <Modal title={'Edit invoice ' + inv.no} icon="edit" wide onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> Save changes</button></>}>
      <Note i="shield">Change quantities or the unit of a line (for example pcs to dozen), remove a line, and adjust the discount on this invoice. A line keeps the price it was sold at unless you change its unit; a new unit is charged at its price today, at the rate of the sale. Stock is corrected automatically and the change is recorded in the activity log.</Note>
      <div className="tw"><table className="t"><thead><tr><th>Item</th><th style={{ width: 170 }}>Unit</th><th className="r">Price</th><th style={{ width: 110 }}>Qty</th><th className="r">Line</th></tr></thead><tbody>
        {inv.items.map((it, k) => { const p = byId.get(it.product_id), l = line(k), os = opts(p); return <tr key={k}><td><b>{it.name}</b></td>
          <td>{os.length ? <select className="input" data-eu={k} style={{ minHeight: 42 }} value={ui[k]} onChange={(e) => setUi(ui.map((x, j) => (j === k ? Number(e.target.value) : x)))} aria-label={`Unit for ${it.name}`}>
            <option value={-1}>{it.piece ? '1 piece' : it.unit} (as sold)</option>{os.map((u, j) => <option key={j} value={j}>{unitLabel(u)}{u.mult > 1 ? ` (${u.mult})` : ''}</option>)}</select> : <span className="uchip">{it.piece ? '1 piece' : it.unit}</span>}</td>
          <td className="r">{fCDF(l.price)}{l.changed ? <div className="code">was {fCDF(it.price)} per {it.unit}</div> : null}</td>
          <td><input className="input" data-eq={k} type="number" min="0" step="any" inputMode={it.piece ? 'numeric' : 'decimal'} value={qty[k]} style={{ minHeight: 42 }} onChange={(e) => setQty(qty.map((x, j) => (j === k ? e.target.value : x)))} aria-label={it.unit === 'kg' ? `Weight in kg of ${it.name}` : `Quantity of ${it.name}`} />{it.unit === 'kg' ? <div className="code">kg</div> : null}</td><td className="r"><b>{fCDF(lineAmount(l.price, l.qty))}</b></td></tr>; })}
      </tbody></table></div>
      <DiscFields id="edp" gross={T.gross} value={dp} onChange={setDp} />
      <div className="field"><label>Reason for the change</label><input id="ereason" className="input" maxLength={80} placeholder="e.g. Customer took a dozen instead of 12 pcs" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      <div className={`note ${d > 0 ? 'warn' : ''}`}><Icon n="receipt" /><div>New total <b>{fCDF(T.total)}</b>, was {fCDF(inv.total)}. {lines.length} line{lines.length === 1 ? '' : 's'}. {d < 0 ? <>Give back to the customer: <b>{fCDF(-d)}</b></> : d > 0 ? <>Collect from the customer: <b>{fCDF(d)}</b></> : 'No money changes hands.'}</div></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}
