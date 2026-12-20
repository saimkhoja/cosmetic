import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent as RPointerEvent } from 'react';
import { ArrowUp, Bell, Check, ChevronLeft, CircleHelp, Eye, EyeOff, Languages, LoaderCircle, LogOut, Mic, Square, TriangleAlert, Volume2, X } from 'lucide-react';
import { base64ToBlob, keep, kept, play, unlockAudio } from './speech';
import * as api from './api';
import { afterReply, historyFor, load, storageKey, type ChatState, type Msg, type Saved } from './chat';
import { currentPushEndpoint, MAX_SECONDS, PushError, pushState, record, turnOnPush, type PushState, type Recording } from './device';
import { defaultLang, errorText, STRINGS, type Strings, type UiLang } from './i18n';
import { Orb, type OrbState } from './Orb';

const TENANT_KEY = 'qs.assist.tenant';
const LANG_KEY = 'qs.assist.lang';
const PUSH_LATER_KEY = 'qs.assist.push-later';
const newId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const codeOf = (e: unknown) => e instanceof api.ApiError ? e.code : 'server';
const buzz = (ms = 8) => { try { navigator.vibrate?.(ms); } catch { /* no vibration */ } };
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

function savedTenant(): api.Tenant | null {
  try { return JSON.parse(localStorage.getItem(TENANT_KEY) ?? '') as api.Tenant; } catch { return null; }
}

export default function App() {
  const [lang, setLang] = useState<UiLang>(() => (localStorage.getItem(LANG_KEY) as UiLang) || defaultLang(navigator.language));
  const t = STRINGS[lang];
  const [tenant, setTenant] = useState<api.Tenant | null>(savedTenant);
  const [me, setMe] = useState<(api.Hello & { userId: string }) | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState('');

  useEffect(() => { localStorage.setItem(LANG_KEY, lang); document.documentElement.lang = lang; }, [lang]);

  const start = useCallback(async (tn: api.Tenant) => {
    const { data } = await api.clientFor(tn).auth.getSession();
    if (!data.session) return false;
    const h = await api.hello(tn);
    setMe({ ...h, userId: data.session.user.id });
    return true;
  }, []);

  useEffect(() => {
    if (!tenant) { setBooting(false); return; }
    start(tenant).catch((e) => {
      const c = codeOf(e);
      if (c === 'role' || c === 'login' || c === 'suspended' || c === 'tenant') void api.clientFor(tenant).auth.signOut();
      else setBootError(errorText(t, c));
    }).finally(() => setBooting(false));
  }, []);   // once, at start

  const signOut = async () => {
    if (!tenant) return;
    const endpoint = await currentPushEndpoint().catch(() => null);
    if (endpoint) await api.unsubscribe(tenant, endpoint).catch(() => undefined);
    await api.clientFor(tenant).auth.signOut().catch(() => undefined);
    setMe(null);
  };
  const toggleLang = () => setLang(lang === 'en' ? 'gu' : 'en');

  if (!api.configured) return <div className="center">This copy of QS Intelligence has no VITE_CONTROL_URL / VITE_CONTROL_ANON_KEY.</div>;
  if (booting) return <div className="center"><Orb size={72} state="thinking" /></div>;
  if (!me || !tenant) {
    return <Login t={t} onLang={toggleLang} initialShop={tenant?.subdomain ?? ''} note={bootError}
      onDone={async (tn) => { localStorage.setItem(TENANT_KEY, JSON.stringify(tn)); setTenant(tn); if (!await start(tn)) throw new api.ApiError('login'); }} />;
  }
  return <Chat t={t} lang={lang} onLang={toggleLang} tenant={tenant} me={me} onUsed={(used) => setMe({ ...me, used })} onSignOut={signOut} />;
}

// ---- sign in ----------------------------------------------------------------------------------------------------

