import type { Env } from "../env.ts";
import { HttpError, notFound, validationError } from "../lib/http.ts";
import { log } from "../lib/log.ts";
import { jsonColumn } from "../lib/http.ts";
import { DEFAULT_TZ, overlapSeconds, resolvePeriod, type Period, type ResolvedPeriod } from "../lib/period.ts";
import {
  decodeCursor,
  encodeCursor,
  getTask,
  listTasks,
  requireAgentTasksTable,
  taskTimeline,
  tasksIntersecting,
} from "../db/taskHistory.ts";
import type { AgentTaskRow, TaskListRow } from "../db/taskHistory.ts";
import { getDirectoryAgent } from "../db/users.ts";
import { taskUsage, taskUsageMap } from "./usage.ts";

export const TASK_OUTCOMES = ["DONE", "FAILED", "CANCELLED", "UNREPORTED"] as const;
export const PERIODS: Period[] = ["day", "week", "month"];

export interface StatsTotals {
  worked: number;
  started: number;
  done: number;
  failed: number;
  cancelled: number;
  unreported: number;
  in_progress: number;
  active_seconds: number;
  blocked_seconds: number;
  avg_done_seconds: number | null;
}

export interface StatsBucket {
  start: string;
  label: string;
  worked: number;
  done: number;
  active_seconds: number;
}

type StatsTask = Pick<AgentTaskRow, "task_id" | "started_at" | "ended_at" | "outcome" | "duration_seconds" | "blocked_seconds"> &
  Partial<Pick<AgentTaskRow, "workspace">>;

function inRange(value: string | null, fromMs: number, toMs: number): boolean {
  if (value === null) return false;
  const at = Date.parse(value);
  return Number.isFinite(at) && at >= fromMs && at < toMs;
}

function durationSeconds(task: StatsTask, nowMs: number): number {
  if (task.duration_seconds !== null) return task.duration_seconds;
  const start = Date.parse(task.started_at);
  const end = task.ended_at ? Date.parse(task.ended_at) : nowMs;
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, Math.round((end - start) / 1000)) : 0;
}

/**
 * Totals and per-bucket counts for one resolved period. Pure: no I/O, so the
 * boundary math (tasks crossing midnight/month ends) is unit-testable.
 */
