import {
  CustomerClusterResult,
  CustomerRfmInput,
  DailySeriesRow,
  ForecastAlgorithm,
  ForecastPoint,
  OptimizationInput,
  OptimizationResult,
  TrainedForecastModelResult,
  generateRecursiveForecast,
  optimizeProductPrice,
  segmentCustomersKMeans,
  trainAndEvaluateForecastModel,
} from './engine.ts';

export interface MlServiceStatus {
  configured: boolean;
  reachable: boolean;
  activeEngine: 'python_fastapi_ml' | 'built_in_ts_ml';
  serviceUrl: string | null;
  xgboostVersion: string | null;
  sklearnVersion: string | null;
  persistedModelsCount: number | null;
  fallbackActive: boolean;
  details: string;
  checkedAt: string;
}

export interface GeneratedForecastResult {
  points: ForecastPoint[];
  computeEngine: 'python_fastapi_ml' | 'built_in_ts_ml';
  modelLabel: string;
  pythonModelId: string | null;
  xgboostVersion: string | null;
  fallbackUsed: boolean;
  fallbackReason: string | null;
}

export interface ActiveForecastModelDescriptor {
  id: number;
  algorithm: string;
  modelName: string;
  computeEngine: string;
  hyperparameters?: Record<string, unknown> | null;
  modelArtifact: Record<string, unknown>;
}

export interface EvaluatedModelResult {
  computeEngine: 'python_fastapi_ml' | 'built_in_ts_ml';
  modelLabel: string;
  evaluationScope: string;
  evaluatedRows: number;
  metrics: { mae: number; rmse: number; wape: number; r2: number };
  baselineMetrics: { mae: number; rmse: number; wape: number; r2: number };
  improvementOverBaselinePct: number;
  fallbackUsed: boolean;
}

const PYTHON_MODEL_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

function getValidatedMlServiceUrl(): {
  url: string | null;
  publicOrigin: string | null;
  invalidReason: string | null;
} {
  const raw = process.env.ML_SERVICE_URL?.trim();
  if (!raw) return { url: null, publicOrigin: null, invalidReason: null };
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        url: null,
        publicOrigin: null,
        invalidReason: `Unsupported protocol "${parsed.protocol}" in ML_SERVICE_URL.`,
      };
    }
    const clean = new URL(parsed.origin + parsed.pathname);
    return {
      url: clean.toString().replace(/\/$/, ''),
      publicOrigin: parsed.origin,
      invalidReason: null,
    };
  } catch {
    return { url: null, publicOrigin: null, invalidReason: 'Invalid URL format in ML_SERVICE_URL.' };
  }
}

function getMlHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'X-ML-API-Key': process.env.ML_SERVICE_API_KEY || '',
  };
}

export async function checkPythonMlServiceStatus(): Promise<MlServiceStatus> {
  const checkedAt = new Date().toISOString();
  const { url, publicOrigin, invalidReason } = getValidatedMlServiceUrl();
  if (!url) {
    return {
      configured: Boolean(invalidReason),
      reachable: false,
      activeEngine: 'built_in_ts_ml',
      serviceUrl: null,
      xgboostVersion: null,
      sklearnVersion: null,
      persistedModelsCount: null,
      fallbackActive: true,
      details:
        invalidReason ||
        'ML_SERVICE_URL is not configured; executing TypeScript ML fallback (RF, GBDT, Ridge, Log-Log Elasticity, K-Means++).',
      checkedAt,
    };
  }

  try {
    const resp = await fetch(`${url}/health`, {
      headers: {
        'X-ML-API-Key': process.env.ML_SERVICE_API_KEY || '',
      },
      signal: AbortSignal.timeout(3000),
    });
    if (resp.ok) {
      const payload = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
      if (!payload || payload.status !== 'ok') {
        return {
          configured: true,
          reachable: false,
          activeEngine: 'built_in_ts_ml',
          serviceUrl: publicOrigin,
          xgboostVersion: null,
          sklearnVersion: null,
          persistedModelsCount: null,
          fallbackActive: true,
          details: 'Python FastAPI ML service returned an unexpected /health payload; TypeScript Gradient Boosting fallback active.',
          checkedAt,
        };
      }
      const xgbVer = typeof payload.xgboostVersion === 'string' ? payload.xgboostVersion : null;
      const skVer = typeof payload.sklearnVersion === 'string' ? payload.sklearnVersion : null;
      const count =
        typeof payload.persistedModelsCount === 'number' ? payload.persistedModelsCount : null;
      return {
        configured: true,
        reachable: true,
        activeEngine: 'python_fastapi_ml',
        serviceUrl: publicOrigin,
        xgboostVersion: xgbVer,
        sklearnVersion: skVer,
        persistedModelsCount: count,
        fallbackActive: false,
        details: `Connected to authenticated Python FastAPI ML service (XGBoost ${xgbVer || 'active'}, scikit-learn ${skVer || 'active'}).`,
        checkedAt,
      };
    }
    return {
      configured: true,
      reachable: false,
      activeEngine: 'built_in_ts_ml',
      serviceUrl: publicOrigin,
      xgboostVersion: null,
      sklearnVersion: null,
      persistedModelsCount: null,
      fallbackActive: true,
      details: `Python FastAPI ML service returned HTTP ${resp.status}; TypeScript Gradient Boosting fallback active.`,
      checkedAt,
    };
  } catch (err: any) {
    return {
      configured: true,
      reachable: false,
      activeEngine: 'built_in_ts_ml',
      serviceUrl: publicOrigin,
      xgboostVersion: null,
      sklearnVersion: null,
      persistedModelsCount: null,
      fallbackActive: true,
      details: `Python FastAPI ML service unreachable (${err?.message || 'timeout'}); TypeScript Gradient Boosting fallback active.`,
      checkedAt,
    };
  }
}

