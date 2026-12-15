// Supply Chain AI agent — a tool-calling loop on top of the local Ollama model.
//
// The model can only call READ-ONLY tools: the warehouse ones below plus the
// QC / packaging / production ones in supplyChainTools.ts. Every tool goes through
// the existing ERP read APIs (Supabase, signed-in user's session), so RLS and the
// user's own data access still apply — the agent never sees more than the user.

import {
  listItems, listBalance, listExpiring, listTransactions, listGoodsReceipts, listLots,
} from './warehouseApi';
import { ollamaChat, type OllamaMessage } from './ollamaApi';
import { PROCESS_TOOLS, GATEWAY_TOOLS, cap, matches, num, MAX_ROWS, type Tool } from './supplyChainTools';

const MAX_ROUNDS = 6;

const TOOLS: Tool[] = [
  {
    def: {
      type: 'function',
      function: {
        name: 'search_items',
        description: 'Search item master data (raw materials, packaging, intermediates, finished goods) by SKU or name.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Part of SKU or item name. Empty = all items.' },
            item_type: { type: 'string', description: 'Optional item type filter.', enum: ['raw_material', 'packaging', 'intermediate', 'finished_good'] },
          },
        },
      },
    },
    run: async (a) => {
      const items = await listItems();
      return cap(items
        .filter(i => (matches(i.sku, a.query) || matches(i.name, a.query)) && (!a.item_type || i.item_type === a.item_type))
        .map(i => ({ id: i.id, sku: i.sku, name: i.name, type: i.item_type, status: i.status, shelf_life_days: i.shelf_life_days, standard_cost: i.standard_cost })));
    },
  },
  {
    def: {
      type: 'function',
      function: {
        name: 'get_inventory_balance',
        description: 'Current on-hand / allocated / available stock by item, lot and location. Use to answer "how much X do we have".',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Part of SKU or item name. Empty = all stock.' },
            location_code: { type: 'string', description: 'Optional part of a location code.' },
          },
        },
      },
    },
    run: async (a) => {
      const rows = await listBalance();
      const filtered = rows.filter(r => (matches(r.item_sku, a.query) || matches(r.item_name, a.query)) && matches(r.location_code, a.location_code));
      const totals: Record<string, { sku: string; name: string; on_hand: number; available: number; uom: string }> = {};
      for (const r of filtered) {
        const t = totals[r.item_sku] ??= { sku: r.item_sku, name: r.item_name, on_hand: 0, available: 0, uom: r.base_uom };
        t.on_hand += Number(r.quantity_on_hand);
        t.available += Number(r.quantity_available);
      }
      return {
        totals_by_item: Object.values(totals).slice(0, MAX_ROWS),
        detail: cap(filtered.map(r => ({
          sku: r.item_sku, lot: r.lot_number, lot_status: r.lot_status, expiry: r.expiry_date,
          location: r.location_code, on_hand: r.quantity_on_hand, allocated: r.quantity_allocated,
          available: r.quantity_available, uom: r.base_uom,
        }))),
      };
    },
  },
  {
    def: {
      type: 'function',
      function: {
        name: 'list_expiring_lots',
        description: 'Lots expiring within N days (negative days_until_expiry = already expired).',
        parameters: {
          type: 'object',
          properties: { days_ahead: { type: 'number', description: 'Look-ahead window in days, default 30.' } },
        },
      },
    },
    run: async (a) => cap(await listExpiring(num(a.days_ahead, 30))),
  },
  {
    def: {
      type: 'function',
      function: {
        name: 'list_lots',
        description: 'List inventory lots, optionally filtered by status.',
        parameters: {
          type: 'object',
          properties: {
            status: { type: 'string', description: 'Optional lot status.', enum: ['quarantine', 'available', 'on_hold', 'consumed', 'rejected', 'expired'] },
          },
        },
      },
    },
    run: async (a) => {
      const lots = await listLots();
      return cap(lots.filter(l => !a.status || l.status === a.status));
    },
  },
  {
    def: {
      type: 'function',
      function: {
        name: 'list_recent_transactions',
        description: 'Recent inventory movements (receipts, transfers, adjustments, consumption), newest first.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Optional part of SKU or item name.' },
            limit: { type: 'number', description: 'Max rows to fetch, default 50.' },
          },
        },
      },
    },
    run: async (a) => {
      const rows = await listTransactions({ limit: Math.min(num(a.limit, 50), 200) });
      return cap(rows.filter(r => matches(r.item_sku, a.query) || matches(r.item_name, a.query)));
    },
  },
  {
    def: {
      type: 'function',
      function: {
        name: 'list_goods_receipts',
        description: 'Goods receipt notes (GRN) — inbound deliveries from suppliers, newest first.',
        parameters: { type: 'object', properties: {} },
      },
    },
    run: async () => cap(await listGoodsReceipts()),
  },
  ...PROCESS_TOOLS,
  ...GATEWAY_TOOLS,
];

