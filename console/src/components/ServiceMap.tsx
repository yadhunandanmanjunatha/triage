import { useEffect, useMemo, useRef, useState } from "react";
import { Database, Server } from "lucide-react";
import type { Edge, NodeHealth } from "../api";
import { ms, pct } from "../api";
import { NODE_LABEL } from "./ui";

/*
 * Real-Time Service Network — Tactical SVG + Canvas Particle Engine
 *
 * Layout is computed purely from the live dependency topology learned by the
 * backend agent. A synchronized HTML5 <canvas> renders moving telemetry packets
 * along active edges proportional to real request rate (rps), with crimson
 * fault pulses on anomalous call paths and propagation rings around root causes.
 */

const NW = 192;
const NH = 70;
const COL = 258;
const ROW = 112;
const PAD_X = 28;
const PAD_Y = 44;

type Pos = { x: number; y: number };
type Role = "root" | "impacted" | "normal";

type Cubic = { x0: number; y0: number; cx1: number; cy1: number; cx2: number; cy2: number; x1: number; y1: number };

export type ServiceMapProps = {
  nodes: NodeHealth[];
  edges: Edge[];
  topology: Record<string, string[]>;
  root: string | null;
  impact?: string[];
  selected?: string | null;
  onSelect?: (name: string | null) => void;
  compact?: boolean;
};

function layout(nodes: NodeHealth[], topology: Record<string, string[]>) {
  const names = new Set(nodes.map((n) => n.name));
  const kind = new Map(nodes.map((n) => [n.name, n.kind]));
  const out = new Map<string, string[]>();
  const inc = new Map<string, string[]>();
  for (const [s, ts] of Object.entries(topology)) {
    if (!names.has(s)) continue;
    for (const t of ts) {
      if (!names.has(t) || t === s) continue;
      out.set(s, [...(out.get(s) ?? []), t]);
      inc.set(t, [...(inc.get(t) ?? []), s]);
    }
  }

  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const d = (n: string): number => {
    if (depth.has(n)) return depth.get(n)!;
    if (visiting.has(n)) return 0;
    visiting.add(n);
    const parents = inc.get(n) ?? [];
    const v = parents.length ? Math.max(...parents.map((p) => d(p) + 1)) : 0;
    visiting.delete(n);
    depth.set(n, v);
    return v;
  };
  nodes.forEach((n) => d(n.name));

  const serviceMax = Math.max(0, ...nodes.filter((n) => n.kind === "service").map((n) => depth.get(n.name) ?? 0));
  const last = Math.max(serviceMax + 1, ...nodes.map((n) => depth.get(n.name) ?? 0));
  nodes.forEach((n) => {
    if (kind.get(n.name) === "datastore") depth.set(n.name, last);
  });

  const used = Array.from(new Set(nodes.map((n) => depth.get(n.name) ?? 0))).sort((a, b) => a - b);
  const colOf = new Map(used.map((c, i) => [c, i]));
  const cols: string[][] = used.map(() => []);
  nodes.forEach((n) => cols[colOf.get(depth.get(n.name) ?? 0)!].push(n.name));

  const row = new Map<string, number>();
  cols.forEach((col, ci) => {
    const score = (n: string) => {
      const ps = (inc.get(n) ?? []).filter((p) => row.has(p));
      return ps.length ? ps.reduce((a, p) => a + row.get(p)!, 0) / ps.length : ci === 0 ? 0 : 99;
    };
    col.sort((a, b) => score(a) - score(b) || (kind.get(a) === kind.get(b) ? a.localeCompare(b) : kind.get(a) === "service" ? -1 : 1));
    col.forEach((n, i) => row.set(n, i - (col.length - 1) / 2));
  });

  const maxRows = Math.max(1, ...cols.map((c) => c.length));
  const width = PAD_X * 2 + NW + Math.max(0, cols.length - 1) * COL;
  const height = PAD_Y * 2 + NH + (maxRows - 1) * ROW;
  const pos = new Map<string, Pos>();
  cols.forEach((col, ci) =>
    col.forEach((n) => pos.set(n, { x: PAD_X + NW / 2 + ci * COL, y: height / 2 + row.get(n)! * ROW })),
  );
  const links = Array.from(out.entries()).flatMap(([s, ts]) => ts.map((t) => ({ s, t })));
  return { pos, width, height, links };
}

function edgeCubic(a: Pos, b: Pos): Cubic {
  if (b.x > a.x + 1) {
    const x0 = a.x + NW / 2;
    const x1 = b.x - NW / 2 - 6;
    const c = Math.max(42, (x1 - x0) / 2);
    return { x0, y0: a.y, cx1: x0 + c, cy1: a.y, cx2: x1 - c, cy2: b.y, x1, y1: b.y };
  }
  const y0 = a.y + NH / 2;
  const y1 = b.y + NH / 2 + 6;
  const dip = Math.max(y0, y1) + 48;
  return { x0: a.x, y0, cx1: a.x, cy1: dip, cx2: b.x, cy2: dip, x1: b.x, y1 };
}

