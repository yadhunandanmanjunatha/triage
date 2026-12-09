"""Anomaly detection on service and dependency-edge signals.

Each signal (a service's own error ratio / latency, or a caller's view of one
dependency) keeps an exponentially weighted baseline learned while the system
is healthy. A signal is anomalous when it moves well past its baseline; before
a baseline has warmed up, fixed absolute thresholds apply.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .metrics import Rates, Window

MIN_COUNT = 3  # requests in the window before a ratio or mean means anything
LATENCY_FACTOR = 3.0
LATENCY_MIN_INCREASE_MS = 150.0
LATENCY_ABSOLUTE_MS = 500.0
ERROR_MIN_RATIO = 0.05
ERROR_MIN_INCREASE = 0.05
DOWN_SEVERITY = 10.0


@dataclass
class Finding:
    subject: str  # node name, or "caller->target" for an edge
    kind: str  # down | errors | latency
    value: float
    baseline: float | None
    severity: float

    def describe(self) -> str:
        if self.kind == "down":
            return f"{self.subject} is not responding to health scrapes"
        if self.kind == "errors":
            base = f" (normal {self.baseline:.0%})" if self.baseline is not None else ""
            return f"{self.subject} error rate {self.value:.0%}{base}"
        base = f" (normal {self.baseline:.0f} ms)" if self.baseline is not None else ""
        return f"{self.subject} latency {self.value:.0f} ms{base}"

    def to_dict(self) -> dict:
        return {
            "subject": self.subject,
            "kind": self.kind,
            "value": self.value,
            "baseline": self.baseline,
            "severity": round(self.severity, 2),
            "text": self.describe(),
        }


@dataclass
class NodeHealth:
    name: str
    kind: str  # service | datastore
    status: str  # ok | degraded | down
    rps: float = 0.0
    error_ratio: float = 0.0
    latency_ms: float | None = None
    version: str | None = None
    findings: list[Finding] = field(default_factory=list)

    @property
    def severity(self) -> float:
        return max((f.severity for f in self.findings), default=0.0)

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "kind": self.kind,
            "status": self.status,
            "rps": round(self.rps, 2),
            "error_ratio": round(self.error_ratio, 4),
            "latency_ms": None if self.latency_ms is None else round(self.latency_ms, 1),
            "version": self.version,
            "findings": [f.to_dict() for f in self.findings],
        }


@dataclass
class EdgeHealth:
    source: str
    target: str
    rps: float
    error_ratio: float
    latency_ms: float | None
    findings: list[Finding] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "source": self.source,
            "target": self.target,
            "rps": round(self.rps, 2),
            "error_ratio": round(self.error_ratio, 4),
            "latency_ms": None if self.latency_ms is None else round(self.latency_ms, 1),
            "anomalous": bool(self.findings),
        }


@dataclass
class HealthReport:
    ts: float
    nodes: dict[str, NodeHealth]
    edges: dict[tuple[str, str], EdgeHealth]

    @property
    def anomalous(self) -> set[str]:
        return {n for n, h in self.nodes.items() if h.status != "ok"}


class Baselines:
    """EWMA per signal key; returns None until `warmup` samples are seen."""

    def __init__(self, alpha: float = 0.1, warmup: int = 10) -> None:
        self.alpha = alpha
        self.warmup = warmup
        self._mean: dict[str, float] = {}
        self._n: dict[str, int] = {}

    def get(self, key: str) -> float | None:
        if self._n.get(key, 0) < self.warmup:
            return None
        return self._mean[key]

    def update(self, key: str, value: float) -> None:
        n = self._n.get(key, 0)
        self._mean[key] = value if n == 0 else (1 - self.alpha) * self._mean[key] + self.alpha * value
        self._n[key] = n + 1


def _check(subject: str, rates: Rates, base_err: float | None, base_lat: float | None) -> list[Finding]:
    if rates.count < MIN_COUNT:
        return []
    findings: list[Finding] = []
    err_base = base_err or 0.0
    if rates.error_ratio >= ERROR_MIN_RATIO and rates.error_ratio > err_base + ERROR_MIN_INCREASE:
        findings.append(Finding(subject, "errors", rates.error_ratio, base_err, 1 + rates.error_ratio * 10))
    lat = rates.latency_ms
    if lat is not None:
        if base_lat is None:
            anomalous = lat > LATENCY_ABSOLUTE_MS
            ref = LATENCY_ABSOLUTE_MS / LATENCY_FACTOR
        else:
            anomalous = lat > max(LATENCY_FACTOR * base_lat, base_lat + LATENCY_MIN_INCREASE_MS)
            ref = max(base_lat, 1.0)
        if anomalous:
            findings.append(Finding(subject, "latency", lat, base_lat, min(lat / ref, DOWN_SEVERITY - 1)))
    return findings


class Detector:
    def __init__(self, services: list[str], datastores: list[str], baselines: Baselines | None = None) -> None:
        self.services = services
        self.datastores = datastores
        self.baselines = baselines or Baselines()

    def evaluate(
        self,
        ts: float,
        windows: dict[str, Window | None],
        up: dict[str, bool],
        versions: dict[str, str | None],
    ) -> HealthReport:
        nodes: dict[str, NodeHealth] = {}
        edges: dict[tuple[str, str], EdgeHealth] = {}

        for svc in self.services:
            node = NodeHealth(name=svc, kind="service", status="ok", version=versions.get(svc))
            nodes[svc] = node
            if not up.get(svc, False):
                node.status = "down"
                node.findings.append(Finding(svc, "down", 1.0, None, DOWN_SEVERITY))
                continue
            win = windows.get(svc)
            if win is None:
                continue
            r = win.service
            node.rps, node.error_ratio, node.latency_ms = r.rps, r.error_ratio, r.latency_ms
            node.findings += _check(
                svc, r, self.baselines.get(f"{svc}:err"), self.baselines.get(f"{svc}:lat")
            )
            for target, dr in win.deps.items():
                key = f"{svc}->{target}"
                edge = EdgeHealth(svc, target, dr.rps, dr.error_ratio, dr.latency_ms)
                edge.findings = _check(
                    key, dr, self.baselines.get(f"{key}:err"), self.baselines.get(f"{key}:lat")
                )
                edges[(svc, target)] = edge
            if node.findings:
                node.status = "degraded"

        # Datastores are not scraped directly; callers' views of them stand in.
        for ds in self.datastores:
            incoming = [e for (s, t), e in edges.items() if t == ds]
            node = NodeHealth(name=ds, kind="datastore", status="ok")
            total = sum(e.rps for e in incoming)
            node.rps = total
            if total > 0:
                node.error_ratio = sum(e.error_ratio * e.rps for e in incoming) / total
                lats = [(e.latency_ms, e.rps) for e in incoming if e.latency_ms is not None]
                if lats:
                    node.latency_ms = sum(l * w for l, w in lats) / max(sum(w for _, w in lats), 1e-9)
            for e in incoming:
                node.findings += e.findings
            if node.findings:
                node.status = "degraded"
            nodes[ds] = node

        return HealthReport(ts=ts, nodes=nodes, edges=edges)

    def learn(self, report: HealthReport, windows: dict[str, Window | None]) -> None:
        """Fold healthy signals into the baselines. Call only outside incidents."""
        for svc in self.services:
            node = report.nodes.get(svc)
            win = windows.get(svc)
            if node is None or win is None or node.status != "ok":
                continue
            self._learn(svc, win.service)
            for target, dr in win.deps.items():
                edge = report.edges.get((svc, target))
                if edge is not None and not edge.findings:
                    self._learn(f"{svc}->{target}", dr)

    def _learn(self, key: str, r: Rates) -> None:
        if r.count < MIN_COUNT:
            return
        self.baselines.update(f"{key}:err", r.error_ratio)
        if r.latency_ms is not None:
            self.baselines.update(f"{key}:lat", r.latency_ms)
