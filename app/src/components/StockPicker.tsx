// The item list of goods in, deliveries and returns to suppliers: scan or search and type quantities on the
// left, and on the right the lines entered so far, to check before confirming.
// With `repeat` (Add stock to shops), scanning an item that already has a quantity makes a new entry of it with its own
// quantity, highlighted, instead of adding to the first one, so a quantity typed before is never overwritten. Its
// entries are keyed "<item id>" and "<item id>#<n>"; the item's quantity is all its entries together.
import { memo, useDeferredValue, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../lib/icons';
import { findByCode, pickList, scanInQty } from '../lib/items';
import { Empty } from './ui';
import type { Product } from '../lib/types';

export type Line = { n: string; u: 'ctn' | 'pcs' };
export const per = (p: Product) => (!p.is_bundle && !p.by_weight && p.per_carton > 1 ? p.per_carton : 0);
export const blankLine = (p: Product): Line => ({ n: '', u: per(p) ? 'ctn' : 'pcs' });
export interface PickCol { th: ReactNode; td: (p: Product) => ReactNode }
export interface PickQty { lines: Record<string, Line>; setLine: (p: Product, patch: Partial<Line>, key?: string) => void; pcsOf: (p: Product) => number;
  /** goods in: quantities with decimals (kg, pcs by weight, cartons making whole pcs) */
  dec?: boolean }
/** The item an entry is of: "<id>" or "<id>#<n>" */
export const entryItem = (key: string) => key.split('#')[0];
/** A quantity to 3 decimals (kg, or pcs counted by weight), as the server keeps it. */
export const q3 = (n: number) => Math.round(n * 1000) / 1000;
/** The number typed in an entry: whole, or with `dec` (goods in) up to 3 decimals. */
const entryN = (l: Line, dec?: boolean) => Math.max(0, (dec ? q3(parseFloat(l.n.replace(',', '.'))) : parseInt(l.n)) || 0);
/** Pcs of one entry; with `dec` (goods in) a quantity can have decimals. */
export const entryPcs = (p: Product, l?: Line, dec?: boolean) => { if (!l) return 0; const n = entryN(l, dec); return l.u === 'ctn' && per(p) ? q3(n * per(p)) : n; };
/** Goods in: cartons with decimals must make whole pcs (1.5 ctn of 12 is 18 pcs; 1.3 ctn is not). */
export const entryBad = (p: Product, l?: Line) => { if (!l || l.u !== 'ctn' || !per(p)) return false; const v = entryPcs(p, l, true); return Math.abs(v - Math.round(v)) > 1e-6; };
const qtyText = (p: Product, l: Line, pcs: number, dec?: boolean) => (l.u === 'ctn' && per(p) ? `${entryN(l, dec)} ctn (${pcs} pcs)` : `${pcs} ${p.stock_unit}`);
/** Rows of the item list drawn at first; more on "Show more". */
const ROWS = 150;
/** An item entered, in the list on the right (with its repeat entries): drawn again only when one of its entries changes. */
type PickedProps = { p: Product; i: number; keys: string[]; ls: Line[]; total: number; on: string | null; w: string | null; dec?: boolean; go: (p: Product, k: string) => void; rm: (p: Product, k: string) => void };
const Picked = memo(function Picked({ p, i, keys, ls, total, on, w, dec, go, rm }: PickedProps) {
  return <>{keys.map((k, j) => (
    <div key={k} className={`prow ${on === k ? 'on' : ''} ${w ? 'bad' : ''} ${k !== p.id ? 'dup' : ''}`} onClick={() => go(p, k)}>
      <span className="no">{j === 0 ? i + 1 : ''}</span><div className="pn"><b>{p.name}</b><div className="pq">{qtyText(p, ls[j], entryPcs(p, ls[j], dec), dec)}</div>
        {keys.length > 1 && j === keys.length - 1 ? <div className="pq ptot">= {total} {p.stock_unit}</div> : null}{w && j === 0 ? <div className="pw">{w}</div> : null}</div>
      <button className="rm" onClick={(e) => { e.stopPropagation(); rm(p, k); }} title="Remove this line" aria-label={`Remove ${p.name}`}><Icon n="x" /></button></div>))}</>;
}, (a, b) => a.p === b.p && a.i === b.i && a.total === b.total && a.on === b.on && a.w === b.w && a.keys.join() === b.keys.join() && a.ls.every((l, j) => l === b.ls[j]));

export function StockPicker({ all, base, qty, cols, qtyHead, aria, sideTitle, sideNote, warn, badge, codes, initQ = '', repeat = false, after = [] }: {
  all: Product[]; base?: (p: Product) => boolean; qty: PickQty; cols: PickCol[]; qtyHead: string; aria: (p: Product) => string;
  sideTitle: string; sideNote?: ReactNode; warn?: (p: Product) => string | null; badge?: (p: Product) => ReactNode; codes: boolean; initQ?: string; repeat?: boolean;
  /** columns after the quantity (Receive goods: the Admin's unit price and amount) */
  after?: PickCol[];
}) {
  const { lines, setLine, pcsOf, dec } = qty;
  const ePcs = (p: Product, l?: Line) => entryPcs(p, l, dec);
  const [q, setQ] = useState(initQ), [on, setOn] = useState<string | null>(null), [miss, setMiss] = useState('');
  const scanIn = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null), before = useRef('');
  // the list follows the search a moment after the keys; a barcode being scanned (digits only) does not filter it, it is
  // found on Enter
  const qd = useDeferredValue(q), lq = codes && /^\d+$/.test(qd.trim()) ? '' : qd;
  const found = pickList(all, (p) => !base || base(p), (p) => pcsOf(p) > 0, lq);
  const byId = useMemo(() => new Map(all.map((p) => [p.id, p])), [all]);
  // an item's entries: the first one (its id), then any made by scanning it again (worked out once per change of the lines)
  const extraKeys = useMemo(() => { const m = new Map<string, string[]>(); if (repeat) for (const k of Object.keys(lines)) if (k.includes('#')) { const id = entryItem(k); m.set(id, [...(m.get(id) ?? []), k]); } return m; }, [lines, repeat]);
  const extras = (p: Product) => extraKeys.get(p.id) ?? [];
  const picked = useMemo(() => [...new Set(Object.keys(lines).map(entryItem))].map((id) => byId.get(id)).filter((p): p is Product => !!p && pcsOf(p) > 0), [lines, byId]); // eslint-disable-line react-hooks/exhaustive-deps
  // a long list draws its first rows only (hundreds of rows with boxes make every key slow); the lines entered are all on
  // the right, and the row being typed in is always drawn, at the top when it is further down
  const [limit, setLimit] = useState(ROWS);
  const rest = found.rest.slice(0, limit), more = found.rest.length - rest.length, onId = on ? entryItem(on) : null;
  const onP = onId && !found.hits.some((p) => p.id === onId) && !rest.some((p) => p.id === onId) ? byId.get(onId) : undefined;
  const hits = onP ? [onP, ...found.hits] : found.hits;
  // the cursor goes to the entry's quantity box; only the list scrolls to its row
  const reveal = (el: HTMLInputElement) => {
    const b = box.current; if (!b) return;
    const r = el.closest('tr')!.getBoundingClientRect(), c = b.getBoundingClientRect(), head = 44;
    if (r.top < c.top + head) b.scrollTop -= c.top + head - r.top; else if (r.bottom > c.bottom) b.scrollTop += r.bottom - c.bottom;
    el.focus({ preventScroll: true }); el.select();
  };
  const focusQty = (p: Product, key = p.id) => {
    setOn(key);
    setTimeout(() => { const el = document.getElementById('pq-' + key) as HTMLInputElement | null; if (el) reveal(el); }, 30);
  };
  // the Down and Up arrows go to the same box of the next or previous item in the list
  const arrows = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || !(e.target instanceof HTMLInputElement)) return;
    const td = e.target.closest('td'); let tr = td?.closest('tr') ?? null; if (!td || !tr) return;
    e.preventDefault();
    const ci = td.cellIndex;
    for (;;) {
      tr = (e.key === 'ArrowDown' ? tr.nextElementSibling : tr.previousElementSibling) as HTMLTableRowElement | null;
      if (!tr) return;
      const el = tr.cells[ci]?.querySelector('input');
      if (el) { const k = tr.querySelector<HTMLInputElement>('input[id^="pq-"]')?.id.slice(3); if (k) setOn(k); reveal(el); return; }
    }
  };
  // Down in the scan box: to the quantity of the first item in the list
  const firstQty = () => { const el = box.current?.querySelector<HTMLInputElement>('input[id^="pq-"]'); if (el) { setOn(el.id.slice(3)); reveal(el); } };
  // a scan (or Enter on a search) puts 1 in the item's unit, or adds 1 when it already has a quantity; with `repeat`, an
  // item that already has a quantity gets a new entry of 1 instead, so the quantity typed before stays as it is
  const add = (p: Product) => {
    if (repeat && pcsOf(p) > 0) { const key = `${p.id}#${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`; setLine(p, { n: '1', u: blankLine(p).u }, key); focusQty(p, key); return; }
    setLine(p, { n: String(pcsOf(p) > 0 ? q3((dec ? parseFloat(lines[p.id]?.n ?? '') : parseInt(lines[p.id]?.n ?? '')) || 0) + 1 : 1) }); focusQty(p);
  };
  const scan = () => {
    const code = q.trim(); if (!code) return;
    // the search as typed now (the list may still be a key behind)
    const p = findByCode(all, code) ?? pickList(all, (x) => !base || base(x), () => false, code, 1).hits[0];
    if (!p) { setMiss(/^\d{6,}$/.test(code) ? `No item has the barcode ${code}` : 'No item matches'); return; }
    setQ(''); setMiss(''); add(p);
  };
  // Enter goes to the next box on the line (Receive goods: the new price, the unit price), and from the last one back to
  // the scan box
  const next = (from: HTMLInputElement) => {
    const ins = [...(from.closest('tr')?.querySelectorAll<HTMLInputElement>('td.pafter input') ?? [])], nx = ins[ins.indexOf(from) + 1];
    if (nx) { nx.focus(); nx.select(); return; }
    setOn(null); scanIn.current?.focus();
  };
  const afterKey = (e: React.KeyboardEvent<HTMLTableCellElement>) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault(); next(e.target);
  };
  // Enter in a quantity box goes to the next box on the line, or back to the scan box; a barcode scanned into it by
  // mistake is handled as a scan
  const qtyKey = (p: Product, key = p.id) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const hit = scanInQty(all, e.currentTarget.value);
    if (hit) {
      const kept = hit.qty || before.current;
      if (hit.p.id === p.id && !repeat) { setLine(p, { n: String(q3((dec ? parseFloat(kept) : parseInt(kept)) || 0) + 1) }); focusQty(p); } else { setLine(p, { n: kept }, key); add(hit.p); }
      return;
    }
    next(e.currentTarget);
  };
  const entryRow = (p: Product, key: string, dup: boolean) => { const l = lines[key] ?? blankLine(p); return (
    <tr key={key} className={`${on === key ? 'on' : ''} ${dup ? 'dup' : ''}`}><td><b>{p.name}</b>{dup ? null : badge?.(p)}<div className="code">{p.sku}{per(p) ? ` · ${per(p)} pcs per carton` : ''}</div></td>
      {cols.map((c, i) => <td key={i} className="r">{dup ? null : c.td(p)}</td>)}
      <td><div className="pqty"><input id={'pq-' + key} className={`input${dec && entryBad(p, l) ? ' bad' : ''}`} type="number" min="0" step={dec ? 'any' : undefined} inputMode={dec ? 'decimal' : 'numeric'} placeholder="0" value={l.n} aria-label={aria(p)}
        aria-invalid={(dec && entryBad(p, l)) || undefined} title={dec && entryBad(p, l) ? `${l.n} ctn of ${per(p)} is not a whole number of pcs` : undefined}
        onFocus={(e) => { before.current = e.target.value; setOn(key); }} onChange={(e) => setLine(p, { n: e.target.value }, key)} onKeyDown={qtyKey(p, key)} />
        {per(p) ? <select className="input" value={l.u} onChange={(e) => setLine(p, { u: e.target.value as Line['u'] }, key)} aria-label={`Unit ${p.name}`}><option value="ctn">ctn</option><option value="pcs">pcs</option></select> : <span className="code">{p.stock_unit}</span>}</div></td>
      {after.map((c, i) => <td key={'a' + i} className="r pafter" onKeyDown={afterKey}>{dup ? null : c.td(p)}</td>)}</tr>); };
  // an item's row, then the entries made by scanning it again (highlighted); an emptied one goes once left
  const row = (p: Product) => [entryRow(p, p.id, false), ...extras(p).filter((k) => on === k || ePcs(p, lines[k]) > 0).map((k) => entryRow(p, k, true))];
  const units = q3(picked.reduce((s, p) => s + pcsOf(p), 0));
  // the item table is drawn again only when what it shows changes, not on every key of a barcode being scanned
  const table = useMemo(() => (hits.length || rest.length ? <table className="t"><thead><tr><th>Item</th>{cols.map((c, i) => <th key={i} className="r">{c.th}</th>)}<th style={{ width: 190 }}>{qtyHead}</th>{after.map((c, i) => <th key={'a' + i} className="r">{c.th}</th>)}</tr></thead><tbody>
          {hits.map(row)}{hits.length && rest.length ? <tr className="psep"><td colSpan={cols.length + after.length + 2}>Other items</td></tr> : null}{rest.map(row)}
          {more > 0 ? <tr className="psep"><td colSpan={cols.length + after.length + 2}><button className="btn sm" id="pmore" onClick={() => setLimit((n) => n + ROWS * 2)}>Show {Math.min(more, ROWS * 2)} more</button> <span className="code">{more} more items. Scan or search to find any item.</span></td></tr> : null}
        </tbody></table> : <Empty i="search" t="No items match" />), [lq, lines, on, limit, all, base, cols, after, badge, aria, repeat, dec]); // eslint-disable-line react-hooks/exhaustive-deps
  // the lines entered, on the right: each item drawn again only when its own entries change
  const act = useRef({ focusQty, setLine, setQ }); act.current = { focusQty, setLine, setQ };
  const goTo = useMemo(() => (p: Product, k: string) => { act.current.setQ(''); act.current.focusQty(p, k); }, []);
  const drop = useMemo(() => (p: Product, k: string) => act.current.setLine(p, { n: '' }, k), []);
  return (
    <div className="picker">
      <div className="pleft">
        <div className="search pscan"><Icon n="search" /><input id="pscan" ref={scanIn} autoFocus autoComplete="off" spellCheck={false} aria-label="Scan or search items" value={q}
          placeholder={codes ? 'Scan a barcode, or search by name, code or category' : 'Search by name, code or category, then press Enter'}
          onChange={(e) => { setQ(e.target.value); setMiss(''); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); scan(); } else if (e.key === 'ArrowDown') { e.preventDefault(); firstQty(); } }} />
          {q ? <button className="hclear" onClick={() => { setQ(''); scanIn.current?.focus(); }} aria-label="Clear the search"><Icon n="x" /></button> : null}</div>
        {miss ? <div className="lerr" role="alert">{miss}</div> : null}
        <div className="tw plist" ref={box} onKeyDown={arrows}>{table}</div>
      </div>
      <aside className="pside" id="picked" aria-label={sideTitle}>
        <div className="psh"><b>{sideTitle}</b><span className="chip">{picked.length}</span></div>
        <div className="psl">{picked.length ? picked.map((p, i) => { const keys = [p.id, ...extras(p)].filter((k) => ePcs(p, lines[k]) > 0), bad = dec && keys.some((k) => entryBad(p, lines[k]));
          return <Picked key={p.id} p={p} i={i} keys={keys} ls={keys.map((k) => lines[k]!)} total={pcsOf(p)} on={on && keys.includes(on) ? on : null} w={warn?.(p) ?? (bad ? `Cartons must make whole pcs (${per(p)} pcs per carton)` : null)} dec={dec} go={goTo} rm={drop} />; })
          : <Empty i="layers" t={codes ? 'Scan or find an item, then type the quantity' : 'Find an item, then type the quantity'} />}</div>
        <div className="pst"><b>{picked.length} item{picked.length === 1 ? '' : 's'}, {units} units</b>{sideNote ? <div className="code">{sideNote}</div> : null}</div>
      </aside>
    </div>
  );
}
