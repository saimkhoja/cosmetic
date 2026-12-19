import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import * as api from './api';
import { afterReply, historyFor, load, storageKey, type ChatState, type Msg } from './chat';
import { currentPushEndpoint, pushState, record, turnOnPush, type PushState, type Recording } from './device';
import { defaultLang, errorText, STRINGS, type UiLang } from './i18n';

const TENANT_KEY = 'qs.assist.tenant';
const LANG_KEY = 'qs.assist.lang';
const newId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const codeOf = (e: unknown) => e instanceof api.ApiError ? e.code : 'server';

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

  const langToggle = <button type="button" className="lang" onClick={() => setLang(lang === 'en' ? 'gu' : 'en')} aria-label="Language">{lang === 'en' ? 'ગુજરાતી' : 'English'}</button>;

  if (!api.configured) return <div className="center">This copy of Assist has no VITE_CONTROL_URL / VITE_CONTROL_ANON_KEY.</div>;
  if (booting) return <div className="center"><div className="spinner" /></div>;
  if (!me || !tenant) {
    return <Login t={t} langToggle={langToggle} initialShop={tenant?.subdomain ?? ''} note={bootError}
      onDone={async (tn) => { localStorage.setItem(TENANT_KEY, JSON.stringify(tn)); setTenant(tn); if (!await start(tn)) throw new api.ApiError('login'); }} />;
  }
  return <Chat t={t} lang={lang} langToggle={langToggle} tenant={tenant} me={me} onUsed={(used) => setMe({ ...me, used })} onSignOut={signOut} />;
}

function Login(p: { t: typeof STRINGS.en; langToggle: JSX.Element; initialShop: string; note: string; onDone: (t: api.Tenant) => Promise<void> }) {
  const { t } = p;
  const [shop, setShop] = useState(p.initialShop);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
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
      <div className="top-right">{p.langToggle}</div>
      <img src="/icon.svg" alt="" width={64} height={64} />
      <h1>{t.title}</h1>
      <p className="muted">{t.intro}</p>
      <form onSubmit={submit}>
        <label>{t.shop}<input value={shop} onChange={(e) => setShop(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="sapcongo" required /></label>
        <small className="muted">{t.shopHint}</small>
        <label>{t.username}<input value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoCorrect="off" autoComplete="username" required /></label>
        <label>{t.password}<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
        {err ? <div className="error" role="alert">{err}</div> : null}
        <button className="primary" disabled={busy}>{busy ? t.signingIn : t.signIn}</button>
      </form>
    </main>
  );
}

function Chat(p: { t: typeof STRINGS.en; lang: UiLang; langToggle: JSX.Element; tenant: api.Tenant; me: api.Hello & { userId: string }; onUsed: (n: number) => void; onSignOut: () => void }) {
  const { t, tenant, me } = p;
  const key = storageKey(tenant.subdomain, me.userId);
  const [state, setState] = useState<ChatState>(() => load(localStorage.getItem(key)));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'' | 'thinking' | 'transcribing'>('');
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState('');
  const [push, setPush] = useState<PushState | null>(null);
  const rec = useRef<Promise<Recording> | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => { localStorage.setItem(key, JSON.stringify(state)); end.current?.scrollIntoView({ behavior: 'smooth' }); }, [state, key]);
  useEffect(() => { pushState().then(setPush, () => setPush('unsupported')); }, []);

  const send = async (message: string, voice = false) => {
    const m = message.trim();
    if (!m || busy) return;
    const before = stateRef.current;
    const mine: Msg = { id: newId(), role: 'user', text: m, voice };
    setState({ ...before, messages: [...before.messages, mine] });
    setText(''); setBusy('thinking'); setHint('');
    try {
      const r = await api.chat(tenant, m, historyFor(before), before.pending);
      setState((s) => afterReply(s, r, newId()));
      if (r.request) p.onUsed(r.request.used);
    } catch (e) {
      const c = codeOf(e);
      if (c === 'login') { p.onSignOut(); return; }
      setState((s) => ({ ...s, messages: [...s.messages.map((x) => x.id === mine.id ? { ...x, error: true } : x), { id: newId(), role: 'assistant', text: errorText(t, c), error: true }] }));
    } finally { setBusy(''); }
  };

  const startTalk = () => {
    if (busy || rec.current) return;
    setHint(''); setRecording(true);
    rec.current = record(() => void stopTalk());
    rec.current.catch(() => { setRecording(false); rec.current = null; setHint(t.micBlocked); });
  };
  const stopTalk = async () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null;
    setRecording(false);
    let audio: Blob | null = null;
    try { audio = await (await r).stop(); } catch { return; }
    if (!audio) { setHint(t.tooShort); return; }
    setBusy('transcribing');
    try {
      const { text: heard } = await api.transcribe(tenant, audio);
      setBusy('');
      if (!heard) { setHint(t.notHeard); return; }
      await send(heard, true);
    } catch (e) {
      setBusy('');
      setHint(errorText(t, codeOf(e) === 'stt' ? 'stt' : codeOf(e)));
    }
  };

  const enablePush = async () => {
    if (!me.vapid_public_key) return;
    try {
      const sub = await turnOnPush(me.vapid_public_key);
      if (!sub) { setPush('blocked'); return; }
      await api.subscribe(tenant, sub, p.lang);
      setPush('on');
    } catch { setPush(await pushState().catch(() => 'unsupported' as PushState)); }
  };

  return (
    <div className="chat">
      <header>
        <div className="who">
          <b>{me.business}</b>
          <small>{me.name}{me.shop ? ` · ${me.shop}` : ''}</small>
        </div>
        {p.langToggle}
        <button type="button" className="ghost" onClick={p.onSignOut}>{t.signOut}</button>
      </header>
      <div className="used" aria-live="polite">{t.used(me.used, me.limit)}</div>
      {push === 'ask' && me.vapid_public_key ? <div className="banner">{t.notifyAsk} <button type="button" onClick={() => void enablePush()}>{t.notifyOn}</button></div> : null}
      {push === 'install-first' ? <div className="banner">{t.installIos}</div> : null}
      {push === 'blocked' ? <div className="banner warn">{t.notifyBlocked}</div> : null}

      <section className="messages" aria-live="polite">
        {state.messages.length === 0 ? <p className="muted intro">{t.intro}</p> : null}
        {state.messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}${m.error ? ' error' : ''}`}>
            {m.tag ? <div className="tag">{t.requestSaved} {m.tag}</div> : null}
            <div className="text">{m.voice ? '🎤 ' : ''}{m.text}</div>
          </div>
        ))}
        {busy ? <div className="msg assistant busy"><div className="text">{busy === 'thinking' ? t.thinking : t.transcribing}</div></div> : null}
        <div ref={end} />
      </section>

      {hint ? <div className="hint" role="status">{hint}</div> : null}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={t.typeHere} rows={1} maxLength={2000}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(text); } }} />
        {text.trim()
          ? <button className="send" disabled={!!busy} aria-label={t.send}>➤</button>
          : <button type="button" className={`mic${recording ? ' on' : ''}`} disabled={!!busy} aria-label={t.holdToTalk}
              onPointerDown={(e) => { e.preventDefault(); (e.target as HTMLElement).setPointerCapture?.(e.pointerId); startTalk(); }}
              onPointerUp={() => void stopTalk()} onPointerCancel={() => void stopTalk()}
              onContextMenu={(e) => e.preventDefault()}>🎤</button>}
      </form>
      <div className="talk-label">{recording ? t.listening : t.holdToTalk}</div>
    </div>
  );
}

