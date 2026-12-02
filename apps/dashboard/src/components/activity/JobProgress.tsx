import type { CurrentTask } from "../../lib/activity";

interface StateStyle {
  bar: string;
  text: string;
  label: string;
}

const FALLBACK_STYLE: StateStyle = { bar: "bg-accent-grad", text: "text-[#9df3d3]", label: "RUNNING" };

const STATE_STYLES: Record<string, StateStyle> = {
  RUNNING: { bar: "bg-accent-grad", text: "text-[#9df3d3]", label: "RUNNING" },
  WAITING: { bar: "bg-warn/70", text: "text-[#ffe1a8]", label: "WAITING" },
  BLOCKED: { bar: "bg-none bg-danger/40", text: "text-[#ffc2cc]", label: "BLOCKED" },
};

/** Progress bar for a job. No `progress` means "indeterminate" — a striped track, no percentage. */
export default function JobProgress({ task }: { task: CurrentTask }) {
  const style = STATE_STYLES[task.state] ?? FALLBACK_STYLE;
  const hasProgress = typeof task.progress === "number";
  const pct = hasProgress ? Math.min(100, Math.max(0, Math.round(task.progress as number))) : 0;
  // #42 fix (c): a BLOCKED job must read as "stopped" — hatched track, no gradient fill.
  const stopped = task.state === "BLOCKED";
  return (
    <div className="space-y-1">
      <div
        className={`progress ${stopped ? "progress-stopped" : ""}`.trim()}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={hasProgress ? pct : undefined}
        aria-valuetext={hasProgress ? `${pct}%` : `state ${style.label}`}
        aria-label={`Progress for ${task.title}`}
      >
        {stopped ? (
          <div className="h-full w-full" aria-hidden />
        ) : hasProgress ? (
          <div className={`h-full rounded-full ${style.bar}`} style={{ width: `${pct}%` }} />
        ) : (
          <div className={`h-full w-1/3 rounded-full ${style.bar} animate-pulse`} />
        )}
      </div>
      <div className="flex items-center justify-between text-xs">
        <span className={`font-medium ${style.text}`}>{style.label}</span>
        <span className="tabular-nums text-dim">{hasProgress ? `${pct}%` : "no progress reported"}</span>
      </div>
    </div>
  );
}
