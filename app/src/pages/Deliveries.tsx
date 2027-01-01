import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../lib/icons';
import { useAuth } from '../auth/AuthProvider';
import { useCosts, useDeliveries, useProducts, useRanks, useRefresh, useSettings, useShops, useStock, useStockRequests } from '../data/queries';
import { rpc } from '../lib/supabase';
import { ctnTxt, hotSort, pcValue, stockValue } from '../lib/units';
import { searchTexts } from '../lib/items';
import { dt, fCDF, fUSD, ld, sum, toCDF, today } from '../lib/format';
import { downloadExcel } from '../lib/excel';
import { costValue, costValueHTML, deliveryNoteHTML, printHTML, stockCountHTML, stockReportHTML, stockValueHTML, type StockReportRow } from '../lib/print';
import { Dual, Dual2, Empty, Head, Kpi, Modal, Note, useAction, useToast } from '../components/ui';
import { QtyCell } from './Inventory';
import { anyQty, clearDraft, hasDraft, loadDraft, saveDraft } from '../lib/draft';
import { blankLine, entryBad, entryItem, entryPcs, per, q3, StockPicker, type Line } from '../components/StockPicker';
import type { Delivery, Product, Shop } from '../lib/types';
import { useNavigate } from 'react-router-dom';
import { impStock, readCSV, readXlsx, saveBlob, templateXlsx, type StockImportRow } from '../lib/xlsx';
import { useNoStore } from './Stores';

function DeliveryCard({ d, shop, products, store, onEdit, onCancel, onReceive, onNote, rate }: { d: Delivery; shop?: Shop; products: Map<string, Product>; store: boolean; onEdit?: () => void; onCancel?: () => void; onReceive?: () => void; onNote: () => void; rate: number }) {
  const { profile } = useAuth(), showUSD = store && profile!.role === 'admin';
  const ed = d.delivery_edits.length ? [...d.delivery_edits].sort((a, b) => a.at.localeCompare(b.at)).at(-1)! : null;
  const cdf = (u: number) => toCDF(u, d.rate), got = d.status === 'received';
  const shortLines = got && d.delivery_items.some((i) => (i.received_qty ?? i.qty) < i.qty);
  const status = d.status === 'pending' ? <span className="chip warn"><Icon n="clock" /> Waiting for the shop to receive</span>
    : d.status === 'cancelled' ? <span className="chip bad"><Icon n="x" /> Cancelled</span>
    : <span className={`chip ${shortLines ? 'warn' : 'ok'}`}><Icon n="truck" /> Received{shortLines ? ', some short' : ''}</span>;
  return (
    <div className="card p0">
      <div style={{ padding: '14px 16px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', borderBottom: '1px solid var(--line)' }}>
        <b style={{ fontSize: 17 }}>{d.no}</b>{status}{ed ? <span className="chip warn" title={ed.reason}>Edited</span> : null}
        <span style={{ color: 'var(--muted)' }}>{shop?.name}, sent by {d.created_by_name} on {dt(d.created_at)}</span><span className="sp" />
        {onReceive && d.status === 'pending' ? <button className="btn primary sm" onClick={onReceive}><Icon n="check" /> Receive</button> : null}
        {onEdit && d.status === 'pending' ? <button className="btn sm" onClick={onEdit}><Icon n="edit" /> Edit</button> : null}
        {onCancel && d.status === 'pending' ? <button className="btn sm" onClick={onCancel}><Icon n="x" /> Cancel</button> : null}
        <button className="btn ghost sm" onClick={onNote}><Icon n="doc" /> Delivery note</button>
      </div>
      {ed ? <Note i="edit" warn style={{ margin: '12px 16px 0' }}>Changed by {ed.by_name} on {dt(ed.at)}: {ed.reason}</Note> : null}
      {got ? <Note i="check" warn={shortLines} style={{ margin: '12px 16px 0' }}>Received by {d.received_by_name} on {dt(d.received_at!)}.{d.received_note ? ` Note: ${d.received_note}` : ''}</Note> : null}
      {d.status === 'cancelled' ? <Note i="x" warn style={{ margin: '12px 16px 0' }}>Cancelled{d.received_note ? `: ${d.received_note}` : ''}. Nothing left the store.</Note> : null}
      <div className="tw"><table className="t"><thead><tr><th>Item</th><th className="r">Sent</th>{got ? <th className="r">Received</th> : null}<th>Unit price</th><th>Line value</th></tr></thead><tbody>
        {d.delivery_items.map((it) => { const p = products.get(it.product_id); return <tr key={it.product_id}><td><b>{p?.name}</b><div className="code">{p?.sku}</div></td><td className="r"><b>{it.qty}</b> {p?.stock_unit}{p && ctnTxt(p, it.qty) ? <div className="code">{ctnTxt(p, it.qty)}</div> : null}</td>
          {got ? <td className="r"><span className={`chip ${(it.received_qty ?? it.qty) < it.qty ? 'warn' : 'ok'}`}>{it.received_qty ?? it.qty}</span></td> : null}
          <td>{showUSD ? <Dual usd={it.price_usd} rate={rate} /> : <b>{fCDF(cdf(it.price_usd))}</b>}</td><td>{showUSD ? <Dual usd={it.price_usd * it.qty} rate={rate} /> : <b>{fCDF(cdf(it.price_usd) * it.qty)}</b>}</td></tr>; })}
      </tbody></table></div>
      <div style={{ padding: '12px 16px', borderTop: '1px solid var(--line)', display: 'flex', justifyContent: 'flex-end', gap: 10, alignItems: 'center' }}><span style={{ color: 'var(--muted)', fontWeight: 700 }}>Value at selling price</span>
        {showUSD ? <Dual usd={sum(d.delivery_items, (i) => i.price_usd * i.qty)} rate={rate} /> : <b style={{ fontSize: 18 }}>{fCDF(sum(d.delivery_items, (i) => cdf(i.price_usd) * i.qty))}</b>}</div>
    </div>
  );
}

function NoteModal({ d, shop, products, onClose }: { d: Delivery; shop: Shop; products: Map<string, Product>; onClose: () => void }) {
  const { profile } = useAuth(), settings = useSettings();
  const html = deliveryNoteHTML(d, shop, settings.data?.company ?? {}, products, profile!.role === 'admin');
  return <Modal title="Delivery note" icon="doc" wide onClose={onClose} foot={<><button className="btn" onClick={onClose}>Close</button><button className="btn primary" onClick={() => printHTML(html)}><Icon n="printer" /> Print or save as PDF</button></>}><div dangerouslySetInnerHTML={{ __html: html }} /></Modal>;
}

