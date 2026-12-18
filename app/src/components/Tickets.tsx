// Price tickets for the shelves: pick items and copies, then print on a label printer or the receipt printer's roll.
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../lib/icons';
import { fCDF, toCDF } from '../lib/format';
import { fitTickets, ticketList, printEach, printHTML, type TicketLayout, type TicketUnit } from '../lib/print';
import { unitLabel, unitsOf } from '../lib/units';
import { findByCode, searchTexts } from '../lib/items';
import { Empty, goTo, Modal, Note } from './ui';
import type { Product } from '../lib/types';

/** Rows of the item list drawn at first; more on "Show more". */
const ROWS = 150;

export function TicketsModal({ products, rate, shopName, onClose }: { products: Product[]; rate: number; shopName: string; onClose: () => void }) {
  const [q, setQ] = useState(''), [n, setN] = useState<Record<string, string>>({}), [layout, setLayout] = useState<TicketLayout>(() => { try { const v = localStorage.getItem('sim.tickets'); return v === 'label' || v === 'roll' || v === 'rollsm' ? v : 'shelf'; } catch { return 'shelf'; } });
  const [units, setUnits] = useState<TicketUnit[]>(() => { try { const v = JSON.parse(localStorage.getItem('sim.ticketunits') ?? 'null'); return Array.isArray(v) && v.length ? v : ['pcs', 'dzn', 'carton']; } catch { return ['pcs', 'dzn', 'carton']; } });
  const toggle = (u: TicketUnit) => { const n = units.includes(u) ? units.filter((x) => x !== u) : [...units, u]; setUnits(n); try { localStorage.setItem('sim.ticketunits', JSON.stringify(n)); } catch { /* not saved */ } };
  const has = (p: Product) => unitsOf(p).some((u) => units.includes((u.u === 'set' || u.piece ? 'pcs' : u.u) as TicketUnit));
  const qd = useDeferredValue(q), ql = qd.trim().toLowerCase();
  const copies = (id: string) => Math.max(0, Math.min(200, parseInt(n[id]) || 0));
  const chosen = products.filter((p) => copies(p.id) > 0 && has(p)), skipped = products.filter((p) => copies(p.id) > 0 && !has(p));
  // every item matching is in the list, so "1 of each shown" can take the whole catalogue; the search narrows it. Only the
  // first rows are drawn (thousands take seconds); "Show more" draws more
  const tx = searchTexts(products);
  const list = useMemo(() => products.filter((p, i) => copies(p.id) > 0 || !ql || tx[i].includes(ql)), [products, tx, n, ql]); // eslint-disable-line react-hooks/exhaustive-deps
  const [shown, setShown] = useState(ROWS);
  useEffect(() => setShown(ROWS), [ql]);
  // a barcode scanned (or a code typed) into the search, then Enter: one more ticket for that item, the box cleared for the next scan
  const scanBox = useRef<HTMLInputElement>(null);
  const [scanned, setScanned] = useState<{ ok: boolean; t: string } | null>(null);
  const scan = () => {
    const c = q.trim(); if (!c) return;
    const cl = c.toLowerCase(), hit = findByCode(products, c);
    const found = hit ? [] : products.filter((_, i) => tx[i].includes(cl)), p = hit ?? (found.length === 1 ? found[0] : null);
    // not found: the text stays selected, so the next scan replaces it
    if (!p) { setScanned({ ok: false, t: `No single item matches ${c}` }); scanBox.current?.select(); return; }
    setN((m) => ({ ...m, [p.id]: String(Math.min(200, (parseInt(m[p.id]) || 0) + 1)) })); setQ('');
    setScanned({ ok: true, t: `${p.name}: ${Math.min(200, copies(p.id) + 1)} ticket${copies(p.id) + 1 === 1 ? '' : 's'}` });
  };
  const total = chosen.reduce((s, p) => s + copies(p.id), 0);
  const docs = useMemo(() => (chosen.length ? ticketList(chosen.map((p) => ({ p, copies: copies(p.id) })), rate, layout, shopName, units) : []), [n, products, rate, layout, shopName, units]); // eslint-disable-line react-hooks/exhaustive-deps
  const html = docs.join('<div class="pagebreak"></div>');
  // on the receipt printer each ticket is a print job of its own, so a printer that cuts at the end of a job cuts
  // under every ticket; label printers take them all in one job, a label per page
  const [job, setJob] = useState<{ i: number; n: number } | null>(null), stop = useRef(false);
  const print = async () => {
    if (layout === 'label' || docs.length < 2) { printHTML(html); return; }
    stop.current = false; setJob({ i: 1, n: docs.length });
    try { await printEach(docs, (i) => { if (stop.current) return false; setJob({ i: i + 1, n: docs.length }); return true; }); } finally { setJob(null); }
  };
  const prev = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (prev.current) fitTickets(prev.current); }, [html]);
  const pick = (l: TicketLayout) => { setLayout(l); try { localStorage.setItem('sim.tickets', l); } catch { /* not saved */ } };
  return (
    <Modal title="Print price tickets" icon="tag" wide onClose={onClose} foot={<><button className="btn" onClick={onClose}>Close</button>{job ? <button className="btn" id="tstop" onClick={() => { stop.current = true; }}>Stop printing (ticket {job.i} of {job.n})</button>
        : <button className="btn primary" id="tprint" disabled={!total} onClick={() => void print()}><Icon n="printer" /> Print {total} ticket{total === 1 ? '' : 's'}</button>}</>}>
      <div className="toolbar"><div className="seg"><button className={layout === 'shelf' ? 'on' : ''} onClick={() => pick('shelf')}>Shelf ticket, receipt printer 72 mm</button><button className={layout === 'label' ? 'on' : ''} onClick={() => pick('label')}>Label printer, 50 x 30 mm</button><button className={layout === 'roll' ? 'on' : ''} onClick={() => pick('roll')}>Receipt printer, big 100 x 70 mm</button><button className={layout === 'rollsm' ? 'on' : ''} onClick={() => pick('rollsm')}>Receipt printer, small 70 x 35 mm</button></div>
        <button className="btn sm" onClick={() => setN(Object.fromEntries(list.map((p) => [p.id, '1'])))}>1 of each shown</button>{chosen.length ? <button className="btn sm" onClick={() => setN({})}>Clear</button> : null}</div>
      <div className="field"><label>Prices on the ticket</label><div className="mchips" id="tunits">{([['pcs', 'Pcs'], ['half dzn', 'Half dozen'], ['dzn', 'Dozen'], ['carton', 'Carton']] as [TicketUnit, string][]).map(([u, l]) => <label key={u} className="chip" style={{ padding: '8px 12px', fontSize: 14, ...(units.includes(u) ? { background: 'var(--btn)', color: '#fff' } : {}) }}><input type="checkbox" checked={units.includes(u)} onChange={() => toggle(u)} /> {l}</label>)}</div>
        <span className="hint">Tick one or more. Each ticket shows only the ticked prices the item has.</span></div>
      <div className="toolbar" style={{ marginBottom: 10 }}><div className="search" style={{ maxWidth: 'none' }}><Icon n="search" /><input id="tscan" ref={scanBox} placeholder="Scan a barcode, or find items" value={q} onChange={(e) => { setQ(e.target.value); setScanned(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); scan(); } else if (e.key === 'ArrowDown') { e.preventDefault(); goTo(document.querySelector<HTMLInputElement>('[aria-label^="Tickets for"]')); } }} autoFocus /></div>
        <span className="chip" id="tcount">{ql ? `${list.length} of ${products.length} items` : `All ${products.length} items`}</span>
        {scanned ? <span className={`chip ${scanned.ok ? 'ok' : 'bad'}`} id="tscanned"><Icon n={scanned.ok ? 'check' : 'alert'} /> {scanned.t}</span> : null}</div>
      <div className="tw" style={{ maxHeight: '36vh', overflow: 'auto', border: '1px solid var(--line)', borderRadius: 12 }}>
        {list.length ? <table className="t"><thead><tr><th>Item</th><th>Prices</th><th style={{ width: 110 }}>Tickets</th></tr></thead><tbody>
          {list.slice(0, shown).map((p) => <tr key={p.id}><td><b>{p.name}</b><div className="code">{p.sku}</div></td><td className="code">{unitsOf(p).map((u) => `${unitLabel(u)} ${fCDF(toCDF(u.usd, rate))}`).join(' · ')}</td>
            <td><input className="input" type="number" min="0" max="200" placeholder="0" style={{ minHeight: 40 }} value={n[p.id] ?? ''} onChange={(e) => setN({ ...n, [p.id]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); goTo(scanBox.current); } }} aria-label={`Tickets for ${p.name}`} /></td></tr>)}
          {list.length > shown ? <tr><td colSpan={3}><button className="btn sm" id="tmore" onClick={() => setShown((x) => x + ROWS)}>Show {Math.min(ROWS, list.length - shown)} more</button> <span className="code">{list.length - shown} more items. Scan or search to find any item.</span></td></tr> : null}
        </tbody></table> : <Empty i="search" t="No items match" />}
      </div>
      {skipped.length ? <Note i="alert" warn style={{ marginTop: 12 }}>No ticked price for: {skipped.map((p) => p.name).join(', ')}. Tick another unit to print them.</Note> : null}
      {html ? <div className="tprev" ref={prev} style={{ marginTop: 12 }} dangerouslySetInnerHTML={{ __html: html }} /> : <Note i="tag" style={{ marginTop: 12 }}>Enter how many tickets you want for each item. Prices are today's shop prices in Francs, from the Admin's price list.</Note>}
    </Modal>
  );
}
