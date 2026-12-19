// The conversation kept on the phone: what is shown, what the AI is sent as history, and the client's own words of a
// change request that is still being made clear (sent back until the request is saved).

export interface Msg { id: string; role: 'user' | 'assistant'; text: string; voice?: boolean; tag?: string; error?: boolean }
export interface ChatState { messages: Msg[]; pending: string[] }

export const HISTORY_TURNS = 12;
const KEEP = 200;

export const emptyChat = (): ChatState => ({ messages: [], pending: [] });

/** The last turns the AI is given (failed sends left out). */
export function historyFor(s: ChatState): { role: 'user' | 'assistant'; text: string }[] {
  return s.messages.filter((m) => !m.error).slice(-HISTORY_TURNS).map((m) => ({ role: m.role, text: m.text }));
}

export interface Reply { kind: 'answer' | 'change' | 'clarify' | 'other'; reply: string; pending?: string[]; request?: { tag: string; used: number; limit: number } }

/** The state after the server answered: "clarify" keeps the words so far; anything else ends the request. */
export function afterReply(s: ChatState, r: Reply, id: string): ChatState {
  return {
    messages: [...s.messages, { id, role: 'assistant' as const, text: r.reply, tag: r.request?.tag }].slice(-KEEP),
    pending: r.kind === 'clarify' ? (r.pending ?? []) : [],
  };
}

export const storageKey = (subdomain: string, userId: string) => `qs.assist.chat.${subdomain}.${userId}`;

export function load(raw: string | null): ChatState {
  try {
    const v = JSON.parse(raw ?? '') as ChatState;
    if (Array.isArray(v.messages) && Array.isArray(v.pending)) return { messages: v.messages.slice(-KEEP), pending: v.pending.filter((x) => typeof x === 'string') };
  } catch { /* nothing saved */ }
  return emptyChat();
}
