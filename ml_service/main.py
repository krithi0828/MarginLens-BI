import hashlib
import hmac
import json
import math
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

import joblib
import numpy as np
import pandas as pd
import sklearn
import statsmodels.api as sm
import xgboost as xgb
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from scipy.optimize import minimize_scalar
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from xgboost import XGBRegressor

app = FastAPI(title="MarginLens Python FastAPI ML Service", version="2.0.0")

API_KEY = os.environ.get("ML_SERVICE_API_KEY", "").strip()
_RAW_ARTIFACTS_DIR = (os.environ.get("ML_ARTIFACTS_DIR") or "").strip()
ARTIFACTS_DIR = Path(
    _RAW_ARTIFACTS_DIR if _RAW_ARTIFACTS_DIR else str(Path(__file__).resolve().parent / "artifacts")
).resolve()
ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)

MODEL_ID_PATTERN = re.compile(r"^[a-zA-Z0-9_-]{4,64}$")

FORECAST_FEATURE_COLUMNS = [
    "lag_1",
    "lag_7",
    "ma_7",
    "ma_14",
    "day_of_week",
    "month",
    "is_weekend",
    "unit_price",
    "price_ratio",
    "is_promotion",
]

VALID_ALGORITHMS = {
    "xgboost",
    "gradient_boosting",
    "random_forest",
    "time_series_regression",
    "seasonal_naive",
}


def verify_api_key(x_ml_api_key: Optional[str] = Header(default=None)):
    expected = os.environ.get("ML_SERVICE_API_KEY", "").strip() or API_KEY
    if expected:
        supplied = x_ml_api_key or ""
        if not hmac.compare_digest(supplied, expected):
            raise HTTPException(status_code=401, detail="Invalid ML Service API Key")


def resolve_artifact_paths(model_id: str) -> tuple[Path, Path]:
    if not MODEL_ID_PATTERN.match(model_id):
        raise HTTPException(status_code=400, detail="Invalid modelId format.")
    model_path = (ARTIFACTS_DIR / f"{model_id}.joblib").resolve()
    meta_path = (ARTIFACTS_DIR / f"{model_id}.meta.json").resolve()
    base_prefix = str(ARTIFACTS_DIR) + os.sep
    if not str(model_path).startswith(base_prefix) or not str(meta_path).startswith(base_prefix):
        raise HTTPException(status_code=400, detail="Invalid artifact path.")
    return model_path, meta_path


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


class DailyPoint(BaseModel):
    date: str
    quantity: float
    avgPrice: float
    hasPromotion: bool = False


class TrainForecastRequest(BaseModel):
    series: List[DailyPoint] = Field(min_length=1)
    algorithm: str = "xgboost"
    existing_active_mae: Optional[float] = None


class PredictForecastRequest(BaseModel):
    modelId: str
    series: List[DailyPoint] = Field(min_length=1)
    horizonType: Literal["daily", "weekly", "monthly"] = "daily"
    targetPrice: Optional[float] = None


class EvaluateModelRequest(BaseModel):
    modelId: str
    series: List[DailyPoint] = Field(min_length=1)


class PriceDemandPoint(BaseModel):
    price: float
    quantity: float


class OptimizePriceRequest(BaseModel):
    currentPrice: float
    procurementCost: Optional[float] = None
    deliveryCost: float = 0
    marketingCost: float = 0
    warehousingCost: float = 0
    platformCommissionPct: float = 0
    otherExpenses: float = 0
    currentInventory: Optional[int] = None
    avgDailyDemand: float
    horizonDays: int = 14
    minSellingPrice: float = 1
    maxSellingPrice: float = 100000
    targetProfitMarginPct: float = 20
    maxDiscountPct: float = 30
    competitorPrices: List[float] = []
    objective: str = "maximize_profit"
    priceDemandPoints: List[PriceDemandPoint] = []


