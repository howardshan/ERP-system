import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShoppingCart, RefreshCw, Loader2, Search, AlertTriangle } from 'lucide-react';
import { cn } from '../../lib/utils';
import { getLowStock, type LowStock as MrpLowStock, type LowStockRow as MrpLowStockRow } from '../../services/purchasingApi';

const THRESHOLDS = [1, 2, 3, 6];
const DAYS_PER_MONTH = 30.4;

/** Lead time in days, only when the text names a unit ("3 weeks", "45 days", "2 months", "6周"). Bare numbers are not guessed. */
export function leadDays(v: string | number | null | undefined): number | null {
  if (v == null || typeof v === 'number') return null;
  const m = String(v).toLowerCase().match(/(\d+(?:\.\d+)?)\s*(?:-|–|to|~)?\s*(?:\d+(?:\.\d+)?)?\s*(days?|d\b|天|weeks?|wks?|w\b|周|星期|months?|mos?\b|个月|月)/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2];
  if (/^(day|d$|天)/.test(unit)) return n;
  if (/^(week|wk|w$|周|星期)/.test(unit)) return n * 7;
  return n * DAYS_PER_MONTH;
}

type Level = 'stockout' | 'critical' | 'low';

export function levelOf(row: MrpLowStockRow): Level {
  const left = row.months_with_incoming ?? 0;
  const lead = leadDays(row.vendors[0]?.lead_time);
  if (lead != null && lead / DAYS_PER_MONTH >= left) return 'stockout';
  return left < 1 ? 'critical' : 'low';
}

const LEVEL_STYLE: Record<Level, string> = {
  stockout: 'bg-red-50 text-red-700 border-red-200',
  critical: 'bg-orange-50 text-orange-700 border-orange-200',
  low: 'bg-amber-50 text-amber-700 border-amber-200',
};

const fmt = (n: number | null | undefined, digits = 1) =>
  n == null ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: digits });

function MonthsBar({ value, threshold }: { value: number | null; threshold: number }) {
  const pct = value == null ? 0 : Math.max(0, Math.min(1, value / threshold)) * 100;
  return (
    <div className="flex items-center gap-2 min-w-[110px]">
      <div className="flex-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
        <div className={cn('h-full rounded-full', (value ?? 0) < 1 ? 'bg-red-500' : 'bg-amber-500')} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-xs font-semibold tabular-nums w-8 text-right">{fmt(value)}</span>
    </div>
  );
}

