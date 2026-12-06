// The Admin's report windows: debtors by age and collections (Vendeurs page), and the stock and average sales of each
// item (Reports page, and the credit sales on the Vendeurs page). Each shows the report as it prints, with Print (or
// save as PDF) and Excel.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../lib/icons';
import { useAuth } from '../auth/AuthProvider';
import { useProducts, useSettings, useShops } from '../data/queries';
import { rpc } from '../lib/supabase';
import { bookHTML, printHTML } from '../lib/print';
import { downloadExcel } from '../lib/excel';
import { today } from '../lib/format';
import { collectionsBody, debtors, debtorsHTML, itemRows, itemSalesBody, itemSalesHTML, monthsIn, periodText, quickPeriods, type CollectionsData, type ItemSalesData } from '../lib/reports';
import type { Vendeur } from '../lib/types';
import { Empty, Modal, Note, useAction } from './ui';

/** Excel beside Print: the report's tables as a workbook. */
export function ExcelBtn({ html, name, id }: { html: string; name: string; id?: string }) {
  return <button className="btn" id={id} disabled={!html} onClick={() => downloadExcel(html, name)} title="Download as an Excel workbook"><Icon n="download" /> Excel</button>;
}

/** A report window: the controls, then the report as it prints; Close, Excel and Print below. */
function ReportModal({ title, html, name, onClose, children, busy, err }: { title: string; html: string; name: string; onClose: () => void; children?: ReactNode; busy?: boolean; err?: string }) {
  return (
    <Modal title={title} icon="doc" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Close</button><span className="sp" />
      <ExcelBtn html={html} name={name} id="repexcel" /><button className="btn primary" id="repprint" disabled={!html} onClick={() => printHTML(html)}><Icon n="printer" /> Print or save as PDF</button></>}>
      {children}
      {err ? <div className="lerr">{err}</div> : null}
      {html ? <div id="repdoc" style={{ marginTop: 12, overflow: 'auto', border: '1px solid var(--line, #D8DEE9)', borderRadius: 6 }} dangerouslySetInnerHTML={{ __html: html }} />
        : <Empty i="refresh" t={busy ? 'Loading the report' : 'Choose the dates'} />}
    </Modal>
  );
}

/** From and To dates with This month, Last month, Last 3 months and Last 6 months a click away. */
function Period({ from, to, set }: { from: string; to: string; set: (f: string, t: string) => void }) {
  const t0 = today();
  return (
    <div className="toolbar" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
      <div className="field" style={{ margin: 0 }}><label htmlFor="rfrom">From</label><input id="rfrom" className="input" type="date" value={from} max={t0} onChange={(e) => e.target.value && set(e.target.value, to)} /></div>
      <div className="field" style={{ margin: 0 }}><label htmlFor="rto">To</label><input id="rto" className="input" type="date" value={to} max={t0} onChange={(e) => e.target.value && set(from, e.target.value)} /></div>
      <div className="seg" id="rquick">{quickPeriods(t0).map(([l, a, b]) => <button key={l} type="button" className={from === a && to === b ? 'on' : ''} onClick={() => set(a, b)}>{l}</button>)}</div>
    </div>
  );
}

