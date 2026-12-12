// Money and date formatting, as on the approved demo.
/** Francs rounded UP to the next 50 (4 220 -> 4 250, 4 260 -> 4 300); whole 50s stay. Cents first, so float noise
 *  (0.1 x 3000 = 300.00000000000006) does not push a round amount up. Mirrors app.to_cdf. */
export const up50 = (cdf: number) => Math.ceil(Math.round((Number(cdf) || 0) * 100) / 100 / 50) * 50;
/** Shop price in Francs: USD x the sales rate to the nearest 10 FC first (the price as it always was, so a fraction of a
 *  Franc never moves 3 000 to 3 050), then up to the next 50 FC: 3 000 stays, 3 010 and 3 040 become 3 050, 4 280 becomes
 *  4 300. Mirrors app.to_cdf. */
export const toCDF = (usd: number, rate: number) => up50(Math.round(Math.round(Number(usd) * Number(rate) * 100) / 100 / 10) * 10);
/** Francs the rounding added to a price (USD x rate up to the next 50), to the whole Franc: 4 275 -> 4 300 is 25. */
export const roundedBy = (usd: number, rate: number) => Math.max(0, Math.round(toCDF(usd, rate) - Number(usd) * Number(rate)));
/** A whole number with commas between thousands (1,234,567), like the dollar amounts; CDF amounts use it. */
export const fNum = (n: number) => Math.round(Number(n) || 0).toLocaleString('en-US');
export const fCDF = (n: number) => fNum(n) + ' CDF';
export const fUSD = (n: number) => (n < 0 ? '-' : '') + '$' + Math.abs(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const ld = (t: string | number | Date) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
export const today = () => ld(Date.now());
export const dt = (t: string | number) => new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const tm = (t: string | number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
export const shortCDF = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(Math.round(n)));
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export const sum = <T,>(a: T[], f: (x: T) => number) => a.reduce((s, x) => s + f(x), 0);
/** The internal rate (suppliers, expenses, vouchers); an installation without it uses the sales rate. */
export const bookRate = (s?: { rate?: number; book_rate?: number } | null) => Number(s?.book_rate || s?.rate || 1);

/** the screen lock time as words: 60 → "1 hour", 120 → "2 hours", 30 → "30 minutes", 0 → "never" */
export function lockLabel(m: number) {
  if (!m) return 'never';
  return m % 60 === 0 ? (m === 60 ? '1 hour' : `${m / 60} hours`) : `${m} minutes`;
}
