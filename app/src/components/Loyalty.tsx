// Loyalty cards: Rewards in the till's payment window, and the Admin's list of cards.
import { Fragment, useEffect, useRef, useState } from 'react';
import { Icon } from '../lib/icons';
import { rpc } from '../lib/supabase';
import { dt, fCDF } from '../lib/format';
import { Empty, Modal, Note, useAction } from './ui';

export interface LoyaltyCard { id: string; no: string; name: string; phone: string; points: number; opening_points?: number; created_at?: string; created_by_name?: string | null; last_used_at?: string | null; shop_name?: string | null }
/** What Rewards adds to a sale: the card, the points used and their value off the total, and the points it earns. */
export interface RewardsOut { no: string; points_used: number; point_value: number; pts_cdf: number; earned: number; balance: number }

/** points as shown: 1,376.50 */
export const fPts = (n: number) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** a card number: 1 to 15 digits */
export const cardNoOk = (t: string) => /^\d{1,15}$/.test(t.trim());
/** points as typed: 0 or more with at most 2 decimals, else null */
export const ptsOf = (t: string) => { const s = t.trim().replace(',', '.'); if (!s) return 0; if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) return null; return Number(s); };
/** A range of invoice amounts (CDF, both ends included) and the reward percentage of an invoice in it. The Admin sets them. */
export interface LoyaltyRange { id: string; start_cdf: number; end_cdf: number; reward_pct: number }
/** The range an amount falls in, if any. */
export const rangeOf = (paid: number, ranges: LoyaltyRange[]) => ranges.find((r) => paid >= Number(r.start_cdf) && paid <= Number(r.end_cdf)) ?? null;
/** The points a sale earns, as the server counts them: its total (after points used) x the reward % of its range
 *  / the value of 1 point, rounded to whole points. E.g. 53,001 CDF at 5% with 1 point = 90 CDF: 2,650.05 / 90 = 29.44, so 29. */
export const earnedOn = (paid: number, ranges: LoyaltyRange[], pointValue: number) => {
  const r = paid > 0 && pointValue > 0 ? rangeOf(paid, ranges) : null;
  return r ? Math.round((paid * Math.round(Number(r.reward_pct) * 100)) / (10000 * pointValue)) : 0;
};

/** Points used on a sale, checked: the card's balance, and never all of the sale. */
export function rewardsCheck(card: LoyaltyCard | null, used: string, total: number, pointValue: number, ranges: LoyaltyRange[]) {
  const pu = ptsOf(used);
  if (pu === null) return { err: 'Type the points used, e.g. 50 or 12.50', ptsCdf: 0, earned: 0, pu: 0 };
  if (pu > 0 && !card) return { err: 'Find the card first: type its number and press Enter', ptsCdf: 0, earned: 0, pu };
  if (card && pu > Number(card.points)) return { err: `Only ${fPts(card.points)} points on this card: ${fPts(pu)} cannot be used`, ptsCdf: 0, earned: 0, pu };
  const ptsCdf = Math.round(pu * pointValue);
  if (pu > 0 && ptsCdf >= total) return { err: `Points pay part of a sale, not all of it: use less than ${fPts(Math.floor((total / pointValue) * 100) / 100)} points`, ptsCdf: 0, earned: 0, pu };
  return { err: '', ptsCdf, earned: card ? earnedOn(total - ptsCdf, ranges, pointValue) : 0, pu };
}

