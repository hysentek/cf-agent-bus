import { duration, type TaskBucket } from "../../lib/tasks";

/**
 * Bar chart of `worked` per bucket with the `done` portion stacked on top (spec §6.1 point 3).
 * Pure CSS bars — no chart dependency; each bar is labelled and exposes its numbers in the tooltip/title.
 */
export default function TaskBarChart({ buckets }: { buckets: TaskBucket[] }) {
  const max = Math.max(1, ...buckets.map((bucket) => bucket.worked));
  const totalWorked = buckets.reduce((sum, bucket) => sum + bucket.worked, 0);
  const sparse = buckets.length > 12;

  return (
    <section className="card" aria-label="Task chart by period">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-fg/85">Tasks by period</h2>
        <span className="text-xs text-dim">
          {totalWorked} task{totalWorked === 1 ? "" : "s"} · bars: worked (green = done)
        </span>
      </div>
      {totalWorked === 0 ? (
        <p className="rounded-control border border-dashed border-line p-3 text-sm text-dim">
          No tasks in this period.
        </p>
      ) : (
        <div className="flex items-end gap-1 overflow-x-auto pb-1" style={{ minHeight: "9rem" }}>
          {buckets.map((bucket) => {
            const workedHeight = Math.round((bucket.worked / max) * 100);
            const doneHeight = bucket.worked > 0 ? Math.round((bucket.done / bucket.worked) * workedHeight) : 0;
            return (
              <div key={bucket.start} className="flex min-w-[1.5rem] flex-1 flex-col items-center gap-1">
                <div
                  className="flex w-full items-end justify-center"
                  style={{ height: "6rem" }}
                  title={`${bucket.label}: ${bucket.worked} worked, ${bucket.done} done, ${duration(bucket.active_seconds)}`}
                >
                  <div
                    className="relative w-full max-w-6 rounded-t bg-cyan/25"
                    style={{ height: `${Math.max(workedHeight, bucket.worked > 0 ? 6 : 0)}%` }}
                    aria-hidden
                  >
                    <div
                      className="absolute bottom-0 w-full rounded-t bg-[linear-gradient(180deg,#22d3ee,#8b5cf6)] opacity-80"
                      style={{ height: `${doneHeight}%` }}
                      aria-hidden
                    />
                  </div>
                </div>
                <span className={`text-[10px] tabular-nums text-dim ${sparse ? "[writing-mode:vertical-rl]" : ""}`}>
                  {bucket.label}
                </span>
                <span className="text-[10px] tabular-nums text-muted" aria-hidden>
                  {bucket.worked || ""}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
