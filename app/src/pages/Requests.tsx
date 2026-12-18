// Stock requests: the shop admin asks the central store for stock; the warehouse checks the list
// against its stock and approves it (as asked or edited) or rejects it. An approved request becomes
// a delivery that the shop admin receives as usual.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../lib/icons';
import { useAuth } from '../auth/AuthProvider';
import { useDeliveries, useProducts, useRanks, useRefresh, useSettings, useShops, useStock, useStockRequests } from '../data/queries';
import { rpc } from '../lib/supabase';
import { ctnTxt, hotSort } from '../lib/units';
import { dt, sum, tm } from '../lib/format';
import { Empty, Head, Modal, Note, useAction, useToast } from '../components/ui';
import { QtyCell } from './Inventory';
import { per, useQtyLines, type Line } from './Stores';
import { StockPicker, type PickCol } from '../components/StockPicker';
import type { Product, StockRequest } from '../lib/types';

const asLine = (p: Product | undefined, qty: number): Line => (p && per(p) && qty % per(p) === 0 ? { n: String(qty / per(p)), u: 'ctn' } : { n: String(qty), u: 'pcs' });
const units = (r: StockRequest) => sum(r.stock_request_items, (i) => i.qty);

function Status({ r }: { r: StockRequest }) {
  const edited = r.status === 'approved' && r.stock_request_items.some((i) => (i.approved_qty ?? 0) !== i.qty);
  return r.status === 'pending' ? <span className="chip warn"><Icon n="clock" /> Waiting for the warehouse</span>
    : r.status === 'approved' ? <span className={`chip ${edited ? 'warn' : 'ok'}`}><Icon n="truck" /> Approved{edited ? ' with changes' : ''}</span>
    : r.status === 'rejected' ? <span className="chip bad"><Icon n="x" /> Rejected</span> : <span className="chip">Cancelled</span>;
}

function RequestCard({ r, byId, shop, delNo, onCancel, actions }: { r: StockRequest; byId: Map<string, Product>; shop: string; delNo?: string; onCancel?: () => void; actions?: React.ReactNode }) {
  const sent = r.status === 'approved';
  return (
    <div className="card p0">
      <div style={{ padding: '14px 16px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', borderBottom: '1px solid var(--line)' }}>
        <b style={{ fontSize: 17 }}>{r.no}</b><Status r={r} /><span style={{ color: 'var(--muted)' }}>{shop}, asked by {r.created_by_name} on {dt(r.created_at)}</span><span className="sp" />
        {onCancel && r.status === 'pending' ? <button className="btn sm" onClick={onCancel}><Icon n="x" /> Cancel</button> : null}{actions}
      </div>
      {r.note ? <Note i="doc" style={{ margin: '12px 16px 0' }}>Note from the shop: {r.note}</Note> : null}
      {r.status !== 'pending' && (r.reason || sent) ? <Note i={r.status === 'rejected' ? 'x' : 'truck'} warn={r.status === 'rejected' || !!r.reason} style={{ margin: '12px 16px 0' }}>
        {r.status === 'approved' ? <>Approved by {r.reviewed_by_name} on {dt(r.reviewed_at!)}{delNo ? <>: sent as delivery <b>{delNo}</b>, to receive under Deliveries</> : null}.</> : r.status === 'rejected' ? <>Rejected by {r.reviewed_by_name} on {dt(r.reviewed_at!)}.</> : <>Cancelled on {dt(r.reviewed_at!)}.</>}
        {r.reason ? <> Reason: <b>{r.reason}</b></> : null}</Note> : null}
      <div className="tw"><table className="t"><thead><tr><th>Item</th><th className="r">Asked</th>{sent ? <th className="r">Sent</th> : null}</tr></thead><tbody>
        {r.stock_request_items.map((i) => { const p = byId.get(i.product_id); return <tr key={i.product_id}><td><b>{p?.name}</b><div className="code">{p?.sku}</div></td>
          <td className="r">{i.qty ? <>{i.qty} {p?.stock_unit}{p && ctnTxt(p, i.qty) ? <div className="code">{ctnTxt(p, i.qty)}</div> : null}</> : <span className="code">added by the store</span>}</td>
          {sent ? <td className="r"><span className={`chip ${(i.approved_qty ?? 0) < i.qty ? 'warn' : 'ok'}`}>{i.approved_qty ?? 0}</span></td> : null}</tr>; })}
      </tbody></table></div>
    </div>
  );
}

