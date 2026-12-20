import { describe, expect, it } from 'vitest';
import { fCDF, toCDF, up50 } from './format';
import { cashNotes, ctnTxt, goodsValue, hotSort, marginPct, overLimit, payment, pcValue, pctOf, stockValue, takeLocal, totals, unitsOf, usdNotes } from './units';
import { barcodesOf, costThatCounts, custName, findByCode, hasBarcode, itemBelowCost, itemProblem, pickList, scanInQty, splitBarcodes } from './items';
import { crc32, impParse, inum, readCSV } from './xlsx';
import type { Product } from './types';

const P = (o: Partial<Product>): Product => ({ id: 'p', sku: 'SK-1', name: 'X', category: 'C', stock_unit: 'pcs', is_bundle: false, per_carton: 24, pieces_per_set: 0,
  price_usd: 1.5, half_dozen_usd: 0, dozen_usd: 16, carton_usd: 30, piece_usd: 0, reorder: 0, wh_qty: 0, active: true, ...o });

describe('money', () => {
  it('rounds shop prices up to the next 50 CDF', () => {
    expect(toCDF(1.5, 2850)).toBe(4300);   // 4 275
    expect(toCDF(1.48, 2850)).toBe(4250);  // 4 218
    expect(toCDF(0.1, 3000)).toBe(300);    // 300.00000000000006 stays 300
    // a fraction of a Franc, or a few Francs, over a round price leaves it as it was
    expect(toCDF(1.0715, 2800)).toBe(3000);  // 3 000.2
    expect(toCDF(3004 / 2800, 2800)).toBe(3000);
    expect(toCDF(3005 / 2800, 2800)).toBe(3050); // 3 010 at the nearest 10
    expect(toCDF(3040 / 2800, 2800)).toBe(3050);
    expect([up50(4201), up50(4249), up50(4250), up50(4251), up50(4300), up50(0)]).toEqual([4250, 4250, 4250, 4300, 4300, 0]);
    expect(toCDF(16, 2850)).toBe(45600);
    expect(toCDF(30, 2850)).toBe(85500);
    expect(fCDF(1234567)).toBe('1,234,567 CDF');
  });
  it('computes discount and included VAT as the server does', () => {
    const t = totals([{ price: 85500, qty: 1 }, { price: 4000, qty: 1 }], 10, 16);
    expect(t).toMatchObject({ gross: 89500, disc: 8950, total: 80550, vat: 11110, ht: 69440, pct: 10 });
  });
  it('takes a discount as an amount and works out its percentage as the server does', () => {
    const t = totals([{ price: 4560, qty: 10 }], { amount: 5000 }, 16);
    expect(t).toMatchObject({ gross: 45600, disc: 5000, total: 40600, pct: 10.96 });
    expect(totals([{ price: 4560, qty: 10 }], 2.5, 16)).toMatchObject({ disc: 1140, total: 44460, pct: 2.5 });
    expect(overLimit(totals([{ price: 4560, qty: 10 }], { amount: 14000 }, 16))).toBe(true);
    expect(overLimit(totals([{ price: 4560, qty: 10 }], { amount: 13680 }, 16))).toBe(false);
    expect(pctOf(3000, 45600)).toBe(6.58);
  });
});

