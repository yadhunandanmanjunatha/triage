FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY requirements.txt .
# opentelemetry-bootstrap installs the auto-instrumentation packages that match
# the libraries above (fastapi, httpx, asyncpg, redis).
RUN pip install -r requirements.txt && opentelemetry-bootstrap -a install

COPY shop ./shop

RUN useradd --create-home --uid 10001 app
USER app

# APP_MODULE picks which service this container runs: frontend_api, orders or payments.
ENV APP_MODULE=frontend_api
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --retries=10 \
  CMD python -c "import urllib.request,sys; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2)" || exit 1

CMD ["sh", "-c", "exec opentelemetry-instrument uvicorn shop.${APP_MODULE}:app --host 0.0.0.0 --port 8000 --no-access-log"]