export default function Requests() {
  const { profile } = useAuth();
  return profile!.role === 'shopadmin' ? <ShopRequests /> : <StoreRequests />;
}

// ---------- shop admin ----------
function ShopRequests() {
  const { profile } = useAuth(), reqs = useStockRequests(), products = useProducts(), shops = useShops(), dels = useDeliveries(profile!.shop_id);
  const [make, setMake] = useState(false), [cancel, setCancel] = useState<StockRequest | null>(null);
  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const shop = shops.data?.find((s) => s.id === profile!.shop_id)?.name ?? '';
  const delNo = (id: string | null) => dels.data?.find((d) => d.id === id)?.no;
  const list = reqs.data ?? [];
  return (
    <>
      <Head t="Order stock" s="Ask the central store for the stock you need. The warehouse checks it against the store and approves, changes or rejects it. What it approves arrives as a delivery that you receive under Deliveries."
        a={<button className="btn primary" onClick={() => setMake(true)}><Icon n="plus" /> New request</button>} />
      {list.length ? list.map((r) => <RequestCard key={r.id} r={r} byId={byId} shop={shop} delNo={delNo(r.delivery_id)} onCancel={() => setCancel(r)} />)
        : <div className="card"><Empty i="truck" t={reqs.isLoading ? 'Loading' : 'No requests yet. Press New request to order stock.'} /></div>}
      {make ? <NewRequest onClose={() => setMake(false)} /> : null}
      {cancel ? <ReasonModal title={`Cancel request ${cancel.no}`} text="The warehouse will no longer see it." button="Cancel request" optional fn="cancel_stock_request" id={cancel.id} done="Request cancelled" onClose={() => setCancel(null)} /> : null}
    </>
  );
}

/** A new request: the goods in item picker, worked from the keyboard. Enter on a search goes to the item's quantity,
 *  Enter in a quantity back to the search for the next item, Down and Up from one item's quantity to the next. The
 *  note, then Send request (Enter in the note goes to it). */
