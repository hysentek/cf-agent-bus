import type { ReactNode } from "react";
import { duration, type TaskTotals } from "../../lib/tasks";

const TILES: { key: keyof TaskTotals; label: string; hint: string; tone: string }[] = [
  { key: "worked", label: "Worked", hint: "tasks intersecting the period", tone: "text-fg" },
  { key: "done", label: "Done", hint: "outcome DONE", tone: "text-ok" },
  { key: "in_progress", label: "In progress", hint: "no result yet", tone: "text-[#a8dcff]" },
  { key: "failed", label: "Failed / cancelled", hint: "FAILED + CANCELLED", tone: "text-danger" },
];

/** Four headline tiles for the selected period (plus an optional extra tile, e.g. token usage); time totals below. */
export default function TaskStatsTiles({ totals, extra }: { totals: TaskTotals; extra?: ReactNode }) {
  return (
    <div className="space-y-3">
      <div className={`grid grid-cols-2 gap-3 ${extra ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
        {TILES.map((tile) => {
          const value =
            tile.key === "failed" ? totals.failed + totals.cancelled : (totals[tile.key] as number);
          return (
            <div key={tile.key} className="card p-3">
              <div className="text-xs font-medium uppercase tracking-wide text-muted">{tile.label}</div>
              <div className={`mt-1 text-2xl font-semibold tabular-nums ${tile.tone}`}>{value}</div>
              <div className="mt-0.5 text-xs text-dim">{tile.hint}</div>
            </div>
          );
        })}
        {extra}
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
        <span>
          Active time: <span className="tabular-nums text-fg">{duration(totals.active_seconds)}</span>
        </span>
        <span>
          Blocked time: <span className="tabular-nums text-danger">{duration(totals.blocked_seconds)}</span>
        </span>
        <span>
          Avg per done task: <span className="tabular-nums text-fg">{duration(totals.avg_done_seconds)}</span>
        </span>
        <span>
          Unreported: <span className="tabular-nums text-warn">{totals.unreported}</span>
        </span>
      </div>
    </div>
  );
}
