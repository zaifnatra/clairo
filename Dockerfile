FROM node:24-bookworm-slim AS frontend-check
WORKDIR /check
COPY catanbot/web/static/app.js ./catanbot/web/static/app.js
COPY tests/frontend.test.cjs ./tests/frontend.test.cjs
RUN node --check catanbot/web/static/app.js && node --test tests/frontend.test.cjs && touch /frontend-verified

FROM python:3.11-slim-bookworm AS build
ENV PIP_NO_CACHE_DIR=1 CMAKE_BUILD_PARALLEL_LEVEL=2
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY simulator ./simulator
# Keep GCC's optimizer warnings visible without making them fatal in release builds.
RUN pip wheel --no-deps --config-settings=cmake.define.CPPANATRON_WERROR=OFF --wheel-dir /wheels ./simulator

FROM python:3.11-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 \
    OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
    HOST=0.0.0.0 PORT=10000 CLAIRO_PUBLIC_DEMO=1 CLAIRO_DB=/tmp/clairo.sqlite3
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
RUN pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu && pip install numpy==2.4.6
COPY --from=build /wheels /wheels
RUN pip install --no-deps /wheels/*.whl && rm -rf /wheels && useradd --create-home --uid 1000 app
WORKDIR /app
COPY --from=frontend-check /frontend-verified /tmp/frontend-verified
COPY catanbot ./catanbot
COPY weights ./weights
COPY tests ./tests
COPY LICENSE README.md CREDITS.md ./
RUN python -m unittest discover -s tests -v
USER app
EXPOSE 10000
CMD ["python", "-m", "catanbot.web.server", "--device", "cpu"]
