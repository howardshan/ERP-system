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
 *   ERP_UPLOAD_DIR       where uploaded files are kept (default C:\ERP-Uploads)
 *   ERP_AGENT_DIR        private agent profile (COMPANY.md, MEMORY.md; default C:\ERP-Agent)
 *   MRP_FILE             path of the purchasing MRP workbook (.xlsx / .xlsm), read-only
 *   EMBED_MODEL          embedding model for document search (default bge-m3)
 *
 * Agent profile: agent chats (messages[0] is a system message) get the profile
 * from agent.mjs prepended to that system message. Cloud models ("...cloud")
 * are refused, so no conversation ever leaves this machine through Ollama.
 * With header X-Agent-Id (M-179) the agent's own SOUL and memory are used
 * instead of the company SOUL.md, read with the user's session (RLS); the hard
 * rules stay first and are repeated last. GET /agent/soul-template returns the
 * company SOUL.md, the starting SOUL of a new agent (needs ai_agent · use).
 *
 * File library (same auth, permission per route):
 *   GET  /files            list            needs supply_chain · documents · view
 *   POST /files?name=…     upload (raw body, one file per request)   documents · upload
 *   GET  /files/<id>       download        needs documents · view
 * There is no delete / move endpoint on purpose.
 *
 * Purchasing MRP workbook, read-only (needs ai_agent · use; mrp.mjs, MRP_FILE):
 *   GET  /mrp/items?q=   /mrp/low-stock?months=&limit=   /mrp/open-pos?q=   /mrp/vendors?q=   /mrp/status
 *
 * Document search (needs documents · view; docindex.mjs — index kept in ERP_AGENT_DIR):
 *   GET  /docs/search?q=…&k=5
 * The index is brought up to date at start-up and after every upload.
 *
 * Import into the ERP database (needs purchasing · import; importer.mjs, M-176), with the caller's session:
 *   GET  /import/files                      spreadsheets in the file library + whether MRP_FILE is set
 *   POST /import?file=<id>|mrp&mode=add|overwrite
 *
 * Self-test (needs ai_agent · use; FAKE data only, see selftest/SELFTEST.md):
 *   GET  /selftest              the steps (parsed from SELFTEST.md) + the last run
 *   POST /selftest/run[?step=n] start a run (409 if one is running)
 */

import http from 'node:http';
import { FileStore, ALLOWED_EXTENSIONS, MAX_FILE_BYTES } from './files.mjs';
import { AgentProfile, isCloudModel, withProfile } from './agent.mjs';
import { SelfTestRunner } from './selftest/run.mjs';
import { MrpBook } from './mrp.mjs';
import { DocIndex, indexLibrary } from './docindex.mjs';
import { readSheets, buildImport, writeImport, restClient } from './importer.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join } from 'node:path';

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
const UPLOAD_DIR = env('ERP_UPLOAD_DIR', 'C:\\ERP-Uploads');
const AGENT_DIR = env('ERP_AGENT_DIR', 'C:\\ERP-Agent');
const EXTRA_ORIGINS = env('LLM_GATEWAY_ORIGINS').split(',').map(s => s.trim()).filter(Boolean);

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY (env or eee-main/.env.local).');
  process.exit(1);
}

// Ollama routes the gateway forwards, and the ERP permission each one needs.
const OLLAMA_ROUTES = new Map([
  ['GET /api/version', 'ai_agent.use'],
  ['GET /api/tags', 'ai_agent.use'],
  ['GET /api/ps', 'ai_agent.use'],
  ['POST /api/chat', 'ai_agent.use'],
]);
const PERMISSION_LABEL = {
  'ai_agent.use': 'Supply Chain · AI Agent · Use AI Agent',
  'documents.view': 'Supply Chain · File Library · View',
  'documents.upload': 'Supply Chain · File Library · Upload',
  'purchasing.import': 'Supply Chain · Purchasing Data · Import',
};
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

// Log each refused browser origin once (the origin only), so a new ERP domain is easy to add to LLM_GATEWAY_ORIGINS.
const refusedOrigins = new Set();
function noteRefused(origin) {
  if (refusedOrigins.has(origin) || refusedOrigins.size > 50) return;
  refusedOrigins.add(origin);
  console.log(`${new Date().toISOString()} origin refused (add to LLM_GATEWAY_ORIGINS if it is the ERP site): ${origin}`);
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && originAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Agent-Id');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

// ── Auth: Supabase token → ERP user → Supply Chain permission grants ───────
const cache = new Map(); // token → { ok, name, grants:Set, until }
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
  let result = { ok: false, name: null, grants: new Set() };
  const user = await sb('/auth/v1/user', token);
  if (user?.id) {
    const erp = await sb(`/rest/v1/erp_user?select=id,full_name,is_active&auth_user_id=eq.${encodeURIComponent(user.id)}`, token);
    const row = Array.isArray(erp) ? erp[0] : null;
    if (row && row.is_active !== false) {
      const grants = await sb(
        `/rest/v1/user_permission_grant?select=resource,permission&user_id=eq.${row.id}&module_id=eq.supply_chain`,
        token,
      );
      result = {
        ok: true,
        name: row.full_name || user.email,
        grants: new Set((Array.isArray(grants) ? grants : []).map(g => `${g.resource}.${g.permission}`)),
      };
    }
  }
  result.until = Date.now() + CACHE_MS;
  cache.set(token, result);
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return result;
}

