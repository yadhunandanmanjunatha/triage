import { useCallback, useEffect, useRef, useState } from "react";

export type PollState<T> = {
  data: T | null;
  error: string | null;
  /** True until the first response for the current deps arrives. */
  loading: boolean;
  /** Wall-clock ms of the last successful response. */
  updatedAt: number | null;
  /** Fetch now; resolves when that request has settled. */
  refresh: () => Promise<void>;
};

type Options = {
  /** Keep showing the previous data while the deps change (e.g. paging). Default false. */
  keepPrevious?: boolean;
  /** Skip polling entirely (no requests) while false. Default true. */
  enabled?: boolean;
};

/**
 * Calls `fn` now and again `intervalMs` after each request settles.
 *
 * - Requests never overlap: the next one is scheduled only after the previous finished.
 * - Responses from superseded requests (deps changed, refresh() called, unmounted) are dropped,
 *   so a slow answer for an old incident can never overwrite the current one.
 * - In-flight requests are aborted on cleanup.
 * - Polling pauses while the tab is hidden and resumes with an immediate fetch.
 * - The last good value is kept when a request fails; the error is exposed separately.
 */
export function usePoll<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  intervalMs: number | null,
  deps: unknown[] = [],
  opts: Options = {},
): PollState<T> {
  const { keepPrevious = false, enabled = true } = opts;
  const [state, setState] = useState<Omit<PollState<T>, "refresh">>({
    data: null,
    error: null,
    loading: enabled,
    updatedAt: null,
  });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const intervalRef = useRef(intervalMs);
  intervalRef.current = intervalMs;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const seq = useRef(0);
  const ctrl = useRef<AbortController | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const run = useCallback(async (): Promise<void> => {
    window.clearTimeout(timer.current);
    if (!enabledRef.current) return;
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    const mine = ++seq.current;
    try {
      const data = await fnRef.current(c.signal);
      if (mine !== seq.current) return;
      setState({ data, error: null, loading: false, updatedAt: Date.now() });
    } catch (e) {
      if (mine !== seq.current) return;
      const message = e instanceof Error ? e.message : String(e);
      setState((s) => ({ ...s, error: message, loading: false }));
    } finally {
      if (mine === seq.current && intervalRef.current && enabledRef.current && !document.hidden) {
        timer.current = window.setTimeout(run, intervalRef.current);
      }
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      setState((s) => ({ ...s, loading: false }));
      return;
    }
    setState((s) =>
      keepPrevious ? { ...s, loading: s.data === null } : { data: null, error: null, loading: true, updatedAt: null },
    );
    run();
    const onVisibility = () => {
      if (document.hidden) window.clearTimeout(timer.current);
      else run();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      seq.current++; // drop anything still in flight
      ctrl.current?.abort();
      window.clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, enabled, run, ...deps]);

  return { ...state, refresh: run };
}