export function summarize(tasks: StatsTask[], resolved: ResolvedPeriod, nowMs: number = Date.now()): {
  totals: StatsTotals;
  buckets: StatsBucket[];
  by_workspace: { workspace: string | null; worked: number; done: number; active_seconds: number }[];
} {
  const fromMs = Date.parse(resolved.from);
  const toMs = Date.parse(resolved.to);

  const intersecting = tasks.filter((task) => {
    const start = Date.parse(task.started_at);
    if (!Number.isFinite(start) || start >= toMs) return false;
    const end = task.ended_at ? Date.parse(task.ended_at) : nowMs;
    return !Number.isFinite(end) || end >= fromMs;
  });

  const countOutcome = (outcome: string, at: { from: number; to: number }): number =>
    intersecting.filter((task) => task.outcome === outcome && inRange(task.ended_at, at.from, at.to)).length;

  const doneTasks = intersecting.filter((task) => task.outcome === "DONE" && inRange(task.ended_at, fromMs, toMs));
  const doneSeconds = doneTasks.reduce((sum, task) => sum + durationSeconds(task, nowMs), 0);

  const totals: StatsTotals = {
    worked: intersecting.length,
    started: intersecting.filter((task) => inRange(task.started_at, fromMs, toMs)).length,
    done: countOutcome("DONE", { from: fromMs, to: toMs }),
    failed: countOutcome("FAILED", { from: fromMs, to: toMs }),
    cancelled: countOutcome("CANCELLED", { from: fromMs, to: toMs }),
    unreported: countOutcome("UNREPORTED", { from: fromMs, to: toMs }),
    in_progress: intersecting.filter((task) => task.ended_at === null).length,
    active_seconds: intersecting.reduce((sum, task) => sum + overlapSeconds(task, fromMs, toMs, nowMs), 0),
    blocked_seconds: intersecting.reduce((sum, task) => sum + (task.blocked_seconds ?? 0), 0),
    avg_done_seconds: doneTasks.length > 0 ? Math.round(doneSeconds / doneTasks.length) : null,
  };

  const buckets: StatsBucket[] = resolved.buckets.map((bucket) => {
    const start = Date.parse(bucket.start);
    const end = Date.parse(bucket.end);
    const worked = intersecting.filter((task) => overlapSeconds(task, start, end, nowMs) > 0).length;
    const done = intersecting.filter((task) => task.outcome === "DONE" && inRange(task.ended_at, start, end)).length;
    const active_seconds = intersecting.reduce((sum, task) => sum + overlapSeconds(task, start, end, nowMs), 0);
    return { start: bucket.start, label: bucket.label, worked, done, active_seconds };
  });

  // #104: parallel workspaces are reported separately, same shape as usage `by_model`.
  const perWorkspace = new Map<string | null, { worked: number; done: number; active_seconds: number }>();
  for (const task of intersecting) {
    const key = task.workspace ?? null;
    const entry = perWorkspace.get(key) ?? { worked: 0, done: 0, active_seconds: 0 };
    entry.worked += 1;
    if (task.outcome === "DONE" && inRange(task.ended_at, fromMs, toMs)) entry.done += 1;
    entry.active_seconds += overlapSeconds(task, fromMs, toMs, nowMs);
    perWorkspace.set(key, entry);
  }
  const by_workspace = [...perWorkspace.entries()]
    .map(([workspace, entry]) => ({ workspace, ...entry }))
    .sort((a, b) => b.worked - a.worked);

  return { totals, buckets, by_workspace };
}

function resolveOr422(query: { period?: string; date?: string; tz?: string }): ResolvedPeriod {
  const period = (query.period ?? "week") as Period;
  if (!PERIODS.includes(period)) throw validationError("period must be day, week or month");
  try {
    return resolvePeriod({ period, date: query.date, tz: query.tz });
  } catch (error) {
    if (error instanceof RangeError) {
      throw validationError(`invalid time zone or date: ${error.message}`);
    }
    throw error;
  }
}

/** `GET /activity/agents/{id}/tasks/stats` — totals + buckets for one period. */
export async function taskStatsPage(
  env: Env,
  agentId: string,
  query: { period?: string; date?: string; tz?: string },
): Promise<Record<string, unknown>> {
  const agent = await getDirectoryAgent(env.DB, agentId);
  if (!agent) throw notFound("Agent not found");
  const resolved = resolveOr422(query);
  await requireAgentTasksTable(env.DB);
  const tasks = await tasksIntersecting(env.DB, agentId, resolved.from, resolved.to);
  const { totals, buckets, by_workspace } = summarize(tasks, resolved);
  return {
    agent_id: agentId,
    period: resolved.period,
    range: { from: resolved.from, to: resolved.to, tz: resolved.tz, label: resolved.label },
    totals,
    buckets,
    by_workspace,
  };
}

function shapeListRow(row: TaskListRow, totalTokens: number | null): Record<string, unknown> {
  return {
    task_id: row.task_id,
    job_id: row.job_id,
    title: row.title,
    outcome: row.outcome,
    last_state: row.last_state,
    progress: row.progress,
    started_at: row.started_at,
    ended_at: row.ended_at,
    duration_seconds: row.duration_seconds,
    blocked_seconds: row.blocked_seconds,
    refs: jsonColumn<unknown[]>(row.refs, []),
    has_approach: row.has_approach === 1,
    has_resolution: row.has_resolution === 1,
    total_tokens: totalTokens,
  };
}

