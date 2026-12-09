import { useState } from "react";
import type { Incident } from "../api";
import { api, clock, since } from "../api";

const STATUS_LABEL: Record<string, string> = {
  open: "Investigating",
  awaiting_approval: "Waiting for approval",
  remediating: "Fix applied, watching recovery",
  escalated: "Escalated to a human",
  resolved: "Resolved",
};

const HYPOTHESIS_LABEL: Record<string, string> = {
  crash: "Service crashed",
  bad_deploy: "Bad deploy",
  degraded_process: "Degraded process",
  dependency_degraded: "Datastore degraded",
};

type Props = { incident: Incident; onChanged: () => void; onOpenReport: (id: number) => void };

export function IncidentPanel({ incident: inc, onChanged, onOpenReport }: Props) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const d = inc.diagnosis;

  const act = async (kind: "approve" | "deny") => {
    setBusy(true);
    setMessage(null);
    try {
      if (kind === "approve") {
        const r = await api.approve(inc.id, "console-user");
        setMessage(r.ok ? r.detail : `Not applied (${r.outcome}): ${r.detail}`);
      } else {
        await api.deny(inc.id, "console-user");
        setMessage("Declined. The incident is escalated to a human.");
      }
      onChanged();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`card incident incident-${inc.status}`} aria-live="polite">
      <header className="incident-head">
        <div>
          <h2>
            Incident #{inc.id}
            {inc.root ? `: ${inc.root}` : ""}
            {inc.drill_id && <span className="tag tag-drill"> fire drill #{inc.drill_id}</span>}
          </h2>
          <p className="muted">
            {d ? `${HYPOTHESIS_LABEL[d.hypothesis] ?? d.hypothesis} · confidence ${Math.round(d.confidence * 100)}%` : "Ranking suspects…"}
          </p>
        </div>
        <span className={`pill pill-${inc.status}`}>{STATUS_LABEL[inc.status] ?? inc.status}</span>
      </header>

      <dl className="timings">
        <div><dt>First anomaly</dt><dd>{clock(inc.started_at)}</dd></div>
        <div><dt>Detected</dt><dd>{since(inc.detected_at, inc.started_at)}</dd></div>
        <div><dt>Diagnosed</dt><dd>{since(inc.diagnosed_at, inc.started_at)}</dd></div>
        <div><dt>Fix applied</dt><dd>{since(inc.action_at, inc.started_at)}</dd></div>
        <div><dt>Recovered</dt><dd>{since(inc.resolved_at, inc.started_at)}</dd></div>
      </dl>

      {inc.explanation && (
        <div className="explanation">
          <h3>
            What happened <span className="tag">{inc.explanation_source === "llm" ? "LLM summary" : "rules summary"}</span>
          </h3>
          <p>{inc.explanation}</p>
        </div>
      )}

      {d && (
        <>
          <h3>Ranked suspects</h3>
          <ol className="suspects">
            {d.suspects.map((s) => (
              <li key={s.node} className={s.role === "root" ? "suspect-root" : ""}>
                <strong>{s.node}</strong> <span className="tag">{s.role}</span>{" "}
                <span className="muted">score {s.score}</span>
                <div className="muted small">{s.reason}</div>
              </li>
            ))}
          </ol>

          <div className="action">
            <div>
              <h3>Proposed action</h3>
              <p>
                <code>
                  {d.action.type} {d.action.target}
                  {d.action.params.to_version ? ` → ${d.action.params.to_version}` : ""}
                </code>{" "}
                {d.action.reason}
              </p>
              {inc.autonomy && inc.autonomy.mode !== "escalate" && (
                <p className={`autonomy autonomy-${inc.autonomy.mode}`}>
                  <strong>{inc.autonomy.mode === "auto" ? "Applied without approval." : "Waiting for a human."}</strong>{" "}
                  {inc.autonomy.reason}
                </p>
              )}
              {inc.verified !== null && (
                <p className={`autonomy ${inc.verified ? "autonomy-auto" : "autonomy-failed"}`}>
                  <strong>{inc.verified ? "Fix verified." : "Fix did not work."}</strong>{" "}
                  {inc.verified
                    ? "The system recovered after the action, so this counts toward trust."
                    : "The system stayed unhealthy, so Triage undid what it could, escalated, and lowered its trust."}
                </p>
              )}
            </div>
            {inc.status === "awaiting_approval" && (
              <div className="buttons">
                <button className="primary" disabled={busy} onClick={() => act("approve")}>
                  Approve fix
                </button>
                <button disabled={busy} onClick={() => act("deny")}>
                  Decline
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {message && <p className="notice">{message}</p>}

      {inc.events && inc.events.length > 0 && (
        <>
          <h3>Timeline</h3>
          <ul className="timeline">
            {inc.events.map((e, i) => (
              <li key={i}>
                <time>{clock(e.ts)}</time> <span className={`tag tag-${e.kind}`}>{e.kind}</span> {e.message}
              </li>
            ))}
          </ul>
        </>
      )}
      {inc.status === "resolved" && (
        <button className="link" onClick={() => onOpenReport(inc.id)}>
          Open incident report
        </button>
      )}
    </section>
  );
}
