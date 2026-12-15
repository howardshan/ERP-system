// Local LLM client — talks to an Ollama server running on this machine.
//
// The model never leaves the computer. The browser calls the LLM gateway
// (scripts/llm-gateway, default http://127.0.0.1:11435; from other networks its
// Tailscale Funnel URL), which checks the signed-in user's Supabase token,
// adds the agent profile (RULES / SOUL / PROCESS / TOOLS + private COMPANY /
// MEMORY) and forwards to Ollama. Calling Ollama directly (:11434) still works
// but then the agent runs without its profile. URL and model are configurable
// per browser (localStorage), with defaults from VITE_OLLAMA_URL / VITE_OLLAMA_MODEL;
// without those, the website uses the public gateway address and a local copy uses 127.0.0.1.

import { supabase } from '../lib/supabase';

export interface OllamaModel {
  name: string;
  size: number;
  parameter_size?: string;
  quantization_level?: string;
  family?: string;
  capabilities?: string[];
}

export interface OllamaToolCall {
  function: { name: string; arguments: Record<string, unknown> };
}

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
  thinking?: string;
}

export interface OllamaToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, { type: string; description: string; enum?: string[] }>;
      required?: string[];
    };
  };
}

export interface OllamaConfig {
  baseUrl: string;
  model: string;
  think: boolean;
  /** LLM gateway (scripts/llm-gateway) — also serves the file library. */
  gatewayUrl: string;
}

const LS_KEY = 'erp_supply_chain_llm';
/** The gateway's public address (Tailscale Funnel on the model host). */
export const PUBLIC_GATEWAY_URL = 'https://howarddesktop.tail42466f.ts.net:8443';
const LOCAL_GATEWAY_URL = 'http://127.0.0.1:11435';

/** True when the ERP itself runs on this computer (dev server or desktop app), not the website. */
function pageIsLocal(): boolean {
  try {
    const { hostname, protocol } = window.location;
    return ['localhost', '127.0.0.1', 'tauri.localhost'].includes(hostname) || protocol === 'tauri:';
  } catch { return true; }
}
const isLocalUrl = (u: unknown) => typeof u === 'string' && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(u.trim());

// On the website the browser cannot use the model host's 127.0.0.1, so default to the public address.
const BUILTIN_URL = pageIsLocal() ? LOCAL_GATEWAY_URL : PUBLIC_GATEWAY_URL;
const DEFAULT_URL = (import.meta.env.VITE_OLLAMA_URL as string | undefined) || BUILTIN_URL;
const DEFAULT_MODEL = (import.meta.env.VITE_OLLAMA_MODEL as string | undefined) || 'qwen3:32b';
const DEFAULT_GATEWAY = (import.meta.env.VITE_LLM_GATEWAY_URL as string | undefined)
  || (import.meta.env.VITE_OLLAMA_URL as string | undefined)
  || BUILTIN_URL;

export function getOllamaConfig(): OllamaConfig {
  const fallback: OllamaConfig = { baseUrl: DEFAULT_URL, model: DEFAULT_MODEL, think: false, gatewayUrl: DEFAULT_GATEWAY };
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw) as Partial<OllamaConfig>;
    const cfg = { ...fallback, ...saved };
    // A 127.0.0.1 address saved earlier cannot work from the website: use the default instead.
    if (!pageIsLocal()) {
      if (isLocalUrl(cfg.baseUrl)) cfg.baseUrl = DEFAULT_URL;
      if (isLocalUrl(cfg.gatewayUrl)) cfg.gatewayUrl = DEFAULT_GATEWAY;
    }
    return cfg;
  } catch {
    return fallback;
  }
}

export function saveOllamaConfig(cfg: OllamaConfig): void {
  localStorage.setItem(LS_KEY, JSON.stringify(cfg));
}

function url(cfg: OllamaConfig, path: string) {
  return cfg.baseUrl.replace(/\/+$/, '') + path;
}

export async function authHeaders(): Promise<Record<string, string>> {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

/** Turn a gateway/Ollama error response into a readable message. */
export async function errorOf(res: Response): Promise<Error> {
  let detail = '';
  try { detail = ((await res.json()) as { error?: string }).error ?? ''; } catch { /* ignore */ }
  return new Error(detail ? `${detail} (HTTP ${res.status})` : `HTTP ${res.status}`);
}

/** Ollama version — also serves as the "is the server up?" health check. */
export async function getOllamaVersion(cfg = getOllamaConfig()): Promise<string> {
  const res = await fetch(url(cfg, '/api/version'), { headers: await authHeaders(), signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw await errorOf(res);
  return ((await res.json()) as { version: string }).version;
}

export async function listOllamaModels(cfg = getOllamaConfig()): Promise<OllamaModel[]> {
  const res = await fetch(url(cfg, '/api/tags'), { headers: await authHeaders(), signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw await errorOf(res);
  const data = (await res.json()) as {
    models: Array<{
      name: string; size: number; capabilities?: string[];
      details?: { parameter_size?: string; quantization_level?: string; family?: string };
    }>;
  };
  return (data.models ?? []).map(m => ({
    name: m.name,
    size: m.size,
    parameter_size: m.details?.parameter_size,
    quantization_level: m.details?.quantization_level,
    family: m.details?.family,
    capabilities: m.capabilities,
  }));
}

/** Models currently loaded into GPU/RAM. */
export async function listRunningModels(cfg = getOllamaConfig()): Promise<Array<{ name: string; size_vram: number }>> {
  const res = await fetch(url(cfg, '/api/ps'), { headers: await authHeaders(), signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw await errorOf(res);
  const data = (await res.json()) as { models: Array<{ name: string; size_vram: number }> };
  return data.models ?? [];
}

/** One non-streaming /api/chat round (with optional tools). */
export async function ollamaChat(
  messages: OllamaMessage[],
  opts: { tools?: OllamaToolDef[]; signal?: AbortSignal; cfg?: OllamaConfig; agentId?: number } = {},
): Promise<OllamaMessage> {
  const cfg = opts.cfg ?? getOllamaConfig();
  const res = await fetch(url(cfg, '/api/chat'), {
    method: 'POST',
    // X-Agent-Id: the gateway uses that agent's own SOUL and memory (M-179).
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()), ...(opts.agentId ? { 'X-Agent-Id': String(opts.agentId) } : {}) },
    signal: opts.signal,
    body: JSON.stringify({
      model: cfg.model,
      messages,
      tools: opts.tools,
      stream: false,
      think: cfg.think,
      options: { temperature: 0.2, num_ctx: 16384 },
    }),
  });
  if (!res.ok) throw await errorOf(res);
  const data = (await res.json()) as { message: OllamaMessage };
  return data.message;
}