/** Rewards in the payment window: the card by its number (Enter), a new card, the points used and the points earned. */
export function Rewards({ total, pointValue, onChange }: { total: number; pointValue: number; onChange: (r: { out: RewardsOut | null; err: string; ptsCdf: number }) => void }) {
  const [no, setNo] = useState(''), [card, setCard] = useState<LoyaltyCard | null>(null), [used, setUsed] = useState('0'), [msg, setMsg] = useState('');
  const [adding, setAdding] = useState<{ no: string; name: string; phone: string } | null>(null);
  const [ranges, setRanges] = useState<LoyaltyRange[]>([]);
  const look = useAction(), mk = useAction(), noIn = useRef<HTMLInputElement>(null);
  const R = rewardsCheck(card, used, total, pointValue, ranges);
  useEffect(() => { noIn.current?.focus(); if (navigator.onLine) rpc<LoyaltyRange[]>('loyalty_ranges').then(setRanges, () => undefined); }, []);
  useEffect(() => {
    onChange({ err: R.err, ptsCdf: R.ptsCdf, out: card && !R.err ? { no: card.no, points_used: R.pu, point_value: pointValue, pts_cdf: R.ptsCdf, earned: R.earned, balance: Math.round((Number(card.points) - R.pu + R.earned) * 100) / 100 } : null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card, used, total, pointValue, R.err, R.ptsCdf, R.earned]);
  const find = () => look.run(async () => {
    setMsg(''); const n = no.trim();
    if (!cardNoOk(n)) throw new Error('A loyalty card number is 1 to 15 digits');
    if (!navigator.onLine) throw new Error('No internet: the card cannot be looked up now');
    const c = await rpc<LoyaltyCard | null>('loyalty_card', { p_no: n });
    setCard(c); setUsed('0');
    if (!c) setMsg(`No card ${n}. Press New to make it for this customer.`);
  });
  const create = () => mk.run(async () => {
    if (!adding) return;
    if (!cardNoOk(adding.no)) throw new Error('A loyalty card number is 1 to 15 digits');
    if (!navigator.onLine) throw new Error('No internet: a new card cannot be made now');
    const c = await rpc<LoyaltyCard>('loyalty_new', { p: { no: adding.no.trim(), name: adding.name, phone: adding.phone } });
    setCard(c); setNo(c.no); setUsed('0'); setAdding(null); setMsg(`Card ${c.no} made. This sale earns its first points.`);
  });
  return (
    <div className="rewards" id="rewards">
      <div className="rw-row">
        <div className="rw-no">
          <label htmlFor="rwno">Loyalty card number</label>
          <div className="rw-find"><input id="rwno" ref={noIn} className="input" inputMode="numeric" autoComplete="off" maxLength={15} placeholder="Type or scan, then Enter" value={no}
            onChange={(e) => { setNo(e.target.value.replace(/\D/g, '')); if (card) { setCard(null); setUsed('0'); } setMsg(''); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void find(); } }} />
            <button type="button" id="rwnew" className="btn" onClick={() => setAdding({ no: card ? '' : no, name: '', phone: '' })}><Icon n="plus" /> New</button></div>
          {card ? <div className="rw-card" id="rwcard"><b>Bal. {fPts(card.points)}</b><span>{card.name || 'No name'}{card.phone ? ` (${card.phone})` : ''}</span></div> : null}
          {look.err || msg ? <div className={look.err ? 'lerr' : 'hint'}>{look.err || msg}</div> : null}
        </div>
        <div className="rw-pts">
          <div className="field"><label htmlFor="rwused">Points used</label><input id="rwused" className="input" inputMode="decimal" autoComplete="off" disabled={!card} value={used}
            onFocus={(e) => e.target.select()} onChange={(e) => setUsed(e.target.value.replace(/[^\d.,]/g, ''))} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} /></div>
          <div className="field"><label>Points earned</label><output id="rwearned" className="input rw-out">{fPts(R.earned)}</output></div>
        </div>
      </div>
      {R.err && card ? <div className="lerr" id="rwerr">{R.err}</div> : R.ptsCdf > 0 ? <div className="hint" id="rwoff">{fPts(R.pu)} points × {fCDF(pointValue)} = <b>{fCDF(R.ptsCdf)}</b> off this sale</div> : null}
      {adding ? <div className="rw-newcard" id="rwnewcard">
        <b>New loyalty card</b>
        <div className="frow">
          <div className="field"><label htmlFor="rwnno">Card number</label><input id="rwnno" className="input" inputMode="numeric" maxLength={15} autoComplete="off" value={adding.no} autoFocus onChange={(e) => setAdding({ ...adding, no: e.target.value.replace(/\D/g, '') })} placeholder="1 to 15 digits" /></div>
          <div className="field"><label htmlFor="rwnname">Customer name (optional)</label><input id="rwnname" className="input" maxLength={60} value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="rwnphone">Contact number (optional)</label><input id="rwnphone" className="input" inputMode="tel" maxLength={20} value={adding.phone} onChange={(e) => setAdding({ ...adding, phone: e.target.value })} placeholder="+243 …" /></div>
        </div>
        <div className="lerr">{mk.err}</div>
        <div className="rw-acts"><button type="button" className="btn" onClick={() => setAdding(null)}>Cancel</button><button type="button" id="rwnsave" className="btn primary" disabled={mk.busy} onClick={() => void create()}><Icon n="check" /> Create card</button></div>
      </div> : null}
    </div>
  );
}