// ── Server ──────────────────────────────────────────────────────────────────
const files = new FileStore(UPLOAD_DIR);
await files.init();
const profile = new AgentProfile(join(here, 'agent'), AGENT_DIR);
profile.init();
const selftest = new SelfTestRunner();
const mrp = new MrpBook(env('MRP_FILE'));
const docIndex = new DocIndex(AGENT_DIR, OLLAMA);
let importing = false;

// Keep the search index current: one run at a time, re-run once if asked meanwhile.
let indexing = null, indexAgain = false;
function refreshIndex(reason) {
  if (indexing) { indexAgain = true; return; }
  indexing = indexLibrary({ uploadDir: UPLOAD_DIR, agentDir: AGENT_DIR, ollama: OLLAMA })
    .then(c => console.log(`${new Date().toISOString()} doc index (${reason}): files ${c.files}, new ${c.indexed}, unchanged ${c.cached}, unreadable ${c.unreadable}, chunks ${c.chunks}`))
    .catch(e => console.log(`${new Date().toISOString()} doc index failed: ${e.message}`))
    .finally(() => { indexing = null; if (indexAgain) { indexAgain = false; refreshIndex('queued'); } });
}

function routePermission(method, path) {
  const ollama = OLLAMA_ROUTES.get(`${method} ${path}`);
  if (ollama) return { kind: 'ollama', perm: ollama };
  if (path === '/files' && method === 'GET') return { kind: 'files-list', perm: 'documents.view' };
  if (path === '/files' && method === 'POST') return { kind: 'files-upload', perm: 'documents.upload' };
  if (path.startsWith('/files/') && method === 'GET') return { kind: 'files-get', perm: 'documents.view' };
  if (path === '/selftest' && method === 'GET') return { kind: 'selftest-get', perm: 'ai_agent.use' };
  if (path === '/agent/soul-template' && method === 'GET') return { kind: 'soul-template', perm: 'ai_agent.use' };
  if (method === 'GET' && ['/mrp/items', '/mrp/low-stock', '/mrp/open-pos', '/mrp/vendors', '/mrp/status'].includes(path)) return { kind: 'mrp', perm: 'ai_agent.use' };
  if (path === '/docs/search' && method === 'GET') return { kind: 'docs-search', perm: 'documents.view' };
  if (path === '/import/files' && method === 'GET') return { kind: 'import-files', perm: 'purchasing.import' };
  if (path === '/import' && method === 'POST') return { kind: 'import-run', perm: 'purchasing.import' };
  if (path === '/selftest/run' && method === 'POST') return { kind: 'selftest-run', perm: 'ai_agent.use' };
  return null;
}

async function proxyOllama(req, res, path, who) {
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
    let payload;
    try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'invalid JSON' }); }
    if (isCloudModel(payload.model)) return send(res, 403, { error: 'cloud models are not allowed: data must stay on this machine' });
    if (path === '/api/chat') {
      // M-179: X-Agent-Id picks the agent whose SOUL and memory are used. It is
      // read with the user's own session, so row level security decides who may use it.
      const agentId = String(req.headers['x-agent-id'] ?? '').trim();
      let agent = null;
      if (agentId) {
        if (!/^\d{1,18}$/.test(agentId)) return send(res, 400, { error: 'invalid agent id' });
        const rows = await sb(`/rest/v1/sc_agent?select=id,name,soul,memory&id=eq.${agentId}`, who.token);
        agent = Array.isArray(rows) ? rows[0] : null;
        if (!agent) return send(res, 403, { error: 'this agent is not available to you' });
      }
      payload = withProfile(payload, profile.text(agent));
    }
    body = Buffer.from(JSON.stringify(payload));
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
}

