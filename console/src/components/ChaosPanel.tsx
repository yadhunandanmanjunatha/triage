import { useState } from "react";
import { api, clock } from "../api";
import { usePoll } from "../usePoll";

export function ChaosPanel({ onChanged }: { onChanged: () => void }) {
  const { data, refresh } = usePoll(api.chaos, 4000);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const run = async (id: string) => {
    setBusy(id);
    setMessage(null);
    try {
      if (id === "reset") {
        const r = await api.reset();
        setMessage(r.done.length ? `Reset: ${r.done.join(", ")}` : "Nothing to undo.");
      } else {
        const r = await api.inject(id);
        setMessage(`Injected: ${r.detail}`);
      }
      await refresh();
      onChanged();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card chaos">
      <h2>Break something</h2>
      <p className="muted small">Each button injects a real fault into the running stack. The agent is not told which one.</p>
      <div className="fault-list">
        {data?.faults.map((f) => (
          <button key={f.id} className="fault" disabled={busy !== null} onClick={() => run(f.id)} title={f.description}>
            <strong>{f.label}</strong>
            <span className="small muted">{f.description}</span>
          </button>
        ))}
      </div>
      <button className="reset" disabled={busy !== null} onClick={() => run("reset")}>
        Undo all faults
      </button>
      {message && <p className="notice">{message}</p>}
      {data && data.log.length > 0 && (
        <ul className="chaos-log small">
          {data.log.slice(0, 5).map((c) => (
            <li key={c.id}>
              <time>{clock(c.ts)}</time> {c.fault}: <span className="muted">{c.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
