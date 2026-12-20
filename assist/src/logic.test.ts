import { describe, expect, it } from 'vitest';
import { shopAddress, emailFor } from './api';
import { afterReply, historyFor, load, shape, HISTORY_TURNS, type ChatState } from './chat';
import { pickMime, keyBytes } from './device';
import { STRINGS, errorText, defaultLang } from './i18n';

describe('shop address', () => {
  it('takes the client part of whatever is typed', () => {
    expect(shopAddress('sapcongo')).toBe('sapcongo');
    expect(shopAddress(' SapCongo.getquicksales.com ')).toBe('sapcongo');
    expect(shopAddress('https://sapcongo.getquicksales.com/till?x=1')).toBe('sapcongo');
    expect(shopAddress('')).toBeNull();
    expect(shopAddress('bad--name')).toBeNull();
    expect(shopAddress('-x')).toBeNull();
  });
  it('signs in like the main app', () => expect(emailFor(' Raj ')).toBe('raj@users.sim.local'));
});

describe('the conversation', () => {
  const s: ChatState = { messages: [], pending: [] };
  it('keeps the client\'s words while the AI asks, and forgets them once saved or answered', () => {
    const asked = afterReply({ ...s, messages: [{ id: '1', role: 'user', text: 'change the report' }] }, { kind: 'clarify', reply: 'Which report?', pending: ['change the report'] }, '2');
    expect(asked.pending).toEqual(['change the report']);
    const saved = afterReply(asked, { kind: 'change', reply: 'Thanks', request: { tag: 'QS-0007', used: 2, limit: 15 } }, '3');
    expect(saved.pending).toEqual([]);
    expect(saved.messages.at(-1)).toMatchObject({ role: 'assistant', tag: 'QS-0007' });
  });
  it('shows a saved request\'s note on its card, apart from the AI\'s words', () => {
    const r = shape({ kind: 'change', reply: 'Thanks!\n\nSaved as QS-0057 (change 15 of 15 this month).\n⚠️ This is your 15th change', request: { tag: 'QS-0057', used: 15, limit: 15 } });
    expect(r.text).toBe('Thanks!');
    expect(r.saved).toEqual({ tag: 'QS-0057', used: 15, limit: 15, note: 'Saved as QS-0057 (change 15 of 15 this month).\n⚠️ This is your 15th change' });
    expect(shape({ kind: 'clarify', reply: 'Which one?' })).toEqual({ text: 'Which one?', ask: true });
  });
  it('sends the AI only the last turns, without failed ones', () => {
    const many: ChatState = { pending: [], messages: Array.from({ length: 30 }, (_, i) => ({ id: String(i), role: i % 2 ? 'assistant' : 'user', text: `m${i}`, error: i === 29 })) };
    const h = historyFor(many);
    expect(h).toHaveLength(HISTORY_TURNS);
    expect(h.at(-1)).toEqual({ role: 'user', text: 'm28' });
  });
  it('survives a broken saved copy', () => {
    expect(load('{oops')).toEqual({ messages: [], pending: [] });
    expect(load(JSON.stringify({ messages: [{ id: 'a', role: 'user', text: 'x' }], pending: ['x', 3] }))).toEqual({ messages: [{ id: 'a', role: 'user', text: 'x' }], pending: ['x'] });
  });
});

describe('the phone', () => {
  it('records in a format this browser has: webm on Android, mp4 on iPhone', () => {
    expect(pickMime((t) => t.startsWith('audio/webm'))).toBe('audio/webm;codecs=opus');
    expect(pickMime((t) => t === 'audio/mp4')).toBe('audio/mp4');
    expect(pickMime(() => false)).toBe('');
  });
  it('turns the push key into bytes', () => {
    expect(Array.from(keyBytes('AQID_-8'))).toEqual([1, 2, 3, 255, 239]);
    // a key pasted with quotes, spaces or a line break still reads the same
    expect(Array.from(keyBytes(' "AQID_-8"\n'))).toEqual([1, 2, 3, 255, 239]);
  });
});

describe('words on screen', () => {
  it('has every English text in Gujarati too', () => {
    expect(Object.keys(STRINGS.gu).sort()).toEqual(Object.keys(STRINGS.en).sort());
    expect(Object.keys(STRINGS.gu.err).sort()).toEqual(Object.keys(STRINGS.en.err).sort());
  });
  it('says something for an unknown error, and picks Gujarati for a Gujarati phone', () => {
    expect(errorText(STRINGS.en, 'weird')).toBe(STRINGS.en.err.server);
    expect(defaultLang('gu-IN')).toBe('gu');
    expect(defaultLang('en-GB')).toBe('en');
  });
});

describe('spoken answers', () => {
  it('keeps the short version to read aloud, with its language', () => {
    const s = afterReply({ messages: [], pending: [] }, { kind: 'answer', reply: 'Rice: 42 bags...', spoken: 'Rice sold most.', lang: 'en' }, 'a');
    expect(s.messages[0]).toMatchObject({ id: 'a', spoken: 'Rice sold most.', lang: 'en' });
    const none = afterReply({ messages: [], pending: [] }, { kind: 'answer', reply: 'Hi' }, 'b');
    expect(none.messages[0].spoken).toBeUndefined();
  });
  it('turns the server\'s base64 sound into a WAV', async () => {
    const { base64ToBlob } = await import('./speech');
    const b = base64ToBlob(btoa('RIFF1234'), 'audio/wav');
    expect(b.type).toBe('audio/wav');
    expect(new TextDecoder().decode(new Uint8Array(await b.arrayBuffer()))).toBe('RIFF1234');
  });
  it('has the limit and failure messages in both languages', () => {
    for (const l of ['en', 'gu'] as const) {
      expect(errorText(STRINGS[l], 'speech_limit')).not.toBe(STRINGS[l].err.server);
      expect(errorText(STRINGS[l], 'tts')).not.toBe(STRINGS[l].err.server);
      expect(STRINGS[l].listen).toBeTruthy();
    }
  });
});
