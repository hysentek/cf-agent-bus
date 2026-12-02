import { useState } from "react";
import type { LiveAgent, OpenTask } from "../../lib/activity";
import { durationSince, isJobStale } from "../../lib/activity";
import { NEVER_REPORTED_SNIPPET, type TaskPresence } from "../../lib/taskPresence";
import { Badge, Icon, timeAgo } from "../ui";
import JobProgress from "../activity/JobProgress";

/**
 * "Working on" panel (issue #54).
 *
 * Three different reasons can make this panel look empty, and they need different answers:
 *   1. the agent never reported a task      → say so, and show how to start reporting;
 *   2. the agent did report, but is idle    → show the last task and a way into its detail;
 *   3. the backend cannot read history      → say that instead of pretending "never".
 */
export default function CurrentTaskPanel({
  agent,
  now,
  presence,
  lastTask,
  onOpenLastTask,
  historyUnavailable = false,
}: {
  agent: LiveAgent;
  now: number;
  /** Resolved by `taskPresence()` on the page; defaults to "unknown" when the page has no counts yet. */
  presence?: TaskPresence;
  /** Newest task in the window, used for the "idle but has history" copy. */
  lastTask?: { task_id: string; title: string; at: string | null } | null;
  onOpenLastTask?: (taskId: string) => void;
  /** Backend answered "I cannot read task history" (`task_counts: null` / `503 schema_not_ready`). */
  historyUnavailable?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const task = agent.current_task as (LiveAgent["current_task"] & { approach?: string | null }) | null;
  // #104: several workspaces can run at once; the primary stays first (newest updated_at).
  // The API returns full AgentTask rows: the live state field is `last_state`, not `state`,
  // so normalise it before rendering (review round 1: dashboard rendered no state).
  const openTasks: OpenTask[] =
    agent.open_tasks !== undefined && agent.open_tasks.length > 0
      ? agent.open_tasks.map((row) => ({
          ...row,
          state: (row as unknown as { last_state?: OpenTask["state"] }).last_state ?? row.state ?? "RUNNING",
        }))
      : task === null
        ? []
        : [{ ...task, updated_at: agent.task_updated_at }];

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(NEVER_REPORTED_SNIPPET);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_500);
    } catch {
      setCopied(false);
    }
  };

  if (!task) {
    return (
      <section className="card" aria-label="Current task">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="stat-label">Working on</h2>
          {presence === "never" && <Badge value="UNREPORTED" label="never reported a task" />}
        </div>

        {historyUnavailable ? (
          <div role="alert" className="rounded-control border border-warn/40 bg-warn/10 p-3 text-sm text-[#ffe1a8]">
            Could not read this agent's task history — the backend returned “no data” instead of “no tasks”.
            See the error banner above for the error code.
          </div>
        ) : presence === "never" ? (
          <div className="space-y-3">
            <p className="text-sm text-fg">
              This agent has <b>never reported a task</b>. Tasks only appear when the agent sends <code className="font-mono">current_task</code>{" "}
              qua heartbeat / <code className="font-mono">/me/activity</code>.
            </p>
            <div className="rounded-control border border-line bg-black/30 p-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="stat-label">Start reporting a task</span>
                <button type="button" className="btn btn-sm" onClick={() => void copySnippet()}>
                  <Icon name={copied ? "check" : "external"} />
                  {copied ? "copied" : "copy"}
                </button>
              </div>
              <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11.5px] text-[#9df3d3]">
                {NEVER_REPORTED_SNIPPET}
              </pre>
            </div>
            <a
              className="text-xs text-cyan hover:underline"
              href="/AGENTS.md#report-what-you-are-doing"
              target="_blank"
              rel="noreferrer"
            >
              Read the “Report what you are doing” guide in AGENTS.md →
            </a>
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-sm text-fg">No task is running.</p>
            {lastTask ? (
              <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-black/25 p-2.5">
                <span className="stat-label">Latest task</span>
                <span className="text-sm text-fg/90">{lastTask.title}</span>
                {lastTask.at && <span className="font-mono text-[11px] text-dim">{timeAgo(lastTask.at)}</span>}
                {onOpenLastTask && (
                  <button type="button" className="btn btn-sm ml-auto" onClick={() => onOpenLastTask(lastTask.task_id)}>
                    view details ›
                  </button>
                )}
              </div>
            ) : (
              <p className="text-xs text-dim">
                This agent has reported tasks before but has no entries in this period.
              </p>
            )}
          </div>
        )}
      </section>
    );
  }

  if (openTasks.length > 1) {
    return (
      <section className="card" aria-label="Current tasks">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="stat-label">Working on {openTasks.length} tasks</h2>
          <span className="font-mono text-[11px] text-dim">{openTasks.length} open</span>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {openTasks.map((openTask, index) => {
            const updated = openTask.updated_at === undefined || openTask.updated_at === null ? null : Date.parse(openTask.updated_at);
            const taskStale = updated !== null && Number.isFinite(updated) && now - updated > 2 * 60 * 60 * 1000;
            return (
              <article
                key={openTask.task_id ?? `${openTask.job_id ?? "job"}-${index}`}
                className={`rounded-control border border-line bg-black/25 p-3 ${openTask.state === "BLOCKED" ? "border-warn/50" : ""}`.trim()}
                aria-label={`Task ${openTask.title}`}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="badge" title={openTask.workspace ?? "workspace not reported"}>
                    {openTask.workspace ?? "workspace ?"}
                  </span>
                  <Badge value={openTask.state} />
                </div>
                <div className="text-sm font-medium text-fg">{openTask.title}</div>
                {openTask.job_id && <div className="font-mono text-[11px] text-dim">{openTask.job_id}</div>}
                {openTask.detail && <p className="mt-1 whitespace-pre-line text-xs text-muted">{openTask.detail}</p>}
                <div className="mt-2">
                  <JobProgress task={openTask} />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px] text-dim">
                  <span>for {durationSince(openTask.started_at, now)}</span>
                  {taskStale && <span className="rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 text-warn">stale 2h+</span>}
                </div>
              </article>
            );
          })}
        </div>
      </section>
    );
  }

  const stale = isJobStale(agent, now);
  const approach = typeof task.approach === "string" ? task.approach : null;
  return (
    <section
      className={`card ${task.state === "BLOCKED" ? "card-danger" : ""}`.trim()}
      aria-label="Current task"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="stat-label">Working on</h2>
        <span className="font-mono text-[11px] text-dim">for {durationSince(task.started_at, now)}</span>
      </div>
      <div className="text-base font-medium text-fg">{task.title}</div>
      {task.job_id && <div className="font-mono text-xs text-dim">{task.job_id}</div>}
      {task.detail && <p className="mt-1 whitespace-pre-line text-sm text-muted">{task.detail}</p>}
      <div className="mt-3">
        <JobProgress task={task} />
      </div>
      {approach && (
        <div className="mt-3">
          <h3 className="stat-label">Approach</h3>
          <p className="mt-1 whitespace-pre-line text-sm text-fg/85">{approach}</p>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2 font-mono text-[11px] text-dim">
        <span>updated {timeAgo(agent.task_updated_at)}</span>
        {stale && <span className="rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 text-warn">no update 30m+</span>}
      </div>
    </section>
  );
}
