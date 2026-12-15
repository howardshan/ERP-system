// Purchasing data in the ERP database (migration M-176): materials (MRP), PO lines,
// vendors, vendor links, and general tables imported from spreadsheets.
// Reads and writes go through the user's own session — row level security
// (supply_chain · purchasing · view / edit / import) decides. No deletes exist.
// Importing runs on the model host (LLM gateway), see scripts/llm-gateway/importer.mjs.

import { supabase } from '../lib/supabase';
import { authHeaders, errorOf, getOllamaConfig } from './ollamaApi';
import { materialPlan, tableList, pickTable, tableRows, MAX_TABLE_ROWS } from './agentPlan';

// ── Types ────────────────────────────────────────────────────────────────────
export interface MrpItem {
  id: number;
  item_code: string;
  description: string | null;
  uom: string | null;
  last_month_usage: number | null;
  avg_3_month_usage: number | null;
  current_inv: number | null;
  incoming_po_recorded: number | null;
  moh_recorded: number | null;
  notes: string | null;
  source: 'manual' | 'import';
  created_at: string;
  updated_at: string;
}
export interface MrpItemStatus extends MrpItem {
  incoming_po: number;
  incoming_source: 'po_log' | 'recorded' | 'none';
  months_of_stock: number | null;
  months_with_incoming: number | null;
}
export interface MrpVendor {
  id: number;
  name: string;
  contact_email: string | null;
  contact_phone: string | null;
  notes: string | null;
  source: 'manual' | 'import';
  updated_at: string;
}
export interface MrpItemVendor {
  id: number;
  item_code: string | null;
  ingredient: string | null;
  vendor_name: string;
  lead_time: string | null;
  moq: string | null;
  is_primary: boolean;
  notes: string | null;
  updated_at: string;
}
export interface MrpPoLine {
  id: number;
  po_no: string;
  item_code: string;
  line_no: number;
  order_date: string | null;
  description: string | null;
  vendor_name: string | null;
  ord_qty: number | null;
  unit_price: number | null;
  total: number | null;
  delivery_date: string | null;
  del_qty: number | null;
  status: string | null;
  notes: string | null;
  updated_at: string;
  /** Expected arrival, filled in by purchasing (M-177). Absent before M-177 is applied. */
  eta?: string | null;
  remaining: number;
  open: boolean;
}
export interface DatasetColumn { key: string; label: string }
export interface Dataset {
  id: number;
  title: string;
  source_file: string | null;
  source_sheet: string | null;
  columns: DatasetColumn[];
  header_row: number | null;
  imported_row_count: number | null;
  is_current: boolean;
  notes: string | null;
  created_at: string;
}
export interface DatasetRow { id: number; dataset_id: number; row_no: number | null; data: Record<string, unknown>; updated_at: string }

const PAGE = 1000;

/** Fetch every row of a query (PostgREST returns at most 1000 per request). */
async function fetchAll<T>(make: () => { range: (a: number, b: number) => PromiseLike<{ data: unknown; error: { message: string } | null }> }): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make().range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

const num = (v: unknown) => (v == null ? null : Number(v));
const isOpen = (l: { ord_qty: number | null; del_qty: number | null; status: string | null }) =>
  (l.ord_qty ?? 0) - (l.del_qty ?? 0) > 0 && !/^\s*(received|closed|cancel)/i.test(l.status ?? '');

// ── Materials ────────────────────────────────────────────────────────────────
export async function listItemStatus(): Promise<MrpItemStatus[]> {
  const rows = await fetchAll<MrpItemStatus>(() => supabase.from('mrp_item_status').select('*').order('item_code'));
  return rows.map(r => ({
    ...r,
    last_month_usage: num(r.last_month_usage), avg_3_month_usage: num(r.avg_3_month_usage), current_inv: num(r.current_inv),
    incoming_po_recorded: num(r.incoming_po_recorded), moh_recorded: num(r.moh_recorded), incoming_po: Number(r.incoming_po ?? 0),
    months_of_stock: num(r.months_of_stock), months_with_incoming: num(r.months_with_incoming),
  }));
}

export type MrpItemInput = Partial<Omit<MrpItem, 'id' | 'source' | 'created_at' | 'updated_at'>> & { item_code?: string };

export async function saveItem(id: number | null, values: MrpItemInput): Promise<void> {
  const { error } = id == null
    ? await supabase.from('mrp_item').insert({ ...values, source: 'manual' })
    : await supabase.from('mrp_item').update(values).eq('id', id);
  if (error) throw new Error(error.message);
}

