/**
 * Supply Chain agent profile — the "soul" files the gateway puts in front of
 * every agent chat, so they never ship in the web bundle.
 *
 *   Public (in git, no company data):   scripts/llm-gateway/agent/{RULES,SOUL,PROCESS,TOOLS}.md
 *   Private (this machine only):        <ERP_AGENT_DIR>/{COMPANY,MEMORY}.md   (default C:\ERP-Agent)
 *
 * Private files are created from templates/ on first start if missing, and
 * are never overwritten. All files are re-read when they change (mtime), so
 * edits apply to the next chat without restarting the gateway.
 */
import { readFileSync, statSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';

const PUBLIC_FILES = ['RULES.md', 'SOUL.md', 'PROCESS.md', 'TOOLS.md'];
const PRIVATE_FILES = ['COMPANY.md', 'MEMORY.md'];

export class AgentProfile {
  constructor(publicDir, privateDir) {
    this.publicDir = publicDir;
    this.privateDir = privateDir;
    this.cache = new Map(); // path → { mtimeMs, text }
  }

  init() {
    mkdirSync(this.privateDir, { recursive: true });
    for (const f of PRIVATE_FILES) {
      const target = join(this.privateDir, f);
      if (!existsSync(target)) copyFileSync(join(this.publicDir, 'templates', f), target);
    }
  }

  read(path) {
    try {
      const { mtimeMs } = statSync(path);
      const hit = this.cache.get(path);
      if (hit && hit.mtimeMs === mtimeMs) return hit.text;
      const text = readFileSync(path, 'utf8').trim();
      this.cache.set(path, { mtimeMs, text });
      return text;
    } catch {
      return '';
    }
  }

  /** The full profile text, rules first (highest priority). */
  text() {
    const parts = [
      ...PUBLIC_FILES.map(f => this.read(join(this.publicDir, f))),
      ...PRIVATE_FILES.map(f => this.read(join(this.privateDir, f))),
    ].filter(Boolean);
    return parts.join('\n\n---\n\n');
  }
}

/** Ollama model names that run on someone else's servers. */
export function isCloudModel(name) {
  return typeof name === 'string' && /(^|[:\-])cloud\b/i.test(name);
}

/**
 * Put the profile in front of an agent conversation. Only conversations that
 * start with a system message are agent chats (the model page's quick test
 * sends none), so plain tests stay small.
 */
export function withProfile(payload, profileText) {
  const msgs = Array.isArray(payload?.messages) ? payload.messages : null;
  if (!msgs || !msgs.length || msgs[0].role !== 'system' || !profileText) return payload;
  const first = { ...msgs[0], content: `${profileText}\n\n---\n\n${msgs[0].content ?? ''}` };
  return { ...payload, messages: [first, ...msgs.slice(1)] };
}
