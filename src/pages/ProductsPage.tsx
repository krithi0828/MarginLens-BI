import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Edit2, Package, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { useToast } from '../components/ToastContext.tsx';
import {
  ConfirmModal,
  EmptyState,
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
import { formatCurrency, formatNumber } from '../lib/format.ts';

interface ProductFormState {
  id?: number;
  sku: string;
  name: string;
  category: string;
  description: string;
  currentPrice: string;
  procurementCost: string;
  deliveryCost: string;
  marketingCost: string;
  warehousingCost: string;
  platformCommissionPct: string;
  otherExpenses: string;
  currentInventory: string;
  minStockLevel: string;
  leadTimeDays: string;
  safetyStock: string;
}

const emptyForm = (): ProductFormState => ({
  sku: '',
  name: '',
  category: 'General',
  description: '',
  currentPrice: '',
  procurementCost: '',
  deliveryCost: '0',
  marketingCost: '0',
  warehousingCost: '0',
  platformCommissionPct: '0',
  otherExpenses: '0',
  currentInventory: '',
  minStockLevel: '10',
  leadTimeDays: '7',
  safetyStock: '15',
});

const PAGE_SIZE = 12;

export const ProductsPage: React.FC = () => {
  const { activeBusiness, apiFetch } = useAuth();
  const { pushToast } = useToast();
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [products, setProducts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [sortBy, setSortBy] = useState<'name_asc' | 'price_desc' | 'units_desc' | 'stock_asc'>('name_asc');
  const [page, setPage] = useState(1);
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<ProductFormState>(emptyForm());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    setLoading(true);
    try {
      const res = await apiFetch(`/api/products?businessId=${activeBusiness.id}`);
      setProducts(res.products || []);
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load products.' });
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const categories = useMemo(
    () => ['All', ...Array.from(new Set(products.map((p) => p.category || 'General')))],
    [products],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = products.filter((p) => {
      const matchSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q);
      const matchCat = categoryFilter === 'All' || p.category === categoryFilter;
      return matchSearch && matchCat;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'price_desc') return (b.currentPrice ?? 0) - (a.currentPrice ?? 0);
      if (sortBy === 'units_desc') return (b.historicalUnitsSold ?? 0) - (a.historicalUnitsSold ?? 0);
      if (sortBy === 'stock_asc') {
        const sa = a.currentInventory ?? Number.MAX_SAFE_INTEGER;
        const sb = b.currentInventory ?? Number.MAX_SAFE_INTEGER;
        return sa - sb;
      }
      return String(a.name).localeCompare(String(b.name));
    });
  }, [products, search, categoryFilter, sortBy]);

  useEffect(() => {
    setPage(1);
  }, [search, categoryFilter, sortBy]);

  if (!activeBusiness) return null;
  const currency = activeBusiness.currency;

  const paged = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const openAdd = () => {
    setForm(emptyForm());
    setModalOpen(true);
  };

  const openEdit = (p: any) => {
    setForm({
      id: p.id,
      sku: p.sku,
      name: p.name,
      category: p.category || 'General',
      description: p.description || '',
      currentPrice: String(p.currentPrice),
      procurementCost:
        p.procurementCost !== null && p.procurementCost !== undefined ? String(p.procurementCost) : '',
      deliveryCost: String(p.deliveryCost ?? 0),
      marketingCost: String(p.marketingCost ?? 0),
      warehousingCost: String(p.warehousingCost ?? 0),
      platformCommissionPct: String(p.platformCommissionPct ?? 0),
      otherExpenses: String(p.otherExpenses ?? 0),
      currentInventory:
        p.currentInventory !== null && p.currentInventory !== undefined ? String(p.currentInventory) : '',
      minStockLevel: String(p.minStockLevel ?? 10),
      leadTimeDays: String(p.leadTimeDays ?? 7),
      safetyStock: String(p.safetyStock ?? 15),
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const payload = {
        businessId: activeBusiness.id,
        sku: form.sku,
        name: form.name,
        category: form.category,
        description: form.description,
        currentPrice: Number(form.currentPrice),
        procurementCost: form.procurementCost === '' ? null : Number(form.procurementCost),
        deliveryCost: Number(form.deliveryCost || 0),
        marketingCost: Number(form.marketingCost || 0),
        warehousingCost: Number(form.warehousingCost || 0),
        platformCommissionPct: Number(form.platformCommissionPct || 0),
        otherExpenses: Number(form.otherExpenses || 0),
        currentInventory: form.currentInventory === '' ? null : Number(form.currentInventory),
        minStockLevel: Number(form.minStockLevel || 10),
        leadTimeDays: Number(form.leadTimeDays || 7),
        safetyStock: Number(form.safetyStock || 15),
      };

      if (form.id) {
        await apiFetch(`/api/products/${form.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        const msg = `Updated product "${form.name}".`;
        setMessage({ type: 'success', text: msg });
        pushToast({ variant: 'success', message: msg });
      } else {
        await apiFetch('/api/products', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const msg = `Created product "${form.name}".`;
        setMessage({ type: 'success', text: msg });
        pushToast({ variant: 'success', message: msg });
      }
      setModalOpen(false);
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Save failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    setBusy(true);
    try {
      await apiFetch(`/api/products/${id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      setMessage({ type: 'success', text: 'Product deleted.' });
      pushToast({ variant: 'success', message: 'Product deleted from catalog.' });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Delete failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleCsvImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append('businessId', String(activeBusiness.id));
      fd.append('file', file);
      const res = await apiFetch<{ imported: number }>('/api/products/import', {
        method: 'POST',
        body: fd,
      });
      const msg = `Imported ${res.imported} products from ${file.name}.`;
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', title: 'Catalog Imported', message: msg });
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

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Catalog & Unit Economics"
        title="Product Catalog & Cost Structure"
        subtitle="Manage selling prices, procurement costs, operational expenses, and stock thresholds."
        actions={
          <>
            <input
              ref={importInputRef}
              type="file"
              aria-label="Import products CSV or Excel file"
              accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              className="sr-only"
              onChange={handleCsvImport}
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
            <button type="button" onClick={openAdd} className={primaryBtnClass}>
              <Plus className="w-3.5 h-3.5" />
              <span>Add Product</span>
            </button>
          </>
        }
      />

      {message && <StatusBanner type={message.type}>{message.text}</StatusBanner>}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by SKU or product name..."
            className={`${inputControlClass} pl-9`}
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className={`${inputControlClass} w-auto min-w-[150px]`}
          aria-label="Filter by category"
        >
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as any)}
          className={`${inputControlClass} w-auto min-w-[170px]`}
          aria-label="Sort products"
        >
          <option value="name_asc">Sort: Name (A–Z)</option>
          <option value="price_desc">Sort: Highest Price</option>
          <option value="units_desc">Sort: Highest Hist. Units</option>
          <option value="stock_asc">Sort: Lowest Inventory</option>
        </select>
      </div>

      <div className={`${surfaceCardClass} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#11192b] text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">SKU / Product</th>
                <th className="py-3 px-4">Category</th>
                <th className="py-3 px-4 text-right">Selling Price</th>
                <th className="py-3 px-4 text-right">Procurement Cost</th>
                <th className="py-3 px-4 text-right">Ops / Unit</th>
                <th className="py-3 px-4 text-right">Inventory</th>
                <th className="py-3 px-4 text-right">Hist. Units</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
              {loading ? (
                <TableSkeleton rows={6} cols={8} />
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={8}>
                    <EmptyState
                      icon={Package}
                      title="No Matching Products"
                      description="No products match the current filter, or the catalog is still empty."
                      action={
                        <button type="button" onClick={openAdd} className={primaryBtnClass}>
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add Product</span>
                        </button>
                      }
                    />
                  </td>
                </tr>
              ) : (
                paged.map((p) => {
                  const ops =
                    (p.deliveryCost || 0) +
                    (p.marketingCost || 0) +
                    (p.warehousingCost || 0) +
                    (p.otherExpenses || 0) +
                    ((p.platformCommissionPct || 0) / 100) * p.currentPrice;
                  return (
                    <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-[#131d33] transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{p.name}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                          {p.sku} · {p.dataOrigin}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-400">
                        {p.category}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-tabular text-slate-900 dark:text-slate-100">
                        {formatCurrency(p.currentPrice, currency)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-tabular text-slate-600 dark:text-slate-300">
                        {p.procurementCost !== null && p.procurementCost !== undefined
                          ? formatCurrency(p.procurementCost, currency)
                          : 'Not supplied'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-tabular text-slate-600 dark:text-slate-300">
                        {formatCurrency(ops, currency)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-tabular text-slate-700 dark:text-slate-200">
                        {p.currentInventory !== null && p.currentInventory !== undefined
                          ? formatNumber(p.currentInventory)
                          : 'Not tracked'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-tabular text-slate-700 dark:text-slate-200">
                        {formatNumber(p.historicalUnitsSold)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEdit(p)}
                            className="p-1.5 text-slate-500 hover:text-blue-600 dark:hover:text-cyan-400 rounded-md hover:bg-slate-100 dark:hover:bg-[#162138]"
                            title="Edit product"
                            aria-label={`Edit ${p.name}`}
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(p)}
                            className="p-1.5 text-slate-500 hover:text-rose-500 rounded-md hover:bg-rose-50 dark:hover:bg-rose-950/30"
                            title="Delete product"
                            aria-label={`Delete ${p.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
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

      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className={`${surfaceCardClass} max-w-2xl w-full p-6 max-h-[90vh] overflow-y-auto`}>
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
                {form.id ? 'Edit Product' : 'Add Product'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close modal"
                className="p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    SKU / Product ID *
                  </label>
                  <input
                    required
                    value={form.sku}
                    onChange={(e) => setForm({ ...form, sku: e.target.value })}
                    className={inputControlClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Product Name *
                  </label>
                  <input
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className={inputControlClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Category
                  </label>
                  <input
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className={inputControlClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Selling Price ({currency}) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={form.currentPrice}
                    onChange={(e) => setForm({ ...form, currentPrice: e.target.value })}
                    className={`${inputControlClass} font-mono-tabular`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Procurement Cost ({currency})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="Optional"
                    value={form.procurementCost}
                    onChange={(e) => setForm({ ...form, procurementCost: e.target.value })}
                    className={`${inputControlClass} font-mono-tabular`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Delivery Cost / Unit
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.deliveryCost}
                    onChange={(e) => setForm({ ...form, deliveryCost: e.target.value })}
                    className={`${inputControlClass} font-mono-tabular`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Marketing Cost / Unit
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.marketingCost}
                    onChange={(e) => setForm({ ...form, marketingCost: e.target.value })}
                    className={`${inputControlClass} font-mono-tabular`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Warehousing Cost / Unit
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.warehousingCost}
                    onChange={(e) => setForm({ ...form, warehousingCost: e.target.value })}
                    className={`${inputControlClass} font-mono-tabular`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Platform Commission (%)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="90"
                    value={form.platformCommissionPct}
                    onChange={(e) => setForm({ ...form, platformCommissionPct: e.target.value })}
                    className={`${inputControlClass} font-mono-tabular`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Other Expenses / Unit
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.otherExpenses}
                    onChange={(e) => setForm({ ...form, otherExpenses: e.target.value })}
                    className={`${inputControlClass} font-mono-tabular`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Current Inventory
                  </label>
                  <input
                    type="number"
                    min="0"
                    placeholder="Optional"
                    value={form.currentInventory}
                    onChange={(e) => setForm({ ...form, currentInventory: e.target.value })}
                    className={`${inputControlClass} font-mono-tabular`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Min Stock / Lead Time (d) / Safety
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      min="0"
                      value={form.minStockLevel}
                      onChange={(e) => setForm({ ...form, minStockLevel: e.target.value })}
                      className={`${inputControlClass} w-1/3 px-2 font-mono-tabular`}
                    />
                    <input
                      type="number"
                      min="1"
                      value={form.leadTimeDays}
                      onChange={(e) => setForm({ ...form, leadTimeDays: e.target.value })}
                      className={`${inputControlClass} w-1/3 px-2 font-mono-tabular`}
                    />
                    <input
                      type="number"
                      min="0"
                      value={form.safetyStock}
                      onChange={(e) => setForm({ ...form, safetyStock: e.target.value })}
                      className={`${inputControlClass} w-1/3 px-2 font-mono-tabular`}
                    />
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-4 border-t border-slate-200 dark:border-slate-800">
                <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnClass}>
                  Cancel
                </button>
                <button type="submit" disabled={busy} className={primaryBtnClass}>
                  {busy ? 'Saving...' : 'Save Product'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Product"
        danger
        busy={busy}
        confirmLabel="Delete Product"
        description={
          deleteTarget ? (
            <>
              Are you sure you want to delete <strong>{deleteTarget.name}</strong> ({deleteTarget.sku})?
              This removes the product from the active catalog.
            </>
          ) : null
        }
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => deleteTarget && handleDelete(deleteTarget.id)}
      />
    </div>
  );
};
