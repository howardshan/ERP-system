// Settings of one AI agent (M-179, BR-SC-20): name, SOUL, memory, sharing, change history.
// Owners can change everything; people the agent is shared with only read it.
// The hard rules are not here: they are the same for every agent and live on the model host.

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X, Save, RotateCcw, Users, History, Archive, ArchiveRestore, Loader2, ShieldCheck } from 'lucide-react';
import { cn } from '../../lib/utils';
import { saveAgent, useAgentStore, isMine } from '../../services/agentChats';
import { getSoulTemplate, listHistory, listShares, setShare, type Agent, type AgentHistory, type AgentShare } from '../../services/agentApi';
import { SOUL_MAX, MEMORY_MAX } from '../../services/agentSelfTools';

export default function AgentSettingsPanel({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const { t } = useTranslation('supplyChain');
  const store = useAgentStore();
  const mine = isMine(agent, store);
  const [name, setName] = useState(agent.name);
  const [soul, setSoul] = useState(agent.soul);
  const [memory, setMemory] = useState(agent.memory);
  const [shares, setShares] = useState<AgentShare[]>([]);
  const [history, setHistory] = useState<AgentHistory[]>([]);
  const [openHist, setOpenHist] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Follow changes made in chat (update_agent_memory / update_agent_soul) while nothing is being edited here.
  const dirty = name !== agent.name || soul !== agent.soul || memory !== agent.memory;
  useEffect(() => {
    if (!dirty) { setName(agent.name); setSoul(agent.soul); setMemory(agent.memory); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.name, agent.soul, agent.memory]);

  useEffect(() => {
    if (!mine) return;
    listShares(agent.id).then(setShares).catch(() => setShares([]));
    listHistory(agent.id).then(setHistory).catch(() => setHistory([]));
  }, [agent.id, agent.updated_at, mine]);

  async function run(fn: () => Promise<unknown>, okText: string) {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ ok: true, text: okText }); } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); }
  }

  const save = () => run(() => saveAgent(agent.id, { name: name.trim() || agent.name, soul, memory }), t('agent.agents.saved'));
  const resetSoul = () => run(async () => setSoul(await getSoulTemplate()), t('agent.agents.templateLoaded'));
  const toggleShare = (userId: string, on: boolean) => run(async () => { await setShare(agent.id, userId, on); setShares(await listShares(agent.id)); }, t('agent.agents.saved'));

  const others = Object.entries(store.users).filter(([id]) => id !== store.userId);
  const sharedWith = new Set(shares.filter(s => s.active).map(s => s.user_id));
  const fieldLabel = (f: AgentHistory['field']) => t(`agent.agents.field.${f}`);

  return (
    <div className="mx-4 sm:mx-6 mb-3 bg-white border border-slate-200 rounded-xl p-4 text-xs space-y-4 max-h-[70vh] overflow-y-auto">
      <div className="flex items-center justify-between gap-2">
        <p className="font-bold text-slate-800 text-sm">{t('agent.agents.settingsTitle', { name: agent.name })}</p>
        <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700"><X size={15} /></button>
      </div>

      <div className="flex items-start gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-slate-600">
        <ShieldCheck size={14} className="shrink-0 mt-0.5 text-emerald-600" />
        <span>{t('agent.agents.rulesNote')}</span>
      </div>

      {!mine && (
        <p className="text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          {t('agent.agents.sharedReadOnly', { owner: store.users[agent.owner_id] || t('agent.agents.someone') })}
        </p>
      )}

      <label className="block space-y-1">
        <span className="font-semibold text-slate-700">{t('agent.agents.name')}</span>
        <input value={name} onChange={e => setName(e.target.value.slice(0, 60))} disabled={!mine}
          className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg disabled:bg-slate-50" />
      </label>

      <label className="block space-y-1">
        <span className="font-semibold text-slate-700 flex items-center justify-between gap-2">
          <span>{t('agent.agents.soul')} <span className="font-normal text-slate-400">{t('agent.agents.soulHint')}</span></span>
          <span className={cn('font-normal', soul.length > SOUL_MAX ? 'text-red-600' : 'text-slate-400')}>{soul.length}/{SOUL_MAX}</span>
        </span>
        <textarea value={soul} onChange={e => setSoul(e.target.value)} disabled={!mine} rows={8}
          className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono text-[11px] disabled:bg-slate-50" />
      </label>

      <label className="block space-y-1">
        <span className="font-semibold text-slate-700 flex items-center justify-between gap-2">
          <span>{t('agent.agents.memory')} <span className="font-normal text-slate-400">{t('agent.agents.memoryHint')}</span></span>
          <span className={cn('font-normal', memory.length > MEMORY_MAX ? 'text-red-600' : 'text-slate-400')}>{memory.length}/{MEMORY_MAX}</span>
        </span>
        <textarea value={memory} onChange={e => setMemory(e.target.value)} disabled={!mine} rows={6} placeholder={t('agent.agents.memoryEmpty')}
          className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono text-[11px] disabled:bg-slate-50" />
      </label>

      {mine && (
        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={save} disabled={busy || !dirty || soul.length > SOUL_MAX || memory.length > MEMORY_MAX}
            className="flex items-center gap-1.5 font-bold px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-40">
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} {t('agent.agents.save')}
          </button>
          <button onClick={resetSoul} disabled={busy} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40">
            <RotateCcw size={12} /> {t('agent.agents.useTemplate')}
          </button>
          {msg && <span className={msg.ok ? 'text-emerald-700' : 'text-red-600'}>{msg.text}</span>}
        </div>
      )}

      {mine && (
        <div className="space-y-2 border-t border-slate-200 pt-3">
          <p className="font-semibold text-slate-700 flex items-center gap-1.5"><Users size={13} /> {t('agent.agents.sharing')}</p>
          <p className="text-slate-500">{t('agent.agents.sharingExplain')}</p>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={agent.share_all} disabled={busy}
              onChange={e => run(() => saveAgent(agent.id, { share_all: e.target.checked }), t('agent.agents.saved'))} />
            {t('agent.agents.shareAll')}
          </label>
          {!agent.share_all && (
            <div className="grid sm:grid-cols-2 gap-1">
              {others.map(([id, full]) => (
                <label key={id} className="flex items-center gap-2">
                  <input type="checkbox" checked={sharedWith.has(id)} disabled={busy} onChange={e => toggleShare(id, e.target.checked)} />
                  {full || id.slice(0, 8)}
                </label>
              ))}
              {others.length === 0 && <p className="text-slate-400">{t('agent.agents.noOneElse')}</p>}
            </div>
          )}
        </div>
      )}

      {mine && (
        <div className="space-y-1.5 border-t border-slate-200 pt-3">
          <p className="font-semibold text-slate-700 flex items-center gap-1.5"><History size={13} /> {t('agent.agents.history')}</p>
          {history.length === 0 && <p className="text-slate-400">{t('agent.agents.noHistory')}</p>}
          {history.slice(0, 30).map(h => (
            <div key={h.id} className="border border-slate-100 rounded-lg">
              <button onClick={() => setOpenHist(openHist === h.id ? null : h.id)} className="w-full text-left px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-slate-50">
                <span>{fieldLabel(h.field)} · {store.users[h.changed_by ?? ''] || ''}</span>
                <span className="text-slate-400">{new Date(h.changed_at).toLocaleString()}</span>
              </button>
              {openHist === h.id && (
                <div className="grid sm:grid-cols-2 gap-2 px-2.5 pb-2">
                  <div><p className="text-slate-400 mb-0.5">{t('agent.agents.before')}</p><pre className="whitespace-pre-wrap bg-red-50 rounded p-1.5 text-[11px]">{h.old_value || '—'}</pre></div>
                  <div><p className="text-slate-400 mb-0.5">{t('agent.agents.after')}</p><pre className="whitespace-pre-wrap bg-emerald-50 rounded p-1.5 text-[11px]">{h.new_value || '—'}</pre></div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {mine && (
        <div className="border-t border-slate-200 pt-3">
          <button onClick={() => run(() => saveAgent(agent.id, { archived: !agent.archived }), t('agent.agents.saved'))} disabled={busy}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40">
            {agent.archived ? <ArchiveRestore size={12} /> : <Archive size={12} />} {agent.archived ? t('agent.agents.restore') : t('agent.agents.archive')}
          </button>
          <p className="text-slate-400 mt-1">{t('agent.agents.archiveExplain')}</p>
        </div>
      )}
    </div>
  );
}
