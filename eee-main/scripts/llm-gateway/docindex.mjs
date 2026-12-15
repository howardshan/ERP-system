/**
 * Search index over the ERP file library, so the Supply Chain agent can look
 * things up in SOPs and other documents and say which file an answer came from.
 *
 * Everything stays on this computer:
 *   - text comes from extract.mjs (documents) and the media-text cache that the
 *     document review writes (video / audio / images already turned into text);
 *   - embeddings come from this computer's Ollama (EMBED_MODEL, default bge-m3);
 *   - the index is kept in the private agent folder: <ERP_AGENT_DIR>/doc-index/<file id>.json
 *     (one file per document; unchanged documents — same sha256 — are not re-embedded).
 *
 * Search = cosine similarity of the question's embedding with every chunk, plus a
 * small bonus for exact words / numbers / codes from the question. Results carry
 * the file name, so answers can cite it.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { FileStore } from './files.mjs';
import { extractText } from './extract.mjs';

export const EMBED_MODEL = process.env.EMBED_MODEL || 'bge-m3';
const MEDIA_KINDS = new Set(['video', 'audio', 'image']);
const CHUNK = 900;
const OVERLAP = 150;
const MIN_SCORE = 0.4;

/** Split text into overlapping chunks, preferring paragraph / line breaks. */
export function chunkText(text) {
  const t = String(text).replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const out = [];
  let i = 0;
  while (i < t.length) {
    let end = Math.min(t.length, i + CHUNK);
    if (end < t.length) {
      const cut = Math.max(t.lastIndexOf('\n', end - 1), t.lastIndexOf('。', end - 1), t.lastIndexOf('. ', end - 2));
      if (cut > i + CHUNK / 2) end = cut + 1;
    }
    const piece = t.slice(i, end).trim();
    if (piece) out.push(piece);
    if (end >= t.length) break;
    i = Math.max(end - OVERLAP, i + 1);
  }
  return out;
}

export async function embed(ollama, texts, model = EMBED_MODEL) {
  const out = [];
  for (let i = 0; i < texts.length; i += 16) {
    const r = await fetch(`${ollama}/api/embed`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input: texts.slice(i, i + 16), keep_alive: '10m' }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `embed failed (${r.status})`);
    out.push(...j.embeddings);
  }
  return out;
}

const unit = (v) => { const n = Math.hypot(...v) || 1; return v.map(x => Math.round((x / n) * 1e5) / 1e5); };

/**
 * Bring the index up to date with the file library. Returns counts only.
 * onProgress gets short messages without file names.
 */
export async function indexLibrary({ uploadDir, agentDir, ollama, model = EMBED_MODEL, onProgress = () => {} }) {
  const dir = join(agentDir, 'doc-index');
  await mkdir(dir, { recursive: true });
  const files = await new FileStore(uploadDir).list();
  const c = { files: files.length, indexed: 0, cached: 0, unreadable: 0, chunks: 0 };
  let n = 0;
  for (const f of files) {
    n++;
    const out = join(dir, `${f.id}.json`);
    if (existsSync(out)) {
      try {
        const prev = JSON.parse(await readFile(out, 'utf8'));
        if (prev.sha256 === f.sha256 && prev.model === model) { c.cached++; c.chunks += prev.chunks.length; continue; }
      } catch { /* rebuild */ }
    }
    let text = null;
    if (MEDIA_KINDS.has(f.kind)) {
      const cache = join(agentDir, 'media-text', `${f.id}.md`);
      if (existsSync(cache)) {
        const raw = await readFile(cache, 'utf8');
        const [head, ...rest] = raw.split('\n---\n');
        if (head.includes(`sha256: ${f.sha256}`) && !/^unread:/m.test(head)) text = rest.join('\n---\n');
      }
    } else {
      const ex = await extractText(join(uploadDir, ...f.path.split('/')), f.name).catch(() => ({ supported: false }));
      if (ex.supported) text = ex.text;
    }
    if (!text || !text.trim()) { c.unreadable++; continue; }
    const pieces = chunkText(text);
    const vecs = await embed(ollama, pieces.map(p => `${f.name}\n${p}`), model);
    await writeFile(out, JSON.stringify({ id: f.id, name: f.name, kind: f.kind, sha256: f.sha256, model, indexed_at: new Date().toISOString(), chunks: pieces.map((t, i) => ({ t, v: unit(vecs[i]) })) }));
    c.indexed++; c.chunks += pieces.length;
    onProgress(`file ${n}/${files.length}: ${pieces.length} chunks`);
  }
  return c;
}

const terms = (q) => [...new Set((String(q).match(/[A-Za-z0-9][A-Za-z0-9#.\-]{2,}|\d+(?:\.\d+)?|[一-鿿]{2,}/g) ?? []).map(s => s.toLowerCase()))];

export class DocIndex {
  constructor(agentDir, ollama, model = EMBED_MODEL) { this.dir = join(agentDir, 'doc-index'); this.ollama = ollama; this.model = model; this.cache = new Map(); }

  async #load() {
    if (!existsSync(this.dir)) return [];
    const names = (await readdir(this.dir)).filter(n => n.endsWith('.json'));
    const keep = new Set(names);
    for (const k of [...this.cache.keys()]) if (!keep.has(k)) this.cache.delete(k);
    const docs = [];
    for (const n of names) {
      const { mtimeMs } = await stat(join(this.dir, n));
      let hit = this.cache.get(n);
      if (!hit || hit.mtimeMs !== mtimeMs) {
        try { hit = { mtimeMs, doc: JSON.parse(await readFile(join(this.dir, n), 'utf8')) }; this.cache.set(n, hit); } catch { continue; }
      }
      if (hit.doc.model === this.model) docs.push(hit.doc);
    }
    return docs;
  }

  /** Top-k chunks for a question: [{ file, score, text }]. */
  async search(query, k = 5) {
    const q = String(query ?? '').trim();
    if (!q) return { error: 'query is required' };
    const docs = await this.#load();
    if (!docs.length) return { total: 0, results: [], note: 'the document index is empty (no readable documents indexed yet)' };
    const [qv] = await embed(this.ollama, [q], this.model);
    const u = unit(qv);
    const words = terms(q);
    const hits = [];
    for (const d of docs) for (const ch of d.chunks) {
      let s = 0;
      for (let i = 0; i < u.length; i++) s += u[i] * ch.v[i];
      const low = ch.t.toLowerCase();
      s += Math.min(0.1, words.filter(w => low.includes(w)).length * 0.03);
      hits.push({ file: d.name, score: s, text: ch.t });
    }
    hits.sort((a, b) => b.score - a.score);
    const kk = Math.min(Math.max(Number(k) || 5, 1), 8);
    const results = hits.filter(h => h.score >= MIN_SCORE).slice(0, kk).map(h => ({ file: h.file, score: Math.round(h.score * 100) / 100, text: h.text.length > 900 ? h.text.slice(0, 900) + '…' : h.text }));
    return { total: results.length, documents_indexed: docs.length, results };
  }
}
