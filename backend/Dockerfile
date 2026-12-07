FROM python:3.11-slim

COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PYTHONUNBUFFERED=1 \
    PORT=8000

# Dependencies first for better layer caching (includes dev group so
# `docker compose exec backend uv run pytest -v` works in the demo).
COPY pyproject.toml uv.lock* ./
RUN uv sync --no-install-project

COPY src ./src
COPY tests ./tests

EXPOSE 8000
CMD ["sh", "-c", "uv run uvicorn src.main:app --host 0.0.0.0 --port ${PORT}"]
