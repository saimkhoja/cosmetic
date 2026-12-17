// Loyalty cards: Rewards in the till's payment window, and the Admin's list of cards.
import { useEffect, useRef, useState } from 'react';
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
/** The points a sale earns, as the server counts them: 1 point for every `earnCdf` paid, cut to 2 decimals. */
export const earnedOn = (paid: number, earnCdf: number) => (earnCdf > 0 && paid > 0 ? Math.floor((paid * 100) / earnCdf) / 100 : 0);

/** Points used on a sale, checked: the card's balance, and never all of the sale. */
export function rewardsCheck(card: LoyaltyCard | null, used: string, total: number, pointValue: number, earnCdf: number) {
  const pu = ptsOf(used);
  if (pu === null) return { err: 'Type the points used, e.g. 50 or 12.50', ptsCdf: 0, earned: 0, pu: 0 };
  if (pu > 0 && !card) return { err: 'Find the card first: type its number and press Enter', ptsCdf: 0, earned: 0, pu };
  if (card && pu > Number(card.points)) return { err: `Only ${fPts(card.points)} points on this card: ${fPts(pu)} cannot be used`, ptsCdf: 0, earned: 0, pu };
  const ptsCdf = Math.round(pu * pointValue);
  if (pu > 0 && ptsCdf >= total) return { err: `Points pay part of a sale, not all of it: use less than ${fPts(Math.floor((total / pointValue) * 100) / 100)} points`, ptsCdf: 0, earned: 0, pu };
  return { err: '', ptsCdf, earned: card ? earnedOn(total - ptsCdf, earnCdf) : 0, pu };
}

/** Rewards in the payment window: the card by its number (Enter), a new card, the points used and the points earned. */
export function Rewards({ total, pointValue, earnCdf, onChange }: { total: number; pointValue: number; earnCdf: number; onChange: (r: { out: RewardsOut | null; err: string; ptsCdf: number }) => void }) {
  const [no, setNo] = useState(''), [card, setCard] = useState<LoyaltyCard | null>(null), [used, setUsed] = useState('0'), [msg, setMsg] = useState('');
  const [adding, setAdding] = useState<{ no: string; name: string; phone: string } | null>(null);
  const look = useAction(), mk = useAction(), noIn = useRef<HTMLInputElement>(null);
  const R = rewardsCheck(card, used, total, pointValue, earnCdf);
  useEffect(() => { noIn.current?.focus(); }, []);
  useEffect(() => {
    onChange({ err: R.err, ptsCdf: R.ptsCdf, out: card && !R.err ? { no: card.no, points_used: R.pu, point_value: pointValue, pts_cdf: R.ptsCdf, earned: R.earned, balance: Math.round((Number(card.points) - R.pu + R.earned) * 100) / 100 } : null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card, used, total, pointValue, earnCdf, R.err, R.ptsCdf, R.earned]);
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