/** All tools the agent can call (also used, with fake data, to build fine-tune examples). */
export const AGENT_TOOLS: readonly Tool[] = TOOLS;
export const AGENT_TOOL_NAMES = TOOLS.map(t => t.def.function.name);
export const AGENT_TOOL_COUNT = TOOLS.length;

/**
 * Local models are unreliable at date arithmetic, so every date field in a
 * tool result gets a computed companion: `<field>_days_ago` for past dates,
 * `<field>_days_left` for future ones (whole calendar days, local time).
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;
function dayDiff(iso: string): number {
  // A timestamp ("…T02:46Z") is a moment: count days in local calendar time,
  // or every count is a day short in the evening (UTC is already tomorrow).
  // A plain date ("2026-12-14") is already a calendar day.
  let y: number, m: number, d: number;
  if (iso.length > 10) {
    const t = new Date(iso);
    [y, m, d] = [t.getFullYear(), t.getMonth() + 1, t.getDate()];
  } else {
    [y, m, d] = iso.split('-').map(Number);
  }
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((Date.UTC(y, m - 1, d) - today) / 86_400_000);
}
export function withDayCounts(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withDayCounts);
  if (!v || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    out[k] = withDayCounts(val);
    if (typeof val === 'string' && DATE_RE.test(val) && /(_at|_date|date)$/.test(k)) {
      const diff = dayDiff(val);
      if (diff <= 0) out[`${k}_days_ago`] = -diff;
      else out[`${k}_days_left`] = diff;
    }
  }
  return out;
}

export function systemPrompt(lang: string) {
  const today = new Date().toISOString().slice(0, 10);
  const langName = lang.startsWith('zh') ? 'Simplified Chinese' : lang.startsWith('es') ? 'Mexican Spanish' : 'English';
  // Persona, rules and company knowledge are added by the LLM gateway
  // (scripts/llm-gateway/agent/*.md + private C:\\ERP-Agent), never shipped in
  // the web bundle. This part only carries per-request context and a fallback.
  return [
    'You are the Supply Chain Lead assistant inside the company ERP.',
    `Today is ${today}. Always answer in ${langName}.`,
    'Only state facts that come from tool results or your profile. If you do not know, say so — never guess or invent numbers.',
    'You are read-only for ERP data: you cannot create, change, move or delete anything in the ERP. Only your own memory / SOUL can change, and only when the user explicitly asks.',
  ].join('\n');
}

export type AgentEvent =
  | { type: 'tool_call'; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; name: string; ok: boolean; summary: string };

/**
 * Run one user turn. `history` holds prior user/assistant messages (no system).
 * Returns the final assistant message plus the full message list to keep.
 */
export async function runAgentTurn(
  history: OllamaMessage[],
  lang: string,
  onEvent: (e: AgentEvent) => void,
  signal?: AbortSignal,
  /** Earlier-conversation summary (agentMemory.memoryPrompt), added to the system prompt. */
  memory = '',
  /** agentId: whose SOUL / memory the gateway uses; extraTools: e.g. the agent's own memory tools. */
  opts: { agentId?: number; extraTools?: Tool[] } = {},
): Promise<{ reply: OllamaMessage; messages: OllamaMessage[] }> {
  const system = memory ? `${systemPrompt(lang)}\n\n${memory}` : systemPrompt(lang);
  const messages: OllamaMessage[] = [{ role: 'system', content: system }, ...history];
  const tools = [...TOOLS, ...(opts.extraTools ?? [])];
  const toolDefs = tools.map(t => t.def);

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const msg = await ollamaChat(messages, { tools: toolDefs, signal, agentId: opts.agentId });
    messages.push(msg);
    const calls = msg.tool_calls ?? [];
    if (calls.length === 0) {
      return { reply: msg, messages: messages.slice(1) };
    }
    for (const call of calls) {
      const name = call.function.name;
      const args = call.function.arguments ?? {};
      onEvent({ type: 'tool_call', name, args });
      const tool = tools.find(t => t.def.function.name === name);
      let content: string;
      let ok = true;
      try {
        if (!tool) throw new Error(`Unknown tool: ${name}`);
        const result = await tool.run(args);
        content = JSON.stringify(withDayCounts(result));
      } catch (e) {
        ok = false;
        content = JSON.stringify({ error: e instanceof Error ? e.message : String(e) });
      }
      onEvent({ type: 'tool_result', name, ok, summary: content.length > 160 ? content.slice(0, 160) + '…' : content });
      messages.push({ role: 'tool', tool_name: name, content });
    }
  }
  const reply: OllamaMessage = { role: 'assistant', content: '(Stopped: too many tool calls in one turn.)' };
  messages.push(reply);
  return { reply, messages: messages.slice(1) };
}
