import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  FlameKindling,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import type { Incident } from "../api";
import { api, clock, dateTime, errorText, humanize, since } from "../api";
import { useData } from "../context/data";
import { HYPOTHESIS_LABEL, lifecycle, severity, STATUS_LABEL } from "../lib/derive";
import { AsyncButton, useConfirm, useToast } from "./feedback";
import { Badge, INCIDENT_TONE, Stat } from "./ui";

type Props = {
  incident: Incident;
  onChanged: () => void;
  onOpenReport: (id: number) => void;
  compact?: boolean;
};

const SEV_TONE = { sev1: "bad", sev2: "warn", sev3: "info", pending: "neutral" } as const;

const EVENT_TONE: Record<string, "ok" | "warn" | "bad" | "info" | "ai" | "neutral"> = {
  detected: "bad",
  diagnosis: "ai",
  proposed: "warn",
  autonomy: "ai",
  action: "info",
  verified: "ok",
  verify_failed: "bad",
  undo: "warn",
  escalated: "warn",
  resolved: "ok",
  drill: "info",
  change: "neutral",
};

export function IncidentPanel({ incident: inc, onChanged, onOpenReport, compact = false }: Props) {
  const { actor } = useData();
  const confirm = useConfirm();
  const toast = useToast();
  const d = inc.diagnosis;
  const sev = severity(inc);
  const steps = lifecycle(inc);
  const maxScore = d ? Math.max(...d.suspects.map((s) => s.score), 1) : 1;

  const approve = async () => {
    const target = d ? `${d.action.type} ${d.action.target}${d.action.params.to_version ? ` → ${d.action.params.to_version}` : ""}` : "proposed remediation";
    const ok = await confirm({
      title: `Approve fix for Incident #${inc.id}?`,
      body: (
        <>
          <p>
            This will execute <code>{target}</code> as <strong>{actor}</strong>.
          </p>
          <p className="muted small">
            Triage will monitor recovery for up to 45 seconds and record the outcome in the trust ledger.
          </p>
        </>
      ),
      confirm: "Approve & execute",
      tone: "primary",
    });
    if (!ok) return;
    try {
      const r = await api.approve(inc.id, actor);
      if (r.ok) toast("success", "Fix approved and executed", r.detail);
      else toast("warn", `Action not applied (${r.outcome})`, r.detail);
      onChanged();
    } catch (e) {
      toast("error", "Could not approve fix", errorText(e));
    }
  };

  const deny = async () => {
    const ok = await confirm({
      title: `Decline fix for Incident #${inc.id}?`,
      body: (
        <>
          <p>
            The proposed action will not run, and the incident will be escalated to a human operator.
          </p>
          <p className="muted small">
            Declining a proposal records a negative trust signal for this failure class.
          </p>
        </>
      ),
      confirm: "Decline & escalate",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.deny(inc.id, actor);
      toast("warn", `Incident #${inc.id} declined`, "Escalated to a human operator.");
      onChanged();
    } catch (e) {
      toast("error", "Could not decline fix", errorText(e));
    }
  };

  return (
    <section className={`card incident incident-${inc.status}`} aria-live="polite">
      <header className="incident-head">
        <div className="incident-title-block">
          <div className="incident-badges">
            <Badge tone={SEV_TONE[sev.level]} title={sev.why}>
              {sev.short} · {sev.label}
            </Badge>
            <Badge tone={INCIDENT_TONE[inc.status] ?? "neutral"} dot pulse={inc.status !== "resolved"}>
              {STATUS_LABEL[inc.status] ?? humanize(inc.status)}
            </Badge>
            {inc.drill_id && (
              <Badge tone="info">
                <FlameKindling size={12} aria-hidden="true" /> Fire drill #{inc.drill_id}
              </Badge>
            )}
          </div>
          <h2 className="incident-title">
            Incident #{inc.id}
            {inc.root ? <span className="incident-root"> · {inc.root}</span> : ""}
          </h2>
          <p className="incident-sub">
            {d ? (
              <>
                <strong>{HYPOTHESIS_LABEL[d.hypothesis] ?? humanize(d.hypothesis)}</strong>
                <span> · {Math.round(d.confidence * 100)}% confidence</span>
                {d.impact.length > 0 && <span> · Impacts {d.impact.join(", ")}</span>}
              </>
            ) : (
              "Evaluating service metrics and ranking suspects…"
            )}
          </p>
        </div>
        <div className="incident-head-actions">
          <button className="btn btn-ghost btn-sm" onClick={() => onOpenReport(inc.id)}>
            <FileText size={14} aria-hidden="true" /> View report
          </button>
        </div>
      </header>

      {/* Lifecycle stepper */}
      <ol className="stepper" aria-label="Incident lifecycle">
        {steps.map((s) => (
          <li key={s.key} className={`step step-${s.state}`}>
            <span className="step-dot" aria-hidden="true">
              {s.state === "done" ? (
                <Check size={12} strokeWidth={3} />
              ) : s.state === "failed" ? (
                <X size={12} strokeWidth={3} />
              ) : s.state === "warn" ? (
                <AlertTriangle size={11} />
              ) : (
                <span className="step-inner" />
              )}
            </span>
            <div className="step-meta">
              <span className="step-label">{s.label}</span>
              <span className="step-time">{s.ts ? clock(s.ts) : s.note ?? "–"}</span>
            </div>
          </li>
        ))}
      </ol>

      {/* Timing strip */}
      <dl className="stat-strip">
        <Stat label="First anomaly" value={clock(inc.started_at)} hint={dateTime(inc.started_at)} />
        <Stat label="Detected" value={since(inc.detected_at, inc.started_at)} />
        <Stat label="Diagnosed" value={since(inc.diagnosed_at, inc.started_at)} />
        <Stat label="Action taken" value={since(inc.action_at, inc.started_at)} />
        <Stat label="Recovered" value={since(inc.resolved_at, inc.started_at)} />
      </dl>

      {/* Explanation */}
      {inc.explanation && (
        <div className={`callout ${inc.explanation_source === "llm" ? "callout-ai" : "callout-neutral"}`}>
          <div className="callout-head">
            <span className="callout-title">
              <Sparkles size={15} aria-hidden="true" /> Diagnosis summary
            </span>
            <Badge tone={inc.explanation_source === "llm" ? "ai" : "neutral"}>
              {inc.explanation_source === "llm" ? "LLM summary" : "Rules engine"}
            </Badge>
          </div>
          <p className="callout-text">{inc.explanation}</p>
        </div>
      )}

      {/* Proposed remediation + autonomy decision + verification */}
      {d && (
        <div className="remediation-box">
          <div className="remediation-main">
            <div className="section-label">
              <Terminal size={14} aria-hidden="true" /> Proposed remediation
            </div>
            <div className="remediation-cmd">
              <code>
                {d.action.type} {d.action.target}
                {d.action.params.to_version ? ` → ${d.action.params.to_version}` : ""}
              </code>
              <span className="muted">{d.action.reason}</span>
            </div>

            <div className="decision-stack">
              {inc.autonomy && (
                <div
                  className={`decision-banner decision-${
                    inc.autonomy.mode === "auto" ? "ok" : inc.autonomy.mode === "approval" ? "warn" : "neutral"
                  }`}
                >
                  {inc.autonomy.mode === "auto" ? (
                    <Bot size={16} aria-hidden="true" />
                  ) : inc.autonomy.mode === "approval" ? (
                    <ShieldAlert size={16} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={16} aria-hidden="true" />
                  )}
                  <div>
                    <strong>
                      {inc.autonomy.mode === "auto"
                        ? "Applied autonomously"
                        : inc.autonomy.mode === "approval"
                          ? "Approval required"
                          : "Escalated to human"}
                    </strong>{" "}
                    <span>{inc.autonomy.reason}</span>
                  </div>
                </div>
              )}

              {inc.verified !== null && (
                <div className={`decision-banner decision-${inc.verified ? "ok" : "bad"}`}>
                  {inc.verified ? <ShieldCheck size={16} aria-hidden="true" /> : <XCircle size={16} aria-hidden="true" />}
                  <div>
                    <strong>{inc.verified ? "Recovery verified" : "Verification failed"}</strong>{" "}
                    <span>
                      {inc.verified
                        ? "All services returned to healthy baselines after the action; recorded as positive trust evidence."
                        : "Services remained unhealthy after the action. Triage undid what it could, escalated, and lowered trust."}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {inc.status === "awaiting_approval" && (
            <div className="remediation-actions">
              <AsyncButton className="btn btn-primary" onClick={approve} busyLabel="Approving…">
                <CheckCircle2 size={15} aria-hidden="true" /> Approve fix
              </AsyncButton>
              <AsyncButton className="btn btn-danger-ghost" onClick={deny} busyLabel="Declining…">
                <XCircle size={15} aria-hidden="true" /> Decline
              </AsyncButton>
            </div>
          )}
        </div>
      )}

      {/* Ranked suspects + Timeline */}
      {!compact && (
        <div className="incident-details-grid">
          {d && d.suspects.length > 0 && (
            <div className="detail-col">
              <h3 className="section-label">Ranked suspects ({d.suspects.length})</h3>
              <ol className="suspect-list">
                {d.suspects.map((s, idx) => (
                  <li key={s.node} className={`suspect-item ${s.role === "root" ? "is-root" : ""}`}>
                    <div className="suspect-top">
                      <div className="suspect-name">
                        <span className="suspect-rank">#{idx + 1}</span>
                        <strong>{s.node}</strong>
                        <Badge tone={s.role === "root" ? "bad" : "warn"}>{s.role}</Badge>
                      </div>
                      <span className="suspect-score mono">score {s.score.toFixed(1)}</span>
                    </div>
                    <div className="score-bar" aria-hidden="true">
                      <div
                        className={`score-bar-fill ${s.role === "root" ? "bad" : "warn"}`}
                        style={{ width: `${Math.min(100, (s.score / maxScore) * 100)}%` }}
                      />
                    </div>
                    <p className="suspect-reason">{s.reason}</p>
                    {s.explained_by.length > 0 && (
                      <p className="suspect-meta">Explained by: {s.explained_by.join(", ")}</p>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          )}

          {inc.events && inc.events.length > 0 && (
            <div className="detail-col">
              <h3 className="section-label">
                <Clock size={14} aria-hidden="true" /> Event timeline ({inc.events.length})
              </h3>
              <ul className="timeline">
                {inc.events.map((e, i) => (
                  <li key={`${e.ts}-${i}`} className="timeline-item">
                    <span className={`tl-dot tone-${EVENT_TONE[e.kind] ?? "neutral"}`} aria-hidden="true" />
                    <div className="tl-content">
                      <div className="tl-meta">
                        <time className="mono">{clock(e.ts)}</time>
                        <Badge tone={EVENT_TONE[e.kind] ?? "neutral"}>{humanize(e.kind)}</Badge>
                      </div>
                      <p className="tl-msg">{e.message}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
