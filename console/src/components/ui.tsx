import type { ReactNode } from "react";
import { AlertTriangle, Inbox, RefreshCw } from "lucide-react";

export type Tone = "ok" | "warn" | "bad" | "info" | "ai" | "neutral";

export function Badge({ tone = "neutral", children, dot, pulse, title }: {
  tone?: Tone;
  children: ReactNode;
  dot?: boolean;
  pulse?: boolean;
  title?: string;
}) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {dot && <span className={`badge-dot${pulse ? " pulse" : ""}`} aria-hidden="true" />}
      {children}
    </span>
  );
}

export const NODE_TONE: Record<string, Tone> = { ok: "ok", degraded: "warn", down: "bad" };
export const NODE_LABEL: Record<string, string> = { ok: "Healthy", degraded: "Degraded", down: "Down" };

export function NodeStatus({ status }: { status: string }) {
  return (
    <Badge tone={NODE_TONE[status] ?? "neutral"} dot pulse={status !== "ok"}>
      {NODE_LABEL[status] ?? status}
    </Badge>
  );
}

export const INCIDENT_TONE: Record<string, Tone> = {
  open: "bad",
  awaiting_approval: "warn",
  remediating: "info",
  escalated: "warn",
  resolved: "ok",
};

export const OUTCOME_TONE: Record<string, Tone> = {
  executed: "ok",
  failed: "bad",
  blocked: "bad",
  denied: "warn",
  pass: "ok",
  wrong_root: "bad",
  wrong_action: "bad",
  not_recovered: "bad",
  missed: "bad",
  aborted: "neutral",
};

export function Card({ title, icon, actions, children, className = "", subtitle, id, flush }: {
  title?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  subtitle?: ReactNode;
  id?: string;
  flush?: boolean;
}) {
  return (
    <section className={`card ${className}`} id={id} aria-labelledby={id && title ? `${id}-title` : undefined}>
      {(title || actions) && (
        <header className="card-head">
          <div className="card-title-wrap">
            {icon && <span className="card-icon" aria-hidden="true">{icon}</span>}
            <div>
              {title && <h2 className="card-title" id={id ? `${id}-title` : undefined}>{title}</h2>}
              {subtitle && <p className="card-subtitle">{subtitle}</p>}
            </div>
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      <div className={flush ? "card-body flush" : "card-body"}>{children}</div>
    </section>
  );
}

export function Skeleton({ h = 14, w = "100%", r = 6, className = "" }: { h?: number | string; w?: number | string; r?: number; className?: string }) {
  return <span className={`skeleton ${className}`} style={{ height: h, width: w, borderRadius: r }} aria-hidden="true" />;
}

export function SkeletonRows({ rows = 4, h = 18 }: { rows?: number; h?: number }) {
  return (
    <div className="skeleton-rows" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} h={h} w={`${92 - ((i * 13) % 30)}%`} />
      ))}
    </div>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon" aria-hidden="true">{icon ?? <Inbox size={22} />}</div>
      <p className="empty-title">{title}</p>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-state" role="alert">
      <AlertTriangle size={16} aria-hidden="true" />
      <span>{message}</span>
      {onRetry && (
        <button className="btn btn-ghost btn-sm" onClick={onRetry}>
          <RefreshCw size={13} aria-hidden="true" /> Retry
        </button>
      )}
    </div>
  );
}

/** Lightweight area sparkline. Null values become gaps, never zeros. */
export function Sparkline({ values, tone = "info", height = 36, className = "" }: {
  values: (number | null)[];
  tone?: Tone;
  height?: number;
  className?: string;
}) {
  const nums = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (values.length < 2 || nums.length < 2) return <div className={`spark-empty ${className}`} style={{ height }} aria-hidden="true" />;
  const max = Math.max(...nums);
  const min = Math.min(...nums);
  const span = max - min || Math.max(max, 1) * 0.5 || 1;
  const lo = min - span * 0.15;
  const hi = max + span * 0.15;
  const W = 100;
  const H = 30;
  const step = W / (values.length - 1);
  const segs: string[][] = [];
  let cur: string[] = [];
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      if (cur.length) segs.push(cur);
      cur = [];
      return;
    }
    const y = H - ((v - lo) / (hi - lo)) * H;
    cur.push(`${(i * step).toFixed(2)},${y.toFixed(2)}`);
  });
  if (cur.length) segs.push(cur);
  const gid = `sg-${tone}`;
  return (
    <svg className={`sparkline tone-${tone} ${className}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height }} aria-hidden="true">
      <defs>
        <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {segs.map((s, i) => {
        const first = s[0].split(",")[0];
        const last = s[s.length - 1].split(",")[0];
        return (
          <g key={i}>
            {s.length > 1 && <path d={`M${first},${H} L${s.join(" L")} L${last},${H} Z`} fill={`url(#${gid})`} />}
            <polyline points={s.join(" ")} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </g>
        );
      })}
    </svg>
  );
}

export function Meter({ value, threshold, tone = "info", label }: { value: number; threshold?: number; tone?: Tone; label: string }) {
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className={`meter tone-${tone}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} aria-label={label}>
      <div className="meter-fill" style={{ width: `${v * 100}%` }} />
      {threshold !== undefined && <div className="meter-mark" style={{ left: `${threshold * 100}%` }} title={`Threshold ${Math.round(threshold * 100)}%`} />}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} aria-hidden="true" />;
}

export function Stat({ label, value, hint }: { label: ReactNode; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
      {hint && <span className="stat-hint">{hint}</span>}
    </div>
  );
}
