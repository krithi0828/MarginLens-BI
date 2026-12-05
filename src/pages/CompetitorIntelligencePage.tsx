import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Globe, Plus, Search, Upload, X } from 'lucide-react';
import { useToast } from '../components/ToastContext.tsx';
import {
  EmptyState,
  PageHeader,
  PaginationBar,
  primaryBtnClass,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { formatCurrency } from '../lib/format.ts';

const PAGE_SIZE = 12;

export const CompetitorIntelligencePage: React.FC = () => {
  const { activeBusiness, apiFetch } = useAuth();
  const { pushToast } = useToast();
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [products, setProducts] = useState<any[]>([]);
  const [comparisons, setComparisons] = useState<any[]>([]);
  const [competitorName, setCompetitorName] = useState('');
  const [productId, setProductId] = useState('');
  const [competitorPrice, setCompetitorPrice] = useState('');
  const [sourceLabel, setSourceLabel] = useState('Manual entry');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [endpointUrl, setEndpointUrl] = useState('');
  const [syncCompName, setSyncCompName] = useState('');
  const [apiHeaderName, setApiHeaderName] = useState('Authorization');
  const [apiToken, setApiToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    try {
      const [prodRes, compRes] = await Promise.all([
        apiFetch(`/api/products?businessId=${activeBusiness.id}`),
        apiFetch(`/api/competitors?businessId=${activeBusiness.id}`),
      ]);
      const prods = prodRes.products || [];
      setProducts(prods);
      if (prods.length > 0 && !productId) setProductId(String(prods[0].id));
      setComparisons(compRes.comparisons || []);
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load competitor data.' });
    }
  }, [activeBusiness, apiFetch, productId]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return comparisons;
    return comparisons.filter(
      (c) =>
        String(c.productName || '').toLowerCase().includes(q) ||
        String(c.sku || '').toLowerCase().includes(q) ||
        String(c.competitorName || '').toLowerCase().includes(q),
    );
  }, [comparisons, search]);

  useEffect(() => {
    setPage(1);
  }, [search]);

  if (!activeBusiness) return null;
  const currency = activeBusiness.currency;
  const paged = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const handleAddManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await apiFetch('/api/competitors', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          competitorName,
          productId: Number(productId),
          competitorPrice: Number(competitorPrice),
          sourceLabel,
        }),
      });
      setCompetitorPrice('');
      const msg = 'Competitor price entry recorded with provenance.';
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Failed to add competitor price.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append('businessId', String(activeBusiness.id));
      fd.append('file', file);
      const res = await apiFetch<{ imported: number }>('/api/competitors/import', {
        method: 'POST',
        body: fd,
      });
      const msg = `Imported ${res.imported} competitor price records.`;
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Import failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleExternalSync = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch<{ synced: number; source: string }>(
        '/api/competitors/sync-external',
        {
          method: 'POST',
          body: JSON.stringify({
            businessId: activeBusiness.id,
            endpointUrl,
            competitorName: syncCompName,
            apiKeyHeaderName: apiHeaderName,
            apiKeyToken: apiToken,
          }),
        },
      );
      setSyncModalOpen(false);
      const msg = `Synced ${res.synced} authorized competitor prices from ${res.source}.`;
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'External sync failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Market Benchmarking"
        title="Competitor Price Intelligence"
        subtitle="Compare your catalog prices against verified manual entries, CSV/XLSX imports, or authorized external pricing APIs. No synthetic competitor prices."
        actions={
          <>
            <button type="button" onClick={() => setSyncModalOpen(true)} className={secondaryBtnClass}>
              <Globe className="w-3.5 h-3.5" />
              <span>Authorized API Sync</span>
            </button>
            <input
              ref={importInputRef}
              type="file"
              aria-label="Import competitor prices CSV or Excel file"
              accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              className="sr-only"
              onChange={handleImport}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (importInputRef.current) {
                  importInputRef.current.value = '';
                  importInputRef.current.click();
                }
              }}
              className={secondaryBtnClass}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import CSV/XLSX</span>
            </button>
          </>
        }
      />

      {message && <StatusBanner type={message.type}>{message.text}</StatusBanner>}

      <form
        onSubmit={handleAddManual}
        className={`${surfaceCardClass} p-5 grid grid-cols-1 md:grid-cols-5 gap-3 items-end`}
      >
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Competitor Name *
          </label>
          <input
            required
            value={competitorName}
            onChange={(e) => setCompetitorName(e.target.value)}
            placeholder="e.g., RetailCo"
            className={inputControlClass}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Product *
          </label>
          <select
            required
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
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
            Competitor Price ({currency}) *
          </label>
          <input
            type="number"
            step="0.01"
            min="0.01"
            required
            value={competitorPrice}
            onChange={(e) => setCompetitorPrice(e.target.value)}
            className={`${inputControlClass} font-mono-tabular`}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Source Provenance
          </label>
          <input
            value={sourceLabel}
            onChange={(e) => setSourceLabel(e.target.value)}
            className={inputControlClass}
          />
        </div>
        <button type="submit" disabled={busy || products.length === 0} className={primaryBtnClass}>
          <Plus className="w-3.5 h-3.5" />
          <span>Record Price</span>
        </button>
      </form>

      {comparisons.length > 0 && (
        <div className="relative max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by product, SKU, or competitor..."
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
                <th className="py-3 px-4">Competitor</th>
                <th className="py-3 px-4 text-right">Our Price</th>
                <th className="py-3 px-4 text-right">Competitor Price</th>
                <th className="py-3 px-4 text-right">Difference</th>
                <th className="py-3 px-4">Market Positioning</th>
                <th className="py-3 px-4">Source &amp; Observed At</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7}>
                    <EmptyState
                      icon={Globe}
                      title="No Competitor Benchmarks Yet"
                      description="Enter competitor prices manually, upload a CSV/XLSX sheet, or sync from an authorized pricing API."
                    />
                  </td>
                </tr>
              ) : (
                paged.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-[#131d33] transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {c.productName}
                      </div>
                      <div className="text-xs text-slate-500 font-mono-tabular">{c.sku}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700 dark:text-slate-300">
                      {c.competitorName}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular">
                      {formatCurrency(c.ourPrice, currency)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular">
                      {formatCurrency(c.competitorPrice, currency)}
                    </td>
                    <td
                      className={`py-3 px-4 text-right font-mono-tabular ${
                        c.priceDiff > 0
                          ? 'text-amber-600 dark:text-amber-400'
                          : c.priceDiff < 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : ''
                      }`}
                    >
                      {c.priceDiff > 0 ? '+' : ''}
                      {formatCurrency(c.priceDiff, currency)} ({c.priceDiffPct}%)
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                      {c.positioning}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 dark:text-slate-400">
                      {c.sourceLabel} · {new Date(c.observedAt).toLocaleString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          page={page}
          totalItems={filtered.length}
          pageSize={PAGE_SIZE}
          onPageChange={setPage}
        />
      </div>

      {syncModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className={`${surfaceCardClass} max-w-md w-full p-6 space-y-4`}>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                Authorized Competitor API Sync
              </h3>
              <button
                type="button"
                onClick={() => setSyncModalOpen(false)}
                aria-label="Close modal"
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Connect an authorized JSON pricing feed returning items with{' '}
              <code className="text-blue-600 dark:text-cyan-400">{`{ sku, price }`}</code>.
              Internal/private network addresses are blocked.
            </p>
            <form onSubmit={handleExternalSync} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Competitor Name *
                </label>
                <input
                  required
                  value={syncCompName}
                  onChange={(e) => setSyncCompName(e.target.value)}
                  className={inputControlClass}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Endpoint URL (HTTPS) *
                </label>
                <input
                  type="url"
                  required
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                  placeholder="https://api.partner.com/v1/prices"
                  className={inputControlClass}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Auth Header
                  </label>
                  <input
                    value={apiHeaderName}
                    onChange={(e) => setApiHeaderName(e.target.value)}
                    className={inputControlClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    API Token
                  </label>
                  <input
                    type="password"
                    value={apiToken}
                    onChange={(e) => setApiToken(e.target.value)}
                    className={inputControlClass}
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setSyncModalOpen(false)}
                  className={secondaryBtnClass}
                >
                  Cancel
                </button>
                <button type="submit" disabled={busy} className={primaryBtnClass}>
                  {busy ? 'Syncing...' : 'Fetch Authorized Prices'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
