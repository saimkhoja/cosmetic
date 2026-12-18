// Loyalty cards from an Excel or CSV file: one row per card, with its number, the customer's name and phone, and its
// opening points. The server checks each row again and says what it would do before anything is saved.
import { hkey, inum } from './xlsx';
import { xlsxBlob } from './excel';

type Cell = string | number | boolean;

/** The columns of the template, as the shops' old list names them. */
export const LCOLS = ['Card No.', 'Customer Name', 'Mobile No', 'Reward Points'];
const LKEYS = {
  no: ['cardno', 'cardnumber', 'card', 'cardnum', 'loyaltycard', 'loyaltycardno', 'loyaltycardnumber', 'carte', 'nocarte', 'ncarte', 'numcarte', 'numerocarte', 'numerodecarte'],
  name: ['customername', 'customer', 'name', 'clientname', 'client', 'nom', 'nomclient', 'nomduclient'],
  phone: ['mobileno', 'mobile', 'mobilenumber', 'phone', 'phoneno', 'phonenumber', 'contact', 'contactno', 'contactnumber', 'tel', 'telno', 'telephone', 'numerotelephone', 'gsm'],
  points: ['rewardpoints', 'points', 'openingpoints', 'openingbalance', 'openingbalancepoints', 'balance', 'pointsbalance', 'loyaltypoints', 'pts', 'solde', 'soldepoints'],
};
type Col = keyof typeof LKEYS;

/** a card number: 1 to 15 letters and digits, in any mix (SM00160, 82561) */
export const CARD_RE = /^[A-Z0-9]{1,15}$/;
/** a whole number from a sheet cell written out in full (833240428, not 8.3e8); anything else as its text */
const text = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v.toFixed(0) : String(v ?? '')).trim();
/** a card number as typed, scanned or read from a sheet: no spaces around it, letters in capitals */
export const cardNoOf = (v: unknown) => text(v).toUpperCase();
/** a card number: 1 to 15 letters or digits, in capitals or not */
export const cardNoOk = (t: string) => CARD_RE.test(cardNoOf(t));

const PHONE_RE = /^\+?[0-9 ()-]{6,20}$/;
/** A phone number from a cell: a stray mark before or after it is dropped (992981523\). Anything else that is not a
 *  phone number (a name typed in the wrong column) is left out, and said. */
export function phoneOf(v: unknown): { phone: string; bad: string } {
  const raw = text(v);
  if (!raw) return { phone: '', bad: '' };
  const t = raw.replace(/^[^\d+(]+|[^\d)]+$/g, '');
  return PHONE_RE.test(t) ? { phone: t, bad: '' } : { phone: '', bad: raw };
}

/** Points from a cell: null when empty; bad unless 0 or more with at most 2 decimals. */
export function pointsOf(v: unknown): { pts: number | null; bad: boolean } {
  if (typeof v !== 'number' && text(v) === '') return { pts: null, bad: false };
  const n = inum(v);
  if (!isFinite(n) || n < 0 || n > 1e9 || Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return { pts: null, bad: true };
  return { pts: Math.round(n * 100) / 100, bad: false };
}

/** A row of the file. err: it cannot go in. warn: it goes in without something (a phone that is not one). */
export interface CardRow { n: number; no: string; name: string; phone: string; points: number | null; err: string; warn: string }

/** Sheet rows to checked card rows. Only the card number column is needed; a card already in QuickSales keeps what
 *  its row leaves empty. A number on more than one row is refused on every one: which customer it is for is the
 *  importer's to say. */
export function cardImpParse(rows: Cell[][]): CardRow[] {
  const hi = rows.findIndex((r) => r && r.some((c) => LKEYS.no.includes(hkey(c))));
  if (hi < 0) throw new Error(`No header row found. The first row needs column names: ${LCOLS.join(', ')}. Download the template to see them.`);
  const col: Partial<Record<Col, number>> = {};
  rows[hi].forEach((h, i) => { const k = hkey(h); (Object.keys(LKEYS) as Col[]).forEach((f) => { if (col[f] === undefined && LKEYS[f].includes(k)) col[f] = i; }); });
  const g = (r: Cell[], f: Col): Cell => (col[f] === undefined ? '' : r[col[f]!] ?? '');
  const out: CardRow[] = [];
  rows.slice(hi + 1).forEach((r, i) => {
    if (!r || !r.some((c) => String(c ?? '').trim() !== '')) return;
    const no = cardNoOf(g(r, 'no')), ph = phoneOf(g(r, 'phone')), pts = pointsOf(g(r, 'points'));
    const row: CardRow = { n: hi + i + 2, no, name: text(g(r, 'name')).replace(/\s+/g, ' ').slice(0, 60), phone: ph.phone, points: pts.pts, err: '',
      warn: ph.bad ? `Phone "${ph.bad}" is not a phone number: left out` : '' };
    if (!no) row.err = 'No card number';
    else if (!CARD_RE.test(no)) row.err = `Card number ${no}: use 1 to 15 letters or digits`;
    else if (pts.bad) row.err = `Points "${text(g(r, 'points'))}": a number of 0 or more, with at most 2 decimals`;
    out.push(row);
  });
  const at = new Map<string, number[]>();
  out.forEach((r) => { if (r.no) at.set(r.no, [...(at.get(r.no) ?? []), r.n]); });
  out.forEach((r) => { const ns = at.get(r.no); if (!r.err && ns && ns.length > 1) r.err = `Card ${r.no} is on more than one row (rows ${ns.join(', ')}): keep one`; });
  return out;
}

/** The template: the four columns and two example rows. */
export const cardTemplateXlsx = () => xlsxBlob([LCOLS, ['SM00160', 'Sadam', '904045284', 27], ['82561', 'Nzunzi', '825617220', 54]], 'Loyalty cards');
