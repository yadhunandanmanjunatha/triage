import { FlameKindling, Menu, Radio, Siren, WifiOff } from "lucide-react";
import { useData, useNow } from "../../context/data";
import { overallHealth } from "../../lib/derive";
import { href } from "../../lib/router";

const ENV = (() => {
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "::1" ? "LOCAL" : h.toUpperCase();
})();

const STATUS_CODE: Record<string, string> = {
  connecting: "INITIALIZING",
  offline: "LINK LOST",
  ok: "OPERATIONAL",
  degraded: "DEGRADED",
  critical: "CRITICAL OUTAGE",
};

export function Topbar({ title, onMenu }: { title: string; onMenu: () => void }) {
  const { status, openId, actor } = useData();
  const now = useNow(1000);
  const s = status.data;
  const overall = overallHealth(s, status.error);
  const age = status.updatedAt ? Math.max(0, Math.round((now - status.updatedAt) / 1000)) : null;
  const stale = age !== null && age > 6;
  const connected = !status.error && status.updatedAt !== null;

  const dt = new Date(now);
  const dateStr = dt.toLocaleDateString([], { month: "short", day: "2-digit" }).toUpperCase();
  const timeStr = dt.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button className="icon-btn menu-btn" onClick={onMenu} aria-label="Open navigation">
          <Menu size={19} />
        </button>
        <div className="page-title">
          <span className="crumb mono">TRIAGE</span>
          <span className="crumb-sep" aria-hidden="true">//</span>
          <h1>{title}</h1>
        </div>
      </div>

      <div className="topbar-right">
        <span className={`health-pill health-${overall}`} role="status" aria-live="polite">
          <span className="health-dot" aria-hidden="true" />
          <span className="mono">{STATUS_CODE[overall]}</span>
        </span>

        <a
          href={openId !== null ? href("incidents", openId) : href("incidents")}
          className={`hud-cell${openId !== null ? " hud-cell-bad" : ""}`}
          title="Active incidents"
        >
          <Siren size={13} aria-hidden="true" />
          <span className="mono">{openId !== null ? `1 ACTIVE (#${openId})` : "0 ACTIVE"}</span>
        </a>

        {s?.drill_id ? (
          <a className="hud-cell hud-cell-warn" href={href("drills")}>
            <FlameKindling size={13} aria-hidden="true" />
            <span className="mono">DRILL #{s.drill_id}</span>
          </a>
        ) : s && !s.baselines_ready ? (
          <span className="hud-cell hud-cell-warn" title="Detector is calibrating normal baselines">
            <span className="mono">CALIBRATING</span>
          </span>
        ) : null}

        <span
          className={`hud-cell ${connected && !stale ? "hud-cell-live" : "hud-cell-bad"}`}
          title={status.error ?? (age !== null ? `Last scrape synced ${age}s ago` : "Awaiting first scrape")}
        >
          {connected && !stale ? <Radio size={13} aria-hidden="true" /> : <WifiOff size={13} aria-hidden="true" />}
          <span className="mono">{connected ? (stale ? `STALE ${age}s` : `SYNC ${age ?? 0}s`) : status.loading ? "LINKING" : "OFFLINE"}</span>
        </span>

        <span className="hud-cell hide-lg" title="Deployment environment">
          <span className="hud-k">ENV</span>
          <span className="mono">{ENV}</span>
        </span>

        <span className="hud-cell hide-md" title="Local operations clock">
          <span className="mono">{dateStr} {timeStr}</span>
        </span>

        <a className="hud-cell hide-lg" href={href("settings")} title="Audit operator identity (edit in System Settings)">
          <span className="hud-k">OP</span>
          <span className="mono">{actor}</span>
        </a>
      </div>
    </header>
  );
}
