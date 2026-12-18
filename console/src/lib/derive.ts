/**
 * Pure helpers that turn raw API payloads into what the console displays.
 * Nothing here invents data: every value is computed from backend fields,
 * and anything that cannot be computed returns null so the UI can say so.
 */
import type { Incident, NodeHealth, SeriesPoint, Status, TrustState } from "../api";

export type Overall = "connecting" | "offline" | "ok" | "degraded" | "critical";

export const STATUS_LABEL: Record<string, string> = {
  open: "Investigating",
  awaiting_approval: "Awaiting approval",
  remediating: "Verifying fix",
  escalated: "Escalated",
  resolved: "Resolved",
};

export const HYPOTHESIS_LABEL: Record<string, string> = {
  crash: "Service crashed",
  bad_deploy: "Bad deploy",
  degraded_process: "Degraded process",
  dependency_degraded: "Datastore degraded",
};

export const LEVEL_LABEL: Record<TrustState["level"], string> = {
  autonomous: "Autonomous",
  supervised: "Needs approval",
  held: "On hold",
  locked: "Locked",
};

export const OUTCOME_LABEL: Record<string, string> = {
  pass: "Pass",
  wrong_root: "Wrong root cause",
  wrong_action: "Wrong action",
  not_recovered: "Fix did not work",
  missed: "Missed",
  aborted: "Not scored",
};

export function overallHealth(status: Status | null, apiError: string | null): Overall {
  if (!status) return apiError ? "offline" : "connecting";
  if (apiError) return "offline";
  if (status.nodes.some((n) => n.status === "down")) return "critical";
  if (status.nodes.some((n) => n.status !== "ok")) return "degraded";
  return "ok";
}

export const OVERALL_LABEL: Record<Overall, string> = {
  connecting: "Connecting…",
  offline: "Agent unreachable",
  ok: "All systems operational",
  degraded: "Degraded performance",
  critical: "Service outage",
};

/** Services nobody else calls: where user traffic enters the system. */
export function ingressNodes(nodes: NodeHealth[], topology: Record<string, string[]>): NodeHealth[] {
  const called = new Set(Object.values(topology).flat());
  const services = nodes.filter((n) => n.kind === "service");
  const entry = services.filter((n) => !called.has(n.name));
  return entry.length ? entry : services;
}

export type SystemMetrics = {
  total: number;
  healthy: number;
  degraded: number;
  down: number;
  healthRatio: number | null;
  ingressRps: number | null;
  errorRatio: number | null;
  avgLatency: number | null;
};

type NodeLike = { name: string; rps: number; error_ratio: number; latency_ms: number | null; status: string };

function aggregate(nodes: NodeLike[], kinds: Map<string, string>, ingress: Set<string>): Omit<SystemMetrics, "total" | "healthy" | "degraded" | "down"> & { healthy: number; total: number } {
  const total = nodes.length;
  const healthy = nodes.filter((n) => n.status === "ok").length;
  const entry = nodes.filter((n) => ingress.has(n.name) && n.status !== "down");
  const rps = entry.reduce((a, n) => a + n.rps, 0);
  const errs = entry.reduce((a, n) => a + n.rps * n.error_ratio, 0);
  const lat = nodes.filter((n) => kinds.get(n.name) === "service" && n.status !== "down" && n.latency_ms !== null);
  return {
    total,
    healthy,
    healthRatio: total ? healthy / total : null,
    ingressRps: entry.length ? rps : null,
    errorRatio: entry.length && rps > 0 ? errs / rps : entry.length ? 0 : null,
    avgLatency: lat.length ? lat.reduce((a, n) => a + (n.latency_ms ?? 0), 0) / lat.length : null,
  };
}

export function systemMetrics(status: Status): SystemMetrics {
  const kinds = new Map(status.nodes.map((n) => [n.name, n.kind]));
  const ingress = new Set(ingressNodes(status.nodes, status.topology).map((n) => n.name));
  const a = aggregate(status.nodes, kinds, ingress);
  return {
    ...a,
    degraded: status.nodes.filter((n) => n.status === "degraded").length,
    down: status.nodes.filter((n) => n.status === "down").length,
  };
}

/** Per-tick system aggregates from the agent's rolling series, for sparklines. */
export function systemSeries(status: Status) {
  const kinds = new Map(status.nodes.map((n) => [n.name, n.kind]));
  const ingress = new Set(ingressNodes(status.nodes, status.topology).map((n) => n.name));
  return status.series.map((p) => {
    const nodes = Object.entries(p.nodes).map(([name, v]) => ({ name, ...v }));
    const a = aggregate(nodes, kinds, ingress);
    return { ts: p.ts, ...a };
  });
}

export function nodeSeries(series: SeriesPoint[], name: string, key: "rps" | "error_ratio" | "latency_ms") {
  return series.map((p) => {
    const n = p.nodes[name];
    if (!n || n.status === "down") return null;
    return n[key];
  });
}

