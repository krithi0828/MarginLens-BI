import React, { useState } from 'react';
import { AuthGate } from './components/AuthGate.tsx';
import { AppShell } from './components/AppShell.tsx';
import { OnboardingWizard } from './components/OnboardingWizard.tsx';
import { ToastProvider } from './components/ToastContext.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { AlertsPage } from './pages/AlertsPage.tsx';
import { CompetitorIntelligencePage } from './pages/CompetitorIntelligencePage.tsx';
import { CustomerIntelligencePage } from './pages/CustomerIntelligencePage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { DatasetManagementPage } from './pages/DatasetManagementPage.tsx';
import { DemandForecastingPage } from './pages/DemandForecastingPage.tsx';
import { InventoryPage } from './pages/InventoryPage.tsx';
import { ModelMonitoringPage } from './pages/ModelMonitoringPage.tsx';
import { PricingIntelligencePage } from './pages/PricingIntelligencePage.tsx';
import { ProductsPage } from './pages/ProductsPage.tsx';
import { ProfitAnalyticsPage } from './pages/ProfitAnalyticsPage.tsx';
import { PromotionsPage } from './pages/PromotionsPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { SimulationStudioPage } from './pages/SimulationStudioPage.tsx';

const WorkspaceRouter: React.FC = () => {
  const { user, businesses, loading } = useAuth();
  const [activeTab, setActiveTab] = useState('dashboard');
  const [creatingBusiness, setCreatingBusiness] = useState(false);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#f5f7fb] dark:bg-[#070b14] flex flex-col items-center justify-center gap-3 text-slate-600 dark:text-slate-300">
        <div className="w-8 h-8 rounded-lg border-2 border-blue-500/30 border-t-cyan-400 animate-spin" />
        <p className="text-xs font-medium tracking-wide text-slate-500 dark:text-slate-400">
          Loading MarginLens BI Workspace...
        </p>
      </div>
    );
  }

  if (!user) {
    return <AuthGate />;
  }

  if (businesses.length === 0 || creatingBusiness) {
    return (
      <OnboardingWizard
        allowCancel={businesses.length > 0}
        onCancel={() => setCreatingBusiness(false)}
        onComplete={() => setCreatingBusiness(false)}
      />
    );
  }

  const renderPage = () => {
    switch (activeTab) {
      case 'dashboard':
        return <DashboardPage onNavigate={setActiveTab} />;
      case 'products':
        return <ProductsPage />;
      case 'pricing':
        return <PricingIntelligencePage />;
      case 'forecasting':
        return <DemandForecastingPage />;
      case 'competitors':
        return <CompetitorIntelligencePage />;
      case 'customers':
        return <CustomerIntelligencePage />;
      case 'promotions':
        return <PromotionsPage />;
      case 'inventory':
        return <InventoryPage />;
      case 'profitability':
        return <ProfitAnalyticsPage />;
      case 'simulation':
        return <SimulationStudioPage />;
      case 'monitoring':
        return <ModelMonitoringPage />;
      case 'datasets':
        return <DatasetManagementPage />;
      case 'alerts':
        return <AlertsPage />;
      case 'reports':
        return <ReportsPage />;
      case 'settings':
        return <SettingsPage />;
      default:
        return <DashboardPage onNavigate={setActiveTab} />;
    }
  };

  return (
    <AppShell
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      onNewBusiness={() => setCreatingBusiness(true)}
    >
      {renderPage()}
    </AppShell>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <WorkspaceRouter />
      </ToastProvider>
    </AuthProvider>
  );
}
