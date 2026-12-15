// Local file library for the Supply Chain module.
//
// Files live on the model host, outside the repo (default C:\ERP-Uploads), so the
// local LLM can read them later and nothing goes to cloud storage.
//
// Layout:  <UPLOAD_DIR>/<YYYY-MM>/<id>__<safe-name>          the file
//          <UPLOAD_DIR>/<YYYY-MM>/<id>.meta.json             its metadata
// Uploads stream to "<file>.part" first and are renamed only when complete, so a
// broken upload never shows up in the list.
// There is deliberately no delete / move endpoint.

import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, extname } from 'node:path';

export const MAX_FILE_BYTES = 5 * 1024 ** 3; // 5 GB per file

const KINDS = {
  document: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'csv', 'ppt', 'pptx', 'txt', 'md', 'rtf', 'odt', 'ods', 'odp', 'json', 'xml', 'html'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'svg'],
  video: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'wmv', 'mpg', 'mpeg', '3gp'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'wma', 'opus'],
  archive: ['zip', '7z', 'rar'],
};

export function kindOf(name) {
  const ext = extname(name).slice(1).toLowerCase();
  for (const [kind, exts] of Object.entries(KINDS)) if (exts.includes(ext)) return kind;
  return null;
}

export const ALLOWED_EXTENSIONS = Object.values(KINDS).flat();

function safeName(name) {
  const cleaned = name.normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '_').trim();
  return (cleaned || 'file').slice(0, 180);
}

export class FileStore {
  constructor(dir) { this.dir = dir; }

  async init() { await mkdir(this.dir, { recursive: true }); }

  /** Stream `req` into the store. Returns the saved metadata. */
  async save(req, { name, mime, uploadedBy }) {
    const kind = kindOf(name);
    if (!kind) throw Object.assign(new Error(`file type not allowed: ${name}`), { status: 415 });
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_FILE_BYTES) throw Object.assign(new Error('file too large (max 5 GB)'), { status: 413 });

    const now = new Date();
    const month = now.toISOString().slice(0, 7);
    const folder = join(this.dir, month);
    await mkdir(folder, { recursive: true });
    const id = randomUUID();
    const stored = `${id}__${safeName(name)}`;
    const finalPath = join(folder, stored);
    const partPath = finalPath + '.part';

    const hash = createHash('sha256');
    let size = 0;
    const out = createWriteStream(partPath, { flags: 'wx' });
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_FILE_BYTES) throw Object.assign(new Error('file too large (max 5 GB)'), { status: 413 });
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
      }
      await new Promise((resolve, reject) => out.end(err => (err ? reject(err) : resolve())));
      if (size === 0) throw Object.assign(new Error('empty file'), { status: 400 });
    } catch (e) {
      out.destroy();
      await rm(partPath, { force: true }); // our own incomplete temp file
      throw e;
    }
    await rename(partPath, finalPath);

    const meta = {
      id,
      name: name.slice(0, 255),
      kind,
      mime: mime || 'application/octet-stream',
      size,
      sha256: hash.digest('hex'),
      uploaded_by: uploadedBy,
      uploaded_at: now.toISOString(),
      path: `${month}/${stored}`,
    };
    await writeFile(join(folder, `${id}.meta.json`), JSON.stringify(meta, null, 2));
    return meta;
  }

  async list() {
    const out = [];
    let months = [];
    try { months = await readdir(this.dir, { withFileTypes: true }); } catch { return out; }
    for (const m of months) {
      if (!m.isDirectory() || !/^\d{4}-\d{2}$/.test(m.name)) continue;
      for (const f of await readdir(join(this.dir, m.name))) {
        if (!f.endsWith('.meta.json')) continue;
        try { out.push(JSON.parse(await readFile(join(this.dir, m.name, f), 'utf8'))); } catch { /* skip broken */ }
      }
    }
    return out.sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at));
  }

  async get(id) {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    const all = await this.list();
    const meta = all.find(m => m.id === id);
    if (!meta) return null;
    const full = join(this.dir, ...meta.path.split('/'));
    try { await stat(full); } catch { return null; }
    return { meta, stream: () => createReadStream(full) };
  }
}
