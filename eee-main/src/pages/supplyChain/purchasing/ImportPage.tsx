import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Upload, RefreshCw, Loader2, FileSpreadsheet, CheckCircle2 } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { listImportFiles, runImport, type ImportFile, type ImportResult } from '../../../services/purchasingApi';
import { PageHeader, ErrorBox, btnPrimary, th, td } from './ui';

type Mode = 'add' | 'overwrite';

export default function ImportPage() {
  const { t } = useTranslation('supplyChain');
  const [files, setFiles] = useState<ImportFile[] | null>(null);
  const [mrp, setMrp] = useState<{ set: boolean; name?: string } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('add');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await listImportFiles();
      setFiles(r.files); setMrp(r.mrp_file); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function start() {
    if (!picked) return;
    setRunning(true); setResult(null); setError(null);
    try { setResult(await runImport(picked, mode)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setRunning(false); }
  }

  const option = (id: string, name: string, sub: string) => (
    <label key={id} className={cn('flex items-start gap-3 px-3 py-2 rounded-lg border cursor-pointer', picked === id ? 'border-sky-400 bg-sky-50' : 'border-slate-200 hover:bg-slate-50')}>
      <input type="radio" name="import-file" checked={picked === id} onChange={() => setPicked(id)} className="mt-1" />
      <FileSpreadsheet size={16} className="mt-0.5 text-emerald-600 shrink-0" />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-slate-800 truncate">{name}</span>
        <span className="block text-[11px] text-slate-500">{sub}</span>
      </span>
    </label>
  );

  const tableLabel: Record<string, string> = {
    mrp_item: t('pur.imp.tItems'), mrp_po_line: t('pur.imp.tPo'), mrp_vendor: t('pur.imp.tVendors'), mrp_item_vendor: t('pur.imp.tLinks'),
  };

  return (
    <div className="p-4 sm:p-8 max-w-4xl mx-auto space-y-5">
      <PageHeader icon={Upload} title={t('pur.imp.title')} subtitle={t('pur.imp.subtitle')}>
        <button onClick={load} title={t('pur.refresh')} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"><RefreshCw size={16} /></button>
      </PageHeader>
      <ErrorBox message={error} />

      <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
        <h2 className="text-sm font-bold text-slate-900">{t('pur.imp.step1')}</h2>
        {mrp?.set && option('mrp', mrp.name ?? 'MRP', t('pur.imp.mrpFile'))}
        {files?.map(f => option(f.id, f.name, `${t('pur.imp.library')} · ${(f.size / 1024).toFixed(0)} KB · ${new Date(f.uploaded_at).toLocaleDateString()} · ${f.uploaded_by}`))}
        {files && files.length === 0 && !mrp?.set && <p className="text-sm text-slate-500">{t('pur.imp.noFiles')}</p>}
      </section>

      <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
        <h2 className="text-sm font-bold text-slate-900">{t('pur.imp.step2')}</h2>
        {(['add', 'overwrite'] as Mode[]).map(m => (
          <label key={m} className={cn('flex items-start gap-3 px-3 py-2 rounded-lg border cursor-pointer', mode === m ? 'border-sky-400 bg-sky-50' : 'border-slate-200 hover:bg-slate-50')}>
            <input type="radio" name="import-mode" checked={mode === m} onChange={() => setMode(m)} className="mt-1" />
            <span>
              <span className="block text-sm font-medium text-slate-800">{t(`pur.imp.mode.${m}`)}</span>
              <span className="block text-[11px] text-slate-500">{t(`pur.imp.mode.${m}Hint`)}</span>
            </span>
          </label>
        ))}
      </section>

      <div className="flex items-center gap-3">
        <button onClick={start} disabled={!picked || running} className={btnPrimary}>
          {running ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} {running ? t('pur.imp.running') : t('pur.imp.start')}
        </button>
        <p className="text-[11px] text-slate-500">{t('pur.imp.note')}</p>
      </div>

      {result && (
        <section className="bg-white border border-emerald-200 rounded-xl p-4 space-y-3">
          <h2 className="text-sm font-bold text-emerald-800 flex items-center gap-2"><CheckCircle2 size={16} /> {t('pur.imp.done', { file: result.file })}</h2>
          <p className="text-xs text-slate-600">
            {t('pur.imp.found', {
              mrp: result.found.mrp ?? t('pur.imp.none'), po: result.found.po ?? t('pur.imp.none'), vendor: result.found.vendor ?? t('pur.imp.none'),
            })}
          </p>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-[11px] text-slate-500">
              <tr><th className={th}>{t('pur.imp.table')}</th><th className={cn(th, 'text-right')}>{t('pur.imp.inFile')}</th><th className={cn(th, 'text-right')}>{result.mode === 'add' ? t('pur.imp.added') : t('pur.imp.written')}</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {Object.entries(result.tables).map(([k, v]) => (
                <tr key={k}><td className={td}>{tableLabel[k] ?? k}</td><td className={cn(td, 'text-right tabular-nums')}>{v.in_file}</td><td className={cn(td, 'text-right tabular-nums font-semibold')}>{v.written}</td></tr>
              ))}
            </tbody>
          </table>
          <div>
            <p className="text-xs font-semibold text-slate-700 mb-1">{t('pur.imp.sheets', { n: result.datasets.length })}</p>
            <ul className="text-xs text-slate-600 space-y-0.5">
              {result.datasets.map(d => (
                <li key={d.id}>
                  · {d.sheet}: {t('pur.imp.sheetLine', { rows: d.rows, cols: d.columns })}
                  {d.replaces_versions > 0 && ` · ${t('pur.imp.keptOld', { n: d.replaces_versions })}`}
                  {d.truncated && <span className="text-amber-700"> · {t('pur.imp.truncated')}</span>}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
