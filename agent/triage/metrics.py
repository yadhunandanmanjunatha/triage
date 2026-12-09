"""Turn a service's Prometheus /metrics text into a snapshot, and two snapshots
into windowed rates (requests/s, error ratio, mean latency)."""

from __future__ import annotations

from dataclasses import dataclass, field

from prometheus_client.parser import text_string_to_metric_families


@dataclass
class DepCounters:
    ok: float = 0.0
    error: float = 0.0
    lat_sum: float = 0.0
    lat_count: float = 0.0


@dataclass
class Snapshot:
    ts: float
    up: bool
    version: str | None = None
    requests: float = 0.0
    errors: float = 0.0  # 5xx responses
    lat_sum: float = 0.0
    lat_count: float = 0.0
    deps: dict[str, DepCounters] = field(default_factory=dict)


def parse_metrics(text: str, ts: float) -> Snapshot:
    snap = Snapshot(ts=ts, up=True)
    for family in text_string_to_metric_families(text):
        for s in family.samples:
            name, labels, value = s.name, s.labels, s.value
            if name == "app_requests_total":
                snap.requests += value
                if labels.get("code", "").startswith("5"):
                    snap.errors += value
            elif name == "app_request_duration_seconds_sum":
                snap.lat_sum += value
            elif name == "app_request_duration_seconds_count":
                snap.lat_count += value
            elif name == "app_downstream_requests_total":
                dep = snap.deps.setdefault(labels["target"], DepCounters())
                if labels.get("outcome") == "ok":
                    dep.ok += value
                else:
                    dep.error += value
            elif name == "app_downstream_duration_seconds_sum":
                snap.deps.setdefault(labels["target"], DepCounters()).lat_sum += value
            elif name == "app_downstream_duration_seconds_count":
                snap.deps.setdefault(labels["target"], DepCounters()).lat_count += value
            elif name == "app_version_info":
                snap.version = labels.get("version")
    return snap


@dataclass
class Rates:
    rps: float
    error_ratio: float
    latency_ms: float | None  # None when there was no traffic in the window
    count: float


@dataclass
class Window:
    service: Rates
    deps: dict[str, Rates]


def _delta(new: float, old: float) -> float:
    # A negative delta means the process restarted and its counters reset.
    return new if new < old else new - old


def _rates(count: float, errors: float, lat_sum: float, lat_count: float, seconds: float) -> Rates:
    return Rates(
        rps=count / seconds if seconds > 0 else 0.0,
        error_ratio=errors / count if count > 0 else 0.0,
        latency_ms=(lat_sum / lat_count * 1000) if lat_count > 0 else None,
        count=count,
    )


def window(old: Snapshot, new: Snapshot) -> Window:
    seconds = max(new.ts - old.ts, 1e-6)
    service = _rates(
        _delta(new.requests, old.requests),
        _delta(new.errors, old.errors),
        _delta(new.lat_sum, old.lat_sum),
        _delta(new.lat_count, old.lat_count),
        seconds,
    )
    deps: dict[str, Rates] = {}
    for target, cur in new.deps.items():
        prev = old.deps.get(target, DepCounters())
        ok = _delta(cur.ok, prev.ok)
        err = _delta(cur.error, prev.error)
        deps[target] = _rates(
            ok + err, err, _delta(cur.lat_sum, prev.lat_sum), _delta(cur.lat_count, prev.lat_count), seconds
        )
    return Window(service=service, deps=deps)
