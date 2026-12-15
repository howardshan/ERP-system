import React, { useState, useEffect, useCallback } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './lib/supabase';
import { logAuthAction } from './services/authApi';
import { PermissionProvider } from './contexts/PermissionContext';
import { ModuleVisibilityProvider, useModuleVisibility } from './contexts/ModuleVisibilityContext';
import { SuperuserApp } from './pages/superuser/SuperuserDashboard';
import TabletApp from './pages/tablet/TabletApp';
import LoginPage from './pages/LoginPage';
import MfaGate from './pages/MfaGate';
import HomePage from './pages/HomePage';
import { DashboardLayout } from './components/layout/DashboardLayout';
import FinanceDashboard from './pages/FinanceDashboard';
import ChartOfAccounts from './pages/ChartOfAccounts';
import JournalEntryForm from './pages/JournalEntryForm';
import JournalEntriesList from './pages/JournalEntriesList';
import AccountsSubmodule from './pages/AccountsSubmodule';
import { TrialBalance, AccountingPeriods } from './pages/ReportsAndPeriods';
import ApprovalsQueue from './pages/ApprovalsQueue';
import ApprovalSettings from './pages/ApprovalSettings';
import WorkflowList from './pages/WorkflowList';
import WorkflowBuilder from './pages/WorkflowBuilder';
import DocsPage from './pages/DocsPage';
import UserManagement from './pages/auth/UserManagement';
import LogsModule from './pages/logs/LogsModule';
import HRModule from './pages/hr/HRModule';
import QualityControlModule from './pages/qc/QualityControlModule';
import PackagingModule from './pages/packaging/PackagingModule';
import ProductionModule from './pages/production/ProductionModule';
import WarehouseModule from './pages/warehouse/WarehouseModule';
import SupplyChainModule from './pages/supplyChain/SupplyChainModule';
import DashboardModule from './pages/dashboard/DashboardModule';
import AuditLog from './pages/finance/AuditLog';
import FaqModule from './pages/faq/FaqModule';
import ProfitLoss from './pages/finance/ProfitLoss';
import BalanceSheet from './pages/finance/BalanceSheet';
import AccountSettings from './pages/AccountSettings';

export default function App() {
  // Developer superuser panel — a separate sub-route, not gated by Supabase auth.
  const isSuperuserRoute = typeof window !== 'undefined'
    && window.location.pathname.replace(/\/+$/, '') === '/superuser';
  if (isSuperuserRoute) return <SuperuserApp />;

  // Production-line tablet kiosk (M-126) — device-account login, not Supabase auth.
  const isTabletRoute = typeof window !== 'undefined'
    && window.location.pathname.replace(/\/+$/, '') === '/tablet';
  if (isTabletRoute) return <TabletApp />;

  // Public static pages in /public (proposals + PPT decks) must never sit
  // behind login/MFA. In production Vercel serves them directly; but if the
  // SPA is ever reached at a pretty URL (dev server / history fallback), hand
  // off to the static file so it is never gated by Supabase auth.
  // `/…/index.html` resolves to the real file in both dev and prod.
  if (typeof window !== 'undefined') {
    const p = window.location.pathname.replace(/\/+$/, '');
    if (p === '/proposal' || p === '/proposal-phase2') {
      window.location.replace(`${p}/index.html`);
      return null;
    }
    // Directory-style /ppt/... URLs → static index.html (never MFA).
    if ((p === '/ppt' || p.startsWith('/ppt/')) && !/\.html$/i.test(p)) {
      window.location.replace(`${p}/index.html`);
      return null;
    }
  }

  return <MainApp />;
}

function MainApp() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  // MFA gate: null = checking AAL, true = at aal2 (cleared), false = needs MFA.
  const [aalOk, setAalOk] = useState<boolean | null>(null);
  const [activeModule, setActiveModule] = useState<string>('home');

  const checkAal = useCallback(async () => {
    try {
      const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      setAalOk(data?.currentLevel === 'aal2');
    } catch {
      setAalOk(false);
    }
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => subscription.unsubscribe();
  }, []);

  // (Re)evaluate the MFA assurance level only when the authenticated USER
  // changes — keyed on the user id (a stable string), NOT the session object.
  // Supabase refreshes the token when the tab regains visibility, handing us a
  // brand-new session object with the same user; depending on `session` here
  // would flip aalOk back to null on every tab switch, briefly render the
  // spinner, and unmount the whole app tree — throwing away in-module navigation
  // (e.g. Batch Trace → back to the Production dashboard). Keying on the id skips
  // that re-check on refresh while still re-gating on real login / account swap.
  const userId = session?.user.id ?? null;
  useEffect(() => {
    if (!userId) { setAalOk(null); return; }
    setAalOk(null);
    checkAal();
  }, [userId, checkAal]);

  const spinner = (
    <div className="min-h-screen bg-[#faf8f5] flex items-center justify-center">
      <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  // Loading while session is being checked
  if (session === undefined) return spinner;

  if (session === null) {
    return <LoginPage />;
  }

  const userEmail = session.user.email ?? '';
  const userName = session.user.user_metadata?.full_name ?? userEmail.split('@')[0];

  // Logged in but MFA not yet satisfied (mandatory org-wide) → gate.
  if (aalOk === null) return spinner;
  if (!aalOk) {
    return (
      <MfaGate
        userId={session.user.id}
        userName={userName}
        userEmail={userEmail}
        onVerified={checkAal}
        onSignOut={handleLogout}
      />
    );
  }

  async function handleLogout() {
    // Log while still authenticated — after signOut the RLS insert would fail.
    await logAuthAction({
      action: 'logout',
      target_auth_id: session!.user.id,
      target_email: session!.user.email ?? '',
      target_name: userName,
      description: 'Signed out',
    });
    await supabase.auth.signOut();
  }

  return (
    <PermissionProvider authUserId={session.user.id}>
      <ModuleVisibilityProvider>
        <AppShell
          activeModule={activeModule}
          setActiveModule={setActiveModule}
          userName={userName}
          userEmail={userEmail}
          onLogout={handleLogout}
        />
      </ModuleVisibilityProvider>
    </PermissionProvider>
  );
}

