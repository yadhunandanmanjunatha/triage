"""payments: records a charge for an order."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from pydantic import BaseModel, Field

from .common import connect_db, install_common, track_dependency


class ChargeIn(BaseModel):
    order_id: int
    amount_paise: int = Field(gt=0)


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.db = await connect_db()
    async with app.state.db.acquire() as conn:
        await conn.execute(
            """CREATE TABLE IF NOT EXISTS payments (
                   id SERIAL PRIMARY KEY,
                   order_id INTEGER NOT NULL,
                   amount_paise INTEGER NOT NULL,
                   created_at TIMESTAMPTZ NOT NULL DEFAULT now())"""
        )
    yield
    await app.state.db.close()


app = FastAPI(title="payments", lifespan=lifespan)
install_common(app)


@app.post("/charge")
async def charge(body: ChargeIn) -> dict:
    async with track_dependency("postgres"):
        payment_id = await app.state.db.fetchval(
            "INSERT INTO payments (order_id, amount_paise) VALUES ($1, $2) RETURNING id",
            body.order_id,
            body.amount_paise,
        )
    return {"payment_id": payment_id, "status": "captured"}
