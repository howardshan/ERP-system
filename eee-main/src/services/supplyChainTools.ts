// Read-only agent tools for the rest of the supply chain: QC (drying, testing,
// release), packaging (released stock, FIFO queue) and production (work
// orders, daily report). Every tool calls an existing ERP read function with
// the signed-in user's session, so RLS still applies. No tool writes anything.
//
// Results are trimmed to the fields a planner needs and capped at MAX_ROWS, so
// a local model's context stays small. Numbers the model is bad at (day
// counts, aging tier, totals) are computed here, not left to the model.

import {
  dashboardSummary, productionPipelineSummary, dashboardWorkOrderPipeline,
  getRecentFailedInspections, getRecentPassedInspections, dashboardDryingExitForecast,
  findSubLotByCode, subLotFullHistory, analysisMetrics, listProducts as listQcProducts,
  type SubLot,
} from './qcApi';
import { getInventorySummary, getAvailableCarts, getSkusWithStock } from './pkgApi';
import { listWorkOrders, type WorkOrderStatus } from './productionWorkOrderApi';
import { listDailyReports, type Shift } from './productionRunApi';
import type { OllamaToolDef } from './ollamaApi';
import { searchDocuments } from './agentGatewayApi';
import { mrpQuery, agentMaterialPlan, agentListTables, agentQueryTable } from './purchasingApi';

export const MAX_ROWS = 40;

export interface Tool {
  def: OllamaToolDef;
  run: (args: Record<string, unknown>) => Promise<unknown>;
}

export function matches(text: string | null | undefined, q?: unknown): boolean {
  if (!q || typeof q !== 'string' || !q.trim()) return true;
  return (text ?? '').toLowerCase().includes(q.trim().toLowerCase());
}

export function cap<T>(rows: T[]) {
  return { total: rows.length, returned: Math.min(rows.length, MAX_ROWS), rows: rows.slice(0, MAX_ROWS) };
}

export const num = (v: unknown, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const isoDate = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

/** Packaging aging tier (BR-P3): <10 green, 10–14 yellow, ≥15 red. */
export const agingTier = (days: number) => (days >= 15 ? 'red' : days >= 10 ? 'yellow' : 'green');

type Prop = { type: string; description: string; enum?: string[] };
const def = (name: string, description: string, properties: Record<string, Prop> = {}): OllamaToolDef => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties } },
});

const slimCart = (s: SubLot) => ({
  cart: s.sub_lot_code, status: s.status, sku: s.sku_code ?? null, work_order: s.work_order_barcode ?? null,
  dryer: s.dryer_number, in_time: s.in_time, out_time: s.out_time, expected_finish_at: s.expected_finish_at,
});

/** Resolve a free-text product (code or name) to QC SKU ids. */
async function resolveQcSku(q: string) {
  const all = await listQcProducts();
  const exact = all.filter(p => p.code.toLowerCase() === q.toLowerCase());
  return (exact.length ? exact : all.filter(p => matches(p.code, q) || matches(p.name, q)))
    .map(p => ({ id: p.id, code: p.code, name: p.name }));
}

