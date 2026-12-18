import { useState } from "react";
import {
  Activity,
  Award,
  Bot,
  CheckCircle2,
  FlameKindling,
  History,
  Lock,
  PauseCircle,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Square,
  TrendingUp,
  Unlock,
  XCircle,
} from "lucide-react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Fault, TrustState } from "../api";
import { api, clock, errorText, humanize, pct, secs } from "../api";
import { useData } from "../context/data";
import { LEVEL_LABEL, OUTCOME_LABEL } from "../lib/derive";
import { href } from "../lib/router";
import { usePoll } from "../usePoll";
import { AsyncButton, useConfirm, useToast } from "./feedback";
import { Badge, Card, EmptyState, ErrorState, Meter, OUTCOME_TONE, SkeletonRows } from "./ui";
import { Pager } from "./Tables";

const LEVEL_TONE: Record<TrustState["level"], "ok" | "warn" | "bad" | "neutral"> = {
  autonomous: "ok",
  supervised: "warn",
  held: "bad",
  locked: "neutral",
};

const LEVEL_ICON = {
  autonomous: Bot,
  supervised: ShieldAlert,
  held: PauseCircle,
  locked: Lock,
};

const EVENT_TONE: Record<string, "ok" | "bad" | "warn" | "info"> = {
  promoted: "ok",
  released: "ok",
  demoted: "bad",
  held: "warn",
};

/**
 * Technical Wilson confidence boundary visualizer:
 * plots the cautious Wilson Lower Confidence Bound (solid bar),
 * the uncertainty margin up to the raw observed success rate (hatched/translucent),
 * and the policy promotion gate line.
 */
function ConfidenceBoundaryGauge({
  lowerBound,
  rawRate,
  threshold,
  level,
}: {
  lowerBound: number;
  rawRate: number | null;
  threshold: number;
  level: TrustState["level"];
}) {
  const lcb = Math.max(0, Math.min(1, lowerBound));
  const raw = rawRate !== null ? Math.max(lcb, Math.min(1, rawRate)) : lcb;
  const gate = Math.max(0, Math.min(1, threshold));
  const color =
    level === "autonomous" ? "#34c77b" : level === "held" ? "#dc4c4c" : level === "locked" ? "#64748b" : "#38bdf8";

  return (
    <div className="cbg" role="img" aria-label={`Wilson lower bound ${Math.round(lcb * 100)}%, threshold ${Math.round(gate * 100)}%`}>
      <svg viewBox="0 0 260 36" className="cbg-svg" preserveAspectRatio="none">
        {/* Track */}
        <rect x="0" y="12" width="260" height="10" fill="rgba(148,163,184,0.1)" rx="1" />
        {/* Scale ticks */}
        {[0.25, 0.5, 0.75].map((t) => (
          <line key={t} x1={t * 260} y1="10" x2={t * 260} y2="24" stroke="rgba(148,163,184,0.18)" strokeWidth="1" />
        ))}
        {/* Confidence margin (LCB -> raw observed rate) */}
        {raw > lcb && (
          <rect x={lcb * 260} y="12" width={(raw - lcb) * 260} height="10" fill={color} fillOpacity="0.22" />
        )}
        {/* Solid Wilson Lower Confidence Bound */}
        <rect x="0" y="12" width={lcb * 260} height="10" fill={color} />
        {/* Raw rate tick */}
        {rawRate !== null && (
          <line x1={raw * 260} y1="9" x2={raw * 260} y2="25" stroke="#e2e8f0" strokeWidth="1.5" strokeOpacity="0.7" />
        )}
        {/* Promotion threshold gate */}
        <line x1={gate * 260} y1="4" x2={gate * 260} y2="30" stroke="#f59e0b" strokeWidth="1.6" strokeDasharray="3 2" />
        <text x={Math.min(256, gate * 260 + 4)} y="9" fill="#f59e0b" fontSize="8.5" fontFamily="var(--mono)">
          GATE {Math.round(gate * 100)}%
        </text>
      </svg>
      <div className="cbg-legend mono">
        <span>
          LCB <strong>{Math.round(lcb * 100)}%</strong>
        </span>
        <span className="muted">
          RAW {rawRate !== null ? `${Math.round(rawRate * 100)}%` : "–"}
        </span>
      </div>
    </div>
  );
}

