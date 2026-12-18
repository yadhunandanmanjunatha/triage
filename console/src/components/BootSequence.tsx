import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useData } from "../context/data";

const SESSION_KEY = "triage.boot.seen";

export function BootSequence() {
  const { status, trust, prefs } = useData();
  const [visible, setVisible] = useState(() => {
    if (prefs.reduceMotion) return false;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
    try {
      return window.sessionStorage.getItem(SESSION_KEY) !== "1";
    } catch {
      return false;
    }
  });
  const [phase, setPhase] = useState(0);

  const dismiss = () => {
    setVisible(false);
    try {
      window.sessionStorage.setItem(SESSION_KEY, "1");
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (!visible) return;
    const t1 = window.setTimeout(() => setPhase(1), 220);
    const t2 = window.setTimeout(() => setPhase(2), 520);
    const t3 = window.setTimeout(() => setPhase(3), 860);
    const t4 = window.setTimeout(() => dismiss(), 1650);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter" || e.key === " ") dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.clearTimeout(t4);
      window.removeEventListener("keydown", onKey);
    };
  }, [visible]);

  const apiState = status.error ? "UNREACHABLE" : status.data ? "ONLINE" : "PROBING";
  const nodeCount = status.data ? `${status.data.nodes.length} NODES` : "AWAITING SCRAPE";
  const autoState = trust.data ? `${trust.data.mode.toUpperCase()} POLICY` : status.error ? "OFFLINE" : "SYNCING";
  const baselineState = status.data ? (status.data.baselines_ready ? "CALIBRATED" : "LEARNING") : "STANDBY";

  const checks = [
    { label: "AGENT API LINK", value: apiState, ok: Boolean(status.data && !status.error), bad: Boolean(status.error) },
    { label: "SERVICE NETWORK", value: nodeCount, ok: Boolean(status.data && status.data.nodes.length > 0), bad: false },
    { label: "DETECTOR BASELINES", value: baselineState, ok: Boolean(status.data?.baselines_ready), bad: false },
    { label: "AUTONOMY LEDGER", value: autoState, ok: Boolean(trust.data), bad: Boolean(trust.error) },
  ];

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          className="boot-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="TRIAGE system initialization"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.35, ease: [0.22, 1, 0.36, 1] } }}
        >
          <div className="boot-scanline" aria-hidden="true" />
          <motion.div
            className="boot-frame"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="boot-corner tl" aria-hidden="true" />
            <div className="boot-corner tr" aria-hidden="true" />
            <div className="boot-corner bl" aria-hidden="true" />
            <div className="boot-corner br" aria-hidden="true" />

            <div className="boot-kicker mono">INFRASTRUCTURE COMMAND ENVIRONMENT // REV 2.0</div>
            <div className="boot-wordmark">
              <span className="boot-emblem" aria-hidden="true">
                <svg viewBox="0 0 28 28" width="28" height="28" fill="none">
                  <path d="M3 7h22M14 7v17M7 14h14" stroke="currentColor" strokeWidth="2.4" strokeLinecap="square" />
                </svg>
              </span>
              <h1>TRIAGE</h1>
            </div>
            <p className="boot-tagline">
              Autonomous Incident Detection, Root-Cause Isolation &amp; Earned Remediation
            </p>

            <div className="boot-progress-track" aria-hidden="true">
              <motion.div
                className="boot-progress-fill"
                initial={{ scaleX: 0 }}
                animate={{ scaleX: 1 }}
                transition={{ duration: 1.45, ease: [0.22, 1, 0.36, 1] }}
              />
            </div>

            <ul className="boot-checks mono">
              {checks.map((c, idx) => (
                <li key={c.label} className={phase >= idx ? "shown" : ""}>
                  <span className="boot-check-key">{c.label}</span>
                  <span className="boot-check-dots" aria-hidden="true" />
                  <span className={`boot-check-val ${c.bad ? "bad" : c.ok ? "ok" : "wait"}`}>{c.value}</span>
                </li>
              ))}
            </ul>

            <div className="boot-foot">
              <span className="mono muted small">INITIALIZING REAL-TIME TELEMETRY STREAM</span>
              <button type="button" className="btn btn-ghost btn-xs" onClick={dismiss}>
                SKIP [ESC]
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
