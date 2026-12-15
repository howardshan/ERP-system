// Self-test: AI agent conversation memory (agentMemory.ts) — logic only, FAKE
// conversation and a FAKE summariser (no model, no database).
import { ok, done, cleanup, bundleWithFakes } from './lib.mjs';

try {
  const m = await bundleWithFakes(`export * from '@src/services/agentMemory';`);
  const big = (n, tag) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ sku: `FAKE-${tag}-${i}`, qty: i * 7, lot: `FL-${i}` })));
  const turn = (i, rows = 80, long = false) => [
    { role: 'user', content: `第 ${i} 个问题：FAKE-${i} 还有多少？` },
    { role: 'assistant', content: '', tool_calls: [{ function: { name: 'get_inventory_balance', arguments: { query: `FAKE-${i}` } } }] },
    { role: 'tool', tool_name: 'get_inventory_balance', content: big(rows, i) },
    { role: 'assistant', content: `FAKE-${i} 现有 ${i * 100} lb。` + (long ? '\n' + Array.from({ length: 150 }, (_, k) => `| FL-${i}-${k} | 批次明细 ${k} | ${k * 3} lb |`).join('\n') : '') },
  ];

  // Token estimate
  ok(m.estimateTokens('abcdefgh') === 2 && m.estimateTokens('原料库存') === 4, 'token estimate: ~4 latin characters or 1 Chinese character per token');

  // Turns and tool-result trimming
  const hist = [...turn(1), ...turn(2), ...turn(3)];
  ok(m.splitTurns(hist).length === 3, 'history splits into turns at each question');
  const trimmed = m.trimOldToolResults(hist);
  const tools = trimmed.filter(x => x.role === 'tool');
  ok(tools[0].content.length < 600 && tools[1].content.length < 600, 'tool results of earlier turns are shortened');
  ok(tools[2].content === hist[10].content, 'the latest turn keeps its tool result word for word');
  ok(trimmed.filter(x => x.role !== 'tool').every((x, i) => x.content === hist.filter(y => y.role !== 'tool')[i].content), 'questions and answers are never changed');

  // Compaction with a fake summariser
  const seen = [];
  const fakeSummarize = async (msgs) => { seen.push(msgs); return `- 摘要 ${seen.length}：问过 FAKE-1、FAKE-2`; };
  const small = { summary: null, history: [...turn(1, 3), ...turn(2, 3)], summarizedTurns: 0 };
  const r1 = await m.prepare(small, fakeSummarize);
  ok(!r1.compacted && seen.length === 0, 'a short chat is not summarised');

  const long = { summary: null, history: Array.from({ length: 8 }, (_, i) => turn(i + 1, 120, true)).flat(), summarizedTurns: 0 };
  ok(m.contextTokens(long) > m.HISTORY_BUDGET, 'the long fake chat is over budget before preparing');
  const r2 = await m.prepare(long, fakeSummarize);
  ok(r2.compacted && seen.length >= 1, 'a long chat is summarised');
  ok(m.splitTurns(r2.mem.history).length <= m.KEEP_TURNS, 'only the last turns stay word for word', `${m.splitTurns(r2.mem.history).length}`);
  ok(m.splitTurns(r2.mem.history).at(-1)[0].content.includes('第 8 个问题'), 'the newest turn is kept');
  ok(r2.mem.summary?.includes('摘要') && r2.mem.summarizedTurns >= 6, 'the summary and the folded-turn count are kept', `${r2.mem.summarizedTurns}`);
  ok(m.contextTokens(r2.mem) <= m.HISTORY_BUDGET, 'after preparing, the memory fits the budget', `${m.contextTokens(r2.mem)}`);

  const prompt = seen[0][0].content;
  ok(seen[0].length === 1 && seen[0][0].role === 'user', 'the summary request has no system message (the gateway adds no agent profile)');
  ok(prompt.includes('第 1 个问题') && prompt.includes('FAKE-1 现有 100 lb'), 'the summariser gets the old questions and answers');
  ok(!prompt.includes('FL-100'), 'the summariser does not get whole tool results', 'long tool rows leaked');
  ok(/Never add facts/.test(prompt), 'the summariser is told not to add facts');

  // A second compaction merges the previous summary
  const r3 = await m.compact({ ...r2.mem, history: [...r2.mem.history, ...turn(9, 3), ...turn(10, 3)] }, fakeSummarize);
  ok(seen.at(-1)[0].content.includes(r2.mem.summary), 'the next summary is built on the previous one');
  ok(r3.summarizedTurns > r2.mem.summarizedTurns, 'folded-turn count keeps growing');

  // Empty summary is an error, not silent forgetting
  let threw = false;
  try { await m.compact(long, async () => '  '); } catch { threw = true; }
  ok(threw, 'an empty summary is an error (nothing is forgotten silently)');

  ok(m.memoryPrompt(null) === '' && m.memoryPrompt('- x').includes('- x'), 'memory prompt only when there is a summary');
} finally {
  await cleanup();
}
done();
