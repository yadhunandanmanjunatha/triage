# Triage

**An incident-response agent for microservices that earns the right to fix
things on its own.** Triage watches a running system, notices when something
breaks, works out *which* service is the real cause (not just the loudest one),
explains it, and proposes a fix: restart or rollback.

Whether it may apply that fix without asking is not a setting someone flips.
Triage **runs fire drills on itself**, keeps a track record for every kind of
failure, and acts alone only on the kinds it has *proven* it handles correctly.
After every fix it checks that the system actually recovered; if not, it undoes
what it can, hands the incident to a human, and **demotes itself**.

Everything runs locally with one command: `docker compose up`.

---

## The problem

Modern apps are split into many small services that call each other. When one
of them fails, every service that depends on it starts failing too, and the
on-call engineer sees a wall of red. Most of an outage is spent **finding the
cause**, not fixing it: the first alerts usually point at the service users
talk to, which is often just a symptom.

Tools that detect and diagnose this already exist. What teams still refuse to
do is let them *fix* things automatically, because nobody can show that the
automation is right on *their* system. Auto-remediation is usually a single
on/off switch, set on faith.

Triage automates the first stretch (detect → root cause → safe fix → verify
recovery → incident report) and replaces the on/off switch with **autonomy
earned from measured evidence, per kind of failure**.

## What it does

| Step | How |
|---|---|
| **Watch** | Scrapes every service's metrics every 2 s: request rate, error rate, latency, and the latency/errors of each call it makes to a dependency. |
| **Learn the map** | Builds the dependency graph (who calls whom) from live traffic. Nothing is hand-configured. |
| **Detect** | Learns a baseline per signal while the system is healthy and flags signals that move far past it. Two bad ticks in a row open an incident. |
| **Find the root cause** | An anomalous service whose own dependencies are also anomalous is a *symptom*; one whose dependencies are healthy is a *root candidate*. Candidates are ranked by severity, by recent deploys, and by how much of the outage they explain. |
| **Propose a fix** | Crash → restart. Bad deploy → roll back to the previous version. Degraded process → restart. Datastore problem → escalate to a human (no safe automatic fix). |
| **Earn autonomy** | Fire drills inject known faults and score each call. Real incidents count too: an approved fix that worked, a declined fix, a fix that didn't work. Each kind of failure gets a trust score; a fix runs without approval only where that score is high enough. |
| **Verify, undo, demote** | After any fix, the system must be healthy again within 45 s. If not: a rollback is undone, a restart is escalated, and that kind of failure loses its autonomy immediately. |
| **Guardrails** | Only allowlisted actions on allowlisted services, a cooldown and rate limit per service (no restart loops), and an audit row for every attempt. They apply even to fixes Triage has earned. |
| **Explain** | A plain-language summary from rules, or from Claude when an API key is set. The LLM only explains; it never chooses or changes the action. |
| **Report** | A postmortem with timings, ranked suspects, timeline, actions and follow-ups. |

## Architecture

```mermaid
flowchart LR
  subgraph shop[Demo shop]
    LG[k6 load generator] --> FE[frontend-api]
    FE --> OR[orders]
    FE --> RD[(redis)]
    OR --> PA[payments]
    OR --> TP[toxiproxy]
    PA --> TP
    TP --> PG[(postgres)]
  end
  subgraph agent[Triage]
    AG[agent<br/>detect · diagnose · fix]
    UI[console]
  end
  AG -- scrape /metrics --> FE & OR & PA
  AG -- restart / inspect --> DP[docker-socket-proxy<br/>strict allowlist]
  AG -- rollback --> OR
  UI --> AG
  FE & OR & PA -- OpenTelemetry --> OT[Grafana LGTM]
```

| Container | Role |
|---|---|
| `frontend-api`, `orders`, `payments` | FastAPI services (one image, three entry points), instrumented with Prometheus metrics and OpenTelemetry |
| `postgres`, `redis` | Data stores |
| `toxiproxy` | Sits in front of Postgres so network faults can be injected |
| `loadgen` | k6: 5 product views + 5 checkouts per second, all the time |
| `otel-lgtm` | Grafana, Prometheus, Tempo and Loki in one container for traces, metrics and logs |
| `agent` | The control loop, trust ledger, fire drills, fault injection and HTTP API (Python, FastAPI) |
| `docker-proxy` | The agent's only path to Docker; allows list/inspect and start/stop/restart, nothing else |
| `console` | React UI served by nginx |

**Security detail:** the agent never mounts the Docker socket. It talks to
`docker-proxy`, whose rules (`docker-proxy/haproxy.cfg.template`) return 403 for
creating containers, exec, images, volumes, networks and everything else. That
proxy sits on an internal network only the agent can reach. Published ports bind
to `127.0.0.1` only.

## Quick start

Needs Docker with about 4 GB of free memory.

```bash
docker compose up -d --build
```

| Open | What |
|---|---|
| http://localhost:8088 | Triage console |
| http://localhost:3000 | Grafana (traces, metrics and logs from the shop) |
| http://localhost:8080/docs | Agent API |

