import { useState } from "react";
import {
  Clock,
  Database,
  Flame,
  Gauge,
  PackageX,
  RotateCcw,
  Settings2,
  Skull,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api, clock, errorText } from "../api";
import { useData } from "../context/data";
import { useConfirm, useToast } from "./feedback";
import { Badge, Card, EmptyState, ErrorState, SkeletonRows, Spinner } from "./ui";

const FAULT_META: Record<string, { icon: LucideIcon; impact: string; severity: "bad" | "warn"; category: string }> = {
  payments_crash: { icon: Skull, impact: "Stops payments container", severity: "bad", category: "SERVICE CRASH" },
  payments_slow: { icon: Gauge, impact: "+1500 ms latency (transient)", severity: "warn", category: "PROCESS DEGRADATION" },
  payments_bad_config: { icon: Settings2, impact: "+1500 ms latency (persisted)", severity: "bad", category: "BAD CONFIGURATION" },
  orders_bad_deploy: { icon: PackageX, impact: "Deploys orders v2 (~40% 5xx)", severity: "bad", category: "DEPLOYMENT FAILURE" },
  postgres_slow: { icon: Database, impact: "+800 ms Toxiproxy delay", severity: "warn", category: "NETWORK / DATASTORE" },
};

export function ChaosPanel({ onChanged, compact = false }: { onChanged: () => void; compact?: boolean }) {
  const { chaos, status } = useData();
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  const drillRunning = Boolean(status.data?.drill_id);
  const data = chaos.data;

  const run = async (id: string, label: string, description?: string) => {
    const ok = await confirm({
      title: id === "reset" ? "Execute full fault recovery?" : `Inject fault: ${label}?`,
      body:
        id === "reset" ? (
          <p>
            Clears Toxiproxy latency rules, restarts stopped service containers, and restores all demo services to <code>v1</code>.
          </p>
        ) : (
          <>
            <p>{description ?? "This injects a live fault into the running microservices stack."}</p>
            <p className="muted small">
              TRIAGE is not informed of the injection and must detect, isolate root cause, and remediate from live telemetry.
            </p>
          </>
        ),
      confirm: id === "reset" ? "Recover & reset all" : "Execute injection",
      tone: id === "reset" ? "primary" : "warn",
    });
    if (!ok) return;

    setBusy(id);
    try {
      if (id === "reset") {
        const r = await api.reset();
        toast(
          r.done.length ? "success" : "info",
          r.done.length ? "Recovery complete" : "Nothing to undo",
          r.done.length ? r.done.join(", ") : "No active injected faults were found.",
        );
      } else {
        const r = await api.inject(id);
        toast("warn", `Fault injected: ${label}`, r.detail);
      }
      await chaos.refresh();
      onChanged();
    } catch (e) {
      toast("error", id === "reset" ? "Recovery failed" : `Could not inject ${label}`, errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      title="Break things on purpose"
      subtitle="Controlled fault injection against the live microservices network. The diagnosis engine observes metrics only."
      icon={<Flame size={16} />}
      className="hud-frame"
      actions={
        <button
          className="btn btn-primary btn-sm"
          disabled={busy !== null}
          onClick={() => run("reset", "Recover & Undo All Faults")}
        >
          {busy === "reset" ? <Spinner /> : <RotateCcw size={14} aria-hidden="true" />}
          Recover &amp; Undo All
        </button>
      }
    >
      {drillRunning && (
        <div className="decision-banner decision-warn" style={{ marginBottom: 14 }}>
          <Zap size={15} aria-hidden="true" />
          <span>Fire drill #{status.data?.drill_id} is active. Manual fault injection is locked until the drill concludes.</span>
        </div>
      )}

      {chaos.loading && !data ? (
        <SkeletonRows rows={5} h={42} />
      ) : chaos.error && !data ? (
        <ErrorState message={chaos.error} onRetry={chaos.refresh} />
      ) : !data || data.faults.length === 0 ? (
        <EmptyState icon={<Flame size={20} />} title="No injectable faults reported">
          Connect to the running TRIAGE agent to load simulation scenarios.
        </EmptyState>
      ) : (
        <div className={`fault-grid${compact ? " compact" : ""}`}>
          {data.faults.map((f) => {
            const meta = FAULT_META[f.id] ?? {
              icon: Zap,
              impact: "Injects fault",
              severity: "warn" as const,
              category: "FAULT SCENARIO",
            };
            const Icon = meta.icon;
            const isRunning = busy === f.id;
            return (
              <button
                key={f.id}
                type="button"
                className={`fault-card sev-${meta.severity}`}
                disabled={busy !== null || drillRunning}
                onClick={() => run(f.id, f.label, f.description)}
              >
                <div className="fault-card-top">
                  <span className={`fault-icon tone-${meta.severity}`} aria-hidden="true">
                    {isRunning ? <Spinner size={15} /> : <Icon size={15} />}
                  </span>
                  <div className="fault-card-title">
                    <span className="fault-cat mono">{meta.category}</span>
                    <strong>{f.label}</strong>
                    <Badge tone={meta.severity}>{meta.impact}</Badge>
                  </div>
                </div>
                <p className="fault-desc">{f.description}</p>
              </button>
            );
          })}
        </div>
      )}

      {!compact && data && (
        <div className="chaos-history">
          <h3 className="section-label">
            <Clock size={14} aria-hidden="true" /> Operations Timeline ({data.log.length})
          </h3>
          {data.log.length === 0 ? (
            <p className="muted small">No simulation operations executed in this session.</p>
          ) : (
            <ul className="timeline">
              {data.log.slice(0, 12).map((c) => (
                <li key={c.id} className="timeline-item">
                  <span className={`tl-dot tone-${c.fault === "reset" ? "ok" : "warn"}`} aria-hidden="true" />
                  <div className="tl-content">
                    <div className="tl-meta">
                      <time className="mono">{clock(c.ts)}</time>
                      <Badge tone={c.fault === "reset" ? "ok" : "warn"}>{c.fault}</Badge>
                    </div>
                    <p className="tl-msg">{c.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
