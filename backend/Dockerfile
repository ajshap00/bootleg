# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f backend/Dockerfile -t bootleg .

FROM node:22-slim AS frontend
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci || npm install
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    BOOTLEG_DATA_DIR=/data \
    BOOTLEG_FRONTEND_DIST=/app/frontend/dist \
    BOOTLEG_HOST=0.0.0.0 \
    BOOTLEG_PORT=8000
# yt-dlp needs a JavaScript runtime (Node.js) to solve YouTube's challenges.
RUN apt-get update \
    && apt-get install -y --no-install-recommends nodejs ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install -r requirements.txt && pip install -U yt-dlp yt-dlp-ejs
COPY backend/app ./app
COPY --from=frontend /frontend/dist /app/frontend/dist
VOLUME /data
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health').status==200 else 1)"
CMD ["sh", "-c", "uvicorn app.main:app --host ${BOOTLEG_HOST} --port ${BOOTLEG_PORT} --proxy-headers --timeout-graceful-shutdown 5"]
