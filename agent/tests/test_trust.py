import json

import httpx
import pytest

from triage.actions import Guardrails, Remediator
from triage.autonomy import Autonomy
from triage.config import Settings
from triage.detector import Detector
from triage.engine import Engine
from triage.store import Store
from triage.trust import TrustPolicy, evaluate, needed_successes, wilson_lower

POLICY = TrustPolicy(threshold=0.8, z=1.2816, min_streak=5, window=50)


def test_wilson_is_cautious_with_little_evidence():
    assert wilson_lower(0, 0, POLICY.z) == 0
    assert wilson_lower(3, 3, POLICY.z) < 0.8      # 3/3 is not proof
    assert wilson_lower(7, 7, POLICY.z) >= 0.8     # 7/7 is
    assert wilson_lower(9, 10, POLICY.z) < wilson_lower(10, 10, POLICY.z)


def test_autonomy_is_earned_then_lost_on_one_mistake():
    outcomes = [True] * 6
    assert evaluate("crash", outcomes, POLICY).level == "supervised"
    assert needed_successes(outcomes, POLICY) == 1
    outcomes.append(True)
    assert evaluate("crash", outcomes, POLICY).level == "autonomous"
    outcomes.append(False)  # one wrong call
    st = evaluate("crash", outcomes, POLICY)
    assert st.level == "supervised" and st.streak == 0 and st.needed >= POLICY.min_streak


def test_datastore_class_is_never_autonomous_and_holds_win():
    assert evaluate("dependency_degraded", [True] * 40, POLICY).level == "locked"
    assert evaluate("crash", [True] * 40, POLICY, held=True).level == "held"


def test_window_forgets_old_records():
    policy = TrustPolicy(window=10)
    st = evaluate("crash", [False] * 30 + [True] * 10, policy)
    assert st.records == 10 and st.level == "autonomous"


def test_record_logs_promotion_and_demotion():
    store = Store(":memory:")
    auto = Autonomy(store, POLICY)
    for _ in range(7):
        auto.record("crash", True, "drill")
    auto.record("crash", False, "verify", detail="restart did not help")
    kinds = [e["kind"] for e in reversed(store.list_trust_events())]
    assert kinds == ["promoted", "demoted"]


@pytest.mark.parametrize("mode, earned, expected", [
    ("off", True, "approval"),
    ("earned", False, "approval"),
    ("earned", True, "auto"),
    ("always", False, "auto"),
])
def test_decide_by_mode(mode, earned, expected):
    store = Store(":memory:")
    auto = Autonomy(store, POLICY, mode)
    for _ in range(10 if earned else 2):
        store.add_evidence("crash", True, "drill")
    assert auto.decide("crash", "restart").mode == expected
    assert auto.decide("dependency_degraded", "escalate").mode == "escalate"


# ------------------------------------------------- engine: verify and undo
class FakeDocker:
    async def restart(self, service):
        pass


def make_engine(mode="earned", verify_seconds=30):
    store = Store(":memory:")
    calls = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append(json.loads(req.content or b"{}"))
        return httpx.Response(200, json={})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    guard = Guardrails(store, ["orders", "payments"], 3, 600, 20)
    settings = Settings(verify_seconds=verify_seconds)
    autonomy = Autonomy(store, POLICY, mode)
    eng = Engine(settings, store, Detector(["orders", "payments"], ["postgres"]),
                 Remediator(guard, FakeDocker(), http, lambda s: f"http://{s}"), FakeDocker(), http, autonomy)
    return eng, store, calls


def open_with(store, eng, hyp, action):
    inc = store.open_incident(1.0, 2.0)
    store.update_incident(inc, status="awaiting_approval", hypothesis=hyp,
                          diagnosis_json=json.dumps({"root": action["target"], "action": action}))
    eng.incident_id = inc
    return inc


async def test_failed_verification_undoes_rollback_and_demotes():
    eng, store, calls = make_engine()
    for _ in range(7):
        eng.autonomy.record("bad_deploy", True, "drill")
    action = {"type": "rollback", "target": "orders", "params": {"to_version": "v1", "from_version": "v2"}}
    inc = open_with(store, eng, "bad_deploy", action)
    assert (await eng.approve(inc, "alice")).ok
    await eng._verify_failed(inc, eng.verify["deadline"] + 1)
    i = store.get_incident(inc)
    assert i["status"] == "escalated" and i["verified"] == 0
    assert calls[-1] == {"version": "v2"}  # undo puts the original version back
    assert eng.autonomy.state("bad_deploy").level == "supervised"
    assert store.list_trust_events()[0]["kind"] == "demoted"


async def test_verified_fix_and_decline_feed_the_ledger():
    eng, store, _ = make_engine()
    inc = open_with(store, eng, "crash", {"type": "restart", "target": "payments", "params": {}})
    await eng.approve(inc, "alice")
    await eng._resolve(inc, eng.verify["at"] + 10)
    assert store.get_incident(inc)["verified"] == 1
    inc2 = open_with(store, eng, "crash", {"type": "restart", "target": "payments", "params": {}})
    await eng.deny(inc2, "bob")
    assert store.outcomes("crash", 10) == [True, False]
    sources = [e["source"] for e in reversed(store.list_evidence())]
    assert sources == ["human", "human"]


async def test_drill_incidents_do_not_score_themselves():
    eng, store, _ = make_engine()
    inc = open_with(store, eng, "crash", {"type": "restart", "target": "payments", "params": {}})
    eng.incident_drill = 99
    await eng.deny(inc, "drill referee")
    assert store.outcomes("crash", 10) == []


def test_drill_actions_do_not_count_toward_loop_limit():
    store = Store(":memory:")
    for _ in range(5):
        store.audit(1, "drill referee", "restart", "payments", {}, "executed", drill=True)
    assert store.executed_actions_since("payments", 0) == []


def test_drills_need_traffic_to_start():
    from types import SimpleNamespace

    from triage.drills import DrillRunner

    def runner(rps):
        nodes = {s: SimpleNamespace(rps=rps) for s in ("orders", "payments")}
        eng = SimpleNamespace(report=SimpleNamespace(nodes=nodes), s=SimpleNamespace(services=["orders", "payments"]),
                              incident_id=None, healthy_ticks=99, healthy_streak=9,
                              detector=SimpleNamespace(baselines=SimpleNamespace(warmup=10)))
        return DrillRunner(eng, None, None, None, verify_seconds=45)

    assert runner(5.0)._healthy()
    assert not runner(0.0)._healthy()
