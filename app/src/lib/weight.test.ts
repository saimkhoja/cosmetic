import { describe, expect, it } from 'vitest';
import { asSold, countOf, ctnTxt, kgOf, lineAmount, qtyOf, totals, unitsOf } from './units';
import type { Product } from './types';

const apple = { id: 'a', sku: 'A', name: 'Apple', category: 'Fruit', stock_unit: 'pcs', is_bundle: false, per_carton: 10, pieces_per_set: 0, price_usd: 3, half_dozen_usd: 0,
  dozen_usd: 2, carton_usd: 25, piece_usd: 0, reorder: 0, wh_qty: 0, active: true, by_weight: true } as Product;

describe('items sold by weight', () => {
  it('sell by the kg only, at the pc price', () => {
    expect(unitsOf(apple)).toEqual([{ u: 'kg', mult: 1, usd: 3 }]);
    expect(asSold(apple).stock_unit).toBe('kg');
    expect(ctnTxt(apple, 25)).toBe('');
  });
  it('take a weight with at most 3 decimals, a comma as the point', () => {
    expect(kgOf('0.555')).toBe(0.555);
    expect(kgOf('1,25')).toBe(1.25);
    expect(kgOf('0.5555')).toBeNull();
    expect(kgOf('0')).toBeNull();
    expect(kgOf('abc')).toBeNull();
  });
  it('charge the price of 1 kg × the weight, rounded to the Franc, as the server does', () => {
    expect(lineAmount(8550, 0.555)).toBe(4745);
    const t = totals([{ price: 8550, qty: 0.555 }, { price: 1000, qty: 2 }], 0, 16);
    expect(t.gross).toBe(4745 + 2000);
    expect(t.count).toBe(3);
  });
});

describe('any item sold in decimals', () => {
  it('reads 0.3 and 1,5 as typed, never as 3 or 15', () => {
    expect(qtyOf('0.3')).toBe(0.3);
    expect(qtyOf('1,5')).toBe(1.5);
    expect(qtyOf('2')).toBe(2);
    expect(qtyOf('0.1234')).toBe(0);
    expect(qtyOf('')).toBe(0);
    expect(lineAmount(5000, qtyOf('0.3'))).toBe(1500);
  });
});

describe('returns by weight (QS-0001)', () => {
  it('a count of what came back keeps its decimals', () => {
    expect(countOf('0.5')).toBe(0.5);
    expect(countOf('0,75')).toBe(0.75);
    expect(countOf('1.2345')).toBe(1.235);
    expect(countOf('3')).toBe(3);
  });
  it('an empty or bad count is 0, never below', () => {
    expect(countOf('')).toBe(0);
    expect(countOf(undefined)).toBe(0);
    expect(countOf('-2')).toBe(0);
    expect(countOf('abc')).toBe(0);
  });
});
