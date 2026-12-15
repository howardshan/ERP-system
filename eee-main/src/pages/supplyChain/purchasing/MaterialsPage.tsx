import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Boxes, Plus, RefreshCw, Loader2, Pencil, ChevronRight, ChevronDown, Info } from 'lucide-react';
import { cn } from '../../../lib/utils';
import {
  listItemStatus, saveItem, getMrpSheet, getPlanData, listItemVendors,
  type MrpItemStatus, type MrpSheet, type PlanData, type MrpItemVendor,
} from '../../../services/purchasingApi';
import { leadDays } from '../ReorderPage';
import { arrivalsOf, nextArrival, usageSummary, yearsShown, historicNeed, groupBy, indexBy, codeKey, todayIso, DAYS_PER_MONTH } from './plan';
import MaterialPlanPanel from './MaterialPlanPanel';
import MrpSheetDetails from './MrpSheetDetails';
import { PageHeader, SearchBox, ErrorBox, EditDialog, fmtNum, fmtCell, btnPrimary, th, td, type Field } from './ui';

// Columns of the imported MRP sheet worth seeing in the list (matched by header text).
const SHEET_COLS: { re: RegExp; i18n: string }[] = [
  { re: /^lead time/i, i18n: 'pur.item.sheetLead' },
  { re: /^moq$/i, i18n: 'pur.item.sheetMoq' },
  { re: /^shelf life/i, i18n: 'pur.item.sheetShelf' },
  { re: /^suggested order/i, i18n: 'pur.item.sheetSuggested' },
];