function ShopPick({ shop, setShop, store = false }: { shop: string; setShop: (s: string) => void; store?: boolean }) {
  const shops = useShops();
  return <div className="field" style={{ margin: 0, minWidth: 200 }}><label htmlFor="rshop">Shop</label><select id="rshop" className="input" value={shop} onChange={(e) => setShop(e.target.value)}>
    <option value="all">All shops (combined)</option>{store ? <option value="store">Central store</option> : null}{(shops.data ?? []).filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>;
}

/** The debtors list: every vendeur that owes, its unpaid sales by how many days overdue, and the totals. */
export function DebtorsModal({ vendeurs, shop, onClose }: { vendeurs: Vendeur[]; shop: string; onClose: () => void }) {
  const { profile } = useAuth(), settings = useSettings(), shops = useShops();
  const [s, setS] = useState(shop), [q, setQ] = useState('');
  const where = s === 'all' ? 'All shops' : s === 'store' ? 'Central store' : shops.data?.find((x) => x.id === s)?.name ?? '';
  const html = useMemo(() => {
    if (!settings.data) return '';
    const ql = q.trim().toLowerCase();
    const rows = debtors(vendeurs.filter((v) => (s === 'all' || (s === 'store' ? !v.shop_id : v.shop_id === s)) && (!ql || v.name.toLowerCase().includes(ql))));
    return debtorsHTML(settings.data.company, rows, where, today(), profile!.name, s === 'all');
  }, [vendeurs, s, q, settings.data, where, profile]);
  return (
    <ReportModal title="Debtors list" html={html} name="Debtors list" onClose={onClose}>
      <div className="toolbar" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}><ShopPick shop={s} setShop={setS} store={vendeurs.some((v) => !v.shop_id)} />
        <div className="field" style={{ margin: 0, flex: 1, minWidth: 200 }}><label htmlFor="dq">Vendeur</label><div className="search"><Icon n="search" /><input id="dq" placeholder="All vendeurs, or type a name" value={q} onChange={(e) => setQ(e.target.value)} /></div></div></div>
      <Note i="calendar" style={{ marginTop: 12 }}>What each vendeur owes today, in USD. An unpaid sale counts in the column of how many days it is past its due date (its credit period from the sale); <b>Current</b> is not due yet. The last column is the total owed.</Note>
    </ReportModal>
  );
}

/** Payments taken from vendeurs between two dates; over more than a month, also the stock and the average credit sales
 *  per month of each item. */