// ------------------------------------------------------------------ severity
export type Severity = { level: "sev1" | "sev2" | "sev3" | "pending"; label: string; short: string; why: string };

/**
 * The agent has no severity field, so the console derives one from facts the
 * diagnosis does contain: the failure type and the blast radius.
 */
export function severity(inc: Incident): Severity {
  const d = inc.diagnosis;
  if (!d) return { level: "pending", label: "Triaging", short: "TBD", why: "Severity is set once a root cause is ranked." };
  const rootFindings = d.suspects.find((s) => s.node === d.root)?.findings ?? [];
  const errorHeavy = rootFindings.some((f) => f.kind === "errors" && f.value >= 0.2);
  if (d.hypothesis === "crash" || rootFindings.some((f) => f.kind === "down"))
    return { level: "sev1", label: "Critical", short: "SEV1", why: `${d.root} is not responding.` };
  if (d.impact.length >= 2 || errorHeavy || d.hypothesis === "dependency_degraded")
    return {
      level: "sev2",
      label: "High",
      short: "SEV2",
      why: d.impact.length >= 2 ? `Impacts ${d.impact.length} upstream services.` : errorHeavy ? "High error rate at the root." : "A shared datastore is degraded.",
    };
  return { level: "sev3", label: "Medium", short: "SEV3", why: "Contained blast radius." };
}

// ----------------------------------------------------------------- lifecycle
export type StepState = "done" | "active" | "pending" | "failed" | "warn" | "skipped";
export type Step = { key: string; label: string; state: StepState; ts: number | null; note?: string };

export function lifecycle(inc: Incident): Step[] {
  const events = inc.events ?? [];
  const escalatedEvt = events.find((e) => e.kind === "escalated");
  const wasEscalated = inc.status === "escalated" || Boolean(escalatedEvt);
  const mode = inc.autonomy?.mode ?? null;
  const diagnosed = Boolean(inc.diagnosed_at);

  const steps: Step[] = [
    { key: "detected", label: "Detected", state: "done", ts: inc.detected_at },
    {
      key: "investigating",
      label: "Investigating",
      state: diagnosed ? "done" : inc.status === "open" ? "active" : "skipped",
      ts: inc.detected_at,
    },
    { key: "diagnosed", label: "Diagnosed", state: diagnosed ? "done" : "pending", ts: inc.diagnosed_at },
  ];

  // Decision: who acts, and did it happen?
  let decision: Step;
  if (!diagnosed) decision = { key: "decision", label: "Decision", state: "pending", ts: null };
  else if (mode === "escalate")
    decision = { key: "decision", label: "Escalated to human", state: "warn", ts: inc.diagnosed_at, note: "No automatic fix" };
  else if (mode === "auto")
    decision = {
      key: "decision",
      label: "Autonomous action",
      state: inc.action_at ? "done" : wasEscalated ? "failed" : "active",
      ts: inc.action_at,
    };
  else if (inc.status === "awaiting_approval")
    decision = { key: "decision", label: "Awaiting approval", state: "active", ts: null };
  else if (inc.action_at)
    decision = { key: "decision", label: "Approved", state: "done", ts: inc.action_at };
  else if (wasEscalated)
    decision = { key: "decision", label: "Declined / blocked", state: "failed", ts: escalatedEvt?.ts ?? null };
  else decision = { key: "decision", label: "Awaiting approval", state: "pending", ts: null };
  steps.push(decision);

  // Verification only exists when a fix actually ran.
  let verify: Step;
  if (!inc.action_at)
    verify = { key: "verify", label: "Verifying", state: diagnosed && (wasEscalated || inc.status === "resolved") ? "skipped" : "pending", ts: null };
  else if (inc.verified === 1)
    verify = { key: "verify", label: "Fix verified", state: "done", ts: events.find((e) => e.kind === "verified")?.ts ?? inc.resolved_at };
  else if (inc.verified === 0)
    verify = { key: "verify", label: "Fix failed", state: "failed", ts: events.find((e) => e.kind === "verify_failed")?.ts ?? null };
  else if (inc.status === "resolved") verify = { key: "verify", label: "Verifying", state: "done", ts: inc.resolved_at };
  else verify = { key: "verify", label: "Verifying", state: "active", ts: inc.action_at };
  steps.push(verify);

  if (inc.status === "resolved")
    steps.push({ key: "outcome", label: "Resolved", state: "done", ts: inc.resolved_at });
  else if (inc.status === "escalated")
    steps.push({ key: "outcome", label: "Escalated", state: "warn", ts: escalatedEvt?.ts ?? null, note: "Waiting for recovery" });
  else steps.push({ key: "outcome", label: "Resolved", state: "pending", ts: null });

  return steps;
}

export function isActive(inc: Pick<Incident, "status">): boolean {
  return inc.status !== "resolved";
}