// ── PO lines ─────────────────────────────────────────────────────────────────
export async function listPoLines(): Promise<MrpPoLine[]> {
  const rows = await fetchAll<MrpPoLine>(() => supabase.from('mrp_po_line').select('*').order('order_date', { ascending: false, nullsFirst: false }).order('po_no'));
  return rows.map(r => {
    const l = { ...r, ord_qty: num(r.ord_qty), del_qty: num(r.del_qty), unit_price: num(r.unit_price), total: num(r.total) };
    return { ...l, remaining: Math.max((l.ord_qty ?? 0) - (l.del_qty ?? 0), 0), open: isOpen(l) };
  });
}

export type MrpPoLineInput = Partial<Omit<MrpPoLine, 'id' | 'updated_at' | 'remaining' | 'open'>>;

export async function savePoLine(id: number | null, values: MrpPoLineInput): Promise<void> {
  const { error } = id == null
    ? await supabase.from('mrp_po_line').insert({ ...values, source: 'manual' })
    : await supabase.from('mrp_po_line').update(values).eq('id', id);
  if (error) throw new Error(error.message);
}

// ── Planning (M-177): arrivals, usage history, open orders × BOM ─────────────
export interface OpenPoLine {
  po_no: string; item_code: string; order_date: string | null; vendor_name: string | null;
  remaining: number; eta: string | null; delivery_date: string | null;
}
export interface UsageMonth { item_code: string; year: number; month: number; qty_used: number }
export interface UsageMeta {
  source_sheet: string | null; imported_at: string; imported_row_count: number | null;
  row_count: number; data_from: string | null; data_through: string | null;
}
export interface OrderRequirement {
  item_code: string; open_orders: number; qty_open: number; qty_overdue: number;
  qty_next_7: number; qty_next_14: number; qty_next_21: number; qty_no_date: number; earliest_promise: string | null;
}
export interface OrderMeta {
  so_source_sheet: string | null; so_imported_at: string | null; so_open_lines: number; so_open_orders: number;
  so_latest_order_date: string | null; so_latest_promise_date: string | null; bom_source_sheet: string | null;
}
export interface PlanData {
  /** false until migration M-177 is applied (the views do not exist yet). */
  ready: boolean;
  openLines: OpenPoLine[];
  usage: UsageMonth[];
  usageMeta: UsageMeta | null;
  requirements: OrderRequirement[];
  orderMeta: OrderMeta | null;
}

const n0 = (v: unknown) => (v == null ? 0 : Number(v));

export async function getPlanData(): Promise<PlanData> {
  const base = 'po_no, item_code, order_date, vendor_name, remaining, delivery_date';
  const [withEta, usage, usageMeta, req, orderMeta] = await Promise.all([
    supabase.from('mrp_po_open').select(`${base}, eta`).limit(1),
    fetchAll<UsageMonth>(() => supabase.from('mrp_usage_monthly').select('item_code, year, month, qty_used').order('item_code')).catch(() => null),
    supabase.from('mrp_usage_meta').select('*').maybeSingle(),
    fetchAll<OrderRequirement>(() => supabase.from('mrp_order_requirement').select('*').order('item_code')).catch(() => null),
    supabase.from('mrp_order_meta').select('*').maybeSingle(),
  ]);
  const ready = !withEta.error && usage != null && req != null && !usageMeta.error && !orderMeta.error;
  const lines = await fetchAll<OpenPoLine>(() => supabase.from('mrp_po_open').select(withEta.error ? base : `${base}, eta`).order('item_code'));
  return {
    ready,
    openLines: lines.map(l => ({ ...l, remaining: n0(l.remaining), eta: l.eta ?? null })),
    usage: (usage ?? []).map(u => ({ ...u, qty_used: n0(u.qty_used) })),
    usageMeta: ready ? (usageMeta.data as UsageMeta | null) : null,
    requirements: (req ?? []).map(x => ({
      ...x, open_orders: n0(x.open_orders), qty_open: n0(x.qty_open), qty_overdue: n0(x.qty_overdue), qty_next_7: n0(x.qty_next_7),
      qty_next_14: n0(x.qty_next_14), qty_next_21: n0(x.qty_next_21), qty_no_date: n0(x.qty_no_date),
    })),
    orderMeta: ready ? (orderMeta.data as OrderMeta | null) : null,
  };
}

