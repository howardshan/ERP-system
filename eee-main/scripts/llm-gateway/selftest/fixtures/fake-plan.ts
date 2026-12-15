// FAKE planning data and imported tables for the agent's material_plan /
// list_data_tables / query_data_table tools (BR-SC-21). All invented.
import { materialPlan, tableList, pickTable, tableRows } from '../../../../src/services/agentPlan';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const now = new Date();
const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1;

export const FAKE_PLAN_INPUT = {
  items: [
    { id: 1, item_code: 'FAKE-RM-01', description: 'Fake Chicken Powder', uom: 'LB', last_month_usage: 900, avg_3_month_usage: 912, current_inv: 1500, incoming_po_recorded: null, moh_recorded: null, notes: null, source: 'import', created_at: '', updated_at: '2099-01-01T00:00:00Z', incoming_po: 2000, incoming_source: 'po_log', months_of_stock: 1.64, months_with_incoming: 3.84 },
    { id: 2, item_code: 'FAKE-RM-02', description: 'Fake Glycerin', uom: 'LB', last_month_usage: 300, avg_3_month_usage: 304, current_inv: 100, incoming_po_recorded: null, moh_recorded: null, notes: null, source: 'import', created_at: '', updated_at: '2099-01-01T00:00:00Z', incoming_po: 0, incoming_source: 'po_log', months_of_stock: 0.33, months_with_incoming: 0.33 },
  ],
  links: [
    { id: 1, item_code: 'FAKE-RM-02', ingredient: 'Fake Glycerin', vendor_name: 'FAKE Oils Co', lead_time: '3 weeks', moq: '1 drum', is_primary: true, notes: null, updated_at: '' },
  ],
  plan: {
    ready: true,
    openLines: [
      { po_no: 'FPO-501', item_code: 'FAKE-RM-01', order_date: day(-10), vendor_name: 'FAKE Poultry Co', remaining: 1200, eta: day(5), delivery_date: null },
      { po_no: 'FPO-502', item_code: 'FAKE-RM-01', order_date: day(-40), vendor_name: 'FAKE Poultry Co', remaining: 800, eta: null, delivery_date: null },
    ],
    usage: [
      { item_code: 'FAKE-RM-01', year: y, month: m, qty_used: 333 },
      { item_code: 'FAKE-RM-01', year: y - 1, month: 6, qty_used: 10000 },
      { item_code: 'FAKE-RM-01', year: y - 2, month: 6, qty_used: 8000 },
      { item_code: 'FAKE-RM-01', year: y - 3, month: 6, qty_used: 6000 },
    ],
    usageMeta: { source_sheet: 'FAKE Usage', imported_at: '', imported_row_count: 4, row_count: 4, data_from: `${y - 3}-06-01`, data_through: day(-1) },
    requirements: [
      { item_code: 'FAKE-RM-01', open_orders: 3, qty_open: 777, qty_overdue: 50, qty_next_7: 120, qty_next_14: 240, qty_next_21: 360, qty_no_date: 7, earliest_promise: day(-2) },
    ],
    orderMeta: { so_source_sheet: 'FAKE SO', so_imported_at: '', so_open_lines: 3, so_open_orders: 3, so_latest_order_date: day(-1), so_latest_promise_date: day(30), bom_source_sheet: 'FAKE BOM' },
  },
  sheetLeadMonths: new Map([['FAKE-RM-01', 1]]),
};

export const FAKE_DATASETS = [
  { id: 11, title: 'FAKE Sales Orders', source_file: 'FAKE.xlsx', source_sheet: 'SO', columns: [{ key: 'c1', label: 'SalesOrderNo' }, { key: 'c2', label: 'Customer' }, { key: 'c3', label: 'ShipDate' }], header_row: 1, imported_row_count: 3, is_current: true, notes: null, created_at: '2099-01-01T00:00:00Z' },
  { id: 12, title: 'FAKE PO Requisition', source_file: 'FAKE-req.xlsx', source_sheet: 'Req', columns: [{ key: 'c1', label: 'Req#' }, { key: 'c2', label: 'Item' }, { key: 'c3', label: 'Approved By' }], header_row: 1, imported_row_count: 2, is_current: true, notes: null, created_at: '2099-01-01T00:00:00Z' },
  { id: 10, title: 'FAKE Sales Orders', source_file: 'FAKE-old.xlsx', source_sheet: 'SO', columns: [{ key: 'c1', label: 'SalesOrderNo' }], header_row: 1, imported_row_count: 1, is_current: false, notes: null, created_at: '2098-01-01T00:00:00Z' },
];
export const FAKE_TABLE_ROWS: Record<number, { id: number; dataset_id: number; row_no: number; data: Record<string, unknown>; updated_at: string }[]> = {
  11: [
    { id: 1, dataset_id: 11, row_no: 2, data: { c1: 'FSO-9001', c2: 'FAKE Pet Store', c3: '2099-02-01' }, updated_at: '' },
    { id: 2, dataset_id: 11, row_no: 3, data: { c1: 'FSO-9002', c2: 'FAKE Dog Mart', c3: '2099-02-03' }, updated_at: '' },
    { id: 3, dataset_id: 11, row_no: 4, data: { c1: 'FSO-9003', c2: 'FAKE Pet Store', c3: '2099-02-09' }, updated_at: '' },
  ],
  12: [
    { id: 4, dataset_id: 12, row_no: 2, data: { c1: 'FREQ-1', c2: 'FAKE-RM-02', c3: 'FAKE Manager B' }, updated_at: '' },
    { id: 5, dataset_id: 12, row_no: 3, data: { c1: 'FREQ-2', c2: 'FAKE-RM-01', c3: 'FAKE Supervisor A' }, updated_at: '' },
  ],
};

export async function agentMaterialPlan(query: string) { return materialPlan(FAKE_PLAN_INPUT as never, query); }
export async function agentListTables() { return tableList(FAKE_DATASETS as never); }
export async function agentQueryTable(table: unknown, search: string, offset: number, limit: number) {
  const picked = pickTable(FAKE_DATASETS as never, table);
  if (!('table' in picked)) return picked;
  const all = FAKE_TABLE_ROWS[picked.table.id] ?? [];
  const hits = all.filter(r => !search || Object.values(r.data).some(v => String(v).toLowerCase().includes(search.toLowerCase())));
  return tableRows(picked.table, hits.slice(offset, offset + limit) as never, hits.length, search, offset);
}
