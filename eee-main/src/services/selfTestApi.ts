// Self-test — runs the checks in scripts/llm-gateway/selftest/SELFTEST.md on
// the model host (FAKE data only). The gateway needs supply_chain · ai_agent · use.

import { authHeaders, errorOf, getOllamaConfig } from './ollamaApi';

export interface SelfTestPlanStep {
  id: number;
  title: string;
  script: string;
  needs_model: boolean;
  timeout_ms: number;
  description: string;
  exists: boolean;
}

export type SelfTestStatus = 'pending' | 'running' | 'pass' | 'fail';

export interface SelfTestRunStep {
  id: number;
  title: string;
  script: string;
  status: SelfTestStatus;
  passed: number;
  failed: number;
  ms: number | null;
  lines: string[];
}

export interface SelfTestSnapshot {
  plan: SelfTestPlanStep[];
  plan_error: string | null;
  run: {
    running: boolean;
    started_at: string | null;
    finished_at: string | null;
    started_by: string | null;
    steps: SelfTestRunStep[];
  };
}

function base() {
  return getOllamaConfig().gatewayUrl.replace(/\/+$/, '');
}

export async function getSelfTest(): Promise<SelfTestSnapshot> {
  const res = await fetch(`${base()}/selftest`, { headers: await authHeaders(), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw await errorOf(res);
  return res.json();
}

/** Start all steps, or only `step`. */
export async function startSelfTest(step?: number): Promise<SelfTestSnapshot> {
  const q = step != null ? `?step=${step}` : '';
  const res = await fetch(`${base()}/selftest/run${q}`, { method: 'POST', headers: await authHeaders(), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw await errorOf(res);
  return res.json();
}
