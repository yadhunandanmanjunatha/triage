import { useEffect } from "react";
import type { ReactNode } from "react";
import { motion } from "framer-motion";
import {
  Activity,
  BarChart3,
  ChevronsLeft,
  ChevronsRight,
  Cpu,
  Flame,
  FlameKindling,
  History,
  Network,
  Radar,
  ScrollText,
  Settings,
  ShieldCheck,
  Siren,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Route } from "../../lib/router";
import { href } from "../../lib/router";
import { useData } from "../../context/data";

type Item = { route: Route; label: string; code: string; icon: LucideIcon; group: string };

export const NAV: Item[] = [
  { route: "overview", label: "Command Centre", code: "01", icon: Radar, group: "Operations" },
  { route: "topology", label: "Service Network", code: "02", icon: Network, group: "Operations" },
  { route: "metrics", label: "Live Telemetry", code: "03", icon: BarChart3, group: "Operations" },
  { route: "incidents", label: "Incident Operations", code: "04", icon: Siren, group: "Response" },
  { route: "investigation", label: "AI Investigation", code: "05", icon: Cpu, group: "Response" },
  { route: "remediation", label: "Autonomous Control", code: "06", icon: ShieldCheck, group: "Response" },
  { route: "chaos", label: "Chaos Operations", code: "07", icon: Flame, group: "Simulation" },
  { route: "drills", label: "Fire Drills", code: "08", icon: FlameKindling, group: "Simulation" },
  { route: "history", label: "Historical Intelligence", code: "09", icon: History, group: "Archive" },
  { route: "audit", label: "Audit Records", code: "10", icon: ScrollText, group: "Archive" },
];

export function Sidebar({ route, mobileOpen, onCloseMobile }: { route: Route; mobileOpen: boolean; onCloseMobile: () => void }) {
  const { prefs, setPrefs, openId, status, trust } = useData();
  const collapsed = prefs.sidebarCollapsed;
  const drill = status.data?.drill_id ?? null;
  const hasIncident = openId !== null;
  const autonomous = trust.data?.classes.filter((c) => c.level === "autonomous").length ?? null;

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCloseMobile();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileOpen, onCloseMobile]);

  const groups = Array.from(new Set(NAV.map((n) => n.group)));

  return (
    <>
      <div className={`drawer-scrim${mobileOpen ? " show" : ""}`} onClick={onCloseMobile} aria-hidden="true" />
      <aside className={`sidebar${collapsed ? " collapsed" : ""}${mobileOpen ? " open" : ""}`} aria-label="Primary navigation">
        <div className="sidebar-brand">
          <a className="brand" href={href("overview")} onClick={onCloseMobile} aria-label="TRIAGE Command Centre">
            <span className="brand-mark" aria-hidden="true">
              <Activity size={16} strokeWidth={2.4} />
            </span>
            <span className="brand-text">
              <strong>TRIAGE</strong>
              <small className="mono">OPS COMMAND</small>
            </span>
          </a>
          <button className="icon-btn drawer-close" onClick={onCloseMobile} aria-label="Close navigation">
            <X size={18} />
          </button>
        </div>

        <nav className="nav">
          {groups.map((g) => (
            <div className="nav-group" key={g}>
              <p className="nav-group-label">{g}</p>
              <ul>
                {NAV.filter((n) => n.group === g).map((n) => {
                  const Icon = n.icon;
                  const active = n.route === route;
                  let badge: ReactNode = null;
                  if (n.route === "incidents" && hasIncident) badge = <span className="nav-badge bad" aria-label="1 active incident">1</span>;
                  if (n.route === "drills" && drill) badge = <span className="nav-badge warn live-dot" aria-label="Drill running" />;
                  if (n.route === "remediation" && autonomous !== null && autonomous > 0)
                    badge = <span className="nav-badge cyan" aria-label={`${autonomous} autonomous classes`}>{autonomous}</span>;
                  return (
                    <li key={n.route}>
                      <a
                        href={href(n.route)}
                        className={`nav-item${active ? " active" : ""}`}
                        aria-current={active ? "page" : undefined}
                        onClick={onCloseMobile}
                        title={collapsed ? n.label : undefined}
                      >
                        {active && (
                          <motion.span
                            layoutId="nav-active-rail"
                            className="nav-active-rail"
                            transition={{ type: "spring", stiffness: 520, damping: 38 }}
                            aria-hidden="true"
                          />
                        )}
                        <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
                        <span className="nav-label">{n.label}</span>
                        {badge}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <a
            href={href("settings")}
            className={`nav-item${route === "settings" ? " active" : ""}`}
            aria-current={route === "settings" ? "page" : undefined}
            onClick={onCloseMobile}
            title={collapsed ? "Settings" : undefined}
          >
            <Settings size={16} strokeWidth={1.9} aria-hidden="true" />
            <span className="nav-label">System Settings</span>
          </a>
          <button
            className="nav-item collapse-btn"
            onClick={() => setPrefs({ sidebarCollapsed: !collapsed })}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
            <span className="nav-label">Collapse Rail</span>
          </button>
        </div>
      </aside>
    </>
  );
}