export default function Deliveries() {
  const uid = useAuth().profile?.id;
  const shops = useShops(), products = useProducts(), dels = useDeliveries(), settings = useSettings();
  const [q, setQ] = useState(''), [open, setOpen] = useState<Delivery | 'new' | null>(() => (hasDraft('delivery', uid) ? 'new' : null)), [note, setNote] = useState<Delivery | null>(null), [cancel, setCancel] = useState<Delivery | null>(null);
  const nav = useNavigate();
  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const shopOf = (id: string) => shops.data?.find((s) => s.id === id);
  const list = (dels.data ?? []).filter((d) => !q || (d.no + ' ' + (shopOf(d.shop_id)?.name ?? '')).toLowerCase().includes(q.toLowerCase()));
  const reqs = (useStockRequests().data ?? []).filter((r) => r.status === 'pending').length;
  return (
    <>
      <Head t="Deliveries to shops" s="Pick the outlets and the quantities, then send. Each shop admin checks the goods and approves them; only then do they leave the store stock and enter the shop. A delivery can be corrected or cancelled until it is received."
        a={<><button className="btn ghost" onClick={() => nav('/shop-stock')}><Icon n="store" /> Shop stock</button><button className="btn primary" onClick={() => setOpen('new')}><Icon n="truck" /> New delivery</button></>} />
      {reqs ? <Note i="receipt" warn><span>{reqs} stock request{reqs > 1 ? 's' : ''} from the shops waiting for review. <button className="linkbtn" onClick={() => nav('/requests')}>Open Requests</button></span></Note> : null}
      <div className="toolbar"><div className="search"><Icon n="search" /><input placeholder="Delivery number or shop" value={q} onChange={(e) => setQ(e.target.value)} /></div><span className="chip">{dels.data?.length ?? 0} deliveries</span></div>
      {dels.isLoading ? <div className="card"><Empty i="refresh" t="Loading" /></div> : list.length ? list.map((d) => <DeliveryCard key={d.id} d={d} shop={shopOf(d.shop_id)} products={byId} store rate={settings.data?.rate ?? 1} onEdit={() => setOpen(d)} onCancel={() => setCancel(d)} onNote={() => setNote(d)} />) : <div className="card"><Empty i="truck" t="No deliveries yet" /></div>}
      {cancel ? <ReasonModal title={`Cancel delivery ${cancel.no}`} text="Nothing has left the store yet, so no stock moves. The shop admin will see it as cancelled." button="Cancel delivery" fn="cancel_delivery" id={cancel.id} done="Delivery cancelled" onClose={() => setCancel(null)} /> : null}
      {open ? <DeliveryModal d={open === 'new' ? null : open} onClose={() => setOpen(null)} onSent={(d) => setNote(d)} /> : null}
      {note && shopOf(note.shop_id) ? <NoteModal d={note} shop={shopOf(note.shop_id)!} products={byId} onClose={() => setNote(null)} /> : null}
    </>
  );
}

export function Received() {
  const { profile } = useAuth();
  const shops = useShops(), products = useProducts(), dels = useDeliveries(profile!.shop_id), settings = useSettings();
  const [note, setNote] = useState<Delivery | null>(null), [recv, setRecv] = useState<Delivery | null>(null);
  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const shop = shops.data?.find((s) => s.id === profile!.shop_id);
  const list = [...(dels.data ?? [])].sort((x, y) => Number(y.status === 'pending') - Number(x.status === 'pending'));
  const waiting = list.filter((d) => d.status === 'pending').length;
  return (
    <>
      <Head t="Deliveries" s="Stock sent by the central store. Check the goods, enter what actually arrived and approve: only then is it added to this shop's stock." />
      {waiting ? <Note i="truck" warn>{waiting} deliver{waiting > 1 ? 'ies are' : 'y is'} waiting for you to receive.</Note> : null}
      {list.length ? list.map((d) => <DeliveryCard key={d.id} d={d} shop={shop} products={byId} store={false} rate={settings.data?.rate ?? 1} onReceive={() => setRecv(d)} onNote={() => setNote(d)} />) : <div className="card"><Empty i="truck" t={dels.isLoading ? 'Loading' : 'No deliveries yet'} /></div>}
      {note && shop ? <NoteModal d={note} shop={shop} products={byId} onClose={() => setNote(null)} /> : null}
      {recv ? <ReceiveModal d={recv} products={byId} onClose={() => setRecv(null)} /> : null}
    </>
  );
}

