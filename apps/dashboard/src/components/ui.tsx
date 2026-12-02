import type { ReactNode } from "react";
import { Icon, type IconName } from "./icons";

export { Icon, BrandMark } from "./icons";
export type { IconName } from "./icons";

/* ------------------------------------------------------------------ card */
export function Card({
  title,
  action,
  children,
  className = "",
  glow = false,
  danger = false,
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  glow?: boolean;
  danger?: boolean;
}) {
  const tone = danger ? "card-danger" : glow ? "card-glow" : "";
  return (
    <section className={`card ${tone} ${className}`.trim()}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && (
            <h2 className="font-mono text-[11px] uppercase tracking-[0.09em] text-dim">{title}</h2>
          )}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/* ------------------------------------------------------------------ badges + presence */
type Tone = "ok" | "busy" | "warn" | "danger" | "muted" | "neutral";

const BADGE_TONE: Record<string, Tone> = {
  ONLINE: "ok",
  ACTIVE: "ok",
  DONE: "ok",
  ADMIN: "busy",
  BUSY: "busy",
  WAITING: "warn",
  QUEUED: "warn",
  UNREPORTED: "warn",
  BLOCKED: "danger",
  FAILED: "danger",
  ERROR: "danger",
  CANCELLED: "warn",
  OFFLINE: "muted",
  INACTIVE: "muted",
  USER: "neutral",
  WEBSOCKET: "ok",
  LONG_POLL: "muted",
};

const TONE_CLASS: Record<Tone, string> = {
  ok: "badge-ok",
  busy: "badge-busy",
  warn: "badge-warn",
  danger: "badge-danger",
  muted: "badge-muted",
  neutral: "",
};

export function Badge({ value, label }: { value: string; label?: string }) {
  const tone = BADGE_TONE[value] ?? "neutral";
  return <span className={`badge ${TONE_CLASS[tone]}`.trim()}>{label ?? value}</span>;
}

const DOT: Record<string, { color: string; label: string; pulse: boolean }> = {
  ONLINE: { color: "bg-ok", label: "online", pulse: true },
  CONNECTING: { color: "bg-warn", label: "connecting", pulse: false },
  ERROR: { color: "bg-danger", label: "error", pulse: false },
  OFFLINE: { color: "bg-dim", label: "offline", pulse: false },
};

/**
 * Presence dot. Colour is never the only signal: the status word is exposed to assistive tech via
 * `role="img"` + `aria-label`, and the live dot pulses only when ONLINE.
 */
export function StatusDot({ status }: { status: string }) {
  const dot = DOT[status] ?? { color: "bg-dim", label: status.toLowerCase(), pulse: false };
  return (
    <span
      role="img"
      aria-label={dot.label}
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${dot.color} ${dot.pulse ? "animate-pulse-live" : ""}`.trim()}
    />
  );
}

/* ------------------------------------------------------------------ states */
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-card border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
      {children}
    </div>
  );
}

export function Skeleton({ className = "h-4 w-full" }: { className?: string }) {
  return <div className={`skeleton ${className}`.trim()} aria-hidden />;
}

export function Spinner({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-muted" role="status" aria-live="polite">
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-line border-t-cyan" aria-hidden />
      <span>{label}</span>
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-control border border-danger/35 bg-danger/10 px-3 py-2 text-sm text-[#ffc2cc]">
      <Icon name="alert" className="mt-0.5 shrink-0" />
      <span>{error}</span>
    </div>
  );
}

export function Toast({ children, onDismiss }: { children: ReactNode; onDismiss?: () => void }) {
  return (
    <div className="toast" role="status">
      <div className="flex items-center gap-2">
        <Icon name="check" className="text-ok" />
        <span>{children}</span>
        {onDismiss && (
          <button type="button" className="ml-2 text-dim hover:text-fg" aria-label="Dismiss notification" onClick={onDismiss}>
            <Icon name="close" />
          </button>
        )}
      </div>
    </div>
  );
}

export function JsonView({ value }: { value: unknown }) {
  return (
    <pre className="max-h-72 overflow-auto rounded-control border border-line bg-black/40 p-3 font-mono text-xs text-fg/90">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

/* ------------------------------------------------------------------ layout helpers */
export function StatTile({
  label,
  value,
  hint,
  tone,
  icon,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: "ok" | "warn" | "danger" | "info" | "violet";
  icon?: IconName;
}) {
  const valueTone =
    tone === "ok" ? "text-[#9df3d3]" : tone === "warn" ? "text-[#ffe1a8]" : tone === "danger" ? "text-[#ffc2cc]" : tone === "info" ? "text-[#a8dcff]" : tone === "violet" ? "text-[#d8c8ff]" : "text-fg";
  return (
    <div className="stat-tile">
      <div className="flex items-center justify-between gap-2">
        <div className="stat-label">{label}</div>
        {icon && <Icon name={icon} className="text-dim" />}
      </div>
      <div className={`stat-value tabular-nums ${valueTone}`}>{value}</div>
      {hint && <div className="mt-1 text-[11.5px] text-dim">{hint}</div>}
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="tabs">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={value === option.value}
          className={`tab ${value === option.value ? "tab-active" : ""}`.trim()}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function timeAgo(iso?: string | null): string {
  if (!iso) return "—";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "—";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="mb-1 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="font-display text-[26px] leading-tight tracking-[-0.01em] text-fg">{title}</h1>
        {subtitle && <p className="mt-1 text-[13.5px] text-muted">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}
