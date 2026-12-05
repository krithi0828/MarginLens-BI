import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Download,
  Eye,
  FileText,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { formatCurrency } from '../lib/format.ts';
import { useToast } from './ToastContext.tsx';
import {
  inputControlClass,
  primaryBtnClass,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
} from './ui/EnterprisePrimitives.tsx';

type ReportTypeOption = 'executive_summary' | 'detailed_business' | 'ai_insights';
type PeriodTypeOption = '7d' | '30d' | '90d' | 'custom';

interface SmartReportMeta {
  id: number;
  businessId: number;
  reportType: ReportTypeOption;
  periodType: PeriodTypeOption;
  periodStart: string;
  periodEnd: string;
  title: string;
  recipientEmail: string;
  reportSnapshot: any;
  pdfSha256: string;
  pageCount: number;
  createdAt: string;
}

interface SmartBusinessReportPanelProps {
  onClose?: () => void;
}

const REPORT_TYPES: Array<{ id: ReportTypeOption; label: string; description: string }> = [
  {
    id: 'executive_summary',
    label: 'Executive Summary',
    description: 'KPIs, revenue & profit trends, top SKUs, alerts, and key next steps.',
  },
  {
    id: 'detailed_business',
    label: 'Detailed Business Report',
    description: 'Full financial tables, ML forecast accuracy, pricing, inventory, segments & competitors.',
  },
  {
    id: 'ai_insights',
    label: 'AI Insights Report',
    description: 'Executive metrics plus AI-grounded strategic narrative, risks, and opportunities.',
  },
];

const PERIOD_OPTIONS: Array<{ id: PeriodTypeOption; label: string }> = [
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: '90d', label: 'Last 90 days' },
  { id: 'custom', label: 'Custom date range' },
];

