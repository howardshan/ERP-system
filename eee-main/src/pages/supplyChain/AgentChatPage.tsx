import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bot, Send, Square, Trash2, Wrench, User, AlertCircle, Cpu } from 'lucide-react';
import { getOllamaConfig, getOllamaVersion, type OllamaMessage } from '../../services/ollamaApi';
import { runAgentTurn, type AgentEvent } from '../../services/supplyChainAgent';

interface ChatItem {
  kind: 'user' | 'assistant' | 'tool' | 'error';
  text: string;
}

export default function AgentChatPage({ onOpenModel }: { onOpenModel: () => void }) {
  const { t, i18n } = useTranslation('supplyChain');
  const [items, setItems] = useState<ChatItem[]>([]);
  const [history, setHistory] = useState<OllamaMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState<boolean | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const cfg = getOllamaConfig();

  useEffect(() => {
    getOllamaVersion().then(() => setOnline(true)).catch(() => setOnline(false));
  }, []);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [items, busy]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setInput('');
    setItems(prev => [...prev, { kind: 'user', text: q }]);
    const nextHistory: OllamaMessage[] = [...history, { role: 'user', content: q }];
    setBusy(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const onEvent = (e: AgentEvent) => {
        if (e.type === 'tool_call') {
          setItems(prev => [...prev, { kind: 'tool', text: `${e.name}(${JSON.stringify(e.args)})` }]);
        } else if (!e.ok) {
          setItems(prev => [...prev, { kind: 'tool', text: `${e.name} ✗ ${e.summary}` }]);
        }
      };
      const { reply, messages } = await runAgentTurn(nextHistory, i18n.resolvedLanguage ?? 'en', onEvent, ctrl.signal);
      setHistory(messages);
      setItems(prev => [...prev, { kind: 'assistant', text: reply.content || t('agent.emptyReply') }]);
      setOnline(true);
    } catch (e) {
      const aborted = ctrl.signal.aborted;
      setHistory(nextHistory);
      setItems(prev => [...prev, {
        kind: 'error',
        text: aborted ? t('agent.stopped') : `${t('agent.error')}: ${e instanceof Error ? e.message : String(e)}`,
      }]);
      if (!aborted) setOnline(false);
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  function clear() {
    setItems([]);
    setHistory([]);
  }

  const examples = t('agent.examples', { returnObjects: true }) as unknown as string[];

  return (
    <div className="h-full flex flex-col max-w-4xl mx-auto w-full">
      {/* Status bar */}
      <div className="px-4 sm:px-6 pt-5 pb-3 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2"><Bot size={20} className="text-sky-600" /> {t('agent.title')}</h1>
          <p className="text-xs text-slate-500 mt-0.5">{t('agent.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={onOpenModel} className="flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border bg-white text-slate-600 hover:bg-slate-50">
            <span className={`w-2 h-2 rounded-full ${online === null ? 'bg-slate-300' : online ? 'bg-emerald-500' : 'bg-red-500'}`} />
            <Cpu size={12} /> {cfg.model}
          </button>
          <button onClick={clear} disabled={busy || items.length === 0} title={t('agent.clear')} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-30">
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {online === false && (
        <div className="mx-4 sm:mx-6 mb-3 flex items-start gap-2 text-xs bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2">
          <AlertCircle size={14} className="shrink-0 mt-0.5" />
          <span>{t('agent.offline', { url: cfg.baseUrl })}</span>
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 space-y-3 pb-4">
        {items.length === 0 && (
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

        {items.map((it, i) => {
          if (it.kind === 'tool') {
            return (
              <div key={i} className="flex items-center gap-1.5 text-[11px] text-slate-400 font-mono pl-9 truncate">
                <Wrench size={11} className="shrink-0" /> {it.text}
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
        <div className="flex gap-2 items-end">
          <textarea
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(input); } }}
            rows={2}
            placeholder={t('agent.placeholder')}
            className="flex-1 resize-none px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500"
          />
          {busy ? (
            <button type="button" onClick={() => abortRef.current?.abort()} className="h-10 px-4 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold flex items-center gap-1.5">
              <Square size={13} /> {t('agent.stop')}
            </button>
          ) : (
            <button type="submit" disabled={!input.trim()} className="h-10 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5">
              <Send size={13} /> {t('agent.send')}
            </button>
          )}
        </div>
        <p className="text-[10px] text-slate-400 mt-1.5">{t('agent.privacyNote')}</p>
      </form>
    </div>
  );
}
