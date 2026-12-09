import type { Edge, NodeHealth } from "../api";
import { ms, pct } from "../api";

const POS: Record<string, { x: number; y: number }> = {
  "frontend-api": { x: 95, y: 115 },
  orders: { x: 320, y: 115 },
  payments: { x: 545, y: 55 },
  postgres: { x: 545, y: 195 },
  redis: { x: 320, y: 225 },
};
const W = 140;
const H = 54;

function fallback(i: number) {
  return { x: 95 + (i % 3) * 225, y: 40 + Math.floor(i / 3) * 90 };
}

/** Point where the line from a's centre towards b leaves a's box. */
function exitPoint(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const sx = dx === 0 ? Infinity : W / 2 / Math.abs(dx);
  const sy = dy === 0 ? Infinity : H / 2 / Math.abs(dy);
  const s = Math.min(sx, sy);
  return { x: a.x + dx * s, y: a.y + dy * s };
}

type Props = {
  nodes: NodeHealth[];
  edges: Edge[];
  topology: Record<string, string[]>;
  root: string | null;
};

export function ServiceMap({ nodes, edges, topology, root }: Props) {
  const pos = (name: string, i: number) => POS[name] ?? fallback(i);
  const index = new Map(nodes.map((n, i) => [n.name, i]));
  const liveEdges = new Map(edges.map((e) => [`${e.source}->${e.target}`, e]));
  const allEdges = Object.entries(topology).flatMap(([s, ts]) => ts.map((t) => ({ s, t })));

  return (
    <svg className="map" viewBox="0 0 640 270" role="img" aria-label="Service dependency map">
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0,0 L10,5 L0,10 z" className="arrow-ok" />
        </marker>
        <marker id="arrow-bad" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0,0 L10,5 L0,10 z" className="arrow-bad" />
        </marker>
      </defs>
      {allEdges.map(({ s, t }) => {
        if (!index.has(s) || !index.has(t)) return null;
        const a = pos(s, index.get(s)!);
        const b = pos(t, index.get(t)!);
        const p1 = exitPoint(a, b);
        const p2 = exitPoint(b, a);
        const bad = liveEdges.get(`${s}->${t}`)?.anomalous ?? false;
        return (
          <line
            key={`${s}-${t}`}
            x1={p1.x}
            y1={p1.y}
            x2={p2.x}
            y2={p2.y}
            className={bad ? "edge edge-bad" : "edge"}
            markerEnd={bad ? "url(#arrow-bad)" : "url(#arrow)"}
          />
        );
      })}
      {nodes.map((n, i) => {
        const p = pos(n.name, i);
        const sub =
          n.status === "down" ? "not responding" : `${n.rps.toFixed(1)} rps · ${ms(n.latency_ms)}`;
        return (
          <g key={n.name} transform={`translate(${p.x - W / 2},${p.y - H / 2})`}>
            {root === n.name && <rect x={-5} y={-5} width={W + 10} height={H + 10} rx={10} className="root-ring" />}
            <rect width={W} height={H} rx={7} className={`node node-${n.status}`} />
            <text x={W / 2} y={21} className="node-name">
              {n.name}
              {n.version ? ` ${n.version}` : ""}
            </text>
            <text x={W / 2} y={39} className="node-sub">
              {sub}
              {n.status !== "down" && n.error_ratio > 0 ? ` · ${pct(n.error_ratio)} err` : ""}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
