import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Boxes, PackageCheck, Search, X } from 'lucide-react';
import { useToast } from '../components/ToastContext.tsx';
import {
  EmptyState,
  KpiCard,
  PageHeader,
  PaginationBar,
  primaryBtnClass,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
  TableSkeleton,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { formatNumber } from '../lib/format.ts';

const PAGE_SIZE = 12;

export const InventoryPage: React.FC = () => {
  const { activeBusiness, apiFetch } = useAuth();
  const { pushToast } = useToast();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [reorderModal, setReorderModal] = useState<any | null>(null);
  const [reorderQty, setReorderQty] = useState(25);
  const [notes, setNotes] = useState('Supplier restock order');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    setLoading(true);
    try {
      const res = await apiFetch(`/api/inventory?businessId=${activeBusiness.id}`);
      setData(res);
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load inventory.' });
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const items = data?.items || [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item: any) => {
      const matchSearch =
        !q ||
        String(item.name || '').toLowerCase().includes(q) ||
        String(item.sku || '').toLowerCase().includes(q);
      const matchStatus = statusFilter === 'all' || item.status === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [items, search, statusFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter]);

  if (!activeBusiness) return null;

  const handleReorder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reorderModal) return;
    setBusy(true);
    setMessage(null);
    try {
      await apiFetch('/api/inventory/reorder', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          productId: reorderModal.productId,
          quantity: reorderQty,
          movementType: reorderQty > 0 ? 'restock' : 'adjustment',
          notes,
        }),
      });
      const msg = `Updated stock level for ${reorderModal.name}.`;
      setReorderModal(null);
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Stock update failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const summary = data?.summary || {};
  const movements = data?.movements || [];
  const paged = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Stock & Replenishment"
        title="Inventory & Reorder Optimization"
        subtitle="Reorder quantities computed from forecasted/historical daily demand, supplier lead times, safety stock policies, and actual stock on hand."
      />

      {message && <StatusBanner type={message.type}>{message.text}</StatusBanner>}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <KpiCard
          label="Tracked Stock Units"
          value={formatNumber(summary.totalTrackedUnits || 0)}
        />
        <KpiCard
          label="Low-Stock Alerts"
          tone={(summary.lowStockCount || 0) > 0 ? 'danger' : 'default'}
          value={formatNumber(summary.lowStockCount || 0)}
        />
        <KpiCard
          label="Overstock Warnings"
          tone={(summary.overstockCount || 0) > 0 ? 'warning' : 'default'}
          value={formatNumber(summary.overstockCount || 0)}
        />
        <KpiCard
          label="SKUs Needing Reorder"
          tone={(summary.reorderRequiredCount || 0) > 0 ? 'accent' : 'default'}
          value={formatNumber(summary.reorderRequiredCount || 0)}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search SKU or product name..."
            className={`${inputControlClass} pl-9`}
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className={`${inputControlClass} w-auto min-w-[170px]`}
          aria-label="Filter inventory status"
        >
          <option value="all">All Statuses</option>
          <option value="low_stock">Low Stock</option>
          <option value="overstock">Overstock</option>
          <option value="healthy">Nominal</option>
          <option value="no_inventory_data">Stock Missing</option>
        </select>
      </div>

      <div className={`${surfaceCardClass} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#11192b] text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Product</th>
                <th className="py-3 px-4 text-right">Current Stock</th>
                <th className="py-3 px-4 text-right">Daily Demand</th>
                <th className="py-3 px-4 text-right">Days Left</th>
                <th className="py-3 px-4 text-right">Lead / Safety</th>
                <th className="py-3 px-4 text-right">Recommended Reorder</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
              {loading ? (
                <TableSkeleton rows={5} cols={8} />
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={8}>
                    <EmptyState
                      icon={Boxes}
                      title="No Matching Inventory Items"
                      description="Add products and stock counts to view reorder recommendations."
                    />
                  </td>
                </tr>
              ) : (
                paged.map((item: any) => (
                  <tr key={item.productId} className="hover:bg-slate-50 dark:hover:bg-[#131d33] transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{item.name}</div>
                      <div className="text-xs text-slate-500 font-mono-tabular">{item.sku}</div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular">
                      {item.currentInventory !== null ? formatNumber(item.currentInventory) : 'Not tracked'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular">
                      {item.dailyDemand > 0 ? `${item.dailyDemand}/d` : 'No sales'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular">
                      {item.daysRemaining !== null ? `${item.daysRemaining}d` : 'Unavailable'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular text-xs text-slate-500 dark:text-slate-400">
                      {item.leadTimeDays}d / {item.safetyStock}u
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular font-semibold text-blue-600 dark:text-cyan-300">
                      {item.recommendedReorderQty !== null ? `${item.recommendedReorderQty} u` : 'N/A'}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      {item.status === 'low_stock' ? (
                        <span className="text-rose-600 dark:text-rose-400 font-medium">Low Stock</span>
                      ) : item.status === 'overstock' ? (
                        <span className="text-amber-600 dark:text-amber-400 font-medium">Overstock</span>
                      ) : item.status === 'healthy' ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-medium">Nominal</span>
                      ) : (
                        <span className="text-slate-400">Stock Missing</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setReorderModal(item);
                          setReorderQty(
                            item.recommendedReorderQty && item.recommendedReorderQty > 0
                              ? item.recommendedReorderQty
                              : 25,
                          );
                        }}
                        className="px-2.5 py-1 text-xs font-medium text-blue-600 dark:text-cyan-400 hover:bg-blue-50 dark:hover:bg-cyan-950/30 rounded-md whitespace-nowrap"
                      >
                        Adjust / Restock
                      </button>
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

      {movements.length > 0 && (
        <div className={`${surfaceCardClass} p-5`}>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Recent Stock Movements
          </h2>
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
            {movements.slice(0, 8).map((m: any) => (
              <div key={m.id} className="py-2 flex items-center justify-between gap-4">
                <span className="text-slate-700 dark:text-slate-300">
                  Product #{m.productId} · {m.movementType} · {m.notes}
                </span>
                <span className="font-mono-tabular text-slate-900 dark:text-slate-100 shrink-0">
                  {m.quantityDelta > 0 ? '+' : ''}
                  {m.quantityDelta} → Stock: {m.stockAfter}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {reorderModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className={`${surfaceCardClass} max-w-md w-full p-6 space-y-4`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-50">
                <PackageCheck className="w-4 h-4 text-blue-600 dark:text-cyan-400" />
                <span>Update Stock: {reorderModal.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setReorderModal(null)}
                aria-label="Close modal"
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleReorder} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Quantity Delta (positive to restock, negative to deduct)
                </label>
                <input
                  type="number"
                  required
                  value={reorderQty}
                  onChange={(e) => setReorderQty(Number(e.target.value))}
                  className={`${inputControlClass} font-mono-tabular`}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Notes
                </label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className={inputControlClass}
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setReorderModal(null)}
                  className={secondaryBtnClass}
                >
                  Cancel
                </button>
                <button type="submit" disabled={busy} className={primaryBtnClass}>
                  {busy ? 'Saving...' : 'Apply Movement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
