# Triage evaluation: fire drills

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
