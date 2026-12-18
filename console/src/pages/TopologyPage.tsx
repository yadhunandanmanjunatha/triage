import { useEffect, useState } from "react";
import { ArrowRight, Database, Network, Server, X } from "lucide-react";
import { ms, pct } from "../api";
import { ServiceMap } from "../components/ServiceMap";
import { Badge, Card, EmptyState, NodeStatus, SkeletonRows, Sparkline, Stat } from "../components/ui";
import { useData } from "../context/data";
import { nodeSeries } from "../lib/derive";

export function TopologyPage({ initialNode }: { initialNode: string | null }) {
  const { status, openId, openIncident } = useData();
  const [selected, setSelected] = useState<string | null>(initialNode);

  useEffect(() => {
    if (initialNode) setSelected(initialNode);
  }, [initialNode]);

  const s = status.data;
  const root = openId !== null ? openIncident.data?.diagnosis?.root ?? null : null;
  const impact = openId !== null ? openIncident.data?.diagnosis?.impact ?? [] : [];
  const node = s && selected ? s.nodes.find((n) => n.name === selected) ?? null : null;

  const outgoing = s && node ? s.edges.filter((e) => e.source === node.name) : [];
  const incoming = s && node ? s.edges.filter((e) => e.target === node.name) : [];
  const latSeries = s && node ? nodeSeries(s.series.slice(-60), node.name, "latency_ms") : [];
  const rpsSeries = s && node ? nodeSeries(s.series.slice(-60), node.name, "rps") : [];

  return (
    <div className={`topology-layout${node ? " has-inspector" : ""}`}>
      <Card
        title="Interactive service dependency topology"
        subtitle="Click any node to inspect live metrics, anomaly findings, and dependency call paths."
        icon={<Network size={18} />}
      >
        {s ? (
          <ServiceMap
            nodes={s.nodes}
            edges={s.edges}
            topology={s.topology}
            root={root}
            impact={impact}
            selected={selected}
            onSelect={setSelected}
          />
        ) : (
          <SkeletonRows rows={7} h={28} />
        )}
      </Card>

      {node && (
        <Card
          title={node.name}
          subtitle={`${node.kind}${node.version ? ` · version ${node.version}` : ""}`}
          icon={node.kind === "datastore" ? <Database size={18} /> : <Server size={18} />}
          actions={
            <button className="icon-btn" onClick={() => setSelected(null)} aria-label="Close inspector">
              <X size={16} />
            </button>
          }
        >
          <div className="stack-sm">
            <div className="row-wrap">
              <NodeStatus status={node.status} />
              {root === node.name && <Badge tone="bad">Root cause</Badge>}
              {impact.includes(node.name) && root !== node.name && <Badge tone="warn">Impacted</Badge>}
            </div>

            <dl className="stat-strip stat-strip-3">
              <Stat label="Req/s" value={node.status === "down" || node.kind === "datastore" ? "–" : node.rps.toFixed(1)} />
              <Stat label="Errors" value={node.status === "down" ? "–" : pct(node.error_ratio)} />
              <Stat label="Latency" value={node.status === "down" ? "–" : ms(node.latency_ms)} />
            </dl>

            <div>
              <span className="section-label">Latency trend (2m)</span>
              <Sparkline values={latSeries} tone={node.status === "ok" ? "info" : "bad"} height={42} />
            </div>

            {node.kind === "service" && (
              <div>
                <span className="section-label">Request rate (2m)</span>
                <Sparkline values={rpsSeries} tone="info" height={42} />
              </div>
            )}

            <div>
              <span className="section-label">Active findings ({node.findings.length})</span>
              {node.findings.length === 0 ? (
                <p className="muted small">No anomalies detected on this component.</p>
              ) : (
                <ul className="findings-list">
                  {node.findings.map((f, i) => (
                    <li key={i} className="finding-row">
                      <Badge tone={f.kind === "down" || f.kind === "errors" ? "bad" : "warn"}>{f.kind}</Badge>
                      <span>{f.text}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {outgoing.length > 0 && (
              <div>
                <span className="section-label">Calls downstream ({outgoing.length})</span>
                <ul className="edge-list">
                  {outgoing.map((e) => (
                    <li key={e.target}>
                      <button type="button" className="edge-chip" onClick={() => setSelected(e.target)}>
                        <span>
                          <ArrowRight size={12} aria-hidden="true" /> {e.target}
                        </span>
                        <span className={`mono small ${e.anomalous ? "tone-bad" : "muted"}`}>
                          {e.rps.toFixed(1)} rps · {ms(e.latency_ms)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {incoming.length > 0 && (
              <div>
                <span className="section-label">Called by ({incoming.length})</span>
                <ul className="edge-list">
                  {incoming.map((e) => (
                    <li key={e.source}>
                      <button type="button" className="edge-chip" onClick={() => setSelected(e.source)}>
                        <span>{e.source}</span>
                        <span className={`mono small ${e.anomalous ? "tone-bad" : "muted"}`}>
                          {e.rps.toFixed(1)} rps · {ms(e.latency_ms)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Card>
      )}

      {!node && s && (
        <div className="topology-hint">
          <EmptyState icon={<Network size={18} />} title="Select a service node">
            Click any node in the map above to inspect its live telemetry, anomaly findings, and dependency call latencies.
          </EmptyState>
        </div>
      )}
    </div>
  );
}
