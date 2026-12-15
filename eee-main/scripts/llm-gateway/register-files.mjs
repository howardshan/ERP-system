/**
 * Register files that were put straight into the file-library folder
 * (C:\ERP-Uploads) instead of being uploaded through the web page.
 *
 *   npm run agent:register-files
 *
 * The web upload writes a small "<id>.meta.json" next to each file; the file
 * list, downloads and the document review only see files that have one. This
 * tool walks the folder and writes that metadata for every file that has none.
 *
 *   - The files themselves are never moved, copied, renamed or changed:
 *     the metadata simply points at where the file already is.
 *   - A file whose content (sha256) is already in the library is skipped.
 *   - File types the library does not accept are left alone and counted.
 *   - Network-locked; the console shows counts only, never names or content.
 *
 * Env (or eee-main/.env.local): ERP_UPLOAD_DIR (default C:\ERP-Uploads).
 */
import './netlock.mjs';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStore, kindOf } from './files.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const envFile = join(here, '..', '..', '.env.local');
let fromFile;
if (existsSync(envFile)) fromFile = readFileSync(envFile, 'utf8').match(/^\s*ERP_UPLOAD_DIR\s*=\s*"?([^"\r\n]*)"?\s*$/m)?.[1];
const DIR = process.env.ERP_UPLOAD_DIR || fromFile || 'C:\\ERP-Uploads';

const MIME = {
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', xml: 'application/xml', html: 'text/html',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', zip: 'application/zip',
};

function sha256(path) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

async function* walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile()) yield p;
  }
}

const store = new FileStore(DIR);
await store.init();
const known = await store.list();
const knownPaths = new Set(known.map(m => m.path));
const knownHashes = new Set(known.map(m => m.sha256));

const now = new Date();
const month = now.toISOString().slice(0, 7);
await mkdir(join(DIR, month), { recursive: true });

let seen = 0, registered = 0, already = 0, duplicate = 0, empty = 0;
const notAllowed = {};
const byKind = {};

for await (const full of walk(DIR)) {
  const rel = relative(DIR, full).split(sep).join('/');
  if (rel.endsWith('.meta.json') || rel.endsWith('.part')) continue;
  seen++;
  if (knownPaths.has(rel)) { already++; continue; }
  const name = basename(full);
  const kind = kindOf(name);
  if (!kind) { const ext = extname(name).slice(1).toLowerCase() || '(none)'; notAllowed[ext] = (notAllowed[ext] ?? 0) + 1; continue; }
  const { size, mtime } = await stat(full);
  if (!size) { empty++; continue; }
  const hash = await sha256(full);
  if (knownHashes.has(hash)) { duplicate++; continue; }
  const id = randomUUID();
  const meta = {
    id, name: name.normalize('NFC').slice(0, 255), kind,
    mime: MIME[extname(name).slice(1).toLowerCase()] || 'application/octet-stream',
    size, sha256: hash, uploaded_by: 'folder (registered)', uploaded_at: mtime.toISOString(),
    path: rel, registered_at: now.toISOString(),
  };
  await writeFile(join(DIR, month, `${id}.meta.json`), JSON.stringify(meta, null, 2), { flag: 'wx' });
  knownPaths.add(rel); knownHashes.add(hash);
  registered++;
  byKind[kind] = (byKind[kind] ?? 0) + 1;
  if (registered % 25 === 0) console.log(`registered ${registered}…`);
}

const fmt = (o) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
console.log(`files in folder: ${seen}`);
console.log(`already in library: ${already}`);
console.log(`newly registered: ${registered} (${fmt(byKind)})`);
console.log(`skipped — same content already in library: ${duplicate}; empty: ${empty}`);
console.log(`skipped — file type not accepted: ${fmt(notAllowed)}`);
console.log(`library now has ${(await store.list()).length} files`);
