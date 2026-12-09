"""Evaluation harness: run fire drills and write a scorecard.

    docker compose exec agent python -m triage.eval --rounds 5

This uses the same fire drills that earn Triage its autonomy (see drills.py),
so the published numbers and the trust ledger come from one mechanism. Each
drill resets all faults, waits for a healthy baseline, injects one fault, lets
the engine detect and diagnose it, approves a correct proposal (or declines a
wrong one), and checks that the system actually recovered.

Fire-drill actions don't count toward the restart-loop limit, so back-to-back
rounds need no special configuration.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timezone

import httpx

OUTCOME = {"pass": "pass", "wrong_root": "wrong root", "wrong_action": "wrong action",
           "not_recovered": "fix did not work", "missed": "missed", "aborted": "not scored"}


def _s(x: float | None) -> str:
    return "-" if x is None else f"{x:.1f}s"


def table(rows: list[dict]) -> str:
    out = [
        "| Fault | Drills | Detected | Root cause #1 | Correct action | Passed (recovered) | Median detect | Median diagnose | Median recover |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        n = r["drills"]
        name = "**all**" if r["fault"] == "all" else r["fault"]
        out.append(f"| {name} | {n} | {r['detected']}/{n} | {r['root_correct']}/{n} | {r['action_correct']}/{n} | "
                   f"{r['passed']}/{n} | {_s(r['median_detect_s'])} | {_s(r['median_diagnose_s'])} | "
                   f"{_s(r['median_recover_s'])} |")
    return "\n".join(out)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default=os.environ.get("AGENT_URL", "http://localhost:8080"))
    ap.add_argument("--rounds", "--trials", type=int, default=3, help="drills per fault (default 3)")
    ap.add_argument("--faults", default="all", help="comma-separated fault ids, or 'all'")
    ap.add_argument("--out", default=os.path.join(os.environ.get("DATA_DIR", "/data"), "eval"))
    args = ap.parse_args()

    http = httpx.Client(base_url=args.url, timeout=30.0)
    faults = None if args.faults == "all" else [f.strip() for f in args.faults.split(",")]
    r = http.post("/api/drills/campaign", json={"rounds": args.rounds, "faults": faults})
    if r.status_code != 200:
        print(f"could not start drills: {r.status_code} {r.text}", file=sys.stderr)
        return 2
    campaign = r.json()
    first = campaign["first_drill_id"]
    print(f"running {campaign['total']} drills (ids from {first}) ...", flush=True)

    seen: set[int] = set()
    while True:
        view = http.get("/api/drills", params={"limit": 100}).json()
        for d in sorted(view["items"], key=lambda d: d["id"]):
            if d["id"] >= first and d["outcome"] and d["id"] not in seen:
                seen.add(d["id"])
                print(f"  #{d['id']} {d['fault']}: {OUTCOME.get(d['outcome'], d['outcome'])}"
                      f" (diagnose {_s(d['diagnose_s'])}, recover {_s(d['recover_s'])}) {d['detail'] or ''}",
                      flush=True)
        c = view.get("campaign") or {}
        if not c.get("running"):
            if c.get("error"):
                print(f"stopped early: {c['error']}", file=sys.stderr)
            break
        time.sleep(3)

    rows = http.get("/api/drills/summary", params={"since_id": first - 1}).json()["rows"]
    trust = http.get("/api/trust").json()
    md = table(rows)
    trust_md = "\n".join(
        ["| Class | Right | Trust | Status |", "|---|---|---|---|"]
        + [f"| {c['label']} | {c['successes']}/{c['records']} | {c['lower_bound']:.0%} | {c['level']} |"
           for c in trust["classes"]]
    )
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    os.makedirs(args.out, exist_ok=True)
    drills = [d for d in http.get("/api/drills", params={"limit": 100}).json()["items"] if d["id"] >= first]
    with open(os.path.join(args.out, f"results-{stamp}.json"), "w") as f:
        json.dump({"summary": rows, "drills": drills, "trust": trust["classes"]}, f, indent=2)
    with open(os.path.join(args.out, f"results-{stamp}.md"), "w") as f:
        f.write(f"# Triage evaluation ({stamp} UTC, {args.rounds} drills per fault)\n\n{md}\n\n"
                f"## Trust after this run\n\n{trust_md}\n")
    print("\n" + md + "\n\n" + trust_md)
    print(f"\nSaved to {args.out}/results-{stamp}.json and .md")
    return 0


if __name__ == "__main__":
    sys.exit(main())