describe('units', () => {
  it('pcs, dozen and carton for a carton item', () => {
    expect(unitsOf(P({})).map((u) => `${u.u}:${u.mult}`)).toEqual(['pcs:1', 'dzn:12', 'carton:24']);
  });
  it('no half carton that is as many pcs as a unit the item already sells, and never a quarter carton', () => {
    // 24 to the carton: half a carton is the dozen
    expect(unitsOf(P({ half_dozen_usd: 8.5 })).map((u) => u.u)).toEqual(['pcs', 'half dzn', 'dzn', 'carton']);
    // no dozen price: the half carton of 12 is its own unit
    expect(unitsOf(P({ dozen_usd: 0 })).map((u) => `${u.u}:${u.mult}`)).toEqual(['pcs:1', 'carton:24', 'half ctn:12']);
    expect(unitsOf(P({ per_carton: 4 })).map((u) => u.u)).toEqual(['pcs', 'dzn', 'carton', 'half ctn']);
  });
  it('half carton at half the carton price, when the pcs divide', () => {
    const us = unitsOf(P({ per_carton: 36, carton_usd: 50 }));
    expect(us.filter((u) => u.u.endsWith('ctn')).map((u) => `${u.u}:${u.mult}:${toCDF(u.usd, 2800)}`)).toEqual(['half ctn:18:70000']);
    expect(unitsOf(P({ per_carton: 30 })).map((u) => u.u)).toEqual(['pcs', 'dzn', 'carton', 'half ctn']);
    expect(unitsOf(P({ per_carton: 25 })).map((u) => u.u)).toEqual(['pcs', 'dzn', 'carton']);
    expect(unitsOf(P({ carton_usd: 0 })).map((u) => u.u)).toEqual(['pcs', 'dzn']);
  });
  it('no dozen when the carton is 12 or no dozen price', () => {
    expect(unitsOf(P({ per_carton: 12 })).map((u) => u.u)).toEqual(['pcs', 'carton', 'half ctn']);
    expect(unitsOf(P({ dozen_usd: 0 })).map((u) => u.u)).toEqual(['pcs', 'carton', 'half ctn']);
  });
  it('half dozen when it has a price; carton only when it has a price', () => {
    expect(unitsOf(P({ half_dozen_usd: 8.5 })).map((u) => `${u.u}:${u.mult}`)).toEqual(['pcs:1', 'half dzn:6', 'dzn:12', 'carton:24']);
    expect(unitsOf(P({ half_dozen_usd: 8.5, per_carton: 6 })).map((u) => u.u)).toEqual(['pcs', 'dzn', 'carton', 'half ctn']);
    expect(unitsOf(P({ carton_usd: 0 })).map((u) => u.u)).toEqual(['pcs', 'dzn']);
    expect(unitsOf(P({ price_usd: 0 })).map((u) => u.u)).toEqual(['dzn', 'carton']);
    expect(pcValue(P({ price_usd: 0 }))).toBeCloseTo(16 / 12);
  });
  it('hot items first, seasonal items out of season last', () => {
    const list = [P({ id: 'a', name: 'A' }), P({ id: 'b', name: 'B' }), P({ id: 'c', name: 'C' }), P({ id: 'd', name: 'D' })];
    const ranks = [{ product_id: 'a', sold_30: 2, in_season: true }, { product_id: 'b', sold_30: 50, in_season: false }, { product_id: 'c', sold_30: 9, in_season: true }, { product_id: 'd', sold_30: 0, in_season: true }];
    expect(hotSort(list, ranks).map((p) => p.id)).toEqual(['c', 'a', 'd', 'b']);
  });
  it('set and piece for a mixed set', () => {
    expect(unitsOf(P({ is_bundle: true, stock_unit: 'set', piece_usd: 1.8 })).map((u) => u.u)).toEqual(['set', 'piece']);
  });
  it('shows cartons plus pcs', () => {
    expect(ctnTxt(P({}), 148)).toBe('6 ctn + 4 pcs');
    expect(ctnTxt(P({}), 10)).toBe('');
  });
  it('opens sets when pieces are sold, like the server', () => {
    expect(takeLocal({ qty: 2, open_pieces: 0 }, 13, 0, true, 12)).toEqual({ qty: 1, open_pieces: 1 });
    expect(takeLocal({ qty: 10, open_pieces: 0 }, 2, 24, false, 0)).toEqual({ qty: -38, open_pieces: 0 });
  });
});

