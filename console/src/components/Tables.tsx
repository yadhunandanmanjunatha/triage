import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Database,
  FileText,
  History,
  ScrollText,
  Search,
  Server,
} from "lucide-react";
import type { NodeHealth, SeriesPoint } from "../api";
import { api, clock, dateTime, duration, humanize, ms, pct } from "../api";
import { HYPOTHESIS_LABEL, STATUS_LABEL } from "../lib/derive";
import { href } from "../lib/router";
import { usePoll } from "../usePoll";
import { Badge, EmptyState, ErrorState, INCIDENT_TONE, NodeStatus, OUTCOME_TONE, SkeletonRows, Sparkline } from "./ui";

// ---------------------------------------------------------------------- pager
export function Pager({
  offset,
  limit,
  total,
  onChange,
}: {
  offset: number;
  limit: number;
  total: number;
  onChange: (o: number) => void;
}) {
  if (total <= limit) return null;
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.ceil(total / limit);
  return (
    <nav className="pager" aria-label="Pagination">
      <span className="muted small mono">
        {offset + 1}–{Math.min(offset + limit, total)} of {total} (page {page}/{pages})
      </span>
      <div className="pager-btns">
        <button className="btn btn-ghost btn-sm" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
          <ChevronLeft size={14} aria-hidden="true" /> Newer
        </button>
        <button className="btn btn-ghost btn-sm" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>
          Older <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}

function SortIcon({ active, dir }: { active: boolean; dir: "asc" | "desc" }) {
  if (!active) return <ArrowUpDown size={12} className="sort-ic muted" aria-hidden="true" />;
  return dir === "asc" ? <ArrowUp size={12} className="sort-ic" aria-hidden="true" /> : <ArrowDown size={12} className="sort-ic" aria-hidden="true" />;
}

// ------------------------------------------------------------- services table
type SvcSort = "name" | "status" | "rps" | "error_ratio" | "latency_ms";
const STATUS_RANK: Record<string, number> = { down: 0, degraded: 1, ok: 2 };

export function ServicesTable({
  nodes,
  series,
  onSelectNode,
}: {
  nodes: NodeHealth[];
  series: SeriesPoint[];
  onSelectNode?: (name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "ok" | "degraded" | "down">("all");
  const [sortBy, setSortBy] = useState<SvcSort>("status");
  const [dir, setDir] = useState<"asc" | "desc">("asc");

  const recent = series.slice(-60);

  const toggleSort = (col: SvcSort) => {
    if (sortBy === col) setDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortBy(col);
      setDir(col === "name" || col === "status" ? "asc" : "desc");
    }
  };

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return nodes
      .filter((n) => {
        if (statusFilter !== "all" && n.status !== statusFilter) return false;
        if (q && !n.name.toLowerCase().includes(q) && !(n.version ?? "").toLowerCase().includes(q) && !n.kind.includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortBy === "name") cmp = a.name.localeCompare(b.name);
        else if (sortBy === "status") cmp = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) || a.name.localeCompare(b.name);
        else if (sortBy === "rps") cmp = a.rps - b.rps;
        else if (sortBy === "error_ratio") cmp = a.error_ratio - b.error_ratio;
        else if (sortBy === "latency_ms") cmp = (a.latency_ms ?? -1) - (b.latency_ms ?? -1);
        return dir === "asc" ? cmp : -cmp;
      });
  }, [nodes, query, statusFilter, sortBy, dir]);

  return (
    <div className="table-section">
      <div className="table-controls">
        <label className="search-box">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter services or datastores…"
            aria-label="Filter components"
          />
        </label>
        <div className="segmented" role="group" aria-label="Filter by status">
          {(["all", "ok", "degraded", "down"] as const).map((st) => (
            <button
              key={st}
              type="button"
              className={`seg-btn${statusFilter === st ? " active" : ""}`}
              onClick={() => setStatusFilter(st)}
            >
              {st === "all" ? `All (${nodes.length})` : st === "ok" ? "Healthy" : st === "degraded" ? "Degraded" : "Down"}
            </button>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState icon={<Server size={20} />} title="No matching components">
          Try clearing the search query or status filter.
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>
                  <button type="button" className="th-sort" onClick={() => toggleSort("name")}>
                    Component <SortIcon active={sortBy === "name"} dir={dir} />
                  </button>
                </th>
                <th>
                  <button type="button" className="th-sort" onClick={() => toggleSort("status")}>
                    Status <SortIcon active={sortBy === "status"} dir={dir} />
                  </button>
                </th>
                <th className="num">
                  <button type="button" className="th-sort th-sort-num" onClick={() => toggleSort("rps")}>
                    Req/s <SortIcon active={sortBy === "rps"} dir={dir} />
                  </button>
                </th>
                <th className="num">
                  <button type="button" className="th-sort th-sort-num" onClick={() => toggleSort("error_ratio")}>
                    Errors <SortIcon active={sortBy === "error_ratio"} dir={dir} />
                  </button>
                </th>
                <th className="num">
                  <button type="button" className="th-sort th-sort-num" onClick={() => toggleSort("latency_ms")}>
                    Latency <SortIcon active={sortBy === "latency_ms"} dir={dir} />
                  </button>
                </th>
                <th>Latency trend (2m)</th>
                <th>Findings</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((n) => (
                <tr key={n.name} className={onSelectNode ? "row-clickable" : ""} onClick={() => onSelectNode?.(n.name)}>
                  <td>
                    <div className="cell-node">
                      <span className="cell-node-icon" aria-hidden="true">
                        {n.kind === "datastore" ? <Database size={14} /> : <Server size={14} />}
                      </span>
                      <div>
                        <strong>{n.name}</strong>
                        <span className="muted small">
                          {" "}
                          {n.kind === "datastore" ? "datastore" : n.version ?? "service"}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <NodeStatus status={n.status} />
                  </td>
                  <td className="num mono">{n.status === "down" || n.kind === "datastore" ? "–" : n.rps.toFixed(1)}</td>
                  <td className={`num mono${n.error_ratio > 0.05 ? " tone-bad" : ""}`}>
                    {n.status === "down" ? "–" : pct(n.error_ratio)}
                  </td>
                  <td className="num mono">{n.status === "down" ? "–" : ms(n.latency_ms)}</td>
                  <td className="spark-cell">
                    <Sparkline
                      values={recent.map((p) => {
                        const pt = p.nodes[n.name];
                        return pt && pt.status !== "down" ? pt.latency_ms : null;
                      })}
                      tone={n.status === "ok" ? "info" : n.status === "degraded" ? "warn" : "bad"}
                      height={26}
                    />
                  </td>
                  <td className="small">
                    {n.findings.length > 0 ? (
                      <span className={n.status === "down" ? "tone-bad" : "tone-warn"}>{n.findings[0].text}</span>
                    ) : (
                      <span className="muted">Within baseline</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------- incident history
const PAGE = 12;

export function IncidentHistory({
  onSelect,
  onOpenReport,
  refreshKey,
  selectedId,
}: {
  onSelect: (id: number) => void;
  onOpenReport: (id: number) => void;
  refreshKey: number;
  selectedId?: number | null;
}) {
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const { data, loading, error, refresh } = usePoll((s) => api.incidents(PAGE, offset, s), 3000, [offset, refreshKey], {
    keepPrevious: true,
  });

  const filtered = useMemo(() => {
    const items = data?.items ?? [];
    const q = query.trim().toLowerCase();
    return items.filter((i) => {
      if (statusFilter !== "all" && i.status !== statusFilter) return false;
      if (!q) return true;
      return (
        String(i.id).includes(q) ||
        (i.root ?? "").toLowerCase().includes(q) ||
        (i.hypothesis ?? "").toLowerCase().includes(q)
      );
    });
  }, [data, query, statusFilter]);

  if (loading && !data) return <SkeletonRows rows={6} />;
  if (error && !data) return <ErrorState message={error} onRetry={refresh} />;
  if (!data || data.total === 0) {
    return (
      <EmptyState icon={<History size={22} />} title="No incidents recorded yet">
        The agent is watching. Inject a fault or run a fire drill to see Triage detect, diagnose, and remediate.
      </EmptyState>
    );
  }

  return (
    <div className="table-section">
      <div className="table-controls">
        <label className="search-box">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter this page by #id, root, or hypothesis…"
            aria-label="Filter incidents"
          />
        </label>
        <div className="segmented" role="group" aria-label="Filter by incident status">
          {[
            ["all", "All"],
            ["resolved", "Resolved"],
            ["awaiting_approval", "Awaiting"],
            ["escalated", "Escalated"],
          ].map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={`seg-btn${statusFilter === k ? " active" : ""}`}
              onClick={() => setStatusFilter(k)}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={<History size={20} />} title="No incidents match the current filter">
          Adjust the search or status filter, or check another page.
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Started</th>
                <th>Root cause</th>
                <th>Status</th>
                <th>Autonomy</th>
                <th className="num">Detect</th>
                <th className="num">Recover</th>
                <th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((i) => (
                <tr key={i.id} className={selectedId === i.id ? "row-selected" : ""}>
                  <td>
                    <button type="button" className="link-inline mono" onClick={() => onSelect(i.id)}>
                      #{i.id}
                    </button>
                    {i.drill_id && <span className="muted small"> · drill</span>}
                  </td>
                  <td className="mono" title={dateTime(i.started_at)}>
                    {clock(i.started_at)}
                  </td>
                  <td>
                    {i.root ? (
                      <>
                        <strong>{i.root}</strong>{" "}
                        <span className="muted small">
                          {HYPOTHESIS_LABEL[i.hypothesis ?? ""] ?? humanize(i.hypothesis)}
                        </span>
                      </>
                    ) : (
                      <span className="muted">Pending diagnosis</span>
                    )}
                  </td>
                  <td>
                    <Badge tone={INCIDENT_TONE[i.status] ?? "neutral"} dot pulse={i.status !== "resolved"}>
                      {STATUS_LABEL[i.status] ?? humanize(i.status)}
                    </Badge>
                  </td>
                  <td>
                    {i.autonomy ? (
                      <Badge tone={i.autonomy.mode === "auto" ? "ai" : i.autonomy.mode === "approval" ? "warn" : "neutral"}>
                        {i.autonomy.mode === "auto" ? "Autonomous" : i.autonomy.mode === "approval" ? "Approval" : "Escalated"}
                      </Badge>
                    ) : (
                      <span className="muted">–</span>
                    )}
                  </td>
                  <td className="num mono">{duration(i.detected_at - i.started_at)}</td>
                  <td className="num mono">{i.resolved_at ? duration(i.resolved_at - i.started_at) : "–"}</td>
                  <td className="num">
                    <button type="button" className="btn btn-ghost btn-xs" onClick={() => onOpenReport(i.id)}>
                      <FileText size={12} aria-hidden="true" /> Report
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager offset={offset} limit={PAGE} total={data.total} onChange={setOffset} />
    </div>
  );
}

// ------------------------------------------------------------------ audit log
export function AuditLog({ refreshKey }: { refreshKey: number }) {
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState("");
  const [outcome, setOutcome] = useState<string>("all");
  const { data, loading, error, refresh } = usePoll((s) => api.audit(PAGE, offset, s), 3000, [offset, refreshKey], {
    keepPrevious: true,
  });

  const filtered = useMemo(() => {
    const items = data?.items ?? [];
    const q = query.trim().toLowerCase();
    return items.filter((a) => {
      if (outcome !== "all" && a.outcome !== outcome) return false;
      if (!q) return true;
      return (
        a.action.toLowerCase().includes(q) ||
        a.target.toLowerCase().includes(q) ||
        a.actor.toLowerCase().includes(q) ||
        a.detail.toLowerCase().includes(q)
      );
    });
  }, [data, query, outcome]);

  if (loading && !data) return <SkeletonRows rows={6} />;
  if (error && !data) return <ErrorState message={error} onRetry={refresh} />;
  if (!data || data.total === 0) {
    return (
      <EmptyState icon={<ScrollText size={22} />} title="No audit events yet">
        Every executed, blocked, failed, or declined remediation action is recorded here.
      </EmptyState>
    );
  }

  return (
    <div className="table-section">
      <div className="table-controls">
        <label className="search-box">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by action, target, actor, or detail…"
            aria-label="Filter audit logs"
          />
        </label>
        <div className="segmented" role="group" aria-label="Filter by outcome">
          {["all", "executed", "denied", "blocked", "failed"].map((o) => (
            <button
              key={o}
              type="button"
              className={`seg-btn${outcome === o ? " active" : ""}`}
              onClick={() => setOutcome(o)}
            >
              {o === "all" ? "All" : o[0].toUpperCase() + o.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={<ScrollText size={20} />} title="No audit rows match the current filter">
          Try clearing the search query or outcome filter.
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Incident</th>
                <th>Action</th>
                <th>Actor</th>
                <th>Outcome</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((a) => (
                <tr key={a.id}>
                  <td className="mono" title={dateTime(a.ts)}>
                    {clock(a.ts)}
                  </td>
                  <td>
                    {a.incident_id ? (
                      <a className="link-inline mono" href={href("incidents", a.incident_id)}>
                        #{a.incident_id}
                      </a>
                    ) : (
                      <span className="muted">–</span>
                    )}
                  </td>
                  <td>
                    <code>
                      {a.action} {a.target}
                    </code>
                  </td>
                  <td>{a.actor}</td>
                  <td>
                    <Badge tone={OUTCOME_TONE[a.outcome] ?? "neutral"}>{a.outcome}</Badge>
                  </td>
                  <td className="small muted">{a.detail || "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager offset={offset} limit={PAGE} total={data.total} onChange={setOffset} />
    </div>
  );
}
