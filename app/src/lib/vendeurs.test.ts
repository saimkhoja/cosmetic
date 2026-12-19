import { describe, expect, it } from 'vitest';
import { addSaleRow, creditWarnings, ddmm, mergeSaleRows, saleLine, saleTotals, vendeurPayment } from './vendeurs';
import type { VendeurState } from './types';

const base: VendeurState & { name: string; credit_limit_usd: number } = { name: 'Papa Jean', credit_limit_usd: 100, balance: 20, available: 80, over_limit: false,
  overdue: false, overdue_amount: 0, oldest_due: '2026-11-29', days_overdue: 0, open: [], last_payment: null, promo_open: 0, promo_open_n: 0 };

describe('goods on credit, owed in USD', () => {
  it('says nothing when the vendeur is on time and under the limit', () => expect(creditWarnings(base, 80)).toEqual([]));
  it('reminds that a payment is due, but still allows the goods', () => {
    const w = creditWarnings({ ...base, overdue: true, overdue_amount: 4.4, days_overdue: 3, oldest_due: '2026-11-19' }, 1);
    expect(w).toEqual(["Papa Jean's payment is due: $4.40 overdue for 3 days (since 19/11/2026)."]);
  });
  it('warns when these goods pass the credit limit', () => {
    expect(creditWarnings(base, 80.01)[0]).toBe('With these goods Papa Jean owes $100.01, over the credit limit of $100.00 by $0.01.');
    expect(creditWarnings({ ...base, overdue: true, overdue_amount: 1, days_overdue: 1 }, 90)).toHaveLength(2);
  });
  it('writes dates the way the shop reads them', () => expect(ddmm('2026-11-29')).toBe('29/11/2026'));
});

describe('vendeur payments off a USD debt', () => {
  it('dollars count one for one, Francs at the taux', () => {
    expect(vendeurPayment(10, 5, 1000, 2850, 2850)).toMatchObject({ value: 5.35, amount: 5.35, change: 0, after: 4.65, typed: false, err: '' });
  });
  it('dollars worth more than is owed get the rest back in Francs, rounded down to 50', () => {
    expect(vendeurPayment(4.65, 20, '', 2700, 2850)).toMatchObject({ amount: 4.65, change: 41400, after: 0, err: '' });
  });
  it('Francs only: up to 49 FC over is the rounding to 50, more is too much', () => {
    expect(vendeurPayment(4.65, '', 13300, 2850, 2850)).toMatchObject({ amount: 4.65, after: 0, err: '' }); // 4.65 x 2 850 = 13 252.5
    expect(vendeurPayment(4.65, '', 13350, 2850, 2850).err).toBe('Owes only $4.65 (13,300 CDF at 2850)');
  });
  it('catches a taux typed wrong and dollars that are not needed', () => {
    expect(vendeurPayment(10, '', 5000, 280, 2850).err).toMatch(/Check the exchange rate/);
    expect(vendeurPayment(10, 1, 28500, 2850, 2850).err).toMatch(/Francs alone/);
  });
  it('says how to pay it all: whole dollars, or Francs rounded up to 50', () => {
    expect(vendeurPayment(4.65, '', '', 2850, 2850)).toMatchObject({ allUsd: 5, allCdf: 13300 });
  });
});

describe('a sale to a vendeur', () => {
  const pcs = { u: 'pcs', mult: 1, usd: 15.52 }, dzn = { u: 'dzn', mult: 12, usd: 16 };
  it('owes the selling price in USD times the quantity, whatever the rates', () => {
    const l = saleLine({ id: 'tomate' }, pcs, 3, 2330);
    expect(l.usd).toBe(46.56);
    expect(l.priceCdf).toBe(36162);
    expect(l.cdf).toBe(108486);
  });
  it('takes decimal quantities, e.g. 0.3 kg of tomatoes', () => {
    const l = saleLine({ id: 'tomate' }, pcs, '0.3' as unknown as number, 2330);
    expect(l.qty).toBe(0.3);
    expect(l.usd).toBe(4.66);
    expect(l.cdf).toBe(Math.round(36162 * 0.3));
  });
  it('adds the lines in cents', () => {
    const t = saleTotals([saleLine({ id: 'a' }, pcs, 3, 2330), saleLine({ id: 'b' }, dzn, 2, 2330), saleLine({ id: 'c' }, { u: 'pcs', mult: 1, usd: 0.1 }, 3, 2330)]);
    expect(t.usd).toBe(78.86);
    expect(t.units).toBe(8);
    expect(t.cdf).toBe(108486 + 2 * 37280 + 3 * 233);
  });
});

describe('QS-0002: the same item added again to a sale to a vendeur', () => {
  it('adds a new line once the item has a quantity, so the quantities add up', () => {
    let r = addSaleRow([], 'p1', 0, 'a');
    expect(r.rows).toEqual([{ key: 'a', pid: 'p1', ui: 0, qty: '1', again: false }]);
    r = addSaleRow(r.rows.map((x) => ({ ...x, qty: '5' })), 'p1', 0, 'b');
    expect(r.focus).toBe('b');
    expect(r.rows.map((x) => [x.key, x.qty, x.again])).toEqual([['a', '5', false], ['b', '1', true]]);
    // typing 3 in the new line: 8 in all, never 3
    const typed = r.rows.map((x) => (x.key === 'b' ? { ...x, qty: '3' } : x));
    expect(mergeSaleRows(typed)).toEqual([{ pid: 'p1', ui: 0, qty: 8 }]);
  });
  it('fills a line still without a quantity instead of adding one', () => {
    const r = addSaleRow([{ key: 'a', pid: 'p1', ui: 0, qty: '' }], 'p1', 0, 'b');
    expect(r.rows).toEqual([{ key: 'a', pid: 'p1', ui: 0, qty: '1' }]);
    expect(r.focus).toBe('a');
  });
  it('keeps other units and items apart, in the order first added, with decimals', () => {
    const rows = [
      { key: 'a', pid: 'p1', ui: 0, qty: '2' }, { key: 'b', pid: 'p2', ui: 0, qty: '0.25' },
      { key: 'c', pid: 'p1', ui: 1, qty: '1' }, { key: 'd', pid: 'p2', ui: 0, qty: '0,5' }, { key: 'e', pid: 'p1', ui: 0, qty: '' },
    ];
    expect(mergeSaleRows(rows)).toEqual([{ pid: 'p1', ui: 0, qty: 2 }, { pid: 'p2', ui: 0, qty: 0.75 }, { pid: 'p1', ui: 1, qty: 1 }]);
    expect(addSaleRow(rows, 'p3', 0, 'f').rows.at(-1)).toEqual({ key: 'f', pid: 'p3', ui: 0, qty: '1', again: false });
  });
});