function ReceiveModal({ d, products, onClose }: { d: Delivery; products: Map<string, Product>; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction();
  const [got, setGot] = useState<Record<string, string>>(Object.fromEntries(d.delivery_items.map((i) => [i.product_id, String(i.qty)])));
  const [note, setNoteTxt] = useState('');
  const n = (pid: string) => Math.max(0, q3(parseFloat((got[pid] ?? '').replace(',', '.'))) || 0);
  const short = d.delivery_items.filter((i) => n(i.product_id) < i.qty), over = d.delivery_items.filter((i) => n(i.product_id) > i.qty);
  const save = () => a.run(async () => {
    if (over.length) throw new Error('You cannot receive more than was sent');
    if (short.length && note.trim().length < 4) throw new Error('Some items arrived short. Write a short note saying what happened');
    const r = await rpc<{ sent: number; received: number }>('receive_delivery', { p_id: d.id, p_lines: d.delivery_items.map((i) => ({ product_id: i.product_id, qty: n(i.product_id) })), p_note: note });
    await refresh('deliveries', 'stock', 'products', 'audit');
    toast(`${d.no} received: ${r.received} of ${r.sent} units added to the shop stock`); onClose();
  });
  return (
    <Modal title={`Receive delivery ${d.no}`} icon="truck" wide onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> Approve and add to shop stock</button></>}>
      <Note i="box">Count what arrived. Each line starts with the quantity sent; lower it if goods are missing or damaged. Only what you approve is added to the shop stock and taken from the central store.</Note>
      <div className="tw"><table className="t"><thead><tr><th>Item</th><th className="r">Sent</th><th style={{ width: 150 }}>Received</th></tr></thead><tbody>
        {d.delivery_items.map((i) => { const p = products.get(i.product_id); return <tr key={i.product_id}><td><b>{p?.name}</b><div className="code">{p?.sku}{p && p.per_carton > 1 && !p.is_bundle ? ` · ${p.per_carton} pcs per carton` : ''}</div></td>
          <td className="r"><b>{i.qty}</b> {p?.stock_unit}{p && ctnTxt(p, i.qty) ? <div className="code">{ctnTxt(p, i.qty)}</div> : null}</td>
          <td><input className="input" type="number" min="0" max={i.qty} step="any" inputMode="decimal" value={got[i.product_id]} style={{ minHeight: 42 }} onChange={(e) => setGot({ ...got, [i.product_id]: e.target.value })} aria-label={`Received ${p?.name}`} /></td></tr>; })}
      </tbody></table></div>
      {short.length ? <Note i="alert" warn style={{ marginTop: 12 }}>Short: {short.map((i) => `${products.get(i.product_id)?.name} (${n(i.product_id)} of ${i.qty})`).join(', ')}. The missing goods stay in the central store.</Note> : null}
      <div className="field"><label>Note {short.length ? '(required, what happened?)' : '(optional)'}</label><input id="rnote" className="input" maxLength={120} value={note} onChange={(e) => setNoteTxt(e.target.value)} placeholder="e.g. 1 carton damaged in transport" /></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

function ReasonModal({ title, text, button, fn, id, done, onClose }: { title: string; text: string; button: string; fn: string; id: string; done: string; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction();
  const [r, setR] = useState('');
  const go = () => a.run(async () => { await rpc(fn, { p_id: id, p_reason: r }); await refresh('deliveries', 'audit'); toast(done, 'warn'); onClose(); });
  return (
    <Modal title={title} icon="x" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Back</button><button className="btn danger" disabled={a.busy} onClick={() => void go()}><Icon n="x" /> {button}</button></>}>
      <p>{text}</p><div className="field"><label>Reason</label><input className="input" maxLength={80} value={r} onChange={(e) => setR(e.target.value)} autoFocus /></div><div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** A new delivery being entered, kept on the device until it is sent or the window is closed. */
type DeliveryDraft = { sel: string[]; lines: Record<string, Line> };
/** A new delivery (or a correction of one). What is entered in a new delivery survives a page refresh or the screen lock:
 *  it comes back when the window opens again (the Deliveries page opens it by itself), until it is sent or the window is
 *  closed. */
export function DeliveryModal(props: { d: Delivery | null; pid?: string; sid?: string; onClose: () => void; onSent?: (d: Delivery) => void }) {
  const uid = useAuth().profile?.id, [n, setN] = useState(0), [draft] = useState(() => (props.d ? null : loadDraft<DeliveryDraft>('delivery', uid)));
  if (props.d) return <DeliveryForm {...props} draft={null} />;
  return <DeliveryForm key={n} {...props} uid={uid} draft={n ? null : draft} onRestart={() => { clearDraft('delivery', uid); setN((x) => x + 1); }}
    onClose={() => { clearDraft('delivery', uid); props.onClose(); }} />;
}

function DeliveryForm({ d, pid, sid, uid, draft, onRestart, onClose, onSent }: { d: Delivery | null; pid?: string; sid?: string; uid?: string; draft: { at: number; v: DeliveryDraft } | null; onRestart?: () => void; onClose: () => void; onSent?: (d: Delivery) => void }) {
  const shops = useShops(), products = useProducts(), stock = useStock(), settings = useSettings(), refresh = useRefresh(), toast = useToast(), a = useAction(), dels = useDeliveries();
  const init = () => {
    const l: Record<string, Line> = { ...(draft?.v.lines ?? {}) };
    d?.delivery_items.forEach((it) => { const p = products.data?.find((x) => x.id === it.product_id); const k = p ? per(p) : 0; l[it.product_id] = k && it.qty % k === 0 ? { n: String(it.qty / k), u: 'ctn' } : { n: String(it.qty), u: 'pcs' }; });
    const p = pid && !l[pid] ? products.data?.find((x) => x.id === pid) : undefined; if (p) l[p.id] = blankLine(p);
    return l;
  };
  const [sel, setSel] = useState<string[]>(d ? [d.shop_id] : draft?.v.sel.length ? draft.v.sel : sid ? [sid] : []);
  const [lines, setLines] = useState<Record<string, Line>>(init);
  const [reason, setReason] = useState('');
  // quantities with up to 3 decimals (kg, pcs by weight); cartons must make whole pcs
  const pcsOf = (p: Product) => entryPcs(p, lines[p.id], true), ctnBad = (p: Product) => entryBad(p, lines[p.id]);
  // store stock not yet promised to deliveries waiting at a shop (this one excluded when editing). Added up once per
  // download, not for each row drawn on every key: with thousands of items that made each key take a second
  const promised = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of dels.data ?? []) if (x.status === 'pending' && x.id !== d?.id) for (const i of x.delivery_items) m.set(i.product_id, (m.get(i.product_id) ?? 0) + i.qty);
    return m;
  }, [dels.data, d?.id]);
  const avail = (p: Product) => p.wh_qty - (promised.get(p.id) ?? 0);
  const shopQty = useMemo(() => new Map((stock.data ?? []).map((r) => [r.shop_id + '|' + r.product_id, r.qty])), [stock.data]);
  const stockAt = (s: string, p: string) => shopQty.get(s + '|' + p) ?? 0;
  const all = useMemo(() => (products.data ?? []).filter((p) => p.active), [products.data]), k = sel.length;
  // the items with a quantity typed: looked for among the lines entered, not the whole catalogue on every key
  const at = useMemo(() => new Map(all.map((p, i) => [p.id, i])), [all]);
  const typed = Object.keys(lines).filter((id) => at.has(id)).sort((x, y) => at.get(x)! - at.get(y)!).map((id) => all[at.get(id)!]);   // in catalogue order, as before
  const chosen = typed.filter((p) => pcsOf(p) > 0);
  // more than the store has can still be sent, in red: on order, the store stock goes below 0 when it is received
  const short = chosen.filter((p) => avail(p) < pcsOf(p) * Math.max(1, k)), bad = typed.filter(ctnBad);
  const units = q3(sum(chosen, pcsOf));
  const setLine = (p: Product, patch: Partial<Line>) => setLines((x) => ({ ...x, [p.id]: { ...(x[p.id] ?? blankLine(p)), ...patch } }));
  const toggle = (s: string, on: boolean) => setSel(d ? [s] : on ? [...new Set([...sel, s])] : sel.filter((x) => x !== s));
  // a new delivery is kept on the device as it is typed (not once sent); nothing typed: nothing kept
  const done = useRef(false);
  useEffect(() => {
    if (d || done.current) return;
    const t = setTimeout(() => { if (done.current) return; if (anyQty(lines)) saveDraft<DeliveryDraft>('delivery', uid, { sel, lines }); else clearDraft('delivery', uid); }, 300);
    return () => clearTimeout(t);
  }, [d, sel, lines, uid]);
  const save = () => a.run(async () => {
    if (!k) throw new Error('Pick at least one outlet');
    if (!chosen.length) throw new Error('Enter a quantity for at least one item');
    if (bad.length) throw new Error(`${bad[0].name}: ${per(bad[0])} pcs to the carton, so the cartons must make whole pcs. Enter pcs instead`);
    const payload = chosen.map((p) => ({ product_id: p.id, qty: pcsOf(p) }));
    if (d) {
      if (reason.trim().length < 4) throw new Error('Write a short reason for the change');
      await rpc('edit_delivery', { p_id: d.id, p_shop: sel[0], p_lines: payload, p_reason: reason });
      await refresh('products', 'stock', 'deliveries', 'audit');
      toast('Delivery updated. It is still waiting for the shop to receive it.');
      onClose(); return;
    }
    const made = await rpc<{ id: string; no: string }[]>('create_deliveries', { p_shops: sel, p_lines: payload });
    done.current = true; clearDraft('delivery', uid);                                   // sent: nothing to bring back
    await refresh('products', 'stock', 'deliveries', 'audit');
    toast(made.length === 1 ? `${made[0].no} sent. It is added to the shop stock when the shop admin receives it.` : `${made.length} deliveries sent: ${made.map((m) => m.no).join(', ')}. Each shop admin receives them.`);
    onClose();
    if (made.length === 1 && onSent) { const fresh = (await dels.refetch()).data?.find((x) => x.id === made[0].id); if (fresh) onSent(fresh); }
  });
  return (
    <Modal title={d ? 'Edit delivery ' + d.no : 'New delivery to shops'} icon="truck" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={a.busy || bad.length > 0} title={bad.length ? 'A carton quantity in red does not make whole pcs' : undefined} onClick={() => void save()}><Icon n="check" /> {d ? 'Save changes' : 'Send stock'}{chosen.length ? ` · ${chosen.length} item${chosen.length === 1 ? '' : 's'}` : ''}</button></>}>
      {draft ? <Note i="refresh"><span id="ddraft">Brought back what was being entered at {new Date(draft.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, before the page was refreshed or the screen locked. <button className="linkbtn" onClick={onRestart}>Start again</button></span></Note> : null}
      <div className="field"><label>{d ? 'Deliver to (one outlet)' : 'Send to these outlets'}</label>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{(shops.data ?? []).filter((s) => s.active).map((s) => <label key={s.id} className="chip" style={{ cursor: 'pointer', padding: '8px 12px', fontSize: 14, ...(sel.includes(s.id) ? { background: 'var(--btn)', color: '#fff' } : {}) }}><input type={d ? 'radio' : 'checkbox'} name="dshop" checked={sel.includes(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} /> {s.name}</label>)}</div>
        {d ? null : <span className="hint">Tick one or more outlets. Each ticked outlet gets the same quantities and its own delivery note.</span>}</div>
      <StockPicker all={all} qty={{ lines, setLine, pcsOf, dec: true }} codes={!!settings.data?.features?.barcode} initQ={pid ? all.find((p) => p.id === pid)?.name : ''}
        cols={[{ th: 'Store can send', td: (p) => <><QtyCell p={p} q={avail(p)} cls={avail(p) <= 0 || avail(p) < pcsOf(p) * Math.max(1, k) ? 'bad' : ''} />{avail(p) !== p.wh_qty ? <div className="code">{p.wh_qty - avail(p)} promised</div> : null}</> },
          ...sel.map((s) => ({ th: `${shops.data?.find((x) => x.id === s)?.code} has`, td: (p: Product) => { const v = stockAt(s, p.id); return <QtyCell p={p} q={v} cls={v <= 0 ? 'bad' : v <= 5 ? 'warn' : 'ok'} />; } }))]}
        qtyHead="Send" aria={(p) => `Send ${p.name}`} warn={(p) => (avail(p) < pcsOf(p) * Math.max(1, k) ? `The store has only ${q3(Math.max(0, avail(p)))}: the rest goes on order` : null)}
        sideTitle="To send" sideNote={k ? (k === 1 ? `To ${shops.data?.find((x) => x.id === sel[0])?.name}` : `To each of ${k} outlets, ${q3(units * k)} units in all`) : 'No outlet ticked yet'} />
      <div className={`note ${short.length || !k ? 'warn' : ''}`} style={{ marginTop: 12 }}><Icon n={short.length ? 'alert' : 'truck'} /><div>{chosen.length} item{chosen.length === 1 ? '' : 's'}, {units} units to {k ? (k === 1 ? 'each outlet' : `each of ${k} outlets`) : <b>no outlet yet</b>}{k > 1 ? `, ${q3(units * k)} units in all` : ''}.{short.length ? <> <b>Not enough in the store, sent on order:</b> {short.map((p) => p.name).join(', ')}. The store stock goes below 0 when the shop receives it.</> : null}</div></div>
      {d ? <div className="field"><label>Reason for the change</label><input id="dreason" className="input" maxLength={80} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Wrong quantity counted at loading" /></div> : null}
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** Rows of the Shop stock list drawn at first; more on "Show more". */
const ROWS = 200;
export function ShopStockAll() {
  const shops = useShops(), products = useProducts(), stock = useStock(), settings = useSettings(), { profile } = useAuth();
  const [q, setQ] = useState(''), [only, setOnly] = useState('all'), [send, setSend] = useState<{ pid: string; sid?: string } | null>(null), [count, setCount] = useState(false), [report, setReport] = useState(false);
  const ranks = useRanks(only === 'all' ? null : only);
  // sorted, looked up and searched once per change of the data, not on every key typed
  const sorted = useMemo(() => hotSort((products.data ?? []).filter((p) => p.active), ranks.data), [products.data, ranks.data]);
  const qd = useDeferredValue(q).trim().toLowerCase();
  const list = useMemo(() => { if (!qd) return sorted; const t = searchTexts(sorted); return sorted.filter((_, i) => t[i].includes(qd)); }, [sorted, qd]);
  const [shown, setShown] = useState(ROWS);
  useEffect(() => setShown(ROWS), [qd, only]);
  const cols = (shops.data ?? []).filter((s) => s.active && (only === 'all' || s.id === only));
  const at = useMemo(() => new Map((stock.data ?? []).map((r) => [r.shop_id + '|' + r.product_id, r.qty])), [stock.data]);
  const dels = useDeliveries();
  const coming = useMemo(() => { const m = new Map<string, number>(); (dels.data ?? []).filter((x) => x.status === 'pending').forEach((x) => x.delivery_items.forEach((i) => m.set(x.shop_id + '|' + i.product_id, (m.get(x.shop_id + '|' + i.product_id) ?? 0) + i.qty))); return m; }, [dels.data]);
  // the Admin sees each outlet's stock at selling price and at cost; the warehouse sees quantities only
  const isAdmin = profile!.role === 'admin', costs = useCosts(isAdmin), rate = settings.data?.rate ?? 0;
  const cost = useMemo(() => new Map((costs.data ?? []).map((c) => [c.product_id, Number(c.cost_usd)])), [costs.data]), live = useMemo(() => (products.data ?? []).filter((p) => p.active), [products.data]);
  const qtyAt = (sid: string | null, p: Product) => (sid ? at.get(sid + '|' + p.id) ?? 0 : p.wh_qty);
  // at cost: stock on hand less stock sold on order (below 0), each at cost
  const costOf = (p: Product) => cost.get(p.id) ?? 0;
  const worth = (sid: string | null) => { const r = live.map((p) => ({ p, qty: qtyAt(sid, p) })); return { v: stockValue(r, rate), cost: costValue(r, costOf).net }; };
  // each outlet's stock value: worked out once per change of the stock, prices or costs, not on every key typed
  const values = useMemo(() => isAdmin ? new Map([null, ...(shops.data ?? []).filter((s) => s.active).map((s) => s.id)].map((id) => [id, worth(id)])) : new Map(), [isAdmin, live, at, cost, rate, shops.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const worthOf = (sid: string | null) => values.get(sid) ?? worth(sid);
  const one = only !== 'all' && isAdmin ? only : null;
  const [atCost, setAtCost] = useState<{ sid: string | null; name: string } | null>(null);
  // without a central store nothing is sent from it: the Admin adds stock straight into the shops (typed or from Excel)
  const noStore = useNoStore(), [stockIn, setStockIn] = useState(false);
  return (
    <>
      <Head t="Shop stock" s={noStore ? 'What each shop has right now, best sellers of the last 30 days first. Add stock straight into the shops from here, typed or from an Excel file.' : 'What each outlet has right now, next to the central store, best sellers of the last 30 days first. Send stock from the store, or add stock straight into the shops, typed or from an Excel file.'} a={<>{isAdmin ? <button className="btn ghost" id="stockrep" onClick={() => setReport(true)}><Icon n="doc" /> Stock report</button> : null}
          <button className="btn ghost" onClick={() => setCount(true)}><Icon n="printer" /> Print stock count sheet</button>
          {/* the Admin adds stock straight into the shops, with or without a central store */}
          {isAdmin ? <button className={`btn ${noStore ? 'primary' : 'ghost'}`} id="stockin" onClick={() => setStockIn(true)}><Icon n="plus" /> Add stock to shops</button> : null}
          {noStore ? null : <button className="btn primary" onClick={() => setSend({ pid: '' })}><Icon n="truck" /> New delivery</button>}</>} />
      <div className="toolbar"><div className="search"><Icon n="search" /><input placeholder="Search by name, code or category" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select className="input" style={{ width: 'auto' }} value={only} onChange={(e) => setOnly(e.target.value)}><option value="all">All outlets</option>{(shops.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <span className="chip warn">5 or fewer</span><span className="chip bad">None or sold on order</span></div>
      {isAdmin ? <div className="kpis" id="stockvalue">{[{ id: null, name: 'Central store' }, ...cols].map((o) => { const { v, cost: c } = worthOf(o.id); return (
        <Kpi key={o.id ?? 'store'} i={o.id ? 'store' : 'warehouse'} l={o.name}><Dual2 b={fUSD(v.usd)} s={`at selling price, ${fCDF(v.cdf)}`} /><div className="code"><button type="button" className="linkbtn" id={'atcost-' + (o.id ?? 'store')} title="See the stock at cost item by item" onClick={() => setAtCost({ sid: o.id, name: o.name })}>At cost {c < 0 ? '-' + fUSD(-c) : fUSD(c)}</button> · {v.lines} items in stock</div></Kpi>); })}</div> : null}
      <div className="card p0"><div className="tw">{!list.length ? <Empty i="search" t={products.isLoading ? 'Loading' : 'No items match your search'} /> :
        <table className="t"><thead><tr><th>Item</th><th className="r">Central store</th>{cols.map((s) => <th key={s.id} className="r">{s.name}</th>)}{one ? <th className="r">Value at selling price</th> : null}<th /></tr></thead><tbody>
          {list.slice(0, shown).map((p) => <tr key={p.id}><td><b>{p.name}</b><div className="code">{p.sku} · {p.category}</div></td><td className="r"><QtyCell p={p} q={p.wh_qty} cls={p.wh_qty <= p.reorder ? 'bad' : ''} /></td>
            {cols.map((s) => { const v = at.get(s.id + '|' + p.id), c = coming.get(s.id + '|' + p.id); return <td key={s.id} className="r">{v === undefined ? <span className="code">Not stocked</span> : <QtyCell p={p} q={v} cls={v <= 0 ? 'bad' : v <= 5 ? 'warn' : 'ok'} />}{c ? <div className="code">+{c} on the way</div> : null}</td>; })}
            {one ? (() => { const q = qtyAt(one, p), pr = toCDF(pcValue(p), rate); return <td className="r nw"><b>{q > 0 ? fUSD(pcValue(p) * q) : '-'}</b><div className="code">{q > 0 ? `${fCDF(pr * q)} · ` : ''}{fCDF(pr)} per {p.is_bundle ? 'set' : 'pc'}</div></td>; })() : null}
            <td>{noStore ? null : <div className="act"><button title="Send to shops" onClick={() => setSend({ pid: p.id, sid: only !== 'all' ? only : undefined })}><Icon n="truck" /></button></div>}</td></tr>)}
          {list.length > shown ? <tr><td colSpan={cols.length + (one ? 4 : 3)}><button className="btn sm" id="ssmore" onClick={() => setShown((n) => n + ROWS)}>Show {Math.min(ROWS, list.length - shown)} more</button> <span className="code">{list.length - shown} more items{qd ? ' match' : ''}. Search to find any item.</span></td></tr> : null}
        </tbody></table>}</div></div>
      {send ? <DeliveryModal d={null} pid={send.pid || undefined} sid={send.sid} onClose={() => setSend(null)} /> : null}
      {stockIn ? <StockInModal sid={only !== 'all' ? only : undefined} onClose={() => setStockIn(false)} /> : null}
      {atCost ? <CostModal name={atCost.name} rows={live.map((p) => ({ p, qty: qtyAt(atCost.sid, p) })).filter((r) => r.qty !== 0).sort((a, b) => a.p.category.localeCompare(b.p.category) || a.p.name.localeCompare(b.p.name))} costOf={costOf}
        html={(rows) => costValueHTML(settings.data?.company ?? {}, atCost.name, profile!.name, rows, costOf)} onClose={() => setAtCost(null)} /> : null}
      {report ? <StockReport first={only} cost={cost} onClose={() => setReport(false)} /> : null}
      {count ? <CountSheet onClose={() => setCount(false)} first={only} values={isAdmin} print={(where, sid, zero, values, excel) => {
        const all = live.map((p) => ({ p, qty: qtyAt(sid, p) })).filter((r) => zero || r.qty !== 0).sort((a, b) => a.p.category.localeCompare(b.p.category) || a.p.name.localeCompare(b.p.name));
        const h = values ? stockValueHTML(settings.data?.company ?? {}, where, profile!.name, all, rate, (p) => cost.get(p.id) ?? 0) : stockCountHTML(settings.data?.company ?? {}, where, profile!.name, all);
        if (excel) downloadExcel(h, values ? 'Stock valuation' : 'Stock count sheet'); else printHTML(h); setCount(false);
      }} /> : null}
    </>
  );
}

/** An outlet's stock at cost, item by item: stock on hand in plus, stock sold on order in minus, the total of both;
 *  downloaded as Excel, or printed or saved as PDF. */
function CostModal({ name, rows, costOf, html, onClose }: { name: string; rows: { p: Product; qty: number }[]; costOf: (p: Product) => number; html: (rows: { p: Product; qty: number }[]) => string; onClose: () => void }) {
  const [q, setQ] = useState(''), [shown, setShown] = useState(ROWS), qd = useDeferredValue(q).trim().toLowerCase();
  const t = useMemo(() => costValue(rows, costOf), [rows, costOf]);
  const list = useMemo(() => { if (!qd) return rows; const s = searchTexts(rows.map((r) => r.p)); return rows.filter((_, i) => s[i].includes(qd)); }, [rows, qd]);
  useEffect(() => setShown(ROWS), [qd]);
  const money = (n: number) => (n < 0 ? '-' + fUSD(-n) : fUSD(n));
  return (
    <Modal title={'Stock at cost: ' + name} icon="box" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Close</button>
      <button className="btn" id="costexcel" onClick={() => downloadExcel(html(rows), 'Stock at cost ' + name)}><Icon n="download" /> Excel</button>
      <button className="btn primary" id="costpdf" onClick={() => printHTML(html(rows))}><Icon n="printer" /> Print or PDF</button></>}>
      <div className="kpis" id="costsum">
        <Kpi i="box" l="Stock on hand" tone="ok"><b>{fUSD(t.have)}</b><div className="code">{rows.filter((r) => r.qty > 0).length} items</div></Kpi>
        <Kpi i="alert" l="Stock sold on order" tone="warn"><b>{money(-t.owed)}</b><div className="code">{rows.filter((r) => r.qty < 0).length} items</div></Kpi>
        <Kpi i="tag" l="Total at cost"><b>{money(t.net)}</b><div className="code">on hand less sold on order</div></Kpi></div>
      <div className="toolbar"><div className="search"><Icon n="search" /><input placeholder="Search by name, code or category" value={q} onChange={(e) => setQ(e.target.value)} /></div></div>
      <div className="tw">{!list.length ? <Empty i="search" t={rows.length ? 'No items match your search' : 'No stock here'} /> :
        <table className="t" id="costtable"><thead><tr><th>Item</th><th className="r">Stock</th><th className="r">Cost per pc</th><th className="r">Value at cost</th></tr></thead><tbody>
          {list.slice(0, shown).map((r) => <tr key={r.p.id}><td><b>{r.p.name}</b><div className="code">{r.p.sku} · {r.p.category}</div></td>
            <td className="r"><span className={`chip ${r.qty < 0 ? 'bad' : 'ok'}`}>{r.qty < 0 ? Math.abs(r.qty) + ' sold on order' : r.qty}</span></td>
            <td className="r">{fUSD(costOf(r.p))}</td><td className="r" style={r.qty < 0 ? { color: 'var(--bad)' } : undefined}><b>{money(costOf(r.p) * r.qty)}</b></td></tr>)}
          {list.length > shown ? <tr><td colSpan={4}><button className="btn sm" onClick={() => setShown((n) => n + ROWS)}>Show {Math.min(ROWS, list.length - shown)} more</button> <span className="code">{list.length - shown} more items. The download has them all.</span></td></tr> : null}
        </tbody><tfoot><tr><td colSpan={3} className="r"><b>Total at cost</b></td><td className="r"><b>{money(t.net)}</b></td></tr></tfoot></table>}</div>
    </Modal>
  );
}

function CountSheet({ first, values, onClose, print }: { first: string; values: boolean; onClose: () => void; print: (where: string, sid: string | null, zero: boolean, values: boolean, excel?: boolean) => void }) {
  const shops = useShops();
  const [w, setW] = useState(first === 'all' ? 'store' : first), [zero, setZero] = useState(true), [val, setVal] = useState(false);
  const name = w === 'store' ? 'Central store' : shops.data?.find((s) => s.id === w)?.name ?? '';
  return (
    <Modal title="Print stock count sheet" icon="printer" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn" id="cntexcel" onClick={() => print(name, w === 'store' ? null : w, zero, val, true)}><Icon n="download" /> Excel</button><button className="btn primary" id="cntprint" onClick={() => print(name, w === 'store' ? null : w, zero, val)}><Icon n="printer" /> Print</button></>}>
      <p>A sheet with every item and the stock QS shows, and empty columns to write what you count, to check the system against the shelves.</p>
      <div className="field"><label>Where</label><select id="cntwhere" className="input" value={w} onChange={(e) => setW(e.target.value)}><option value="store">Central store</option>{(shops.data ?? []).filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
      <label className="switch"><input type="checkbox" checked={zero} onChange={(e) => setZero(e.target.checked)} /><span>Include items with no stock in the system</span></label>
      {values ? <label className="switch"><input id="cntvalue" type="checkbox" checked={val} onChange={(e) => setVal(e.target.checked)} /><span>Print the stock valuation instead: price per pc, value of each item, totals at selling price and at cost</span></label> : null}
    </Modal>
  );
}

interface StockReportData { rows: { product_id: string; in_qty: number; ret_qty: number; sold_qty: number; sold_usd: number }[] }
/** The Admin's Stock report: for a shop (or every shop) and two dates, the stock that came in, and as ticked its value at
 *  cost and at selling price, the goods sent back and the sales, all in USD, with the totals and the difference. */
function StockReport({ first, cost, onClose }: { first: string; cost: Map<string, number>; onClose: () => void }) {
  const shops = useShops(), products = useProducts(), settings = useSettings(), { profile } = useAuth(), a = useAction();
  const d = new Date();
  const [w, setW] = useState(first), [from, setFrom] = useState(ld(new Date(d.getFullYear(), d.getMonth(), 1))), [to, setTo] = useState(today());
  const [o, setO] = useState({ sales: true, cost: true, price: true, returns: true });
  const [html, setHtml] = useState('');
  const flag = (k: keyof typeof o, t: string) => <label className="switch"><input id={'rep' + k} type="checkbox" checked={o[k]} onChange={(e) => { setO({ ...o, [k]: e.target.checked }); setHtml(''); }} /><span>{t}</span></label>;
  const where = w === 'all' ? 'All shops' : shops.data?.find((s) => s.id === w)?.name ?? '';
  const show = () => a.run(async () => {
    if (!from || !to) throw new Error('Choose the start and end dates');
    if (from > to) throw new Error('The start date is after the end date');
    const res = await rpc<StockReportData>('stock_report', { p_from: from, p_to: to, p_shop: w === 'all' ? null : w });
    const byId = new Map((products.data ?? []).map((p) => [p.id, p]));
    const rows: StockReportRow[] = res.rows.flatMap((r) => { const p = byId.get(r.product_id); return p ? [{ p, inQty: Number(r.in_qty), retQty: Number(r.ret_qty), soldQty: Number(r.sold_qty), soldUsd: Number(r.sold_usd) }] : []; })
      .filter((r) => r.inQty > 0 || (o.returns && r.retQty > 0) || (o.sales && r.soldQty > 0))
      .sort((x, y) => x.p.category.localeCompare(y.p.category) || x.p.name.localeCompare(y.p.name));
    setHtml(stockReportHTML(settings.data?.company ?? {}, { where, from, to, ...o }, rows, (p) => cost.get(p.id) ?? 0, profile!.name));
  });
  return (
    <Modal title="Stock report" icon="doc" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Close</button>
        {html ? <><button className="btn" id="repexcel" onClick={() => downloadExcel(html, 'Stock report')}><Icon n="download" /> Excel</button><button className="btn" id="repprint" onClick={() => printHTML(html)}><Icon n="printer" /> Print</button></> : null}
        <button className="btn primary" id="repshow" disabled={a.busy} onClick={() => void show()}><Icon n="check" /> {html ? 'Refresh report' : 'Show report'}</button></>}>
      <p>The stock that came into the shop between two dates: deliveries received, stock added straight in and goods received from a supplier. Amounts in USD.</p>
      <div className="frow three">
        <div className="field"><label>Shop</label><select id="repwhere" className="input" value={w} onChange={(e) => { setW(e.target.value); setHtml(''); }}><option value="all">All shops</option>{(shops.data ?? []).filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        <div className="field"><label>Start date</label><input id="repfrom" type="date" className="input" value={from} max={today()} onChange={(e) => { setFrom(e.target.value); setHtml(''); }} /></div>
        <div className="field"><label>End date</label><input id="repto" type="date" className="input" value={to} max={today()} onChange={(e) => { setTo(e.target.value); setHtml(''); }} /></div>
      </div>
      {flag('sales', 'Sales: what was sold, and the sales amount')}
      {flag('cost', 'Amount at cost: the value of the stock at cost')}
      {flag('price', 'Amount at selling price: the value of the stock at selling price')}
      {flag('returns', 'Returned items: goods sent back from the shop, taken off the value that came in')}
      <div className="lerr">{a.err}</div>
      {html ? <div id="repdoc" style={{ marginTop: 12, overflow: 'auto', border: '1px solid var(--line, #D8DEE9)', borderRadius: 6 }} dangerouslySetInnerHTML={{ __html: html }} /> : null}
    </Modal>
  );
}

/** Without a central store: stock goes straight into the shops ticked, typed item by item or read from an Excel file in
 *  the item template. Items not in the catalogue are made from the file with its details (gross and net cost, prices);
 *  items already in it only get the quantity. Booked at cost as opening stock. */
function StockInModal({ sid, onClose }: { sid?: string; onClose: () => void }) {
  const noStore = useNoStore();
  const shops = useShops(), products = useProducts(), stock = useStock(), settings = useSettings(), refresh = useRefresh(), toast = useToast(), a = useAction();
  const [sel, setSel] = useState<string[]>(sid ? [sid] : []), [lines, setLines] = useState<Record<string, Line>>({});
  const [imp, setImp] = useState<{ file: string; rows: StockImportRow[] } | null>(null), [reading, setReading] = useState(false), [impErr, setImpErr] = useState('');
  const setLine = (p: Product, patch: Partial<Line>, key = p.id) => setLines((x) => ({ ...x, [key]: { ...(x[key] ?? blankLine(p)), ...patch } }));
  // each shop's stock of each item, looked up (not searched) for every row shown
  const stockMap = useMemo(() => new Map((stock.data ?? []).map((r) => [r.shop_id + '|' + r.product_id, r.qty])), [stock.data]);
  const stockAt = (s: string, p: string) => stockMap.get(s + '|' + p) ?? 0;
  const all = useMemo(() => (products.data ?? []).filter((p) => p.active), [products.data]), k = sel.length;
  const allById = useMemo(() => new Map(all.map((p) => [p.id, p])), [all]);
  // an item scanned again gets entries of its own ("<id>#<n>"); what goes into the shops is all its entries together,
  // added up once per change of the lines (not once per item of the catalogue)
  const qtyBy = useMemo(() => { const m = new Map<string, number>(); for (const [key, l] of Object.entries(lines)) { const id = entryItem(key), p = allById.get(id); if (p) m.set(id, q3((m.get(id) ?? 0) + entryPcs(p, l, true))); } return m; }, [lines, allById]);
  const pcsOf = (p: Product) => qtyBy.get(p.id) ?? 0;
  const chosen = useMemo(() => all.filter((p) => (qtyBy.get(p.id) ?? 0) > 0), [all, qtyBy]);
  const newRows = imp?.rows.filter((r) => r.kind === 'new') ?? [], bad = imp?.rows.filter((r) => r.kind === 'bad') ?? [], none = imp?.rows.filter((r) => r.kind === 'none') ?? [];
  const units = q3(sum(chosen, pcsOf) + sum(newRows, (r) => r.qty));
  // cartons with decimals must make whole pcs
  const ctnBadIn = useMemo(() => [...new Set(Object.entries(lines).filter(([key, l]) => { const p = allById.get(entryItem(key)); return !!p && entryBad(p, l); }).map(([key]) => allById.get(entryItem(key))!))], [lines, allById]);
  const toggle = (s: string, on: boolean) => setSel(on ? [...new Set([...sel, s])] : sel.filter((x) => x !== s));
  const pick = async (f?: File) => {
    if (!f) return; setImpErr(''); setImp(null); setReading(true);
    try {
      const ext = f.name.toLowerCase().split('.').pop();
      if (ext === 'xls') throw new Error('Old .xls files are not supported. In Excel choose File, Save As, Excel Workbook (.xlsx).');
      const sheet = ext === 'xlsx' ? await readXlsx(await f.arrayBuffer()) : ext === 'csv' || ext === 'txt' ? readCSV(await f.text()) : null;
      if (!sheet) throw new Error('Choose an .xlsx or .csv file');
      const rows = impStock(sheet, products.data ?? []);
      // items already in the catalogue: the file's quantities go into the list (in cartons when they come to whole cartons)
      const tot = new Map<string, number>();
      rows.filter((r) => r.kind === 'existing').forEach((r) => tot.set(r.product_id!, (tot.get(r.product_id!) ?? 0) + r.qty));
      setLines((x) => { const n = { ...x }; tot.forEach((q, id) => { const p = allById.get(id); const c = p ? per(p) : 0; n[id] = c && q % c === 0 ? { n: String(q / c), u: 'ctn' } : { n: String(q), u: 'pcs' }; }); return n; });
      setImp({ file: f.name, rows });
    } catch (e) { setImpErr((e as Error).message); } finally { setReading(false); }
  };
  const save = () => a.run(async () => {
    if (!k) throw new Error('Tick at least one shop');
    if (bad.length) throw new Error(`${bad.length} row${bad.length === 1 ? '' : 's'} of ${imp!.file} ${bad.length === 1 ? 'has an error' : 'have errors'}. Fix ${bad.length === 1 ? 'it' : 'them'} in Excel and choose the file again`);
    if (!chosen.length && !newRows.length) throw new Error('Enter a quantity for at least one item, or import an Excel file');
    if (ctnBadIn.length) throw new Error(`${ctnBadIn[0].name}: ${per(ctnBadIn[0])} pcs to the carton, so the cartons must make whole pcs. Enter pcs instead`);
    const res = await rpc<{ created: number; items: number; units: number; shops: number }>('stock_in_shops', {
      p_shops: sel, p_lines: chosen.map((p) => ({ product_id: p.id, qty: pcsOf(p) })),
      p_new: newRows.map(({ n, row: { o, sku, barcode } }) => ({ row: n, name: o.name, category: o.category, carton_cost: o.carton_cost, net_cost: isNaN(o.net_cost) ? null : o.net_cost,
        per_carton: o.per_carton, pc: o.pc, half: o.half, dzn: o.dzn, ctn: o.ctn, open_cartons: o.open_cartons, open_pcs: o.open_pcs, reorder: o.reorder, sku, barcode })),
      p_file: imp?.file ?? '' });
    await refresh('products', 'costs', 'stock', 'audit', 'categories');
    toast(`${res.units} units of ${res.items} items added to ${res.shops === 1 ? shops.data?.find((s) => s.id === sel[0])?.name : `each of ${res.shops} shops`}${res.created ? `; ${res.created} new item${res.created === 1 ? '' : 's'} made` : ''}`);
    onClose();
  });
  return (
    <Modal title="Add stock to shops" icon="plus" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="stockgo" disabled={a.busy || reading || ctnBadIn.length > 0} title={ctnBadIn.length ? 'A carton quantity in red does not make whole pcs' : undefined} onClick={() => void save()}><Icon n="check" /> Add stock{chosen.length + newRows.length ? ` · ${chosen.length + newRows.length} items` : ''}</button></>}>
      <div className="field"><label>Add to these shops</label>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{(shops.data ?? []).filter((s) => s.active).map((s) => <label key={s.id} className="chip" style={{ cursor: 'pointer', padding: '8px 12px', fontSize: 14, ...(sel.includes(s.id) ? { background: 'var(--btn)', color: '#fff' } : {}) }}><input type="checkbox" checked={sel.includes(s.id)} onChange={(e) => toggle(s.id, e.target.checked)} /> {s.name}</label>)}</div>
        <span className="hint">{noStore ? 'There is no central store: the' : 'The'} stock goes straight into each shop ticked, the same quantities in each{noStore ? '' : ', without passing through the central store (whose stock does not change)'}.</span></div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', margin: '4px 0 12px' }}>
        <label className="btn" style={{ cursor: 'pointer' }}><Icon n="download" /> Import from Excel<input id="stockfile" type="file" accept=".xlsx,.csv,.txt" style={{ display: 'none' }} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} /></label>
        <button className="btn ghost" onClick={() => saveBlob(templateXlsx(), 'QuickSales-items-template.xlsx')}><Icon n="download" /> Download Excel template</button>
        <span className="hint">The item template: gross and net carton cost, prices, and the cartons and pcs to add (Opening cartons, Opening pcs). Items not in the catalogue are made from the file; items already in it only get the quantity.</span>
      </div>
      {reading ? <Empty i="refresh" t="Reading the file" /> : null}
      {impErr ? <Note i="alert" warn>{impErr}</Note> : null}
      {imp ? <div className={`note ${bad.length ? 'warn' : ''}`} id="stockimp" style={{ marginBottom: 12 }}><Icon n={bad.length ? 'alert' : 'doc'} /><div style={{ flex: 1, minWidth: 0 }}>
        <b>{imp.file}</b>: {(() => { const n = imp.rows.filter((r) => r.kind === 'existing').length; return `${n} item${n === 1 ? '' : 's'}`; })()} already in the catalogue (their quantities are in the list below), {newRows.length} new item{newRows.length === 1 ? '' : 's'} to make{none.length ? `, ${none.length} with no quantity` : ''}{bad.length ? <>, <b>{bad.length} with errors</b></> : null}.
        {newRows.length || bad.length ? <div className="tw" style={{ marginTop: 8, maxHeight: '30vh', overflow: 'auto' }}><table className="t" style={{ fontSize: 13 }}><thead><tr><th>Row</th><th>Item</th><th>Carton cost</th><th className="r">Per pc</th><th className="r">Per dozen</th><th className="r">Per carton</th><th className="r">To add</th><th>Status</th></tr></thead><tbody>
          {[...bad, ...newRows].map((r) => { const o = r.row.o; return <tr key={r.n}><td className="code">{r.n}</td><td><b>{r.name || '(no name)'}</b><div className="code">{o.category}{r.row.sku ? ' · ' + r.row.sku : ''}</div></td>
            <td className="nw">{isNaN(o.carton_cost) ? '-' : fUSD(o.carton_cost)}{!isNaN(o.net_cost) ? <div className="code">net {fUSD(o.net_cost)}</div> : null}<div className="code">{isNaN(o.per_carton) ? '-' : o.per_carton} pcs</div></td>
            <td className="r nw">{o.pc ? fUSD(o.pc) : '-'}</td><td className="r nw">{o.dzn ? fUSD(o.dzn) : '-'}</td><td className="r nw">{o.ctn ? fUSD(o.ctn) : '-'}</td><td className="r nw">{r.kind === 'new' ? `${r.qty} pcs` : ''}</td>
            <td>{r.kind === 'new' ? <span className="chip ok">New item</span> : <span className="chip bad">{r.msg}</span>}
              {r.kind === 'new' && r.row.below ? <div><span className="chip bad" title={r.row.below}><Icon n="alert" /> Below cost</span><div className="code" style={{ color: 'var(--bad)' }}>{r.row.below}</div></div> : null}</td></tr>; })}
        </tbody></table></div> : null}
      </div></div> : null}
      <StockPicker all={all} qty={{ lines, setLine, pcsOf, dec: true }} codes={!!settings.data?.features?.barcode} repeat
        cols={sel.map((s) => ({ th: `${shops.data?.find((x) => x.id === s)?.code} has`, td: (p: Product) => { const v = stockAt(s, p.id); return <QtyCell p={p} q={v} cls={v <= 0 ? 'bad' : v <= 5 ? 'warn' : 'ok'} />; } }))}
        qtyHead="Add" aria={(p) => `Add ${p.name}`} sideTitle="To add" sideNote={k ? (k === 1 ? `Into ${shops.data?.find((x) => x.id === sel[0])?.name}` : `Into each of ${k} shops`) : 'No shop ticked yet'} />
      <div className={`note ${!k ? 'warn' : ''}`} style={{ marginTop: 12 }}><Icon n="store" /><div>{chosen.length + newRows.length} item{chosen.length + newRows.length === 1 ? '' : 's'}{newRows.length ? ` (${newRows.length} new)` : ''}, {units} units into {k ? (k === 1 ? shops.data?.find((x) => x.id === sel[0])?.name : `each of ${k} shops`) : <b>no shop yet</b>}. Booked at cost as opening stock.</div></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}