function NewRequest({ onClose }: { onClose: () => void }) {
  const { profile } = useAuth(), products = useProducts(), stock = useStock(profile!.shop_id), ranks = useRanks(profile!.shop_id), settings = useSettings(), refresh = useRefresh(), toast = useToast(), a = useAction();
  const [note, setNote] = useState('');
  const qty = useQtyLines(), { pcsOf } = qty;
  const at = useMemo(() => new Map((stock.data ?? []).map((r) => [r.product_id, r.qty])), [stock.data]);
  // best sellers first
  const all = useMemo(() => hotSort((products.data ?? []).filter((p) => p.active), ranks.data), [products.data, ranks.data]);
  const chosen = all.filter((p) => pcsOf(p) > 0);
  const cols = useMemo<PickCol[]>(() => [{ th: 'In shop', td: (p) => { const v = at.get(p.id) ?? 0; return <QtyCell p={p} q={v} cls={v <= 0 ? 'bad' : v <= 5 ? 'warn' : 'ok'} />; } }], [at]);
  const save = () => a.run(async () => {
    if (!chosen.length) throw new Error('Enter a quantity for at least one item');
    const r = await rpc<{ no: string }>('create_stock_request', { p: { note, lines: chosen.map((p) => ({ product_id: p.id, qty: pcsOf(p) })) } });
    await refresh('requests', 'audit'); toast(`${r.no} sent to the warehouse`); onClose();
  });
  return (
    <Modal title="Ask the central store for stock" icon="truck" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="reqsend" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> Send request{chosen.length ? ` · ${chosen.length} item${chosen.length === 1 ? '' : 's'}, ${sum(chosen, pcsOf)} units` : ''}</button></>}>
      {all.length ? <StockPicker all={all} qty={qty} codes={!!settings.data?.features?.barcode} cols={cols} qtyHead="Ask for" aria={(p) => `Quantity ${p.name}`}
        sideTitle="To ask for" sideNote={note.trim() ? `Note: ${note.trim()}` : 'Best sellers come first'} />
        : <div className="card"><Empty i="box" t={products.isLoading ? 'Loading' : 'No items yet'} /></div>}
      <div className="field" style={{ marginTop: 12 }}><label>Note for the warehouse (optional)</label><input id="reqnote" className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Needed before Saturday" /></div>
      <Note i="truck">{chosen.length} item{chosen.length === 1 ? '' : 's'}, {sum(chosen, pcsOf)} units. Nothing moves until the warehouse approves and you receive the delivery.</Note>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

// ---------- warehouse and Admin ----------
function useStoreCanSend() {
  const dels = useDeliveries();
  // store stock not yet promised to deliveries waiting at a shop, as on the delivery form
  return (p: Product) => p.wh_qty - sum((dels.data ?? []).filter((d) => d.status === 'pending'), (d) => sum(d.delivery_items.filter((i) => i.product_id === p.id), (i) => i.qty));
}

function StoreRequests() {
  const reqs = useStockRequests(), products = useProducts(), shops = useShops(), dels = useDeliveries(), refresh = useRefresh(), toast = useToast(), nav = useNavigate();
  const canSend = useStoreCanSend();
  const [edit, setEdit] = useState<StockRequest | null>(null), [reject, setReject] = useState<StockRequest | null>(null), [busy, setBusy] = useState('');
  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const shopName = (id: string) => shops.data?.find((s) => s.id === id)?.name ?? '';
  const delNo = (id: string | null) => dels.data?.find((d) => d.id === id)?.no;
  const waiting = (reqs.data ?? []).filter((r) => r.status === 'pending').sort((x, y) => x.created_at.localeCompare(y.created_at));
  const done = (reqs.data ?? []).filter((r) => r.status !== 'pending');
  const shortOf = (r: StockRequest) => r.stock_request_items.filter((i) => { const p = byId.get(i.product_id); return !p || canSend(p) < i.qty; });
  const approve = async (r: StockRequest) => {
    const s = shortOf(r);
    if (s.length) { toast(`Not enough in the store for ${s.map((i) => byId.get(i.product_id)?.name ?? 'an item').join(', ')}. Use Edit to send less.`, 'warn'); setEdit(r); return; }
    setBusy(r.id);
    try { const x = await rpc<{ delivery_no: string }>('approve_stock_request', { p_id: r.id }); await refresh('requests', 'deliveries', 'products', 'audit'); toast(`${r.no} approved: ${x.delivery_no} is on its way to ${shopName(r.shop_id)}`); }
    catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(''); }
  };
  return (
    <>
      <Head t="Stock requests" s="What the shops have asked for. Check each list against the store: approve it as asked, edit the quantities first, or reject it with a reason. An approved request becomes a delivery that the shop admin receives."
        a={<button className="btn ghost" onClick={() => nav('/deliveries')}><Icon n="truck" /> Deliveries</button>} />
      <div className="card p0"><div style={{ padding: '16px 16px 0' }}><h3><Icon n="clock" /> Waiting for review ({waiting.length})</h3></div>
        {waiting.length ? <div className="tw"><table className="t"><thead><tr><th>Request</th><th>Shop</th><th className="r">Items</th><th>Store</th><th style={{ width: 160 }} /></tr></thead><tbody>
          {waiting.map((r) => { const s = shortOf(r); return <tr key={r.id} className="reqrow">
            <td><b>{r.no}</b><div className="code">{r.created_by_name}, {tm(r.created_at)} {dt(r.created_at).slice(0, 11)}</div>{r.note ? <div className="code">“{r.note}”</div> : null}</td>
            <td><b>{shopName(r.shop_id)}</b></td>
            <td className="r">{r.stock_request_items.length}<div className="code">{units(r)} units</div></td>
            <td>{s.length ? <span className="chip bad"><Icon n="alert" /> Short: {s.map((i) => byId.get(i.product_id)?.name).join(', ')}</span> : <span className="chip ok"><Icon n="check" /> Can send all</span>}</td>
            <td><div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
              <button className="rbtn ok" title="Approve and send as asked" aria-label={`Approve ${r.no}`} disabled={busy === r.id} onClick={() => void approve(r)}><Icon n="check" /></button>
              <button className="rbtn bad" title="Reject this request" aria-label={`Reject ${r.no}`} onClick={() => setReject(r)}><Icon n="x" /></button>
              <button className="rbtn ed" title="Check and change before approving" aria-label={`Edit ${r.no}`} onClick={() => setEdit(r)}><Icon n="edit" /></button></div></td></tr>; })}
        </tbody></table></div> : <Empty i="check" t={reqs.isLoading ? 'Loading' : 'No requests waiting'} />}</div>
      {done.length ? <><h3 style={{ margin: '18px 0 10px' }}>Earlier requests</h3>{done.slice(0, 40).map((r) => <RequestCard key={r.id} r={r} byId={byId} shop={shopName(r.shop_id)} delNo={delNo(r.delivery_id)} />)}</> : null}
      {edit ? <EditRequest r={edit} shop={shopName(edit.shop_id)} onClose={() => setEdit(null)} onReject={() => { setReject(edit); setEdit(null); }} /> : null}
      {reject ? <ReasonModal title={`Reject request ${reject.no}`} text={`${shopName(reject.shop_id)} will see the reason. Nothing is sent.`} button="Reject request" fn="reject_stock_request" id={reject.id} done={`${reject.no} rejected`} onClose={() => setReject(null)} /> : null}
    </>
  );
}

