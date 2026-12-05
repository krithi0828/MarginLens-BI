FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080 \
    ML_ARTIFACTS_DIR=/app/artifacts

WORKDIR /app

RUN groupadd --system mlservice \
    && useradd --system --gid mlservice --create-home mlservice

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && mkdir -p /app/artifacts \
    && chown -R mlservice:mlservice /app \
    && chmod 700 /app/artifacts

COPY --chown=mlservice:mlservice main.py .

USER mlservice

EXPOSE 8080

CMD ["sh", "-c", "exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1"]