def prepare_daily_series(raw_series: List[DailyPoint], min_days: int = 14) -> pd.DataFrame:
    if not raw_series:
        raise HTTPException(status_code=422, detail="Dataset series is empty.")

    by_day: Dict[str, Dict[str, Any]] = {}
    invalid_rows = 0

    for item in raw_series:
        if (
            not math.isfinite(item.quantity)
            or not math.isfinite(item.avgPrice)
            or item.avgPrice <= 0
        ):
            invalid_rows += 1
            continue
        try:
            dt = pd.to_datetime(item.date, utc=False)
            if pd.isna(dt):
                invalid_rows += 1
                continue
            day_key = dt.strftime("%Y-%m-%d")
        except Exception:
            invalid_rows += 1
            continue

        if item.quantity <= 0:
            # Exclude returns/non-positive rows from demand aggregation, matching Node.js engine
            continue

        cur = by_day.get(day_key)
        if cur is None:
            by_day[day_key] = {
                "qty": float(item.quantity),
                "rev": float(item.quantity) * float(item.avgPrice),
                "promo": bool(item.hasPromotion),
            }
        else:
            cur["qty"] += float(item.quantity)
            cur["rev"] += float(item.quantity) * float(item.avgPrice)
            cur["promo"] = cur["promo"] or bool(item.hasPromotion)

    if not by_day:
        raise HTTPException(
            status_code=422,
            detail=f"No valid positive sales records found ({invalid_rows} invalid rows rejected).",
        )

    sorted_keys = sorted(by_day.keys())
    start_dt = datetime.strptime(sorted_keys[0], "%Y-%m-%d")
    end_dt = datetime.strptime(sorted_keys[-1], "%Y-%m-%d")
    span_days = (end_dt - start_dt).days + 1
    if span_days > 3650:
        raise HTTPException(
            status_code=422,
            detail="Historical series span exceeds maximum supported window (10 years).",
        )

    first = by_day[sorted_keys[0]]
    last_price = first["rev"] / first["qty"]
    aligned_rows: List[Dict[str, Any]] = []

    for offset in range(span_days):
        k = (start_dt + timedelta(days=offset)).strftime("%Y-%m-%d")
        entry = by_day.get(k)
        if entry and entry["qty"] > 0:
            last_price = entry["rev"] / entry["qty"]
            aligned_rows.append(
                {
                    "date": k,
                    "dt": datetime.strptime(k, "%Y-%m-%d"),
                    "quantity": round(entry["qty"], 4),
                    "avgPrice": round(last_price, 4),
                    "hasPromotion": bool(entry["promo"]),
                }
            )
        else:
            aligned_rows.append(
                {
                    "date": k,
                    "dt": datetime.strptime(k, "%Y-%m-%d"),
                    "quantity": 0.0,
                    "avgPrice": round(last_price, 4),
                    "hasPromotion": False,
                }
            )

    if len(aligned_rows) < min_days:
        raise HTTPException(
            status_code=422,
            detail=f"Insufficient historical span ({len(aligned_rows)} daily observations); minimum {min_days} days required.",
        )

    return pd.DataFrame(aligned_rows)


def build_lagged_features_no_leakage(
    df: pd.DataFrame, avg_train_price: Optional[float] = None
) -> tuple[np.ndarray, np.ndarray, np.ndarray, List[str], float]:
    if len(df) <= 7:
        raise HTTPException(
            status_code=422, detail="Insufficient daily records after 7-day lag window."
        )

    n_total = len(df)
    n_lagged = n_total - 7
    if avg_train_price is None:
        train_end_idx = max(4, int(n_lagged * 0.70))
        train_slice = df.iloc[7 : 7 + train_end_idx]
        avg_train_price = float(train_slice["avgPrice"].mean()) if len(train_slice) > 0 else 1.0
    avg_train_price = max(1e-6, float(avg_train_price))

    quantities = df["quantity"].to_numpy(dtype=float)
    prices = df["avgPrice"].to_numpy(dtype=float)
    promos = df["hasPromotion"].to_numpy(dtype=bool)
    dts = df["dt"].tolist()
    date_strs = df["date"].tolist()

    X_rows: List[List[float]] = []
    y_rows: List[float] = []
    naive_rows: List[float] = []
    dates: List[str] = []

    for i in range(7, n_total):
        lag_1 = float(quantities[i - 1])
        lag_7 = float(quantities[i - 7])
        ma_7 = float(np.mean(quantities[i - 7 : i]))
        win_14 = min(14, i)
        ma_14 = float(np.mean(quantities[i - win_14 : i]))

        dt_val = dts[i]
        # Match JS getUTCDay(): Sun=0..Sat=6 via (weekday()+1)%7
        js_dow = (dt_val.weekday() + 1) % 7
        month = dt_val.month
        is_weekend = 1.0 if js_dow in (0, 6) else 0.0
        unit_price = float(prices[i])
        price_ratio = unit_price / avg_train_price
        is_promotion = 1.0 if promos[i] else 0.0

        X_rows.append(
            [
                lag_1,
                lag_7,
                ma_7,
                ma_14,
                float(js_dow),
                float(month),
                is_weekend,
                unit_price,
                price_ratio,
                is_promotion,
            ]
        )
        y_rows.append(float(quantities[i]))
        naive_rows.append(lag_7)
        dates.append(str(date_strs[i]))

    return (
        np.array(X_rows, dtype=float),
        np.array(y_rows, dtype=float),
        np.array(naive_rows, dtype=float),
        dates,
        avg_train_price,
    )


def calc_metrics(yt: np.ndarray, yp: np.ndarray) -> Dict[str, float]:
    if len(yt) == 0:
        return {"mae": 0.0, "rmse": 0.0, "wape": 0.0, "r2": 0.0}
    mae = float(mean_absolute_error(yt, yp))
    rmse = float(math.sqrt(mean_squared_error(yt, yp)))
    denom = float(np.sum(np.abs(yt)))
    wape = float((np.sum(np.abs(yt - yp)) / denom) * 100.0) if denom > 0 else 0.0
    if len(yt) > 1 and float(np.var(yt)) > 1e-9:
        r2 = float(r2_score(yt, yp))
    else:
        r2 = 0.0
    return {
        "mae": round(mae, 4),
        "rmse": round(rmse, 4),
        "wape": round(wape, 2),
        "r2": round(r2, 4),
    }


