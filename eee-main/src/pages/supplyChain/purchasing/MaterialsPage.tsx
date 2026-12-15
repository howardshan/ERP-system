import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Boxes, Plus, RefreshCw, Loader2, Pencil } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { listItemStatus, saveItem, type MrpItemStatus } from '../../../services/purchasingApi';
import { PageHeader, SearchBox, ErrorBox, EditDialog, fmtNum, btnPrimary, th, td, type Field } from './ui';

export default function MaterialsPage({ canEdit }: { canEdit: boolean }) {
  const { t } = useTranslation('supplyChain');
  const [rows, setRows] = useState<MrpItemStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<MrpItemStatus | 'new' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setRows(await listItemStatus()); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (rows ?? []).filter(r => !s || r.item_code.toLowerCase().includes(s) || (r.description ?? '').toLowerCase().includes(s));
  }, [rows, q]);

  const fields: Field[] = [
    { key: 'item_code', label: t('pur.item.code'), required: true, readOnly: editing !== 'new' },
    { key: 'description', label: t('pur.item.desc'), wide: true },
    { key: 'uom', label: t('pur.item.uom') },
    { key: 'current_inv', label: t('pur.item.currentInv'), type: 'number' },
    { key: 'last_month_usage', label: t('pur.item.lastMonth'), type: 'number' },
    { key: 'avg_3_month_usage', label: t('pur.item.avg3'), type: 'number' },
    { key: 'incoming_po_recorded', label: t('pur.item.incomingRecorded'), type: 'number', placeholder: t('pur.item.incomingRecordedHint') },
    { key: 'notes', label: t('pur.notes'), type: 'textarea' },
  ];

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto space-y-4">
      <PageHeader icon={Boxes} title={t('pur.item.title')} subtitle={t('pur.item.subtitle')}>
        <SearchBox value={q} onChange={setQ} placeholder={t('pur.item.search')} />
        <button onClick={load} title={t('pur.refresh')} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">
          {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
        </button>
        {canEdit && <button onClick={() => setEditing('new')} className={btnPrimary}><Plus size={14} /> {t('pur.item.add')}</button>}
      </PageHeader>
      <ErrorBox message={error} />
      {rows && (
        <>
          <p className="text-[11px] text-slate-500">{t('pur.countOf', { shown: shown.length, total: rows.length })}</p>
          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className={th}>{t('pur.item.code')}</th>
                  <th className={th}>{t('pur.item.desc')}</th>
                  <th className={cn(th, 'text-right')}>{t('pur.item.currentInv')}</th>
                  <th className={cn(th, 'text-right')}>{t('pur.item.incoming')}</th>
                  <th className={cn(th, 'text-right')}>{t('pur.item.avg3')}</th>
                  <th className={cn(th, 'text-right')}>{t('pur.item.lastMonth')}</th>
                  <th className={cn(th, 'text-right')}>{t('pur.item.months')}</th>
                  <th className={cn(th, 'text-right')}>{t('pur.item.monthsIncoming')}</th>
                  <th className={th}>{t('pur.updated')}</th>
                  {canEdit && <th className={th} />}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shown.map(r => (
                  <tr key={r.id} className="hover:bg-slate-50/60">
                    <td className={cn(td, 'font-mono text-xs whitespace-nowrap')}>{r.item_code}</td>
                    <td className={cn(td, 'min-w-[180px]')}>{r.description || '—'}{r.uom ? <span className="text-slate-400 text-xs"> · {r.uom}</span> : null}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{fmtNum(r.current_inv)}</td>
                    <td className={cn(td, 'text-right tabular-nums')} title={t(`pur.item.incomingSource.${r.incoming_source}`)}>
                      {fmtNum(r.incoming_po)}{r.incoming_source === 'recorded' && <span className="text-slate-400">*</span>}
                    </td>
                    <td className={cn(td, 'text-right tabular-nums')}>{fmtNum(r.avg_3_month_usage)}</td>
                    <td className={cn(td, 'text-right tabular-nums text-slate-500')}>{fmtNum(r.last_month_usage)}</td>
                    <td className={cn(td, 'text-right tabular-nums text-slate-500')}>{fmtNum(r.months_of_stock, 1)}</td>
                    <td className={cn(td, 'text-right tabular-nums font-semibold', (r.months_with_incoming ?? 99) < 1 ? 'text-red-600' : (r.months_with_incoming ?? 99) < 2 ? 'text-amber-600' : 'text-slate-800')}>{fmtNum(r.months_with_incoming, 1)}</td>
                    <td className={cn(td, 'text-xs text-slate-500 whitespace-nowrap')}>{new Date(r.updated_at).toLocaleDateString()}</td>
                    {canEdit && (
                      <td className={td}>
                        <button onClick={() => setEditing(r)} title={t('pur.edit')} className="p-1.5 rounded-lg text-slate-400 hover:text-sky-700 hover:bg-sky-50"><Pencil size={14} /></button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length === 0 && <p className="text-sm text-slate-500 px-4 py-8 text-center">{rows.length ? t('pur.noMatch') : t('pur.item.empty')}</p>}
          </div>
          <p className="text-[11px] text-slate-400">{t('pur.item.footer')}</p>
        </>
      )}
      {editing && (
        <EditDialog
          title={editing === 'new' ? t('pur.item.add') : t('pur.item.editTitle', { code: editing.item_code })}
          fields={fields}
          initial={editing === 'new' ? {} : (editing as unknown as Record<string, unknown>)}
          onSave={async v => { await saveItem(editing === 'new' ? null : editing.id, v); await load(); }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
