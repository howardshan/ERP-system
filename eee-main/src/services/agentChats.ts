// Saved AI agent conversations ("windows"): several chats per user, kept in this
// browser (localStorage, one key per signed-in user), each with its own memory
// (agentMemory.ts). A chat keeps running when you switch to another one, and
// other browser tabs of the same ERP pick up changes through the storage event.
//
// Nothing here is deleted: a chat can be archived (hidden) and restored.

import { useSyncExternalStore } from 'react';
import { supabase } from '../lib/supabase';
import { ollamaChat, getOllamaConfig, type OllamaMessage } from './ollamaApi';
import { runAgentTurn, type AgentEvent } from './supplyChainAgent';
import { prepare, compact, memoryPrompt, contextTokens, HISTORY_BUDGET, type Memory, type Summarize } from './agentMemory';

export interface ChatItem {
  kind: 'user' | 'assistant' | 'tool' | 'error' | 'memory';
  text: string;
}

export interface Chat {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  items: ChatItem[];
  mem: Memory;
}

interface State {
  userKey: string | null;
  chats: Chat[];
  running: Record<string, boolean>;
  saveError: string | null;
}

const PREFIX = 'erp_agent_chats_v1:';
const MAX_ITEMS = 400;
let state: State = { userKey: null, chats: [], running: {}, saveError: null };
const listeners = new Set<() => void>();
const controllers = new Map<string, AbortController>();

function emit() { for (const l of listeners) l(); }
function set(next: Partial<State>) { state = { ...state, ...next }; emit(); }

function persist() {
  if (!state.userKey) return;
  try {
    localStorage.setItem(PREFIX + state.userKey, JSON.stringify(state.chats));
    if (state.saveError) set({ saveError: null });
  } catch (e) {
    set({ saveError: e instanceof Error ? e.message : String(e) });
  }
}

function read(userKey: string): Chat[] {
  try {
    const raw = localStorage.getItem(PREFIX + userKey);
    const chats = raw ? (JSON.parse(raw) as Chat[]) : [];
    return Array.isArray(chats) ? chats : [];
  } catch { return []; }
}

function update(id: string, fn: (c: Chat) => Chat) {
  set({ chats: state.chats.map(c => (c.id === id ? { ...fn(c), updatedAt: new Date().toISOString() } : c)) });
  persist();
}

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Load the signed-in user's chats (once per user). */
export async function initChats(): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const key = data.session?.user.id ?? 'anonymous';
  if (state.userKey === key) return;
  set({ userKey: key, chats: read(key), running: {} });
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (!state.userKey || e.key !== PREFIX + state.userKey) return;
    // Another tab changed the chats: take its copy, but keep chats this tab is still running.
    const theirs = read(state.userKey);
    const mine = new Map(state.chats.filter(c => state.running[c.id]).map(c => [c.id, c]));
    set({ chats: theirs.map(c => mine.get(c.id) ?? c).concat([...mine.values()].filter(c => !theirs.some(t => t.id === c.id))) });
  });
}

export function useChats(): State {
  return useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb); }, () => state);
}

export function createChat(): string {
  const now = new Date().toISOString();
  const chat: Chat = { id: newId(), title: '', createdAt: now, updatedAt: now, archived: false, items: [], mem: { summary: null, history: [], summarizedTurns: 0 } };
  set({ chats: [chat, ...state.chats] });
  persist();
  return chat.id;
}

export function renameChat(id: string, title: string) { update(id, c => ({ ...c, title: title.trim().slice(0, 80) })); }
export function setArchived(id: string, archived: boolean) { update(id, c => ({ ...c, archived })); }

const summarize: Summarize = async (messages) => {
  // Summaries never need deep thinking; keep them quick.
  const msg = await ollamaChat(messages, { cfg: { ...getOllamaConfig(), think: false } });
  return msg.content ?? '';
};

function push(id: string, ...items: ChatItem[]) {
  update(id, c => ({ ...c, items: [...c.items, ...items].slice(-MAX_ITEMS) }));
}

export function stopChat(id: string) { controllers.get(id)?.abort(); }

/** How full the memory is (0–1+) against the history budget. */
export function memoryUse(chat: Chat): number {
  return contextTokens(chat.mem) / HISTORY_BUDGET;
}

export async function sendMessage(id: string, text: string, lang: string, labels: { compacted: string; stopped: string; error: string; empty: string }) {
  const q = text.trim();
  const chat = state.chats.find(c => c.id === id);
  if (!q || !chat || state.running[id]) return;
  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  set({ running: { ...state.running, [id]: true } });
  update(id, c => ({ ...c, title: c.title || q.replace(/\s+/g, ' ').slice(0, 40), items: [...c.items, { kind: 'user' as const, text: q }].slice(-MAX_ITEMS) }));
  try {
    const { mem, compacted } = await prepare(chat.mem, summarize);
    if (compacted) update(id, c => ({ ...c, mem, items: [...c.items, { kind: 'memory' as const, text: labels.compacted }].slice(-MAX_ITEMS) }));
    const history: OllamaMessage[] = [...mem.history, { role: 'user', content: q }];
    const onEvent = (e: AgentEvent) => {
      if (e.type === 'tool_call') push(id, { kind: 'tool', text: `${e.name}(${JSON.stringify(e.args)})` });
      else if (!e.ok) push(id, { kind: 'tool', text: `${e.name} ✗ ${e.summary}` });
    };
    const { reply, messages } = await runAgentTurn(history, lang, onEvent, ctrl.signal, memoryPrompt(mem.summary));
    update(id, c => ({ ...c, mem: { ...mem, history: messages }, items: [...c.items, { kind: 'assistant' as const, text: reply.content || labels.empty }].slice(-MAX_ITEMS) }));
  } catch (e) {
    const aborted = ctrl.signal.aborted;
    // Keep the question in memory so a follow-up still makes sense.
    update(id, c => ({
      ...c,
      mem: { ...c.mem, history: [...c.mem.history, { role: 'user', content: q }] },
      items: [...c.items, { kind: 'error' as const, text: aborted ? labels.stopped : `${labels.error}: ${e instanceof Error ? e.message : String(e)}` }].slice(-MAX_ITEMS),
    }));
    if (!aborted) throw e;
  } finally {
    controllers.delete(id);
    const running = { ...state.running }; delete running[id];
    set({ running });
  }
}

/** "Tidy up memory now": fold everything but the last turn into the summary. */
export async function compactNow(id: string, label: string) {
  const chat = state.chats.find(c => c.id === id);
  if (!chat || state.running[id]) return;
  set({ running: { ...state.running, [id]: true } });
  try {
    const mem = await compact(chat.mem, summarize, 1);
    if (mem !== chat.mem) update(id, c => ({ ...c, mem, items: [...c.items, { kind: 'memory' as const, text: label }] }));
  } finally {
    const running = { ...state.running }; delete running[id];
    set({ running });
  }
}