Wait about 30 seconds until the console stops showing “Learning normal
behaviour…”, then:

1. Click **Crash payments** under *Break something*.
2. Within a few seconds the map turns red, an incident opens and `payments` is
   ringed as the root cause, with `orders` and `frontend-api` marked as symptoms.
3. Click **Approve fix**. The container restarts, the map goes green, and the
   incident report appears under *Incident history*.

Try the other faults too. **Slow database** is escalated rather than fixed:
the agent refuses to touch a shared datastore. **Bad config on payments** looks
like a slow process, but a restart does not fix it: watch Triage notice that its
own fix failed. Click **Undo all faults** to clear it.

Then scroll to **Fire drills** and click **Run fire drills** (all faults, a few
rounds). Each drill takes 30–60 s. Watch the **Earned autonomy** table: after
enough correct calls in a row, *Service crashed* and *Bad deploy* switch to
**Autonomous** and later drills are fixed without approval, while *Degraded
process* stays at **Needs approval** because the bad-config drills keep
proving that a restart is not a reliable fix for slowness.

## Faults

| Fault | What is injected | Expected diagnosis | Expected action |
|---|---|---|---|
| Crash payments | `payments` container stopped | payments · crash | restart |
| Slow down payments | +1.5 s on every payments request | payments · degraded process | restart |
| Bad config on payments | the same +1.5 s, stored in a file that survives a restart | payments · degraded process | restart, which **fails verification** |
| Bad deploy to orders | orders switched to v2, which fails ~40% of checkouts | orders · bad deploy | rollback to v1 |
| Slow database | +800 ms network latency in front of Postgres | postgres · datastore degraded | escalate |

The diagnosis engine never sees which fault was injected. It only sees
metrics, container state and version changes, as it would in production.

## Earned autonomy

Each diagnosis falls into a class: *service crashed*, *degraded process*, *bad
deploy* or *datastore degraded*. For each class Triage keeps a ledger of calls
and whether they were right. The question it answers is *"when I say crash, how
often am I right?"*, because that is what it knows at the moment it decides
whether to act alone.

| Evidence | Right | Wrong |
|---|---|---|
| Fire drill | correct root cause, correct action, and verified recovery | wrong root cause, wrong action, missed, or the fix didn't restore health |
| Real incident, fix approved by a human | the system recovered | the system did not recover |
| Real incident, fix declined by a human | | always (a human disagreed) |
| Real incident, fix applied autonomously | the system recovered | the system did not recover |

**Trust** is the Wilson lower confidence bound (90%, one-sided) of the success
rate over the last 50 records: a cautious estimate that stays low until there
is enough evidence. 3 out of 3 gives 65%, 7 out of 7 gives 81%. A class is
**autonomous** when trust is at least 80% *and* the last 5 calls were all right.

That second rule is the self-demotion: a single wrong call removes autonomy at
once, and it has to be earned back with a fresh run of correct calls. Every
promotion and demotion is logged with its reason. The datastore class is
**locked**: there is no safe automatic fix for a shared database, so it is
always escalated, whatever its record. An operator can also put any class
**on hold**, so that every fix in it needs approval.