export default function ReorderPage() {
  const { t } = useTranslation('supplyChain');
  const [months, setMonths] = useState(2);
  const [data, setData] = useState<MrpLowStock | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');

  const load = useCallback(async (m: number) => {
    setLoading(true);
    try {
      const res = await getLowStock(m, 100000);
      if (res.error) throw new Error(res.error);
      setData(res);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(months); }, [load, months]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = data?.rows ?? [];
    return q ? all.filter(r => [r.item, r.description, ...r.vendors.map(v => v.vendor)].some(x => x?.toLowerCase().includes(q))) : all;
  }, [data, query]);

  const counts = useMemo(() => {
    const c: Record<Level, number> = { stockout: 0, critical: 0, low: 0 };
    for (const r of data?.rows ?? []) c[levelOf(r)]++;
    return c;
  }, [data]);

  const empty = !!data && data.as_of.startsWith('1970');

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto space-y-5">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <ShoppingCart size={20} className="text-sky-600" /> {t('reorder.title')}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">{t('reorder.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-slate-300 overflow-hidden text-xs font-semibold" role="group" aria-label={t('reorder.threshold')}>
            {THRESHOLDS.map(m => (
              <button
                key={m}
                onClick={() => setMonths(m)}
                className={cn('px-3 py-1.5', m === months ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50')}
              >
                {t('reorder.underMonths', { n: m })}
              </button>
            ))}
          </div>
          <button onClick={() => load(months)} title={t('reorder.refresh')} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">
            {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
          </button>
        </div>
      </div>

      {error && (
        <div className="text-sm bg-red-50 border border-red-200 text-red-800 rounded-xl px-4 py-3">
          <p className="font-semibold">{t('reorder.loadError')}</p>
          <p className="text-xs mt-1 opacity-80">{error}</p>
        </div>
      )}

      {empty && (
        <div className="text-sm bg-sky-50 border border-sky-200 text-sky-900 rounded-xl px-4 py-3">
          <p className="font-semibold">{t('reorder.notSetUp')}</p>
          <p className="text-xs mt-1 opacity-80">{t('reorder.notSetUpHint')}</p>
        </div>
      )}

      {data && !empty && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
              <p className="text-[11px] text-slate-500">{t('reorder.total', { n: data.threshold_months })}</p>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">{data.total}</p>
            </div>
            {(['stockout', 'critical', 'low'] as Level[]).map(l => (
              <div key={l} className={cn('border rounded-xl px-4 py-3', LEVEL_STYLE[l])}>
                <p className="text-[11px] opacity-80">{t(`reorder.level.${l}`)}</p>
                <p className="text-2xl font-bold tabular-nums">{counts[l]}</p>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={t('reorder.search')}
                className="pl-8 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg w-64 max-w-full focus:outline-none focus:ring-2 focus:ring-sky-200"
              />
            </div>
            <p className="text-[11px] text-slate-500">{t('reorder.asOf', { at: new Date(data.as_of).toLocaleString() })}</p>
          </div>

          {data.total === 0 ? (
            <p className="text-sm text-slate-500 bg-white border border-slate-200 rounded-xl px-4 py-8 text-center">{t('reorder.none', { n: data.threshold_months })}</p>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="text-left font-semibold px-3 py-2">{t('reorder.col.item')}</th>
                    <th className="text-left font-semibold px-3 py-2">{t('reorder.col.desc')}</th>
                    <th className="text-right font-semibold px-3 py-2">{t('reorder.col.onHand')}</th>
                    <th className="text-right font-semibold px-3 py-2">{t('reorder.col.incoming')}</th>
                    <th className="text-right font-semibold px-3 py-2">{t('reorder.col.avgUse')}</th>
                    <th className="text-right font-semibold px-3 py-2">{t('reorder.col.lastMonth')}</th>
                    <th className="text-right font-semibold px-3 py-2">{t('reorder.col.monthsOnHand')}</th>
                    <th className="text-left font-semibold px-3 py-2">{t('reorder.col.monthsWithIncoming')}</th>
                    <th className="text-left font-semibold px-3 py-2">{t('reorder.col.vendor')}</th>
                    <th className="text-left font-semibold px-3 py-2">{t('reorder.col.leadTime')}</th>
                    <th className="text-left font-semibold px-3 py-2">{t('reorder.col.moq')}</th>
                    <th className="text-left font-semibold px-3 py-2">{t('reorder.col.status')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map(r => {
                    const v = r.vendors[0];
                    const level = levelOf(r);
                    return (
                      <tr key={r.item} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">{r.item}</td>
                        <td className="px-3 py-2 min-w-[160px]">{r.description || '—'}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{fmt(r.current_inv, 2)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{fmt(r.incoming_po, 2)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{fmt(r.avg_3_month_usage, 2)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-500">{fmt(r.last_month_usage, 2)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-500">{fmt(r.months_of_stock)}</td>
                        <td className="px-3 py-2"><MonthsBar value={r.months_with_incoming} threshold={data.threshold_months} /></td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {v?.vendor ?? <span className="text-slate-400">{t('reorder.noVendor')}</span>}
                          {r.vendors.length > 1 && <span className="text-[11px] text-slate-400"> +{r.vendors.length - 1}</span>}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">{v?.lead_time ?? '—'}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{v?.moq ?? '—'}</td>
                        <td className="px-3 py-2">
                          <span className={cn('inline-flex items-center gap-1 text-[11px] font-semibold border rounded px-1.5 py-0.5 whitespace-nowrap', LEVEL_STYLE[level])}>
                            {level === 'stockout' && <AlertTriangle size={11} />} {t(`reorder.level.${level}`)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {rows.length === 0 && <p className="text-sm text-slate-500 px-4 py-6 text-center">{t('reorder.noMatch')}</p>}
            </div>
          )}
          <p className="text-[11px] text-slate-400">{t('reorder.footer')}</p>
        </>
      )}
    </div>
  );
}
