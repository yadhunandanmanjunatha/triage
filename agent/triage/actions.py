"""Remediation with guardrails.

The diagnosis only *proposes* an action. This module decides whether it may
run: action allowlist, target allowlist (shop services only, never datastores
or the agent itself), a per-target cooldown and rate limit, and an audit row
for every attempt, including blocked and denied ones.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Protocol

import httpx

from .store import Store

EXECUTABLE = {"restart", "rollback"}


class Restarter(Protocol):
    async def restart(self, service: str) -> None: ...


@dataclass
class Outcome:
    ok: bool
    outcome: str  # executed | failed | blocked
    detail: str


class Guardrails:
    def __init__(self, store: Store, allowed_targets: list[str], max_actions: int,
                 window_seconds: float, cooldown_seconds: float) -> None:
        self.store = store
        self.allowed_targets = set(allowed_targets)
        self.max_actions = max_actions
        self.window_seconds = window_seconds
        self.cooldown_seconds = cooldown_seconds

    def check(self, action: dict, now: float | None = None, undo: bool = False) -> str | None:
        """Return a reason the action is blocked, or None if it may run.

        An undo (putting back what Triage itself just changed) skips the rate
        limit and cooldown, since it reverts an action rather than adding one;
        the action and target allowlists still apply.
        """
        now = now or time.time()
        kind, target = action.get("type"), action.get("target")
        if kind not in EXECUTABLE:
            return f"action {kind!r} is not executable; a human must handle it"
        if target not in self.allowed_targets:
            return f"target {target!r} is not on the remediation allowlist"
        if kind == "rollback" and not action.get("params", {}).get("to_version"):
            return "rollback needs a known previous version"
        if undo:
            return None
        recent = self.store.executed_actions_since(target, now - self.window_seconds)
        if len(recent) >= self.max_actions:
            return (f"{target} already had {len(recent)} automated actions in the last "
                    f"{int(self.window_seconds // 60)} min; stopping to avoid a restart loop")
        if recent and now - recent[-1]["ts"] < self.cooldown_seconds:
            return f"{target} was acted on {int(now - recent[-1]['ts'])}s ago; cooling down"
        return None


class Remediator:
    def __init__(self, guardrails: Guardrails, docker: Restarter, http: httpx.AsyncClient,
                 service_url) -> None:
        self.guardrails = guardrails
        self.docker = docker
        self.http = http
        self.service_url = service_url

    async def execute(self, incident_id: int | None, action: dict, actor: str, drill: bool = False,
                      undo: bool = False) -> Outcome:
        store = self.guardrails.store
        kind, target, params = action.get("type"), action.get("target", ""), action.get("params", {})
        blocked = self.guardrails.check(action, undo=undo)
        if blocked:
            store.audit(incident_id, actor, str(kind), target, params, "blocked", blocked, drill)
            return Outcome(False, "blocked", blocked)
        try:
            if kind == "restart":
                await self.docker.restart(target)
                detail = f"restarted container for {target}"
            else:  # rollback
                resp = await self.http.post(
                    f"{self.service_url(target)}/admin/deploy", json={"version": params["to_version"]}
                )
                resp.raise_for_status()
                detail = f"rolled {target} back to {params['to_version']}"
        except Exception as exc:
            store.audit(incident_id, actor, str(kind), target, params, "failed", str(exc), drill)
            return Outcome(False, "failed", str(exc))
        store.audit(incident_id, actor, str(kind), target, params, "executed", detail, drill)
        return Outcome(True, "executed", detail)
