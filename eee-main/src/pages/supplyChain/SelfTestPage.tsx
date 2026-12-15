import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlaskConical, Play, RefreshCw, CheckCircle2, XCircle, Loader2, Circle, ChevronDown, ChevronRight, Cpu } from 'lucide-react';
import { cn } from '../../lib/utils';
import { getSelfTest, startSelfTest, type SelfTestSnapshot, type SelfTestStatus } from '../../services/selfTestApi';

function StatusIcon({ status }: { status: SelfTestStatus | 'idle' }) {
  if (status === 'pass') return <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />;
  if (status === 'fail') return <XCircle size={18} className="text-red-600 shrink-0" />;
  if (status === 'running') return <Loader2 size={18} className="text-sky-600 animate-spin shrink-0" />;
  return <Circle size={18} className="text-slate-300 shrink-0" />;
}

function lineClass(line: string) {
  if (line.startsWith('PASS ')) return 'text-emerald-700';
  if (line.startsWith('FAIL ')) return 'text-red-700 font-semibold';
  if (line.startsWith('INFO ')) return 'text-slate-500';
  return 'text-slate-600';
}

export default function SelfTestPage() {
  const { t } = useTranslation('supplyChain');
  const [snap, setSnap] = useState<SelfTestSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [open, setOpen] = useState<Record<number, boolean>>({});

  const load = useCallback(async () => {
    try {
      setSnap(await getSelfTest());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  const running = !!snap?.run.running;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(load, 2000);
    return () => clearInterval(id);
  }, [running, load]);

  async function start(step?: number) {
    setStarting(true);
    try {
      setSnap(await startSelfTest(step));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  }

  const run = snap?.run;
  const runStep = (id: number) => run?.steps.find(s => s.id === id);
  const finished = run && !run.running && run.steps.length > 0;
  const allPass = finished && run.steps.every(s => s.status === 'pass');
  const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '');

  return (
    <div className="p-4 sm:p-8 max-w-4xl mx-auto space-y-5">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2"><FlaskConical size={20} className="text-sky-600" /> {t('selftest.title')}</h1>
          <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">{t('selftest.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={load} title={t('selftest.refresh')} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">
            <RefreshCw size={16} />
          </button>
          <button
            onClick={() => start()}
            disabled={running || starting || !snap?.plan.length}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-600 text-white text-sm font-semibold hover:bg-sky-700 disabled:opacity-40"
          >
            {running ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />}
            {running ? t('selftest.running') : t('selftest.runAll')}
          </button>
        </div>
      </div>

      {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
      {snap?.plan_error && <p className="text-sm text-red-700">{snap.plan_error}</p>}

      {run?.started_at && (
        <div className={cn(
          'rounded-xl border px-4 py-3 text-sm',
          running ? 'bg-sky-50 border-sky-200 text-sky-800' : allPass ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800',
        )}>
          <p className="font-semibold">
            {running
              ? t('selftest.inProgress')
              : allPass
                ? t('selftest.allPassed', { n: run.steps.length })
                : t('selftest.someFailed', { n: run.steps.filter(s => s.status === 'fail').length })}
          </p>
          <p className="text-xs opacity-80 mt-0.5">
            {t('selftest.startedBy', { who: run.started_by ?? '—', at: fmt(run.started_at) })}
            {run.finished_at ? ` · ${t('selftest.finishedAt', { at: fmt(run.finished_at) })}` : ''}
          </p>
        </div>
      )}

      <div className="space-y-3">
        {snap?.plan.map(step => {
          const rs = runStep(step.id);
          const status: SelfTestStatus | 'idle' = rs?.status ?? 'idle';
          const expanded = open[step.id] ?? (status === 'fail' || status === 'running');
          return (
            <div key={step.id} className="bg-white border border-slate-200 rounded-xl">
              <div className="flex items-start gap-3 p-4">
                <StatusIcon status={status} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-sm font-bold text-slate-900">{step.id}. {step.title}</h2>
                    {step.needs_model && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-violet-700 bg-violet-50 border border-violet-200 rounded px-1.5 py-0.5">
                        <Cpu size={10} /> {t('selftest.needsModel')}
                      </span>
                    )}
                    {rs && rs.status !== 'pending' && (
                      <span className="text-[11px] text-slate-500">
                        {t('selftest.counts', { passed: rs.passed, failed: rs.failed })}
                        {rs.ms != null ? ` · ${(rs.ms / 1000).toFixed(1)}s` : ''}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-1 whitespace-pre-line">{step.description}</p>
                  {!step.exists && <p className="text-xs text-red-600 mt-1">{t('selftest.missingScript', { script: step.script })}</p>}
                </div>
                <button
                  onClick={() => start(step.id)}
                  disabled={running || starting}
                  className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  <Play size={12} /> {t('selftest.runOne')}
                </button>
              </div>
              {rs && rs.lines.length > 0 && (
                <div className="border-t border-slate-100">
                  <button
                    onClick={() => setOpen(o => ({ ...o, [step.id]: !expanded }))}
                    className="w-full flex items-center gap-1 px-4 py-2 text-xs font-semibold text-slate-500 hover:text-slate-800"
                  >
                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {t('selftest.details', { n: rs.lines.length })}
                  </button>
                  {expanded && (
                    <pre className="px-4 pb-4 text-[11px] leading-5 font-mono whitespace-pre-wrap break-words">
                      {rs.lines.map((l, i) => <div key={i} className={lineClass(l)}>{l}</div>)}
                    </pre>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-[11px] text-slate-400">{t('selftest.footer')}</p>
    </div>
  );
}
