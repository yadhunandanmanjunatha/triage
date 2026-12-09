from triage.metrics import parse_metrics, window

TEXT_1 = """
# TYPE app_requests_total counter
app_requests_total{route="/orders",code="200"} 90.0
app_requests_total{route="/orders",code="500"} 10.0
# TYPE app_request_duration_seconds histogram
app_request_duration_seconds_bucket{route="/orders",le="+Inf"} 100.0
app_request_duration_seconds_count{route="/orders"} 100.0
app_request_duration_seconds_sum{route="/orders"} 5.0
# TYPE app_downstream_requests_total counter
app_downstream_requests_total{target="payments",outcome="ok"} 50.0
app_downstream_requests_total{target="payments",outcome="error"} 0.0
# TYPE app_downstream_duration_seconds histogram
app_downstream_duration_seconds_bucket{target="payments",le="+Inf"} 50.0
app_downstream_duration_seconds_count{target="payments"} 50.0
app_downstream_duration_seconds_sum{target="payments"} 1.0
# TYPE app_version_info gauge
app_version_info{version="v1"} 1.0
"""

TEXT_2 = (
    TEXT_1.replace('code="200"} 90.0', 'code="200"} 150.0')
    .replace('code="500"} 10.0', 'code="500"} 30.0')
    .replace('_count{route="/orders"} 100.0', '_count{route="/orders"} 180.0')
    .replace('_sum{route="/orders"} 5.0', '_sum{route="/orders"} 13.0')
    .replace('outcome="error"} 0.0', 'outcome="error"} 10.0')
    .replace('version="v1"', 'version="v2"')
)


def test_parse_snapshot():
    s = parse_metrics(TEXT_1, 100.0)
    assert s.requests == 100 and s.errors == 10
    assert s.lat_count == 100 and s.lat_sum == 5.0
    assert s.deps["payments"].ok == 50
    assert s.version == "v1"


def test_window_rates():
    w = window(parse_metrics(TEXT_1, 100.0), parse_metrics(TEXT_2, 106.0))
    assert w.service.count == 80
    assert round(w.service.rps, 2) == round(80 / 6, 2)
    assert w.service.error_ratio == 20 / 80
    assert round(w.service.latency_ms) == 100  # 8 s / 80 requests
    assert w.deps["payments"].error_ratio == 1.0  # 10 new calls, all errors


def test_counter_reset_after_restart_uses_new_totals():
    old = parse_metrics(TEXT_2, 100.0)
    new = parse_metrics(TEXT_1, 106.0)  # smaller counters: the process restarted
    w = window(old, new)
    assert w.service.count == 100
    assert w.service.error_ratio == 0.1
