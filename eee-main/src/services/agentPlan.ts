// What the AI agent gets for "planning" and "imported table" questions (BR-SC-21).
// Pure functions over data already loaded from the ERP (purchasingApi), so the
// self-test runs them on FAKE data. Same rules as the Materials page (BR-SC-18):
// arrival = ETA, else order date + lead time (marked estimated); open-order needs
// from the database view; historic need = 3-month average ÷ 30.4 × days.

import {
  arrivalsOf, nextArrival, usageSummary, yearsShown, historicNeed, groupBy, indexBy, codeKey, leadDays, DAYS_PER_MONTH, todayIso,
} from '../pages/supplyChain/purchasing/plan';
import type {
  MrpItemStatus, MrpItemVendor, PlanData, Dataset, DatasetRow,
} from './purchasingApi';

const r2 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const has = (q: string, ...vals: (string | null | undefined)[]) => !q || vals.some(v => (v ?? '').toLowerCase().includes(q.toLowerCase()));

export const MAX_PLAN_ITEMS = 12;

export interface PlanInput {
  items: MrpItemStatus[];
  links: MrpItemVendor[];
  plan: PlanData;
  /** Lead time in months from the MRP sheet ("Lead Time (Months)"), by item code; optional. */
  sheetLeadMonths?: Map<string, number>;
  today?: string;
  now?: Date;
}

/** Planning figures for the items matching `query` (item number or description). */
export function materialPlan(input: PlanInput, query: string) {
  const q = query.trim();
  const today = input.today ?? todayIso();
  const now = input.now ?? new Date(`${today}T12:00:00Z`);
  if (!input.plan.ready) {
    return { error: 'The planning data is not available yet (database update M-177 missing). Say that the planning figures cannot be looked up yet.' };
  }
  const matches = input.items.filter(i => has(q, i.item_code, i.description));
  const linesBy = groupBy(input.plan.openLines, l => l.item_code);
  const usageBy = groupBy(input.plan.usage, u => u.item_code);
  const reqBy = indexBy(input.plan.requirements);
  const linksBy = groupBy(input.links.filter(l => l.item_code), l => l.item_code!);
  const years = yearsShown(now);

  const leadOf = (code: string): { days: number; from: string } | null => {
    const m = input.sheetLeadMonths?.get(codeKey(code));
    if (m != null && Number.isFinite(m) && m > 0) return { days: m * DAYS_PER_MONTH, from: 'MRP sheet Lead Time (Months)' };
    const ls = [...(linksBy.get(codeKey(code)) ?? [])].sort((a, b) => Number(b.is_primary) - Number(a.is_primary));
    for (const l of ls) { const d = leadDays(l.lead_time); if (d != null) return { days: d, from: `vendor lead time "${l.lead_time}"` }; }
    return null;
  };

  const rows = matches.slice(0, MAX_PLAN_ITEMS).map(i => {
    const lead = leadOf(i.item_code);
    const arrivals = arrivalsOf(linesBy.get(codeKey(i.item_code)) ?? [], lead?.days ?? null, today);
    const next = nextArrival(arrivals);
    const req = reqBy.get(codeKey(i.item_code));
    const usage = usageBy.get(codeKey(i.item_code)) ?? [];
    const sum = usageSummary(usage, now);
    const last12 = [...usage].sort((a, b) => b.year - a.year || b.month - a.month).slice(0, 12)
      .map(u => ({ month: `${u.year}-${String(u.month).padStart(2, '0')}`, qty_used: r2(u.qty_used) }));
    return {
      item: i.item_code,
      description: i.description ?? '',
      uom: i.uom ?? null,
      current_inv: r2(i.current_inv),
      avg_3_month_usage: r2(i.avg_3_month_usage),
      months_with_incoming: i.months_with_incoming,
      lead_time_days: lead ? Math.round(lead.days) : null,
      lead_time_source: lead?.from ?? null,
      next_arrival: next ? { date: next.date, qty: r2(next.qty), estimated: next.estimated } : null,
      open_po_lines: arrivals.slice(0, 10).map(a => ({
        po: a.po_no, vendor: a.vendor_name, remaining: r2(a.remaining), arrival_date: a.date, estimated: a.estimated, overdue_not_received: a.overdue,
      })),
      open_po_lines_total: arrivals.length,
      order_need: req ? {
        open_sales_orders: req.open_orders,
        still_to_pick_all_open_orders: r2(req.qty_open),
        promise_date_passed: r2(req.qty_overdue),
        next_7_days: r2(req.qty_next_7),
        next_14_days: r2(req.qty_next_14),
        next_21_days: r2(req.qty_next_21),
        no_promise_date: r2(req.qty_no_date),
        earliest_promise: req.earliest_promise,
      } : null,
      need_by_average: { next_7_days: r2(historicNeed(i.avg_3_month_usage, 7)), next_14_days: r2(historicNeed(i.avg_3_month_usage, 14)), next_21_days: r2(historicNeed(i.avg_3_month_usage, 21)) },
      picked_this_month: r2(sum.monthToDate),
      usage_by_year: Object.fromEntries(years.map(y => [String(y === now.getFullYear() ? `${y} (so far)` : y), r2(sum.byYear[y] ?? 0)])),
      usage_last_12_months: last12,
    };
  });
  const um = input.plan.usageMeta, om = input.plan.orderMeta;
  return {
    today,
    total: matches.length,
    returned: rows.length,
    note: matches.length > rows.length ? `Only the first ${rows.length} of ${matches.length} items are shown; ask for a more specific item.` : undefined,
    rules: 'arrival_date = ETA filled in by purchasing, else order date + lead time (estimated: true). order_need = open sales orders (Balance Qty > 0) x BOM; next_N_days = promise date within N days from today. need_by_average = 3-month average / 30.4 x days. picked_this_month = usage history QtyUsed this month.',
    usage_history: um ? { sheet: um.source_sheet, data_from: um.data_from, data_through: um.data_through, stale: !!um.data_through && um.data_through < new Date(now.getTime() - 45 * 864e5).toISOString().slice(0, 10) } : null,
    sales_orders: om ? { sheet: om.so_source_sheet, open_orders: om.so_open_orders, latest_promise_date: om.so_latest_promise_date, all_promise_dates_passed: !!om.so_latest_promise_date && om.so_latest_promise_date < today } : null,
    rows,
  };
}

