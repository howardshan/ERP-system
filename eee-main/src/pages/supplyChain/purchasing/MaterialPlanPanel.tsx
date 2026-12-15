import { useTranslation } from 'react-i18next';
import { cn } from '../../../lib/utils';
import type { OrderRequirement } from '../../../services/purchasingApi';
import type { Arrival, UsageSummary } from './plan';
import { fmtNum } from './ui';

/** Expanded row of the Materials (MRP) page: arrivals, order needs, history-based needs and usage (BR-SC-18). */
export default function MaterialPlanPanel({ ready, arrivals, requirement, usage, years, usageThrough, history, leadKnown }: {
  ready: boolean;
  arrivals: Arrival[];
  requirement: OrderRequirement | null;
  usage: UsageSummary;
  years: number[];
  usageThrough: string | null;
  history: (number | null)[];
  leadKnown: boolean;
}) {
  const { t } = useTranslation('supplyChain');
  const box = 'bg-white border border-slate-200 rounded-lg p-3';
  const h = 'text-xs font-bold text-slate-800 mb-2';
  const cell = 'px-2 py-1';
  const now = new Date();

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
      <section className={box}>
        <h3 className={h}>{t('pur.plan.arrivalsTitle', { n: arrivals.length })}</h3>
        {arrivals.length === 0 ? <p className="text-slate-500">{t('pur.plan.noOpenPo')}</p> : (
          <div className="max-h-56 overflow-y-auto">
            <table className="w-full">
              <thead className="text-[10px] text-slate-500 text-left">
                <tr><th className={cell}>PO</th><th className={cell}>{t('pur.po.vendor')}</th><th className={cn(cell, 'text-right')}>{t('pur.po.remaining')}</th><th className={cell}>{t('pur.plan.arrival')}</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {arrivals.map((a, i) => (
                  <tr key={`${a.po_no}-${i}`}>
                    <td className={cn(cell, 'font-mono')}>{a.po_no}</td>
                    <td className={cn(cell, 'truncate max-w-[140px]')}>{a.vendor_name ?? '—'}</td>
                    <td className={cn(cell, 'text-right tabular-nums')}>{fmtNum(a.remaining)}</td>
                    <td className={cn(cell, 'whitespace-nowrap', a.overdue && 'text-red-600')}>
                      {a.date ?? <span className="text-slate-400">{t('pur.plan.unknown')}</span>}
                      {a.estimated && <span className="ml-1 text-[10px] text-slate-500">({t('pur.plan.est')})</span>}
                      {a.overdue && <span className="ml-1 text-[10px]">{t('pur.plan.overdue')}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-[10px] text-slate-400 mt-2">{leadKnown ? t('pur.plan.arrivalHint') : t('pur.plan.arrivalHintNoLead')}</p>
      </section>

      <section className={box}>
        <h3 className={h}>{t('pur.plan.needTitle')}</h3>
        {!ready ? <p className="text-slate-500">{t('pur.plan.notReadyShort')}</p> : (
          <table className="w-full">
            <thead className="text-[10px] text-slate-500 text-left">
              <tr><th className={cell} /><th className={cn(cell, 'text-right')}>{t('pur.plan.d7')}</th><th className={cn(cell, 'text-right')}>{t('pur.plan.d14')}</th><th className={cn(cell, 'text-right')}>{t('pur.plan.d21')}</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className={cell}>{t('pur.plan.byOrders')}</td>
                {[requirement?.qty_next_7, requirement?.qty_next_14, requirement?.qty_next_21].map((v, i) => <td key={i} className={cn(cell, 'text-right tabular-nums')}>{fmtNum(v ?? 0)}</td>)}
              </tr>
              <tr>
                <td className={cell}>{t('pur.plan.byHistory')}</td>
                {history.map((v, i) => <td key={i} className={cn(cell, 'text-right tabular-nums text-slate-600')}>{v == null ? '—' : fmtNum(v)}</td>)}
              </tr>
            </tbody>
          </table>
        )}
        {ready && (
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1">
            <dt className="text-slate-500">{t('pur.plan.openOrders')}</dt><dd className="text-right tabular-nums">{requirement?.open_orders ?? 0}</dd>
            <dt className="text-slate-500">{t('pur.plan.toIssue')}</dt><dd className="text-right tabular-nums font-semibold">{fmtNum(requirement?.qty_open ?? 0)}</dd>
            <dt className="text-slate-500">{t('pur.plan.overdueNeed')}</dt><dd className={cn('text-right tabular-nums', (requirement?.qty_overdue ?? 0) > 0 && 'text-amber-700')}>{fmtNum(requirement?.qty_overdue ?? 0)}</dd>
            <dt className="text-slate-500">{t('pur.plan.issuedMtd')}</dt><dd className="text-right tabular-nums">{fmtNum(usage.monthToDate)}</dd>
          </dl>
        )}
        <p className="text-[10px] text-slate-400 mt-2">{t('pur.plan.needHint')}</p>
      </section>

      <section className={cn(box, 'lg:col-span-2')}>
        <h3 className={h}>{t('pur.plan.usageTitle')}</h3>
        {!ready ? <p className="text-slate-500">{t('pur.plan.notReadyShort')}</p> : (
          <table className="w-full max-w-xl">
            <thead className="text-[10px] text-slate-500"><tr>{years.map(y => <th key={y} className={cn(cell, 'text-right')}>{y === now.getFullYear() ? t('pur.plan.ytd', { year: y }) : y}</th>)}</tr></thead>
            <tbody><tr>{years.map(y => <td key={y} className={cn(cell, 'text-right tabular-nums')}>{usage.byYear[y] != null ? fmtNum(usage.byYear[y]) : '—'}</td>)}</tr></tbody>
          </table>
        )}
        {ready && usageThrough && <p className="text-[10px] text-slate-400 mt-2">{t('pur.plan.usageThrough', { date: usageThrough })}</p>}
      </section>
    </div>
  );
}