function AppShell({
  activeModule, setActiveModule, userName, userEmail, onLogout,
}: {
  activeModule: string;
  setActiveModule: (m: string) => void;
  userName: string;
  userEmail: string;
  onLogout: () => void;
}) {
  const { isVisible } = useModuleVisibility();

  // Block direct navigation to a module hidden by the superuser panel.
  if (activeModule !== 'home' && activeModule !== 'account-settings' && !isVisible(activeModule)) {
    return (
      <HomePage
        onNavigate={setActiveModule}
        onLogout={onLogout}
        userName={userName}
        userEmail={userEmail}
      />
    );
  }

  if (activeModule === 'home') {
    return (
      <HomePage
        onNavigate={setActiveModule}
        onLogout={onLogout}
        userName={userName}
        userEmail={userEmail}
      />
    );
  }

  if (activeModule === 'finance') {
    return (
      <DashboardLayout onHome={() => setActiveModule('home')} onLogout={onLogout} userName={userName} userEmail={userEmail}>
        {(activeScreen, setActiveScreen) => {
          if (activeScreen.startsWith('je-edit:')) {
            const id = parseInt(activeScreen.split(':')[1], 10);
            return <JournalEntryForm onNavigate={setActiveScreen} editEntryId={id} />;
          }

          switch (activeScreen) {
            case 'dashboard':
              return <FinanceDashboard onNavigate={setActiveScreen} />;
            case 'coa':
              return <ChartOfAccounts />;
            case 'je-create':
              return <JournalEntryForm onNavigate={setActiveScreen} />;
            case 'je-list':
              return <JournalEntriesList onNavigate={setActiveScreen} />;
            case 'approvals':
              return <ApprovalsQueue onNavigate={setActiveScreen} />;
            case 'ap':
              return <AccountsSubmodule type="AP" />;
            case 'ar':
              return <AccountsSubmodule type="AR" />;
            case 'trial-balance':
              return <TrialBalance />;
            case 'pnl':
              return <ProfitLoss onNavigate={setActiveScreen} />;
            case 'bs':
              return <BalanceSheet onNavigate={setActiveScreen} />;
            case 'reports':
            case 'periods':
              return <AccountingPeriods />;
            case 'approval-settings':
              return <ApprovalSettings />;
            case 'audit-log':
              return <AuditLog />;
            default:
              return <FinanceDashboard onNavigate={setActiveScreen} />;
          }
        }}
      </DashboardLayout>
    );
  }

  if (activeModule === 'workflow') {
    return <WorkflowModule onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'docs') {
    return <DocsPage onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'faq') {
    return <FaqModule onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'auth') {
    return <UserManagement onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'logs') {
    return <LogsModule onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'account-settings') {
    return <AccountSettings onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'hr') {
    return <HRModule onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'dashboard') {
    return <DashboardModule onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'qc') {
    return <QualityControlModule onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'production') {
    return <ProductionModule onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'packaging') {
    return <PackagingModule onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'warehouse') {
    return <WarehouseModule onHome={() => setActiveModule('home')} />;
  }

  if (activeModule === 'supply_chain') {
    return <SupplyChainModule onHome={() => setActiveModule('home')} />;
  }

  return <ModulePlaceholder name={activeModule} onHome={() => setActiveModule('home')} />;
}

function WorkflowModule({ onHome }: { onHome: () => void }) {
  const [screen, setScreen] = useState('wf-list');

  function navigate(s: string) {
    if (s === 'home') { onHome(); return; }
    setScreen(s);
  }

  if (screen.startsWith('wf-builder:')) {
    const id = screen.split(':')[1];
    return (
      <WorkflowBuilder
        workflowId={id && id !== 'new' ? parseInt(id, 10) : null}
        onNavigate={navigate}
      />
    );
  }

  return <WorkflowList onNavigate={navigate} />;
}

function ModulePlaceholder({ name, onHome }: { name: string; onHome: () => void }) {
  const labels: Record<string, string> = {
    sales: 'Sales & Distribution',
    production: 'Production & Manufacturing',
    auth: 'Users & Authentication',
  };

  return (
    <div className="min-h-screen bg-[#faf8f5] flex flex-col items-center justify-center gap-6">
      <p className="text-slate-400 text-xs uppercase tracking-widest font-bold">In Development</p>
      <h1 className="text-3xl font-bold text-slate-900">{labels[name] ?? name}</h1>
      <p className="text-slate-500 text-sm">This module is coming soon.</p>
      <button
        onClick={onHome}
        className="mt-4 px-6 py-2.5 bg-slate-200 hover:bg-slate-300 text-slate-800 text-sm font-bold rounded-xl transition-colors"
      >
        ← Back to Home
      </button>
    </div>
  );
}
