"""HTTP API for the incident console and the evaluation harness."""

from __future__ import annotations

import asyncio
import logging
import os
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from .actions import Guardrails, Remediator
from .autonomy import Autonomy
from .chaos import FAULTS, Chaos
from .config import settings
from .detector import Detector
from .docker_client import DockerClient
from .drills import Busy, DrillRunner, summarize
from .engine import Engine
from .store import Store
from .trust import CLASSES, TrustPolicy

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")


class ActorIn(BaseModel):
    actor: str = Field(default="console-user", min_length=1, max_length=64)


class HoldIn(ActorIn):
    on: bool


class CampaignIn(BaseModel):
    rounds: int = Field(default=1, ge=1, le=50)
    faults: list[str] | None = None  # default: every fault


@asynccontextmanager
async def lifespan(app: FastAPI):
    store = Store(os.path.join(settings.data_dir, "triage.db"))
    store.abort_unfinished_drills()
    http = httpx.AsyncClient(timeout=5.0)
    docker = DockerClient(settings.docker_url, settings.compose_project)
    guardrails = Guardrails(
        store, settings.services, settings.max_actions_per_target,
        settings.action_window_seconds, settings.action_cooldown_seconds,
    )
    remediator = Remediator(guardrails, docker, http, settings.service_url)
    policy = TrustPolicy(settings.trust_threshold, settings.trust_z, settings.trust_min_streak, settings.trust_window)
    autonomy = Autonomy(store, policy, settings.autonomy)
    engine = Engine(settings, store, Detector(settings.services, settings.datastores), remediator, docker, http,
                    autonomy)
    chaos = Chaos(store, docker, http, settings.toxiproxy_url, settings.service_url)
    drills = DrillRunner(engine, chaos, store, autonomy, settings.verify_seconds)
    app.state.store, app.state.engine, app.state.chaos = store, engine, chaos
    app.state.autonomy, app.state.drills, app.state.policy = autonomy, drills, policy
    tasks = [asyncio.create_task(engine.run())]
    if settings.drill_interval_seconds > 0:
        tasks.append(asyncio.create_task(drills.schedule(settings.drill_interval_seconds)))
    yield
    for task in tasks:
        task.cancel()
    await http.aclose()
    await docker.close()


app = FastAPI(title="Triage agent", lifespan=lifespan)


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok"}


@app.get("/api/status")
async def status() -> dict:
    return app.state.engine.status()


@app.get("/api/incidents")
async def incidents(limit: int = Query(10, ge=1, le=100), offset: int = Query(0, ge=0)) -> dict:
    items, total = app.state.store.list_incidents(limit, offset)
    for i in items:
        i.pop("report_md", None)
    return {"items": items, "total": total, "limit": limit, "offset": offset}


@app.get("/api/incidents/{incident_id}")
async def incident(incident_id: int) -> dict:
    inc = app.state.store.get_incident(incident_id)
    if not inc:
        raise HTTPException(404, "incident not found")
    return inc


@app.get("/api/incidents/{incident_id}/report", response_class=PlainTextResponse)
async def report(incident_id: int) -> str:
    inc = app.state.store.get_incident(incident_id)
    if not inc:
        raise HTTPException(404, "incident not found")
    return inc.get("report_md") or app.state.engine.build_report(incident_id)


@app.post("/api/incidents/{incident_id}/approve")
async def approve(incident_id: int, body: ActorIn) -> dict:
    result = await app.state.engine.approve(incident_id, body.actor)
    if result.outcome == "blocked" and result.detail == "incident is not waiting for approval":
        raise HTTPException(409, result.detail)
    return {"ok": result.ok, "outcome": result.outcome, "detail": result.detail}


@app.post("/api/incidents/{incident_id}/deny")
async def deny(incident_id: int, body: ActorIn) -> dict:
    if not await app.state.engine.deny(incident_id, body.actor):
        raise HTTPException(409, "incident is not waiting for approval")
    return {"ok": True}


@app.get("/api/audit")
async def audit(limit: int = Query(10, ge=1, le=100), offset: int = Query(0, ge=0)) -> dict:
    items, total = app.state.store.list_audit(limit, offset)
    return {"items": items, "total": total, "limit": limit, "offset": offset}


@app.get("/api/chaos")
async def chaos_list() -> dict:
    return {
        "faults": [{"id": k, **{f: v[f] for f in ("label", "description")}} for k, v in FAULTS.items()],
        "log": app.state.store.list_chaos(),
    }


@app.get("/api/chaos/expected")
async def chaos_expected() -> dict:
    """Ground truth for the evaluation harness. The engine never reads this."""
    return {k: {"root": v["expected_root"], "action": v["expected_action"]} for k, v in FAULTS.items()}


@app.post("/api/chaos/reset")
async def chaos_reset() -> dict:
    return {"done": await app.state.chaos.reset()}


@app.post("/api/chaos/{fault}")
async def chaos_inject(fault: str) -> dict:
    if fault not in FAULTS:
        raise HTTPException(404, "unknown fault")
    if app.state.drills.current:
        raise HTTPException(409, "a fire drill is running; wait for it to finish")
    try:
        detail = await app.state.chaos.inject(fault)
    except Exception as exc:
        raise HTTPException(502, f"could not inject {fault}: {exc}") from exc
    return {"fault": fault, "detail": detail}


# ------------------------------------------------------------ earned autonomy
@app.get("/api/trust")
async def trust() -> dict:
    p = app.state.policy
    return {
        "mode": app.state.autonomy.mode,
        "policy": {"threshold": p.threshold, "confidence_z": p.z, "min_streak": p.min_streak, "window": p.window},
        "classes": app.state.autonomy.states(),
        "events": app.state.store.list_trust_events(20),
        "evidence": app.state.store.list_evidence(20),
    }


@app.post("/api/trust/reset")
async def trust_reset() -> dict:
    """Forget every trust record, so autonomy has to be earned again from zero."""
    app.state.store.reset_trust()
    return {"ok": True}


@app.post("/api/trust/{klass}/hold")
async def trust_hold(klass: str, body: HoldIn) -> dict:
    if klass not in CLASSES:
        raise HTTPException(404, "unknown failure class")
    app.state.autonomy.hold(klass, body.actor, body.on)
    return {"ok": True, "state": app.state.autonomy.state(klass).to_dict()}


@app.get("/api/drills")
async def drills(limit: int = Query(10, ge=1, le=100), offset: int = Query(0, ge=0)) -> dict:
    items, total = app.state.store.list_drills(limit, offset)
    return {"items": items, "total": total, "limit": limit, "offset": offset, **app.state.drills.view()}


@app.get("/api/drills/summary")
async def drills_summary(since_id: int = Query(0, ge=0)) -> dict:
    return {"rows": summarize(app.state.store.all_drills(since_id))}


@app.post("/api/drills/campaign")
async def drills_campaign(body: CampaignIn) -> dict:
    faults = body.faults or list(FAULTS)
    try:
        return app.state.drills.start_campaign(body.rounds, faults)
    except KeyError as exc:
        raise HTTPException(404, f"unknown fault {exc}") from exc
    except Busy as exc:
        raise HTTPException(409, str(exc)) from exc


@app.post("/api/drills/stop")
async def drills_stop() -> dict:
    return {"stopping": app.state.drills.stop()}
