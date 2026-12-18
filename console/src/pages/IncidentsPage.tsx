import { useEffect, useState } from "react";
import { CheckCircle2, FlameKindling, History, Siren } from "lucide-react";
import { api, clock, humanize } from "../api";
import { IncidentPanel } from "../components/IncidentPanel";
import { Badge, Card, EmptyState, ErrorState, INCIDENT_TONE, SkeletonRows } from "../components/ui";
import { useData } from "../context/data";
import { HYPOTHESIS_LABEL, STATUS_LABEL } from "../lib/derive";
import { href } from "../lib/router";
import { usePoll } from "../usePoll";

export function IncidentsPage({
  paramId,
  onOpenReport,
}: {
  paramId: number | null;
  onOpenReport: (id: number) => void;
}) {
  const { openId, recent, version, invalidate } = useData();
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
    1500,
    [shownId, version],
    { keepPrevious: false, enabled: shownId !== null },
  );

  return (
    <div className="incidents-layout">
      <div className="incidents-main">
        {shownId === null ? (
          <Card title="Active incident investigation" icon={<Siren size={18} />}>
            <EmptyState icon={<CheckCircle2 size={24} />} title="No incidents recorded">
              The agent is continuously monitoring all services. Inject a fault or run a fire drill to observe detection, diagnosis, and remediation.
            </EmptyState>
          </Card>
        ) : incident.loading && !incident.data ? (
          <Card title={`Incident #${shownId}`} icon={<Siren size={18} />}>
            <SkeletonRows rows={6} h={22} />
          </Card>
        ) : incident.error && !incident.data ? (
          <Card title={`Incident #${shownId}`} icon={<Siren size={18} />}>
            <ErrorState message={incident.error} onRetry={incident.refresh} />
          </Card>
        ) : incident.data ? (
          <IncidentPanel incident={incident.data} onChanged={invalidate} onOpenReport={onOpenReport} />
        ) : null}
      </div>

      <Card
        title="Recent incidents"
        subtitle={openId !== null ? `Auto-following live Incident #${openId}` : "Select an incident to inspect"}
        icon={<History size={18} />}
        actions={
          <a className="btn btn-ghost btn-xs" href={href("history")}>
            All history
          </a>
        }
      >
        {recent.loading && !recent.data ? (
          <SkeletonRows rows={5} />
        ) : !recent.data || recent.data.items.length === 0 ? (
          <p className="muted small">No incidents yet.</p>
        ) : (
          <ul className="incident-picker">
            {recent.data.items.slice(0, 12).map((inc) => {
              const active = inc.id === shownId;
              return (
                <li key={inc.id}>
                  <button
                    type="button"
                    className={`inc-pick-item${active ? " active" : ""}`}
                    onClick={() => setSelected(inc.id)}
                  >
                    <div className="inc-pick-top">
                      <span className="mono">
                        <strong>#{inc.id}</strong>
                        {inc.root ? ` · ${inc.root}` : ""}
                      </span>
                      <Badge tone={INCIDENT_TONE[inc.status] ?? "neutral"} dot pulse={inc.status !== "resolved"}>
                        {STATUS_LABEL[inc.status] ?? humanize(inc.status)}
                      </Badge>
                    </div>
                    <div className="inc-pick-sub">
                      <span>{inc.hypothesis ? HYPOTHESIS_LABEL[inc.hypothesis] ?? humanize(inc.hypothesis) : "Investigating"}</span>
                      <span className="mono">
                        {inc.drill_id && <FlameKindling size={11} aria-hidden="true" />} {clock(inc.started_at)}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
