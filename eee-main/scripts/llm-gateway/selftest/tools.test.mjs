// Self-test: the agent's read-only tools, run against FAKE ERP data.
import { ok, info, done, cleanup, bundleWithFakes } from './lib.mjs';

try {
  const m = await bundleWithFakes(`
    export { PROCESS_TOOLS } from '@src/services/supplyChainTools';
    export { AGENT_TOOL_NAMES, withDayCounts } from '@src/services/supplyChainAgent';
    export { calls } from '@fake-erp';
  `);
  const tool = (n) => m.PROCESS_TOOLS.find(t => t.def.function.name === n);
  const run = (n, a = {}) => tool(n).run(a);

  ok(m.PROCESS_TOOLS.length === 11, 'QC / packaging / production tools registered', `got ${m.PROCESS_TOOLS.length}`);
  ok(m.AGENT_TOOL_NAMES.length === 17, 'agent sees 17 tools (6 warehouse + 11)', `got ${m.AGENT_TOOL_NAMES.length}`);
  info(`tools: ${m.AGENT_TOOL_NAMES.join(', ')}`);

  const o = await run('qc_today_overview');
  ok(o.waiting_for_test === 2 && o.on_hold === 1 && o.hold_carts.rows[0].cart === 'FWO-101-004', 'qc_today_overview');

  const p = await run('pipeline_by_product', { query: 'bone' });
  ok(p.total === 1 && p.rows[0].product_code === 'FAKE-002', 'pipeline_by_product filters by name');

  const w = await run('pipeline_by_work_order', { query: 'FWO-100' });
  ok(w.rows[0]?.work_order_no === 'FWO-100' && w.rows[0].dispatched === 10, 'pipeline_by_work_order');

  const f = await run('qc_recent_results', { days: 99 });
  ok(f.days === 14, 'qc_recent_results caps days at 14', `days=${f.days}`);
  ok(f.total === 2 && f.still_open === 1, 'qc_recent_results counts open fails');
  const fo = await run('qc_recent_results', { days: 2, open_only: true });
  ok(fo.total === 1 && fo.rows[0].outcome === 'open', 'qc_recent_results open_only');

  const d = await run('drying_exit_forecast');
  ok(Array.isArray(d) && d[0].group === 'overdue' && d[1].carts === 8, 'drying_exit_forecast');

  const h = await run('cart_history', { cart_code: 'FWO-100-001' });
  ok(h.found && h.dry_room_stays.length === 1 && h.inspections[0].result === 'pass' && !('events' in h), 'cart_history (no raw events)');
  ok((await run('cart_history', { cart_code: 'NOPE' })).found === false, 'cart_history unknown cart → found:false');

  const q = await run('qc_quality_metrics', { product: 'FAKE-001', from_date: '2026-01-01' });
  ok(q.product?.code === 'FAKE-001' && q.metrics.pass_rate === 0.9, 'qc_quality_metrics');
  const amb = await run('qc_quality_metrics', { product: 'dental' });
  ok(amb.ambiguous === true && amb.candidates.length === 2, 'qc_quality_metrics ambiguous product → candidates');
  ok(typeof (await run('qc_quality_metrics', { product: 'zzz' })).error === 'string', 'qc_quality_metrics unknown product → error');

  const inv = await run('packaging_inventory');
  ok(inv.totals.carts === 15 && inv.totals.red === 1, 'packaging_inventory totals');

  const pq = await run('packaging_queue', { product: 'chew' });
  ok(pq.rows.map(r => r.cart).join() === 'FWO-090-001,FWO-095-002,FWO-100-009', 'packaging_queue FIFO order');
  ok(pq.rows.map(r => r.aging).join() === 'red,yellow,green', 'packaging_queue aging tiers (16d red, 11d yellow, 3d green)');
  ok((await run('packaging_queue', { product: 'fake' })).ambiguous === true, 'packaging_queue ambiguous product');

  const wo = await run('production_work_orders', { status: 'all', query: 'bone' });
  ok(wo.total === 1 && wo.rows[0].work_order === 'FWO-090', 'production_work_orders');

  const dr = await run('production_daily_report', { date: '2026-01-01' });
  ok(dr.total === 2 && dr.shift_totals['1st'].output === 100 && !dr.shift_totals['3rd'], 'production_daily_report shift totals');
  ok(typeof (await run('production_daily_report', { date: 'bad' })).error === 'string', 'production_daily_report rejects bad date');

  const dc = m.withDayCounts({ released_at: new Date(Date.now() - 3 * 86400000).toISOString() });
  ok(dc.released_at_days_ago === 3, 'withDayCounts adds *_days_ago', JSON.stringify(dc));
} catch (e) {
  ok(false, 'tools test ran', e.stack || e.message);
} finally {
  await cleanup();
  done();
}
