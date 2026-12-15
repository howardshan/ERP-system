/**
 * ERP LLM Gateway — lets the Supply Chain AI agent reach this computer's
 * Ollama from other networks, safely.
 *
 *   Browser (any network) ──https──▶ Tailscale Funnel :8443 ──▶ this gateway :11435 ──▶ Ollama :11434
 *
 * Ollama itself has no authentication, so it must never be exposed directly.
 * This gateway only forwards a request when:
 *   1. it carries `Authorization: Bearer <Supabase access token>` of a signed-in ERP user, and
 *   2. that user has the ERP permission  supply_chain · ai_agent · use.
 * Only read/chat endpoints are forwarded (no pull / delete / create / copy).
 *
 * Zero dependencies (Node 18+). Run:  node scripts/llm-gateway/server.mjs
 * Config (env or eee-main/.env.local):
 *   VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY   (required — same values as the web app)
 *   LLM_GATEWAY_PORT     default 11435
 *   OLLAMA_URL           default http://127.0.0.1:11434
 *   LLM_GATEWAY_ORIGINS  extra allowed browser origins, comma-separated
 *                        (localhost / 127.0.0.1 / tauri:// are always allowed)
 */

import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// ── Config ──────────────────────────────────────────────────────────────────
const here = dirname(fileURLToPath(import.meta.url));
const envFile = join(here, '..', '..', '.env.local');
const fileEnv = {};
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (m) fileEnv[m[1]] = m[2];
  }
}
const env = (k, d = '') => process.env[k] || fileEnv[k] || d;

const SUPABASE_URL = env('VITE_SUPABASE_URL').replace(/\/+$/, '');
const SUPABASE_KEY = env('VITE_SUPABASE_ANON_KEY');
const PORT = Number(env('LLM_GATEWAY_PORT', '11435'));
const OLLAMA = env('OLLAMA_URL', 'http://127.0.0.1:11434').replace(/\/+$/, '');
const EXTRA_ORIGINS = env('LLM_GATEWAY_ORIGINS').split(',').map(s => s.trim()).filter(Boolean);

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY (env or eee-main/.env.local).');
  process.exit(1);
}

const ALLOWED = new Map([
  ['GET /api/version', true],
  ['GET /api/tags', true],
  ['GET /api/ps', true],
  ['POST /api/chat', true],
]);
const MAX_BODY = 4 * 1024 * 1024;

// ── CORS ────────────────────────────────────────────────────────────────────
function originAllowed(origin) {
  if (!origin) return true; // non-browser client (curl) — still needs a token
  if (EXTRA_ORIGINS.includes(origin)) return true;
  try {
    const u = new URL(origin);
    return ['localhost', '127.0.0.1', 'tauri.localhost'].includes(u.hostname) || u.protocol === 'tauri:';
  } catch { return false; }
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && originAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

// ── Auth: Supabase token → ERP user → permission grant ─────────────────────
const cache = new Map(); // token → { ok, name, until }
const CACHE_MS = 60_000;

async function sb(path, token) {
  const r = await fetch(SUPABASE_URL + path, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return null;
  return r.json();
}

async function authorize(token) {
  const hit = cache.get(token);
  if (hit && hit.until > Date.now()) return hit;
  let result = { ok: false, name: null, reason: 'invalid_token' };
  const user = await sb('/auth/v1/user', token);
  if (user?.id) {
    const erp = await sb(`/rest/v1/erp_user?select=id,full_name,is_active&auth_user_id=eq.${encodeURIComponent(user.id)}`, token);
    const row = Array.isArray(erp) ? erp[0] : null;
    if (!row || row.is_active === false) {
      result = { ok: false, name: user.email, reason: 'no_erp_user' };
    } else {
      const grants = await sb(
        `/rest/v1/user_permission_grant?select=id&user_id=eq.${row.id}&module_id=eq.supply_chain&resource=eq.ai_agent&permission=eq.use`,
        token,
      );
      result = Array.isArray(grants) && grants.length > 0
        ? { ok: true, name: row.full_name || user.email }
        : { ok: false, name: row.full_name || user.email, reason: 'no_permission' };
    }
  }
  result.until = Date.now() + CACHE_MS;
  cache.set(token, result);
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return result;
}

// ── Server ──────────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  cors(req, res);
  const path = (req.url || '/').split('?')[0];

  if (req.method === 'OPTIONS') {
    res.writeHead(req.headers.origin && originAllowed(req.headers.origin) ? 204 : 403);
    return res.end();
  }
  if (req.headers.origin && !originAllowed(req.headers.origin)) return send(res, 403, { error: 'origin not allowed' });
  if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true });
  if (!ALLOWED.has(`${req.method} ${path}`)) return send(res, 404, { error: 'not found' });

  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return send(res, 401, { error: 'sign in to the ERP first (missing token)' });

  let who;
  try {
    who = await authorize(token);
  } catch (e) {
    return send(res, 502, { error: 'auth check failed: ' + e.message });
  }
  if (!who.ok) {
    return send(res, who.reason === 'no_permission' ? 403 : 401, {
      error: who.reason === 'no_permission'
        ? 'missing ERP permission: Supply Chain · AI Agent · Use AI Agent'
        : 'invalid or expired ERP session',
    });
  }

  // Read body (bounded), then forward to Ollama.
  let body;
  if (req.method === 'POST') {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) return send(res, 413, { error: 'request too large' });
      chunks.push(c);
    }
    body = Buffer.concat(chunks);
  }

  const started = Date.now();
  try {
    const upstream = await fetch(OLLAMA + path, {
      method: req.method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body,
      signal: AbortSignal.timeout(10 * 60_000),
    });
    res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/json' });
    if (upstream.body) {
      for await (const chunk of upstream.body) res.write(chunk);
    }
    res.end();
    if (path === '/api/chat') {
      console.log(`${new Date().toISOString()} chat ${who.name} ${upstream.status} ${Date.now() - started}ms`);
    }
  } catch (e) {
    if (!res.headersSent) send(res, 502, { error: 'ollama unreachable: ' + e.message });
    else res.end();
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`LLM gateway on http://127.0.0.1:${PORT} → ${OLLAMA}`);
  console.log(`Extra allowed origins: ${EXTRA_ORIGINS.join(', ') || '(none)'}`);
});
