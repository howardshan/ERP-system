// Shared setup for the fine-tune tools: network lock, the REAL agent code
// bundled against the fictional world, and the system prompt the model sees.
import '../netlock.mjs'; // first: these tools may only talk to this computer
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleWithFakes, GATEWAY_DIR, FIXTURES } from '../selftest/lib.mjs';
import { AgentProfile } from '../agent.mjs';

export const FT_DIR = dirname(fileURLToPath(import.meta.url));
export const OUT_DIR = process.env.FINETUNE_OUT || join(FT_DIR, 'out');

/** Command-line flags: --name value / --flag. */
export function flags(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    out[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return out;
}

let agent;
/** The real agent module (tools, system prompt, tool loop) wired to fake-world.ts. */
export async function loadAgent() {
  agent ??= await bundleWithFakes(
    `export { AGENT_TOOLS, systemPrompt, withDayCounts, runAgentTurn } from '@src/services/supplyChainAgent';`,
    join(FT_DIR, 'fake-world.ts'));
  return agent;
}

// Public profile (agent/*.md) + the FAKE private profile — never the real C:\ERP-Agent.
const profile = new AgentProfile(join(GATEWAY_DIR, 'agent'), join(FIXTURES, 'fake-agent'));
export const profileText = () => profile.text();

/** The system message exactly as the gateway builds it (withProfile). */
export const systemContent = (a, lang) => `${profile.text()}\n\n---\n\n${a.systemPrompt(lang)}`;

/** Run one tool the way runAgentTurn does: day counts added, errors become { error }. */
export async function runTool(a, name, args) {
  const tool = a.AGENT_TOOLS.find(t => t.def.function.name === name);
  try {
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    return a.withDayCounts(await tool.run(args));
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
