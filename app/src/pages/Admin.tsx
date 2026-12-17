import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../lib/icons';
import { useAuth } from '../auth/AuthProvider';
import { useAudit, useCosts, useLedgers, usePasscodes, useProducts, useRefresh, useReport, useSettings, useShops, useStock, useUpkeep, useUsers } from '../data/queries';
import { invoke, rpc } from '../lib/supabase';
import { bookRate, dt, fCDF, fUSD, lockLabel, sum, today } from '../lib/format';
import { UPCATS } from '../lib/items';
import { Dual, Dual2, Empty, Head, HList, Kpi, Modal, Note, Tile, useAction, useToast } from '../components/ui';
import { R } from '../components/Layout';
import { QtyCell } from './Inventory';
import { stockValue } from '../lib/units';
import { DeliveryModal } from './Deliveries';
import { fPts, LoyaltyCardsModal } from '../components/Loyalty';
import type { Ledger, Product, Profile, Role, Shop } from '../lib/types';
import type { PasscodeKind, Upkeep } from '../data/queries';

export function AdminHome() {
  const nav = useNavigate();
  const products = useProducts(), costs = useCosts(true), settings = useSettings(), upkeep = useUpkeep(), stock = useStock(), shops = useShops();
  const rep = useReport(today(), today(), null);
  const [send, setSend] = useState<{ pid?: string; sid?: string } | null>(null);
  const rate = settings.data?.rate ?? 1, book = bookRate(settings.data), P = (products.data ?? []).filter((p) => p.active);
  const cost = new Map((costs.data ?? []).map((c) => [c.product_id, c.cost_usd]));
  const m = today().slice(0, 7), upM = sum((upkeep.data ?? []).filter((u) => u.date.startsWith(m)), (u) => u.amount_usd);
  // without a central store the stock figures are what the shops hold together
  const noStore = !!settings.data?.features?.no_warehouse;
  const inShops = new Map<string, number>();
  for (const r of stock.data ?? []) inShops.set(r.product_id, (inShops.get(r.product_id) ?? 0) + r.qty);
  const qtyOf = (p: Product) => (noStore ? inShops.get(p.id) ?? 0 : p.wh_qty);
  const low = noStore ? [] : P.filter((p) => p.wh_qty <= p.reorder);
  const byId = new Map(P.map((p) => [p.id, p]));
  const sl = (stock.data ?? []).filter((r) => r.qty <= 5 && byId.has(r.product_id)).sort((a, b) => a.qty - b.qty);
  return (
    <>
      <Head t="Admin dashboard" s={`Sales rate: 1 USD = ${fCDF(rate)} · Internal rate: 1 USD = ${fCDF(book)}`} />
      <div className="kpis">
        <Kpi i="box" l={noStore ? 'Shop stock at cost' : 'Store stock at cost'}><Dual usd={sum(P, (p) => (cost.get(p.id) ?? 0) * qtyOf(p))} rate={book} /></Kpi>
        <Kpi i="tag" l="Same stock at selling price">{(() => { const v = stockValue(P.map((p) => ({ p, qty: qtyOf(p) })), rate); return <Dual2 b={fUSD(v.usd)} s={fCDF(v.cdf)} />; })()}</Kpi>
        <Kpi i="wallet" l="Upkeep this month" tone="warn"><Dual usd={upM} rate={book} /></Kpi>
        <Kpi i="chart" l="All shops, sales today" tone="ok"><Dual2 b={fUSD(rep.data?.total_usd ?? 0)} s={`${fCDF(rep.data?.total ?? 0)} from ${rep.data?.n ?? 0} invoices`} /></Kpi>
      </div>
      <div className="tiles">
        <Tile i="plus" l="Add new item" onClick={() => nav('/inventory')} />{noStore ? null : <Tile i="truck" l="Send stock to shops" onClick={() => setSend({})} />}
        <Tile i="wallet" l="Accounts" onClick={() => nav('/accounts')} /><Tile i="store" l="Shop stock" onClick={() => nav('/shop-stock')} /><Tile i="chart" l="Sales report" onClick={() => nav('/reports')} /><Tile i="key" l="Create login" onClick={() => nav('/users')} />
      </div>
      <div className="cols">
        {noStore ? null : <div className="card p0"><div style={{ padding: '16px 16px 0' }}><h3><Icon n="alert" /> Low stock in the store</h3></div>{low.length ? <div className="tw"><table className="t"><thead><tr><th>Item</th><th className="r">In store</th><th className="r">Reorder at</th></tr></thead><tbody>{low.slice(0, 15).map((p) => <tr key={p.id}><td><b>{p.name}</b></td><td className="r"><QtyCell p={p} q={p.wh_qty} cls="bad" /></td><td className="r">{p.reorder}</td></tr>)}</tbody></table></div> : <Empty i="check" t="All items above reorder level" />}</div>}
        <div className="card p0"><div style={{ padding: '16px 16px 0' }}><h3><Icon n="store" /> Running low in the shops</h3></div>{sl.length ? <div className="tw"><table className="t"><tbody>{sl.slice(0, 12).map((x) => <tr key={x.shop_id + x.product_id}><td><b>{byId.get(x.product_id)!.name}</b><div className="code">{shops.data?.find((s) => s.id === x.shop_id)?.name}</div></td><td className="r"><span className={`chip ${x.qty > 0 ? 'warn' : 'bad'}`}>{x.qty > 0 ? x.qty + ' left' : x.qty < 0 ? Math.abs(x.qty) + ' sold on order' : 'None left'}</span></td><td><div className="act"><button title="Send to this shop" onClick={() => setSend({ pid: x.product_id, sid: x.shop_id })}><Icon n="truck" /></button></div></td></tr>)}</tbody></table></div> : <Empty i="check" t="Shop stock levels look good" />}</div>
      </div>
      {send ? <DeliveryModal d={null} pid={send.pid} sid={send.sid} onClose={() => setSend(null)} /> : null}
    </>
  );
}

