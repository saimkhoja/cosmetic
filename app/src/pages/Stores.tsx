// Goods in from suppliers, returns from the shops to the central store, and the stock and
// shop statements the warehouse can read.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../lib/icons';
import { useAuth } from '../auth/AuthProvider';
import { useCategories, useCosts, useGrns, useLedgers, useProducts, useRefresh, useReturns, useSettings, useShops, useStock, useSupplierReturns, useSupplierReturnValues, useSuppliers } from '../data/queries';

/** With no central store, goods from a supplier go straight into a shop. */
export const useNoStore = () => !!useSettings().data?.features?.no_warehouse;
import { rpc, supabase } from '../lib/supabase';
import { countOf, ctnTxt, goodsValue } from '../lib/units';
import { dt, fCDF, fUSD, ld, sum, today } from '../lib/format';
import { printHTML, supplierReturnNoteHTML } from '../lib/print';
import { Empty, Head, Modal, Note, useAction, useToast } from '../components/ui';
import { RejectTransfer, useAcceptTransfer } from '../components/StockArrivals';
import { barcodesOf } from '../lib/items';
import { anyQty, clearDraft, hasDraft, loadDraft, saveDraft } from '../lib/draft';
import { blankLine, entryBad, entryItem, entryPcs, per, q3, StockPicker, type Line } from '../components/StockPicker';
import { QtyCell } from './Inventory';
import { BillModal, StatementView, usePayables } from './Accounts';
import type { Grn, Product, ShopReturn, SupplierReturn } from '../lib/types';

export { per, type Line };
/** Quantity entry by carton or pcs, shared by goods in and returns. With `dec` (goods in) a quantity can have decimals:
 *  kg, pcs counted by weight, and cartons that make whole pcs (any other carton entry is `bad` and cannot be saved). */
export function useQtyLines(init: Record<string, Line> = {}, dec = false) {
  const [lines, setLines] = useState<Record<string, Line>>(init);
  // an item can have more entries ("<id>" and "<id>#<n>", the picker's `repeat`): its quantity is all of them together
  const byItem = useMemo(() => { const m = new Map<string, Line[]>(); for (const [k, l] of Object.entries(lines)) { const id = entryItem(k); m.set(id, [...(m.get(id) ?? []), l]); } return m; }, [lines]);
  const pcsOf = (p: Product) => q3((byItem.get(p.id) ?? []).reduce((s, l) => s + entryPcs(p, l, dec), 0));
  /** an entry of the item in cartons that is not whole pcs (goods in) */
  const bad = (p: Product) => dec && (byItem.get(p.id) ?? []).some((l) => entryBad(p, l));
  /** every entry of the item with a quantity is in cartons (its unit price is then per carton) */
  const inCartons = (p: Product) => { const ls = (byItem.get(p.id) ?? []).filter((l) => entryPcs(p, l, dec) > 0); return per(p) > 1 && ls.length > 0 && ls.every((l) => l.u === 'ctn'); };
  const setLine = (p: Product, patch: Partial<Line>, key = p.id) => setLines((x) => ({ ...x, [key]: { ...(x[key] ?? blankLine(p)), ...patch } }));
  const cell = (p: Product) => { const l = lines[p.id] ?? blankLine(p); return (
    <div style={{ display: 'flex', gap: 6 }}><input className="input" type="number" min="0" inputMode="numeric" placeholder="0" value={l.n} style={{ minHeight: 42, width: 84 }} onChange={(e) => setLine(p, { n: e.target.value })} aria-label={`Quantity ${p.name}`} />
      {per(p) ? <select className="input" style={{ minHeight: 42, width: 'auto', padding: '0 8px' }} value={l.u} onChange={(e) => setLine(p, { u: e.target.value as Line['u'] })}><option value="ctn">ctn</option><option value="pcs">pcs</option></select> : <span className="code" style={{ alignSelf: 'center' }}>{p.stock_unit}</span>}</div>); };
  return { pcsOf, cell, setLine, lines, inCartons, bad, dec };
}

/** A new selling price per pc must be within this share of the cost per pc, above or below it (10%: a cost of $0.17
 *  takes $0.16 to $0.18). Outside it the box turns red, Enter stays in it and the goods cannot be saved. */
export const SELL_RANGE = 0.1;
/** The selling prices allowed for a cost per pc: [lowest, highest], and the same in whole cents when there are any. */
export function sellRange(costPc: number) {
  const lo = costPc * (1 - SELL_RANGE), hi = costPc * (1 + SELL_RANGE);
  const clo = Math.ceil(Math.round(lo * 1e6) / 1e4) / 100, chi = Math.floor(Math.round(hi * 1e6) / 1e4) / 100;
  return { lo, hi, txt: clo <= chi ? `$${clo.toFixed(2)} to $${chi.toFixed(2)}` : `$${lo.toFixed(4)} to $${hi.toFixed(4)}` };
}
/** A selling price outside the range (compared to the millionth, so the ends count: 10% of 0.17 is not cut by float noise). */
export const sellOut = (val: number, costPc: number) => { const r = sellRange(costPc), v = Math.round(val * 1e6); return v < Math.round(r.lo * 1e6) || v > Math.round(r.hi * 1e6); };

/** What is being entered in Receive goods, kept on the device until it is saved or the window is closed. */
type GoodsDraft = { sup: string; ref: string; note: string; shop: string; lines: Record<string, Line>; promo: Record<string, Line>; price: Record<string, string>; sell: Record<string, string> };
/** Receive goods. What is entered survives a page refresh or the screen lock: it comes back when the window opens again
 *  (the Goods in page opens it by itself), until the goods are saved or the window is closed. */
export function ReceiveGoodsModal({ pid, onClose }: { pid?: string; onClose: () => void }) {
  const uid = useAuth().profile?.id, [n, setN] = useState(0), [draft] = useState(() => loadDraft<GoodsDraft>('goods-in', uid));
  return <ReceiveGoodsForm key={n} pid={pid} uid={uid} draft={n ? null : draft} onRestart={() => { clearDraft('goods-in', uid); setN((x) => x + 1); }}
    onClose={() => { clearDraft('goods-in', uid); onClose(); }} />;
}