export const SmartBusinessReportPanel: React.FC<SmartBusinessReportPanelProps> = ({ onClose }) => {
  const { activeBusiness, user, token, apiFetch } = useAuth();
  const { pushToast } = useToast();
  const [reportType, setReportType] = useState<ReportTypeOption>('executive_summary');
  const [periodType, setPeriodType] = useState<PeriodTypeOption>('30d');
  const [customStart, setCustomStart] = useState<string>(() => {
    const d = new Date(Date.now() - 30 * 86400000);
    return d.toISOString().slice(0, 10);
  });
  const [customEnd, setCustomEnd] = useState<string>(() => new Date().toISOString().slice(0, 10));

  const [history, setHistory] = useState<SmartReportMeta[]>([]);
  const [selectedReport, setSelectedReport] = useState<SmartReportMeta | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const previewUrlRef = useRef<string | null>(null);

  const revokePreviewUrl = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      revokePreviewUrl();
    };
  }, [revokePreviewUrl]);

  const loadHistory = useCallback(async () => {
    if (!activeBusiness) return;
    setLoadingHistory(true);
    try {
      const res = await apiFetch<{ reports: SmartReportMeta[] }>(
        `/api/reports/smart/history?businessId=${activeBusiness.id}`,
      );
      setHistory(res.reports || []);
      setSelectedReport((prev) => {
        if (!prev) return res.reports?.[0] || null;
        const refreshed = res.reports?.find((r) => r.id === prev.id);
        return refreshed || res.reports?.[0] || null;
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to load business report history.');
    } finally {
      setLoadingHistory(false);
    }
  }, [activeBusiness, apiFetch]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const loadPdfPreview = useCallback(
    async (reportId: number) => {
      if (!token) return;
      setPreviewLoading(true);
      try {
        const resp = await fetch(`/api/reports/smart/${reportId}/pdf`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok) {
          const errData = await resp.json().catch(() => ({}));
          throw new Error(errData.error || 'Failed to load PDF preview.');
        }
        const blob = await resp.blob();
        revokePreviewUrl();
        const url = URL.createObjectURL(blob);
        previewUrlRef.current = url;
        setPreviewUrl(url);
      } catch (err: any) {
        setError(err?.message || 'Unable to load PDF preview.');
        setPreviewUrl(null);
      } finally {
        setPreviewLoading(false);
      }
    },
    [revokePreviewUrl, token],
  );

  useEffect(() => {
    if (selectedReport?.id) {
      loadPdfPreview(selectedReport.id);
    } else {
      revokePreviewUrl();
      setPreviewUrl(null);
    }
  }, [selectedReport?.id, loadPdfPreview, revokePreviewUrl]);

  if (!activeBusiness) return null;

  const handleGenerate = async () => {
    setError(null);
    setNotice(null);

    if (periodType === 'custom') {
      if (!customStart || !customEnd) {
        setError('Please select both Start Date and End Date for custom reporting.');
        return;
      }
      if (customStart > customEnd) {
        setError('Start Date must be on or before End Date.');
        return;
      }
    }

    setGenerating(true);
    try {
      const res = await apiFetch<{ report: SmartReportMeta }>(
        '/api/reports/smart/generate',
        {
          method: 'POST',
          body: JSON.stringify({
            businessId: activeBusiness.id,
            reportType,
            periodType,
            ...(periodType === 'custom'
              ? { startDate: customStart, endDate: customEnd }
              : {}),
          }),
        },
      );
      setSelectedReport(res.report);
      setHistory((prev) => [res.report, ...prev.filter((r) => r.id !== res.report.id)]);
      const msg = `Generated ${res.report.title} (${res.report.pageCount} page PDF ready).`;
      setNotice(msg);
      pushToast({ variant: 'success', title: 'Report Generated', message: msg });
    } catch (err: any) {
      const msg = err?.message || 'Failed to generate business report.';
      setError(msg);
      pushToast({ variant: 'error', title: 'Report Failed', message: msg });
    } finally {
      setGenerating(false);
    }
  };

  const handleDownloadPdf = async (report: SmartReportMeta) => {
    if (!token) return;
    setError(null);
    try {
      const resp = await fetch(`/api/reports/smart/${report.id}/pdf?download=1`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to download PDF.');
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `marginlens_${report.reportType}_${report.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      pushToast({ variant: 'success', message: `Downloaded ${report.title} PDF.` });
    } catch (err: any) {
      const msg = err?.message || 'PDF download failed.';
      setError(msg);
      pushToast({ variant: 'error', message: msg });
    }
  };

  const snap = selectedReport?.reportSnapshot;

  return (
    <div className={`${surfaceCardClass} p-5 sm:p-6 space-y-5`}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-blue-600 dark:text-cyan-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
              Smart Business Report Studio (PDF &amp; Analytics)
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Generates verifiable multi-page PDFs strictly from PostgreSQL transactions and ML model outputs for{' '}
            <span className="font-medium text-slate-700 dark:text-slate-200">{activeBusiness.name}</span>.
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Business Report Studio"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#131d33]"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-6 space-y-2">
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Report Type
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {REPORT_TYPES.map((rt) => (
              <button
                key={rt.id}
                type="button"
                onClick={() => setReportType(rt.id)}
                className={`text-left p-3 rounded-lg border text-xs transition-all ${
                  reportType === rt.id
                    ? 'border-blue-600 dark:border-cyan-500/70 bg-blue-50/70 dark:bg-cyan-950/25 text-slate-900 dark:text-slate-100'
                    : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-[#131d33] text-slate-600 dark:text-slate-400'
                }`}
              >
                <div className="font-semibold text-slate-900 dark:text-slate-100">{rt.label}</div>
                <div className="mt-0.5 text-[11px] leading-snug line-clamp-2">{rt.description}</div>
              </button>
            ))}
          </div>
        </div>

        <div className="lg:col-span-6 space-y-2">
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Reporting Period
          </label>
          <div className="flex flex-wrap gap-2">
            {PERIOD_OPTIONS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPeriodType(p.id)}
                className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                  periodType === p.id
                    ? 'border-blue-600 dark:border-cyan-500/70 bg-blue-50/70 dark:bg-cyan-950/30 text-blue-700 dark:text-cyan-300'
                    : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-[#131d33]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {periodType === 'custom' && (
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Start Date</label>
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className={`${inputControlClass} py-1.5 text-xs`}
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">End Date</label>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className={`${inputControlClass} py-1.5 text-xs`}
                />
              </div>
            </div>
          )}

          <div className="pt-2 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleGenerate}
              disabled={generating}
              className={primaryBtnClass}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{generating ? 'Generating PDF...' : 'Generate Report PDF'}</span>
            </button>
          </div>
        </div>
      </div>

      {error && <StatusBanner type="error">{error}</StatusBanner>}
      {notice && <StatusBanner type="success">{notice}</StatusBanner>}

      {/* Selected Report Preview & Actions */}
      {selectedReport && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 dark:bg-[#11192b] border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {selectedReport.title}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 font-mono-tabular">
                {selectedReport.pageCount} page(s) · Generated{' '}
                {new Date(selectedReport.createdAt).toLocaleString()} · Revenue:{' '}
                {snap?.financials?.totalRevenue !== null && snap?.financials?.totalRevenue !== undefined
                  ? formatCurrency(snap.financials.totalRevenue, activeBusiness.currency)
                  : 'Data unavailable'}{' '}
                · Net Profit:{' '}
                {snap?.financials?.netProfit !== null && snap?.financials?.netProfit !== undefined
                  ? formatCurrency(snap.financials.netProfit, activeBusiness.currency)
                  : 'Data unavailable'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleDownloadPdf(selectedReport)}
                className={secondaryBtnClass}
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download PDF</span>
              </button>
            </div>
          </div>

          <div className="p-4 bg-slate-50 dark:bg-[#070b14] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#11192b] p-3 rounded-lg border border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-blue-600 dark:text-cyan-400" />
                <div>
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Interactive Report Document Viewer
                  </span>
                  <p className="text-[11px] text-slate-500 font-mono">
                    SHA-256 Provenance: {selectedReport.pdfSha256?.slice(0, 16)}...
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {previewUrl && (
                  <a
                    href={previewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={secondaryBtnClass}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Open PDF in New Tab</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => handleDownloadPdf(selectedReport)}
                  className={secondaryBtnClass}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download PDF</span>
                </button>
              </div>
            </div>

            {previewLoading ? (
              <div className="h-[280px] flex items-center justify-center text-xs text-slate-500">
                Loading report data...
              </div>
            ) : snap ? (
              <div className="space-y-4 bg-white dark:bg-[#0d1424] p-4 rounded-xl border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 bg-slate-50 dark:bg-[#131d33] rounded-lg">
                  <div>
                    <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Total Revenue</span>
                    <span className="text-sm font-bold text-slate-900 dark:text-slate-100 font-mono-tabular">
                      {snap.financials?.totalRevenue !== null && snap.financials?.totalRevenue !== undefined
                        ? formatCurrency(snap.financials.totalRevenue, activeBusiness.currency)
                        : 'Data unavailable'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Net Profit</span>
                    <span className="text-sm font-bold text-emerald-600 dark:text-emerald-400 font-mono-tabular">
                      {snap.financials?.netProfit !== null && snap.financials?.netProfit !== undefined
                        ? formatCurrency(snap.financials.netProfit, activeBusiness.currency)
                        : 'Data unavailable'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Gross Margin</span>
                    <span className="text-sm font-bold text-slate-900 dark:text-slate-100 font-mono-tabular">
                      {snap.financials?.profitMarginPercent !== null && snap.financials?.profitMarginPercent !== undefined
                        ? `${snap.financials.profitMarginPercent.toFixed(1)}%`
                        : 'Data unavailable'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Report Pages</span>
                    <span className="text-sm font-bold text-slate-900 dark:text-slate-100 font-mono-tabular">
                      {selectedReport.pageCount} Page(s) Verified
                    </span>
                  </div>
                </div>

                {snap.topProducts && snap.topProducts.length > 0 && (
                  <div>
                    <h4 className="font-semibold text-slate-900 dark:text-slate-100 mb-2">Top Performing SKUs</h4>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-400">
                            <th className="py-1.5 px-2">Product</th>
                            <th className="py-1.5 px-2">Units</th>
                            <th className="py-1.5 px-2">Revenue</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {snap.topProducts.slice(0, 5).map((p: any, idx: number) => (
                            <tr key={idx}>
                              <td className="py-1.5 px-2 font-medium text-slate-900 dark:text-slate-100">{p.name || p.sku}</td>
                              <td className="py-1.5 px-2 font-mono-tabular">{p.unitsSold ?? p.quantity ?? 'N/A'}</td>
                              <td className="py-1.5 px-2 font-mono-tabular">{p.revenue !== undefined ? formatCurrency(p.revenue, activeBusiness.currency) : 'N/A'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {snap.strategicNarrative && (
                  <div className="p-3 bg-blue-50/50 dark:bg-cyan-950/20 border border-blue-200 dark:border-cyan-900/50 rounded-lg space-y-1">
                    <span className="font-semibold text-blue-900 dark:text-cyan-300">AI Strategic Narrative</span>
                    <p className="text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">{snap.strategicNarrative}</p>
                  </div>
                )}

                {snap.actionableRecommendations && snap.actionableRecommendations.length > 0 && (
                  <div>
                    <h4 className="font-semibold text-slate-900 dark:text-slate-100 mb-1">Actionable Recommendations</h4>
                    <ul className="list-disc list-inside space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                      {snap.actionableRecommendations.map((rec: string, i: number) => (
                        <li key={i}>{rec}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <div className="h-40 flex items-center justify-center text-xs text-slate-500">
                Preview data unavailable—use Download PDF or Open in New Tab.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Report History */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Generated Report History
          </h3>
          {loadingHistory && <span className="text-[11px] text-slate-400">Refreshing...</span>}
        </div>
        {history.length === 0 ? (
          <p className="text-xs text-slate-500 py-3">
            No smart business reports generated for this workspace yet.
          </p>
        ) : (
          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#11192b] text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3 font-medium">Report</th>
                  <th className="py-2.5 px-3 font-medium">Period</th>
                  <th className="py-2.5 px-3 font-medium">Generated</th>
                  <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {history.map((item) => (
                  <tr
                    key={item.id}
                    className={`hover:bg-slate-50 dark:hover:bg-[#131d33] transition-colors ${
                      selectedReport?.id === item.id ? 'bg-blue-50/40 dark:bg-cyan-950/20' : ''
                    }`}
                  >
                    <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">
                      {item.title}
                    </td>
                    <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400 font-mono-tabular whitespace-nowrap">
                      {String(item.periodStart).slice(0, 10)} to {String(item.periodEnd).slice(0, 10)}
                    </td>
                    <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {new Date(item.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedReport(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-[#162138] text-[11px]"
                        >
                          <Eye className="w-3 h-3" />
                          Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadPdf(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-[#162138] text-[11px]"
                        >
                          <Download className="w-3.5 h-3.5" />
                          PDF
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
