// AI agents and their chats as the chat page sees them (M-179, BR-SC-20).
//
// Each user has one or more agents (own SOUL + memory; the hard rules are the
// same for all and live on the model host). Agents can be shared: others can
// use them but not change them. Chats belong to an agent and to the person who
// had them, and are kept in the ERP database (sc_agent_chat), so they follow
// the user to any computer. Chats saved in this browser before M-179 are copied
// once into the user's first agent (the browser copy is left as it was).
// A chat keeps running when you switch chats or agents. Nothing is deleted:
// chats and agents are archived.

import { useSyncExternalStore } from 'react';
import { ollamaChat, getOllamaConfig, type OllamaMessage } from './ollamaApi';
import { runAgentTurn, type AgentEvent } from './supplyChainAgent';
import { prepare, compact, memoryPrompt, contextTokens, HISTORY_BUDGET, type Memory, type Summarize } from './agentMemory';
import { makeSelfTools, SELF_TOOL_NAMES } from './agentSelfTools';
import {
  myUserId, listAgents, createAgent, updateAgent, listAgentUsers, getSoulTemplate,
  listChats, insertChat, saveChatRow, type Agent, type ChatRow,
} from './agentApi';

export interface ChatItem {
  kind: 'user' | 'assistant' | 'tool' | 'error' | 'memory';
  text: string;
}
export type Chat = ChatRow;

interface State {
  userId: string | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  loadError: string | null;
  agents: Agent[];
  users: Record<string, string>;
  activeAgentId: number | null;
  chatsByAgent: Record<number, Chat[]>;
  running: Record<number, boolean>;
  saveError: string | null;
}

const MAX_ITEMS = 400;
const OLD_LOCAL = 'erp_agent_chats_v1:';
const MOVED = 'erp_agent_chats_v1_moved:';
const ACTIVE = 'erp_agent_active:';
const EMPTY_MEM: Memory = { summary: null, history: [], summarizedTurns: 0 };

let state: State = { userId: null, status: 'idle', loadError: null, agents: [], users: {}, activeAgentId: null, chatsByAgent: {}, running: {}, saveError: null };
const listeners = new Set<() => void>();
const controllers = new Map<number, AbortController>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function emit() { for (const l of listeners) l(); }
function set(next: Partial<State>) { state = { ...state, ...next }; emit(); }
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useAgentStore(): State {
  return useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb); }, () => state);
}

export function activeAgent(s: State = state): Agent | undefined {
  return s.agents.find(a => a.id === s.activeAgentId);
}
export function isMine(a: Agent | undefined, s: State = state): boolean {
  return !!a && a.owner_id === s.userId;
}

function findChat(id: number): Chat | undefined {
  for (const list of Object.values(state.chatsByAgent)) {
    const c = list.find(x => x.id === id);
    if (c) return c;
  }
  return undefined;
}

// ── Saving (debounced per chat) ─────────────────────────────────────────────
function scheduleSave(id: number, delay = 700) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(async () => {
    timers.delete(id);
    const c = findChat(id);
    if (!c) return;
    try {
      await saveChatRow(id, { title: c.title, archived: c.archived, items: c.items, mem: c.mem });
      if (state.saveError) set({ saveError: null });
    } catch (e) { set({ saveError: errText(e) }); }
  }, delay));
}

function update(id: number, fn: (c: Chat) => Chat, save = true) {
  const chatsByAgent: Record<number, Chat[]> = {};
  for (const [k, list] of Object.entries(state.chatsByAgent)) {
    chatsByAgent[Number(k)] = list.map(c => (c.id === id ? { ...fn(c), updated_at: new Date().toISOString() } : c));
  }
  set({ chatsByAgent });
  if (save) scheduleSave(id);
}

function push(id: number, ...items: ChatItem[]) {
  update(id, c => ({ ...c, items: [...c.items, ...items].slice(-MAX_ITEMS) }));
}

