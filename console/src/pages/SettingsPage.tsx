import { useState } from "react";
import { AlertTriangle, Bot, Check, RotateCcw, Server, Settings, Sliders, UserRound } from "lucide-react";
import { api, errorText } from "../api";
import { AsyncButton, useConfirm, useToast } from "../components/feedback";
import { Badge, Card, Stat } from "../components/ui";
import { useData } from "../context/data";

export function SettingsPage() {
  const { prefs, setPrefs, status, trust, invalidate } = useData();
  const [operatorDraft, setOperatorDraft] = useState(prefs.operator);
  const confirm = useConfirm();
  const toast = useToast();

  const saveOperator = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = operatorDraft.trim() || "console-user";
    setOperatorDraft(cleaned);
    setPrefs({ operator: cleaned });
    toast("success", "Operator identity updated", `Actions will be audited as "${cleaned}".`);
  };

  const resetTrust = async () => {
    const ok = await confirm({
      title: "Clear all trust records?",
      body: <p>Every trust evidence entry and promotion/demotion event will be deleted. Autonomy must be earned again from zero.</p>,
      confirm: "Clear trust records",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.resetTrust();
      toast("info", "Trust records cleared");
      invalidate();
    } catch (e) {
      toast("error", "Could not clear trust records", errorText(e));
    }
  };

  const resetChaos = async () => {
    try {
      const r = await api.reset();
      toast(r.done.length ? "success" : "info", r.done.length ? "All faults reset" : "Nothing to undo", r.done.join(", ") || undefined);
      invalidate();
    } catch (e) {
      toast("error", "Could not reset faults", errorText(e));
    }
  };

  const s = status.data;
  const p = trust.data?.policy;

  return (
    <div className="stack">
      <div className="two-col">
        <Card title="Operator identity" subtitle="Recorded in the audit log whenever you approve, decline, or place a hold." icon={<UserRound size={18} />}>
          <form className="settings-form" onSubmit={saveOperator}>
            <label className="field">
              <span className="field-label">Operator name</span>
              <div className="input-row">
                <input
                  type="text"
                  className="input"
                  maxLength={64}
                  value={operatorDraft}
                  onChange={(e) => setOperatorDraft(e.target.value)}
                  placeholder="console-user"
                />
                <button type="submit" className="btn btn-primary">
                  <Check size={14} aria-hidden="true" /> Save
                </button>
              </div>
            </label>
          </form>
        </Card>

        <Card title="Interface preferences" subtitle="Stored locally in this browser." icon={<Sliders size={18} />}>
          <div className="toggle-list">
            <label className="toggle-row">
              <div>
                <strong>Reduce motion</strong>
                <p className="muted small">Disable pulsing status indicators, animated topology flow, and transitions.</p>
              </div>
              <input
                type="checkbox"
                className="switch"
                checked={prefs.reduceMotion}
                onChange={(e) => setPrefs({ reduceMotion: e.target.checked })}
              />
            </label>
            <label className="toggle-row">
              <div>
                <strong>Compact sidebar</strong>
                <p className="muted small">Collapse the navigation rail to icons only on desktop screens.</p>
              </div>
              <input
                type="checkbox"
                className="switch"
                checked={prefs.sidebarCollapsed}
                onChange={(e) => setPrefs({ sidebarCollapsed: e.target.checked })}
              />
            </label>
          </div>
        </Card>
      </div>

      <Card
        title="Agent runtime configuration"
        subtitle="Read-only values reported live by the Triage agent API."
        icon={<Server size={18} />}
        actions={
          <Badge tone={status.error ? "bad" : "ok"} dot>
            {status.error ? "API unreachable" : "API connected"}
          </Badge>
        }
      >
        <dl className="stat-strip">
          <Stat label="Explanation mode" value={s ? (s.mode === "llm" ? "LLM (Claude)" : "Rules engine") : "–"} />
          <Stat label="Autonomy mode" value={s ? s.autonomy : "–"} />
          <Stat label="Baselines" value={s ? (s.baselines_ready ? "Ready" : "Learning…") : "–"} />
          <Stat label="Monitored nodes" value={s ? String(s.nodes.length) : "–"} />
          <Stat label="Trust threshold" value={p ? `${Math.round(p.threshold * 100)}% (z=${p.confidence_z})` : "–"} />
          <Stat label="Min streak / window" value={p ? `${p.min_streak} / ${p.window}` : "–"} />
        </dl>
      </Card>

      <Card title="Operational controls" subtitle="Reset state on the running agent." icon={<AlertTriangle size={18} />}>
        <div className="danger-rows">
          <div className="danger-row">
            <div>
              <strong>Undo all chaos faults</strong>
              <p className="muted small">Clears Toxiproxy latency, restarts stopped containers, and resets services to v1.</p>
            </div>
            <AsyncButton className="btn btn-ghost" onClick={resetChaos} busyLabel="Resetting…">
              <RotateCcw size={14} aria-hidden="true" /> Undo all faults
            </AsyncButton>
          </div>
          <div className="danger-row">
            <div>
              <strong>Clear earned autonomy ledger</strong>
              <p className="muted small">Deletes all trust evidence and promotion/demotion history from SQLite.</p>
            </div>
            <AsyncButton className="btn btn-danger-ghost" onClick={resetTrust} busyLabel="Clearing…">
              <Bot size={14} aria-hidden="true" /> Clear trust records
            </AsyncButton>
          </div>
        </div>
      </Card>

      <p className="muted small" style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <Settings size={13} aria-hidden="true" /> Backend settings (<code>AUTONOMY</code>, <code>TRUST_THRESHOLD</code>, <code>LLM_PROVIDER</code>) are configured via environment variables in <code>docker-compose.yml</code> / <code>.env</code>.
      </p>
    </div>
  );
}
