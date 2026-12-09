import { useState } from "react";
import type { Fault, TrustState } from "../api";
import { api, clock, secs } from "../api";
import { usePoll } from "../usePoll";
import { Pager } from "./Tables";

const LEVEL_LABEL: Record<TrustState["level"], string> = {
  autonomous: "Autonomous",
  supervised: "Needs approval",
  locked: "Always a human",
  held: "On hold",
};

const OUTCOME_LABEL: Record<string, string> = {
  pass: "Pass",
  wrong_root: "Wrong root cause",
  wrong_action: "Wrong action",
  not_recovered: "Fix did not work",
  missed: "Missed",
  aborted: "Not scored",
};

function TrustBar({ value, threshold }: { value: number; threshold: number }) {
  return (
    <div className="trustbar" role="img" aria-label={`trust ${Math.round(value * 100)}%, needs ${Math.round(threshold * 100)}%`}>
      <div className="trustbar-fill" style={{ width: `${Math.min(100, value * 100)}%` }} />
      <div className="trustbar-mark" style={{ left: `${threshold * 100}%` }} />
    </div>
  );
}

export function TrustPanel({ refreshKey, onChanged }: { refreshKey: number; onChanged: () => void }) {
  const { data, refresh } = usePoll(api.trust, 3000, [refreshKey]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      setMessage(done);
      await refresh();
      onChanged();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <p className="muted">Loading trust records…</p>;
  const p = data.policy;

  return (
    <>
      <p className="muted small">
        Triage applies a fix on its own only for kinds of failure it has proven it handles correctly: a cautious
        trust estimate of at least {Math.round(p.threshold * 100)}% and the last {p.min_streak} calls right in a row.
        One wrong call takes autonomy away until it is earned again. Mode: <strong>{data.mode}</strong>
        {data.mode !== "earned" && " (trust is still recorded, but does not decide)"}.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When Triage says…</th>
              <th>Fix</th>
              <th className="num">Right</th>
              <th>Trust</th>
              <th className="num">Streak</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.classes.map((c) => (
              <tr key={c.class}>
                <td>
                  {c.label}
                  <div className="muted small">
                    {c.sources && Object.keys(c.sources).length
                      ? Object.entries(c.sources).map(([k, v]) => `${v} ${k === "drill" ? "drill" : k === "human" ? "operator review" : "auto-check"}${v === 1 ? "" : "s"}`).join(" · ")
                      : "no records yet"}
                  </div>
                </td>
                <td><code>{c.fix}</code></td>
                <td className="num">{c.records ? `${c.successes}/${c.records}` : "-"}</td>
                <td className="trust-cell">
                  <TrustBar value={c.lower_bound} threshold={p.threshold} />
                  <span className="small muted">{Math.round(c.lower_bound * 100)}%</span>
                </td>
                <td className="num">{c.streak}</td>
                <td>
                  <span className={`pill pill-trust-${c.level}`}>{LEVEL_LABEL[c.level]}</span>
                  <div className="muted small reason">{c.reason}</div>
                </td>
                <td>
                  {c.level !== "locked" && (
                    <button disabled={busy} onClick={() => run(() => api.hold(c.class, c.level !== "held"),
                      c.level === "held" ? `Released the hold on ${c.label}.` : `${c.label} now always needs approval.`)}>
                      {c.level === "held" ? "Release" : "Hold"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {message && <p className="notice">{message}</p>}

      <div className="split">
        <div>
          <h3>Trust history</h3>
          {data.events.length === 0 ? (
            <p className="muted small">No promotions or demotions yet.</p>
          ) : (
            <ul className="timeline">
              {data.events.slice(0, 8).map((e) => (
                <li key={e.id}>
                  <time>{clock(e.ts)}</time> <span className={`tag tag-${e.kind}`}>{e.kind}</span>{" "}
                  <strong>{data.classes.find((c) => c.class === e.klass)?.label ?? e.klass}</strong>: {e.detail}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="right">
          <button disabled={busy} onClick={() => {
            if (window.confirm("Forget every trust record? Autonomy will have to be earned again from zero.")) {
              run(api.resetTrust, "Trust records cleared.");
            }
          }}>
            Clear trust records
          </button>
        </div>
      </div>
    </>
  );
}

const PAGE = 8;

export function DrillPanel({ faults, refreshKey, onChanged }: { faults: Fault[]; refreshKey: number; onChanged: () => void }) {
  const [offset, setOffset] = useState(0);
  const page = usePoll(() => api.drills(PAGE, offset), 2000, [offset, refreshKey]);
  const score = usePoll(api.scorecard, 5000, [refreshKey]);
  const [fault, setFault] = useState("all");
  const [rounds, setRounds] = useState(3);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const d = page.data;
  const running = Boolean(d?.campaign?.running);
  const label = (id: string) => faults.find((f) => f.id === id)?.label ?? id;

  const start = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const c = await api.startDrills(rounds, fault === "all" ? null : [fault]);
      setMessage(`Started ${c.total} drill${c.total === 1 ? "" : "s"}. Each takes about 30–60 seconds.`);
      await page.refresh();
      onChanged();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    await api.stopDrills();
    setMessage("Stopping after the current drill.");
    await page.refresh();
  };

  return (
    <>
      <p className="muted small">
        A fire drill injects a real fault, lets Triage handle it exactly like a live incident, and scores the call
        against the known answer. Only a correct diagnosis followed by a verified recovery counts as a pass.
      </p>
      <div className="drill-controls">
        <label>
          Fault
          <select value={fault} onChange={(e) => setFault(e.target.value)} disabled={running}>
            <option value="all">All faults</option>
            {faults.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>
        <label>
          Rounds
          <input type="number" min={1} max={50} value={rounds} disabled={running}
            onChange={(e) => setRounds(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} />
        </label>
        {running ? (
          <button onClick={stop} disabled={d?.campaign?.stopping}>
            {d?.campaign?.stopping ? "Stopping…" : "Stop after this drill"}
          </button>
        ) : (
          <button className="primary" onClick={start} disabled={busy}>Run fire drills</button>
        )}
      </div>
      {d?.campaign && (d.campaign.running || d.campaign.error) && (
        <p className="notice">
          {d.campaign.running
            ? `Drill ${Math.min(d.campaign.done + 1, d.campaign.total)} of ${d.campaign.total}` +
              (d.current ? `: ${label(d.current.fault)}, ${d.current.phase}` : "")
            : `Stopped: ${d.campaign.error}`}
        </p>
      )}
      {message && <p className="notice">{message}</p>}

      {score.data && score.data.rows.length > 0 && (
        <>
          <h3>Scorecard (all drills)</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Fault</th>
                  <th className="num">Drills</th>
                  <th className="num">Root cause</th>
                  <th className="num">Action</th>
                  <th className="num">Passed</th>
                  <th className="num">Handled alone</th>
                  <th className="num">Detect</th>
                  <th className="num">Diagnose</th>
                  <th className="num">Recover</th>
                </tr>
              </thead>
              <tbody>
                {score.data.rows.map((r) => (
                  <tr key={r.fault} className={r.fault === "all" ? "total" : ""}>
                    <td>{r.fault === "all" ? "All" : label(r.fault)}</td>
                    <td className="num">{r.drills}</td>
                    <td className="num">{r.root_correct}/{r.drills}</td>
                    <td className="num">{r.action_correct}/{r.drills}</td>
                    <td className="num">{r.passed}/{r.drills}</td>
                    <td className="num">{r.autonomous}</td>
                    <td className="num">{secs(r.median_detect_s)}</td>
                    <td className="num">{secs(r.median_diagnose_s)}</td>
                    <td className="num">{secs(r.median_recover_s)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">Times are medians from fault injection.</p>
        </>
      )}

      {d && d.items.length > 0 && (
        <>
          <h3>Drill log</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="num">#</th>
                  <th>Started</th>
                  <th>Fault</th>
                  <th>Triage said</th>
                  <th>Result</th>
                  <th>Acted alone</th>
                  <th className="num">Recover</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((r) => (
                  <tr key={r.id}>
                    <td className="num">{r.id}</td>
                    <td>{clock(r.started_at)}</td>
                    <td>{label(r.fault)}</td>
                    <td>{r.diagnosed_root ? <><code>{r.diagnosed_action} {r.diagnosed_root}</code></> : <span className="muted">-</span>}</td>
                    <td>
                      {r.outcome ? (
                        <span className={`tag tag-outcome-${r.outcome}`}>{OUTCOME_LABEL[r.outcome] ?? r.outcome}</span>
                      ) : (
                        <span className="tag">running</span>
                      )}
                      {r.detail && <div className="muted small">{r.detail}</div>}
                    </td>
                    <td>{r.autonomous ? "yes" : r.autonomous === 0 ? "no" : "-"}</td>
                    <td className="num">{secs(r.recover_s)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager offset={offset} limit={PAGE} total={d.total} onChange={setOffset} />
        </>
      )}
    </>
  );
}
