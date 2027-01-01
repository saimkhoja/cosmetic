import { describe, expect, it } from 'vitest';
import { costValue, costValueHTML } from './print';
import type { Product } from './types';

const P = (id: string, name: string) => ({ id, name, sku: id, category: 'Cat', stock_unit: 'pcs' }) as unknown as Product;
const a = P('A', 'Cream'), b = P('B', 'Soap'), c = P('C', 'Gel');
const cost = new Map([['A', 2], ['B', 1.5], ['C', 4]]), costOf = (p: Product) => cost.get(p.id) ?? 0;
const rows = [{ p: a, qty: 10 }, { p: b, qty: -4 }, { p: c, qty: 0 }];

describe('stock at cost', () => {
  it('is stock on hand less stock sold on order, each at cost', () => {
    expect(costValue(rows, costOf)).toEqual({ have: 20, owed: 6, net: 14 });
  });
  it('can go below 0 when more was sold on order than is on hand', () => {
    expect(costValue([{ p: a, qty: 1 }, { p: b, qty: -10 }], costOf).net).toBe(-13);
  });
  it('the report lists items sold on order in minus and ends with both totals', () => {
    const h = costValueHTML({}, 'Super mart', 'Admin', rows, costOf).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(h).toMatch(/Soap .*-4 pcs \(sold on order\) .*-\$6/);
    expect(h).toMatch(/Stock on hand \(1 items\) \$20/);
    expect(h).toMatch(/Stock sold on order \(1 items\) -\$6/);
    expect(h).toMatch(/Total at cost \$14/);
  });
});
