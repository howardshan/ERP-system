import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Table2, Plus, RefreshCw, Loader2, Pencil, Columns3, ChevronLeft, ChevronRight, FileSpreadsheet } from 'lucide-react';
import { cn } from '../../../lib/utils';
import {
  listDatasets, listDatasetRows, saveDatasetRow, createDataset, addDatasetColumn,
  type Dataset, type DatasetRow,
} from '../../../services/purchasingApi';
import { PageHeader, SearchBox, ErrorBox, EditDialog, fmtCell, btnPrimary, btnGhost, th, td, type Field } from './ui';

const PAGE_SIZE = 100;

export default function DataTablesPage({ canEdit }: { canEdit: boolean }) {
  const { t } = useTranslation('supplyChain');
  const [sets, setSets] = useState<Dataset[] | null>(null);
  const [showOld, setShowOld] = useState(false);
  const [filter, setFilter] = useState('');
  const [current, setCurrent] = useState<Dataset | null>(null);
  const [rows, setRows] = useState<DatasetRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editRow, setEditRow] = useState<DatasetRow | 'new' | null>(null);
  const [dialog, setDialog] = useState<'newTable' | 'newColumn' | null>(null);

  const loadSets = useCallback(async () => {
    try { setSets(await listDatasets()); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { loadSets(); }, [loadSets]);

  const loadRows = useCallback(async (ds: Dataset, p: number, search: string) => {
    setLoading(true);
    try {
      const res = await listDatasetRows(ds, { q: search, page: p, pageSize: PAGE_SIZE });
      setRows(res.rows); setTotal(res.total); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { if (current) loadRows(current, page, query); }, [current, page, query, loadRows]);
  useEffect(() => { const id = setTimeout(() => { setPage(0); setQuery(q); }, 350); return () => clearTimeout(id); }, [q]);

  const visibleSets = useMemo(() => {
    const s = filter.trim().toLowerCase();
    return (sets ?? []).filter(d => (showOld || d.is_current) && (!s || [d.title, d.source_file, d.source_sheet].some(v => (v ?? '').toLowerCase().includes(s))));
  }, [sets, showOld, filter]);

  const pick = (d: Dataset) => { setCurrent(d); setPage(0); setQ(''); setQuery(''); setRows([]); setTotal(0); };
  const rowFields: Field[] = (current?.columns ?? []).map(c => ({ key: c.key, label: c.label }));
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="p-4 sm:p-8 max-w-[1400px] mx-auto space-y-4">
      <PageHeader icon={Table2} title={t('pur.data.title')} subtitle={t('pur.data.subtitle')}>
        <button onClick={loadSets} title={t('pur.refresh')} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"><RefreshCw size={16} /></button>
        {canEdit && <button onClick={() => setDialog('newTable')} className={btnGhost}><Plus size={14} /> {t('pur.data.newTable')}</button>}
      </PageHeader>
      <ErrorBox message={error} />

      <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-4 items-start">
        <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
          <input value={filter} onChange={e => setFilter(e.target.value)} placeholder={t('pur.data.filterTables')}
            className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-200" />
          <label className="flex items-center gap-2 text-xs text-slate-500">
            <input type="checkbox" checked={showOld} onChange={e => setShowOld(e.target.checked)} /> {t('pur.data.showOld')}
          </label>
          <div className="max-h-[65vh] overflow-y-auto -mx-1">
            {visibleSets.map(d => (
              <button key={d.id} onClick={() => pick(d)}
                className={cn('w-full text-left px-2 py-1.5 rounded-lg text-sm flex items-start gap-2', current?.id === d.id ? 'bg-sky-50 text-sky-900' : 'hover:bg-slate-50 text-slate-700')}>
                <FileSpreadsheet size={14} className="mt-0.5 shrink-0 text-emerald-600" />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{d.source_sheet ?? d.title}</span>
                  <span className="block truncate text-[11px] text-slate-400">
                    {d.source_file ?? t('pur.data.manual')} · {new Date(d.created_at).toLocaleDateString()}{!d.is_current && ` · ${t('pur.data.oldVersion')}`}
                  </span>
                </span>
              </button>
            ))}
            {sets && visibleSets.length === 0 && <p className="text-xs text-slate-500 px-2 py-4">{sets.length ? t('pur.noMatch') : t('pur.data.empty')}</p>}
          </div>
        </div>

        <div className="space-y-3 min-w-0">
          {!current ? (
            <p className="text-sm text-slate-500 bg-white border border-slate-200 rounded-xl px-4 py-10 text-center">{t('pur.data.pick')}</p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-slate-900 truncate">{current.title}</h2>
                  <p className="text-[11px] text-slate-500">
                    {t('pur.data.meta', { cols: current.columns.length, rows: total })}
                    {current.header_row ? ` · ${t('pur.data.headerRow', { n: current.header_row })}` : ''}
                    {!current.is_current && ` · ${t('pur.data.oldVersion')}`}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <SearchBox value={q} onChange={setQ} placeholder={t('pur.data.searchRows')} />
                  {loading && <Loader2 size={16} className="animate-spin text-slate-400" />}
                  {canEdit && <button onClick={() => setDialog('newColumn')} className={btnGhost}><Columns3 size={14} /> {t('pur.data.addColumn')}</button>}
                  {canEdit && current.columns.length > 0 && <button onClick={() => setEditRow('new')} className={btnPrimary}><Plus size={14} /> {t('pur.data.addRow')}</button>}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-[11px] text-slate-500">
                    <tr>
                      <th className={cn(th, 'text-slate-400')}>#</th>
                      {current.columns.map(c => <th key={c.key} className={th}>{c.label}</th>)}
                      {canEdit && <th className={th} />}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map(r => (
                      <tr key={r.id} className="hover:bg-slate-50/60">
                        <td className={cn(td, 'text-[11px] text-slate-400 tabular-nums')}>{r.row_no ?? '+'}</td>
                        {current.columns.map(c => <td key={c.key} className={cn(td, 'whitespace-nowrap max-w-[280px] truncate')} title={fmtCell(r.data[c.key])}>{fmtCell(r.data[c.key])}</td>)}
                        {canEdit && (
                          <td className={td}><button onClick={() => setEditRow(r)} title={t('pur.edit')} className="p-1.5 rounded-lg text-slate-400 hover:text-sky-700 hover:bg-sky-50"><Pencil size={14} /></button></td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!loading && rows.length === 0 && <p className="text-sm text-slate-500 px-4 py-8 text-center">{query ? t('pur.noMatch') : t('pur.data.noRows')}</p>}
              </div>
              {pages > 1 && (
                <div className="flex items-center justify-end gap-2 text-xs text-slate-600">
                  <button disabled={page === 0} onClick={() => setPage(p => p - 1)} className="p-1.5 rounded-lg border border-slate-300 disabled:opacity-40"><ChevronLeft size={14} /></button>
                  <span>{t('pur.data.page', { page: page + 1, pages })}</span>
                  <button disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)} className="p-1.5 rounded-lg border border-slate-300 disabled:opacity-40"><ChevronRight size={14} /></button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <p className="text-[11px] text-slate-400">{t('pur.data.footer')}</p>

      {editRow && current && (
        <EditDialog
          title={editRow === 'new' ? t('pur.data.addRow') : t('pur.data.editRow', { n: editRow.row_no ?? '' })}
          fields={rowFields}
          initial={editRow === 'new' ? {} : editRow.data}
          onSave={async v => {
            // Keep values of columns not shown in the form; drop empty ones.
            const base = editRow === 'new' ? {} : { ...editRow.data };
            for (const [k, val] of Object.entries(v)) { if (val == null) delete base[k]; else base[k] = val; }
            await saveDatasetRow(current, editRow === 'new' ? null : editRow.id, base);
            await loadRows(current, page, query);
          }}
          onClose={() => setEditRow(null)}
        />
      )}
      {dialog === 'newTable' && (
        <EditDialog
          title={t('pur.data.newTable')}
          fields={[{ key: 'title', label: t('pur.data.tableName'), required: true, wide: true }, { key: 'columns', label: t('pur.data.columnNames'), required: true, type: 'textarea', placeholder: t('pur.data.columnNamesHint') }]}
          initial={{}}
          onSave={async v => {
            const labels = String(v.columns).split(/[\n,，]/).map(s => s.trim()).filter(Boolean);
            const ds = await createDataset(String(v.title), labels);
            await loadSets(); pick(ds);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'newColumn' && current && (
        <EditDialog
          title={t('pur.data.addColumn')}
          fields={[{ key: 'label', label: t('pur.data.columnName'), required: true, wide: true }]}
          initial={{}}
          onSave={async v => { const ds = await addDatasetColumn(current, String(v.label)); setCurrent(ds); await loadSets(); }}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
