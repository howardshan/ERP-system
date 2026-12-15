// Self-test: AI agent memory with the local 32B model — FAKE conversation only.
// Checks the model's summary keeps the facts, and that a follow-up question is
// answered from the summary after the old turns were folded away.
import { ok, info, done, cleanup, bundleWithFakes, ollamaReady, MODEL } from './lib.mjs';

try {
  if (!(await ollamaReady())) { ok(false, `local model ${MODEL} is running`); }
  else {
    const m = await bundleWithFakes(`
      export * from '@src/services/agentMemory';
      export { runAgentTurn } from '@src/services/supplyChainAgent';
      export { ollamaChat } from '@fake-erp';
    `);
    const summarize = async (msgs) => (await m.ollamaChat(msgs)).content ?? '';
    const history = [
      { role: 'user', content: 'FAKE-B200 鸡肉粉还够用几个月？' },
      { role: 'assistant', content: 'FAKE-B200 现有 1,234 lb，近 3 个月平均每月用 600 lb，大约够 2.1 个月。' },
      { role: 'user', content: '它的在途采购单是哪张？' },
      { role: 'assistant', content: 'FAKE-B200 有一张未到齐的采购单 FPO-77，供应商 FAKE Poultry Co，还差 2,000 lb。' },
      { role: 'user', content: '好的，另外 FAKE-C300 呢？' },
      { role: 'assistant', content: 'FAKE-C300 现有 50 lb，没有在途采购单。' },
      { role: 'user', content: '谢谢。' },
      { role: 'assistant', content: '不客气。' },
    ];
    const mem = await m.compact({ summary: null, history, summarizedTurns: 0 }, summarize, 1);
    info(`summary: ${mem.summary.replace(/\s+/g, ' ').slice(0, 300)}`);
    ok(/FAKE-B200/.test(mem.summary) && /FPO-77/.test(mem.summary), 'the model summary keeps item code and PO number');
    ok(/1,?234/.test(mem.summary) && /FAKE-C300/.test(mem.summary), 'the model summary keeps the numbers and the other item');
    ok(!/FPO-(?!77)\d+/.test(mem.summary), 'the summary does not invent other PO numbers');

    const { reply } = await m.runAgentTurn([...mem.history, { role: 'user', content: '我们最开始问的那个原料，它的在途采购单号是什么？只回答单号。' }], 'zh', () => {}, undefined, m.memoryPrompt(mem.summary));
    info(`follow-up answer: ${reply.content.replace(/\s+/g, ' ').slice(0, 200)}`);
    ok(/FPO-77/.test(reply.content), 'a follow-up about an early turn is answered from memory');
  }
} finally {
  await cleanup();
}
done();