def predict_single(model_obj: Any, algorithm: str, x_row: np.ndarray) -> float:
    if algorithm == "seasonal_naive" or model_obj is None:
        return max(0.0, float(x_row[1]))
    pred = float(model_obj.predict(x_row.reshape(1, -1))[0])
    return max(0.0, pred)


def load_persisted_model(model_id: str) -> tuple[Dict[str, Any], Dict[str, Any]]:
    model_path, meta_path = resolve_artifact_paths(model_id)
    if not meta_path.exists() or not model_path.exists():
        raise HTTPException(
            status_code=404, detail=f"Persisted model artifact '{model_id}' not found."
        )

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    expected_sha = meta.get("artifactSha256")
    actual_sha = sha256_file(model_path)
    if expected_sha and actual_sha != expected_sha:
        raise HTTPException(
            status_code=500, detail="Model artifact integrity verification failed."
        )

    bundle = joblib.load(model_path)
    return bundle, meta


@app.get("/health", dependencies=[Depends(verify_api_key)])
def health():
    persisted_count = len(list(ARTIFACTS_DIR.glob("*.meta.json")))
    return {
        "status": "ok",
        "service": "MarginLens Python FastAPI ML Service",
        "engine": "python_fastapi_ml",
        "xgboostVersion": xgb.__version__,
        "sklearnVersion": sklearn.__version__,
        "pandasVersion": pd.__version__,
        "numpyVersion": np.__version__,
        "artifactsDir": str(ARTIFACTS_DIR),
        "artifactsWritable": os.access(ARTIFACTS_DIR, os.W_OK),
        "persistedModelsCount": persisted_count,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.post("/ml/train-forecast", dependencies=[Depends(verify_api_key)])
@app.post("/ml/train", dependencies=[Depends(verify_api_key)])
def train_forecast(req: TrainForecastRequest):
    if req.algorithm not in VALID_ALGORITHMS:
        raise HTTPException(status_code=400, detail=f"Unsupported algorithm: {req.algorithm}")

    df = prepare_daily_series(req.series, min_days=14)
    X, y, naive, dates, avg_train_price = build_lagged_features_no_leakage(df)
    n = len(X)
    if n < 7:
        raise HTTPException(status_code=422, detail="Insufficient rows after 7-day lag window.")

    # Strict chronological 70% / 15% / 15% split — zero future leakage
    train_end = max(4, int(n * 0.70))
    val_end = max(train_end + 1, int(n * 0.85))
    if val_end > n:
        val_end = n

    X_train, y_train = X[:train_end], y[:train_end]
    X_val, y_val = X[train_end:val_end], y[train_end:val_end]
    X_test, y_test = X[val_end:], y[val_end:]

    eval_X = X_test if len(X_test) > 0 else X_val
    eval_y = y_test if len(y_test) > 0 else y_val
    eval_naive = naive[val_end:] if len(y_test) > 0 else naive[train_end:val_end]

    hyperparams: Dict[str, Any] = {}
    if req.algorithm == "seasonal_naive":
        model_obj = None
        preds_val = np.maximum(0.0, naive[train_end:val_end]) if len(X_val) > 0 else np.array([])
        preds = np.maximum(0.0, eval_naive)
        impl_name = "Python Seasonal Naive Baseline (7-day lag)"
    elif req.algorithm == "time_series_regression":
        hyperparams = {"alpha": 2.5}
        model_obj = Ridge(**hyperparams)
        model_obj.fit(X_train, y_train)
        preds_val = np.maximum(0.0, model_obj.predict(X_val)) if len(X_val) > 0 else np.array([])
        preds = np.maximum(0.0, model_obj.predict(eval_X))
        impl_name = f"Python Scikit-Learn Ridge Regression (scikit-learn {sklearn.__version__})"
    elif req.algorithm == "random_forest":
        hyperparams = {"n_estimators": 60, "max_depth": 6, "random_state": 42}
        model_obj = RandomForestRegressor(**hyperparams)
        model_obj.fit(X_train, y_train)
        preds_val = np.maximum(0.0, model_obj.predict(X_val)) if len(X_val) > 0 else np.array([])
        preds = np.maximum(0.0, model_obj.predict(eval_X))
        impl_name = f"Python Scikit-Learn RandomForestRegressor (scikit-learn {sklearn.__version__})"
    elif req.algorithm == "gradient_boosting":
        hyperparams = {"n_estimators": 60, "max_depth": 3, "learning_rate": 0.1, "random_state": 42}
        model_obj = GradientBoostingRegressor(**hyperparams)
        model_obj.fit(X_train, y_train)
        preds_val = np.maximum(0.0, model_obj.predict(X_val)) if len(X_val) > 0 else np.array([])
        preds = np.maximum(0.0, model_obj.predict(eval_X))
        impl_name = f"Python Scikit-Learn GradientBoostingRegressor (scikit-learn {sklearn.__version__})"
    else:
        hyperparams = {
            "n_estimators": 80,
            "max_depth": 4,
            "learning_rate": 0.08,
            "subsample": 0.9,
            "colsample_bytree": 0.9,
            "reg_lambda": 1.5,
            "random_state": 42,
            "n_jobs": 1,
        }
        model_obj = XGBRegressor(**hyperparams)
        model_obj.fit(X_train, y_train)
        preds_val = np.maximum(0.0, model_obj.predict(X_val)) if len(X_val) > 0 else np.array([])
        preds = np.maximum(0.0, model_obj.predict(eval_X))
        impl_name = f"Python XGBoost {xgb.__version__} (XGBRegressor)"

    metrics = calc_metrics(eval_y, preds)
    val_metrics = calc_metrics(y_val, preds_val) if len(y_val) > 0 else metrics
    baseline_metrics = calc_metrics(eval_y, eval_naive)
    imp = (
        round(((baseline_metrics["mae"] - metrics["mae"]) / baseline_metrics["mae"]) * 100.0, 2)
        if baseline_metrics["mae"] > 0
        else 0.0
    )

    residuals = eval_y - preds
    res_std = float(np.std(residuals)) if len(residuals) > 0 else 0.0
    mean_train = float(np.mean(y_train))
    std_train = float(np.std(y_train))
    mean_recent = float(np.mean(eval_y))
    drift_score = round(abs(mean_recent - mean_train) / max(1e-6, std_train), 3) if std_train > 1e-6 else 0.0
    drift_status = "critical" if drift_score > 2.0 else ("warning" if drift_score > 1.0 else "nominal")

    passed = (
        (req.algorithm == "seasonal_naive" or metrics["mae"] <= baseline_metrics["mae"] * 1.02)
        and (req.existing_active_mae is None or metrics["mae"] <= req.existing_active_mae)
    )

    model_id = f"ml_{req.algorithm}_{uuid.uuid4().hex[:12]}"
    model_path, meta_path = resolve_artifact_paths(model_id)
    trained_at = datetime.now(timezone.utc).isoformat()

    bundle = {
        "modelId": model_id,
        "algorithm": req.algorithm,
        "model": model_obj,
        "avgTrainPrice": avg_train_price,
        "residualsStd": round(res_std, 4),
        "featureColumns": FORECAST_FEATURE_COLUMNS,
    }
    joblib.dump(bundle, model_path, compress=3)
    os.chmod(model_path, 0o600)
    artifact_sha256 = sha256_file(model_path)
    artifact_size_bytes = model_path.stat().st_size

    meta = {
        "modelId": model_id,
        "algorithm": req.algorithm,
        "requestedAlgorithm": req.algorithm,
        "implementationName": impl_name,
        "computeEngine": "python_fastapi_ml",
        "xgboostVersion": xgb.__version__,
        "sklearnVersion": sklearn.__version__,
        "trainedAt": trained_at,
        "trainedThroughDate": dates[-1],
        "trainDateRange": {"start": dates[0], "end": dates[train_end - 1]},
        "evalDateRange": {"start": dates[val_end if len(X_test) > 0 else train_end], "end": dates[-1]},
        "trainingRecordCount": len(df),
        "laggedRowCount": n,
        "trainCount": int(len(X_train)),
        "valCount": int(len(X_val)),
        "testCount": int(len(X_test)),
        "validationMethod": "chronological_split_70_15_15",
        "hyperparameters": hyperparams,
        "featureColumns": FORECAST_FEATURE_COLUMNS,
        "avgTrainPrice": round(avg_train_price, 4),
        "residualsStd": round(res_std, 4),
        "metrics": metrics,
        "valMetrics": val_metrics,
        "baselineMetrics": baseline_metrics,
        "improvementOverBaselinePct": imp,
        "passedCriteria": bool(passed),
        "meanTrainingDemand": round(mean_train, 2),
        "meanRecentDemand": round(mean_recent, 2),
        "driftScore": drift_score,
        "driftStatus": drift_status,
        "artifactSha256": artifact_sha256,
        "artifactSizeBytes": artifact_size_bytes,
    }
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    os.chmod(meta_path, 0o600)

    limitations = None if n >= 30 else f"Trained on {n} lagged daily observations; intervals widen until 30+ days accumulate."

    return {
        "modelId": model_id,
        "algorithm": req.algorithm,
        "requestedAlgorithm": req.algorithm,
        "implementationName": impl_name,
        "computeEngine": "python_fastapi_ml",
        "xgboostVersion": xgb.__version__,
        "trainingRecordCount": len(df),
        "trainCount": int(len(X_train)),
        "valCount": int(len(X_val)),
        "testCount": int(len(X_test)),
        "validationMethod": "chronological_split_70_15_15",
        "metrics": metrics,
        "valMetrics": val_metrics,
        "baselineMetrics": baseline_metrics,
        "improvementOverBaselinePct": imp,
        "passedCriteria": bool(passed),
        "featureColumns": FORECAST_FEATURE_COLUMNS,
        "residualsStd": round(res_std, 4),
        "meanTrainingDemand": round(mean_train, 2),
        "meanRecentDemand": round(mean_recent, 2),
        "driftScore": drift_score,
        "driftStatus": drift_status,
        "limitations": limitations,
        "modelArtifact": {
            "type": "python_fastapi_ml",
            "pythonModelId": model_id,
            "artifactSha256": artifact_sha256,
            "avgGlobalPrice": round(avg_train_price, 4),
            "residualsStd": round(res_std, 4),
            "implementationName": impl_name,
            "xgboostVersion": xgb.__version__,
        },
    }


@app.post("/ml/predict", dependencies=[Depends(verify_api_key)])
@app.post("/ml/predict-forecast", dependencies=[Depends(verify_api_key)])
def predict_forecast(req: PredictForecastRequest):
    bundle, meta = load_persisted_model(req.modelId)
    df = prepare_daily_series(req.series, min_days=10)

    model_obj = bundle.get("model")
    algorithm = str(bundle.get("algorithm") or meta.get("algorithm") or "xgboost")
    avg_train_price = max(1e-6, float(bundle.get("avgTrainPrice") or meta.get("avgTrainPrice") or df["avgPrice"].mean()))
    residuals_std = float(bundle.get("residualsStd") or meta.get("residualsStd") or 2.0)

    horizon_days = 14 if req.horizonType == "daily" else (28 if req.horizonType == "weekly" else 60)
    last_hist_price = float(df["avgPrice"].iloc[-1])
    effective_price = float(req.targetPrice) if req.targetPrice and req.targetPrice > 0 else last_hist_price

    working_qty = df["quantity"].tolist()
    working_prices = df["avgPrice"].tolist()
    working_promos = df["hasPromotion"].tolist()
    working_dts = df["dt"].tolist()
    working_dates = df["date"].tolist()

    points: List[Dict[str, Any]] = []
    hist_start = max(7, len(working_qty) - 14)

    for idx in range(hist_start, len(working_qty)):
        lag_1 = float(working_qty[idx - 1])
        lag_7 = float(working_qty[idx - 7])
        ma_7 = float(np.mean(working_qty[idx - 7 : idx]))
        win_14 = min(14, idx)
        ma_14 = float(np.mean(working_qty[idx - win_14 : idx]))
        dt_val = working_dts[idx]
        js_dow = (dt_val.weekday() + 1) % 7
        x_vec = np.array(
            [
                lag_1,
                lag_7,
                ma_7,
                ma_14,
                float(js_dow),
                float(dt_val.month),
                1.0 if js_dow in (0, 6) else 0.0,
                float(working_prices[idx]),
                float(working_prices[idx]) / avg_train_price,
                1.0 if working_promos[idx] else 0.0,
            ],
            dtype=float,
        )
        pred_val = round(predict_single(model_obj, algorithm, x_vec), 2)
        points.append(
            {
                "date": working_dates[idx],
                "actual": round(float(working_qty[idx]), 2),
                "predicted": pred_val,
                "lowerBound": None,
                "upperBound": None,
                "isForecast": False,
            }
        )

    last_dt = working_dts[-1]
    for step in range(1, horizon_days + 1):
        dt_val = last_dt + timedelta(days=step)
        date_str = dt_val.strftime("%Y-%m-%d")
        idx = len(working_qty)

        lag_1 = float(working_qty[idx - 1])
        lag_7 = float(working_qty[max(0, idx - 7)])
        ma_7 = float(np.mean(working_qty[max(0, idx - 7) : idx]))
        ma_14 = float(np.mean(working_qty[max(0, idx - 14) : idx]))
        js_dow = (dt_val.weekday() + 1) % 7

        x_vec = np.array(
            [
                lag_1,
                lag_7,
                ma_7,
                ma_14,
                float(js_dow),
                float(dt_val.month),
                1.0 if js_dow in (0, 6) else 0.0,
                effective_price,
                effective_price / avg_train_price,
                0.0,
            ],
            dtype=float,
        )
        pred_val = round(predict_single(model_obj, algorithm, x_vec), 2)
        margin = 1.645 * residuals_std * math.sqrt(1.0 + (step - 1) * 0.08)
        points.append(
            {
                "date": date_str,
                "actual": None,
                "predicted": pred_val,
                "lowerBound": round(max(0.0, pred_val - margin), 2),
                "upperBound": round(pred_val + margin, 2),
                "isForecast": True,
            }
        )
        working_qty.append(pred_val)

    output_points = points
    if req.horizonType in ("weekly", "monthly"):
        bucket_size = 7 if req.horizonType == "weekly" else 30
        past_only = [p for p in points if not p["isForecast"]]
        future_only = [p for p in points if p["isForecast"]]
        aggregated = list(past_only)
        for i in range(0, len(future_only), bucket_size):
            chunk = future_only[i : i + bucket_size]
            aggregated.append(
                {
                    "date": f"{chunk[0]['date']}..{chunk[-1]['date']}",
                    "actual": None,
                    "predicted": round(sum(float(c["predicted"]) for c in chunk), 2),
                    "lowerBound": round(
                        sum(float(c["lowerBound"] if c["lowerBound"] is not None else c["predicted"]) for c in chunk),
                        2,
                    ),
                    "upperBound": round(
                        sum(float(c["upperBound"] if c["upperBound"] is not None else c["predicted"]) for c in chunk),
                        2,
                    ),
                    "isForecast": True,
                }
            )
        output_points = aggregated

    future_preds = [p for p in output_points if p["isForecast"]]
    total_demand = round(sum(float(p["predicted"]) for p in future_preds), 2)

    return {
        "modelId": req.modelId,
        "algorithm": algorithm,
        "implementationName": meta.get("implementationName", f"Python XGBoost {xgb.__version__}"),
        "computeEngine": "python_fastapi_ml",
        "xgboostVersion": xgb.__version__,
        "horizonType": req.horizonType,
        "horizonDays": horizon_days,
        "points": output_points,
        "totalPredictedDemand": total_demand,
        "expectedRevenue": round(total_demand * effective_price, 2),
    }


@app.post("/ml/evaluate", dependencies=[Depends(verify_api_key)])
def evaluate_model(req: EvaluateModelRequest):
    bundle, meta = load_persisted_model(req.modelId)
    df = prepare_daily_series(req.series, min_days=14)
    avg_train_price = float(bundle.get("avgTrainPrice") or meta.get("avgTrainPrice") or 1.0)
    X, y, naive, dates, _ = build_lagged_features_no_leakage(df, avg_train_price=avg_train_price)

    model_obj = bundle.get("model")
    algorithm = str(bundle.get("algorithm") or meta.get("algorithm") or "xgboost")
    trained_through = meta.get("trainedThroughDate")

    # Prefer strictly out-of-sample rows after trainedThroughDate when available
    oos_indices = [i for i, d in enumerate(dates) if trained_through and d > trained_through]
    if len(oos_indices) >= 3:
        eval_X = X[oos_indices]
        eval_y = y[oos_indices]
        eval_naive = naive[oos_indices]
        eval_dates = [dates[i] for i in oos_indices]
        scope = "strictly_out_of_sample_post_training"
    else:
        val_end = max(4, int(len(X) * 0.85))
        if val_end >= len(X):
            val_end = max(1, len(X) - max(3, int(len(X) * 0.15)))
        eval_X = X[val_end:]
        eval_y = y[val_end:]
        eval_naive = naive[val_end:]
        eval_dates = dates[val_end:]
        scope = "chronological_holdout_slice"

    preds = np.array([predict_single(model_obj, algorithm, row) for row in eval_X], dtype=float)
    metrics = calc_metrics(eval_y, preds)
    baseline_metrics = calc_metrics(eval_y, eval_naive)
    imp = (
        round(((baseline_metrics["mae"] - metrics["mae"]) / baseline_metrics["mae"]) * 100.0, 2)
        if baseline_metrics["mae"] > 0
        else 0.0
    )

    return {
        "modelId": req.modelId,
        "algorithm": algorithm,
        "implementationName": meta.get("implementationName"),
        "computeEngine": "python_fastapi_ml",
        "xgboostVersion": xgb.__version__,
        "evaluationScope": scope,
        "evaluatedRows": int(len(eval_y)),
        "evalDateRange": {"start": eval_dates[0], "end": eval_dates[-1]},
        "metrics": metrics,
        "baselineMetrics": baseline_metrics,
        "improvementOverBaselinePct": imp,
    }


@app.get("/ml/models/{model_id}/evaluation", dependencies=[Depends(verify_api_key)])
def get_model_evaluation(model_id: str):
    _, meta_path = resolve_artifact_paths(model_id)
    if not meta_path.exists():
        raise HTTPException(status_code=404, detail=f"Model '{model_id}' not found.")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    return {
        "modelId": meta["modelId"],
        "algorithm": meta["algorithm"],
        "implementationName": meta["implementationName"],
        "computeEngine": meta["computeEngine"],
        "xgboostVersion": meta.get("xgboostVersion"),
        "validationMethod": meta["validationMethod"],
        "trainCount": meta["trainCount"],
        "valCount": meta["valCount"],
        "testCount": meta["testCount"],
        "metrics": meta["metrics"],
        "valMetrics": meta.get("valMetrics"),
        "baselineMetrics": meta["baselineMetrics"],
        "improvementOverBaselinePct": meta["improvementOverBaselinePct"],
        "passedCriteria": meta["passedCriteria"],
        "driftScore": meta["driftScore"],
        "driftStatus": meta["driftStatus"],
        "evalDateRange": meta.get("evalDateRange"),
        "evaluatedAt": meta.get("trainedAt"),
    }


@app.get("/ml/models", dependencies=[Depends(verify_api_key)])
def list_models():
    models: List[Dict[str, Any]] = []
    for meta_file in sorted(
        ARTIFACTS_DIR.glob("*.meta.json"), key=lambda p: p.stat().st_mtime, reverse=True
    ):
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
            model_file = ARTIFACTS_DIR / f"{meta['modelId']}.joblib"
            models.append(
                {
                    "modelId": meta["modelId"],
                    "algorithm": meta["algorithm"],
                    "implementationName": meta["implementationName"],
                    "computeEngine": meta["computeEngine"],
                    "xgboostVersion": meta.get("xgboostVersion"),
                    "trainedAt": meta.get("trainedAt"),
                    "trainingRecordCount": meta.get("trainingRecordCount"),
                    "metrics": meta.get("metrics"),
                    "passedCriteria": meta.get("passedCriteria"),
                    "artifactExists": model_file.exists(),
                    "artifactSizeBytes": meta.get("artifactSizeBytes"),
                }
            )
        except Exception:
            continue
    return {"models": models, "count": len(models)}


@app.get("/ml/models/{model_id}", dependencies=[Depends(verify_api_key)])
def get_model_info(model_id: str):
    model_path, meta_path = resolve_artifact_paths(model_id)
    if not meta_path.exists():
        raise HTTPException(status_code=404, detail=f"Model '{model_id}' not found.")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    artifact_present = model_path.exists()
    integrity_valid = (
        artifact_present and sha256_file(model_path) == meta.get("artifactSha256")
    )
    return {
        **meta,
        "artifactPresent": artifact_present,
        "integrityValid": integrity_valid,
    }


def build_candidate_comparisons(
    req: OptimizePriceRequest,
    slope: float,
    fixed_cost: float,
    comm_rate: float,
    low_b: float,
    high_b: float,
    base_d: float,
    opt_p: float,
) -> List[Dict[str, Any]]:
    raw_candidates = [
        ("Current Price", req.currentPrice),
        ("Recommended Optimal Price", opt_p),
        (
            "Margin Floor / Discount Guard",
            max(low_b, min(high_b, req.currentPrice * (1 - min(req.maxDiscountPct, 10) / 100.0))),
        ),
        (
            "Premium Anchor (+8%)",
            max(low_b, min(high_b, req.currentPrice * 1.08)),
        ),
    ]
    if req.competitorPrices:
        avg_comp = float(np.mean(req.competitorPrices))
        raw_candidates.append(
            ("Competitor Match", max(low_b, min(high_b, avg_comp)))
        )

    seen: set[float] = set()
    comparisons: List[Dict[str, Any]] = []
    for label, price in raw_candidates:
        rp = round(float(price), 2)
        if rp in seen:
            continue
        seen.add(rp)
        d = base_d * ((rp / req.currentPrice) ** slope)
        if req.currentInventory is not None:
            d = min(d, float(req.currentInventory))
        rev = rp * d
        prof = (rp - (fixed_cost + comm_rate * rp)) * d
        margin_pct = (prof / rev) * 100.0 if rev > 0 else 0.0
        within_bounds = low_b <= rp <= high_b
        within_inv = req.currentInventory is None or d <= float(req.currentInventory)
        comparisons.append(
            {
                "label": label,
                "currentPrice": round(req.currentPrice, 2),
                "candidatePrice": rp,
                "estimatedDemand": round(d, 2),
                "expectedRevenue": round(rev, 2),
                "expectedContributionProfit": round(prof, 2)
                if req.procurementCost is not None
                else None,
                "expectedMarginPct": round(margin_pct, 2)
                if req.procurementCost is not None
                else None,
                "meetsConstraints": bool(within_bounds and within_inv),
                "constraintsApplied": {
                    "minSellingPrice": round(low_b, 2),
                    "maxSellingPrice": round(high_b, 2),
                    "inventoryCap": req.currentInventory,
                },
                "reliability": "high_elasticity_verified",
            }
        )
    return comparisons


@app.post("/ml/optimize-price", dependencies=[Depends(verify_api_key)])
def optimize_price(req: OptimizePriceRequest):
    valid = [p for p in req.priceDemandPoints if p.price > 0 and p.quantity > 0]
    n = len(valid)
    if n < 8:
        return {
            "currentPrice": req.currentPrice,
            "recommendedPrice": None,
            "expectedDemand": None,
            "expectedRevenue": None,
            "expectedContributionProfit": None,
            "expectedMarginPct": None,
            "elasticity": {
                "elasticity": None,
                "stdError": None,
                "tStat": None,
                "r2": None,
                "sampleCount": n,
                "priceVariationCV": 0,
                "reliable": False,
                "reason": f"Insufficient observations ({n} < 8).",
                "interceptAlpha": None,
            },
            "pricingMethod": "insufficient_data",
            "reliability": "unreliable_insufficient_data",
            "influencingFactors": [],
            "constraintsApplied": {},
            "candidateComparisons": [],
            "explanation": "Insufficient price-demand history to fit log-log elasticity.",
            "dataLimitations": "Record >= 8 transactions across varied price points.",
            "uncertaintyRange": None,
        }

    prices = np.array([p.price for p in valid])
    qtys = np.array([p.quantity for p in valid])
    cv = float(np.std(prices) / np.mean(prices))
    if cv < 0.02:
        return {
            "currentPrice": req.currentPrice,
            "recommendedPrice": None,
            "expectedDemand": None,
            "expectedRevenue": None,
            "expectedContributionProfit": None,
            "expectedMarginPct": None,
            "elasticity": {
                "elasticity": None,
                "stdError": None,
                "tStat": None,
                "r2": None,
                "sampleCount": n,
                "priceVariationCV": round(cv, 4),
                "reliable": False,
                "reason": "Price variation coefficient below 2%; elasticity cannot be reliably identified.",
                "interceptAlpha": None,
            },
            "pricingMethod": "insufficient_data",
            "reliability": "unreliable_insufficient_data",
            "influencingFactors": [],
            "constraintsApplied": {},
            "candidateComparisons": [],
            "explanation": "Historical price stayed nearly constant (CV < 2%); elasticity estimation blocked.",
            "dataLimitations": "Historical price variation is required to measure demand sensitivity.",
            "uncertaintyRange": None,
        }

    lx = sm.add_constant(np.log(prices))
    ly = np.log(qtys)
    ols = sm.OLS(ly, lx).fit()
    slope = float(ols.params[1])
    se = float(ols.bse[1])
    tstat = float(ols.tvalues[1])
    r2 = float(ols.rsquared)
    reliable = (-8.0 < slope < -0.05) and abs(tstat) >= 1.5

    if not reliable:
        return {
            "currentPrice": req.currentPrice,
            "recommendedPrice": None,
            "expectedDemand": None,
            "expectedRevenue": None,
            "expectedContributionProfit": None,
            "expectedMarginPct": None,
            "elasticity": {
                "elasticity": round(slope, 3),
                "stdError": round(se, 3),
                "tStat": round(tstat, 2),
                "r2": round(r2, 3),
                "sampleCount": n,
                "priceVariationCV": round(cv, 4),
                "reliable": False,
                "reason": "Estimated slope failed plausibility/significance checks.",
                "interceptAlpha": round(float(ols.params[0]), 4),
            },
            "pricingMethod": "insufficient_data",
            "reliability": "unreliable_insufficient_data",
            "influencingFactors": [],
            "constraintsApplied": {},
            "candidateComparisons": [],
            "explanation": "Elasticity estimate failed statistical significance checks.",
            "dataLimitations": "Provide wider price experimentation or cost floor data.",
            "uncertaintyRange": None,
        }

    comm_rate = req.platformCommissionPct / 100.0
    fixed_cost = (
        (req.procurementCost or 0.0)
        + req.deliveryCost
        + req.marketingCost
        + req.warehousingCost
        + req.otherExpenses
    )
    low_b = max(req.minSellingPrice, req.currentPrice * (1 - req.maxDiscountPct / 100.0), 0.01)
    high_b = max(low_b, req.maxSellingPrice, req.currentPrice * 1.5)
    base_d = max(0.1, req.avgDailyDemand * req.horizonDays)

    def neg_obj(p: float) -> float:
        d = base_d * ((p / req.currentPrice) ** slope)
        if req.currentInventory is not None:
            d = min(d, float(req.currentInventory))
        rev = p * d
        prof = (p - (fixed_cost + comm_rate * p)) * d
        if req.objective == "maximize_revenue":
            return -rev
        if req.objective == "increase_volume":
            return -d
        return -prof

    res = minimize_scalar(neg_obj, bounds=(low_b, high_b), method="bounded")
    opt_p = float(res.x)
    opt_d = base_d * ((opt_p / req.currentPrice) ** slope)
    if req.currentInventory is not None:
        opt_d = min(opt_d, float(req.currentInventory))
    opt_rev = opt_p * opt_d
    opt_prof = (opt_p - (fixed_cost + comm_rate * opt_p)) * opt_d

    comparisons = build_candidate_comparisons(
        req, slope, fixed_cost, comm_rate, low_b, high_b, base_d, opt_p
    )

    return {
        "currentPrice": req.currentPrice,
        "recommendedPrice": round(opt_p, 2),
        "expectedDemand": round(opt_d, 2),
        "expectedRevenue": round(opt_rev, 2),
        "expectedContributionProfit": round(opt_prof, 2)
        if req.procurementCost is not None
        else None,
        "expectedMarginPct": round((opt_prof / opt_rev) * 100, 2)
        if req.procurementCost is not None and opt_rev > 0
        else None,
        "elasticity": {
            "elasticity": round(slope, 3),
            "stdError": round(se, 3),
            "tStat": round(tstat, 2),
            "r2": round(r2, 3),
            "sampleCount": n,
            "priceVariationCV": round(cv, 4),
            "reliable": True,
            "reason": "Statistically supported statsmodels OLS log-log elasticity.",
            "interceptAlpha": round(float(ols.params[0]), 4),
        },
        "pricingMethod": "elasticity_constrained_optimization",
        "reliability": "high_elasticity_verified",
        "influencingFactors": [f"Log-log elasticity: {slope:.2f}"],
        "constraintsApplied": {
            "minSellingPrice": round(low_b, 2),
            "maxSellingPrice": round(high_b, 2),
        },
        "candidateComparisons": comparisons,
        "explanation": "Optimized via SciPy bounded scalar minimization with statsmodels OLS elasticity.",
        "dataLimitations": None,
        "uncertaintyRange": None,
    }


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8080"))
    uvicorn.run(app, host="0.0.0.0", port=port)
