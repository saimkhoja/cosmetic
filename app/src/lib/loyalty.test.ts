import { describe, expect, it } from 'vitest';
import { cardNoOk, earnedOn, maxPointsFor, ptsOf, rewardsCheck } from '../components/Loyalty';

const card = { id: 'c', no: '123', name: 'Rose', phone: '', points: 376 };
const R = [
  { id: 'a', start_cdf: 1, end_cdf: 9999, reward_pct: 1.5 },
  { id: 'b', start_cdf: 10000, end_cdf: 49999, reward_pct: 5 },
  { id: 'c', start_cdf: 50000, end_cdf: 999999999, reward_pct: 20 },
];
// the ranges of a shop's old system, with 1 point = 90 CDF
const SHOP = [[5000, 9999, 2], [10000, 20000, 2], [20001, 100000, 5], [100001, 200000, 5], [200001, 300000, 7], [300001, 400000, 8.5],
  [400001, 700000, 10], [700001, 999999, 10], [1000000, 2200000, 10]].map(([s, e, p], i) => ({ id: String(i), start_cdf: s, end_cdf: e, reward_pct: p }));
describe('loyalty points', () => {
  it('a card number is 1 to 15 letters or digits, in any mix', () => {
    expect(cardNoOk('7')).toBe(true);
    expect(cardNoOk('123456789012345')).toBe(true);
    expect(cardNoOk('SM00160')).toBe(true);
    expect(cardNoOk('smg00142')).toBe(true);
    expect(cardNoOk('ELI')).toBe(true);
    expect(cardNoOk('1234567890123456')).toBe(false);
    expect(cardNoOk('SM-00160')).toBe(false);
    expect(cardNoOk('SM 00160')).toBe(false);
    expect(cardNoOk('')).toBe(false);
  });
  it('earns the total x the reward % of its range / the value of a point, rounded to whole points', () => {
    expect(earnedOn(53001, SHOP, 90)).toBe(29);
    expect(earnedOn(530011, SHOP, 90)).toBe(589);
    expect(earnedOn(4999, SHOP, 90)).toBe(0);
    expect(earnedOn(2200001, SHOP, 90)).toBe(0);
    expect(earnedOn(9999, R, 10)).toBe(15);
    expect(earnedOn(25000, R, 10)).toBe(125);
    expect(earnedOn(0, R, 10)).toBe(0);
    expect(earnedOn(25000, [], 10)).toBe(0);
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
    expect(r.earned).toBe(14);
  });
  it('refuses more points than the card has, and points paying all of a sale', () => {
    expect(rewardsCheck(card, '377', 100000, 10, []).err).toMatch(/Only 376.00 points/);   // a sale that earns nothing
    expect(rewardsCheck(card, '300', 3000, 10, R).err).toMatch(/part of a sale/);
    expect(rewardsCheck(null, '0', 3000, 10, R)).toMatchObject({ err: '', earned: 0 });
  });
});

// QS-0003: the points a sale earns can be used on that same sale, with the card's balance
describe('using the points of the sale itself', () => {
  it('allows the balance plus the points this sale earns, leaving the card at zero', () => {
    const c = { ...card, points: 10 };
    // 25,000 CDF at 5% / 10 CDF a point earns 125; 20 points (200 CDF) off leaves 24,800, which earns 124
    const r = rewardsCheck(c, '20', 25000, 10, R);
    expect(r.err).toBe('');
    expect(r.earned).toBe(124);
    const most = maxPointsFor(c, 25000, 10, R);
    const all = rewardsCheck(c, String(most), 25000, 10, R);
    expect(all.err).toBe('');
    expect(Math.round((c.points - all.pu + all.earned) * 100) / 100).toBe(0);   // all used: the balance is zero
    expect(rewardsCheck(c, String(most + 0.01), 25000, 10, R).err).toMatch(/cannot be used\. Use up to/);
  });
  it('lets a card with no points yet use the points of its first sale', () => {
    const c = { ...card, points: 0 };
    const most = maxPointsFor(c, 25000, 10, R);
    expect(most).toBeGreaterThan(0);
    expect(rewardsCheck(c, String(most), 25000, 10, R).err).toBe('');
  });
  it('still never lets points pay all of a sale, and a sale in no range adds nothing', () => {
    expect(maxPointsFor({ ...card, points: 1000 }, 3000, 10, R)).toBe(299.9);
    expect(rewardsCheck({ ...card, points: 1000 }, '300', 3000, 10, R).err).toMatch(/part of a sale/);
    expect(maxPointsFor({ ...card, points: 5 }, 25000, 10, [])).toBe(5);
    expect(rewardsCheck({ ...card, points: 5 }, '5.01', 25000, 10, []).err).toMatch(/Only 5.00 points on this card: 5.01/);
  });
  it('with the shop\'s own ranges, using everything ends at zero', () => {
    for (const [bal, total] of [[0, 53001], [12.5, 530011], [300, 150000], [3, 10000]]) {
      const c = { ...card, points: bal };
      const most = maxPointsFor(c, total, 90, SHOP);
      const r = rewardsCheck(c, String(most), total, 90, SHOP);
      expect(r.err).toBe('');
      expect(bal - r.pu + r.earned).toBeGreaterThanOrEqual(0);
      expect(bal - r.pu + r.earned).toBeLessThan(1);   // nothing usable is left behind (less than a point)
    }
  });
});
