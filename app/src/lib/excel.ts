// Any printed report as an Excel workbook: its heading lines and the rows of its tables, numbers as numbers. No outside
// library: the sheet is written by hand and zipped with zipStore.
import { saveBlob, zipStore } from './xlsx';

export type XCell = string | number;

/** A cell's text as Excel should hold it: amounts ("$1,234.50", "12 500 CDF", "-3.5") become numbers; codes, phone
 *  numbers and barcodes (digits with a leading 0, or long) stay text. */
export function excelValue(t: string): XCell {
  const s = t.replace(/\s+/g, ' ').trim();
  const m = /^(-?)\$?(-?)(\d{1,3}(?:[ ,]\d{3})+|\d+)(\.\d+)?(?: (?:CDF|USD|FC))?$/.exec(s);
  if (!m) return s;
  const digits = m[3].replace(/[ ,]/g, '');
  if (!m[4] && !/[ ,]/.test(m[3]) && ((digits.length > 1 && digits.startsWith('0')) || digits.length > 12)) return s;
  const n = Number(digits + (m[4] ?? ''));
  return m[1] || m[2] ? -n : n;
}

const X = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colName = (i: number) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

/** A one-sheet workbook of the rows (the first row in bold). */
export function xlsxBlob(rows: XCell[][], sheet = 'Report'): Blob {
  const width: number[] = [];
  for (const r of rows) r.forEach((v, i) => { width[i] = Math.max(width[i] ?? 8, Math.min(60, String(v).length + 2)); });
  const cell = (v: XCell, ci: number, ri: number, s: number) => (v === '' ? '' : typeof v === 'number'
    ? `<c r="${colName(ci)}${ri + 1}"${s ? ` s="${s}"` : ''}><v>${v}</v></c>`
    : `<c r="${colName(ci)}${ri + 1}" t="inlineStr"${s ? ` s="${s}"` : ''}><is><t xml:space="preserve">${X(v)}</t></is></c>`);
  const data = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + (width.length ? `<cols>${width.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '')
    + `<sheetData>${rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => cell(v, ci, ri, ri === 0 ? 1 : 0)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
    + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>';
  const name = X(sheet.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Report');
  return zipStore([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: 'xl/styles.xml', data: styles },
    { name: 'xl/worksheets/sheet1.xml', data },
  ]);
}

/** The rows of a printed report (browser only): the lines of its heading, then each heading, paragraph and table in
 *  order; a cell spanning columns is followed by empty ones, so the columns stay in line. */
export function rowsFromHTML(html: string): XCell[][] {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html'), out: XCell[][] = [];
  // a cell's lines: a line break or a block inside it starts a new one
  const lines = (e: Element) => { const c = e.cloneNode(true) as Element; c.querySelectorAll('br').forEach((x) => x.replaceWith('\n')); c.querySelectorAll('div, p').forEach((x) => x.before('\n'));
    return (c.textContent ?? '').split('\n').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean); };
  const line = (e: Element) => (e.textContent ?? '').replace(/\s+/g, ' ').trim();
  // the heading: the company on the left, the report's name, dates and who printed it on the right
  const head = doc.querySelector('.doc > div:first-child');
  if (head && !head.querySelector('table')) {
    const right = head.children[1], left = head.children[0];
    if (right) for (const e of right.children) { const t = line(e); if (t) out.push([t]); }
    if (left?.firstElementChild) { const t = line(left.firstElementChild); if (t) out.push([t]); }
    out.push([]);
  }
  for (const e of doc.querySelectorAll('h1, h2, h3, h4, p, table')) {
    if (head?.contains(e) || e.closest('table') !== e && e.closest('table')) continue;
    if (e.tagName !== 'TABLE') { const t = line(e); if (t) out.push([t]); continue; }
    for (const tr of (e as HTMLTableElement).rows) {
      const r: XCell[] = [];
      for (const td of tr.cells) {
        // an amount with its Francs under it: the amount; an item with its code under it: both, on one line
        const ls = lines(td), first = ls.length ? excelValue(ls[0]) : '';
        r.push(typeof first === 'number' ? first : excelValue(ls.join(' · ')));
        for (let k = 1; k < (td.colSpan || 1); k++) r.push('');
      }
      if (r.some((v) => v !== '')) out.push(r);
    }
    out.push([]);
  }
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}

/** Saves the report as "<name> <today>.xlsx". */
export function downloadExcel(html: string, name: string) {
  const rows = rowsFromHTML(html);
  saveBlob(xlsxBlob(rows, name), `${name.replace(/[\\/:*?"<>|]/g, ' ').trim()} ${new Date().toISOString().slice(0, 10)}.xlsx`);
}
