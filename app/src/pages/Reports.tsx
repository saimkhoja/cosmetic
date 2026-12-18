import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Icon } from '../lib/icons';
import { useAuth } from '../auth/AuthProvider';
import { operatorLabel, tillLabel, useCategories, useOperators, useRefresh, useReport, useSettings, useShifts, useShops, useTills } from '../data/queries';
import { bookRate, dt, fCDF, fUSD, ld, tm, today } from '../lib/format';
import { cashBookHTML, invUsd, printHTML, receiptHTML, reportHTML, shiftSlipHTML, type CashBook, type CategorySales, type Report, type Slip } from '../lib/print';
import { Bars, Dual2, Empty, Head, HList, Kpi, Modal, Note, useAction } from '../components/ui';
import { rows, rpc, supabase } from '../lib/supabase';
import type { Invoice } from '../lib/types';
import { CategoryChart, unitsText } from '../components/CategoryChart';
import { PromoReportModal } from './Vendeurs';
import { ExcelBtn, ItemSalesModal } from '../components/AdminReports';
import { monthEnd, monthsBack, monthsIn } from '../lib/reports';
import { OpenSalesModal } from '../components/OpenSales';

export default function Reports() {
  const { profile } = useAuth();
  const isAdmin = profile!.role === 'admin';
  // opened from the global search on an invoice: that day and that shop
  const [params] = useSearchParams(), day = /^\d{4}-\d{2}-\d{2}$/.test(params.get('day') ?? '') ? params.get('day')! : null;
  const [from, setFrom] = useState(day ?? ld(Date.now() - 6 * 864e5)), [to, setTo] = useState(day ?? today()), [shop, setShop] = useState(params.get('shop') ?? 'all');
  const [doc, setDoc] = useState<{ title: string; html: string; slip: boolean } | null>(null), [cat, setCat] = useState<CategorySales | null>(null), [avg, setAvg] = useState(false), [openSales, setOpenSales] = useState(false);
  const settings = useSettings(), shops = useShops(), cats = useCategories();
  const sid = isAdmin ? (shop === 'all' ? null : shop) : profile!.shop_id;
  const rep = useReport(from <= to ? from : to, from <= to ? to : from, sid);
  const r = rep.data, single = from === to;
  // Francs of the period in USD, at the period's own rate (its sales in USD over its sales in Francs)
  const toUsd = (v: number) => (r && r.total ? (v * r.total_usd) / r.total : v / (settings.data?.rate || 1));
  const shortUSD = (v: number) => (v >= 1e6 ? '$' + (v / 1e6).toFixed(1) + 'M' : v >= 1e4 ? '$' + Math.round(v / 1e3) + 'k' : '$' + Math.round(v));
  // with Vendeurs on, Sales opens its breakdown: cash sales and credit sales
  const splitOn = !!settings.data?.features?.vendeurs && !!r?.credit, [split, setSplit] = useState(false), [discs, setDiscs] = useState(false);
  const shopName = (id: string) => shops.data?.find((s) => s.id === id)?.name ?? '';
  const setRange = (k: string) => { const n = Date.now(), D = 864e5; setTo(today()); setFrom(k === 'today' ? today() : k === '7' ? ld(n - 6 * D) : k === '30' ? ld(n - 29 * D) : today().slice(0, 8) + '01');
    // whole months before this one: last month, the last 3 months
    if (k === 'last' || k === '3m') { setFrom(monthsBack(today(), k === 'last' ? 1 : 3)); setTo(monthEnd(monthsBack(today(), 1))); } };
  // the Shop Admin prints the shift end report with the passcode the Admin gave, for every till (combined) or one till
  // operator (by the name the Admin gave them): the sales that person made, on any till.
  // Today: the shift since the last one printed for that choice, then a new shift starts. A past day: the whole day.
  // A shift already printed can be printed again as it was.
  const [ask, setAsk] = useState(false), [code, setCode] = useState(''), [op, setOp] = useState(''), [again, setAgain] = useState(''), pa = useAction(), refresh = useRefresh();
  const tills = useTills(isAdmin ? null : profile!.shop_id, ask), ops = useOperators(isAdmin ? null : profile!.shop_id, ask), shifts = useShifts(ask && !isAdmin);
  const isToday = from === today(), opName = (id: string) => ops.data?.find((o) => o.id === id)?.name ?? 'This till operator';
  // each choice has its own shifts: all tills (no till, no person) or one person
  const mine = (x: { device_id: string | null; cashier_id: string | null }) => !x.device_id && (x.cashier_id ?? '') === op;
  const done = (shifts.data ?? []).filter((x) => mine(x) && x.day === from);
  const last = (shifts.data ?? []).find(mine);
  // the period the report covers: since the last report of this choice (or the start of the day) until now, or the whole
  // past day. Change time picks another start and end (the shop's clock): that only prints, the shift is not closed.
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const loc = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const startAt = isToday ? (last ? loc(new Date(last.to_at)) : from + 'T00:00') : from + 'T00:00', endAt = isToday ? loc(new Date()) : from + 'T23:59';
  const shown = (v: string) => dt(new Date(v).toISOString());
  const printSlip = () => pa.run(async () => {
    if (!code.trim()) throw new Error('Enter the passcode');
    if (period && (!period.from || !period.to)) throw new Error('Choose the start and the end');
    if (period && period.from >= period.to) throw new Error('The start must be before the end');
    const action = again ? 'reprint' : period ? 'period' : isToday ? 'close' : 'day';
    const res = await rpc<{ ok: boolean; error?: string; slip?: Slip; shift_no?: number; from?: string; to?: string; till?: string | null; operator?: string | null }>('shift_end_report',
      { p_code: code, p_action: action, p_device: null, p_user: op || null, p_day: action === 'day' ? from : null, p_shift: again || null,
        p_from: action === 'period' ? period!.from : null, p_to: action === 'period' ? period!.to : null });
    setCode('');
    if (!res.ok || !res.slip) throw new Error(res.error ?? 'Wrong passcode');
    const span = (a: string, b: string) => `${dt(a).split(',')[0] === dt(b).split(',')[0] ? tm(a) : dt(a)} to ${dt(a).split(',')[0] === dt(b).split(',')[0] ? tm(b) : dt(b)}`;
    const shift = action === 'period' ? `${dt(res.from!)} to ${dt(res.to!)}` : res.shift_no ? `${res.shift_no}, ${span(res.from!, res.to!)}${again ? ' (copy)' : ''}` : 'Whole day';
    const html = shiftSlipHTML(res.slip, profile!.username, action === 'period' || again ? ld(res.to!) : from, settings.data?.rate ?? 0,
      { till: res.till ? tillLabel(tills.data?.find((t) => t.code === res.till) ?? { code: res.till }) : null, operator: res.operator ?? null, shift, period: action === 'period' });
    setAsk(false); setAgain(''); setPeriod(null); if (action === 'close') void refresh('shifts');
    setDoc({ title: action === 'period' ? 'Sales report for a period' : res.shift_no ? `Shift end report, shift ${res.shift_no}` : 'Day end report', html, slip: true }); setTimeout(() => printHTML(html), 400);
  });
  // the Admin's cash report of one shop: every move of its cash drawers, CDF and USD side by side
  const cb = useAction();
  // the Shop Admin's monthly promo report: promo items given with cash sales and with goods on credit
  const [promo, setPromo] = useState(false), promoOn = !isAdmin && !!(settings.data?.features?.cash_promo || settings.data?.features?.vendeurs);
  const printCash = () => cb.run(async () => {
    if (!sid) return;
    const d = await rpc<CashBook>('cash_book', { p_from: from <= to ? from : to, p_to: from <= to ? to : from, p_shop: sid });
    const html = cashBookHTML(d, settings.data?.company ?? {}, profile!.name);
    setDoc({ title: 'Daily cash report', html, slip: false }); setTimeout(() => printHTML(html), 400);
  });
  const print = () => {
    if (!r) return;
    if (single && !isAdmin) { pa.setErr(''); setCode(''); setAgain(''); setAsk(true); return; }
    if (single) {
      // day end report: one slip per shop (all shops plus a total for the Admin)
      const slips = r.slips.map((s) => shiftSlipHTML(s, profile!.username, from, settings.data?.rate ?? 0));
      if (r.slips.length > 1) slips.push(shiftSlipHTML({ shop_name: 'All shops', n: r.n, value_fc: r.total, value_usd: r.total_usd, collected: r.slips.reduce((a, s) => a + s.collected, 0), returned: r.slips.reduce((a, s) => a + s.returned, 0), collected_usd: r.slips.reduce((a, s) => a + Number(s.collected_usd ?? 0), 0), collected_cdf: r.slips.reduce((a, s) => a + Number(s.collected_cdf ?? s.collected), 0), ...Object.fromEntries((['vendeur_usd', 'vendeur_cdf', 'fx_usd', 'fx_cdf', 'fx_n', 'exp_usd', 'exp_cdf'] as const).map((k) => [k, r.slips.reduce((a, s) => a + Number(s[k] ?? 0), 0)])) }, profile!.username, from, settings.data?.rate ?? 0));
      const html = slips.join('<div class="pagebreak"></div>');
      setDoc({ title: 'Day end report', html, slip: true }); setTimeout(() => printHTML(html), 400);
    } else {
      const html = reportHTML(r, settings.data?.company ?? {}, sid ? shopName(sid) : 'All shops', profile!.name, shopName, !sid, settings.data?.vat ?? 0);
      setDoc({ title: 'Sales report', html, slip: false }); setTimeout(() => printHTML(html), 400);
    }
  };
  return (
    <>
      <Head t="Sales report" s={isAdmin ? 'Pick the dates, then print. A single day, such as Today, prints the day end report for the shop. Choose a shop for its cash report: sales, credit collections, exchanges and expenses, in CDF and USD.' : 'Pick the dates, then print. A single day, such as Today, prints the shift end report for the shop, with the passcode the Admin gave you.'} a={<><button className="btn ghost" id="opensales" onClick={() => setOpenSales(true)} title="Sales open or parked at the tills, and sales cleared without being sold"><Icon n="lock" /> Not finished and cleared</button>{isAdmin ? <button className="btn ghost" id="avgsales" onClick={() => setAvg(true)}><Icon n="chart" /> Stock and average sales</button> : null}{isAdmin && sid ? <><button className="btn" disabled={!r} onClick={print}><Icon n="printer" /> {single ? 'Day end slip' : 'Sales report'}</button><button className="btn primary" id="cashrep" disabled={cb.busy} onClick={() => void printCash()}><Icon n="printer" /> Print cash report</button></>
        : <>{promoOn ? <button className="btn ghost" id="promorep2" onClick={() => setPromo(true)}><Icon n="gift" /> Promo report</button> : null}<button className="btn primary" disabled={!r} onClick={print}><Icon n="printer" /> {single ? 'Print day end report' : 'Print or save as PDF'}</button></>}</>} />
      <div className="card"><div className="rangebar">
        <div className="field"><label>From</label><input type="date" className="input" value={from} max={today()} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="field"><label>To</label><input type="date" className="input" value={to} max={today()} onChange={(e) => setTo(e.target.value)} /></div>
        {isAdmin ? <div className="field"><label>Shop</label><select className="input" value={shop} onChange={(e) => setShop(e.target.value)}><option value="all">All shops</option>{(shops.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div> : null}
        <div className="seg">{[['today', 'Today'], ['7', '7 days'], ['30', '30 days'], ['month', 'This month'], ...(isAdmin ? [['last', 'Last month'], ['3m', '3 months']] : [])].map(([k, l]) => <button key={k} onClick={() => setRange(k)}>{l}</button>)}</div>
      </div></div>
      {isAdmin && monthsIn(from <= to ? from : to, from <= to ? to : from) > 1 ? <Note i="chart" style={{ marginBottom: 12 }}>More than a month: see each item's stock and average sales per month for these dates{sid ? '' : ', all shops together and shop by shop'}. <button className="linkbtn" id="avgnote" onClick={() => setAvg(true)}>Stock and average sales by item</button></Note> : null}
      {cb.err ? <Note warn i="alert">{cb.err}</Note> : null}
      {split && r?.credit ? <SalesSplit r={r} sid={sid} shopName={shopName} onClose={() => setSplit(false)} /> : null}
      {discs && r && isAdmin ? <DiscountsModal from={r.from} to={r.to} sid={sid} shopName={shopName} toUsd={toUsd} onClose={() => setDiscs(false)} /> : null}
      {promo ? <PromoReportModal month={today().slice(0, 8) + '01'} shopName={shopName(profile!.shop_id ?? '')} onClose={() => setPromo(false)} /> : null}
      {!r ? <div className="card"><Empty i={rep.error ? 'alert' : 'refresh'} t={rep.error ? (rep.error as Error).message : 'Loading the report'} /></div> : <>
        <div className="kpis">
          {/* with Vendeurs on, the sales open their breakdown: cash sales and credit sales */}
          {(() => { const k = <Kpi i="receipt" l={splitOn ? 'Sales, VAT included · cash and credit ›' : 'Sales, VAT included'} tone="ok"><Dual2 b={fUSD(r.total_usd)} s={`${fCDF(r.total)} · ${r.n} invoices${r.capped ? ' · up to the shop limit' : ''}`} /></Kpi>;
            return splitOn ? <button type="button" className="kpibtn" id="salesplit" onClick={() => setSplit(true)} title="Cash sales and credit sales">{k}</button> : k; })()}
          <Kpi i="cart" l="Items sold"><Dual2 b={r.items} s={`${fUSD(r.n ? toUsd(r.total) / r.n : 0)} average sale (${fCDF(r.n ? r.total / r.n : 0)})`} /></Kpi>
          {/* the Admin opens the invoices that had a discount (the Shop Admin's invoices stay behind the Invoices passcode) */}
          {(() => { const open = isAdmin && r.disc > 0, k = <Kpi i="tag" l={open ? 'Discounts given ›' : 'Discounts given'} tone="warn"><Dual2 b={fUSD(toUsd(r.disc))} s={`${fCDF(r.disc)} · VAT ${fUSD(toUsd(r.vat))}`} /></Kpi>;
            return open ? <button type="button" className="kpibtn" id="discopen" onClick={() => setDiscs(true)} title="Invoices with a discount">{k}</button> : k; })()}
          {isAdmin ? <Kpi i="chart" l="Gross profit, after VAT on the margin"><Dual2 b={fUSD(r.profit_usd ?? 0)} s={fCDF((r.profit_usd ?? 0) * bookRate(settings.data))} /></Kpi> : <Kpi i="cash" l="Cash taken"><Dual2 b={fUSD(r.cash ? r.cash.usd : r.total_usd)} s={`${fCDF(r.cash ? r.cash.total : r.total)}${r.credit?.n ? ' · cash sales only' : ' · all sales are cash'}`} /></Kpi>}
        </div>
        {r.capped ? <Note i="lock" warn>These figures stop at the shop's limit for each day: the sales made after it are not counted here. Print the shift end report, with its passcode, for the real sales.</Note> : null}
        <div className="card"><h3><Icon n="chart" /> Sales by category</h3>
          {r.by_category ? <CategoryChart cats={r.by_category} names={(cats.data ?? []).map((c) => c.name)} onOpen={setCat} />
            : <Empty i="alert" t="Sales by category need the latest database update (migration 21 in the deploy guide)" />}</div>
        <div className="cols">
          <div className="card"><h3><Icon n="chart" /> Sales by day (USD)</h3>{r.by_day.length ? <Bars arr={r.by_day.slice(-14).map((d) => ({ label: d.day.slice(8) + '/' + d.day.slice(5, 7), val: d.v, txt: shortUSD(toUsd(d.v)) }))} /> : <Empty i="chart" t="No sales in these dates" />}</div>
          <div className="card"><h3><Icon n="box" /> Best sellers</h3><HList arr={r.top.slice(0, 8).map((x) => ({ name: x.name, val: x.val, txt: fUSD(toUsd(x.val)) }))} /></div>
          <div className="card"><h3><Icon n="users" /> By cashier</h3><HList arr={r.by_cashier.map((x) => ({ name: x.name, val: x.v, txt: fUSD(toUsd(x.v)) }))} /></div>
        </div>
        <div className="card p0"><div style={{ padding: '16px 16px 0' }}><h3><Icon n="receipt" /> Invoices in this period</h3></div>{r.invoices.length ? <div className="tw"><table className="t"><thead><tr><th>Invoice</th><th>Date</th>{!sid ? <th>Shop</th> : null}<th>Customer</th><th>Cashier</th><th className="r">Items</th><th className="r">Discount</th><th className="r">Total</th></tr></thead><tbody>
          {r.invoices.slice(0, 150).map((i) => <tr key={i.id}><td><b>{i.no}</b>{i.edited ? <> <span className="chip warn">Edited</span></> : null}{i.vendeur_id ? <> <span className="chip warn">Credit</span></> : null}</td><td>{dt(i.t)}</td>{!sid ? <td>{shopName(i.shop_id)}</td> : null}<td>{(i.vendeur_id ? i.vendeur || i.customer : i.customer) || '-'}</td><td>{i.cashier_name}</td><td className="r">{i.items}</td><td className="r">{i.disc ? fCDF(i.disc) : '-'}</td><td className="r"><b>{fCDF(i.total)}</b></td></tr>)}
        </tbody></table></div> : <Empty i="receipt" t="No invoices in these dates" />}</div>
      </>}
      {cat && r ? <Modal title={`${cat.category}: items sold`} icon="box" wide onClose={() => setCat(null)} foot={<button className="btn" onClick={() => setCat(null)}>Close</button>}>
        <p><b>{fUSD(toUsd(cat.val))}</b> ({fCDF(cat.val)}), {r.total ? Math.round((cat.val * 1000) / r.total) / 10 : 0}% of the sales from {r.from} to {r.to}{sid ? `, ${shopName(sid)}` : ''}. {cat.items.length} item{cat.items.length === 1 ? '' : 's'}, {cat.pcs} pcs. Amounts are after the invoice discounts, VAT included.</p>
        <div className="tw"><table className="t" id="catitems"><thead><tr><th>#</th><th>Item</th><th>Sold</th><th className="r">Pcs</th><th className="r">Amount</th><th className="r">Share</th></tr></thead><tbody>
          {cat.items.map((it, k) => <tr key={it.product_id}><td>{k + 1}</td><td><b>{it.name}</b></td><td>{unitsText(it.units)}</td>
            <td className="r">{it.pcs}{it.pieces ? <div className="code">+ {it.pieces} piece{it.pieces > 1 ? 's' : ''}</div> : null}</td>
            <td className="r nw"><b>{fUSD(toUsd(it.val))}</b><div className="code">{fCDF(it.val)}</div></td><td className="r">{cat.val ? Math.round((it.val * 1000) / cat.val) / 10 : 0}%</td></tr>)}
        </tbody></table></div>
      </Modal> : null}
      {ask ? <Modal title={isToday ? 'Shift end report' : 'Day end report'} icon="lock" onClose={() => { setAsk(false); setPeriod(null); }} foot={<><button className="btn" onClick={() => { setAsk(false); setPeriod(null); }}>Cancel</button><button className="btn primary" id="slipbtn" disabled={pa.busy} onClick={() => void printSlip()}><Icon n="printer" /> {again ? 'Print again' : period ? 'Print for this period' : isToday ? 'Print and start a new shift' : 'Print day end report'}</button></>}>
        <div className="field"><label htmlFor="sliptill">Till operator</label><select id="sliptill" className="input" value={op} onChange={(e) => { setOp(e.target.value); setAgain(''); }}>
          <option value="">All tills (combined)</option>{(ops.data ?? []).map((o) => <option key={o.id} value={o.id}>{operatorLabel(o)}</option>)}</select>
          <span className="hint">The names the Admin gave under Users. One person's report has the sales they made, on any till.</span></div>
        {isToday ? <>
          <div className="field"><label htmlFor="slipshift">Report</label><select id="slipshift" className="input" value={again} onChange={(e) => { setAgain(e.target.value); setPeriod(null); }}>
            <option value="">New: shift {done.length + 1}, sales since {last ? (last.day === from ? tm(last.to_at) : dt(last.to_at)) : 'the start of the day'}</option>
            {done.map((x) => <option key={x.id} value={x.id}>Print again: shift {x.shift_no}, {tm(x.from_at)} to {tm(x.to_at)} ({x.closed_by_name.split(' ')[0]})</option>)}</select></div>
        </> : null}
        {!again ? <div className="field" id="slipperiod"><label>Period</label>
          {period ? <>
            <div className="frow"><div className="field"><label htmlFor="perfrom">From</label><input id="perfrom" className="input" type="datetime-local" value={period.from} max={loc(new Date())} onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></div>
              <div className="field"><label htmlFor="perto">To</label><input id="perto" className="input" type="datetime-local" value={period.to} max={loc(new Date())} onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></div></div>
            <span className="hint"><button type="button" className="linkbtn" id="perback" onClick={() => setPeriod(null)}>{isToday ? 'Back to the shift' : 'Back to the whole day'}</button></span>
          </> : <div id="perdefault"><b>{shown(startAt)}</b> to <b>{isToday ? 'now' : shown(endAt)}</b>{isToday && !last ? ' (the start of the day)' : ''} <button type="button" className="linkbtn" id="perchange" onClick={() => setPeriod({ from: startAt, to: endAt })}><Icon n="clock" /> Change time</button></div>}</div> : null}
        {again ? null : period ? <Note i="clock">The sales made in this period, {op ? `${opName(op)} only` : 'every till together'}, by the time they were made. It only prints: no shift is closed{isToday ? ', the shift goes on' : ''}.</Note>
          : isToday ? <Note i="clock">{op ? `${opName(op)} only, on any till. ` : 'Every till together. '}After printing, a new shift starts for {op ? opName(op) : 'all tills combined'}: the next report has only the sales made after it. Sales today and the sales report keep the whole day.</Note>
          : <Note i="clock">The whole day, {op ? `${opName(op)} only` : 'every till together'}. No shift is closed.</Note>}
        <div className="field"><label htmlFor="slipcode">Passcode</label><input id="slipcode" className="input" type="password" inputMode="numeric" autoComplete="off" maxLength={15} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void printSlip(); } }} autoFocus /></div>
        <div className="lerr">{pa.err}</div>
        <Note i="shield">It needs the connection.</Note>
      </Modal> : null}
      {openSales ? <OpenSalesModal from={from <= to ? from : to} to={from <= to ? to : from} shop={sid} onClose={() => setOpenSales(false)} /> : null}
      {avg ? <ItemSalesModal init={{ from: from <= to ? from : to, to: from <= to ? to : from, shop }} onClose={() => setAvg(false)} /> : null}
      {doc ? <Modal title={doc.title} icon="doc" wide={!doc.slip} onClose={() => setDoc(null)} foot={<><button className="btn" onClick={() => setDoc(null)}>Close</button>{doc.slip ? null : <ExcelBtn html={doc.html} name={doc.title} />}<button className="btn primary" onClick={() => printHTML(doc.html)}><Icon n="printer" /> Print</button></>}>
        <div className={doc.slip ? 'rwrap' : ''} id="slips" style={doc.slip ? { display: 'grid', gap: 14 } : undefined} dangerouslySetInnerHTML={{ __html: doc.html }} /></Modal> : null}
    </>
  );
}

/** Sales: cash and credit. The three cards choose the list: the cash sale invoices, each vendeur's credit, or every
 *  invoice together; each list ends with its totals. */
function SalesSplit({ r, sid, shopName, onClose }: { r: Report; sid: string | null; shopName: (id: string) => string; onClose: () => void }) {
  const [view, setView] = useState<'cash' | 'credit' | 'all'>('all');
  const credit = r.credit!, cash = r.cash ?? { n: 0, total: 0, usd: 0 };
  const list = r.invoices.filter((i) => (view === 'all' ? true : view === 'cash' ? !i.vendeur_id : !!i.vendeur_id));
  const want = view === 'cash' ? cash.n : view === 'credit' ? credit.n : r.n;
  const card = (k: typeof view, el: ReactNode) => <button type="button" className={'kpibtn' + (view === k ? ' on' : '')} id={'split' + k} aria-pressed={view === k} onClick={() => setView(k)}>{el}</button>;
  const tot = (l: string, n: number, cdf: number, usd: number) => <tr className="sumrow"><td colSpan={sid ? 3 : 4}><b>{l}</b> <span className="code">{n} invoice{n === 1 ? '' : 's'}</span></td>{view === 'all' ? <td /> : null}<td className="r nw"><b>{fUSD(usd)}</b><div className="code">{fCDF(cdf)}</div></td></tr>;
  return (
    <Modal title="Sales: cash and credit" icon="receipt" wide onClose={onClose} foot={<button className="btn" onClick={onClose}>Close</button>}>
      <p className="code">{r.from === r.to ? r.from : `${r.from} to ${r.to}`}{sid ? `, ${shopName(sid)}` : ', all shops'}</p>
      <div className="kpis" id="splitkpis">
        {card('cash', <Kpi i="cash" l="Cash sales" tone="ok"><Dual2 b={fUSD(cash.usd)} s={`${fCDF(cash.total)} · ${cash.n} invoices`} /></Kpi>)}
        {card('credit', <Kpi i="wallet" l="Credit sales to vendeurs" tone="warn"><Dual2 b={fUSD(credit.usd)} s={`${fCDF(credit.total)} at the internal rate · ${credit.n} invoices`} /></Kpi>)}
        {card('all', <Kpi i="receipt" l="All sales"><Dual2 b={fUSD(cash.usd + credit.usd)} s={`${r.n} invoices`} /></Kpi>)}
      </div>
      {view === 'credit' ? (r.by_vendeur ?? []).length ? <div className="tw"><table className="t" id="splitvend"><thead><tr><th>Vendeur</th><th className="r">Invoices</th><th className="r">On credit</th><th className="r">Share</th></tr></thead><tbody>
        {r.by_vendeur!.map((v) => <tr key={v.name}><td><b>{v.name}</b></td><td className="r">{v.n}</td><td className="r nw"><b>{fUSD(v.usd)}</b><div className="code">{fCDF(v.total)}</div></td><td className="r">{credit.usd ? Math.round((v.usd * 1000) / credit.usd) / 10 : 0}%</td></tr>)}
      </tbody></table></div> : <Empty i="wallet" t="No credit sales in these dates" />
        : !list.length ? <Empty i="receipt" t={view === 'cash' ? 'No cash sales in these dates' : 'No sales in these dates'} />
        : <div className="tw"><table className="t" id="splitlist"><thead><tr><th>Invoice</th><th>Date</th>{!sid ? <th>Shop</th> : null}<th>{view === 'all' ? 'Customer / vendeur' : 'Customer'}</th>{view === 'all' ? <th>Sale</th> : null}<th className="r">Amount</th></tr></thead><tbody>
          {list.map((i) => <tr key={i.id}><td><b>{i.no}</b>{i.edited ? <> <span className="chip warn">Edited</span></> : null}</td><td className="nw">{dt(i.t)}</td>{!sid ? <td>{shopName(i.shop_id)}</td> : null}
            <td>{(i.vendeur_id ? i.vendeur || i.customer : i.customer) || '-'}<div className="code">{i.cashier_name}</div></td>
            {view === 'all' ? <td>{i.vendeur_id ? <span className="chip warn">Credit</span> : <span className="chip ok">Cash</span>}</td> : null}
            <td className="r nw"><b>{fUSD(invUsd(r, i))}</b><div className="code">{fCDF(i.total)}</div></td></tr>)}
          {view === 'all' ? <>{tot('Cash sales', cash.n, cash.total, cash.usd)}{tot('Credit sales', credit.n, credit.total, credit.usd)}{tot('TOTAL', r.n, r.total, cash.usd + credit.usd)}</> : tot('TOTAL', cash.n, cash.total, cash.usd)}
        </tbody></table></div>}
      {view !== 'credit' && list.length < want ? <Note i="alert" warn style={{ marginTop: 12 }}>The newest {list.length} of {want} invoices are listed; the totals count them all. Pick fewer days to list every invoice.</Note> : null}
      <Note i="wallet" style={{ marginTop: 12 }}>A credit sale counts at what the vendeur owes in USD; cash sales at the rate the till took dollars. What vendeurs paid back is in the shift end report and on Vendeurs.</Note>
    </Modal>
  );
}

/** The Admin's list of the invoices of the period that had a discount, newest first, each with View to see the invoice. */
function DiscountsModal({ from, to, sid, shopName, toUsd, onClose }: { from: string; to: string; sid: string | null; shopName: (id: string) => string; toUsd: (v: number) => number; onClose: () => void }) {
  const settings = useSettings(), shops = useShops();
  const [view, setView] = useState<Invoice | null>(null);
  const list = useQuery({
    queryKey: ['invoices', 'discounts', from, to, sid], staleTime: 0,
    queryFn: async () => {
      let q = supabase.from('invoices').select('*, items:invoice_items(line_no,product_id,name,unit,mult,piece,qty,price,line,price_usd,line_usd), edits:invoice_edits(at,by_name,reason,from_total,to_total)')
        .gt('disc', 0).gte('t', new Date(from + 'T00:00:00').toISOString()).lt('t', new Date(new Date(to + 'T00:00:00').getTime() + 864e5).toISOString()).order('t', { ascending: false }).limit(1000);
      if (sid) q = q.eq('shop_id', sid);
      const l = rows<Invoice>(await q);
      l.forEach((i) => { i.items.sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0)); i.edits?.sort((a, b) => a.at.localeCompare(b.at)); i.synced = true; });
      return l;
    },
  });
  const invs = list.data ?? [];
  const total = invs.reduce((a, i) => a + Number(i.disc), 0);
  const shop = view ? shops.data?.find((s) => s.id === view.shop_id) : undefined;
  return (
    <>
      <Modal title="Discounts given" icon="tag" xl onClose={onClose} foot={<button className="btn" onClick={onClose}>Close</button>}>
        <p className="code">{from === to ? from : `${from} to ${to}`}{sid ? `, ${shopName(sid)}` : ', all shops'}</p>
        {list.isLoading ? <Empty i="refresh" t="Loading the invoices" /> : list.error ? <Note warn i="alert">{(list.error as Error).message}</Note> : !invs.length ? <Empty i="tag" t="No invoices with a discount in these dates" /> : <>
          <p><b>{invs.length}</b> invoice{invs.length === 1 ? '' : 's'} with a discount, <b>{fUSD(toUsd(total))}</b> ({fCDF(total)}) in all.</p>
          <div className="tw"><table className="t" id="disclist"><thead><tr><th>Invoice</th><th className="dw">Date</th>{!sid ? <th className="dw">Shop</th> : null}<th className="dw">Customer</th><th className="dw">Cashier</th><th className="r dw">Before discount</th><th className="r">Discount</th><th className="r dw">Total</th><th /></tr></thead><tbody>
            {invs.map((i) => <tr key={i.id}><td><b>{i.no}</b>{i.edits?.length ? <> <span className="chip warn">Edited</span></> : null}
                {/* on a phone the details go under the number, so View stays in sight */}
                <div className="code dn">{dt(i.t)}{!sid ? ` · ${shopName(i.shop_id)}` : ''}<br />{i.customer || '-'} · {i.cashier_name}<br />Before {fCDF(i.gross)} · <b>Total {fCDF(i.total)}</b></div></td>
              <td className="nw dw">{dt(i.t)}</td>{!sid ? <td className="dw">{shopName(i.shop_id)}</td> : null}<td className="dw">{i.customer || '-'}</td><td className="dw">{i.cashier_name}</td>
              <td className="r nw dw">{fCDF(i.gross)}</td><td className="r nw"><b>{fCDF(i.disc)}</b><div className="code">{i.gross ? Math.round((i.disc * 1000) / i.gross) / 10 : 0}%</div></td><td className="r nw dw"><b>{fCDF(i.total)}</b></td>
              <td className="r"><button className="btn sm" onClick={() => setView(i)}><Icon n="eye" /> View</button></td></tr>)}
          </tbody></table></div>
          {(list.data ?? []).length >= 1000 ? <Note i="alert" warn>Only the newest 1000 are shown. Pick fewer days to see the rest.</Note> : null}
        </>}
      </Modal>
      {view && shop && settings.data ? <Modal title={'Invoice ' + view.no} icon="receipt" onClose={() => setView(null)} foot={<button className="btn" onClick={() => setView(null)}>Close</button>}>
        <div className="rwrap" dangerouslySetInnerHTML={{ __html: receiptHTML(view, settings.data.company, shop, { copy: 'client', dup: true, cash: !!settings.data.features?.cash_change }) }} />
        {view.edits?.length ? <Note i="edit" warn>Edited {view.edits.length} time{view.edits.length > 1 ? 's' : ''}. Last change by {view.edits.at(-1)!.by_name} on {dt(view.edits.at(-1)!.at)}: {view.edits.at(-1)!.reason}</Note> : null}
      </Modal> : null}
    </>
  );
}
