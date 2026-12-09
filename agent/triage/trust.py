"""Earned autonomy: how much Triage trusts itself, per kind of failure.

Every time Triage handles a failure we record whether it got it right:

* **fire drills**: Triage injects a known fault into itself, so the right
  answer is known. Right = correct root cause, correct action, and (for a fix)
  the system actually recovered afterwards.
* **real incidents**: a human approved the fix and the system recovered
  (right), a human declined the fix (wrong), or a fix ran but the system did
  not recover (wrong).

Records are grouped by the *diagnosed* failure class (crash, bad deploy, ...),
because that is what Triage knows when it decides whether to act alone. The
question it answers is "when I say *crash*, how often am I right?".

Trust is the Wilson lower confidence bound of the success rate over the most
recent records: a cautious estimate that stays low until there is enough
evidence. 3 out of 3 is not trusted; 12 out of 12 is. A class becomes
autonomous only when

1. the lower bound is at or above the threshold, and
2. the most recent `min_streak` records are all successes,

so a single mistake immediately takes autonomy away (self-demotion) and it has
to be earned back with a fresh run of correct calls. Datastore problems are
never autonomous: there is no safe automatic fix for a shared datastore.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass

CLASSES: dict[str, dict] = {
    "crash": {"label": "Service crashed", "fix": "restart"},
    "degraded_process": {"label": "Degraded process", "fix": "restart"},
    "bad_deploy": {"label": "Bad deploy", "fix": "rollback"},
    "dependency_degraded": {"label": "Datastore degraded", "fix": "escalate", "locked": True},
}


@dataclass(frozen=True)
class TrustPolicy:
    threshold: float = 0.8  # lower bound needed for autonomy
    z: float = 1.2816       # one-sided 90% confidence
    min_streak: int = 5     # consecutive successes needed after any mistake
    window: int = 50        # only the most recent records count


@dataclass
class TrustState:
    klass: str
    label: str
    fix: str
    level: str           # autonomous | supervised | locked | held
    records: int
    successes: int
    rate: float | None
    lower_bound: float
    streak: int          # consecutive successes at the end
    needed: int | None   # more consecutive successes needed to earn autonomy (None if not applicable)
    reason: str

    def to_dict(self) -> dict:
        d = asdict(self)
        d["class"] = d.pop("klass")
        return d


def wilson_lower(successes: int, n: int, z: float) -> float:
    if n == 0:
        return 0.0
    p = successes / n
    z2 = z * z
    centre = p + z2 / (2 * n)
    margin = z * math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))
    return max(0.0, (centre - margin) / (1 + z2 / n))


def _streak(outcomes: list[bool]) -> int:
    n = 0
    for ok in reversed(outcomes):
        if not ok:
            break
        n += 1
    return n


def _qualifies(outcomes: list[bool], policy: TrustPolicy) -> bool:
    recent = outcomes[-policy.window:]
    return (wilson_lower(sum(recent), len(recent), policy.z) >= policy.threshold
            and _streak(recent) >= policy.min_streak)


def needed_successes(outcomes: list[bool], policy: TrustPolicy, limit: int = 500) -> int | None:
    """How many more successes in a row would earn autonomy."""
    trial = list(outcomes)
    for k in range(limit + 1):
        if _qualifies(trial, policy):
            return k
        trial.append(True)
    return None


def evaluate(klass: str, outcomes: list[bool], policy: TrustPolicy, held: bool = False) -> TrustState:
    """outcomes: oldest first."""
    meta = CLASSES.get(klass, {"label": klass, "fix": "?"})
    recent = outcomes[-policy.window:]
    n, s = len(recent), sum(recent)
    lower = wilson_lower(s, n, policy.z)
    streak = _streak(recent)
    rate = s / n if n else None
    base = dict(klass=klass, label=meta["label"], fix=meta["fix"], records=n, successes=s,
                rate=rate, lower_bound=round(lower, 3), streak=streak)

    if meta.get("locked"):
        return TrustState(**base, level="locked", needed=None,
                          reason="No safe automatic fix for a shared datastore; always escalated to a human.")
    if held:
        return TrustState(**base, level="held", needed=None,
                          reason="An operator put this class on hold; every fix needs approval.")
    if _qualifies(recent, policy):
        return TrustState(**base, level="autonomous", needed=0,
                          reason=f"Right {s} of the last {n} (trust {lower:.0%} ≥ {policy.threshold:.0%}) "
                                 f"and the last {streak} in a row; fixes are applied automatically.")
    need = needed_successes(recent, policy)
    if n == 0:
        why = "No track record yet."
    elif streak < policy.min_streak and n > streak:
        last = "the last call was wrong" if streak == 0 else f"only {streak} right since the last mistake"
        why = f"Right {s} of {n}, but {last}; needs {policy.min_streak} right in a row."
    else:
        why = f"Right {s} of {n}; trust {lower:.0%} is below {policy.threshold:.0%}."
    more = f" About {need} more correct call(s) in a row to earn autonomy." if need else ""
    return TrustState(**base, level="supervised", needed=need, reason=why + more)
