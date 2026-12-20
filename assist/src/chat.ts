// The conversation kept on the phone: what is shown, what the AI is sent as history, and the client's own words of a
// change request that is still being made clear (sent back until the request is saved).

export interface Saved { tag: string; used: number; limit: number; note: string }
export interface Msg {
  id: string; role: 'user' | 'assistant'; text: string; voice?: boolean; tag?: string; error?: boolean; ask?: boolean; saved?: Saved; at?: number;
  /** an answer's short version to read aloud, and its language */
  spoken?: string; lang?: 'gu' | 'en';
}
export interface ChatState { messages: Msg[]; pending: string[] }

export const HISTORY_TURNS = 12;
const KEEP = 200;

export const emptyChat = (): ChatState => ({ messages: [], pending: [] });

/** The last turns the AI is given (failed sends left out). */
export function historyFor(s: ChatState): { role: 'user' | 'assistant'; text: string }[] {
  return s.messages.filter((m) => !m.error).slice(-HISTORY_TURNS).map((m) => ({ role: m.role, text: m.text }));
}

export interface Reply { kind: 'answer' | 'change' | 'clarify' | 'other'; reply: string; lang?: 'gu' | 'en'; spoken?: string; pending?: string[]; request?: { tag: string; used: number; limit: number } }

/** The state after the server answered: "clarify" keeps the words so far; anything else ends the request. */
export function afterReply(s: ChatState, r: Reply, id: string, at = Date.now()): ChatState {
  return {
    messages: [...s.messages, { id, role: 'assistant' as const, ...shape(r), ...(r.spoken ? { spoken: r.spoken, lang: r.lang } : {}), at }].slice(-KEEP),
    pending: r.kind === 'clarify' ? (r.pending ?? []) : [],
  };
}

/**
 * A saved request's reply is the AI's words, a blank line, then the server's note (tag, count, any warning, in the
 * client's language). They are shown apart: the words as a message, the note on the request's card.
 */
export function shape(r: Reply): Pick<Msg, 'text' | 'tag' | 'ask' | 'saved'> {
  if (!r.request) return { text: r.reply, ask: r.kind === 'clarify' || undefined };
  const i = r.reply.lastIndexOf('\n\n');
  const note = i >= 0 ? r.reply.slice(i + 2) : '';
  const text = i >= 0 ? r.reply.slice(0, i) : r.reply;
  return { text, tag: r.request.tag, saved: { tag: r.request.tag, used: r.request.used, limit: r.request.limit, note } };
}

export const storageKey = (subdomain: string, userId: string) => `qs.assist.chat.${subdomain}.${userId}`;

export function load(raw: string | null): ChatState {
  try {
    const v = JSON.parse(raw ?? '') as ChatState;
    if (Array.isArray(v.messages) && Array.isArray(v.pending)) return { messages: v.messages.slice(-KEEP), pending: v.pending.filter((x) => typeof x === 'string') };
  } catch { /* nothing saved */ }
  return emptyChat();
}
