"""Decides, per incident, whether Triage may act on its own.

Modes (AUTONOMY env var):
  off     every fix waits for a human (the safe default of most tools)
  earned  a fix runs automatically only if Triage has earned trust for that
          class of failure (see trust.py); otherwise it waits for a human
  always  every executable fix runs automatically (guardrails still apply)

`record()` is the only way evidence enters the ledger. It notices when a
class crosses the threshold in either direction and logs a promotion or a
demotion, so the trust history explains every change in behaviour.
"""

from __future__ import annotations

from dataclasses import dataclass

from .store import Store
from .trust import CLASSES, TrustPolicy, TrustState, evaluate

MODES = ("off", "earned", "always")


@dataclass
class Decision:
    mode: str          # auto | approval | escalate
    klass: str
    level: str
    reason: str
    trust: dict | None

    def to_dict(self) -> dict:
        return {"mode": self.mode, "class": self.klass, "level": self.level,
                "reason": self.reason, "trust": self.trust}


class Autonomy:
    def __init__(self, store: Store, policy: TrustPolicy, mode: str = "earned") -> None:
        if mode not in MODES:
            raise ValueError(f"AUTONOMY must be one of {MODES}, got {mode!r}")
        self.store = store
        self.policy = policy
        self.mode = mode

    def state(self, klass: str) -> TrustState:
        held = klass in self.store.holds()
        return evaluate(klass, self.store.outcomes(klass, self.policy.window), self.policy, held)

    def states(self) -> list[dict]:
        holds = self.store.holds()
        counts = self.store.evidence_counts()
        out = []
        for klass in CLASSES:
            st = evaluate(klass, self.store.outcomes(klass, self.policy.window), self.policy, klass in holds)
            d = st.to_dict()
            d["sources"] = counts.get(klass, {})
            d["hold"] = holds.get(klass)
            out.append(d)
        return out

    def decide(self, hypothesis: str, action_type: str) -> Decision:
        st = self.state(hypothesis)
        trust = st.to_dict()
        if action_type not in ("restart", "rollback"):
            return Decision("escalate", hypothesis, st.level, "No automatic fix exists for this; escalated.", trust)
        if self.mode == "off":
            return Decision("approval", hypothesis, st.level, "Autonomy is off; every fix needs approval.", trust)
        if self.mode == "always":
            return Decision("auto", hypothesis, st.level,
                            "Autonomy is set to 'always'; fix applied without approval.", trust)
        if st.level == "autonomous":
            return Decision("auto", hypothesis, st.level, "Earned autonomy: " + st.reason, trust)
        return Decision("approval", hypothesis, st.level, "Needs approval: " + st.reason, trust)

    def record(self, klass: str, ok: bool, source: str, incident_id: int | None = None,
               drill_id: int | None = None, detail: str = "") -> TrustState:
        if klass not in CLASSES:
            return self.state(klass)
        before = self.state(klass)
        self.store.add_evidence(klass, ok, source, incident_id, drill_id, detail)
        after = self.state(klass)
        if before.level != "autonomous" and after.level == "autonomous":
            self.store.add_trust_event(klass, "promoted", f"Earned autonomy. {after.reason}")
        elif before.level == "autonomous" and after.level != "autonomous":
            self.store.add_trust_event(
                klass, "demoted",
                f"Lost autonomy after a wrong call ({source}: {detail or 'no detail'}). Fixes need approval again.",
            )
        return after

    def hold(self, klass: str, actor: str, on: bool) -> None:
        if klass not in CLASSES:
            raise KeyError(klass)
        self.store.set_hold(klass, actor, on)
        self.store.add_trust_event(klass, "held" if on else "released",
                                   f"{actor} {'put the class on hold' if on else 'released the hold'}")
