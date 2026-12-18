export type Finding = {
  subject: string;
  kind: string;
  value: number;
  baseline: number | null;
  severity: number;
  text: string;
};

export type NodeHealth = {
  name: string;
  kind: "service" | "datastore";
  status: "ok" | "degraded" | "down";
  rps: number;
  error_ratio: number;
  latency_ms: number | null;
  version: string | null;
  findings: Finding[];
};

export type Edge = {
  source: string;
  target: string;
  rps: number;
  error_ratio: number;
  latency_ms: number | null;
  anomalous: boolean;
};

export type SeriesPoint = {
  ts: number;
  nodes: Record<string, { rps: number; error_ratio: number; latency_ms: number | null; status: string }>;
};

export type Status = {
  ts: number | null;
  mode: "llm" | "rules";
  auto_remediate: boolean;
  autonomy: "off" | "earned" | "always";
  drill_id: number | null;
  baselines_ready: boolean;
  nodes: NodeHealth[];
  edges: Edge[];
  topology: Record<string, string[]>;
  open_incident_id: number | null;
  series: SeriesPoint[];
};

export type Suspect = {
  node: string;
  score: number;
  role: "root" | "symptom";
  reason: string;
  explained_by: string[];
  findings: Finding[];
};

export type Action = { type: string; target: string; params: Record<string, string>; reason: string };

export type Diagnosis = {
  root: string;
  hypothesis: string;
  confidence: number;
  suspects: Suspect[];
  impact: string[];
  action: Action;
};

export type IncidentEvent = { ts: number; kind: string; message: string };

export type Incident = {
  id: number;
  status: string;
  started_at: number;
  detected_at: number;
  diagnosed_at: number | null;
  action_at: number | null;
  resolved_at: number | null;
  root: string | null;
  hypothesis: string | null;
  confidence: number | null;
  diagnosis: Diagnosis | null;
  explanation: string | null;
  explanation_source: string | null;
  drill_id: number | null;
  verified: number | null;
  autonomy: AutonomyDecision | null;
  events?: IncidentEvent[];
};

export type TrustState = {
  class: string;
  label: string;
  fix: string;
  level: "autonomous" | "supervised" | "locked" | "held";
  records: number;
  successes: number;
  rate: number | null;
  lower_bound: number;
  streak: number;
  needed: number | null;
  reason: string;
  sources?: Record<string, number>;
  hold?: { actor: string; ts: number } | null;
};

export type AutonomyDecision = {
  mode: "auto" | "approval" | "escalate";
  class: string;
  level: string;
  reason: string;
  trust: TrustState | null;
};

export type TrustEvent = { id: number; ts: number; klass: string; kind: string; detail: string };

/** One judged call in the trust ledger (returned by /api/trust as `evidence`). */
export type TrustEvidence = {
  id: number;
  ts: number;
  klass: string;
  ok: number;
  source: string;
  incident_id: number | null;
  drill_id: number | null;
  detail: string | null;
};

export type Trust = {
  mode: string;
  policy: { threshold: number; confidence_z: number; min_streak: number; window: number };
  classes: TrustState[];
  events: TrustEvent[];
  evidence?: TrustEvidence[];
};

export type Drill = {
  id: number;
  started_at: number;
  ended_at: number | null;
  fault: string;
  expected_root: string;
  expected_action: string;
  incident_id: number | null;
  diagnosed_root: string | null;
  diagnosed_action: string | null;
  klass: string | null;
  autonomous: number | null;
  detect_s: number | null;
  diagnose_s: number | null;
  recover_s: number | null;
  outcome: string | null;
  detail: string | null;
};

export type Campaign = {
  running: boolean;
  stopping: boolean;
  rounds: number;
  faults: string[];
  total: number;
  done: number;
  started_at: number;
  ended_at: number | null;
  error: string | null;
  first_drill_id?: number;
};

export type DrillPage = Page<Drill> & {
  current: { fault: string; phase: string; started_at: number; drill_id: number | null } | null;
  campaign: Campaign | null;
};

export type ScoreRow = {
  fault: string;
  drills: number;
  detected: number;
  root_correct: number;
  action_correct: number;
  passed: number;
  autonomous: number;
  median_detect_s: number | null;
  median_diagnose_s: number | null;
  median_recover_s: number | null;
};

export type AuditRow = {
  id: number;
  ts: number;
  incident_id: number | null;
  actor: string;
  action: string;
  target: string;
  params: Record<string, string>;
  outcome: string;
  detail: string;
  drill?: number;
};

export type Page<T> = { items: T[]; total: number; limit: number; offset: number };

export type Fault = { id: string; label: string; description: string };
export type ChaosEntry = { id: number; ts: number; fault: string; detail: string };
export type Expected = Record<string, { root: string; action: string }>;

const TIMEOUT_MS = 10_000;

/**
 * fetch wrapper: JSON in/out, readable errors, a hard timeout so a hung agent
 * never blocks polling, and an optional caller signal to cancel stale requests.
 */
