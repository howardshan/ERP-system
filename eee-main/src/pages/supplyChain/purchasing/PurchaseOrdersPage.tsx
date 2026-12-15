import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ClipboardList, Plus, RefreshCw, Loader2, Pencil } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { listPoLines, savePoLine, type MrpPoLine } from '../../../services/purchasingApi';
import { PageHeader, SearchBox, ErrorBox, EditDialog, fmtNum, btnPrimary, th, td, type Field } from './ui';

export default function PurchaseOrdersPage({ canEdit }: { canEdit: boolean }) {
  const { t } = useTranslation('supplyChain');
  const [rows, setRows] = useState<MrpPoLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [openOnly, setOpenOnly] = useState(true);
  const [editing, setEditing] = useState<MrpPoLine | 'new' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setRows(await listPoLines()); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (rows ?? []).filter(r => (!openOnly || r.open)
      && (!s || [r.po_no, r.item_code, r.description, r.vendor_name, r.status].some(v => (v ?? '').toLowerCase().includes(s))));
  }, [rows, q, openOnly]);

  const isNew = editing === 'new';
  // The ETA column exists once migration M-177 is applied.
  const hasEta = (rows ?? []).some(r => 'eta' in r);
  const fields: Field[] = [
    { key: 'po_no', label: t('pur.po.poNo'), required: true, readOnly: !isNew },
    { key: 'item_code', label: t('pur.po.item'), required: true, readOnly: !isNew },
    { key: 'line_no', label: t('pur.po.lineNo'), type: 'number', readOnly: !isNew, placeholder: '1' },
    { key: 'order_date', label: t('pur.po.orderDate'), type: 'date' },
    { key: 'description', label: t('pur.po.desc'), wide: true },
    { key: 'vendor_name', label: t('pur.po.vendor') },
    { key: 'status', label: t('pur.po.status'), placeholder: 'Open / Partial / Received' },
    { key: 'ord_qty', label: t('pur.po.ordQty'), type: 'number' },
    { key: 'unit_price', label: t('pur.po.unitPrice'), type: 'number' },
    { key: 'total', label: t('pur.po.total'), type: 'number' },
    { key: 'del_qty', label: t('pur.po.delQty'), type: 'number' },
    ...(hasEta ? [{ key: 'eta', label: t('pur.po.eta'), type: 'date', placeholder: t('pur.po.etaHint') } as Field] : []),
    { key: 'delivery_date', label: t('pur.po.deliveryDate'), type: 'date' },
    { key: 'notes', label: t('pur.notes'), type: 'textarea' },
  ];

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto space-y-4">
      <PageHeader icon={ClipboardList} title={t('pur.po.title')} subtitle={t('pur.po.subtitle')}>
        <div className="flex rounded-lg border border-slate-300 overflow-hidden text-xs font-semibold">
          {[true, false].map(v => (
            <button key={String(v)} onClick={() => setOpenOnly(v)} className={cn('px-3 py-1.5', openOnly === v ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50')}>
              {v ? t('pur.po.openOnly') : t('pur.po.all')}
            </button>
          ))}
        </div>
        <SearchBox value={q} onChange={setQ} placeholder={t('pur.po.search')} />
        <button onClick={load} title={t('pur.refresh')} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">
          {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
        </button>
        {canEdit && <button onClick={() => setEditing('new')} className={btnPrimary}><Plus size={14} /> {t('pur.po.add')}</button>}
      </PageHeader>
      <ErrorBox message={error} />
      {rows && (
        <>
          <p className="text-[11px] text-slate-500">{t('pur.countOf', { shown: shown.length, total: rows.length })}</p>
          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className={th}>{t('pur.po.poNo')}</th>
                  <th className={th}>{t('pur.po.orderDate')}</th>
                  <th className={th}>{t('pur.po.item')}</th>
                  <th className={th}>{t('pur.po.desc')}</th>
                  <th className={th}>{t('pur.po.vendor')}</th>
                  <th className={cn(th, 'text-right')}>{t('pur.po.ordQty')}</th>
                  <th className={cn(th, 'text-right')}>{t('pur.po.delQty')}</th>
                  <th className={cn(th, 'text-right')}>{t('pur.po.remaining')}</th>
                  {hasEta && <th className={th}>{t('pur.po.eta')}</th>}
                  <th className={cn(th, 'text-right')}>{t('pur.po.unitPrice')}</th>
                  <th className={th}>{t('pur.po.status')}</th>
                  {canEdit && <th className={th} />}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shown.map(r => (
                  <tr key={r.id} className="hover:bg-slate-50/60">
                    <td className={cn(td, 'font-mono text-xs whitespace-nowrap')}>{r.po_no}{r.line_no > 1 && <span className="text-slate-400"> #{r.line_no}</span>}</td>
                    <td className={cn(td, 'whitespace-nowrap text-xs')}>{r.order_date ?? '—'}</td>
                    <td className={cn(td, 'font-mono text-xs whitespace-nowrap')}>{r.item_code}</td>
                    <td className={cn(td, 'min-w-[160px]')}>{r.description || '—'}</td>
                    <td className={cn(td, 'whitespace-nowrap')}>{r.vendor_name || '—'}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{fmtNum(r.ord_qty)}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{fmtNum(r.del_qty)}</td>
                    <td className={cn(td, 'text-right tabular-nums font-semibold', r.open ? 'text-amber-700' : 'text-slate-400')}>{fmtNum(r.remaining)}</td>
                    {hasEta && <td className={cn(td, 'whitespace-nowrap text-xs')}>{r.eta ?? (r.open ? <span className="text-slate-400">—</span> : '')}</td>}
                    <td className={cn(td, 'text-right tabular-nums text-slate-500')}>{fmtNum(r.unit_price, 4)}</td>
                    <td className={td}>
                      <span className={cn('text-[11px] font-semibold rounded px-1.5 py-0.5 border whitespace-nowrap', r.open ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-slate-50 text-slate-500 border-slate-200')}>
                        {r.status || (r.open ? t('pur.po.open') : t('pur.po.closed'))}
                      </span>
                    </td>
                    {canEdit && (
                      <td className={td}>
                        <button onClick={() => setEditing(r)} title={t('pur.edit')} className="p-1.5 rounded-lg text-slate-400 hover:text-sky-700 hover:bg-sky-50"><Pencil size={14} /></button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length === 0 && <p className="text-sm text-slate-500 px-4 py-8 text-center">{rows.length ? t('pur.noMatch') : t('pur.po.empty')}</p>}
          </div>
          <p className="text-[11px] text-slate-400">{t('pur.po.footer')}</p>
        </>
      )}
      {editing && (
        <EditDialog
          title={isNew ? t('pur.po.add') : t('pur.po.editTitle', { po: (editing as MrpPoLine).po_no, item: (editing as MrpPoLine).item_code })}
          fields={fields}
          initial={isNew ? { line_no: 1 } : (editing as unknown as Record<string, unknown>)}
          onSave={async v => {
            if (isNew && v.line_no == null) v.line_no = 1;
            await savePoLine(isNew ? null : (editing as MrpPoLine).id, v);
            await load();
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
