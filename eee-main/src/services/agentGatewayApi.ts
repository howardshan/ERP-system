// Read-only data the Supply Chain agent gets from the model host (LLM gateway):
//   - the purchasing MRP workbook (scripts/llm-gateway/mrp.mjs) — needs ai_agent · use
//   - search over the file library (scripts/llm-gateway/docindex.mjs) — needs documents · view
// Both stay on the model host; the gateway checks the signed-in user's ERP permissions.

import { authHeaders, errorOf, getOllamaConfig } from './ollamaApi';

export type MrpKind = 'items' | 'low-stock' | 'open-pos' | 'vendors';

const base = () => getOllamaConfig().gatewayUrl.replace(/\/+$/, '');

async function getJson(path: string, params: Record<string, string | number | undefined>): Promise<unknown> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
  const res = await fetch(`${base()}${path}${qs.size ? `?${qs}` : ''}`, { headers: await authHeaders(), signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw await errorOf(res);
  return res.json();
}

export function mrpQuery(kind: MrpKind, params: { q?: string; months?: number; limit?: number } = {}): Promise<unknown> {
  return getJson(`/mrp/${kind}`, params);
}

export interface MrpVendor { vendor: string; lead_time: string | number | null; moq: string | number | null }
export interface MrpLowStockRow {
  item: string;
  description: string;
  moh: number | null;
  last_month_usage: number | null;
  avg_3_month_usage: number | null;
  current_inv: number | null;
  incoming_po: number | null;
  months_of_stock: number | null;
  months_with_incoming: number | null;
  vendors: MrpVendor[];
}
export interface MrpLowStock {
  as_of: string;
  threshold_months: number;
  total: number;
  returned: number;
  rows: MrpLowStockRow[];
  error?: string;
}

/** Every material under `months` of cover (incl. incoming POs) — for the reorder page. */
export function getLowStock(months: number): Promise<MrpLowStock> {
  return getJson('/mrp/low-stock', { months, limit: 1000 }) as Promise<MrpLowStock>;
}

export function searchDocuments(q: string, k?: number): Promise<unknown> {
  return getJson('/docs/search', { q, k });
}
