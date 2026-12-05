import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText, Search } from 'lucide-react';
import { useToast } from '../components/ToastContext.tsx';
import { SmartBusinessReportPanel } from '../components/SmartBusinessReportPanel.tsx';
import {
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
import { exportReportToPdf, exportRowsToCsv, exportRowsToExcel } from '../lib/format.ts';

const REPORT_TYPES = [
  { id: 'daily', label: 'Daily Sales Report' },
  { id: 'weekly', label: 'Weekly Performance Report' },
  { id: 'monthly', label: 'Monthly Business Report' },
  { id: 'profitability', label: 'Product Profitability Report' },
  { id: 'pricing', label: 'Pricing Optimization Report' },
  { id: 'forecasting', label: 'Demand Forecasting Report' },
  { id: 'customers', label: 'Customer Segmentation Report' },
  { id: 'inventory', label: 'Inventory & Reorder Report' },
];

const PAGE_SIZE = 15;

export const ReportsPage: React.FC = () => {
  const { activeBusiness, apiFetch } = useAuth();
  const { pushToast } = useToast();
  const [activeTab, setActiveTab] = useState<'smart' | 'exports'>('smart');
  const [reportType, setReportType] = useState('profitability');
  const [report, setReport] = useState<any>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!activeBusiness || activeTab !== 'exports') return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(
        `/api/reports?businessId=${activeBusiness.id}&type=${reportType}`,
      );
      setReport(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to generate report.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, apiFetch, reportType, activeTab]);

  useEffect(() => {
    if (activeTab === 'exports') {
      load();
    }
  }, [load, activeTab]);

  const rows: Array<Record<string, unknown>> = report?.rows || [];
  const columns = useMemo(
    () =>
      rows.length > 0
        ? Object.keys(rows[0]).filter((k) => typeof rows[0][k] !== 'object' || rows[0][k] === null)
        : [],
    [rows],
  );

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      columns.some((c) => String(r[c] ?? '').toLowerCase().includes(q)),
    );
  }, [rows, columns, search]);

  useEffect(() => {
    setPage(1);
  }, [search, reportType]);

  if (!activeBusiness) return null;

  const pagedRows = filteredRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const handleExportCsv = () => {
    if (!rows.length) return;
    const flat = rows.map((r) => {
      const out: Record<string, unknown> = {
        reportGeneratedAt: report.generatedAt,
        businessName: report.businessName,
      };
      for (const c of columns) out[c] = r[c];
      return out;
    });
    exportRowsToCsv(`${activeBusiness.name}_${reportType}_report`, flat);
    pushToast({ variant: 'success', message: 'CSV report exported.' });
  };

  const handleExportExcel = () => {
    if (!rows.length) return;
    const flat = rows.map((r) => {
      const out: Record<string, unknown> = {
        reportGeneratedAt: report.generatedAt,
        businessName: report.businessName,
      };
      for (const c of columns) out[c] = r[c];
      return out;
    });
    exportRowsToExcel(`${activeBusiness.name}_${reportType}_report`, reportType, flat);
    pushToast({ variant: 'success', message: 'Excel (.xlsx) report exported.' });
  };

  const handleExportPdf = () => {
    if (!rows.length) return;
    exportReportToPdf({
      filename: `${activeBusiness.name}_${reportType}_report`,
      title: report.reportType,
      businessName: report.businessName,
      generatedAt: report.generatedAt,
      dataSources: report.dataSources || [],
      columns: columns.slice(0, 8),
      rows: rows.map((r) =>
        columns.slice(0, 8).map((c) => (r[c] === null || r[c] === undefined ? 'N/A' : String(r[c]))),
      ),
    });
    pushToast({ variant: 'success', message: 'PDF report exported.' });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Business Reports & Delivery"
        title="Reports & Email Delivery Hub"
        subtitle="Generate executive, detailed, or AI insights business reports with live PDF preview, instant downloads, and secure SMTP email delivery."
        actions={
          <div className="flex items-center gap-2 p-1 bg-slate-100 dark:bg-[#0d1424] border border-slate-200 dark:border-slate-800 rounded-xl">
            <button
              type="button"
              onClick={() => setActiveTab('smart')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 ${
                activeTab === 'smart'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Smart Business Reports &amp; Email</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('exports')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 ${
                activeTab === 'exports'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Standard Data Exports</span>
            </button>
          </div>
        }
      />

      {activeTab === 'smart' ? (
        <SmartBusinessReportPanel />
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5 p-1 bg-slate-100 dark:bg-[#0d1424] border border-slate-200/80 dark:border-slate-800 rounded-xl">
              {REPORT_TYPES.map((rt) => (
                <button
                  key={rt.id}
                  type="button"
                  onClick={() => setReportType(rt.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                    reportType === rt.id
                      ? 'bg-gradient-to-r from-blue-600 to-cyan-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {rt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={rows.length === 0}
                onClick={handleExportCsv}
                className={secondaryBtnClass}
              >
                <Download className="w-3.5 h-3.5" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                disabled={rows.length === 0}
                onClick={handleExportExcel}
                className={secondaryBtnClass}
              >
                <Download className="w-3.5 h-3.5" />
                <span>Excel</span>
              </button>
              <button
                type="button"
                disabled={rows.length === 0}
                onClick={handleExportPdf}
                className={primaryBtnClass}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Export PDF</span>
              </button>
            </div>
          </div>

          {error && <StatusBanner type="error">{error}</StatusBanner>}

          {rows.length > 0 && (
            <div className="relative max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter report rows..."
                className={`${inputControlClass} pl-9`}
              />
            </div>
          )}

          {report && (
            <div className={`${surfaceCardClass} overflow-hidden`}>
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap justify-between gap-2 text-xs">
                <div>
                  <span className="font-semibold text-sm text-slate-900 dark:text-slate-50">
                    {report.reportType}
                  </span>
                  <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                    Sources:{' '}
                    {report.dataSources?.length > 0
                      ? report.dataSources.join(' · ')
                      : 'Direct business records'}
                  </p>
                </div>
                <span className="text-slate-400 font-mono-tabular">
                  Generated: {new Date(report.generatedAt).toLocaleString()}
                </span>
              </div>

              <div className="overflow-x-auto">
                {loading ? (
                  <table className="w-full text-left border-collapse">
                    <tbody>
                      <TableSkeleton rows={6} cols={6} />
                    </tbody>
                  </table>
                ) : filteredRows.length === 0 ? (
                  <EmptyState
                    icon={FileSpreadsheet}
                    title="No Matching Report Rows"
                    description="No records available for this report view yet."
                  />
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#11192b] text-xs font-medium text-slate-500 dark:text-slate-400">
                        {columns.slice(0, 8).map((c) => (
                          <th key={c} className="py-3 px-4 whitespace-nowrap">
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                      {pagedRows.map((r, idx) => (
                        <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-[#131d33] transition-colors">
                          {columns.slice(0, 8).map((c) => (
                            <td key={c} className="py-2.5 px-4 font-mono-tabular whitespace-nowrap">
                              {r[c] === null || r[c] === undefined ? 'N/A' : String(r[c])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <PaginationBar
                page={page}
                totalItems={filteredRows.length}
                pageSize={PAGE_SIZE}
                onPageChange={setPage}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};
