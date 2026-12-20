// Loyalty cards: Rewards in the till's payment window, and the list of cards (the Admin in Settings, the Shop Admin in
// the Loyalty tab), with new cards and cards imported from Excel.
import { Fragment, useEffect, useRef, useState } from 'react';
import { Icon } from '../lib/icons';
import { rpc } from '../lib/supabase';
import { dt, fCDF } from '../lib/format';
import { readCSV, readXlsx, saveBlob } from '../lib/xlsx';
import { cardImpParse, cardNoOf, cardNoOk, cardTemplateXlsx, LCOLS, type CardRow } from '../lib/loyaltyimport';
import { Empty, Head, Modal, Note, useAction, useToast } from './ui';

export interface LoyaltyCard { id: string; no: string; name: string; phone: string; points: number; opening_points?: number; created_at?: string; created_by_name?: string | null; last_used_at?: string | null; shop_name?: string | null }
/** What Rewards adds to a sale: the card, the points used and their value off the total, and the points it earns. */
export interface RewardsOut { no: string; name: string; points_used: number; point_value: number; pts_cdf: number; earned: number; balance: number }

/** points as shown: 1,376.50 */
export const fPts = (n: number) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export { cardNoOk };
/** a card number as it is typed or scanned: letters in capitals, nothing but letters and digits */
const cardIn = (t: string) => t.toUpperCase().replace(/[^A-Z0-9]/g, '');
const NO_ERR = 'A loyalty card number is 1 to 15 letters or digits';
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

/**
 * The most points a card can use on a sale (QS-0003): its balance plus the points this sale earns, as the server
 * counts them. What a sale earns is on the total paid, after the points used, so using more can earn less: this is
 * the most that still leaves the card at zero or above. Points never pay all of a sale.
 */
export function maxPointsFor(card: LoyaltyCard, total: number, pointValue: number, ranges: LoyaltyRange[]) {
  const bal = Math.max(0, Number(card.points) || 0);
  if (!(pointValue > 0) || total <= 1) return 0;
  const cap = Math.floor(((total - 1) * 100) / pointValue + 1e-9) / 100;   // points that still leave 1 CDF to pay
  const capOk = (pu: number) => Math.round(pu * pointValue) < total ? pu : Math.round((pu - 0.01) * 100) / 100;
  let best = Math.min(bal, capOk(cap));
  for (let e = earnedOn(total, ranges, pointValue); e > 0; e--) {   // the points earned can only be a whole number
    const pu = capOk(Math.min(Math.round((bal + e) * 100) / 100, cap));
    if (pu > best && bal - pu + earnedOn(total - Math.round(pu * pointValue), ranges, pointValue) >= 0) best = pu;
  }
  return Math.max(0, best);
}

/** Points used on a sale, checked: no more than the card's balance plus what this sale earns, and never all of the sale. */
export function rewardsCheck(card: LoyaltyCard | null, used: string, total: number, pointValue: number, ranges: LoyaltyRange[]) {
  const pu = ptsOf(used);
  if (pu === null) return { err: 'Type the points used, e.g. 50 or 12.50', ptsCdf: 0, earned: 0, pu: 0 };
  if (pu > 0 && !card) return { err: 'Find the card first: type its number and press Enter', ptsCdf: 0, earned: 0, pu };
  const ptsCdf = Math.round(pu * pointValue);
  if (pu > 0 && ptsCdf >= total) return { err: `Points pay part of a sale, not all of it: use less than ${fPts(Math.floor((total / pointValue) * 100) / 100)} points`, ptsCdf: 0, earned: 0, pu };
  const earned = card ? earnedOn(total - ptsCdf, ranges, pointValue) : 0;
  if (card && pu > Number(card.points) + earned) {
    return { err: `Only ${fPts(card.points)} points on this card${earned > 0 ? ` and ${fPts(earned)} earned on this sale` : ''}: ${fPts(pu)} cannot be used. Use up to ${fPts(maxPointsFor(card, total, pointValue, ranges))}`, ptsCdf: 0, earned: 0, pu };
  }
  return { err: '', ptsCdf, earned, pu };
}