// ── Imported tables (sc_dataset) ──────────────────────────────────────────────
export const MAX_TABLE_ROWS = 30;
const MAX_COLS = 40;
const MAX_CELL = 200;

/** The tables imported from spreadsheets that the agent can read (current versions only). */
export function tableList(datasets: Dataset[]) {
  const current = datasets.filter(d => d.is_current);
  return {
    total: current.length,
    tables: current.map(d => ({
      table_id: d.id,
      title: d.title,
      file: d.source_file,
      sheet: d.source_sheet,
      rows: d.imported_row_count,
      imported_at: d.created_at,
      columns: d.columns.slice(0, MAX_COLS).map(c => c.label),
      more_columns: Math.max(0, d.columns.length - MAX_COLS),
    })),
  };
}

/** Pick one current table by id or by part of its title / sheet / file name. */
export function pickTable(datasets: Dataset[], table: unknown): { table: Dataset } | { error: string; candidates?: { table_id: number; title: string }[] } {
  const current = datasets.filter(d => d.is_current);
  const id = Number(table);
  if (Number.isInteger(id) && id > 0) {
    const t = current.find(d => d.id === id);
    return t ? { table: t } : { error: `No current table with table_id ${id}. Call list_data_tables.` };
  }
  const q = String(table ?? '').trim();
  if (!q) return { error: 'Say which table (table_id or part of its title). Call list_data_tables to see them.' };
  const hits = current.filter(d => has(q, d.title, d.source_sheet, d.source_file));
  if (hits.length === 1) return { table: hits[0] };
  if (!hits.length) return { error: `No table matches "${q}". Call list_data_tables.` };
  return { error: 'ambiguous', candidates: hits.slice(0, 10).map(d => ({ table_id: d.id, title: d.title })) };
}

/** Rows of a table with column labels instead of keys; long cells are cut. */
export function tableRows(ds: Dataset, rows: DatasetRow[], total: number, search: string, offset: number) {
  const cols = ds.columns;
  return {
    table_id: ds.id,
    title: ds.title,
    sheet: ds.source_sheet,
    imported_at: ds.created_at,
    search: search || undefined,
    total,
    offset,
    returned: rows.length,
    note: total > offset + rows.length ? `Showing rows ${offset + 1}-${offset + rows.length} of ${total}. Use offset or a more specific search for more.` : undefined,
    rows: rows.map(r => {
      const out: Record<string, unknown> = { row: r.row_no };
      for (const c of cols) {
        const v = r.data?.[c.key];
        if (v == null || v === '') continue;
        out[c.label] = typeof v === 'string' && v.length > MAX_CELL ? `${v.slice(0, MAX_CELL)}…` : v;
      }
      return out;
    }),
  };
}