async function request<T>(path: string, init?: RequestInit & { signal?: AbortSignal }): Promise<T> {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, TIMEOUT_MS);
  const outer = init?.signal;
  const onAbort = () => ctrl.abort();
  if (outer) {
    if (outer.aborted) ctrl.abort();
    else outer.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (init?.body) headers["Content-Type"] = "application/json";
    let res: Response;
    try {
      res = await fetch(path, { ...init, signal: ctrl.signal, headers: { ...headers, ...(init?.headers ?? {}) } });
    } catch (e) {
      if (timedOut) throw new Error("The agent did not answer in time");
      if (ctrl.signal.aborted) throw e; // cancelled by the caller; ignored upstream
      throw new Error("Network error: the agent API is unreachable");
    }
    if (!res.ok) {
      let detail = `${res.status} ${res.statusText}`;
      try {
        const body = await res.json();
        if (body?.detail) detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
      } catch {
        /* not JSON */
      }
      throw new ApiError(detail, res.status);
    }
    const type = res.headers.get("content-type") ?? "";
    return (type.includes("application/json") ? await res.json() : await res.text()) as T;
  } finally {
    window.clearTimeout(timer);
    outer?.removeEventListener("abort", onAbort);
  }
}

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

type Sig = AbortSignal | undefined;

export const api = {
  health: (signal?: Sig) => request<{ status: string }>("/api/health", { signal }),
  status: (signal?: Sig) => request<Status>("/api/status", { signal }),
  incidents: (limit: number, offset: number, signal?: Sig) =>
    request<Page<Incident>>(`/api/incidents?limit=${limit}&offset=${offset}`, { signal }),
  incident: (id: number, signal?: Sig) => request<Incident>(`/api/incidents/${id}`, { signal }),
  report: (id: number) => request<string>(`/api/incidents/${id}/report`),
  approve: (id: number, actor: string) =>
    request<{ ok: boolean; outcome: string; detail: string }>(`/api/incidents/${id}/approve`, {
      method: "POST",
      body: JSON.stringify({ actor }),
    }),
  deny: (id: number, actor: string) =>
    request<{ ok: boolean }>(`/api/incidents/${id}/deny`, { method: "POST", body: JSON.stringify({ actor }) }),
  audit: (limit: number, offset: number, signal?: Sig) =>
    request<Page<AuditRow>>(`/api/audit?limit=${limit}&offset=${offset}`, { signal }),
  chaos: (signal?: Sig) => request<{ faults: Fault[]; log: ChaosEntry[] }>("/api/chaos", { signal }),
  expected: (signal?: Sig) => request<Expected>("/api/chaos/expected", { signal }),
  inject: (fault: string) => request<{ fault: string; detail: string }>(`/api/chaos/${fault}`, { method: "POST" }),
  reset: () => request<{ done: string[] }>("/api/chaos/reset", { method: "POST" }),
  trust: (signal?: Sig) => request<Trust>("/api/trust", { signal }),
  hold: (klass: string, on: boolean, actor = "console-user") =>
    request<{ ok: boolean }>(`/api/trust/${klass}/hold`, {
      method: "POST",
      body: JSON.stringify({ actor, on }),
    }),
  resetTrust: () => request<{ ok: boolean }>("/api/trust/reset", { method: "POST" }),
  drills: (limit: number, offset: number, signal?: Sig) =>
    request<DrillPage>(`/api/drills?limit=${limit}&offset=${offset}`, { signal }),
  scorecard: (signal?: Sig) => request<{ rows: ScoreRow[] }>("/api/drills/summary", { signal }),
  startDrills: (rounds: number, faults: string[] | null) =>
    request<Campaign>("/api/drills/campaign", { method: "POST", body: JSON.stringify({ rounds, faults }) }),
  stopDrills: () => request<{ stopping: boolean }>("/api/drills/stop", { method: "POST" }),
};

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ------------------------------------------------------------------ formatting
export function secs(x: number | null | undefined): string {
  return x === null || x === undefined ? "–" : `${x.toFixed(1)}s`;
}

export function clock(ts: number | null | undefined): string {
  if (!ts) return "–";
  return new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function dateTime(ts: number | null | undefined): string {
  if (!ts) return "–";
  return new Date(ts * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function since(ts: number | null | undefined, from: number): string {
  if (!ts) return "–";
  return `+${Math.max(0, ts - from).toFixed(0)}s`;
}

/** "12s ago", "4m ago", "2h ago" relative to `now` (seconds). */
export function ago(ts: number | null | undefined, now: number = Date.now() / 1000): string {
  if (!ts) return "–";
  const d = Math.max(0, now - ts);
  if (d < 5) return "just now";
  if (d < 60) return `${Math.floor(d)}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}

export function duration(s: number | null | undefined): string {
  if (s === null || s === undefined) return "–";
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return m < 60 ? `${m}m ${r}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function pct(x: number | null | undefined): string {
  if (x === null || x === undefined || Number.isNaN(x)) return "–";
  return `${(x * 100).toFixed(x > 0 && x < 0.1 ? 1 : 0)}%`;
}

export function ms(x: number | null | undefined): string {
  return x === null || x === undefined ? "–" : `${x < 10 ? x.toFixed(1) : Math.round(x)} ms`;
}

export function humanize(s: string | null | undefined): string {
  return (s ?? "").replace(/_/g, " ");
}
