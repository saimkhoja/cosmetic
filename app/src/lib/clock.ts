// Is this device's clock right? The server writes the time it signed a login token into the token (iat), so the
// difference between that and the device's clock, just after the token arrives, is how wrong the clock is.
// A clock that is wrong by more than a few minutes breaks the login: behind, the server finds the token expired
// ("JWT expired") while the device thinks it is still good; ahead, the device thinks every new token is already
// old and asks for a new one before almost every request, which makes the app slow.

/** The time (seconds) the server signed a login token, or null. */
export function tokenIat(jwt: string | null | undefined): number | null {
  try {
    const part = (jwt ?? '').split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
    const iat = (JSON.parse(atob(b64)) as { iat?: unknown }).iat;
    return typeof iat === 'number' && Number.isFinite(iat) ? iat : null;
  } catch { return null; }
}

/** How many seconds the device clock is ahead (+) or behind (-) of the server's, from a token just received. */
export const clockSkew = (iat: number, nowMs: number) => Math.round(nowMs / 1000 - iat);

/** Wrong by more than this (seconds) is worth telling: login tokens last an hour, and a few minutes is harmless. */
export const SKEW_LIMIT = 5 * 60;

/** "2 hours ahead", "25 minutes behind"; null when the clock is near enough. */
export function skewText(s: number): string | null {
  if (!Number.isFinite(s) || Math.abs(s) <= SKEW_LIMIT) return null;
  const a = Math.abs(s), dir = s > 0 ? 'ahead' : 'behind';
  if (a >= 2 * 86400) return `${Math.round(a / 86400)} days ${dir}`;
  if (a >= 5400) return `${Math.round(a / 3600)} hours ${dir}`;
  if (a >= 3000) return `1 hour ${dir}`;
  return `${Math.round(a / 60)} minutes ${dir}`;
}

/** The answers that mean the login token was refused, so a fresh one should be asked for and the request tried again. */
export const TOKEN_REFUSED = /JWT expired|JWT issued at future|PGRST30[13]|invalid JWT|token is expired/i;
