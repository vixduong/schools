# The tests of this app with the Pandoc, Pango, poppler and Node of a server (backend/README.md).
FROM ghcr.io/astral-sh/uv:0.12.16 AS uv
FROM node:24.12.0-bookworm-slim AS node
FROM pandoc/core:3.14.0.0-debian
COPY --from=uv /uv /usr/local/bin/uv
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN apt-get update -q && apt-get install -y -q ca-certificates \
  libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0 poppler-utils
# A server may have no font of its own: only ours may draw a letter here.
RUN rm -rf /usr/share/fonts
# Out of the mounted backend/: a virtual environment of the host's stays as it is.
ENV UV_PROJECT_ENVIRONMENT=/venv UV_PYTHON_INSTALL_DIR=/python PYTHONDONTWRITEBYTECODE=1 \
  PANDOC_PATH=/usr/local/bin/pandoc PANDOC_REQUIRED=1 REPORT_CARD_PDF_REQUIRED=1 \
  DB_HOST=db DB_PORT=5432
WORKDIR /src/backend
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --frozen
ENTRYPOINT ["uv", "run", "--frozen", "pytest"]
