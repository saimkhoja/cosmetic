import { describe, expect, it } from 'vitest';
import { cardImpParse, cardNoOf, phoneOf, pointsOf } from './loyaltyimport';

// rows as read from the shops' Customer Reward Points list (exported from Numbers to Excel)
const HEAD = ['Card No.', 'Customer Name', 'Mobile No', 'Reward Points'];

describe('loyalty cards from Excel', () => {
  it('reads card numbers with letters, digits or both, in capitals, and whole numbers written out', () => {
    expect(cardNoOf('SM00160')).toBe('SM00160');
    expect(cardNoOf(' smg00142 ')).toBe('SMG00142');
    expect(cardNoOf(833240428)).toBe('833240428');
    expect(cardNoOf(82561)).toBe('82561');
    expect(cardNoOf(0)).toBe('0');
  });
  it('reads phone numbers; a stray mark around one is dropped, text that is not a phone is left out', () => {
    expect(phoneOf(904045284)).toEqual({ phone: '904045284', bad: '' });
    expect(phoneOf('+243 812 345 678')).toEqual({ phone: '+243 812 345 678', bad: '' });
    expect(phoneOf('992981523\\')).toEqual({ phone: '992981523', bad: '' });
    expect(phoneOf('emmanuelle')).toEqual({ phone: '', bad: 'emmanuelle' });
    expect(phoneOf('SMG00117')).toEqual({ phone: '', bad: 'SMG00117' });
    expect(phoneOf('818r95220')).toEqual({ phone: '', bad: '818r95220' });
    expect(phoneOf('')).toEqual({ phone: '', bad: '' });
  });
  it('reads points: empty keeps what a card has, 2 decimals at most, never below 0', () => {
    expect(pointsOf(27)).toEqual({ pts: 27, bad: false });
    expect(pointsOf('376.50')).toEqual({ pts: 376.5, bad: false });
    expect(pointsOf('12,5')).toEqual({ pts: 12.5, bad: false });
    expect(pointsOf(0)).toEqual({ pts: 0, bad: false });
    expect(pointsOf('')).toEqual({ pts: null, bad: false });
    expect(pointsOf(-1).bad).toBe(true);
    expect(pointsOf(1.234).bad).toBe(true);
    expect(pointsOf('many').bad).toBe(true);
  });
  it('turns the rows into cards, with the sheet row of each', () => {
    const r = cardImpParse([HEAD, ['SM00160', 'Sadam', 904045284, 27], [], [227, 977975851, 816573430, 15], ['SM00122', '', 833288121, 72], ['eli', 'eli kitoko  kitoko', 904220478, 156]]);
    expect(r.map((x) => [x.n, x.no, x.name, x.phone, x.points, x.err])).toEqual([
      [2, 'SM00160', 'Sadam', '904045284', 27, ''],
      [4, '227', '977975851', '816573430', 15, ''],
      [5, 'SM00122', '', '833288121', 72, ''],
      [6, 'ELI', 'eli kitoko kitoko', '904220478', 156, ''],
    ]);
  });
  it('finds the header below a title, and the columns in any order or language', () => {
    const r = cardImpParse([['Customers'], ['Points', 'Téléphone', 'N° carte', 'Nom'], [10, '81', 'SM1', 'Rose']]);
    expect(r[0]).toMatchObject({ n: 3, no: 'SM1', name: 'Rose', points: 10, err: '' });
    expect(r[0].warn).toMatch(/not a phone number/);
    expect(() => cardImpParse([['Name', 'Phone'], ['Rose', '0812']])).toThrow(/header row/);
  });
  it('refuses a bad number or points, and a number on more than one row (all of them)', () => {
    const r = cardImpParse([HEAD, [76, 'chico', 810658675, 43], ['SM-1', 'x', '', 1], [76, 'fabrice', 895580212, 59], ['', 'no card', '', 3], ['SM2', 'y', '', -4], ['sm3', 'a', '', 1], ['SM3', 'b', '', 2]]);
    expect(r.map((x) => x.err)).toEqual([
      'Card 76 is on more than one row (rows 2, 4): keep one',
      'Card number SM-1: use 1 to 15 letters or digits',
      'Card 76 is on more than one row (rows 2, 4): keep one',
      'No card number',
      'Points "-4": a number of 0 or more, with at most 2 decimals',
      'Card SM3 is on more than one row (rows 7, 8): keep one',
      'Card SM3 is on more than one row (rows 7, 8): keep one',
    ]);
  });
  it('a phone that is not one is left out, and the card still goes in', () => {
    const [r] = cardImpParse([HEAD, [871, 813741841, 'emmanuelle', 3]]);
    expect(r).toMatchObject({ no: '871', name: '813741841', phone: '', points: 3, err: '', warn: 'Phone "emmanuelle" is not a phone number: left out' });
  });
});