export async function runTrainForecastModel(
  series: DailySeriesRow[],
  algorithm: ForecastAlgorithm,
  existingActiveMae?: number | null,
): Promise<TrainedForecastModelResult> {
  const { url } = getValidatedMlServiceUrl();
  let fallbackNotice: string | null = null;

  if (url) {
    try {
      const resp = await fetch(`${url}/ml/train-forecast`, {
        method: 'POST',
        headers: getMlHeaders(),
        body: JSON.stringify({
          series,
          algorithm,
          existing_active_mae: existingActiveMae ?? null,
        }),
        signal: AbortSignal.timeout(25000),
      });
      if (resp.ok) {
        const data = (await resp.json().catch(() => null)) as
          | (TrainedForecastModelResult & { xgboostVersion?: string })
          | null;
        if (data && data.metrics && typeof data.metrics.mae === 'number') {
          return {
            ...data,
            computeEngine: 'python_fastapi_ml',
            implementationName:
              data.implementationName ||
              (data.algorithm === 'xgboost'
                ? `Python XGBoost ${data.xgboostVersion || ''} (XGBRegressor)`.trim()
                : `Python FastAPI ML (${data.algorithm})`),
          };
        }
        fallbackNotice = 'Python ML service returned malformed training response; trained with TypeScript Gradient Boosting fallback.';
      } else if (resp.status === 400 || resp.status === 422) {
        const errPayload = (await resp.json().catch(() => ({}))) as { detail?: string; error?: string };
        throw new Error(errPayload.detail || errPayload.error || `Dataset rejected by ML service (HTTP ${resp.status}).`);
      } else {
        fallbackNotice = `Python ML service returned HTTP ${resp.status}; trained with TypeScript Gradient Boosting fallback.`;
      }
    } catch (err: any) {
      if (err?.message && !err?.name?.includes('Timeout') && !err?.cause && !String(err.message).includes('fetch failed')) {
        // Re-throw explicit 400/422 validation errors from Python service
        if (
          String(err.message).includes('Insufficient') ||
          String(err.message).includes('invalid') ||
          String(err.message).includes('Unsupported') ||
          String(err.message).includes('Dataset')
        ) {
          throw err;
        }
      }
      fallbackNotice = `Python ML service unreachable (${err?.message || 'connection failed'}); trained with TypeScript Gradient Boosting fallback.`;
    }
  }

  const tsResult = trainAndEvaluateForecastModel(series, algorithm, existingActiveMae);
  if (fallbackNotice) {
    tsResult.limitations = tsResult.limitations
      ? `${fallbackNotice} ${tsResult.limitations}`
      : fallbackNotice;
  }
  return tsResult;
}

