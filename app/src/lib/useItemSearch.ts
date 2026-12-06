import { useDeferredValue, useEffect, useState } from 'react';

/** The till: the search its tiles are filtered by, a moment after the keys (typing never waits for the list).
 *  With barcode scanning on, a search of digits only may be a barcode coming in from the scanner: it filters the list
 *  only once the keys stop for `wait` ms. A scan is over (Enter adds the item and clears the box) well before that, so
 *  scanning never redraws the list, while typed digits such as "2025" (in "Ballon 2025") still find the item.
 *  While more digits are typed, the list keeps the last filter (it can only get narrower). */
export function useItemSearch(q: string, codes: boolean, wait = 250) {
  const qd = useDeferredValue(q), t = qd.trim(), digits = codes && /^\d+$/.test(t);
  const [late, setLate] = useState('');
  useEffect(() => {
    if (!digits) { setLate(''); return; }
    const id = setTimeout(() => setLate(t), wait);
    return () => clearTimeout(id);
  }, [digits, t, wait]);
  if (!digits) return qd;
  return late && t.startsWith(late) ? late : '';
}