/** Rewards in the payment window: the card by its number (Enter), a new card, the points used and the points earned. */
export function Rewards({ total, pointValue, onChange }: { total: number; pointValue: number; onChange: (r: { out: RewardsOut | null; err: string; ptsCdf: number }) => void }) {
  const [no, setNo] = useState(''), [card, setCard] = useState<LoyaltyCard | null>(null), [used, setUsed] = useState('0'), [msg, setMsg] = useState('');
  const [adding, setAdding] = useState<{ no: string; name: string; phone: string } | null>(null);
  const [ranges, setRanges] = useState<LoyaltyRange[]>([]);
  const look = useAction(), mk = useAction(), noIn = useRef<HTMLInputElement>(null);
  const R = rewardsCheck(card, used, total, pointValue, ranges);
  const most = card ? maxPointsFor(card, total, pointValue, ranges) : 0;
  useEffect(() => { noIn.current?.focus(); if (navigator.onLine) rpc<LoyaltyRange[]>('loyalty_ranges').then(setRanges, () => undefined); }, []);
  useEffect(() => {
    onChange({ err: R.err, ptsCdf: R.ptsCdf, out: card && !R.err ? { no: card.no, name: card.name || '', points_used: R.pu, point_value: pointValue, pts_cdf: R.ptsCdf, earned: R.earned, balance: Math.round((Number(card.points) - R.pu + R.earned) * 100) / 100 } : null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card, used, total, pointValue, R.err, R.ptsCdf, R.earned]);
  const find = () => look.run(async () => {
    setMsg(''); const n = cardNoOf(no);
    if (!cardNoOk(n)) throw new Error('Type a loyalty card number (1 to 15 letters or digits) or the customer\'s phone number');
    if (!navigator.onLine) throw new Error('No internet: the card cannot be looked up now');
    const c = await rpc<LoyaltyCard | null>('loyalty_card', { p_no: n });
    setCard(c); setUsed('0');
    if (!c) setMsg(`No card has the number or phone ${n}. Press New to make a card for this customer.`);
  });
  const create = () => mk.run(async () => {
    if (!adding) return;
    if (!cardNoOk(adding.no)) throw new Error(NO_ERR);
    if (!navigator.onLine) throw new Error('No internet: a new card cannot be made now');
    const c = await rpc<LoyaltyCard>('loyalty_new', { p: { no: cardNoOf(adding.no), name: adding.name, phone: adding.phone } });
    setCard(c); setNo(c.no); setUsed('0'); setAdding(null); setMsg(`Card ${c.no} made. This sale earns its first points.`);
  });
  return (
    <div className="rewards" id="rewards">
      <div className="rw-row">
        <div className="rw-no">
          <label htmlFor="rwno">Loyalty card number or phone</label>
          <div className="rw-find"><input id="rwno" ref={noIn} className="input" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={15} placeholder="Card number or phone, then Enter" value={no}
            onChange={(e) => { setNo(cardIn(e.target.value)); if (card) { setCard(null); setUsed('0'); } setMsg(''); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void find(); } }} />
            <button type="button" id="rwnew" className="btn" onClick={() => setAdding({ no: card || no.length > 8 && /^\d+$/.test(no) ? '' : no, name: '', phone: !card && no.length > 8 && /^\d+$/.test(no) ? no : '' })}><Icon n="plus" /> New</button></div>
          {card ? <div className="rw-card" id="rwcard"><b>Bal. {fPts(card.points)}</b><span>{card.name || 'No name'}{card.phone ? ` (${card.phone})` : ''}</span></div> : null}
          {look.err || msg ? <div className={look.err ? 'lerr' : 'hint'}>{look.err || msg}</div> : null}
        </div>
        <div className="rw-pts">
          <div className="field"><label htmlFor="rwused">Points used{card && most > 0 ? <button type="button" id="rwall" className="linkbtn" style={{ marginLeft: 8 }} onClick={() => setUsed(String(most))} title="The card's balance and the points this sale earns">Use all {fPts(most)}</button> : null}</label><input id="rwused" className="input" inputMode="decimal" autoComplete="off" disabled={!card} value={used}
            onFocus={(e) => e.target.select()} onChange={(e) => setUsed(e.target.value.replace(/[^\d.,]/g, ''))} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} /></div>
          <div className="field"><label>Points earned</label><output id="rwearned" className="input rw-out">{fPts(R.earned)}</output></div>
        </div>
      </div>
      {R.err && card ? <div className="lerr" id="rwerr">{R.err}</div> : R.ptsCdf > 0 ? <div className="hint" id="rwoff">{fPts(R.pu)} points × {fCDF(pointValue)} = <b>{fCDF(R.ptsCdf)}</b> off this sale</div> : null}
      {adding ? <div className="rw-newcard" id="rwnewcard">
        <b>New loyalty card</b>
        <div className="frow">
          <div className="field"><label htmlFor="rwnno">Card number</label><input id="rwnno" className="input" maxLength={15} autoComplete="off" autoCapitalize="characters" spellCheck={false} value={adding.no} autoFocus onChange={(e) => setAdding({ ...adding, no: cardIn(e.target.value) })} placeholder="1 to 15 letters or digits" /></div>
          <div className="field"><label htmlFor="rwnname">Customer name (optional)</label><input id="rwnname" className="input" maxLength={60} value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="rwnphone">Contact number (optional)</label><input id="rwnphone" className="input" inputMode="tel" maxLength={20} value={adding.phone} onChange={(e) => setAdding({ ...adding, phone: e.target.value })} placeholder="+243 …" /></div>
        </div>
        <div className="lerr">{mk.err}</div>
        <div className="rw-acts"><button type="button" className="btn" onClick={() => setAdding(null)}>Cancel</button><button type="button" id="rwnsave" className="btn primary" disabled={mk.busy} onClick={() => void create()}><Icon n="check" /> Create card</button></div>
      </div> : null}
    </div>
  );
}