export const PROCESS_TOOLS: Tool[] = [
  // ── QC ─────────────────────────────────────────────────────────────────────
  {
    def: def('qc_today_overview',
      'QC status right now: carts waiting for test, carts on hold, today\'s passed / failed counts and pass rate, with the waiting / hold / failed carts listed.'),
    run: async () => {
      const s = await dashboardSummary();
      return {
        waiting_for_test: s.pending_count, longest_wait_minutes: s.longest_wait_minutes,
        on_hold: s.hold_count, passed_today: s.today_passed, failed_today: s.today_failed, pass_rate_today: s.pass_rate,
        waiting_carts: cap(s.pending_items.map(slimCart)),
        hold_carts: cap(s.holds.map(slimCart)),
        failed_today_carts: cap(s.today_failed_items.map(i => ({
          cart: i.sub_lot_code, product: i.sku_name, aw: i.aw, submitted_at: i.submitted_at, status: i.status, fail_reason: i.fail_reason,
        }))),
      };
    },
  },
  {
    def: def('pipeline_by_product',
      'How many carts of each product are at each stage: production → dry room → testing → released (waiting for packing) → packed. Use for "where is product X" or overall WIP.',
      { query: { type: 'string', description: 'Optional part of product code or name.' } }),
    run: async (a) => {
      const rows = (await productionPipelineSummary())
        .filter(r => matches(r.sku_code, a.query) || matches(r.sku_name, a.query))
        .sort((x, y) => y.total - x.total);
      return cap(rows.map(r => ({
        product_code: r.sku_code, product: r.sku_name, in_production: r.production_count, in_dry_room: r.dry_room_count,
        in_testing: r.testing_count, released_waiting_packing: r.released_count, packed: r.packaged_count, total: r.total,
      })));
    },
  },
  {
    def: def('pipeline_by_work_order',
      'Cart counts per work order and stage (dry room, waiting test, sampled, passed waiting release, retest/hold, released, dispatched).',
      {
        query: { type: 'string', description: 'Optional part of a work order number, product code or product name.' },
      }),
    run: async (a) => {
      const rows = (await dashboardWorkOrderPipeline()).flatMap(g => g.work_orders
        .filter(w => matches(w.work_order_no, a.query) || matches(g.sku_code, a.query) || matches(g.sku_name, a.query))
        .map(w => ({ product_code: g.sku_code, product: g.sku_name, ...w })));
      return cap(rows);
    },
  },
  {
    def: def('qc_recent_results',
      'Recent test results (one row per tested sample / sampling group). For fails, outcome tells whether it was later retest_passed, disposed, or is still open.',
      {
        result: { type: 'string', enum: ['fail', 'pass'], description: 'Which results to list. Default fail.' },
        days: { type: 'number', description: 'Look-back window in days, default 2, max 14.' },
        query: { type: 'string', description: 'Optional part of product name or work order.' },
        open_only: { type: 'boolean', description: 'For fails: true = only fails not yet handled (outcome open). Use for "unhandled / still open" questions.' },
      }),
    run: async (a) => {
      const days = Math.min(num(a.days, 2), 14);
      const items = a.result === 'pass' ? await getRecentPassedInspections(days) : await getRecentFailedInspections(days);
      const rows = items
        .filter(i => matches(i.sku_name, a.query) || matches(i.work_order_barcode, a.query))
        .filter(i => a.result === 'pass' || !(a.open_only === true || a.open_only === 'true') || i.outcome === 'open')
        .map(i => ({
          submitted_at: i.submitted_at, product: i.sku_name, work_order: i.work_order_barcode, lot: i.lot_number,
          tested_cart: i.champion_code, aw: i.aw, outcome: i.outcome ?? null, carts_in_group: i.group_members.length,
        }));
      const open = rows.filter(r => r.outcome === 'open').length;
      return { days, result: a.result === 'pass' ? 'pass' : 'fail', ...(a.result === 'pass' ? {} : { still_open: open }), ...cap(rows) };
    },
  },
  {
    def: def('drying_exit_forecast',
      'How many carts will come out of the dry rooms on each of the next N days (plus overdue). Use for planning sampling and packing workload.',
      { days: { type: 'number', description: 'Days ahead, default 7, max 14.' } }),
    run: async (a) => (await dashboardDryingExitForecast(Math.min(num(a.days, 7), 14)))
      .map(b => ({ group: b.grp, date: b.bucket_date, days_from_today: b.days_from_today, carts: b.cart_count })),
  },
  {
    def: def('cart_history',
      'Full trace of one cart by its cart code (the cart sticker barcode, e.g. WO123-004): dry room stays, samples, test results, dispositions. Use for "where is this cart" or disputes.',
      { cart_code: { type: 'string', description: 'Exact cart code from the sticker.' } }),
    run: async (a) => {
      const code = str(a.cart_code);
      if (!code) return { error: 'cart_code is required' };
      const cart = await findSubLotByCode(code);
      if (!cart) return { found: false, cart_code: code };
      const h = await subLotFullHistory(cart.id);
      return {
        found: true,
        cart: slimCart(h.sub_lot),
        dry_room_stays: h.spot_history.slice(0, MAX_ROWS).map(s => ({ dryer: s.dryer_number, started_at: s.started_at, ended_at: s.ended_at, minutes: s.duration_minutes, end_reason: s.end_reason })),
        samples: h.samples.slice(0, MAX_ROWS).map(s => ({ sample_id: s.sample_id, taken_at: s.taken_at, status: s.status, aw: s.aw, result: s.result })),
        inspections: h.inspections.slice(0, MAX_ROWS).map(i => ({ submitted_at: i.submitted_at, result: i.result, aw: i.aw, remark: i.remark })),
        dispositions: h.dispositions.slice(0, MAX_ROWS).map(d => ({ created_at: d.created_at, type: d.type, remark: d.remark })),
        room_temp_sessions: h.room_temp_sessions.slice(0, MAX_ROWS).map(r => ({ started_at: r.started_at, ended_at: r.ended_at, minutes: r.duration_minutes })),
      };
    },
  },
  {
    def: def('qc_quality_metrics',
      'Quality statistics for a period: first-test pass rate, retest / redry / room-temp recovery and pass rates, scrap count, average drying minutes. Optional filter by product and dry room.',
      {
        from_date: { type: 'string', description: 'Start date YYYY-MM-DD (inclusive). Default: 7 days ago.' },
        to_date: { type: 'string', description: 'End date YYYY-MM-DD (inclusive). Default: today.' },
        product: { type: 'string', description: 'Optional product code or name.' },
        dryer_number: { type: 'number', description: 'Optional dry room number.' },
      }),
    run: async (a) => {
      const today = new Date();
      const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const from = isoDate(a.from_date) ?? ymd(new Date(today.getTime() - 7 * 86_400_000));
      const to = isoDate(a.to_date) ?? ymd(today);
      let sku: { id: string; code: string; name: string } | undefined;
      const q = str(a.product);
      if (q) {
        const found = await resolveQcSku(q);
        if (found.length === 0) return { error: `No product matches "${q}".` };
        if (found.length > 1) return { ambiguous: true, message: 'Several products match; ask the user which one.', candidates: found.slice(0, 15).map(f => ({ code: f.code, name: f.name })) };
        sku = found[0];
      }
      const dryer = Number(a.dryer_number);
      const m = await analysisMetrics({ from_date: from, to_date: to, sku_id: sku?.id ?? null, dryer_number: Number.isFinite(dryer) && dryer > 0 ? dryer : null });
      return { period: { from, to }, product: sku ? { code: sku.code, name: sku.name } : 'all', dryer: Number.isFinite(dryer) && dryer > 0 ? dryer : 'all', metrics: m };
    },
  },

  // ── Packaging ──────────────────────────────────────────────────────────────
  {
    def: def('packaging_inventory',
      'Released (QC-passed) carts waiting for packing, per product, split by aging: green <10 days, yellow 10–14 days, red ≥15 days since release.',
      { query: { type: 'string', description: 'Optional part of product code or name.' } }),
    run: async (a) => {
      const rows = (await getInventorySummary())
        .filter(r => matches(r.sku_code, a.query) || matches(r.sku_name, a.query))
        .sort((x, y) => y.red - x.red || y.yellow - x.yellow || y.total - x.total);
      const sum = (k: 'total' | 'green' | 'yellow' | 'red') => rows.reduce((n, r) => n + Number(r[k] || 0), 0);
      return {
        totals: { carts: sum('total'), green: sum('green'), yellow: sum('yellow'), red: sum('red') },
        ...cap(rows.map(r => ({ product_code: r.sku_code, product: r.sku_name, carts: r.total, green: r.green, yellow: r.yellow, red: r.red }))),
      };
    },
  },
  {
    def: def('packaging_queue',
      'Released carts available to pack, in FIFO order (oldest release first), with days in stock and aging tier. Use for "what should we pack / ship first".',
      { product: { type: 'string', description: 'Optional product code or name; empty = all products.' } }),
    run: async (a) => {
      const q = str(a.product);
      let skuId: string | undefined;
      if (q) {
        const skus = (await getSkusWithStock()).filter(s => matches(s.sku_code, q) || matches(s.sku_name, q));
        if (skus.length === 0) return { total: 0, message: `No released stock for "${q}".` };
        if (skus.length > 1) return { ambiguous: true, message: 'Several products match; ask the user which one.', candidates: skus.slice(0, 15).map(s => ({ code: s.sku_code, name: s.sku_name, carts: s.cart_count })) };
        skuId = skus[0].sku_id;
      }
      const carts = (await getAvailableCarts(skuId))
        .sort((x, y) => (x.released_at < y.released_at ? -1 : x.released_at > y.released_at ? 1 : 0));
      return cap(carts.map(c => ({
        cart: c.sub_lot_code, product_code: c.sku_code, product: c.sku_name, work_order: c.work_order_barcode,
        released_at: c.released_at, days_in_stock: c.days_in_stock, aging: agingTier(Number(c.days_in_stock)),
        packaging: c.packaging_sku ?? null,
      })));
    },
  },

  // ── Production ─────────────────────────────────────────────────────────────
  {
    def: def('production_work_orders',
      'Production work orders with product, machine, planned quantity, planned date and status. Default: open and in-progress only.',
      {
        status: { type: 'string', enum: ['active', 'open', 'in_progress', 'closed', 'cancelled', 'all'], description: 'Default active (= open + in_progress).' },
        query: { type: 'string', description: 'Optional part of work order number, item number or description.' },
      }),
    run: async (a) => {
      const map: Record<string, WorkOrderStatus[]> = {
        active: ['open', 'in_progress'], open: ['open'], in_progress: ['in_progress'],
        closed: ['closed'], cancelled: ['cancelled'], all: [],
      };
      const rows = await listWorkOrders(map[String(a.status ?? 'active')] ?? map.active);
      return cap(rows
        .filter(w => matches(w.work_order_no, a.query) || matches(w.item_number, a.query) || matches(w.description, a.query))
        .map(w => ({ work_order: w.work_order_no, item: w.item_number, description: w.description, machine: w.machine_code, planned_qty: w.planned_qty, planned_date: w.planned_date, status: w.status })));
    },
  },
  {
    def: def('production_daily_report',
      'Forming production for one date (and optionally one shift): output, hours, downtime and reason, good lbs, by machine and work order, with shift totals.',
      {
        date: { type: 'string', description: 'Report date YYYY-MM-DD. Required.' },
        shift: { type: 'string', enum: ['1st', '2nd', '3rd'], description: 'Optional shift; empty = all three.' },
      }),
    run: async (a) => {
      const date = isoDate(a.date);
      if (!date) return { error: 'date (YYYY-MM-DD) is required' };
      const shifts: Shift[] = a.shift === '1st' || a.shift === '2nd' || a.shift === '3rd' ? [a.shift] : ['1st', '2nd', '3rd'];
      const rows = (await Promise.all(shifts.map(s => listDailyReports(date, s)))).flat();
      const totals: Record<string, { rows: number; output: number; work_hours: number; down_hours: number; good_lbs: number }> = {};
      for (const r of rows) {
        const t = totals[r.shift] ??= { rows: 0, output: 0, work_hours: 0, down_hours: 0, good_lbs: 0 };
        t.rows++; t.output += Number(r.output_qty || 0); t.work_hours += Number(r.work_hours || 0);
        t.down_hours += Number(r.down_hours || 0); t.good_lbs += Number(r.lbs_good_produced || 0);
      }
      return {
        date, shift_totals: totals,
        ...cap(rows.map(r => ({
          shift: r.shift, machine: r.machine_code, work_order: r.work_order_no ?? r.work_order, item: r.item_number,
          output: r.output_qty, work_hours: r.work_hours, down_hours: r.down_hours, downtime_reason: r.downtime_reason,
          good_lbs: r.lbs_good_produced, carts: r.cart_from != null ? `${r.cart_from}-${r.cart_to ?? r.cart_from}` : null,
        }))),
      };
    },
  },
];

