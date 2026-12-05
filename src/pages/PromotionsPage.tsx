import React, { useCallback, useEffect, useState } from 'react';
import { Percent } from 'lucide-react';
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
  KpiCard,
  PageHeader,
  primaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { getChartColors } from '../lib/chartTheme.ts';
import { formatCurrency, formatNumber } from '../lib/format.ts';

export const PromotionsPage: React.FC = () => {
  const { activeBusiness, apiFetch, theme } = useAuth();
  const { pushToast } = useToast();
  const [products, setProducts] = useState<any[]>([]);
  const [productId, setProductId] = useState('');
  const [discountPct, setDiscountPct] = useState(10);
  const [currentPrice, setCurrentPrice] = useState('');
  const [procurementCost, setProcurementCost] = useState('');
  const [operationalExpenses, setOperationalExpenses] = useState('');
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chart = getChartColors(theme);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    try {
      const res = await apiFetch(`/api/products?businessId=${activeBusiness.id}`);
      const prods = res.products || [];
      setProducts(prods);
      if (prods.length > 0 && !productId) {
        const first = prods[0];
        setProductId(String(first.id));
        setCurrentPrice(String(first.currentPrice));
        setProcurementCost(first.procurementCost !== null ? String(first.procurementCost) : '');
        setOperationalExpenses(
          String(
            (first.deliveryCost || 0) +
              (first.marketingCost || 0) +
              (first.warehousingCost || 0) +
              (first.otherExpenses || 0),
          ),
        );
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load products.');
    }
  }, [activeBusiness, apiFetch, productId]);

  useEffect(() => {
    load();
  }, [load]);

  if (!activeBusiness) return null;
  const currency = activeBusiness.currency;

  const handleProductChange = (id: string) => {
    setProductId(id);
    const p = products.find((item) => String(item.id) === id);
    if (p) {
      setCurrentPrice(String(p.currentPrice));
      setProcurementCost(p.procurementCost !== null ? String(p.procurementCost) : '');
      setOperationalExpenses(
        String(
          (p.deliveryCost || 0) +
            (p.marketingCost || 0) +
            (p.warehousingCost || 0) +
            (p.otherExpenses || 0),
        ),
      );
    }
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/promotions/simulate', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          productId: Number(productId),
          discountPct,
          currentPrice: currentPrice ? Number(currentPrice) : undefined,
          procurementCost: procurementCost === '' ? null : Number(procurementCost),
          operationalExpenses: operationalExpenses ? Number(operationalExpenses) : 0,
        }),
      });
      setResult(res);
      pushToast({ variant: 'success', message: `Simulated ${discountPct}% discount scenario.` });
    } catch (err: any) {
      const msg = err?.message || 'Promotion simulation failed.';
      setError(msg);
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Discount Ladder Analysis"
        title="Discount & Promotion Simulator"
        subtitle="Compare discount ladders using verified demand-response elasticity when supported; never assumes discounts raise volume without statistical evidence."
      />

      <form
        onSubmit={handleSimulate}
        className={`${surfaceCardClass} p-5 grid grid-cols-1 md:grid-cols-5 gap-4 items-end`}
      >
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Product
          </label>
          <select
            value={productId}
            onChange={(e) => handleProductChange(e.target.value)}
            className={inputControlClass}
          >
            {products.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Current Price ({currency})
          </label>
          <input
            type="number"
            step="0.01"
            value={currentPrice}
            onChange={(e) => setCurrentPrice(e.target.value)}
            className={`${inputControlClass} font-mono-tabular`}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Procurement Cost
          </label>
          <input
            type="number"
            step="0.01"
            placeholder="Optional"
            value={procurementCost}
            onChange={(e) => setProcurementCost(e.target.value)}
            className={`${inputControlClass} font-mono-tabular`}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Ops Expenses / Unit
          </label>
          <input
            type="number"
            step="0.01"
            value={operationalExpenses}
            onChange={(e) => setOperationalExpenses(e.target.value)}
            className={`${inputControlClass} font-mono-tabular`}
          />
        </div>
        <div className="flex gap-2 items-end">
          <div className="w-24">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Discount %
            </label>
            <input
              type="number"
              min={0}
              max={85}
              value={discountPct}
              onChange={(e) => setDiscountPct(Number(e.target.value))}
              className={`${inputControlClass} px-2 font-mono-tabular`}
            />
          </div>
          <button type="submit" disabled={busy || !productId} className={`${primaryBtnClass} flex-1`}>
            <Percent className="w-3.5 h-3.5" />
            <span>Simulate</span>
          </button>
        </div>
      </form>

      {error && <StatusBanner type="error">{error}</StatusBanner>}

      {result && (
        <div className="space-y-6">
          <StatusBanner type={result.simulation.unprofitableWarning ? 'error' : 'info'}>
            <p>
              <strong>Demand Response Basis:</strong> {result.simulation.elasticityNotice}
            </p>
            {result.simulation.unprofitableWarning && (
              <p className="mt-1 font-semibold">
                Warning: At {result.simulation.discountPct}% discount, unit contribution profit is
                negative or zero.
              </p>
            )}
          </StatusBanner>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            <KpiCard
              label="Discounted Price"
              tone="accent"
              value={formatCurrency(result.simulation.discountedPrice, currency)}
            />
            <KpiCard
              label="Expected Units (14d)"
              value={formatNumber(result.simulation.expectedUnits, 1)}
            />
            <KpiCard
              label="Expected Revenue"
              value={formatCurrency(result.simulation.expectedRevenue, currency)}
            />
            <KpiCard
              label="Contribution Profit"
              tone={result.simulation.unprofitableWarning ? 'danger' : 'positive'}
              value={
                result.simulation.expectedContributionProfit !== null
                  ? formatCurrency(result.simulation.expectedContributionProfit, currency)
                  : 'Cost Missing'
              }
            />
            <KpiCard
              label="Profit Margin"
              value={
                result.simulation.expectedMarginPct !== null
                  ? `${result.simulation.expectedMarginPct}%`
                  : 'Cost Missing'
              }
            />
            <KpiCard
              label="Break-Even Volume"
              tooltip="Minimum units needed at the discounted price to cover fixed/unit costs."
              value={
                result.simulation.breakEvenUnits !== null
                  ? `${result.simulation.breakEvenUnits} u`
                  : 'Unprofitable / No Cost'
              }
            />
          </div>

          <div className={`${surfaceCardClass} p-5`}>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
              Multi-Discount Scenario Comparison
            </h2>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={result.comparisons || []}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} />
                  <XAxis
                    dataKey="discountPct"
                    tickFormatter={(v) => `${v}%`}
                    tick={{ fontSize: 11, fill: chart.tick }}
                    stroke={chart.axis}
                  />
                  <YAxis tick={{ fontSize: 11, fill: chart.tick }} stroke={chart.axis} />
                  <Tooltip
                    contentStyle={chart.tooltipStyle}
                    labelStyle={chart.tooltipLabelStyle}
                    itemStyle={chart.tooltipItemStyle}
                  />
                  <Bar
                    dataKey="expectedRevenue"
                    name="Expected Revenue"
                    fill={chart.electricBlue}
                    radius={[4, 4, 0, 0]}
                  />
                  <Bar
                    dataKey="expectedProfit"
                    name="Expected Profit"
                    fill={chart.cyan}
                    radius={[4, 4, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
