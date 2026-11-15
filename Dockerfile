# Ignis on Google Cloud Run (or any container host), built straight from this repository.
# Deploy: see deploy/cloudrun/DEPLOY.md
#   gcloud run deploy ignis --source . --region europe-west1 ...

# 1) Build the frontend
FROM node:20-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# 2) Python runtime: FastAPI backend that also serves the built frontend
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8080
# rasterio's GDAL needs libexpat, which recent slim images no longer include
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
RUN pip install -r backend/requirements.txt
COPY backend/ backend/
# Fire records, the harmonisation model and calibrations, and the Italy land-cover grid
COPY data/raw/ data/raw/
COPY data/harmonization/ data/harmonization/
COPY data/cache/ data/cache/
COPY --from=web /web/dist frontend/dist
RUN useradd -m -u 1000 user && mkdir -p data/state && chown -R user:user /app
USER user
EXPOSE 8080
# One process: sign-in sessions, planned burns and the NOAA-20 updates live in it.
CMD ["sh", "-c", "uvicorn app.main:app --app-dir backend --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