describe('item validation', () => {
  const base = { name: 'A', category: 'B', is_bundle: false, carton_cost: 24, per_carton: 24, pc: 1.5, half: 0, dzn: 16, ctn: 30, set_cost: 0, set_price: 0, pcs: 0, piece: 0 };
  it('accepts a good carton item', () => expect(itemProblem(base)).toBeNull());
  it('allows a price below cost, flagged', () => {
    expect(itemProblem({ ...base, pc: 0.5 })).toBeNull();
    expect(itemBelowCost({ ...base, pc: 0.5 })).toEqual(['Price per pc is below the cost of one pc ($1.00)']);
    expect(itemBelowCost({ ...base, dzn: 10 })[0]).toMatch(/dozen is below/);
    expect(itemBelowCost({ ...base, ctn: 20 })[0]).toMatch(/carton is below the carton cost/);
    expect(itemBelowCost({ ...base, half: 5 })[0]).toMatch(/half dozen is below/);
    expect(itemBelowCost(base)).toEqual([]);
  });
  it('every price is optional, but one is needed', () => {
    expect(itemProblem({ ...base, ctn: 0, half: 0, dzn: 0 })).toBeNull();
    expect(itemProblem({ ...base, pc: 0 })).toBeNull();
    expect(itemProblem({ ...base, pc: 0, dzn: 0, ctn: 0 })).toMatch(/at least one selling price/);
  });
  it('takes one pc per carton, priced per pc or per carton', () => {
    const one = { ...base, carton_cost: 2, per_carton: 1, pc: 0, dzn: 0, ctn: 3 };
    expect(itemProblem(one)).toBeNull();
    expect(itemProblem({ ...one, ctn: 1.5 })).toBeNull();
    expect(itemBelowCost({ ...one, ctn: 1.5 })[0]).toMatch(/pc is below/);
    expect(itemProblem({ ...one, per_carton: 0 })).toMatch(/1 or more/);
  });
  it('a net cost, when given, is the cost the prices are checked against', () => {
    // gross 24 a carton of 24 ($1 a pc); net 12 ($0.50 a pc)
    expect(itemBelowCost({ ...base, pc: 0.8 })[0]).toMatch(/pc is below/);
    expect(itemBelowCost({ ...base, pc: 0.8, net_cost: 12 })).toEqual([]);
    expect(itemBelowCost({ ...base, pc: 0.4, net_cost: 12 })).toEqual(['Price per pc is below the cost of one pc ($0.50)']);
    expect(itemBelowCost({ ...base, ctn: 20, net_cost: 12 })).toEqual([]);
    expect(itemBelowCost({ ...base, pc: 0, dzn: 0, ctn: 30, net_cost: 36 })[0]).toMatch(/carton is below/);
    expect(itemProblem({ ...base, net_cost: NaN })).toBeNull();   // empty: the gross cost counts
    expect(itemProblem({ ...base, net_cost: -1 })).toMatch(/net cost cannot be negative/);
    const set = { ...base, is_bundle: true, set_cost: 10, set_price: 8, pcs: 12, piece: 1 };
    expect(itemProblem(set)).toBeNull();
    expect(itemBelowCost(set)[0]).toMatch(/set is below/);
    expect(itemBelowCost({ ...set, net_cost: 7 })).toEqual([]);
  });
  it('the cost that counts is the net cost if given, else the gross cost', () => {
    expect(costThatCounts(24, 12)).toBe(12);
    expect(costThatCounts(24, null)).toBe(24);
    expect(costThatCounts(24, undefined)).toBe(24);
    expect(costThatCounts(24, NaN)).toBe(24);
    expect(costThatCounts(24, 0)).toBe(0);
  });
});