const server = http.createServer(async (req, res) => {
  cors(req, res);
  const reqUrl = new URL(req.url || '/', 'http://gateway');
  const path = reqUrl.pathname;

  if (req.headers.origin && !originAllowed(req.headers.origin)) noteRefused(req.headers.origin);
  if (req.method === 'OPTIONS') {
    res.writeHead(req.headers.origin && originAllowed(req.headers.origin) ? 204 : 403);
    return res.end();
  }
  if (req.headers.origin && !originAllowed(req.headers.origin)) return send(res, 403, { error: 'origin not allowed' });
  if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true });
  const route = routePermission(req.method, path);
  if (!route) return send(res, 404, { error: 'not found' });

  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return send(res, 401, { error: 'sign in to the ERP first (missing token)' });

  let who;
  try {
    who = { ...(await authorize(token)), token };
  } catch (e) {
    return send(res, 502, { error: 'auth check failed: ' + e.message });
  }
  if (!who.ok) return send(res, 401, { error: 'invalid or expired ERP session' });
  if (!who.grants.has(route.perm)) {
    return send(res, 403, { error: `missing ERP permission: ${PERMISSION_LABEL[route.perm]}` });
  }

  try {
    switch (route.kind) {
      case 'ollama':
        return await proxyOllama(req, res, path, who);
      case 'soul-template':
        return send(res, 200, { soul: profile.soulTemplate() });
      case 'files-list':
        return send(res, 200, { files: (await files.list()).map(({ path: _p, ...m }) => m), allowed_extensions: ALLOWED_EXTENSIONS, max_bytes: MAX_FILE_BYTES });
      case 'files-upload': {
        const name = (reqUrl.searchParams.get('name') || '').trim();
        if (!name) return send(res, 400, { error: 'missing ?name=' });
        const meta = await files.save(req, { name, mime: req.headers['content-type'], uploadedBy: who.name });
        console.log(`${new Date().toISOString()} upload ${who.name} ${meta.kind} ${meta.size}B`);
        const { path: _p, ...pub } = meta;
        refreshIndex('upload');
        return send(res, 201, pub);
      }
      case 'mrp': {
        const q = reqUrl.searchParams.get('q') || '';
        const out = path === '/mrp/items' ? mrp.itemStatus(q)
          : path === '/mrp/low-stock' ? mrp.lowStock(reqUrl.searchParams.get('months'), reqUrl.searchParams.get('limit'))
            : path === '/mrp/open-pos' ? mrp.openPOs(q)
              : path === '/mrp/vendors' ? mrp.vendorInfo(q) : mrp.status();
        return send(res, 200, out);
      }
      case 'import-files': {
        const list = (await files.list()).filter(f => /\.(xlsx|xlsm|csv)$/i.test(f.name)).map(({ path: _p, ...m }) => m);
        return send(res, 200, { files: list, mrp_file: env('MRP_FILE') ? { set: true, name: basename(env('MRP_FILE')) } : { set: false } });
      }
      case 'import-run': {
        if (importing) return send(res, 409, { error: 'an import is already running' });
        const id = reqUrl.searchParams.get('file');
        const mode = reqUrl.searchParams.get('mode') === 'overwrite' ? 'overwrite' : 'add';
        let full, name;
        if (id === 'mrp') {
          if (!env('MRP_FILE')) return send(res, 400, { error: 'MRP_FILE is not set on the model host' });
          full = env('MRP_FILE'); name = basename(full);
        } else {
          const hit = id && await files.get(id);
          if (!hit) return send(res, 404, { error: 'file not found' });
          full = join(UPLOAD_DIR, ...hit.meta.path.split('/')); name = hit.meta.name;
        }
        importing = true;
        try {
          const plan = buildImport(readSheets(full, name), name);
          const out = await writeImport(restClient({ url: SUPABASE_URL, key: SUPABASE_KEY, token }), plan, mode);
          const c = out.tables;
          console.log(`${new Date().toISOString()} import ${who.name} ${mode}: items ${c.mrp_item.written}/${c.mrp_item.in_file}, po ${c.mrp_po_line.written}/${c.mrp_po_line.in_file}, vendors ${c.mrp_vendor.written}/${c.mrp_vendor.in_file}, links ${c.mrp_item_vendor.written}/${c.mrp_item_vendor.in_file}, sheets ${out.datasets.length}`);
          return send(res, 200, out);
        } finally {
          importing = false;
        }
      }
      case 'docs-search':
        return send(res, 200, await docIndex.search(reqUrl.searchParams.get('q'), reqUrl.searchParams.get('k')));
      case 'selftest-get':
        return send(res, 200, selftest.snapshot());
      case 'selftest-run': {
        const step = reqUrl.searchParams.get('step');
        if (!selftest.start({ onlyId: step ? Number(step) : null, by: who.name })) return send(res, 409, { error: 'a self-test is already running' });
        console.log(`${new Date().toISOString()} selftest ${who.name} ${step ? 'step ' + step : 'all'}`);
        return send(res, 202, selftest.snapshot());
      }
      case 'files-get': {
        const hit = await files.get(decodeURIComponent(path.slice('/files/'.length)));
        if (!hit) return send(res, 404, { error: 'file not found' });
        res.writeHead(200, {
          'Content-Type': hit.meta.mime,
          'Content-Length': String(hit.meta.size),
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(hit.meta.name)}`,
        });
        hit.stream().pipe(res);
        return;
      }
    }
  } catch (e) {
    if (!res.headersSent) send(res, e.status || 500, { error: e.message });
    else res.end();
  }
});

// Large uploads over slow links: don't let Node's default request timeout cut them off.
server.requestTimeout = 0;
server.listen(PORT, '127.0.0.1', () => {
  console.log(`LLM gateway on http://127.0.0.1:${PORT} → ${OLLAMA}`);
  console.log(`File library: ${UPLOAD_DIR}`);
  console.log(`Agent profile: ${join(here, 'agent')} + ${AGENT_DIR}`);
  console.log(`Extra allowed origins: ${EXTRA_ORIGINS.join(', ') || '(none)'}`);
  console.log(`MRP workbook: ${env('MRP_FILE') ? 'set' : 'not set (MRP_FILE)'}`);
  setTimeout(() => refreshIndex('start-up'), 20_000);
});