export default function MaterialsPage({ canEdit }: { canEdit: boolean }) {
  const { t } = useTranslation('supplyChain');
  const [rows, setRows] = useState<MrpItemStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<MrpItemStatus | 'new' | null>(null);
  const [sheet, setSheet] = useState<MrpSheet | null>(null);
  // Width of the table's scroll box: an opened row's details are pinned to it,
  // so they stay on screen however wide the table is.
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  });
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [plan, setPlan] = useState<PlanData | null>(null);
  const [links, setLinks] = useState<MrpItemVendor[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [items, sh, pl, lk] = await Promise.all([
        listItemStatus(), getMrpSheet().catch(() => null), getPlanData().catch(() => null), listItemVendors().catch(() => []),
      ]);
      setRows(items); setSheet(sh); setPlan(pl); setLinks(lk); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (rows ?? []).filter(r => !s || r.item_code.toLowerCase().includes(s) || (r.description ?? '').toLowerCase().includes(s));
  }, [rows, q]);

  const sheetCols = useMemo(() => (sheet ? SHEET_COLS.map(c => ({ ...c, col: sheet.columns.find(x => c.re.test(x.label)) })).filter(c => c.col) : []), [sheet]);
  const sheetRow = (code: string) => sheet?.byItem.get(code.trim().toUpperCase());
  const toggle = (id: number) => setOpen(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const today = todayIso();
  const leadCol = sheet?.columns.find(c => /^lead time/i.test(c.label));
  const linesBy = useMemo(() => groupBy(plan?.openLines ?? [], l => l.item_code), [plan]);
  const usageBy = useMemo(() => groupBy(plan?.usage ?? [], u => u.item_code), [plan]);
  const reqBy = useMemo(() => indexBy(plan?.requirements ?? []), [plan]);
  const linksBy = useMemo(() => groupBy(links.filter(l => l.item_code), l => l.item_code!), [links]);
  /** Lead time in days: the MRP sheet's "Lead Time (Months)", else the vendor link's lead time ("3 weeks" …), primary vendor first. */
  const leadOf = (code: string): number | null => {
    const v = leadCol ? Number(sheetRow(code)?.[leadCol.key]) : NaN;
    if (Number.isFinite(v) && v > 0) return v * DAYS_PER_MONTH;
    const ls = [...(linksBy.get(codeKey(code)) ?? [])].sort((a, b) => Number(b.is_primary) - Number(a.is_primary));
    for (const l of ls) { const d = leadDays(l.lead_time); if (d != null) return d; }
    return null;
  };
  const planReady = !!plan?.ready;
  const colCount = 9 + sheetCols.length + (planReady ? 3 : 1) + (canEdit ? 1 : 0);
  const om = plan?.orderMeta, um = plan?.usageMeta;
  const ordersStale = !!om?.so_latest_promise_date && om.so_latest_promise_date < today;
  const usageStale = !!um?.data_through && um.data_through < new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);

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
      {plan && !planReady && (
        <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 flex gap-2"><Info size={14} className="shrink-0 mt-0.5 text-slate-400" />{t('pur.plan.notReady')}</p>
      )}
      {planReady && (
        <div className="text-[11px] text-slate-600 bg-white border border-slate-200 rounded-lg px-3 py-2 space-y-0.5">
          <p>
            {om?.so_source_sheet
              ? t('pur.plan.ordersFrom', { sheet: om.so_source_sheet, orders: om.so_open_orders, lines: om.so_open_lines, latest: om.so_latest_order_date ?? '—', promise: om.so_latest_promise_date ?? '—' })
              : t('pur.plan.noOrders')}
            {ordersStale && <span className="text-amber-700 font-semibold"> {t('pur.plan.ordersStale')}</span>}
          </p>
          <p>
            {um ? t('pur.plan.usageFrom', { sheet: um.source_sheet ?? '—', from: um.data_from ?? '—', through: um.data_through ?? '—' }) : t('pur.plan.noUsage')}
            {usageStale && <span className="text-amber-700 font-semibold"> {t('pur.plan.usageStale')}</span>}
          </p>
        </div>
      )}
      {rows && (
        <>
          <p className="text-[11px] text-slate-500">{t('pur.countOf', { shown: shown.length, total: rows.length })}</p>
          <div ref={boxRef} className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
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
                  <th className={th}>{t('pur.plan.nextArrival')}</th>
                  {planReady && <th className={cn(th, 'text-right')}>{t('pur.plan.openOrders')}</th>}
                  {planReady && <th className={cn(th, 'text-right whitespace-nowrap')} title={t('pur.plan.need7_14_21Hint')}>{t('pur.plan.need7_14_21')}</th>}
                  {sheetCols.map(c => <th key={c.i18n} className={cn(th, 'text-right')}>{t(c.i18n)}</th>)}
                  <th className={th}>{t('pur.updated')}</th>
                  {canEdit && <th className={th} />}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shown.map(r => {
                  const sr = sheetRow(r.item_code);
                  const arrivals = arrivalsOf(linesBy.get(codeKey(r.item_code)) ?? [], leadOf(r.item_code), today);
                  const next = nextArrival(arrivals);
                  const overdue = arrivals.filter(a => a.overdue).length;
                  const req = reqBy.get(codeKey(r.item_code));
                  return (
                  <Fragment key={r.id}>
                  <tr className="hover:bg-slate-50/60">
                    <td className={cn(td, 'font-mono text-xs whitespace-nowrap')}>
                      <button onClick={() => toggle(r.id)} title={t('pur.item.showAll')} className="inline-flex items-center gap-1 hover:text-sky-700">
                        {open.has(r.id) ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{r.item_code}
                      </button>
                    </td>
                    <td className={cn(td, 'min-w-[180px]')}>{r.description || '—'}{r.uom ? <span className="text-slate-400 text-xs"> · {r.uom}</span> : null}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{fmtNum(r.current_inv)}</td>
                    <td className={cn(td, 'text-right tabular-nums')} title={t(`pur.item.incomingSource.${r.incoming_source}`)}>
                      {fmtNum(r.incoming_po)}{r.incoming_source === 'recorded' && <span className="text-slate-400">*</span>}
                    </td>
                    <td className={cn(td, 'text-right tabular-nums')}>{fmtNum(r.avg_3_month_usage)}</td>
                    <td className={cn(td, 'text-right tabular-nums text-slate-500')}>{fmtNum(r.last_month_usage)}</td>
                    <td className={cn(td, 'text-right tabular-nums text-slate-500')}>{fmtNum(r.months_of_stock, 1)}</td>
                    <td className={cn(td, 'text-right tabular-nums font-semibold', (r.months_with_incoming ?? 99) < 1 ? 'text-red-600' : (r.months_with_incoming ?? 99) < 2 ? 'text-amber-600' : 'text-slate-800')}>{fmtNum(r.months_with_incoming, 1)}</td>
                    <td className={cn(td, 'whitespace-nowrap text-xs')}>
                      {next ? (
                        <span title={next.estimated ? t('pur.plan.estimatedHint') : undefined}>
                          {next.date} <span className="text-slate-500 tabular-nums">· {fmtNum(next.qty)}</span>
                          {next.estimated && <span className="ml-1 text-[10px] font-semibold text-slate-500 bg-slate-100 border border-slate-200 rounded px-1">{t('pur.plan.est')}</span>}
                        </span>
                      ) : <span className="text-slate-400">—</span>}
                      {overdue > 0 && <span className="block text-[10px] text-red-600">{t('pur.plan.overdueLines', { n: overdue })}</span>}
                    </td>
                    {planReady && <td className={cn(td, 'text-right tabular-nums')}>{req ? req.open_orders : '—'}</td>}
                    {planReady && (
                      <td className={cn(td, 'text-right tabular-nums whitespace-nowrap text-xs')}>
                        {req ? `${fmtNum(req.qty_next_7)} / ${fmtNum(req.qty_next_14)} / ${fmtNum(req.qty_next_21)}` : '—'}
                      </td>
                    )}
                    {sheetCols.map(c => <td key={c.i18n} className={cn(td, 'text-right tabular-nums whitespace-nowrap')}>{sr ? fmtCell(sr[c.col!.key]) || '—' : '—'}</td>)}
                    <td className={cn(td, 'text-xs text-slate-500 whitespace-nowrap')}>{new Date(r.updated_at).toLocaleDateString()}</td>
                    {canEdit && (
                      <td className={td}>
                        <button onClick={() => setEditing(r)} title={t('pur.edit')} className="p-1.5 rounded-lg text-slate-400 hover:text-sky-700 hover:bg-sky-50"><Pencil size={14} /></button>
                      </td>
                    )}
                  </tr>
                  {open.has(r.id) && (
                    <tr className="bg-slate-50/70">
                      <td colSpan={colCount} className="p-0">
                        <div className="sticky left-0 px-4 py-3 space-y-4" style={boxWidth ? { width: boxWidth } : undefined}>
                        <MaterialPlanPanel
                          ready={planReady}
                          arrivals={arrivals}
                          requirement={req ?? null}
                          usage={usageSummary(usageBy.get(codeKey(r.item_code)) ?? [])}
                          years={yearsShown()}
                          usageThrough={um?.data_through ?? null}
                          history={[7, 14, 21].map(d => historicNeed(r.avg_3_month_usage, d))}
                          leadKnown={leadOf(r.item_code) != null}
                        />
                        {sr && sheet && (
                          <MrpSheetDetails
                            columns={sheet.columns}
                            row={sr}
                            itemKey={sheet.itemKey}
                            source={t('pur.item.sheetFrom', { sheet: sheet.dataset.source_sheet ?? sheet.dataset.title, date: new Date(sheet.dataset.created_at).toLocaleDateString() })}
                          />
                        )}
                        </div>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ); })}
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
