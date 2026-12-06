import { describe, expect, it } from 'vitest';
import { excelValue, xlsxBlob } from './excel';

describe('report cells in Excel', () => {
  it('amounts become numbers', () => {
    expect(excelValue('$1,234.50')).toBe(1234.5);
    expect(excelValue('-$5.00')).toBe(-5);
    expect(excelValue('12 500 CDF')).toBe(12500);
    expect(excelValue('3.25')).toBe(3.25);
    expect(excelValue('0')).toBe(0);
    expect(excelValue('42')).toBe(42);
  });
  it('codes, phones, barcodes, dates and words stay text', () => {
    expect(excelValue('0814597508')).toBe('0814597508');
    expect(excelValue('6001234567890')).toBe('6001234567890');
    expect(excelValue('2026-12-06')).toBe('2026-12-06');
    expect(excelValue('GOM-0001')).toBe('GOM-0001');
    expect(excelValue('$12.00 Dr')).toBe('$12.00 Dr');
    expect(excelValue('  Eau  Swissta ')).toBe('Eau Swissta');
  });
  it('writes a workbook', async () => {
    const b = xlsxBlob([['Item', 'Stock'], ['Soap & co <1>', 12]], 'Stock / sales');
    expect(b.size).toBeGreaterThan(500);
    const t = new TextDecoder().decode(new Uint8Array(await b.arrayBuffer()));
    expect(t).toContain('Soap &amp; co &lt;1&gt;');
    expect(t).toContain('<v>12</v>');
    expect(t).toContain('name="Stock   sales"');
  });
});