/** The Admin's new card: its number, the customer, and the points the customer already has (opening balance). */
function NewCardForm({ onDone, onCancel }: { onDone: (c: LoyaltyCard) => void; onCancel: () => void }) {
  const [f, setF] = useState({ no: '', name: '', phone: '', opening: '' }), a = useAction();
  const save = () => a.run(async () => {
    if (!cardNoOk(f.no)) throw new Error('A loyalty card number is 1 to 15 digits');
    const op = ptsOf(f.opening);
    if (op === null) throw new Error('Enter the opening points, 0 or more, with at most 2 decimals (e.g. 376 or 376.50)');
    onDone(await rpc<LoyaltyCard>('loyalty_new', { p: { no: f.no.trim(), name: f.name, phone: f.phone, opening_points: op } }));
  });
  return (
    <div className="rw-newcard" id="lcnew" style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}>
      <b>New loyalty card</b>
      <div className="frow">
        <div className="field"><label htmlFor="lcnno">Card number</label><input id="lcnno" className="input" inputMode="numeric" maxLength={15} autoComplete="off" autoFocus placeholder="1 to 15 digits" value={f.no} onChange={(e) => setF({ ...f, no: e.target.value.replace(/\D/g, '') })} /></div>
        <div className="field"><label htmlFor="lcnop">Opening balance (points)</label><input id="lcnop" className="input" inputMode="decimal" autoComplete="off" placeholder="0" value={f.opening} onChange={(e) => setF({ ...f, opening: e.target.value.replace(/[^\d.,]/g, '') })} />
          <span className="hint">Points the customer already has. Sales at the till add to them and use them.</span></div>
      </div>
      <div className="frow">
        <div className="field"><label htmlFor="lcnname">Customer name (optional)</label><input id="lcnname" className="input" maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="lcnphone">Contact number (optional)</label><input id="lcnphone" className="input" inputMode="tel" maxLength={20} placeholder="+243 …" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
      </div>
      <div className="lerr">{a.err}</div>
      <div className="rw-acts"><button type="button" className="btn" onClick={onCancel}>Cancel</button><button type="button" id="lcnsave" className="btn primary" disabled={a.busy} onClick={() => void save()}><Icon n="check" /> Create card</button></div>
    </div>
  );
}