// ── Purchasing (ERP purchasing data, M-176) and documents (model host) ──────
// Purchasing data was imported from the MRP workbook and is maintained in the ERP;
// results carry `as_of` (the last change to that data).
export const GATEWAY_TOOLS: Tool[] = [
  {
    def: def('mrp_item_status',
      'Purchasing MRP for raw materials, from the ERP purchasing data: last month usage, 3-month average usage, current inventory, incoming PO quantity, months of stock (computed), and vendors with lead time and MOQ. Use for "how much X do we use / have / is it enough / who supplies X".',
      { query: { type: 'string', description: 'Part of the item number or description. Empty = all items.' } }),
    run: async (a) => mrpQuery('items', { q: str(a.query) }),
  },
  {
    def: def('mrp_low_stock',
      'Raw materials whose current inventory plus incoming POs covers fewer than N months of average use (ERP purchasing data), lowest first, with vendor lead time and MOQ. Use for "what do we need to order / what is running low".',
      { months: { type: 'number', description: 'Coverage threshold in months, default 2.' } }),
    run: async (a) => mrpQuery('low-stock', { months: num(a.months, 2) }),
  },
  {
    def: def('open_purchase_orders',
      'Purchase order lines not fully received yet (ERP purchasing data): PO number, item, vendor, order date, ordered / delivered / remaining quantity, unit price, status.',
      { query: { type: 'string', description: 'Optional part of item, description, vendor or PO number.' } }),
    run: async (a) => mrpQuery('open-pos', { q: str(a.query) }),
  },
  {
    def: def('vendor_info',
      'Vendors per ingredient from the ERP purchasing data: vendor name, lead time, MOQ (no contact details).',
      { query: { type: 'string', description: 'Part of item number, ingredient or vendor name.' } }),
    run: async (a) => mrpQuery('vendors', { q: str(a.query) }),
  },
  {
    def: def('material_plan',
      'Planning figures per raw material (ERP purchasing data): next arrival date (ETA or estimated from lead time) and every open PO line with its arrival date; '
      + 'needs from open sales orders x BOM (next 7 / 14 / 21 days, promise date passed, still to pick for all open orders, number of open orders); '
      + 'need by 3-month average for 7 / 14 / 21 days; picked this month; usage per year (last 3 years + this year) and last 12 months.',
      { query: { type: 'string', description: 'Part of the item number or description.' } }),
    run: async (a) => agentMaterialPlan(str(a.query) ?? ''),
  },
  {
    def: def('list_data_tables',
      'List every table imported from spreadsheets (MRP workbook sheets, sales orders, BOM, usage history, PO requisitions, MOC, ...): table_id, title, sheet, row count, column names, description. '
      + 'ALWAYS call this first before query_data_table, and pick the table by its title, column names and description.',
      {}),
    run: async () => agentListTables(),
  },
  {
    def: def('query_data_table',
      'Read rows of one imported table, optionally only rows containing a search text in any column. At most 30 rows per call; use offset for more. '
      + 'Only after list_data_tables: use a table_id from that list, never a guessed table name.',
      {
        table: { type: 'string', description: 'table_id from list_data_tables.' },
        search: { type: 'string', description: 'Optional text to find in any column (item number, order number, vendor, ...).' },
        offset: { type: 'number', description: 'Skip this many rows (for the next page), default 0.' },
      }),
    run: async (a) => agentQueryTable(a.table, str(a.search) ?? '', num(a.offset, 0), 30),
  },
  {
    def: def('search_documents',
      'Search the company file library (SOPs, procedures, specs, meeting notes, training recordings turned into text). Returns the most relevant passages with their file names. Use for "how do we do X / what is the procedure / what does the SOP say".',
      {
        query: { type: 'string', description: 'What to look for, in the words a document would use.' },
        k: { type: 'number', description: 'How many passages, default 5, max 8.' },
      }),
    run: async (a) => {
      const q = str(a.query);
      if (!q) return { error: 'query is required' };
      return searchDocuments(q, num(a.k, 5));
    },
  },
];

