import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Cpu,
  Flame,
  Network,
  ScrollText,
  ShieldCheck,
  Siren,
  Zap,
} from "lucide-react";
import { ago, clock, ms, pct } from "../api";
import { IncidentPanel } from "../components/IncidentPanel";
import { ServiceMap } from "../components/ServiceMap";
import { Badge, Card, EmptyState, INCIDENT_TONE, NodeStatus, OUTCOME_TONE, Skeleton, SkeletonRows, Sparkline, type Tone } from "../components/ui";
import { useData } from "../context/data";
import { HYPOTHESIS_LABEL, LEVEL_LABEL, overallHealth, STATUS_LABEL, systemMetrics, systemSeries } from "../lib/derive";
import { href, type Route } from "../lib/router";

const EASE = [0.22, 1, 0.36, 1] as const;

export function OverviewPage({
  onNavigate,
  onOpenReport,
}: {
  onNavigate: (route: Route, param?: string | number | null) => void;
  onOpenReport: (id: number) => void;
}) {
  const { status, trust, recent, audit, openIncident, openId, invalidate } = useData();
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const s = status.data;
  const metrics = useMemo(() => (s ? systemMetrics(s) : null), [s]);
  const series = useMemo(() => (s ? systemSeries(s).slice(-60) : []), [s]);
  const overall = overallHealth(s, status.error);

  const root = openId !== null ? openIncident.data?.diagnosis?.root ?? null : null;
  const impact = openId !== null ? openIncident.data?.diagnosis?.impact ?? [] : [];
  const inspected = s && selectedNode ? s.nodes.find((n) => n.name === selectedNode) ?? null : null;

  const trustSummary = useMemo(() => {
    const classes = trust.data?.classes;
    if (!classes || classes.length === 0) return null;
    const eligible = classes.filter((c) => c.level !== "locked");
    const autonomous = eligible.filter((c) => c.level === "autonomous").length;
    return { autonomous, eligible: eligible.length, classes };
  }, [trust.data]);

  const latestIncident = openIncident.data ?? recent.data?.items[0] ?? null;

  const activity = useMemo(() => {
    const rows: { id: string; ts: number; kind: "audit" | "incident"; title: string; detail: string; badge: string; tone: Tone; target?: string }[] = [];
    for (const a of audit.data?.items.slice(0, 6) ?? []) {
      rows.push({
        id: `a-${a.id}`,
        ts: a.ts,
        kind: "audit",
        title: `${a.action} ${a.target}`,
        detail: `${a.actor}${a.detail ? ` · ${a.detail}` : ""}`,
        badge: a.outcome,
        tone: OUTCOME_TONE[a.outcome] ?? "neutral",
        target: a.incident_id ? href("incidents", a.incident_id) : href("audit"),
      });
    }
    for (const i of recent.data?.items.slice(0, 6) ?? []) {
      rows.push({
        id: `i-${i.id}`,
        ts: i.resolved_at ?? i.diagnosed_at ?? i.detected_at,
        kind: "incident",
        title: `Incident #${i.id}${i.root ? ` · ${i.root}` : ""}`,
        detail: i.hypothesis ? HYPOTHESIS_LABEL[i.hypothesis] ?? i.hypothesis : "Investigating anomaly",
        badge: STATUS_LABEL[i.status] ?? i.status,
        tone: INCIDENT_TONE[i.status] ?? "neutral",
        target: href("incidents", i.id),
      });
    }
    return rows.sort((a, b) => b.ts - a.ts).slice(0, 7);
  }, [audit.data, recent.data]);

  return (
    <div className="stack">
      {/* Precision Telemetry Ribbon — compact, dense, zero oversized cards */}
      <motion.section
        className="telemetry-ribbon"
        aria-label="Live system telemetry summary"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: EASE }}
      >
        <div className={`ribbon-cell accent-${overall === "ok" ? "ok" : overall === "critical" ? "bad" : overall === "degraded" ? "warn" : "neutral"}`}>
          <span className="ribbon-label">AVAILABILITY</span>
          <strong className="ribbon-val mono">
            {metrics?.healthRatio !== null && metrics !== null ? pct(metrics.healthRatio) : status.loading ? <Skeleton h={20} w={56} /> : "–"}
          </strong>
          <span className="ribbon-sub mono">
            {metrics ? `${metrics.healthy}/${metrics.total} HEALTHY` : "NO TELEMETRY"}
          </span>
        </div>

        <div className={`ribbon-cell accent-${openId !== null ? "bad" : "ok"}`}>
          <span className="ribbon-label">ACTIVE INCIDENTS</span>
          <strong className="ribbon-val mono">{s ? (openId !== null ? 1 : 0) : "–"}</strong>
          <span className="ribbon-sub mono">
            {openId !== null ? (
              <a className="link-inline" href={href("incidents", openId)}>
                OPEN #{openId} →
              </a>
            ) : (
              `${recent.data?.total ?? 0} RECORDED`
            )}
          </span>
        </div>

        <div className="ribbon-cell">
          <span className="ribbon-label">THROUGHPUT</span>
          <div className="ribbon-spark-row">
            <strong className="ribbon-val mono">
              {metrics?.ingressRps !== null && metrics !== null ? `${metrics.ingressRps.toFixed(1)}` : "–"}
              <small> rps</small>
            </strong>
            <div className="ribbon-spark">
              <Sparkline values={series.map((p) => p.ingressRps)} tone="info" height={22} />
            </div>
          </div>
          <span className="ribbon-sub mono">INGRESS RATE</span>
        </div>

        <div className="ribbon-cell">
          <span className="ribbon-label">MEAN LATENCY</span>
          <div className="ribbon-spark-row">
            <strong className="ribbon-val mono">{metrics ? ms(metrics.avgLatency) : "–"}</strong>
            <div className="ribbon-spark">
              <Sparkline values={series.map((p) => p.avgLatency)} tone={overall === "ok" ? "info" : "warn"} height={22} />
            </div>
          </div>
          <span className="ribbon-sub mono">SERVICE AVG</span>
        </div>

        <div className={`ribbon-cell accent-${metrics && (metrics.errorRatio ?? 0) > 0.05 ? "bad" : "neutral"}`}>
          <span className="ribbon-label">ERROR RATIO</span>
          <strong className={`ribbon-val mono${metrics && (metrics.errorRatio ?? 0) > 0.05 ? " tone-bad" : ""}`}>
            {metrics?.errorRatio !== null && metrics !== null ? pct(metrics.errorRatio) : "–"}
          </strong>
          <span className="ribbon-sub mono">
            {metrics ? `${metrics.degraded} DEG · ${metrics.down} DOWN` : "UNAVAILABLE"}
          </span>
        </div>

        <div className="ribbon-cell">
          <span className="ribbon-label">AUTONOMY</span>
          <strong className="ribbon-val mono">
            {trustSummary ? `${trustSummary.autonomous}/${trustSummary.eligible}` : "–"}
          </strong>
          <span className="ribbon-sub mono">
            <a className="link-inline" href={href("remediation")}>
              {trust.data ? `${trust.data.mode.toUpperCase()} MODE →` : "CONTROL →"}
            </a>
          </span>
        </div>
      </motion.section>

      {/* Primary Asymmetric Command Stage: Real-Time Service Network + Incident Operations */}
      <div className="command-stage">
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, delay: 0.04, ease: EASE }}
        >
          <Card
            title="Real-Time Service Network"
            subtitle="Live call graph learned from traffic. Click any node for immediate telemetry."
            icon={<Network size={16} />}
            className="hud-frame"
            actions={
              <div className="row-wrap">
                <button className="btn btn-ghost btn-xs" onClick={() => onNavigate("metrics")}>
                  Telemetry
                </button>
                <button className="btn btn-ghost btn-xs" onClick={() => onNavigate("topology")}>
                  Expand <ArrowRight size={13} aria-hidden="true" />
                </button>
              </div>
            }
          >
            {s ? (
              <>
                <ServiceMap
                  nodes={s.nodes}
                  edges={s.edges}
                  topology={s.topology}
                  root={root}
                  impact={impact}
                  selected={selectedNode}
                  onSelect={setSelectedNode}
                />
                {inspected && (
                  <div className="inline-inspector">
                    <div className="inline-inspector-main">
                      <strong className="mono">{inspected.name}</strong>
                      <NodeStatus status={inspected.status} />
                      <span className="mono small muted">
                        {inspected.kind.toUpperCase()}
                        {inspected.version ? ` · ${inspected.version}` : ""}
                      </span>
                    </div>
                    <div className="inline-inspector-stats mono small">
                      <span>RPS: {inspected.status === "down" || inspected.kind === "datastore" ? "–" : inspected.rps.toFixed(1)}</span>
                      <span>ERR: {inspected.status === "down" ? "–" : pct(inspected.error_ratio)}</span>
                      <span>LAT: {inspected.status === "down" ? "–" : ms(inspected.latency_ms)}</span>
                      <button className="link-inline" onClick={() => onNavigate("topology", inspected.name)}>
                        Inspect →
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <SkeletonRows rows={7} h={24} />
            )}
          </Card>
        </motion.div>

        <motion.div
          className="stack"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, delay: 0.09, ease: EASE }}
        >
          {latestIncident ? (
            <IncidentPanel
              incident={latestIncident}
              onChanged={invalidate}
              onOpenReport={onOpenReport}
              compact
            />
          ) : (
            <Card
              title="Incident Operations"
              subtitle="Continuous anomaly monitoring active."
              icon={<Siren size={16} />}
              className="hud-frame"
            >
              <EmptyState icon={<CheckCircle2 size={22} />} title="No active incidents">
                All services are operating within learned baselines. Launch a controlled fault in Chaos Operations or start a Fire Drill to verify detection and remediation.
              </EmptyState>
              <div className="quick-ops-row">
                <button className="btn btn-primary btn-sm" onClick={() => onNavigate("chaos")}>
                  <Flame size={14} aria-hidden="true" /> Chaos Operations
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => onNavigate("drills")}>
                  Fire Drills <ArrowRight size={13} aria-hidden="true" />
                </button>
              </div>
            </Card>
          )}

          {latestIncident && (
            <div className="quick-ops-bar">
              <button className="btn btn-ghost btn-sm" onClick={() => onNavigate("investigation", latestIncident.id)}>
                <Cpu size={14} aria-hidden="true" /> Open AI Investigation
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => onNavigate("chaos")}>
                <Flame size={14} aria-hidden="true" /> Chaos Operations
              </button>
            </div>
          )}
        </motion.div>
      </div>

      {/* Secondary Asymmetric Strip: Operational Feed + Autonomous Control Posture */}
      <motion.div
        className="overview-bottom-grid"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.32, delay: 0.14, ease: EASE }}
      >
        <Card
          title="Live Operational Feed"
          subtitle="Real-time stream of incidents and audited remediation actions."
          icon={<ScrollText size={16} />}
          actions={
            <button className="btn btn-ghost btn-xs" onClick={() => onNavigate("audit")}>
              Audit Records <ArrowRight size={13} aria-hidden="true" />
            </button>
          }
        >
          {activity.length === 0 ? (
            <EmptyState icon={<Clock size={20} />} title="No operational events yet">
              Incidents and remediation decisions will appear here in real time.
            </EmptyState>
          ) : (
            <ul className="activity-list">
              {activity.map((item) => (
                <li key={item.id} className="activity-row">
                  <span className="activity-icon" aria-hidden="true">
                    {item.kind === "incident" ? <Siren size={13} /> : <Zap size={13} />}
                  </span>
                  <div className="activity-body">
                    <div className="activity-top">
                      {item.target ? (
                        <a className="link-inline" href={item.target}>
                          <strong>{item.title}</strong>
                        </a>
                      ) : (
                        <strong>{item.title}</strong>
                      )}
                      <Badge tone={item.tone}>{item.badge}</Badge>
                    </div>
                    <p className="muted small">
                      {item.detail} · <span className="mono">{clock(item.ts)}</span> ({ago(item.ts)})
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card
          title="Autonomous Control Posture"
          subtitle="Per-class earned trust boundaries (Wilson LCB)."
          icon={<ShieldCheck size={16} />}
          actions={
            <button className="btn btn-ghost btn-xs" onClick={() => onNavigate("remediation")}>
              Control Centre <ArrowRight size={13} aria-hidden="true" />
            </button>
          }
        >
          {!trustSummary ? (
            <SkeletonRows rows={4} h={20} />
          ) : (
            <div className="posture-list">
              {trustSummary.classes.map((c) => (
                <div key={c.class} className="posture-row">
                  <div className="posture-name">
                    <strong>{c.label}</strong>
                    <span className="mono muted small">
                      {c.fix} · {c.records ? `${c.successes}/${c.records}` : "0 records"}
                    </span>
                  </div>
                  <div className="posture-right">
                    <span className="mono small">{Math.round(c.lower_bound * 100)}%</span>
                    <Badge
                      tone={
                        c.level === "autonomous" ? "ok" : c.level === "supervised" ? "warn" : c.level === "held" ? "bad" : "neutral"
                      }
                    >
                      {LEVEL_LABEL[c.level]}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </motion.div>
    </div>
  );
}
