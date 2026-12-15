// One material's row of the imported MRP sheet, grouped and labelled so it reads
// easily: usage, stock, purchasing settings, and the sheet's own projection
// (Incoming PO / Beginning Inv pairs, in the sheet's column order). Values are
// shown as they are in the sheet, rounded for reading; nothing is recalculated.
import { useTranslation } from 'react-i18next';
import { cn } from '../../../lib/utils';
import { fmtNum } from './ui';

type Col = { key: string; label: string };

const GROUPS: { id: string; fields: { re: RegExp; key: string; digits?: number }[] }[] = [
  { id: 'usage', fields: [
    { re: /^last month usage/i, key: 'lastMonth' },
    { re: /3 month usage/i, key: 'avg3' },
    { re: /^month to date/i, key: 'mtd' },
    { re: /^below ave/i, key: 'belowAvg' },
    { re: /^planned demand/i, key: 'plannedDemand' },
    { re: /^planned usage/i, key: 'plannedUsage' },
  ] },
  { id: 'stock', fields: [
    { re: /^current inv$/i, key: 'currentInv' },
    { re: /^moh$/i, key: 'moh', digits: 1 },
  ] },
  { id: 'buying', fields: [
    { re: /^lead time/i, key: 'leadTime', digits: 1 },
    { re: /^moq$/i, key: 'moq' },
    { re: /^shelf life/i, key: 'shelfLife' },
    { re: /^suggested order/i, key: 'suggested' },
  ] },
];
const PROJECTION = /^(incoming po|beginning inv)\b/i;
const SKIP = /^(item ?#?|desc(ription)?|column [a-z]+)$/i;

const isNum = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)));
const show = (v: unknown, digits = 2) => (v == null || v === '' ? '—' : isNum(v) ? fmtNum(Number(v), digits) : String(v));

export default function MrpSheetDetails({ columns, row, itemKey, source }: {
  columns: Col[]; row: Record<string, unknown>; itemKey: string; source: string;
}) {
  const { t } = useTranslation('supplyChain');
  const used = new Set<string>([itemKey]);

  const groups = GROUPS.map(g => ({
    id: g.id,
    fields: g.fields.flatMap(f => {
      const col = columns.find(c => f.re.test(c.label));
      if (!col) return [];
      used.add(col.key);
      return [{ col, label: t(`pur.sheet.f.${f.key}`), digits: f.digits }];
    }),
  })).filter(g => g.fields.length);

  // The sheet's projection: Incoming PO / Beginning Inv columns in their own order.
  const proj = columns.filter(c => PROJECTION.test(c.label));
  proj.forEach(c => used.add(c.key));
  const projLabel = (c: Col) => {
    const n = c.label.match(/\((\d+)\)\s*$/)?.[1] ?? '1';
    return t(/^incoming/i.test(c.label) ? 'pur.sheet.incomingN' : 'pur.sheet.beginningN', { n });
  };

  // Anything else that has a value (blank helper columns are left out).
  const others = columns.filter(c => !used.has(c.key) && !SKIP.test(c.label) && row[c.key] != null && row[c.key] !== '');

  return (
    <div className="space-y-3">
      <p className="text-[11px] text-slate-500">{source}</p>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {groups.map(g => (
          <div key={g.id} className="bg-white border border-slate-200 rounded-lg px-3 py-2">
            <p className="text-[11px] font-bold text-slate-600 mb-1">{t(`pur.sheet.g.${g.id}`)}</p>
            <dl className="text-xs divide-y divide-slate-100">
              {g.fields.map(f => (
                <div key={f.col.key} className="flex justify-between gap-3 py-1">
                  <dt className="text-slate-500" title={f.col.label}>{f.label}</dt>
                  <dd className="text-slate-900 tabular-nums font-medium">{show(row[f.col.key], f.digits)}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>

      {proj.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg px-3 py-2">
          <p className="text-[11px] font-bold text-slate-600 mb-1">{t('pur.sheet.g.projection')}</p>
          <div className="overflow-x-auto">
            <table className="text-xs">
              <tbody>
                <tr>
                  {proj.map(c => <th key={c.key} title={c.label} className="px-2 py-1 text-left font-medium text-slate-500 whitespace-nowrap">{projLabel(c)}</th>)}
                </tr>
                <tr>
                  {proj.map(c => {
                    const v = row[c.key];
                    const neg = isNum(v) && Number(v) < 0;
                    return <td key={c.key} className={cn('px-2 py-1 tabular-nums whitespace-nowrap font-medium', neg ? 'text-red-600' : 'text-slate-900')}>{show(v, 0)}</td>;
                  })}
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-[10px] text-slate-400 mt-1">{t('pur.sheet.projectionNote')}</p>
        </div>
      )}

      {others.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg px-3 py-2">
          <p className="text-[11px] font-bold text-slate-600 mb-1">{t('pur.sheet.g.other')}</p>
          <dl className="text-xs grid grid-cols-1 md:grid-cols-3 gap-x-6">
            {others.map(c => (
              <div key={c.key} className="flex justify-between gap-3 py-1 border-b border-slate-100">
                <dt className="text-slate-500">{c.label}</dt>
                <dd className="text-slate-900 tabular-nums">{show(row[c.key])}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
