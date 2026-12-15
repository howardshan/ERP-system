// Small shared pieces for the purchasing pages: page header, search box, edit dialog.
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Search, X } from 'lucide-react';
import { cn } from '../../../lib/utils';

export const fmtNum = (n: number | null | undefined, digits = 2) =>
  n == null ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: digits });

export const fmtCell = (v: unknown) => (v == null || v === '' ? '' : typeof v === 'number' ? fmtNum(v, 4) : String(v));

export function PageHeader({ icon: Icon, title, subtitle, children }: {
  icon: React.ElementType; title: string; subtitle?: string; children?: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3 flex-wrap">
      <div>
        <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2"><Icon size={20} className="text-sky-600" /> {title}</h1>
        {subtitle && <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">{subtitle}</p>}
      </div>
      <div className="flex items-center gap-2 flex-wrap">{children}</div>
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative">
      <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
      <input
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="pl-8 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg w-64 max-w-full focus:outline-none focus:ring-2 focus:ring-sky-200"
      />
    </div>
  );
}

export function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null;
  return <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 whitespace-pre-wrap">{message}</p>;
}

export const btnPrimary = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 text-white text-sm font-semibold hover:bg-sky-700 disabled:opacity-40';
export const btnGhost = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40';
export const th = 'text-left font-semibold px-3 py-2 whitespace-nowrap';
export const td = 'px-3 py-2';

export type FieldType = 'text' | 'number' | 'date' | 'textarea' | 'checkbox';
export interface Field { key: string; label: string; type?: FieldType; required?: boolean; readOnly?: boolean; placeholder?: string; wide?: boolean }

/** Turn form strings back into values: '' → null, numbers parsed. */
export function readValues(fields: Field[], raw: Record<string, string | boolean>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.readOnly) continue;
    const v = raw[f.key];
    if (f.type === 'checkbox') { out[f.key] = !!v; continue; }
    const s = typeof v === 'string' ? v.trim() : '';
    if (s === '') { out[f.key] = null; continue; }
    out[f.key] = f.type === 'number' ? Number(s.replace(/,/g, '')) : s;
  }
  return out;
}

export function EditDialog({ title, fields, initial, onSave, onClose }: {
  title: string;
  fields: Field[];
  initial: Record<string, unknown>;
  onSave: (values: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation('supplyChain');
  const [raw, setRaw] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(fields.map(f => [f.key, f.type === 'checkbox' ? !!initial[f.key] : initial[f.key] == null ? '' : String(initial[f.key])])));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const missing = fields.filter(f => f.required && !f.readOnly && String(raw[f.key] ?? '').trim() === '');
    if (missing.length) { setError(t('pur.required', { fields: missing.map(f => f.label).join(', ') })); return; }
    const bad = fields.filter(f => f.type === 'number' && String(raw[f.key] ?? '').trim() !== '' && !Number.isFinite(Number(String(raw[f.key]).replace(/,/g, ''))));
    if (bad.length) { setError(t('pur.notNumber', { fields: bad.map(f => f.label).join(', ') })); return; }
    setSaving(true);
    try {
      await onSave(readValues(fields, raw));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <form onSubmit={submit} className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100">
          <h2 className="text-base font-bold text-slate-900">{title}</h2>
          <button type="button" onClick={onClose} disabled={saving} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"><X size={16} /></button>
        </div>
        <div className="px-5 py-4 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-3">
          {fields.map(f => (
            <label key={f.key} className={cn('text-xs font-semibold text-slate-600 flex flex-col gap-1', (f.wide || f.type === 'textarea') && 'sm:col-span-2')}>
              <span>{f.label}{f.required && !f.readOnly && <span className="text-red-500"> *</span>}</span>
              {f.type === 'checkbox' ? (
                <input type="checkbox" checked={!!raw[f.key]} disabled={f.readOnly} onChange={e => setRaw(r => ({ ...r, [f.key]: e.target.checked }))} className="w-4 h-4" />
              ) : f.type === 'textarea' ? (
                <textarea value={String(raw[f.key] ?? '')} readOnly={f.readOnly} rows={3} placeholder={f.placeholder}
                  onChange={e => setRaw(r => ({ ...r, [f.key]: e.target.value }))}
                  className="px-2.5 py-1.5 text-sm font-normal border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-200" />
              ) : (
                <input
                  type={f.type === 'date' ? 'date' : 'text'}
                  inputMode={f.type === 'number' ? 'decimal' : undefined}
                  value={String(raw[f.key] ?? '')}
                  readOnly={f.readOnly}
                  placeholder={f.placeholder}
                  onChange={e => setRaw(r => ({ ...r, [f.key]: e.target.value }))}
                  className={cn('px-2.5 py-1.5 text-sm font-normal border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-200', f.readOnly && 'bg-slate-50 text-slate-500')}
                />
              )}
            </label>
          ))}
        </div>
        <div className="px-5 py-3 border-t border-slate-100 space-y-2">
          <ErrorBox message={error} />
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={onClose} disabled={saving} className={btnGhost}>{t('pur.cancel')}</button>
            <button type="submit" disabled={saving} className={btnPrimary}>{saving && <Loader2 size={14} className="animate-spin" />} {t('pur.save')}</button>
          </div>
        </div>
      </form>
    </div>
  );
}
