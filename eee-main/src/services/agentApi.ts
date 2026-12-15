// AI agents and their saved chats in the ERP database (M-179, BR-SC-20).
// Everything goes through the signed-in user's session, so row level security
// decides what each person can see and change: owners change their agents;
// people an agent is shared with can use it but not change it; chats are
// private to whoever had them. Nothing is deleted (archive instead).

import { supabase } from '../lib/supabase';
import { authHeaders, errorOf, getOllamaConfig } from './ollamaApi';
import type { Memory } from './agentMemory';
import type { ChatItem } from './agentChats';

export interface Agent {
  id: number;
  owner_id: string;
  name: string;
  soul: string;
  memory: string;
  share_all: boolean;
  archived: boolean;
  created_at: string;
  updated_at: string;
}
export interface AgentShare { id: number; agent_id: number; user_id: string; active: boolean }
export interface AgentUser { user_id: string; full_name: string | null }
export interface AgentHistory { id: number; agent_id: number; field: 'name' | 'soul' | 'memory'; old_value: string | null; new_value: string | null; changed_at: string; changed_by: string | null }
export interface ChatRow {
  id: number;
  agent_id: number;
  owner_id: string;
  title: string;
  archived: boolean;
  items: ChatItem[];
  mem: Memory;
  created_at: string;
  updated_at: string;
}

function check<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

export async function myUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

export async function listAgents(): Promise<Agent[]> {
  return check(await supabase.from('sc_agent').select('*').order('created_at'));
}
export async function createAgent(name: string, soul: string): Promise<Agent> {
  return check(await supabase.from('sc_agent').insert({ name: name.trim().slice(0, 60), soul, memory: '' }).select('*').single());
}
export async function updateAgent(id: number, patch: Partial<Pick<Agent, 'name' | 'soul' | 'memory' | 'share_all' | 'archived'>>): Promise<Agent> {
  return check(await supabase.from('sc_agent').update(patch).eq('id', id).select('*').single());
}

export async function listShares(agentId: number): Promise<AgentShare[]> {
  return check(await supabase.from('sc_agent_share').select('*').eq('agent_id', agentId));
}
/** Share on / off with one person (a row is never removed: off = active false). */
export async function setShare(agentId: number, userId: string, active: boolean): Promise<void> {
  check(await supabase.from('sc_agent_share').upsert({ agent_id: agentId, user_id: userId, active }, { onConflict: 'agent_id,user_id' }));
}
export async function listAgentUsers(): Promise<AgentUser[]> {
  return check(await supabase.rpc('sc_agent_users')) ?? [];
}
export async function listHistory(agentId: number): Promise<AgentHistory[]> {
  return check(await supabase.from('sc_agent_history').select('*').eq('agent_id', agentId).order('changed_at', { ascending: false }).limit(100));
}

/** The company SOUL.md from the model host: the starting SOUL of a new agent. */
export async function getSoulTemplate(): Promise<string> {
  const base = getOllamaConfig().gatewayUrl.replace(/\/+$/, '');
  const res = await fetch(`${base}/agent/soul-template`, { headers: await authHeaders(), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw await errorOf(res);
  return ((await res.json()) as { soul: string }).soul ?? '';
}

export async function listChats(agentId: number): Promise<ChatRow[]> {
  return check(await supabase.from('sc_agent_chat').select('*').eq('agent_id', agentId).order('updated_at', { ascending: false }).limit(300));
}
export async function insertChat(agentId: number, values: Partial<Pick<ChatRow, 'title' | 'items' | 'mem' | 'archived'>> = {}): Promise<ChatRow> {
  return check(await supabase.from('sc_agent_chat').insert({ agent_id: agentId, ...values }).select('*').single());
}
export async function saveChatRow(id: number, values: Partial<Pick<ChatRow, 'title' | 'items' | 'mem' | 'archived'>>): Promise<void> {
  check(await supabase.from('sc_agent_chat').update(values).eq('id', id));
}
