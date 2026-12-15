// Shared helpers for the self-tests (see SELFTEST.md).
//
// Importing this module turns on the network lock first, so a test can only
// reach this computer (Ollama on 127.0.0.1) — never Supabase or the internet,
// and never the real file library or the real agent profile.
// Output convention, read by run.mjs:  PASS <check> | FAIL <check>: <why> | INFO <text>

import '../netlock.mjs';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SELFTEST_DIR = dirname(fileURLToPath(import.meta.url));
export const GATEWAY_DIR = resolve(SELFTEST_DIR, '..');
export const REPO_DIR = resolve(GATEWAY_DIR, '..', '..'); // eee-main
export const FIXTURES = join(SELFTEST_DIR, 'fixtures');
export const OLLAMA = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
export const MODEL = process.env.SELFTEST_MODEL || 'qwen3:32b';

process.env.SELFTEST_PUBLIC_PROFILE = join(GATEWAY_DIR, 'agent');
process.env.SELFTEST_FAKE_AGENT = join(FIXTURES, 'fake-agent');

const slash = (p) => p.replace(/\\/g, '/');
let failures = 0;

export function ok(cond, name, detail = '') {
  if (cond) console.log(`PASS ${name}`);
  else { failures++; console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`); }
  return !!cond;
}
export const info = (text) => console.log(`INFO ${text}`);
export function done() {
  process.exitCode = failures ? 1 : 0;
}

/** A fresh scratch folder for this test run (fake data only); removed by cleanup(). */
const scratchRoot = join(tmpdir(), 'erp-selftest', `${process.pid}-${Date.now()}`);
export async function scratch(name) {
  const d = join(scratchRoot, name);
  await mkdir(d, { recursive: true });
  return d;
}
export async function cleanup() {
  await rm(scratchRoot, { recursive: true, force: true });
}

/** Is this computer's Ollama up with the test model? */
export async function ollamaReady() {
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(5000) });
    const j = await r.json();
    return (j.models ?? []).some(m => m.name === MODEL || m.model === MODEL);
  } catch { return false; }
}

/**
 * Bundle a TypeScript entry that imports the real agent code, with the ERP API
 * modules swapped for fixtures/fake-erp.ts (or another fake module, e.g. the
 * fine-tune world in finetune/fake-world.ts). Returns the imported module.
 */
export async function bundleWithFakes(entrySource, fake = join(FIXTURES, 'fake-erp.ts')) {
  const { build } = await import('esbuild');
  const dir = await scratch('bundle-' + Math.random().toString(36).slice(2, 8));
  const entry = join(dir, 'entry.ts');
  const out = join(dir, 'out.mjs');
  await writeFile(entry, entrySource
    .replaceAll('@src/', slash(join(REPO_DIR, 'src')) + '/')
    .replaceAll('@fake-erp', slash(fake)));
  await build({
    entryPoints: [entry], outfile: out, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{
      name: 'fake-erp',
      setup(b) {
        b.onResolve({ filter: /^\.\/(qcApi|pkgApi|productionWorkOrderApi|productionRunApi|warehouseApi|ollamaApi|agentGatewayApi|purchasingApi)$/ }, () => ({ path: fake }));
        // Anything else that would talk to the real database is a test bug: fail the build.
        b.onResolve({ filter: /supabase/ }, (a) => ({ errors: [{ text: `self-test must not load ${a.path}` }] }));
      },
    }],
  });
  return import(pathToFileURL(out).href);
}
