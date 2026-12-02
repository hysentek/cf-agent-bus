import type { AgentTaskRow, TaskOutcome } from "../../lib/tasks";
import { duration, formatDateTime, jobHref, outcomeClass, outcomeLabel } from "../../lib/tasks";
import { compactTokens, exactTokens } from "../../lib/usage";
import { Badge } from "../ui";

const OUTCOME_FILTERS: { value: "" | TaskOutcome; label: string }[] = [
  { value: "", label: "all" },
  { value: "DONE", label: "done" },
  { value: "FAILED", label: "failed" },
  { value: "CANCELLED", label: "cancelled" },
  { value: "UNREPORTED", label: "unreported" },
];

/** Task list for the selected period: filters, rows, pagination and click-through to the drawer. */
export default function TaskList({
  tasks,
  loading,
  outcome,
  query,
  hasMore,
  onOutcome,
  onQuery,
  onSelect,
  onMore,
}: {
  tasks: AgentTaskRow[];
  loading: boolean;
  outcome: "" | TaskOutcome;
  query: string;
  hasMore: boolean;
  onOutcome: (value: "" | TaskOutcome) => void;
  onQuery: (value: string) => void;
  onSelect: (task: AgentTaskRow) => void;
  onMore: () => void;
}) {
  return (
    <section className="card" aria-label="Task list">
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div className="min-w-[200px] flex-1">
          <label className="label" htmlFor="task-search">
            Search tasks
          </label>
          <input
            id="task-search"
            className="input"
            placeholder="task title"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            autoComplete="off"
          />
        </div>
        <div>
          <label className="label" htmlFor="task-outcome">
            Outcome
          </label>
          <select
            id="task-outcome"
            className="input"
            value={outcome}
            onChange={(event) => onOutcome(event.target.value as "" | TaskOutcome)}
          >
            {OUTCOME_FILTERS.map((option) => (
              <option key={option.value || "all"} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading && tasks.length === 0 ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : tasks.length === 0 ? (
        <p className="rounded-control border border-dashed border-line p-3 text-sm text-dim">
          This agent reported no tasks in this period. See the task-reporting guide in{" "}
          <a className="text-cyan hover:underline" href="/AGENTS.md" target="_blank" rel="noreferrer">
            AGENTS.md
          </a>
          .
        </p>
      ) : (
        <ul className="divide-y divide-white/5">
          {tasks.map((task) => {
            const href = jobHref(task.job_id);
            return (
              <li key={task.task_id} className="rounded-control px-2 py-3 hover:bg-white/[0.04]">
                {/* The title button opens the drawer; the job link stays a sibling so controls are never nested. */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSelect(task)}
                    className="text-left text-sm font-medium text-fg hover:text-cyan focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan/60"
                  >
                    {task.title}
                  </button>
                  <span className={`badge ${outcomeClass(task.outcome)}`}>{outcomeLabel(task.outcome)}</span>
                  {task.has_approach && (
                    <span className="badge badge-muted" title="Has an approach">approach</span>
                  )}
                  {task.has_resolution && (
                    <span className="badge badge-muted" title="Has a result">result</span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  {task.job_id &&
                    (href ? (
                      <a className="font-mono text-cyan hover:underline" href={href} target="_blank" rel="noreferrer">
                        {task.job_id}
                      </a>
                    ) : (
                      <span className="font-mono text-fg/80">{task.job_id}</span>
                    ))}
                  <span className="feed-time">{task.duration_seconds === null ? "in progress" : `⏱ ${duration(task.duration_seconds)}`}</span>
                  {task.blocked_seconds ? <span className="text-danger">blocked {duration(task.blocked_seconds)}</span> : null}
                  <span className="feed-time">
                    {formatDateTime(task.started_at)} → {task.ended_at ? formatDateTime(task.ended_at) : "in progress"}
                  </span>
                  {typeof task.total_tokens === "number" && task.total_tokens > 0 && (
                    <span className="text-cyan" title={`${exactTokens(task.total_tokens)} tokens`}>
                      {compactTokens(task.total_tokens)} tokens
                    </span>
                  )}
                  {task.refs.length > 0 && <span>{task.refs.length} ref</span>}
                  <button
                    type="button"
                    onClick={() => onSelect(task)}
                    className="ml-auto text-xs text-cyan hover:underline"
                  >
                    details ›
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {hasMore && (
        <div className="mt-3 text-center">
          <button type="button" className="btn-ghost" onClick={onMore} disabled={loading}>
            {loading ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
      <div className="mt-2 text-right text-xs text-dim">
        <Badge value="USER" label={`${tasks.length} task`} />
      </div>
    </section>
  );
}