type ExpenseForm = { d: string; c: string; desc: string; amt: string; cur: 'USD' | 'FC'; from: string };
/** The fields of an expense, the same when recording one and when correcting it. */
function ExpenseFields({ f, setF, rate, payFrom, cats }: { f: ExpenseForm; setF: (f: ExpenseForm) => void; rate: number; payFrom: Ledger[]; cats: string[] }) {
  return (<>
    <div className="frow"><div className="field"><label>Date</label><input type="date" className="input" value={f.d} max={today()} onChange={(e) => setF({ ...f, d: e.target.value })} /></div>
      <div className="field"><label>Type</label><select className="input" value={f.c} onChange={(e) => setF({ ...f, c: e.target.value })}>{cats.map((c) => <option key={c}>{c}</option>)}</select></div></div>
    <div className="field"><label>Description</label><input className="input" maxLength={80} value={f.desc} placeholder="e.g. Generator diesel, 200 L" onChange={(e) => setF({ ...f, desc: e.target.value })} /></div>
    <div className="frow"><div className="field"><label>Amount</label><div style={{ display: 'flex', gap: 6 }}><input type="number" min="0" step="0.01" className="input" value={f.amt} onChange={(e) => setF({ ...f, amt: e.target.value })} /><select className="input" style={{ width: 90 }} value={f.cur} onChange={(e) => setF({ ...f, cur: e.target.value as ExpenseForm['cur'] })}><option>USD</option><option value="FC">CDF</option></select></div>
      <span className="hint">{Number(f.amt) > 0 ? '= ' + (f.cur === 'USD' ? fCDF(Number(f.amt) * rate) : fUSD(Number(f.amt) / rate)) : ''}</span></div>
      <div className="field"><label>Paid from</label><select className="input" value={f.from} onChange={(e) => {
          // a shop's cash holds one currency: the expense is in it, and it comes off that shop's shift end report
          const l = payFrom.find((x) => x.id === e.target.value), code = l?.code ?? '';
          setF({ ...f, from: e.target.value, cur: code.startsWith('CASH_SHOP_USD:') ? 'USD' : code.startsWith('CASH_SHOP:') ? 'FC' : f.cur });
        }}><option value="">Cash – Head office</option>{payFrom.filter((l) => l.code !== 'CASH_HO').map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
        {(payFrom.find((x) => x.id === f.from)?.code ?? '').startsWith('CASH_SHOP') ? <span className="hint">Taken from the shop's cash: it comes off that shop's shift end report.</span> : null}</div></div>
  </>);
}

export function Upkeep() {
  const upkeep = useUpkeep(), settings = useSettings(), ledgers = useLedgers(), refresh = useRefresh(), toast = useToast(), a = useAction();
  const [f, setF] = useState<ExpenseForm>({ d: today(), c: UPCATS[0], desc: '', amt: '', cur: 'USD', from: '' }), [edit, setEdit] = useState<Upkeep | null>(null), [del, setDel] = useState<Upkeep | null>(null);
  const payFrom = (ledgers.data ?? []).filter((l) => l.active && (l.group_code === 'cash' || l.group_code === 'bank'));
  const rate = bookRate(settings.data), m = today().slice(0, 7), list = upkeep.data ?? [], month = list.filter((u) => u.date.startsWith(m));
  const cats = [...UPCATS, ...new Set(month.map((u) => u.category).filter((c) => !UPCATS.includes(c)))];
  const byCat = cats.map((c) => ({ name: c, val: sum(month.filter((u) => u.category === c), (u) => u.amount_usd) })).filter((x) => x.val > 0).map((x) => ({ ...x, txt: fUSD(x.val) }));
  const save = () => a.run(async () => { await rpc('add_upkeep', { p_date: f.d, p_category: f.c, p_desc: f.desc, p_amount: Number(f.amt), p_currency: f.cur, p_from: f.from || null }); await refresh('upkeep', 'audit'); setF({ ...f, desc: '', amt: '' }); toast('Expense saved and booked as a payment'); });
  return (
    <>
      <Head t="Store upkeep" s="Running costs: rent, fuel, wages, transport, paid in USD or Francs. Each one is booked in the accounts as a payment from the cash or bank you choose, and can be corrected or deleted afterwards." />
      <div className="kpis"><Kpi i="wallet" l="Total this month" tone="warn"><Dual usd={sum(month, (u) => u.amount_usd)} rate={rate} /></Kpi><Kpi i="receipt" l="Expenses recorded this month"><Dual2 b={month.length} s="entries" /></Kpi></div>
      <div className="cols"><div className="card"><h3><Icon n="plus" /> Record an expense</h3>
        <ExpenseFields f={f} setF={setF} rate={rate} payFrom={payFrom} cats={UPCATS} />
        <div className="lerr">{a.err}</div><button className="btn primary full" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> Save expense</button></div>
        <div className="card"><h3><Icon n="chart" /> This month by type</h3><HList arr={byCat} /></div></div>
      <div className="card p0"><div className="tw">{list.length ? <table className="t" id="upkeeplist"><thead><tr><th>Date</th><th>Type</th><th>Description</th><th>Amount</th><th>Recorded by</th><th /></tr></thead><tbody>{list.map((u) => <tr key={u.id}>
        <td className="nw">{u.date}</td><td><span className="chip">{u.category}</span></td><td>{u.description}</td>
        <td><Dual usd={u.amount_usd} rate={u.rate || rate} />{u.currency === 'FC' && u.amount ? <div className="code">paid {fCDF(u.amount)}</div> : null}</td>
        <td>{u.by_name}{u.edited_at ? <div className="code">corrected by {u.edited_by_name}, {dt(u.edited_at)}</div> : null}</td>
        <td><div className="act"><button title="Correct this expense" aria-label={`Correct the expense ${u.description}`} onClick={() => setEdit(u)}><Icon n="edit" /></button><button title="Delete this expense" aria-label={`Delete the expense ${u.description}`} onClick={() => setDel(u)}><Icon n="trash" /></button></div></td></tr>)}</tbody></table> : <Empty i="wallet" t="No expenses recorded yet" />}</div></div>
      {edit ? <UpkeepEditModal u={edit} payFrom={payFrom} rate={rate} onClose={() => setEdit(null)} /> : null}
      {del ? <UpkeepDeleteModal u={del} rate={rate} onClose={() => setDel(null)} /> : null}
    </>
  );
}

/** Deleting an expense, with a reason: it leaves the list and its payment voucher is cancelled, so the money is back
 *  in the cash or bank it was paid from. The voucher stays in Accounts as cancelled; the activity log keeps the rest. */
function UpkeepDeleteModal({ u, rate, onClose }: { u: Upkeep; rate: number; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction(), [why, setWhy] = useState('');
  const go = () => a.run(async () => {
    if (why.trim().length < 4) throw new Error('Write a short reason for deleting this expense');
    const r = await rpc<{ voucher: string | null; cancelled: boolean }>('delete_upkeep', { p_id: u.id, p_reason: why });
    await refresh('upkeep', 'audit'); toast(r.cancelled ? `Expense deleted; payment voucher ${r.voucher} cancelled` : 'Expense deleted', 'warn'); onClose();
  });
  return (
    <Modal title="Delete this expense?" icon="trash" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Keep it</button><button className="btn danger" id="upkdel" disabled={a.busy || why.trim().length < 4} onClick={() => void go()}><Icon n="trash" /> Delete expense</button></>}>
      <div className="tw" style={{ marginBottom: 12 }}><table className="t"><tbody>
        <tr><td>Date</td><td className="r">{u.date}</td></tr><tr><td>Type</td><td className="r"><span className="chip">{u.category}</span></td></tr>
        <tr><td>Description</td><td className="r">{u.description}</td></tr>
        <tr><td>Amount</td><td className="r"><b>{u.currency === 'FC' && u.amount ? fCDF(u.amount) : fUSD(u.amount_usd)}</b>{u.currency === 'FC' ? <div className="code">{fUSD(u.amount_usd)}</div> : <div className="code">{fCDF(u.amount_usd * (u.rate || rate))}</div>}</td></tr>
      </tbody></table></div>
      <Note warn i="alert">{u.voucher_id ? 'Its payment voucher is cancelled, so the money goes back into the cash or bank it was paid from. The voucher stays in Accounts as cancelled.' : 'No payment voucher was found for this old expense: it only leaves the list. If it was booked, cancel the payment under Accounts too.'} This cannot be undone; the activity log keeps what it was.</Note>
      <div className="field"><label htmlFor="upkwhy">Reason</label><input id="upkwhy" className="input" maxLength={100} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Entered twice" autoFocus /></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** Correcting an expense: the same record and the same payment voucher, with the new figures. */
function UpkeepEditModal({ u, payFrom, rate, onClose }: { u: Upkeep; payFrom: Ledger[]; rate: number; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction(), ledgers = useLedgers();
  const ho = (ledgers.data ?? []).find((l) => l.code === 'CASH_HO')?.id;
  const [f, setF] = useState<ExpenseForm>({ d: u.date, c: u.category, desc: u.description, amt: String(u.amount ?? u.amount_usd), cur: u.currency ?? 'USD', from: u.from_id && u.from_id !== ho ? u.from_id : '' });
  const cats = UPCATS.includes(u.category) ? UPCATS : [...UPCATS, u.category], locked = !u.voucher_id;
  const save = () => a.run(async () => {
    if (!(Number(f.amt) > 0)) throw new Error('Enter an amount above zero');
    await rpc('edit_upkeep', { p: { id: u.id, date: f.d, category: f.c, description: f.desc, amount: Number(f.amt), currency: f.cur, from_id: f.from || null } });
    await refresh('upkeep', 'audit'); toast('Expense corrected; its payment voucher follows'); onClose();
  });
  return (
    <Modal title="Correct an expense" icon="edit" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="upksave" disabled={a.busy || locked} onClick={() => void save()}><Icon n="check" /> Save changes</button></>}>
      {locked ? <Note warn i="alert">This expense was saved before expenses could be corrected, and its payment voucher was not found. Record it again, and cancel the old payment under Accounts if it was booked.</Note>
        : <Note i="receipt">Recorded by {u.by_name} on {dt(u.at)}. Saving corrects this record and its payment voucher in the accounts (same voucher number){u.rate ? `, at the rate it was booked at (1 USD = ${fCDF(u.rate)})` : ''}. The activity log keeps what it was before.</Note>}
      <ExpenseFields f={f} setF={setF} rate={u.rate || rate} payFrom={payFrom} cats={cats} />
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

const genPw = () => { const a = 'abcdefghjkmnpqrstuvwxyz', d = '23456789', r = (s: string) => s[crypto.getRandomValues(new Uint8Array(1))[0] % s.length]; let s = 'Qs'; for (let i = 0; i < 4; i++) s += r(a); for (let i = 0; i < 4; i++) s += r(d); return s + '!'; };
export function Users() {
  const { profile } = useAuth();
  const users = useUsers(true), shops = useShops(), refresh = useRefresh(), toast = useToast();
  const [open, setOpen] = useState<Profile | 'new' | null>(null), [reset, setReset] = useState<Profile | null>(null), [shown, setShown] = useState<{ u: string; p: string; name: string } | null>(null), [codes, setCodes] = useState<Profile | null>(null);
  const passcodes = usePasscodes(true);
  const toggle = async (u: Profile) => {
    try { await invoke('admin-users', { action: 'set_active', user_id: u.id, active: !u.active }); await refresh('users', 'audit'); toast(u.active ? 'Account disabled. They can no longer sign in.' : 'Account enabled', u.active ? 'warn' : 'ok'); }
    catch (e) { toast((e as Error).message, 'bad'); }
  };
  return (
    <>
      <Head t="Users and logins" s="Create logins for the store operator, shop admins and till operators, reset passwords or disable an account. Only the Admin can do this." a={<button className="btn primary" onClick={() => setOpen('new')}><Icon n="plus" /> Create login</button>} />
      <div className="card p0"><div className="tw"><table className="t"><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Workplace</th><th>Status</th><th /></tr></thead><tbody>
        {(users.data ?? []).map((u) => <tr key={u.id}><td><b>{u.name}</b></td><td>{u.username}</td><td><span className="chip">{R[u.role]}</span></td><td>{u.shop_id ? shops.data?.find((s) => s.id === u.shop_id)?.name : 'Central store'}</td>
          <td>{u.role === 'shopadmin' && (passcodes.data ?? []).filter((c) => c.user_id === u.id).length < 2 ? <><span className="chip warn" title="Without a passcode from you the Shop Admin cannot open the Invoices tab or print the shift end report">{(passcodes.data ?? []).some((c) => c.user_id === u.id) ? 'A passcode is missing' : 'No passcodes yet'}</span> </> : null}{u.active ? (u.must_change_password ? <span className="chip warn">Must choose a password</span> : <span className="chip ok">Active</span>) : <span className="chip bad">Disabled</span>}</td>
          <td><div className="act"><button title="Edit name, role or shop" onClick={() => setOpen(u)}><Icon n="edit" /></button><button title="Reset password" onClick={() => setReset(u)}><Icon n="key" /></button>{u.role === 'shopadmin' ? <button title="Passcodes: Invoices and shift end report" onClick={() => setCodes(u)}><Icon n="shield" /></button> : u.role === 'till' ? <button title="Passcode: discount on an invoice" onClick={() => setCodes(u)}><Icon n="shield" /></button> : null}{u.id !== profile!.id ? <button title={u.active ? 'Disable account' : 'Enable account'} onClick={() => void toggle(u)}><Icon n={u.active ? 'lock' : 'unlock'} /></button> : null}</div></td></tr>)}
      </tbody></table></div></div>
      <Note i="shield"><span>What each role can do. <b>Admin</b>: everything, including cost prices, selling prices and piece prices. <b>Warehouse Operator</b>: sees item names, units and quantities, receives goods from a chosen supplier, reviews the shops' stock requests (approve, edit or reject), receives returns from the shops, sees every shop's stock, sends and corrects deliveries, and reads the stock statements of the store and each shop; no cost prices per item and no price changes. <b>Shop Admin</b>: approves, rejects or edits the till operators' orders (approving takes the stock and completes the invoice the till printed; it prints again only if changed), takes the cash, sells directly, discount on an invoice, edits (quantities, units) or deletes an invoice with a reason, reprints, prints the stock count sheet, orders stock from the central store, receives deliveries, sends returns to the store, prints price tickets and reads the shop's reports; the Invoices tab and the shift end report each open with a passcode you give (the shield button on their row). <b>Till Operator</b> (a discount on an invoice only with the Till passcode you give, the shield button on their row): types the customer name, picks the items (pcs, half dozen, dozen, carton), sends the order for approval and prints its invoice for the customer, and prints price tickets; no cash, no invoice list and no reports.</span></Note>
      <Note><span>Passwords are stored only as secure hashes by Supabase Auth; nobody, not even the Admin, can read them. A new or reset login must choose its own password at first sign-in. The screen locks after 1 hour without activity.</span></Note>
      {open ? <UserModal u={open === 'new' ? null : open} onClose={() => setOpen(null)} onCreated={(x) => setShown(x)} /> : null}
      {codes ? <PasscodeModal u={codes} set={(passcodes.data ?? []).filter((c) => c.user_id === codes.id)} onClose={() => setCodes(null)} /> : null}
      {reset ? <ResetModal u={reset} onClose={() => setReset(null)} onDone={(p) => setShown({ u: reset.username, p, name: reset.name })} /> : null}
      {shown ? <Modal title="Give these details" icon="check" onClose={() => setShown(null)} foot={<button className="btn primary" onClick={() => setShown(null)}>Done</button>}><p>Give these details to <b>{shown.name}</b>. The password will not be shown again; they choose their own at first sign-in.</p><div className="card" style={{ fontSize: 18, margin: 0 }}><div>Username: <b>{shown.u}</b></div><div>Password: <b>{shown.p}</b></div></div></Modal> : null}
    </>
  );
}
function UserModal({ u, onClose, onCreated }: { u: Profile | null; onClose: () => void; onCreated: (x: { u: string; p: string; name: string }) => void }) {
  const shops = useShops(), refresh = useRefresh(), toast = useToast(), a = useAction();
  const [f, setF] = useState({ name: u?.name ?? '', username: u?.username ?? '', password: u ? '' : genPw(), role: (u?.role ?? 'till') as Role, shop: u?.shop_id ?? '' });
  const needShop = f.role === 'shopadmin' || f.role === 'till';
  const save = () => a.run(async () => {
    const shop_id = needShop ? f.shop || shops.data?.[0]?.id : null;
    if (u) { await invoke('admin-users', { action: 'update', user_id: u.id, name: f.name, role: f.role, shop_id }); await refresh('users', 'audit'); toast('Login updated'); onClose(); return; }
    await invoke('admin-users', { action: 'create', name: f.name, username: f.username, password: f.password, role: f.role, shop_id });
    await refresh('users', 'audit'); onClose(); onCreated({ u: f.username.trim().toLowerCase(), p: f.password, name: f.name });
  });
  return (
    <Modal title={u ? 'Edit login ' + u.username : 'Create login'} icon="key" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> {u ? 'Save' : 'Create login'}</button></>}>
      <div className="field"><label>Full name</label><input id="un" className="input" maxLength={50} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></div>
      {u ? null : <div className="frow"><div className="field"><label>Username</label><input id="uu" className="input" autoCapitalize="off" spellCheck={false} maxLength={30} placeholder="e.g. till.gombe2" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></div>
        <div className="field"><label>First password</label><div style={{ display: 'flex', gap: 8 }}><input id="up" className="input" maxLength={72} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /><button className="btn ghost" title="Make a password" onClick={() => setF({ ...f, password: genPw() })}><Icon n="refresh" /></button></div><span className="hint">10+ characters with letters and numbers. They change it at first sign-in.</span></div></div>}
      <div className="frow"><div className="field"><label>Role</label><select id="ur" className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}><option value="till">Till Operator</option><option value="shopadmin">Shop Admin</option><option value="whop">Warehouse Operator</option><option value="admin">Admin</option></select></div>
        {needShop ? <div className="field"><label>Shop</label><select id="us" className="input" value={f.shop || shops.data?.[0]?.id} onChange={(e) => setF({ ...f, shop: e.target.value })}>{(shops.data ?? []).filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div> : null}</div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}
/** The Admin gives a Shop Admin two passcodes (one opens their Invoices tab, the other prints the shift end report)
 *  and a till operator one: it unlocks the Discount button on their till, for one invoice per entry. */
function PasscodeModal({ u, set, onClose }: { u: Profile; set: { kind: PasscodeKind; set_at: string }[]; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction();
  const [v, setV] = useState<Record<PasscodeKind, string>>({ invoices: '', day_end: '', discount: '' });
  const till = u.role === 'till';
  const KINDS: readonly (readonly [PasscodeKind, string, string])[] = till
    ? [['discount', 'Till passcode', 'With the Till passcode switch on (Settings → Options → Selling): unlocks a discount on their till (one invoice per entry, 30% at most), and lets them remove an item, lower a quantity or clear a sale. It can be typed or scanned from a barcode.']]
    : [['invoices', 'Invoices passcode', 'Opens the Invoices tab: every invoice of the shop, to view, edit, delete or reprint.'], ['day_end', 'Shift end report passcode', 'Prints the shift end (day end) report, with every sale of the day.']];
  const gen = () => String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  const save = () => a.run(async () => {
    const todo = KINDS.filter(([k]) => v[k].trim());
    if (!todo.length) throw new Error('Type a passcode first');
    for (const [k, l] of todo) if (!/^\d{4,15}$/.test(v[k].trim())) throw new Error(`${l}: 4 to 15 digits`);
    for (const [k] of todo) await rpc('set_passcode', { p_user: u.id, p_kind: k, p_code: v[k].trim() });
    await refresh('passcodes', 'audit'); toast(`Passcode saved. Give it to ${u.name}.`); onClose();
  });
  const remove = (k: PasscodeKind) => a.run(async () => { await rpc('set_passcode', { p_user: u.id, p_kind: k, p_code: '' }); await refresh('passcodes', 'audit'); toast('Passcode removed. It stays locked until you set a new one.', 'warn'); });
  return (
    <Modal title={(till ? 'Till passcode for ' : 'Passcodes for ') + u.name} icon="shield" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Close</button><button className="btn primary" id="pcsave" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> {till ? 'Save passcode' : 'Save passcodes'}</button></>}>
      <p>{till ? <>Give this passcode to <b>{u.name}</b> ({u.username}). With the Till passcode switch on, without it the Discount button on their till stays locked and they cannot take anything off a sale.</> : <>Give these passcodes to <b>{u.name}</b> ({u.username}). Without a passcode the Invoices tab stays locked and the shift end report cannot be printed.</>} A passcode is not shown again: write it down, or set a new one at any time.</p>
      {KINDS.map(([k, l, h]) => { const cur = set.find((c) => c.kind === k); return <div className="field" key={k}><label htmlFor={'pc-' + k}>{l}</label>
        <div style={{ display: 'flex', gap: 8 }}><input id={'pc-' + k} className="input" inputMode="numeric" autoComplete="off" maxLength={15} placeholder={cur ? 'Type a new one to change it' : '4 to 15 digits'} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value.replace(/\D/g, '') })} />
          <button className="btn ghost" title="Make a passcode" onClick={() => setV({ ...v, [k]: gen() })}><Icon n="refresh" /></button>
          {cur ? <button className="btn ghost" title="Remove this passcode" disabled={a.busy} onClick={() => void remove(k)}><Icon n="trash" /></button> : null}</div>
        <span className="hint">{h} {cur ? <b>Set on {dt(cur.set_at)}.</b> : <b>Not set: locked.</b>}</span></div>; })}
      <Note i="shield">Five wrong tries block a passcode for 10 minutes; a new passcode from you lifts the block. Each use is in the activity log.</Note>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}
function ResetModal({ u, onClose, onDone }: { u: Profile; onClose: () => void; onDone: (p: string) => void }) {
  const refresh = useRefresh(), a = useAction();
  const [p, setP] = useState(genPw());
  const save = () => a.run(async () => { await invoke('admin-users', { action: 'reset_password', user_id: u.id, password: p }); await refresh('users', 'audit'); onClose(); onDone(p); });
  return (
    <Modal title="Reset password" icon="key" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> Reset password</button></>}>
      <p>New first password for <b>{u.name}</b> ({u.username}). They choose their own at the next sign-in.</p>
      <div className="field"><label>New password</label><div style={{ display: 'flex', gap: 8 }}><input className="input" value={p} maxLength={72} onChange={(e) => setP(e.target.value)} /><button className="btn ghost" onClick={() => setP(genPw())}><Icon n="refresh" /></button></div></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** Changes a shop's name and address. The 3-letter code stays: invoice numbers and the books use it. */
function ShopEdit({ shop, onClose }: { shop: Shop; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction();
  const [f, setF] = useState({ name: shop.name, address: shop.address });
  const save = () => a.run(async () => {
    await rpc('save_shop', { p: { id: shop.id, name: f.name.trim(), address: f.address.trim() } });
    await refresh('shops', 'audit'); toast('Shop details saved'); onClose();
  });
  return (
    <Modal title={'Edit shop ' + shop.code} icon="store" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="shopsave" disabled={a.busy || f.name.trim().length < 2} onClick={() => void save()}><Icon n="check" /> Save</button></>}>
      <div className="frow"><div className="field"><label htmlFor="es-name">Shop name</label><input id="es-name" className="input" maxLength={40} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></div>
        <div className="field"><label>Short code</label><input className="input" value={shop.code} disabled /><span className="hint">The code can't change: invoice numbers use it.</span></div></div>
      <div className="field"><label htmlFor="es-addr">Address</label><input id="es-addr" className="input" maxLength={80} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /><span className="hint">Printed on this shop's invoices and delivery notes from now on. Past invoices don't change.</span></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** The till switches, by key: what each one does. */
const SWITCHES: Record<string, string> = {
  customer_optional: 'The customer name is optional: walk-in customers are sold to without typing a name',
  till_sells: 'Till operators sell directly: they take the cash and print the invoice without the shop admin approving the order (with the Till passcode switch on, a discount only with the Till passcode you give them under Users)',
  barcode: 'Barcode scanning: items have barcodes (several per item if needed), and scanning any of them at the till adds 1 pc to the sale',
  cash_change: 'Enter the cash received: the till shows the change to give and prints the cash received and the change on the receipt',
  usd_pay: 'Accept payment in USD (and CDF): the cashier enters the dollars and Francs received, the dollars counted at the internal rate; change is in CDF, or whole dollars plus CDF',
  till_passcode: 'Till passcode for till operators, the one you give each of them under Users (the shield on their row). They can type it or scan it from a barcode; each use is in the activity log',
  till_stock: 'Till operators see the stock: how many of each item the shop has, on the items at the till and in Price check. Off: they see only the item names and prices, nothing about stock. Shop Admins always see it',
  till_tickets: 'Till operators print price tickets for the shelves, with the Tickets button at the till. Off: only Shop Admins print them',
  loyalty: 'Loyalty cards: in the payment window at the till, Rewards (or the F5 key) finds a customer\'s card by its number (1 to 15 digits) or makes a new one. Cash sales with a card earn points, and points on the card pay part of a sale',
  one_copy: 'Print one copy of each invoice: the customer copy only, at every till. Off: two copies, one for the customer and one for the shop',
  vendeurs: 'Vendeurs (goods on credit): the shop admin keeps vendeurs with a credit period and a credit limit, gives them goods on credit at the till, takes their payments, gives promo items from the stock (not invoiced) and keeps or settles the monthly promo report',
  cash_promo: 'Promo items on cash sales: the shop admin gives items free with a cash sale (not on the invoice, taken from the stock). They add up in the monthly promo report, split between cash and credit sales',
  money_exchange: 'Money exchange at the counter: the shop admin buys dollars from people and sells dollars to them out of the shop\'s cash, at the buying and selling rates below; the shift end report shows the dollars and Francs exchanged',
  stock_only: 'Sell only what is in stock: the till and credit sales to vendeurs stop at the quantity the shop holds, and an item with none left cannot be sold. Off: items with no stock can still be sold, on order',
  credit_edit: 'Edit credit sales from Vendeurs: the Shop Admin can correct a sale to a vendeur (lower or raise a quantity, remove a line) under Vendeurs → Credit sale invoices. Off: credit sales cannot be edited, only deleted',
  bill_on_receive: 'Enter the bill when goods are received: after the Admin receives goods from a supplier, the window to enter the supplier\'s bill opens at once (it can still be closed and entered later under Accounts → Bills)',
  price_on_receive: 'Update selling prices when goods are received: the Admin\'s Receive goods window has a "New price per pc" column, and a price typed there becomes the item\'s selling price per pc in Inventory when the goods are saved. An empty box keeps the price; the cost is not changed',
  shop_transfers: 'Transfers between shops: a Shop Admin making a return can send the goods to another shop instead (numbered TRF-0001). They leave the shop at once and go into the other shop\'s stock when its Shop Admin accepts them; rejected, they go back. You see every transfer under Returns',
  no_warehouse: 'No central store: the business keeps no warehouse. Goods received from a supplier go straight into a shop you choose, and the tabs that move stock between the store and the shops (Deliveries, Stock requests, Returns to the store) are hidden',
};
/** The groups the switches are shown in on the Settings page. */
const OPTION_GROUPS: { id: string; title: string; sub: string; icon: string; keys: string[]; note?: string }[] = [
  { id: 'selling', title: 'Selling', sub: 'Customer name, who sells, vendeurs, promo items', icon: 'users', keys: ['customer_optional', 'till_sells', 'till_passcode', 'till_stock', 'till_tickets', 'stock_only', 'vendeurs', 'credit_edit', 'cash_promo'] },
  { id: 'scanning', title: 'Barcodes', sub: 'Scanning items at the till', icon: 'search', keys: ['barcode'],
    note: 'A USB barcode scanner works like a keyboard: scan into the till search box. Barcodes are entered in the item form or in the Excel import.' },
  { id: 'payment', title: 'Payment', sub: 'Cash received, US dollars, money exchange', icon: 'cash', keys: ['cash_change', 'usd_pay', 'money_exchange'] },
  { id: 'loyalty', title: 'Loyalty', sub: 'Loyalty cards and points', icon: 'gift', keys: ['loyalty'] },
  { id: 'printing', title: 'Printing', sub: 'Invoice copies', icon: 'printer', keys: ['one_copy'] },
  { id: 'stock', title: 'Stock', sub: 'Where goods arrive, transfers, bills', icon: 'warehouse', keys: ['no_warehouse', 'shop_transfers', 'bill_on_receive', 'price_on_receive'],
    note: 'Turn this on only if the business has no central store. What is already in the store stays there; Shop stock and the stock count sheet still show it.' },
  { id: 'security', title: 'Screen lock', sub: 'Lock the screen when nobody uses it', icon: 'lock', keys: ['lock_minutes'] },
];
/** the screen lock times to choose from (minutes; 0 = never). The database accepts only these. */
const LOCK_TIMES = [15, 30, 60, 120, 240, 0];

export function SettingsPage() {
  const settings = useSettings(), shops = useShops(), refresh = useRefresh(), toast = useToast(), a = useAction(), b = useAction();
  const s = settings.data;
  const [f, setF] = useState<Record<string, string> | null>(null);
  // which option groups are open: all closed at first, so the page is short
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const v = f ?? (s ? { rate: String(s.rate), book_rate: String(bookRate(s)), vat: String(s.vat), customer_optional: s.features?.customer_optional ? '1' : '', barcode: s.features?.barcode ? '1' : '', till_sells: s.features?.till_sells ? '1' : '', till_passcode: s.features?.till_passcode ? '1' : '', till_passcode_disc: s.features?.till_passcode_disc ? '1' : '', cash_change: s.features?.cash_change ? '1' : '', usd_pay: s.features?.usd_pay ? '1' : '', one_copy: s.features?.one_copy ? '1' : '', no_warehouse: s.features?.no_warehouse ? '1' : '', vendeurs: s.features?.vendeurs ? '1' : '', money_exchange: s.features?.money_exchange ? '1' : '', stock_only: s.features?.stock_only ? '1' : '', bill_on_receive: s.features?.bill_on_receive ? '1' : '', price_on_receive: s.features?.price_on_receive ? '1' : '', shop_transfers: s.features?.shop_transfers ? '1' : '', till_stock: s.features?.till_stock ? '1' : '', till_tickets: s.features?.till_tickets ? '1' : '', credit_edit: s.features?.credit_edit ? '1' : '', cash_promo: s.features?.cash_promo ? '1' : '', fx_buy_rate: String(s.fx_buy_rate || bookRate(s)), fx_sell_rate: String(s.fx_sell_rate || bookRate(s)), lock_minutes: String(s.lock_minutes ?? 60), loyalty: s.features?.loyalty ? '1' : '', point_value: String(s.point_value ?? 10), point_earn_cdf: String(s.point_earn_cdf ?? 1000), ...Object.fromEntries(['name', 'phone', 'address', 'email', 'rccm', 'idnat', 'nif', 'footer'].map((k) => [k, String((s.company as Record<string, string>)[k] ?? '')])) } : null);
  const [shop, setShop] = useState({ name: '', code: '', address: '' });
  const [edit, setEdit] = useState<Shop | null>(null), [cards, setCards] = useState(false);
  if (!v) return <Empty i="refresh" t="Loading" tall />;
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...v, [k]: e.target.value });
  const fld = (k: string, l: string, max = 80) => <div className="field"><label htmlFor={'s-' + k}>{l}</label><input id={'s-' + k} className="input" maxLength={max} value={v[k]} onChange={set(k)} />{k === 'footer' ? <span className="hint">{String(v[k] ?? '').length} of {max} characters. Printed at the bottom of every invoice; tills take it within a minute or two.</span> : null}</div>;
  const sw = (k: string, l: string) => <label className="switch"><input type="checkbox" id={'s-' + k} checked={!!v[k]} onChange={(e) => setF({ ...v, [k]: e.target.checked ? '1' : '' })} /><span>{l}</span></label>;
  // the Till passcode: off, for discounts only, or for discounts and taking anything off a sale
  const tmode = !v.till_passcode ? 'off' : v.till_passcode_disc ? 'disc' : 'all';
  const tpass = () => <div id="s-tpass" style={{ margin: '4px 0 12px' }}><div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>{SWITCHES.till_passcode}</div>
    <div className="seg" role="radiogroup" style={{ flexWrap: 'wrap' }}>{([['off', 'Off'], ['disc', 'Discounts only'], ['all', 'Discounts and taking items off']] as const).map(([m, l]) =>
      <button key={m} type="button" role="radio" aria-checked={tmode === m} id={'s-tpass-' + m} className={tmode === m ? 'on' : ''} onClick={() => setF({ ...v, till_passcode: m === 'off' ? '' : '1', till_passcode_disc: m === 'disc' ? '1' : '' })}>{l}</button>)}</div>
    <div className="hint" style={{ marginTop: 6 }}>{tmode === 'off' ? 'Till operators give discounts and take items off freely.' : tmode === 'disc' ? 'A discount needs the Till passcode. Removing an item, lowering a quantity, clearing a sale or deleting a parked sale are free.' : 'A discount, removing an item, lowering a quantity, clearing a sale or deleting a parked sale need the Till passcode.'}</div></div>;
  // the screen lock: after how long without activity a signed-in screen locks, or never
  const lm = Number(v.lock_minutes);
  const lockSel = () => <div id="s-lock" style={{ margin: '4px 0 12px' }}><div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>Lock the screen after this long without activity. Whoever was signed in unlocks it with their own password (or signs out)</div>
    <div className="seg" role="radiogroup" style={{ flexWrap: 'wrap' }}>{LOCK_TIMES.map((m) =>
      <button key={m} type="button" role="radio" aria-checked={lm === m} id={'s-lock-' + m} className={lm === m ? 'on' : ''} onClick={() => setF({ ...v, lock_minutes: String(m) })}>{m ? lockLabel(m) : 'Never'}</button>)}</div>
    <div className="hint" style={{ marginTop: 6 }}>{lm ? `Every till and computer locks after ${lockLabel(lm)} without a click, key or touch.` : 'The screen never locks: anyone at an unattended till or computer can use the login that is signed in there. Sign out when leaving.'} A till or computer that is already open takes the change when the app is reloaded or opened again.</div></div>;
  // loyalty: what 1 point is worth now (as saved) and what earns one, with an example
  const pvNow = Number(s?.point_value ?? 10), peNow = Number(s?.point_earn_cdf ?? 1000), pvNew = Number(v.point_value) || 0, peNew = Number(v.point_earn_cdf) || 0;
  const loyaltyBox = () => <div id="s-loyaltybox" style={{ margin: '6px 0 4px 34px' }}>
    <div className="frow">
      <div className="field"><label htmlFor="s-pv">Point value: 1 point is worth (CDF)</label><input id="s-pv" type="number" min="0.01" step="any" className="input" value={v.point_value} onChange={set('point_value')} />
        <span className="hint">Current value: <b id="s-pvnow">1 point = {fCDF(pvNow)}</b>. Points used at the till come off the sale at this value.</span></div>
      <div className="field"><label htmlFor="s-pe">Points earned: 1 point for every (CDF spent)</label><input id="s-pe" type="number" min="1" step="1" className="input" value={v.point_earn_cdf} onChange={set('point_earn_cdf')} />
        <span className="hint">Now 1 point for every {fCDF(peNow)} paid.</span></div></div>
    {pvNew > 0 && peNew >= 1 ? <div className="hint">For example, a sale of {fCDF(25000)} earns {fPts(Math.floor((25000 * 100) / peNew) / 100)} points, worth {fCDF(Math.round((Math.floor((25000 * 100) / peNew) / 100) * pvNew))} on a later sale.</div> : null}
    <button type="button" id="s-cards" className="btn sm" style={{ marginTop: 8 }} onClick={() => setCards(true)}><Icon n="gift" /> Loyalty cards</button></div>;
  const save = () => a.run(async () => {
    await rpc('save_settings', { p: { rate: Number(v.rate), book_rate: Number(v.book_rate), vat: Number(v.vat), features: { customer_optional: !!v.customer_optional, barcode: !!v.barcode, till_sells: !!v.till_sells, till_passcode: !!v.till_passcode, till_passcode_disc: !!v.till_passcode && !!v.till_passcode_disc, cash_change: !!v.cash_change, usd_pay: !!v.usd_pay, one_copy: !!v.one_copy, no_warehouse: !!v.no_warehouse, vendeurs: !!v.vendeurs, money_exchange: !!v.money_exchange, cash_promo: !!v.cash_promo, stock_only: !!v.stock_only, bill_on_receive: !!v.bill_on_receive, price_on_receive: !!v.price_on_receive, shop_transfers: !!v.shop_transfers, till_stock: !!v.till_stock, till_tickets: !!v.till_tickets, loyalty: !!v.loyalty, credit_edit: !!v.credit_edit }, fx_buy_rate: Number(v.fx_buy_rate) || null, fx_sell_rate: Number(v.fx_sell_rate) || null, lock_minutes: Number(v.lock_minutes), point_value: Number(v.point_value), point_earn_cdf: Number(v.point_earn_cdf), company: { name: v.name, phone: v.phone, address: v.address, email: v.email, rccm: v.rccm, idnat: v.idnat, nif: v.nif, footer: v.footer } } });
    await refresh('settings', 'audit'); setF(null); toast('Settings saved');
  });
  const addShop = () => b.run(async () => { await rpc('save_shop', { p: shop }); await refresh('shops', 'stock', 'audit'); setShop({ name: '', code: '', address: '' }); toast('Shop added'); });
  return (
    <>
      <Head t="Settings" s="Company details appear on every customer invoice. The sales rate sets every shop price in Francs; the internal rate is for suppliers, expenses and cash moves." />
      <div className="cols"><div className="card"><h3><Icon n="exchange" /> Currency and tax</h3>
        <div className="frow"><div className="field"><label htmlFor="srate">Sales rate (taux de vente): 1 USD in CDF</label><input id="srate" type="number" min="1" className="input" value={v.rate} onChange={set('rate')} /><span className="hint">Items, tickets, tills and invoices</span></div>
          <div className="field"><label htmlFor="sbook">Internal rate (taux interne): 1 USD in CDF</label><input id="sbook" type="number" min="1" className="input" value={v.book_rate} onChange={set('book_rate')} /><span className="hint">Suppliers, expenses, cash taken from the shops, <b>and what a dollar is worth at the till</b>: set it to what you give for a dollar over the counter. Below the sales rate, the customer pays the difference in Francs.</span></div></div>
        <div className="frow"><div className="field"><label>VAT (TVA) %</label><input type="number" min="0" max="30" className="input" value={v.vat} onChange={set('vat')} /></div></div>
        <Note>Shop price = selling price in USD × sales rate, to the nearest 10 CDF and then up to the next 50 CDF (3,000 stays 3,000, 4,220 → 4,250, 4,260 → 4,300). Changing the sales rate reprices every shop at once; past invoices keep the rate of their sale. Supplier bills, payments, expenses and vouchers in Francs use the internal rate unless you type another rate on the entry. The till also values a customer's dollars at the internal rate: set it below the sales rate and the till asks for the difference in Francs, which shows on the shift end report as Francs collected.</Note></div>
        <div className="card"><h3><Icon n="store" /> Shops</h3><table className="t"><tbody>{(shops.data ?? []).map((x) => <tr key={x.id}><td><b>{x.name}</b><div className="code">{x.code}, {x.address}</div></td><td className="nw" style={{ width: 1 }}><button className="btn sm" onClick={() => setEdit(x)} aria-label={`Edit ${x.name}`}><Icon n="edit" /> Edit</button></td></tr>)}</tbody></table>
          <div className="frow" style={{ marginTop: 12 }}><div className="field"><label>New shop name</label><input className="input" maxLength={40} value={shop.name} onChange={(e) => setShop({ ...shop, name: e.target.value })} /></div><div className="field"><label>Short code (3 letters)</label><input className="input" maxLength={3} style={{ textTransform: 'uppercase' }} value={shop.code} onChange={(e) => setShop({ ...shop, code: e.target.value.toUpperCase() })} /></div></div>
          <div className="field"><label>Address</label><input className="input" maxLength={80} value={shop.address} onChange={(e) => setShop({ ...shop, address: e.target.value })} /></div><div className="lerr">{b.err}</div><button className="btn ghost full" disabled={b.busy} onClick={() => void addShop()}><Icon n="plus" /> Add shop</button></div></div>
      {edit ? <ShopEdit shop={edit} onClose={() => setEdit(null)} /> : null}
      {cards ? <LoyaltyCardsModal onClose={() => setCards(false)} /> : null}
      <div className="card" id="tillopts"><h3><Icon n="cart" /> Options</h3>
        {/* the switches in groups that open and close; each group shows how many of its switches are on */}
        {OPTION_GROUPS.map((g) => { const on = g.keys.filter((k) => (k === 'lock_minutes' ? v[k] !== '0' : !!v[k])).length; return (
          <details key={g.id} className="optgroup" id={'og-' + g.id} open={!!openGroups[g.id]} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; setOpenGroups((x) => ({ ...x, [g.id]: o })); }}>
            <summary><Icon n={g.icon} /><span className="ogt">{g.title}<small>{g.sub}</small></span><span className={`chip ${on ? 'ok' : ''}`}>{g.id === 'security' ? (lm ? lockLabel(lm) : 'Never') : `${on} of ${g.keys.length} on`}</span></summary>
            <div className="ogb">{g.keys.map((k) => <div key={k}>{k === 'till_passcode' ? tpass() : k === 'lock_minutes' ? lockSel() : sw(k, SWITCHES[k])}{k === 'money_exchange' && v.money_exchange ? <div className="frow" id="fxrates" style={{ margin: '6px 0 4px 34px' }}>
              <div className="field"><label htmlFor="s-fxbuy">Buying rate: the shop pays, for 1 USD</label><input id="s-fxbuy" type="number" min="1" className="input" value={v.fx_buy_rate} onChange={set('fx_buy_rate')} /><span className="hint">Customer gives dollars, gets Francs</span></div>
              <div className="field"><label htmlFor="s-fxsell">Selling rate: the shop asks, for 1 USD</label><input id="s-fxsell" type="number" min="1" className="input" value={v.fx_sell_rate} onChange={set('fx_sell_rate')} /><span className="hint">Customer gives Francs, gets dollars. Not below the buying rate</span></div></div> : null}{k === 'loyalty' && v.loyalty ? loyaltyBox() : null}</div>)}{g.note ? <Note>{g.note}</Note> : null}</div>
          </details>); })}
        <Note>Changes are saved with the Save settings button below.</Note></div>
      <div className="card"><h3><Icon n="receipt" /> Company details on invoices</h3>
        <div className="frow">{fld('name', 'Company name')}{fld('phone', 'Phone')}</div><div className="frow">{fld('address', 'Head office address')}{fld('email', 'Email')}</div>
        <div className="frow">{fld('rccm', 'RCCM number')}{fld('idnat', 'ID NAT')}</div><div className="frow">{fld('nif', 'NIF (tax number)')}{fld('footer', 'Message at the bottom of invoices', 100)}</div>
        <div className="lerr">{a.err}</div><button className="btn primary" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> Save settings</button></div>
    </>
  );
}

export function Activity() {
  const audit = useAudit();
  const list = useMemo(() => audit.data ?? [], [audit.data]);
  return (
    <>
      <Head t="Activity log" s="Every sign-in step, price change, delivery, sale, invoice edit, reprint and login change." />
      <div className="card p0"><div className="tw">{list.length ? <table className="t"><thead><tr><th>When</th><th>User</th><th>What happened</th></tr></thead><tbody>{list.map((x) => <tr key={x.id}><td style={{ whiteSpace: 'nowrap' }}>{dt(x.at)}</td><td>{x.username}</td><td>{/Disabled|denied/.test(x.action) ? <span className="chip bad">{x.action}</span> : x.action}</td></tr>)}</tbody></table> : <Empty i="shield" t={audit.isLoading ? 'Loading' : 'Nothing recorded yet'} />}</div></div>
    </>
  );
}
