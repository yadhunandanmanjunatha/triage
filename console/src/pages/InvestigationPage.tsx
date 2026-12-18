import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Cpu, FileText, Network, ShieldCheck, Sparkles, Terminal } from "lucide-react";
import { api, clock, humanize } from "../api";
import { Badge, Card, EmptyState, ErrorState, INCIDENT_TONE, SkeletonRows } from "../components/ui";
import { useData } from "../context/data";
import { HYPOTHESIS_LABEL, severity, STATUS_LABEL } from "../lib/derive";
import { href } from "../lib/router";
import { usePoll } from "../usePoll";

function ConfidenceArc({ value }: { value: number }) {
  const v = Math.max(0, Math.min(1, value));
  const r = 42;
  const circ = Math.PI * r; // half circle
  const offset = circ * (1 - v);
  return (
    <div className="conf-gauge" aria-label={`Diagnosis confidence ${Math.round(v * 100)}%`}>
      <svg viewBox="0 0 100 58" width="128" height="74">
        <path d="M 8 50 A 42 42 0 0 1 92 50" fill="none" stroke="rgba(148,163,184,0.16)" strokeWidth="6" strokeLinecap="butt" />
        <path
          d="M 8 50 A 42 42 0 0 1 92 50"
          fill="none"
          stroke={v >= 0.8 ? "#38bdf8" : v >= 0.6 ? "#f59e0b" : "#ef4444"}
          strokeWidth="6"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          style={{ transition: "stroke-dashoffset 450ms ease" }}
        />
        <text x="50" y="44" textAnchor="middle" className="conf-val mono">
          {Math.round(v * 100)}%
        </text>
        <text x="50" y="55" textAnchor="middle" className="conf-lbl mono">
          CONFIDENCE
        </text>
      </svg>
    </div>
  );
}

