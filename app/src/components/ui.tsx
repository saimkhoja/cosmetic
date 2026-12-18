import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../lib/icons';
import { fCDF, fNum, fUSD } from '../lib/format';

export const Head = ({ t, s, a }: { t: string; s?: ReactNode; a?: ReactNode }) => (
  <div className="head"><div><h1>{t}</h1>{s ? <p>{s}</p> : null}</div>{a ? <div className="toolbar" style={{ margin: 0 }}>{a}</div> : null}</div>
);
export const Kpi = ({ i, l, children, tone = '' }: { i: string; l: string; children: ReactNode; tone?: string }) => (
  <div className={`kpi ${tone}`}><div className="ki"><Icon n={i} /></div><div><label>{l}</label>{children}</div></div>
);
export const Dual2 = ({ b, s }: { b: ReactNode; s: ReactNode }) => <span className="dual"><b>{b}</b><small>{s}</small></span>;
export const Dual = ({ usd, rate }: { usd: number; rate: number }) => <Dual2 b={fUSD(usd)} s={fCDF(usd * rate)} />;
/** The Francs added by rounding a price up to the next 50: a small tag beside the price, nothing when it was already round. */
export const Rounded = ({ by }: { by: number }) => (by > 0 ? <span className="rnd" title={`Rounded up by ${fNum(by)} FC to end in 50 or 00`}>+{fNum(by)} rounded</span> : null);
export const Empty = ({ i, t, tall }: { i: string; t: string; tall?: boolean }) => <div className={`empty ${tall ? 'tall' : ''}`}><Icon n={i} /><p>{t}</p></div>;
export const Note = ({ i = 'lock', warn, children, style }: { i?: string; warn?: boolean; children: ReactNode; style?: React.CSSProperties }) => (
  <div className={`note ${warn ? 'warn' : ''}`} style={style}><Icon n={i} /><div>{children}</div></div>
);
export const Tile = ({ i, l, onClick }: { i: string; l: ReactNode; onClick: () => void }) => (
  <button className="tile" onClick={onClick}><span className="ti"><Icon n={i} /></span><span>{l}</span></button>
);
export function Bars({ arr }: { arr: { label: string; val: number; txt: string }[] }) {
  const max = Math.max(1, ...arr.map((a) => a.val));
  return <div className="bars">{arr.map((a, k) => <div className="bar" key={k}><b>{a.txt}</b><i style={{ height: Math.max(2, (a.val / max) * 140) }} /><span>{a.label}</span></div>)}</div>;
}
export function HList({ arr }: { arr: { name: string; val: number; txt: string }[] }) {
  const max = Math.max(1, ...arr.map((a) => a.val));
  return arr.length ? <>{arr.map((a, k) => <div className="hl" key={k}><span>{a.name}</span><div className="trk"><i style={{ width: `${(a.val / max) * 100}%` }} /></div><b>{a.txt}</b></div>)}</> : <Empty i="chart" t="No sales yet" />;
}
/** The boxes a key can move to: typed boxes, lists and ticks (not buttons, radios or files). */
export const FIELD = 'input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=radio]):not([type=file]):not([type=range]):not([type=color]), select, textarea';
const usable = (el: HTMLElement) => !(el as HTMLInputElement).disabled && !(el as HTMLInputElement).readOnly && el.tabIndex >= 0 && el.getClientRects().length > 0;
export const fieldsIn = (root: Element) => [...root.querySelectorAll<HTMLElement>(FIELD)].filter(usable);
/** The cursor goes to a box, with what is in it selected so typing replaces it. */
export const goTo = (el: HTMLElement | null | undefined) => {
  if (!el) return;
  el.focus();
  if (el instanceof HTMLInputElement && el.type !== 'checkbox') try { el.select(); } catch { /* a box that cannot select */ }
};
/** The keys of every window, for the tills worked from the keyboard. Each window's own keys come first (the item
 *  pickers, the quantity boxes); what they leave:
 *  - Enter in a box goes to the next box of the window, and from the last one to its main button (Save), which a tap
 *    or Enter then presses. A box in a form (sign in) keeps Enter for the form; a text area keeps it for its lines.
 *  - Up and Down in a box of a table go to the same box on the row above or below (a number box no longer counts up).
 *  - Ctrl+Enter presses the main button from anywhere in the window. */
function windowKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey) return;
  const t = e.target as HTMLElement, win = e.currentTarget;
  // the main button: the window's blue one (only when it can be pressed), else its red one (Reject, Delete)
  const main = () => {
    const f = win.querySelector(':scope > footer'); if (!f) return null;
    const p = f.querySelector<HTMLButtonElement>('.btn.primary');
    if (p) return p.disabled ? null : p;
    const d = [...f.querySelectorAll<HTMLButtonElement>('.btn.danger')].at(-1);
    return d && !d.disabled ? d : null;
  };
  if (e.key === 'Enter' && !e.shiftKey) {
    if (e.ctrlKey || e.metaKey) { const b = main(); if (b) { e.preventDefault(); b.click(); } return; }
    if (!t.matches(FIELD) || t instanceof HTMLTextAreaElement || t.closest('form')) return;
    const body = win.querySelector(':scope > .body'), list = body ? fieldsIn(body) : [], i = list.indexOf(t);
    if (i < 0) return;
    e.preventDefault();
    if (list[i + 1]) goTo(list[i + 1]); else main()?.focus();
    return;
  }
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.ctrlKey && !e.shiftKey && t instanceof HTMLInputElement && t.matches(FIELD) && t.type !== 'checkbox') {
    const td = t.closest('td'); let tr = td?.parentElement as HTMLTableRowElement | null;
    if (!td || !tr) return;
    e.preventDefault();
    const ci = td.cellIndex, k = Math.max(0, fieldsIn(td).indexOf(t));
    for (;;) {
      tr = (e.key === 'ArrowDown' ? tr.nextElementSibling : tr.previousElementSibling) as HTMLTableRowElement | null;
      if (!tr) return;
      const c = tr.cells[ci], fs = c ? fieldsIn(c) : [];
      if (fs.length) { goTo(fs[k] ?? fs[0]); return; }
    }
  }
}

// the windows open, newest last: only the top one answers Esc
const openModals: number[] = [];
let modalSeq = 0;
/** A window. Esc does not close it at once: it asks "Close this window?" first (Yes closes; No, Esc again or N keeps it).
 *  Only the window on top answers; Esc already handled inside it (a quantity box putting its value back) is left alone. */
export function Modal({ title, icon, children, foot, wide, xl, onClose }: { title: string; icon: string; children: ReactNode; foot?: ReactNode; wide?: boolean; xl?: boolean; onClose: () => void }) {
  const [ask, setAsk] = useState(false), id = useRef(0), no = useRef<HTMLButtonElement>(null), back = useRef<Element | null>(null);
  useEffect(() => { id.current = ++modalSeq; openModals.push(id.current); return () => { const i = openModals.indexOf(id.current); if (i >= 0) openModals.splice(i, 1); }; }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (openModals[openModals.length - 1] !== id.current) return;
      if (ask) {
        if (e.key === 'Escape' || e.key === 'n' || e.key === 'N') { e.preventDefault(); setAsk(false); }
        else if (e.key === 'y' || e.key === 'Y') { e.preventDefault(); onClose(); }
        return;
      }
      if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); back.current = document.activeElement; setAsk(true); }
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [onClose, ask]);
  // the question takes the focus; answering No puts it back where it was
  useEffect(() => { if (ask) no.current?.focus(); else if (back.current instanceof HTMLElement) { back.current.focus(); back.current = null; } }, [ask]);
  return (
    <div className="modal-wrap" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${xl ? 'xl' : wide ? 'wide' : ''}`} role="dialog" aria-modal="true" onKeyDown={windowKeys}>
        <header><Icon n={icon} /><span>{title}</span><button className="iconbtn dark" style={{ marginLeft: 'auto' }} onClick={onClose} aria-label="Close"><Icon n="x" /></button></header>
        <div className="body">{children}</div>{foot ? <footer>{foot}</footer> : null}
      </div>
      {ask ? <div className="mconfirm" role="alertdialog" aria-modal="true" aria-label="Close this window?" onClick={(e) => { if (e.target === e.currentTarget) setAsk(false); }}>
        <div className="mcbox"><Icon n="alert" /><b>Close this window?</b><span>What was typed in it is not kept.</span>
          <div className="mcbtns"><button ref={no} className="btn" id="mcno" onClick={() => setAsk(false)}>No, stay</button><button className="btn primary" id="mcyes" onClick={onClose}>Yes, close</button></div></div>
      </div> : null}
    </div>
  );
}

type Tone = 'ok' | 'bad' | 'warn';
const ToastCtx = createContext<(m: string, t?: Tone) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function Toasts({ children }: { children: ReactNode }) {
  const [list, setList] = useState<{ id: number; m: string; t: Tone; go?: boolean }[]>([]);
  const push = useCallback((m: string, t: Tone = 'ok') => {
    const id = Date.now() + Math.random();
    setList((l) => [...l, { id, m, t }]);
    setTimeout(() => setList((l) => l.map((x) => (x.id === id ? { ...x, go: true } : x))), 2800);
    setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), 3200);
  }, []);
  return <ToastCtx.Provider value={push}>{children}<div id="toasts" aria-live="polite">{list.map((x) => <div key={x.id} className={`toast ${x.t} ${x.go ? 'go' : ''}`}><Icon n={x.t === 'ok' ? 'check' : 'alert'} /><span>{x.m}</span></div>)}</div></ToastCtx.Provider>;
}
/** Runs an async action, shows its error under the form, and blocks double clicks. */
export function useAction() {
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const run = useCallback(async (f: () => Promise<unknown>) => {
    setBusy(true); setErr('');
    try { await f(); return true; } catch (e) { setErr((e as Error).message); return false; } finally { setBusy(false); }
  }, []);
  return { busy, err, setErr, run };
}
export const num = (v: string) => (v.trim() === '' ? NaN : Number(v.replace(',', '.')));
