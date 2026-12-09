from triage.metrics import Rates, Window

SERVICES = ["frontend-api", "orders", "payments"]
DATASTORES = ["postgres", "redis"]
TOPOLOGY = {
    "frontend-api": {"orders", "redis"},
    "orders": {"payments", "postgres"},
    "payments": {"postgres"},
}


def rates(lat=20.0, err=0.0, count=30.0) -> Rates:
    return Rates(rps=count / 6, error_ratio=err, latency_ms=lat, count=count)


def healthy_windows() -> dict[str, Window]:
    return {
        "frontend-api": Window(rates(40), {"orders": rates(35), "redis": rates(1)}),
        "orders": Window(rates(30), {"payments": rates(10), "postgres": rates(3)}),
        "payments": Window(rates(8), {"postgres": rates(3)}),
    }


ALL_UP = {s: True for s in SERVICES}