// ── Vendors ──────────────────────────────────────────────────────────────────
export async function listVendors(): Promise<MrpVendor[]> {
  return fetchAll<MrpVendor>(() => supabase.from('mrp_vendor').select('*').order('name'));
}
export async function saveVendor(id: number | null, values: Partial<Omit<MrpVendor, 'id' | 'source' | 'updated_at'>>): Promise<void> {
  const { error } = id == null
    ? await supabase.from('mrp_vendor').insert({ ...values, source: 'manual' })
    : await supabase.from('mrp_vendor').update(values).eq('id', id);
  if (error) throw new Error(error.message);
}
export async function listItemVendors(): Promise<MrpItemVendor[]> {
  return fetchAll<MrpItemVendor>(() => supabase.from('mrp_item_vendor').select('*').order('item_code', { nullsFirst: false }).order('vendor_name'));
}
export async function saveItemVendor(id: number | null, values: Partial<Omit<MrpItemVendor, 'id' | 'updated_at'>>): Promise<void> {
  const { error } = id == null
    ? await supabase.from('mrp_item_vendor').insert({ ...values, source: 'manual' })
    : await supabase.from('mrp_item_vendor').update(values).eq('id', id);
  if (error) throw new Error(error.message);
}

// ── General tables ───────────────────────────────────────────────────────────
export async function listDatasets(): Promise<Dataset[]> {
  return fetchAll<Dataset>(() => supabase.from('sc_dataset').select('*').order('is_current', { ascending: false }).order('title').order('id', { ascending: false }));
}
export async function createDataset(title: string, labels: string[]): Promise<Dataset> {
  const columns = labels.map((label, i) => ({ key: `c${i + 1}`, label }));
  const { data, error } = await supabase.from('sc_dataset').insert({ title, columns }).select('*').single();
  if (error) throw new Error(error.message);
  return data as Dataset;
}
/** Add a column to a table (existing rows simply have no value for it). */
export async function addDatasetColumn(ds: Dataset, label: string): Promise<Dataset> {
  const used = new Set(ds.columns.map(c => c.key));
  let n = ds.columns.length + 1;
  while (used.has(`c${n}`)) n++;
  const columns = [...ds.columns, { key: `c${n}`, label }];
  const { data, error } = await supabase.from('sc_dataset').update({ columns }).eq('id', ds.id).select('*').single();
  if (error) throw new Error(error.message);
  return data as Dataset;
}

