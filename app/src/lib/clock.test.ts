import { describe, expect, it } from 'vitest';
import { clockSkew, skewText, tokenIat, TOKEN_REFUSED } from './clock';

const jwt = (p: object) => ['eyJhbGciOiJIUzI1NiJ9', btoa(JSON.stringify(p)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'), 'sig'].join('.');

describe('device clock', () => {
  it('reads when the server signed the token', () => {
    expect(tokenIat(jwt({ sub: 'x', iat: 1765600000, exp: 1765603600 }))).toBe(1765600000);
    expect(tokenIat('nonsense')).toBeNull();
    expect(tokenIat(null)).toBeNull();
    expect(tokenIat(jwt({ sub: 'x' }))).toBeNull();
  });
  it('says how wrong the clock is, only when it matters', () => {
    expect(clockSkew(1000, 1003_000)).toBe(3);
    expect(skewText(120)).toBeNull();
    expect(skewText(-300)).toBeNull();
    expect(skewText(-25 * 60)).toBe('25 minutes behind');
    expect(skewText(3600)).toBe('1 hour ahead');
    expect(skewText(-2 * 3600 - 100)).toBe('2 hours behind');
    expect(skewText(3 * 86400)).toBe('3 days ahead');
  });
  it('knows the refusals worth one more try with a fresh token', () => {
    expect(TOKEN_REFUSED.test('{"code":"PGRST303","message":"JWT expired"}')).toBe(true);
    expect(TOKEN_REFUSED.test('{"code":"PGRST303","message":"JWT issued at future"}')).toBe(true);
    expect(TOKEN_REFUSED.test('{"message":"permission denied"}')).toBe(false);
  });
});
