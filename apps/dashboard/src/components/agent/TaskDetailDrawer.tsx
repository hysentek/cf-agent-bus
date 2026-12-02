import { useEffect, useRef } from "react";
import type { AgentTaskDetail } from "../../lib/tasks";
import { duration, formatDateTime, jobHref, outcomeClass, outcomeLabel } from "../../lib/tasks";
import { cacheHitPercent, exactTokens } from "../../lib/usage";

const FOCUSABLE = 'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** Right-hand drawer with the full task: detail, approach, resolution, refs and timeline. Esc closes. */
export default function TaskDetailDrawer({
  task,
  loading,
  error,
  onClose,
  usage = null,
}: {
  task: AgentTaskDetail | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  /** #71: tokens consumed by this task. */
  usage?: import("../../lib/usage").TaskUsage | null;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocused = useRef<Element | null>(null);

  useEffect(() => {
    previouslyFocused.current = document.activeElement;
    const panel = panelRef.current;
    panel?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const nodes = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((node) => node.offsetParent !== null);
      if (nodes.length === 0) return;
      const first = nodes[0]!;
      const last = nodes[nodes.length - 1]!;
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (previouslyFocused.current instanceof HTMLElement) previouslyFocused.current.focus();
    };
  }, [onClose]);

  const href = task ? jobHref(task.job_id) : null;
  // #64: an unexpected payload shape must not blank the page — treat missing arrays as empty.
  const refs = Array.isArray(task?.refs) ? task.refs : [];
  const cachePct = usage ? cacheHitPercent(usage) : null;
  const timeline = Array.isArray(task?.timeline) ? task.timeline : [];

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/50" role="presentation" onMouseDown={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-drawer-title"
        tabIndex={-1}
        className="h-full w-full max-w-xl overflow-y-auto border-l border-line bg-bg p-5 shadow-2xl focus:outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 id="task-drawer-title" className="text-lg font-semibold text-fg">
            {task?.title ?? "Task details"}
          </h2>
          <button type="button" className="btn-ghost" onClick={onClose} aria-label="Close task details">
            ✕
          </button>
        </div>

        {loading && <p className="text-sm text-muted">Loading details…</p>}
        {error && (
          <p className="rounded-control border border-danger/35 bg-danger/10 px-3 py-2 text-sm text-[#ffc2cc]">{error}</p>
        )}

        {task && !loading && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`badge ${outcomeClass(task.outcome)}`}>{outcomeLabel(task.outcome)}</span>
              {task.last_state && <span className="badge bg-white/[0.06] text-fg/85">{task.last_state}</span>}
              <span className="text-xs text-muted">
                {task.duration_seconds === null ? "in progress" : `⏱ ${duration(task.duration_seconds)}`}
                {task.blocked_seconds ? ` · blocked ${duration(task.blocked_seconds)}` : ""}
              </span>
            </div>

            <dl className="grid grid-cols-2 gap-2 text-xs text-muted">
              <div>
                <dt className="text-dim">job_id</dt>
                <dd className="font-mono text-fg">
                  {task.job_id ? (
                    href ? (
                      <a className="text-cyan hover:underline" href={href} target="_blank" rel="noreferrer">
                        {task.job_id}
                      </a>
                    ) : (
                      task.job_id
                    )
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-dim">task_id</dt>
                <dd className="break-all font-mono text-fg/85">{task.task_id}</dd>
              </div>
              <div>
                <dt className="text-dim">Started</dt>
                <dd className="text-fg">{formatDateTime(task.started_at)}</dd>
              </div>
              <div>
                <dt className="text-dim">Ended</dt>
                <dd className="text-fg">{task.ended_at ? formatDateTime(task.ended_at) : "in progress"}</dd>
              </div>
            </dl>

            {task.detail && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Description</h3>
                <p className="whitespace-pre-line text-fg">{task.detail}</p>
              </section>
            )}

            <section>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Approach</h3>
              {task.approach ? (
                <p className="whitespace-pre-line text-fg">{task.approach}</p>
              ) : (
                <p className="text-dim">The agent has not reported an approach.</p>
              )}
            </section>

            <section>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">
                Result / resolution
              </h3>
              {task.resolution ? (
                <p className="whitespace-pre-line text-fg">{task.resolution}</p>
              ) : (
                <p className="text-dim">No result yet.</p>
              )}
            </section>

            {refs.length > 0 && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">References</h3>
                <ul className="space-y-1">
                  {refs.map((ref) => (
                    <li key={`${ref.kind}:${ref.url}`} className="truncate">
                      <a className="text-cyan hover:underline" href={ref.url} target="_blank" rel="noreferrer">
                        {ref.label || ref.url}
                      </a>
                      <span className="ml-2 text-xs uppercase text-dim">{ref.kind}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {usage && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Tokens used</h3>
                <dl className="grid grid-cols-2 gap-1 text-xs text-muted">
                  <div>
                    <dt className="text-dim">total</dt>
                    <dd className="font-mono text-fg">{exactTokens(usage.total_tokens)}</dd>
                  </div>
                  <div>
                    <dt className="text-dim">requests</dt>
                    <dd className="font-mono">{exactTokens(usage.requests)}</dd>
                  </div>
                  <div>
                    <dt className="text-dim">input</dt>
                    <dd className="font-mono">
                      {exactTokens(usage.input_tokens)}
                      {cachePct !== null && <span className="text-cyan"> · {cachePct}% cache</span>}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-dim">output</dt>
                    <dd className="font-mono">
                      {exactTokens(usage.output_tokens)}
                      {usage.reasoning_tokens > 0 && <span className="text-violet-400"> · {exactTokens(usage.reasoning_tokens)} reasoning</span>}
                    </dd>
                  </div>
                </dl>
              </section>
            )}

            {timeline.length > 0 && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Timeline</h3>
                <ol className="space-y-1 border-l border-line pl-3">
                  {timeline.map((entry, index) => (
                    <li key={`${entry.at}:${index}`} className="text-xs text-fg/85">
                      <span className="tabular-nums text-dim">{formatDateTime(entry.at)}</span>{" "}
                      <span className="font-mono text-muted">{entry.kind}</span> · {entry.label}
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
