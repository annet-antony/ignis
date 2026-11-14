# Ignis: one container serves the React app and the FastAPI backend.
# Build:  docker build -t ignis .
# Run:    docker run -p 7860:7860 ignis   ->  http://localhost:7860

# 1) Build the frontend
FROM node:20-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# 2) Python runtime
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=7860
# Hugging Face Spaces run containers as user 1000.
RUN useradd -m -u 1000 user
WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
RUN pip install -r backend/requirements.txt
COPY backend/ backend/
COPY data/raw/ data/raw/
COPY --from=web /web/dist frontend/dist
RUN mkdir -p data/cache data/state && chown -R user:user /app
USER user
EXPOSE 7860
CMD ["sh", "-c", "uvicorn app.main:app --app-dir backend --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