/** The Admin's list of loyalty cards: number, customer, opening and current points, where and when it was made. New card adds one. */
export function LoyaltyCardsModal({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState(''), [d, setD] = useState<{ cards: LoyaltyCard[]; count: number; points: number } | null>(null), a = useAction();
  const [adding, setAdding] = useState(false), [made, setMade] = useState(''), [n, setN] = useState(0);
  useEffect(() => { const t = setTimeout(() => void a.run(async () => setD(await rpc('loyalty_cards', { p_find: q }))), 250); return () => clearTimeout(t); }, [q, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal title="Loyalty cards" icon="gift" wide onClose={onClose} foot={<button className="btn" onClick={onClose}>Close</button>}>
      {adding ? <NewCardForm onCancel={() => setAdding(false)} onDone={(c) => { setAdding(false); setMade(`Card ${c.no} made${c.name ? ' for ' + c.name : ''}, with ${fPts(c.points)} points.`); setQ(''); setN((x) => x + 1); }} />
        : <button type="button" id="lcnewbtn" className="btn primary" style={{ marginBottom: 12 }} onClick={() => { setMade(''); setAdding(true); }}><Icon n="plus" /> New card</button>}
      {made ? <Note i="check">{made}</Note> : null}
      <div className="field"><label htmlFor="lcq">Search</label><input id="lcq" className="input" placeholder="Card number, name or phone" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={!adding} /></div>
      {d ? <Note i="gift">{d.count} {d.count === 1 ? 'card' : 'cards'}, {fPts(d.points)} points on them in all.</Note> : null}
      <div className="lerr">{a.err}</div>
      {d?.cards.length ? <div className="tw"><table className="t" id="lclist"><thead><tr><th>Card</th><th>Customer</th><th className="r">Opening</th><th className="r">Points now</th><th>Made</th><th>Last used</th></tr></thead><tbody>
        {d.cards.map((c) => <tr key={c.id}><td><b>{c.no}</b></td><td>{c.name || '-'}{c.phone ? <div className="code">{c.phone}</div> : null}</td><td className="r nw">{Number(c.opening_points) ? fPts(Number(c.opening_points)) : '-'}</td><td className="r nw"><b>{fPts(c.points)}</b></td>
          <td className="nw">{c.created_at ? dt(c.created_at) : ''}<div className="code">{[c.shop_name ?? 'Admin', c.created_by_name].filter(Boolean).join(', ')}</div></td><td className="nw">{c.last_used_at ? dt(c.last_used_at) : '-'}</td></tr>)}
      </tbody></table></div> : d ? <Empty i="gift" t={q ? 'No card matches' : 'No loyalty cards yet. Make one with New card, or at the till in Rewards.'} /> : null}
    </Modal>
  );
}

/** A whole CDF amount as typed (spaces and commas allowed), else null */
const cdfOf = (t: string) => { const x = t.replace(/[\s,]/g, ''); return /^\d{1,13}$/.test(x) ? Number(x) : null; };
const RNG = { start: 'lrs', end: 'lre', pts: 'lrp' } as const;

/** The Admin's Reward point ranges: an invoice whose total is from Start to End (CDF) earns its total x the reward % / the value of 1 point.
 *  New adds a row: type Start, Enter, End, Enter, Reward %, Enter (or Save). Edit changes the selected row; Delete removes it; Find shows the range of an amount. */
export function LoyaltyRangesModal({ pointValue, onClose }: { pointValue: number; onClose: () => void }) {
  const [list, setList] = useState<LoyaltyRange[] | null>(null), [sel, setSel] = useState(''), [find, setFind] = useState(''), [finding, setFinding] = useState(false);
  const [ed, setEd] = useState<{ id: string; start: string; end: string; pts: string } | null>(null), [done, setDone] = useState('');
  const a = useAction(), sv = useAction();
  const load = () => a.run(async () => setList(await rpc<LoyaltyRange[]>('loyalty_ranges')));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ed) (document.getElementById(RNG.start) as HTMLInputElement | null)?.select(); }, [ed?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const amt = cdfOf(find), hit = finding && amt !== null && list ? rangeOf(amt, list) : null;
  const shown = (list ?? []).filter((r) => !finding || amt === null || r.id === hit?.id);
  const cur = list?.find((r) => r.id === sel) ?? null;
  const startNew = () => { setDone(''); const last = list?.length ? list[list.length - 1] : null; setEd({ id: '', start: last ? String(Number(last.end_cdf) + 1) : '1', end: '', pts: '' }); setSel(''); };
  const startEdit = (r: LoyaltyRange | null) => { if (!r) return; setDone(''); setSel(r.id); setEd({ id: r.id, start: String(r.start_cdf), end: String(r.end_cdf), pts: String(Number(r.reward_pct)) }); };
  const save = () => sv.run(async () => {
    if (!ed) return;
    const st = cdfOf(ed.start), en = cdfOf(ed.end), pt = ptsOf(ed.pts);
    if (st === null) throw new Error('Type the start of the range in CDF, a whole number');
    if (en === null) throw new Error('Type the end of the range in CDF, a whole number');
    if (en < st) throw new Error(`The end of the range (${fCDF(en)}) is below its start (${fCDF(st)})`);
    if (pt === null || !ed.pts.trim() || pt > 100) throw new Error('Type the reward percentage, 0 to 100, e.g. 5 or 8.50');
    const r = await rpc<LoyaltyRange>('save_loyalty_range', { p: { id: ed.id || null, start_cdf: st, end_cdf: en, reward_pct: pt } });
    setDone(`${ed.id ? 'Changed' : 'Saved'}: ${fCDF(r.start_cdf)} to ${fCDF(r.end_cdf)}, reward ${fPts(r.reward_pct)}%.`);
    setEd(null); setSel(r.id); await load();
  });
  const del = () => sv.run(async () => {
    if (!cur || !confirm(`Delete the range ${fCDF(cur.start_cdf)} to ${fCDF(cur.end_cdf)} (reward ${fPts(cur.reward_pct)}%)? Sales in it will earn no points.`)) return;
    await rpc('delete_loyalty_range', { p_id: cur.id });
    setDone(`Deleted: ${fCDF(cur.start_cdf)} to ${fCDF(cur.end_cdf)}.`); setSel(''); await load();
  });
  // Enter moves Start → End → Reward % → Save; Esc cancels
  const keys = (next: string | null) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (next) { const el = document.getElementById(next) as HTMLInputElement | null; el?.focus(); el?.select(); } else void save(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEd(null); sv.setErr?.(''); }
  };
  const edRow = (n: number) => ed ? <tr className="on" id="lredit"><td>{n}</td>
    <td><input id={RNG.start} className="input" inputMode="numeric" autoComplete="off" placeholder="Start (CDF)" value={ed.start} onFocus={(e) => e.target.select()} onChange={(e) => setEd({ ...ed, start: e.target.value.replace(/[^\d\s,]/g, '') })} onKeyDown={keys(RNG.end)} /></td>
    <td><input id={RNG.end} className="input" inputMode="numeric" autoComplete="off" placeholder="End (CDF)" value={ed.end} onChange={(e) => setEd({ ...ed, end: e.target.value.replace(/[^\d\s,]/g, '') })} onKeyDown={keys(RNG.pts)} /></td>
    <td><input id={RNG.pts} className="input" inputMode="decimal" autoComplete="off" placeholder="Reward %" value={ed.pts} onChange={(e) => setEd({ ...ed, pts: e.target.value.replace(/[^\d.,]/g, '') })} onKeyDown={keys(null)} /></td></tr> : null;
  return (
    <Modal title="Reward point ranges" icon="gift" wide onClose={onClose} foot={<button className="btn" onClick={onClose}>Close</button>}>
      <div className="lr-bar">
        <button type="button" id="lrfind" className={`btn ${finding ? 'primary' : ''}`} onClick={() => { setFinding(!finding); setFind(''); }}><Icon n="search" /> Find</button>
        <button type="button" id="lrnew" className="btn" disabled={!!ed} onClick={startNew}><Icon n="plus" /> New</button>
        <button type="button" id="lredit-btn" className="btn" disabled={!!ed || !cur} onClick={() => startEdit(cur)}><Icon n="edit" /> Edit</button>
        <button type="button" id="lrdel" className="btn" disabled={!!ed || !cur || sv.busy} onClick={() => void del()}><Icon n="trash" /> Delete</button>
      </div>
      {finding ? <div className="field"><label htmlFor="lrq">Invoice amount (CDF)</label><input id="lrq" className="input" inputMode="numeric" autoComplete="off" autoFocus placeholder="e.g. 25000" value={find} onChange={(e) => setFind(e.target.value.replace(/[^\d\s,]/g, ''))} />
        {amt !== null && list ? <span className="hint" id="lrfound">{hit ? <>An invoice of {fCDF(amt)} earns {fCDF(amt)} × {fPts(hit.reward_pct)}% ÷ {fCDF(pointValue)} = <b>{earnedOn(amt, list, pointValue).toLocaleString('en-US')} points</b>.</> : <>An invoice of {fCDF(amt)} is in no range: it earns no points.</>}</span> : null}</div> : null}
      {done ? <Note i="check">{done}</Note> : null}
      <div className="lerr">{a.err || sv.err}</div>
      {list ? <div className="tw"><table className="t plist" id="lrlist"><thead><tr><th style={{ width: 50 }}>No</th><th className="r">Start range</th><th className="r">End range</th><th className="r">Reward %</th></tr></thead><tbody>
        {shown.map((r, i) => ed && ed.id === r.id ? <Fragment key={r.id}>{edRow(i + 1)}</Fragment> : <tr key={r.id} className={sel === r.id ? 'on' : ''} style={{ cursor: 'pointer' }} onClick={() => !ed && setSel(r.id)} onDoubleClick={() => !ed && startEdit(r)}>
          <td>{i + 1}</td><td className="r nw">{fCDF(r.start_cdf)}</td><td className="r nw">{fCDF(r.end_cdf)}</td><td className="r nw"><b>{fPts(r.reward_pct)}</b></td></tr>)}
        {ed && !ed.id ? edRow(shown.length + 1) : null}
        {!shown.length && !ed ? <tr><td colSpan={4}><Empty i="gift" t={finding && amt !== null ? 'No range has this amount' : 'No ranges yet: sales earn no points. Press New to add one.'} /></td></tr> : null}
      </tbody></table></div> : null}
      {ed ? <div className="rw-acts" style={{ marginTop: 10 }}><span className="hint" style={{ marginRight: 'auto' }}>Type the start, Enter, the end, Enter, the reward %, then Enter or Save.</span>
        <button type="button" className="btn" onClick={() => setEd(null)}>Cancel</button><button type="button" id="lrsave" className="btn primary" disabled={sv.busy} onClick={() => void save()}><Icon n="check" /> Save</button></div>
        : <div className="hint" style={{ marginTop: 10 }}>An invoice earns its total × the reward % of its range ÷ the value of 1 point ({fCDF(pointValue)}), in whole points. The total is what is paid, after points used. Ranges never overlap. Click a row to select it; double-click to edit.</div>}
    </Modal>
  );
}