/** Check a request before approving it: the goods in item picker with the request's lines in it. The items asked for
 *  are listed; a search (Enter) adds another. Enter in a quantity goes back to the search, Down and Up between items. */
function EditRequest({ r, shop, onClose, onReject }: { r: StockRequest; shop: string; onClose: () => void; onReject: () => void }) {
  const products = useProducts(), stock = useStock(r.shop_id), settings = useSettings(), refresh = useRefresh(), toast = useToast(), a = useAction(), canSend = useStoreCanSend();
  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const asked = useMemo(() => new Map(r.stock_request_items.map((i) => [i.product_id, i.qty])), [r]);
  const qty = useQtyLines(Object.fromEntries(r.stock_request_items.map((i) => [i.product_id, asLine(byId.get(i.product_id), i.qty)]))), { pcsOf } = qty;
  const [reason, setReason] = useState('');
  const at = useMemo(() => new Map((stock.data ?? []).map((x) => [x.product_id, x.qty])), [stock.data]);
  // the items asked for first, then the others by name
  const all = useMemo(() => (products.data ?? []).filter((p) => p.active || asked.has(p.id))
    .sort((x, y) => Number(asked.has(y.id)) - Number(asked.has(x.id)) || x.name.localeCompare(y.name)), [products.data, asked]);
  const chosen = all.filter((p) => pcsOf(p) > 0), short = chosen.filter((p) => canSend(p) < pcsOf(p));
  const changed = all.some((p) => pcsOf(p) !== (asked.get(p.id) ?? 0));
  const cols: PickCol[] = [
    { th: 'Asked', td: (p) => { const ask = asked.get(p.id) ?? 0; return ask ? <QtyCell p={p} q={ask} /> : <span className="code">not asked</span>; } },
    { th: 'Store can send', td: (p) => { const c = canSend(p); return <QtyCell p={p} q={c} cls={c < pcsOf(p) || c <= 0 ? 'bad' : ''} />; } },
    { th: `${shop} has`, td: (p) => { const v = at.get(p.id) ?? 0; return <QtyCell p={p} q={v} cls={v <= 0 ? 'bad' : v <= 5 ? 'warn' : 'ok'} />; } },
  ];
  const save = () => a.run(async () => {
    if (!chosen.length) throw new Error('Nothing to send. Reject the request instead');
    if (short.length) throw new Error('Not enough in the store: ' + short.map((p) => p.name).join(', '));
    if (changed && reason.trim().length < 4) throw new Error('You changed the request. Write a short reason, the shop admin will see it');
    const x = await rpc<{ delivery_no: string }>('approve_stock_request', { p_id: r.id, p_lines: chosen.map((p) => ({ product_id: p.id, qty: pcsOf(p) })), p_note: reason });
    await refresh('requests', 'deliveries', 'products', 'audit'); toast(`${r.no} approved: ${x.delivery_no} is on its way to ${shop}`); onClose();
  });
  return (
    <Modal title={`Request ${r.no} from ${shop}`} icon="truck" xl onClose={onClose} foot={<><button className="btn danger" onClick={onReject}><Icon n="x" /> Reject</button><span className="sp" /><button className="btn" onClick={onClose}>Close</button><button className="btn primary" id="reqapprove" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> {changed ? 'Approve with changes' : 'Approve'} and send</button></>}>
      <p>Asked by {r.created_by_name} on {dt(r.created_at)}.{r.note ? <> Note: <b>{r.note}</b>.</> : null} Change what you send, remove a line (0) or find another item to add, then approve: a delivery is made for {shop}.</p>
      <StockPicker all={all} base={(p) => asked.has(p.id)} qty={qty} codes={!!settings.data?.features?.barcode} cols={cols} qtyHead="Send" aria={(p) => `Quantity ${p.name}`}
        badge={(p) => (asked.has(p.id) ? null : <> <span className="chip">added</span></>)} warn={(p) => (canSend(p) < pcsOf(p) ? `More than the store can send (${Math.max(0, canSend(p))})` : null)}
        sideTitle="To send" sideNote={`To ${shop}`} />
      {changed ? <div className="field" style={{ marginTop: 12 }}><label>Reason for the change (the shop admin sees it)</label><input id="reqreason" className="input" maxLength={120} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Only one carton left in the store" /></div> : null}
      <div className={`note ${short.length ? 'warn' : ''}`} style={changed ? undefined : { marginTop: 12 }}><Icon n={short.length ? 'alert' : 'truck'} /><div>{chosen.length} item{chosen.length === 1 ? '' : 's'}, {sum(chosen, pcsOf)} units to send.{short.length ? <> <b>Not enough in the store:</b> {short.map((p) => p.name).join(', ')}.</> : null}</div></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

function ReasonModal({ title, text, button, fn, id, done, optional, onClose }: { title: string; text: string; button: string; fn: string; id: string; done: string; optional?: boolean; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction();
  const [r, setR] = useState('');
  const go = () => a.run(async () => { await rpc(fn, { p_id: id, p_reason: r }); await refresh('requests', 'audit'); toast(done, 'warn'); onClose(); });
  return (
    <Modal title={title} icon="x" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Back</button><button className="btn danger" id="reqreject" disabled={a.busy} onClick={() => void go()}><Icon n="x" /> {button}</button></>}>
      <p>{text}</p><div className="field"><label>Reason{optional ? ' (optional)' : ''}</label><input id="reqwhy" className="input" maxLength={120} value={r} onChange={(e) => setR(e.target.value)} autoFocus /></div><div className="lerr">{a.err}</div>
    </Modal>
  );
}