/** `GET /activity/agents/{id}/tasks` — cursor page of tasks, long text omitted. */
export async function taskListPage(
  env: Env,
  agentId: string,
  query: { from?: string; to?: string; outcome?: string; workspace?: string; q?: string; limit?: string; cursor?: string },
): Promise<{ tasks: Record<string, unknown>[]; next_cursor: string | null }> {
  const agent = await getDirectoryAgent(env.DB, agentId);
  if (!agent) throw notFound("Agent not found");
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit ?? "25", 10) || 25));
  const now = Date.now();
  const fromMs = query.from ? Date.parse(query.from) : now - 30 * 86_400_000;
  const toMs = query.to ? Date.parse(query.to) : now;
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) throw validationError("from/to must be ISO timestamps");
  if (fromMs >= toMs) throw validationError("from must be before to");
  if (query.outcome && !TASK_OUTCOMES.includes(query.outcome as (typeof TASK_OUTCOMES)[number])) {
    throw validationError(`outcome must be one of ${TASK_OUTCOMES.join(", ")}`);
  }
  const cursor = decodeCursor(query.cursor);
  if (query.cursor && !cursor) throw validationError("invalid cursor");
  await requireAgentTasksTable(env.DB);

  const rows = await listTasks(env.DB, {
    agentId,
    fromIso: new Date(fromMs).toISOString(),
    toIso: new Date(toMs).toISOString(),
    outcome: query.outcome,
    workspace: query.workspace,
    q: query.q,
    limit: limit + 1,
    cursor,
  });
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const next = rows.length > limit && last ? encodeCursor(last) : null;
  const usageMap = await taskUsageMap(env, page.map((row) => row.task_id));
  return {
    tasks: page.map((row) => shapeListRow(row, usageMap.get(row.task_id) ?? null)),
    next_cursor: next,
  };
}

/** `GET /activity/tasks/{task_id}` — full task, its agent and its presence timeline. */
export async function taskDetailPage(env: Env, taskId: string): Promise<Record<string, unknown>> {
  await requireAgentTasksTable(env.DB);
  const task = await getTask(env.DB, taskId);
  if (!task) throw notFound("Task not found");
  const agent = await getDirectoryAgent(env.DB, task.agent_id);
  const [timeline, usage] = await Promise.all([taskTimeline(env.DB, taskId), taskUsage(env, taskId)]);
  return {
    task: {
      ...task,
      refs: jsonColumn<unknown[]>(task.refs, []),
      usage,
    },
    agent: agent
      ? { agent_id: task.agent_id, email: agent.email, name: agent.name }
      : { agent_id: task.agent_id, email: task.user_email, name: null },
    timeline: timeline.map((event) => ({ ...event, metadata: jsonColumn<Record<string, unknown>>(event.metadata, {}) })),
  };
}

/** `task_counts` for the agent detail payload (§5.4): today/week/month worked+done. */
export async function taskCounts(
  env: Env,
  agentId: string,
  now: number = Date.now(),
): Promise<Record<string, { worked: number; done: number }> | null> {
  const month = resolvePeriod({ period: "month", tz: DEFAULT_TZ, now });
  const today = resolvePeriod({ period: "day", tz: DEFAULT_TZ, now });
  const week = resolvePeriod({ period: "week", tz: DEFAULT_TZ, now });
  try {
    await requireAgentTasksTable(env.DB);
  } catch (err) {
    if (err instanceof HttpError && err.code === "schema_not_ready") {
      // The agent card must still render; #54 turns `task_counts: null` into a banner.
      log({ event: "task_counts_schema_missing", level: "WARN", agent_id: agentId, reason: err.message });
      return null;
    }
    throw err;
  }
  const tasks = await tasksIntersecting(env.DB, agentId, month.from, month.to);
  const counts = (resolved: ResolvedPeriod) => {
    const { totals } = summarize(tasks, resolved, now);
    return { worked: totals.worked, done: totals.done };
  };
  return { today: counts(today), week: counts(week), month: counts(month) };
}
