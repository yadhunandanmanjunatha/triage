import { useMemo, useState } from "react";
import { Activity, AlertCircle, Gauge } from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { NodeHealth, SeriesPoint } from "../api";
import { clock } from "../api";
import { Card, EmptyState } from "./ui";

const PALETTE = ["#38bdf8", "#34c77b", "#eab308", "#dc4c4c", "#94a3b8", "#2dd4bf", "#f97316"];

const TOOLTIP_STYLE = {
  background: "#0d1016",
  border: "1px solid rgba(203,213,225,0.2)",
  borderRadius: 3,
  color: "#f1efe9",
  fontSize: 12,
  fontFamily: "var(--mono)",
};

type Props = {
  nodes: NodeHealth[];
  series: SeriesPoint[];
};

export function MetricsCharts({ nodes, series }: Props) {
  const [hidden, setHidden] = useState<string[]>([]);
  const [windowLen, setWindowLen] = useState<60 | 120 | 180>(120);

  const serviceNames = useMemo(() => nodes.map((n) => n.name), [nodes]);
  const colorOf = useMemo(() => new Map(serviceNames.map((n, i) => [n, PALETTE[i % PALETTE.length]])), [serviceNames]);
  const visible = useMemo(() => serviceNames.filter((n) => !hidden.includes(n)), [serviceNames, hidden]);

  const toggle = (name: string) =>
    setHidden((h) => (h.includes(name) ? h.filter((x) => x !== name) : h.length + 1 < serviceNames.length ? [...h, name] : h));

  const slice = useMemo(() => series.slice(-windowLen), [series, windowLen]);

  const latencyRows = useMemo(
    () =>
      slice.map((p) => {
        const row: Record<string, string | number | null> = { time: clock(p.ts) };
        for (const name of visible) {
          const n = p.nodes[name];
          row[name] = n && n.status !== "down" ? n.latency_ms : null;
        }
        return row;
      }),
    [slice, visible],
  );

  const rpsRows = useMemo(
    () =>
      slice.map((p) => {
        const row: Record<string, string | number | null> = { time: clock(p.ts) };
        for (const name of visible) {
          const n = p.nodes[name];
          row[name] = n && n.status !== "down" ? n.rps : null;
        }
        return row;
      }),
    [slice, visible],
  );

  const errorRows = useMemo(
    () =>
      slice.map((p) => {
        const row: Record<string, string | number | null> = { time: clock(p.ts) };
        for (const name of visible) {
          const n = p.nodes[name];
          row[name] = n && n.status !== "down" ? Number((n.error_ratio * 100).toFixed(2)) : null;
        }
        return row;
      }),
    [slice, visible],
  );

  if (slice.length < 2) {
    return (
      <Card title="Live telemetry charts" icon={<Activity size={18} />}>
        <EmptyState icon={<Activity size={22} />} title="Collecting time-series samples">
          Charts appear automatically once the agent has recorded at least two metric scrape intervals.
        </EmptyState>
      </Card>
    );
  }

  return (
    <div className="stack">
      {/* Shared series controls */}
      <div className="toolbar">
        <div className="chip-picker" role="group" aria-label="Toggle services on charts">
          {serviceNames.map((name) => {
            const on = !hidden.includes(name);
            return (
              <button
                key={name}
                type="button"
                className={`toggle-chip${on ? " active" : ""}`}
                onClick={() => toggle(name)}
              >
                <span className="legend-dot" style={{ background: colorOf.get(name) }} aria-hidden="true" />
                {name}
              </button>
            );
          })}
        </div>

        <div className="segmented" role="group" aria-label="Time window">
          {([60, 120, 180] as const).map((len) => (
            <button
              key={len}
              type="button"
              className={`seg-btn${windowLen === len ? " active" : ""}`}
              onClick={() => setWindowLen(len)}
            >
              {Math.round((len * 2) / 60)}m
            </button>
          ))}
        </div>
      </div>

      {/* Latency chart */}
      <Card title="Service latency (ms)" subtitle="Rolling p50/mean request latency scraped from each component." icon={<Gauge size={18} />}>
        <div className="chart-box">
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={latencyRows} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.12)" vertical={false} />
              <XAxis dataKey="time" minTickGap={32} tick={{ fill: "#94a3b8", fontSize: 11 }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} axisLine={false} tickLine={false} unit=" ms" width={58} />
              <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v: number) => [`${v} ms`]} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {visible.map((name) => (
                <Line
                  key={name}
                  type="monotone"
                  dataKey={name}
                  stroke={colorOf.get(name)}
                  strokeWidth={2}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </Card>

      {/* Request rate + Error rate side by side */}
      <div className="two-col">
        <Card title="Request rate (req/s)" subtitle="Windowed throughput per component." icon={<Activity size={18} />}>
          <div className="chart-box">
            <ResponsiveContainer width="100%" height={220}>
              <AreaChart data={rpsRows} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.12)" vertical={false} />
                <XAxis dataKey="time" minTickGap={36} tick={{ fill: "#94a3b8", fontSize: 11 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} axisLine={false} tickLine={false} width={44} />
                <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v: number) => [`${v} req/s`]} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {visible.map((name) => (
                  <Area
                    key={name}
                    type="monotone"
                    dataKey={name}
                    stroke={colorOf.get(name)}
                    fill={colorOf.get(name)}
                    fillOpacity={0.12}
                    strokeWidth={1.8}
                    dot={false}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card title="Error rate (%)" subtitle="Percentage of failed requests per component." icon={<AlertCircle size={18} />}>
          <div className="chart-box">
            <ResponsiveContainer width="100%" height={220}>
              <AreaChart data={errorRows} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.12)" vertical={false} />
                <XAxis dataKey="time" minTickGap={36} tick={{ fill: "#94a3b8", fontSize: 11 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} axisLine={false} tickLine={false} unit="%" width={44} domain={[0, "auto"]} />
                <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v: number) => [`${v}%`]} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {visible.map((name) => (
                  <Area
                    key={name}
                    type="monotone"
                    dataKey={name}
                    stroke={colorOf.get(name)}
                    fill={colorOf.get(name)}
                    fillOpacity={0.14}
                    strokeWidth={1.8}
                    dot={false}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>
    </div>
  );
}
