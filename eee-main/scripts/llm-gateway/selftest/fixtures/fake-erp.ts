// FAKE ERP data for the self-tests. Nothing here is real; it stands in for
// qcApi / pkgApi / productionWorkOrderApi / productionRunApi / warehouseApi /
// ollamaApi when selftest bundles the agent code (see lib.mjs bundleAgent).
const ago = (d: number) => new Date(Date.now() - d * 86400000).toISOString();
const cart = (code: string, status: string, dryer: number | null = 3) => ({ id: 'id-' + code, sub_lot_code: code, status, sku_code: 'FAKE-001', work_order_barcode: 'FWO-100', dryer_number: dryer, in_time: ago(2), out_time: null, expected_finish_at: ago(-1) });
export const calls: string[] = [];
// qcApi
export async function dashboardSummary() { calls.push('dashboardSummary'); return { pending_count: 2, longest_wait_minutes: 95, hold_count: 1, today_passed: 7, today_failed: 2, pass_rate: 0.78, pending_items: [cart('FWO-100-001', 'pending'), cart('FWO-100-002', 'pending')], holds: [cart('FWO-101-004', 'hold')], today_passed_items: [], today_failed_items: [{ sub_lot_id: 'x', sub_lot_code: 'FWO-101-004', sku_name: 'Fake Chew Stick', aw: 0.71, submitted_at: ago(0.1), status: 'hold', fail_reason: 'aw high' }] }; }
export async function productionPipelineSummary() { calls.push('productionPipelineSummary'); return [
  { sku_id: 's1', sku_code: 'FAKE-001', sku_name: 'Fake Chew Stick', production_count: 4, dry_room_count: 10, testing_count: 3, released_count: 6, packaged_count: 20, total: 43 },
  { sku_id: 's2', sku_code: 'FAKE-002', sku_name: 'Fake Dental Bone', production_count: 0, dry_room_count: 2, testing_count: 1, released_count: 9, packaged_count: 5, total: 17 }]; }
export async function dashboardWorkOrderPipeline() { calls.push('dashboardWorkOrderPipeline'); return [{ sku_id: 's1', sku_code: 'FAKE-001', sku_name: 'Fake Chew Stick', totals: {}, work_orders: [{ work_order_no: 'FWO-100', dry_room: 5, waiting_test: 1, sampled: 1, passed: 0, retest: 0, released: 3, dispatched: 10, total: 20 }] }]; }
export async function getRecentFailedInspections(days: number) { calls.push('fail:' + days); return [
  { inspection_id: 'i1', sample_id: 'S1', aw: 0.71, submitted_at: ago(0.2), sku_name: 'Fake Chew Stick', lot_number: 'FL-1', work_order_barcode: 'FWO-101', champion_code: 'FWO-101-004', test_group_id: 'g1', outcome: 'open', group_members: [{}, {}, {}] },
  { inspection_id: 'i2', sample_id: 'S2', aw: 0.69, submitted_at: ago(1), sku_name: 'Fake Dental Bone', lot_number: 'FL-2', work_order_barcode: 'FWO-102', champion_code: 'FWO-102-002', test_group_id: 'g2', outcome: 'retest_passed', group_members: [{}] }]; }
export async function getRecentPassedInspections(days: number) { calls.push('pass:' + days); return []; }
export async function dashboardDryingExitForecast(days: number) { calls.push('exit:' + days); return [{ bucket_date: null, grp: 'overdue', days_from_today: null, cart_count: 2 }, { bucket_date: '2099-01-01', grp: 'day', days_from_today: 0, cart_count: 8 }]; }
export async function findSubLotByCode(code: string) { calls.push('find:' + code); return code === 'FWO-100-001' ? cart(code, 'closed') : null; }
export async function subLotFullHistory(id: string) { calls.push('history:' + id); return { sub_lot: cart('FWO-100-001', 'closed'), spot_history: [{ id: 'h', dryer_number: 3, cell_number: 1, started_at: ago(3), ended_at: ago(2), end_reason: 'check_out', duration_minutes: 1440 }], samples: [{ id: 'a', sample_id: 'S9', taken_at: ago(2), status: 'tested', aw: 0.6, result: 'pass' }], inspections: [{ id: 'b', result: 'pass', aw: 0.6, remark: null, submitted_at: ago(2) }], dispositions: [], room_temp_sessions: [], events: new Array(500).fill({}) }; }
export async function analysisMetrics(input: Record<string, unknown>) { calls.push('metrics:' + JSON.stringify(input)); return { total_sub_lots: 50, pass_rate: 0.9, first_inspection_count: 20, first_pass_count: 18, first_fail_count: 2, scrap_count: 0 }; }
export async function listProducts() { calls.push('qcProducts'); return [{ id: 's1', code: 'FAKE-001', name: 'Fake Chew Stick' }, { id: 's2', code: 'FAKE-002', name: 'Fake Dental Bone' }, { id: 's3', code: 'FAKE-0021', name: 'Fake Dental Bone XL' }]; }
// pkgApi
export async function getInventorySummary() { calls.push('pkgSummary'); return [
  { sku_id: 's1', sku_code: 'FAKE-001', sku_name: 'Fake Chew Stick', total: 6, green: 4, yellow: 1, red: 1 },
  { sku_id: 's2', sku_code: 'FAKE-002', sku_name: 'Fake Dental Bone', total: 9, green: 9, yellow: 0, red: 0 }]; }
