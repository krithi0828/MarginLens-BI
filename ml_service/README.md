# MarginLens Python FastAPI ML Service

Separately deployable machine learning microservice implementing:
- `GET /health`: Service health, library versions (`xgboost==2.1.3`, `scikit-learn`), artifact directory writability, and persisted model count.
- `POST /ml/train-forecast`: Chronological 70/15/15 demand forecasting (`XGBRegressor`, `RandomForestRegressor`, `GradientBoostingRegressor`, `Ridge`, Seasonal Naive) with leakage-free feature engineering and `joblib` + SHA-256 artifact persistence.
- `POST /ml/predict`: Recursive multi-horizon demand forecasting using persisted model artifacts and 90% empirical residual prediction intervals.
- `POST /ml/evaluate` & `GET /ml/models/{model_id}/evaluation`: Held-out / out-of-sample MAE, RMSE, WAPE, R², and Seasonal Naive baseline comparison.
- `GET /ml/models` & `GET /ml/models/{model_id}`: Model metadata and SHA-256 artifact integrity inspection.
- `POST /ml/optimize-price`: Log-log OLS price elasticity (`statsmodels`) & bounded optimization (`scipy.optimize.minimize_scalar`).

## Required Environment Variables

| Variable | Service | Purpose |
| --- | --- | --- |
| `ML_SERVICE_URL` | Node.js backend | Base HTTPS/HTTP URL of the deployed FastAPI service (e.g. `https://marginlens-ml-service-xxxxx-as.a.run.app`). When unset or unreachable, Node.js automatically uses the TypeScript Gradient Boosting fallback. |
| `ML_SERVICE_API_KEY` | Both Python & Node.js | Shared secret compared with constant-time `hmac.compare_digest` via the `X-ML-API-Key` header. Store in Secret Manager / environment secrets; never expose in frontend code or logs. |
| `ML_ARTIFACTS_DIR` | Python ML service | Directory for persisted `.joblib` model binaries and `.meta.json` metadata (defaults to `/app/artifacts` in Docker or `/mnt/ml-artifacts` when mounting Cloud Storage FUSE on Cloud Run). |
| `PORT` | Python ML service | Listening port injected by Cloud Run (`8080` default). Container binds `0.0.0.0:$PORT`. |

## Local Verification

```bash
export ML_SERVICE_API_KEY="replace-with-strong-secret"
export ML_ARTIFACTS_DIR="./ml_service/artifacts"
PORT=8080 ml_service/.venv/bin/uvicorn main:app --app-dir ml_service --host 0.0.0.0 --port "${PORT}"
```

## Docker Build & Smoke Test

```bash
docker build -t marginlens-ml-service ./ml_service
docker run --rm -p 8080:8080 \
  -e PORT=8080 \
  -e ML_SERVICE_API_KEY="replace-with-strong-secret" \
  -e ML_ARTIFACTS_DIR="/app/artifacts" \
  marginlens-ml-service
```

## Google Cloud Run Deployment (`asia-southeast1`)

1. **Create Secret for Shared API Key**:
   ```bash
   openssl rand -hex 32 | gcloud secrets create ML_SERVICE_API_KEY --data-file=-
   ```
2. **Create Cloud Storage Bucket for Persistent Model Artifacts** (`ML_ARTIFACTS_DIR`):
   ```bash
   gcloud storage buckets create gs://YOUR_PROJECT_ID-ml-artifacts --location=asia-southeast1
   ```
3. **Build & Deploy Container to Cloud Run (Gen2 + GCS FUSE Mount)**:
   ```bash
   gcloud builds submit ./ml_service --tag gcr.io/YOUR_PROJECT_ID/marginlens-ml-service:latest

   gcloud run deploy marginlens-ml-service \
     --image gcr.io/YOUR_PROJECT_ID/marginlens-ml-service:latest \
     --region asia-southeast1 \
     --platform managed \
     --execution-environment gen2 \
     --port 8080 \
     --cpu 2 \
     --memory 2Gi \
     --allow-unauthenticated \
     --add-volume=name=ml-artifacts,type=cloud-storage,bucket=YOUR_PROJECT_ID-ml-artifacts \
     --add-volume-mount=volume=ml-artifacts,mount-path=/mnt/ml-artifacts \
     --set-env-vars=ML_ARTIFACTS_DIR=/mnt/ml-artifacts \
     --set-secrets=ML_SERVICE_API_KEY=ML_SERVICE_API_KEY:latest
   ```
   *(For strict IAM-only invocation instead of `--allow-unauthenticated`, use Cloud Run service-to-service IAM or keep `--allow-unauthenticated` combined with `ML_SERVICE_API_KEY` header enforcement.)*
4. **Configure Node.js Backend**:
   Set `ML_SERVICE_URL` to the deployed Cloud Run service URL and `ML_SERVICE_API_KEY` to the exact same Secret Manager value in your Node.js/AI Studio Secrets configuration.
5. **Verify Live Deployed Health Endpoint**:
   ```bash
   curl -fsS -H "X-ML-API-Key: $ML_SERVICE_API_KEY" "$ML_SERVICE_URL/health"
   ```
