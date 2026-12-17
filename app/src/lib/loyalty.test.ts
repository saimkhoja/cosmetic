import { describe, expect, it } from 'vitest';
import { cardNoOk, earnedOn, ptsOf, rewardsCheck } from '../components/Loyalty';

const card = { id: 'c', no: '123', name: 'Rose', phone: '', points: 376 };
describe('loyalty points', () => {
  it('a card number is 1 to 15 digits', () => {
    expect(cardNoOk('7')).toBe(true);
    expect(cardNoOk('123456789012345')).toBe(true);
    expect(cardNoOk('1234567890123456')).toBe(false);
    expect(cardNoOk('12a')).toBe(false);
    expect(cardNoOk('')).toBe(false);
  });
  it('earns 1 point for every N CDF paid, cut to 2 decimals as the server does', () => {
    expect(earnedOn(25000, 1000)).toBe(25);
    expect(earnedOn(10450, 1000)).toBe(10.45);
    expect(earnedOn(999, 1000)).toBe(0.99);
    expect(earnedOn(0, 1000)).toBe(0);
  });
  it('reads points with up to 2 decimals', () => {
    expect(ptsOf('50')).toBe(50);
    expect(ptsOf('12,5')).toBe(12.5);
    expect(ptsOf('')).toBe(0);
    expect(ptsOf('1.234')).toBeNull();
  });
  it('takes the points off the sale at the value of a point, and earns on the rest', () => {
    const r = rewardsCheck(card, '50', 10000, 10, 1000);
    expect(r.err).toBe('');
    expect(r.ptsCdf).toBe(500);
    expect(r.earned).toBe(9.5);
  });
  it('refuses more points than the card has, and points paying all of a sale', () => {
    expect(rewardsCheck(card, '377', 100000, 10, 1000).err).toMatch(/Only 376.00 points/);
    expect(rewardsCheck(card, '300', 3000, 10, 1000).err).toMatch(/part of a sale/);
    expect(rewardsCheck(null, '0', 3000, 10, 1000)).toMatchObject({ err: '', earned: 0 });
  });
});
