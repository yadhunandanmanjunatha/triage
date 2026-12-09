"""The control loop: scrape -> detect -> diagnose -> propose -> (approve) -> fix -> resolve."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque
from datetime import datetime, timezone

import httpx

from . import explain
from .actions import Outcome, Remediator
from .autonomy import Autonomy
from .config import Settings
from .detector import Detector, HealthReport
from .docker_client import DockerClient
from .metrics import Snapshot, Window, parse_metrics, window
from .rca import Change, Diagnosis, diagnose
from .store import Store

log = logging.getLogger("triage.engine")

FOLLOW_UPS = {
    "crash": [
        "Find why the process exited (logs around the stop time, exit code, memory limits).",
        "Add a restart policy or orchestrator liveness probe so a crash self-heals.",
    ],
    "degraded_process": [
        "Profile the service under load to find the slow path (thread pool, GC, leaks).",
        "Add a latency SLO alert on this service so the slowdown is paged directly.",
    ],
    "bad_deploy": [
        "Add a canary stage so a release that raises the error rate is stopped automatically.",
        "Write a regression test for the failing code path before re-releasing.",
    ],
    "dependency_degraded": [
        "Check the datastore's own metrics (slow queries, connections, disk, network).",
        "Add timeouts and circuit breakers so callers fail fast instead of queueing.",
    ],
}


def _clock(ts: float | None) -> str:
    if not ts:
        return "-"
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%H:%M:%S UTC")


class Engine:
    def __init__(self, settings: Settings, store: Store, detector: Detector, remediator: Remediator,
                 docker: DockerClient, http: httpx.AsyncClient, autonomy: Autonomy) -> None:
        self.s = settings
        self.autonomy = autonomy
        self.store = store
        self.detector = detector
        self.remediator = remediator
        self.docker = docker
        self.http = http

        self.history: dict[str, deque[Snapshot]] = {
            svc: deque(maxlen=settings.window_ticks + 1) for svc in settings.services
        }
        self.failed_scrapes: dict[str, int] = {svc: 0 for svc in settings.services}
        self.versions: dict[str, str | None] = {}
        self.changes: list[Change] = []
        self.topology: dict[str, set[str]] = {}
        self.report: HealthReport | None = None
        self.series: deque[dict] = deque(maxlen=180)

        self.incident_id: int | None = None
        self.bad_streak = 0
        self.first_bad_ts: float | None = None
        self.good_streak = 0
        self.first_good_ts: float | None = None
        self.last_root: str | None = None
        self.stable_ticks = 0
        self.proposed = False
        self.healthy_ticks = 0
        self.healthy_streak = 0  # consecutive healthy ticks with no incident open
        # Set by the drill runner while a fire drill is running. The engine only
        # tags incidents with it; it never learns which fault was injected.
        self.drill_id: int | None = None
        self.incident_drill: int | None = None
        # After a fix runs: what to check, and by when the system must recover.
        self.verify: dict | None = None
        self._lock = asyncio.Lock()

    # ---------------------------------------------------------------- loop
    async def run(self) -> None:
        while True:
            started = time.monotonic()
            try:
                await self.tick()
            except Exception:
                log.exception("tick failed")
            await asyncio.sleep(max(0.0, self.s.tick_seconds - (time.monotonic() - started)))

    async def _scrape(self, svc: str, now: float) -> Snapshot:
        try:
            resp = await self.http.get(f"{self.s.service_url(svc)}/metrics", timeout=1.5)
            resp.raise_for_status()
            return parse_metrics(resp.text, now)
        except Exception:
            return Snapshot(ts=now, up=False)

    async def tick(self) -> None:
        now = time.time()
        snaps = await asyncio.gather(*(self._scrape(svc, now) for svc in self.s.services))
        async with self._lock:
            up: dict[str, bool] = {}
            windows: dict[str, Window | None] = {}
            for svc, snap in zip(self.s.services, snaps):
                if snap.up:
                    self.failed_scrapes[svc] = 0
                    self.history[svc].append(snap)
                    self._note_version(svc, snap.version, now)
                else:
                    self.failed_scrapes[svc] += 1
                # Two failed scrapes in a row before calling a service down.
                up[svc] = self.failed_scrapes[svc] < 2
                hist = self.history[svc]
                windows[svc] = window(hist[0], hist[-1]) if len(hist) >= 2 else None
                if windows[svc]:
                    for target, rates in windows[svc].deps.items():
                        if rates.count > 0:
                            self.topology.setdefault(svc, set()).add(target)

            report = self.detector.evaluate(now, windows, up, self.versions)
            self.report = report
            diag = diagnose(report, self.topology, self.changes, now, self.s.change_window_seconds)
            await self._lifecycle(now, report, diag)
            if self.incident_id is None and not report.anomalous:
                self.detector.learn(report, windows)
                self.healthy_ticks += 1
                self.healthy_streak += 1
            else:
                self.healthy_streak = 0
            self.series.append({
                "ts": now,
                "nodes": {
                    n: {"rps": round(h.rps, 2), "error_ratio": round(h.error_ratio, 4),
                        "latency_ms": None if h.latency_ms is None else round(h.latency_ms, 1),
                        "status": h.status}
                    for n, h in report.nodes.items()
                },
            })

    def _note_version(self, svc: str, version: str | None, now: float) -> None:
        prev = self.versions.get(svc)
        self.versions[svc] = version
        if prev is not None and version is not None and version != prev:
            self.changes.append(Change(svc, prev, version, now))
            self.changes = self.changes[-50:]
            if self.incident_id:
                self.store.add_event(self.incident_id, "change", f"{svc} version {prev} -> {version}", now)

    # ----------------------------------------------------------- lifecycle
    async def _lifecycle(self, now: float, report: HealthReport, diag: Diagnosis | None) -> None:
        anomalous = bool(report.anomalous)

        if self.incident_id is None:
            if not anomalous:
                self.bad_streak, self.first_bad_ts = 0, None
                return
            self.bad_streak += 1
            self.first_bad_ts = self.first_bad_ts or now
            if self.bad_streak < self.s.open_after_ticks:
                return
            self.incident_drill = self.drill_id
            self.incident_id = self.store.open_incident(self.first_bad_ts, now, self.incident_drill)
            self.verify = None
            findings = [f.describe() for n in report.anomalous for f in report.nodes[n].findings][:6]
            self.store.add_event(self.incident_id, "detected",
                                 "Anomaly detected: " + "; ".join(findings), now)
            if self.incident_drill:
                self.store.add_event(self.incident_id, "drill",
                                     f"This incident is part of fire drill #{self.incident_drill}.", now)
            self.proposed, self.last_root, self.stable_ticks = False, None, 0
            self.good_streak, self.first_good_ts = 0, None
            log.warning("incident %s opened", self.incident_id)

        inc = self.incident_id
        if self.verify and now > self.verify["deadline"]:
            await self._verify_failed(inc, now)
        if anomalous:
            self.good_streak, self.first_good_ts = 0, None
            if diag and not self.proposed:
                self.stable_ticks = self.stable_ticks + 1 if diag.root == self.last_root else 1
                self.last_root = diag.root
                self.store.update_incident(
                    inc, root=diag.root, hypothesis=diag.hypothesis, confidence=diag.confidence,
                    diagnosis_json=json.dumps(diag.to_dict()),
                )
                # Wait until the same root is ranked first on two ticks in a row.
                if self.stable_ticks >= 2:
                    await self._propose(inc, diag, now)
            return

        self.good_streak += 1
        self.first_good_ts = self.first_good_ts or now
        if self.good_streak >= self.s.resolve_after_ticks:
            await self._resolve(inc, self.first_good_ts)

    async def _propose(self, inc: int, diag: Diagnosis, now: float) -> None:
        self.proposed = True
        d = diag.to_dict()
        container = None
        if diag.hypothesis == "crash":
            try:
                container = await self.docker.state(diag.root)
            except Exception as exc:
                log.info("container state unavailable: %s", exc)
        decision = self.autonomy.decide(diag.hypothesis, diag.action["type"])
        escalate = decision.mode == "escalate"
        self.store.update_incident(
            inc,
            status="escalated" if escalate else "awaiting_approval",
            diagnosed_at=now,
            explanation=explain.rules_explanation(d, container),
            explanation_source="rules",
            autonomy_json=json.dumps(decision.to_dict()),
        )
        self.store.add_event(inc, "diagnosis",
                             f"Root cause: {diag.root} ({diag.hypothesis}), confidence {diag.confidence:.0%}", now)
        self.store.add_event(inc, "escalated" if escalate else "proposed", diag.action["reason"], now)
        if not escalate:
            self.store.add_event(inc, "autonomy", decision.reason, now)
        if self.s.llm_enabled:
            asyncio.create_task(self._llm_explain(inc, d, container))
        if decision.mode == "auto":
            await self._approve_locked(inc, "triage (autonomous)")

    async def _llm_explain(self, inc: int, d: dict, container: dict | None) -> None:
        text = await explain.llm_explanation(self.s.llm_model, d, container)
        if text:
            self.store.update_incident(inc, explanation=text, explanation_source="llm")

    async def _resolve(self, inc: int, recovered_at: float) -> None:
        if self.verify:
            v, self.verify = self.verify, None
            self.store.update_incident(inc, verified=1)
            self.store.add_event(inc, "verified",
                                 f"Fix verified: healthy {recovered_at - v['at']:.0f}s after {v['label']}.", recovered_at)
            self._evidence(inc, True, "human" if v["by_human"] else "verify",
                           f"{v['label']} fixed it (by {v['actor']})")
        current = self.store.get_incident(inc) or {}
        note = "" if current.get("action_at") or current.get("status") == "escalated" else \
            " (recovered before any action was taken)"
        self.store.update_incident(inc, status="resolved", resolved_at=recovered_at)
        self.store.add_event(inc, "resolved", "All services healthy again" + note, recovered_at)
        self.store.update_incident(inc, report_md=self.build_report(inc))
        log.warning("incident %s resolved", inc)
        self.incident_id = None
        self.bad_streak, self.first_bad_ts = 0, None
        self.good_streak, self.first_good_ts = 0, None
        self.proposed = False
        self.incident_drill = None

    async def _verify_failed(self, inc: int, now: float) -> None:
        """The fix ran but the system did not recover in time: undo it if possible, escalate, demote."""
        v, self.verify = self.verify, None
        self.store.update_incident(inc, status="escalated", verified=0)
        self.store.add_event(inc, "verify_failed",
                             f"Still unhealthy {now - v['at']:.0f}s after {v['label']}; the fix did not work.", now)
        action = v["action"]
        if action["type"] == "rollback" and action.get("params", {}).get("from_version"):
            undo = {"type": "rollback", "target": action["target"],
                    "params": {"to_version": action["params"]["from_version"]}}
            res = await self.remediator.execute(inc, undo, "triage (undo)", drill=bool(self.incident_drill), undo=True)
            self.store.add_event(inc, "undo",
                                 f"Undid the rollback: {res.detail}" if res.ok else f"Undo {res.outcome}: {res.detail}", now)
        else:
            self.store.add_event(inc, "escalated",
                                 "A restart cannot be undone; handing the incident to a human.", now)
        self._evidence(inc, False, "verify", f"{v['label']} did not restore health")

    def _evidence(self, inc: int, ok: bool, source: str, detail: str) -> None:
        """Real incidents feed the trust ledger here. Drills are scored by the drill runner,
        which knows the injected fault."""
        if self.incident_drill:
            return
        hyp = (self.store.get_incident(inc) or {}).get("hypothesis")
        if hyp:
            self.autonomy.record(hyp, ok, source, incident_id=inc, detail=detail)

    # ------------------------------------------------------------- actions
    async def approve(self, inc: int, actor: str) -> Outcome:
        async with self._lock:
            return await self._approve_locked(inc, actor)

    async def _approve_locked(self, inc: int, actor: str) -> Outcome:
        incident = self.store.get_incident(inc)
        if not incident or incident["status"] != "awaiting_approval" or not incident["diagnosis"]:
            return Outcome(False, "blocked", "incident is not waiting for approval")
        action = incident["diagnosis"]["action"]
        drill = bool(incident.get("drill_id"))
        result = await self.remediator.execute(inc, action, actor, drill=drill)
        now = time.time()
        if result.ok:
            by_human = "triage" not in actor
            self.store.update_incident(inc, status="remediating", action_at=now)
            self.store.add_event(
                inc, "action", f"{result.detail} ({'approved by ' + actor if by_human else 'applied automatically'})", now)
            if self.incident_id == inc:
                self.verify = {"deadline": now + self.s.verify_seconds, "at": now, "action": action,
                               "label": f"{action['type']} {action['target']}", "actor": actor, "by_human": by_human}
        else:
            self.store.update_incident(inc, status="escalated")
            self.store.add_event(inc, "escalated", f"Action {result.outcome}: {result.detail}", now)
        return result

    async def deny(self, inc: int, actor: str) -> bool:
        async with self._lock:
            incident = self.store.get_incident(inc)
            if not incident or incident["status"] != "awaiting_approval":
                return False
            action = incident["diagnosis"]["action"]
            self.store.audit(inc, actor, action["type"], action["target"], action.get("params", {}),
                             "denied", "operator declined the proposed action", bool(incident.get("drill_id")))
            self.store.update_incident(inc, status="escalated")
            self.store.add_event(inc, "escalated", f"{actor} declined the proposed action")
            if self.incident_id == inc:
                self._evidence(inc, False, "human", f"{actor} declined {action['type']} {action['target']}")
            return True

    # -------------------------------------------------------------- report
    def build_report(self, inc: int) -> str:
        i = self.store.get_incident(inc)
        if not i:
            return ""
        d = i["diagnosis"] or {}

        def rel(ts: float | None) -> str:
            return "-" if not ts else f"{_clock(ts)} (+{ts - i['started_at']:.0f}s)"

        lines = [
            f"# Incident #{i['id']}: {i.get('root') or 'unknown'} - {(i.get('hypothesis') or 'unclassified').replace('_', ' ')}",
            "",
            "| | |",
            "|---|---|",
            f"| First anomaly | {_clock(i['started_at'])} |",
            f"| Detected | {rel(i['detected_at'])} |",
            f"| Diagnosed | {rel(i.get('diagnosed_at'))} |",
            f"| Action taken | {rel(i.get('action_at'))} |",
            f"| Recovered | {rel(i.get('resolved_at'))} |",
            f"| Confidence | {(i.get('confidence') or 0):.0%} |",
            "",
            "## What happened",
            "",
            i.get("explanation") or "No diagnosis was produced.",
            "",
        ]
        if d.get("suspects"):
            lines += ["## Ranked suspects", "", "| # | Service | Role | Score | Why |", "|---|---|---|---|---|"]
            for n, s in enumerate(d["suspects"], 1):
                lines.append(f"| {n} | {s['node']} | {s['role']} | {s['score']} | {s['reason']} |")
            lines.append("")
        lines += ["## Timeline", ""]
        for e in i["events"]:
            lines.append(f"- **{_clock(e['ts'])}** [{e['kind']}] {e['message']}")
        actions, _ = self.store.list_audit(limit=20)
        mine = [a for a in actions if a["incident_id"] == inc]
        if mine:
            lines += ["", "## Actions", ""]
            for a in reversed(mine):
                lines.append(f"- {_clock(a['ts'])}: {a['action']} {a['target']} by {a['actor']} - {a['outcome']}: {a['detail']}")
        follow = FOLLOW_UPS.get(i.get("hypothesis") or "", [])
        if follow:
            lines += ["", "## Follow-ups", ""] + [f"- [ ] {f}" for f in follow]
        return "\n".join(lines) + "\n"

    # --------------------------------------------------------------- views
    def status(self) -> dict:
        r = self.report
        return {
            "ts": r.ts if r else None,
            "mode": "llm" if self.s.llm_enabled else "rules",
            "auto_remediate": self.s.autonomy == "always",
            "autonomy": self.s.autonomy,
            "drill_id": self.drill_id,
            "baselines_ready": self.healthy_ticks >= self.detector.baselines.warmup,
            "nodes": [h.to_dict() for h in r.nodes.values()] if r else [],
            "edges": [e.to_dict() for e in r.edges.values()] if r else [],
            "topology": {k: sorted(v) for k, v in self.topology.items()},
            "open_incident_id": self.incident_id,
            "series": list(self.series),
        }
