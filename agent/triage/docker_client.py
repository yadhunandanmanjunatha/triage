"""Minimal Docker Engine API client.

It talks to a docker-socket-proxy that only allows listing/inspecting
containers and start/stop/restart. Creating containers, exec, images,
volumes and networks are all refused by the proxy.
"""

from __future__ import annotations

import json

import httpx


class DockerError(RuntimeError):
    pass


class DockerClient:
    def __init__(self, base_url: str, project: str) -> None:
        self.project = project
        self._http = httpx.AsyncClient(base_url=base_url, timeout=15.0)

    async def close(self) -> None:
        await self._http.aclose()

    async def find(self, service: str) -> dict:
        filters = {
            "label": [
                f"com.docker.compose.project={self.project}",
                f"com.docker.compose.service={service}",
            ]
        }
        resp = await self._http.get("/containers/json", params={"all": "1", "filters": json.dumps(filters)})
        if resp.status_code != 200:
            raise DockerError(f"list containers failed: HTTP {resp.status_code}")
        items = resp.json()
        if not items:
            raise DockerError(f"no container for service {service!r}")
        return items[0]

    async def state(self, service: str) -> dict:
        container = await self.find(service)
        resp = await self._http.get(f"/containers/{container['Id']}/json")
        if resp.status_code != 200:
            raise DockerError(f"inspect failed: HTTP {resp.status_code}")
        st = resp.json().get("State", {})
        return {
            "status": st.get("Status"),
            "exit_code": st.get("ExitCode"),
            "started_at": st.get("StartedAt"),
            "finished_at": st.get("FinishedAt"),
            "health": (st.get("Health") or {}).get("Status"),
        }

    async def _post(self, service: str, verb: str, **params) -> None:
        container = await self.find(service)
        resp = await self._http.post(f"/containers/{container['Id']}/{verb}", params=params)
        if resp.status_code not in (204, 304):
            raise DockerError(f"{verb} {service} failed: HTTP {resp.status_code} {resp.text[:200]}")

    async def restart(self, service: str) -> None:
        await self._post(service, "restart", t=2)

    async def stop(self, service: str) -> None:
        await self._post(service, "stop", t=0)

    async def start(self, service: str) -> None:
        await self._post(service, "start")
