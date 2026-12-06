import { describe, expect, it } from 'vitest';
import { ageCol, debtors, itemRows, itemSalesBody, monthsIn, quickPeriods } from './reports';
import type { Vendeur } from './types';

const V = (name: string, balance: number, open: [number, number][]) => ({ name, balance, shop_name: 'Liberte', open: open.map(([owed, days_overdue]) => ({ owed, days_overdue })) }) as unknown as Vendeur;

describe('debtors by age', () => {
  it('puts each unpaid sale in the column of its days overdue', () => {
    expect([0, 1, 10, 11, 30, 31, 60, 61, 90, 91, 400].map(ageCol)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    const [a, b] = debtors([V('Zoe', 150, [[100, 45], [50, 0]]), V('Alain', 89.13, [[89.13, 8]]), V('Nil', 0, [])]);
    expect(a.v.name).toBe('Alain');
    expect(a.cols).toEqual([0, 89.13, 0, 0, 0, 0]);
    expect(b.cols).toEqual([50, 0, 0, 100, 0, 0]);
    expect(b.total).toBe(150);
  });
  it('shows money paid in advance as Current', () => {
    expect(debtors([V('Ahead', -20, [])])[0].cols[0]).toBe(-20);
  });
});

describe('average sales', () => {
  it('counts whole months as months, other dates by their days', () => {
    expect(monthsIn('2026-09-01', '2026-11-30')).toBe(3);
    expect(monthsIn('2026-11-01', '2026-11-30')).toBe(1);
    expect(monthsIn('2025-12-01', '2026-02-28')).toBe(3);
    expect(monthsIn('2026-11-01', '2026-11-10')).toBe(1);
    expect(monthsIn('2026-10-15', '2026-12-14')).toBeCloseTo(2, 1);
    const q = Object.fromEntries(quickPeriods('2026-12-06').map(([l, f, t]) => [l, [f, t]]));
    expect(q['Last 3 months']).toEqual(['2026-09-01', '2026-11-30']);
    expect(q['Last month']).toEqual(['2026-11-01', '2026-11-30']);
  });
  it('totals every shop and divides the sales by the months', () => {
    const rows = itemRows({ from: '2026-09-01', to: '2026-11-30', rows: [
      { product_id: 'a', shop_id: 's1', sold: 300, stock: 48 }, { product_id: 'a', shop_id: 's2', sold: 30, stock: 2 }, { product_id: 'b', shop_id: 's1', sold: 0, stock: 5 }] },
      new Map([['a', { id: 'a', name: 'Biscuit', category: 'Food', per_carton: 24 }], ['b', { id: 'b', name: 'Aloe', category: 'Skin', per_carton: 1 }]]));
    expect(rows.map((r) => r.name)).toEqual(['Aloe', 'Biscuit']);
    const html = itemSalesBody(rows, { title: 'x', from: '2026-09-01', to: '2026-11-30', shops: [{ id: 's1', name: 'LIBERTE' }, { id: 's2', name: 'ZIGIDA' }], cartons: false, credit: false });
    expect(html).toContain('Total (LIBERTE + ZIGIDA)');
    expect(html).toContain('<td class="r" style="font-weight:700">50.00</td><td class="r" style="font-weight:700">110.00</td>');   // 48 + 2 in stock; 330 sold / 3 months
    expect(html).toContain('<td class="r"><b>55.00</b></td><td class="r"><b>110.00</b></td>');   // the total row
    const ctn = itemSalesBody(rows, { title: 'x', from: '2026-09-01', to: '2026-11-30', shops: [{ id: 's1', name: 'LIBERTE' }], cartons: true, credit: true });
    expect(ctn).toContain('<td>Biscuit</td><td class="r">2.00</td><td class="r">4.17</td>');   // 48 pcs = 2 cartons; 300 / 24 / 3
  });
});
