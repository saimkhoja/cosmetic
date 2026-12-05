// Excel (.xlsx) and CSV reading/writing with no outside library, so import works offline.
import { barcodesOf, itemBelowCost, itemProblem, MAX_BARCODES, splitBarcodes } from './items';

export const IMPCOLS = ['Name', 'Category', 'Gross carton cost USD', 'Net carton cost USD', 'Pcs per carton', 'Cost per pc USD', 'Price per pc USD', 'Price per half dozen USD', 'Price per dozen USD', 'Price per carton USD', 'Opening cartons', 'Opening pcs', 'Reorder at (pcs)', 'SKU', 'Barcode'];
const IMPKEYS: Record<string, string[]> = {
  name: ['name', 'item', 'itemname', 'nom', 'article', 'designation', 'produit'], category: ['category', 'categorie', 'cat'],
  cartonCost: ['cartoncost', 'costcarton', 'costofcarton', 'costofonecarton', 'coutcarton', 'prixachatcarton', 'grosscartoncost', 'grosscost', 'grosscostcarton', 'grosscostofonecarton', 'coutbrutcarton', 'coutbrut', 'prixachatbrutcarton'],
  netCost: ['netcartoncost', 'netcost', 'netcostcarton', 'netcostofonecarton', 'coutnetcarton', 'coutnet', 'prixachatnetcarton'],
  // the cost of one pc: for those who count cost by the pc; the gross carton cost is then it times the pcs per carton
  pcCost: ['costperpc', 'costpc', 'pccost', 'costperpiece', 'unitcost', 'costunit', 'grosscostperpc', 'coutparpiece', 'coutpiece', 'coutunitaire', 'prixachatpiece', 'prixachatparpiece'],
  perCarton: ['pcspercarton', 'piecespercarton', 'percarton', 'pcscarton', 'qtypercarton', 'pcsparcarton', 'piecesparcarton'],
  pc: ['priceperpc', 'pricepc', 'pcprice', 'priceperpiece', 'prixpiece', 'prixparpiece'], half: ['priceperhalfdozen', 'pricehalfdozen', 'halfdozenprice', 'priceper6', 'prixdemidouzaine', 'prixpardemidouzaine'], dzn: ['priceperdozen', 'pricedozen', 'dozenprice', 'prixdouzaine', 'prixpardouzaine'],
  ctn: ['pricepercarton', 'pricecarton', 'cartonprice', 'prixcarton', 'prixparcarton'], openCtn: ['openingcartons', 'cartons', 'stockcartons', 'openingstockcartons'],
  openPcs: ['openingpcs', 'loosepcs', 'stockpcs', 'openingstockpcs', 'openingloosepcs'], reorder: ['reorderat', 'reorder', 'reorderlevel', 'reorderatpcs', 'reorderwhenbelow'],
  sku: ['sku', 'code', 'itemcode', 'ref', 'reference'], barcode: ['barcode', 'ean', 'upc', 'gtin', 'codebarre', 'codebarres', 'codeabarres'],
};
export const hkey = (h: unknown) => String(h ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/usd$/, '').replace(/fc$/, '');
export function inum(v: unknown): number {
  if (typeof v === 'number') return v;
  let t = String(v ?? '').replace(/[\s$ ]/g, '');
  if (!t) return NaN;
  if (t.includes(',') && !t.includes('.')) t = t.replace(',', '.'); else t = t.replace(/,/g, '');
  return Number(t);
}

