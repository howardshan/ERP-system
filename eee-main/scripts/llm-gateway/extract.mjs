// Zero-dependency text extraction for the local document review.
//
//   text:   txt md csv json xml html rtf        (UTF-8, falls back to GB18030)
//   office: docx xlsx xlsm pptx odt ods odp     (zip + XML, Node's own zlib)
//   pdf:    pdfjs-dist (already a project dependency), local cmaps for CJK
//   other:  old binary doc/xls/ppt, images, video, audio, archives
//           → { supported: false, reason } — needs extra local tooling.
//
// Everything runs in this process; nothing is sent anywhere.

import { readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { extname, join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const MAX_TEXT_CHARS = 300_000;

// ── zip ─────────────────────────────────────────────────────────────────────
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66_000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.set(name, { method, compSize, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return {
    names: [...entries.keys()],
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
      const data = buf.subarray(start, start + e.compSize);
      if (e.method === 0) return data.toString('utf8');
      if (e.method === 8) return inflateRawSync(data).toString('utf8');
      throw new Error(`unsupported zip method ${e.method}`);
    },
  };
}

// ── XML helpers ─────────────────────────────────────────────────────────────
export const decode = (s) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const stripTags = (s) => decode(s.replace(/<[^>]+>/g, ''));
const tidy = (s) => s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const byNumber = (re) => (a, b) => Number(a.match(re)?.[1] ?? 0) - Number(b.match(re)?.[1] ?? 0);

function docx(z) {
  const parts = ['word/document.xml', ...z.names.filter(n => /^word\/(header|footer|footnotes|endnotes)\d*\.xml$/.test(n))];
  return parts.map(n => z.read(n)).filter(Boolean).map(x => stripTags(x
    .replace(/<w:instrText[^>]*>[\s\S]*?<\/w:instrText>/g, '')
    .replace(/<w:delText[^>]*>[\s\S]*?<\/w:delText>/g, '')
    .replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>(?=\s*<\/w:tc>)/g, '').replace(/<\/w:tc>/g, '\t')
    .replace(/\t?<\/w:tr>/g, '\n').replace(/<\/w:p>/g, '\n'))).join('\n\n');
}

function pptx(z) {
  const slides = z.names.filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort(byNumber(/slide(\d+)\.xml/));
  return slides.map((n, i) => `## Slide ${i + 1}\n` + stripTags(z.read(n).replace(/<\/a:p>/g, '\n').replace(/<a:br\/>/g, '\n'))).join('\n\n');
}

function xlsx(z) {
  const shared = [];
  const ss = z.read('xl/sharedStrings.xml');
  if (ss) for (const si of ss.match(/<si>[\s\S]*?<\/si>/g) ?? []) {
    shared.push(decode((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map(t => t.replace(/<[^>]+>/g, '')).join('')));
  }
  const rels = new Map();
  for (const m of (z.read('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) rels.set(m[1], m[2]);
  const sheets = [...(z.read('xl/workbook.xml') ?? '').matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)]
    .map(m => ({ name: decode(m[1]), path: 'xl/' + (rels.get(m[2]) ?? '').replace(/^\/?xl\//, '') }));
  const out = [];
  for (const sh of sheets) {
    const xml = z.read(sh.path);
    if (!xml) continue;
    const rows = [];
    for (const row of xml.match(/<row[^>]*>[\s\S]*?<\/row>/g) ?? []) {
      if (rows.length >= 2000) { rows.push('…(more rows)'); break; }
      const cells = [];
      for (const c of row.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
        const t = c.match(/ t="([^"]+)"/)?.[1];
        const v = c.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        if (t === 's' && v != null) cells.push(shared[Number(v)] ?? '');
        else if (t === 'inlineStr') cells.push(decode((c.match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1]) ?? ''));
        else cells.push(v != null ? decode(v) : '');
      }
      if (cells.some(x => x !== '')) rows.push(cells.join('\t'));
    }
    out.push(`## Sheet: ${sh.name}\n${rows.join('\n')}`);
  }
  return out.join('\n\n');
}

function odf(z) {
  const x = z.read('content.xml') ?? '';
  return stripTags(x.replace(/<text:tab\/>/g, '\t').replace(/<text:line-break\/>/g, '\n')
    .replace(/<\/table:table-cell>/g, '\t').replace(/<\/table:table-row>/g, '\n')
    .replace(/<\/text:p>/g, '\n').replace(/<\/text:h>/g, '\n'));
}

// ── plain text ──────────────────────────────────────────────────────────────
function decodeText(buf) {
  const utf8 = new TextDecoder('utf-8').decode(buf);
  const bad = (utf8.match(/�/g) ?? []).length;
  if (bad > Math.max(3, utf8.length * 0.01)) {
    try { return new TextDecoder('gb18030').decode(buf); } catch { /* no ICU */ }
  }
  return utf8.replace(/^﻿/, '');
}

function rtf(s) {
  return s.replace(/\{\\\*[^{}]*\}/g, '').replace(/\\par[d]?/g, '\n').replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\[a-z]+-?\d* ?/gi, '').replace(/[{}]/g, '');
}

// ── pdf ─────────────────────────────────────────────────────────────────────
const MAX_PDF_PAGES = 500;
let pdfjs;
async function pdf(path) {
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  pdfjs ??= await import(pathToFileURL(join(root, 'legacy', 'build', 'pdf.mjs')).href);
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(await readFile(path)),
    cMapUrl: join(root, 'cmaps') + '/', cMapPacked: true,          // read from disk, never fetched
    standardFontDataUrl: join(root, 'standard_fonts') + '/',
    disableFontFace: true, useSystemFonts: false, isEvalSupported: false, verbosity: 0,
  }).promise;
  try {
    const out = [];
    const n = Math.min(doc.numPages, MAX_PDF_PAGES);
    for (let i = 1; i <= n; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      let line = '', text = '';
      for (const it of tc.items) {
        if (!('str' in it)) continue;
        line += it.str;
        if (it.hasEOL) { text += line + '\n'; line = ''; }
      }
      out.push(`## Page ${i}\n${text + line}`);
      page.cleanup();
    }
    if (doc.numPages > n) out.push(`…(${doc.numPages - n} more pages not read)`);
    return out.join('\n\n');
  } finally { await doc.destroy(); }
}

const UNSUPPORTED = {
  doc: 'old binary Word format — save as .docx', xls: 'old binary Excel format — save as .xlsx', ppt: 'old binary PowerPoint format — save as .pptx',
};

/** Extract plain text from one file. Never throws: returns { supported, text?, reason? }. */
export async function extractText(path, name = path) {
  const ext = extname(name).slice(1).toLowerCase();
  try {
    if (UNSUPPORTED[ext]) return { supported: false, reason: UNSUPPORTED[ext] };
    let text;
    if (ext === 'pdf') {
      text = tidy((await pdf(path)).replace(/^## Page \d+\n?$/gm, ''));
      if (!text) return { supported: false, reason: 'PDF has no text layer (scanned images) — needs local OCR' };
    } else
    if (['txt', 'md', 'csv', 'json', 'xml'].includes(ext)) text = decodeText(await readFile(path));
    else if (ext === 'html') text = stripTags(decodeText(await readFile(path)).replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<\/(p|div|tr|li|h\d)>/gi, '\n'));
    else if (ext === 'rtf') text = rtf(decodeText(await readFile(path)));
    else if (ext === 'docx') text = docx(readZip(await readFile(path)));
    else if (ext === 'pptx') text = pptx(readZip(await readFile(path)));
    else if (ext === 'xlsx' || ext === 'xlsm') text = xlsx(readZip(await readFile(path)));
    else if (['odt', 'ods', 'odp'].includes(ext)) text = odf(readZip(await readFile(path)));
    else return { supported: false, reason: `.${ext} is not a text document (image / video / audio / archive need separate local tools)` };
    text = tidy(text);
    if (!text) return { supported: true, text: '', reason: 'no text found (maybe scanned images only)' };
    return { supported: true, text: text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) + '\n…(truncated)' : text };
  } catch (e) {
    return { supported: false, reason: `could not read: ${e.message}` };
  }
}
