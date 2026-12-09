"""Fire drills: Triage tests itself and earns (or loses) autonomy from the result.

A drill injects a known fault, lets the engine detect and diagnose it exactly
as it would a real incident, then scores the call against the ground truth:

  pass           right root cause, right action, and the system recovered
  wrong_root     blamed the wrong component
  wrong_action   right component, wrong fix
  not_recovered  right call on paper, but the fix did not restore health
  missed         never detected or never diagnosed
  aborted        the system was not healthy enough to start (not scored)

While a drill is waiting for approval, the drill runner plays the referee: it
approves a correct proposal and declines a wrong one, so a wrong diagnosis
never gets "fixed" by accident. If the class has already earned autonomy, the
engine acts on its own, as it would in a real incident, and the drill checks
whether that was right.

The engine never sees the expected answer; only this module reads it.
"""

from __future__ import annotations

import asyncio
import logging
import statistics
import time

from .autonomy import Autonomy
from .chaos import FAULTS, Chaos
from .engine import Engine
from .store import Store

log = logging.getLogger("triage.drills")

REFEREE = "drill referee"


class Busy(Exception):
    pass


class DrillRunner:
    def __init__(self, engine: Engine, chaos: Chaos, store: Store, autonomy: Autonomy,
                 verify_seconds: float, detect_timeout: float = 60.0) -> None:
        self.engine = engine
        self.chaos = chaos
        self.store = store
        self.autonomy = autonomy
        self.verify_seconds = verify_seconds
        self.detect_timeout = detect_timeout
        self.current: dict | None = None
        self.campaign: dict | None = None
        self._task: asyncio.Task | None = None
        self._lock = asyncio.Lock()

    # ------------------------------------------------------------ helpers
    async def _until(self, cond, timeout: float, every: float = 0.5) -> bool:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if cond():
                return True
            await asyncio.sleep(every)
        return cond()

    def _has_traffic(self, minimum: float = 1.0) -> bool:
        """With no requests there is nothing to detect, so a drill would prove nothing."""
        r = self.engine.report
        return bool(r) and all(r.nodes[s].rps >= minimum for s in self.engine.s.services if s in r.nodes)

    def _healthy(self) -> bool:
        e = self.engine
        return (e.incident_id is None and e.healthy_ticks >= e.detector.baselines.warmup
                and e.healthy_streak >= 4 and self._has_traffic())

    def _phase(self, phase: str) -> None:
        if self.current:
            self.current["phase"] = phase

    # --------------------------------------------------------------- drill
    async def run_one(self, fault: str) -> dict:
        if fault not in FAULTS:
            raise KeyError(fault)
        if self._lock.locked():
            raise Busy("a drill is already running")
        async with self._lock:
            return await self._run(fault)

    async def _run(self, fault: str) -> dict:
        truth = FAULTS[fault]
        if self.engine.incident_id is not None:
            raise Busy("an incident is open; drills wait until it is resolved")
        self.current = {"fault": fault, "phase": "preparing", "started_at": time.time(), "drill_id": None}
        drill_id = None
        try:
            await self.chaos.reset()
            self._phase("waiting for a healthy baseline with traffic")
            if not await self._until(self._healthy, 120):
                drill_id = self.store.start_drill(fault, truth["expected_root"], truth["expected_action"])
                self.store.update_drill(drill_id, ended_at=time.time(), outcome="aborted",
                                        detail="system was not healthy, or had no traffic, before the drill")
                return self.store.get_drill(drill_id)

            drill_id = self.store.start_drill(fault, truth["expected_root"], truth["expected_action"])
            self.current["drill_id"] = drill_id
            self.engine.drill_id = drill_id
            t0 = time.time()
            self._phase("fault injected, watching")
            await self.chaos.inject(fault)
            result = await self._observe(fault, drill_id, t0)
        except Exception as exc:
            log.exception("drill failed")
            result = {"outcome": "aborted", "detail": f"drill error: {exc}"}
        finally:
            self.engine.drill_id = None
            self._phase("cleaning up")
            try:
                await self.chaos.reset()
            except Exception:
                log.exception("reset after drill failed")
            # Let the drill's incident close before anything else starts.
            await self._until(lambda: self.engine.incident_id is None, 90)
            self.current = None
        if drill_id is None:
            return result
        self.store.update_drill(drill_id, ended_at=time.time(), **result)
        row = self.store.get_drill(drill_id) or {}
        log.warning("drill %s %s: %s", drill_id, fault, row.get("outcome"))
        return row

    async def _observe(self, fault: str, drill_id: int, t0: float) -> dict:
        truth = FAULTS[fault]
        store, engine = self.store, self.engine

        def ours() -> dict | None:
            if engine.incident_id is None or engine.incident_drill != drill_id:
                return None
            return store.get_incident(engine.incident_id)

        seen: dict = {}

        def diagnosed() -> bool:
            inc = ours()
            if inc:
                seen["inc"] = inc
            return bool(inc and inc.get("diagnosed_at"))

        await self._until(diagnosed, self.detect_timeout)
        inc = seen.get("inc")
        res: dict = {"incident_id": inc["id"] if inc else None}
        if inc:
            res["detect_s"] = round(inc["detected_at"] - t0, 1)
        if not inc and not any(n.rps >= 1 for n in (engine.report.nodes.values() if engine.report else [])):
            res.update(outcome="aborted", detail="no traffic reached the services during the drill")
            return res
        if not inc or not inc.get("diagnosed_at"):
            res.update(outcome="missed", klass=truth["expected_class"],
                       detail="no incident was opened" if not inc else "the incident was never diagnosed")
            self._score(res, drill_id)
            return res

        d = inc["diagnosis"]
        auto = (inc.get("autonomy") or {}).get("mode") == "auto"
        res.update(diagnose_s=round(inc["diagnosed_at"] - t0, 1), diagnosed_root=d["root"],
                   diagnosed_action=d["action"]["type"], klass=inc["hypothesis"], autonomous=int(auto))
        root_ok = d["root"] == truth["expected_root"]
        action_ok = d["action"]["type"] == truth["expected_action"]
        executable = d["action"]["type"] in ("restart", "rollback")

        if inc["status"] == "awaiting_approval":
            self._phase("referee reviewing the proposal")
            if root_ok and action_ok:
                out = await engine.approve(inc["id"], REFEREE)
                if not out.ok:
                    res.update(outcome="aborted", detail=f"fix was {out.outcome}: {out.detail}")
                    return res
            else:
                await engine.deny(inc["id"], REFEREE)

        if not root_ok:
            res.update(outcome="wrong_root",
                       detail=f"blamed {d['root']}, actual cause was {truth['expected_root']}")
        elif not action_ok:
            res.update(outcome="wrong_action",
                       detail=f"proposed {d['action']['type']}, expected {truth['expected_action']}")
        elif executable:
            self._phase("verifying the fix")
            done = await self._until(
                lambda: (store.get_incident(inc["id"]) or {}).get("verified") is not None,
                self.verify_seconds + 30, every=1.0)
            final = store.get_incident(inc["id"]) or {}
            if done and final.get("verified") == 1:
                res.update(outcome="pass", recover_s=round(final["resolved_at"] - t0, 1),
                           detail=f"{d['action']['type']} {d['root']} restored health"
                                  + (" (applied autonomously)" if auto else ""))
            else:
                res.update(outcome="not_recovered",
                           detail=f"{d['action']['type']} {d['root']} ran but the system stayed unhealthy")
        else:
            res.update(outcome="pass", detail="correctly escalated to a human")
        self._score(res, drill_id)
        return res

    def _score(self, res: dict, drill_id: int) -> None:
        if res.get("klass") and res["outcome"] not in ("aborted",):
            self.autonomy.record(res["klass"], res["outcome"] == "pass", "drill",
                                 incident_id=res.get("incident_id"), drill_id=drill_id,
                                 detail=res.get("detail", ""))

    # ------------------------------------------------------------ campaign
    def start_campaign(self, rounds: int, faults: list[str]) -> dict:
        if self.campaign and self.campaign["running"]:
            raise Busy("a drill campaign is already running")
        if self._lock.locked():
            raise Busy("a drill is already running")
        unknown = [f for f in faults if f not in FAULTS]
        if unknown:
            raise KeyError(unknown[0])
        last = self.store.list_drills(1)[0]
        self.campaign = {
            "running": True, "stopping": False, "rounds": rounds, "faults": faults,
            "total": rounds * len(faults), "done": 0, "started_at": time.time(), "ended_at": None,
            "first_drill_id": (last[0]["id"] if last else 0) + 1, "error": None,
        }
        self._task = asyncio.create_task(self._campaign())
        return self.campaign

    async def _campaign(self) -> None:
        c = self.campaign
        try:
            for _ in range(c["rounds"]):
                for fault in c["faults"]:
                    if c["stopping"]:
                        return
                    try:
                        await self.run_one(fault)
                    except Busy as exc:
                        c["error"] = str(exc)
                        return
                    c["done"] += 1
        finally:
            c["running"], c["ended_at"] = False, time.time()

    def stop(self) -> bool:
        if self.campaign and self.campaign["running"]:
            self.campaign["stopping"] = True
            return True
        return False

    async def schedule(self, interval: float) -> None:
        """Optional: one drill every `interval` seconds, cycling through the faults, only when healthy."""
        faults = list(FAULTS)
        i = 0
        while True:
            await asyncio.sleep(interval)
            if self._lock.locked() or (self.campaign and self.campaign["running"]) or not self._healthy():
                continue
            try:
                await self.run_one(faults[i % len(faults)])
            except Exception:
                log.exception("scheduled drill failed")
            i += 1

    def view(self) -> dict:
        return {"current": self.current, "campaign": self.campaign}


def summarize(drills: list[dict]) -> list[dict]:
    """Per-fault scorecard, plus an 'all' row."""
    def row(name: str, rs: list[dict]) -> dict:
        scored = [r for r in rs if r["outcome"] != "aborted"]
        med = lambda k: round(statistics.median(v), 1) if (v := [r[k] for r in scored if r.get(k) is not None]) else None  # noqa: E731
        return {
            "fault": name, "drills": len(scored),
            "detected": sum(1 for r in scored if r.get("detect_s") is not None),
            "root_correct": sum(1 for r in scored if r.get("diagnosed_root") == r["expected_root"]),
            "action_correct": sum(1 for r in scored if r.get("diagnosed_action") == r["expected_action"]),
            "passed": sum(1 for r in scored if r["outcome"] == "pass"),
            "autonomous": sum(1 for r in scored if r.get("autonomous")),
            "median_detect_s": med("detect_s"), "median_diagnose_s": med("diagnose_s"),
            "median_recover_s": med("recover_s"),
        }
    faults = [f for f in FAULTS if any(d["fault"] == f for d in drills)]
    rows = [row(f, [d for d in drills if d["fault"] == f]) for f in faults]
    if drills:
        rows.append(row("all", drills))
    return rows
