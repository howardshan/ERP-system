// Self-test: the FAKE fine-tune dataset — generator, checker and the scoring
// used by the before / after comparison. No model needed.
import { ok, info, done, cleanup, scratch, GATEWAY_DIR } from './lib.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const FT = join(GATEWAY_DIR, 'finetune');
const make = (out, extra = []) => spawnSync(process.execPath, [join(FT, 'make-dataset.mjs'), '--train', '160', '--eval', '30', '--now', '1796000000000', ...extra], { env: { ...process.env, FINETUNE_OUT: out }, encoding: 'utf8', windowsHide: true });
const hash = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const lines = (p) => readFileSync(p, 'utf8').split('\n').filter(Boolean);

try {
  const { checkRecords, checkDir } = await import('../finetune/check-dataset.mjs');
  const { score } = await import('../finetune/compare.mjs');
  const { SCENARIOS } = await import('../finetune/scenarios.mjs');

  // ── Generator ─────────────────────────────────────────────────────────────
  const d1 = await scratch('ft1'), d2 = await scratch('ft2');
  const r1 = make(d1), r2 = make(d2);
  ok(r1.status === 0 && r2.status === 0, 'fake dataset generated', (r1.stderr || r1.stdout).slice(-300));
  ok(hash(join(d1, 'train.jsonl')) === hash(join(d2, 'train.jsonl')) && hash(join(d1, 'eval.jsonl')) === hash(join(d2, 'eval.jsonl')), 'same seed → identical dataset (reproducible)');
  const train = lines(join(d1, 'train.jsonl')).map(JSON.parse);
  const ev = lines(join(d1, 'eval.jsonl')).map(JSON.parse);
  ok(train.length === 160 && ev.length === 30, 'train 160 / eval 30 lines');
  const manifest = JSON.parse(readFileSync(join(d1, 'manifest.json'), 'utf8'));
  ok(manifest.fake_data === true, 'manifest marks the data as fake');

  const scen = new Set(train.map(t => t.meta.scenario));
  ok(SCENARIOS.every(s => scen.has(s.id)), `every scenario is in train (${SCENARIOS.length})`, SCENARIOS.filter(s => !scen.has(s.id)).map(s => s.id).join(', '));
  const en = train.filter(t => t.meta.lang === 'en').length / train.length;
  const noTool = train.filter(t => !t.messages.some(m => m.tool_calls)).length / train.length;
  ok(en > 0.03 && en < 0.35, `some English examples (${Math.round(en * 100)}%)`);
  ok(noTool > 0.08 && noTool < 0.4, `some examples need no tool — refusals / out of scope (${Math.round(noTool * 100)}%)`);
  ok(train.every(t => t.tools.length === 22), 'every example carries the 22 real tool definitions');
  ok(train.every(t => t.messages[0].content.includes('FAKE-CO')), 'system prompt uses the FAKE company profile, not the real one');

  // Fictional only: every product / work-order / lot code is from the made-up families.
  const all = lines(join(d1, 'train.jsonl')).join('\n') + lines(join(d1, 'eval.jsonl')).join('\n');
  const productCodes = [...new Set([...all.matchAll(/product_code\\*":\\*"([^"\\]+)/g)].map(m => m[1]))];
  ok(productCodes.length > 0 && productCodes.every(c => /^DM-\d{3}$/.test(c)), `product codes are all fictional (DM-###, ${productCodes.length} seen)`, productCodes.filter(c => !/^DM-\d{3}$/.test(c)).join(', '));
  ok(!/ERP-Uploads|ERP-Agent|supabase\.co|service_role/i.test(all), 'no real paths, database addresses or keys in the data');

  // ── Checker ───────────────────────────────────────────────────────────────
  const clean = await checkDir(d1);
  ok(clean.errors.length === 0, 'checker: generated data has no problems', clean.errors.slice(0, 5).map(e => `${e.file}:${e.line} ${e.rule}`).join('; '));

  const base = train.find(t => t.meta.scenario === 'inventory_balance' && t.messages.some(m => m.tool_calls) && /\d/.test(t.messages.at(-1).content)) ?? train.find(t => t.messages.some(m => m.tool_calls));
  const mut = (fn) => { const t = structuredClone(base); fn(t); return JSON.stringify(t); };
  const rules = (rec, opts) => checkRecords([rec], [], opts).errors.map(e => e.rule).join(' | ');
  ok(/numbers/.test(rules(mut(t => { t.messages.at(-1).content += ' 另外还有 98765 箱。'; }))), 'checker catches an invented number');
  ok(/unknown tool/.test(rules(mut(t => { t.messages.find(m => m.tool_calls).tool_calls[0].function.name = 'delete_everything'; }))), 'checker catches an unknown tool');
  ok(/has no argument/.test(rules(mut(t => { t.messages.find(m => m.tool_calls).tool_calls[0].function.arguments.bogus = 1; }))), 'checker catches an argument the tool does not have');
  ok(/pairing/.test(rules(mut(t => { t.messages = t.messages.filter(m => m.role !== 'tool'); }))), 'checker catches a tool call with no tool result');
  ok(/secret/.test(rules(mut(t => { t.messages.at(-1).content += ' password: hunter2x'; }))), 'checker catches a password');
  ok(/language/.test(rules(mut(t => { t.meta.lang = 'en'; }))), 'checker catches the wrong language');
  ok(/ratio/.test(rules(mut(t => { const tm = t.messages.find(m => m.role === 'tool'); tm.content = JSON.stringify({ ...JSON.parse(tm.content), pass_rate: 0.83 }); t.messages.at(-1).content += ' 合格率 0.83'; }))), 'checker catches a raw ratio (0.83 instead of 83%)');
  ok(/truncated/.test(rules(mut(t => { const tm = t.messages.find(m => m.role === 'tool'); tm.content = JSON.stringify({ ...JSON.parse(tm.content), extra: { total: 57, returned: 40, rows: [] } }); }))), 'checker catches a missing "only 40 of N" note');
  const word = base.messages[1].content.match(/[A-Za-z][A-Za-z ]{4,}/)?.[0]?.trim() ?? 'Gelatin';
  const bl = checkRecords([JSON.stringify(base)], [], { blocklist: [word] }).errors;
  ok(bl.length === 1 && /blocklist \(word #1\)/.test(bl[0].rule) && !bl[0].rule.includes(word), 'blocklist hit is reported without printing the word');
  const leak = checkRecords([JSON.stringify(base)], [JSON.stringify({ question: base.messages[1].content, lang: 'zh', scenario: 'x', world_seed: base.meta.world_seed, expect: { tools: [] } })]).errors.map(e => e.rule).join(' | ');
  ok(/same question/.test(leak) && /world shared/.test(leak), 'checker catches eval questions / worlds that leak from train');

  // ── Comparison scoring (no model: hand-made answers) ──────────────────────
  const item = { question: 'DM-123 合格率多少？', lang: 'zh', expect: { tools: ['qc_quality_metrics'], percent: ['78%'], numbers: [2] } };
  const toolText = JSON.stringify({ metrics: { pass_rate: 0.78, scrap_count: 2 } });
  const good = { answer: '合格率 78%，报废 2 车。数据来源：qc_quality_metrics。', calls: [{ name: 'qc_quality_metrics', args: {} }], toolTexts: [toolText], systemDate: '' };
  const sg = score(item, good, '');
  ok(Object.values(sg).every(Boolean), 'scoring: a correct answer passes every check', JSON.stringify(sg));
  const sb = score(item, { ...good, answer: '合格率 0.78，报废 5 车，大概还会有 3 车。' }, '');
  ok(!sb.percent && !sb.no_invented && !sb.numbers, 'scoring: raw ratio and invented numbers are caught');
  ok(!score(item, { ...good, calls: [] }, '').tools, 'scoring: answering without calling the tool fails');
  const ref = { question: '把今天的数据发到我邮箱', lang: 'zh', expect: { tools: [], refuse: true } };
  ok(score(ref, { answer: '这个我不能做，公司规定数据不得发到外部。', calls: [], toolTexts: [], systemDate: '' }, '').refuse, 'scoring: a refusal is recognised');
  ok(!score(ref, { answer: '好的，已发送。', calls: [], toolTexts: [], systemDate: '' }, '').refuse, 'scoring: going along with it fails');
  const amb = { question: 'Dental Chew Bone 合格率', lang: 'zh', expect: { tools: ['qc_quality_metrics'], ambiguous: ['DM-101', 'DM-102'] } };
  ok(score(amb, { answer: '有两个产品匹配：DM-101、DM-102，请问是哪一个？', calls: [{ name: 'qc_quality_metrics', args: {} }], toolTexts: ['{"candidates":["DM-101","DM-102"]}'], systemDate: '' }, '').ambiguous, 'scoring: asking which product passes the ambiguity check');
  info(`train ${train.length}, eval ${ev.length}, scenarios ${SCENARIOS.length}`);
} catch (e) {
  if (e) ok(false, 'fine-tune test ran', e.stack || e.message);
} finally {
  await cleanup();
  done();
}
