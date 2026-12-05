import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from '../server.ts';
import { DailySeriesRow } from '../src/server/ml/engine.ts';
import { checkPythonMlServiceStatus, runTrainForecastModel } from '../src/server/ml/pythonBridge.ts';

const hasDbEnv = Boolean(
  process.env.SQL_HOST && process.env.SQL_USER && process.env.SQL_PASSWORD && process.env.SQL_DB_NAME,
);

const venvPython = path.resolve(process.cwd(), 'ml_service/.venv/bin/python');
const hasVenvPython = fs.existsSync(venvPython);

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as { port: number };
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

function buildDailySeries(days = 45, startIso = '2026-01-01'): DailySeriesRow[] {
  const start = new Date(`${startIso}T00:00:00Z`).getTime();
  return Array.from({ length: days }, (_, i) => {
    const dt = new Date(start + i * 86400000).toISOString().slice(0, 10);
    const price = 450 + (i % 4) * 35;
    const qty = Math.max(4, Math.round(30 * Math.pow(price / 500, -1.4) + (i % 7 === 0 ? 6 : 0)));
    return {
      date: dt,
      quantity: qty,
      avgPrice: price,
      hasPromotion: i % 5 === 0,
    };
  });
}

async function waitForHealth(url: string, apiKey: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`, {
        headers: { 'X-ML-API-Key': apiKey },
      });
      if (res.ok) return;
    } catch {
      // Wait for uvicorn startup
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Python FastAPI ML service failed to respond at ${url}/health within ${timeoutMs}ms`);
}