When a fix waits for approval, the incident says why ("right 4 of 4; trust 71%
is below 80%; about 3 more correct calls in a row to earn autonomy"). When it
runs alone, it says on what evidence.

**Fire drills** follow the same path as a real incident. While a drill waits
for approval, a referee approves a correct proposal and declines a wrong one,
so a wrong diagnosis is never "fixed" by luck. If the class has already earned
autonomy, Triage acts on its own, and the drill checks whether that was right.
Drills run on demand from the console, or every `DRILL_INTERVAL_SECONDS` while
the system is healthy. Their actions don't count toward the restart-loop limit,
which exists for real incidents.

| Setting (`.env`) | Default | Meaning |
|---|---|---|
| `AUTONOMY` | `earned` | `off`: always ask. `earned`: act alone where trust was earned. `always`: always act (old `AUTO_REMEDIATE=true`). |
| `TRUST_THRESHOLD` | `0.8` | trust needed for autonomy |
| `TRUST_MIN_STREAK` | `5` | right calls in a row needed after any mistake |
| `VERIFY_SECONDS` | `45` | time a fix has to restore health |
| `DRILL_INTERVAL_SECONDS` | `0` | run a drill every N seconds when healthy (0 = by hand only) |

## Evaluation

The evaluation runs fire drills, so the published numbers and the trust ledger
come from the same mechanism:

```bash
docker compose exec agent python -m triage.eval --rounds 8
```

Results are saved to the agent's volume (`/data/eval/`) as JSON and Markdown,
and the console's **Fire drills** section shows the same scorecard.

Latest results: 45 scored drills across all five faults, on a MacBook with
Docker Desktop, starting from an empty trust ledger.

| Fault | Drills | Detected | Root cause #1 | Correct action | Passed (fix verified) | Fixed without approval | Median detect | Median diagnose | Median recover |
|---|---|---|---|---|---|---|---|---|---|
| payments_crash | 11 | 11/11 | 11/11 | 11/11 | 11/11 | 4 | 3.7s | 5.7s | 13.7s |
| payments_slow | 8 | 8/8 | 8/8 | 8/8 | 8/8 | 0 | 5.7s | 7.7s | 17.8s |
| payments_bad_config | 9 | 9/9 | 9/9 | 9/9 | **0/9** | 0 | 5.8s | 7.8s | - |
| orders_bad_deploy | 8 | 8/8 | 8/8 | 8/8 | 8/8 | 1 | 3.7s | 5.7s | 11.9s |
| postgres_slow | 9 | 9/9 | 9/9 | 9/9 | 9/9 | 0 | 6.0s | 8.0s | - |
| **all** | **45** | **45/45** | **45/45** | **45/45** | **36/45** | **5** | **5.6s** | **7.6s** | **13.8s** |

Trust at the end of the run:

| When Triage says… | Right | Trust | Status |
|---|---|---|---|
| Service crashed | 12/12 | 88% | **autonomous**: earned after 7 correct drills |
| Bad deploy | 8/8 | 83% | **autonomous**: earned after 7 correct drills |
| Degraded process | 8/17 | 32% | needs approval |
| Datastore degraded | 9/9 | 85% | always a human (locked) |

How to read it:

- Root-cause analysis was right in all 45 drills.
- *Bad config on payments* fails every time **on purpose**. It looks exactly like a
  slow process, so restarting is the reasonable first move, but the setting
  survives the restart. Triage diagnoses it correctly, and then its own
  verification shows that the fix didn't work. Because those failures land in
  the *degraded process* class, Triage never earns autonomy for slowness. That
  is the right conclusion: a restart is not a reliable fix for that symptom on
  this system.
- After their promotions, crashes and bad deploys were fixed with no human
  involved (5 drills), in the same time as before.
- Times are measured from fault injection. *Recover* includes the approval,
  which in a drill is immediate; with a human in the loop, add their reaction
  time. Escalations have no recovery time, because the drill clears the fault itself.

Three drills in this run were voided and are not counted. Rebuilding the agent
recreated the shop containers, and the load generator kept sending requests to
the old address (k6 caches DNS), so for about a minute there was no traffic to
watch. Two fixes came out of this: the load generator now re-resolves names
every second, and a drill no longer starts, or counts as "missed", unless
traffic is actually flowing. The single bad call those drills caused did demote
*Bad deploy* live, as designed; that demotion was removed along with the
evidence behind it.

## LLM explanations (optional)

```bash
cp .env.example .env
# set LLM_PROVIDER=anthropic and ANTHROPIC_API_KEY=...
docker compose up -d agent
```

Claude (`claude-opus-5-5` by default) rewrites the diagnosis into a short
summary. It receives only the diagnosis JSON and may not suggest a different
action. If the call fails or is refused, the rules summary is kept. Without a
key, everything works in rules mode.


## Development

```bash
# Agent unit tests (detector, root-cause ranking, guardrails, metrics parsing,
# trust scoring, promotion/demotion, verify-and-undo)
cd agent && python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest

# Console with hot reload against the running agent
cd console && npm install && npm run dev   # http://localhost:5173
```

```
agent/triage/
  metrics.py       parse Prometheus text, compute windowed rates
  detector.py      baselines and anomaly checks per service and per call path
  rca.py           dependency-graph root-cause ranking and action choice
  actions.py       guardrails and remediation (restart, rollback)
  trust.py         trust score per failure class (Wilson bound, streak rule)
  autonomy.py      act alone or ask, from the trust score; promotion/demotion log
  drills.py        fire drills: inject, referee, verify, score
  engine.py        the control loop, incident lifecycle, verify-and-undo
  explain.py       rules and Claude explanations
  chaos.py         fault injection
  eval.py          evaluation harness (runs fire drills)
  api.py           HTTP API
services/shop/     the demo microservices
console/           React incident console
docker-proxy/      strict Docker API allowlist
```

## Limitations

- Deploys are simulated: `orders` switches versions at runtime through an
  admin endpoint, and rollback calls the same endpoint. A real system would
  roll back an image tag through its deploy tool.
- The root-cause ranking assumes one fault at a time. With two simultaneous
  faults it lists both as root candidates but proposes a fix for the top one.
- Datastores are judged from their callers' point of view; Postgres and Redis
  are not scraped directly.
- The demo shop and traffic are small and synthetic. Numbers above describe
  this setup, not a production system.
- Fire drills inject real faults into the running system. That is the point,
  but on a real production system they belong in a staging copy or behind a
  chaos-engineering process with its own approvals.
- Trust is per failure class, not per service or per version. A big change to
  the system (a new service, a rewrite) should clear the records
  (**Clear trust records** in the console) so autonomy is earned again.
- A restart cannot be undone. When a restart fails verification, Triage can
  only escalate and demote; it cannot put things back.