describe('import', () => {
  it('reads French-locale CSV with ; and quoted fields', () => {
    const rows = readCSV('Nom;Catégorie;Carton cost USD;Pcs per carton;Price per pc USD;Price per dozen USD;Price per carton USD;Opening cartons\n"Rose mist; 100 ml";Fragrance;84;36;3,5;38;120;3\n');
    const r = impParse(rows, [], []);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ status: 'ok', qty: 108, o: { name: 'Rose mist; 100 ml', pc: 3.5, reorder: 36 } });
  });
  it('reads an optional net carton cost', () => {
    const rows = [['Name', 'Category', 'Gross carton cost USD', 'Net carton cost USD', 'Pcs per carton', 'Price per pc USD'], ['Net one', 'X', 24, 12, 24, 0.8], ['Gross one', 'X', 24, '', 24, 1.5], ['Bad net', 'X', 24, 'abc', 24, 1.5], ['Under net', 'X', 24, 12, 24, 0.4]];
    const r = impParse(rows, [], []);
    expect(r.map((x) => x.status)).toEqual(['ok', 'ok', 'bad', 'ok']);
    expect(r[0].o.net_cost).toBe(12);
    expect(r[1].o.net_cost).toBeNaN();
    expect(r[2].msg).toMatch(/Net carton cost must be a number/);
    expect(r[3].below).toMatch(/pc is below/);   // allowed, flagged
  });
  it('updates items already in the catalogue, makes new ones and flags bad rows', () => {
    const rows = [['Name', 'Category', 'Carton cost USD', 'Pcs per carton', 'Price per pc USD', 'Price per carton USD', 'Opening cartons'], ['Shea lotion', 'Skin', 76, 24, 5, 108, 2], ['Cheap', 'X', 100, 10, 5, 90], ['New one', 'X', 10, 10, 2, 15], ['New one', 'X', 10, 10, 2, 15]];
    const r = impParse(rows, ['shea lotion'], []);
    expect(r.map((x) => x.status)).toEqual(['update', 'ok', 'ok', 'bad']);
    expect(r[1].below).toMatch(/below the cost/);   // priced below cost: allowed, flagged
    expect([r[0].qty, r[0].msg, r[3].msg]).toEqual([48, 'In the catalogue: details updated, 48 pcs added', 'This name is in the file twice']);
  });
  it('an item already in the catalogue keeps what its row leaves empty; a new item still needs its cost', () => {
    const rows = [['Name', 'Category', 'Carton cost USD', 'Cost per pc USD', 'Pcs per carton', 'Price per pc USD', 'Opening cartons', 'Opening pcs'],
      ['Shea lotion', '', '', '', '', '', 1, 5], ['Rose mist', '', '', 1.5, '', 4, '', ''], ['Brand new', 'X', '', '', 12, 2, '', ''], ['Shea body', '', 'abc', '', '', '', '', '']];
    const r = impParse(rows, ['shea lotion', 'rose mist', 'shea body'], []);
    expect(r.map((x) => x.status)).toEqual(['update', 'update', 'bad', 'bad']);
    expect(r[0].keep).toEqual(['category', 'per_carton', 'net_cost', 'pc', 'half', 'dzn', 'ctn', 'carton_cost']);
    expect(r[0].msg).toBe('In the catalogue: details kept, 1 ctn + 5 pcs added, cost kept');
    expect(r[1].keep).toContain('carton_cost');
    expect(r[1].keep).not.toContain('pc');
    expect(r[1].pc_cost).toBe(1.5);
    expect(r[2].msg).toMatch(/cost/i);
    expect(r[3].msg).toMatch(/cost must be a number/);
  });
  it('parses numbers written the French way', () => { expect(inum('1,80')).toBe(1.8); expect(inum('$1 500')).toBe(1500); });
  it('crc32 matches the standard value', () => expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926));
});

