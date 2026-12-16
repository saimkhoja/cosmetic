// The quantity of a sale line, typed in its box or changed with the − and + beside it.
import { useRef, useState } from 'react';
import { useToast } from './ui';
import { kgOf } from '../lib/units';

/** What is typed counts when Enter is pressed or the box is left; Escape puts the quantity back. An empty box or 0
 *  keeps the quantity (✕ removes the line), and a barcode scanned into the box by mistake is not taken as one. */
/** Every item takes decimals (0.3, 1.25; a comma works as the point), up to 3 of them. `kg`: an item sold by weight,
 *  shown by the kg. `whole`: a piece of a set, sold whole: a decimal typed for it is refused, never read as 3. */
export function QtyBox({ qty, label, onSet, onDone, kg = false, whole = false, id, name }: { qty: number; label: string; onSet: (n: number) => void; onDone?: () => void; kg?: boolean; whole?: boolean; id?: string; name?: string }) {
  const [v, setV] = useState<string | null>(null), toast = useToast();
  const typed = useRef<string | null>(null);   // what is typed, read when the box is left (state is a render late)
  const edit = (x: string | null) => { typed.current = x; setV(x); };
  const done = () => {
    const t = typed.current; edit(null);
    if (t === null || !t.trim()) return;
    if (!/[.,]/.test(t) && t.trim().length > (kg ? 7 : 5)) { toast(`That looks like a barcode, not a ${kg ? 'weight' : 'quantity'}. Scan in the search box.`, 'warn'); return; }
    if (whole && /[.,]/.test(t)) { toast(`${name ?? 'This item'}: pieces of a set are sold whole, so ${t.trim()} cannot be sold`, 'warn'); return; }
    const n = kgOf(t);
    if (n === null) { if (!/^0*[.,]?0*$/.test(t.trim())) toast(kg ? 'Type the weight in kg, e.g. 0.555 (at most 3 decimals)' : 'Type the quantity, e.g. 2 or 0.3 (at most 3 decimals)', 'warn'); }
    else if (n !== qty) onSet(n);
  };
  return <input id={id} className={`qin ${kg ? 'kg' : ''}`} inputMode={whole ? 'numeric' : 'decimal'} autoComplete="off" aria-label={label} value={v ?? String(qty)}
    onFocus={(e) => e.target.select()} onChange={(e) => edit(e.target.value.replace(/[^\d.,]/g, ''))} onBlur={done}
    onKeyDown={(e) => {
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      e.preventDefault();
      if (e.key === 'Escape') edit(null);
      (e.target as HTMLInputElement).blur(); onDone?.();
    }} />;
}
