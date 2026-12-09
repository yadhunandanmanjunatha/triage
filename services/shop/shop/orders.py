"""orders: owns the product catalogue and orders; calls payments to charge."""

from __future__ import annotations

import os
import random
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .common import call_service, connect_db, install_common, state, track_dependency

PAYMENTS_URL = os.environ.get("PAYMENTS_URL", "http://payments:8000")

PRODUCTS = [
    ("Steel water bottle", 34900),
    ("Cotton tote bag", 19900),
    ("Wireless mouse", 79900),
    ("Notebook pack", 24900),
    ("Desk lamp", 129900),
]


class OrderIn(BaseModel):
    product_id: int
    quantity: int = Field(ge=1, le=10)


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.db = await connect_db()
    async with app.state.db.acquire() as conn:
        await conn.execute(
            """CREATE TABLE IF NOT EXISTS products (
                   id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL, price_paise INTEGER NOT NULL)"""
        )
        await conn.execute(
            """CREATE TABLE IF NOT EXISTS orders (
                   id SERIAL PRIMARY KEY,
                   product_id INTEGER NOT NULL REFERENCES products(id),
                   quantity INTEGER NOT NULL,
                   status TEXT NOT NULL,
                   created_at TIMESTAMPTZ NOT NULL DEFAULT now())"""
        )
        await conn.executemany(
            "INSERT INTO products (name, price_paise) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING",
            PRODUCTS,
        )
    app.state.http = httpx.AsyncClient(timeout=httpx.Timeout(3.0, connect=1.0))
    yield
    await app.state.http.aclose()
    await app.state.db.close()


app = FastAPI(title="orders", lifespan=lifespan)
install_common(app)


@app.get("/products")
async def products() -> list[dict]:
    async with track_dependency("postgres"):
        rows = await app.state.db.fetch("SELECT id, name, price_paise FROM products ORDER BY id")
    return [dict(r) for r in rows]


@app.post("/orders")
async def create_order(body: OrderIn) -> dict:
    if state.version == "v2" and random.random() < 0.4:
        # The "bad release": v2 forgot a field that some code paths still read.
        raise RuntimeError("v2 regression: order.currency is None")

    async with track_dependency("postgres"):
        price = await app.state.db.fetchval("SELECT price_paise FROM products WHERE id = $1", body.product_id)
        if price is None:
            raise HTTPException(404, "unknown product")
        order_id = await app.state.db.fetchval(
            "INSERT INTO orders (product_id, quantity, status) VALUES ($1, $2, 'pending') RETURNING id",
            body.product_id,
            body.quantity,
        )

    try:
        payment = await call_service(
            app.state.http,
            "payments",
            "POST",
            f"{PAYMENTS_URL}/charge",
            json={"order_id": order_id, "amount_paise": price * body.quantity},
        )
    except httpx.HTTPError as exc:
        async with track_dependency("postgres"):
            await app.state.db.execute("UPDATE orders SET status = 'payment_failed' WHERE id = $1", order_id)
        raise HTTPException(502, f"payments unavailable: {type(exc).__name__}") from exc

    async with track_dependency("postgres"):
        await app.state.db.execute("UPDATE orders SET status = 'paid' WHERE id = $1", order_id)
    return {"order_id": order_id, "status": "paid", "payment": payment.json()}
