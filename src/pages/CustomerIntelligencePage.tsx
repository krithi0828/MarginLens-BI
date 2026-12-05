import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, Users } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  EmptyState,
  PageHeader,
  PaginationBar,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { getChartColors } from '../lib/chartTheme.ts';
import { formatCurrency, formatNumber } from '../lib/format.ts';

const PAGE_SIZE = 15;

export const CustomerIntelligencePage: React.FC = () => {
  const { activeBusiness, apiFetch, theme } = useAuth();
  const [segments, setSegments] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [reason, setReason] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [segmentFilter, setSegmentFilter] = useState('All');
  const [page, setPage] = useState(1);

  const chart = getChartColors(theme);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/customers/segments?businessId=${activeBusiness.id}`);
      setSegments(res.segments || []);
      setCustomers(res.customers || []);
      setReason(res.insufficientDataReason || null);
    } catch (err: any) {
      setError(err?.message || 'Failed to run RFM segmentation.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const filteredCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      const matchSeg = segmentFilter === 'All' || c.segment === segmentFilter;
      const matchSearch =
        !q ||
        String(c.externalCustomerId || '').toLowerCase().includes(q) ||
        String(c.segment || '').toLowerCase().includes(q);
      return matchSeg && matchSearch;
    });
  }, [customers, search, segmentFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, segmentFilter]);

  if (!activeBusiness) return null;
  const currency = activeBusiness.currency;
  const paged = filteredCustomers.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="RFM + K-Means++ Clustering"
        title="Customer Intelligence"
        subtitle="Segments real customer purchase records by Recency, Frequency, and Monetary value using standardized K-Means++ clustering."
        actions={
          <button type="button" onClick={load} className={secondaryBtnClass}>
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Recompute Clusters</span>
          </button>
        }
      />

      {error && <StatusBanner type="error">{error}</StatusBanner>}

      {loading ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className={`${surfaceCardClass} h-28 animate-pulse`} />
            ))}
          </div>
          <div className={`${surfaceCardClass} h-64 animate-pulse`} />
        </div>
      ) : reason ? (
        <div className={surfaceCardClass}>
          <EmptyState icon={Users} title="Insufficient Customer Data" description={reason} />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {segments.map((seg) => (
              <div key={seg.segment} className={`${surfaceCardClass} p-4`}>
                <div className="text-xs font-medium text-blue-600 dark:text-cyan-400 truncate">
                  {seg.segment}
                </div>
                <div className="mt-2 text-xl font-semibold font-mono-tabular text-slate-900 dark:text-slate-50">
                  {formatNumber(seg.customerCount)} customers
                </div>
                <div className="mt-1 text-xs text-slate-600 dark:text-slate-300 font-mono-tabular">
                  {formatCurrency(seg.revenueContribution, currency)} ({seg.revenueSharePct}%)
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                  Avg Freq: {seg.avgFrequency} · Recency: {seg.avgRecencyDays}d
                </div>
              </div>
            ))}
          </div>

          <div className={`${surfaceCardClass} p-5`}>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
              Revenue Contribution by Segment
            </h2>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={segments}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} />
                  <XAxis dataKey="segment" tick={{ fontSize: 11, fill: chart.tick }} stroke={chart.axis} />
                  <YAxis tick={{ fontSize: 11, fill: chart.tick }} stroke={chart.axis} />
                  <Tooltip
                    contentStyle={chart.tooltipStyle}
                    labelStyle={chart.tooltipLabelStyle}
                    itemStyle={chart.tooltipItemStyle}
                  />
                  <Bar
                    dataKey="revenueContribution"
                    name="Revenue"
                    fill={chart.electricBlue}
                    radius={[5, 5, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search customer ID..."
                className={`${inputControlClass} pl-9`}
              />
            </div>
            <select
              value={segmentFilter}
              onChange={(e) => setSegmentFilter(e.target.value)}
              className={`${inputControlClass} w-auto min-w-[180px]`}
              aria-label="Filter by segment"
            >
              <option value="All">All Segments</option>
              {segments.map((s) => (
                <option key={s.segment} value={s.segment}>
                  {s.segment}
                </option>
              ))}
            </select>
          </div>

          <div className={`${surfaceCardClass} overflow-hidden`}>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#11192b] text-xs font-medium text-slate-500 dark:text-slate-400">
                    <th className="py-3 px-4">Customer ID</th>
                    <th className="py-3 px-4">Assigned Segment</th>
                    <th className="py-3 px-4 text-right">Recency (Days)</th>
                    <th className="py-3 px-4 text-right">Purchase Frequency</th>
                    <th className="py-3 px-4 text-right">Monetary Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
                  {paged.map((c) => (
                    <tr key={c.customerId} className="hover:bg-slate-50 dark:hover:bg-[#131d33] transition-colors">
                      <td className="py-2.5 px-4 font-mono-tabular text-xs text-slate-900 dark:text-slate-100">
                        {c.externalCustomerId}
                      </td>
                      <td className="py-2.5 px-4 text-xs font-medium text-blue-600 dark:text-cyan-300">
                        {c.segment}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-tabular">{c.recencyDays}</td>
                      <td className="py-2.5 px-4 text-right font-mono-tabular">{c.frequency}</td>
                      <td className="py-2.5 px-4 text-right font-mono-tabular font-medium">
                        {formatCurrency(c.monetary, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={page}
              totalItems={filteredCustomers.length}
              pageSize={PAGE_SIZE}
              onPageChange={setPage}
            />
          </div>
        </>
      )}
    </div>
  );
};
