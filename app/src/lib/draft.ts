// Unsaved work kept on this device: the goods in voucher or the delivery the user is entering survives a page refresh,
// the screen lock (which closes every open window) or a closed browser. A draft is per user and per kind, goes when the
// window is closed on purpose or its work is saved, and is forgotten after 7 days. The device may refuse storage
// (private mode, full): then nothing is kept, as before.
const DAYS = 7;
export type DraftKind = 'goods-in' | 'delivery';
const key = (kind: DraftKind, uid?: string | null) => `qs-draft:${kind}:${uid ?? ''}`;

export function loadDraft<T>(kind: DraftKind, uid?: string | null): { at: number; v: T } | null {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(key(kind, uid)); if (!raw) return null;
    const d = JSON.parse(raw) as { at: number; v: T };
    if (!d || typeof d.at !== 'number' || Date.now() - d.at > DAYS * 864e5) { localStorage.removeItem(key(kind, uid)); return null; }
    return d;
  } catch { return null; }
}
export const hasDraft = (kind: DraftKind, uid?: string | null) => !!loadDraft(kind, uid);
export function saveDraft<T>(kind: DraftKind, uid: string | null | undefined, v: T) {
  if (!uid) return;
  try { localStorage.setItem(key(kind, uid), JSON.stringify({ at: Date.now(), v })); } catch { /* storage full or refused */ }
}
export function clearDraft(kind: DraftKind, uid?: string | null) {
  if (!uid) return;
  try { localStorage.removeItem(key(kind, uid)); } catch { /* refused */ }
}
/** A quantity line typed in a draft (an item with a quantity or a unit chosen). */
export const anyQty = (lines: Record<string, { n: string }>) => Object.values(lines).some((l) => l.n.trim() !== '');
