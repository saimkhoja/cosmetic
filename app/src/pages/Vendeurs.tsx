// Vendeurs: resellers who take goods on credit from a shop. The Shop Admin keeps them (credit period, credit limit),
// sells them goods on credit (New sale, at the items' selling prices in USD), takes their payments, gives promo items
// from the stock and keeps or settles the monthly promo report. Francs are at the internal rate (taux interne)
// throughout. Everything here needs the connection.
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../lib/icons';
import { useAuth } from '../auth/AuthProvider';
import { usePromoRange, usePromoReport, useProducts, useRefresh, useSettings, useShops, useStock, useVendeurs } from '../data/queries';
import { useQuery } from '@tanstack/react-query';
import { rows, rpc, supabase } from '../lib/supabase';
import { DeleteInvoice } from './Shop';
import { getDevice, peekInvoiceNo, takeInvoiceNo } from '../offline/store';
import { deviceFor } from '../offline/device';
import { qtyOf, unitLabel, unitsOf, type Unit } from '../lib/units';
import { bookRate, dt, fCDF, fUSD, ld, sum, today } from '../lib/format';
import { printHTML, promoReportHTML, receiptHTML, saleCopies, vendeurPaymentHTML, vendeurStatementHTML } from '../lib/print';
import { Dual2, Empty, goTo, Head, Kpi, Modal, Note, num, useAction, useToast } from '../components/ui';
import { findByCode } from '../lib/items';
import { addSaleRow, creditWarnings, ddmm, mergeSaleRows, saleLine, saleTotals, vendeurPayment, type SaleRow } from '../lib/vendeurs';
import type { Invoice, Product, PromoData, PromoReport, Shop, Vendeur, VendeurPaid, VendeurState, VendeurStatement } from '../lib/types';
import { CollectionsModal, DebtorsModal, ExcelBtn } from '../components/AdminReports';

const monthOf = (d: string) => d.slice(0, 7) + '-01';
/** The central store, as the "shop" printed on its credit sales and payments (its vendeurs and invoices have no shop). */
export const STORE_SHOP: Shop = { id: '', code: 'CS', name: 'Central store', address: '', active: true };
const monthName = (m: string) => new Date(m + 'T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const prevMonth = (m: string) => { const d = new Date(m + 'T00:00:00'); d.setMonth(d.getMonth() - 1); return ld(d).slice(0, 7) + '-01'; };

/** Where a vendeur stands: overdue (with how much and since when), over the limit, or fine. */
export function VendeurChips({ v }: { v: VendeurState }) {
  return (<>
    {v.overdue ? <span className="chip bad"><Icon n="alert" /> Overdue {v.days_overdue} day{v.days_overdue === 1 ? '' : 's'}: {fUSD(v.overdue_amount)}</span> : null}
    {v.over_limit ? <span className="chip warn"><Icon n="alert" /> Over the limit by {fUSD(-v.available)}</span> : null}
    {!v.overdue && !v.over_limit ? (v.balance > 0 ? <span className="chip">Next due {v.oldest_due ? ddmm(v.oldest_due) : '-'}</span> : <span className="chip ok"><Icon n="check" /> Nothing owed</span>) : null}
  </>);
}

/** Promo items picked from the shop's stock: search, then type how many pcs (or sets). Free: only the quantities count,
 *  never an amount (not invoiced, not in the cash collected). From the keyboard: Down and Up choose among the items
 *  found, Enter adds it and goes to its quantity; Enter in a quantity goes back to the search for the next one. */
export function PromoPicker({ products, stockOf, lines, setLines }: { products: Product[]; stockOf: (id: string) => number; rate?: number; lines: Record<string, string>; setLines: (l: Record<string, string>) => void }) {
  const [q, setQ] = useState(''), [hi, setHi] = useState(0);
  const ql = q.trim().toLowerCase();
  const picked = products.filter((p) => (parseInt(lines[p.id]) || 0) > 0);
  const shown = ql ? products.filter((p) => !lines[p.id] && (p.name + ' ' + p.sku + ' ' + p.category).toLowerCase().includes(ql) && stockOf(p.id) > 0).slice(0, 8) : [];
  const pcs = sum(picked, (p) => parseInt(lines[p.id]) || 0);
  const on = Math.min(hi, Math.max(0, shown.length - 1));
  const add = (p: Product) => { setLines({ ...lines, [p.id]: lines[p.id] || '1' }); setQ(''); setHi(0); setTimeout(() => goTo(document.getElementById('pp-' + p.id)), 30); };
  const findKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setHi(Math.max(0, Math.min(shown.length - 1, on + (e.key === 'ArrowDown' ? 1 : -1)))); }
    else if (e.key === 'Enter') { e.preventDefault(); const p = findByCode(products, q.trim()) ?? shown[on]; if (p && stockOf(p.id) > 0) add(p); }
  };
  const back = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); goTo(document.getElementById('promoq')); } };
  return (
    <div className="promopick">
      <div className="search"><Icon n="search" /><input id="promoq" placeholder="Add a promo item: type its name, Down and Up to choose, Enter to add" value={q} onChange={(e) => { setQ(e.target.value); setHi(0); }} onKeyDown={findKey} aria-label="Search promo items" autoComplete="off" autoFocus /></div>
      {shown.length ? <div className="tw"><table className="t keyl" style={{ fontSize: 13.5 }}><tbody>{shown.map((p, i) => <tr key={p.id} className={i === on ? 'on' : ''} onMouseEnter={() => setHi(i)}><td><b>{p.name}</b><div className="code">{stockOf(p.id)} {p.stock_unit} in the shop</div></td>
        <td className="r"><button className="btn sm" tabIndex={-1} onClick={() => add(p)}><Icon n="plus" /> Add</button></td></tr>)}</tbody></table></div> : ql ? <div className="hint">No item in the shop's stock matches</div> : null}
      {Object.keys(lines).length ? <div className="tw" style={{ marginTop: 8 }}><table className="t" style={{ fontSize: 13.5 }}><thead><tr><th>Promo item</th><th className="r">Qty</th><th /></tr></thead><tbody>
        {products.filter((p) => p.id in lines).map((p) => { const n = parseInt(lines[p.id]) || 0, over = n > stockOf(p.id); return <tr key={p.id}><td><b>{p.name}</b><div className={`code ${over ? 'bad' : ''}`}>{stockOf(p.id)} {p.stock_unit} in the shop{over ? ', not enough' : ''}</div></td>
          <td className="r" style={{ width: 110 }}><input id={'pp-' + p.id} className="input" type="number" min="1" step="1" value={lines[p.id]} aria-label={`Promo quantity of ${p.name}`} onChange={(e) => setLines({ ...lines, [p.id]: e.target.value })} onKeyDown={back} style={{ width: 90, textAlign: 'right' }} /><div className="code">{p.stock_unit}</div></td>
          <td style={{ width: 1 }}><button className="iconbtn" title="Remove" aria-label={`Remove ${p.name}`} onClick={() => { const x = { ...lines }; delete x[p.id]; setLines(x); }}><Icon n="x" /></button></td></tr>; })}
        <tr><td><b>Promo items, free</b><div className="code">Not invoiced and not in the cash collected: only the quantities count, in the promo report</div></td><td className="r nw"><b>{pcs} pcs</b></td><td /></tr></tbody></table></div> : null}
    </div>
  );
}
export const promoLines = (lines: Record<string, string>) => Object.entries(lines).map(([product_id, q]) => ({ product_id, qty: parseInt(q) || 0 })).filter((l) => l.qty > 0);

/** Deleting a vendeur: one created by mistake (nothing recorded) goes completely; one with goods, payments or promos is
 *  kept and made inactive, once it owes nothing. True when it was deleted or made inactive. */
async function deleteVendeur(v: Vendeur, toast: (m: string, t?: 'ok' | 'bad' | 'warn') => void, refresh: (...k: string[]) => Promise<unknown>) {
  const used = Math.abs(v.balance - Number(v.opening_value_usd ?? 0)) > 0.004 || !!v.last_payment || v.promo_open_n > 0 || v.open.some((o) => o.invoice_id);
  if (!confirm(used
    ? `${v.name} has goods, payments or promo items recorded, so it cannot be deleted: it is made inactive instead and keeps its history${v.balance > 0 ? ` (it still owes ${fUSD(v.balance)}: take the payment first)` : ''}. Go on?`
    : `Delete vendeur ${v.name}? Nothing was recorded for this vendeur, so it is removed completely${Number(v.opening_value_usd) ? `, with the ${fUSD(Number(v.opening_value_usd))} it was entered as owing` : ''}.`)) return false;
  try {
    const r = await rpc<string>('delete_vendeur', { p_id: v.id });
    await refresh('vendeurs', 'audit');
    toast(r === 'deleted' ? `Vendeur ${v.name} deleted` : `${v.name} made inactive; its history is kept`, r === 'deleted' ? 'ok' : 'warn');
    return true;
  } catch (e) { toast((e as Error).message, 'bad'); return false; }
}

