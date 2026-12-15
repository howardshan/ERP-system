import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Cpu, RefreshCw, CheckCircle2, XCircle, Save, Zap } from 'lucide-react';
import {
  getOllamaConfig, saveOllamaConfig, getOllamaVersion, listOllamaModels, listRunningModels, ollamaChat,
  type OllamaConfig, type OllamaModel,
} from '../../services/ollamaApi';

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1) + ' GB';

export default function LocalModelPage() {
  const { t } = useTranslation('supplyChain');
  const [cfg, setCfg] = useState<OllamaConfig>(getOllamaConfig());
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<OllamaModel[]>([]);
  const [running, setRunning] = useState<Array<{ name: string; size_vram: number }>>([]);
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string; ms?: number } | null>(null);
  const [testing, setTesting] = useState(false);

  async function refresh(c = cfg) {
    setLoading(true);
    setError(null);
    try {
      const [v, m, r] = await Promise.all([getOllamaVersion(c), listOllamaModels(c), listRunningModels(c)]);
      setVersion(v);
      // Chat-capable models only (skip embedding models such as bge-m3).
      setModels(m.filter(x => !x.capabilities || x.capabilities.includes('completion')));
      setRunning(r);
    } catch (e) {
      setVersion(null);
      setModels([]);
      setRunning([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function save() {
    saveOllamaConfig(cfg);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
    refresh(cfg);
  }

  async function runTest() {
    setTesting(true);
    setTest(null);
    const start = performance.now();
    try {
      const msg = await ollamaChat([{ role: 'user', content: t('model.testPrompt') }], { cfg });
      setTest({ ok: true, text: msg.content, ms: Math.round(performance.now() - start) });
    } catch (e) {
      setTest({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  }

  const selected = models.find(m => m.name === cfg.model);
  const noTools = selected && selected.capabilities && !selected.capabilities.includes('tools');

  return (
    <div className="p-4 sm:p-8 max-w-4xl mx-auto space-y-5">
      <div>
        <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2"><Cpu size={20} className="text-sky-600" /> {t('model.title')}</h1>
        <p className="text-xs text-slate-500 mt-0.5">{t('model.subtitle')}</p>
      </div>

      {/* Server status */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-slate-900">{t('model.server')}</h2>
          <button onClick={() => refresh()} disabled={loading} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-40">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        {version ? (
          <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 size={16} /> {t('model.online', { version })}</p>
        ) : (
          <div className="text-sm text-red-700">
            <p className="flex items-center gap-2"><XCircle size={16} /> {t('model.offline')}{error ? ` (${error})` : ''}</p>
            <p className="text-xs text-slate-500 mt-2 whitespace-pre-line">{t('model.offlineHelp')}</p>
          </div>
        )}
        {running.length > 0 && (
          <p className="text-xs text-slate-500 mt-2">
            {t('model.loaded')}: {running.map(r => `${r.name} (${gb(r.size_vram)} VRAM)`).join(', ')}
          </p>
        )}
      </div>

      {/* Settings */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <h2 className="text-sm font-bold text-slate-900">{t('model.settings')}</h2>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">{t('model.url')}</span>
          <input
            value={cfg.baseUrl}
            onChange={e => setCfg({ ...cfg, baseUrl: e.target.value })}
            className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-sky-500"
          />
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">{t('model.gatewayUrl')}</span>
          <input
            value={cfg.gatewayUrl}
            onChange={e => setCfg({ ...cfg, gatewayUrl: e.target.value })}
            className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-sky-500"
          />
          <span className="text-[11px] text-slate-400">{t('model.gatewayHint')}</span>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">{t('model.model')}</span>
          <select
            value={cfg.model}
            onChange={e => setCfg({ ...cfg, model: e.target.value })}
            className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-sky-500"
          >
            {!models.some(m => m.name === cfg.model) && <option value={cfg.model}>{cfg.model}</option>}
            {models.map(m => (
              <option key={m.name} value={m.name}>
                {m.name} — {m.parameter_size ?? '?'} · {m.quantization_level ?? ''} · {gb(m.size)}
              </option>
            ))}
          </select>
          {noTools && <p className="text-xs text-amber-700 mt-1">{t('model.noTools')}</p>}
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={cfg.think} onChange={e => setCfg({ ...cfg, think: e.target.checked })} />
          {t('model.think')}
        </label>
        <div className="flex items-center gap-2">
          <button onClick={save} className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-1.5">
            <Save size={13} /> {saved ? t('model.saved') : t('model.save')}
          </button>
          <button onClick={runTest} disabled={testing} className="px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5 disabled:opacity-50">
            <Zap size={13} /> {testing ? t('model.testing') : t('model.test')}
          </button>
        </div>
        {test && (
          <div className={`text-xs rounded-lg px-3 py-2 border ${test.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
            {test.ms != null && <span className="font-bold">{test.ms} ms · </span>}{test.text}
          </div>
        )}
      </div>
    </div>
  );
}