function Login(p: { t: Strings; onLang: () => void; initialShop: string; note: string; onDone: (t: api.Tenant) => Promise<void> }) {
  const { t } = p;
  const [shop, setShop] = useState(p.initialShop);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(p.note);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const sub = api.shopAddress(shop);
    if (!sub) { setErr(t.err.tenant); return; }
    setBusy(true); setErr('');
    let tn: api.Tenant | null = null;
    try {
      tn = await api.findTenant(sub);
      await api.signIn(tn, username, password);
      await p.onDone(tn);
    } catch (x) {
      const c = codeOf(x);
      if (tn && c === 'role') await api.clientFor(tn).auth.signOut().catch(() => undefined);
      setErr(errorText(t, c));
    } finally { setBusy(false); }
  };

  return (
    <main className="login">
      <div className="login-top"><button type="button" className="chip-btn" onClick={p.onLang}><Languages size={16} />{t.language}</button></div>
      <section className="login-hero">
        <Orb size={112} state={busy ? 'thinking' : 'idle'} />
        <h1>{t.title}</h1>
        <p>{t.tagline}</p>
      </section>
      <form className="login-card" onSubmit={submit}>
        <label className="field">
          <span>{t.shop}</span>
          <div className="input with-suffix">
            <input value={shop} onChange={(e) => setShop(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="sapcongo" required />
            <em>{t.domain}</em>
          </div>
        </label>
        <label className="field">
          <span>{t.username}</span>
          <div className="input"><input value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoCorrect="off" autoComplete="username" required /></div>
        </label>
        <label className="field">
          <span>{t.password}</span>
          <div className="input">
            <input type={show ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            <button type="button" className="icon-btn" onClick={() => setShow(!show)} aria-label={show ? t.hidePassword : t.showPassword}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</button>
          </div>
        </label>
        {err ? <div className="alert" role="alert"><TriangleAlert size={16} />{err}</div> : null}
        <button className="btn-primary" disabled={busy}>{busy ? <><LoaderCircle size={18} className="spin" />{t.signingIn}</> : t.signIn}</button>
      </form>
      <p className="login-foot">QuickSales</p>
    </main>
  );
}

// ---- the chat -----------------------------------------------------------------------------------------------------

function Chat(p: { t: Strings; lang: UiLang; onLang: () => void; tenant: api.Tenant; me: api.Hello & { userId: string }; onUsed: (n: number) => void; onSignOut: () => void }) {
  const { t, tenant, me } = p;
  const key = storageKey(tenant.subdomain, me.userId);
  const [state, setState] = useState<ChatState>(() => load(localStorage.getItem(key)));
  const [busy, setBusy] = useState<'' | 'thinking' | 'transcribing'>('');
  const [hint, setHint] = useState('');
  const [good, setGood] = useState('');   // a good-news line above the composer (notifications are on)
  const [push, setPush] = useState<PushState | null>(null);
  const [pushLater, setPushLater] = useState(() => localStorage.getItem(PUSH_LATER_KEY) === '1');
  const [rec, setRec] = useState<{ level: () => number } | null>(null);
  const [menu, setMenu] = useState(false);
  const [speaking, setSpeaking] = useState<{ id: string; loading: boolean } | null>(null);
  const stopSound = useRef<(() => void) | null>(null);
  const mounted = useRef(Date.now());
  const thread = useRef<HTMLElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => { localStorage.setItem(key, JSON.stringify(state)); }, [state, key]);
  useEffect(() => { thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: 'smooth' }); }, [state.messages.length, busy]);
  useEffect(() => { pushState().then(setPush, () => setPush('unsupported')); }, []);
  // A phone that already allowed notifications is saved again on every open: if an earlier save never reached us
  // (or the push key changed), it heals by itself, without asking anything.
  useEffect(() => {
    if (!me.vapid_public_key || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    turnOnPush(me.vapid_public_key, false)
      .then(async (sub) => { if (sub) { await api.subscribe(tenant, sub, p.lang); setPush('on'); } })
      .catch((e) => console.warn('notifications: could not save this phone again', e));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.vapid_public_key]);

  const send = async (message: string, voice = false) => {
    const m = message.trim();
    if (!m || busy) return;
    const before = stateRef.current;
    const mine: Msg = { id: newId(), role: 'user', text: m, voice, at: Date.now() };
    setState({ ...before, messages: [...before.messages, mine] });
    setBusy('thinking'); setHint('');
    try {
      const r = await api.chat(tenant, m, historyFor(before), before.pending);
      const id = newId();
      setState((s) => afterReply(s, r, id));
      if (r.request) { p.onUsed(r.request.used); buzz(14); }
      // asked by voice: the short version is read aloud at once; typed questions get a Listen button instead
      if (voice && r.spoken) void listen({ id, spoken: r.spoken, lang: r.lang });
    } catch (e) {
      const c = codeOf(e);
      if (c === 'login') { p.onSignOut(); return; }
      setState((s) => ({ ...s, messages: [...s.messages.map((x) => x.id === mine.id ? { ...x, error: true } : x), { id: newId(), role: 'assistant', text: errorText(t, c), error: true, at: Date.now() }] }));
    } finally { setBusy(''); }
  };

  /** Reads an answer's short version aloud, or stops it. The sound is kept on the phone, so a replay costs nothing. */
  const listen = async (m: Pick<Msg, 'id' | 'spoken' | 'lang'>) => {
    const wasThis = speaking?.id === m.id;
    stopSound.current?.(); stopSound.current = null;
    if (wasThis || !m.spoken) { setSpeaking(null); return; }
    setSpeaking({ id: m.id, loading: true });
    try {
      let blob = await kept(m.id);
      if (!blob) {
        const out = await api.speak(tenant, m.spoken, m.lang);
        blob = base64ToBlob(out.audio, out.type);
        void keep(m.id, blob);
      }
      setSpeaking((s) => s?.id === m.id ? { id: m.id, loading: false } : s);
      stopSound.current = play(blob, () => setSpeaking((s) => s?.id === m.id ? null : s));
    } catch (e) {
      setSpeaking((s) => s?.id === m.id ? null : s);
      const c = codeOf(e);
      if (c === 'login') { p.onSignOut(); return; }
      setHint(errorText(t, c === 'speech_limit' || c === 'tts' ? c : 'tts'));
    }
  };
  useEffect(() => () => stopSound.current?.(), []);

  const onVoice = async (audio: Blob) => {
    setBusy('transcribing');
    try {
      const { text: heard } = await api.transcribe(tenant, audio);
      setBusy('');
      if (!heard) { setHint(t.notHeard); return; }
      await send(heard, true);
    } catch (e) {
      setBusy('');
      setHint(errorText(t, codeOf(e)));
    }
  };

  /** From a tap: asks for permission, saves the phone, and has the server send a first notification to prove it. */
  const enablePush = async () => {
    setHint(''); setGood('');
    if (!me.vapid_public_key) { setHint(t.notifyNotReady); return; }
    try {
      const sub = await turnOnPush(me.vapid_public_key);
      if (!sub) { setPush('blocked'); setHint(t.notifyBlocked); return; }
      const r = await api.subscribe(tenant, sub, p.lang, true);
      setPush('on');
      if (r.test === 'ok') setGood(t.notifyTested); else setHint(t.notifyNotArrived);
    } catch (e) {
      console.error('notifications:', e);
      setPush(await pushState().catch(() => 'unsupported' as PushState));
      setHint(t.notifyFailed(e instanceof PushError ? e.message : errorText(t, codeOf(e))));
    }
  };
  const later = () => { localStorage.setItem(PUSH_LATER_KEY, '1'); setPushLater(true); };

  const orb: OrbState = rec ? 'listening' : busy ? 'thinking' : 'idle';
  const empty = state.messages.length === 0;
  const showPush = !pushLater && ((push === 'ask' && !!me.vapid_public_key) || push === 'install-first');

  return (
    <div className="app">
      <header className="bar">
        <Orb size={34} state={orb} level={rec?.level} />
        <div className="who">
          <b>{me.business}</b>
          <small>{me.name}{me.shop ? ` · ${me.shop}` : ''}</small>
        </div>
        <Usage used={me.used} limit={me.limit} label={t.usedLong(me.used, me.limit)} />
        <div className="menu-wrap">
          <button type="button" className="avatar" onClick={() => setMenu(!menu)} aria-label={me.name} aria-expanded={menu}>{initials(me.name)}</button>
          {menu ? (
            <>
              <div className="scrim" onClick={() => setMenu(false)} />
              <div className="menu" role="menu">
                <div className="menu-head"><b>{me.name}</b><small>{me.role === 'admin' ? 'Admin' : 'Shop Admin'}{me.shop ? ` · ${me.shop}` : ''}</small></div>
                <div className="menu-usage"><Meter used={me.used} limit={me.limit} /><small>{t.usedLong(me.used, me.limit)}</small></div>
                {push !== 'unsupported' && push !== 'install-first' ? (
                  <button type="button" role="menuitem" onClick={() => { setMenu(false); void enablePush(); }}>
                    <Bell size={18} />{t.notifications}<span className={`menu-state${push === 'on' ? ' on' : ''}`}>{push === 'on' ? t.notifyStateOn : t.notifyStateOff}</span>
                  </button>
                ) : null}
                <button type="button" role="menuitem" onClick={() => { p.onLang(); setMenu(false); }}><Languages size={18} />{t.language}</button>
                <button type="button" role="menuitem" onClick={() => { setMenu(false); p.onSignOut(); }}><LogOut size={18} />{t.signOut}</button>
              </div>
            </>
          ) : null}
        </div>
      </header>

      <main className="thread" ref={thread} aria-live="polite">
        {empty ? (
          <section className="welcome">
            <Orb size={132} state={orb} level={rec?.level} />
            <h1>{t.greeting(new Date().getHours(), me.name.split(' ')[0])}</h1>
            <p>{t.askAnything}</p>
            <div className="suggest">
              {t.suggestions.map((s) => <button key={s} type="button" onClick={() => void send(s)} disabled={!!busy}>{s}</button>)}
            </div>
          </section>
        ) : (
          <div className="msgs">
            {state.messages.map((m) => <Message key={m.id} m={m} t={t} fresh={(m.at ?? 0) > mounted.current} speaking={speaking?.id === m.id ? (speaking.loading ? 'loading' : 'playing') : ''} onListen={() => void listen(m)} />)}
            {busy ? <div className="msg ai pending"><Orb size={26} state="thinking" /><span className="shimmer">{busy === 'thinking' ? t.thinking : t.transcribing}…</span></div> : null}
          </div>
        )}
      </main>

      <footer className="dock" onPointerDown={unlockAudio}>
        {showPush ? (
          <div className="toast">
            <span className="toast-icon"><Bell size={18} /></span>
            <p>{push === 'install-first' ? t.installIos : t.notifyAsk}</p>
            {push === 'ask' ? <button type="button" className="btn-small" onClick={() => void enablePush()}>{t.notifyOn}</button> : null}
            <button type="button" className="icon-btn" onClick={later} aria-label={t.notNow}><X size={18} /></button>
          </div>
        ) : null}
        {hint ? <div className="hint" role="status"><TriangleAlert size={15} />{hint}</div> : null}
        {good && !hint ? <div className="hint good" role="status"><Check size={15} />{good}</div> : null}
        <Composer t={t} disabled={!!busy} onSend={(s) => void send(s)} onVoice={(a) => void onVoice(a)} onHint={setHint} onRecording={setRec} />
      </footer>
    </div>
  );
}