function ReceiveGoodsForm({ pid, uid, draft, onRestart, onClose }: { pid?: string; uid?: string; draft: { at: number; v: GoodsDraft } | null; onRestart: () => void; onClose: () => void }) {
  const dv = draft?.v, done = useRef(false);
  const products = useProducts(), suppliers = useSuppliers(), settings = useSettings(), refresh = useRefresh(), toast = useToast(), a = useAction();
  // with no central store the goods go into a shop, chosen here; with one shop it is chosen already
  const noStore = useNoStore(), shops = useShops(), stock = useStock();
  const open = useMemo(() => (shops.data ?? []).filter((x) => x.active), [shops.data]);
  const [shop, setShop] = useState(dv?.shop ?? '');
  const sid = noStore ? (shop || (open.length === 1 ? open[0].id : '')) : '';
  const inShop = useMemo(() => new Map((stock.data ?? []).filter((r) => r.shop_id === sid).map((r) => [r.product_id, r.qty])), [stock.data, sid]);
  const [sup, setSup] = useState(dv?.sup ?? ''), [ref, setRef] = useState(dv?.ref ?? ''), [note, setNote] = useState(dv?.note ?? '');
  const qty = useQtyLines(dv?.lines ?? {}, true), { pcsOf } = qty;
  // promo items: free goods from the supplier, added to the stock with the rest but not on the bill. "Add promo items"
  // switches the list to them (their own quantities); "Done" goes back to the goods on the bill.
  const promoQty = useQtyLines(dv?.promo ?? {}, true), [promoMode, setPromoMode] = useState(false);
  // the Admin, with "Enter the bill when goods are received" on: the bill window opens once the goods are in
  const { profile } = useAuth(), billNow = profile?.role === 'admin' && !!settings.data?.features?.bill_on_receive, [billFor, setBillFor] = useState<Grn | null>(null);
  const s = suppliers.data?.find((x) => x.id === sup), theirs = useMemo(() => new Set((s?.supplier_items ?? []).map((i) => i.product_id)), [s]);
  // the supplier's items first, then by name: the order stays put while quantities are typed (sorted once, not per key)
  const all = useMemo(() => (products.data ?? []).filter((p) => p.active).sort((x, y) => Number(theirs.has(y.id)) - Number(theirs.has(x.id)) || x.name.localeCompare(y.name)), [products.data, theirs]);
  const chosen = all.filter((p) => pcsOf(p) > 0), units = q3(sum(chosen, pcsOf));
  const promoChosen = all.filter((p) => promoQty.pcsOf(p) > 0), promoUnits = q3(sum(promoChosen, promoQty.pcsOf));
  // cartons with decimals that are not whole pcs: in red, and the goods cannot be saved until they are
  const ctnBad = all.filter((p) => qty.bad(p) || promoQty.bad(p));
  const promoTxt = promoUnits ? ` + ${promoUnits} promo units (not billed)` : '';
  // with "Enter the bill when goods are received" on, the Admin types the supplier's unit price (USD, per carton or pc as
  // received) on each line: the amount is the price × the quantity, and the bill for the total is entered with the goods.
  // No prices typed: the bill window opens after the goods are in, as before. With the switch off: no prices here.
  const isAdmin = billNow, costs = useCosts(isAdmin || (profile?.role === 'admin' && !!settings.data?.features?.price_on_receive)), [price, setPrice] = useState<Record<string, string>>(dv?.price ?? {});
  const costOf = useMemo(() => new Map((costs.data ?? []).map((c) => [c.product_id, Number(c.cost_usd) || 0])), [costs.data]);
  // how many units the unit price is for: cartons when every entry of the item is in cartons, else pcs
  const ctnLine = (p: Product) => qty.inCartons(p), nOf = (p: Product) => (ctnLine(p) ? pcsOf(p) / per(p) : pcsOf(p));
  const unitCost = (p: Product) => (costOf.get(p.id) ?? 0) * (ctnLine(p) ? per(p) : 1);
  // an empty box is the item's cost price now (shown in it): it is on the bill and its total unless another price is typed
  const up = (p: Product) => { const v = price[p.id]; if (v !== undefined && v.trim() !== '') return Number(v); const c = Math.round(unitCost(p) * 10000) / 10000; return c > 0 ? c : null; };
  const amountOf = (p: Product) => { const u = up(p); return u === null || isNaN(u) ? null : Math.round(u * nOf(p) * 100) / 100; };
  const pricedN = chosen.filter((p) => up(p) !== null).length, billTotal = Math.round(sum(chosen, (p) => amountOf(p) ?? 0) * 100) / 100;
  // with "Update selling prices when goods are received" on, the Admin may type a new selling price per pc on a line: it
  // becomes the item's price when the goods are saved (an empty box keeps the price it has)
  const sellOn = profile?.role === 'admin' && !!settings.data?.features?.price_on_receive, [sell, setSell] = useState<Record<string, string>>(dv?.sell ?? {});
  const newSell = (p: Product) => { const v = sell[p.id]; return v === undefined || v.trim() === '' ? null : Number(v); };
  const sellCols = sellOn ? [
    { th: 'New price per pc (USD)', td: (p: Product) => (p.is_bundle ? <span className="code">-</span> : <input id={'gsell-' + p.id} className={`input${sellBad(p) ? ' bad sellbad' : ''}`} type="number" min="0" step="0.01" inputMode="decimal" style={{ minHeight: 42, width: 110 }} value={sell[p.id] ?? ''}
        placeholder={Number(p.price_usd).toFixed(2)} onChange={(e) => setSell((x) => ({ ...x, [p.id]: e.target.value }))} aria-invalid={sellBad(p) || undefined}
        onKeyDown={(e) => { if (e.key === 'Enter' && sellBad(p)) { e.preventDefault(); e.stopPropagation(); e.currentTarget.select(); } }}
        aria-label={`New price per pc ${p.name}`} title={sellBad(p) ? `More than 10% above or below the cost: ${sellRange(costPc(p)!).txt}` : `Now ${fUSD(Number(p.price_usd))} per ${p.stock_unit}. Empty: kept`} />) },
  ] : [];
  const sellN = chosen.filter((p) => newSell(p) !== null && !p.is_bundle).length;
  // the selling price per pc must be within 10% of the cost per pc: the unit price typed on the line (per carton or pc as
  // received; empty: the cost price now), or with no bill prices here the cost price now. Typing the unit price after the
  // selling price checks it again at once
  const costPc = (p: Product) => { const u = isAdmin ? up(p) : costOf.get(p.id) ?? null; if (u === null || !isFinite(u) || u <= 0) return null; return isAdmin && ctnLine(p) ? u / per(p) : u; };
  const sellBad = (p: Product) => { const v = newSell(p), c = costPc(p); return !p.is_bundle && v !== null && c !== null && sellOut(v, c); };
  const sellBadN = chosen.filter(sellBad).length;
  const priceCols = isAdmin ? [
    { th: 'Unit price (USD)', td: (p: Product) => <input id={'gcost-' + p.id} className="input" type="number" min="0" step="0.01" inputMode="decimal" style={{ minHeight: 42, width: 110 }} value={price[p.id] ?? ''}
        placeholder={unitCost(p) ? unitCost(p).toFixed(2) : '0.00'} onChange={(e) => setPrice((x) => ({ ...x, [p.id]: e.target.value }))} aria-label={`Unit price ${p.name}`} title={`Per ${ctnLine(p) ? 'carton' : p.stock_unit}. Empty: the cost price now`} /> },
    { th: 'Amount', td: (p: Product) => { const v = amountOf(p); return nOf(p) && v !== null ? <b className="nw">{fUSD(v)}</b> : <span className="code">-</span>; } },
  ] : [];
  // the unit price first: the new selling price is checked against it (10% above or below), then the amount
  const afterCols = isAdmin ? [priceCols[0], ...sellCols, priceCols[1]] : sellCols;
  const pricesTxt = sellN ? `; new selling price for ${sellN} item${sellN === 1 ? '' : 's'}` : '';
  const save = () => a.run(async () => {
    if (!sup) throw new Error('Choose the supplier first');
    if (noStore && !sid) throw new Error('Choose the shop the goods go into');
    if (!chosen.length) throw new Error(promoChosen.length ? 'Promo items come with goods on the bill: enter the quantity of at least one item received' : 'Enter a quantity for at least one item');
    if (pricedN && pricedN < chosen.length) throw new Error(`Enter the unit price of every item received (${chosen.length - pricedN} without a price or a cost price)`);
    if (pricedN && chosen.some((p) => (up(p) ?? 0) < 0 || isNaN(up(p) ?? 0))) throw new Error('A unit price cannot be negative');
    if (sellBadN) return;                                                                 // a red selling price: fixed first
    if (ctnBad.length) throw new Error(`${ctnBad[0].name}: ${per(ctnBad[0])} pcs to the carton, so the cartons must make whole pcs. Enter pcs instead`);
    const bad = chosen.find((p) => !p.is_bundle && newSell(p) !== null && !((newSell(p) ?? 0) > 0));
    if (bad) throw new Error(`The new price of ${bad.name} must be a number above 0, or left empty`);
    if (pricedN && billTotal <= 0) throw new Error('The bill total is 0: enter the unit prices');
    const r = await rpc<{ id: string; no: string }>('receive_goods', { p: { supplier_id: sup, ref, note, ...(noStore ? { shop_id: sid } : {}), lines: chosen.map((p) => ({ product_id: p.id, qty: pcsOf(p), ctn: ctnLine(p) })),
      ...(sellN ? { prices: chosen.filter((p) => !p.is_bundle && newSell(p) !== null).map((p) => ({ product_id: p.id, price: newSell(p) })) } : {}),
      ...(promoChosen.length ? { promo: promoChosen.map((p) => ({ product_id: p.id, qty: promoQty.pcsOf(p) })) } : {}) } });
    done.current = true; clearDraft('goods-in', uid);                                    // saved: nothing to bring back
    const where = noStore ? open.find((x) => x.id === sid)?.name ?? 'the shop' : 'the store';
    // the prices typed: the supplier's bill for the total, entered now (its number: the supplier's, or the receipt's)
    if (pricedN) {
      try {
        await rpc('enter_bill', { p: { grn_id: r.id, supplier_id: sup, bill_no: ref.trim() || r.no, bill_date: today(), amount: billTotal, vat: 0, currency: 'USD', narration: '' } });
        await refresh('products', 'stock', 'grns', 'suppliers', 'audit');
        toast(`${r.no} saved: ${units} units${promoTxt} added to ${where}${pricesTxt}; bill ${ref.trim() || r.no} of ${fUSD(billTotal)} entered for ${s?.name}.`); onClose(); return;
      } catch (e) {
        await refresh('products', 'stock', 'grns', 'audit');
        toast(`${r.no} saved: ${units} units${promoTxt} added to ${where}${pricesTxt}, but the bill was not entered (${(e as Error).message}). Enter it from Goods in.`, 'warn'); onClose(); return;
      }
    }
    await refresh('products', 'stock', 'grns', 'audit');
    // with "Enter the bill when goods are received" on, the Admin enters the supplier's bill now
    if (billNow) {
      const g = await supabase.from('grns').select('*, grn_items(product_id,qty,std_cost_usd,in_cartons)').eq('id', r.id).single();
      if (!g.error && g.data) { toast(`${r.no} saved: ${units} units${promoTxt} added to ${where}${pricesTxt}. Enter the supplier's bill (the promo items are not on it).`); setBillFor(g.data as Grn); return; }
    }
    toast(`${r.no} saved: ${units} units${promoTxt} added to ${where}${pricesTxt}. The Admin enters the bill.`); onClose();
  });
  // with "Update selling prices when goods are received" on, the Admin makes new items here too (Ctrl+N or the button):
  // they are created at once and come onto the receipt with their quantity
  const [newOpen, setNewOpen] = useState(false);
  useEffect(() => {
    if (!sellOn || newOpen || billFor || promoMode) return;
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.altKey) && !e.metaKey && e.code === 'KeyN') { e.preventDefault(); setNewOpen(true); } };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [sellOn, newOpen, billFor, promoMode]);
  const added = (made: { id: string; qty: number }[]) => made.forEach((m) => qty.setLine({ id: m.id, per_carton: 1, is_bundle: false, by_weight: false } as Product, { n: String(m.qty), u: 'pcs' }));
  // what is entered is kept on the device as it is typed (not once the goods are saved); nothing typed: nothing kept
  useEffect(() => {
    if (done.current) return;
    const t = setTimeout(() => { if (done.current) return;
      if (anyQty(qty.lines) || anyQty(promoQty.lines)) saveDraft<GoodsDraft>('goods-in', uid, { sup, ref, note, shop, lines: qty.lines, promo: promoQty.lines, price, sell }); else clearDraft('goods-in', uid); }, 300);
    return () => clearTimeout(t);
  }, [sup, ref, note, shop, qty.lines, promoQty.lines, price, sell, uid]);
  if (billFor) return <BillModal grn={billFor} onClose={onClose} />;
  return (<>
    <Modal title="Receive goods from a supplier" icon="truck" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={a.busy || sellBadN > 0 || ctnBad.length > 0} title={sellBadN ? 'A selling price in red is more than 10% above or below the cost' : ctnBad.length ? 'A carton quantity in red does not make whole pcs' : undefined} onClick={() => void save()}><Icon n="check" /> Add to {noStore ? 'shop' : 'store'} stock{chosen.length ? ` · ${chosen.length} item${chosen.length === 1 ? '' : 's'}, ${units} units` : ''}{promoUnits ? ` + ${promoUnits} promo` : ''}{pricedN ? ` + bill ${fUSD(billTotal)}` : ''}</button></>}>
      {draft ? <Note i="refresh"><span id="gdraft">Brought back what was being entered at {new Date(draft.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, before the page was refreshed or the screen locked. <button className="linkbtn" onClick={onRestart}>Start again</button></span></Note> : null}
      <div className="frow"><div className="field"><label>Supplier</label><select id="gsup" className="input" value={sup} onChange={(e) => setSup(e.target.value)}><option value="">Choose the supplier</option>{(suppliers.data ?? []).filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        {suppliers.data && !suppliers.data.length ? <span className="hint">No suppliers yet. The Admin adds them under Accounts, Suppliers.</span> : null}</div>
        <div className="field"><label>Supplier's delivery note or invoice no. (optional)</label><input id="gref" className="input" maxLength={60} value={ref} onChange={(e) => setRef(e.target.value)} /></div>
        {noStore ? <div className="field"><label htmlFor="gshop">Shop the goods go into</label><select id="gshop" className="input" value={sid} onChange={(e) => setShop(e.target.value)}><option value="">Choose the shop</option>{open.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div> : null}</div>
      {promoMode
        ? <div className="note" id="promobar" style={{ alignItems: 'center' }}><Icon n="gift" /><div style={{ flex: 1 }}><b>Promo items</b>: free goods from the supplier. They are added to the stock with the goods, but are <b>not on the bill</b>.</div>
            <button type="button" className="btn primary sm" id="promodone" onClick={() => setPromoMode(false)}><Icon n="check" /> Done: back to the goods</button></div>
        : <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginBottom: 8 }}>{sellOn ? <button type="button" className="btn ghost sm" id="newitembtn" onClick={() => setNewOpen(true)} title="Ctrl+N"><Icon n="plus" /> Add new item <span className="code">Ctrl+N</span></button> : null}<button type="button" className="btn ghost sm" id="promobtn" onClick={() => setPromoMode(true)}><Icon n="gift" /> {promoChosen.length ? `Promo items: ${promoChosen.length} item${promoChosen.length === 1 ? '' : 's'}, ${promoUnits} units` : 'Add promo items'}</button></div>}
      {promoMode
        ? <StockPicker key="promo" all={all} base={theirs.size ? (p) => theirs.has(p.id) : undefined} qty={promoQty} codes={!!settings.data?.features?.barcode}
            cols={[noStore ? { th: 'In shop', td: (p) => (sid ? <QtyCell p={p} q={inShop.get(p.id) ?? 0} /> : <span className="code">-</span>) } : { th: 'In store', td: (p) => <QtyCell p={p} q={p.wh_qty} /> }]} qtyHead="Promo (free)" aria={(p) => `Promo quantity ${p.name}`}
            badge={(p) => (pcsOf(p) > 0 ? <> <span className="chip">also on the bill</span></> : null)} sideTitle="Promo items" sideNote="Free: in the stock, not on the bill" />
        : <StockPicker key="bill" repeat all={all} base={theirs.size ? (p) => theirs.has(p.id) : undefined} qty={qty} codes={!!settings.data?.features?.barcode} initQ={pid ? all.find((p) => p.id === pid)?.name : ''}
        cols={[noStore ? { th: 'In shop', td: (p) => (sid ? <QtyCell p={p} q={inShop.get(p.id) ?? 0} /> : <span className="code">-</span>) } : { th: 'In store', td: (p) => <QtyCell p={p} q={p.wh_qty} /> }]} qtyHead="Received" aria={(p) => `Quantity ${p.name}`} after={afterCols}
        badge={(p) => (theirs.has(p.id) ? <> <span className="chip ok">from this supplier</span></> : null)} sideTitle="To receive" sideNote={s ? `From ${s.name}${ref ? `, ${ref}` : ''}` : 'Choose the supplier'} />}
      <div className="field" style={{ marginTop: 12 }}><label>Note (optional)</label><input className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. 2 cartons damaged, refused" /></div>
      {isAdmin ? (pricedN
          ? <div className="note" id="gbill" style={{ alignItems: 'center' }}><Icon n="receipt" /><div style={{ flex: 1 }}>Supplier's bill, entered with the goods: <b>{pricedN} of {chosen.length}</b> item{chosen.length === 1 ? '' : 's'} priced. Bill no. {ref.trim() || 'the goods receipt number'}, today, in USD.</div><b style={{ fontSize: 20 }}>{fUSD(billTotal)}</b></div>
          : <Note>Type the supplier's <b>unit price</b> (per carton or pc, as received) on each line; an empty box is the item's cost price now. The amount shows, and the supplier's bill for the total is entered with the goods. Items with no cost price and no price typed: the bill is entered later.</Note>)
        : <Note>No prices here: the Admin enters the supplier's bill and its amounts.</Note>}
      <div className="lerr">{a.err}</div>
      {newOpen ? <NewItemsModal all={products.data ?? []} onAdded={added} onClose={() => { setNewOpen(false); setTimeout(() => document.getElementById('pscan')?.focus(), 50); }} /> : null}
    </Modal>
  </>);
}

type NewRow = { name: string; cat: string; qty: string; cost: string; price: string; code: string };
const NEW_COLS = ['name', 'cat', 'qty', 'cost', 'price', 'code'] as const;
const blankNew = (cat = ''): NewRow => ({ name: '', cat, qty: '', cost: '', price: '', code: '' });
/** New items made while receiving goods: name, category, quantity received (pcs), cost and selling price per pc, and a
 * barcode if it has one. Enter goes to the next box, from the barcode (typed or left empty) to a new line; Enter on an
 * empty name makes the items and puts them on the receipt. */
function NewItemsModal({ all, onAdded, onClose }: { all: Product[]; onAdded: (made: { id: string; qty: number }[]) => void; onClose: () => void }) {
  const cats = useCategories(), refresh = useRefresh(), toast = useToast(), a = useAction();
  const [rows, setRows] = useState<NewRow[]>([blankNew()]);
  const box = (r: number, c: number) => document.getElementById(`ni-${r}-${c}`) as HTMLInputElement | HTMLSelectElement | null;
  const go = (r: number, c: number) => setTimeout(() => { const el = box(r, c); if (el) { el.focus(); if (el instanceof HTMLInputElement) el.select(); } }, 20);
  useEffect(() => { go(0, 0); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (r: number, k: keyof NewRow, v: string) => setRows((x) => x.map((y, i) => (i === r ? { ...y, [k]: v } : y)));
  const finish = () => a.run(async () => {
    const list = rows.map((x, i) => ({ ...x, i })).filter((x) => x.name.trim());
    if (!list.length) { onClose(); return; }
    const names = new Set(all.filter((p) => p.active).map((p) => p.name.trim().toLowerCase()));
    const seen = new Set<string>(), codes = new Set<string>();
    for (const x of list) {
      const n = x.name.trim().replace(/\s+/g, ' '), at = `Line ${x.i + 1} (${n})`;
      if (names.has(n.toLowerCase())) { go(x.i, 0); throw new Error(`${at}: an item with this name exists already. Search for it in the list instead`); }
      if (seen.has(n.toLowerCase())) { go(x.i, 0); throw new Error(`${at}: this name is on two lines`); }
      seen.add(n.toLowerCase());
      if (!x.cat) { go(x.i, 1); throw new Error(`${at}: choose the category`); }
      if (!/^\d+$/.test(x.qty.trim()) || !(Number(x.qty) > 0)) { go(x.i, 2); throw new Error(`${at}: enter the quantity received, in pcs`); }
      if (x.cost.trim() === '' || !(Number(x.cost) >= 0)) { go(x.i, 3); throw new Error(`${at}: enter the cost price per pc`); }
      if (!(Number(x.price) > 0)) { go(x.i, 4); throw new Error(`${at}: enter the selling price per pc`); }
      const c = x.code.replace(/\s+/g, '');
      if (c && codes.has(c)) { go(x.i, 5); throw new Error(`${at}: this barcode is on two lines`); }
      const owner = c ? all.find((p) => barcodesOf(p).some((b) => b.toLowerCase() === c.toLowerCase())) : undefined;
      if (owner) { go(x.i, 5); throw new Error(`${at}: barcode ${c} is already on ${owner.name}`); }
      if (c) codes.add(c);
    }
    const made: { id: string; qty: number }[] = [], done = new Set<number>();
    try {
      for (const x of list) {
        const id = await rpc<string>('save_product', { p: { id: null, name: x.name.trim().replace(/\s+/g, ' '), category: x.cat, is_bundle: false, carton_cost: Number(x.cost), per_carton: 1, pc: Number(x.price), half: 0, dzn: 0, ctn: 0,
          set_cost: 0, set_price: 0, pcs: 0, piece: 0, net_cost: null, qty_cartons: 0, qty_loose: 0, reorder: 0, barcode: x.code.replace(/\s+/g, '') } });
        made.push({ id, qty: Number(x.qty) }); done.add(x.i);
      }
    } finally {
      if (made.length) { await refresh('products', 'costs', 'audit'); onAdded(made); }
      if (done.size && done.size < list.length) setRows((r) => r.filter((_, i) => !done.has(i)));
    }
    toast(`${made.length} new item${made.length === 1 ? '' : 's'} made and put on the receipt`);
    onClose();
  });
  const key = (r: number, c: number) => (e: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (c === 0 && !rows[r].name.trim()) { void finish(); return; }
    if (c < NEW_COLS.length - 1) { go(r, c + 1); return; }
    if (r === rows.length - 1) setRows((x) => [...x, blankNew(rows[r].cat)]);
    go(r + 1, 0);
  };
  const filled = rows.filter((x) => x.name.trim()).length;
  return (
    <Modal title="New items received" icon="plus" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="nidone" disabled={a.busy} onClick={() => void finish()}><Icon n="check" /> Make {filled} item{filled === 1 ? '' : 's'} and put them on the receipt</button></>}>
      <Note>Type each box and press <b>Enter</b> to go to the next; the <b>barcode</b> is optional: Enter on it, typed or empty, starts a new line. <b>Enter on an empty name</b> makes the items and puts them on the receipt. Quantities, cost and price are per pc (pcs per carton and other prices can be added later in Inventory).</Note>
      <div className="tw"><table className="t" id="newitems"><thead><tr><th>#</th><th>Item name</th><th>Category</th><th className="r">Received (pcs)</th><th className="r">Cost price per pc (USD)</th><th className="r">Selling price per pc (USD)</th><th>Barcode (optional)</th><th /></tr></thead><tbody>
        {rows.map((x, r) => <tr key={r}><td className="code">{r + 1}</td>
          <td><input id={`ni-${r}-0`} className="input" maxLength={60} value={x.name} onChange={(e) => set(r, 'name', e.target.value)} onKeyDown={key(r, 0)} aria-label={`Name, line ${r + 1}`} /></td>
          <td><select id={`ni-${r}-1`} className="input" value={x.cat} onChange={(e) => set(r, 'cat', e.target.value)} onKeyDown={key(r, 1)} aria-label={`Category, line ${r + 1}`}><option value="">Choose</option>{(cats.data ?? []).map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}</select></td>
          <td className="r"><input id={`ni-${r}-2`} className="input" type="number" min="1" inputMode="numeric" style={{ width: 100 }} value={x.qty} onChange={(e) => set(r, 'qty', e.target.value)} onKeyDown={key(r, 2)} aria-label={`Received, line ${r + 1}`} /></td>
          <td className="r"><input id={`ni-${r}-3`} className="input" type="number" min="0" step="0.01" inputMode="decimal" style={{ width: 110 }} value={x.cost} onChange={(e) => set(r, 'cost', e.target.value)} onKeyDown={key(r, 3)} aria-label={`Cost price, line ${r + 1}`} /></td>
          <td className="r"><input id={`ni-${r}-4`} className="input" type="number" min="0" step="0.01" inputMode="decimal" style={{ width: 110 }} value={x.price} onChange={(e) => set(r, 'price', e.target.value)} onKeyDown={key(r, 4)} aria-label={`Selling price, line ${r + 1}`} /></td>
          <td><input id={`ni-${r}-5`} className="input" maxLength={40} autoComplete="off" spellCheck={false} style={{ width: 160 }} value={x.code} onChange={(e) => set(r, 'code', e.target.value)} onKeyDown={key(r, 5)} placeholder="Scan or type" aria-label={`Barcode, line ${r + 1}`} /></td>
          <td>{rows.length > 1 ? <button className="btn sm" onClick={() => setRows((y) => y.filter((_, i) => i !== r))} aria-label={`Remove line ${r + 1}`}><Icon n="x" /></button> : null}</td></tr>)}
      </tbody></table></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

const RTS_REASONS = ['Damaged', 'Expired', 'Wrong item', 'Not ordered', 'Other'];
/** The warehouse (or Admin) sends goods back to a supplier: they leave the store at once and a return note prints. */
export function ReturnToSupplierModal({ onClose }: { onClose: () => void }) {
  const products = useProducts(), suppliers = useSuppliers(), settings = useSettings(), refresh = useRefresh(), toast = useToast(), a = useAction();
  const [sup, setSup] = useState(''), [reason, setReason] = useState(''), [note, setNote] = useState('');
  const qty = useQtyLines(), { pcsOf } = qty;
  const s = suppliers.data?.find((x) => x.id === sup), theirs = useMemo(() => new Set((s?.supplier_items ?? []).map((i) => i.product_id)), [s]);
  const all = useMemo(() => (products.data ?? []).filter((p) => p.active).sort((x, y) => Number(theirs.has(y.id)) - Number(theirs.has(x.id)) || x.name.localeCompare(y.name)), [products.data, theirs]);
  const byId = useMemo(() => new Map(all.map((p) => [p.id, p])), [all]);
  const chosen = all.filter((p) => pcsOf(p) > 0), over = chosen.filter((p) => pcsOf(p) > p.wh_qty);
  const save = () => a.run(async () => {
    if (!sup) throw new Error('Choose the supplier first');
    if (!reason) throw new Error('Choose why the goods go back');
    if (!chosen.length) throw new Error('Enter a quantity for at least one item');
    const lines = chosen.map((p) => ({ product_id: p.id, qty: pcsOf(p) }));
    const r = await rpc<{ id: string; no: string }>('create_supplier_return', { p: { supplier_id: sup, reason, note, lines } });
    printHTML(supplierReturnNoteHTML({ no: r.no, kind: 'return', reason, note, created_at: new Date().toISOString(), created_by_name: '', supplier_return_items: lines }, s?.name ?? '', settings.data?.company ?? {}, byId));
    await refresh('products', 'sreturns', 'audit'); toast(`${r.no}: ${sum(chosen, pcsOf)} units sent back to ${s?.name}. Printing the return note.`); onClose();
  });
  return (
    <Modal title="Return goods to a supplier" icon="exchange" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={a.busy || over.length > 0} onClick={() => void save()}><Icon n="check" /> Send back and print</button></>}>
      <div className="frow"><div className="field"><label>Supplier</label><select id="rsup" className="input" value={sup} onChange={(e) => setSup(e.target.value)}><option value="">Choose the supplier</option>{(suppliers.data ?? []).filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="field"><label>Why</label><select id="rreason2" className="input" value={reason} onChange={(e) => setReason(e.target.value)}><option value="">Choose the reason</option>{RTS_REASONS.map((x) => <option key={x}>{x}</option>)}</select></div></div>
      <StockPicker all={all} base={(p) => (!theirs.size || theirs.has(p.id)) && p.wh_qty > 0} qty={qty} codes={!!settings.data?.features?.barcode}
        cols={[{ th: 'In store', td: (p) => <QtyCell p={p} q={p.wh_qty} cls={pcsOf(p) > p.wh_qty ? 'bad' : ''} /> }]} qtyHead="Send back" aria={(p) => `Quantity ${p.name}`}
        badge={(p) => (theirs.has(p.id) ? <> <span className="chip ok">from this supplier</span></> : null)} warn={(p) => (pcsOf(p) > p.wh_qty ? `More than the store has (${p.wh_qty})` : null)}
        sideTitle="To send back" sideNote={s ? `To ${s.name}${reason ? `, ${reason.toLowerCase()}` : ''}` : 'Choose the supplier'} />
      <div className="field" style={{ marginTop: 12 }}><label>Note (optional)</label><input className="input" maxLength={160} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. caps broken in 2 cartons" /></div>
      {over.length ? <Note i="alert" warn>More than the store has: {over.map((p) => p.name).join(', ')}.</Note>
        : <Note i="exchange">They leave the central store now, and what you owe the supplier drops at item cost. The Admin settles the amount the supplier credits.</Note>}
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** Returns to suppliers and claims for goods billed but not received; the Admin sees values and settles or cancels. */
export function SupplierReturnsList({ openOnly = false }: { openOnly?: boolean }) {
  const { profile } = useAuth(), isAdmin = profile!.role === 'admin';
  const list0 = useSupplierReturns(), vals = useSupplierReturnValues(isAdmin), suppliers = useSuppliers(), products = useProducts(), settings = useSettings();
  const [settle, setSettle] = useState<SupplierReturn | null>(null), [cancel, setCancel] = useState<SupplierReturn | null>(null);
  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const val = new Map((vals.data ?? []).map((v) => [v.id, v])), supName = (id: string) => suppliers.data?.find((s) => s.id === id)?.name ?? '';
  const list = (list0.data ?? []).filter((r) => !openOnly || r.status === 'open');
  if (openOnly && !list.length) return null;
  return (
    <div className="card p0"><div style={{ padding: '16px 16px 0' }}><h3><Icon n="exchange" /> {openOnly ? `Returns and claims to settle (${list.length})` : 'Returns to suppliers and claims'}</h3></div>
      {list.length ? <div className="tw"><table className="t" id="rtslist"><thead><tr><th>No.</th><th>Supplier</th><th>Items</th><th>Reason</th>{isAdmin ? <th className="r">Value</th> : null}<th>Status</th><th /></tr></thead><tbody>
        {list.map((r) => { const v = val.get(r.id); return <tr key={r.id}><td><b>{r.no}</b><div className="code">{dt(r.created_at)}, {r.created_by_name}</div></td><td>{supName(r.supplier_id)}</td>
          <td>{r.supplier_return_items.map((i) => { const p = byId.get(i.product_id); return <div key={i.product_id}>{i.qty} {p?.stock_unit} {p?.name}</div>; })}</td>
          <td>{r.kind === 'short' ? <span className="chip warn">Billed, not received</span> : r.reason}{r.note ? <div className="code">{r.note}</div> : null}</td>
          {isAdmin ? <td className="r nw">{v ? <>{fUSD(v.amount_usd)}{Math.abs(v.amount_usd - v.value_usd) > 0.005 ? <div className="code">cost {fUSD(v.value_usd)}</div> : null}{v.bill_no ? <div className="code">on {v.bill_no}</div> : null}</> : '-'}</td> : null}
          <td>{r.status === 'open' ? <span className="chip warn">Open</span> : r.status === 'settled' ? <span className="chip ok">Settled</span> : <span className="chip bad" title={r.cancel_reason ?? ''}>Cancelled</span>}</td>
          <td className="nw"><button className="btn sm" title="Print the return note" onClick={() => printHTML(supplierReturnNoteHTML(r, supName(r.supplier_id), settings.data?.company ?? {}, byId))}><Icon n="printer" /></button>
            {isAdmin && r.status !== 'cancelled' ? <button className="btn primary sm" onClick={() => setSettle(r)}><Icon n="check" /> {r.status === 'open' ? 'Settle' : 'Change'}</button> : null}
            {isAdmin && r.status === 'open' ? <button className="btn sm" onClick={() => setCancel(r)}><Icon n="x" /></button> : null}</td></tr>; })}
      </tbody></table></div> : <Empty i="exchange" t={list0.isLoading ? 'Loading' : 'Nothing sent back to suppliers'} />}
      {settle ? <SettleReturnModal r={settle} value={val.get(settle.id)} supplier={supName(settle.supplier_id)} onClose={() => setSettle(null)} /> : null}
      {cancel ? <CancelReturnModal r={cancel} onClose={() => setCancel(null)} /> : null}
    </div>
  );
}
function SettleReturnModal({ r, value, supplier, onClose }: { r: SupplierReturn; value?: { value_usd: number; amount_usd: number }; supplier: string; onClose: () => void }) {
  const pay = usePayables(), refresh = useRefresh(), toast = useToast(), a = useAction();
  const sup = useSuppliers().data?.find((s) => s.id === r.supplier_id);
  const bills = (pay.data ?? []).find((p) => p.id === r.supplier_id || p.id === sup?.account_id || p.name === supplier)?.bills ?? [];
  const [amt, setAmt] = useState(String(value?.amount_usd ?? '')), [bill, setBill] = useState(r.bill_id ?? '');
  const go = () => a.run(async () => {
    await rpc('settle_supplier_return', { p: { id: r.id, amount_usd: Number(amt), bill_id: bill || null } });
    await refresh('sreturns', 'audit'); toast(`${r.no} settled with ${supplier}`); onClose();
  });
  return (
    <Modal title={`Settle ${r.no} with ${supplier}`} icon="check" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={a.busy} onClick={() => void go()}><Icon n="check" /> Settle</button></>}>
      <div className="frow"><div className="field"><label htmlFor="ramt">Amount the supplier credits (USD)</label><input id="ramt" className="input" type="number" min="0" step="0.01" value={amt} onChange={(e) => setAmt(e.target.value)} /><span className="hint">At item cost: {fUSD(value?.value_usd ?? 0)}. A different amount goes to Purchase price difference.</span></div>
        <div className="field"><label>Set against the bill</label><select id="rbill" className="input" value={bill} onChange={(e) => setBill(e.target.value)}><option value="">No bill (on account)</option>
          {bills.map((b) => <option key={b.id} value={b.id}>{b.bill_ref} ({b.no}), still to pay {fUSD(b.outstanding)}</option>)}</select></div></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}
function CancelReturnModal({ r, onClose }: { r: SupplierReturn; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction(), [why, setWhy] = useState('');
  const go = () => a.run(async () => { await rpc('cancel_supplier_return', { p_id: r.id, p_reason: why }); await refresh('products', 'sreturns', 'stock', 'returns', 'audit'); toast(`${r.no} cancelled`, 'warn'); onClose(); });
  return (
    <Modal title={`Cancel ${r.no}`} icon="x" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Keep it</button><button className="btn danger" disabled={a.busy} onClick={() => void go()}><Icon n="x" /> Cancel {r.no}</button></>}>
      <p>{r.kind === 'short' ? 'The claim is dropped and the bill is owed in full again.' : r.from_return_id ? 'The goods go back into the shop that sent them and the debit note is cancelled.' : 'The goods come back into the central store and the debit note is cancelled.'}</p>
      <div className="field"><label>Reason</label><input className="input" maxLength={80} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. supplier refused the return" autoFocus /></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

export function GoodsIn() {
  const { profile } = useAuth(), isAdmin = profile!.role === 'admin';
  const grns = useGrns(), suppliers = useSuppliers(), products = useProducts();
  const noStore = useNoStore(), shops = useShops();
  const shopName = (id?: string | null) => (id ? shops.data?.find((x) => x.id === id)?.name ?? '' : '');
  const [recv, setRecv] = useState(() => hasDraft('goods-in', profile?.id)), [rts, setRts] = useState(false), [bill, setBill] = useState<Grn | null>(null), [f, setF] = useState<'all' | 'awaiting_bill'>('all');
  const [edit, setEdit] = useState<Grn | null>(null), [del, setDel] = useState<Grn | null>(null);
  // the Admin corrects or deletes any receipt; the warehouse only those still waiting for the bill
  const mayChange = (g: Grn) => g.status !== 'cancelled' && (isAdmin || g.status === 'awaiting_bill');
  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const supName = (id: string) => suppliers.data?.find((s) => s.id === id)?.name ?? '';
  const list = (grns.data ?? []).filter((g) => f === 'all' || g.status === f), waiting = (grns.data ?? []).filter((g) => g.status === 'awaiting_bill').length;
  return (
    <>
      <Head t="Goods in" s="Every delivery from a supplier, with what came in. Each one waits for the Admin to enter the supplier's bill. A receipt can be corrected or deleted, before or after its bill." a={<>{noStore ? null : <button id="rtsbtn" className="btn ghost" onClick={() => setRts(true)}><Icon n="exchange" /> Return to supplier</button>}<button className="btn primary" onClick={() => setRecv(true)}><Icon n="truck" /> Receive from supplier</button></>} />
      <div className="toolbar"><div className="seg"><button className={f === 'all' ? 'on' : ''} onClick={() => setF('all')}>All</button><button className={f === 'awaiting_bill' ? 'on' : ''} onClick={() => setF('awaiting_bill')}>Waiting for the bill ({waiting})</button></div></div>
      <div className="card p0"><div className="tw">{list.length ? <table className="t"><thead><tr><th>Receipt</th><th>Supplier</th><th>Received</th><th>Items</th><th>Bill</th><th /></tr></thead><tbody>
        {list.map((g) => <tr key={g.id}><td><b>{g.no}</b>{g.ref ? <div className="code">{g.ref}</div> : null}</td><td>{supName(g.supplier_id)}</td><td className="nw">{dt(g.received_at)}<div className="code">{g.received_by_name}{g.shop_id ? ` · into ${shopName(g.shop_id)}` : ''}</div></td>
          <td>{g.grn_items.map((i) => { const p = byId.get(i.product_id); return <div key={i.product_id}>{i.qty} {p?.stock_unit} {p?.name}{p && ctnTxt(p, i.qty) ? <span className="code"> ({ctnTxt(p, i.qty)})</span> : null}</div>; })}
            {(g.grn_promo_items ?? []).map((i) => { const p = byId.get(i.product_id); return <div key={'p' + i.product_id}><span className="chip ok">promo</span> {i.qty} {p?.stock_unit} {p?.name}</div>; })}{g.note ? <div className="code">{g.note}</div> : null}</td>
          <td>{g.status === 'cancelled' ? <><span className="chip bad">Deleted</span><div className="code">{g.cancelled_by_name}: {g.cancel_reason}</div></> : g.status === 'billed' ? <span className="chip ok">Bill entered</span> : <span className="chip warn">Waiting for the bill</span>}
            {g.edited_at ? <div className="code">corrected by {g.edited_by_name}, {dt(g.edited_at)}</div> : null}</td>
          {/* Enter bill is a full button beside the icon buttons, not one of them (.act squares its buttons) */}
          <td className="nw"><div style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'flex-end' }}>
            {isAdmin && g.status === 'awaiting_bill' ? <button className="btn primary sm nw" onClick={() => setBill(g)}><Icon n="receipt" /> Enter bill</button> : null}
            {mayChange(g) ? <div className="act"><button title={`Correct ${g.no}`} aria-label={`Correct ${g.no}`} onClick={() => setEdit(g)}><Icon n="edit" /></button><button title={`Delete ${g.no}`} aria-label={`Delete ${g.no}`} onClick={() => setDel(g)}><Icon n="trash" /></button></div> : null}</div></td></tr>)}
      </tbody></table> : <Empty i="truck" t={grns.isLoading ? 'Loading' : 'Nothing received yet'} />}</div></div>
      {noStore ? null : <SupplierReturnsList />}
      {recv ? <ReceiveGoodsModal onClose={() => setRecv(false)} /> : null}
      {rts ? <ReturnToSupplierModal onClose={() => setRts(false)} /> : null}
      {bill ? <BillModal grn={bill} onClose={() => setBill(null)} /> : null}
      {edit ? <EditGrnModal g={edit} onClose={() => setEdit(null)} /> : null}
      {del ? <DeleteGrnModal g={del} onClose={() => setDel(null)} /> : null}
    </>
  );
}

/** A receipt with its items and, once billed, its bill as entered (from grn_detail). */
type GrnDetail = { grn: Grn; supplier: string; shop_name: string | null; items: { product_id: string; name: string; unit: string; qty: number; cost: number }[];
  promo?: { product_id: string; name: string; unit: string; qty: number }[];
  bill: { voucher: string; bill_no: string; bill_date: string; due_date: string | null; currency: 'USD' | 'FC'; rate: number; amount: number; vat: number } | null;
  locked: string | null; claims: number };

/** A quantity typed on a receipt: up to 3 decimals (kg, pcs by weight), 0 when empty. */
const decQty = (t = '') => Math.max(0, q3(parseFloat(t.replace(',', '.'))) || 0);

/** Correcting a receipt: quantities (0 takes an item off), items added, reference and note; once billed, the bill too.
 *  The stock and both vouchers follow, in place. The promo items (free, not on the bill) can be added, changed or taken
 *  off too, even when the rest is locked (a paid bill): they go where the receipt's goods went, the store or its shop. */
function EditGrnModal({ g, onClose }: { g: Grn; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction(), products = useProducts(), suppliers = useSuppliers();
  const [sid, setSid] = useState(g.supplier_id), supName = (id: string) => suppliers.data?.find((x) => x.id === id)?.name ?? '';
  const [d, setD] = useState<GrnDetail | null>(null), [lines, setLines] = useState<Record<string, string>>({}), [add, setAdd] = useState(''), [ref, setRef] = useState(g.ref), [note, setNote] = useState(g.note);
  const [promo, setPromo] = useState<Record<string, string>>({}), [addPromo, setAddPromo] = useState('');
  const [b, setB] = useState<{ bill_no: string; bill_date: string; due_date: string; currency: 'USD' | 'FC'; rate: string; amount: string; vat: string } | null>(null);
  const load = useAction();
  useEffect(() => { void load.run(async () => {
    const x = await rpc<GrnDetail>('grn_detail', { p_id: g.id }); setD(x);
    setLines(Object.fromEntries(x.items.map((i) => [i.product_id, String(i.qty)])));
    setPromo(Object.fromEntries((x.promo ?? []).map((i) => [i.product_id, String(i.qty)])));
    if (x.bill) setB({ bill_no: x.bill.bill_no, bill_date: x.bill.bill_date, due_date: x.bill.due_date ?? '', currency: x.bill.currency, rate: String(x.bill.rate), amount: String(x.bill.amount), vat: String(x.bill.vat || '') });
  }); }, [g.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const byId = new Map((products.data ?? []).map((p) => [p.id, p]));
  const ids = Object.keys(lines), billed = g.status === 'billed', blocked = d?.locked ?? (billed && d && d.claims > 0 ? 'The bill has a claim for goods billed but not received. Cancel the claim under Returns to supplier first.' : null);
  // the supplier can change even with a paid bill; not while goods go back to the supplier or the bill has a claim
  const supLocked = !!d && (d.claims > 0 || !!d.locked?.includes('being returned'));
  const pids = Object.keys(promo), pq = (id: string) => decQty(promo[id]);
  const promoChanged = !!d && (pids.some((id) => pq(id) !== (d.promo?.find((i) => i.product_id === id)?.qty ?? 0)) || (d.promo ?? []).some((i) => !(i.product_id in promo)));
  const where = d?.shop_name ? d.shop_name : 'the central store';
  const save = () => a.run(async () => {
    const pl = pids.map((id) => ({ product_id: id, qty: pq(id) }));
    // locked (a paid bill, goods going back to the supplier): only the promo items can change, the bill is not touched
    if (blocked) {
      // the supplier can still change (a paid bill moves with its payments); the rest is locked
      if (sid !== g.supplier_id) await rpc('change_grn_supplier', { p_id: g.id, p_supplier: sid });
      if (promoChanged) await rpc('edit_grn_promo', { p: { id: g.id, promo: pl } });
      await refresh('grns', 'products', 'stock', 'audit');
      toast([sid !== g.supplier_id ? `${g.no} now from ${supName(sid)}, with its bill and payments` : '', promoChanged ? `promo items saved in ${where}` : ''].filter(Boolean).join('; ')); onClose(); return;
    }
    const l = ids.map((id) => ({ product_id: id, qty: decQty(lines[id]) }));
    if (!l.some((x) => x.qty > 0)) throw new Error('A receipt needs at least one item. To take it all back, delete it');
    await rpc('edit_grn_promo', { p: { id: g.id, ref, note, lines: l, promo: pl, ...(sid !== g.supplier_id ? { supplier_id: sid } : {}), ...(billed && b ? { bill: { bill_no: b.bill_no, bill_date: b.bill_date, due_date: b.due_date || null, currency: b.currency,
      rate: Number(b.rate) || null, amount: Number(b.amount), vat: Number(b.vat) || 0 } } : {}) } });
    await refresh('grns', 'products', 'stock', 'audit', 'arrivals'); toast(`${g.no} corrected${sid !== g.supplier_id ? `, now from ${supName(sid)}` : ''}${billed ? ' with its bill' : ''}${promoChanged ? `; promo items saved in ${where}` : ''}`); onClose();
  });
  return (
    <Modal title={`Correct ${g.no}`} icon="edit" wide onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" id="grnsave" disabled={a.busy || !d || (!!blocked && !promoChanged && sid === g.supplier_id)} onClick={() => void save()}><Icon n="check" /> {blocked && sid === g.supplier_id ? 'Save promo items' : 'Save changes'}</button></>}>
      {!d ? <Empty i={load.err ? 'alert' : 'refresh'} t={load.err || 'Loading'} /> : <>
        {blocked ? <Note warn i="lock">{blocked}{blocked.endsWith('.') ? '' : '.'} {supLocked ? '' : 'The supplier and '}{supLocked ? 'The promo items' : 'the promo items'} below can still be changed.</Note> : <Note i="truck">{d.supplier}{d.shop_name ? `, into ${d.shop_name}` : ''}. The stock and the goods-in voucher follow the new quantities{billed ? '; the bill is corrected in place, with the same voucher number' : ''}. A quantity of 0 takes the item off the receipt.</Note>}
        <div className="field"><label htmlFor="grnsup">Supplier</label><select id="grnsup" className="input" value={sid} disabled={supLocked} onChange={(e) => setSid(e.target.value)}>
          {(suppliers.data ?? []).filter((x) => x.active || x.id === g.supplier_id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <span className="hint">If the wrong supplier was chosen when the goods were received, choose the right one.</span></div>
        {sid !== g.supplier_id ? <Note i="truck" warn>The receipt moves from <b>{d.supplier}</b> to <b>{supName(sid)}</b>: its goods-in entry{billed ? `, its bill (${d.bill?.voucher ?? 'same number'}), now owed to ${supName(sid)} and no longer to ${d.supplier}, the payments made on that bill (a payment that also paid other bills is split: only this bill's part moves)` : ''} and the items' purchase history. Both suppliers' statements follow.</Note> : null}
        <div className="tw"><table className="t" id="grnlines"><thead><tr><th>Item</th><th className="r">Received</th><th style={{ width: 140 }}>Now</th></tr></thead><tbody>
          {ids.map((id) => { const p = byId.get(id), was = d.items.find((i) => i.product_id === id); return <tr key={id}><td><b>{p?.name ?? was?.name}</b><div className="code">{p?.stock_unit ?? was?.unit}</div></td>
            <td className="r">{was ? was.qty : <span className="chip">added</span>}</td>
            <td><input className="input" type="number" min="0" step="any" inputMode="decimal" value={lines[id]} disabled={!!blocked} onChange={(e) => setLines({ ...lines, [id]: e.target.value })} aria-label={`Quantity of ${p?.name ?? ''}`} /></td></tr>; })}
        </tbody></table></div>
        <div className="frow" style={{ marginTop: 8 }}><div className="field"><label htmlFor="grnadd">Add an item</label><select id="grnadd" className="input" value={add} disabled={!!blocked} onChange={(e) => { const v = e.target.value; setAdd(''); if (v && !(v in lines)) setLines({ ...lines, [v]: '1' }); }}>
          <option value="">Choose an item</option>{(products.data ?? []).filter((p) => p.active && !(p.id in lines)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
          <div className="field"><label htmlFor="grnref">Reference</label><input id="grnref" className="input" maxLength={60} value={ref} disabled={!!blocked} onChange={(e) => setRef(e.target.value)} /></div></div>
        <div className="field"><label htmlFor="grnnote">Note</label><input id="grnnote" className="input" maxLength={120} value={note} disabled={!!blocked} onChange={(e) => setNote(e.target.value)} /></div>
        <div className="card" style={{ background: 'var(--bg)', padding: 12, margin: '8px 0' }} id="grnpromo"><b><Icon n="gift" /> Promo items</b>
          <div className="hint" style={{ margin: '4px 0 8px' }}>Free from the supplier: added to the stock of {where} with the goods, <b>not on the bill</b>{d.shop_name ? ' (the shop is told what came in)' : ''}. A quantity of 0 takes the item off.</div>
          {pids.length ? <div className="tw"><table className="t" id="grnpromolines"><thead><tr><th>Item</th><th className="r">Received</th><th style={{ width: 140 }}>Now</th></tr></thead><tbody>
            {pids.map((id) => { const p = byId.get(id), was = d.promo?.find((i) => i.product_id === id); return <tr key={id}><td><b>{p?.name ?? was?.name}</b><div className="code">{p?.stock_unit ?? was?.unit}</div></td>
              <td className="r">{was ? was.qty : <span className="chip">added</span>}</td>
              <td><input className="input" type="number" min="0" step="any" inputMode="decimal" value={promo[id]} onChange={(e) => setPromo({ ...promo, [id]: e.target.value })} aria-label={`Promo quantity of ${p?.name ?? ''}`} /></td></tr>; })}
          </tbody></table></div> : null}
          <div className="field" style={{ marginTop: 8 }}><label htmlFor="grnaddpromo">Add a promo item</label><select id="grnaddpromo" className="input" value={addPromo} onChange={(e) => { const v = e.target.value; setAddPromo(''); if (v && !(v in promo)) setPromo({ ...promo, [v]: '1' }); }}>
            <option value="">Choose an item</option>{(products.data ?? []).filter((p) => p.active && !(p.id in promo)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div></div>
        {billed && b ? <fieldset disabled={!!blocked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}><div className="card" style={{ background: 'var(--bg)', padding: 12 }} id="grnbill"><b>Bill {d.bill?.voucher}</b>
          <div className="frow three" style={{ marginTop: 8 }}>
            <div className="field"><label htmlFor="gbno">Supplier's bill number</label><input id="gbno" className="input" maxLength={60} value={b.bill_no} onChange={(e) => setB({ ...b, bill_no: e.target.value })} /></div>
            <div className="field"><label htmlFor="gbdate">Bill date</label><input id="gbdate" className="input" type="date" max={today()} value={b.bill_date} onChange={(e) => {
              // the due date keeps the same number of days after the bill date
              const nd = e.target.value, days = (x: string) => new Date(x + 'T12:00:00').getTime();
              setB({ ...b, bill_date: nd, due_date: nd && b.bill_date && b.due_date ? ld(days(nd) + days(b.due_date) - days(b.bill_date)) : b.due_date }); }} /></div>
            <div className="field"><label htmlFor="gbdue">Due date</label><input id="gbdue" className="input" type="date" value={b.due_date} onChange={(e) => setB({ ...b, due_date: e.target.value })} /></div></div>
          {d.bill && b.bill_date && b.bill_date !== d.bill.bill_date ? <Note i="truck" warn>The goods will count as received on <b>{dt(b.bill_date + 'T12:00:00').split(',')[0]}</b>, not on {dt(g.received_at).split(',')[0]}: the receipt, its goods-in entry, the items' purchase history and the stock report move to that day with the bill. The supplier's statement and the books follow.</Note> : null}
          <div className="frow">
            <div className="field"><label htmlFor="gbamt">Amount (before VAT)</label><input id="gbamt" className="input" type="number" min="0" step="0.01" value={b.amount} onChange={(e) => setB({ ...b, amount: e.target.value })} /></div>
            <div className="field"><label htmlFor="gbvat">VAT</label><input id="gbvat" className="input" type="number" min="0" step="0.01" value={b.vat} placeholder="0" onChange={(e) => setB({ ...b, vat: e.target.value })} /></div>
            <div className="field"><label htmlFor="gbcur">Currency</label><select id="gbcur" className="input" value={b.currency} onChange={(e) => setB({ ...b, currency: e.target.value as 'USD' | 'FC' })}><option>USD</option><option value="FC">CDF</option></select></div>
            {b.currency === 'FC' ? <div className="field"><label htmlFor="gbrate">Rate</label><input id="gbrate" className="input" type="number" min="1" value={b.rate} onChange={(e) => setB({ ...b, rate: e.target.value })} /></div> : null}</div>
          <span className="hint">A bill that differs from the goods at item cost goes to Purchase price difference, as when it was entered.</span></div></fieldset> : null}
      </>}
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** Deleting a receipt, with a reason: its goods leave the stock again; its goods-in voucher and its bill are cancelled. */
function DeleteGrnModal({ g, onClose }: { g: Grn; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction(), [why, setWhy] = useState(''), load = useAction(), [d, setD] = useState<GrnDetail | null>(null);
  useEffect(() => { void load.run(async () => setD(await rpc<GrnDetail>('grn_detail', { p_id: g.id }))); }, [g.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = () => a.run(async () => {
    if (why.trim().length < 4) throw new Error('Write a short reason for deleting this receipt');
    const r = await rpc<{ no: string; bill: string | null }>('delete_grn', { p_id: g.id, p_reason: why });
    await refresh('grns', 'products', 'stock', 'sreturns', 'audit'); toast(`${r.no} deleted${r.bill ? ` with its bill ${r.bill}` : ''}`, 'warn'); onClose();
  });
  return (
    <Modal title={`Delete ${g.no}?`} icon="trash" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Keep it</button><button className="btn danger" id="grndel" disabled={a.busy || !d || !!d?.locked || why.trim().length < 4} onClick={() => void go()}><Icon n="trash" /> Delete receipt</button></>}>
      {!d ? <Empty i={load.err ? 'alert' : 'refresh'} t={load.err || 'Loading'} /> : <>
        <p style={{ marginTop: 0 }}><b>{d.supplier}</b>{d.shop_name ? `, into ${d.shop_name}` : ''}: {d.items.map((i) => `${i.qty} ${i.unit} ${i.name}`).join(', ')}{d.promo?.length ? `; promo items: ${d.promo.map((i) => `${i.qty} ${i.unit} ${i.name}`).join(', ')}` : ''}.</p>
        {d.locked ? <Note warn i="lock">{d.locked}</Note> : <Note warn i="alert">The goods leave the {d.shop_name ? 'shop' : 'store'}'s stock again and the goods-in voucher is cancelled{d.bill ? <>; the bill <b>{d.bill.bill_no}</b> ({d.bill.voucher}) is cancelled too{d.claims ? ', with its claim for goods not received' : ''}</> : ''}. This cannot be undone; the activity log keeps what it was.</Note>}
        <div className="field"><label htmlFor="grnwhy">Reason</label><input id="grnwhy" className="input" maxLength={120} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Entered twice" autoFocus /></div>
      </>}
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** What a return or a transfer is worth at selling price, for the Shop Admin and the Admin; null for the warehouse, which
 *  sees quantities only, and until the prices and the rate are loaded. */
function useReturnValue(byId: Map<string, Product>) {
  const { profile } = useAuth(), rate = useSettings().data?.rate ?? 0;
  return profile!.role === 'whop' || !rate || !byId.size ? null : (lines: { product_id: string; qty: number }[]) => goodsValue(lines, byId, rate);
}
/** The total amount under the items of a return or a transfer. Returns keep no price of their own: it is today's. */
const ReturnTotal = ({ v }: { v: { cdf: number; usd: number } }) => (
  <div className="rettotal" style={{ padding: '12px 16px', borderTop: '1px solid var(--line)', display: 'flex', justifyContent: 'flex-end', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
    <span style={{ color: 'var(--muted)', fontWeight: 700 }}>Total amount sent, at today's selling price</span><b style={{ fontSize: 18 }}>{fCDF(v.cdf)}</b><span className="code">{fUSD(v.usd)}</span></div>
);
const OUTCOME: Record<string, [string, string]> = { store: ['Into the central store', 'box'], supplier: ['Back to the supplier', 'exchange'], shop: ['Moved to another shop', 'store'], writeoff: ['Thrown away', 'trash'] };
function ReturnCard({ x, shop, toShop, noStore, rts, decide, byId, onReceive, onCancel }: { x: ShopReturn; shop: string; toShop: string; noStore: boolean; rts?: string; decide: boolean; byId: Map<string, Product>; onReceive?: () => void; onCancel?: () => void }) {
  const worth = useReturnValue(byId);
  if (x.kind === 'transfer') return <TransferCard x={x} shop={shop} toShop={toShop} byId={byId} onCancel={onCancel} />;
  const short = x.status === 'received' && x.return_items.some((i) => (i.received_qty ?? i.qty) < i.qty);
  const decided = x.status === 'received' && !!x.outcome && x.outcome !== 'store', came = decided || noStore ? 'Came back' : 'Arrived';
  const status = x.status === 'pending' ? <span className="chip warn"><Icon n="clock" /> {decide ? 'Waiting for your decision' : noStore ? 'Waiting for the Admin' : 'Waiting for the Admin or the central store'}</span>
    : x.status === 'cancelled' ? <span className="chip bad"><Icon n="x" /> Cancelled</span>
    : decided ? <span className={`chip ${x.outcome === 'writeoff' ? 'bad' : 'ok'}`}><Icon n={OUTCOME[x.outcome!][1]} /> {x.outcome === 'shop' && toShop ? `Moved to ${toShop}` : OUTCOME[x.outcome!][0]}{rts ? `, ${rts}` : ''}{short ? ', some short' : ''}</span>
    : <span className={`chip ${short ? 'warn' : 'ok'}`}><Icon n="check" /> Received{short ? ', some short' : ''}</span>;
  const by = x.received_by_name ? `. ${decided ? 'Decided' : 'Received'} by ${x.received_by_name} on ${dt(x.received_at!)}` : '';
  return (
    <div className="card p0">
      <div style={{ padding: '14px 16px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', borderBottom: '1px solid var(--line)' }}>
        <b style={{ fontSize: 17 }}>{x.no}</b>{status}
        <span style={{ color: 'var(--muted)' }}>{shop}, sent by {x.created_by_name} on {dt(x.created_at)}</span><span className="sp" />
        {onReceive && x.status === 'pending' ? <button className="btn primary sm" onClick={onReceive}><Icon n={decide ? 'exchange' : 'check'} /> {decide ? 'Decide' : 'Receive'}</button> : null}
        {onCancel && x.status === 'pending' ? <button className="btn sm" onClick={onCancel}><Icon n="x" /> Cancel</button> : null}
      </div>
      <Note i="doc" style={{ margin: '12px 16px 0' }}>Reason: {x.reason}{x.received_note ? `. ${x.status === 'cancelled' ? 'Cancelled' : decided ? 'Admin note' : 'Store note'}: ${x.received_note}` : ''}{by}{decided && x.outcome === 'supplier' && decide ? '. Settle what the supplier credits under Accounts.' : ''}</Note>
      <div className="tw"><table className="t"><thead><tr><th>Item</th><th className="r">Sent back</th>{x.status === 'received' ? <th className="r">{came}</th> : null}{worth ? <th className="r">Amount</th> : null}</tr></thead><tbody>
        {x.return_items.map((i) => { const p = byId.get(i.product_id); return <tr key={i.product_id}><td><b>{p?.name}</b><div className="code">{p?.sku}</div></td><td className="r"><b>{i.qty}</b> {p?.stock_unit}</td>{x.status === 'received' ? <td className="r"><span className={`chip ${(i.received_qty ?? i.qty) < i.qty ? 'warn' : 'ok'}`}>{i.received_qty ?? i.qty}</span></td> : null}{worth ? <td className="r nw"><b>{fCDF(worth([i]).cdf)}</b></td> : null}</tr>; })}
      </tbody></table></div>
      {worth ? <ReturnTotal v={worth(x.return_items)} /> : null}
    </div>
  );
}
/** A transfer between shops: the sending shop and the Admin can cancel it while it waits; the shop it goes to accepts or rejects it. */
function TransferCard({ x, shop, toShop, byId, onCancel }: { x: ShopReturn; shop: string; toShop: string; byId: Map<string, Product>; onCancel?: () => void }) {
  const { profile } = useAuth(), acc = useAcceptTransfer(), worth = useReturnValue(byId), [reject, setReject] = useState(false);
  const mine = profile!.role === 'shopadmin' && x.to_shop_id === profile!.shop_id, pending = x.status === 'pending';
  const status = pending ? <span className="chip warn"><Icon n="clock" /> {mine ? 'Waiting for your approval' : `Waiting for ${toShop} to accept`}</span>
    : x.status === 'received' ? <span className="chip ok"><Icon n="check" /> Accepted by {toShop}</span>
    : x.rejected_at ? <span className="chip bad"><Icon n="x" /> Rejected by {toShop}, back in {shop}</span>
    : <span className="chip bad"><Icon n="x" /> Cancelled</span>;
  const after = x.status === 'received' ? `. Accepted by ${x.received_by_name} on ${dt(x.received_at!)}`
    : x.rejected_at ? `. Rejected by ${x.rejected_by_name} on ${dt(x.rejected_at)}${x.received_note ? `: ${x.received_note}` : ''}`
    : x.status === 'cancelled' && x.received_note ? `. Cancelled: ${x.received_note}` : '';
  return (
    <div className="card p0">
      <div style={{ padding: '14px 16px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', borderBottom: '1px solid var(--line)' }}>
        <b style={{ fontSize: 17 }}>{x.no}</b><span className="chip"><Icon n="store" /> Transfer</span>{status}
        <span style={{ color: 'var(--muted)' }}>{shop} → {toShop}, sent by {x.created_by_name} on {dt(x.created_at)}</span><span className="sp" />
        {mine && pending ? <><button className="btn primary sm" disabled={acc.busy} onClick={() => void acc.accept(x)}><Icon n="check" /> Accept</button>
          <button className="btn sm" disabled={acc.busy} onClick={() => setReject(true)}><Icon n="x" /> Reject</button></> : null}
        {!mine && onCancel && pending ? <button className="btn sm" onClick={onCancel}><Icon n="x" /> Cancel</button> : null}
      </div>
      <Note i="doc" style={{ margin: '12px 16px 0' }}>Reason: {x.reason}{after}</Note>
      <div className="tw"><table className="t"><thead><tr><th>Item</th><th className="r">{x.status === 'received' ? 'Moved' : 'Sent'}</th>{worth ? <th className="r">Amount</th> : null}</tr></thead><tbody>
        {x.return_items.map((i) => { const p = byId.get(i.product_id); return <tr key={i.product_id}><td><b>{p?.name}</b><div className="code">{p?.sku}</div></td><td className="r"><b>{i.qty}</b> {p?.stock_unit}</td>{worth ? <td className="r nw"><b>{fCDF(worth([i]).cdf)}</b></td> : null}</tr>; })}
      </tbody></table></div>
      {worth ? <ReturnTotal v={worth(x.return_items)} /> : null}
      {reject ? <RejectTransfer x={x} from={shop} onClose={() => setReject(false)} /> : null}
    </div>
  );
}
/** Warehouse and Admin: returns coming back from the shops. Shop admin: send goods back. The Admin decides where returned
 *  goods go (with a central store, into it is one of the choices); the warehouse receives them into the store. */
export function Returns() {
  const { profile } = useAuth(), shopSide = profile!.role === 'shopadmin', noStore = useNoStore(), decides = profile!.role === 'admin';
  const rets = useReturns(), products = useProducts(), shops = useShops(), srs = useSupplierReturns(decides), transfers = !!useSettings().data?.features?.shop_transfers;
  const [recv, setRecv] = useState<ShopReturn | null>(null), [cancel, setCancel] = useState<ShopReturn | null>(null), [make, setMake] = useState(false);
  const byId = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  const shopName = (id?: string | null) => shops.data?.find((s) => s.id === id)?.name ?? '';
  const rtsOf = (id?: string | null) => { const r = id ? srs.data?.find((y) => y.id === id) : null; return r ? (r.status === 'cancelled' ? `${r.no} cancelled, goods back in the shop` : r.no) : undefined; };
  const list = [...(rets.data ?? [])].sort((x, y) => Number(y.status === 'pending') - Number(x.status === 'pending'));
  const pend = list.filter((x) => x.status === 'pending'), trf = (x: ShopReturn) => x.kind === 'transfer';
  const waiting = pend.filter((x) => !trf(x)).length, toMe = pend.filter((x) => trf(x) && x.to_shop_id === profile!.shop_id).length, onWay = pend.filter((x) => trf(x) && x.to_shop_id !== profile!.shop_id).length;
  const head = noStore
    ? shopSide ? ['Returns', 'Send damaged, expired or unsold goods back. They leave the shop stock when you send them; the Admin then decides where they go: back to the supplier, to another shop, or thrown away.']
      : ['Returns from shops', 'Goods the shops sent back. Count what came back, then decide where it goes: back to the supplier, to another shop, or thrown away.']
    : shopSide ? ['Returns', 'Send damaged, expired or unsold goods back. They leave the shop stock when you send them; the Admin then decides where they go: into the central store, back to the supplier, or to another shop.']
      : decides ? ['Returns from shops', 'Goods the shops sent back. Count what came back, then decide where it goes: into the central store, back to the supplier, to another shop, or thrown away.']
      : ['Returns from shops', 'Goods the shops sent back. Count what arrived and receive it into the store.'];
  return (
    <>
      <Head t={head[0]} s={head[1] + (transfers ? shopSide ? ' You can also send goods to another shop: it goes in when that shop accepts it.' : ' Transfers between shops (TRF) are accepted or rejected by the shop they go to.' : '')} a={shopSide ? <button className="btn primary" onClick={() => setMake(true)}><Icon n="truck" /> New return</button> : null} />
      {toMe ? <Note i="store" warn>{toMe} transfer{toMe > 1 ? 's' : ''} from another shop {toMe > 1 ? 'are' : 'is'} waiting for your approval: accept to add the goods to your stock, or reject to send them back.</Note> : null}
      {onWay ? <Note i="clock">{onWay} transfer{onWay > 1 ? 's are' : ' is'} waiting for the other shop to accept.</Note> : null}
      {waiting ? <Note i={noStore ? 'clock' : 'truck'} warn>{waiting} return{waiting > 1 ? 's are' : ' is'} {decides ? 'waiting for your decision' : !noStore && !shopSide ? 'on the way to the central store' : 'waiting for the Admin'}.</Note> : null}
      {list.length ? list.map((x) => <ReturnCard key={x.id} x={x} shop={shopName(x.shop_id)} toShop={shopName(x.to_shop_id)} noStore={noStore} byId={byId}
        rts={rtsOf(x.supplier_return_id)} decide={decides}
        onReceive={shopSide || trf(x) ? undefined : () => setRecv(x)} onCancel={trf(x) && profile!.role === 'whop' ? undefined : () => setCancel(x)} />) : <div className="card"><Empty i="truck" t={rets.isLoading ? 'Loading' : 'No returns yet'} /></div>}
      {make ? <NewReturn onClose={() => setMake(false)} /> : null}
      {recv ? decides ? <DecideReturn x={recv} shop={shopName(recv.shop_id)} byId={byId} store={!noStore} onClose={() => setRecv(null)} /> : <ReceiveReturn x={recv} byId={byId} onClose={() => setRecv(null)} /> : null}
      {cancel ? <CancelReturn x={cancel} onClose={() => setCancel(null)} /> : null}
    </>
  );
}

/** The Shop Admin sends goods back. With transfers between shops on, "Confirm" then asks where they go: back (the Admin
 *  or the central store), or to another shop, which accepts or rejects them. A transfer can send more than the shop
 *  holds: the rest goes on order (the shop's stock goes below 0). Goods sent back stop at what the shop holds. */
function NewReturn({ onClose }: { onClose: () => void }) {
  const { profile } = useAuth(), products = useProducts(), stock = useStock(profile!.shop_id), refresh = useRefresh(), toast = useToast(), a = useAction();
  const settings = useSettings(), shops = useShops(), noStore = useNoStore(), transfers = !!settings.data?.features?.shop_transfers;
  const [reason, setReason] = useState('');
  const [step, setStep] = useState<'items' | 'where'>('items'), [dest, setDest] = useState<'back' | 'shop' | ''>(''), [to, setTo] = useState('');
  const qty = useQtyLines({}, true), { pcsOf } = qty;   // decimals: kg of items sold by weight (0.5 kg), pcs counted by weight
  const at = useMemo(() => new Map((stock.data ?? []).map((r) => [r.product_id, r.qty])), [stock.data]);
  // with transfers on, every item can be chosen: what the shop does not have goes to the other shop on order
  const all = useMemo(() => (products.data ?? []).filter((p) => p.active && (transfers || (at.get(p.id) ?? 0) > 0)), [products.data, at, transfers]);
  const chosen = all.filter((p) => pcsOf(p) > 0), over = chosen.filter((p) => pcsOf(p) > (at.get(p.id) ?? 0));
  const has = (p: Product) => Math.max(0, at.get(p.id) ?? 0), onOrder = (p: Product) => pcsOf(p) - has(p);
  const ordTxt = over.map((p) => `${p.name} ${onOrder(p)} ${p.stock_unit}`).join(', ');
  const retCols = [{ th: 'In shop', td: (p: Product) => { const q = at.get(p.id) ?? 0; return q < 0 ? <span className="chip bad">{Math.abs(q)} on order</span> : <QtyCell p={p} q={q} cls={pcsOf(p) > q ? (transfers ? 'warn' : 'bad') : ''} />; } }];
  const others = (shops.data ?? []).filter((s) => s.active && s.id !== profile!.shop_id), target = others.find((s) => s.id === to);
  // what the goods are worth at selling price: shown all the time, from the first item to the last Confirm
  const byId = useMemo(() => new Map(all.map((p) => [p.id, p])), [all]), worth = useReturnValue(byId), total = worth?.(chosen.map((p) => ({ product_id: p.id, qty: pcsOf(p) })));
  const amtCols = [{ th: 'Amount', td: (p: Product) => { const q = pcsOf(p); return worth && q > 0 ? <b className="nw">{fCDF(worth([{ product_id: p.id, qty: q }]).cdf)}</b> : <span className="code">-</span>; } }];
  const units = q3(sum(chosen, pcsOf)), what = `${chosen.length} item${chosen.length === 1 ? '' : 's'}, ${units} units${total && chosen.length ? `, ${fCDF(total.cdf)}` : ''}`;
  const ctnBad = all.filter((p) => qty.bad(p));
  const check = () => {
    if (ctnBad.length) throw new Error(`${ctnBad[0].name}: ${per(ctnBad[0])} pcs to the carton, so the cartons must make whole pcs. Enter pcs instead`);
    if (!chosen.length) throw new Error('Enter a quantity for at least one item');
    if (over.length && !transfers) throw new Error('The shop does not have that many: ' + over.map((p) => p.name).join(', '));
  };
  const next = () => a.run(async () => { check(); if (reason.trim().length < 4) throw new Error('Write why the goods go'); setStep('where'); });
  const save = () => a.run(async () => {
    check();
    const tr = transfers && dest === 'shop';
    if (transfers && !dest) throw new Error('Choose where the goods go');
    if (tr && !target) throw new Error('Choose the shop');
    if (!tr && over.length) throw new Error(`Goods sent back stop at what the shop has. More than the shop has: ${over.map((p) => p.name).join(', ')}. Send them to another shop (on order), or lower the quantity`);
    const amt = total ? `, ${fCDF(total.cdf)}` : '';   // as shown when it was confirmed
    const r = await rpc<{ no: string }>('create_return', { p: { reason, to_shop_id: tr ? to : null, lines: chosen.map((p) => ({ product_id: p.id, qty: pcsOf(p) })) } });
    await refresh('returns', 'stock', 'audit');
    toast(tr ? `${r.no} sent to ${target!.name}${amt}: waiting for them to accept it${over.length ? `. On order: ${ordTxt}` : ''}` : `${r.no} sent back${amt}: the Admin decides where it goes`); onClose();
  });
  const where = step === 'where';
  const totalBox = <span id="rettotal" style={{ flex: '1 1 230px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><span style={{ color: 'var(--muted)', fontWeight: 700 }}>Total amount</span>
    <b style={{ fontSize: 20 }}>{total ? fCDF(total.cdf) : '-'}</b>{total ? <span className="code">{fUSD(total.usd)}</span> : null}</span>;
  const foot = where
    ? <>{totalBox}<button className="btn" onClick={() => { setStep('items'); a.setErr(''); }}>Back</button><button className="btn primary" id="retgo" disabled={a.busy || !dest || (dest === 'shop' && !target)} onClick={() => void save()}><Icon n="check" /> Confirm</button></>
    : <>{totalBox}<button className="btn" onClick={onClose}>Cancel</button>{transfers
      ? <button className="btn primary" id="retnext" disabled={a.busy || ctnBad.length > 0} onClick={() => void next()}><Icon n="check" /> Confirm</button>
      : <button className="btn primary" disabled={a.busy || ctnBad.length > 0} onClick={() => void save()}><Icon n="check" /> Send back</button>}</>;
  return (
    <Modal title={where ? 'Where do the goods go?' : 'Send goods back'} icon="truck" wide={where} xl={!where} onClose={onClose} foot={foot}>
      {where ? <>
        <Note i="doc">{what}. Reason: {reason.trim()}</Note>
        <div className="choices four" role="radiogroup" aria-label="Where the goods go">
          <button type="button" role="radio" aria-checked={dest === 'back'} disabled={!!over.length} className={`choice${dest === 'back' ? ' on' : ''}`} onClick={() => setDest('back')}>
            <Icon n={noStore ? 'exchange' : 'box'} /><b>{noStore ? 'Send back to the Admin' : 'To the central store'}</b><span>{over.length ? 'Only what the shop has can go back' : 'The Admin decides where they go'}</span></button>
          <button type="button" role="radio" aria-checked={dest === 'shop'} className={`choice${dest === 'shop' ? ' on' : ''}`} onClick={() => setDest('shop')}>
            <Icon n="store" /><b>To another shop</b><span>Goes into that shop's stock when it accepts</span></button>
        </div>
        {dest === 'shop' ? <div className="field"><label htmlFor="trfshop">Shop</label><select id="trfshop" className="input" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose the shop</option>
          {others.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>{others.length ? null : <span className="hint">There is no other shop.</span>}</div> : null}
        <Note i={dest === 'shop' ? 'store' : 'truck'} warn={!dest || (dest === 'shop' && !target)}>{!dest ? 'Choose where the goods go.'
          : dest === 'back' ? `${what} leave the shop stock now; the Admin decides where they go.`
          : target ? `${what} leave the shop stock now and wait for ${target.name} to accept them. If ${target.name} rejects them, they come back into your stock.` : 'Choose the shop.'}</Note>
        {over.length ? <Note i="alert" warn>On order, more than your shop has: <b id="trford">{ordTxt}</b>. Your stock of {over.length === 1 ? 'this item goes' : 'these items go'} below 0 and shows as on order until goods come in.</Note> : null}
      </> : <>
        {/* Enter in the reason goes to the item search; from there it works as goods in: Enter on an item goes to its
            quantity, Enter in the quantity back to the search, Up and Down from one item's quantity to the next */}
        <div className="field"><label>Reason</label><input id="retr" className="input" maxLength={120} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Damaged packaging, expired, not selling"
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('pscan')?.focus(); } }} /></div>
        {all.length ? <StockPicker all={all} qty={qty} codes={!!settings.data?.features?.barcode}
          cols={retCols} after={amtCols} qtyHead="Send back" aria={(p) => `Quantity ${p.name}`}
          warn={(p) => (pcsOf(p) > (at.get(p.id) ?? 0) ? (transfers ? `The shop has ${has(p)}: sent to another shop, ${onOrder(p)} go on order` : `More than the shop has (${at.get(p.id) ?? 0})`) : null)}
          sideTitle="To send back" sideNote={reason.trim() ? `Reason: ${reason.trim()}` : 'Write the reason above'} />
          : <div className="card"><Empty i="box" t={stock.isLoading || products.isLoading ? 'Loading' : 'No stock in the shop to send back'} /></div>}
        <Note i="truck" warn={!!over.length} style={{ marginTop: 12 }}>{what} leave the shop stock now{transfers ? '. Confirm, then choose where they go: back, or to another shop.' : '; the Admin decides where they go.'}{transfers && over.length ? ` More than the shop has (${ordTxt}): only a transfer to another shop can send these, on order.` : ''}</Note>
      </>}
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

function ReceiveReturn({ x, byId, onClose }: { x: ShopReturn; byId: Map<string, Product>; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction();
  const [got, setGot] = useState<Record<string, string>>(Object.fromEntries(x.return_items.map((i) => [i.product_id, String(i.qty)])));
  const [note, setNote] = useState('');
  const n = (pid: string) => countOf(got[pid]), short = x.return_items.filter((i) => n(i.product_id) < i.qty);
  const save = () => a.run(async () => {
    const r = await rpc<{ sent: number; received: number }>('receive_return', { p_id: x.id, p_lines: x.return_items.map((i) => ({ product_id: i.product_id, qty: n(i.product_id) })), p_note: note });
    await refresh('returns', 'products', 'audit'); toast(`${x.no} received: ${r.received} of ${r.sent} units back in the store`); onClose();
  });
  return (
    <Modal title={`Receive return ${x.no}`} icon="truck" wide onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> Receive into the store</button></>}>
      <Note i="box">Count what arrived; lower a line if goods are missing. What is missing is booked as a loss.</Note>
      <div className="tw"><table className="t"><thead><tr><th>Item</th><th className="r">Sent</th><th style={{ width: 150 }}>Arrived</th></tr></thead><tbody>
        {x.return_items.map((i) => { const p = byId.get(i.product_id); return <tr key={i.product_id}><td><b>{p?.name}</b></td><td className="r">{i.qty} {p?.stock_unit}</td><td><input className="input" type="number" min="0" step="any" inputMode="decimal" max={i.qty} value={got[i.product_id]} style={{ minHeight: 42 }} onChange={(e) => setGot({ ...got, [i.product_id]: e.target.value })} aria-label={`Arrived ${p?.name}`} /></td></tr>; })}
      </tbody></table></div>
      <div className="field" style={{ marginTop: 12 }}><label>Note {short.length ? '(required, what happened?)' : '(optional)'}</label><input className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}
type Dest = 'store' | 'supplier' | 'shop' | 'writeoff';
const DESTS: [Dest, string, string, string][] = [
  ['store', 'box', 'Into the central store', 'Back into the store stock'],
  ['supplier', 'exchange', 'Back to the supplier', 'What you owe them drops at item cost'],
  ['shop', 'store', 'To another shop', 'Goes into that shop\'s stock'],
  ['writeoff', 'trash', 'Throw away', 'Damaged or expired: booked as a loss'],
];
/** The Admin counts what came back and decides where it goes (into the central store only when there is one). */
function DecideReturn({ x, shop, byId, store, onClose }: { x: ShopReturn; shop: string; byId: Map<string, Product>; store: boolean; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction(), settings = useSettings();
  const suppliers = useSuppliers(), shops = useShops(), costs = useCosts(true);
  const [got, setGot] = useState<Record<string, string>>(Object.fromEntries(x.return_items.map((i) => [i.product_id, String(i.qty)])));
  const [dest, setDest] = useState<Dest | ''>(''), [sup, setSup] = useState(''), [to, setTo] = useState(''), [note, setNote] = useState(''), [print, setPrint] = useState(true);
  const cost = useMemo(() => new Map((costs.data ?? []).map((c) => [c.product_id, Number(c.cost_usd) || 0])), [costs.data]);
  const n = (pid: string) => countOf(got[pid]);
  const over = x.return_items.filter((i) => n(i.product_id) > i.qty), shortItems = x.return_items.filter((i) => n(i.product_id) < i.qty);
  const back = q3(sum(x.return_items, (i) => Math.min(n(i.product_id), i.qty))), missing = q3(sum(shortItems, (i) => i.qty - n(i.product_id)));
  const vBack = sum(x.return_items, (i) => Math.min(n(i.product_id), i.qty) * (cost.get(i.product_id) ?? 0)), vMissing = sum(shortItems, (i) => (i.qty - n(i.product_id)) * (cost.get(i.product_id) ?? 0));
  // suppliers of these items first
  const mine = new Set(x.return_items.map((i) => i.product_id));
  const sups = (suppliers.data ?? []).filter((s) => s.active).map((s) => ({ s, fits: (s.supplier_items ?? []).some((i) => mine.has(i.product_id)) }))
    .sort((p, q) => Number(q.fits) - Number(p.fits) || p.s.name.localeCompare(q.s.name));
  const supplier = sups.find((p) => p.s.id === sup)?.s, target = (shops.data ?? []).find((s) => s.id === to);
  const others = (shops.data ?? []).filter((s) => s.active && s.id !== x.shop_id);
  const effect = !dest ? 'Choose where the goods go.'
    : dest === 'supplier' ? (supplier ? `${back} units go back to ${supplier.name}. What you owe them drops by ${fUSD(vBack)} at item cost; settle the amount they credit under Accounts.` : 'Choose the supplier.')
    : dest === 'store' ? `${back} units go back into the central store stock.`
    : dest === 'shop' ? (target ? `${back} units go into the stock of ${target.name}.` : 'Choose the shop.')
    : `${back} units are thrown away, booked as a stock loss of ${fUSD(vBack)}.`;
  const save = () => a.run(async () => {
    if (!dest) throw new Error('Choose where the goods go');
    if (over.length) throw new Error('You cannot count more than was sent: ' + over.map((i) => byId.get(i.product_id)?.name).join(', '));
    const lines = x.return_items.map((i) => ({ product_id: i.product_id, qty: n(i.product_id) }));
    const r = await rpc<{ sent: number; received: number; supplier_return: string | null }>('decide_return', { p: { id: x.id, outcome: dest, lines, note, supplier_id: dest === 'supplier' ? sup || null : null, shop_id: dest === 'shop' ? to || null : null } });
    if (dest === 'supplier' && print && r.supplier_return) {
      printHTML(supplierReturnNoteHTML({ no: r.supplier_return, kind: 'return', reason: x.reason, note: `From ${x.no}, ${shop}`, created_at: new Date().toISOString(), created_by_name: '',
        supplier_return_items: lines.filter((l) => l.qty > 0) }, supplier?.name ?? '', settings.data?.company ?? {}, byId));
    }
    await refresh('returns', 'stock', 'products', 'sreturns', 'audit');
    toast(dest === 'store' ? `${x.no}: ${r.received} units back in the central store` : dest === 'supplier' ? `${x.no}: ${r.received} units back to ${supplier?.name} as ${r.supplier_return}` : dest === 'shop' ? `${x.no}: ${r.received} units moved to ${target?.name}` : `${x.no}: ${r.received} units thrown away`);
    onClose();
  });
  return (
    <Modal title={`Decide return ${x.no} from ${shop}`} icon="exchange" wide onClose={onClose}
      foot={<><button className="btn" onClick={onClose}>Not now</button><button className="btn primary" disabled={a.busy || !dest} onClick={() => void save()}><Icon n="check" /> Confirm</button></>}>
      <Note i="doc">Reason from the shop: {x.reason}</Note>
      <h4 className="step">1. Count what came back</h4>
      <div className="tw"><table className="t"><thead><tr><th>Item</th><th className="r">Sent</th><th style={{ width: 150 }}>Came back</th></tr></thead><tbody>
        {x.return_items.map((i) => { const p = byId.get(i.product_id); return <tr key={i.product_id}><td><b>{p?.name}</b><div className="code">{p?.sku}</div></td><td className="r">{i.qty} {p?.stock_unit}</td>
          <td><input className={`input${n(i.product_id) > i.qty ? ' bad' : ''}`} type="number" min="0" step="any" max={i.qty} inputMode="decimal" value={got[i.product_id]} style={{ minHeight: 42 }} onChange={(e) => setGot({ ...got, [i.product_id]: e.target.value })} aria-label={`Came back ${p?.name}`} /></td></tr>; })}
      </tbody></table></div>
      {missing > 0 ? <Note i="alert" warn style={{ marginTop: 10 }}>{missing} unit{missing === 1 ? ' is' : 's are'} missing: booked as a loss of {fUSD(vMissing)}. Write what happened in the note.</Note> : null}
      <h4 className="step">2. Where do the goods go?</h4>
      <div className={`choices${store ? ' four' : ''}`} role="radiogroup" aria-label="Where the goods go">
        {DESTS.filter(([k]) => store || k !== 'store').map(([k, i, t, sub]) => <button key={k} type="button" role="radio" aria-checked={dest === k} className={`choice${dest === k ? ' on' : ''}`} onClick={() => setDest(k)}><Icon n={i} /><b>{t}</b><span>{sub}</span></button>)}
      </div>
      <Note warn={!dest} i={dest ? DESTS.find((d) => d[0] === dest)![1] : 'exchange'}>{effect}</Note>
      {dest === 'supplier' ? <div className="frow" style={{ marginTop: 12 }}>
        <div className="field"><label htmlFor="dsup">Supplier</label><select id="dsup" className="input" value={sup} onChange={(e) => setSup(e.target.value)}><option value="">Choose the supplier</option>
          {sups.map(({ s, fits }) => <option key={s.id} value={s.id}>{s.name}{fits ? ' (supplies these items)' : ''}</option>)}</select></div>
        <label className="switch" style={{ alignSelf: 'center' }}><input type="checkbox" checked={print} onChange={(e) => setPrint(e.target.checked)} /><span>Print a return note for the supplier</span></label>
      </div> : null}
      {dest === 'shop' ? <div className="field" style={{ marginTop: 12 }}><label htmlFor="dshop">Shop</label><select id="dshop" className="input" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose the shop</option>
        {others.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>{others.length ? null : <span className="hint">There is no other shop.</span>}</div> : null}
      <div className="field" style={{ marginTop: 4 }}><label htmlFor="dnote">Note {missing > 0 ? '(required: what happened to the missing goods?)' : '(optional)'}</label><input id="dnote" className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      <div className="lerr">{a.err}</div>
    </Modal>
  );
}

function CancelReturn({ x, onClose }: { x: ShopReturn; onClose: () => void }) {
  const refresh = useRefresh(), toast = useToast(), a = useAction();
  const [r, setR] = useState('');
  const go = () => a.run(async () => { await rpc('cancel_return', { p_id: x.id, p_reason: r }); await refresh('returns', 'stock', 'audit'); toast(`${x.no} cancelled. The goods are back in the shop stock.`, 'warn'); onClose(); });
  return (
    <Modal title={`Cancel ${x.kind === 'transfer' ? 'transfer' : 'return'} ${x.no}`} icon="x" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Back</button><button className="btn danger" disabled={a.busy} onClick={() => void go()}><Icon n="x" /> Cancel return</button></>}>
      <p>The goods go back into the shop's stock.</p><div className="field"><label>Reason</label><input className="input" maxLength={80} value={r} onChange={(e) => setR(e.target.value)} autoFocus /></div><div className="lerr">{a.err}</div>
    </Modal>
  );
}

/** Statements for the warehouse: the stock ledgers of the store and each shop. The Shop Admin has no Statements tab. */
export function Books() {
  const ledgers = useLedgers();
  const s = 'Stock accounts at cost: the central store and each shop. Goods sent to a shop are booked against it when the shop receives them; sales and returns reduce it.';
  return (
    <>
      <Head t="Statements" s={s} />
      <StatementView ledgers={ledgers.data ?? []} loading={ledgers.isLoading} />
    </>
  );
}
