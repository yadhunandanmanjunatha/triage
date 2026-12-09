"""frontend-api: the public entry point. Caches the catalogue in Redis and
forwards checkouts to orders."""

from __future__ import annotations

import json
import os
from contextlib import asynccontextmanager

import httpx
import redis.asyncio as redis
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .common import call_service, install_common, track_dependency

ORDERS_URL = os.environ.get("ORDERS_URL", "http://orders:8000")
REDIS_URL = os.environ.get("REDIS_URL", "redis://redis:6379/0")


class CheckoutIn(BaseModel):
    product_id: int
    quantity: int = Field(default=1, ge=1, le=10)


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.http = httpx.AsyncClient(timeout=httpx.Timeout(4.0, connect=1.0))
    app.state.cache = redis.from_url(REDIS_URL, socket_timeout=1.0)
    yield
    await app.state.http.aclose()
    await app.state.cache.aclose()


app = FastAPI(title="frontend-api", lifespan=lifespan)
install_common(app)


@app.get("/api/products")
async def products() -> list[dict]:
    try:
        async with track_dependency("redis"):
            cached = await app.state.cache.get("products")
    except redis.RedisError:
        cached = None  # cache is optional; fall through to orders
    if cached:
        return json.loads(cached)

    try:
        response = await call_service(app.state.http, "orders", "GET", f"{ORDERS_URL}/products")
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"orders unavailable: {type(exc).__name__}") from exc
    items = response.json()
    try:
        async with track_dependency("redis"):
            await app.state.cache.setex("products", 5, json.dumps(items))
    except redis.RedisError:
        pass
    return items


@app.post("/api/checkout")
async def checkout(body: CheckoutIn) -> dict:
    try:
        response = await call_service(
            app.state.http, "orders", "POST", f"{ORDERS_URL}/orders", json=body.model_dump()
        )
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f"orders returned {exc.response.status_code}") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"orders unavailable: {type(exc).__name__}") from exc
    return response.json()
