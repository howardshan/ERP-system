// Self-test runner — reads SELFTEST.md and runs its steps in order.
//
//   npm run agent:selftest          all steps
//   npm run agent:selftest -- 2     only step 2
//
// The gateway uses the same runner for  GET /selftest  and  POST /selftest/run.
// A step is a "## <n>. <title>" section with a line  脚本：`<name>.test.mjs`.
// Only *.test.mjs files inside this folder can run, each in its own Node
// process (which turns on the network lock through lib.mjs).

import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PLAN_FILE = join(HERE, 'SELFTEST.md');
const REPO_DIR = resolve(HERE, '..', '..', '..');
const MAX_LINES = 300;

/** Parse SELFTEST.md into steps. */
export function loadPlan() {
  const md = readFileSync(PLAN_FILE, 'utf8').replace(/\r\n/g, '\n');
  const steps = [];
  for (const sec of md.split(/^## /m).slice(1)) {
    const [head, ...rest] = sec.split('\n');
    const m = head.match(/^(\d+)\.\s*(.+)$/);
    const body = rest.join('\n').split(/^---$/m)[0];
    const script = body.match(/脚本：`([\w.-]+\.test\.mjs)`/)?.[1];
    if (!m || !script) continue;
    steps.push({
      id: Number(m[1]),
      title: m[2].trim(),
      script,
      needs_model: /需要本地模型：是/.test(body),
      timeout_ms: Number(body.match(/超时：(\d+)\s*分钟/)?.[1] ?? 5) * 60_000,
      description: body.split('\n').filter(l => l.trim() && !/脚本：`/.test(l)).join('\n').trim(),
      exists: existsSync(join(HERE, script)),
    });
  }
  return steps;
}

function runStep(step, onLine) {
  return new Promise((resolveStep) => {
    if (!step.exists) { onLine(`FAIL script not found: ${step.script}`); return resolveStep(1); }
    const child = spawn(process.execPath, [join(HERE, step.script)], { cwd: REPO_DIR, env: process.env });
    const timer = setTimeout(() => { onLine(`FAIL timed out after ${step.timeout_ms / 60000} min`); child.kill(); }, step.timeout_ms);
    let buf = '';
    const feed = (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) if (l.trim()) onLine(l);
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    child.on('close', (code) => { clearTimeout(timer); if (buf.trim()) onLine(buf); resolveStep(code ?? 1); });
    child.on('error', (e) => { clearTimeout(timer); onLine(`FAIL could not start: ${e.message}`); resolveStep(1); });
  });
}

/** One run at a time; `state` is what the web page shows. */
export class SelfTestRunner {
  constructor() { this.state = { running: false, started_at: null, finished_at: null, started_by: null, steps: [] }; }

  snapshot() {
    let plan = [];
    let error = null;
    try { plan = loadPlan(); } catch (e) { error = e.message; }
    return { plan, plan_error: error, run: this.state };
  }

  /** Start a run (all steps, or only `onlyId`). Returns false if one is already running. */
  start({ onlyId = null, by = null } = {}) {
    if (this.state.running) return false;
    const steps = loadPlan().filter(s => onlyId == null || s.id === onlyId);
    if (!steps.length) throw Object.assign(new Error(onlyId == null ? 'SELFTEST.md has no steps' : `no step ${onlyId}`), { status: 400 });
    this.state = {
      running: true, started_at: new Date().toISOString(), finished_at: null, started_by: by,
      steps: steps.map(s => ({ id: s.id, title: s.title, script: s.script, status: 'pending', passed: 0, failed: 0, ms: null, lines: [] })),
    };
    this.done = (async () => {
      for (const [i, step] of steps.entries()) {
        const st = this.state.steps[i];
        st.status = 'running';
        const t0 = Date.now();
        const code = await runStep(step, (line) => {
          if (line.startsWith('PASS ')) st.passed++;
          if (line.startsWith('FAIL ')) st.failed++;
          if (st.lines.length < MAX_LINES) st.lines.push(line);
        });
        st.ms = Date.now() - t0;
        st.status = code === 0 && st.failed === 0 ? 'pass' : 'fail';
      }
      this.state.running = false;
      this.state.finished_at = new Date().toISOString();
    })();
    return true;
  }
}

// ── CLI ─────────────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const only = process.argv[2] ? Number(process.argv[2]) : null;
  const runner = new SelfTestRunner();
  const seen = new Map();
  runner.start({ onlyId: only, by: 'cli' });
  const tick = setInterval(() => {
    for (const st of runner.state.steps) {
      const n = seen.get(st.id) ?? 0;
      if (n === 0 && st.status !== 'pending') console.log(`\n## ${st.id}. ${st.title}`);
      for (const l of st.lines.slice(n)) console.log('  ' + l);
      seen.set(st.id, st.lines.length);
    }
  }, 300);
  await runner.done;
  clearInterval(tick);
  for (const st of runner.state.steps) for (const l of st.lines.slice(seen.get(st.id) ?? 0)) console.log('  ' + l);
  console.log('\n── 结果 ──');
  for (const st of runner.state.steps) console.log(`${st.status === 'pass' ? '✅' : '❌'} ${st.id}. ${st.title} — ${st.passed} 通过, ${st.failed} 失败, ${(st.ms / 1000).toFixed(1)}s`);
  process.exitCode = runner.state.steps.every(s => s.status === 'pass') ? 0 : 1;
}
