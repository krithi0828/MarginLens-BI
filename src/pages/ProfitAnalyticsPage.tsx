import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Search, Trash2 } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useToast } from '../components/ToastContext.tsx';
import {
  ConfirmModal,
  KpiCard,
  PageHeader,
  PaginationBar,
  primaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { getChartColors } from '../lib/chartTheme.ts';
import { formatCurrency, formatNumber } from '../lib/format.ts';

const PAGE_SIZE = 12;

export const ProfitAnalyticsPage: React.FC = () => {
  const { activeBusiness, apiFetch, theme } = useAuth();
  const { pushToast } = useToast();
  const [data, setData] = useState<any>(null);
  const [expCategory, setExpCategory] = useState('Logistics');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [deleteExpenseTarget, setDeleteExpenseTarget] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);

  const chart = getChartColors(theme);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    try {
      const res = await apiFetch(`/api/analytics/profitability?businessId=${activeBusiness.id}`);
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to compute profitability.');
    }
  }, [activeBusiness, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const breakdowns = data?.productBreakdowns || [];
  const filteredBreakdowns = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return breakdowns;
    return breakdowns.filter(
      (p: any) =>
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.sku || '').toLowerCase().includes(q),
    );
  }, [breakdowns, search]);

  useEffect(() => {
    setPage(1);
  }, [search]);

  if (!activeBusiness) return null;
  const currency = activeBusiness.currency;

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          category: expCategory,
          description: expDesc,
          amount: Number(expAmount),
        }),
      });
      setExpDesc('');
      setExpAmount('');
      pushToast({ variant: 'success', message: `Recorded ${expCategory} overhead expense.` });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Failed to add overhead expense.';
      setError(msg);
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteExpense = async (id: number) => {
    setBusy(true);
    try {
      await apiFetch(`/api/expenses/${id}`, { method: 'DELETE' });
      setDeleteExpenseTarget(null);
      pushToast({ variant: 'success', message: 'Overhead expense removed.' });
      await load();
    } catch (err: any) {
      pushToast({ variant: 'error', message: err?.message || 'Delete failed.' });
    } finally {
      setBusy(false);
    }
  };

  const summary = data?.summary || {};
  const pagedBreakdowns = filteredBreakdowns.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Unit Economics & P&L"
        title="Profitability & Cost Structure Analytics"
        subtitle="Separates Net Revenue, Gross Profit, Contribution Profit, and Net Profit after overhead expenses without double-counting unit costs."
      />

      {error && <StatusBanner type="error">{error}</StatusBanner>}

      {data?.limitations && <StatusBanner type="warning">{data.limitations}</StatusBanner>}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <KpiCard
          label="Net Revenue (After Returns)"
          value={formatCurrency(summary.netRevenue, currency)}
        />
        <KpiCard
          label="Gross Profit"
          value={
            summary.grossProfit !== null
              ? formatCurrency(summary.grossProfit, currency)
              : 'Cost Missing'
          }
        />
        <KpiCard
          label="Contribution Profit"
          value={
            summary.contributionProfit !== null
              ? formatCurrency(summary.contributionProfit, currency)
              : 'Cost Missing'
          }
        />
        <KpiCard
          label="Net Profit (After Overhead)"
          tone={
            summary.netProfit === null
              ? 'default'
              : summary.netProfit < 0
                ? 'danger'
                : 'positive'
          }
          value={
            summary.netProfit !== null
              ? `${formatCurrency(summary.netProfit, currency)} (${summary.netMarginPct}%)`
              : 'Cost Missing'
          }
        />
        <KpiCard
          label="Returns & Refunds"
          tone={(summary.returnsAmount ?? 0) > 0 ? 'danger' : 'default'}
          value={formatCurrency(summary.returnsAmount, currency)}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className={`lg:col-span-7 ${surfaceCardClass} p-5`}>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
            Expense Breakdown
          </h2>
          {data?.expenseBreakdown?.length > 0 ? (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.expenseBreakdown} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: chart.tick }} stroke={chart.axis} />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={150}
                    tick={{ fontSize: 11, fill: chart.tick }}
                    stroke={chart.axis}
                  />
                  <Tooltip
                    contentStyle={chart.tooltipStyle}
                    labelStyle={chart.tooltipLabelStyle}
                    itemStyle={chart.tooltipItemStyle}
                  />
                  <Bar dataKey="value" name="Amount" fill={chart.cyan} radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="text-xs text-slate-500 py-10 text-center">
              No expense items recorded yet.
            </p>
          )}
        </div>

        <div className={`lg:col-span-5 ${surfaceCardClass} p-5 space-y-4`}>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Record Business Overhead Expense
          </h2>
          <form onSubmit={handleAddExpense} className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Category
                </label>
                <select
                  value={expCategory}
                  onChange={(e) => setExpCategory(e.target.value)}
                  className={`${inputControlClass} text-xs`}
                >
                  <option value="Logistics">Logistics</option>
                  <option value="Warehousing">Warehousing</option>
                  <option value="Marketing">Marketing</option>
                  <option value="Platform Fees">Platform Fees</option>
                  <option value="Operations">Other Operations</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Amount ({currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={expAmount}
                  onChange={(e) => setExpAmount(e.target.value)}
                  className={`${inputControlClass} text-xs font-mono-tabular`}
                />
              </div>
            </div>
            <div className="flex gap-2">
              <input
                value={expDesc}
                onChange={(e) => setExpDesc(e.target.value)}
                placeholder="Description (e.g., Monthly warehouse rent)"
                className={`${inputControlClass} flex-1 text-xs`}
              />
              <button type="submit" disabled={busy} className={primaryBtnClass}>
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>
          </form>

          <div className="divide-y divide-slate-100 dark:divide-slate-800/80 max-h-40 overflow-y-auto text-xs">
            {(data?.overheadExpenses || []).map((e: any) => (
              <div key={e.id} className="py-2 flex items-center justify-between gap-2">
                <span className="truncate text-slate-700 dark:text-slate-300">
                  {e.category} — {e.description || 'Overhead'}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono-tabular font-medium">
                    {formatCurrency(e.amount, currency)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setDeleteExpenseTarget(e)}
                    className="text-slate-400 hover:text-rose-500"
                    aria-label="Delete expense"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {breakdowns.length > 0 && (
        <div className="relative max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter product profitability..."
            className={`${inputControlClass} pl-9`}
          />
        </div>
      )}

      <div className={`${surfaceCardClass} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#11192b] text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Product</th>
                <th className="py-3 px-4 text-right">Units Sold</th>
                <th className="py-3 px-4 text-right">Net Revenue</th>
                <th className="py-3 px-4 text-right">COGS</th>
                <th className="py-3 px-4 text-right">Ops &amp; Comm.</th>
                <th className="py-3 px-4 text-right">Contribution Profit</th>
                <th className="py-3 px-4 text-right">Margin %</th>
                <th className="py-3 px-4 text-right">Break-Even</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
              {pagedBreakdowns.map((p: any) => (
                <tr key={p.productId} className="hover:bg-slate-50 dark:hover:bg-[#131d33] transition-colors">
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{p.name}</div>
                    <div className="text-xs text-slate-500 font-mono-tabular">{p.sku}</div>
                  </td>
                  <td className="py-3 px-4 text-right font-mono-tabular">{formatNumber(p.unitsSold)}</td>
                  <td className="py-3 px-4 text-right font-mono-tabular">
                    {formatCurrency(p.netRevenue, currency)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono-tabular">
                    {p.procurementTotal !== null
                      ? formatCurrency(p.procurementTotal, currency)
                      : 'N/A'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono-tabular">
                    {formatCurrency(
                      p.deliveryTotal +
                        p.marketingTotal +
                        p.warehousingTotal +
                        p.commissionTotal +
                        p.otherOpsTotal,
                      currency,
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono-tabular font-semibold">
                    {p.contributionProfit !== null
                      ? formatCurrency(p.contributionProfit, currency)
                      : 'Cost Missing'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono-tabular">
                    {p.marginPct !== null ? `${p.marginPct}%` : 'N/A'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono-tabular">
                    {p.breakEvenUnits !== null ? `${p.breakEvenUnits} u` : 'N/A'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <PaginationBar
          page={page}
          totalItems={filteredBreakdowns.length}
          pageSize={PAGE_SIZE}
          onPageChange={setPage}
        />
      </div>

      <ConfirmModal
        open={Boolean(deleteExpenseTarget)}
        title="Delete Overhead Expense"
        danger
        busy={busy}
        confirmLabel="Delete Expense"
        onCancel={() => setDeleteExpenseTarget(null)}
        onConfirm={() => deleteExpenseTarget && handleDeleteExpense(deleteExpenseTarget.id)}
        description={
          deleteExpenseTarget ? (
            <>
              Remove overhead entry{' '}
              <strong>
                {deleteExpenseTarget.category} — {deleteExpenseTarget.description || 'Overhead'}
              </strong>{' '}
              ({formatCurrency(deleteExpenseTarget.amount, currency)})?
            </>
          ) : null
        }
      />
    </div>
  );
};
