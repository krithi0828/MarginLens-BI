import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, CheckCircle2, RefreshCw } from 'lucide-react';
import { useToast } from '../components/ToastContext.tsx';
import {
  EmptyState,
  InfoTooltip,
  PageHeader,
  primaryBtnClass,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
  TableSkeleton,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';

export const ModelMonitoringPage: React.FC = () => {
  const { activeBusiness, apiFetch } = useAuth();
  const { pushToast } = useToast();
  const [statusData, setStatusData] = useState<any>(null);
  const [evals, setEvals] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'candidate'>('all');
  const [retrainAlgo, setRetrainAlgo] = useState('gradient_boosting');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    setLoading(true);
    try {
      const [sRes, eRes] = await Promise.all([
        apiFetch(`/api/models/status?businessId=${activeBusiness.id}`),
        apiFetch(`/api/models/evaluation?businessId=${activeBusiness.id}`),
      ]);
      setStatusData(sRes);
      setEvals(eRes.evaluations || []);
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to load model registry.' });
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, apiFetch]);

  useEffect(() => {
    load();
  }, [load]);

  const filteredEvals = useMemo(() => {
    if (statusFilter === 'active') return evals.filter((m) => m.isActive);
    if (statusFilter === 'candidate') return evals.filter((m) => !m.isActive);
    return evals;
  }, [evals, statusFilter]);

  if (!activeBusiness) return null;

  const handleRetrain = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch('/api/models/train', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          algorithm: retrainAlgo,
          forceActivate: false,
        }),
      });
      const msg = res.activated
        ? `Candidate ${res.model.modelName} passed baseline & active validation criteria and was promoted to Active.`
        : `Candidate ${res.model.modelName} trained (MAE ${res.evaluation.mae}) and saved for review; existing active model retained.`;
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', title: 'Candidate Trained', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Retraining failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleActivate = async (id: number) => {
    setBusy(true);
    try {
      await apiFetch(`/api/models/${id}/activate`, { method: 'POST' });
      const msg = `Model version #${id} promoted to Active.`;
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Activation failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleEvaluate = async (id: number) => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch(`/api/models/${id}/evaluate`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const msg = `Evaluated ${res.modelName} [${res.modelLabel}] on ${res.evaluatedRows} rows (${res.evaluationScope}): MAE ${res.metrics.mae}, RMSE ${res.metrics.rmse}, WAPE ${res.metrics.wape}%, R² ${res.metrics.r2}.`;
      setMessage({ type: 'success', text: msg });
      pushToast({ variant: 'success', title: 'Evaluation Complete', message: msg });
    } catch (err: any) {
      const msg = err?.message || 'Model evaluation failed.';
      setMessage({ type: 'error', text: msg });
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const mlService = statusData?.mlService;

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="ML Governance & Drift"
        title="Model Monitoring, Drift & Registry"
        subtitle="Track candidate vs active models, chronological validation metrics, Seasonal Naive comparisons, and demand drift scores."
        actions={
          <>
            <select
              value={retrainAlgo}
              onChange={(e) => setRetrainAlgo(e.target.value)}
              className={`${inputControlClass} w-auto text-xs`}
              aria-label="Select candidate algorithm"
            >
              <option value="gradient_boosting">Gradient Boosting Candidate</option>
              <option value="random_forest">Random Forest Candidate</option>
              <option value="time_series_regression">Ridge Regression Candidate</option>
              <option value="seasonal_naive">Seasonal Naive Baseline</option>
              <option value="xgboost">XGBoost (Python ML Service / GBDT Fallback)</option>
            </select>
            <button type="button" disabled={busy} onClick={handleRetrain} className={primaryBtnClass}>
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{busy ? 'Training...' : 'Train & Validate Candidate'}</span>
            </button>
          </>
        }
      />

      {message && <StatusBanner type={message.type}>{message.text}</StatusBanner>}

      {mlService && (
        <div className={`${surfaceCardClass} p-5 flex flex-wrap items-center justify-between gap-4`}>
          <div className="flex items-start gap-3">
            <Activity className="w-5 h-5 text-blue-600 dark:text-cyan-400 mt-0.5 shrink-0" />
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                ML Compute Provenance:{' '}
                {mlService.activeEngine === 'python_fastapi_ml'
                  ? `Python FastAPI ML Service (XGBoost ${mlService.xgboostVersion || ''})`
                  : 'TypeScript Gradient Boosting Fallback'}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{mlService.details}</p>
              <p className="text-xs text-slate-400 mt-0.5 font-mono-tabular">
                Status:{' '}
                {mlService.reachable
                  ? 'Connected'
                  : mlService.configured
                    ? 'Unreachable (Fallback Active)'
                    : 'Not Configured (Fallback Active)'}
                {mlService.persistedModelsCount !== null
                  ? ` · Persisted Artifacts: ${mlService.persistedModelsCount}`
                  : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
              Versions tracked: {statusData?.totalVersions ?? 0}
            </span>
            <button type="button" disabled={busy} onClick={load} className={secondaryBtnClass}>
              Check Service Health
            </button>
          </div>
        </div>
      )}

      {evals.length > 0 && (
        <div className="flex items-center gap-1.5">
          {(['all', 'active', 'candidate'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors capitalize ${
                statusFilter === tab
                  ? 'bg-gradient-to-r from-blue-600 to-cyan-600 text-white border-transparent'
                  : 'bg-white dark:bg-[#0d1424] border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      )}

      <div className={`${surfaceCardClass} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#11192b] text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Model Version</th>
                <th className="py-3 px-4">Engine &amp; Records</th>
                <th className="py-3 px-4 text-right">
                  Test MAE / Baseline
                  <InfoTooltip text="Mean Absolute Error on chronological test split vs Seasonal Naive baseline." />
                </th>
                <th className="py-3 px-4 text-right">
                  RMSE / WAPE / R²
                  <InfoTooltip text="Held-out test RMSE, Weighted Absolute Percentage Error, and Coefficient of Determination." />
                </th>
                <th className="py-3 px-4 text-right">vs Baseline</th>
                <th className="py-3 px-4">
                  Drift Status
                  <InfoTooltip text="Z-score comparing recent 14-day demand mean against historical training distribution." />
                </th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
              {loading ? (
                <TableSkeleton rows={4} cols={8} />
              ) : filteredEvals.length === 0 ? (
                <tr>
                  <td colSpan={8}>
                    <EmptyState
                      icon={Activity}
                      title="No Model Versions Tracked"
                      description="Train a candidate model above to benchmark accuracy against Seasonal Naive."
                    />
                  </td>
                </tr>
              ) : (
                filteredEvals.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50 dark:hover:bg-[#131d33] transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{m.modelName}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {m.hyperparameters?.implementationName || m.algorithm} ·{' '}
                        {new Date(m.trainedAt).toLocaleString()}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-400">
                      <div>
                        {m.computeEngine} · {m.trainingRecordCount} days
                      </div>
                      {m.modelArtifact?.pythonModelId && (
                        <div className="font-mono-tabular text-[11px] text-slate-400">
                          Artifact: {m.modelArtifact.pythonModelId}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular">
                      {m.evaluation ? `${m.evaluation.mae} / ${m.evaluation.baselineMae}` : 'N/A'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular">
                      {m.evaluation
                        ? `${m.evaluation.rmse} / ${m.evaluation.wape}% / ${m.evaluation.r2 ?? 'N/A'}`
                        : 'N/A'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular">
                      {m.evaluation ? `${m.evaluation.improvementOverBaselinePct}%` : 'N/A'}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <span
                        className={
                          m.driftStatus === 'critical'
                            ? 'text-rose-600 dark:text-rose-400 font-medium'
                            : m.driftStatus === 'warning'
                              ? 'text-amber-600 dark:text-amber-400 font-medium'
                              : 'text-emerald-600 dark:text-emerald-400 font-medium'
                        }
                      >
                        {m.driftStatus} (z={m.driftScore ?? 0})
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      {m.isActive ? (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Active
                        </span>
                      ) : (
                        <span className="text-slate-500">{m.status}</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleEvaluate(m.id)}
                        className="text-xs text-slate-700 dark:text-slate-300 hover:underline"
                      >
                        Evaluate
                      </button>
                      {!m.isActive && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleActivate(m.id)}
                          className="text-xs font-medium text-blue-600 dark:text-cyan-400 hover:underline"
                        >
                          Promote Active
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
