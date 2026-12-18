import { useCallback, useEffect, useState } from "react";

export type Route =
  | "overview"
  | "topology"
  | "incidents"
  | "investigation"
  | "remediation"
  | "chaos"
  | "drills"
  | "metrics"
  | "history"
  | "audit"
  | "settings";

export const ROUTES: Route[] = [
  "overview",
  "topology",
  "incidents",
  "investigation",
  "remediation",
  "chaos",
  "drills",
  "metrics",
  "history",
  "audit",
  "settings",
];

/** Parses "#/incidents/12" into { route: "incidents", param: "12" }. */
function parse(hash: string): { route: Route; param: string | null } {
  const [, first, second] = hash.replace(/^#/, "").split("/");
  const route = (ROUTES as string[]).includes(first) ? (first as Route) : "overview";
  return { route, param: second ? decodeURIComponent(second) : null };
}

/**
 * Hash router compatible with nginx try_files and Vite dev server without extra rewrites.
 */
export function useHashRoute() {
  const [loc, setLoc] = useState(() => parse(window.location.hash));

  useEffect(() => {
    const onHash = () => setLoc(parse(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigate = useCallback((route: Route, param?: string | number | null) => {
    const next = `#/${route}${param !== undefined && param !== null ? `/${encodeURIComponent(String(param))}` : ""}`;
    if (window.location.hash !== next) window.location.hash = next;
  }, []);

  return { ...loc, navigate };
}

export function href(route: Route, param?: string | number | null): string {
  return `#/${route}${param !== undefined && param !== null ? `/${encodeURIComponent(String(param))}` : ""}`;
}
