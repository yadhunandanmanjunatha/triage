"""Fault injection for demos and the evaluation harness.

The diagnosis engine never reads this module or the chaos log: it sees only
metrics, container state and version changes, like it would in production.
`expected_*` fields exist only so drills and the harness can score it.
"""

from __future__ import annotations

import asyncio

import httpx

from .docker_client import DockerClient
from .store import Store

FAULTS: dict[str, dict] = {
    "payments_crash": {
        "label": "Crash payments",
        "description": "Stops the payments container, like a process crash.",
        "expected_root": "payments",
        "expected_action": "restart",
        "expected_class": "crash",
    },
    "payments_slow": {
        "label": "Slow down payments",
        "description": "Adds 1.5 s to every payments request, like thread starvation or a leak.",
        "expected_root": "payments",
        "expected_action": "restart",
        "expected_class": "degraded_process",
    },
    "payments_bad_config": {
        "label": "Bad config on payments",
        "description": "Same slowdown, but from a setting that survives restarts, so a restart won't fix it.",
        "expected_root": "payments",
        "expected_action": "restart",
        "expected_class": "degraded_process",
    },
    "orders_bad_deploy": {
        "label": "Bad deploy to orders",
        "description": "Deploys orders v2, which fails about 40% of checkouts.",
        "expected_root": "orders",
        "expected_action": "rollback",
        "expected_class": "bad_deploy",
    },
    "postgres_slow": {
        "label": "Slow database",
        "description": "Adds 800 ms network latency in front of Postgres.",
        "expected_root": "postgres",
        "expected_action": "escalate",
        "expected_class": "dependency_degraded",
    },
}

PG_TOXIC = "pg_latency"


class Chaos:
    def __init__(self, store: Store, docker: DockerClient, http: httpx.AsyncClient,
                 toxiproxy_url: str, service_url) -> None:
        self.store = store
        self.docker = docker
        self.http = http
        self.toxiproxy_url = toxiproxy_url
        self.service_url = service_url

    async def inject(self, fault: str) -> str:
        if fault not in FAULTS:
            raise KeyError(fault)
        if fault == "payments_crash":
            await self.docker.stop("payments")
            detail = "payments container stopped"
        elif fault == "payments_slow":
            r = await self.http.post(f"{self.service_url('payments')}/admin/fault", json={"latency_ms": 1500})
            r.raise_for_status()
            detail = "payments latency +1500 ms"
        elif fault == "payments_bad_config":
            r = await self.http.post(f"{self.service_url('payments')}/admin/fault",
                                     json={"latency_ms": 1500, "persist": True})
            r.raise_for_status()
            detail = "payments latency +1500 ms, persisted across restarts"
        elif fault == "orders_bad_deploy":
            r = await self.http.post(f"{self.service_url('orders')}/admin/deploy", json={"version": "v2"})
            r.raise_for_status()
            detail = "orders deployed v2"
        else:
            r = await self.http.post(
                f"{self.toxiproxy_url}/proxies/postgres/toxics",
                json={"name": PG_TOXIC, "type": "latency", "stream": "downstream",
                      "toxicity": 1.0, "attributes": {"latency": 800, "jitter": 100}},
            )
            if r.status_code not in (200, 409):
                r.raise_for_status()
            detail = "postgres latency +800 ms"
        self.store.log_chaos(fault, detail)
        return detail

    async def reset(self) -> list[str]:
        """Undo every fault. Each step is best effort so one failure doesn't block the rest."""
        done: list[str] = []
        r = await self.http.delete(f"{self.toxiproxy_url}/proxies/postgres/toxics/{PG_TOXIC}")
        if r.status_code in (200, 204):
            done.append("removed postgres latency")
        try:
            st = await self.docker.state("payments")
            if st.get("status") != "running":
                await self.docker.start("payments")
                done.append("started payments")
                await self._wait_up("payments")
        except Exception as exc:
            done.append(f"payments start failed: {exc}")
        for svc in ("payments", "orders", "frontend-api"):
            try:
                s = (await self.http.get(f"{self.service_url(svc)}/admin/state", timeout=2)).json()
            except Exception:
                continue
            if s.get("injected_latency_ms"):
                await self.http.post(f"{self.service_url(svc)}/admin/fault", json={"latency_ms": 0})
                done.append(f"cleared {svc} latency")
            if s.get("version") != "v1":
                await self.http.post(f"{self.service_url(svc)}/admin/deploy", json={"version": "v1"})
                done.append(f"redeployed {svc} v1")
        self.store.log_chaos("reset", "; ".join(done) or "nothing to undo")
        return done

    async def _wait_up(self, svc: str, timeout: float = 20.0) -> None:
        """Wait for a freshly started service so its faults can be cleared too."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while loop.time() < deadline:
            try:
                if (await self.http.get(f"{self.service_url(svc)}/health", timeout=1)).status_code == 200:
                    return
            except Exception:
                pass
            await asyncio.sleep(0.5)