export async function runGenerateForecast(
  series: DailySeriesRow[],
  activeModel: ActiveForecastModelDescriptor,
  horizonType: 'daily' | 'weekly' | 'monthly',
  targetPrice?: number,
): Promise<GeneratedForecastResult> {
  const artifact = (activeModel.modelArtifact || {}) as Record<string, unknown>;
  const pythonModelId =
    typeof artifact.pythonModelId === 'string' && PYTHON_MODEL_ID_RE.test(artifact.pythonModelId)
      ? artifact.pythonModelId
      : null;

  const { url } = getValidatedMlServiceUrl();
  let fallbackReason: string | null = null;

  if (activeModel.computeEngine === 'python_fastapi_ml' && pythonModelId && url) {
    try {
      const resp = await fetch(`${url}/ml/predict`, {
        method: 'POST',
        headers: getMlHeaders(),
        body: JSON.stringify({
          modelId: pythonModelId,
          series,
          horizonType,
          targetPrice: targetPrice && targetPrice > 0 ? targetPrice : null,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (resp.ok) {
        const data = (await resp.json().catch(() => null)) as {
          points?: ForecastPoint[];
          modelId?: string;
          algorithm?: string;
          implementationName?: string;
          xgboostVersion?: string;
        } | null;
        if (data && Array.isArray(data.points)) {
          const label =
            data.algorithm === 'xgboost'
              ? `Python XGBoost${data.xgboostVersion ? ` (v${data.xgboostVersion})` : ''}`
              : data.implementationName || `Python FastAPI ML (${data.algorithm})`;
          return {
            points: data.points,
            computeEngine: 'python_fastapi_ml',
            modelLabel: label,
            pythonModelId: data.modelId || pythonModelId,
            xgboostVersion: data.xgboostVersion || null,
            fallbackUsed: false,
            fallbackReason: null,
          };
        }
        fallbackReason = 'Python ML prediction endpoint returned malformed JSON; executed TypeScript Gradient Boosting fallback.';
      } else if (resp.status === 400 || resp.status === 422) {
        const errPayload = (await resp.json().catch(() => ({}))) as { detail?: string };
        throw new Error(errPayload.detail || `Prediction rejected by ML service (HTTP ${resp.status}).`);
      } else {
        fallbackReason = `Python ML prediction endpoint returned HTTP ${resp.status}; executed TypeScript Gradient Boosting fallback.`;
      }
    } catch (err: any) {
      if (String(err?.message || '').includes('Insufficient') || String(err?.message || '').includes('rejected')) {
        throw err;
      }
      fallbackReason = `Python ML service unavailable during prediction (${err?.message || 'timeout'}); executed TypeScript Gradient Boosting fallback.`;
    }
  } else if (activeModel.computeEngine === 'python_fastapi_ml') {
    fallbackReason = url
      ? 'Python model artifact identifier missing; executed TypeScript Gradient Boosting fallback.'
      : 'ML_SERVICE_URL is not configured; executed TypeScript Gradient Boosting fallback for prediction.';
  }

  // Fallback or native TypeScript model inference
  const requestedAlgo = String(
    activeModel.hyperparameters?.requestedAlgorithm || activeModel.algorithm || 'gradient_boosting',
  ) as ForecastAlgorithm;

  let effectiveArtifact = artifact;
  if (
    activeModel.computeEngine === 'python_fastapi_ml' ||
    artifact.type === 'python_fastapi_ml' ||
    artifact.type === 'python_remote'
  ) {
    // Re-fit lightweight in-process TypeScript fallback model because remote Python binary artifact is unavailable
    const tsFallback = trainAndEvaluateForecastModel(
      series,
      requestedAlgo === 'xgboost' ? 'xgboost' : (activeModel.algorithm as ForecastAlgorithm),
    );
    effectiveArtifact = tsFallback.modelArtifact;
  }

  const points = generateRecursiveForecast(series, effectiveArtifact, horizonType, targetPrice);
  const isGbdtFallback =
    requestedAlgo === 'xgboost' ||
    activeModel.algorithm === 'xgboost' ||
    activeModel.algorithm === 'gradient_boosting';

  const modelLabel = isGbdtFallback
    ? 'TypeScript Gradient Boosting fallback'
    : String(artifact.implementationName || activeModel.hyperparameters?.implementationName || `TypeScript (${activeModel.algorithm})`);

  return {
    points,
    computeEngine: 'built_in_ts_ml',
    modelLabel,
    pythonModelId: null,
    xgboostVersion: null,
    fallbackUsed: Boolean(fallbackReason) || requestedAlgo === 'xgboost' || activeModel.computeEngine === 'python_fastapi_ml',
    fallbackReason,
  };
}

export async function runEvaluateForecastModel(
  series: DailySeriesRow[],
  activeModel: ActiveForecastModelDescriptor,
): Promise<EvaluatedModelResult> {
  const artifact = (activeModel.modelArtifact || {}) as Record<string, unknown>;
  const pythonModelId =
    typeof artifact.pythonModelId === 'string' && PYTHON_MODEL_ID_RE.test(artifact.pythonModelId)
      ? artifact.pythonModelId
      : null;
  const { url } = getValidatedMlServiceUrl();

  if (activeModel.computeEngine === 'python_fastapi_ml' && pythonModelId && url) {
    try {
      const resp = await fetch(`${url}/ml/evaluate`, {
        method: 'POST',
        headers: getMlHeaders(),
        body: JSON.stringify({ modelId: pythonModelId, series }),
        signal: AbortSignal.timeout(15000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          algorithm: string;
          implementationName?: string;
          xgboostVersion?: string;
          evaluationScope: string;
          evaluatedRows: number;
          metrics: { mae: number; rmse: number; wape: number; r2: number };
          baselineMetrics: { mae: number; rmse: number; wape: number; r2: number };
          improvementOverBaselinePct: number;
        };
        return {
          computeEngine: 'python_fastapi_ml',
          modelLabel:
            data.algorithm === 'xgboost'
              ? `Python XGBoost${data.xgboostVersion ? ` (v${data.xgboostVersion})` : ''}`
              : data.implementationName || `Python FastAPI ML (${data.algorithm})`,
          evaluationScope: data.evaluationScope,
          evaluatedRows: data.evaluatedRows,
          metrics: data.metrics,
          baselineMetrics: data.baselineMetrics,
          improvementOverBaselinePct: data.improvementOverBaselinePct,
          fallbackUsed: false,
        };
      }
      if (resp.status === 400 || resp.status === 422) {
        const errPayload = (await resp.json().catch(() => ({}))) as { detail?: string };
        throw new Error(errPayload.detail || `Evaluation rejected (HTTP ${resp.status}).`);
      }
    } catch (err: any) {
      if (String(err?.message || '').includes('Insufficient') || String(err?.message || '').includes('rejected')) {
        throw err;
      }
    }
  }

  // Fallback chronological holdout evaluation in TypeScript
  const algo = (activeModel.algorithm || 'gradient_boosting') as ForecastAlgorithm;
  const res = trainAndEvaluateForecastModel(series, algo);
  return {
    computeEngine: 'built_in_ts_ml',
    modelLabel:
      algo === 'gradient_boosting' || activeModel.hyperparameters?.requestedAlgorithm === 'xgboost'
        ? 'TypeScript Gradient Boosting fallback'
        : res.implementationName,
    evaluationScope: 'chronological_split_70_15_15_fallback',
    evaluatedRows: res.testCount > 0 ? res.testCount : res.valCount,
    metrics: res.metrics,
    baselineMetrics: res.baselineMetrics,
    improvementOverBaselinePct: res.improvementOverBaselinePct,
    fallbackUsed: true,
  };
}

export async function fetchPythonModelInfo(pythonModelId: string): Promise<Record<string, unknown> | null> {
  if (!PYTHON_MODEL_ID_RE.test(pythonModelId)) return null;
  const { url } = getValidatedMlServiceUrl();
  if (!url) return null;
  try {
    const resp = await fetch(`${url}/ml/models/${encodeURIComponent(pythonModelId)}`, {
      headers: { 'X-ML-API-Key': process.env.ML_SERVICE_API_KEY || '' },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    return (await resp.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function fetchPythonModelsList(): Promise<{ models: unknown[]; count: number } | null> {
  const { url } = getValidatedMlServiceUrl();
  if (!url) return null;
  try {
    const resp = await fetch(`${url}/ml/models`, {
      headers: { 'X-ML-API-Key': process.env.ML_SERVICE_API_KEY || '' },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    return (await resp.json()) as { models: unknown[]; count: number };
  } catch {
    return null;
  }
}

export async function runPriceOptimization(
  input: OptimizationInput,
): Promise<OptimizationResult> {
  const { url } = getValidatedMlServiceUrl();
  if (url) {
    try {
      const resp = await fetch(`${url}/ml/optimize-price`, {
        method: 'POST',
        headers: getMlHeaders(),
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15000),
      });
      if (resp.ok) {
        return (await resp.json()) as OptimizationResult;
      }
    } catch {
      // Fallback to built-in engine
    }
  }
  return optimizeProductPrice(input);
}

export async function runCustomerSegmentation(
  customers: CustomerRfmInput[],
): Promise<{
  clustered: CustomerClusterResult[];
  insufficientDataReason: string | null;
}> {
  return segmentCustomersKMeans(customers);
}
