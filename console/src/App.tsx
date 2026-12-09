import { useEffect, useState } from "react";
import { api } from "./api";
import { usePoll } from "./usePoll";
import { DrillPanel, TrustPanel } from "./components/Autonomy";
import { ChaosPanel } from "./components/ChaosPanel";
import { IncidentPanel } from "./components/IncidentPanel";
import { ServiceMap } from "./components/ServiceMap";
import { AuditLog, IncidentHistory, ServicesTable } from "./components/Tables";

export function App() {
  const status = usePoll(api.status, 1500);
  const chaos = usePoll(api.chaos, 10000);
  const [selected, setSelected] = useState<number | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [report, setReport] = useState<{ id: number; text: string } | null>(null);

  const openId = status.data?.open_incident_id ?? null;
  // Follow a live incident automatically; otherwise show what the user picked, or the latest one.
  const latest = usePoll(() => api.incidents(1, 0), 3000, [refreshKey]);
  const shownId = openId ?? selected ?? latest.data?.items[0]?.id ?? null;
  const incident = usePoll(
    () => (shownId === null ? Promise.resolve(null) : api.incident(shownId)),
    1500,
    [shownId, refreshKey],
  );

  useEffect(() => {
    if (openId !== null) setSelected(null);
  }, [openId]);

  const bump = () => setRefreshKey((k) => k + 1);
  const openReport = async (id: number) => {
    try {
      setReport({ id, text: await api.report(id) });
    } catch (e) {
      setReport({ id, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const s = status.data;
  const root = openId !== null ? incident.data?.diagnosis?.root ?? null : null;
  const overall = !s ? "connecting" : s.nodes.some((n) => n.status !== "ok") ? "degraded" : "ok";

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true">T</span>
          <div>
            <h1>Triage</h1>
            <p className="small muted">Incident detection, root-cause analysis and guarded remediation</p>
          </div>
        </div>
        <div className="badges">
          <span className={`pill pill-overall-${overall}`}>
            {overall === "ok" ? "All systems normal" : overall === "degraded" ? "Problem detected" : "Connecting…"}
          </span>
          {s && <span className="pill">{s.mode === "llm" ? "LLM explanations" : "Rules mode"}</span>}
          {s && (
            <span className="pill">
              {s.autonomy === "earned" ? "Earned autonomy" : s.autonomy === "always" ? "Auto-fix always" : "Fixes need approval"}
            </span>
          )}
          {s?.drill_id && <span className="pill pill-warn">Fire drill #{s.drill_id} running</span>}
          {s && !s.baselines_ready && <span className="pill pill-warn">Learning normal behaviour…</span>}
        </div>
      </header>

      {status.error && <p className="banner">Cannot reach the agent API: {status.error}</p>}

      <main className="grid">
        <section className="card map-card">
          <h2>Live service map</h2>
          {s ? (
            <ServiceMap nodes={s.nodes} edges={s.edges} topology={s.topology} root={root} />
          ) : (
            <p className="muted">Waiting for the first scrape…</p>
          )}
          <p className="muted small">Arrows show who calls whom, learned from live traffic. Red means that call path is failing or slow.</p>
        </section>

        <ChaosPanel onChanged={bump} />

        <div className="wide">
          {incident.data ? (
            <IncidentPanel incident={incident.data} onChanged={bump} onOpenReport={openReport} />
          ) : (
            <section className="card">
              <h2>No incidents</h2>
              <p className="muted">The agent is watching. Inject a fault to see it detect, diagnose and fix a problem.</p>
            </section>
          )}
        </div>

        <section className="card wide">
          <h2>Earned autonomy</h2>
          <TrustPanel refreshKey={refreshKey} onChanged={bump} />
        </section>

        <section className="card wide">
          <h2>Fire drills</h2>
          <DrillPanel faults={chaos.data?.faults ?? []} refreshKey={refreshKey} onChanged={bump} />
        </section>

        <section className="card wide">
          <h2>Components</h2>
          {s && <ServicesTable nodes={s.nodes} series={s.series} />}
        </section>

        <section className="card wide">
          <h2>Incident history</h2>
          <IncidentHistory onSelect={setSelected} onOpenReport={openReport} refreshKey={refreshKey} />
        </section>

        <section className="card wide">
          <h2>Audit log</h2>
          <AuditLog refreshKey={refreshKey} />
        </section>
      </main>

      {report && (
        <div className="modal" role="dialog" aria-modal="true" aria-label={`Incident ${report.id} report`} onClick={() => setReport(null)}>
          <div className="modal-body" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Incident #{report.id} report</h2>
              <button onClick={() => setReport(null)}>Close</button>
            </div>
            <pre className="report">{report.text}</pre>
          </div>
        </div>
      )}
    </>
  );
}