function cubicD(c: Cubic): string {
  return `M${c.x0},${c.y0} C${c.cx1},${c.cy1} ${c.cx2},${c.cy2} ${c.x1},${c.y1}`;
}

function evalCubic(c: Cubic, t: number): Pos {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * c.x0 + 3 * mt2 * t * c.cx1 + 3 * mt * t2 * c.cx2 + t2 * t * c.x1,
    y: mt2 * mt * c.y0 + 3 * mt2 * t * c.cy1 + 3 * mt * t2 * c.cy2 + t2 * t * c.y1,
  };
}

function nodeSub(n: NodeHealth): string {
  if (n.status === "down") return "OFFLINE · NO RESPONSE";
  if (n.kind === "datastore") return n.latency_ms !== null ? `${ms(n.latency_ms)} · CALLER OBS` : "CALLER OBSERVED";
  return `${n.rps.toFixed(1)} rps · ${ms(n.latency_ms)}`;
}

export function ServiceMap({ nodes, edges, topology, root, impact = [], selected = null, onSelect, compact }: ServiceMapProps) {
  const [hover, setHover] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const { pos, width, height, links } = useMemo(() => layout(nodes, topology), [nodes, topology]);
  const live = useMemo(() => new Map(edges.map((e) => [`${e.source}->${e.target}`, e])), [edges]);
  const byName = useMemo(() => new Map(nodes.map((n) => [n.name, n])), [nodes]);

  const incident = root !== null;
  const affected = useMemo(() => new Set(impact.filter((n) => n !== root)), [impact, root]);
  const involved = useMemo(() => new Set([...(root ? [root] : []), ...affected]), [root, affected]);
  const role = (n: string): Role => (n === root ? "root" : affected.has(n) ? "impacted" : "normal");

  // Synchronized Canvas particle-flow & incident propagation overlay
  const flowSpecRef = useRef<{
    width: number;
    height: number;
    rootPos: Pos | null;
    curves: { cubic: Cubic; speed: number; count: number; color: string; glow: string; bad: boolean }[];
  }>({ width, height, rootPos: null, curves: [] });

  useEffect(() => {
    const curves = links
      .map(({ s, t }) => {
        const a = pos.get(s);
        const b = pos.get(t);
        if (!a || !b) return null;
        const e = live.get(`${s}->${t}`);
        if (!e || e.rps <= 0) return null;
        const bad = e.anomalous;
        const onPath = incident && involved.has(s) && involved.has(t);
        const speed = Math.min(0.65, Math.max(0.16, 0.14 + Math.log1p(e.rps) * 0.12)) * (bad ? 1.35 : 1);
        const count = Math.min(5, Math.max(1, Math.round(Math.log1p(e.rps) * 1.4)));
        const color = bad ? "#ef4444" : onPath ? "#f59e0b" : "#38bdf8";
        const glow = bad ? "rgba(239,68,68,0.55)" : onPath ? "rgba(245,158,11,0.45)" : "rgba(56,189,248,0.45)";
        return { cubic: edgeCubic(a, b), speed, count, color, glow, bad };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    flowSpecRef.current = { width, height, rootPos: root ? pos.get(root) ?? null : null, curves };
  }, [links, pos, live, incident, involved, width, height, root]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const svg = svgRef.current;
    if (!canvas || !svg) return;
    const reduced =
      document.documentElement.hasAttribute("data-reduce-motion") ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    let raf = 0;
    let last = performance.now();
    let elapsed = 0;

    const resize = () => {
      const rect = svg.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(svg);

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden) {
        last = now;
        return;
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      elapsed += dt;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const spec = flowSpecRef.current;
      const cw = canvas.width;
      const ch = canvas.height;
      ctx.clearRect(0, 0, cw, ch);

      // Compute uniform aspect-fit transform matching SVG preserveAspectRatio="xMidYMid meet"
      const scale = Math.min(cw / spec.width, ch / spec.height);
      const ox = (cw - spec.width * scale) / 2;
      const oy = (ch - spec.height * scale) / 2;

      ctx.save();
      ctx.translate(ox, oy);
      ctx.scale(scale, scale);

      // Subtle incident propagation pulse from root cause
      if (spec.rootPos) {
        const wave = (elapsed * 0.65) % 1;
        const rx = NW / 2 + 12 + wave * 42;
        const ry = NH / 2 + 10 + wave * 30;
        ctx.strokeStyle = `rgba(239, 68, 68, ${(1 - wave) * 0.42})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(spec.rootPos.x - rx, spec.rootPos.y - ry, rx * 2, ry * 2, 8);
        ctx.stroke();
      }

      // Data-flow particles along active connections
      for (let ci = 0; ci < spec.curves.length; ci++) {
        const item = spec.curves[ci];
        for (let k = 0; k < item.count; k++) {
          const t = (elapsed * item.speed + k / item.count + ci * 0.17) % 1;
          const pt = evalCubic(item.cubic, t);
          const tail = evalCubic(item.cubic, Math.max(0, t - 0.045));

          // Trailing comet tail
          const grad = ctx.createLinearGradient(tail.x, tail.y, pt.x, pt.y);
          grad.addColorStop(0, "rgba(0,0,0,0)");
          grad.addColorStop(1, item.glow);
          ctx.strokeStyle = grad;
          ctx.lineWidth = item.bad ? 3 : 2.2;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(tail.x, tail.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();

          // Crisp particle core
          ctx.fillStyle = item.color;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, item.bad ? 2.6 : 2.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    };

    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  const tip = hover ?? null;
  const tipNode = tip ? byName.get(tip) : undefined;
  const tipPos = tip ? pos.get(tip) : undefined;

  return (
    <div className={`topo${compact ? " compact" : ""}${incident ? " has-incident" : ""}`}>
      <div className="topo-canvas">
        <div className="topo-stage">
          <svg
            ref={svgRef}
            className="topo-svg"
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="xMidYMid meet"
            role="group"
            aria-label="Real-time service dependency network"
            onClick={(e) => e.target === e.currentTarget && onSelect?.(null)}
          >
            <defs>
              {(["ok", "bad", "path", "idle"] as const).map((k) => (
                <marker key={k} id={`arrow-${k}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
                  <path d="M0,1 L9,5 L0,9 z" className={`arrowhead arrowhead-${k}`} />
                </marker>
              ))}
            </defs>

            {/* Dependency edges */}
            {links.map(({ s, t }) => {
              const a = pos.get(s);
              const b = pos.get(t);
              if (!a || !b) return null;
              const key = `${s}->${t}`;
              const e = live.get(key);
              const bad = e?.anomalous ?? false;
              const idle = !e || e.rps <= 0;
              const onPath = incident && involved.has(s) && involved.has(t);
              const kind = bad ? "bad" : onPath ? "path" : idle ? "idle" : "ok";
              const dim = incident && !onPath && !bad;
              const c = edgeCubic(a, b);
              const dStr = cubicD(c);
              const m = evalCubic(c, 0.5);
              const showLabel = bad || hoverEdge === key;
              const label = e
                ? `${e.rps.toFixed(1)} rps · ${ms(e.latency_ms)}${e.error_ratio > 0 ? ` · ${pct(e.error_ratio)} err` : ""}`
                : "NO TRAFFIC";
              return (
                <g
                  key={key}
                  className={`topo-edge edge-${kind}${dim ? " dim" : ""}`}
                  onMouseEnter={() => setHoverEdge(key)}
                  onMouseLeave={() => setHoverEdge(null)}
                >
                  <title>{`${s} → ${t}: ${label}${bad ? " (anomalous)" : ""}`}</title>
                  <path d={dStr} className="edge-hit" />
                  <path d={dStr} className="edge-line" markerEnd={`url(#arrow-${kind})`} />
                  {showLabel && (
                    <g transform={`translate(${m.x},${m.y})`} className="edge-label">
                      <rect x={-label.length * 3.1 - 9} y={-10} width={label.length * 6.2 + 18} height={20} rx={2} />
                      <text y={3.5}>{label}</text>
                    </g>
                  )}
                </g>
              );
            })}

            {/* Service & datastore HUD plates */}
            {nodes.map((n) => {
              const p = pos.get(n.name);
              if (!p) return null;
              const r = role(n.name);
              const dim = incident && r === "normal" && n.status === "ok";
              const isSel = selected === n.name;
              const err = n.status !== "down" && n.error_ratio > 0 ? ` · ${pct(n.error_ratio)} err` : "";
              const label = `${n.name}, ${n.kind}, ${NODE_LABEL[n.status]}${r === "root" ? ", root cause" : r === "impacted" ? ", impacted" : ""}`;
              return (
                <g
                  key={n.name}
                  className={`topo-node status-${n.status} role-${r}${dim ? " dim" : ""}${isSel ? " selected" : ""}${onSelect ? " clickable" : ""}`}
                  style={{ transform: `translate(${p.x - NW / 2}px, ${p.y - NH / 2}px)` }}
                  tabIndex={0}
                  role={onSelect ? "button" : "img"}
                  aria-label={label}
                  aria-pressed={onSelect ? isSel : undefined}
                  onMouseEnter={() => setHover(n.name)}
                  onMouseLeave={() => setHover((h) => (h === n.name ? null : h))}
                  onFocus={() => setHover(n.name)}
                  onBlur={() => setHover((h) => (h === n.name ? null : h))}
                  onClick={() => onSelect?.(isSel ? null : n.name)}
                  onKeyDown={(ev) => {
                    if (onSelect && (ev.key === "Enter" || ev.key === " ")) {
                      ev.preventDefault();
                      onSelect(isSel ? null : n.name);
                    }
                  }}
                >
                  {r === "root" && <rect className="root-ring" x={-6} y={-6} width={NW + 12} height={NH + 12} rx={4} />}
                  <rect className="node-card" width={NW} height={NH} rx={3} />
                  <rect className="node-accent" x={0} y={0} width={3} height={NH} />
                  {/* Tactical corner ticks on selected or root */}
                  {(isSel || r === "root") && (
                    <path
                      className="node-ticks"
                      d={`M0,9 L0,0 L9,0 M${NW - 9},0 L${NW},0 L${NW},9 M${NW},${NH - 9} L${NW},${NH} L${NW - 9},${NH} M9,${NH} L0,${NH} L0,${NH - 9}`}
                    />
                  )}
                  <g className="node-icon">
                    {n.kind === "datastore" ? <Database x={13} y={13} size={16} /> : <Server x={13} y={13} size={16} />}
                  </g>
                  <text className="node-name" x={36} y={26}>
                    {n.name.length > 16 ? `${n.name.slice(0, 15)}…` : n.name}
                  </text>
                  {n.version && (
                    <text className="node-version" x={NW - 12} y={25} textAnchor="end">
                      {n.version}
                    </text>
                  )}
                  <text className="node-sub" x={14} y={51}>
                    {nodeSub(n)}
                    {err}
                  </text>
                  <circle className="node-dot" cx={NW - 13} cy={NH - 14} r={3.5} />
                  {r !== "normal" && (
                    <g transform={`translate(${NW / 2}, -14)`} className={`role-chip role-chip-${r}`}>
                      <rect x={r === "root" ? -42 : -34} y={-8.5} width={r === "root" ? 84 : 68} height={17} rx={2} />
                      <text y={3.5}>{r === "root" ? "ROOT CAUSE" : "IMPACTED"}</text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>

          <canvas ref={canvasRef} className="topo-particles" aria-hidden="true" />
        </div>

        {tipNode && tipPos && (
          <div
            className="topo-tip"
            role="tooltip"
            style={{
              left: `${(tipPos.x / width) * 100}%`,
              top: `${((tipPos.y - NH / 2 - (role(tipNode.name) !== "normal" ? 26 : 8)) / height) * 100}%`,
            }}
          >
            <div className="topo-tip-head">
              <strong>{tipNode.name}</strong>
              <span className={`tip-status mono s-${tipNode.status}`}>{NODE_LABEL[tipNode.status].toUpperCase()}</span>
            </div>
            <div className="topo-tip-meta mono">
              {tipNode.kind.toUpperCase()}
              {tipNode.version ? ` · ${tipNode.version}` : ""}
              {role(tipNode.name) === "root" ? " · ROOT CAUSE" : role(tipNode.name) === "impacted" ? " · IMPACTED" : ""}
            </div>
            {tipNode.status !== "down" && (
              <dl className="topo-tip-stats">
                <div>
                  <dt>REQ/S</dt>
                  <dd>{tipNode.kind === "datastore" ? "–" : tipNode.rps.toFixed(1)}</dd>
                </div>
                <div>
                  <dt>ERRORS</dt>
                  <dd>{pct(tipNode.error_ratio)}</dd>
                </div>
                <div>
                  <dt>LATENCY</dt>
                  <dd>{ms(tipNode.latency_ms)}</dd>
                </div>
              </dl>
            )}
            {tipNode.findings.length > 0 && (
              <ul className="topo-tip-findings">
                {tipNode.findings.slice(0, 3).map((f, i) => (
                  <li key={i}>{f.text}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <ul className="topo-legend mono" aria-label="Network legend">
        <li><span className="lg-swatch s-ok" />HEALTHY</li>
        <li><span className="lg-swatch s-degraded" />DEGRADED</li>
        <li><span className="lg-swatch s-down" />OFFLINE</li>
        <li><span className="lg-ring" />ROOT CAUSE</li>
        <li><span className="lg-swatch s-impacted" />IMPACTED</li>
        <li><span className="lg-line l-ok" />ACTIVE FLOW</li>
        <li><span className="lg-line l-bad" />FAULT PATH</li>
        <li><span className="lg-line l-idle" />IDLE</li>
      </ul>
    </div>
  );
}