export function CollectionsModal({ shop, onClose }: { shop: string; onClose: () => void }) {
  const { profile } = useAuth(), settings = useSettings(), shops = useShops(), products = useProducts(), a = useAction();
  const t0 = today(), [p0] = quickPeriods(t0);
  const [s, setS] = useState(shop), [from, setFrom] = useState(p0[1]), [to, setTo] = useState(p0[2]), [cartons, setCartons] = useState(false);
  const [data, setData] = useState<{ key: string; col: CollectionsData; items: ItemSalesData | null } | null>(null);
  const f = from <= to ? from : to, tt = from <= to ? to : from, long = monthsIn(f, tt) > 1, key = `${s}|${f}|${tt}`;
  const want = useRef('');
  const load = () => a.run(async () => {
    // the central store: every payment, then only its own (no shop); its sales are not in the shops' item sales
    const st = s === 'store', sid = s === 'all' || st ? null : s; want.current = key;
    const [col, items] = await Promise.all([rpc<CollectionsData>('vendeur_collections', { p_from: f, p_to: tt, p_shop: sid })
      .then((c) => (st ? { ...c, payments: c.payments.filter((x) => !x.shop_id) } : c)),
      long && !st ? rpc<ItemSalesData>('item_sales', { p_from: f, p_to: tt, p_shop: sid, p_credit: true }) : Promise.resolve(null)]);
    if (want.current === key) setData({ key, col, items });   // a slower answer for dates changed since is dropped
  });
  useEffect(() => { void load(); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const html = useMemo(() => {
    if (!data || data.key !== key || !settings.data) return '';
    const list = (shops.data ?? []).filter((x) => x.active && (s === 'all' || x.id === s));
    let body = collectionsBody(data.col, s === 'all');
    if (data.items) {
      const rows = itemRows(data.items, new Map((products.data ?? []).map((p) => [p.id, p])));
      body += `<h3 style="margin:20px 0 6px">Credit sales by item: stock and average sales per month</h3>${itemSalesBody(rows, { title: '', from: f, to: tt, shops: list, cartons, credit: true })}`;
    }
    return bookHTML(settings.data.company, 'Collections from vendeurs', `${s === 'all' ? 'All shops' : s === 'store' ? 'Central store' : list[0]?.name ?? ''}, ${periodText(f, tt)}`, body, profile!.name);
  }, [data, key, settings.data, shops.data, products.data, s, f, tt, cartons, profile]);
  return (
    <ReportModal title="Collections" html={html} name="Collections from vendeurs" onClose={onClose} busy={a.busy} err={a.err}>
      <div className="toolbar" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}><ShopPick shop={s} store={!settings.data?.features?.no_warehouse} setShop={(x) => { setS(x); a.setErr(''); }} /></div>
      <Period from={from} to={to} set={(x, y) => { setFrom(x); setTo(y); a.setErr(''); }} />
      {long ? <label className="switch" style={{ marginTop: 8 }}><input id="rctn" type="checkbox" checked={cartons} onChange={(e) => setCartons(e.target.checked)} /><span>Count in cartons (items with pcs per carton)</span></label> : null}
      <Note i="cash" style={{ marginTop: 12 }}>The payments vendeurs made in these dates, by vendeur and one by one, in USD. Choose more than a month (for example <b>Last 3 months</b>) to also see each item's stock and its average credit sales per month{s === 'all' ? ', all shops together and shop by shop' : ''}.</Note>
    </ReportModal>
  );
}

/** Each item's stock now and its average sales per month in the dates: one shop, or every shop together and shop by shop.
 *  credit: only the credit sales to vendeurs. */
export function ItemSalesModal({ credit = false, init, onClose }: { credit?: boolean; init?: { from: string; to: string; shop: string }; onClose: () => void }) {
  const { profile } = useAuth(), settings = useSettings(), shops = useShops(), products = useProducts(), a = useAction();
  const t0 = today(), q3 = quickPeriods(t0)[2];
  const [s, setS] = useState(init?.shop ?? 'all'), [from, setFrom] = useState(init?.from ?? q3[1]), [to, setTo] = useState(init?.to ?? q3[2]), [cartons, setCartons] = useState(false), [cat, setCat] = useState('');
  const [data, setData] = useState<{ key: string; d: ItemSalesData } | null>(null);
  const f = from <= to ? from : to, tt = from <= to ? to : from, key = `${s}|${f}|${tt}`;
  const want = useRef('');
  const load = () => a.run(async () => { want.current = key; const d = await rpc<ItemSalesData>('item_sales', { p_from: f, p_to: tt, p_shop: s === 'all' ? null : s, p_credit: credit }); if (want.current === key) setData({ key, d }); });
  useEffect(() => { void load(); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const all = useMemo(() => (data?.key === key ? itemRows(data.d, byId) : []), [data, key, byId]);
  const cats = useMemo(() => [...new Set(all.map((r) => r.category).filter(Boolean))].sort(), [all]);
  const title = credit ? 'Stock and average credit sales' : 'Stock and average sales';
  const html = useMemo(() => {
    if (data?.key !== key || !settings.data) return '';
    const list = (shops.data ?? []).filter((x) => x.active && (s === 'all' || x.id === s));
    const rows = cat ? all.filter((r) => r.category === cat) : all;
    return itemSalesHTML(settings.data.company, rows, { title: title + (cat ? `: ${cat}` : ''), from: f, to: tt, shops: list, cartons, credit }, profile!.name);
  }, [data, key, settings.data, shops.data, s, all, cat, title, f, tt, cartons, credit, profile]);
  return (
    <ReportModal title={title} html={html} name={title} onClose={onClose} busy={a.busy} err={a.err}>
      <div className="toolbar" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}><ShopPick shop={s} setShop={(x) => { setS(x); a.setErr(''); }} />
        <div className="field" style={{ margin: 0, minWidth: 180 }}><label htmlFor="rcat">Category</label><select id="rcat" className="input" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></div></div>
      <Period from={from} to={to} set={(x, y) => { setFrom(x); setTo(y); a.setErr(''); }} />
      <label className="switch" style={{ marginTop: 8 }}><input id="rctn" type="checkbox" checked={cartons} onChange={(e) => setCartons(e.target.checked)} /><span>Count in cartons (items with pcs per carton)</span></label>
      <Note i="chart" style={{ marginTop: 12 }}>Each item's stock in the shop now and its average {credit ? 'credit sales to vendeurs' : 'sales'} per month: what was sold in the dates divided by the months ({monthsIn(f, tt)} here). With <b>All shops</b>, the total comes first, then each shop. Totals at the end.</Note>
    </ReportModal>
  );
}
