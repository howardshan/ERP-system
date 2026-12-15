// Per-material planning figures for the Materials (MRP) page (BR-SC-18).
// Pure functions: the data comes from purchasingApi.getPlanData().

import type { OpenPoLine, OrderRequirement, UsageMonth } from '../../../services/purchasingApi';

export const DAYS_PER_MONTH = 30.4;

const key = (code: string) => code.trim().toUpperCase();
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const todayIso = () => iso(new Date());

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

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.round(days));
  return iso(d);
}

/** One open PO line with the date it should arrive: ETA when purchasing filled it in, else order date + lead time (an estimate). */
export interface Arrival extends OpenPoLine {
  date: string | null;
  estimated: boolean;
  overdue: boolean;
}

export function arrivalsOf(lines: OpenPoLine[], leadDays: number | null, today = todayIso()): Arrival[] {
  return lines
    .map(l => {
      const date = l.eta ?? (l.order_date && leadDays != null ? addDays(l.order_date, leadDays) : null);
      return { ...l, date, estimated: !l.eta && date != null, overdue: date != null && date < today };
    })
    .sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'));
}

/** The next arrival on or after today (quantities of lines due the same day are added up). */
export function nextArrival(arrivals: Arrival[]): { date: string; qty: number; estimated: boolean } | null {
  const upcoming = arrivals.filter(a => a.date && !a.overdue);
  if (!upcoming.length) return null;
  const date = upcoming[0].date!;
  const same = upcoming.filter(a => a.date === date);
  return { date, qty: same.reduce((s, a) => s + a.remaining, 0), estimated: same.some(a => a.estimated) };
}

export interface UsageSummary {
  /** Usage per calendar year, e.g. { 2023: …, 2024: …, 2025: …, 2026: … } (the current year so far). */
  byYear: Record<number, number>;
  /** Used so far this month (提料 already issued). */
  monthToDate: number;
}

export function usageSummary(rows: UsageMonth[], now = new Date()): UsageSummary {
  const byYear: Record<number, number> = {};
  let monthToDate = 0;
  for (const r of rows) {
    byYear[r.year] = (byYear[r.year] ?? 0) + r.qty_used;
    if (r.year === now.getFullYear() && r.month === now.getMonth() + 1) monthToDate += r.qty_used;
  }
  return { byYear, monthToDate };
}

/** The last three full years and the current year so far. */
export function yearsShown(now = new Date()): number[] {
  const y = now.getFullYear();
  return [y - 3, y - 2, y - 1, y];
}

/** Need over the next days from the 3-month average usage. */
export const historicNeed = (avg3: number | null, days: number) => (avg3 == null ? null : (avg3 / DAYS_PER_MONTH) * days);

export function groupBy<T>(rows: T[], code: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(code(r));
    const list = m.get(k);
    if (list) list.push(r); else m.set(k, [r]);
  }
  return m;
}

export const indexBy = (rows: OrderRequirement[]) => new Map(rows.map(r => [key(r.item_code), r]));
export const codeKey = key;
