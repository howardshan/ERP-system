// File library — uploads/downloads go to the LLM gateway on the model host
// (scripts/llm-gateway), which stores files on that computer's disk.
// Every call carries the ERP login token; the gateway checks
// supply_chain · documents · view / upload.

import { authHeaders, errorOf, getOllamaConfig } from './ollamaApi';

export type FileKind = 'document' | 'image' | 'video' | 'audio' | 'archive';

export interface LibraryFile {
  id: string;
  name: string;
  kind: FileKind;
  mime: string;
  size: number;
  sha256: string;
  uploaded_by: string;
  uploaded_at: string;
}

export interface LibraryListing {
  files: LibraryFile[];
  allowed_extensions: string[];
  max_bytes: number;
}

function base() {
  return getOllamaConfig().gatewayUrl.replace(/\/+$/, '');
}

export async function listFiles(): Promise<LibraryListing> {
  const res = await fetch(`${base()}/files`, { headers: await authHeaders(), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw await errorOf(res);
  return res.json();
}

/** Upload one file; `onProgress` gets 0..1. Returns an abort function + the result promise. */
export function uploadFile(
  file: File,
  onProgress: (fraction: number) => void,
): { abort: () => void; done: Promise<LibraryFile> } {
  const xhr = new XMLHttpRequest();
  const done = (async () => {
    const headers = await authHeaders();
    return new Promise<LibraryFile>((resolve, reject) => {
      xhr.open('POST', `${base()}/files?name=${encodeURIComponent(file.name)}`);
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      xhr.onload = () => {
        let body: { error?: string } & Partial<LibraryFile> = {};
        try { body = JSON.parse(xhr.responseText); } catch { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body as LibraryFile);
        else reject(new Error(body.error ? `${body.error} (HTTP ${xhr.status})` : `HTTP ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error('network error'));
      xhr.onabort = () => reject(new Error('aborted'));
      xhr.send(file);
    });
  })();
  return { abort: () => xhr.abort(), done };
}

export async function downloadFile(f: LibraryFile): Promise<void> {
  const res = await fetch(`${base()}/files/${encodeURIComponent(f.id)}`, { headers: await authHeaders() });
  if (!res.ok) throw await errorOf(res);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = f.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}
