import { describe, expect, it } from 'vitest';
import { cardNoOk, earnedOn, ptsOf, rewardsCheck } from '../components/Loyalty';

const card = { id: 'c', no: '123', name: 'Rose', phone: '', points: 376 };
const R = [
  { id: 'a', start_cdf: 1, end_cdf: 9999, points: 1.5 },
  { id: 'b', start_cdf: 10000, end_cdf: 49999, points: 5 },
  { id: 'c', start_cdf: 50000, end_cdf: 999999999, points: 20 },
];
describe('loyalty points', () => {
  it('a card number is 1 to 15 digits', () => {
    expect(cardNoOk('7')).toBe(true);
    expect(cardNoOk('123456789012345')).toBe(true);
    expect(cardNoOk('1234567890123456')).toBe(false);
    expect(cardNoOk('12a')).toBe(false);
    expect(cardNoOk('')).toBe(false);
  });
  it('earns the points of the range the amount is in, both ends included', () => {
    expect(earnedOn(25000, R)).toBe(5);
    expect(earnedOn(9999, R)).toBe(1.5);
    expect(earnedOn(10000, R)).toBe(5);
    expect(earnedOn(50000, R)).toBe(20);
    expect(earnedOn(0, R)).toBe(0);
    expect(earnedOn(25000, [])).toBe(0);
    expect(earnedOn(2000000000, R)).toBe(0);
  });
  it('reads points with up to 2 decimals', () => {
    expect(ptsOf('50')).toBe(50);
    expect(ptsOf('12,5')).toBe(12.5);
    expect(ptsOf('')).toBe(0);
    expect(ptsOf('1.234')).toBeNull();
  });
  it('takes the points off the sale at the value of a point, and earns on the rest', () => {
    const r = rewardsCheck(card, '50', 10000, 10, R);
    expect(r.err).toBe('');
    expect(r.ptsCdf).toBe(500);
    expect(r.earned).toBe(1.5);
  });
  it('refuses more points than the card has, and points paying all of a sale', () => {
    expect(rewardsCheck(card, '377', 100000, 10, R).err).toMatch(/Only 376.00 points/);
    expect(rewardsCheck(card, '300', 3000, 10, R).err).toMatch(/part of a sale/);
    expect(rewardsCheck(null, '0', 3000, 10, R)).toMatchObject({ err: '', earned: 0 });
  });
});
