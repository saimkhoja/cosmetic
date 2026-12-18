// The Shop Admin's and the Admin's view of the sales not finished at the tills (open on a till or parked) and of the sales
// cleared without being sold: what was on them, who, when and on which till. A sale left open can be closed with a reason.
import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Icon } from '../lib/icons';
import { dt, fCDF } from '../lib/format';
import { rpc } from '../lib/supabase';
import { Empty, Modal, Note, useAction, useToast } from './ui';

interface Line { name: string; unit: string; qty: number; price: number; line: number }
interface Row { id: string; status: 'open' | 'parked' | 'cleared' | 'abandoned'; shop_id: string; shop_name: string; till: string | null; user_name: string; customer: string; lines: Line[]; total: number; items: number; started_at: string; updated_at?: string; closed_at?: string; closed_by_name?: string; reason?: string | null }
interface Data { now: string; open: Row[]; closed: Row[] }
/** A sale untouched for this long is shown as left open. */
const STALE = 2 * 3600_000;

export function OpenSalesModal({ from, to, shop, onClose }: { from: string; to: string; shop: string | null; onClose: () => void }) {
  const toast = useToast(), a = useAction();
  const q = useQuery({ queryKey: ['open_sales', from, to, shop], staleTime: 0, queryFn: () => rpc<Data>('open_sales_list', { p_from: from, p_to: to, p_shop: shop }) });
  const [show, setShow] = useState<string | null>(null), [closing, setClosing] = useState<Row | null>(null), [why, setWhy] = useState('');
  const d = q.data, all = !shop, now = d ? new Date(d.now).getTime() : Date.now();
  const sum = (l: Row[]) => l.reduce((s, r) => s + Number(r.total), 0);
  const close = () => a.run(async () => {
    if (!why.trim()) throw new Error('Give the reason');
    await rpc('open_sale_abandon', { p_id: closing!.id, p_reason: why.trim() });
    toast(`Sale for ${closing!.customer || 'a walk-in customer'} closed`); setClosing(null); setWhy(''); void q.refetch();
  });
  const lines = (r: Row, cols: number) => show === r.id ? <tr><td colSpan={cols} style={{ background: 'var(--bg)' }}>
    <table className="t" style={{ margin: 0 }}><tbody>{r.lines.map((l, i) => <tr key={i}><td>{l.name}</td><td className="r nw">{l.qty} {l.unit}</td><td className="r nw">{fCDF(l.price)}</td><td className="r nw"><b>{fCDF(l.line)}</b></td></tr>)}</tbody></table></td></tr> : null;
  const view = (r: Row) => <button className="btn sm" onClick={() => setShow(show === r.id ? null : r.id)}><Icon n="eye" /> {show === r.id ? 'Hide' : 'Items'}</button>;
  const who = (r: Row) => <>{r.user_name}<div className="code">{[all ? r.shop_name : '', r.till ? 'Till ' + r.till : ''].filter(Boolean).join(' · ')}</div></>;
  const openCols = 7, closedCols = 7;
  return (
    <>
      <Modal title="Sales not finished and cleared sales" icon="lock" xl onClose={onClose} foot={<button className="btn" onClick={onClose}>Close</button>}>
        {q.isLoading ? <Empty i="refresh" t="Loading" /> : q.error ? <Note warn i="alert">{/could not find the function/i.test((q.error as Error).message) ? 'This needs the latest database update (migration 77 in the deploy guide).' : (q.error as Error).message}</Note> : d ? <>
          <h3 style={{ marginTop: 0 }}><Icon n="pause" /> Not finished now ({d.open.length})</h3>
          {d.open.length ? <div className="tw"><table className="t" id="opennow"><thead><tr><th>Started</th><th>Till operator</th><th>Customer</th><th>State</th><th className="r">Items</th><th className="r">Total</th><th /></tr></thead><tbody>
            {d.open.map((r) => { const stale = now - new Date(r.updated_at ?? r.started_at).getTime() > STALE; return <Fragment key={r.id}>
              <tr><td className="nw">{dt(r.started_at)}{r.updated_at ? <div className="code">last change {dt(r.updated_at)}</div> : null}</td><td>{who(r)}</td><td>{r.customer || '-'}</td>
                <td>{r.status === 'parked' ? <span className="chip">Parked</span> : <span className="chip ok">On the till</span>}{stale ? <> <span className="chip warn">Left open</span></> : null}</td>
                <td className="r">{r.items}</td><td className="r nw"><b>{fCDF(r.total)}</b></td>
                <td className="r nw">{view(r)} <button className="btn sm" onClick={() => { setWhy(''); a.setErr(''); setClosing(r); }}><Icon n="x" /> Close</button></td></tr>
              {lines(r, openCols)}</Fragment>; })}
            <tr className="sumrow"><td colSpan={4}><b>TOTAL</b> <span className="code">{d.open.length} sale{d.open.length === 1 ? '' : 's'}</span></td><td className="r"><b>{d.open.reduce((s, r) => s + Number(r.items), 0)}</b></td><td className="r nw"><b>{fCDF(sum(d.open))}</b></td><td /></tr>
          </tbody></table></div> : <Empty i="pause" t="No sale is open or parked at the tills" />}
          <h3 style={{ marginTop: 18 }}><Icon n="trash" /> Cleared without being sold, {from === to ? from : `${from} to ${to}`} ({d.closed.length})</h3>
          {d.closed.length ? <div className="tw"><table className="t" id="opencleared"><thead><tr><th>Cleared</th><th>Till operator</th><th>Customer</th><th>How</th><th className="r">Items</th><th className="r">Total</th><th /></tr></thead><tbody>
            {d.closed.map((r) => <Fragment key={r.id}>
              <tr><td className="nw">{dt(r.closed_at!)}<div className="code">started {dt(r.started_at)}</div></td><td>{who(r)}</td><td>{r.customer || '-'}</td>
                <td>{r.status === 'abandoned' ? <>Closed by {r.closed_by_name}<div className="code">{r.reason}</div></> : <><span className="chip bad">Cleared</span><div className="code">{r.reason || 'the Clear button'}{r.closed_by_name && r.closed_by_name !== r.user_name ? `, by ${r.closed_by_name}` : ''}</div></>}</td>
                <td className="r">{r.items}</td><td className="r nw"><b>{fCDF(r.total)}</b></td><td className="r">{view(r)}</td></tr>
              {lines(r, closedCols)}</Fragment>)}
            <tr className="sumrow"><td colSpan={4}><b>TOTAL</b> <span className="code">{d.closed.length} sale{d.closed.length === 1 ? '' : 's'}</span></td><td className="r"><b>{d.closed.reduce((s, r) => s + Number(r.items), 0)}</b></td><td className="r nw"><b>{fCDF(sum(d.closed))}</b></td><td /></tr>
          </tbody></table></div> : <Empty i="check" t="No sale was cleared in these dates" />}
          <Note i="shield" style={{ marginTop: 12 }}>A sale stays on its till through a refresh, a restart or a new version of the app, until it is sold, parked or cleared. Each sale cleared without being sold is listed here and in the activity log, with its items. "Left open": nothing changed on it for 2 hours.</Note>
        </> : null}
      </Modal>
      {closing ? <Modal title="Close a sale left open" icon="x" onClose={() => setClosing(null)} foot={<><button className="btn" onClick={() => setClosing(null)}>Cancel</button><button className="btn primary" id="abandonbtn" disabled={a.busy} onClick={() => void close()}>Close the sale</button></>}>
        <p style={{ marginTop: 0 }}>{closing.status === 'parked' ? 'Parked' : 'On the till'} since {dt(closing.started_at)}, {closing.user_name}: <b>{closing.customer || 'walk-in customer'}</b>, {closing.items} items, <b>{fCDF(closing.total)}</b>. Nothing is sold; it leaves the till's Parked list, and the reason goes in the activity log.</p>
        <div className="field"><label htmlFor="abwhy">Reason</label><input id="abwhy" className="input" maxLength={200} value={why} onChange={(e) => setWhy(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void close(); } }} autoFocus /></div>
        <div className="lerr">{a.err}</div>
      </Modal> : null}
    </>
  );
}
