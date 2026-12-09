"""Root-cause ranking over the service dependency graph.

Idea: when something breaks, every caller upstream of it looks broken too.
An anomalous node whose own dependencies are also anomalous is probably a
*symptom*; an anomalous node whose dependencies are all healthy is a *root
candidate*. Candidates are then scored by how bad they look, whether they were
just changed (deployed), and how much of the graph their failure explains.
"""

from __future__ import annotations

from collections import deque
from dataclasses import asdict, dataclass, field

from .detector import HealthReport


@dataclass
class Change:
    node: str
    from_version: str | None
    to_version: str | None
    at: float


@dataclass
class Suspect:
    node: str
    score: float
    role: str  # root | symptom
    reason: str
    explained_by: list[str] = field(default_factory=list)
    findings: list[dict] = field(default_factory=list)


@dataclass
class Diagnosis:
    root: str
    hypothesis: str  # crash | bad_deploy | degraded_process | dependency_degraded
    confidence: float
    suspects: list[Suspect]
    impact: list[str]
    action: dict

    def to_dict(self) -> dict:
        return {
            "root": self.root,
            "hypothesis": self.hypothesis,
            "confidence": round(self.confidence, 2),
            "suspects": [asdict(s) for s in self.suspects],
            "impact": self.impact,
            "action": self.action,
        }


def _upstream(node: str, reverse: dict[str, set[str]]) -> set[str]:
    seen: set[str] = set()
    queue = deque([node])
    while queue:
        cur = queue.popleft()
        for caller in reverse.get(cur, ()):
            if caller not in seen:
                seen.add(caller)
                queue.append(caller)
    return seen


def diagnose(
    report: HealthReport,
    topology: dict[str, set[str]],
    changes: list[Change],
    now: float,
    change_window: float,
) -> Diagnosis | None:
    anomalous = report.anomalous
    if not anomalous:
        return None

    reverse: dict[str, set[str]] = {}
    for caller, targets in topology.items():
        for t in targets:
            reverse.setdefault(t, set()).add(caller)

    recent: dict[str, Change] = {}
    for ch in sorted(changes, key=lambda c: c.at):
        if now - ch.at <= change_window:
            recent[ch.node] = ch

    suspects: list[Suspect] = []
    for name in anomalous:
        node = report.nodes[name]
        bad_deps = sorted(d for d in topology.get(name, ()) if d in anomalous)
        is_root = node.status == "down" or not bad_deps
        blast = len(_upstream(name, reverse) & anomalous)
        score = node.severity + 0.5 * blast
        reasons = [f.describe() for f in node.findings[:3]]
        if node.status == "down":
            score += 3
        if name in recent:
            ch = recent[name]
            score += 2
            reasons.append(f"deployed {ch.from_version} -> {ch.to_version} {int(now - ch.at)}s ago")
        if blast:
            reasons.append(f"explains problems in {blast} upstream service(s)")
        if not is_root:
            score *= 0.3
            reasons.append(f"its own dependencies are failing: {', '.join(bad_deps)}")
        suspects.append(
            Suspect(
                node=name,
                score=round(score, 2),
                role="root" if is_root else "symptom",
                reason="; ".join(reasons),
                explained_by=bad_deps if not is_root else [],
                findings=[f.to_dict() for f in node.findings],
            )
        )

    suspects.sort(key=lambda s: (s.role != "root", -s.score, s.node))
    top = suspects[0]
    roots = [s for s in suspects if s.role == "root"]
    if len(roots) > 1:
        confidence = roots[0].score / (roots[0].score + roots[1].score)
    else:
        confidence = 0.9
    confidence = max(0.5, min(confidence, 0.99))

    node = report.nodes[top.node]
    kinds = {f.kind for f in node.findings}
    if node.kind == "datastore":
        hypothesis = "dependency_degraded"
        action = {
            "type": "escalate",
            "target": top.node,
            "params": {},
            "reason": f"{top.node} is a shared datastore; no safe automated fix. Page the database owner.",
        }
    elif node.status == "down":
        hypothesis = "crash"
        action = {
            "type": "restart",
            "target": top.node,
            "params": {},
            "reason": f"{top.node} stopped responding; restarting its container should bring it back.",
        }
    elif top.node in recent and "errors" in kinds and recent[top.node].from_version:
        ch = recent[top.node]
        hypothesis = "bad_deploy"
        action = {
            "type": "rollback",
            "target": top.node,
            "params": {"to_version": ch.from_version, "from_version": ch.to_version},
            "reason": f"errors began after {top.node} moved to {ch.to_version}; roll back to {ch.from_version}.",
        }
    else:
        hypothesis = "degraded_process"
        action = {
            "type": "restart",
            "target": top.node,
            "params": {},
            "reason": f"{top.node} is slow or failing while its dependencies are healthy; a restart clears a degraded process.",
        }

    impact = sorted(_upstream(top.node, reverse) & anomalous)
    return Diagnosis(
        root=top.node,
        hypothesis=hypothesis,
        confidence=confidence,
        suspects=suspects,
        impact=impact,
        action=action,
    )