describe('supermarket', () => {
  const list = [P({ id: 'a', sku: 'SK-101', barcode: '6001234567890' }), P({ id: 'b', sku: 'SK-102', barcode: null })];
  it('finds an item by its barcode, then by its code', () => {
    expect(findByCode(list, ' 6001234567890 ')?.id).toBe('a');
    expect(findByCode(list, 'sk-102')?.id).toBe('b');
    expect(findByCode(list, '600123')).toBeUndefined();
    expect(findByCode(list, '')).toBeUndefined();
  });
  it('shows a sale without a name as walk-in', () => { expect(custName('')).toBe('Walk-in'); expect(custName('Mama Rose')).toBe('Mama Rose'); });
  it('imports barcodes: a known one updates its item, one used twice in the file is refused', () => {
    const rows = [['Name', 'Category', 'Carton cost USD', 'Pcs per carton', 'Price per pc USD', 'Barcode'],
      ['Soap A', 'Bath', 24, 24, 1.5, 6001234567890], ['Soap B', 'Bath', 24, 24, 1.5, '6009 9999'], ['Soap C', 'Bath', 24, 24, 1.5, '6009 9999'], ['Soap D', 'Bath', 24, 24, 1.5, '60*1']];
    const r = impParse(rows, [], [], ['6001234567890']);
    expect(r.map((x) => x.status)).toEqual(['update', 'ok', 'bad', 'bad']);
    expect(r[1].barcode).toBe('60099999');
  });
});
describe('cash received', () => {
  it('offers the exact total and the next round notes', () => {
    expect(cashNotes(12550)).toEqual([12550, 13000, 15000, 20000]);
    expect(cashNotes(5000)).toEqual([5000, 10000]);
  });
});
describe('payment in USD and CDF', () => {
  it('converts dollars at the sale rate and gives change in Francs', () => {
    const p = payment(40000, 2850, 20, '', false);
    expect([p.value, p.change, p.short, p.changeUsd, p.changeCdf, p.maxDollars]).toEqual([57000, 17000, 0, 0, 17000, 5]);
    expect(p.pay).toEqual({ tendered: 57000, paid_usd: 20, paid_cdf: 0, change_usd: 0, usd_rate: 2850 });
  });
  // the shop prices at 2 350 but gives only 2 300 for a dollar, so Francs make up the difference
  it('values dollars at the internal rate, so the Francs on top are still owed', () => {
    const p = payment(23500, 2350, 10, '', false, 2300);
    expect([p.value, p.short, p.change]).toEqual([23000, 500, 0]);      // $10 no longer covers a 23 500 bill
    expect(p.due).toBe(10.22);                                          // 23 500 at 2 300
    const paid = payment(23500, 2350, 10, 500, false, 2300);
    expect([paid.value, paid.short, paid.change]).toEqual([23500, 0, 0]);
    expect(paid.pay).toEqual({ tendered: 23500, paid_usd: 10, paid_cdf: 500, change_usd: 0, usd_rate: 2300 });
  });
  it('ten times the bill needs ten times the Francs on top', () => {
    expect(payment(235000, 2350, 100, '', false, 2300).short).toBe(5000);
    expect(payment(235000, 2350, 100, 5000, false, 2300).short).toBe(0);
  });
  it('gives dollars back at the same rate', () => {
    const p = payment(23500, 2350, 20, '', true, 2300);
    expect([p.value, p.change, p.changeUsd, p.changeCdf]).toEqual([46000, 22500, 9, 1800]);
  });
  it('gives whole dollars back and the rest in Francs', () => {
    const p = payment(40000, 2850, 20, 0, true);
    expect([p.changeUsd, p.changeCdf, p.pay.change_usd]).toEqual([5, 2750, 5]);
  });
  it('mixes dollars and Francs, and says what is still due', () => {
    expect(payment(40000, 2850, 10, 11500).change).toBe(0);
    expect(payment(40000, 2850, 10, 5000).short).toBe(6500);
    expect(payment(40000, 2850, 0, 0).due).toBe(14.04);
  });
  it('asks for the Francs still to pay rounded up to 50', () => {
    const p = payment(30000, 2850, 10, '', false, 2833);   // $10 = 28 330
    expect([p.short, p.toPay]).toEqual([1670, 1700]);
    expect(payment(40000, 2850, 10, 5000).toPay).toBe(6500);
  });
  it('never gives back more dollars than were received', () => {
    expect(payment(1000, 2850, 0, 20000, true).changeUsd).toBe(0);
    expect(payment(1000, 2850, 2, 20000, true).changeUsd).toBe(2);
  });
  it('offers the USD notes that cover what is due', () => { expect(usdNotes(14.04)).toEqual([20, 50, 100]); expect(usdNotes(0.4)).toEqual([1, 5, 10]); });
});
describe('goods in and delivery lists', () => {
  const items = [P({ id: 'a', name: 'Aloe', sku: 'SK-1', barcodes: ['6001234567890'] }), P({ id: 'b', name: 'Brume', sku: 'SK-2' }), P({ id: 'c', name: 'Cologne', sku: 'SK-3', category: 'Fragrance' })];
  const ids = (r: { hits: Product[]; rest: Product[] }) => [...r.hits, ...r.rest].map((p) => p.id);
  it('keeps the order when quantities are typed', () => {
    expect(ids(pickList(items, () => true, () => false, ''))).toEqual(['a', 'b', 'c']);
    expect(ids(pickList(items, () => true, (p) => p.id === 'c', ''))).toEqual(['a', 'b', 'c']);
  });
  it('puts search matches first, then the rest', () => {
    const r = pickList(items, () => true, () => false, 'frag');
    expect(r.hits.map((p) => p.id)).toEqual(['c']); expect(r.rest.map((p) => p.id)).toEqual(['a', 'b']);
    expect(pickList(items, () => true, () => false, '6001234567890').hits.map((p) => p.id)).toEqual(['a']);
  });
  it('shows only the chosen items without a search, plus those with a quantity', () => {
    expect(ids(pickList(items, (p) => p.id === 'a', (p) => p.id === 'c', ''))).toEqual(['a', 'c']);
    expect(ids(pickList(items, () => true, (p) => p.id === 'c', '', 1))).toEqual(['a', 'c']);   // past the row limit, entered items stay
  });
  it('finds a barcode scanned into a quantity box', () => {
    expect(scanInQty(items, '126001234567890')).toMatchObject({ qty: '12', p: { id: 'a' } });
    expect(scanInQty(items, '6001234567890')).toMatchObject({ qty: '', p: { id: 'a' } });
    expect(scanInQty(items, '12')).toBeNull();
    expect(scanInQty(items, '9999999999')).toBeNull();
  });
});

