import React, { useCallback, useEffect, useState } from 'react';
import { LineChart as LineIcon, Play, Sparkles } from 'lucide-react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useToast } from '../components/ToastContext.tsx';
import {
  EmptyState,
  KpiCard,
  PageHeader,
  primaryBtnClass,
  secondaryBtnClass,
  StatusBanner,
  surfaceCardClass,
  inputControlClass,
} from '../components/ui/EnterprisePrimitives.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { getChartColors } from '../lib/chartTheme.ts';
import { formatCurrency, formatNumber } from '../lib/format.ts';

export const DemandForecastingPage: React.FC = () => {
  const { activeBusiness, apiFetch, theme } = useAuth();
  const { pushToast } = useToast();
  const [products, setProducts] = useState<any[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<string>('all');
  const [algorithm, setAlgorithm] = useState<string>('gradient_boosting');
  const [horizonType, setHorizonType] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [forecast, setForecast] = useState<any>(null);
  const [activeModel, setActiveModel] = useState<any>(null);
  const [mlService, setMlService] = useState<any>(null);
  const [evaluation, setEvaluation] = useState<any>(null);
  const [aiExplanation, setAiExplanation] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const chart = getChartColors(theme);

  const load = useCallback(async () => {
    if (!activeBusiness) return;
    try {
      const [prodRes, statusRes, fcRes] = await Promise.all([
        apiFetch(`/api/products?businessId=${activeBusiness.id}`),
        apiFetch(`/api/models/status?businessId=${activeBusiness.id}`),
        apiFetch(`/api/forecast/${selectedProductId}?businessId=${activeBusiness.id}`),
      ]);
      setProducts(prodRes.products || []);
      setActiveModel(statusRes.activeModel || null);
      setMlService(statusRes.mlService || null);
      if (statusRes.mlService?.reachable) {
        setAlgorithm((prev) => (prev === 'gradient_boosting' ? 'xgboost' : prev));
      }
      setForecast(fcRes.forecasts?.[0] || null);
    } catch (err: any) {
      setError(err?.message || 'Failed to load forecasting workspace.');
    }
  }, [activeBusiness, apiFetch, selectedProductId]);

  useEffect(() => {
    load();
  }, [load]);

  if (!activeBusiness) return null;
  const currency = activeBusiness.currency;

  const handleTrain = async () => {
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await apiFetch('/api/models/train', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          algorithm,
          productId: selectedProductId === 'all' ? undefined : Number(selectedProductId),
          forceActivate: true,
        }),
      });
      setActiveModel(res.model);
      setEvaluation(res.evaluation);
      const msg = `Trained ${res.model.modelName} [${res.implementationName || res.model.algorithm}] on ${res.model.trainingRecordCount} daily observations (MAE ${res.evaluation.mae}, WAPE ${res.evaluation.wape}%).`;
      setStatusMsg(msg);
      pushToast({ variant: 'success', title: 'Model Trained', message: msg });
    } catch (err: any) {
      const msg = err?.message || 'Model training failed.';
      setError(msg);
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleForecast = async () => {
    setBusy(true);
    setError(null);
    setAiExplanation(null);
    try {
      const res = await apiFetch('/api/forecast', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          productId: selectedProductId === 'all' ? null : Number(selectedProductId),
          horizonType,
        }),
      });
      setForecast(res.forecast);
      setActiveModel(res.model);
      const msg = `Forecast generated using ${res.modelLabel || res.forecast?.modelLabel || res.model?.algorithm} (${res.computeEngine === 'python_fastapi_ml' ? 'Python FastAPI ML Service' : 'TypeScript ML Engine'}).`;
      setStatusMsg(msg);
      pushToast({ variant: 'success', title: 'Forecast Generated', message: msg });
      await load();
    } catch (err: any) {
      const msg = err?.message || 'Forecast generation failed.';
      setError(msg);
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleExplainForecast = async () => {
    if (!forecast) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/ai/explain', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusiness.id,
          topic: 'demand_forecast',
          verifiedMetrics: {
            algorithm: activeModel?.algorithm,
            horizonType: forecast.horizonType,
            horizonDays: forecast.horizonDays,
            totalPredictedDemand: forecast.totalPredictedDemand,
            expectedRevenue: forecast.expectedRevenue,
            limitations: forecast.limitations,
            evaluation,
          },
        }),
      });
      setAiExplanation(res.explanation);
      pushToast({ variant: 'success', message: 'Forecast narrative ready.' });
    } catch (err: any) {
      const msg = err?.message || 'AI explanation failed.';
      setError(msg);
      pushToast({ variant: 'error', message: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Time-Aware Predictive ML"
        title="ML Demand Forecasting"
        subtitle="Chronological train-validation-test splitting with lag, moving-average, seasonal, and price features. No data leakage."
      />

      {mlService && (
        <div className={`${surfaceCardClass} px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs`}>
          <div>
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {mlService.reachable
                ? `Python XGBoost Service Connected (xgboost ${mlService.xgboostVersion || 'active'})`
                : 'TypeScript Gradient Boosting Fallback Active'}
            </span>
            <span className="text-slate-500 dark:text-slate-400 ml-2">{mlService.details}</span>
          </div>
          {activeModel && (
            <span className="font-mono-tabular text-blue-600 dark:text-cyan-400">
              Active Model: {activeModel.modelName}
            </span>
          )}
        </div>
      )}

      <div className={`${surfaceCardClass} p-5 flex flex-wrap items-end gap-4`}>
        <div className="flex-1 min-w-[200px]">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Scope (All Catalog or Specific Product)
          </label>
          <select
            value={selectedProductId}
            onChange={(e) => setSelectedProductId(e.target.value)}
            className={inputControlClass}
          >
            <option value="all">All Products (Aggregate Demand)</option>
            {products.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name} ({p.sku})
              </option>
            ))}
          </select>
        </div>

        <div className="min-w-[200px]">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Candidate Algorithm
          </label>
          <select
            value={algorithm}
            onChange={(e) => setAlgorithm(e.target.value)}
            className={inputControlClass}
          >
            <option value="gradient_boosting">Gradient Boosting (Built-in / sklearn)</option>
            <option value="random_forest">Random Forest Regression</option>
            <option value="time_series_regression">Time-Series Ridge Regression</option>
            <option value="seasonal_naive">Seasonal Naive Baseline</option>
            <option value="xgboost">XGBoost (Python ML Service / GBDT Fallback)</option>
          </select>
        </div>

        <div className="min-w-[150px]">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
            Forecast Period
          </label>
          <select
            value={horizonType}
            onChange={(e) => setHorizonType(e.target.value as any)}
            className={inputControlClass}
          >
            <option value="daily">Daily (14 Days)</option>
            <option value="weekly">Weekly (4 Weeks)</option>
            <option value="monthly">Monthly (60 Days)</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button type="button" disabled={busy} onClick={handleTrain} className={secondaryBtnClass}>
            {busy ? 'Working...' : 'Train Model'}
          </button>
          <button type="button" disabled={busy} onClick={handleForecast} className={primaryBtnClass}>
            <Play className="w-3.5 h-3.5" />
            <span>Generate Forecast</span>
          </button>
        </div>
      </div>

      {error && <StatusBanner type="error">{error}</StatusBanner>}
      {statusMsg && <StatusBanner type="success">{statusMsg}</StatusBanner>}

      {evaluation && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <KpiCard
            label="Test MAE (vs Naive)"
            tooltip="Mean Absolute Error on chronologically held-out test records compared against Seasonal Naive baseline."
            value={
              <span>
                {evaluation.mae}{' '}
                <span className="text-xs text-slate-400">/ {evaluation.baselineMae}</span>
              </span>
            }
          />
          <KpiCard
            label="Test RMSE"
            tooltip="Root Mean Squared Error on held-out test observations."
            value={evaluation.rmse}
          />
          <KpiCard
            label="Test WAPE (%)"
            tooltip="Weighted Absolute Percentage Error across held-out demand volume."
            value={`${evaluation.wape}%`}
          />
          <KpiCard
            label="Improvement vs Baseline"
            tone={evaluation.improvementOverBaselinePct >= 0 ? 'positive' : 'warning'}
            tooltip="Percentage MAE reduction relative to the Seasonal Naive baseline."
            value={`${evaluation.improvementOverBaselinePct}%`}
          />
        </div>
      )}

      {forecast ? (
        <div className={`${surfaceCardClass} p-5 sm:p-6 space-y-5`}>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
                Historical vs Predicted Demand ({forecast.horizonType} horizon)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Predicted Volume:{' '}
                <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                  {formatNumber(forecast.totalPredictedDemand, 1)} units
                </span>{' '}
                · Expected Revenue:{' '}
                <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                  {formatCurrency(forecast.expectedRevenue, currency)}
                </span>{' '}
                · Interval: {forecast.confidenceLevel}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Generated By:{' '}
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {forecast.modelLabel ||
                    (forecast.computeEngine === 'python_fastapi_ml'
                      ? 'Python XGBoost'
                      : 'TypeScript Gradient Boosting fallback')}
                </span>{' '}
                · Compute Engine:{' '}
                <span className="font-mono-tabular">
                  {forecast.computeEngine === 'python_fastapi_ml'
                    ? 'python_fastapi_ml'
                    : 'built_in_ts_ml'}
                </span>
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleExplainForecast}
              className={secondaryBtnClass}
            >
              <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-cyan-400" />
              <span>Explain Forecast</span>
            </button>
          </div>

          {aiExplanation && (
            <div className="p-4 rounded-lg bg-slate-50 dark:bg-[#11192b] border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">
              {aiExplanation}
            </div>
          )}

          {forecast.limitations && (
            <StatusBanner type="warning">Model Limitation: {forecast.limitations}</StatusBanner>
          )}

          <div className="h-80">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={forecast.forecastPoints || []}>
                <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: chart.tick }} stroke={chart.axis} />
                <YAxis tick={{ fontSize: 11, fill: chart.tick }} stroke={chart.axis} />
                <Tooltip
                  contentStyle={chart.tooltipStyle}
                  labelStyle={chart.tooltipLabelStyle}
                  itemStyle={chart.tooltipItemStyle}
                />
                <Area
                  type="monotone"
                  dataKey="upperBound"
                  name="90% Upper Bound"
                  stroke="none"
                  fill={chart.blueSoft}
                />
                <Line
                  type="monotone"
                  dataKey="actual"
                  name="Actual Demand"
                  stroke={chart.slateLine}
                  strokeWidth={2}
                  dot={{ r: 2 }}
                />
                <Line
                  type="monotone"
                  dataKey="predicted"
                  name="Predicted Demand"
                  stroke={chart.cyan}
                  strokeWidth={2.5}
                  strokeDasharray="4 4"
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
      ) : (
        <div className={surfaceCardClass}>
          <EmptyState
            icon={LineIcon}
            title="No Forecast Generated Yet"
            description="Select a candidate algorithm, click Train Model to validate on chronological holdouts, then click Generate Forecast."
          />
        </div>
      )}
    </div>
  );
};
