import { describe, expect, it } from 'vitest';
import { navFor } from '../components/Layout';

const paths = (...a: Parameters<typeof navFor>) => navFor(...a).map((n) => n[0]);

describe('menus without a central store', () => {
  it('keeps Returns for the Shop Admin and the Admin, who decides where returned goods go', () => {
    expect(paths('admin', { no_warehouse: true })).toContain('/returns');
    expect(paths('shopadmin', { no_warehouse: true })).toContain('/returns');
  });
  it('still hides the central store\'s own pages', () => {
    for (const p of ['/requests', '/deliveries', '/received']) {
      expect(paths('admin', { no_warehouse: true })).not.toContain(p);
      expect(paths('shopadmin', { no_warehouse: true })).not.toContain(p);
    }
    expect(paths('whop', { no_warehouse: true })).not.toContain('/returns');
  });
  it('shows every store page with a central store', () => {
    expect(paths('admin', {})).toEqual(expect.arrayContaining(['/requests', '/deliveries', '/returns']));
  });
});

describe('money exchange', () => {
  it('the Exchange tab shows only when it is turned on in Settings', () => {
    expect(paths('shopadmin', {})).not.toContain('/exchange');
    expect(paths('admin', {})).not.toContain('/exchange');
    expect(paths('shopadmin', { money_exchange: true })).toContain('/exchange');
    expect(paths('admin', { money_exchange: true })).toContain('/exchange');
    expect(paths('till', { money_exchange: true })).not.toContain('/exchange');
  });
});

describe('vendeurs', () => {
  it('the Admin sees the Vendeurs tab when vendeurs are turned on, as the Shop Admin does', () => {
    expect(paths('admin', {})).not.toContain('/vendeurs');
    expect(paths('admin', { vendeurs: true })).toContain('/vendeurs');
    expect(paths('shopadmin', { vendeurs: true })).toContain('/vendeurs');
    expect(paths('whop', { vendeurs: true })).not.toContain('/vendeurs');
  });
});

describe('loyalty', () => {
  it('the Shop Admin sees the Loyalty tab when loyalty cards are turned on', () => {
    expect(paths('shopadmin', {})).not.toContain('/loyalty');
    expect(paths('shopadmin', { loyalty: true })).toContain('/loyalty');
    expect(paths('till', { loyalty: true })).not.toContain('/loyalty');
    expect(paths('whop', { loyalty: true })).not.toContain('/loyalty');
  });
});