describe('stock at selling price', () => {
  it('values each pc at its shop price, as at the till', () => {
    const v = stockValue([{ p: P({ price_usd: 1.5 }), qty: 10 }, { p: P({ price_usd: 0, dozen_usd: 16 }), qty: 24 }], 2850);
    expect(v.cdf).toBe(10 * 4300 + 24 * toCDF(16 / 12, 2850));   // 4 300 per pc; a dozen-only item at its dozen price / 12
    expect(v.usd).toBeCloseTo(15 + 32);
    expect(v).toMatchObject({ lines: 2, units: 34 });
  });
  it('counts no value for stock that is zero or sold on order', () => {
    expect(stockValue([{ p: P({}), qty: 0 }, { p: P({}), qty: -3 }], 2850)).toEqual({ usd: 0, cdf: 0, lines: 0, units: 0 });
  });
  it('adds up the goods of a return or a transfer, also those sent on order', () => {
    const byId = new Map([P({ id: 'a', price_usd: 1.5 }), P({ id: 'b', price_usd: 0, dozen_usd: 16 })].map((p) => [p.id, p]));
    const v = goodsValue([{ product_id: 'a', qty: 10 }, { product_id: 'b', qty: 24 }, { product_id: 'gone', qty: 5 }], byId, 2850);
    expect(v.cdf).toBe(10 * 4300 + 24 * toCDF(16 / 12, 2850));
    expect(v.usd).toBeCloseTo(15 + 32);
    expect(goodsValue([], byId, 2850).cdf).toBe(0);
  });
  it('values a mixed set at the set price', () => {
    expect(stockValue([{ p: P({ is_bundle: true, stock_unit: 'set', price_usd: 12, piece_usd: 3, pieces_per_set: 6 }), qty: 2 }], 2850).cdf).toBe(2 * 34200);
  });
});

