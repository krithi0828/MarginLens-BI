import React, { useState } from 'react';
import { Building2, FlaskConical } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import {
  inputControlClass,
  primaryBtnClass,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
} from './ui/EnterprisePrimitives.tsx';

interface Props {
  onComplete?: () => void;
  allowCancel?: boolean;
  onCancel?: () => void;
}

const CATEGORIES = [
  'Retail',
  'E-commerce',
  'Fashion',
  'Electronics',
  'Grocery',
  'Restaurants',
  'Wholesale',
  'Other',
];

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'SGD', 'AED'];
const CHANNELS = ['Direct Web', 'Marketplace', 'Physical Store', 'B2B Wholesale', 'Mobile App'];

export const OnboardingWizard: React.FC<Props> = ({ onComplete, allowCancel, onCancel }) => {
  const { apiFetch, refreshAccount, setActiveBusinessId } = useAuth();
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Retail');
  const [location, setLocation] = useState('India');
  const [currency, setCurrency] = useState('INR');
  const [salesChannels, setSalesChannels] = useState<string[]>(['Direct Web']);
  const [pricingStrategy, setPricingStrategy] = useState('maximize_profit');
  const [minSellingPrice, setMinSellingPrice] = useState(50);
  const [maxSellingPrice, setMaxSellingPrice] = useState(50000);
  const [targetProfitMargin, setTargetProfitMargin] = useState(20);
  const [maxDiscountPct, setMaxDiscountPct] = useState(25);
  const [minStockLevel, setMinStockLevel] = useState(15);
  const [reorderThreshold, setReorderThreshold] = useState(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleChannel = (ch: string) => {
    setSalesChannels((prev) =>
      prev.includes(ch) ? (prev.length > 1 ? prev.filter((c) => c !== ch) : prev) : [...prev, ch],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ business: { id: number } }>('/api/businesses', {
        method: 'POST',
        body: JSON.stringify({
          name,
          category,
          location,
          currency,
          salesChannels,
          objectives: [pricingStrategy.replace(/_/g, ' ')],
          pricingStrategy,
          minSellingPrice,
          maxSellingPrice,
          targetProfitMargin,
          maxDiscountPct,
          minStockLevel,
          reorderThreshold,
        }),
      });
      await refreshAccount();
      setActiveBusinessId(res.business.id);
      onComplete?.();
    } catch (err: any) {
      setError(err?.message || 'Failed to create business workspace.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateDemo = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ business: { id: number } }>('/api/businesses/demo-workspace', {
        method: 'POST',
      });
      await refreshAccount();
      setActiveBusinessId(res.business.id);
      onComplete?.();
    } catch (err: any) {
      setError(err?.message || 'Failed to provision demo workspace.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#f5f7fb] dark:bg-[#070b14] py-10 px-4 sm:px-6 flex items-center justify-center">
      <div className={`max-w-3xl w-full ${surfaceCardClass} p-6 sm:p-8`}>
        <div className="flex flex-wrap items-start justify-between gap-4 pb-6 border-b border-slate-200 dark:border-slate-800">
          <div>
            <div className="flex items-center gap-2 text-blue-600 dark:text-cyan-400 text-xs font-medium">
              <Building2 className="w-4 h-4" />
              <span>Business Profile Setup</span>
            </div>
            <h2 className="mt-1 text-2xl font-semibold text-slate-900 dark:text-slate-50">
              Configure Your Business Workspace
            </h2>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              All pricing bounds, margins, datasets, and ML models remain strictly isolated to this
              business.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleCreateDemo}
            className="flex items-center gap-2 px-3 py-2 text-xs font-medium border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/35 text-amber-800 dark:text-amber-200 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/45 transition-colors whitespace-nowrap shrink-0"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            <span>Open Separate DEMO Workspace</span>
          </button>
        </div>

        {error && (
          <div className="mt-4">
            <StatusBanner type="error">{error}</StatusBanner>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Business Name *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Malabar Craft Retail Pvt Ltd"
                className={inputControlClass}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Business Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={inputControlClass}
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Business Location
              </label>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                className={inputControlClass}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Operating Currency (INR Default)
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className={inputControlClass}
              >
                {CURRENCIES.map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
              Active Sales Channels
            </label>
            <div className="flex flex-wrap gap-2">
              {CHANNELS.map((ch) => {
                const active = salesChannels.includes(ch);
                return (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => toggleChannel(ch)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                      active
                        ? 'bg-gradient-to-r from-blue-600 to-cyan-600 text-white border-transparent'
                        : 'bg-slate-50 dark:bg-[#11192b] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700/80 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    {ch}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Primary Pricing Objective
              </label>
              <select
                value={pricingStrategy}
                onChange={(e) => setPricingStrategy(e.target.value)}
                className={inputControlClass}
              >
                <option value="maximize_profit">Maximize Profit</option>
                <option value="maximize_revenue">Maximize Revenue</option>
                <option value="increase_volume">Increase Sales Volume</option>
                <option value="competitive_pricing">Maintain Competitive Pricing</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Min Selling Price ({currency})
              </label>
              <input
                type="number"
                min={0.01}
                step="0.01"
                value={minSellingPrice}
                onChange={(e) => setMinSellingPrice(Number(e.target.value))}
                className={`${inputControlClass} font-mono-tabular`}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Max Selling Price ({currency})
              </label>
              <input
                type="number"
                min={1}
                step="0.01"
                value={maxSellingPrice}
                onChange={(e) => setMaxSellingPrice(Number(e.target.value))}
                className={`${inputControlClass} font-mono-tabular`}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Target Profit Margin (%)
              </label>
              <input
                type="number"
                min={0}
                max={95}
                value={targetProfitMargin}
                onChange={(e) => setTargetProfitMargin(Number(e.target.value))}
                className={`${inputControlClass} font-mono-tabular`}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Maximum Discount (%)
              </label>
              <input
                type="number"
                min={0}
                max={90}
                value={maxDiscountPct}
                onChange={(e) => setMaxDiscountPct(Number(e.target.value))}
                className={`${inputControlClass} font-mono-tabular`}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Default Min Stock / Reorder
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={0}
                  value={minStockLevel}
                  onChange={(e) => setMinStockLevel(Number(e.target.value))}
                  title="Minimum Stock Level"
                  className={`${inputControlClass} w-1/2 font-mono-tabular`}
                />
                <input
                  type="number"
                  min={0}
                  value={reorderThreshold}
                  onChange={(e) => setReorderThreshold(Number(e.target.value))}
                  title="Reorder Threshold"
                  className={`${inputControlClass} w-1/2 font-mono-tabular`}
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
            {allowCancel && onCancel && (
              <button type="button" onClick={onCancel} className={secondaryBtnClass}>
                Cancel
              </button>
            )}
            <button type="submit" disabled={busy} className={`${primaryBtnClass} px-5 py-2.5 text-sm`}>
              {busy ? 'Creating Workspace...' : 'Create Business Workspace'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