/** A new card by the Admin or a Shop Admin: its number, the customer, and the points the customer already has (opening balance). */
function NewCardForm({ onDone, onCancel }: { onDone: (c: LoyaltyCard) => void; onCancel: () => void }) {
  const [f, setF] = useState({ no: '', name: '', phone: '', opening: '' }), a = useAction();
  const save = () => a.run(async () => {
    if (!cardNoOk(f.no)) throw new Error(NO_ERR);
    const op = ptsOf(f.opening);
    if (op === null) throw new Error('Enter the opening points, 0 or more, with at most 2 decimals (e.g. 376 or 376.50)');
    onDone(await rpc<LoyaltyCard>('loyalty_new', { p: { no: cardNoOf(f.no), name: f.name, phone: f.phone, opening_points: op } }));
  });
  return (
    <div className="rw-newcard" id="lcnew" style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}>
      <b>New loyalty card</b>
      <div className="frow">
        <div className="field"><label htmlFor="lcnno">Card number</label><input id="lcnno" className="input" maxLength={15} autoComplete="off" autoCapitalize="characters" spellCheck={false} autoFocus placeholder="1 to 15 letters or digits, e.g. SM00160" value={f.no} onChange={(e) => setF({ ...f, no: cardIn(e.target.value) })} /></div>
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

type CardList = { cards: LoyaltyCard[]; count: number; found?: number; points: number };

/** The loyalty cards: number, customer, opening and current points, where and when each was made. New card adds one;
 *  Import from Excel makes and updates many. The Admin (Settings, Loyalty cards) and the Shop Admin (Loyalty tab). */
export function LoyaltyCards() {
  const [q, setQ] = useState(''), [d, setD] = useState<CardList | null>(null), a = useAction();
  const [adding, setAdding] = useState(false), [importing, setImporting] = useState(false), [made, setMade] = useState(''), [n, setN] = useState(0);
  useEffect(() => { const t = setTimeout(() => void a.run(async () => setD(await rpc('loyalty_cards', { p_find: q }))), 250); return () => clearTimeout(t); }, [q, n]); // eslint-disable-line react-hooks/exhaustive-deps
  const found = d ? d.found ?? (q ? d.cards.length : d.count) : 0;
  return (
    <>
      {adding ? <NewCardForm onCancel={() => setAdding(false)} onDone={(c) => { setAdding(false); setMade(`Card ${c.no} made${c.name ? ' for ' + c.name : ''}, with ${fPts(c.points)} points.`); setQ(''); setN((x) => x + 1); }} />
        : <div className="lr-bar">
          <button type="button" id="lcnewbtn" className="btn primary" onClick={() => { setMade(''); setAdding(true); }}><Icon n="plus" /> New card</button>
          <button type="button" id="lcimpbtn" className="btn" onClick={() => { setMade(''); setImporting(true); }}><Icon n="download" /> Import from Excel</button>
        </div>}
      {made ? <Note i="check">{made}</Note> : null}
      <div className="field"><label htmlFor="lcq">Search</label><input id="lcq" className="input" placeholder="Card number, name or phone" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={!adding} /></div>
      {d ? <Note i="gift">{d.count} {d.count === 1 ? 'card' : 'cards'}, {fPts(d.points)} points on them in all.{found > d.cards.length ? ` Showing the newest ${d.cards.length} of ${found}${q ? ' found' : ''}: search by card number, name or phone to find the others.` : ''}</Note> : null}
      <div className="lerr">{a.err}</div>
      {d?.cards.length ? <div className="tw"><table className="t" id="lclist"><thead><tr><th>Card</th><th>Customer</th><th className="r">Opening</th><th className="r">Points now</th><th>Made</th><th>Last used</th></tr></thead><tbody>
        {d.cards.map((c) => <tr key={c.id}><td><b>{c.no}</b></td><td>{c.name || '-'}{c.phone ? <div className="code">{c.phone}</div> : null}</td><td className="r nw">{Number(c.opening_points) ? fPts(Number(c.opening_points)) : '-'}</td><td className="r nw"><b>{fPts(c.points)}</b></td>
          <td className="nw">{c.created_at ? dt(c.created_at) : ''}<div className="code">{[c.shop_name ?? 'Admin', c.created_by_name].filter(Boolean).join(', ')}</div></td><td className="nw">{c.last_used_at ? dt(c.last_used_at) : '-'}</td></tr>)}
      </tbody></table></div> : d ? <Empty i="gift" t={q ? 'No card matches' : 'No loyalty cards yet. Make one with New card, import them from Excel, or make one at the till in Rewards.'} /> : null}
      {importing ? <LoyaltyImportModal onClose={() => setImporting(false)} onDone={(m) => { setImporting(false); setMade(m); setQ(''); setN((x) => x + 1); }} /> : null}
    </>
  );
}

/** The Admin's loyalty cards, from Settings. */
export function LoyaltyCardsModal({ onClose }: { onClose: () => void }) {
  return <Modal title="Loyalty cards" icon="gift" wide onClose={onClose} foot={<button className="btn" onClick={onClose}>Close</button>}><LoyaltyCards /></Modal>;
}

/** The Shop Admin's Loyalty tab. */
export function LoyaltyPage() {
  return (
    <>
      <Head t="Loyalty cards" s="Every card of the business: find a customer's card, make a new one with the points the customer already has, or import cards from Excel." />
      <div className="card"><LoyaltyCards /></div>
    </>
  );
}

/** A row of the file, as the server checked it: what importing it does. */
type Checked = CardRow & { st: 'new' | 'update' | 'same' | 'bad'; msg: string; card?: { name: string; phone: string; opening_points: number; points: number } | null; after?: number | null };
type ImpRes = { rows: { row: number; status: Checked['st']; msg: string; card: Checked['card']; points_after: number | null }[]; new: number; updated: number; same: number; bad: number; points: number };
/** the server takes at most 5000 rows at a time; each part is saved whole */
const PART = 5000;
const sent = (r: CardRow) => ({ row: r.n, no: r.no, name: r.name, phone: r.phone, opening_points: r.points });
const SHOW = { all: 'All rows', new: 'New cards', update: 'Cards to update', same: 'No change', bad: 'With problems', warn: 'Phone left out' } as const;

/** Loyalty cards from an Excel file (or CSV): the file is read and checked by the server (nothing changes), each row
 *  shows what it does, then Import makes the new cards and updates the others. Rows with problems are left out. */
function LoyaltyImportModal({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  const a = useAction(), toast = useToast();
  const [rows, setRows] = useState<Checked[]>([]), [file, setFile] = useState(''), [reading, setReading] = useState(false), [show, setShow] = useState<keyof typeof SHOW>('all');
  const go = rows.filter((r) => r.st === 'new' || r.st === 'update');
  const count = (k: keyof typeof SHOW) => (k === 'all' ? rows.length : k === 'warn' ? rows.filter((r) => r.warn && r.st !== 'bad').length : rows.filter((r) => r.st === k).length);
  const list = rows.filter((r) => show === 'all' || (show === 'warn' ? r.warn && r.st !== 'bad' : r.st === show));
  const pick = async (f?: File) => {
    if (!f) return; setFile(f.name); a.setErr(''); setRows([]); setShow('all'); setReading(true);
    try {
      const ext = f.name.toLowerCase().split('.').pop();
      if (ext === 'numbers') throw new Error('This is an Apple Numbers file. In Numbers choose File, Export To, Excel, save it, then choose that .xlsx file here.');
      if (ext === 'xls') throw new Error('Old .xls files are not supported. In Excel choose File, Save As, Excel Workbook (.xlsx).');
      const sheet = ext === 'xlsx' ? await readXlsx(await f.arrayBuffer()) : ext === 'csv' || ext === 'txt' ? readCSV(await f.text()) : null;
      if (!sheet) throw new Error('Choose an .xlsx or .csv file');
      const all = cardImpParse(sheet);
      if (!all.length) throw new Error('No cards in this file: one row per card, under the column names');
      if (!navigator.onLine) throw new Error('No internet: the cards cannot be checked now');
      const ok = all.filter((r) => !r.err), res: ImpRes['rows'] = [];
      for (let i = 0; i < ok.length; i += PART) res.push(...(await rpc<ImpRes>('loyalty_import', { p_rows: ok.slice(i, i + PART).map(sent), p_save: false })).rows);
      const by = new Map(res.map((x) => [Number(x.row), x]));
      setRows(all.map((r): Checked => { const x = by.get(r.n); return r.err || !x ? { ...r, st: 'bad', msg: r.err || 'Not checked' } : { ...r, st: x.status, msg: x.msg, card: x.card, after: x.points_after }; }));
    } catch (e) { a.setErr((e as Error).message); } finally { setReading(false); }
  };
  const save = () => a.run(async () => {
    if (!navigator.onLine) throw new Error('No internet: the cards cannot be imported now');
    let nw = 0, up = 0;
    for (let i = 0; i < go.length; i += PART) { const x = await rpc<ImpRes>('loyalty_import', { p_rows: go.slice(i, i + PART).map(sent), p_save: true, p_file: file }); nw += x.new; up += x.updated; }
    const m = `Imported from ${file}: ${nw} new ${nw === 1 ? 'card' : 'cards'}, ${up} updated.`;
    toast(m); onDone(m);
  });
  const was = (now: string, before: string | undefined) => (before !== undefined && now && now !== before ? <div className="code">was {before || '(empty)'}</div> : null);
  const pts = (r: Checked) => r.st === 'new' ? fPts(r.points ?? 0) : !r.card ? (r.points === null ? '-' : fPts(r.points))
    : r.points === null || Number(r.points) === Number(r.card.opening_points) ? <>{fPts(r.card.opening_points)}{r.points === null ? <div className="code">kept</div> : null}</>
    : <>{fPts(r.points)}<div className="code">was {fPts(r.card.opening_points)}</div></>;
  const now = (r: Checked) => r.after === null || r.after === undefined ? '-' : !r.card || Number(r.after) === Number(r.card.points) ? fPts(r.after) : <>{fPts(r.after)}<div className="code">was {fPts(r.card.points)}</div></>;
  return (
    <Modal title="Import loyalty cards from Excel" icon="download" xl onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" id="lcimpgo" disabled={!go.length || a.busy || reading} onClick={() => void save()}><Icon n="check" /> Import {go.length} {go.length === 1 ? 'card' : 'cards'}</button></>}>
      <Note i="doc">One row per card: <b>Card No.</b> (1 to 15 letters or digits, e.g. SM00160 or 82561), <b>Customer Name</b>, <b>Mobile No</b> and <b>Reward Points</b>, the points the customer already has (the card's opening points).
        A new card number makes a card. <b>A card already in QuickSales is updated</b>: it takes the name and phone of its row, and its opening points; its balance moves by the difference, so the points earned and used at the till stay. A cell left empty keeps what the card has.</Note>
      <div className="tw" style={{ marginBottom: 12 }}><table className="t nw" style={{ fontSize: 13 }}><thead><tr>{LCOLS.map((c) => <th key={c}>{c}</th>)}</tr></thead><tbody><tr><td>SM00160</td><td>Sadam</td><td>904045284</td><td>27</td></tr></tbody></table></div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
        <button type="button" className="btn ghost" onClick={() => saveBlob(cardTemplateXlsx(), 'QS-loyalty-cards-template.xlsx')}><Icon n="download" /> Download Excel template</button>
        <label className="btn primary" style={{ cursor: 'pointer' }}><Icon n="plus" /> Choose Excel file<input id="lcimpfile" type="file" accept=".xlsx,.csv,.txt,.numbers" style={{ display: 'none' }} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} /></label>
        <span className="hint">{file || '.xlsx or .csv. Made in Apple Numbers? File, Export To, Excel first.'}</span>
      </div>
      {reading ? <Empty i="refresh" t={`Reading and checking ${file}`} /> : null}
      {rows.length ? <>
        <div className="toolbar" id="lcimpsum"><span className="chip ok"><Icon n="check" /> {count('new')} new</span>{count('update') ? <span className="chip"><Icon n="refresh" /> {count('update')} to update</span> : null}
          {count('same') ? <span className="chip">{count('same')} no change</span> : null}{count('bad') ? <span className="chip bad"><Icon n="alert" /> {count('bad')} with problems</span> : null}
          {count('warn') ? <span className="chip warn">{count('warn')} phone left out</span> : null}
          <select className="input" id="lcimpshow" style={{ width: 'auto', marginLeft: 'auto' }} value={show} onChange={(e) => setShow(e.target.value as keyof typeof SHOW)}>
            {(Object.keys(SHOW) as (keyof typeof SHOW)[]).filter((k) => k === 'all' || count(k)).map((k) => <option key={k} value={k}>{SHOW[k]} ({count(k)})</option>)}</select></div>
        <div className="tw" style={{ maxHeight: '46vh', overflow: 'auto', border: '1px solid var(--line)', borderRadius: 12 }}><table className="t" id="lcimplist" style={{ fontSize: 13.5 }}><thead><tr><th>Row</th><th>Card</th><th>Customer</th><th className="r">Opening points</th><th className="r">Points now</th><th>What happens</th></tr></thead><tbody>
          {list.slice(0, 500).map((r) => <tr key={r.n}><td className="code">{r.n}</td><td className="nw"><b>{r.no || '-'}</b></td>
            <td>{r.name || (r.card?.name ? <span className="code">{r.card.name} (kept)</span> : '-')}{was(r.name, r.card?.name)}{r.phone || r.card?.phone ? <div className="code">{r.phone || `${r.card?.phone} (kept)`}</div> : null}{was(r.phone, r.card?.phone)}</td>
            <td className="r nw">{r.st === 'bad' ? (r.points === null ? '-' : fPts(r.points)) : pts(r)}</td><td className="r nw">{r.st === 'bad' ? '' : now(r)}</td>
            <td>{r.st === 'new' ? <span className="chip ok">New card</span> : r.st === 'update' ? <span className="chip">Update</span> : r.st === 'same' ? <span className="chip">No change</span> : <span className="chip bad" style={{ whiteSpace: 'normal' }}>{r.msg}</span>}
              {r.warn && r.st !== 'bad' ? <div><span className="chip warn" style={{ whiteSpace: 'normal' }}>{r.warn}</span></div> : null}</td></tr>)}
        </tbody></table></div>
        {list.length > 500 ? <div className="hint" style={{ marginTop: 6 }}>Showing the first 500 of {list.length} rows. All {go.length} new and updated cards are imported.</div> : null}
        {count('bad') ? <Note i="alert" warn style={{ marginTop: 12 }}>Rows with problems are left out; the others are imported. Fix those rows in the file and import it again: cards already in QuickSales are updated, never made twice.</Note> : null}
      </> : null}
      <div id="lcimperr" className="lerr">{a.err}</div>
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
