/**
 * Check a fine-tune dataset before training.
 *
 *   npm run agent:ft-check -- [--dir folder] [--blocklist file]
 *
 * Train rules (each failure names file + line + rule, never the data itself):
 *   format     system → user → … → assistant answer; JSON parses
 *   tool       every tool call names a real tool, args exist in its schema, enum values valid
 *   pairing    every tool call is answered by a tool message, in order
 *   numbers    every number in the answer appears in what the model could see
 *              (tool results, the question, tool definitions) or in meta.derived
 *   ratio      a ratio from a tool (0.78) is written as a percentage, not raw
 *   truncated  when a tool returned only part of the rows, the answer says the total
 *   language   zh answers are in Chinese; en answers have no Chinese
 *   no-tool    an answer without tool calls has no numbers of its own
 *   secret     nothing that looks like a key, token or password
 *   blocklist  optional local file of words that must never appear (e.g. real
 *              names); only line numbers are printed, never the word
 * Eval rules: fields present, no question also in train, worlds not shared with train.
 */
import { readFile } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const NUM = /\d+(?:\.\d+)?/g;
const CJK = /[一-鿿]/g;
const SECRET = /(sk-[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}|service_role|-----BEGIN [A-Z ]*PRIVATE KEY|password\s*[:=]\s*\S+|密码\s*[:：是为]\s*(?!多少|什么)\S{4,})/i;

