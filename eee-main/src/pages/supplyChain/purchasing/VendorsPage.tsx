import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Truck, Plus, RefreshCw, Loader2, Pencil } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { listVendors, saveVendor, listItemVendors, saveItemVendor, type MrpVendor, type MrpItemVendor } from '../../../services/purchasingApi';
import { PageHeader, SearchBox, ErrorBox, EditDialog, btnPrimary, th, td, type Field } from './ui';

type Tab = 'links' | 'vendors';

export default function VendorsPage({ canEdit }: { canEdit: boolean }) {
  const { t } = useTranslation('supplyChain');
  const [tab, setTab] = useState<Tab>('links');
  const [vendors, setVendors] = useState<MrpVendor[] | null>(null);
  const [links, setLinks] = useState<MrpItemVendor[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [editVendor, setEditVendor] = useState<MrpVendor | 'new' | null>(null);
  const [editLink, setEditLink] = useState<MrpItemVendor | 'new' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [v, l] = await Promise.all([listVendors(), listItemVendors()]);
      setVendors(v); setLinks(l); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const s = q.trim().toLowerCase();
  const has = (...vals: (string | null)[]) => !s || vals.some(v => (v ?? '').toLowerCase().includes(s));
  const shownLinks = useMemo(() => (links ?? []).filter(l => has(l.item_code, l.ingredient, l.vendor_name)), [links, s]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownVendors = useMemo(() => (vendors ?? []).filter(v => has(v.name, v.contact_email, v.contact_phone)), [vendors, s]); // eslint-disable-line react-hooks/exhaustive-deps

  const vendorFields: Field[] = [
    { key: 'name', label: t('pur.vendor.name'), required: true, readOnly: editVendor !== 'new', wide: true },
    { key: 'contact_email', label: t('pur.vendor.email') },
    { key: 'contact_phone', label: t('pur.vendor.phone') },
    { key: 'notes', label: t('pur.notes'), type: 'textarea' },
  ];
  const linkFields: Field[] = [
    { key: 'item_code', label: t('pur.link.item'), readOnly: editLink !== 'new' },
    { key: 'ingredient', label: t('pur.link.ingredient'), readOnly: editLink !== 'new' },
    { key: 'vendor_name', label: t('pur.link.vendor'), required: true, readOnly: editLink !== 'new', wide: true },
    { key: 'lead_time', label: t('pur.link.leadTime'), placeholder: '3 weeks / 45 days' },
    { key: 'moq', label: t('pur.link.moq'), placeholder: '1 drum / 500 lb' },
    { key: 'is_primary', label: t('pur.link.primary'), type: 'checkbox' },
    { key: 'notes', label: t('pur.notes'), type: 'textarea' },
  ];

  const tabBtn = (id: Tab, label: string, n?: number) => (
    <button onClick={() => setTab(id)} className={cn('px-3 py-1.5', tab === id ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50')}>
      {label}{n != null && <span className="opacity-70"> · {n}</span>}
    </button>
  );

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto space-y-4">
      <PageHeader icon={Truck} title={t('pur.vendor.title')} subtitle={t('pur.vendor.subtitle')}>
        <div className="flex rounded-lg border border-slate-300 overflow-hidden text-xs font-semibold">
          {tabBtn('links', t('pur.link.tab'), links?.length)}
          {tabBtn('vendors', t('pur.vendor.tab'), vendors?.length)}
        </div>
        <SearchBox value={q} onChange={setQ} placeholder={t('pur.vendor.search')} />
        <button onClick={load} title={t('pur.refresh')} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">
          {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
        </button>
        {canEdit && (
          <button onClick={() => (tab === 'links' ? setEditLink('new') : setEditVendor('new'))} className={btnPrimary}>
            <Plus size={14} /> {tab === 'links' ? t('pur.link.add') : t('pur.vendor.add')}
          </button>
        )}
      </PageHeader>
      <ErrorBox message={error} />

      {tab === 'links' && links && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className={th}>{t('pur.link.item')}</th>
                <th className={th}>{t('pur.link.ingredient')}</th>
                <th className={th}>{t('pur.link.vendor')}</th>
                <th className={th}>{t('pur.link.leadTime')}</th>
                <th className={th}>{t('pur.link.moq')}</th>
                <th className={th}>{t('pur.notes')}</th>
                {canEdit && <th className={th} />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shownLinks.map(l => (
                <tr key={l.id} className="hover:bg-slate-50/60">
                  <td className={cn(td, 'font-mono text-xs whitespace-nowrap')}>{l.item_code ?? '—'}</td>
                  <td className={td}>{l.ingredient ?? '—'}</td>
                  <td className={cn(td, 'whitespace-nowrap')}>
                    {l.vendor_name}
                    {l.is_primary && <span className="ml-1.5 text-[10px] font-semibold text-sky-700 bg-sky-50 border border-sky-200 rounded px-1">{t('pur.link.primary')}</span>}
                  </td>
                  <td className={cn(td, 'whitespace-nowrap')}>{l.lead_time ?? '—'}</td>
                  <td className={cn(td, 'whitespace-nowrap')}>{l.moq ?? '—'}</td>
                  <td className={cn(td, 'text-xs text-slate-500 max-w-[240px] truncate')}>{l.notes ?? ''}</td>
                  {canEdit && (
                    <td className={td}><button onClick={() => setEditLink(l)} title={t('pur.edit')} className="p-1.5 rounded-lg text-slate-400 hover:text-sky-700 hover:bg-sky-50"><Pencil size={14} /></button></td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {shownLinks.length === 0 && <p className="text-sm text-slate-500 px-4 py-8 text-center">{links.length ? t('pur.noMatch') : t('pur.link.empty')}</p>}
        </div>
      )}

      {tab === 'vendors' && vendors && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className={th}>{t('pur.vendor.name')}</th>
                <th className={th}>{t('pur.vendor.email')}</th>
                <th className={th}>{t('pur.vendor.phone')}</th>
                <th className={th}>{t('pur.vendor.supplies')}</th>
                <th className={th}>{t('pur.notes')}</th>
                {canEdit && <th className={th} />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shownVendors.map(v => (
                <tr key={v.id} className="hover:bg-slate-50/60">
                  <td className={cn(td, 'font-semibold whitespace-nowrap')}>{v.name}</td>
                  <td className={td}>{v.contact_email ?? '—'}</td>
                  <td className={cn(td, 'whitespace-nowrap')}>{v.contact_phone ?? '—'}</td>
                  <td className={cn(td, 'tabular-nums')}>{(links ?? []).filter(l => l.vendor_name.toLowerCase() === v.name.toLowerCase()).length}</td>
                  <td className={cn(td, 'text-xs text-slate-500 max-w-[240px] truncate')}>{v.notes ?? ''}</td>
                  {canEdit && (
                    <td className={td}><button onClick={() => setEditVendor(v)} title={t('pur.edit')} className="p-1.5 rounded-lg text-slate-400 hover:text-sky-700 hover:bg-sky-50"><Pencil size={14} /></button></td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {shownVendors.length === 0 && <p className="text-sm text-slate-500 px-4 py-8 text-center">{vendors.length ? t('pur.noMatch') : t('pur.vendor.empty')}</p>}
        </div>
      )}
      <p className="text-[11px] text-slate-400">{t('pur.vendor.footer')}</p>

      {editVendor && (
        <EditDialog
          title={editVendor === 'new' ? t('pur.vendor.add') : editVendor.name}
          fields={vendorFields}
          initial={editVendor === 'new' ? {} : (editVendor as unknown as Record<string, unknown>)}
          onSave={async v => { await saveVendor(editVendor === 'new' ? null : editVendor.id, v); await load(); }}
          onClose={() => setEditVendor(null)}
        />
      )}
      {editLink && (
        <EditDialog
          title={editLink === 'new' ? t('pur.link.add') : `${editLink.item_code ?? editLink.ingredient} · ${editLink.vendor_name}`}
          fields={linkFields}
          initial={editLink === 'new' ? {} : (editLink as unknown as Record<string, unknown>)}
          onSave={async v => {
            if (editLink === 'new' && !v.item_code && !v.ingredient) throw new Error(t('pur.link.needItem'));
            await saveItemVendor(editLink === 'new' ? null : editLink.id, v);
            await load();
          }}
          onClose={() => setEditLink(null)}
        />
      )}
    </div>
  );
}
