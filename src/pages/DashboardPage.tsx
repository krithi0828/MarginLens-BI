import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Boxes,
  DollarSign,
  FileText,
  Package,
  RefreshCw,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { SmartBusinessReportPanel } from '../components/SmartBusinessReportPanel.tsx';
import { useToast } from '../components/ToastContext.tsx';
import {
  EmptyState,
  KpiCard,
  PageHeader,
  primaryBtnClass,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { getChartColors } from '../lib/chartTheme.ts';
import { formatCurrency, formatNumber } from '../lib/format.ts';

interface DashboardPageProps {
  onNavigate: (tab: string) => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({ onNavigate }) => {
  const { activeBusiness, apiFetch, theme } = useAuth();
  const { pushToast } = useToast();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aiBrief, setAiBrief] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [showReportStudio, setShowReportStudio] = useState(false);

  const chart = getChartColors(theme);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/dashboard?businessId=${activeBusiness.id}`);
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const handleGenerateBrief = async () => {
    if (!activeBusiness || !data) return;
    setAiLoading(true);
    setAiBrief(null);
    try {
      const res = await apiFetch<{ explanation: string }>('/api/ai/explain', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          topic: 'profitability_summary',
          verifiedMetrics: {
            kpis: data.kpis,
            lowStockCount: data.lowStockAlerts?.length || 0,
            lowMarginCount: data.lowMarginProducts?.length || 0,
            decliningCount: data.decliningProducts?.length || 0,
            datasets: data.datasets,
          },
        }),
      });
      setAiBrief(res.explanation);
      pushToast({ variant: 'success', message: 'Executive AI interpretation generated.' });
    } catch (err: any) {
      const msg = err?.message || 'Unavailable';
      setAiBrief(`Unable to generate AI interpretation: ${msg}`);
      pushToast({ variant: 'error', message: `AI brief failed: ${msg}` });
    } finally {
      setAiLoading(false);
    }
  };

  if (!activeBusiness) return null;

  const currency = activeBusiness.currency;

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-12 w-72 rounded-lg bg-slate-200/70 dark:bg-[#0d1424] animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className={`${surfaceCardClass} h-28 animate-pulse`} />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className={`lg:col-span-8 ${surfaceCardClass} h-80 animate-pulse`} />
          <div className={`lg:col-span-4 ${surfaceCardClass} h-80 animate-pulse`} />
        </div>
      </div>
    );
  }

  if (error) {
    return <StatusBanner type="error">{error}</StatusBanner>;
  }

  const kpis = data?.kpis || {};
  const hasTransactions = (kpis.totalTransactions ?? 0) > 0;

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Executive Intelligence"
        title="Executive Business Overview"
        subtitle={`${activeBusiness.name} · Currency: ${currency} · Category: ${activeBusiness.category}${
          activeBusiness.isDemo ? ' · Demonstration Workspace' : ''
        }`}
        actions={
          <>
            <button type="button" onClick={load} className={secondaryBtnClass}>
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => setShowReportStudio((prev) => !prev)}
              className={secondaryBtnClass}
            >
              <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-cyan-400" />
              <span>{showReportStudio ? 'Hide Business Report' : 'Generate Business Report'}</span>
            </button>
            {hasTransactions && (
              <button
                type="button"
                onClick={handleGenerateBrief}
                disabled={aiLoading}
                className={primaryBtnClass}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{aiLoading ? 'Interpreting...' : 'Explain Verified Metrics'}</span>
              </button>
            )}
          </>
        }
      />

      {showReportStudio && (
        <SmartBusinessReportPanel onClose={() => setShowReportStudio(false)} />
      )}

      {aiBrief && (
        <div className={`${surfaceCardClass} p-5 border-blue-200 dark:border-cyan-800/60`}>
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-blue-700 dark:text-cyan-300">
              AI Business Interpretation (Grounded in Verified Database &amp; Model Outputs)
            </span>
            <button
              type="button"
              onClick={() => setAiBrief(null)}
              className="text-xs text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              Dismiss
            </button>
          </div>
          <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">
            {aiBrief}
          </p>
        </div>
      )}

      {!hasTransactions && (kpis.totalProducts ?? 0) === 0 ? (
        <div className={surfaceCardClass}>
          <EmptyState
            icon={Package}
            title="No Business Transactions Recorded Yet"
            description="This dashboard computes every KPI directly from your PostgreSQL database. Upload a CSV/XLSX/XLS dataset, load the public UCI Online Retail II benchmark, or add products manually to begin."
            action={
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('datasets')}
                  className={primaryBtnClass}
                >
                  Upload Dataset or Load UCI Retail II
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('products')}
                  className={secondaryBtnClass}
                >
                  Add Products Manually
                </button>
              </>
            }
          />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <KpiCard
              label="Net Revenue"
              icon={DollarSign}
              tooltip="Total net sales revenue aggregated directly from persisted PostgreSQL transactions."
              value={formatCurrency(kpis.totalRevenue, currency)}
              sub={`${formatNumber(kpis.totalTransactions)} recorded transactions`}
            />

            <KpiCard
              label="Net Profit / Expenses"
              icon={TrendingUp}
              tone={kpis.hasCostData && kpis.netProfit < 0 ? 'danger' : kpis.hasCostData ? 'positive' : 'default'}
              tooltip="Contribution profit minus tracked operating expenses when procurement costs exist."
              value={
                kpis.hasCostData ? formatCurrency(kpis.netProfit, currency) : 'Costs Unavailable'
              }
              sub={`Tracked expenses: ${formatCurrency(kpis.totalExpenses, currency)}`}
            />

            <KpiCard
              label="Catalog & Inventory"
              icon={Boxes}
              tooltip="Active SKU count and summed physical stock units across products with inventory tracking."
              value={`${formatNumber(kpis.totalProducts)} SKUs`}
              sub={
                kpis.currentInventory !== null
                  ? `${formatNumber(kpis.currentInventory)} units on hand`
                  : 'Inventory counts not entered'
              }
            />

            <KpiCard
              label="Forecasted Demand & Revenue"
              icon={ArrowUpRight}
              tone={kpis.forecastedDemand !== null ? 'accent' : 'default'}
              tooltip="Forward demand volume and expected revenue from the latest active ML forecast run."
              value={
                kpis.forecastedDemand !== null
                  ? `${formatNumber(kpis.forecastedDemand, 1)} units`
                  : 'Not Forecasted'
              }
              sub={
                kpis.expectedRevenue !== null
                  ? `Expected: ${formatCurrency(kpis.expectedRevenue, currency)}`
                  : 'Train & run forecast to view'
              }
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className={`lg:col-span-8 ${surfaceCardClass} p-5`}>
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Historical Revenue &amp; Profit Trend
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Computed from persisted sales transactions
                  </p>
                </div>
              </div>
              {data?.trends?.length > 0 ? (
                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data.trends}>
                      <defs>
                        <linearGradient id="mlRevGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor={chart.electricBlue} stopOpacity={0.32} />
                          <stop offset="95%" stopColor={chart.electricBlue} stopOpacity={0.02} />
                        </linearGradient>
                        <linearGradient id="mlProfGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor={chart.cyan} stopOpacity={0.28} />
                          <stop offset="95%" stopColor={chart.cyan} stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} />
                      <XAxis dataKey="date" tick={{ fontSize: 11, fill: chart.tick }} stroke={chart.axis} />
                      <YAxis tick={{ fontSize: 11, fill: chart.tick }} stroke={chart.axis} />
                      <Tooltip
                        contentStyle={chart.tooltipStyle}
                        labelStyle={chart.tooltipLabelStyle}
                        itemStyle={chart.tooltipItemStyle}
                      />
                      <Area
                        type="monotone"
                        dataKey="revenue"
                        name="Revenue"
                        stroke={chart.electricBlue}
                        fill="url(#mlRevGrad)"
                        strokeWidth={2}
                      />
                      {kpis.hasCostData && (
                        <Area
                          type="monotone"
                          dataKey="profit"
                          name="Contribution Profit"
                          stroke={chart.cyan}
                          fill="url(#mlProfGrad)"
                          strokeWidth={2}
                        />
                      )}
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="h-72 flex items-center justify-center text-xs text-slate-500">
                  No time-series sales data available yet.
                </div>
              )}
            </div>

            <div className={`lg:col-span-4 ${surfaceCardClass} p-5`}>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Sales Distribution by Channel
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
                Actual channel breakdown
              </p>
              {data?.salesDistribution?.length > 0 ? (
                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.salesDistribution}>
                      <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} />
                      <XAxis dataKey="channel" tick={{ fontSize: 11, fill: chart.tick }} stroke={chart.axis} />
                      <YAxis tick={{ fontSize: 11, fill: chart.tick }} stroke={chart.axis} />
                      <Tooltip
                        contentStyle={chart.tooltipStyle}
                        labelStyle={chart.tooltipLabelStyle}
                        itemStyle={chart.tooltipItemStyle}
                      />
                      <Bar
                        dataKey="revenue"
                        name="Revenue"
                        fill={chart.cyan}
                        radius={[5, 5, 0, 0]}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="h-72 flex items-center justify-center text-xs text-slate-500">
                  No channel sales recorded.
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className={`${surfaceCardClass} p-5`}>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Top Profitable Products
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('profitability')}
                  className="text-xs font-medium text-blue-600 dark:text-cyan-400 hover:underline"
                >
                  View All
                </button>
              </div>
              {data?.profitableProducts?.length > 0 ? (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {data.profitableProducts.map((p: any) => (
                    <div key={p.productId} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          {p.name}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                          {p.sku} · {p.marginPct}% margin
                        </p>
                      </div>
                      <span className="text-xs font-mono-tabular font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                        {formatCurrency(p.contributionProfit, currency)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500 py-6">
                  Add procurement costs to compute product profitability.
                </p>
              )}
            </div>

            <div className={`${surfaceCardClass} p-5`}>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Low-Margin &amp; Declining SKUs
                </h2>
                <TrendingDown className="w-4 h-4 text-amber-500" />
              </div>
              {data?.lowMarginProducts?.length > 0 || data?.decliningProducts?.length > 0 ? (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {data.lowMarginProducts.map((p: any) => (
                    <div key={`lm-${p.productId}`} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          {p.name}
                        </p>
                        <p className="text-xs text-amber-700 dark:text-amber-400 font-mono-tabular">
                          Low margin ({p.marginPct}% vs {activeBusiness.targetProfitMargin}% target)
                        </p>
                      </div>
                    </div>
                  ))}
                  {data.decliningProducts.map((p: any) => (
                    <div key={`dec-${p.productId}`} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          {p.name}
                        </p>
                        <p className="text-xs text-rose-600 dark:text-rose-400 font-mono-tabular">
                          14d demand shift: {p.changePct}%
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500 py-6">
                  No low-margin or declining-demand alerts detected.
                </p>
              )}
            </div>

            <div className={`${surfaceCardClass} p-5`}>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Low-Stock &amp; Pricing Queue
                </h2>
                <AlertTriangle className="w-4 h-4 text-slate-400" />
              </div>
              {data?.lowStockAlerts?.length > 0 || data?.recentRecommendations?.length > 0 ? (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {data.lowStockAlerts.slice(0, 3).map((item: any) => (
                    <div key={`ls-${item.productId}`} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          {item.name}
                        </p>
                        <p className="text-xs text-rose-600 dark:text-rose-400 font-mono-tabular">
                          Stock: {item.currentInventory} units ({item.daysRemaining ?? '?'}d left)
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onNavigate('inventory')}
                        className="text-xs font-medium text-blue-600 dark:text-cyan-400 hover:underline shrink-0"
                      >
                        Reorder
                      </button>
                    </div>
                  ))}
                  {data.recentRecommendations.slice(0, 3).map((rec: any) => (
                    <div key={`rec-${rec.id}`} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          {rec.productName}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                          {rec.recommendedPrice !== null
                            ? `Suggested: ${formatCurrency(rec.recommendedPrice, currency)} (${rec.approvalStatus})`
                            : `Optimization: ${rec.pricingMethod}`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onNavigate('pricing')}
                        className="text-xs font-medium text-blue-600 dark:text-cyan-400 hover:underline shrink-0"
                      >
                        Review
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500 py-6">
                  No stock alerts or pending pricing recommendations.
                </p>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
