/**
 * Build a FAKE fine-tune dataset for the Supply Chain agent.
 *
 *   npm run agent:ft-make -- [--train 600] [--eval 100] [--seed 42] [--en 0.15] [--out dir] [--now ms]
 *
 * Every example comes from a fictional world (world.mjs). The tool results are
 * produced by the REAL agent tools (bundled against fake-world.ts), so their
 * shape is exactly what the model sees in production. Nothing here touches the
 * real database, the file library or C:\ERP-Agent.
 *
 * Output (default scripts/llm-gateway/finetune/out/, not committed):
 *   train.jsonl  one conversation per line: { messages, tools, meta }
 *                messages: system → user → assistant(tool_calls) → tool … → assistant
 *   eval.jsonl   held-out questions: { question, lang, scenario, world_seed, now, expect, reference }
 *                (eval worlds use other seeds; the last wording of every question is eval-only)
 *   manifest.json counts per split / scenario / language
 */
import { loadAgent, systemContent, runTool, flags, OUT_DIR } from './shared.mjs';
import { makeWorld, rng } from './world.mjs';
import { SCENARIOS } from './scenarios.mjs';
import { cleanup } from '../selftest/lib.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const f = flags();
const N = { train: Number(f.train ?? 600), eval: Number(f.eval ?? 100) };
const SEED = Number(f.seed ?? 42);
const EN = Number(f.en ?? 0.15);
const OUT = typeof f.out === 'string' ? f.out : OUT_DIR;
const NOW = f.now ? Number(f.now) : Date.now();

const a = await loadAgent();
const toolDefs = a.AGENT_TOOLS.map(t => t.def);
const totalWeight = SCENARIOS.reduce((n, s) => n + s.weight, 0);
const pickScenario = (r) => { let x = r.next() * totalWeight; for (const s of SCENARIOS) { if ((x -= s.weight) < 0) return s; } return SCENARIOS.at(-1); };

/** One example: world → question → real tool calls → answer. */
async function example(split, worldSeed) {
  const r = rng(worldSeed ^ 0x9e3779b9);
  const s = pickScenario(r);
  const lang = r.next() < EN ? 'en' : 'zh';
  const w = makeWorld(worldSeed, NOW);
  globalThis.__FT_WORLD = w;
  const b = s.build(w, r, lang, split);
  if (!b) return null;
  const results = [];
  const turns = [];
  for (const turn of b.calls) {
    const out = [];
    for (const c of turn) { const res = await runTool(a, c.name, c.args); results.push(res); out.push({ ...c, res }); }
    turns.push(out);
  }
  return { s, lang, w, b, results, turns, answer: b.answer(results) };
}

const stats = { train: {}, eval: {} };
const lines = { train: [], eval: [] };
for (const split of ['train', 'eval']) {
  let seed = SEED * 1_000_003 + (split === 'eval' ? 7_777_777 : 0);
  while (lines[split].length < N[split]) {
    const e = await example(split, seed++);
    if (!e) continue;
    const key = `${e.s.id}/${e.lang}`;
    stats[split][key] = (stats[split][key] ?? 0) + 1;
    if (split === 'train') {
      const messages = [{ role: 'system', content: systemContent(a, e.lang) }, { role: 'user', content: e.b.q }];
      for (const turn of e.turns) {
        messages.push({ role: 'assistant', content: '', tool_calls: turn.map(c => ({ type: 'function', function: { name: c.name, arguments: c.args } })) });
        for (const c of turn) messages.push({ role: 'tool', name: c.name, content: JSON.stringify(c.res) });
      }
      messages.push({ role: 'assistant', content: e.answer });
      lines.train.push(JSON.stringify({ messages, tools: toolDefs, meta: { scenario: e.s.id, lang: e.lang, world_seed: e.w.seed, derived: e.b.derived?.(e.results) ?? [] } }));
    } else {
      lines.eval.push(JSON.stringify({ question: e.b.q, lang: e.lang, scenario: e.s.id, world_seed: e.w.seed, now: NOW, expect: e.b.expect(e.results), reference: e.answer, derived: e.b.derived?.(e.results) ?? [] }));
    }
  }
}

await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, 'train.jsonl'), lines.train.join('\n') + '\n');
await writeFile(join(OUT, 'eval.jsonl'), lines.eval.join('\n') + '\n');
await writeFile(join(OUT, 'manifest.json'), JSON.stringify({ fake_data: true, created_at: new Date(NOW).toISOString(), seed: SEED, counts: { train: lines.train.length, eval: lines.eval.length }, by_scenario: stats, tools: toolDefs.length }, null, 2));
await cleanup();
console.log(`fake dataset written: train ${lines.train.length}, eval ${lines.eval.length}, scenarios ${SCENARIOS.length}`);
console.log(`folder: ${OUT}`);