describe.skipIf(!hasVenvPython)('Python FastAPI ML Service & Node.js Integration', () => {
  let pyProc: ChildProcess | null = null;
  let pyUrl = '';
  let pyApiKey = `ml-test-secret-${Date.now()}`;
  let artifactsDir = '';
  let trainedPythonModelId = '';

  let nodeServer: http.Server | null = null;
  let nodeBaseUrl = '';
  let authToken = '';
  let bizId = 0;

  const origMlUrl = process.env.ML_SERVICE_URL;
  const origMlKey = process.env.ML_SERVICE_API_KEY;

  beforeAll(async () => {
    const pyPort = await getFreePort();
    pyUrl = `http://127.0.0.1:${pyPort}`;
    artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marginlens-py-artifacts-'));

    pyProc = spawn(
      venvPython,
      ['-m', 'uvicorn', 'main:app', '--app-dir', 'ml_service', '--host', '127.0.0.1', '--port', String(pyPort)],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          ML_SERVICE_API_KEY: pyApiKey,
          ML_ARTIFACTS_DIR: artifactsDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    await waitForHealth(pyUrl, pyApiKey, 15000);

    if (hasDbEnv) {
      const app = await createServer();
      await new Promise<void>((resolve) => {
        nodeServer = app.listen(0, '127.0.0.1', () => {
          const addr = nodeServer!.address() as { port: number };
          nodeBaseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });

      const suffix = Date.now();
      const regRes = await fetch(`${nodeBaseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: `pyml_${suffix}@test.local`,
          password: 'StrongPassword123!',
          displayName: 'Python ML Tester',
        }),
      });
      authToken = (await regRes.json()).token;

      const bizRes = await fetch(`${nodeBaseUrl}/api/businesses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({
          name: `Python ML Corp ${suffix}`,
          category: 'Electronics',
          currency: 'INR',
        }),
      });
      bizId = (await bizRes.json()).business.id;

      // Upload and ingest 45 days of sales data for genuine end-to-end DB training
      const series = buildDailySeries(45);
      const csvLines = ['Product,Price,Quantity,Date'];
      series.forEach((row, idx) => {
        csvLines.push(`Smart Speaker,${row.avgPrice},${row.quantity},${row.date}`);
        if (idx % 3 === 0) {
          csvLines.push(`Smart Hub,${row.avgPrice + 120},${Math.max(2, row.quantity - 3)},${row.date}`);
        }
      });
      const csvBuf = Buffer.from(csvLines.join('\n'), 'utf8');
      const fd = new FormData();
      fd.append('businessId', String(bizId));
      fd.append('name', 'Python ML 45-Day Sales');
      fd.append('file', new Blob([new Uint8Array(csvBuf)], { type: 'text/csv' }), 'py_sales.csv');

      const upRes = await fetch(`${nodeBaseUrl}/api/datasets/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
        body: fd,
      });
      const upData = await upRes.json();
      await fetch(`${nodeBaseUrl}/api/datasets/map-columns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({
          businessId: bizId,
          uploadId: upData.uploadId,
          columnMapping: upData.suggestedMapping,
        }),
      });
    }
  }, 40000);

  afterAll(async () => {
    if (origMlUrl === undefined) delete process.env.ML_SERVICE_URL;
    else process.env.ML_SERVICE_URL = origMlUrl;

    if (origMlKey === undefined) delete process.env.ML_SERVICE_API_KEY;
    else process.env.ML_SERVICE_API_KEY = origMlKey;

    if (nodeServer) {
      await new Promise<void>((resolve) => nodeServer!.close(() => resolve()));
    }
    if (pyProc && !pyProc.killed) {
      pyProc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        pyProc!.once('exit', () => resolve());
        setTimeout(() => {
          if (pyProc && !pyProc.killed) pyProc.kill('SIGKILL');
          resolve();
        }, 2000);
      });
    }
    if (artifactsDir && fs.existsSync(artifactsDir)) {
      fs.rmSync(artifactsDir, { recursive: true, force: true });
    }
  });

  it('verifies Python FastAPI health check, API key auth, and XGBoost 2.1.3 reporting', async () => {
    const unauthRes = await fetch(`${pyUrl}/health`);
    expect(unauthRes.status).toBe(401);

    const healthRes = await fetch(`${pyUrl}/health`, {
      headers: { 'X-ML-API-Key': pyApiKey },
    });
    expect(healthRes.status).toBe(200);
    const health = await healthRes.json();
    expect(health.status).toBe('ok');
    expect(health.engine).toBe('python_fastapi_ml');
    expect(health.xgboostVersion).toBe('2.1.3');
    expect(health.artifactsWritable).toBe(true);
    expect(health.artifactsDir).toBe(fs.realpathSync(artifactsDir));
  });

  it('trains genuine Python XGBoost model, persists joblib artifact, evaluates chronologically, and predicts future demand', async () => {
    const series = buildDailySeries(45);
    const trainRes = await fetch(`${pyUrl}/ml/train-forecast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ML-API-Key': pyApiKey },
      body: JSON.stringify({ series, algorithm: 'xgboost' }),
    });
    expect(trainRes.status).toBe(200);
    const trained = await trainRes.json();
    expect(trained.computeEngine).toBe('python_fastapi_ml');
    expect(trained.algorithm).toBe('xgboost');
    expect(trained.xgboostVersion).toBe('2.1.3');
    expect(trained.validationMethod).toBe('chronological_split_70_15_15');
    expect(trained.trainCount).toBeGreaterThan(0);
    expect(trained.testCount).toBeGreaterThan(0);
    expect(typeof trained.metrics.mae).toBe('number');
    expect(typeof trained.metrics.rmse).toBe('number');
    expect(typeof trained.metrics.wape).toBe('number');
    expect(typeof trained.metrics.r2).toBe('number');

    trainedPythonModelId = trained.modelId;
    expect(fs.existsSync(path.join(artifactsDir, `${trainedPythonModelId}.joblib`))).toBe(true);
    expect(fs.existsSync(path.join(artifactsDir, `${trainedPythonModelId}.meta.json`))).toBe(true);

    // Model Information endpoints
    const listRes = await fetch(`${pyUrl}/ml/models`, {
      headers: { 'X-ML-API-Key': pyApiKey },
    });
    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    expect(listData.count).toBeGreaterThanOrEqual(1);

    const infoRes = await fetch(`${pyUrl}/ml/models/${trainedPythonModelId}`, {
      headers: { 'X-ML-API-Key': pyApiKey },
    });
    expect(infoRes.status).toBe(200);
    const infoData = await infoRes.json();
    expect(infoData.artifactPresent).toBe(true);
    expect(infoData.integrityValid).toBe(true);

    // Stored Model Evaluation endpoint + Live Out-of-Sample Evaluation endpoint
    const storedEvalRes = await fetch(`${pyUrl}/ml/models/${trainedPythonModelId}/evaluation`, {
      headers: { 'X-ML-API-Key': pyApiKey },
    });
    expect(storedEvalRes.status).toBe(200);

    const extendedSeries = buildDailySeries(55, '2026-01-01');
    const liveEvalRes = await fetch(`${pyUrl}/ml/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ML-API-Key': pyApiKey },
      body: JSON.stringify({ modelId: trainedPythonModelId, series: extendedSeries }),
    });
    expect(liveEvalRes.status).toBe(200);
    const liveEval = await liveEvalRes.json();
    expect(liveEval.evaluationScope).toBe('strictly_out_of_sample_post_training');
    expect(liveEval.evaluatedRows).toBe(10);
    expect(typeof liveEval.metrics.mae).toBe('number');

    // Demand Prediction endpoint using persisted joblib artifact
    const predRes = await fetch(`${pyUrl}/ml/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ML-API-Key': pyApiKey },
      body: JSON.stringify({
        modelId: trainedPythonModelId,
        series,
        horizonType: 'daily',
        targetPrice: 485,
      }),
    });
    expect(predRes.status).toBe(200);
    const predData = await predRes.json();
    expect(predData.computeEngine).toBe('python_fastapi_ml');
    expect(predData.xgboostVersion).toBe('2.1.3');
    const futurePoints = predData.points.filter((p: any) => p.isForecast);
    expect(futurePoints.length).toBe(14);
    expect(predData.totalPredictedDemand).toBeGreaterThan(0);
  });

  it('rejects invalid datasets cleanly in Python service and via Node.js ML bridge', async () => {
    const shortRes = await fetch(`${pyUrl}/ml/train-forecast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ML-API-Key': pyApiKey },
      body: JSON.stringify({ series: buildDailySeries(8), algorithm: 'xgboost' }),
    });
    expect(shortRes.status).toBe(422);

    const badPriceRes = await fetch(`${pyUrl}/ml/train-forecast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ML-API-Key': pyApiKey },
      body: JSON.stringify({
        series: [{ date: '2026-01-01', quantity: 10, avgPrice: -5, hasPromotion: false }],
        algorithm: 'xgboost',
      }),
    });
    expect(badPriceRes.status).toBe(422);

    const badAlgoRes = await fetch(`${pyUrl}/ml/train-forecast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ML-API-Key': pyApiKey },
      body: JSON.stringify({ series: buildDailySeries(20), algorithm: 'nonexistent_algo' }),
    });
    expect(badAlgoRes.status).toBe(400);

    // Bridge should propagate dataset rejection when connected to Python ML service
    process.env.ML_SERVICE_URL = pyUrl;
    process.env.ML_SERVICE_API_KEY = pyApiKey;
    await expect(runTrainForecastModel(buildDailySeries(8), 'xgboost')).rejects.toThrow(/Insufficient/);
  });

  it.skipIf(!hasDbEnv)('connects Node.js backend to Python XGBoost and falls back to TypeScript Gradient Boosting when Python service is offline', async () => {
    process.env.ML_SERVICE_URL = pyUrl;
    process.env.ML_SERVICE_API_KEY = pyApiKey;

    // 1. Node.js -> Python health status
    const statusRes = await fetch(`${nodeBaseUrl}/api/models/status?businessId=${bizId}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(statusRes.status).toBe(200);
    const statusData = await statusRes.json();
    expect(statusData.mlService.reachable).toBe(true);
    expect(statusData.mlService.activeEngine).toBe('python_fastapi_ml');
    expect(statusData.mlService.xgboostVersion).toBe('2.1.3');

    // 2. Node.js -> Python XGBoost training
    const trainRes = await fetch(`${nodeBaseUrl}/api/models/train`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: JSON.stringify({ businessId: bizId, algorithm: 'xgboost', forceActivate: true }),
    });
    expect(trainRes.status).toBe(201);
    const trainData = await trainRes.json();
    expect(trainData.model.computeEngine).toBe('python_fastapi_ml');
    expect(trainData.model.algorithm).toBe('xgboost');
    expect(trainData.model.modelArtifact.pythonModelId).toBeTruthy();

    // 3. Node.js -> Python model info & evaluation proxies
    const infoRes = await fetch(`${nodeBaseUrl}/api/models/${trainData.model.id}/info`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(infoRes.status).toBe(200);
    const infoData = await infoRes.json();
    expect(infoData.pythonInfo.integrityValid).toBe(true);

    const evalRes = await fetch(`${nodeBaseUrl}/api/models/${trainData.model.id}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: JSON.stringify({}),
    });
    expect(evalRes.status).toBe(200);
    const evalData = await evalRes.json();
    expect(evalData.computeEngine).toBe('python_fastapi_ml');
    expect(typeof evalData.metrics.r2).toBe('number');

    // 4. Node.js -> Python XGBoost forecast prediction
    const fcRes = await fetch(`${nodeBaseUrl}/api/forecast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: JSON.stringify({ businessId: bizId, productId: null, horizonType: 'daily' }),
    });
    expect(fcRes.status).toBe(201);
    const fcData = await fcRes.json();
    expect(fcData.computeEngine).toBe('python_fastapi_ml');
    expect(fcData.modelLabel).toContain('Python XGBoost');
    expect(fcData.fallbackUsed).toBe(false);
    expect(fcData.forecast.computeEngine).toBe('python_fastapi_ml');
    expect(fcData.forecast.modelLabel).toContain('Python XGBoost');

    // 5. Simulate Python ML service offline -> verify TypeScript Gradient Boosting fallback
    const deadPort = await getFreePort();
    process.env.ML_SERVICE_URL = `http://127.0.0.1:${deadPort}`;

    const offlineStatus = await (
      await fetch(`${nodeBaseUrl}/api/models/status?businessId=${bizId}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      })
    ).json();
    expect(offlineStatus.mlService.reachable).toBe(false);
    expect(offlineStatus.mlService.activeEngine).toBe('built_in_ts_ml');
    expect(offlineStatus.mlService.fallbackActive).toBe(true);

    // Forecast falls back gracefully to TypeScript Gradient Boosting even when active model was Python
    const fbFcRes = await fetch(`${nodeBaseUrl}/api/forecast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: JSON.stringify({ businessId: bizId, productId: null, horizonType: 'daily' }),
    });
    expect(fbFcRes.status).toBe(201);
    const fbFcData = await fbFcRes.json();
    expect(fbFcData.computeEngine).toBe('built_in_ts_ml');
    expect(fbFcData.modelLabel).toBe('TypeScript Gradient Boosting fallback');
    expect(fbFcData.fallbackUsed).toBe(true);
    expect(fbFcData.forecast.computeEngine).toBe('built_in_ts_ml');
    expect(fbFcData.forecast.modelLabel).toBe('TypeScript Gradient Boosting fallback');

    // Training falls back honestly to TypeScript Gradient Boosting (never mislabeled as XGBoost)
    const fbTrainRes = await fetch(`${nodeBaseUrl}/api/models/train`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: JSON.stringify({ businessId: bizId, algorithm: 'xgboost', forceActivate: false }),
    });
    expect(fbTrainRes.status).toBe(201);
    const fbTrainData = await fbTrainRes.json();
    expect(fbTrainData.model.computeEngine).toBe('built_in_ts_ml');
    expect(fbTrainData.model.algorithm).toBe('gradient_boosting');
    expect(fbTrainData.model.limitations).toContain('Gradient Boosting');
  }, 45000);

  it('handles 401 key mismatch, 503 HTML proxy errors, invalid ML_SERVICE_URL, and dynamic Cloud Run PORT safely', async () => {
    // 1. Key mismatch against live Python service falls back cleanly without exposing secrets
    process.env.ML_SERVICE_URL = pyUrl;
    process.env.ML_SERVICE_API_KEY = 'wrong-secret-key';
    const mismatchStatus = await checkPythonMlServiceStatus();
    expect(mismatchStatus.reachable).toBe(false);
    expect(mismatchStatus.fallbackActive).toBe(true);
    expect(mismatchStatus.details).toContain('HTTP 401');
    expect(mismatchStatus.details).not.toContain('wrong-secret-key');

    const mismatchTrain = await runTrainForecastModel(buildDailySeries(25), 'xgboost');
    expect(mismatchTrain.computeEngine).toBe('built_in_ts_ml');
    expect(mismatchTrain.algorithm).toBe('gradient_boosting');

    // 2. Non-JSON 503 upstream gateway error falls back cleanly without crashing
    const badProxy = http.createServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'text/html' });
      res.end('<html><body>503 Service Unavailable</body></html>');
    });
    await new Promise<void>((resolve) => badProxy.listen(0, '127.0.0.1', () => resolve()));
    const proxyPort = (badProxy.address() as { port: number }).port;
    try {
      process.env.ML_SERVICE_URL = `http://user:secret@127.0.0.1:${proxyPort}`;
      const status503 = await checkPythonMlServiceStatus();
      expect(status503.reachable).toBe(false);
      expect(status503.serviceUrl).toBe(`http://127.0.0.1:${proxyPort}`);
      const fb503 = await runTrainForecastModel(buildDailySeries(25), 'xgboost');
      expect(fb503.computeEngine).toBe('built_in_ts_ml');
    } finally {
      await new Promise<void>((resolve) => badProxy.close(() => resolve()));
    }

    // 3. Invalid URL format handled cleanly
    process.env.ML_SERVICE_URL = 'not-a-valid-url';
    const invalidUrlStatus = await checkPythonMlServiceStatus();
    expect(invalidUrlStatus.reachable).toBe(false);
    expect(invalidUrlStatus.activeEngine).toBe('built_in_ts_ml');

    // 4. Verify Cloud Run Dockerfile CMD pattern (`uvicorn main:app --host 0.0.0.0 --port ${PORT}`) works with custom PORT
    const customPort = await getFreePort();
    const customProc = spawn(
      'sh',
      ['-c', `${venvPython} -m uvicorn main:app --app-dir ml_service --host 0.0.0.0 --port \${PORT:-8080}`],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PORT: String(customPort),
          ML_SERVICE_API_KEY: pyApiKey,
          ML_ARTIFACTS_DIR: artifactsDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    try {
      await waitForHealth(`http://127.0.0.1:${customPort}`, pyApiKey, 15000);
      const res = await fetch(`http://127.0.0.1:${customPort}/health`, {
        headers: { 'X-ML-API-Key': pyApiKey },
      });
      expect(res.status).toBe(200);
    } finally {
      customProc.kill('SIGTERM');
    }
  }, 30000);
});