export function InvestigationPage({
  paramId,
  onOpenReport,
}: {
  paramId: number | null;
  onOpenReport: (id: number) => void;
}) {
  const { openId, recent, version } = useData();
  const [selected, setSelected] = useState<number | null>(paramId);

  useEffect(() => {
    if (paramId !== null) setSelected(paramId);
  }, [paramId]);

  useEffect(() => {
    if (openId !== null) setSelected(null);
  }, [openId]);

  const shownId = openId ?? selected ?? recent.data?.items[0]?.id ?? null;

  const incident = usePoll(
    (s) => (shownId === null ? Promise.resolve(null) : api.incident(shownId, s)),
    2000,
    [shownId, version],
    { keepPrevious: false, enabled: shownId !== null },
  );

  const inc = incident.data;
  const d = inc?.diagnosis ?? null;

  return (
    <div className="stack">
      {/* Selector ribbon */}
      {recent.data && recent.data.items.length > 0 && (
        <div className="toolbar">
          <div className="chip-picker" role="group" aria-label="Select incident for AI investigation">
            {recent.data.items.slice(0, 8).map((item) => (
              <button
                key={item.id}
                type="button"
                className={`toggle-chip mono${item.id === shownId ? " active" : ""}`}
                onClick={() => setSelected(item.id)}
              >
                #{item.id} {item.root ?? "triaging"}
              </button>
            ))}
          </div>
          {inc && (
            <div className="row-wrap">
              <a className="btn btn-ghost btn-xs" href={href("incidents", inc.id)}>
                Incident Operations
              </a>
              <button className="btn btn-ghost btn-xs" onClick={() => onOpenReport(inc.id)}>
                <FileText size={13} aria-hidden="true" /> Postmortem Report
              </button>
            </div>
          )}
        </div>
      )}

      {shownId === null ? (
        <Card title="AI Root-Cause Investigation" icon={<Cpu size={16} />} className="hud-frame">
          <EmptyState icon={<CheckCircle2 size={22} />} title="No incidents available to analyze">
            Once an anomaly is detected, TRIAGE displays the full causal ranking, metric baseline deviations, and explanation synthesis here.
          </EmptyState>
        </Card>
      ) : incident.loading && !inc ? (
        <Card title={`Analyzing Incident #${shownId}`} icon={<Cpu size={16} />}>
          <SkeletonRows rows={7} h={22} />
        </Card>
      ) : incident.error && !inc ? (
        <Card title={`Incident #${shownId}`} icon={<Cpu size={16} />}>
          <ErrorState message={incident.error} onRetry={incident.refresh} />
        </Card>
      ) : inc ? (
        <>
          {/* Executive Diagnostic Brief */}
          <div className="inv-hero">
            <Card
              title={`Incident #${inc.id} — Causal Analysis`}
              subtitle={`Detected ${clock(inc.detected_at)} · ${STATUS_LABEL[inc.status] ?? humanize(inc.status)}`}
              icon={<Cpu size={16} />}
              className="hud-frame"
              actions={
                <div className="row-wrap">
                  <Badge tone={INCIDENT_TONE[inc.status] ?? "neutral"} dot pulse={inc.status !== "resolved"}>
                    {STATUS_LABEL[inc.status] ?? humanize(inc.status)}
                  </Badge>
                  <Badge tone={severity(inc).level === "sev1" ? "bad" : severity(inc).level === "sev2" ? "warn" : "info"}>
                    {severity(inc).short}
                  </Badge>
                </div>
              }
            >
              <div className="inv-brief-grid">
                <ConfidenceArc value={d?.confidence ?? inc.confidence ?? 0} />
                <div className="inv-brief-meta">
                  <div className="inv-kv">
                    <span className="hud-k">ISOLATED ROOT CAUSE</span>
                    <strong className="inv-root mono">{d?.root ?? inc.root ?? "EVALUATING…"}</strong>
                  </div>
                  <div className="inv-kv">
                    <span className="hud-k">HYPOTHESIS CLASS</span>
                    <strong>{d ? HYPOTHESIS_LABEL[d.hypothesis] ?? humanize(d.hypothesis) : "Pending"}</strong>
                  </div>
                  <div className="inv-kv">
                    <span className="hud-k">BLAST RADIUS (UPSTREAM IMPACT)</span>
                    <span className="mono small">
                      {d && d.impact.length > 0 ? d.impact.join(" → ") : "Contained to root node"}
                    </span>
                  </div>
                </div>
              </div>

              {inc.explanation && (
                <div className={`callout ${inc.explanation_source === "llm" ? "callout-ai" : "callout-neutral"}`} style={{ marginTop: 14 }}>
                  <div className="callout-head">
                    <span className="callout-title">
                      <Sparkles size={14} aria-hidden="true" /> Diagnostic Synthesis
                    </span>
                    <Badge tone={inc.explanation_source === "llm" ? "info" : "neutral"}>
                      {inc.explanation_source === "llm" ? "LLM ENGINE" : "RULES ENGINE"}
                    </Badge>
                  </div>
                  <p className="callout-text">{inc.explanation}</p>
                </div>
              )}
            </Card>

            <Card
              title="Remediation & Guardrail Verdict"
              icon={<Terminal size={16} />}
              className="hud-frame"
            >
              {d ? (
                <div className="stack-sm">
                  <div>
                    <span className="section-label">Recommended action</span>
                    <div className="remediation-cmd">
                      <code>
                        {d.action.type} {d.action.target}
                        {d.action.params.to_version ? ` → ${d.action.params.to_version}` : ""}
                      </code>
                    </div>
                    <p className="muted small" style={{ marginTop: 6 }}>
                      {d.action.reason}
                    </p>
                  </div>

                  {inc.autonomy && (
                    <div className={`decision-banner decision-${inc.autonomy.mode === "auto" ? "ok" : inc.autonomy.mode === "approval" ? "warn" : "neutral"}`}>
                      <ShieldCheck size={15} aria-hidden="true" />
                      <div>
                        <strong>{inc.autonomy.mode.toUpperCase()}</strong> · {inc.autonomy.reason}
                      </div>
                    </div>
                  )}

                  {inc.verified !== null && (
                    <div className={`decision-banner decision-${inc.verified ? "ok" : "bad"}`}>
                      <AlertTriangle size={15} aria-hidden="true" />
                      <div>
                        <strong>{inc.verified ? "VERIFIED HEALTHY" : "VERIFICATION FAILED"}</strong> ·{" "}
                        {inc.verified
                          ? "Post-action metrics returned to baseline."
                          : "Metrics remained degraded; Triage escalated and updated trust."}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <p className="muted small">Waiting for root-cause ranking to stabilize across two consecutive scrape ticks.</p>
              )}
            </Card>
          </div>

          {/* Suspect Evidence Matrix */}
          {d && d.suspects.length > 0 && (
            <Card
              title="Suspect Evidence Matrix"
              subtitle="Nodes whose own dependencies are healthy are ranked as root candidates; callers with failing dependencies are classified as symptoms."
              icon={<Network size={16} />}
            >
              <div className="suspect-matrix">
                {d.suspects.map((s, idx) => (
                  <article key={s.node} className={`suspect-card ${s.role === "root" ? "is-root" : ""}`}>
                    <header className="suspect-top">
                      <div className="suspect-name">
                        <span className="suspect-rank mono">#{idx + 1}</span>
                        <strong className="mono">{s.node}</strong>
                        <Badge tone={s.role === "root" ? "bad" : "warn"}>{s.role.toUpperCase()}</Badge>
                      </div>
                      <span className="mono small muted">SCORE {s.score.toFixed(2)}</span>
                    </header>
                    <p className="suspect-reason" style={{ marginTop: 6 }}>
                      {s.reason}
                    </p>
                    {s.explained_by.length > 0 && (
                      <p className="suspect-meta mono">EXPLAINED BY: {s.explained_by.join(", ")}</p>
                    )}
                    {s.findings.length > 0 && (
                      <ul className="finding-chips">
                        {s.findings.map((f, fi) => (
                          <li key={fi} className="finding-chip mono">
                            <span className={f.kind === "down" || f.kind === "errors" ? "tone-bad" : "tone-warn"}>
                              [{f.kind.toUpperCase()}]
                            </span>{" "}
                            {f.text} <span className="muted">(sev {f.severity.toFixed(1)})</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </article>
                ))}
              </div>
            </Card>
          )}
        </>
      ) : null}
    </div>
  );
}
