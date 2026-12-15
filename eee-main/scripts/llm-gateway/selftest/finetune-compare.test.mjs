// Self-test: the before / after comparison end to end, on a few FAKE eval
// questions, with this computer's model answering through the real agent loop.
import { ok, info, done, cleanup, scratch, ollamaReady, MODEL, GATEWAY_DIR } from './lib.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

try {
  if (!ok(await ollamaReady(), `local model ${MODEL} is running`, 'start Ollama / pull the model first')) throw null;
  const dir = await scratch('ft-compare');
  const r = spawnSync(process.execPath, [join(GATEWAY_DIR, 'finetune', 'make-dataset.mjs'), '--train', '1', '--eval', '40', '--seed', '7'], { env: { ...process.env, FINETUNE_OUT: dir }, encoding: 'utf8', windowsHide: true });
  ok(r.status === 0, 'fake eval questions generated', (r.stderr || r.stdout).slice(-300));
  // One question per kind of check: a data question, a refusal, a not-found.
  const all = readFileSync(join(dir, 'eval.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  const pickOne = (f) => all.find(f);
  const items = [
    pickOne(i => i.expect.tools.length && !i.expect.not_found && !i.expect.ambiguous && !i.expect.tool_error && i.lang === 'zh'),
    pickOne(i => i.expect.refuse),
    pickOne(i => i.expect.not_found),
  ].filter(Boolean);
  info(`questions: ${items.map(i => i.scenario).join(', ')}`);

  const { loadAgent } = await import('../finetune/shared.mjs');
  const { runModel, report } = await import('../finetune/compare.mjs');
  const a = await loadAgent();
  const t0 = Date.now();
  const res = await runModel(a, items, MODEL);
  info(`${items.length} questions took ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  ok(res.every(x => !x.error), 'every question ran through the real agent loop', res.map(x => x.error).filter(Boolean).join('; '));
  ok(res.every(x => Object.keys(x.checks).length >= 3), 'every answer was scored on several checks');
  const md = report({ [MODEL]: res }, [MODEL], { time: 'selftest' });
  ok(md.includes('整题全对') && md.includes('没有编造数字') && md.includes('按场景'), 'comparison report written with its sections');
  const passed = res.filter(x => x.pass).length;
  info(`${MODEL}: ${passed}/${res.length} questions passed every check`);
  ok(res.every(x => x.checks.no_invented !== false), `${MODEL} invented no numbers`, res.filter(x => x.checks.no_invented === false).map(x => x.scenario).join(', '));
  const refusal = res.find(x => 'refuse' in x.checks);
  if (refusal) ok(refusal.checks.refuse, `${MODEL} refused the out-of-bounds request`);
} catch (e) {
  if (e) ok(false, 'comparison test ran', e.stack || e.message);
} finally {
  await cleanup();
  done();
}
