"""Scenario tests: the four demo faults, as the detector and ranker see them."""

from helpers import ALL_UP, DATASTORES, SERVICES, TOPOLOGY, healthy_windows, rates
from triage.detector import Baselines, Detector
from triage.metrics import Window
from triage.rca import Change, diagnose

NOW = 1_000.0


def trained_detector() -> Detector:
    d = Detector(SERVICES, DATASTORES, Baselines(warmup=5))
    w = healthy_windows()
    for _ in range(10):
        report = d.evaluate(NOW, w, ALL_UP, {})
        d.learn(report, w)
    return d


def run(windows, up=ALL_UP, changes=()):
    d = trained_detector()
    report = d.evaluate(NOW, windows, up, {"orders": "v2"})
    return report, diagnose(report, TOPOLOGY, list(changes), NOW, 600)


def test_healthy_system_has_no_incident():
    d = trained_detector()
    report = d.evaluate(NOW, healthy_windows(), ALL_UP, {})
    assert report.anomalous == set()
    assert diagnose(report, TOPOLOGY, [], NOW, 600) is None


def test_payments_crash_is_root_and_restart_proposed():
    w = healthy_windows()
    w["orders"] = Window(rates(30, err=0.5), {"payments": rates(2, err=1.0), "postgres": rates(3)})
    w["frontend-api"] = Window(rates(40, err=0.5), {"orders": rates(35, err=0.5), "redis": rates(1)})
    w["payments"] = None
    report, diag = run(w, up={**ALL_UP, "payments": False})
    assert diag.root == "payments"
    assert diag.hypothesis == "crash"
    assert diag.action["type"] == "restart"
    assert set(diag.impact) == {"orders", "frontend-api"}
    roles = {s.node: s.role for s in diag.suspects}
    assert roles["orders"] == "symptom" and roles["frontend-api"] == "symptom"


def test_payments_slow_points_at_payments_not_its_callers():
    w = healthy_windows()
    w["payments"] = Window(rates(1500), {"postgres": rates(3)})
    w["orders"] = Window(rates(1530), {"payments": rates(1510), "postgres": rates(3)})
    w["frontend-api"] = Window(rates(1540), {"orders": rates(1535), "redis": rates(1)})
    _, diag = run(w)
    assert diag.root == "payments"
    assert diag.hypothesis == "degraded_process"
    assert diag.action["type"] == "restart"


def test_bad_deploy_suggests_rollback_to_previous_version():
    w = healthy_windows()
    w["orders"] = Window(rates(30, err=0.4), {"payments": rates(10), "postgres": rates(3)})
    w["frontend-api"] = Window(rates(40, err=0.4), {"orders": rates(35, err=0.4), "redis": rates(1)})
    _, diag = run(w, changes=[Change("orders", "v1", "v2", NOW - 20)])
    assert diag.root == "orders"
    assert diag.hypothesis == "bad_deploy"
    assert diag.action == {
        "type": "rollback",
        "target": "orders",
        "params": {"to_version": "v1", "from_version": "v2"},
        "reason": diag.action["reason"],
    }


def test_slow_database_is_escalated_not_auto_fixed():
    w = healthy_windows()
    w["payments"] = Window(rates(820), {"postgres": rates(810)})
    w["orders"] = Window(rates(3200, err=0.1), {"payments": rates(830), "postgres": rates(2400)})
    w["frontend-api"] = Window(rates(3300, err=0.1), {"orders": rates(3250, err=0.1), "redis": rates(1)})
    _, diag = run(w)
    assert diag.root == "postgres"
    assert diag.hypothesis == "dependency_degraded"
    assert diag.action["type"] == "escalate"


def test_old_deploy_outside_window_is_not_blamed():
    w = healthy_windows()
    w["orders"] = Window(rates(30, err=0.4), {"payments": rates(10), "postgres": rates(3)})
    _, diag = run(w, changes=[Change("orders", "v1", "v2", NOW - 3600)])
    assert diag.root == "orders"
    assert diag.hypothesis == "degraded_process"


def test_low_traffic_is_ignored():
    d = trained_detector()
    w = healthy_windows()
    w["orders"] = Window(rates(5000, err=1.0, count=2), {})
    report = d.evaluate(NOW, w, ALL_UP, {})
    assert "orders" not in report.anomalous