type Cell = string | number | boolean;
export async function readXlsx(buf: ArrayBuffer): Promise<Cell[][]> {
  const u8 = new Uint8Array(buf), dv = new DataView(buf), dec = new TextDecoder();
  let e = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('This file is not a valid .xlsx workbook');
  const n = dv.getUint16(e + 10, true), ent: Record<string, { m: number; cs: number; lo: number }> = {};
  let p = dv.getUint32(e + 16, true);
  for (let k = 0; k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    ent[dec.decode(u8.subarray(p + 46, p + 46 + nl))] = { m: dv.getUint16(p + 10, true), cs: dv.getUint32(p + 20, true), lo: dv.getUint32(p + 42, true) };
    p += 46 + nl + el + cl;
  }
  const file = async (name: string): Promise<string | null> => {
    const f = ent[name]; if (!f) return null;
    const st = f.lo + 30 + dv.getUint16(f.lo + 26, true) + dv.getUint16(f.lo + 28, true), d = u8.slice(st, st + f.cs);
    if (f.m === 0) return dec.decode(d);
    if (f.m !== 8) throw new Error('Unsupported compression in this workbook');
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open .xlsx files. Save the sheet as .csv and import that.');
    return await new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
  const xml = (t: string) => new DOMParser().parseFromString(t, 'application/xml');
  const tags = (d: Document | Element, t: string) => [...d.getElementsByTagNameNS('*', t)];
  const wb = await file('xl/workbook.xml'); if (!wb) throw new Error('This file is not a valid .xlsx workbook');
  const sh = tags(xml(wb), 'sheet')[0], rid = sh && (sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sh.getAttribute('r:id'));
  let target = 'worksheets/sheet1.xml';
  const rels = await file('xl/_rels/workbook.xml.rels');
  if (rels && rid) { const r = tags(xml(rels), 'Relationship').find((x) => x.getAttribute('Id') === rid); if (r) target = r.getAttribute('Target') || target; }
  const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
  const ss: string[] = [], sst = await file('xl/sharedStrings.xml');
  if (sst) tags(xml(sst), 'si').forEach((si) => ss.push(tags(si, 't').filter((t) => (t.parentNode as Element).localName !== 'rPh').map((t) => t.textContent).join('')));
  const sx = await file(path); if (!sx) throw new Error('The first sheet could not be found in this workbook');
  const out: Cell[][] = [];
  tags(xml(sx), 'row').forEach((row, ri) => {
    const rn = (parseInt(row.getAttribute('r') || '') || ri + 1) - 1, cells: Cell[] = (out[rn] = []);
    let ci = 0;
    tags(row, 'c').forEach((c) => {
      const ref = c.getAttribute('r');
      if (ref) { ci = 0; for (const ch of ref.replace(/\d+/g, '')) ci = ci * 26 + ch.charCodeAt(0) - 64; ci--; }
      const t = c.getAttribute('t'), v = tags(c, 'v')[0], vt = v ? v.textContent || '' : '';
      cells[ci] = t === 's' ? ss[+vt] ?? '' : t === 'inlineStr' ? tags(c, 't').map((x) => x.textContent).join('') : t === 'str' || t === 'e' ? vt : t === 'b' ? vt === '1' : vt === '' ? '' : Number(vt);
      ci++;
    });
  });
  return Array.from(out, (r) => r || []);
}

export function readCSV(text: string): string[][] {
  text = text.replace(/^﻿/, '');
  const lines = text.split(/\r?\n/);
  if (/^sep=.$/i.test(lines[0])) text = lines.slice(1).join('\n');
  const first = text.split(/\r?\n/)[0] || '', d = [';', ',', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = []; let row: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === d) { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(u: Uint8Array) { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
/** Tiny ZIP writer (stored, no compression) used for the .xlsx template. */
export function zipStore(files: { name: string; data: string }[]): Blob {
  const enc = new TextEncoder(), parts: BlobPart[] = [], cd: BlobPart[] = []; let off = 0, cdSize = 0;
  const put = (v: DataView, spec: [number, number, number][]) => spec.forEach(([o, x, s]) => (s === 4 ? v.setUint32(o, x, true) : v.setUint16(o, x, true)));
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.data), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    put(h, [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, 0, 2], [12, 33, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2], [28, 0, 2]]);
    const c = new DataView(new ArrayBuffer(46));
    put(c, [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, 0, 2], [14, 33, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, off, 4]]);
    parts.push(h, name, data); cd.push(c, name); off += 30 + name.length + data.length; cdSize += 46 + name.length;
  }
  const e = new DataView(new ArrayBuffer(22));
  put(e, [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, cdSize, 4], [16, off, 4], [20, 0, 2]]);
  return new Blob([...parts, ...cd, e], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
export function templateXlsx(): Blob {
  const X = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  const col = (i: number) => String.fromCharCode(65 + i);
  // the cost by the carton (Aloe, Argan) or by the pc (Rose: 2.5 a pc, 36 pcs = 90 a carton)
  const rows: (string | number)[][] = [IMPCOLS, ['Aloe vera gel 300 ml', 'Skin care', 60, '', 24, '', 4, 23, 45, 90, 5, 0, 24, '', ''], ['Argan oil shampoo 500 ml', 'Hair care', 72, 66, 12, '', 9, 50, '', 100, 2, 6, 12, '', ''], ['Rose body mist 100 ml', 'Fragrance', '', '', 36, 2.5, 3.5, '', 38, '', 3, 0, 36, '', '']];
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${IMPCOLS.map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="${i === 0 ? 34 : i === 1 ? 16 : 19}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (v === '' ? '' : typeof v === 'number' ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t>${X(v)}</t></is></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  return zipStore([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Items" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
}

export interface ImportRow {
  /** ok: a new item; update: an item already in the catalogue, whose details the row updates and whose stock it adds to */
  n: number; status: 'ok' | 'update' | 'bad' | 'skip'; msg: string; sku: string; barcode: string; qty: number;
  /** an item already in the catalogue: the details left empty on its row, which keep what the item has (cost, prices...) */
  keep?: ImportKeep[];
  /** its cost per pc, when only that was given and its pcs per carton are kept: the server makes the carton cost from it */
  pc_cost?: number;
  /** a selling price below the cost: allowed, flagged in red */
  below?: string;
  o: { name: string; category: string; carton_cost: number; net_cost: number; per_carton: number; pc: number; half: number; dzn: number; ctn: number; open_cartons: number; open_pcs: number; reorder: number | null };
}
/** Turns sheet rows into checked import rows; names, codes and barcodes already in the catalogue are skipped. */
/** The details of a row that an item already in the catalogue keeps when they are left empty. */
export type ImportKeep = 'category' | 'per_carton' | 'carton_cost' | 'net_cost' | 'pc' | 'half' | 'dzn' | 'ctn';
export function impParse(rows: Cell[][], existingNames: string[], existingSkus: string[], existingBarcodes: string[] = []): ImportRow[] {
  const hi = rows.findIndex((r) => r && r.some((c) => IMPKEYS.name.includes(hkey(c))));
  if (hi < 0) throw new Error('No header row found. The first row needs column names such as Name, Category, Carton cost USD. Download the template to see them.');
  const col: Record<string, number> = {};
  rows[hi].forEach((h, i) => { const k = hkey(h); Object.entries(IMPKEYS).forEach(([f, al]) => { if (col[f] === undefined && al.includes(k)) col[f] = i; }); });
  // only the name column is needed: an item already in the catalogue keeps what a row leaves out (its cost, prices,
  // pcs per carton, category), and a new item's row says which of them it is missing

  const g = (r: Cell[], f: string) => (col[f] === undefined ? '' : r[col[f]] ?? '');
  // what the catalogue has, and what the rows above already used
  const names0 = new Set(existingNames.map((n) => n.trim().toLowerCase())), skus0 = new Set(existingSkus.map((s) => s.toLowerCase())), codes0 = new Set(existingBarcodes);
  const names = new Set<string>(), skus = new Set<string>(), codes = new Set<string>();
  const out: ImportRow[] = [];
  rows.slice(hi + 1).forEach((r, i) => {
    if (!r || !r.some((c) => String(c ?? '').trim() !== '')) return;
    const name = String(g(r, 'name')).trim().replace(/\s+/g, ' ').slice(0, 60), sku = String(g(r, 'sku')).trim().slice(0, 20), bl = splitBarcodes(String(g(r, 'barcode'))), barcode = bl.join(';'), dz = inum(g(r, 'dzn')), hz = inum(g(r, 'half')), ct = inum(g(r, 'ctn'));
    const oc = inum(g(r, 'openCtn')), op = inum(g(r, 'openPcs')), ro = inum(g(r, 'reorder'));
    const o = { name, category: String(g(r, 'category')).trim().replace(/\s+/g, ' ').slice(0, 30) || 'Other', carton_cost: inum(g(r, 'cartonCost')), net_cost: inum(g(r, 'netCost')), per_carton: inum(g(r, 'perCarton')), pc: (() => { const v = inum(g(r, 'pc')); return isNaN(v) ? 0 : v; })(), half: isNaN(hz) ? 0 : hz, dzn: isNaN(dz) ? 0 : dz, ctn: isNaN(ct) ? 0 : ct,
      open_cartons: isNaN(oc) ? 0 : oc, open_pcs: isNaN(op) ? 0 : op, reorder: isNaN(ro) ? null : ro };
    // a cost per pc gives the gross carton cost when that is empty; given both, they must agree (to the cent per pc)
    const pcc = inum(g(r, 'pcCost')), pccBad = String(g(r, 'pcCost')).trim() !== '' && (isNaN(pcc) || pcc < 0);
    // given only by the pc (the carton columns empty or 0): an empty or 0 pcs per carton means it is sold by the pc (1),
    // and a 0 gross or net carton cost counts as empty
    if (!pccBad && !isNaN(pcc) && pcc > 0 && !(o.carton_cost > 0)) {
      if (!(o.per_carton > 0)) o.per_carton = 1;
      o.carton_cost = Math.round(pcc * o.per_carton * 1e9) / 1e9;  // not rounded to the cent: the price may equal the cost
      if (o.net_cost === 0) o.net_cost = NaN;
    }
    const row: ImportRow = { n: hi + i + 2, o, sku, barcode, status: 'ok', msg: '', qty: 0 };
    // an item already in the catalogue (by its code, name or a barcode) is updated from the row and gets its stock
    const known = (!!sku && skus0.has(sku.toLowerCase())) || (!!name && names0.has(name.toLowerCase())) || bl.some((b) => codes0.has(b));
    // what its row leaves empty, it keeps: its cost, prices, pcs per carton and category stay as they are
    const empty = (f: string) => col[f] === undefined || String(g(r, f)).trim() === '';
    const keep: ImportKeep[] = !known ? [] : ([['category', 'category'], ['per_carton', 'perCarton'], ['net_cost', 'netCost'], ['pc', 'pc'], ['half', 'half'], ['dzn', 'dzn'], ['ctn', 'ctn']] as const)
      .filter(([, f]) => empty(f)).map(([k]) => k as ImportKeep);
    if (known && empty('cartonCost') && (empty('pcCost') || keep.includes('per_carton'))) {
      keep.push('carton_cost');
      // a cost per pc with the pcs per carton kept: the server multiplies it by the item's own pcs per carton
      if (!empty('pcCost') && !pccBad) row.pc_cost = pcc;
    }
    if (keep.length) row.keep = keep;
    if (pccBad) { row.status = 'bad'; row.msg = 'Cost per pc must be a number, or left empty'; out.push(row); return; }
    if (!isNaN(pcc) && o.per_carton > 0 && o.carton_cost > 0 && Math.abs(o.carton_cost / o.per_carton - pcc) > 0.005) { row.status = 'bad'; row.msg = `The gross carton cost and the cost per pc do not agree (${o.carton_cost} / ${o.per_carton} pcs is not ${pcc} a pc)`; out.push(row); return; }
    if (name && names.has(name.toLowerCase())) { row.status = 'bad'; row.msg = 'This name is in the file twice'; }
    else if (sku && skus.has(sku.toLowerCase())) { row.status = 'bad'; row.msg = 'This code is in the file twice'; }
    else if (bl.some((b) => codes.has(b))) { row.status = 'bad'; row.msg = `This barcode is in the file twice (${bl.find((b) => codes.has(b))})`; }
    else if (bl.some((b) => !/^[A-Za-z0-9-]{1,32}$/.test(b))) { row.status = 'bad'; row.msg = 'Each barcode must be 1 to 32 letters or digits (no / or spaces); separate several with ;'; }
    else if (bl.length > MAX_BARCODES) { row.status = 'bad'; row.msg = `At most ${MAX_BARCODES} barcodes per item`; }
    else if (isNaN(o.net_cost) && isNaN(inum(g(r, 'netCost'))) && String(g(r, 'netCost')).trim() !== '') { row.status = 'bad'; row.msg = 'Net carton cost must be a number, or left empty'; }
    else {
      // a row that keeps some of the item's details is checked for what it gives; the server checks the whole item
      const given = (k: ImportKeep, v: number) => keep.includes(k) || (!isNaN(v) && v >= 0);
      const p = keep.length
        ? (!given('carton_cost', o.carton_cost) ? 'The cost must be a number, or left empty'
          : !keep.includes('per_carton') && !(o.per_carton >= 1 && o.per_carton % 1 === 0) ? 'Pcs per carton must be a whole number of 1 or more, or left empty'
          : (['pc', 'half', 'dzn', 'ctn'] as const).some((k) => !keep.includes(k) && (isNaN(inum(g(r, k))) || inum(g(r, k)) < 0)) ? 'Prices must be numbers of 0 or more, or left empty'
          : null)
        : itemProblem({ ...o, is_bundle: false, set_cost: 0, set_price: 0, pcs: 0, piece: 0 });
      const bc = p || keep.length ? [] : itemBelowCost({ ...o, is_bundle: false, set_cost: 0, set_price: 0, pcs: 0, piece: 0 }); if (bc.length) row.below = bc.join('; ');
      if (p) { row.status = 'bad'; row.msg = p === 'Enter the cost of one carton' && col.pcCost !== undefined ? 'Enter the cost per pc (or the gross carton cost)' : p; }
      else if (oc < 0 || op < 0 || ro < 0) { row.status = 'bad'; row.msg = 'Stock and reorder cannot be negative'; }
      else if ([oc, op, ro].some((x) => !isNaN(x) && x % 1)) { row.status = 'bad'; row.msg = 'Stock and reorder must be whole numbers'; }
      else {
        row.qty = keep.includes('per_carton') ? (o.open_cartons ? NaN : o.open_pcs) : o.open_cartons * o.per_carton + o.open_pcs; if (row.o.reorder === null && !known) row.o.reorder = o.per_carton;
        const added = isNaN(row.qty) ? `${o.open_cartons} ctn${o.open_pcs ? ` + ${o.open_pcs} pcs` : ''} added` : row.qty > 0 ? `${row.qty} pcs added` : '';
        if (known) { row.status = 'update'; row.msg = `In the catalogue: ${keep.length === 8 ? 'details kept' : 'details updated'}${added ? ', ' + added : ''}${keep.includes('carton_cost') ? ', cost kept' : ''}`; }
        names.add(name.toLowerCase()); if (sku) skus.add(sku.toLowerCase()); bl.forEach((b) => codes.add(b));
      }
    }
    out.push(row);
  });
  if (!out.length) throw new Error('The sheet has a header row but no items under it');
  return out;
}
export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/** A row of the item template read for adding stock to shops: an item already in the catalogue (only its quantity is
 *  used), a new item to make from the row, a row with nothing to add, or a row with an error. */
export interface StockImportRow { n: number; kind: 'existing' | 'new' | 'none' | 'bad'; msg: string; product_id: string | null; name: string; qty: number; row: ImportRow }
type Known = { id: string; name: string; sku: string; active: boolean; is_bundle: boolean; per_carton: number; barcode?: string | null; barcodes?: string[] | null };
/** Reads the item template for stock: each row is matched to the catalogue by code, barcode or name. A match adds its
 *  cartons and pcs (with the item's own pcs per carton) and keeps its details as they are; any other row must be a
 *  complete new item, checked like the item import. */
export function impStock(rows: Cell[][], products: Known[]): StockImportRow[] {
  const parsed = impParse(rows, [], [], []);
  return parsed.map((r) => {
    const codes = r.barcode ? r.barcode.split(';') : [], nm = r.o.name.toLowerCase();
    const p = (r.sku ? products.find((x) => x.sku.toLowerCase() === r.sku.toLowerCase()) : undefined)
      ?? products.find((x) => codes.length > 0 && barcodesOf(x).some((b) => codes.includes(b)))
      ?? products.find((x) => x.active && x.name.trim().toLowerCase() === nm);
    const base = { n: r.n, name: r.o.name, row: r, product_id: null, qty: 0 };
    if (p) {
      if (!p.active) return { ...base, kind: 'bad', msg: `${p.name} is archived: restore it in Inventory first`, product_id: p.id, name: p.name };
      const oc = r.o.open_cartons, op = r.o.open_pcs;
      if (!(oc >= 0) || !(op >= 0) || oc % 1 || op % 1) return { ...base, kind: 'bad', msg: 'Cartons and pcs must be whole numbers of 0 or more', product_id: p.id, name: p.name };
      const qty = (p.is_bundle ? 0 : oc * Math.max(1, p.per_carton)) + op;
      return { ...base, kind: qty > 0 ? 'existing' : 'none', msg: qty > 0 ? '' : 'No quantity to add', product_id: p.id, name: p.name, qty };
    }
    if (r.status === 'ok') return { ...base, kind: 'new', msg: '', qty: r.qty };
    return { ...base, kind: 'bad', msg: r.status === 'skip' ? 'This new item is in the file twice' : r.msg };
  });
}
