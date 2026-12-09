import { useState } from "react";
import type { NodeHealth, SeriesPoint } from "../api";
import { api, clock, ms, pct } from "../api";
import { usePoll } from "../usePoll";

function Sparkline({ values, bad }: { values: (number | null)[]; bad: boolean }) {
  const pts = values.map((v) => v ?? 0);
  if (pts.length < 2) return <span className="muted">-</span>;
  const max = Math.max(...pts, 1);
  const step = 100 / (pts.length - 1);
  const d = pts.map((v, i) => `${(i * step).toFixed(1)},${(28 - (v / max) * 26).toFixed(1)}`).join(" ");
  return (
    <svg className={bad ? "spark spark-bad" : "spark"} viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={d} />
    </svg>
  );
}

export function ServicesTable({ nodes, series }: { nodes: NodeHealth[]; series: SeriesPoint[] }) {
  const recent = series.slice(-60);
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Component</th>
            <th>Status</th>
            <th className="num">Req/s</th>
            <th className="num">Errors</th>
            <th className="num">Latency</th>
            <th>Latency, last 2 min</th>
          </tr>
        </thead>
        <tbody>
          {nodes.map((n) => (
            <tr key={n.name}>
              <td>
                {n.name} <span className="muted small">{n.kind === "datastore" ? "datastore" : n.version ?? ""}</span>
              </td>
              <td><span className={`dot dot-${n.status}`} /> {n.status}</td>
              <td className="num">{n.status === "down" ? "-" : n.rps.toFixed(1)}</td>
              <td className="num">{n.status === "down" ? "-" : pct(n.error_ratio)}</td>
              <td className="num">{n.status === "down" ? "-" : ms(n.latency_ms)}</td>
              <td className="spark-cell">
                <Sparkline values={recent.map((p) => p.nodes[n.name]?.latency_ms ?? null)} bad={n.status !== "ok"} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ offset, limit, total, onChange }: { offset: number; limit: number; total: number; onChange: (o: number) => void }) {
  if (total <= limit) return null;
  return (
    <div className="pager">
      <button disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>Newer</button>
      <span className="muted small">
        {offset + 1}–{Math.min(offset + limit, total)} of {total}
      </span>
      <button disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>Older</button>
    </div>
  );
}

const PAGE = 8;

export function IncidentHistory({ onSelect, onOpenReport, refreshKey }: {
  onSelect: (id: number) => void;
  onOpenReport: (id: number) => void;
  refreshKey: number;
}) {
  const [offset, setOffset] = useState(0);
  const { data } = usePoll(() => api.incidents(PAGE, offset), 3000, [offset, refreshKey]);
  if (!data) return null;
  if (data.total === 0) return <p className="muted">No incidents yet. Use “Break something” to start one.</p>;
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Started</th>
              <th>Root cause</th>
              <th>Status</th>
              <th className="num">Detect</th>
              <th className="num">Recover</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.items.map((i) => (
              <tr key={i.id}>
                <td>
                  <button className="link" onClick={() => onSelect(i.id)}>#{i.id}</button>
                </td>
                <td>{clock(i.started_at)}</td>
                <td>{i.root ? `${i.root} (${(i.hypothesis ?? "").replace(/_/g, " ")})` : "-"}</td>
                <td>{i.status.replace(/_/g, " ")}</td>
                <td className="num">{`${(i.detected_at - i.started_at).toFixed(0)}s`}</td>
                <td className="num">{i.resolved_at ? `${(i.resolved_at - i.started_at).toFixed(0)}s` : "-"}</td>
                <td>
                  {i.status === "resolved" && (
                    <button className="link" onClick={() => onOpenReport(i.id)}>Report</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager offset={offset} limit={PAGE} total={data.total} onChange={setOffset} />
    </>
  );
}

export function AuditLog({ refreshKey }: { refreshKey: number }) {
  const [offset, setOffset] = useState(0);
  const { data } = usePoll(() => api.audit(PAGE, offset), 3000, [offset, refreshKey]);
  if (!data) return null;
  if (data.total === 0) return <p className="muted">No actions yet. Every approved, blocked or declined action is recorded here.</p>;
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Incident</th>
              <th>Action</th>
              <th>By</th>
              <th>Outcome</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((a) => (
              <tr key={a.id}>
                <td>{clock(a.ts)}</td>
                <td>{a.incident_id ? `#${a.incident_id}` : "-"}</td>
                <td><code>{a.action} {a.target}</code></td>
                <td>{a.actor}</td>
                <td><span className={`tag tag-${a.outcome}`}>{a.outcome}</span></td>
                <td className="small">{a.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager offset={offset} limit={PAGE} total={data.total} onChange={setOffset} />
    </>
  );
}
