import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Search, Sliders, X } from 'lucide-react';
import { useToast } from '../components/ToastContext.tsx';
import {
  ConfirmModal,
  EmptyState,
  InfoTooltip,
  PageHeader,
  primaryBtnClass,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { formatCurrency, formatNumber } from '../lib/format.ts';

export const PricingIntelligencePage: React.FC = () => {
  const { activeBusiness, apiFetch } = useAuth();
  const { pushToast } = useToast();
  const [products, setProducts] = useState<any[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [objective, setObjective] = useState<string>('maximize_profit');
  const [horizonDays, setHorizonDays] = useState<number>(14);
  const [recommendations, setRecommendations] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [confirmApprove, setConfirmApprove] = useState<any | null>(null);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    try {
      const [prodRes, recRes] = await Promise.all([
        apiFetch(`/api/products?businessId=${activeBusiness.id}`),
        apiFetch(`/api/pricing/recommendations?businessId=${activeBusiness.id}`),
      ]);
      const prods = prodRes.products || [];
      setProducts(prods);
      if (prods.length > 0 && !selectedProductId) {
        setSelectedProductId(String(prods[0].id));
      }
      setRecommendations(recRes.recommendations || []);
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load pricing engine.' });
    }
  }, [activeBusiness, apiFetch, selectedProductId]);

  useEffect(() => {
    load();
  }, [load]);

  const prodMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const filteredRecs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return recommendations.filter((rec) => {
      const prod = prodMap.get(rec.productId);
      const matchStatus = statusFilter === 'all' || rec.approvalStatus === statusFilter;
      const matchSearch =
        !q ||
        (prod?.name || '').toLowerCase().includes(q) ||
        (prod?.sku || '').toLowerCase().includes(q) ||
        String(rec.objective || '').toLowerCase().includes(q);
      return matchStatus && matchSearch;
    });
  }, [recommendations, prodMap, statusFilter, search]);

  if (!activeBusiness) return null;
  const currency = activeBusiness.currency;

  const handleOptimize = async () => {
    if (!selectedProductId) return;
    setBusy(true);
    setMessage(null);
    try {
      await apiFetch('/api/pricing/optimize', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          productId: Number(selectedProductId),
          objective,
          horizonDays,
          includeGeminiExplanation: true,
        }),
      });
      const msg =
        'Optimization complete. Review the recommendation below; prices only update after explicit approval.';
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', title: 'Optimization Ready', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Optimization failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleDecision = async (id: number, decision: 'approved' | 'rejected') => {
    setBusy(true);
    setMessage(null);
    try {
      await apiFetch(`/api/pricing/recommendations/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setConfirmApprove(null);
      const msg =
        decision === 'approved'
          ? 'Price recommendation approved and product catalog price updated.'
          : 'Recommendation rejected; product selling price unchanged.';
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Decision failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Constrained Optimization"
        title="Dynamic Pricing Optimization Engine"
        subtitle="Constrained numerical optimization using log-log price elasticity, full cost structure, competitor benchmarks, and stock limits. Explicit owner approval required."
      />

      <div className={`${surfaceCardClass} p-5 flex flex-wrap items-end gap-4`}>
        <div className="flex-1 min-w-[220px]">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Target Product
          </label>
          <select
            value={selectedProductId}
            onChange={(e) => setSelectedProductId(e.target.value)}
            className={inputControlClass}
          >
            {products.length === 0 && <option value="">No products available</option>}
            {products.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name} — {formatCurrency(p.currentPrice, currency)}
              </option>
            ))}
          </select>
        </div>

        <div className="min-w-[220px]">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Optimization Objective
          </label>
          <select
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            className={inputControlClass}
          >
            <option value="maximize_profit">Maximize Contribution Profit</option>
            <option value="maximize_revenue">Maximize Revenue</option>
            <option value="increase_volume">Increase Sales Volume</option>
            <option value="competitive_pricing">Maintain Competitive Pricing</option>
          </select>
        </div>

        <div className="w-32">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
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

        <button
          type="button"
          disabled={busy || !selectedProductId}
          onClick={handleOptimize}
          className={primaryBtnClass}
        >
          <Sliders className="w-3.5 h-3.5" />
          <span>{busy ? 'Optimizing...' : 'Run Price Optimization'}</span>
        </button>
      </div>

      {message && <StatusBanner type={message.type}>{message.text}</StatusBanner>}

      {recommendations.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', 'pending', 'approved', 'rejected'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors capitalize ${
                  statusFilter === tab
                    ? 'bg-gradient-to-r from-blue-600 to-cyan-600 text-white border-transparent'
                    : 'bg-white dark:bg-[#0d1424] border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter recommendations..."
              className={`${inputControlClass} pl-8 py-1.5 text-xs`}
            />
          </div>
        </div>
      )}

      {filteredRecs.length === 0 ? (
        <div className={surfaceCardClass}>
          <EmptyState
            icon={Sliders}
            title="No Pricing Recommendations Match"
            description="Select a product and click Run Price Optimization to inspect price elasticity, constraints, and profit impact."
          />
        </div>
      ) : (
        <div className="space-y-4">
          {filteredRecs.map((rec) => {
            const prod = prodMap.get(rec.productId);
            const statusTone =
              rec.approvalStatus === 'approved'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900'
                : rec.approvalStatus === 'rejected'
                  ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900'
                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-900';
            return (
              <div key={rec.id} className={`${surfaceCardClass} p-5 sm:p-6 space-y-4`}>
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200/80 dark:border-slate-800 pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                        {prod?.name || `Product #${rec.productId}`}
                      </h2>
                      <span
                        className={`px-2 py-0.5 text-[11px] font-medium rounded-md border capitalize ${statusTone}`}
                      >
                        {rec.approvalStatus}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Objective: {rec.objective.replace(/_/g, ' ')} · Method:{' '}
                      {rec.pricingMethod.replace(/_/g, ' ')}
                    </p>
                  </div>
                  {rec.approvalStatus === 'pending' && rec.recommendedPrice !== null && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleDecision(rec.id, 'rejected')}
                        className={secondaryBtnClass}
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmApprove(rec)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Approve Price Change</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Current Price</span>
                    <div className="mt-1 text-base font-semibold font-mono-tabular text-slate-900 dark:text-slate-100">
                      {formatCurrency(rec.currentPrice, currency)}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Recommended Price</span>
                    <div className="mt-1 text-base font-semibold font-mono-tabular text-blue-600 dark:text-cyan-400">
                      {rec.recommendedPrice !== null
                        ? formatCurrency(rec.recommendedPrice, currency)
                        : 'Unavailable'}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Expected Demand</span>
                    <div className="mt-1 text-base font-semibold font-mono-tabular text-slate-900 dark:text-slate-100">
                      {rec.expectedDemand !== null ? `${formatNumber(rec.expectedDemand, 1)} u` : 'Unavailable'}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Expected Revenue</span>
                    <div className="mt-1 text-base font-semibold font-mono-tabular text-slate-900 dark:text-slate-100">
                      {rec.expectedRevenue !== null
                        ? formatCurrency(rec.expectedRevenue, currency)
                        : 'Unavailable'}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Contribution Profit</span>
                    <div className="mt-1 text-base font-semibold font-mono-tabular text-slate-900 dark:text-slate-100">
                      {rec.expectedContributionProfit !== null
                        ? `${formatCurrency(rec.expectedContributionProfit, currency)} (${rec.expectedMarginPct}%)`
                        : 'Cost Missing'}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 inline-flex items-center">
                      Price Elasticity
                      <InfoTooltip text="Estimated percentage change in demand per 1% change in price (log-log OLS with standard error SE)." />
                    </span>
                    <div className="mt-1 text-base font-semibold font-mono-tabular text-slate-900 dark:text-slate-100">
                      {rec.priceElasticity !== null
                        ? `${rec.priceElasticity} (SE ${rec.elasticityStdError ?? '?'})`
                        : 'Unidentified'}
                    </div>
                  </div>
                </div>

                <div className="text-xs text-slate-700 dark:text-slate-300 space-y-2">
                  <p>
                    <strong>Model Explanation:</strong> {rec.explanation}
                  </p>
                  {rec.aiSummary && (
                    <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#11192b] border border-slate-200 dark:border-slate-800 whitespace-pre-line leading-relaxed">
                      <strong>Executive Interpretation:</strong> {rec.aiSummary}
                    </div>
                  )}
                  {Array.isArray(rec.influencingFactors) && rec.influencingFactors.length > 0 && (
                    <p className="text-slate-500 dark:text-slate-400">
                      <strong>Influencing Factors:</strong> {rec.influencingFactors.join(' · ')}
                    </p>
                  )}
                  {rec.uncertaintyRange && (
                    <p className="text-slate-500 dark:text-slate-400 font-mono-tabular inline-flex items-center">
                      <span>
                        <strong>Demand Uncertainty Band (±1 SE Elasticity):</strong>{' '}
                        {rec.uncertaintyRange.low} – {rec.uncertaintyRange.high} units
                      </span>
                      <InfoTooltip text="Demand interval propagating ±1 standard error of the estimated log-log price elasticity." />
                    </p>
                  )}
                  {rec.dataLimitations && (
                    <StatusBanner type="warning">
                      <strong>Data Limitations:</strong> {rec.dataLimitations}
                    </StatusBanner>
                  )}
                </div>

                {Array.isArray(rec.constraintsApplied?.candidateComparisons) &&
                  rec.constraintsApplied.candidateComparisons.length > 0 && (
                    <div className="border-t border-slate-200/80 dark:border-slate-800 pt-4">
                      <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                        Candidate Price Comparison ({rec.constraintsApplied.candidateComparisons.length}{' '}
                        evaluated)
                      </h3>
                      <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-slate-800">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#11192b] text-slate-500 dark:text-slate-400">
                              <th className="py-2 px-3">Candidate</th>
                              <th className="py-2 px-3 text-right">Current</th>
                              <th className="py-2 px-3 text-right">Candidate Price</th>
                              <th className="py-2 px-3 text-right">Est. Demand</th>
                              <th className="py-2 px-3 text-right">Est. Revenue</th>
                              <th className="py-2 px-3 text-right">Est. Profit (Margin)</th>
                              <th className="py-2 px-3">Constraints</th>
                              <th className="py-2 px-3">Reliability</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {rec.constraintsApplied.candidateComparisons.map(
                              (c: any, idx: number) => (
                                <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-[#131d33]">
                                  <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                                    {c.label}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono-tabular">
                                    {formatCurrency(c.currentPrice, currency)}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono-tabular font-semibold text-blue-600 dark:text-cyan-300">
                                    {formatCurrency(c.candidatePrice, currency)}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono-tabular">
                                    {c.estimatedDemand !== null
                                      ? `${formatNumber(c.estimatedDemand, 1)} u`
                                      : 'N/A'}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono-tabular">
                                    {c.expectedRevenue !== null
                                      ? formatCurrency(c.expectedRevenue, currency)
                                      : 'N/A'}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono-tabular">
                                    {c.expectedContributionProfit !== null
                                      ? `${formatCurrency(c.expectedContributionProfit, currency)} (${c.expectedMarginPct}%)`
                                      : 'Cost Missing'}
                                  </td>
                                  <td className="py-2 px-3">
                                    {c.meetsConstraints ? 'Satisfied' : 'Constrained/Below Margin'}
                                  </td>
                                  <td className="py-2 px-3 text-slate-500 dark:text-slate-400">
                                    {String(c.reliability || '').replace(/_/g, ' ')}
                                  </td>
                                </tr>
                              ),
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmApprove)}
        title="Confirm Product Price Update"
        confirmLabel="Confirm Approval"
        busy={busy}
        onCancel={() => setConfirmApprove(null)}
        onConfirm={() => confirmApprove && handleDecision(confirmApprove.id, 'approved')}
        description={
          confirmApprove ? (
            <>
              Approve updating the active selling price from{' '}
              <strong>{formatCurrency(confirmApprove.currentPrice, currency)}</strong> to{' '}
              <strong>{formatCurrency(confirmApprove.recommendedPrice, currency)}</strong>?
            </>
          ) : null
        }
      />
    </div>
  );
};