const safeSearch = (q: string) => q.replace(/[,()*\\%:"']/g, ' ').trim();

export async function listDatasetRows(ds: Dataset, opts: { q?: string; page?: number; pageSize?: number } = {}): Promise<{ rows: DatasetRow[]; total: number }> {
  const size = opts.pageSize ?? 100;
  const from = (opts.page ?? 0) * size;
  let query = supabase.from('sc_dataset_row').select('*', { count: 'exact' }).eq('dataset_id', ds.id);
  const q = safeSearch(opts.q ?? '');
  if (q && ds.columns.length) query = query.or(ds.columns.map(c => `data->>${c.key}.ilike.*${q}*`).join(','));
  const { data, error, count } = await query.order('row_no', { ascending: true, nullsFirst: false }).order('id').range(from, from + size - 1);
  if (error) throw new Error(error.message);
  return { rows: (data ?? []) as DatasetRow[], total: count ?? 0 };
}
/** The full MRP sheet as imported (every column), latest current version, keyed by item code. */
export interface MrpSheet {
  dataset: Dataset;
  columns: { key: string; label: string }[];
  itemKey: string;
  byItem: Map<string, Record<string, unknown>>;
}
const cleanLabel = (l: string) => l.replace(/\s+/g, ' ').trim();
export async function getMrpSheet(): Promise<MrpSheet | null> {
  const { data, error } = await supabase.from('sc_dataset').select('*').eq('is_current', true).order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  const ds = ((data ?? []) as Dataset[]).find(d => {
    const labels = d.columns.map(c => cleanLabel(c.label).toLowerCase());
    return labels.some(l => /^item\s*#?$/.test(l)) && labels.includes('current inv');
  });
  if (!ds) return null;
  const itemKey = ds.columns.find(c => /^item\s*#?$/i.test(cleanLabel(c.label)))!.key;
  const rows = await fetchAll<DatasetRow>(() => supabase.from('sc_dataset_row').select('*').eq('dataset_id', ds.id).order('row_no'));
  const byItem = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const code = String(r.data[itemKey] ?? '').trim().toUpperCase();
    if (code && !byItem.has(code)) byItem.set(code, r.data);
  }
  return { dataset: ds, columns: ds.columns.map(c => ({ key: c.key, label: cleanLabel(c.label) })), itemKey, byItem };
}

export async function saveDatasetRow(ds: Dataset, id: number | null, data: Record<string, unknown>): Promise<void> {
  const { error } = id == null
    ? await supabase.from('sc_dataset_row').insert({ dataset_id: ds.id, data })
    : await supabase.from('sc_dataset_row').update({ data }).eq('id', id);
  if (error) throw new Error(error.message);
}

// ── Import (model host) ──────────────────────────────────────────────────────
export interface ImportFile { id: string; name: string; size: number; uploaded_at: string; uploaded_by: string }
export interface ImportResult {
  file: string;
  mode: 'add' | 'overwrite';
  found: { mrp: string | null; po: string | null; vendor: string | null };
  tables: Record<'mrp_vendor' | 'mrp_item' | 'mrp_item_vendor' | 'mrp_po_line', { in_file: number; written: number }>;
  datasets: { id: number; sheet: string; rows: number; columns: number; replaces_versions: number; truncated: boolean }[];
}
const gateway = () => getOllamaConfig().gatewayUrl.replace(/\/+$/, '');

export async function listImportFiles(): Promise<{ files: ImportFile[]; mrp_file: { set: boolean; name?: string } }> {
  const res = await fetch(`${gateway()}/import/files`, { headers: await authHeaders(), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw await errorOf(res);
  return res.json();
}
export async function runImport(file: string, mode: 'add' | 'overwrite'): Promise<ImportResult> {
  const res = await fetch(`${gateway()}/import?file=${encodeURIComponent(file)}&mode=${mode}`, { method: 'POST', headers: await authHeaders(), signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok) throw await errorOf(res);
  return res.json();
}

// ── For the AI agent (same result shapes as before; data from the database) ──
const MAX_ROWS = 40;
const cap = <T,>(rows: T[], max = MAX_ROWS) => ({ total: rows.length, returned: Math.min(rows.length, max), rows: rows.slice(0, max) });
const has = (q: string, ...vals: (string | null | undefined)[]) => !q || vals.some(v => (v ?? '').toLowerCase().includes(q.toLowerCase()));
const r2 = (x: number | null) => (x == null ? null : Math.round(x * 100) / 100);

export interface LowStockRow {
  item: string;
  description: string;
  last_month_usage: number | null;
  avg_3_month_usage: number | null;
  current_inv: number | null;
  incoming_po: number | null;
  months_of_stock: number | null;
  months_with_incoming: number | null;
  vendors: { vendor: string; lead_time: string | null; moq: string | null }[];
}
export interface LowStock { as_of: string; source: string; threshold_months: number; total: number; returned: number; rows: LowStockRow[]; error?: string }

function toRow(i: MrpItemStatus, links: MrpItemVendor[]): LowStockRow {
  const desc = (i.description ?? '').toLowerCase();
  const vs = links
    .filter(v => (v.item_code && v.item_code.toLowerCase() === i.item_code.toLowerCase()) || (!v.item_code && desc && (v.ingredient ?? '').toLowerCase() === desc))
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
    .slice(0, 5)
    .map(v => ({ vendor: v.vendor_name, lead_time: v.lead_time, moq: v.moq }));
  return {
    item: i.item_code, description: i.description ?? '', last_month_usage: r2(i.last_month_usage), avg_3_month_usage: r2(i.avg_3_month_usage),
    current_inv: r2(i.current_inv), incoming_po: r2(i.incoming_po), months_of_stock: i.months_of_stock, months_with_incoming: i.months_with_incoming, vendors: vs,
  };
}
const latest = (rows: { updated_at: string }[]) => rows.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), '') || new Date(0).toISOString();

export async function getLowStock(months: number, limit = MAX_ROWS): Promise<LowStock> {
  const m = Number.isFinite(months) && months > 0 ? Math.min(months, 12) : 2;
  const [items, links] = await Promise.all([listItemStatus(), listItemVendors()]);
  const rows = items
    .filter(i => (i.avg_3_month_usage ?? 0) > 0 && i.months_with_incoming != null && i.months_with_incoming < m)
    .sort((a, b) => (a.months_with_incoming ?? 0) - (b.months_with_incoming ?? 0))
    .map(i => toRow(i, links));
  return { as_of: latest(items), source: 'ERP purchasing data', threshold_months: m, ...cap(rows, limit) };
}

/** The agent's purchasing tools (mrp_item_status / mrp_low_stock / open_purchase_orders / vendor_info). */
export async function mrpQuery(kind: 'items' | 'low-stock' | 'open-pos' | 'vendors', params: { q?: string; months?: number } = {}): Promise<unknown> {
  const q = (params.q ?? '').trim();
  if (kind === 'low-stock') return getLowStock(params.months ?? 2);
  if (kind === 'items') {
    const [items, links] = await Promise.all([listItemStatus(), listItemVendors()]);
    return { as_of: latest(items), source: 'ERP purchasing data', ...cap(items.filter(i => has(q, i.item_code, i.description)).map(i => toRow(i, links))) };
  }
  if (kind === 'open-pos') {
    const lines = await listPoLines();
    const open = lines.filter(l => l.open && has(q, l.item_code, l.description, l.vendor_name, l.po_no)).map(l => ({
      order_date: l.order_date, item: l.item_code, description: l.description ?? '', vendor: l.vendor_name ?? '', po: l.po_no, ord_qty: l.ord_qty,
      unit_price: l.unit_price, delivery_date: l.delivery_date, del_qty: l.del_qty, status: l.status, remaining: l.remaining,
    }));
    return { as_of: latest(lines), source: 'ERP purchasing data (PO lines)', ...cap(open) };
  }
  const links = await listItemVendors();
  // Vendor contact details live in mrp_vendor and are never given to the agent.
  return {
    as_of: latest(links), source: 'ERP purchasing data (vendor links)',
    ...cap(links.filter(v => has(q, v.item_code, v.ingredient, v.vendor_name)).map(v => ({ item: v.item_code, ingredient: v.ingredient, vendor: v.vendor_name, lead_time: v.lead_time, moq: v.moq }))),
  };
}

// ── For the AI agent: planning figures and imported tables (BR-SC-21) ─────────
// Loaded with the user's own session; the shaping is pure (agentPlan.ts).

let planCache: { at: number; data: Promise<Parameters<typeof materialPlan>[0]> } | null = null;
const PLAN_CACHE_MS = 2 * 60_000;

async function loadPlanInput(): Promise<Parameters<typeof materialPlan>[0]> {
  const [items, links, plan, sheet] = await Promise.all([listItemStatus(), listItemVendors(), getPlanData(), getMrpSheet().catch(() => null)]);
  const leadCol = sheet?.columns.find(c => /^lead time/i.test(c.label));
  const sheetLeadMonths = new Map<string, number>();
  if (sheet && leadCol) for (const [code, row] of sheet.byItem) { const v = Number(row[leadCol.key]); if (Number.isFinite(v) && v > 0) sheetLeadMonths.set(code, v); }
  return { items, links, plan, sheetLeadMonths };
}

/** The agent's material_plan tool. Data is reused for 2 minutes (one question often calls it several times). */
export async function agentMaterialPlan(query: string): Promise<unknown> {
  if (!planCache || Date.now() - planCache.at > PLAN_CACHE_MS) {
    planCache = { at: Date.now(), data: loadPlanInput() };
    planCache.data.catch(() => { planCache = null; });
  }
  return materialPlan(await planCache.data, query);
}

export async function agentListTables(): Promise<unknown> {
  return tableList(await listDatasets());
}

export async function agentQueryTable(table: unknown, search: string, offset: number, limit: number): Promise<unknown> {
  const picked = pickTable(await listDatasets(), table);
  if (!('table' in picked)) return picked;
  const size = Math.max(1, Math.min(limit || MAX_TABLE_ROWS, MAX_TABLE_ROWS));
  const from = Math.max(0, Math.floor(offset || 0));
  let query = supabase.from('sc_dataset_row').select('*', { count: 'exact' }).eq('dataset_id', picked.table.id);
  const q = safeSearch(search);
  if (q && picked.table.columns.length) query = query.or(picked.table.columns.map(c => `data->>${c.key}.ilike.*${q}*`).join(','));
  const { data, error, count } = await query.order('row_no', { ascending: true, nullsFirst: false }).order('id').range(from, from + size - 1);
  if (error) throw new Error(error.message);
  return tableRows(picked.table, (data ?? []) as DatasetRow[], count ?? 0, q, from);
}