// ── Loading ─────────────────────────────────────────────────────────────────
/** Load agents for the signed-in user; create their first agent if they have none. */
export async function initAgents(defaultName: string): Promise<void> {
  const uid = await myUserId();
  if (!uid) { set({ status: 'error', loadError: 'not signed in' }); return; }
  if (state.userId === uid && (state.status === 'ready' || state.status === 'loading')) return;
  set({ userId: uid, status: 'loading', loadError: null, agents: [], chatsByAgent: {}, activeAgentId: null });
  try {
    let agents = await listAgents();
    const users = await listAgentUsers().catch(() => []);
    let mine = agents.filter(a => a.owner_id === uid);
    if (mine.length === 0) {
      const first = await createAgent(defaultName, await getSoulTemplate());
      agents = [...agents, first];
      mine = [first];
    }
    await moveLocalChats(uid, mine[0].id);
    const saved = Number(localStorage.getItem(ACTIVE + uid));
    const pick = agents.find(a => a.id === saved && (!a.archived || a.owner_id === uid)) ?? mine.find(a => !a.archived) ?? mine[0];
    set({ agents, users: Object.fromEntries(users.map(u => [u.user_id, u.full_name ?? ''])), status: 'ready' });
    await selectAgent(pick.id);
  } catch (e) {
    set({ status: 'error', loadError: errText(e) });
  }
}

/** Chats kept in this browser before M-179 → copied once into the first agent. */
async function moveLocalChats(uid: string, agentId: number) {
  if (localStorage.getItem(MOVED + uid)) return;
  let old: Array<{ title?: string; archived?: boolean; items?: ChatItem[]; mem?: Memory; updatedAt?: string }> = [];
  try { old = JSON.parse(localStorage.getItem(OLD_LOCAL + uid) ?? '[]'); } catch { old = []; }
  // Oldest first, so the newest ends up on top.
  for (const c of [...(Array.isArray(old) ? old : [])].reverse()) {
    if (!c?.items?.length) continue;
    await insertChat(agentId, { title: (c.title ?? '').slice(0, 80), archived: !!c.archived, items: c.items.slice(-MAX_ITEMS), mem: c.mem ?? EMPTY_MEM });
  }
  localStorage.setItem(MOVED + uid, new Date().toISOString());
}

export async function selectAgent(id: number): Promise<void> {
  set({ activeAgentId: id });
  if (state.userId) localStorage.setItem(ACTIVE + state.userId, String(id));
  await reloadChats(id);
}

export async function reloadChats(agentId = state.activeAgentId) {
  if (agentId == null) return;
  try {
    const rows = await listChats(agentId);
    // Keep chats that are running here (their latest state is in memory).
    const mine = (state.chatsByAgent[agentId] ?? []).filter(c => state.running[c.id]);
    const merged = rows.map(r => mine.find(m => m.id === r.id) ?? { ...r, mem: { ...EMPTY_MEM, ...(r.mem ?? {}) }, items: r.items ?? [] });
    set({ chatsByAgent: { ...state.chatsByAgent, [agentId]: merged } });
  } catch (e) { set({ saveError: errText(e) }); }
}

export async function refreshAgents() {
  try { set({ agents: await listAgents() }); } catch (e) { set({ saveError: errText(e) }); }
}

// ── Agents ──────────────────────────────────────────────────────────────────
export async function newAgent(name: string): Promise<Agent> {
  const a = await createAgent(name, await getSoulTemplate());
  set({ agents: [...state.agents, a] });
  await selectAgent(a.id);
  return a;
}

export async function saveAgent(id: number, patch: Partial<Pick<Agent, 'name' | 'soul' | 'memory' | 'share_all' | 'archived'>>): Promise<Agent> {
  const a = await updateAgent(id, patch);
  set({ agents: state.agents.map(x => (x.id === id ? a : x)) });
  return a;
}