export async function getSkusWithStock() { calls.push('skusWithStock'); return [{ sku_id: 's1', sku_code: 'FAKE-001', sku_name: 'Fake Chew Stick', cart_count: 6 }, { sku_id: 's2', sku_code: 'FAKE-002', sku_name: 'Fake Dental Bone', cart_count: 9 }]; }
export async function getAvailableCarts(skuId?: string) { calls.push('carts:' + skuId); return [
  { sub_lot_code: 'FWO-100-009', sku_code: 'FAKE-001', sku_name: 'Fake Chew Stick', work_order_barcode: 'FWO-100', released_at: ago(3), days_in_stock: 3, packaging_sku: null },
  { sub_lot_code: 'FWO-090-001', sku_code: 'FAKE-001', sku_name: 'Fake Chew Stick', work_order_barcode: 'FWO-090', released_at: ago(16), days_in_stock: 16, packaging_sku: 'FPKG-1' },
  { sub_lot_code: 'FWO-095-002', sku_code: 'FAKE-001', sku_name: 'Fake Chew Stick', work_order_barcode: 'FWO-095', released_at: ago(11), days_in_stock: 11, packaging_sku: 'FPKG-1' }]; }
// production
export async function listWorkOrders(st: string[]) { calls.push('wo:' + st.join('|')); return [{ work_order_no: 'FWO-100', item_number: 'FI-1', description: 'Fake Chew Stick', machine_code: 'FM-1', planned_qty: 1000, planned_date: '2099-01-01', status: 'open' }, { work_order_no: 'FWO-090', item_number: 'FI-2', description: 'Fake Bone', machine_code: 'FM-2', planned_qty: 500, planned_date: null, status: 'in_progress' }]; }
export async function listDailyReports(date: string, shift: string) { calls.push(`daily:${date}:${shift}`); return shift === '3rd' ? [] : [{ shift, machine_code: 'FM-1', work_order_no: 'FWO-100', work_order: null, item_number: 'FI-1', output_qty: 100, work_hours: 8, down_hours: 0.5, downtime_reason: 'Fake jam', lbs_good_produced: 400, cart_from: 1, cart_to: 4 }]; }
// warehouseApi (FAKE: empty warehouse, like a new system)
export async function listItems() { calls.push('wh:items'); return []; }
export async function listBalance() { calls.push('wh:balance'); return []; }
export async function listExpiring() { calls.push('wh:expiring'); return []; }
export async function listTransactions() { calls.push('wh:tx'); return []; }
export async function listGoodsReceipts() { calls.push('wh:grn'); return []; }
export async function listLots() { calls.push('wh:lots'); return []; }
// ollamaApi → this computer's Ollama, with the real public profile + the FAKE private profile
import { AgentProfile, withProfile } from '../../agent.mjs';
const profile = new AgentProfile(process.env.SELFTEST_PUBLIC_PROFILE!, process.env.SELFTEST_FAKE_AGENT!);
export async function ollamaChat(messages: unknown[], opts: { tools?: unknown[] } = {}) {
  const payload = withProfile({ model: process.env.SELFTEST_MODEL || 'qwen3:32b', messages, tools: opts.tools, stream: false, think: false, options: { num_ctx: 16384, temperature: 0.2 } }, profile.text());
  const r = await fetch((process.env.OLLAMA_URL || 'http://127.0.0.1:11434') + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error); return j.message;
}