describe('margin', () => {
  it('is the mark-up on cost: cost + margin % = selling price', () => {
    expect(marginPct(1.28, 0.9)).toBe(42);   // 0.38 / 0.90 = 42.2%
    expect(marginPct(1.29, 0.9)).toBe(43);
    expect(marginPct(2, 1)).toBe(100);
    expect(marginPct(0.8, 1)).toBe(-20);
    expect(marginPct(1, 0)).toBeNull();
  });
});
describe('several barcodes', () => {
  const items = [P({ id: 'a', sku: 'SK-1', barcode: '111111', barcodes: ['111111', '222222'] }), P({ id: 'b', sku: 'SK-2', barcode: '333333', barcodes: null })];
  it('finds an item by any of its barcodes, or by the single one of an older database', () => {
    expect(findByCode(items, '222222')?.id).toBe('a');
    expect(findByCode(items, '333333')?.id).toBe('b');
    expect(barcodesOf(items[1])).toEqual(['333333']);
  });
  it('looks codes up in an index built once per list: the first item wins, a new list is indexed again', () => {
    const list = [P({ id: 'x', sku: 'SK-9', barcodes: ['999999'] }), P({ id: 'y', sku: 'sk-9', barcodes: ['999999'] })];
    expect([findByCode(list, '999999')?.id, findByCode(list, 'SK-9')?.id, findByCode(list, 'sk-9')?.id]).toEqual(['x', 'x', 'x']);
    const next = [P({ id: 'z', sku: 'SK-10', barcodes: ['999999'] })];
    expect(findByCode(next, '999999')?.id).toBe('z');
    expect(scanInQty(list, '3999999')).toMatchObject({ qty: '3', p: { id: 'x' } });
  });
  it('splits barcodes typed or imported together', () => { expect(splitBarcodes('111 111; 222222,111111|333333')).toEqual(['111111', '222222', '333333']); });
  it('imports several barcodes in one cell, refuses a row reusing one and updates the item with a known one', () => {
    const rows = [['Name', 'Category', 'Carton cost USD', 'Pcs per carton', 'Price per pc USD', 'Barcode'],
      ['A', 'Bath', 24, 24, 1.5, '444444;555555'], ['B', 'Bath', 24, 24, 1.5, '666666, 555555'], ['C', 'Bath', 24, 24, 1.5, '222222']];
    const r = impParse(rows, [], [], ['222222']);
    expect(r.map((x) => x.status)).toEqual(['ok', 'bad', 'update']);
    expect(r[0].barcode).toBe('444444;555555');
  });
});

// QS-0003: a barcode typed or scanned in upper or lower case finds the same item
describe('barcodes in any case', () => {
  const items = [
    { id: '1', sku: 'QS0001', barcodes: ['ABC123x'] },
    { id: '2', sku: 'QS0002', barcode: 'sm00160' },
    { id: '3', sku: 'QS0003', barcodes: ['Ab9999', 'aB9999'] },
  ];
  it('finds the item whatever the case', () => {
    expect(findByCode(items, 'abc123X')?.id).toBe('1');
    expect(findByCode(items, 'ABC123X')?.id).toBe('1');
    expect(findByCode(items, 'SM00160')?.id).toBe('2');
    expect(findByCode(items, 'qs0002')?.id).toBe('2');
  });
  it('prefers the exact spelling when two barcodes differ only in case', () => {
    expect(findByCode(items, 'aB9999')?.id).toBe('3');
    expect(findByCode([{ id: 'a', sku: 'A', barcodes: ['XY1234'] }, { id: 'b', sku: 'B', barcodes: ['xy1234'] }], 'xy1234')?.id).toBe('b');
  });
  it('reads a scan into a quantity box in any case', () => {
    expect(scanInQty(items, '3abc123x')).toMatchObject({ qty: '3', p: { id: '1' } });
    expect(hasBarcode(items[1], 'SM00160')).toBe(true);
    expect(hasBarcode(items[1], 'SM00161')).toBe(false);
  });
});
