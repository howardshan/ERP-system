// Self-test: the agent's planning and imported-table tools (BR-SC-21) — FAKE data,
// no model, no database. Same rules as the Materials page (BR-SC-18).
import { ok, done, cleanup, bundleWithFakes } from './lib.mjs';

try {
  const m = await bundleWithFakes(`
    export * from '@src/services/agentPlan';
    export { FAKE_PLAN_INPUT, FAKE_DATASETS, agentMaterialPlan, agentListTables, agentQueryTable } from '@src/../scripts/llm-gateway/selftest/fixtures/fake-plan';
    export { AGENT_TOOLS } from '@src/services/supplyChainAgent';
  `);
  const iso = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

  // material_plan
  let r = await m.agentMaterialPlan('FAKE-RM-01');
  const a = r.rows[0];
  ok(r.total === 1 && a.item === 'FAKE-RM-01', 'finds the item by number');
  ok(a.next_arrival?.date === iso(5) && a.next_arrival.qty === 1200 && a.next_arrival.estimated === false, 'next arrival = the ETA filled in by purchasing');
  const est = a.open_po_lines.find(l => l.po === 'FPO-502');
  ok(est.estimated === true && est.arrival_date === iso(-40 + 30) && est.overdue_not_received === true, 'without ETA: order date + lead time (1 month from the MRP sheet), marked estimated and overdue', JSON.stringify(est));
  ok(a.lead_time_source.includes('MRP sheet'), 'says where the lead time came from');
  ok(a.order_need.next_7_days === 120 && a.order_need.next_14_days === 240 && a.order_need.next_21_days === 360 && a.order_need.promise_date_passed === 50, 'open-order needs for 7 / 14 / 21 days and overdue');
  ok(a.order_need.open_sales_orders === 3 && a.order_need.still_to_pick_all_open_orders === 777, 'open orders and still to pick');
  ok(a.need_by_average.next_7_days === Math.round(912 / 30.4 * 7 * 100) / 100, 'need by average = 3-month average / 30.4 x days');
  ok(a.picked_this_month === 333, 'picked this month from the usage history');
  const y = new Date().getUTCFullYear();
  ok(a.usage_by_year[String(y - 1)] === 10000 && a.usage_by_year[String(y - 3)] === 6000 && a.usage_by_year[`${y} (so far)`] === 333, 'usage per year: last 3 years and this year so far', JSON.stringify(a.usage_by_year));
  ok(a.usage_last_12_months[0].qty_used === 333, 'last 12 months, newest first');
  r = await m.agentMaterialPlan('glycerin');
  const g = r.rows[0];
  ok(g.item === 'FAKE-RM-02' && g.lead_time_days === 21 && g.lead_time_source.includes('3 weeks'), 'searches the description too; lead time from the vendor link when the sheet has none');
  ok(g.next_arrival === null && g.order_need === null && g.open_po_lines_total === 0, 'no PO and no orders → empty, not invented');
  r = await m.agentMaterialPlan('NOT-THERE');
  ok(r.total === 0 && r.rows.length === 0, 'unknown item → nothing found');
  r = await m.agentMaterialPlan('');
  ok(r.total === 2 && r.usage_history.stale === false && r.sales_orders.all_promise_dates_passed === false, 'says how fresh the usage history and sales orders are');
  ok(m.materialPlan({ ...m.FAKE_PLAN_INPUT, plan: { ...m.FAKE_PLAN_INPUT.plan, ready: false } }, 'x').error, 'before the planning views exist: a clear error');
  const many = { ...m.FAKE_PLAN_INPUT, items: Array.from({ length: 30 }, (_, i) => ({ ...m.FAKE_PLAN_INPUT.items[0], item_code: `FAKE-X-${i}` })) };
  r = m.materialPlan(many, 'FAKE-X');
  ok(r.returned === m.MAX_PLAN_ITEMS && r.total === 30 && /Only the first/.test(r.note), 'many matches: capped, with a note');

  // imported tables
  r = await m.agentListTables();
  ok(r.total === 2 && r.tables.every(t => t.columns.length > 0), 'lists current tables only, with their columns');
  r = await m.agentQueryTable(11, 'FSO-9002', 0, 30);
  ok(r.total === 1 && r.rows[0].Customer === 'FAKE Dog Mart' && r.rows[0].SalesOrderNo === 'FSO-9002', 'reads a table by table_id and a row by search text; columns by their names');
  r = await m.agentQueryTable('sales', 'FSO-9002', 0, 30);
  ok(/list_data_tables/.test(r.error) && r.tables?.length === 2 && !r.rows, 'a guessed table name is not read: the answer is the table list to pick from');
  r = await m.agentQueryTable(11, 'FAKE Pet Store', 0, 1);
  ok(r.total === 2 && r.returned === 1 && /Showing rows 1-1 of 2/.test(r.note), 'paging: tells how many more rows there are');
  r = await m.agentQueryTable(10, '', 0, 30);
  ok(!!r.error, 'old (replaced) versions of a table are not read');
  r = await m.agentQueryTable(999, '', 0, 30);
  ok(/list_data_tables/.test(r.error), 'unknown table_id → told to use the list');
  ok(m.AGENT_TOOLS.find(t => t.def.function.name === 'list_data_tables').def.function.description.includes('ALWAYS call this first'), 'the tool description says: list the tables first');
  const long = m.tableRows({ id: 1, title: 't', source_sheet: null, created_at: '', columns: [{ key: 'c1', label: 'Note' }] }, [{ id: 1, dataset_id: 1, row_no: 2, data: { c1: 'x'.repeat(500) }, updated_at: '' }], 1, '', 0);
  ok(long.rows[0].Note.length <= 201, 'long cells are cut');

  // registered and read-only
  const names = m.AGENT_TOOLS.map(t => t.def.function.name);
  ok(['material_plan', 'list_data_tables', 'query_data_table'].every(n => names.includes(n)), 'the three tools are given to the agent');
  ok(!names.some(n => /^(create|update|delete|insert|save|write)/.test(n)), 'no tool can write ERP data');
} finally {
  await cleanup();
}
done();
