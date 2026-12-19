import { useEffect, useId, useRef } from 'react';

export type OrbState = 'idle' | 'thinking' | 'listening';

/**
 * QS Intelligence's mark: two soft lights, QS blue and teal, circling each other and melting together where they
 * meet. Resting, they drift slowly; thinking, they circle fast; listening, they swell with the speaker's voice.
 */
export function Orb({ size = 40, state = 'idle', level, still = false }: { size?: number; state?: OrbState; level?: () => number; still?: boolean }) {
  const id = useId().replace(/:/g, '');
  const root = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (state !== 'listening' || !level) { root.current?.style.setProperty('--lvl', '0'); return; }
    let raf = 0, smooth = 0;
    const tick = () => {
      smooth = smooth * 0.7 + level() * 0.3;
      root.current?.style.setProperty('--lvl', smooth.toFixed(3));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state, level]);

  return (
    <span ref={root} className={`orb orb-${state}${still ? ' orb-still' : ''}`} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 100 100" width={size} height={size}>
        <defs>
          <radialGradient id={`${id}a`} cx="40%" cy="35%" r="70%">
            <stop offset="0" stopColor="#9DB4FF" />
            <stop offset=".55" stopColor="#3B63FF" />
            <stop offset="1" stopColor="#2240C9" />
          </radialGradient>
          <radialGradient id={`${id}b`} cx="40%" cy="35%" r="70%">
            <stop offset="0" stopColor="#B4FFEC" />
            <stop offset=".55" stopColor="#1FCFAE" />
            <stop offset="1" stopColor="#0E9C86" />
          </radialGradient>
          <filter id={`${id}g`} x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="3.2" result="b" />
            <feColorMatrix in="b" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" />
          </filter>
        </defs>
        <g className="orb-halo"><circle cx="50" cy="50" r="38" /></g>
        <g filter={`url(#${id}g)`}>
          <g className="orb-spin">
            <circle className="orb-a" cx="40" cy="50" r="22" fill={`url(#${id}a)`} />
            <circle className="orb-b" cx="61" cy="50" r="17" fill={`url(#${id}b)`} />
          </g>
        </g>
        <circle className="orb-shine" cx="41" cy="40" r="6" fill="#fff" />
      </svg>
    </span>
  );
}
