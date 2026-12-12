// Goods in with decimal quantities: kg, pcs counted by weight, and cartons that make whole pcs.
import { describe, expect, it } from 'vitest';
import { entryBad, entryPcs } from '../components/StockPicker';
import { ctnTxt } from './units';
import type { Product } from './types';

const item = (x: Partial<Product>) => ({ is_bundle: false, by_weight: false, per_carton: 0, ...x }) as Product;
const soap = item({ per_carton: 12 }), rice = item({ by_weight: true }), nails = item({});

describe('goods in quantities', () => {
  it('keeps decimals only on goods in', () => {
    expect(entryPcs(rice, { n: '2.5', u: 'pcs' }, true)).toBe(2.5);
    expect(entryPcs(nails, { n: '0.75', u: 'pcs' }, true)).toBe(0.75);
    expect(entryPcs(nails, { n: '0.75', u: 'pcs' })).toBe(0);
    expect(entryPcs(nails, { n: '1.2345', u: 'pcs' }, true)).toBe(1.235);
  });
  it('takes cartons with decimals only when they make whole pcs', () => {
    expect(entryPcs(soap, { n: '1.5', u: 'ctn' }, true)).toBe(18);
    expect(entryBad(soap, { n: '1.5', u: 'ctn' })).toBe(false);
    expect(entryBad(soap, { n: '1.3', u: 'ctn' })).toBe(true);
    expect(entryBad(soap, { n: '1.3', u: 'pcs' })).toBe(false);
    expect(entryBad(soap, { n: '2', u: 'ctn' })).toBe(false);
  });
  it('shows cartons and decimal pcs', () => {
    expect(ctnTxt(soap, 18.5)).toBe('1 ctn + 6.5 pcs');
    expect(ctnTxt(soap, 24)).toBe('2 ctn');
  });
});
