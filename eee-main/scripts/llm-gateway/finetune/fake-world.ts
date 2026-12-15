// Stand-in for the ERP read APIs (qcApi, pkgApi, productionWorkOrderApi,
// productionRunApi, warehouseApi) and ollamaApi, used when the fine-tune tools
// bundle the REAL agent tools. Every function reads the FICTIONAL world in
// globalThis.__FT_WORLD (see world.mjs), so the real tool code produces the
// exact result shapes the model sees in production — from fake data only.
/* eslint-disable @typescript-eslint/no-explicit-any */
const W = (): any => {
  const w = (globalThis as any).__FT_WORLD;
  if (!w) throw new Error('fine-tune world not set');
  return w;
};
function guard(name: string) {
  if (W().fail === name) throw new Error('ERP request timed out (connection reset)');
}
const subLot = (c: any, status: string) => ({
  id: 'id-' + c.code, sub_lot_code: c.code, status, sku_code: c.product.code, work_order_barcode: c.wo,
  dryer_number: c.dryer, in_time: W().ago(c.in_days + 1), out_time: null, expected_finish_at: W().ago(-1),
});
const STAGE_KEY: Record<string, string> = { production: 'production_count', dry_room: 'dry_room_count', testing: 'testing_count', released: 'released_count', packaged: 'packaged_count' };

// ── qcApi ───────────────────────────────────────────────────────────────────
export async function dashboardSummary() {
  guard('dashboardSummary');
  const w = W();
  const total = w.passedToday + w.failedToday;
  return {
    pending_count: w.pending.length, longest_wait_minutes: w.pending.length ? w.longestWait : 0, hold_count: w.holds.length,
    today_passed: w.passedToday, today_failed: w.failedToday, pass_rate: total ? Math.round((w.passedToday / total) * 100) / 100 : null,
    pending_items: w.pending.map((c: any) => subLot(c, 'pending')), holds: w.holds.map((c: any) => subLot(c, 'hold')),
    today_passed_items: [],
    today_failed_items: w.fails.filter((f: any) => f.days_ago < 1).map((f: any) => ({ sub_lot_id: 'x', sub_lot_code: f.cart.code, sku_name: f.cart.product.name, aw: f.aw, submitted_at: w.ago(f.days_ago), status: f.outcome === 'open' ? 'hold' : 'closed', fail_reason: f.reason })),
  };
}
export async function productionPipelineSummary() {
  guard('productionPipelineSummary');
  const w = W();
  return w.products.map((p: any) => {
    const row: any = { sku_id: p.id, sku_code: p.code, sku_name: p.name, production_count: 0, dry_room_count: 0, testing_count: 0, released_count: 0, packaged_count: 0, total: 0 };
    for (const c of w.carts.filter((x: any) => x.product === p)) { row[STAGE_KEY[c.stage]]++; row.total++; }
    return row;
  }).filter((r: any) => r.total > 0);
}
export async function dashboardWorkOrderPipeline() {
  guard('dashboardWorkOrderPipeline');
  const w = W();
  return w.products.map((p: any) => ({
    sku_id: p.id, sku_code: p.code, sku_name: p.name, totals: {},
    work_orders: w.workOrders.filter((o: any) => o.product === p).map((o: any) => {
      const cs = w.carts.filter((c: any) => c.wo === o.no);
      const n = (s: string) => cs.filter((c: any) => c.stage === s).length;
      return { work_order_no: o.no, dry_room: n('dry_room'), waiting_test: n('testing'), sampled: 0, passed: 0, retest: 0, released: n('released'), dispatched: n('packaged'), total: cs.length };
    }).filter((o: any) => o.total > 0),
  })).filter((g: any) => g.work_orders.length);
}
export async function getRecentFailedInspections(days: number) {
  guard('getRecentFailedInspections');
  const w = W();
  return w.fails.filter((f: any) => f.days_ago <= days).map((f: any, i: number) => ({
    inspection_id: 'i' + i, sample_id: f.sample, aw: f.aw, submitted_at: w.ago(f.days_ago), sku_name: f.cart.product.name, lot_number: null,
    work_order_barcode: f.cart.wo, champion_code: f.cart.code, test_group_id: 'g' + i, outcome: f.outcome, group_members: new Array(f.group).fill({}),
  }));
}
export async function getRecentPassedInspections(days: number) {
  guard('getRecentPassedInspections');
  const w = W();
  return w.passes.filter((f: any) => f.days_ago <= days).map((f: any, i: number) => ({
    inspection_id: 'p' + i, sample_id: f.sample, aw: f.aw, submitted_at: w.ago(f.days_ago), sku_name: f.cart.product.name, lot_number: null,
    work_order_barcode: f.cart.wo, champion_code: f.cart.code, test_group_id: 'pg' + i, outcome: null, group_members: [{}],
  }));
}
export async function dashboardDryingExitForecast(days: number) {
  guard('dashboardDryingExitForecast');
  const w = W();
  return [
    ...(w.overdue ? [{ bucket_date: null, grp: 'overdue', days_from_today: null, cart_count: w.overdue }] : []),
    ...w.exitDays.slice(0, days).map((d: any, i: number) => ({ bucket_date: d.date, grp: 'day', days_from_today: i, cart_count: d.carts })),
  ];
}
export async function findSubLotByCode(code: string) {
  guard('findSubLotByCode');
  const c = W().carts.find((x: any) => x.code === code);
  return c ? subLot(c, c.stage === 'packaged' ? 'closed' : c.stage) : null;
}
export async function subLotFullHistory(id: string) {
  const w = W();
  const c = w.carts.find((x: any) => 'id-' + x.code === id);
  const f = w.fails.find((x: any) => x.cart === c);
  const p = w.passes.find((x: any) => x.cart === c);
  const inspections = [
    ...(f ? [{ id: 'f', result: 'fail', aw: f.aw, remark: f.reason, submitted_at: w.ago(f.days_ago) }] : []),
    ...(p ? [{ id: 'p', result: 'pass', aw: p.aw, remark: null, submitted_at: w.ago(p.days_ago) }] : []),
  ];
  return {
    sub_lot: subLot(c, c.stage),
    spot_history: c.stage === 'production' ? [] : [{ id: 'h', dryer_number: c.dryer, cell_number: 1, started_at: w.ago(c.in_days + 1), ended_at: c.stage === 'dry_room' ? null : w.ago(c.in_days), end_reason: c.stage === 'dry_room' ? null : 'check_out', duration_minutes: c.stage === 'dry_room' ? null : 1440 }],
    samples: inspections.map((i, k) => ({ id: 's' + k, sample_id: (f ?? p)?.sample ?? null, taken_at: i.submitted_at, status: 'tested', aw: i.aw, result: i.result })),
    inspections, dispositions: f?.outcome === 'disposed' ? [{ created_at: w.ago(f.days_ago), type: 'scrap', remark: f.reason }] : [], room_temp_sessions: [], events: [],
  };
}
export async function analysisMetrics(_input: Record<string, unknown>) { guard('analysisMetrics'); return { ...W().metrics }; }
export async function listProducts() { guard('listProducts'); return W().products.map((p: any) => ({ id: p.id, code: p.code, name: p.name })); }

