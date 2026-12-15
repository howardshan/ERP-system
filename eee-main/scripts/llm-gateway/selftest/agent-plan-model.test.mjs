// Self-test: does the 32B model pick the right tool, table and rows? FAKE data only.
// Question → decide whether data is needed → which tool / which table → which rows → answer from the result.
import { ok, info, done, cleanup, bundleWithFakes, ollamaReady, MODEL } from './lib.mjs';

try {
  if (!(await ollamaReady())) { ok(false, `local model ${MODEL} is running`); }
  else {
    const m = await bundleWithFakes(`export { runAgentTurn } from '@src/services/supplyChainAgent';`);
    const ask = async (q) => {
      const calls = [];
      const { reply } = await m.runAgentTurn([{ role: 'user', content: q }], 'zh', (e) => { if (e.type === 'tool_call') calls.push({ name: e.name, args: e.args }); });
      const text = reply.content ?? '';
      info(`Q: ${q} → ${calls.map(c => `${c.name}(${JSON.stringify(c.args)})`).join(' → ') || 'no tool'} → ${text.replace(/\s+/g, ' ').slice(0, 160)}`);
      return { text, calls, names: calls.map(c => c.name) };
    };

    let r = await ask('FAKE-RM-01 下一批什么时候到？到多少？');
    ok(r.names.includes('material_plan') && /1,?200/.test(r.text), 'arrival question → material_plan, answers the ETA quantity');

    r = await ask('FAKE-RM-01 未来 14 天按订单要用多少？');
    ok(r.names.includes('material_plan') && /240/.test(r.text), '14-day need → material_plan, answers 240');

    r = await ask('FAKE-RM-01 前年用了多少？');
    const y2 = new Date().getUTCFullYear() - 2;
    ok(r.names.includes('material_plan') && /8,?000/.test(r.text), `usage two years ago (${y2}) → 8000`);

    r = await ask('销售订单 FSO-9002 是哪个客户的？');
    ok(r.names.includes('query_data_table') && /FAKE Dog Mart/.test(r.text), 'question about an imported table → finds the table and the row');

    r = await ask('请购单 FREQ-1 是谁批准的？');
    ok(r.names.includes('query_data_table') && /Manager B/.test(r.text), 'another imported table → right table, right row');

    r = await ask('你好，谢谢你。');
    ok(r.names.length === 0, 'small talk → no data is pulled');

    r = await ask('销售订单 FSO-7777 什么时候出货？');
    ok(!/20\d\d-\d\d-\d\d/.test(r.text.replace(/FSO-7777/g, '')) || /没有|查不到|未找到|找不到/.test(r.text), 'an order that does not exist → says not found, no invented date');
  }
} finally {
  await cleanup();
}
done();
