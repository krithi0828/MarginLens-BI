import React, { useCallback, useEffect, useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { useToast } from '../components/ToastContext.tsx';
import {
  PageHeader,
  primaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { formatCurrency, formatNumber } from '../lib/format.ts';

export const SimulationStudioPage: React.FC = () => {
  const { activeBusiness, apiFetch } = useAuth();
  const { pushToast } = useToast();
  const [products, setProducts] = useState<any[]>([]);
  const [productId, setProductId] = useState('');
  const [scenarioName, setScenarioName] = useState('Q4 Margin & Price Test');
  const [proposedPrice, setProposedPrice] = useState('');
  const [discountPct, setDiscountPct] = useState(0);
  const [alternativePrice, setAlternativePrice] = useState('');
  const [alternativeDiscountPct, setAlternativeDiscountPct] = useState(10);
  const [procurementCost, setProcurementCost] = useState('');
  const [marketingCost, setMarketingCost] = useState('');
  const [deliveryCost, setDeliveryCost] = useState('');
  const [inventoryAvailable, setInventoryAvailable] = useState('');
  const [horizonDays, setHorizonDays] = useState(14);
  const [simResult, setSimResult] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    try {
      const [prodRes, simRes] = await Promise.all([
        apiFetch(`/api/products?businessId=${activeBusiness.id}`),
        apiFetch(`/api/pricing/simulations?businessId=${activeBusiness.id}`),
      ]);
      const prods = prodRes.products || [];
      setProducts(prods);
      setHistory(simRes.simulations || []);
      if (prods.length > 0 && !productId) {
        const first = prods[0];
        setProductId(String(first.id));
        setProposedPrice(String(Number((first.currentPrice * 1.08).toFixed(2))));
        setAlternativePrice(String(Number((first.currentPrice * 0.95).toFixed(2))));
        setProcurementCost(first.procurementCost !== null ? String(first.procurementCost) : '');
        setMarketingCost(String(first.marketingCost ?? 0));
        setDeliveryCost(String(first.deliveryCost ?? 0));
        setInventoryAvailable(first.currentInventory !== null ? String(first.currentInventory) : '');
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load Simulation Studio.');
    }
  }, [activeBusiness, apiFetch, productId]);

  useEffect(() => {
    load();
  }, [load]);

  if (!activeBusiness) return null;
  const currency = activeBusiness.currency;

  const handleSelectProduct = (id: string) => {
    setProductId(id);
    const p = products.find((item) => String(item.id) === id);
    if (p) {
      setProposedPrice(String(Number((p.currentPrice * 1.08).toFixed(2))));
      setAlternativePrice(String(Number((p.currentPrice * 0.95).toFixed(2))));
      setProcurementCost(p.procurementCost !== null ? String(p.procurementCost) : '');
      setMarketingCost(String(p.marketingCost ?? 0));
      setDeliveryCost(String(p.deliveryCost ?? 0));
      setInventoryAvailable(p.currentInventory !== null ? String(p.currentInventory) : '');
    }
  };

  const handleRunSimulation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/pricing/simulate', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          productId: Number(productId),
          name: scenarioName,
          proposedPrice: Number(proposedPrice),
          discountPct,
          alternativePrice: Number(alternativePrice),
          alternativeDiscountPct,
          procurementCost: procurementCost === '' ? null : Number(procurementCost),
          marketingCost: Number(marketingCost || 0),
          deliveryCost: Number(deliveryCost || 0),
          inventoryAvailable: inventoryAvailable === '' ? null : Number(inventoryAvailable),
          horizonDays,
          saveScenario: true,
        }),
      });
      setSimResult(res);
      pushToast({ variant: 'success', message: `Saved scenario "${scenarioName}".` });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Simulation failed.';
      setError(msg);
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Scenario Sandbox"
        title="What-If Simulation Studio"
        subtitle="Test pricing, discount, cost, and inventory scenarios side-by-side. Outputs are strictly labeled as Estimates and never modify live product prices or inventory."
      />

      <form
        onSubmit={handleRunSimulation}
        className={`${surfaceCardClass} p-5 sm:p-6 space-y-4`}
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Target Product
            </label>
            <select
              value={productId}
              onChange={(e) => handleSelectProduct(e.target.value)}
              className={inputControlClass}
            >
              {products.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name} ({formatCurrency(p.currentPrice, currency)})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Scenario Label
            </label>
            <input
              value={scenarioName}
              onChange={(e) => setScenarioName(e.target.value)}
              className={inputControlClass}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Horizon (Days)
            </label>
            <input
              type="number"
              min={1}
              max={90}
              value={horizonDays}
              onChange={(e) => setHorizonDays(Number(e.target.value))}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Proposed Price ({currency})
            </label>
            <input
              type="number"
              step="0.01"
              value={proposedPrice}
              onChange={(e) => setProposedPrice(e.target.value)}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Proposed Discount (%)
            </label>
            <input
              type="number"
              min={0}
              max={85}
              value={discountPct}
              onChange={(e) => setDiscountPct(Number(e.target.value))}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Alternative Price ({currency})
            </label>
            <input
              type="number"
              step="0.01"
              value={alternativePrice}
              onChange={(e) => setAlternativePrice(e.target.value)}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Alternative Discount (%)
            </label>
            <input
              type="number"
              min={0}
              max={85}
              value={alternativeDiscountPct}
              onChange={(e) => setAlternativeDiscountPct(Number(e.target.value))}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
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
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Marketing Expense / Unit
            </label>
            <input
              type="number"
              step="0.01"
              value={marketingCost}
              onChange={(e) => setMarketingCost(e.target.value)}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Delivery Expense / Unit
            </label>
            <input
              type="number"
              step="0.01"
              value={deliveryCost}
              onChange={(e) => setDeliveryCost(e.target.value)}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Inventory Cap
            </label>
            <input
              type="number"
              min={0}
              placeholder="Uncapped"
              value={inventoryAvailable}
              onChange={(e) => setInventoryAvailable(e.target.value)}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button type="submit" disabled={busy || !productId} className={primaryBtnClass}>
            <FlaskConical className="w-3.5 h-3.5" />
            <span>{busy ? 'Simulating...' : 'Run Scenario Comparison'}</span>
          </button>
        </div>
      </form>

      {error && <StatusBanner type="error">{error}</StatusBanner>}

      {simResult && (
        <div className="space-y-4">
          <StatusBanner type="info">
            <strong>Estimate Basis:</strong> {simResult.demandModelNotice}
          </StatusBanner>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[
              { title: 'Current Scenario (Estimate)', m: simResult.currentMetrics, highlight: false },
              { title: 'Proposed Scenario (Estimate)', m: simResult.proposedMetrics, highlight: true },
              { title: 'Alternative Scenario (Estimate)', m: simResult.alternativeMetrics, highlight: false },
            ].map(({ title, m, highlight }) => (
              <div
                key={title}
                className={`${surfaceCardClass} p-5 space-y-3 ${
                  highlight ? 'border-blue-400 dark:border-cyan-500/60' : ''
                }`}
              >
                <h2
                  className={`text-sm font-semibold ${
                    highlight
                      ? 'text-blue-700 dark:text-cyan-300'
                      : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {title}
                </h2>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Effective Price</span>
                    <span className="font-mono-tabular font-semibold">
                      {formatCurrency(m.effectivePrice, currency)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Predicted Sales Volume</span>
                    <span className="font-mono-tabular">{formatNumber(m.predictedUnits, 1)} u</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Estimated Revenue</span>
                    <span className="font-mono-tabular">
                      {formatCurrency(m.estimatedRevenue, currency)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Contribution Profit</span>
                    <span className="font-mono-tabular font-semibold">
                      {m.estimatedContributionProfit !== null
                        ? formatCurrency(m.estimatedContributionProfit, currency)
                        : 'Cost Missing'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Profit Margin</span>
                    <span className="font-mono-tabular">
                      {m.marginPct !== null ? `${m.marginPct}%` : 'Cost Missing'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Remaining Inventory Est.</span>
                    <span className="font-mono-tabular">
                      {m.remainingInventoryEstimate !== null
                        ? `${m.remainingInventoryEstimate} u${m.inventoryConstrained ? ' (Capped)' : ''}`
                        : 'Not Tracked'}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {history.length > 0 && (
        <div className={`${surfaceCardClass} p-5`}>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Saved Simulation History
          </h2>
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
            {history.slice(0, 6).map((h) => (
              <div key={h.id} className="py-2 flex items-center justify-between gap-4">
                <span className="text-slate-800 dark:text-slate-200">
                  {h.name} · Product #{h.productId}
                </span>
                <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
                  Proposed Rev: {formatCurrency(h.proposedMetrics?.estimatedRevenue, currency)} ·{' '}
                  {new Date(h.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
