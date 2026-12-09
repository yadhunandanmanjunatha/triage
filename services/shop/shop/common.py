"""Shared plumbing for the three shop services.

Every service exposes:
  * /metrics  - Prometheus metrics the Triage agent scrapes (requests, latency,
                calls to dependencies, deployed version)
  * /health   - liveness for Docker healthchecks
  * /admin/*  - fault and deploy hooks, reachable only inside the Docker network
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from contextlib import asynccontextmanager
from typing import AsyncIterator

import asyncpg
import httpx
from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
from prometheus_client import (
    CONTENT_TYPE_LATEST,
    Counter,
    Histogram,
    Info,
    generate_latest,
)
from pydantic import BaseModel, Field

SERVICE = os.environ.get("SERVICE_NAME", "unknown")
log = logging.getLogger(SERVICE)
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

_BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.0, 5.0, 10.0)

REQUESTS = Counter("app_requests", "Requests handled by this service", ["route", "code"])
LATENCY = Histogram("app_request_duration_seconds", "Request latency", ["route"], buckets=_BUCKETS)
DOWNSTREAM_REQUESTS = Counter(
    "app_downstream_requests", "Calls from this service to a dependency", ["target", "outcome"]
)
DOWNSTREAM_LATENCY = Histogram(
    "app_downstream_duration_seconds", "Latency of calls to a dependency", ["target"], buckets=_BUCKETS
)
VERSION = Info("app_version", "Currently deployed version of this service")


# A "bad config" fault is written here. The container's filesystem survives a
# restart, so this fault (unlike the in-memory one) is not fixed by restarting.
PERSISTED_FAULT = "/tmp/triage-fault.json"


class RuntimeState:
    """In-memory state. A container restart resets it, like a real process restart."""

    def __init__(self) -> None:
        self.version = os.environ.get("APP_VERSION", "v1")
        self.injected_latency_ms = 0
        self.deploy_history: list[dict] = []
        try:
            with open(PERSISTED_FAULT) as f:
                self.injected_latency_ms = int(json.load(f).get("latency_ms", 0))
        except (OSError, ValueError):
            pass


state = RuntimeState()
VERSION.info({"version": state.version})


class FaultIn(BaseModel):
    latency_ms: int = Field(ge=0, le=30_000)
    persist: bool = False


class DeployIn(BaseModel):
    version: str = Field(min_length=1, max_length=32)


def _untracked(path: str) -> bool:
    return path in ("/metrics", "/health") or path.startswith("/admin")


def install_common(app: FastAPI) -> None:
    @app.middleware("http")
    async def track(request: Request, call_next):
        path = request.url.path
        if _untracked(path):
            return await call_next(request)

        start = time.perf_counter()
        if state.injected_latency_ms:
            # Simulates a degraded process (thread starvation, GC pauses, leak).
            await asyncio.sleep(state.injected_latency_ms / 1000)
        try:
            response = await call_next(request)
            code = response.status_code
        except Exception as exc:  # unhandled bug inside a handler
            log.exception("unhandled error on %s", path)
            response = JSONResponse({"error": "internal", "detail": str(exc)}, status_code=500)
            code = 500
        route = getattr(request.scope.get("route"), "path", path)
        REQUESTS.labels(route, str(code)).inc()
        LATENCY.labels(route).observe(time.perf_counter() - start)
        return response

    @app.get("/metrics", include_in_schema=False)
    async def metrics() -> Response:
        return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)

    @app.get("/health", include_in_schema=False)
    async def health() -> dict:
        return {"service": SERVICE, "status": "ok", "version": state.version}

    @app.post("/admin/fault")
    async def set_fault(body: FaultIn) -> dict:
        state.injected_latency_ms = body.latency_ms
        if body.persist and body.latency_ms:
            with open(PERSISTED_FAULT, "w") as f:
                json.dump({"latency_ms": body.latency_ms}, f)
        else:
            try:
                os.remove(PERSISTED_FAULT)
            except FileNotFoundError:
                pass
        log.warning("fault set: latency_ms=%s persist=%s", body.latency_ms, body.persist)
        return {"latency_ms": state.injected_latency_ms}

    @app.post("/admin/deploy")
    async def deploy(body: DeployIn) -> dict:
        previous = state.version
        state.version = body.version
        state.deploy_history.append({"from": previous, "to": body.version, "at": time.time()})
        VERSION.info({"version": state.version})
        log.warning("deployed %s -> %s", previous, body.version)
        return {"previous": previous, "current": state.version}

    @app.get("/admin/state")
    async def admin_state() -> dict:
        return {
            "service": SERVICE,
            "version": state.version,
            "injected_latency_ms": state.injected_latency_ms,
            "deploy_history": state.deploy_history,
        }


@asynccontextmanager
async def track_dependency(target: str) -> AsyncIterator[None]:
    """Wrap a call to a dependency so its outcome and latency are recorded."""
    start = time.perf_counter()
    outcome = "ok"
    try:
        yield
    except Exception:
        outcome = "error"
        raise
    finally:
        DOWNSTREAM_REQUESTS.labels(target, outcome).inc()
        DOWNSTREAM_LATENCY.labels(target).observe(time.perf_counter() - start)


async def call_service(
    client: httpx.AsyncClient, target: str, method: str, url: str, **kwargs
) -> httpx.Response:
    async with track_dependency(target):
        response = await client.request(method, url, **kwargs)
        response.raise_for_status()
        return response


async def connect_db(retries: int = 30) -> asyncpg.Pool:
    dsn = os.environ["DATABASE_URL"]
    for attempt in range(1, retries + 1):
        try:
            return await asyncpg.create_pool(dsn, min_size=2, max_size=10, command_timeout=5)
        except Exception as exc:  # database still starting
            log.info("waiting for database (%s/%s): %s", attempt, retries, exc)
            await asyncio.sleep(2)
    raise RuntimeError("database not reachable")
