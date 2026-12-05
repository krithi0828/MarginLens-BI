import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Database, FileSpreadsheet, ShieldAlert, Trash2, Upload, X } from 'lucide-react';
import { useToast } from '../components/ToastContext.tsx';
import {
  ConfirmModal,
  EmptyState,
  PageHeader,
  primaryBtnClass,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';

const ACCEPTED_EXTENSIONS = ['csv', 'xlsx', 'xls'];
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const CANONICAL_LABELS: Record<string, { label: string; required?: boolean }> = {
  product_id: { label: 'Product ID / SKU', required: true },
  product_name: { label: 'Product Name / Description', required: true },
  category: { label: 'Category' },
  transaction_date: { label: 'Transaction Date', required: true },
  unit_price: { label: 'Selling Price' },
  quantity: { label: 'Quantity Sold' },
  total_revenue: { label: 'Total Revenue / Purchase Amount' },
  customer_id: { label: 'Customer ID' },
  invoice_no: { label: 'Invoice / Order ID' },
  country: { label: 'Country / Region' },
  cost: { label: 'Unit Procurement Cost' },
  inventory: { label: 'Inventory Level' },
  lead_time: { label: 'Lead Time (Days)' },
  promotion: { label: 'Promotion / Discount' },
  channel: { label: 'Sales Channel' },
};

export const DatasetManagementPage: React.FC = () => {
  const { activeBusiness, apiFetch, token } = useAuth();
  const { pushToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const hasPendingRef = useRef(false);
  const [datasets, setDatasets] = useState<any[]>([]);
  const [stagedUploads, setStagedUploads] = useState<any[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadStageLabel, setUploadStageLabel] = useState<string | null>(null);
  const [pendingUpload, setPendingUpload] = useState<any>(null);
  const [mapping, setMapping] = useState<Record<string, string | null>>({});
  const [validationResult, setValidationResult] = useState<any>(null);
  const [discardTargetId, setDiscardTargetId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  hasPendingRef.current = Boolean(pendingUpload);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    try {
      const [dsRes, stagedRes] = await Promise.all([
        apiFetch(`/api/datasets?businessId=${activeBusiness.id}`),
        apiFetch(`/api/datasets/staged?businessId=${activeBusiness.id}`),
      ]);
      setDatasets(dsRes.datasets || []);
      const stagedList = stagedRes.staged || [];
      setStagedUploads(stagedList);

      // Automatically resume latest un-ingested staged upload across reloads/restarts
      if (stagedList.length > 0 && !hasPendingRef.current) {
        const latest = stagedList[0];
        setPendingUpload({
          uploadId: latest.uploadId,
          uploadStatus: latest.status,
          expiresAt: latest.expiresAt,
          dataset: {
            id: latest.datasetId,
            uploadId: latest.uploadId,
            fileName: latest.fileName,
            fileFormat: latest.fileFormat,
            rowCount: latest.totalRows,
          },
          detectedColumns: latest.detectedColumns || [],
          suggestedMapping: latest.columnMapping || {},
        });
        setMapping(latest.columnMapping || {});
        if (latest.qualityReport && Object.keys(latest.qualityReport).length > 0) {
          setValidationResult({
            compatibilityStatus: latest.compatibilityStatus,
            supportedFeatures: latest.supportedFeatures || [],
            limitations: latest.qualityReport.missingInformation || [],
            qualityReport: latest.qualityReport,
          });
        }
      }
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load datasets.' });
    }
  }, [activeBusiness, apiFetch]);

  useEffect(() => {
    setSelectedFile(null);
    setUploadProgress(null);
    setUploadStageLabel(null);
    setPendingUpload(null);
    setValidationResult(null);
    setMessage(null);
    load();
  }, [activeBusiness?.id, load]);

  if (!activeBusiness) return null;

  const handleTriggerFilePicker = () => {
    if (busy) return;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    e.target.value = '';
    if (!file) return;

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (!ACCEPTED_EXTENSIONS.includes(ext)) {
      const errMsg = `Unsupported file "${file.name}". Please select a .csv, .xlsx, or .xls file.`;
      setSelectedFile(null);
      setMessage({ type: 'error', text: errMsg });
      pushToast({ variant: 'error', message: errMsg });
      return;
    }

    if (file.size === 0) {
      const errMsg = `Selected file "${file.name}" is empty (0 bytes).`;
      setSelectedFile(null);
      setMessage({ type: 'error', text: errMsg });
      pushToast({ variant: 'error', message: errMsg });
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      const errMsg = `Selected file "${file.name}" (${formatFileSize(file.size)}) exceeds the 15 MB upload limit.`;
      setSelectedFile(null);
      setMessage({ type: 'error', text: errMsg });
      pushToast({ variant: 'error', message: errMsg });
      return;
    }

    setSelectedFile(file);
    setUploadProgress(null);
    setUploadStageLabel(null);
    setMessage(null);
  };

  const handleClearSelectedFile = () => {
    if (busy) return;
    setSelectedFile(null);
    setUploadProgress(null);
    setUploadStageLabel(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const uploadFormDataWithProgress = (fd: FormData, fileName: string): Promise<any> => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/datasets/upload', true);
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          const pct = Math.min(99, Math.round((evt.loaded / evt.total) * 100));
          setUploadProgress(pct);
          setUploadStageLabel(`Uploading ${fileName}… ${pct}%`);
        } else {
          setUploadStageLabel(`Uploading ${fileName}…`);
        }
      };

      xhr.upload.onload = () => {
        setUploadProgress(100);
        setUploadStageLabel('Parsing columns & running quality inspection…');
      };

      xhr.onload = () => {
        let parsed: any = {};
        try {
          parsed = xhr.responseText ? JSON.parse(xhr.responseText) : {};
        } catch {
          parsed = {};
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(parsed);
        } else {
          reject(new Error(parsed?.error || `Upload failed with status ${xhr.status}.`));
        }
      };

      xhr.onerror = () => {
        reject(new Error('Network error while uploading dataset. Please check your connection and try again.'));
      };

      xhr.onabort = () => {
        reject(new Error('Dataset upload was aborted.'));
      };

      xhr.send(fd);
    });
  };

  const handleUploadDataset = async () => {
    if (!selectedFile) {
      setMessage({ type: 'error', text: 'Please select a CSV, XLSX, or XLS file before uploading.' });
      return;
    }

    const fileToUpload = selectedFile;
    setBusy(true);
    setMessage(null);
    setValidationResult(null);
    setUploadProgress(0);
    setUploadStageLabel(`Preparing ${fileToUpload.name}…`);

    try {
      const fd = new FormData();
      fd.append('businessId', String(activeBusiness.id));
      fd.append('name', fileToUpload.name);
      fd.append('file', fileToUpload, fileToUpload.name);

      const res = await uploadFormDataWithProgress(fd, fileToUpload.name);
      hasPendingRef.current = true;
      setPendingUpload(res);
      setMapping(res.suggestedMapping || {});
      setValidationResult({
        compatibilityStatus: res.compatibilityStatus,
        supportedFeatures: res.supportedFeatures || [],
        limitations: res.limitations || [],
        qualityReport: res.qualityReport,
      });
      setSelectedFile(null);
      const msg = `Staged "${fileToUpload.name}" (Upload ID: ${res.uploadId.slice(0, 8)}…, ${res.dataset.rowCount} rows). Inspect the Data-Quality Report and confirm mapping to ingest.`;
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', title: 'Dataset Staged', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Dataset upload failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
      setUploadProgress(null);
      setUploadStageLabel(null);
    }
  };

  const handleValidate = async () => {
    if (!pendingUpload) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch('/api/datasets/validate', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          uploadId: pendingUpload.uploadId || pendingUpload.dataset?.uploadId,
          datasetId: pendingUpload.dataset.id,
          columnMapping: mapping,
        }),
      });
      setValidationResult(res);
      setPendingUpload((prev: any) =>
        prev ? { ...prev, uploadStatus: res.uploadStatus || 'validated' } : prev,
      );
      pushToast({ variant: 'info', message: 'Data-quality audit refreshed.' });
    } catch (err: any) {
      const msg = err?.message || 'Validation failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmIngest = async () => {
    if (!pendingUpload) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch('/api/datasets/map-columns', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          uploadId: pendingUpload.uploadId || pendingUpload.dataset?.uploadId,
          datasetId: pendingUpload.dataset.id,
          columnMapping: mapping,
        }),
      });
      const msg = `Ingested ${res.ingestStats.salesInserted} transactions across ${res.ingestStats.productsProcessed} products (${res.compatibilityStatus}).`;
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', title: 'Dataset Ingested', message: msg });
      setPendingUpload(null);
      setValidationResult(null);
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Ingestion failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleDiscardStaged = async (uploadId: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await apiFetch(`/api/datasets/staged/${uploadId}`, { method: 'DELETE' });
      if (pendingUpload?.uploadId === uploadId) {
        setPendingUpload(null);
        setValidationResult(null);
      }
      setDiscardTargetId(null);
      setMessage({ type: 'success', text: 'Staged upload discarded.' });
      pushToast({ variant: 'info', message: 'Staged upload discarded.' });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Failed to discard staged upload.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleLoadUci = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch('/api/datasets/load-uci', {
        method: 'POST',
        body: JSON.stringify({ businessId: activeBusiness.id }),
      });
      const msg = `Loaded UCI Online Retail II (${res.ingestStats.salesInserted} invoices across ${res.ingestStats.productsProcessed} StockCodes). Note: UCI does not contain unit costs or inventory.`;
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', title: 'Benchmark Loaded', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Failed to load UCI dataset.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const qr = validationResult?.qualityReport;

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Data Ingestion & Quality"
        title="Universal Dataset Acquisition & Adaptation"
        subtitle="Upload unseen CSV, XLSX, or XLS datasets from any industry, map columns, and audit data quality before ingestion."
        actions={
          <>
            <button type="button" disabled={busy} onClick={handleLoadUci} className={secondaryBtnClass}>
              <Database className="w-3.5 h-3.5" />
              <span>Load UCI Online Retail II Benchmark</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              aria-label="Select dataset file (.csv, .xlsx, .xls)"
              accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              className="sr-only"
              onChange={handleFileSelect}
            />
            <button
              type="button"
              disabled={busy}
              onClick={handleTriggerFilePicker}
              className={primaryBtnClass}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Upload CSV / XLSX / XLS</span>
            </button>
          </>
        }
      />

      {selectedFile && (
        <div className={`${surfaceCardClass} p-4 sm:p-5 space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-blue-50 dark:bg-cyan-950/40 border border-blue-200/80 dark:border-cyan-800/60 flex items-center justify-center shrink-0">
                <FileSpreadsheet className="w-4 h-4 text-blue-600 dark:text-cyan-400" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {selectedFile.name}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                  {formatFileSize(selectedFile.size)} ·{' '}
                  {(selectedFile.name.split('.').pop() || 'file').toUpperCase()} · Ready to upload
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={busy}
                onClick={handleClearSelectedFile}
                className={secondaryBtnClass}
              >
                <X className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleUploadDataset}
                className={primaryBtnClass}
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{busy ? 'Uploading...' : 'Upload Dataset'}</span>
              </button>
            </div>
          </div>

          {uploadProgress !== null && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                <span>{uploadStageLabel || 'Uploading dataset…'}</span>
                <span className="font-mono-tabular font-medium">{uploadProgress}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-blue-600 to-cyan-500 transition-all duration-150"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {message && <StatusBanner type={message.type}>{message.text}</StatusBanner>}

      {stagedUploads.length > 1 && (
        <div className={`${surfaceCardClass} p-4 space-y-2`}>
          <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Pending Persistent Staged Uploads ({stagedUploads.length})
          </div>
          <div className="flex flex-wrap gap-2">
            {stagedUploads.map((s) => (
              <button
                key={s.uploadId}
                type="button"
                onClick={() => {
                  setPendingUpload({
                    uploadId: s.uploadId,
                    uploadStatus: s.status,
                    expiresAt: s.expiresAt,
                    dataset: {
                      id: s.datasetId,
                      uploadId: s.uploadId,
                      fileName: s.fileName,
                      fileFormat: s.fileFormat,
                      rowCount: s.totalRows,
                    },
                    detectedColumns: s.detectedColumns || [],
                    suggestedMapping: s.columnMapping || {},
                  });
                  setMapping(s.columnMapping || {});
                  setValidationResult({
                    compatibilityStatus: s.compatibilityStatus,
                    supportedFeatures: s.supportedFeatures || [],
                    limitations: s.qualityReport?.missingInformation || [],
                    qualityReport: s.qualityReport,
                  });
                }}
                className={`px-3 py-1.5 text-xs border rounded-lg transition-colors ${
                  pendingUpload?.uploadId === s.uploadId
                    ? 'border-blue-600 dark:border-cyan-500/70 bg-blue-50/60 dark:bg-cyan-950/30 text-blue-700 dark:text-cyan-300'
                    : 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-[#131d33]'
                }`}
              >
                {s.fileName} ({s.status})
              </button>
            ))}
          </div>
        </div>
      )}

      {pendingUpload && (
        <div className={`${surfaceCardClass} p-5 sm:p-6 space-y-6`}>
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                Column Mapping &amp; Quality Inspection: {pendingUpload.dataset.fileName}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Status: {pendingUpload.uploadStatus || 'staged'} · Format:{' '}
                {pendingUpload.dataset.fileFormat.toUpperCase()} · Original Records:{' '}
                <span className="font-mono-tabular">{pendingUpload.dataset.rowCount}</span> · Detected
                Columns: <span className="font-mono-tabular">{pendingUpload.detectedColumns.length}</span>
                {pendingUpload.expiresAt &&
                  ` · Expires: ${new Date(pendingUpload.expiresAt).toLocaleString()}`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {pendingUpload.uploadId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setDiscardTargetId(pendingUpload.uploadId)}
                  className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium border border-rose-200 dark:border-rose-900/70 text-rose-700 dark:text-rose-300 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Discard</span>
                </button>
              )}
              <button type="button" disabled={busy} onClick={handleValidate} className={secondaryBtnClass}>
                Re-Run Data-Quality Audit
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmIngest}
                className={primaryBtnClass}
              >
                Confirm Mapping &amp; Ingest
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {Object.entries(CANONICAL_LABELS).map(([field, meta]) => (
              <div key={field}>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {meta.label} {meta.required && <span className="text-rose-500">*</span>}
                </label>
                <select
                  value={mapping[field] || ''}
                  onChange={(e) =>
                    setMapping((prev) => ({
                      ...prev,
                      [field]: e.target.value || null,
                    }))
                  }
                  className={`${inputControlClass} text-xs`}
                >
                  <option value="">-- Not mapped --</option>
                  {pendingUpload.detectedColumns.map((col: any) => (
                    <option key={col.name} value={col.name}>
                      {col.name} ({col.inferredType})
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          {validationResult && qr && (
            <div className="border-t border-slate-200 dark:border-slate-800 pt-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {validationResult.compatibilityStatus === 'incompatible' ? (
                    <ShieldAlert className="w-4 h-4 text-rose-500" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                  )}
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Compatibility: {validationResult.compatibilityStatus.replace(/_/g, ' ')}
                  </span>
                </div>
                <span className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
                  Original: {qr.originalRecordCount ?? qr.totalRows} · Valid:{' '}
                  {qr.validRecordCount ?? qr.validRows} · Invalid: {qr.invalidRecordCount ?? 0} ·
                  Duplicates: {qr.duplicateCount ?? qr.duplicateRowsCount} · Missing Cells:{' '}
                  {qr.missingValueCount ?? 0}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="space-y-3">
                  <div>
                    <h3 className="font-semibold text-slate-800 dark:text-slate-200 mb-1">
                      Available Analytical Modules
                    </h3>
                    <ul className="list-disc pl-5 space-y-1 text-slate-600 dark:text-slate-400">
                      {(qr.availableAnalyticalModules || validationResult.supportedFeatures || []).map(
                        (f: string) => (
                          <li key={f}>{f.replace(/_/g, ' ')}</li>
                        ),
                      )}
                    </ul>
                  </div>

                  <div>
                    <h3 className="font-semibold text-slate-800 dark:text-slate-200 mb-1">
                      Detected Column Types &amp; Mapping Summary
                    </h3>
                    <div className="text-slate-600 dark:text-slate-400 space-y-1">
                      <div>
                        <strong>Mapped:</strong>{' '}
                        {Object.entries(qr.mappedColumns || {})
                          .map(([k, v]) => `${k} <- ${v}`)
                          .join(' · ') || 'None'}
                      </div>
                      <div>
                        <strong>Unmapped Columns:</strong>{' '}
                        {Array.isArray(qr.unmappedColumns) && qr.unmappedColumns.length > 0
                          ? qr.unmappedColumns.join(', ')
                          : 'None'}
                      </div>
                      {Array.isArray(qr.detectedColumnTypes) && (
                        <div>
                          <strong>Column Types:</strong>{' '}
                          {qr.detectedColumnTypes
                            .map((c: any) => `${c.name} [${c.inferredType}, missing=${c.missingCount}]`)
                            .join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <h3 className="font-semibold text-slate-800 dark:text-slate-200 mb-1">
                    Missing Information &amp; Data-Quality Notes
                  </h3>
                  <ul className="list-disc pl-5 space-y-1 text-amber-700 dark:text-amber-300">
                    {[
                      ...(qr.missingInformation || validationResult.limitations || []),
                      ...(qr.issues || []),
                    ].map((l: string, idx: number) => (
                      <li key={idx}>{l}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <div className={`${surfaceCardClass} overflow-hidden`}>
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Ingested Datasets &amp; Provenance Ledger
          </h2>
          <span className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
            {datasets.length} dataset(s)
          </span>
        </div>
        {datasets.length === 0 ? (
          <EmptyState
            icon={FileSpreadsheet}
            title="No Datasets Uploaded Yet"
            description="Upload your business CSV/XLSX/XLS file or load the UCI Online Retail II benchmark."
          />
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {datasets.map((ds) => (
              <div key={ds.id} className="p-5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {ds.name}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Origin: {ds.sourceType.replace(/_/g, ' ')} · Status:{' '}
                      {ds.ingestionStatus || 'ingested'} · Format: {ds.fileFormat.toUpperCase()} ·
                      Valid Rows:{' '}
                      <span className="font-mono-tabular">
                        {ds.validRowCount}/{ds.rowCount}
                      </span>{' '}
                      · Compatibility: {ds.compatibilityStatus.replace(/_/g, ' ')}
                    </p>
                  </div>
                  <span className="text-xs font-mono-tabular text-slate-400">
                    {new Date(ds.createdAt).toLocaleString()}
                  </span>
                </div>
                {ds.attribution && (
                  <p className="text-xs text-slate-600 dark:text-slate-400">{ds.attribution}</p>
                )}
                {Array.isArray(ds.supportedFeatures) && ds.supportedFeatures.length > 0 && (
                  <p className="text-xs text-emerald-600 dark:text-emerald-400">
                    Supported:{' '}
                    {ds.supportedFeatures.map((s: string) => s.replace(/_/g, ' ')).join(' · ')}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(discardTargetId)}
        title="Discard Staged Upload"
        danger
        busy={busy}
        confirmLabel="Discard Upload"
        onCancel={() => setDiscardTargetId(null)}
        onConfirm={() => discardTargetId && handleDiscardStaged(discardTargetId)}
        description="Are you sure you want to permanently remove this staged upload and its column mapping?"
      />
    </div>
  );
};