function Usage({ used, limit, label }: { used: number; limit: number; label: string }) {
  const r = 15, c = 2 * Math.PI * r, f = Math.min(1, used / Math.max(1, limit));
  return (
    <div className={`usage${used >= limit ? ' full' : ''}`} title={label} aria-label={label}>
      <svg viewBox="0 0 36 36" width="36" height="36"><circle cx="18" cy="18" r={r} className="track" /><circle cx="18" cy="18" r={r} className="fill" strokeDasharray={`${c * f} ${c}`} /></svg>
      <span>{used}</span>
    </div>
  );
}

function Meter({ used, limit }: { used: number; limit: number }) {
  return <div className="meter" aria-hidden="true">{Array.from({ length: limit }, (_, i) => <i key={i} className={i < used ? 'on' : ''} />)}</div>;
}

function Message({ m, t, fresh, speaking, onListen }: { m: Msg; t: Strings; fresh: boolean; speaking: '' | 'loading' | 'playing'; onListen: () => void }) {
  if (m.role === 'user') {
    return <div className={`msg me${m.error ? ' failed' : ''}${fresh ? ' fresh' : ''}`}><div className="bubble">{m.voice ? <Mic size={14} className="voice-mark" /> : null}{m.text}</div></div>;
  }
  return (
    <div className={`msg ai${m.error ? ' failed' : ''}${fresh ? ' fresh' : ''}`}>
      <Orb size={26} still />
      <div className="ai-body">
        {m.ask ? <div className="ask"><CircleHelp size={14} />{t.oneQuestion}</div> : null}
        <Reveal text={m.text} animate={fresh} />
        {m.saved ? <RequestCard s={m.saved} t={t} /> : m.tag ? <div className="tag-line">{t.requestSaved} {m.tag}</div> : null}
        {m.spoken && !m.error ? (
          <button type="button" className={`listen${speaking ? ' on' : ''}`} onClick={onListen} aria-pressed={!!speaking}>
            {speaking === 'loading' ? <LoaderCircle size={15} className="spin" /> : speaking ? <Square size={13} fill="currentColor" /> : <Volume2 size={15} />}
            {speaking === 'loading' ? t.loadingSpeech : speaking ? t.stopListening : t.listen}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** A fresh answer appears a few words at a time; older ones are simply there. */
function Reveal({ text, animate }: { text: string; animate: boolean }) {
  if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return <div className="text">{text}</div>;
  const parts = text.split(/(\s+)/);
  const step = Math.min(28, 1400 / Math.max(1, parts.length));
  return <div className="text">{parts.map((w, i) => /^\s+$/.test(w) ? w : <span key={i} className="word" style={{ animationDelay: `${Math.round(i * step)}ms` }}>{w}</span>)}</div>;
}

function RequestCard({ s, t }: { s: Saved; t: Strings }) {
  const lines = s.note.split('\n').filter(Boolean);
  const warn = lines.filter((l) => l.startsWith('⚠️')).map((l) => l.replace(/^⚠️\s*/, ''));
  const info = lines.filter((l) => !l.startsWith('⚠️'));
  return (
    <div className={`req${warn.length ? ' warn' : ''}`}>
      <div className="req-head">
        <span className="req-check"><Check size={14} strokeWidth={3} /></span>
        <b>{t.requestCard}</b>
        <span className="req-tag">{s.tag}</span>
      </div>
      <Meter used={s.used} limit={s.limit} />
      <small className="req-count">{t.ofIncluded(s.used, s.limit)}</small>
      {info.map((l, i) => <p key={i}>{l}</p>)}
      {warn.map((l, i) => <div key={i} className="req-warn"><TriangleAlert size={15} />{l}</div>)}
    </div>
  );
}

// ---- typing and hold-to-talk --------------------------------------------------------------------------------------

function Composer(p: { t: Strings; disabled: boolean; onSend: (s: string) => void; onVoice: (a: Blob) => void; onHint: (s: string) => void; onRecording: (r: { level: () => number } | null) => void }) {
  const { t } = p;
  const [text, setText] = useState('');
  const [rec, setRec] = useState<{ started: number; cancel: boolean } | null>(null);
  const [secs, setSecs] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const live = useRef<Promise<Recording> | null>(null);
  const levelRef = useRef<() => number>(() => 0);
  const getLevel = useCallback(() => levelRef.current(), []);
  const startX = useRef(0);
  const cancelRef = useRef(false);

  useLayoutEffect(() => {
    const a = area.current;
    if (!a) return;
    a.style.height = 'auto';
    a.style.height = `${Math.min(a.scrollHeight, 140)}px`;
  }, [text]);

  useEffect(() => {
    if (!rec) return;
    const i = setInterval(() => setSecs(Math.floor((Date.now() - rec.started) / 1000)), 200);
    return () => clearInterval(i);
  }, [rec]);

  const submit = () => { if (text.trim() && !p.disabled) { p.onSend(text); setText(''); } };

  const finish = async (cancel: boolean) => {
    const r = live.current;
    if (!r) return;
    live.current = null;
    setRec(null); p.onRecording(null);
    let audio: Blob | null = null;
    try {
      const got = await r;
      if (cancel) { got.cancel(); buzz(20); return; }
      audio = await got.stop();
    } catch { return; }
    if (!audio) { p.onHint(t.tooShort); return; }
    p.onVoice(audio);
  };

  const down = (e: RPointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (p.disabled || live.current) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    startX.current = e.clientX; cancelRef.current = false;
    p.onHint(''); buzz();
    setSecs(0); setRec({ started: Date.now(), cancel: false });
    const started = record(() => void finish(false));
    live.current = started;
    started.then((r) => { levelRef.current = r.level; p.onRecording({ level: getLevel }); },
      () => { live.current = null; setRec(null); p.onRecording(null); p.onHint(t.micBlocked); });
  };
  const move = (e: RPointerEvent<HTMLButtonElement>) => {
    if (!rec) return;
    const c = e.clientX - startX.current < -70;
    if (c !== cancelRef.current) { cancelRef.current = c; setRec({ ...rec, cancel: c }); buzz(c ? 12 : 4); }
  };
  const up = () => { if (live.current) void finish(cancelRef.current); };

  return (
    <div className={`composer${rec ? ' recording' : ''}${rec?.cancel ? ' cancelling' : ''}`}>
      {rec ? (
        <div className="rec">
          <span className="rec-dot" />
          <span className="rec-time">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}<small> / 0:{MAX_SECONDS}</small></span>
          <Wave level={getLevel} />
        </div>
      ) : (
        <textarea ref={area} value={text} onChange={(e) => setText(e.target.value)} placeholder={t.typeHere} rows={1} maxLength={2000}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }} />
      )}
      {text.trim() && !rec
        ? <button type="button" className="send" disabled={p.disabled} onClick={submit} aria-label={t.send}><ArrowUp size={22} strokeWidth={2.4} /></button>
        : (
          <button type="button" className={`mic${rec ? ' live' : ''}`} disabled={p.disabled && !rec} aria-label={t.holdToTalk}
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()}>
            <span className="mic-ring" /><span className="mic-ring r2" />
            <Mic size={22} strokeWidth={2.2} />
          </button>
        )}
      <div className="composer-hint">
        {!rec ? t.holdToTalk : rec.cancel ? <b className="cancel-now">{t.releaseToCancel}</b> : <><span className="rec-cancel"><ChevronLeft size={14} />{t.slideToCancel}</span><span className="dotsep">·</span>{t.releaseToSend}</>}
      </div>
    </div>
  );
}

/** The voice as it comes in: bars that rise with the speaker's loudness, newest on the right. */
function Wave({ level }: { level: () => number }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const bars = Array.from(box.current?.children ?? []) as HTMLElement[];
    const hist = bars.map(() => 0);
    let raf = 0, last = 0;
    const tick = (now: number) => {
      if (now - last > 70) {
        last = now;
        hist.shift(); hist.push(level());
        bars.forEach((b, i) => { b.style.transform = `scaleY(${(0.14 + hist[i]! * 0.86).toFixed(3)})`; });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [level]);
  return <span className="wave" ref={box} aria-hidden="true">{Array.from({ length: 26 }, (_, i) => <i key={i} />)}</span>;
}