export const nums = (text) => (String(text).match(NUM) ?? []).map(Number);
export function allowedSet(texts, derived = []) {
  const s = new Set();
  const add = (n) => { s.add(Math.abs(n)); s.add(Math.round(Math.abs(n) * 1000) / 10); };
  for (const t of texts) for (const n of nums(t)) add(n);
  for (const n of derived) add(n);
  return s;
}
function ratios(v, out = []) {
  if (Array.isArray(v)) v.forEach(x => ratios(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (/rate/.test(k) && typeof x === 'number' && x > 0 && x < 1) out.push(x); else ratios(x, out); }
  return out;
}
function partial(v, out = []) {
  if (Array.isArray(v)) v.forEach(x => partial(x, out));
  else if (v && typeof v === 'object') { if (typeof v.total === 'number' && typeof v.returned === 'number' && v.total > v.returned) out.push(v.total); for (const x of Object.values(v)) partial(x, out); }
  return out;
}

/** Check parsed lines. Returns { errors: [{ file, line, rule }], stats }. */
export function checkRecords(trainLines, evalLines = [], { blocklist = [] } = {}) {
  const errors = [];
  const err = (file, line, rule) => errors.push({ file, line, rule });
  const stats = { train: trainLines.length, eval: evalLines.length, no_tool: 0, en: 0, tool_calls: 0, scenarios: {} };
  const trainQs = new Set();
  const trainSeeds = new Set();
  const block = blocklist.map(w => w.trim().toLowerCase()).filter(Boolean);
  const checkBlock = (file, line, raw) => { const low = raw.toLowerCase(); block.forEach((w, i) => { if (low.includes(w)) err(file, line, `blocklist (word #${i + 1})`); }); };

  trainLines.forEach((raw, idx) => {
    const line = idx + 1;
    let rec;
    try { rec = JSON.parse(raw); } catch { return err('train', line, 'format: not JSON'); }
    checkBlock('train', line, raw);
    if (SECRET.test(raw)) err('train', line, 'secret');
    const m = rec.messages;
    if (!Array.isArray(m) || m.length < 3 || m[0].role !== 'system' || m[1].role !== 'user') return err('train', line, 'format: must start system → user');
    const last = m.at(-1);
    if (last.role !== 'assistant' || last.tool_calls?.length || !String(last.content ?? '').trim()) return err('train', line, 'format: must end with an assistant answer');
    const tools = new Map((rec.tools ?? []).map(t => [t.function.name, t.function.parameters?.properties ?? {}]));
    stats.scenarios[rec.meta?.scenario ?? '?'] = (stats.scenarios[rec.meta?.scenario ?? '?'] ?? 0) + 1;
    if (rec.meta?.lang === 'en') stats.en++;
    if (rec.meta?.world_seed != null) trainSeeds.add(rec.meta.world_seed);
    trainQs.add(String(m[1].content).trim());

    // Tool calls, their arguments and their answers.
    const seen = [];
    const results = [];
    let pending = [];
    for (let i = 2; i < m.length - 1; i++) {
      const x = m[i];
      if (x.role === 'assistant') {
        if (pending.length) err('train', line, 'pairing: tool call without a tool message');
        if (!x.tool_calls?.length) { err('train', line, 'format: assistant turn in the middle has no tool call'); continue; }
        for (const c of x.tool_calls) {
          const name = c.function?.name;
          const props = tools.get(name);
          stats.tool_calls++;
          if (!props) { err('train', line, `tool: unknown tool ${name}`); continue; }
          for (const [k, v] of Object.entries(c.function.arguments ?? {})) {
            if (!(k in props)) err('train', line, `tool: ${name} has no argument ${k}`);
            else if (props[k].enum && !props[k].enum.includes(v)) err('train', line, `tool: ${name}.${k} value not allowed`);
          }
          pending.push(name);
          seen.push(name);
        }
      } else if (x.role === 'tool') {
        const want = pending.shift();
        if (!want) err('train', line, 'pairing: tool message without a call');
        else if (x.name !== want) err('train', line, 'pairing: tool message for the wrong tool');
        try { results.push(JSON.parse(x.content)); } catch { results.push(x.content); }
      } else err('train', line, `format: unexpected role ${x.role}`);
    }
    if (pending.length) err('train', line, 'pairing: tool call without a tool message');
    if (!seen.length) stats.no_tool++;

    const answer = String(last.content);
    const toolTexts = m.filter(x => x.role === 'tool').map(x => x.content);
    const allowed = allowedSet([...toolTexts, m[1].content, JSON.stringify(rec.tools ?? [])], rec.meta?.derived ?? []);
    const bad = nums(answer).filter(n => !allowed.has(Math.abs(n)));
    if (bad.length) err('train', line, `numbers: ${bad.length} number(s) not found in tool results or question`);
    for (const r of ratios(results)) if (answer.includes(String(r)) && !answer.includes('%')) err('train', line, 'ratio: raw ratio instead of a percentage');
    for (const t of partial(results)) if (!answer.includes(String(t))) err('train', line, 'truncated: answer does not say the total');
    const cjk = (answer.match(CJK) ?? []).length;
    if (rec.meta?.lang === 'en' && cjk) err('train', line, 'language: Chinese in an English answer');
    if (rec.meta?.lang !== 'en' && cjk < 5) err('train', line, 'language: answer is not in Chinese');
    if (!seen.length) {
      const own = nums(answer).filter(n => !nums(m[1].content).includes(n));
      if (own.length) err('train', line, 'no-tool: answer has numbers without any tool call');
    }
  });

  evalLines.forEach((raw, idx) => {
    const line = idx + 1;
    let rec;
    try { rec = JSON.parse(raw); } catch { return err('eval', line, 'format: not JSON'); }
    checkBlock('eval', line, raw);
    if (SECRET.test(raw)) err('eval', line, 'secret');
    if (!rec.question || !rec.lang || !rec.scenario || rec.world_seed == null || !rec.expect || !Array.isArray(rec.expect.tools)) return err('eval', line, 'format: missing field');
    if (trainQs.has(String(rec.question).trim())) err('eval', line, 'leak: same question is in train');
    if (trainSeeds.has(rec.world_seed)) err('eval', line, 'leak: world shared with train');
  });
  return { errors, stats };
}

export async function checkDir(dir, opts = {}) {
  const read = async (f) => (existsSync(join(dir, f)) ? (await readFile(join(dir, f), 'utf8')).split('\n').filter(Boolean) : []);
  return checkRecords(await read('train.jsonl'), await read('eval.jsonl'), opts);
}

// ── CLI ─────────────────────────────────────────────────────────────────────
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { flags, OUT_DIR } = await import('./shared.mjs');
  const f = flags();
  const dir = typeof f.dir === 'string' ? f.dir : OUT_DIR;
  const bl = typeof f.blocklist === 'string' ? f.blocklist : process.env.FINETUNE_BLOCKLIST;
  const blocklist = bl && existsSync(bl) ? readFileSync(bl, 'utf8').split(/\r?\n/) : [];
  const { errors, stats } = await checkDir(dir, { blocklist });
  console.log(`train ${stats.train}, eval ${stats.eval}; no-tool answers ${stats.no_tool}, English ${stats.en}, tool calls ${stats.tool_calls}${blocklist.length ? `; blocklist words ${blocklist.filter(Boolean).length}` : ''}`);
  console.log(`scenarios: ${Object.entries(stats.scenarios).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  const byRule = errors.reduce((acc, e) => ((acc[e.rule] ??= []).push(`${e.file}:${e.line}`), acc), {});
  for (const [rule, where] of Object.entries(byRule)) console.log(`FAIL ${rule} — ${where.length}× (${where.slice(0, 8).join(', ')}${where.length > 8 ? ' …' : ''})`);
  console.log(errors.length ? `${errors.length} problem(s)` : 'OK: no problems found');
  process.exitCode = errors.length ? 1 : 0;
}