export function TrustPanel({ onChanged }: { refreshKey?: number; onChanged: () => void }) {
  const { trust, actor } = useData();
  const confirm = useConfirm();
  const toast = useToast();

  if (trust.loading && !trust.data) {
    return (
      <Card title="Earned autonomy" icon={<Bot size={18} />}>
        <SkeletonRows rows={5} h={22} />
      </Card>
    );
  }
  if (trust.error && !trust.data) {
    return (
      <Card title="Earned autonomy" icon={<Bot size={18} />}>
        <ErrorState message={trust.error} onRetry={trust.refresh} />
      </Card>
    );
  }
  const data = trust.data;
  if (!data) return null;

  const p = data.policy;
  const autonomousCount = data.classes.filter((c) => c.level === "autonomous").length;
  const supervisedCount = data.classes.filter((c) => c.level === "supervised").length;
  const heldCount = data.classes.filter((c) => c.level === "held").length;
  const lockedCount = data.classes.filter((c) => c.level === "locked").length;
  const totalRecords = data.classes.reduce((a, c) => a + c.records, 0);
  const totalSuccesses = data.classes.reduce((a, c) => a + c.successes, 0);

  const toggleHold = async (c: TrustState) => {
    const turningOn = c.level !== "held";
    const ok = await confirm({
      title: turningOn ? `Put "${c.label}" on hold?` : `Release hold on "${c.label}"?`,
      body: turningOn ? (
        <p>
          While on hold, Triage will always ask for human approval before running <code>{c.fix}</code> for{" "}
          <strong>{c.label}</strong>, even if its trust score qualifies.
        </p>
      ) : (
        <p>
          Releasing the hold lets <strong>{c.label}</strong> follow normal earned-autonomy policy again.
        </p>
      ),
      confirm: turningOn ? "Put on hold" : "Release hold",
      tone: turningOn ? "warn" : "primary",
    });
    if (!ok) return;
    try {
      await api.hold(c.class, turningOn, actor);
      toast(
        turningOn ? "warn" : "success",
        turningOn ? `${c.label} put on hold` : `Hold released on ${c.label}`,
        turningOn ? "Every fix in this class now requires approval." : "Earned autonomy rules apply again.",
      );
      await trust.refresh();
      onChanged();
    } catch (e) {
      toast("error", "Could not update hold", errorText(e));
    }
  };

  const resetAll = async () => {
    const ok = await confirm({
      title: "Clear all trust records?",
      body: (
        <>
          <p>This permanently deletes every trust evidence entry and promotion/demotion event.</p>
          <p className="muted small">Autonomy will reset to zero and must be earned again through drills or incidents.</p>
        </>
      ),
      confirm: "Clear trust records",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.resetTrust();
      toast("info", "Trust records cleared", "All failure classes now start from zero.");
      await trust.refresh();
      onChanged();
    } catch (e) {
      toast("error", "Could not clear trust records", errorText(e));
    }
  };

  return (
    <div className="stack">
      {/* Policy & summary KPIs */}
      <div className="kpi-grid kpi-grid-4">
        <div className="kpi-card">
          <div className="kpi-head">
            <span>Autonomy mode</span>
            <Bot size={16} className="tone-ai" />
          </div>
          <div className="kpi-value">{data.mode === "earned" ? "Earned" : data.mode === "always" ? "Always" : "Off"}</div>
          <p className="kpi-sub">
            {data.mode === "earned"
              ? "Acts alone only when proven"
              : data.mode === "always"
                ? "Auto-fixes all executable classes"
                : "Every fix requires human approval"}
          </p>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span>Autonomous classes</span>
            <ShieldCheck size={16} className="tone-ok" />
          </div>
          <div className="kpi-value">
            {autonomousCount}
            <span className="kpi-denom"> / {data.classes.length - lockedCount} eligible</span>
          </div>
          <p className="kpi-sub">
            {supervisedCount} needs approval · {heldCount} on hold · {lockedCount} locked
          </p>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span>Promotion policy</span>
            <Award size={16} className="tone-info" />
          </div>
          <div className="kpi-value">
            ≥ {Math.round(p.threshold * 100)}%
            <span className="kpi-denom"> Wilson LCB</span>
          </div>
          <p className="kpi-sub">
            Min streak: {p.min_streak} in a row · Window: last {p.window}
          </p>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span>Ledger accuracy</span>
            <TrendingUp size={16} className="tone-ok" />
          </div>
          <div className="kpi-value">
            {totalRecords > 0 ? pct(totalSuccesses / totalRecords) : "–"}
          </div>
          <p className="kpi-sub">
            {totalRecords > 0 ? `${totalSuccesses} of ${totalRecords} judged calls right` : "No trust records yet"}
          </p>
        </div>
      </div>

      {/* Failure class trust cards */}
      <Card
        title="Failure class trust ledger"
        subtitle={`Wilson lower confidence bound (z = ${p.confidence_z}) over the last ${p.window} outcomes. A single wrong call revokes autonomy immediately.`}
        icon={<ShieldCheck size={18} />}
        actions={
          <AsyncButton className="btn btn-danger-ghost btn-sm" onClick={resetAll} busyLabel="Clearing…">
            <RotateCcw size={14} aria-hidden="true" /> Clear trust records
          </AsyncButton>
        }
      >
        <div className="trust-grid">
          {data.classes.map((c) => {
            const Icon = LEVEL_ICON[c.level];
            const tone = LEVEL_TONE[c.level];
            const sources = c.sources ? Object.entries(c.sources) : [];
            const streakRatio = Math.min(1, c.streak / Math.max(1, p.min_streak));
            return (
              <article key={c.class} className={`trust-card trust-level-${c.level}`}>
                <header className="trust-card-head">
                  <div>
                    <div className="trust-card-title">
                      <h3>{c.label}</h3>
                      <code>{c.fix}</code>
                    </div>
                    <p className="muted small">
                      {sources.length
                        ? sources
                            .map(
                              ([k, v]) =>
                                `${v} ${k === "drill" ? "drill" : k === "human" ? "operator review" : "auto-check"}${v === 1 ? "" : "s"}`,
                            )
                            .join(" · ")
                        : "No recorded outcomes yet"}
                    </p>
                  </div>
                  <Badge tone={tone} dot={c.level === "autonomous"} pulse={c.level === "autonomous"}>
                    <Icon size={12} aria-hidden="true" /> {LEVEL_LABEL[c.level]}
                  </Badge>
                </header>

                <div className="trust-metrics">
                  <div className="trust-metric">
                    <span className="muted small mono">WILSON CONFIDENCE BOUNDARY</span>
                    <ConfidenceBoundaryGauge
                      lowerBound={c.lower_bound}
                      rawRate={c.rate}
                      threshold={p.threshold}
                      level={c.level}
                    />
                  </div>

                  <div className="trust-mini-row">
                    <div>
                      <span className="muted small">Record</span>
                      <strong className="mono">
                        {c.records ? `${c.successes}/${c.records}` : "–"}
                        {c.rate !== null ? ` (${pct(c.rate)})` : ""}
                      </strong>
                    </div>
                    <div>
                      <span className="muted small">Correct streak</span>
                      <strong className="mono">
                        {c.streak} / {p.min_streak}
                      </strong>
                      <div className="streak-dots" aria-hidden="true">
                        {Array.from({ length: p.min_streak }, (_, i) => (
                          <span key={i} className={`streak-dot${i < c.streak ? " on" : ""}`} />
                        ))}
                      </div>
                    </div>
                    <div>
                      <span className="muted small">To earn</span>
                      <strong className="mono">
                        {c.level === "autonomous"
                          ? "Earned"
                          : c.level === "locked"
                            ? "Never"
                            : c.level === "held"
                              ? "On hold"
                              : c.needed !== null
                                ? `+${c.needed} right`
                                : "–"}
                      </strong>
                    </div>
                  </div>
                </div>

                <p className="trust-reason">{c.reason}</p>

                <footer className="trust-card-foot">
                  <span className="muted small">
                    {c.hold
                      ? `Held by ${c.hold.actor} at ${clock(c.hold.ts)}`
                      : c.level === "locked"
                        ? "Protected by policy"
                        : streakRatio >= 1 && c.lower_bound >= p.threshold
                          ? "Meets autonomy threshold"
                          : `Needs ≥${Math.round(p.threshold * 100)}% LCB & ${p.min_streak} streak`}
                  </span>
                  {c.level !== "locked" && (
                    <AsyncButton
                      className={`btn btn-sm ${c.level === "held" ? "btn-primary" : "btn-ghost"}`}
                      onClick={() => toggleHold(c)}
                    >
                      {c.level === "held" ? (
                        <>
                          <Unlock size={13} aria-hidden="true" /> Release hold
                        </>
                      ) : (
                        <>
                          <Lock size={13} aria-hidden="true" /> Put on hold
                        </>
                      )}
                    </AsyncButton>
                  )}
                </footer>
              </article>
            );
          })}
        </div>
      </Card>

      {/* Promotions/demotions + Recent evidence */}
      <div className="two-col">
        <Card title="Promotion & demotion history" icon={<History size={18} />}>
          {data.events.length === 0 ? (
            <EmptyState icon={<History size={20} />} title="No autonomy transitions yet">
              Run fire drills or resolve incidents to watch classes earn or lose autonomy.
            </EmptyState>
          ) : (
            <ul className="timeline">
              {data.events.map((e) => (
                <li key={e.id} className="timeline-item">
                  <span className={`tl-dot tone-${EVENT_TONE[e.kind] ?? "neutral"}`} aria-hidden="true" />
                  <div className="tl-content">
                    <div className="tl-meta">
                      <time className="mono">{clock(e.ts)}</time>
                      <Badge tone={EVENT_TONE[e.kind] ?? "neutral"}>{e.kind}</Badge>
                      <strong>{data.classes.find((c) => c.class === e.klass)?.label ?? e.klass}</strong>
                    </div>
                    <p className="tl-msg">{e.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Recent trust evidence" icon={<Activity size={18} />}>
          {!data.evidence || data.evidence.length === 0 ? (
            <EmptyState icon={<Activity size={20} />} title="No judged calls yet">
              Every scored fire drill and verified or declined real incident is logged here.
            </EmptyState>
          ) : (
            <ul className="evidence-list">
              {data.evidence.slice(0, 12).map((ev) => (
                <li key={ev.id} className="evidence-item">
                  <span className={ev.ok ? "tone-ok" : "tone-bad"} aria-label={ev.ok ? "Right" : "Wrong"}>
                    {ev.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                  </span>
                  <div className="evidence-body">
                    <div className="evidence-top">
                      <strong>{data.classes.find((c) => c.class === ev.klass)?.label ?? ev.klass}</strong>
                      <Badge tone="neutral">{ev.source}</Badge>
                      <time className="mono muted small">{clock(ev.ts)}</time>
                    </div>
                    {ev.detail && <p className="muted small">{ev.detail}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- fire drills
const PAGE = 8;

export function DrillPanel({
  faults,
  refreshKey,
  onChanged,
}: {
  faults: Fault[];
  refreshKey: number;
  onChanged: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const page = usePoll((s) => api.drills(PAGE, offset, s), 2000, [offset, refreshKey], { keepPrevious: true });
  const score = usePoll((s) => api.scorecard(s), 4000, [refreshKey], { keepPrevious: true });
  const [selectedFaults, setSelectedFaults] = useState<string[]>([]); // empty = all faults
  const [rounds, setRounds] = useState(3);
  const toast = useToast();

  const d = page.data;
  const campaign = d?.campaign ?? null;
  const running = Boolean(campaign?.running);
  const label = (id: string) => faults.find((f) => f.id === id)?.label ?? id;

  const toggleFault = (id: string) => {
    setSelectedFaults((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const start = async () => {
    try {
      const c = await api.startDrills(rounds, selectedFaults.length ? selectedFaults : null);
      toast("info", `Started ${c.total} fire drill${c.total === 1 ? "" : "s"}`, "Each drill takes about 30–60 seconds.");
      await page.refresh();
      onChanged();
    } catch (e) {
      toast("error", "Could not start fire drills", errorText(e));
    }
  };

  const stop = async () => {
    try {
      await api.stopDrills();
      toast("warn", "Stopping fire drill campaign", "Will stop cleanly after the current drill finishes.");
      await page.refresh();
    } catch (e) {
      toast("error", "Could not stop campaign", errorText(e));
    }
  };

  const progress = campaign && campaign.total > 0 ? Math.min(1, campaign.done / campaign.total) : 0;
  const chartData = (score.data?.rows ?? [])
    .filter((r) => r.fault !== "all")
    .map((r) => ({
      name: label(r.fault),
      Passed: r.passed,
      Failed: Math.max(0, r.drills - r.passed),
      Autonomous: r.autonomous,
    }));

  return (
    <div className="stack">
      <Card
        title="Fire drill campaign"
        subtitle="Injects real faults, lets Triage diagnose and remediate like a live outage, and scores each call against ground truth."
        icon={<FlameKindling size={18} />}
        actions={
          running ? (
            <AsyncButton className="btn btn-warn" onClick={stop} disabled={campaign?.stopping} busyLabel="Stopping…">
              <Square size={14} aria-hidden="true" /> {campaign?.stopping ? "Stopping…" : "Stop after this drill"}
            </AsyncButton>
          ) : (
            <AsyncButton className="btn btn-primary" onClick={start} busyLabel="Starting…">
              <Play size={14} aria-hidden="true" /> Run {rounds * (selectedFaults.length || Math.max(1, faults.length))} drill
              {rounds * (selectedFaults.length || Math.max(1, faults.length)) === 1 ? "" : "s"}
            </AsyncButton>
          )
        }
      >
        <div className="drill-config">
          <div className="drill-fault-picker">
            <span className="field-label">
              Faults to test{" "}
              <span className="muted">({selectedFaults.length ? `${selectedFaults.length} selected` : "all faults"})</span>
            </span>
            <div className="chip-picker" role="group" aria-label="Select faults for fire drill">
              <button
                type="button"
                className={`toggle-chip${selectedFaults.length === 0 ? " active" : ""}`}
                disabled={running}
                onClick={() => setSelectedFaults([])}
              >
                All faults
              </button>
              {faults.map((f) => (
                <button
                  type="button"
                  key={f.id}
                  className={`toggle-chip${selectedFaults.includes(f.id) ? " active" : ""}`}
                  disabled={running}
                  onClick={() => toggleFault(f.id)}
                  title={f.description}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <label className="field rounds-field">
            <span className="field-label">Rounds</span>
            <input
              type="number"
              className="input"
              min={1}
              max={50}
              value={rounds}
              disabled={running}
              onChange={(e) => setRounds(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
            />
          </label>
        </div>

        {/* Live progress banner */}
        {campaign && (campaign.running || campaign.error) && (
          <div className={`drill-progress ${campaign.error && !campaign.running ? "is-error" : ""}`}>
            <div className="drill-progress-head">
              <div>
                <strong>
                  {campaign.running
                    ? `Drill ${Math.min(campaign.done + 1, campaign.total)} of ${campaign.total}`
                    : "Campaign stopped"}
                </strong>
                {campaign.running && d?.current && (
                  <span className="muted">
                    {" "}
                    · {label(d.current.fault)} — <em>{d.current.phase}</em>
                  </span>
                )}
                {campaign.error && !campaign.running && <span className="tone-bad"> · {campaign.error}</span>}
              </div>
              <span className="mono small">
                {campaign.done}/{campaign.total} ({Math.round(progress * 100)}%)
              </span>
            </div>
            <Meter value={progress} tone={campaign.error ? "bad" : "info"} label={`Drill progress ${campaign.done} of ${campaign.total}`} />
          </div>
        )}
      </Card>

      {/* Scorecard */}
      {score.data && score.data.rows.length > 0 && (
        <Card title="Drill scorecard" subtitle="Aggregated across all scored fire drills. Times are medians from fault injection." icon={<Award size={18} />}>
          {chartData.length > 0 && (
            <div className="chart-box chart-box-sm">
              <ResponsiveContainer width="100%" height={210}>
                <BarChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.12)" vertical={false} />
                  <XAxis dataKey="name" tick={{ fill: "#94a3b8", fontSize: 12 }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fill: "#94a3b8", fontSize: 12 }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      background: "#131926",
                      border: "1px solid rgba(148,163,184,0.2)",
                      borderRadius: 10,
                      color: "#e2e8f0",
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="Passed" fill="#34c77b" radius={[2, 2, 0, 0]} />
                  <Bar dataKey="Failed" fill="#dc4c4c" radius={[2, 2, 0, 0]} />
                  <Bar dataKey="Autonomous" fill="#38bdf8" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Fault</th>
                  <th className="num">Drills</th>
                  <th className="num">Root cause</th>
                  <th className="num">Action</th>
                  <th className="num">Passed</th>
                  <th className="num">Autonomous</th>
                  <th className="num">Detect</th>
                  <th className="num">Diagnose</th>
                  <th className="num">Recover</th>
                </tr>
              </thead>
              <tbody>
                {score.data.rows.map((r) => (
                  <tr key={r.fault} className={r.fault === "all" ? "row-total" : ""}>
                    <td>{r.fault === "all" ? "All faults" : label(r.fault)}</td>
                    <td className="num">{r.drills}</td>
                    <td className="num">
                      {r.root_correct}/{r.drills}
                    </td>
                    <td className="num">
                      {r.action_correct}/{r.drills}
                    </td>
                    <td className="num">
                      <span className={r.passed === r.drills && r.drills > 0 ? "tone-ok" : ""}>
                        {r.passed}/{r.drills}
                      </span>
                    </td>
                    <td className="num">{r.autonomous}</td>
                    <td className="num">{secs(r.median_detect_s)}</td>
                    <td className="num">{secs(r.median_diagnose_s)}</td>
                    <td className="num">{secs(r.median_recover_s)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Drill log */}
      <Card title="Drill execution log" icon={<History size={18} />}>
        {page.loading && !d ? (
          <SkeletonRows rows={5} />
        ) : page.error && !d ? (
          <ErrorState message={page.error} onRetry={page.refresh} />
        ) : !d || d.items.length === 0 ? (
          <EmptyState icon={<FlameKindling size={22} />} title="No fire drills run yet">
            Start a campaign above to benchmark detection, root-cause accuracy, and earned autonomy.
          </EmptyState>
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="num">#</th>
                    <th>Started</th>
                    <th>Fault</th>
                    <th>Diagnosis</th>
                    <th>Outcome</th>
                    <th>Mode</th>
                    <th className="num">Recover</th>
                    <th>Incident</th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((r) => (
                    <tr key={r.id}>
                      <td className="num mono">{r.id}</td>
                      <td className="mono">{clock(r.started_at)}</td>
                      <td>{label(r.fault)}</td>
                      <td>
                        {r.diagnosed_root ? (
                          <code>
                            {r.diagnosed_action} {r.diagnosed_root}
                          </code>
                        ) : (
                          <span className="muted">–</span>
                        )}
                      </td>
                      <td>
                        {r.outcome ? (
                          <Badge tone={OUTCOME_TONE[r.outcome] ?? "neutral"}>
                            {OUTCOME_LABEL[r.outcome] ?? humanize(r.outcome)}
                          </Badge>
                        ) : (
                          <Badge tone="info" dot pulse>
                            Running
                          </Badge>
                        )}
                        {r.detail && <div className="muted small cell-detail">{r.detail}</div>}
                      </td>
                      <td>
                        {r.autonomous ? (
                          <Badge tone="ai">Autonomous</Badge>
                        ) : r.autonomous === 0 ? (
                          <Badge tone="neutral">Supervised</Badge>
                        ) : (
                          <span className="muted">–</span>
                        )}
                      </td>
                      <td className="num mono">{secs(r.recover_s)}</td>
                      <td>
                        {r.incident_id ? (
                          <a className="link-inline mono" href={href("incidents", r.incident_id)}>
                            #{r.incident_id}
                          </a>
                        ) : (
                          <span className="muted">–</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager offset={offset} limit={PAGE} total={d.total} onChange={setOffset} />
          </>
        )}
      </Card>
    </div>
  );
}
