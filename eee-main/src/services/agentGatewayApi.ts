// Read-only data the Supply Chain agent gets from the model host (LLM gateway):
//   - search over the file library (scripts/llm-gateway/docindex.mjs) — needs documents · view
// (Purchasing data is in the ERP database: purchasingApi.ts.)
// The index stays on the model host; the gateway checks the signed-in user's ERP permissions.

import { authHeaders, errorOf, getOllamaConfig } from './ollamaApi';

const base = () => getOllamaConfig().gatewayUrl.replace(/\/+$/, '');

async function getJson(path: string, params: Record<string, string | number | undefined>): Promise<unknown> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
  const res = await fetch(`${base()}${path}${qs.size ? `?${qs}` : ''}`, { headers: await authHeaders(), signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw await errorOf(res);
  return res.json();
}

export function searchDocuments(q: string, k?: number): Promise<unknown> {
  return getJson('/docs/search', { q, k });
}
