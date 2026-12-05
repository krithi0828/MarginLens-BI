import React, { useState } from 'react';
import { Check, Copy, Save, Webhook } from 'lucide-react';
import { useToast } from '../components/ToastContext.tsx';
import {
  PageHeader,
  primaryBtnClass,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';

export const SettingsPage: React.FC = () => {
  const { user, activeBusiness, apiFetch, refreshAccount } = useAuth();
  const { pushToast } = useToast();
  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [bizName, setBizName] = useState(activeBusiness?.name || '');
  const [currency, setCurrency] = useState(activeBusiness?.currency || 'INR');
  const [minPrice, setMinPrice] = useState(activeBusiness?.minSellingPrice ?? 1);
  const [maxPrice, setMaxPrice] = useState(activeBusiness?.maxSellingPrice ?? 100000);
  const [targetMargin, setTargetMargin] = useState(activeBusiness?.targetProfitMargin ?? 20);
  const [maxDiscount, setMaxDiscount] = useState(activeBusiness?.maxDiscountPct ?? 30);
  const [minStock, setMinStock] = useState(activeBusiness?.minStockLevel ?? 10);
  const [reorderThreshold, setReorderThreshold] = useState(activeBusiness?.reorderThreshold ?? 25);
  const [leadTimeDays, setLeadTimeDays] = useState(activeBusiness?.defaultLeadTimeDays ?? 7);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  if (!activeBusiness) return null;

  const webhookSnippet = `POST /api/integrations/sync-sales
Authorization: Bearer <TOKEN>
Content-Type: application/json

{
  "businessId": ${activeBusiness.id},
  "events": [
    { "sku": "SKU-101", "quantity": 2, "unitPrice": 1499, "channel": "POS Store 1" }
  ]
}`;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await Promise.all([
        apiFetch('/api/auth/me', {
          method: 'PUT',
          body: JSON.stringify({ displayName }),
        }),
        apiFetch(`/api/businesses/${activeBusiness.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: bizName,
            currency,
            minSellingPrice: minPrice,
            maxSellingPrice: maxPrice,
            targetProfitMargin: targetMargin,
            maxDiscountPct: maxDiscount,
            minStockLevel: minStock,
            reorderThreshold,
            defaultLeadTimeDays: leadTimeDays,
          }),
        }),
      ]);
      await refreshAccount();
      const msg = 'Profile and business constraints saved.';
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', message: msg });
    } catch (err: any) {
      const msg = err?.message || 'Failed to save settings.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(webhookSnippet);
      setCopied(true);
      pushToast({ variant: 'success', message: 'POS sync payload copied to clipboard.' });
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      pushToast({ variant: 'error', message: 'Unable to copy to clipboard.' });
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <PageHeader
        kicker="Guardrails & API"
        title="Workspace Settings & Real-Time Integrations"
        subtitle="Manage your user profile, pricing guardrails, inventory reorder thresholds, and POS sync API contract."
      />

      {message && <StatusBanner type={message.type}>{message.text}</StatusBanner>}

      <form onSubmit={handleSave} className={`${surfaceCardClass} p-6 space-y-5`}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Account Display Name
            </label>
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className={inputControlClass}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Account Email
            </label>
            <input
              disabled
              value={user?.email || ''}
              className={`${inputControlClass} opacity-60 cursor-not-allowed`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Business Workspace Name
            </label>
            <input
              value={bizName}
              onChange={(e) => setBizName(e.target.value)}
              className={inputControlClass}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Currency
            </label>
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className={inputControlClass}
            >
              {['INR', 'USD', 'EUR', 'GBP', 'SGD', 'AED'].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Min Selling Price
            </label>
            <input
              type="number"
              step="0.01"
              value={minPrice}
              onChange={(e) => setMinPrice(Number(e.target.value))}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Max Selling Price
            </label>
            <input
              type="number"
              step="0.01"
              value={maxPrice}
              onChange={(e) => setMaxPrice(Number(e.target.value))}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Target Margin (%)
            </label>
            <input
              type="number"
              value={targetMargin}
              onChange={(e) => setTargetMargin(Number(e.target.value))}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Max Discount (%)
            </label>
            <input
              type="number"
              value={maxDiscount}
              onChange={(e) => setMaxDiscount(Number(e.target.value))}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Min Stock Level
            </label>
            <input
              type="number"
              value={minStock}
              onChange={(e) => setMinStock(Number(e.target.value))}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Reorder Threshold
            </label>
            <input
              type="number"
              value={reorderThreshold}
              onChange={(e) => setReorderThreshold(Number(e.target.value))}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Default Lead Time (d)
            </label>
            <input
              type="number"
              value={leadTimeDays}
              onChange={(e) => setLeadTimeDays(Number(e.target.value))}
              className={`${inputControlClass} font-mono-tabular`}
            />
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button type="submit" disabled={busy} className={primaryBtnClass}>
            <Save className="w-3.5 h-3.5" />
            <span>{busy ? 'Saving...' : 'Save Settings'}</span>
          </button>
        </div>
      </form>

      <div className={`${surfaceCardClass} p-6 space-y-3`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <Webhook className="w-4 h-4 text-blue-600 dark:text-cyan-400" />
            <span>Real-Time External Inventory &amp; Sales Sync API</span>
          </div>
          <button type="button" onClick={handleCopySnippet} className={secondaryBtnClass}>
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied' : 'Copy Contract'}</span>
          </button>
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          External POS, ERP, or storefront backends can push live sales and deduct stock in real
          time using <code className="text-blue-600 dark:text-cyan-400">POST /api/integrations/sync-sales</code> with your Bearer authentication
          token:
        </p>
        <pre className="p-3.5 rounded-lg bg-[#070b14] border border-slate-800 text-slate-200 text-xs overflow-x-auto font-mono">
          {webhookSnippet}
        </pre>
      </div>
    </div>
  );
};
