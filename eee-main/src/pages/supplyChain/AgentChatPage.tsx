import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bot, Send, Square, Wrench, User, AlertCircle, Cpu, Plus, MessageSquare, Archive, ArchiveRestore,
  Pencil, Brain, Loader2, PanelLeftClose, PanelLeftOpen, Check, X, Settings2, UserPlus, Users,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { getOllamaConfig, getOllamaVersion } from '../../services/ollamaApi';
import {
  useAgentStore, initAgents, selectAgent, newAgent, activeAgent, isMine,
  createChat, renameChat, setChatArchived, sendMessage, stopChat, compactNow, memoryUse, type Chat,
} from '../../services/agentChats';
import AgentSettingsPanel from './AgentSettingsPanel';

export default function AgentChatPage({ onOpenModel }: { onOpenModel: () => void }) {
  const { t, i18n } = useTranslation('supplyChain');
  const store = useAgentStore();
  const { running, saveError, status, loadError } = store;
  const agent = activeAgent(store);
  const chats = useMemo(() => (agent ? store.chatsByAgent[agent.id] ?? [] : []), [agent, store.chatsByAgent]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [newName, setNewName] = useState<string | null>(null);
  const [showArchivedAgents, setShowArchivedAgents] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [listOpen, setListOpen] = useState(true);
  const [editing, setEditing] = useState<{ id: number; title: string } | null>(null);
  const [showMemory, setShowMemory] = useState(false);
  const [input, setInput] = useState('');
  const [online, setOnline] = useState<boolean | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const cfg = getOllamaConfig();

  useEffect(() => { initAgents(t('agent.agents.defaultName')); }, [t]);
  useEffect(() => { getOllamaVersion().then(() => setOnline(true)).catch(() => setOnline(false)); }, []);

  const byTime = (a: Chat, b: Chat) => b.updated_at.localeCompare(a.updated_at);
  const visible = useMemo(() => chats.filter(c => c.archived === showArchived).sort(byTime), [chats, showArchived]);
  const chat: Chat | undefined = chats.find(c => c.id === activeId) ?? chats.filter(c => !c.archived).sort(byTime)[0];
  const ready = status === 'ready' && !!agent;
  // Agents in the picker: own first, then shared with me; archived own ones only on request.
  const pickable = store.agents.filter(a => (isMine(a, store) ? showArchivedAgents || !a.archived || a.id === agent?.id : true))
    .sort((a, b) => Number(!isMine(a, store)) - Number(!isMine(b, store)) || a.created_at.localeCompare(b.created_at));
  const busy = chat ? !!running[chat.id] : false;

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [chat?.items.length, busy]);

  const labels = {
    compacted: t('agent.memory.compacted'), stopped: t('agent.stopped'), error: t('agent.error'), empty: t('agent.emptyReply'),
    memoryChanged: t('agent.agents.memoryChanged'), soulChanged: t('agent.agents.soulChanged'),
  };
  const [actionError, setActionError] = useState<string | null>(null);
  const fail = (e: unknown) => setActionError(e instanceof Error ? e.message : String(e));

  async function send(text: string) {
    if (!text.trim() || !ready) return;
    setInput('');
    setActionError(null);
    let id: number;
    try { id = chat && !chat.archived ? chat.id : await createChat(); } catch (e) { fail(e); setInput(text); return; }
    setActiveId(id);
    try { await sendMessage(id, text, i18n.resolvedLanguage ?? 'en', labels); setOnline(true); } catch { setOnline(false); }
  }

  async function newChat() {
    setInput(''); setShowArchived(false); setActionError(null);
    try { setActiveId(await createChat()); } catch (e) { fail(e); }
  }

  async function pickAgent(id: number) {
    setActiveId(null); setShowMemory(false); setShowSettings(false); setShowArchived(false);
    await selectAgent(id);
  }

  async function addAgent(e: React.FormEvent) {
    e.preventDefault();
    const name = (newName ?? '').trim();
    if (!name) return;
    setNewName(null); setActiveId(null); setActionError(null);
    try { await newAgent(name); setShowSettings(true); } catch (err) { fail(err); }
  }

  const examples = t('agent.examples', { returnObjects: true }) as unknown as string[];
  const use = chat ? memoryUse(chat) : 0;

  return (
    <div className="h-full flex min-h-0">
      {/* Conversation list */}
      {listOpen && (
        <aside className="w-60 shrink-0 border-r border-slate-200 bg-white/60 flex flex-col min-h-0">
          <div className="px-3 pt-3 space-y-1.5">
            <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{t('agent.agents.label')}</p>
            <div className="flex items-center gap-1">
              <select value={agent?.id ?? ''} onChange={e => pickAgent(Number(e.target.value))} disabled={!ready}
                className="flex-1 min-w-0 text-xs px-2 py-1.5 border border-slate-300 rounded-lg bg-white">
                {pickable.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.name}{isMine(a, store) ? (a.archived ? ` (${t('agent.agents.archived')})` : '') : ` · ${t('agent.agents.sharedBy', { owner: store.users[a.owner_id] || t('agent.agents.someone') })}`}
                  </option>
                ))}
              </select>
              <button onClick={() => setShowSettings(v => !v)} disabled={!ready} title={t('agent.agents.settings')} className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 disabled:opacity-30"><Settings2 size={14} /></button>
              <button onClick={() => setNewName('')} disabled={!ready} title={t('agent.agents.new')} className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 disabled:opacity-30"><UserPlus size={14} /></button>
            </div>
            {newName !== null && (
              <form onSubmit={addAgent} className="flex items-center gap-1">
                <input autoFocus value={newName} onChange={e => setNewName(e.target.value.slice(0, 60))} placeholder={t('agent.agents.newPlaceholder')}
                  onKeyDown={e => { if (e.key === 'Escape') setNewName(null); }}
                  className="flex-1 min-w-0 px-2 py-1 text-xs border border-sky-300 rounded-md focus:outline-none focus:ring-2 focus:ring-sky-200" />
                <button type="submit" className="p-1 text-emerald-600"><Check size={13} /></button>
                <button type="button" onClick={() => setNewName(null)} className="p-1 text-slate-400"><X size={13} /></button>
              </form>
            )}
            {agent && !isMine(agent, store) && (
              <p className="text-[10px] text-slate-500 flex items-center gap-1"><Users size={11} /> {t('agent.agents.sharedNote')}</p>
            )}
            {store.agents.some(a => isMine(a, store) && a.archived) && (
              <button onClick={() => setShowArchivedAgents(v => !v)} className="text-[10px] text-slate-400 hover:text-slate-700">
                {showArchivedAgents ? t('agent.agents.hideArchived') : t('agent.agents.showArchived')}
              </button>
            )}
          </div>
          <div className="p-3 flex items-center gap-2">
            <button onClick={newChat} disabled={!ready} className="flex-1 flex items-center justify-center gap-1.5 text-xs font-bold px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white">
              <Plus size={14} /> {t('agent.chats.new')}
            </button>
            <button onClick={() => setListOpen(false)} title={t('agent.chats.hideList')} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"><PanelLeftClose size={15} /></button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-2 space-y-0.5">
            {visible.map(c => {
              const active = c.id === chat?.id;
              if (editing?.id === c.id) {
                return (
                  <form key={c.id} onSubmit={e => { e.preventDefault(); renameChat(c.id, editing.title); setEditing(null); }} className="flex items-center gap-1 px-1 py-1">
                    <input autoFocus value={editing.title} onChange={e => setEditing({ id: c.id, title: e.target.value })}
                      onKeyDown={e => { if (e.key === 'Escape') setEditing(null); }}
                      className="flex-1 min-w-0 px-2 py-1 text-xs border border-sky-300 rounded-md focus:outline-none focus:ring-2 focus:ring-sky-200" />
                    <button type="submit" className="p-1 text-emerald-600"><Check size={13} /></button>
                    <button type="button" onClick={() => setEditing(null)} className="p-1 text-slate-400"><X size={13} /></button>
                  </form>
                );
              }
              return (
                <div key={c.id} className={cn('group flex items-center gap-1 rounded-lg', active ? 'bg-sky-50' : 'hover:bg-slate-100')}>
                  <button onClick={() => { setActiveId(c.id); setShowMemory(false); }} className="flex-1 min-w-0 flex items-center gap-2 px-2 py-2 text-left">
                    {running[c.id] ? <Loader2 size={13} className="shrink-0 animate-spin text-sky-600" /> : <MessageSquare size={13} className={cn('shrink-0', active ? 'text-sky-600' : 'text-slate-400')} />}
                    <span className={cn('truncate text-xs', active ? 'text-sky-900 font-semibold' : 'text-slate-700')}>{c.title || t('agent.chats.untitled')}</span>
                  </button>
                  <div className="hidden group-hover:flex items-center pr-1">
                    <button onClick={() => setEditing({ id: c.id, title: c.title })} title={t('agent.chats.rename')} className="p-1 text-slate-400 hover:text-slate-700"><Pencil size={12} /></button>
                    <button onClick={() => setChatArchived(c.id, !c.archived)} disabled={!!running[c.id]} title={c.archived ? t('agent.chats.restore') : t('agent.chats.archive')} className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30">
                      {c.archived ? <ArchiveRestore size={12} /> : <Archive size={12} />}
                    </button>
                  </div>
                </div>
              );
            })}
            {visible.length === 0 && <p className="text-[11px] text-slate-400 px-2 py-3">{showArchived ? t('agent.chats.noArchived') : t('agent.chats.none')}</p>}
          </div>
          <div className="p-3 border-t border-slate-200 space-y-1">
            <button onClick={() => setShowArchived(v => !v)} className="text-[11px] text-slate-500 hover:text-slate-800 flex items-center gap-1.5">
              <Archive size={12} /> {showArchived ? t('agent.chats.backToActive') : t('agent.chats.showArchived', { n: chats.filter(c => c.archived).length })}
            </button>
            <p className="text-[10px] text-slate-400 leading-snug">{t('agent.chats.storedHere')}</p>
            {saveError && <p className="text-[10px] text-red-600 leading-snug">{t('agent.chats.saveError', { error: saveError })}</p>}
          </div>
        </aside>
      )}

      <div className="flex-1 min-w-0 flex flex-col max-w-4xl mx-auto w-full">
        {/* Status bar */}
        <div className="px-4 sm:px-6 pt-5 pb-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-2 min-w-0">
            {!listOpen && (
              <button onClick={() => setListOpen(true)} title={t('agent.chats.showList')} className="mt-0.5 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"><PanelLeftOpen size={15} /></button>
            )}
            <div className="min-w-0">
              <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2"><Bot size={20} className="text-sky-600" /> {agent?.name || t('agent.title')}</h1>
              <p className="text-xs text-slate-500 mt-0.5 truncate">{chat?.title || t('agent.subtitle')}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {chat && (chat.mem.history.length > 0 || chat.mem.summary) && (
              <button onClick={() => setShowMemory(v => !v)} title={t('agent.memory.title')}
                className={cn('flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-white hover:bg-slate-50',
                  use > 0.85 ? 'text-amber-700 border-amber-300' : 'text-slate-600')}>
                <Brain size={12} /> {t('agent.memory.use', { pct: Math.min(100, Math.round(use * 100)) })}
              </button>
            )}
            <button onClick={onOpenModel} className="flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-white text-slate-600 hover:bg-slate-50">
              <span className={`w-2 h-2 rounded-full ${online === null ? 'bg-slate-300' : online ? 'bg-emerald-500' : 'bg-red-500'}`} />
              <Cpu size={12} /> {cfg.model}
            </button>
          </div>
        </div>

        {online === false && (
          <div className="mx-4 sm:mx-6 mb-3 flex items-start gap-2 text-xs bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2">
            <AlertCircle size={14} className="shrink-0 mt-0.5" />
            <span>{t('agent.offline', { url: cfg.baseUrl })}</span>
          </div>
        )}

        {status === 'loading' && (
          <div className="mx-4 sm:mx-6 mb-3 flex items-center gap-2 text-xs text-slate-500"><Loader2 size={13} className="animate-spin" /> {t('agent.agents.loading')}</div>
        )}
        {(loadError || actionError) && (
          <div className="mx-4 sm:mx-6 mb-3 flex items-start gap-2 text-xs bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2">
            <AlertCircle size={14} className="shrink-0 mt-0.5" />
            <span>{loadError ? t('agent.agents.loadError', { error: loadError }) : actionError}</span>
          </div>
        )}

        {showSettings && agent && <AgentSettingsPanel agent={agent} onClose={() => setShowSettings(false)} />}

        {/* Memory panel */}
        {showMemory && chat && (
          <div className="mx-4 sm:mx-6 mb-3 bg-white border border-slate-200 rounded-xl p-3 text-xs space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="font-bold text-slate-800 flex items-center gap-1.5"><Brain size={13} className="text-sky-600" /> {t('agent.memory.title')}</p>
              <button onClick={() => compactNow(chat.id, t('agent.memory.compacted'))} disabled={busy || chat.mem.history.filter(m => m.role === 'user').length < 2}
                className="text-[11px] font-semibold px-2.5 py-1 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-1">
                {busy ? <Loader2 size={11} className="animate-spin" /> : <Brain size={11} />} {t('agent.memory.compactNow')}
              </button>
            </div>
            <p className="text-slate-500">{t('agent.memory.explain', { turns: chat.mem.summarizedTurns, pct: Math.min(100, Math.round(use * 100)) })}</p>
            {chat.mem.summary
              ? <div className="prose prose-xs max-w-none text-slate-700 bg-slate-50 rounded-lg px-3 py-2"><ReactMarkdown remarkPlugins={[remarkGfm]}>{chat.mem.summary}</ReactMarkdown></div>
              : <p className="text-slate-400">{t('agent.memory.noSummary')}</p>}
          </div>
        )}

        {/* Messages */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 space-y-3 pb-4">
          {(!chat || chat.items.length === 0) && (
            <div className="pt-8 text-center">
              <p className="text-sm text-slate-500 mb-4">{t('agent.empty')}</p>
              <div className="flex flex-wrap justify-center gap-2">
                {Array.isArray(examples) && examples.map(ex => (
                  <button key={ex} onClick={() => send(ex)} className="text-xs px-3 py-1.5 rounded-full border border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100">
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}

          {chat?.items.map((it, i) => {
            if (it.kind === 'tool') {
              return (
                <div key={i} className="flex items-center gap-1.5 text-[11px] text-slate-400 font-mono pl-9 truncate">
                  <Wrench size={11} className="shrink-0" /> {it.text}
                </div>
              );
            }
            if (it.kind === 'memory') {
              return (
                <div key={i} className="flex items-center gap-2 text-[11px] text-sky-700 pl-9">
                  <Brain size={11} className="shrink-0" /> {it.text}
                </div>
              );
            }
            if (it.kind === 'error') {
              return <div key={i} className="text-xs text-red-600 pl-9">{it.text}</div>;
            }
            const isUser = it.kind === 'user';
            return (
              <div key={i} className="flex gap-2.5 items-start">
                <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${isUser ? 'bg-slate-200 text-slate-600' : 'bg-sky-100 text-sky-700'}`}>
                  {isUser ? <User size={14} /> : <Bot size={14} />}
                </div>
                <div className={`min-w-0 rounded-xl px-3.5 py-2.5 text-sm ${isUser ? 'bg-white border border-slate-200 text-slate-900 whitespace-pre-wrap' : 'bg-white border border-sky-100 text-slate-800 prose prose-sm max-w-none prose-table:text-xs'}`}>
                  {isUser ? it.text : <ReactMarkdown remarkPlugins={[remarkGfm]}>{it.text}</ReactMarkdown>}
                </div>
              </div>
            );
          })}

          {busy && (
            <div className="flex items-center gap-2 text-xs text-slate-400 pl-9">
              <div className="w-3 h-3 border-2 border-sky-500 border-t-transparent rounded-full animate-spin" /> {t('agent.thinking')}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* Input */}
        <form
          onSubmit={e => { e.preventDefault(); send(input); }}
          className="px-4 sm:px-6 pb-5 pt-2 border-t border-slate-200 bg-[#faf8f5]"
        >
          {chat?.archived && <p className="text-[11px] text-amber-700 mb-1.5">{t('agent.chats.archivedNote')}</p>}
          <div className="flex gap-2 items-end">
            <textarea
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(input); } }}
              rows={2}
              placeholder={t('agent.placeholder')}
              className="flex-1 resize-none px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500"
            />
            {busy && chat ? (
              <button type="button" onClick={() => stopChat(chat.id)} className="h-10 px-4 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold flex items-center gap-1.5">
                <Square size={13} /> {t('agent.stop')}
              </button>
            ) : (
              <button type="submit" disabled={!input.trim() || !ready} className="h-10 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5">
                <Send size={13} /> {t('agent.send')}
              </button>
            )}
          </div>
          <p className="text-[10px] text-slate-400 mt-1.5">{t('agent.privacyNote')}</p>
        </form>
      </div>
    </div>
  );
}