// ── Chats ───────────────────────────────────────────────────────────────────
export async function createChat(agentId = state.activeAgentId): Promise<number> {
  if (agentId == null) throw new Error('no agent selected');
  const row = await insertChat(agentId, { title: '', items: [], mem: EMPTY_MEM });
  const chat: Chat = { ...row, items: [], mem: EMPTY_MEM };
  set({ chatsByAgent: { ...state.chatsByAgent, [agentId]: [chat, ...(state.chatsByAgent[agentId] ?? [])] } });
  return chat.id;
}

export function renameChat(id: number, title: string) { update(id, c => ({ ...c, title: title.trim().slice(0, 80) }), true); }
export function setChatArchived(id: number, archived: boolean) { update(id, c => ({ ...c, archived }), true); }
export function stopChat(id: number) { controllers.get(id)?.abort(); }

/** How full a chat's memory is (0–1+) against the history budget. */
export function memoryUse(chat: Chat): number {
  return contextTokens(chat.mem) / HISTORY_BUDGET;
}

const summarize: Summarize = async (messages) => {
  // Summaries never need deep thinking, nor an agent profile.
  const msg = await ollamaChat(messages, { cfg: { ...getOllamaConfig(), think: false } });
  return msg.content ?? '';
};

export interface SendLabels { compacted: string; stopped: string; error: string; empty: string; memoryChanged: string; soulChanged: string }

export async function sendMessage(id: number, text: string, lang: string, labels: SendLabels) {
  const q = text.trim();
  const chat = findChat(id);
  const agent = chat && state.agents.find(a => a.id === chat.agent_id);
  if (!q || !chat || !agent || state.running[id]) return;
  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  set({ running: { ...state.running, [id]: true } });
  update(id, c => ({ ...c, title: c.title || q.replace(/\s+/g, ' ').slice(0, 40), items: [...c.items, { kind: 'user' as const, text: q }].slice(-MAX_ITEMS) }));
  try {
    const { mem, compacted } = await prepare(chat.mem, summarize);
    if (compacted) update(id, c => ({ ...c, mem, items: [...c.items, { kind: 'memory' as const, text: labels.compacted }].slice(-MAX_ITEMS) }));
    const history: OllamaMessage[] = [...mem.history, { role: 'user', content: q }];
    const selfTools = makeSelfTools(agent, isMine(agent), async (field, value) => { await saveAgent(agent.id, { [field]: value }); });
    const onEvent = (e: AgentEvent) => {
      if (e.type === 'tool_call') {
        if (!SELF_TOOL_NAMES.includes(e.name)) push(id, { kind: 'tool', text: `${e.name}(${JSON.stringify(e.args)})` });
      } else if (SELF_TOOL_NAMES.includes(e.name)) {
        push(id, e.ok && !/"error"/.test(e.summary)
          ? { kind: 'memory', text: e.name === 'update_agent_soul' ? labels.soulChanged : labels.memoryChanged }
          : { kind: 'tool', text: `${e.name} ✗ ${e.summary}` });
      } else if (!e.ok) push(id, { kind: 'tool', text: `${e.name} ✗ ${e.summary}` });
    };
    const { reply, messages } = await runAgentTurn(history, lang, onEvent, ctrl.signal, memoryPrompt(mem.summary), { agentId: agent.id, extraTools: selfTools });
    update(id, c => ({ ...c, mem: { ...mem, history: messages }, items: [...c.items, { kind: 'assistant' as const, text: reply.content || labels.empty }].slice(-MAX_ITEMS) }));
  } catch (e) {
    const aborted = ctrl.signal.aborted;
    update(id, c => ({
      ...c,
      mem: { ...c.mem, history: [...c.mem.history, { role: 'user', content: q }] },
      items: [...c.items, { kind: 'error' as const, text: aborted ? labels.stopped : `${labels.error}: ${errText(e)}` }].slice(-MAX_ITEMS),
    }));
    if (!aborted) throw e;
  } finally {
    controllers.delete(id);
    const running = { ...state.running }; delete running[id];
    set({ running });
  }
}

/** "Tidy up memory now": fold everything but the last turn into the summary. */
export async function compactNow(id: number, label: string) {
  const chat = findChat(id);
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
