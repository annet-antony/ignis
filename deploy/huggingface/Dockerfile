# Public Hugging Face Space wrapper for Ignis.
#
# This Space only holds this file and README.md. At build time it clones the
# PRIVATE GitHub repository using the GITHUB_TOKEN Space secret, builds the
# app and runs it, so visitors see the app but not the source code.
#
# Space settings:
#   Secret   GITHUB_TOKEN  a fine-grained GitHub token with read-only "Contents"
#                          access to the repository below
#   Variable REPO          (optional) owner/name, default annet-antony/ignis
#   Variable BRANCH        (optional) branch to deploy, default main
#
# After pushing new code or data to GitHub, use Settings -> "Factory rebuild"
# so the clone is not taken from the build cache.

FROM alpine/git:latest AS src
ARG REPO=annet-antony/ignis
ARG BRANCH=main
RUN --mount=type=secret,id=GITHUB_TOKEN,mode=0444,required=true \
    git clone --depth 1 --branch "$BRANCH" \
      "https://x-access-token:$(cat /run/secrets/GITHUB_TOKEN)@github.com/$REPO.git" /src \
    && rm -rf /src/.git

# 1) Build the frontend
FROM node:20-slim AS web
WORKDIR /web
COPY --from=src /src/frontend/package.json /src/frontend/package-lock.json ./
RUN npm ci
COPY --from=src /src/frontend/ ./
RUN npm run build

# 2) Python runtime
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=7860
# rasterio's GDAL needs libexpat, which recent slim images no longer include
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 1000 user
WORKDIR /app
COPY --from=src /src/backend/requirements.txt backend/requirements.txt
RUN pip install -r backend/requirements.txt
COPY --from=src /src/backend/ backend/
COPY --from=src /src/data/raw/ data/raw/
# Harmonisation model and calibrations, and the Italy land-cover grid (fire types at startup)
COPY --from=src /src/data/harmonization/ data/harmonization/
COPY --from=src /src/data/cache/ data/cache/
COPY --from=web /web/dist frontend/dist
RUN mkdir -p data/cache data/state && chown -R user:user /app
USER user
EXPOSE 7860
CMD ["sh", "-c", "uvicorn app.main:app --app-dir backend --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
