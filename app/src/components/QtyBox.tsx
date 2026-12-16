// The quantity of a sale line, typed in its box or changed with the − and + beside it.
import { useRef, useState } from 'react';
import { useToast } from './ui';
import { kgOf } from '../lib/units';

/** What is typed counts when Enter is pressed or the box is left; Escape puts the quantity back. An empty box or 0
 *  keeps the quantity (✕ removes the line), and a barcode scanned into the box by mistake is not taken as one. */
/** `kg`: an item sold by weight, its quantity in kg with up to 3 decimals (a comma works as the point). Any other item
 *  takes whole numbers: a weight typed for it (0.3) is refused with a word on how to sell it by the kg, never read as 3. */
export function QtyBox({ qty, label, onSet, onDone, kg = false, id, name }: { qty: number; label: string; onSet: (n: number) => void; onDone?: () => void; kg?: boolean; id?: string; name?: string }) {
  const [v, setV] = useState<string | null>(null), toast = useToast();
  const typed = useRef<string | null>(null);   // what is typed, read when the box is left (state is a render late)
  const edit = (x: string | null) => { typed.current = x; setV(x); };
  const done = () => {
    const t = typed.current; edit(null);
    if (t === null) return;
    if (kg) {
      const w = kgOf(t);
      if (!/[.,]/.test(t) && t.length > 7) toast('That looks like a barcode, not a weight. Scan in the search box.', 'warn');
      else if (w === null) { if (t.trim()) toast('Type the weight in kg, e.g. 0.555 (at most 3 decimals)', 'warn'); }
      else if (w !== qty) onSet(w);
      return;
    }
    if (/[.,]/.test(t)) {
      toast(`${name ?? 'This item'} is sold in whole pcs, so ${t.trim()} cannot be sold. To sell part of a kg, the Admin ticks "Sold by weight" on the item in Inventory.`, 'warn');
      return;
    }
    const n = parseInt(t, 10);
    if (t.length > 5) toast('That looks like a barcode, not a quantity. Scan in the search box.', 'warn');
    else if (n > 0 && n !== qty) onSet(n);
  };
  return <input id={id} className={`qin ${kg ? 'kg' : ''}`} inputMode={kg ? 'decimal' : 'numeric'} pattern={kg ? undefined : '[0-9.,]*'} autoComplete="off" aria-label={label} value={v ?? String(qty)}
    onFocus={(e) => e.target.select()} onChange={(e) => edit(e.target.value.replace(/[^\d.,]/g, ''))} onBlur={done}
    onKeyDown={(e) => {
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      e.preventDefault();
      if (e.key === 'Escape') edit(null);
      (e.target as HTMLInputElement).blur(); onDone?.();
    }} />;
}