export default function Vendeurs() {
  const { profile } = useAuth();
  // the Admin sees every shop's vendeurs, statements, credit sale invoices and promo reports, and the debtors and
  // collections reports; a shop's vendeurs are kept by its Shop Admin. The Admin keeps the central store's own vendeurs
  // (no shop): adds them, sells to them on credit from the central store's stock and takes their payments
  const isAdmin = profile!.role === 'admin', [shop, setShop] = useState('all'), [debt, setDebt] = useState(false), [coll, setColl] = useState(false);
  const vend = useVendeurs(), shops = useShops(), settings = useSettings(), refresh = useRefresh(), toast = useToast();
  const hasStore = !settings.data?.features?.no_warehouse, mine = (v: Vendeur) => !isAdmin || (!v.shop_id && hasStore);
  const removeVendeur = (v: Vendeur) => deleteVendeur(v, toast, refresh);
  const [q, setQ] = useState(''), [showOff, setShowOff] = useState(false);
  const [edit, setEdit] = useState<Vendeur | 'new' | null>(null), [pay, setPay] = useState<Vendeur | null>(null), [promo, setPromo] = useState<Vendeur | null>(null);
  const [stmt, setStmt] = useState<Vendeur | null>(null), [report, setReport] = useState<string | null>(null), [sale, setSale] = useState<Vendeur | 'pick' | null>(null), [invs, setInvs] = useState(false);
  const thisMonth = monthOf(today());
  const rep = usePromoReport(thisMonth, !isAdmin);
  const all = (vend.data ?? []).filter((v) => !isAdmin || shop === 'all' || (shop === 'store' ? !v.shop_id : v.shop_id === shop)), ql = q.trim().toLowerCase();
  const list = all.filter((v) => (showOff || v.active) && (!ql || (v.name + ' ' + v.phone + ' ' + v.address).toLowerCase().includes(ql)));
  const owed = sum(all, (v) => v.balance), overdue = all.filter((v) => v.overdue), promoOpenN = sum(all, (v) => v.promo_open_n);
  // the month-end reminder: open promo items from a month that is over
  const last = prevMonth(thisMonth), oldest = rep.data?.oldest_open, due = !!oldest && oldest < thisMonth;
  const keptLast = rep.data?.reports.find((r) => r.month === monthOf(oldest ?? last) && r.status === 'kept');
  const shopName = shops.data?.find((s) => s.id === (isAdmin ? shop : profile!.shop_id))?.name ?? '';
  return (
    <>
      <Head t="Vendeurs" s={isAdmin ? `The resellers who take goods on credit: what they owe, their statements, credit sale invoices and promo reports, the debtors list and the collections. The Shop Admin sells to a shop's vendeurs${hasStore ? '; you sell to the central store\'s vendeurs, from the central store' : ''}.`
          : "Resellers who take goods on credit. Sell to them with New sale, at the items' selling prices in USD; take payments, give promo items and see statements here."}
        a={<><button className="btn ghost" id="creditinv" onClick={() => setInvs(true)}><Icon n="receipt" /> Credit sale invoices</button><button className="btn ghost" id="promorep" onClick={() => setReport(due ? monthOf(oldest!) : thisMonth)}><Icon n="gift" /> Promo report</button>
          {isAdmin ? <><button className="btn" id="debtors" onClick={() => setDebt(true)}><Icon n="doc" /> Debtors list</button>
            <button className="btn primary" id="collections" onClick={() => setColl(true)}><Icon n="cash" /> Collections</button>
            {hasStore ? <><button className="btn" id="addvend" onClick={() => setEdit('new')}><Icon n="plus" /> Add store vendeur</button>
            <button className="btn primary" id="newsale" onClick={() => setSale('pick')} disabled={!(vend.data ?? []).some((v) => v.active && !v.shop_id)}><Icon n="cart" /> New sale from store</button></> : null}</> : <>
          <button className="btn" id="addvend" onClick={() => setEdit('new')}><Icon n="plus" /> Add vendeur</button>
          <button className="btn primary" id="newsale" onClick={() => setSale('pick')} disabled={!all.some((v) => v.active)}><Icon n="cart" /> New sale</button></>}</>} />
      {due ? <Note i="calendar" warn style={{ marginBottom: 12 }}><b>The promo report of {monthName(monthOf(oldest!))} is ready.</b> {keptLast ? 'It was kept, not settled: its promo items are still counted.' : 'Keep it, or settle it to start the promo count again at zero.'}{' '}
        <button className="linkbtn" onClick={() => setReport(monthOf(oldest!))}>Open the report</button></Note> : null}
      <div className="kpis">
        <Kpi i="wallet" l="Owed by vendeurs" tone={owed > 0 ? 'warn' : 'ok'}><Dual2 b={fUSD(owed)} s={`${all.filter((v) => v.balance > 0).length} of ${all.filter((v) => v.active).length} vendeurs`} /></Kpi>
        <Kpi i="alert" l="Payments overdue" tone={overdue.length ? 'bad' : ''}><Dual2 b={fUSD(sum(overdue, (v) => v.overdue_amount))} s={`${overdue.length} vendeur${overdue.length === 1 ? '' : 's'}`} /></Kpi>
        <Kpi i="gift" l="Promo items open"><Dual2 b={`${promoOpenN} given`} s="free: counted by quantity in the promo report, not invoiced" /></Kpi>
      </div>
      <div className="toolbar">{isAdmin ? <select className="input" id="vshop" style={{ width: 'auto' }} value={shop} onChange={(e) => setShop(e.target.value)} aria-label="Shop"><option value="all">All shops</option>{hasStore || (vend.data ?? []).some((v) => !v.shop_id) ? <option value="store">Central store</option> : null}{(shops.data ?? []).filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select> : null}
        <div className="search"><Icon n="search" /><input placeholder="Search vendeurs by name or phone" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <span className="chip">{list.length} vendeurs</span>
        {all.some((v) => !v.active) ? <label className="switch" style={{ margin: 0 }}><input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /><span>Show inactive</span></label> : null}</div>
      <div className="card p0"><div className="tw">
        {vend.isLoading ? <Empty i="refresh" t="Loading vendeurs" /> : vend.error ? <Empty i="wifioff" t={(vend.error as Error).message} /> : !list.length ? <Empty i="users" t={all.length ? 'No vendeur matches' : isAdmin && shop !== 'store' ? 'No vendeurs yet' : 'No vendeurs yet. Add one to give goods on credit.'} /> :
          <table className="t" id="vendlist"><thead><tr><th>Vendeur</th><th className="r">Owed</th><th className="r">Credit left</th><th>Payment</th><th className="r">Promo open</th><th /></tr></thead><tbody>
            {list.map((v) => <tr key={v.id} data-find={v.name}>
              <td style={{ minWidth: 190 }}><b>{v.name}</b>{v.active ? null : <> <span className="chip">Inactive</span></>}<div className="code">{isAdmin && shop === 'all' ? v.shop_name + ' · ' : ''}{v.phone ? v.phone + ' · ' : ''}credit {v.credit_days} days, limit {fUSD(v.credit_limit_usd)}</div></td>
              <td className="r nw"><b>{fUSD(v.balance)}</b>{v.last_payment ? <div className="code">paid {fUSD(v.last_payment.amount)}, {dt(v.last_payment.at)}</div> : null}</td>
              <td className={`r nw ${v.available < 0 ? 'bad' : ''}`}>{fUSD(v.available)}</td>
              <td><div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}><VendeurChips v={v} /></div></td>
              <td className="r nw">{v.promo_open_n ? `${v.promo_open_n} given` : '-'}</td>
              <td><div className="act">{!mine(v) ? <button title="Statement" aria-label={`Statement of ${v.name}`} onClick={() => setStmt(v)}><Icon n="doc" /></button> : <>
                <button title="New sale on credit" aria-label={`New sale to ${v.name}`} disabled={!v.active} onClick={() => setSale(v)}><Icon n="cart" /></button>
                <button title="Take a payment" aria-label={`Take a payment from ${v.name}`} disabled={v.balance <= 0} onClick={() => setPay(v)}><Icon n="cash" /></button>
                {isAdmin ? null : <button title="Give promo items" aria-label={`Give promo items to ${v.name}`} disabled={!v.active} onClick={() => setPromo(v)}><Icon n="gift" /></button>}
                <button title="Statement" aria-label={`Statement of ${v.name}`} onClick={() => setStmt(v)}><Icon n="doc" /></button>
                <button title="Edit" aria-label={`Edit ${v.name}`} onClick={() => setEdit(v)}><Icon n="edit" /></button>
                <button title="Delete vendeur" aria-label={`Delete ${v.name}`} onClick={() => void removeVendeur(v)}><Icon n="trash" /></button></>}</div></td>
            </tr>)}
          </tbody></table>}
      </div></div>
      {isAdmin ? <Note i="eye" style={{ marginTop: 12 }}>You see what the Shop Admins do with their vendeurs; adding a shop's vendeurs, its credit sales, payments and promo items are done by the Shop Admin of each shop.{hasStore ? <> The <b>central store's vendeurs</b> are yours: <b>Add store vendeur</b>, then <b>New sale from store</b> gives them goods on credit from the central store's stock, and the cash button takes their payments.</> : null} <b>Debtors list</b>: what each vendeur owes by how long it is overdue. <b>Collections</b>: the payments taken between two dates, and over more than a month each item's stock and average credit sales.</Note>
      : <Note i="cart" style={{ marginTop: 12 }}>To give goods on credit, press <b>New sale</b> (or the cart on a vendeur's row), choose the vendeur and the items. The vendeur owes the items' selling prices in USD; the Francs are at the internal rate. Goods can still be given when a vendeur is overdue or over the limit: the sale warns first.</Note>}
      {edit ? <VendeurForm v={edit === 'new' ? null : edit} onClose={() => setEdit(null)} /> : null}
      {pay ? <PayModal v={pay} onClose={() => setPay(null)} /> : null}
      {sale ? <SaleModal first={sale === 'pick' ? null : sale} onClose={() => setSale(null)} /> : null}
      {promo ? <PromoModal v={promo} onClose={() => setPromo(null)} /> : null}
      {stmt ? <StatementModal v={stmt} onClose={() => setStmt(null)} /> : null}
      {invs ? <CreditInvoices vendeurs={all} shop={isAdmin ? shop : undefined} onClose={() => setInvs(false)} /> : null}
      {report ? <PromoReportModal month={report} shopName={shopName} shop={isAdmin ? shop : undefined} onClose={() => { setReport(null); void refresh('vendeurs'); }} /> : null}
      {debt ? <DebtorsModal vendeurs={vend.data ?? []} shop={shop} onClose={() => setDebt(false)} /> : null}
      {coll ? <CollectionsModal shop={shop} onClose={() => setColl(false)} /> : null}
    </>
  );
}

function VendeurForm({ v, onClose }: { v: Vendeur | null; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction(), b = useAction(), book = bookRate(useSettings().data);
  // what is owed from before, in USD: dollars, and Francs at a taux (a vendeur saved before owed Francs only)
  const oc0 = v ? (v.opening_cdf ?? (v.opening_usd ? 0 : v.opening_balance)) : 0;
  const [f, setF] = useState({ name: v?.name ?? '', phone: v?.phone ?? '', address: v?.address ?? '', notes: v?.notes ?? '', credit_days: String(v?.credit_days ?? 30),
    credit_limit_usd: v?.credit_limit_usd ? String(v.credit_limit_usd) : '', opening_cdf: oc0 ? String(oc0) : '', opening_usd: v?.opening_usd ? String(v.opening_usd) : '', active: v?.active ?? true });
  const [typedRate, setRate] = useState<string | null>(oc0 && v?.opening_rate ? String(v.opening_rate) : null);
  const orate = Number(typedRate ?? book) || 0, ou = Math.round((num(f.opening_usd) || 0) * 100) / 100, oc = num(f.opening_cdf) || 0;
  const obUsd = Math.round((ou + (oc > 0 && orate > 0 ? oc / orate : 0)) * 100) / 100, rateOff = oc > 0 && (orate < book / 2 || orate > book * 2);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = () => a.run(async () => {
    if (!f.name.trim()) throw new Error('Enter the vendeur name');
    const lim = num(f.credit_limit_usd), days = num(f.credit_days);
    if (!(lim > 0)) throw new Error('Enter the credit limit in USD');
    if (!(days >= 0 && days <= 365) || days % 1) throw new Error('Credit period must be 0 to 365 days');
    if (oc < 0 || oc % 1 || ou < 0) throw new Error('Opening balance must be a whole amount of 0 or more');
    if (rateOff) throw new Error(`Check the rate: ${fCDF(orate)} is far from the internal rate (${fCDF(book)})`);
    await rpc('save_vendeur', { p: { id: v?.id ?? null, name: f.name, phone: f.phone, address: f.address, notes: f.notes, active: f.active, credit_limit_usd: lim, credit_days: days,
      opening_cdf: oc, opening_usd: ou, opening_rate: oc > 0 ? orate : null } });
    await refresh('vendeurs', 'audit'); toast(v ? 'Vendeur saved' : `Vendeur ${f.name.trim()} added`); onClose();
  });
  const del = () => b.run(async () => { if (v && await deleteVendeur(v, toast, refresh)) onClose(); });
  return (
    <Modal title={v ? `Edit vendeur ${v.name}` : 'Add vendeur'} icon="user" onClose={onClose} foot={<>{v ? <button className="btn danger" disabled={b.busy} onClick={() => void del()}><Icon n="trash" /> Delete vendeur</button> : null}<span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="vsave" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> Save vendeur</button></>}>
      <div className="field"><label htmlFor="vname">Name of the vendeur</label><input id="vname" className="input" maxLength={40} value={f.name} onChange={set('name')} autoFocus /></div>
      <div className="frow"><div className="field"><label htmlFor="vdays">Credit period (days)</label><input id="vdays" className="input" type="number" min="0" max="365" step="1" value={f.credit_days} onChange={set('credit_days')} /><span className="hint">Goods given are due after this many days</span></div>
        <div className="field"><label htmlFor="vlim">Credit limit (USD)</label><input id="vlim" className="input" type="number" min="1" step="0.01" value={f.credit_limit_usd} onChange={set('credit_limit_usd')} /><span className="hint">The most the vendeur should owe at once, in dollars. Payments bring the credit back.</span></div></div>
      <div className="frow"><div className="field"><label htmlFor="vphone">Phone</label><input id="vphone" className="input" maxLength={30} value={f.phone} onChange={set('phone')} /></div>
      </div>
      <div className="card" style={{ background: 'var(--bg)', padding: 12, marginBottom: 12 }} id="vopening"><b>Already owes</b> <span className="code">what the vendeur owed before QuickSales, if anything: in USD, CDF or both</span>
        <div className="frow" style={{ marginTop: 8 }}>
          <div className="field"><label htmlFor="vobusd">USD</label><input id="vobusd" className="input" type="number" min="0" step="0.01" value={f.opening_usd} placeholder="0" onChange={set('opening_usd')} /></div>
          <div className="field"><label htmlFor="vob">CDF</label><input id="vob" className="input" type="number" min="0" step="1" value={f.opening_cdf} placeholder="0" onChange={set('opening_cdf')} /></div>
          {oc > 0 ? <div className="field"><label htmlFor="vobrate">Taux: 1 USD in CDF{typedRate !== null && Number(typedRate) !== book ? <span className="chip warn" style={{ marginLeft: 6 }}>typed by hand</span> : null}</label>
            <input id="vobrate" className="input" type="number" min="1" step="1" value={typedRate ?? String(book)} onChange={(e) => setRate(e.target.value)} />
            <span className="hint">{typedRate !== null && Number(typedRate) !== book ? <button type="button" className="linkbtn" onClick={() => setRate(null)}>Use the internal rate ({fCDF(book)})</button> : 'The internal rate, as for payments in Francs'}</span></div> : null}
        </div>
        {obUsd > 0 ? <div className={rateOff ? 'lerr' : 'code'} style={{ marginTop: 2 }}>{rateOff ? `Check the rate: ${fCDF(orate)} is far from the internal rate (${fCDF(book)})` : <>Owes from before: <b>{fUSD(obUsd)}</b>{oc > 0 ? ` (${ou ? fUSD(ou) + ' + ' : ''}${fCDF(oc)} at ${orate})` : ''}</>}</div> : null}
      </div>
      <div className="field"><label htmlFor="vaddr">Address</label><input id="vaddr" className="input" maxLength={80} value={f.address} onChange={set('address')} /></div>
      <div className="field"><label htmlFor="vnotes">Notes</label><input id="vnotes" className="input" maxLength={200} value={f.notes} onChange={set('notes')} /></div>
      {v ? <label className="switch"><input type="checkbox" checked={f.active} onChange={set('active')} /><span>Active: goods can be given to this vendeur</span></label> : null}
      <div className="lerr">{a.err || b.err}</div>
    </Modal>
  );
}

/** A vendeur's payment off what they owe in USD: dollars count one for one, Francs at the internal rate (taux interne) of
 *  Settings. Dollars worth more than is owed get the rest back in Francs. */
function PayModal({ v, onClose }: { v: Vendeur; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction(), settings = useSettings(), shops = useShops();
  const book = bookRate(settings.data);
  const [cdf, setCdf] = useState(''), [usd, setUsd] = useState(''), [note, setNote] = useState(''), [print, setPrint] = useState(true);
  // the day the vendeur paid: today, or an earlier day for a payment entered late (it counts at the end of that day)
  const now = today(), [day, setDay] = useState(now), first = ld(v.created_at), past = !!day && day < now;
  const rate = String(book);
  const P = vendeurPayment(v.balance, usd, cdf, rate, book), any = P.value > 0;
  const go = () => a.run(async () => {
    if (!any) throw new Error('Enter the amount paid, in USD or CDF');
    if (P.err) throw new Error(P.err);
    if (!day || day > now) throw new Error('Choose the date paid: today or an earlier day');
    if (day < first) throw new Error(`The date paid cannot be before ${v.name} was added (${ddmm(first)})`);
    // the till this is taken on, so that till's own shift end report counts it too (none for the central store)
    const dev = v.shop_id ? await getDevice(v.shop_id) : null;
    const r = await rpc<VendeurPaid>('vendeur_pay', { p: { vendeur_id: v.id, paid_cdf: P.cdf, paid_usd: P.usd, rate: P.rate, note, device_id: dev?.id ?? null, paid_on: past ? day : null } });
    const shop = v.shop_id ? shops.data?.find((s) => s.id === v.shop_id) : STORE_SHOP;
    if (print && shop) printHTML(vendeurPaymentHTML(r, settings.data?.company ?? {}, shop));
    await refresh('vendeurs', 'audit', 'report');
    toast(`Payment ${r.no} from ${v.name}${past ? `, paid on ${ddmm(day)}` : ''}: ${fUSD(r.amount)}${r.change_cdf ? `, give back ${fCDF(r.change_cdf)}` : ''}. ${r.state.balance > 0 ? `Still owes ${fUSD(r.state.balance)}.` : 'Nothing left to pay.'}`); onClose();
  });
  const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } };
  return (
    <Modal title={`Payment from ${v.name}`} icon="cash" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="vpay" disabled={a.busy || !any || !!P.err} onClick={() => void go()}><Icon n="check" /> Take payment</button></>}>
      <div className="kpis"><Kpi i="wallet" l="Owes" tone="warn"><Dual2 b={fUSD(v.balance)} s={`${P.rate > 0 ? `≈ ${fCDF(P.allCdf)} at ${P.rate} · ` : ''}limit ${fUSD(v.credit_limit_usd)}`} /></Kpi>{v.overdue ? <Kpi i="alert" l="Overdue" tone="bad"><Dual2 b={fUSD(v.overdue_amount)} s={`${v.days_overdue} days`} /></Kpi> : null}</div>
      {v.open.length ? <div className="tw" style={{ marginBottom: 12 }}><table className="t" style={{ fontSize: 13.5 }}><thead><tr><th>Goods</th><th>Due</th><th className="r">Still owed</th></tr></thead><tbody>
        {v.open.map((o) => <tr key={o.no}><td>{o.no}<div className="code">{ddmm(o.date)}, {fUSD(o.amount)}</div></td><td>{o.days_overdue ? <span className="chip bad">{ddmm(o.due)}, {o.days_overdue} days late</span> : ddmm(o.due)}</td><td className="r">{fUSD(o.owed)}</td></tr>)}</tbody></table></div> : null}
      <div className="frow">
        <div className="field"><label htmlFor="vusd">USD received</label><input id="vusd" className="input" type="number" min="0" step="1" inputMode="decimal" value={usd} onChange={(e) => setUsd(e.target.value)} onKeyDown={enter} placeholder="0" autoFocus /></div>
        <div className="field"><label htmlFor="vamt">CDF received</label><input id="vamt" className="input" type="number" min="0" step="50" inputMode="numeric" value={cdf} onChange={(e) => setCdf(e.target.value)} onKeyDown={enter} placeholder="0" /></div>
      </div>
      <div className="cnotes">
        {P.allUsd > 0 ? <button type="button" className={!cdf && P.usd === P.allUsd ? 'on' : ''} onClick={() => { setUsd(String(P.allUsd)); setCdf(''); }}>All in USD: ${P.allUsd}</button> : null}
        {P.allCdf > 0 ? <button type="button" className={!usd && P.cdf === P.allCdf ? 'on' : ''} onClick={() => { setCdf(String(P.allCdf)); setUsd(''); }}>All in CDF: {fCDF(P.allCdf)}</button> : null}
      </div>
      <div className="note" id="vrate" style={{ marginBottom: 12 }}><Icon n="exchange" /><div>Francs count at the <b>internal rate: 1 USD = {fCDF(book)}</b> (Settings). Dollars count one for one.</div></div>
      <div id="vpaysum" className={`paychange ${!any ? '' : P.err ? 'bad' : 'ok'}`}>
        <span>{!any ? 'Paid' : P.err ? 'Check the payment' : P.change ? 'Change to give' : 'Paid'}</span>
        <b>{!any ? '-' : P.err ? '' : P.change ? fCDF(P.change) : fUSD(P.amount)}</b></div>
      {any && P.err ? <Note warn i="alert">{P.err}</Note> : null}
      {any && !P.err ? <Note i="check">{P.cdf > 0 ? <>{fCDF(P.cdf)} at {P.rate} = <b>{fUSD(Math.round((P.cdf / P.rate) * 100) / 100)}</b>{P.usd > 0 ? <> + {fUSD(P.usd)}</> : null}. </> : null}{P.change ? <>{fUSD(P.amount)} off the debt. </> : null}
        {P.after > 0 ? <>After this payment {v.name} owes {fUSD(P.after)}; credit left {fUSD(v.available + P.amount)}.</> : <>{v.name} has nothing left to pay.</>} The oldest goods are paid first.</Note> : null}
      <div className="field"><label htmlFor="vpday">Date paid</label><input id="vpday" className="input" type="date" min={first} max={now} value={day} onChange={(e) => setDay(e.target.value)} />
        <span className="hint">{past ? <>Paid on <b>{ddmm(day)}</b>: it counts at the end of that day, in the statement, that day's collections and day end report, and the cash. <button type="button" className="linkbtn" onClick={() => setDay(now)}>Today</button></> : 'Today. For a payment made on an earlier day, choose that day.'}</span></div>
      <div className="field"><label htmlFor="vnote">Note</label><input id="vnote" className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" /></div>
      <label className="switch"><input type="checkbox" checked={print} onChange={(e) => setPrint(e.target.checked)} /><span>Print a receipt for the vendeur</span></label>
      <Note>{v.shop_id ? "Francs go into the shop's cash, dollars into its USD cash; both show on the shift end report." : "Francs go into the central store's cash, dollars into its USD cash (Accounts)."}</Note>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

function PromoModal({ v, onClose }: { v: Vendeur; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction(), settings = useSettings(), products = useProducts(), stock = useStock(v.shop_id);
  const [lines, setLines] = useState<Record<string, string>>({}), [note, setNote] = useState('');
  const at = useMemo(() => new Map((stock.data ?? []).map((r) => [r.product_id, r.qty])), [stock.data]);
  const live = (products.data ?? []).filter((p) => p.active);
  const go = () => a.run(async () => {
    const l = promoLines(lines);
    if (!l.length) throw new Error('Add the promo items');
    const r = await rpc<{ no: string; value: number }>('give_promo', { p: { vendeur_id: v.id, lines: l, note } });
    await refresh('vendeurs', 'stock', 'audit'); toast(`Promo ${r.no} for ${v.name}: ${sum(l, (x) => x.qty)} pcs, free, not invoiced`); onClose();
  });
  return (
    <Modal title={`Promo items for ${v.name}`} icon="gift" wide onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="vpromo" disabled={a.busy} onClick={() => void go()}><Icon n="check" /> Give promo items</button></>}>
      <Note i="gift">Promo items are given free: they leave the shop's stock but are not on an invoice and the vendeur does not owe them. They add up in the monthly promo report. To give them with goods on credit, use On credit at the till.</Note>
      <PromoPicker products={live} stockOf={(id) => at.get(id) ?? 0} rate={settings.data?.rate ?? 0} lines={lines} setLines={setLines} />
      <div className="field" style={{ marginTop: 10 }}><label htmlFor="pnote">Note</label><input id="pnote" className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional, for example the offer" /></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

function StatementModal({ v, onClose }: { v: Vendeur; onClose: () => void }) {
  const { profile } = useAuth(), refresh = useRefresh(), toast = useToast(), a = useAction(), settings = useSettings();
  const [from, setFrom] = useState(ld(Date.now() - 90 * 864e5)), [to, setTo] = useState(today()), [st, setSt] = useState<VendeurStatement | null>(null), [tick, setTick] = useState(0);
  const ro = profile!.role === 'admin' && !!v.shop_id, stHTML = st ? vendeurStatementHTML(st, settings.data?.company ?? {}, profile!.name) : '';
  useEffect(() => { void a.run(async () => setSt(await rpc<VendeurStatement>('vendeur_statement', { p_id: v.id, p_from: from, p_to: to }))); }, [v.id, from, to, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const cancelPay = (id: string, no: string) => { const r = prompt(`Cancel payment ${no}? Write the reason:`); if (!r) return; void a.run(async () => { await rpc('cancel_vendeur_payment', { p_id: id, p_reason: r }); await refresh('vendeurs', 'audit', 'report'); toast(`Payment ${no} cancelled`, 'warn'); setTick((x) => x + 1); }); };
  const cancelPromo = (id: string, no: string) => { const r = prompt(`Cancel promo ${no}? Its items go back into the stock. Write the reason:`); if (!r) return; void a.run(async () => { await rpc('cancel_promo', { p_id: id, p_reason: r }); await refresh('vendeurs', 'stock', 'audit'); toast(`Promo ${no} cancelled, items back in stock`, 'warn'); setTick((x) => x + 1); }); };
  let run = st?.brought_forward ?? 0;
  return (
    <Modal title={`Statement of ${v.name}`} icon="doc" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Close</button><ExcelBtn html={stHTML} name={`Statement ${v.name}`} /><button className="btn primary" disabled={!st} onClick={() => printHTML(stHTML)}><Icon n="printer" /> Print statement</button></>}>
      <div className="frow three"><div className="field"><label>From</label><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div><div className="field"><label>To</label><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <div className="field"><label>Owed today</label><div style={{ paddingTop: 8 }}><b>{fUSD(v.balance)}</b> <VendeurChips v={v} /></div></div></div>
      {!st ? <Empty i="refresh" t="Loading the statement" /> : <>
        <div className="tw"><table className="t" id="vstmt"><thead><tr><th>Date</th><th>No.</th><th>Particulars</th><th className="r">Goods USD</th><th className="r">Paid USD</th><th className="r">Balance USD</th></tr></thead><tbody>
          <tr><td>{ddmm(st.from)}</td><td /><td><b>Brought forward</b></td><td /><td /><td className="r">{fUSD(st.brought_forward)}</td></tr>
          {st.lines.map((l, i) => { run += l.dr - l.cr; return <tr key={i}><td className="nw">{ddmm(l.date)}</td><td className="nw">{l.no}</td><td>{l.what}{(l.items ?? []).map((it, k) => <div key={k} className="stitem"><span>{it.qty} {it.unit} {it.name}</span><span>{fUSD(it.amount)}</span></div>)}{l.due ? <div className="code">due {ddmm(l.due)}</div> : null}</td><td className="r nw">{l.dr ? fUSD(l.dr) : ''}</td><td className="r nw">{l.cr ? fUSD(l.cr) : ''}</td><td className="r nw">{fUSD(run)}</td></tr>; })}
          <tr><td colSpan={3}><b>Totals</b></td><td className="r nw"><b>{fUSD(st.total_dr)}</b></td><td className="r nw"><b>{fUSD(st.total_cr)}</b></td><td className="r nw"><b>{fUSD(st.closing)}</b></td></tr></tbody></table></div>
        {st.payments.length ? <><h3 style={{ marginTop: 16 }}><Icon n="cash" /> Payments</h3><div className="tw"><table className="t" style={{ fontSize: 13.5 }}><tbody>{st.payments.map((x) => <tr key={x.id}><td className="nw">{x.no}<div className="code">{x.entered_at ? ddmm(ld(x.at)) : dt(x.at)}, {x.by_name}</div>{x.entered_at ? <div className="code">entered {dt(x.entered_at)}</div> : null}</td><td><div>{[x.paid_usd ? fUSD(x.paid_usd) : '', x.paid_cdf ? `${fCDF(x.paid_cdf)} at ${x.usd_rate ?? ''}` : ''].filter(Boolean).join(' + ')}{x.change_cdf ? `, ${fCDF(x.change_cdf)} given back` : ''}</div>{x.note}{x.status === 'cancelled' ? <div className="code bad">Cancelled: {x.cancel_reason}</div> : null}</td>
          <td className="r nw">{x.status === 'cancelled' ? <s>{fUSD(x.amount)}</s> : fUSD(x.amount)}</td><td style={{ width: 1 }}>{x.status === 'ok' && !ro ? <button className="btn sm" disabled={a.busy} onClick={() => cancelPay(x.id, x.no)}><Icon n="x" /> Cancel</button> : null}</td></tr>)}</tbody></table></div></> : null}
        {st.promos.length ? <><h3 style={{ marginTop: 16 }}><Icon n="gift" /> Promo items given (not owed)</h3><div className="tw"><table className="t" style={{ fontSize: 13.5 }}><tbody>{st.promos.map((p) => <tr key={p.id}><td className="nw">{p.no}<div className="code">{ddmm(p.date)}{p.invoice ? `, with ${p.invoice}` : ''}</div></td>
          <td>{(p.items ?? []).map((i) => `${i.qty} ${i.unit} ${i.name}`).join(', ')}{p.note ? <div className="code">{p.note}</div> : null}</td><td className="r nw">{sum(p.items ?? [], (i) => i.qty)} pcs</td>
          <td style={{ width: 1 }}>{p.status === 'settled' ? <span className="chip ok">Settled</span> : ro ? null : <button className="btn sm" disabled={a.busy} onClick={() => cancelPromo(p.id, p.no)}><Icon n="x" /> Cancel</button>}</td></tr>)}</tbody></table></div></> : null}
      </>}
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** The promo report of a period: From and To dates, with This month, Last month, Last 3 months and Last 6 months a click
 *  away. The promo items given out in those dates, by quantity; Keep saves it, Settle closes the open ones. */
export function PromoReportModal({ month: m0, shopName: name0, shop, onClose }: { month: string; shopName: string; shop?: string; onClose: () => void }) {
  const { profile } = useAuth(), refresh = useRefresh(), toast = useToast(), a = useAction(), settings = useSettings(), shops = useShops();
  // the Admin views and prints the report of a shop (chosen here); only the Shop Admin keeps, settles or cancels
  const ro = profile!.role === 'admin', open = (shops.data ?? []).filter((x) => x.active);
  const [pick, setPick] = useState(shop && shop !== 'all' ? shop : ''), sh = ro ? pick || open[0]?.id || '' : null;
  const shopName = ro ? open.find((x) => x.id === sh)?.name ?? '' : name0;
  const t0 = today(), monthEnd = (m: string) => { const d = new Date(m + 'T12:00:00'); d.setMonth(d.getMonth() + 1, 0); return ld(d); };
  const [from, setFrom] = useState(m0.slice(0, 8) + '01'), [to, setTo] = useState(() => { const e = monthEnd(m0.slice(0, 8) + '01'); return e > t0 ? t0 : e; });
  const [view, setView] = useState<PromoReport['reports'][number] | null>(null);
  const f = from <= to ? from : to, tt = from <= to ? to : from;
  const rep = usePromoRange(f, tt, !ro || !!sh, sh), d = rep.data;
  // quick periods: whole calendar months (the current month up to today)
  const monthsBack = (n: number) => { const d0 = new Date(t0 + 'T12:00:00'); d0.setDate(1); d0.setMonth(d0.getMonth() - n); return ld(d0); };
  const quick: [string, string, string][] = [['This month', t0.slice(0, 8) + '01', t0], ['Last month', monthsBack(1), monthEnd(monthsBack(1))],
    ['Last 3 months', monthsBack(3), monthEnd(monthsBack(1))], ['Last 6 months', monthsBack(6), monthEnd(monthsBack(1))]];
  const dd = (x: string) => new Date(x + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const period = `${dd(f)} to ${dd(tt)}`;
  const kept = d?.reports.find((r) => r.from === f && r.to === tt && r.status === 'kept');
  const close = (action: 'keep' | 'settle') => a.run(async () => {
    if (action === 'settle' && !confirm(`Settle the promo items given from ${period}? Their ${d?.open_pcs ?? 0} open pieces are closed and their promo count starts again at zero. The settled report is kept to view and print.`)) return;
    await rpc('close_promo_range', { p_from: f, p_to: tt, p_action: action });
    await refresh('vendeurs', 'audit'); void rep.refetch();
    toast(action === 'settle' ? `Promo report ${period} settled; the count starts again at zero` : `Promo report ${period} kept; its promos stay open`);
  });
  const printIt = (x: PromoData, status: 'open' | 'kept' | 'settled') => printHTML(promoReportHTML(x, settings.data?.company ?? {}, shopName, profile!.name, status));
  // a promo given with a cash sale by mistake: its items go back into the stock
  const cancelCash = (id: string, no: string) => { const r = prompt(`Cancel promo ${no}? Its items go back into the stock. Write the reason:`); if (!r) return;
    void a.run(async () => { await rpc('cancel_promo', { p_id: id, p_reason: r }); await refresh('vendeurs', 'stock', 'audit'); void rep.refetch(); toast(`Promo ${no} cancelled, items back in stock`, 'warn'); }); };
  const shown: PromoData | undefined = view?.data ?? d;
  const repName = (r: { month: string; from?: string | null; to?: string | null }) => (r.from && r.to ? `${dd(r.from)} to ${dd(r.to)}` : monthName(r.month));
  return (
    <Modal title="Promo report" icon="gift" xl onClose={onClose} foot={view ? <><button className="btn" onClick={() => setView(null)}>Back</button><ExcelBtn html={promoReportHTML(view.data, settings.data?.company ?? {}, shopName, profile!.name, view.status)} name={`Promo report ${shopName}`} /><button className="btn primary" onClick={() => printIt(view.data, view.status)}><Icon n="printer" /> Print</button></>
      : <><button className="btn" onClick={onClose}>Close</button><span className="sp" /><ExcelBtn html={d?.items?.length ? promoReportHTML(d, settings.data?.company ?? {}, shopName, profile!.name, kept ? 'kept' : 'open') : ''} name={`Promo report ${shopName}`} />
        <button className="btn" disabled={!d?.items?.length} onClick={() => d && printIt(d, kept ? 'kept' : 'open')}><Icon n="printer" /> Print</button>
        {ro ? null : <><button className="btn" id="promokeep" disabled={a.busy || !d?.n} onClick={() => void close('keep')}><Icon n="doc" /> Keep report</button>
        <button className="btn primary" id="promosettle" disabled={a.busy || !d?.open_n} onClick={() => void close('settle')}><Icon n="check" /> Settle</button></>}</>}>
      {view ? <Note i="doc">{view.status === 'settled' ? 'Settled' : 'Kept'} report of {repName(view)}, {dt(view.at)} by {view.by_name}.</Note> : <>
        <div className="toolbar" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
          {ro ? <div className="field" style={{ margin: 0 }}><label htmlFor="pshop">Shop</label><select id="pshop" className="input" value={sh ?? ''} onChange={(e) => setPick(e.target.value)}>{open.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div> : null}
          <div className="field" style={{ margin: 0 }}><label htmlFor="pfrom">From</label><input id="pfrom" className="input" type="date" value={from} max={t0} onChange={(e) => e.target.value && setFrom(e.target.value)} /></div>
          <div className="field" style={{ margin: 0 }}><label htmlFor="pto">To</label><input id="pto" className="input" type="date" value={to} max={t0} onChange={(e) => e.target.value && setTo(e.target.value)} /></div>
          <div className="seg" id="pquick">{quick.map(([l, a1, b1]) => <button key={l} type="button" className={f === a1 && tt === b1 ? 'on' : ''} onClick={() => { setFrom(a1); setTo(b1); }}>{l}</button>)}</div>
        </div>
        <div className="frow three" style={{ marginTop: 12 }}>
          <div className="field"><label>Given out, {period}</label><div style={{ paddingTop: 4 }}><b>{d?.pcs ?? 0} pieces</b>{d?.n ? <span className="code"> · {d.cash_pcs ?? 0} with cash sales, {d.credit_pcs ?? 0} with credit sales</span> : null}</div></div>
          <div className="field"><label>Still open</label><div style={{ paddingTop: 4 }}><b>{d?.open_pcs ?? 0} pieces</b>{d && d.pcs > (d.open_pcs ?? 0) ? <span className="code"> · {d.pcs - (d.open_pcs ?? 0)} settled already</span> : null}</div></div>
          <div className="field"><label>Status</label><div style={{ paddingTop: 4 }}>{kept ? <span className="chip warn">Kept {dt(kept.at)}, not settled</span> : d?.open_n ? <span className="chip">Not kept or settled</span> : <span className="chip ok">Nothing open</span>}</div></div></div></>}
      {rep.isLoading && !view ? <Empty i="refresh" t="Loading the report" /> : !shown?.items?.length ? <Empty i="gift" t={`No promo items given out from ${period}`} /> :
        <div className="tw"><table className="t" id="promotable"><thead><tr><th>Item</th><th className="r">Pieces given out</th><th className="r">Cash sales</th><th className="r">Credit sales</th></tr></thead><tbody>
          {shown.items.map((i) => <tr key={i.name}><td><b>{i.name}</b>{i.carried ? <div className="code">{i.carried} from earlier months</div> : null}</td>
            <td className="r nw"><b>{i.qty}</b>{i.unit !== 'pcs' ? ` ${i.unit}` : ''}</td><td className="r nw">{i.cash_qty ?? '-'}</td><td className="r nw">{i.credit_qty ?? i.qty}</td></tr>)}
          <tr><td><b>Total</b></td><td className="r nw"><b>{shown.pcs}</b></td><td className="r nw"><b>{shown.cash_pcs ?? '-'}</b></td><td className="r nw"><b>{shown.credit_pcs ?? shown.pcs}</b></td></tr></tbody></table></div>}
      {!view && d?.cash_promos?.length ? <><h3 style={{ marginTop: 16 }}><Icon n="gift" /> Given with cash sales</h3><div className="tw"><table className="t" style={{ fontSize: 13.5 }}><tbody>{d.cash_promos.map((p) => <tr key={p.id}>
        <td className="nw">{p.no}<div className="code">{ddmm(p.date)}{p.invoice ? `, with ${p.invoice}` : ''}, {p.by_name}</div></td><td>{(p.items ?? []).map((i) => `${i.qty} ${i.unit} ${i.name}`).join(', ')}</td><td className="r nw">{sum(p.items ?? [], (i) => i.qty)} pcs</td>
        <td style={{ width: 1 }}>{(p as { status?: string }).status === 'settled' ? <span className="chip ok">Settled</span> : ro ? null : <button className="btn sm" disabled={a.busy} onClick={() => cancelCash(p.id, p.no)}><Icon n="x" /> Cancel</button>}</td></tr>)}</tbody></table></div></> : null}
      {!view && !ro ? <Note i="gift" style={{ marginTop: 12 }}>Choose the dates, or press <b>This month</b>, <b>Last month</b>, <b>Last 3 months</b> or <b>Last 6 months</b>. <b>Keep report</b> saves it as it is; its promos stay open. <b>Settle</b> closes the open promo items of these dates: their count starts again at zero, and the settled report stays here to view and print.</Note> : null}
      {!view && d?.reports.length ? <><h3 style={{ marginTop: 16 }}><Icon n="doc" /> Reports kept and settled</h3><div className="tw"><table className="t" style={{ fontSize: 13.5 }}><tbody>{d.reports.map((r) => <tr key={r.id}><td><b>{repName(r)}</b><div className="code">{dt(r.at)}, {r.by_name}</div></td>
        <td>{r.status === 'settled' ? <span className="chip ok">Settled</span> : <span className="chip warn">Kept</span>}</td><td className="r nw">{r.data?.pcs ?? '-'} pieces</td>
        <td style={{ width: 1 }}><button className="btn sm" onClick={() => setView(r)}><Icon n="eye" /> View</button></td></tr>)}</tbody></table></div></> : null}
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** At the till: give the goods in the sale on credit to a vendeur, with promo items if any. Warns (but allows) when the
 *  vendeur is overdue or the goods take them over the credit limit. */
const unitKey = (u: Unit) => (u.piece ? 'piece' : u.u);

/** A sale to a vendeur, on credit: the vendeur, the items and quantities. Each line is the item's selling price in USD
 *  (set by the Admin) × the quantity, and the vendeur owes exactly the total; the Francs are those dollars at the
 *  internal rate. The stock leaves the shop now; it is printed like a till invoice, with this shop's till numbering. */
function SaleModal({ first, onClose }: { first: Vendeur | null; onClose: () => void }) {
  // the Admin sells from the central store (to its own vendeurs), a Shop Admin from the shop
  const { profile } = useAuth(), store = profile!.role === 'admin', shopId = store ? null : profile!.shop_id!, where = store ? 'store' : 'shop';
  const vend = useVendeurs(), products = useProducts(), stock = useStock(shopId, !store), settings = useSettings(), shops = useShops();
  const refresh = useRefresh(), toast = useToast(), a = useAction();
  const book = bookRate(settings.data);
  const [sel, setSel] = useState<string | null>(first?.id ?? null), [vq, setVq] = useState(''), [q, setQ] = useState('');
  // the vendeur and the item (with its unit) Down and Up have chosen in the lists found, for Enter
  const [vhi, setVhi] = useState(0), [hi, setHi] = useState(0);
  const [rows, setRows] = useState<SaleRow[]>([]), [day, setDay] = useState(today()), [irTyped, setIr] = useState<string | null>(null);
  const [promoOn, setPromoOn] = useState(false), [promo, setPromo] = useState<Record<string, string>>({}), [note, setNote] = useState('');
  const ir = Number(irTyped ?? book) || 0, irOff = !(ir > 0) || ir < book / 2 || ir > book * 2, past = day < today();
  const live = (vend.data ?? []).filter((v) => v.active && (!store || !v.shop_id)), v = live.find((x) => x.id === sel) ?? null;
  const vql = vq.trim().toLowerCase(), vlist = live.filter((x) => !vql || (x.name + ' ' + x.phone).toLowerCase().includes(vql));
  const von = Math.min(vhi, Math.max(0, vlist.length - 1));
  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const at = useMemo(() => new Map(store ? (products.data ?? []).map((p) => [p.id, Number(p.wh_qty)] as [string, number]) : (stock.data ?? []).map((r) => [r.product_id, r.qty] as [string, number])), [store, products.data, stock.data]);
  // the units it is sold by: with a selling price; the central store sells whole units only (no pieces of a set)
  const sellUnits = (p: Product) => unitsOf(p).filter((u) => u.usd > 0 && !(store && u.piece));
  const stockOf = (id: string) => at.get(id) ?? 0;
  // items with a selling price; what the shop has first
  const sellable = useMemo(() => (products.data ?? []).filter((p) => p.active && sellUnits(p).length), [products.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const ql = q.trim().toLowerCase();
  const found = ql ? sellable.filter((p) => (p.name + ' ' + p.sku + ' ' + p.category + ' ' + (p.barcodes ?? []).join(' ')).toLowerCase().includes(ql))
    .sort((x, y) => Number(stockOf(y.id) > 0) - Number(stockOf(x.id) > 0) || x.name.localeCompare(y.name)).slice(0, 30) : [];
  // each unit of each item found is one stop for Down and Up
  const stops = found.flatMap((p) => sellUnits(p).map((_, ui) => ({ p, ui }))), on = Math.min(hi, Math.max(0, stops.length - 1));
  const lines = rows.map((r) => { const p = byId.get(r.pid), u = p ? sellUnits(p)[r.ui] : undefined; return p && u ? { r, p, u, ...saleLine(p, u, qtyOf(r.qty), ir) } : null; })
    .filter((x): x is NonNullable<typeof x> => !!x);
  // QS-0002: an item added again is a line of its own; on the invoice, in the total and to the server, an item and unit
  // are one line with all its quantities added up
  const merged = mergeSaleRows(rows).map((m) => { const p = byId.get(m.pid), u = p ? sellUnits(p)[m.ui] : undefined; return p && u ? { p, u, ui: m.ui, ...saleLine(p, u, m.qty, ir) } : null; })
    .filter((x): x is NonNullable<typeof x> => !!x && x.qty > 0);
  const allOf = (r: SaleRow) => merged.find((m) => m.p.id === r.pid && m.ui === r.ui)?.qty ?? 0;
  const T = saleTotals(merged);
  const warns = v ? creditWarnings(v, T.usd) : [];
  const due = v ? ld(new Date(day + 'T12:00:00').getTime() + v.credit_days * 864e5) : '';
  // "Sell only what is in stock" (Settings): a credit sale stops at what the shop (or the central store) holds
  const stockOnly = !!settings.data?.features?.stock_only;
  const baseOf = (pid: string, rs = rows) => sum(rs.filter((r) => r.pid === pid), (r) => { const p = byId.get(r.pid), u = p ? sellUnits(p)[r.ui] : undefined; return u && !u.piece ? u.mult * qtyOf(r.qty) : 0; });
  const add = (p: Product, ui: number) => {
    const u = sellUnits(p)[ui];
    if (stockOnly && u && !u.piece && baseOf(p.id) + u.mult > stockOf(p.id)) { toast(stockOf(p.id) > 0 ? `${p.name}: only ${stockOf(p.id)} ${p.stock_unit} left in the ${where}` : `${p.name}: none left in the ${where}`, 'bad'); return; }
    // QS-0002, as in goods in: an item that already has a quantity gets a new line of 1, so what is typed next is added
    // to it and never replaces it
    const next = addSaleRow(rows, p.id, ui, `${p.id}#${Math.random().toString(36).slice(2, 8)}`);
    setRows(next.rows);
    // the search is cleared and the cursor goes to the line's quantity; Enter there comes back
    setQ(''); setHi(0); setTimeout(() => goTo(document.getElementById(`sq-${next.focus}`)), 30);
  };
  // the keyboard: in the vendeur search, Down and Up choose, Enter takes the vendeur and goes to the item search. In the
  // item search, Down and Up go through the items found and their units; Enter (or a scan, which ends with Enter) puts
  // the cursor on the item found (a barcode: its first unit), and nowhere else. Enter there adds 1 and goes to its
  // quantity; Enter in the quantity comes back to the search (QS-0003).
  const pickV = (x: Vendeur) => { setSel(x.id); setVq(''); setVhi(0); };
  const vKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setVhi(Math.max(0, Math.min(vlist.length - 1, von + (e.key === 'ArrowDown' ? 1 : -1)))); }
    else if (e.key === 'Enter') { e.preventDefault(); if (vlist[von]) pickV(vlist[von]); }
  };
  const stopId = (k: number) => (stops[k] ? `salefu-${stops[k].p.id}-${stops[k].ui}` : '');
  const toStop = (k: number) => { setHi(k); setTimeout(() => goTo(document.getElementById(stopId(k))), 30); };
  const qKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setHi(Math.max(0, Math.min(stops.length - 1, on + (e.key === 'ArrowDown' ? 1 : -1)))); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const code = findByCode(sellable, q.trim()), k = code ? stops.findIndex((x) => x.p.id === code.id) : on;
      if (k >= 0 && stops[k]) toStop(k);
      else if (code) add(code, 0);   // a barcode whose item is not among those shown
    }
  };
  // on an item found: Enter adds it (the button's own click), Down and Up move, Esc goes back, typing searches again
  const stopKey = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); toStop(Math.max(0, Math.min(stops.length - 1, on + (e.key === 'ArrowDown' ? 1 : -1)))); }
    else if (e.key === 'Escape') { e.preventDefault(); goTo(document.getElementById('saleq')); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) goTo(document.getElementById('saleq'));
  };
  const backToSearch = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); goTo(document.getElementById('saleq')); } };
  // the vendeur chosen: the cursor goes to the item search
  useEffect(() => { if (sel) setTimeout(() => goTo(document.getElementById('saleq')), 30); }, [sel]);
  // the item chosen with the keys stays in sight
  useEffect(() => { document.querySelector('.salefound .ubtn-on')?.scrollIntoView({ block: 'nearest' }); }, [on, q]);
  useEffect(() => { document.querySelector('#salevlist tr.on')?.scrollIntoView({ block: 'nearest' }); }, [von]);
  const setQty = (k: number, qty: string) => setRows((rs) => rs.map((r, i) => (i === k ? { ...r, qty } : r)));
  const drop = (k: number) => setRows((rs) => rs.filter((_, i) => i !== k));
  const go = () => a.run(async () => {
    if (!v) throw new Error('Choose the vendeur');
    const sold = merged;
    if (!sold.length) throw new Error('Add at least one item with a quantity');
    if (!day || day > today()) throw new Error('Choose the date of the sale: today or a day before');
    if (irOff) throw new Error(`Check the internal rate: ${fCDF(ir)} is far from the internal rate (${fCDF(book)})`);
    if (stockOnly) {
      const over = [...new Set(sold.map((l) => l.p.id))].find((id) => baseOf(id) > stockOf(id));
      if (over) throw new Error(`Only ${Math.max(0, stockOf(over))} ${byId.get(over)?.stock_unit ?? 'pcs'} of ${byId.get(over)?.name ?? 'an item'} left in the ${where}. Lower the quantity: selling beyond the stock is turned off in Settings`);
    }
    const pl = promoOn && !store ? promoLines(promo) : [];
    const short = pl.find((l) => l.qty > stockOf(l.product_id));
    if (short) throw new Error(`Not enough ${byId.get(short.product_id)?.name ?? 'stock'} in the shop for the promo`);
    if (!navigator.onLine) throw new Error('A sale to a vendeur needs the internet connection');
    // this computer's till numbering; the number is used up only once the server has the sale. The central store has
    // no till: the server numbers its sales (CS-000001)
    const dev = shopId ? await deviceFor(shopId) : null;
    const { no, n } = dev ? await peekInvoiceNo(dev) : { no: null, n: 0 }, id = crypto.randomUUID(), t = past ? new Date(day + 'T12:00:00').toISOString() : new Date().toISOString();
    const items = sold.map((l) => ({ product_id: l.p.id, unit: unitKey(l.u), mult: l.u.piece ? 0 : l.u.mult, piece: !!l.u.piece, qty: l.qty }));
    const res = await rpc<{ status: string; no: string; total: number; credit_usd: number; usd_rate: number; due_date: string; promo: { no: string; value: number } | null }>('vendeur_sale', {
      p: { id, no, device_id: dev?.id ?? null, vendeur_id: v.id, t, usd_rate: ir, items, ...(pl.length ? { promo: pl, promo_note: note } : {}) } });
    if (dev) await takeInvoiceNo(dev, n);
    const vat = Number(settings.data?.vat ?? 0), tvat = Math.round((res.total * vat) / (100 + vat)), shop = shopId ? shops.data?.find((s) => s.id === shopId) : STORE_SHOP;
    const inv: Invoice = { id, no: res.no, shop_id: shopId ?? '', cashier_id: profile!.id, cashier_name: profile!.name, t, rate: res.usd_rate, vat_rate: vat, gross: res.total, disc_pct: 0, disc: 0,
      total: res.total, vat: tvat, ht: res.total - tvat, tendered: 0, change: 0, printed: 1, customer: v.name, vendeur_id: v.id, due_date: res.due_date, usd_rate: res.usd_rate, credit_usd: res.credit_usd,
      items: sold.map((l, i) => ({ line_no: i + 1, product_id: l.p.id, name: l.p.name, unit: unitKey(l.u), mult: l.u.piece ? 0 : l.u.mult, piece: !!l.u.piece, qty: l.qty, price: l.priceCdf, line: l.cdf, price_usd: l.u.usd, line_usd: l.usd })) };
    if (shop) printHTML(saleCopies(inv, settings.data?.company ?? {}, shop, false, !!settings.data?.features?.one_copy));
    await refresh('vendeurs', 'stock', 'invoices', 'audit', 'report');
    toast(`Sale ${res.no} to ${v.name}: ${fUSD(res.credit_usd)} on credit, due ${ddmm(res.due_date)}.${res.promo ? ` Promo ${res.promo.no}: ${sum(pl, (x) => x.qty)} pcs, free, not invoiced.` : ''} Printing.`);
    onClose();
  });
  return (
    <Modal title={(v ? `New sale to ${v.name}` : 'New sale to a vendeur') + (store ? ', from the central store' : '')} icon="cart" xl onClose={onClose}
      foot={<><span className="sp" id="saletot" style={{ color: 'var(--muted)' }}>{T.units ? <><b style={{ color: 'var(--text)', fontSize: 17 }}>{fUSD(T.usd)}</b> · {T.units} units · {fCDF(T.cdf)} at {fCDF(ir)}</> : 'No items yet'}</span>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className={`btn ${warns.length ? 'danger' : 'primary'}`} id="salego" disabled={a.busy || !v || !T.units} onClick={() => void go()}><Icon n="printer" /> {warns.length ? 'Give on credit anyway and print' : 'Give on credit and print'}</button></>}>
      {/* 1. the vendeur */}
      {v ? <div className="salev">
          <div><b style={{ fontSize: 16 }}>{v.name}</b><div className="code">owes {fUSD(v.balance)} of {fUSD(v.credit_limit_usd)} · credit {v.credit_days} days</div></div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}><VendeurChips v={v} /></div><span className="sp" />
          <button type="button" className="linkbtn" onClick={() => setSel(null)}>Change vendeur</button></div>
        : vend.isLoading ? <Empty i="refresh" t="Loading vendeurs" /> : <>
          <div className="search" style={{ marginBottom: 8, maxWidth: 'none' }}><Icon n="search" /><input id="salevq" placeholder="Find the vendeur: Down and Up to choose, Enter to take" value={vq} onChange={(e) => { setVq(e.target.value); setVhi(0); }} onKeyDown={vKey} autoFocus autoComplete="off" aria-label="Find the vendeur" /></div>
          <div className="tw" style={{ maxHeight: 220, overflow: 'auto', border: '1px solid var(--line)', borderRadius: 12, marginBottom: 12 }}><table className="t keyl" id="salevlist" style={{ fontSize: 13.5 }}><tbody>
            {vlist.map((x, i) => <tr key={x.id} className={i === von ? 'on' : ''} style={{ cursor: 'pointer' }} onClick={() => pickV(x)}>
              <td><b>{x.name}</b><div className="code">owes {fUSD(x.balance)} of {fUSD(x.credit_limit_usd)}</div></td>
              <td className="r"><div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}><VendeurChips v={x} /></div></td></tr>)}
            {!vlist.length ? <tr><td>No vendeur matches</td></tr> : null}</tbody></table></div></>}
      {/* 2. the day and the internal rate */}
      <div className="frow">
        <div className="field"><label htmlFor="saleday">Date of the sale</label><input id="saleday" className="input" type="date" value={day} max={today()} onChange={(e) => setDay(e.target.value || today())} />
          <span className="hint">{past ? 'A sale given earlier, entered on its day: due after the credit days from that date.' : 'Today. Pick an earlier day to enter a sale given before.'}</span></div>
        <div className="field"><label htmlFor="saleir">Internal rate (taux interne){irTyped !== null && Number(irTyped) !== book ? <span className="chip warn" style={{ marginLeft: 6 }}>typed by hand</span> : null}</label>
          <input id="saleir" className="input" type="number" min="1" step="1" value={irTyped ?? String(book)} onChange={(e) => setIr(e.target.value)} />
          <span className={irOff ? 'lerr' : 'hint'}>{irOff ? `Check the rate: far from the internal rate (${fCDF(book)})` : irTyped !== null && Number(irTyped) !== book ? <button type="button" className="linkbtn" onClick={() => setIr(null)}>Use today's internal rate ({fCDF(book)})</button> : 'For the Francs only: the vendeur owes the prices in USD.'}</span></div>
      </div>
      {/* 3. the items */}
      <div className="salegrid">
        <div>
          <div className="search" style={{ maxWidth: 'none', marginBottom: 8 }}><Icon n="search" /><input id="saleq" placeholder="Find an item by name, code or barcode: Down and Up to choose, Enter to add" value={q} onChange={(e) => { setQ(e.target.value); setHi(0); }} onKeyDown={qKey} autoComplete="off" aria-label="Find an item" /></div>
          <div className="salefound">
            {!ql ? <Empty i="search" t="Type to find the items to sell" /> : !found.length ? <Empty i="box" t="No item matches" /> : found.map((p) => (
              <div key={p.id} className="salefi">
                <div style={{ minWidth: 0 }}><b>{p.name}</b><div className="code">{p.sku} · <span className={stockOf(p.id) > 0 ? '' : 'bad'}>{stockOf(p.id)} {p.stock_unit} in {where}</span></div></div>
                <div className="saleunits">{sellUnits(p).map((u, i) => { const me = stops[on]?.p.id === p.id && stops[on]?.ui === i;
                  return <button key={i} id={`salefu-${p.id}-${i}`} type="button" tabIndex={-1} className={`btn sm${me ? ' ubtn-on' : ''}`} onClick={() => add(p, i)} onKeyDown={stopKey} aria-label={`Add 1 ${unitLabel(u)} of ${p.name}`}><Icon n="plus" /> {unitLabel(u)} <b>{fUSD(u.usd)}</b></button>; })}</div>
              </div>))}
          </div>
        </div>
        <div className="salecart">
          <h4 style={{ margin: '0 0 8px' }}>In this sale</h4>
          {!lines.length ? <Empty i="cart" t="Add items from the left" /> : <div className="tw"><table className="t" id="saletable" style={{ fontSize: 13.5 }}><thead><tr><th>Item</th><th style={{ width: 86 }}>Qty</th><th className="r">Price</th><th className="r">Amount</th><th /></tr></thead><tbody>
            {lines.map((l, k) => <tr key={l.r.key} className={l.r.again ? 'dup' : ''}>
              <td><b>{l.p.name}</b><div className="code">{unitLabel(l.u)}{l.r.again ? <> · added again, <b>{allOf(l.r)}</b> in all</> : null}{stockOf(l.p.id) < baseOf(l.p.id) ? <span className="bad"> · {stockOf(l.p.id)} in {where}</span> : null}</div></td>
              <td><input id={`sq-${l.r.key}`} className="input" type="number" min="0" step="any" inputMode={l.u.piece ? 'numeric' : 'decimal'} value={l.r.qty} style={{ minHeight: 38, padding: '0 8px' }} onChange={(e) => setQty(k, e.target.value)} onKeyDown={backToSearch} aria-label={`Quantity of ${l.p.name}`} /></td>
              <td className="r nw">{fUSD(l.u.usd)}<div className="code">{fCDF(l.priceCdf)}</div></td>
              <td className="r nw"><b>{fUSD(l.usd)}</b></td>
              <td><button type="button" className="btn sm" onClick={() => drop(k)} title="Remove" aria-label={`Remove ${l.p.name}`}><Icon n="x" /></button></td></tr>)}
          </tbody></table></div>}
          {T.units ? <div className="saletotal"><span>Total owed</span><b>{fUSD(T.usd)}</b><span className="code">{fCDF(T.cdf)} at the internal rate {fCDF(ir)}</span></div> : null}
        </div>
      </div>
      {v ? <>
        {warns.length ? <Note i="alert" warn><b>Reminder.</b> {warns.join(' ')} The goods can still be given.</Note> : null}
        <div className="kpis" style={{ marginTop: 8 }}>
          <Kpi i="wallet" l="Owes after this" tone={v.balance + T.usd > v.credit_limit_usd ? 'bad' : 'ok'}><Dual2 b={fUSD(Math.round((v.balance + T.usd) * 100) / 100)} s={`credit left ${fUSD(Math.round((v.available - T.usd) * 100) / 100)}`} /></Kpi>
          <Kpi i="calendar" l="Due on"><Dual2 b={ddmm(due)} s={`after ${v.credit_days} days`} /></Kpi></div>
        {store ? null : <label className="switch"><input type="checkbox" id="salepromo" checked={promoOn} onChange={(e) => setPromoOn(e.target.checked)} /><span>Add promo items: free, from the stock, not on the invoice</span></label>}
        {promoOn && !store ? <><PromoPicker products={(products.data ?? []).filter((p) => p.active)} stockOf={stockOf} rate={ir} lines={promo} setLines={setPromo} />
          <div className="field" style={{ marginTop: 8 }}><label htmlFor="salepnote">Promo note</label><input id="salepnote" className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" /></div></> : null}
      </> : null}
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** The shop's credit sales (sales to vendeurs): find one, view or print it, edit its quantities or delete it. No
 *  passcode: they are the vendeurs' own invoices. */
function CreditInvoices({ vendeurs, shop: pick, onClose }: { vendeurs: Vendeur[]; shop?: string; onClose: () => void }) {
  // the Admin (pick: a shop, 'store' or 'all') views and prints a shop's, and also edits and deletes the central store's;
  // the Shop Admin edits and deletes the shop's
  const { profile } = useAuth(), ro = pick !== undefined, sid = ro ? (pick === 'all' ? null : pick) : profile!.shop_id!;
  const shops = useShops(), settings = useSettings(), shopOf = (i: Invoice) => (i.shop_id ? shops.data?.find((x) => x.id === i.shop_id) : STORE_SHOP);
  const canEdit = (i: Invoice) => !ro || !i.shop_id;
  const [f, setF] = useState<'7' | '30' | 'all'>('30'), [who, setWho] = useState(''), [q, setQ] = useState('');
  const [view, setView] = useState<Invoice | null>(null), [edit, setEdit] = useState<Invoice | null>(null), [del, setDel] = useState<Invoice | null>(null);
  const since = f === 'all' ? null : new Date(Date.now() - (f === '7' ? 6 : 29) * 864e5).toISOString().slice(0, 10);
  const inv = useQuery({ queryKey: ['invoices', 'credit', sid, since, who], queryFn: async () => {
    let x = supabase.from('invoices').select('*, items:invoice_items(line_no,product_id,name,unit,mult,piece,qty,price,line,price_usd,line_usd), edits:invoice_edits(at,by_name,reason,from_total,to_total)')
      .not('vendeur_id', 'is', null).order('t', { ascending: false }).limit(500);
    if (sid === 'store') x = x.is('shop_id', null); else if (sid) x = x.eq('shop_id', sid);
    if (since) x = x.gte('t', since);
    if (who) x = x.eq('vendeur_id', who);
    const l = rows<Invoice>(await x);
    l.forEach((i) => { i.items.sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0)); i.edits?.sort((a, b) => a.at.localeCompare(b.at)); i.synced = true; });
    return l;
  } });
  const ql = q.trim().toLowerCase(), list = (inv.data ?? []).filter((i) => !ql || i.no.toLowerCase().includes(ql) || (i.customer ?? '').toLowerCase().includes(ql));
  // from the search box: Down and Up choose an invoice, Enter opens it (Esc then comes back to the list)
  const [hi, setHi] = useState(0), on = Math.min(hi, Math.max(0, list.length - 1));
  const findKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setHi(Math.max(0, Math.min(list.length - 1, on + (e.key === 'ArrowDown' ? 1 : -1)))); }
    else if (e.key === 'Enter') { e.preventDefault(); if (list[on]) setView(list[on]); }
  };
  useEffect(() => { document.querySelector('#creditlist tr.on')?.scrollIntoView({ block: 'nearest' }); }, [on]);
  const closeView = () => { setView(null); setTimeout(() => document.getElementById('creditq')?.focus(), 30); };
  const usd = (i: Invoice) => (i.credit_usd != null ? Number(i.credit_usd) : i.total / (Number(i.usd_rate || i.rate) || 1));
  const print = (i: Invoice) => { const shop = shopOf(i); if (shop && settings.data) printHTML(receiptHTML(i, settings.data.company, shop, { copy: 'client', dup: true })); };
  return (
    <Modal title="Credit sale invoices" icon="receipt" xl onClose={onClose} foot={<button className="btn" onClick={onClose}>Close</button>}>
      <div className="toolbar"><div className="seg">{([['7', '7 days'], ['30', '30 days'], ['all', 'All']] as const).map(([k, l]) => <button key={k} className={f === k ? 'on' : ''} onClick={() => setF(k)}>{l}</button>)}</div>
        <select className="input" style={{ width: 'auto' }} value={who} onChange={(e) => setWho(e.target.value)} aria-label="Vendeur"><option value="">All vendeurs</option>{vendeurs.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
        <div className="search"><Icon n="search" /><input id="creditq" placeholder="Invoice number or vendeur: Down and Up, Enter to open" value={q} onChange={(e) => { setQ(e.target.value); setHi(0); }} onKeyDown={findKey} autoComplete="off" autoFocus aria-label="Find a credit sale invoice" /></div>
        <span className="chip">{list.length} invoices, {fUSD(sum(list, usd))}</span></div>
      <div className="tw" style={{ maxHeight: '58vh', overflow: 'auto', border: '1px solid var(--line)', borderRadius: 12 }}>{list.length ? <table className="t keyl" id="creditlist"><thead><tr><th>Invoice</th><th>Date</th><th>Vendeur</th><th>Items</th><th className="r">Amount</th><th>Due</th><th /></tr></thead><tbody>
        {list.map((i, k) => <tr key={i.id} className={k === on ? 'on' : ''}><td><b>{i.no}</b>{i.edits?.length ? <> <span className="chip warn">Edited</span></> : null}</td><td className="nw">{dt(i.t)}</td><td>{i.customer}{ro && !sid ? <div className="code">{shopOf(i)?.name}</div> : null}</td>
          <td className="code">{i.items.map((x) => `${x.qty} ${x.piece ? 'piece' : x.unit} ${x.name}`).join(', ')}</td>
          <td className="r nw"><b>{fUSD(usd(i))}</b><div className="code">{fCDF(i.total)}</div></td><td className="nw">{i.due_date ? ddmm(i.due_date) : '-'}</td>
          <td><div className="act"><button title="View" aria-label={`View ${i.no}`} onClick={() => setView(i)}><Icon n="eye" /></button><button title="Print" aria-label={`Print ${i.no}`} onClick={() => print(i)}><Icon n="printer" /></button>
            {canEdit(i) && i.credit_usd != null && (settings.data?.features?.credit_edit || !i.shop_id) ? <button title="Edit" aria-label={`Edit ${i.no}`} onClick={() => setEdit(i)}><Icon n="edit" /></button> : null}
            {!canEdit(i) ? null : <button title="Delete" aria-label={`Delete ${i.no}`} onClick={() => setDel(i)}><Icon n="trash" /></button>}</div></td></tr>)}
      </tbody></table> : <Empty i="receipt" t={inv.isLoading ? 'Loading' : inv.error ? (inv.error as Error).message : 'No credit sales in these dates'} />}</div>
      {view && shopOf(view) && settings.data ? <Modal title={'Invoice ' + view.no} icon="receipt" onClose={closeView} foot={<><button className="btn" onClick={closeView}>Close</button><button className="btn primary" autoFocus onClick={() => print(view)}><Icon n="printer" /> Print</button></>}>
        <div className="rwrap" dangerouslySetInnerHTML={{ __html: receiptHTML(view, settings.data.company, shopOf(view)!, { copy: 'client', dup: true }) }} />
        {view.edits?.length ? <Note i="edit" warn>Edited {view.edits.length} time{view.edits.length > 1 ? 's' : ''}. Last change by {view.edits.at(-1)!.by_name} on {dt(view.edits.at(-1)!.at)}: {view.edits.at(-1)!.reason}</Note> : null}
      </Modal> : null}
      {edit ? <EditCreditSale inv={edit} onClose={() => setEdit(null)} /> : null}
      {del ? <DeleteInvoice inv={del} onClose={() => setDel(null)} /> : null}
    </Modal>
  );
}

/** Edit a credit sale: quantities (0 removes a line). Each line keeps its USD price; what the vendeur owes, the stock
 *  and the books follow. */
function EditCreditSale({ inv, onClose }: { inv: Invoice; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction();
  const [qty, setQty] = useState(inv.items.map((i) => String(i.qty))), [reason, setReason] = useState('');
  const q = (k: number) => qtyOf(qty[k]), lineUsd = (k: number) => Math.round(Number(inv.items[k].price_usd ?? 0) * q(k) * 100) / 100;
  const total = Math.round(sum(inv.items.map((_, k) => k), lineUsd) * 100) / 100, was = Number(inv.credit_usd ?? 0);
  const save = () => a.run(async () => {
    if (!inv.items.some((_, k) => q(k) > 0)) throw new Error('Keep at least one line. To take it all back, delete the invoice');
    if (reason.trim().length < 4) throw new Error('Write a short reason for the change');
    await rpc('edit_vendeur_sale', { p_id: inv.id, p_lines: inv.items.map((it, k) => ({ line_no: it.line_no, qty: q(k) })), p_reason: reason });
    await refresh('invoices', 'stock', 'report', 'audit', 'vendeurs'); toast(`Credit sale ${inv.no} updated: ${fUSD(total)}, was ${fUSD(was)}`); onClose();
  });
  return (
    <Modal title={'Edit credit sale ' + inv.no} icon="edit" wide onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="cesave" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> Save changes</button></>}>
      <Note i="shield">{inv.customer}: change quantities or set a line to 0 to remove it. Each line keeps its price in USD. The stock and what the vendeur owes are corrected, and the change is kept on the invoice.</Note>
      <div className="tw"><table className="t"><thead><tr><th>Item</th><th>Unit</th><th className="r">Price</th><th style={{ width: 110 }}>Qty</th><th className="r">Line</th></tr></thead><tbody>
        {inv.items.map((it, k) => <tr key={k}><td><b>{it.name}</b></td><td><span className="uchip">{it.piece ? '1 piece' : it.unit}</span></td><td className="r">{fUSD(Number(it.price_usd ?? 0))}</td>
          <td><input className="input" data-cq={k} autoFocus={k === 0} type="number" min="0" step="any" inputMode={inv.items[k].piece ? 'numeric' : 'decimal'} value={qty[k]} style={{ minHeight: 42 }} onChange={(e) => setQty(qty.map((x, j) => (j === k ? e.target.value : x)))} aria-label={`Quantity of ${it.name}`} /></td>
          <td className="r"><b>{fUSD(lineUsd(k))}</b></td></tr>)}
      </tbody></table></div>
      <div className="field"><label>Reason for the change</label><input id="cereason" className="input" maxLength={80} placeholder="e.g. Vendeur returned 2 cartons" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      <div className={`note ${total > was ? 'warn' : ''}`}><Icon n="receipt" /><div>New amount <b>{fUSD(total)}</b>, was {fUSD(was)}. The vendeur owes {total < was ? <b>{fUSD(was - total)} less</b> : total > was ? <b>{fUSD(total - was)} more</b> : 'the same'}.</div></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}
