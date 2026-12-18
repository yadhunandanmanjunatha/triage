import { useCallback, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { AlertTriangle, BarChart3, Copy, Download, FileText, History, RefreshCw, ScrollText } from "lucide-react";
import { api, errorText } from "./api";
import { DrillPanel, TrustPanel } from "./components/Autonomy";
import { BootSequence } from "./components/BootSequence";
import { ChaosPanel } from "./components/ChaosPanel";
import { MetricsCharts } from "./components/Charts";
import { ConfirmProvider, Modal, ToastProvider, useToast } from "./components/feedback";
import { NAV, Sidebar } from "./components/layout/Sidebar";
import { Topbar } from "./components/layout/Topbar";
import { AuditLog, IncidentHistory, ServicesTable } from "./components/Tables";
import { Card, SkeletonRows } from "./components/ui";
import { DataProvider, useData } from "./context/data";
import { useHashRoute } from "./lib/router";
import { IncidentsPage } from "./pages/IncidentsPage";
import { InvestigationPage } from "./pages/InvestigationPage";
import { OverviewPage } from "./pages/OverviewPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TopologyPage } from "./pages/TopologyPage";

function Shell() {
  const { route, param, navigate } = useHashRoute();
  const { status, chaos, version, invalidate, prefs } = useData();
  const toast = useToast();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [report, setReport] = useState<{ id: number; text: string; loading: boolean } | null>(null);

  const openReport = useCallback(async (id: number) => {
    setReport({ id, text: "", loading: true });
    try {
      const text = await api.report(id);
      setReport({ id, text, loading: false });
    } catch (e) {
      setReport({ id, text: `Could not load report: ${errorText(e)}`, loading: false });
    }
  }, []);

  const copyReport = async () => {
    if (!report?.text) return;
    try {
      await navigator.clipboard.writeText(report.text);
      toast("success", "Report copied to clipboard");
    } catch {
      toast("error", "Clipboard access unavailable");
    }
  };

  const downloadReport = () => {
    if (!report?.text) return;
    const blob = new Blob([report.text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `triage-incident-${report.id}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const currentNav = NAV.find((n) => n.route === route);
  const title = route === "settings" ? "System Settings" : currentNav?.label ?? "Command Centre";
  const parsedParamId = param && /^\d+$/.test(param) ? Number(param) : null;

  return (
    <MotionConfig reducedMotion={prefs.reduceMotion ? "always" : "user"}>
      <BootSequence />
      <div className="ambient-grain" aria-hidden="true" />
      <div className="app-shell">
        <a href="#main-content" className="skip-link">
          Skip to content
        </a>

        <Sidebar route={route} mobileOpen={mobileOpen} onCloseMobile={() => setMobileOpen(false)} />

        <div className="app-main">
          <Topbar title={title} onMenu={() => setMobileOpen(true)} />

          {status.error && (
            <div className="api-banner" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <span className="mono">
                AGENT API LINK LOST — <strong>{status.error}</strong>
              </span>
              <button className="btn btn-ghost btn-xs" onClick={() => status.refresh()}>
                <RefreshCw size={12} aria-hidden="true" /> RECONNECT
              </button>
            </div>
          )}

          <AnimatePresence mode="wait">
            <motion.main
              id="main-content"
              className="page-body"
              key={route}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
              {route === "overview" && <OverviewPage onNavigate={navigate} onOpenReport={openReport} />}

              {route === "topology" && <TopologyPage initialNode={param} />}

              {route === "incidents" && <IncidentsPage paramId={parsedParamId} onOpenReport={openReport} />}

              {route === "investigation" && <InvestigationPage paramId={parsedParamId} onOpenReport={openReport} />}

              {route === "remediation" && <TrustPanel refreshKey={version} onChanged={invalidate} />}

              {route === "chaos" && <ChaosPanel onChanged={invalidate} />}

              {route === "drills" && (
                <DrillPanel faults={chaos.data?.faults ?? []} refreshKey={version} onChanged={invalidate} />
              )}

              {route === "metrics" && (
                <div className="stack">
                  {status.data ? (
                    <>
                      <MetricsCharts nodes={status.data.nodes} series={status.data.series} />
                      <Card
                        title="Service & Datastore Telemetry"
                        subtitle="Select any row to open its full node inspector in Service Network."
                        icon={<BarChart3 size={16} />}
                      >
                        <ServicesTable
                          nodes={status.data.nodes}
                          series={status.data.series}
                          onSelectNode={(name) => navigate("topology", name)}
                        />
                      </Card>
                    </>
                  ) : (
                    <Card title="Live Telemetry" icon={<BarChart3 size={16} />}>
                      <SkeletonRows rows={6} h={24} />
                    </Card>
                  )}
                </div>
              )}

              {route === "history" && (
                <Card
                  title="Historical Intelligence"
                  subtitle="Select any incident ID to open its full operational investigation."
                  icon={<History size={16} />}
                >
                  <IncidentHistory
                    onSelect={(id) => navigate("incidents", id)}
                    onOpenReport={openReport}
                    refreshKey={version}
                  />
                </Card>
              )}

              {route === "audit" && (
                <Card
                  title="Audit Records"
                  subtitle="Immutable operational ledger of every executed, autonomous, blocked, failed, and declined action."
                  icon={<ScrollText size={16} />}
                >
                  <AuditLog refreshKey={version} />
                </Card>
              )}

              {route === "settings" && <SettingsPage />}
            </motion.main>
          </AnimatePresence>
        </div>

        <Modal
          open={report !== null}
          onClose={() => setReport(null)}
          title={report ? `Incident #${report.id} Postmortem Report` : "Incident Report"}
          icon={<FileText size={16} />}
          size="lg"
          footer={
            <>
              <button className="btn btn-ghost btn-sm" onClick={copyReport} disabled={!report?.text || report.loading}>
                <Copy size={14} aria-hidden="true" /> Copy Markdown
              </button>
              <button className="btn btn-ghost btn-sm" onClick={downloadReport} disabled={!report?.text || report.loading}>
                <Download size={14} aria-hidden="true" /> Download .md
              </button>
              <button className="btn btn-primary btn-sm" onClick={() => setReport(null)} data-autofocus>
                Close
              </button>
            </>
          }
        >
          {report?.loading ? <SkeletonRows rows={8} /> : <pre className="report-pre">{report?.text}</pre>}
        </Modal>
      </div>
    </MotionConfig>
  );
}

export function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <DataProvider>
          <Shell />
        </DataProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}