// ── pkgApi ──────────────────────────────────────────────────────────────────
const released = () => W().carts.filter((c: any) => c.stage === 'released');
const tier = (d: number) => (d >= 15 ? 'red' : d >= 10 ? 'yellow' : 'green');
export async function getInventorySummary() {
  guard('getInventorySummary');
  return W().products.map((p: any) => {
    const cs = released().filter((c: any) => c.product === p);
    const n = (t: string) => cs.filter((c: any) => tier(c.released_days) === t).length;
    return { sku_id: p.id, sku_code: p.code, sku_name: p.name, total: cs.length, green: n('green'), yellow: n('yellow'), red: n('red') };
  }).filter((r: any) => r.total > 0);
}
export async function getSkusWithStock() {
  guard('getSkusWithStock');
  return W().products.map((p: any) => ({ sku_id: p.id, sku_code: p.code, sku_name: p.name, cart_count: released().filter((c: any) => c.product === p).length })).filter((s: any) => s.cart_count > 0);
}
export async function getAvailableCarts(skuId?: string) {
  guard('getAvailableCarts');
  return released().filter((c: any) => !skuId || c.product.id === skuId).map((c: any) => ({
    sub_lot_code: c.code, sku_code: c.product.code, sku_name: c.product.name, work_order_barcode: c.wo, released_at: W().ago(c.released_days), days_in_stock: c.released_days, packaging_sku: c.packaging,
  }));
}

// ── production ──────────────────────────────────────────────────────────────
export async function listWorkOrders(statuses: string[]) {
  guard('listWorkOrders');
  return W().workOrders.filter((o: any) => !statuses.length || statuses.includes(o.status)).map((o: any) => ({
    work_order_no: o.no, item_number: o.item, description: o.product.name, machine_code: o.machine, planned_qty: o.planned_qty, planned_date: o.planned_date, status: o.status,
  }));
}
export async function listDailyReports(date: string, shift: string) {
  guard('listDailyReports');
  const w = W();
  return date === w.reportDate ? w.daily.filter((d: any) => d.shift === shift) : [];
}

