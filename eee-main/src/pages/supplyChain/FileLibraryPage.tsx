import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FolderOpen, Upload, RefreshCw, Download, FileText, Image as ImageIcon, Film, Music, Archive,
  CheckCircle2, XCircle, X, Search, AlertCircle,
} from 'lucide-react';
import {
  listFiles, uploadFile, downloadFile, formatBytes, type LibraryFile, type FileKind,
} from '../../services/fileLibraryApi';
import { usePermissions } from '../../contexts/PermissionContext';

const KIND_ICON: Record<FileKind, React.ElementType> = {
  document: FileText, image: ImageIcon, video: Film, audio: Music, archive: Archive,
};

// Fallback until the gateway tells us its list (kept in sync with files.mjs).
const DEFAULT_EXTS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'txt', 'md', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'mp4', 'mov', 'mkv', 'webm', 'avi', 'mp3', 'wav', 'm4a', 'zip'];
const CONCURRENCY = 2;

interface QueueItem {
  key: string;
  file: File;
  status: 'waiting' | 'uploading' | 'done' | 'error';
  progress: number;
  error?: string;
  abort?: () => void;
}

export default function FileLibraryPage() {
  const { t } = useTranslation('supplyChain');
  const { can } = usePermissions();
  const canUpload = can('supply_chain', 'documents', 'upload');

  const [files, setFiles] = useState<LibraryFile[]>([]);
  const [exts, setExts] = useState<string[]>(DEFAULT_EXTS);
  const [maxBytes, setMaxBytes] = useState(5 * 1024 ** 3);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [kind, setKind] = useState<'all' | FileKind>('all');
  const [query, setQuery] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await listFiles();
      setFiles(r.files);
      if (r.allowed_extensions?.length) setExts(r.allowed_extensions);
      if (r.max_bytes) setMaxBytes(r.max_bytes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  function enqueue(list: FileList | File[]) {
    const items: QueueItem[] = Array.from(list).map(file => {
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      const base = { key: `${file.name}-${file.size}-${Math.random()}`, file, progress: 0 };
      if (!exts.includes(ext)) return { ...base, status: 'error', error: t('files.typeNotAllowed') };
      if (file.size > maxBytes) return { ...base, status: 'error', error: t('files.tooLarge', { max: formatBytes(maxBytes) }) };
      if (file.size === 0) return { ...base, status: 'error', error: t('files.empty') };
      return { ...base, status: 'waiting' };
    });
    setQueue(prev => [...prev, ...items]);
  }

  // Simple scheduler: keep up to CONCURRENCY uploads running.
  useEffect(() => {
    const running = queue.filter(q => q.status === 'uploading').length;
    const next = queue.filter(q => q.status === 'waiting').slice(0, Math.max(0, CONCURRENCY - running));
    if (next.length === 0) return;
    const update = (key: string, patch: Partial<QueueItem>) =>
      setQueue(prev => prev.map(q => (q.key === key ? { ...q, ...patch } : q)));
    for (const item of next) {
      const { abort, done } = uploadFile(item.file, p => update(item.key, { progress: p }));
      update(item.key, { status: 'uploading', abort });
      done
        .then(meta => {
          update(item.key, { status: 'done', progress: 1, abort: undefined });
          setFiles(prev => [meta, ...prev]);
        })
        .catch(e => update(item.key, { status: 'error', error: e instanceof Error ? e.message : String(e), abort: undefined }));
    }
  }, [queue]);

  const active = queue.some(q => q.status === 'waiting' || q.status === 'uploading');
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files.filter(f => (kind === 'all' || f.kind === kind) && (!q || f.name.toLowerCase().includes(q) || f.uploaded_by?.toLowerCase().includes(q)));
  }, [files, kind, query]);

  const kinds: Array<'all' | FileKind> = ['all', 'document', 'video', 'image', 'audio', 'archive'];

  return (
    <div className="p-4 sm:p-8 max-w-5xl mx-auto space-y-5">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2"><FolderOpen size={20} className="text-sky-600" /> {t('files.title')}</h1>
          <p className="text-xs text-slate-500 mt-0.5">{t('files.subtitle')}</p>
        </div>
        <button onClick={refresh} disabled={loading} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-40" title={t('files.refresh')}>
          <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 text-xs bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2">
          <AlertCircle size={14} className="shrink-0 mt-0.5" />
          <span>{t('files.loadError')}: {error}</span>
        </div>
      )}

      {/* Upload area — the button is the primary path; drag-drop is a bonus (Tauri WebView). */}
      {canUpload && (
        <div
          onDragOver={e => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => { e.preventDefault(); setDragOver(false); if (e.dataTransfer.files?.length) enqueue(e.dataTransfer.files); }}
          className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors ${dragOver ? 'border-sky-500 bg-sky-50' : 'border-slate-300 bg-white'}`}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={exts.map(e => '.' + e).join(',')}
            className="hidden"
            onChange={e => { if (e.target.files?.length) enqueue(e.target.files); e.target.value = ''; }}
          />
          <button
            onClick={() => inputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold"
          >
            <Upload size={15} /> {t('files.choose')}
          </button>
          <p className="text-xs text-slate-500 mt-2">{t('files.dropHint', { max: formatBytes(maxBytes) })}</p>
          <p className="text-[10px] text-slate-400 mt-1">{t('files.types')}: {exts.join(', ')}</p>
        </div>
      )}

      {/* Upload queue */}
      {queue.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          <div className="flex items-center justify-between px-4 py-2">
            <span className="text-xs font-bold text-slate-700">
              {t('files.queue', { done: queue.filter(q => q.status === 'done').length, total: queue.length })}
            </span>
            {!active && (
              <button onClick={() => setQueue([])} className="text-[11px] text-slate-500 hover:text-slate-800">{t('files.clearQueue')}</button>
            )}
          </div>
          {queue.map(q => (
            <div key={q.key} className="px-4 py-2 flex items-center gap-3 text-xs">
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-slate-800">{q.file.name}</span>
                  <span className="shrink-0 text-slate-400">{formatBytes(q.file.size)}</span>
                </div>
                {q.status === 'uploading' && (
                  <div className="h-1.5 bg-slate-100 rounded-full mt-1 overflow-hidden">
                    <div className="h-full bg-sky-500 transition-all" style={{ width: `${Math.round(q.progress * 100)}%` }} />
                  </div>
                )}
                {q.status === 'error' && <p className="text-red-600 mt-0.5">{q.error}</p>}
                {q.status === 'waiting' && <p className="text-slate-400 mt-0.5">{t('files.waiting')}</p>}
              </div>
              {q.status === 'uploading' && (
                <>
                  <span className="w-10 text-right text-slate-500">{Math.round(q.progress * 100)}%</span>
                  <button onClick={() => q.abort?.()} title={t('files.cancel')} className="text-slate-400 hover:text-red-600"><X size={14} /></button>
                </>
              )}
              {q.status === 'done' && <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />}
              {q.status === 'error' && <XCircle size={15} className="text-red-500 shrink-0" />}
            </div>
          ))}
        </div>
      )}

      {/* Filters */}
      <div className="flex items-center gap-2 flex-wrap">
        {kinds.map(k => (
          <button
            key={k}
            onClick={() => setKind(k)}
            className={`text-xs px-3 py-1 rounded-full border ${kind === k ? 'bg-sky-600 border-sky-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
          >
            {t(`files.kind.${k}`)}
          </button>
        ))}
        <div className="relative ml-auto">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('files.search')}
            className="pl-7 pr-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white focus:outline-none focus:ring-2 focus:ring-sky-500"
          />
        </div>
      </div>

      {/* File list */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 text-left">
            <tr>
              <th className="px-4 py-2 font-semibold">{t('files.col.name')}</th>
              <th className="px-4 py-2 font-semibold">{t('files.col.size')}</th>
              <th className="px-4 py-2 font-semibold">{t('files.col.by')}</th>
              <th className="px-4 py-2 font-semibold">{t('files.col.at')}</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-10 text-center text-slate-400 italic">{loading ? t('files.loading') : t('files.empty_list')}</td></tr>
            )}
            {visible.map(f => {
              const Icon = KIND_ICON[f.kind] ?? FileText;
              return (
                <tr key={f.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2">
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon size={14} className="text-sky-600 shrink-0" />
                      <span className="truncate text-slate-800" title={f.name}>{f.name}</span>
                    </span>
                  </td>
                  <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{formatBytes(f.size)}</td>
                  <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{f.uploaded_by}</td>
                  <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{new Date(f.uploaded_at).toLocaleString()}</td>
                  <td className="px-4 py-2 text-right">
                    <button
                      onClick={() => downloadFile(f).catch(e => setError(e instanceof Error ? e.message : String(e)))}
                      className="inline-flex items-center gap-1 text-sky-700 hover:text-sky-900 font-semibold"
                    >
                      <Download size={13} /> {t('files.download')}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[10px] text-slate-400">{t('files.storageNote')}</p>
    </div>
  );
}
