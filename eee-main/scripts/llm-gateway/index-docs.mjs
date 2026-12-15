/**
 * Build / update the document search index (docindex.mjs).
 *
 *   npm run agent:index-docs
 *
 * Runs only on this computer (network lock); embeddings from this computer's
 * Ollama (EMBED_MODEL, default bge-m3). The index is written to the private
 * agent folder. The console prints counts only — no file names, no content.
 * The gateway also updates the index by itself after every upload.
 */
import { LOCAL_HOSTS, refuse } from './netlock.mjs';
import { indexLibrary, EMBED_MODEL } from './docindex.mjs';
import { UPLOAD_DIR, AGENT_DIR, OLLAMA } from './config.mjs';

if (!LOCAL_HOSTS.has(new URL(OLLAMA).hostname)) refuse(new URL(OLLAMA).hostname);
const t0 = Date.now();
const c = await indexLibrary({ uploadDir: UPLOAD_DIR, agentDir: AGENT_DIR, ollama: OLLAMA, onProgress: (m) => console.log(m) });
console.log(`index (${EMBED_MODEL}): files ${c.files}, newly indexed ${c.indexed}, unchanged ${c.cached}, not readable ${c.unreadable}, chunks ${c.chunks} — ${((Date.now() - t0) / 1000).toFixed(0)}s`);
