import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, Cpu, LayoutGrid, ArrowLeft, FolderOpen, FlaskConical, ShoppingCart } from 'lucide-react';
import { cn } from '../../lib/utils';
import { usePermissions } from '../../contexts/PermissionContext';
import { useSidebar, sidebarOffCanvas, SidebarScrim, SidebarToggle } from '../../components/layout/mobileNav';
import AgentChatPage from './AgentChatPage';
import LocalModelPage from './LocalModelPage';
import FileLibraryPage from './FileLibraryPage';
import SelfTestPage from './SelfTestPage';
import ReorderPage from './ReorderPage';

type Screen = 'agent' | 'reorder' | 'files' | 'model' | 'selftest';

function NavItem({ icon: Icon, label, isActive, onClick }: {
  icon: React.ElementType; label: string; isActive: boolean; onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'w-full flex items-center gap-3 px-4 py-2 text-sm transition-colors relative',
        isActive ? 'text-white bg-white/10 font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5',
      )}
    >
      {isActive && <div className="absolute left-0 top-0 bottom-0 w-1 bg-sky-400" />}
      <Icon size={18} />
      <span className="flex-1 text-left">{label}</span>
    </button>
  );
}

export default function SupplyChainModule({ onHome }: { onHome: () => void }) {
  const { t } = useTranslation('supplyChain');
  const [screen, setScreen] = useState<Screen>('agent');
  const { can } = usePermissions();
  const canUseAgent = can('supply_chain', 'ai_agent', 'use');
  const canViewFiles = can('supply_chain', 'documents', 'view');
  const { open, openSidebar, closeSidebar } = useSidebar();
  const navigate = (s: Screen) => { setScreen(s); closeSidebar(); };

  return (
    <div className="min-h-screen bg-[#faf8f5] flex">
      <SidebarScrim open={open} onClose={closeSidebar} />
      <aside className={cn('w-64 bg-[#0a0f1d] border-r border-white/10 flex flex-col h-screen fixed left-0 top-0', sidebarOffCanvas(open))}>
        <div className="p-5 mb-1">
          <button
            onClick={onHome}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-white/5 transition-colors group text-left"
          >
            <div className="w-7 h-7 rounded-lg bg-sky-600 flex items-center justify-center shrink-0">
              <LayoutGrid size={14} className="text-white" />
            </div>
            <div>
              <p className="text-white font-bold text-sm leading-none">{t('brandName')}</p>
              <p className="text-[9px] text-slate-500 uppercase tracking-widest font-bold mt-0.5 group-hover:text-slate-400 transition-colors">
                {t('allModules')}
              </p>
            </div>
          </button>
        </div>
        <nav className="flex-1 overflow-y-auto space-y-0.5 pb-4">
          <NavItem icon={Bot} label={t('nav.agent')} isActive={screen === 'agent'} onClick={() => navigate('agent')} />
          {canUseAgent && (
            <NavItem icon={ShoppingCart} label={t('nav.reorder')} isActive={screen === 'reorder'} onClick={() => navigate('reorder')} />
          )}
          {canViewFiles && (
            <NavItem icon={FolderOpen} label={t('nav.files')} isActive={screen === 'files'} onClick={() => navigate('files')} />
          )}
          <NavItem icon={Cpu} label={t('nav.model')} isActive={screen === 'model'} onClick={() => navigate('model')} />
          {canUseAgent && (
            <NavItem icon={FlaskConical} label={t('nav.selftest')} isActive={screen === 'selftest'} onClick={() => navigate('selftest')} />
          )}
        </nav>
      </aside>

      <div className="lg:ml-64 flex-1 min-w-0 h-screen flex flex-col">
        <header className="sticky top-0 z-20 bg-white/85 backdrop-blur border-b border-slate-200 px-4 sm:px-6 py-2 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5">
            <SidebarToggle onClick={openSidebar} className="-ml-1" />
            <button
              onClick={onHome}
              className="flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-slate-900 px-2 py-1 rounded hover:bg-slate-100 transition-colors"
            >
              <ArrowLeft size={14} /> {t('moduleHub')}
            </button>
          </div>
          <span className="text-[10px] uppercase tracking-widest font-bold text-slate-400">{t('title')}</span>
        </header>
        <div className={cn('flex-1 min-h-0', screen !== 'agent' && 'overflow-y-auto')}>
          {screen === 'model' ? <LocalModelPage /> : screen === 'reorder' && canUseAgent ? <ReorderPage /> : screen === 'selftest' && canUseAgent ? <SelfTestPage /> : screen === 'files' && canViewFiles ? <FileLibraryPage /> : canUseAgent ? (
            <AgentChatPage onOpenModel={() => navigate('model')} />
          ) : (
            <p className="p-8 text-sm text-slate-500">{t('agent.noPermission')}</p>
          )}
        </div>
      </div>
    </div>
  );
}