// ── warehouseApi ────────────────────────────────────────────────────────────
export async function listItems() { guard('listItems'); return W().materials.map((m: any) => ({ id: m.id, sku: m.sku, name: m.name, item_type: m.item_type, status: m.status, shelf_life_days: m.shelf_life_days, standard_cost: m.standard_cost })); }
export async function listBalance() {
  guard('listBalance');
  return W().lots.map((l: any) => ({ item_sku: l.m.sku, item_name: l.m.name, lot_number: l.lot, lot_status: l.status, expiry_date: l.expiry, location_code: l.location, quantity_on_hand: l.on_hand, quantity_allocated: l.allocated, quantity_available: l.on_hand - l.allocated, base_uom: l.m.uom }));
}
export async function listExpiring(days: number) {
  guard('listExpiring');
  const w = W();
  return w.lots.map((l: any) => ({ l, left: Math.round((Date.parse(l.expiry) - Date.parse(w.ymd(0))) / 86_400_000) }))
    .filter((x: any) => x.left <= days && x.l.on_hand > 0)
    .sort((a: any, b: any) => a.left - b.left)
    .map((x: any) => ({ item_sku: x.l.m.sku, item_name: x.l.m.name, lot_number: x.l.lot, expiry_date: x.l.expiry, days_until_expiry: x.left, quantity_on_hand: x.l.on_hand, uom: x.l.m.uom, location_code: x.l.location }));
}
export async function listTransactions() { guard('listTransactions'); return []; }
export async function listGoodsReceipts() { guard('listGoodsReceipts'); return W().receipts; }
export async function listLots() { guard('listLots'); return W().lots.map((l: any) => ({ lot_number: l.lot, item_sku: l.m.sku, item_name: l.m.name, status: l.status, expiry_date: l.expiry })); }

// ── agentGatewayApi → the REAL MRP reader over the world's fake workbook ────
import { MrpBook } from '../mrp.mjs';
const serial = (ymd: string) => Math.round(Date.parse(ymd + 'T00:00:00Z') / 86_400_000 + 25569);
const books = new WeakMap<object, MrpBook>();
function mrpBook(): MrpBook {
  const w = W();
  let b = books.get(w);
  if (!b) {
    const mrp = [[null, w.now ? new Date(w.now).toISOString().slice(0, 10) : null], [null, 'Item#', 'Desc', 'MOH', 'Last Month Usage', 'Last 3 Month Usage Ave', 'Current Inv', 'Incoming PO', 'Beginning Inv'],
      ...w.mrpItems.map((x: any) => [null, x.item, x.desc, x.moh, x.last, x.avg, x.cur, x.incoming, x.cur])];
    const po = [['Date', 'Item', 'Desc', 'Vendor Name', 'PO#', 'Ord Qty', 'Unit Price', 'Total $', 'Dates', 'Del Qty', 'Status', 'Remaining'],
      ...w.mrpPOs.map((p: any) => [serial(p.date), p.item, p.desc, p.vendor, p.po, p.ord, p.price, Math.round(p.ord * p.price * 100) / 100, p.del_date ? serial(p.del_date) : '', p.del, p.status ?? '', p.ord - p.del])];
    const ven = [['Item', 'Ingredient', 'Vendor', 'Contact Email', 'Lead Time', 'MOQ'],
      ...w.mrpItems.map((x: any) => [x.item, x.desc, x.vendor, `buyer@${x.vendor.toLowerCase().replace(/\W+/g, '')}.example`, x.lead, x.moq])];
    b = MrpBook.fromSheets([{ name: 'MRP', rows: mrp }, { name: 'PO', rows: po }, { name: 'Vendor Information', rows: ven }], (w.now ?? Date.now()) - (w.mrpSavedDaysAgo ?? 0) * 86_400_000);
    books.set(w, b);
  }
  return b;
}
// Planning / imported-table tools (BR-SC-21): same FAKE planning data as the self-test.
export { agentMaterialPlan, agentListTables, agentQueryTable } from '../selftest/fixtures/fake-plan';
export async function mrpQuery(kind: string, params: { q?: string; months?: number } = {}) {
  guard('mrpQuery');
  const b = mrpBook();
  return kind === 'items' ? b.itemStatus(params.q) : kind === 'low-stock' ? b.lowStock(params.months) : kind === 'open-pos' ? b.openPOs(params.q) : b.vendorInfo(params.q);
}
// Document search: word overlap over the world's fictional SOP passages.
export async function searchDocuments(q: string, k = 5) {
  guard('searchDocuments');
  const words = String(q).toLowerCase().match(/[a-z0-9#.\-]{2,}|[\u4e00-\u9fff]{2}/g) ?? [];
  const results = W().docs.map((d: any) => ({ d, n: words.filter((x: string) => d.text.toLowerCase().includes(x)).length }))
    .filter((x: any) => x.n > 0).sort((a: any, b: any) => b.n - a.n).slice(0, k)
    .map((x: any) => ({ file: x.d.file, score: Math.min(0.92, 0.45 + x.n * 0.05), text: x.d.text }));
  return { total: results.length, documents_indexed: W().docs.length, results };
}

// ── ollamaApi → set by compare.mjs (globalThis.__FT_CHAT) ───────────────────
export async function ollamaChat(messages: unknown[], opts: { tools?: unknown[] } = {}) {
  const chat = (globalThis as any).__FT_CHAT;
  if (!chat) throw new Error('no chat function set');
  return chat(messages, opts);
}
