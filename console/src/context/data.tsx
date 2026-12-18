import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { AuditRow, ChaosEntry, Fault, Incident, Page, Status, Trust } from "../api";
import { api } from "../api";
import type { PollState } from "../usePoll";
import { usePoll } from "../usePoll";

// ----------------------------------------------------------------- preferences
export type Prefs = {
  /** Name recorded in the audit log for approvals, declines and holds. */
  operator: string;
  reduceMotion: boolean;
  sidebarCollapsed: boolean;
};

const PREFS_KEY = "triage.console.prefs";
const DEFAULT_PREFS: Prefs = { operator: "console-user", reduceMotion: false, sidebarCollapsed: false };

function loadPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch {
    /* storage disabled or corrupt: fall back to defaults */
  }
  return DEFAULT_PREFS;
}

// ------------------------------------------------------------------ live data
type Data = {
  status: PollState<Status>;
  trust: PollState<Trust>;
  chaos: PollState<{ faults: Fault[]; log: ChaosEntry[] }>;
  recent: PollState<Page<Incident>>;
  audit: PollState<Page<AuditRow>>;
  openIncident: PollState<Incident | null>;
  openId: number | null;
  /** Bumps after every user action so page-level polls refetch immediately. */
  version: number;
  invalidate: () => void;
  prefs: Prefs;
  setPrefs: (p: Partial<Prefs>) => void;
  actor: string;
};

const DataCtx = createContext<Data | null>(null);

export function useData(): Data {
  const d = useContext(DataCtx);
  if (!d) throw new Error("useData must be used inside <DataProvider>");
  return d;
}

/**
 * One place for the data several pages share, so each endpoint is polled once
 * no matter how many components show it.
 */
export function DataProvider({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState(0);
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);

  const status = usePoll((s) => api.status(s), 1500);
  const openId = status.data?.open_incident_id ?? null;
  const trust = usePoll((s) => api.trust(s), 4000, [version], { keepPrevious: true });
  const chaos = usePoll((s) => api.chaos(s), 5000, [version], { keepPrevious: true });
  const recent = usePoll((s) => api.incidents(20, 0, s), 3000, [version, openId], { keepPrevious: true });
  const audit = usePoll((s) => api.audit(10, 0, s), 4000, [version], { keepPrevious: true });
  const openIncident = usePoll(
    (s) => (openId === null ? Promise.resolve(null) : api.incident(openId, s)),
    1500,
    [openId, version],
    { keepPrevious: true },
  );

  const invalidate = useCallback(() => {
    setVersion((v) => v + 1);
    void status.refresh();
  }, [status.refresh]);

  const setPrefs = useCallback((p: Partial<Prefs>) => {
    setPrefsState((cur) => {
      const next = { ...cur, ...p };
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.toggleAttribute("data-reduce-motion", prefs.reduceMotion);
  }, [prefs.reduceMotion]);

  const value = useMemo<Data>(
    () => ({
      status,
      trust,
      chaos,
      recent,
      audit,
      // Never show another incident's details (previous open one, or one that just closed).
      openIncident: openIncident.data && openIncident.data.id === openId ? openIncident : { ...openIncident, data: null },
      openId,
      version,
      invalidate,
      prefs,
      setPrefs,
      actor: prefs.operator.trim() || "console-user",
    }),
    [status, trust, chaos, recent, audit, openIncident, openId, version, invalidate, prefs, setPrefs],
  );

  return <DataCtx.Provider value={value}>{children}</DataCtx.Provider>;
}

/** Re-renders every `ms` so relative times ("12s ago") stay current. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}
