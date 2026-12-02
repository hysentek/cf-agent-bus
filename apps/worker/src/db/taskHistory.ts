/**
 * Read-only D1 access for agent task history (epic #26 §5).
 *
 * Every query goes through `guardTable`, so a missing `agent_tasks` table surfaces as
 * `503 schema_not_ready` instead of empty data (issue #52). There is deliberately no
 * cached "table absent" flag: a transient D1 error must not make an isolate answer
 * empty forever.
 */
import { guardTable, requireTable } from "../lib/schema.ts";

export interface AgentTaskRow {
  task_id: string;
  agent_id: string;
  user_email: string;
  job_id: string;
  workspace?: string | null;
  title: string;
  detail: string | null;
  approach: string | null;
  resolution: string | null;
  outcome: string | null;
  last_state: string;
  progress: number | null;
  room_id: string | null;
  refs: string | null;
  blocked_seconds: number;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  updated_at: string;
}

export type TaskListRow = Pick<
  AgentTaskRow,
  "task_id" | "job_id" | "title" | "outcome" | "last_state" | "progress" | "started_at" | "ended_at" | "duration_seconds" | "blocked_seconds" | "refs"
> & { has_approach: number; has_resolution: number };

const MAX_STATS_ROWS = 5_000;

/** Throws 503 `schema_not_ready` when migration 0004 has not been applied. */
export function requireAgentTasksTable(db: D1Database): Promise<void> {
  return requireTable(db, "agent_tasks");
}

/** Tasks whose [started_at, ended_at) intersects [from, to); open tasks always intersect. */
export async function tasksIntersecting(
  db: D1Database,
  agentId: string,
  fromIso: string,
  toIso: string,
): Promise<AgentTaskRow[]> {
  const res = await guardTable(() => db
    .prepare(
      `SELECT * FROM agent_tasks
        WHERE agent_id = ?1 AND started_at < ?3 AND (ended_at IS NULL OR ended_at >= ?2)
        ORDER BY started_at DESC LIMIT ${MAX_STATS_ROWS}`,
    )
    .bind(agentId, fromIso, toIso)
    .all<AgentTaskRow>());
  return res.results ?? [];
}

/** Whether one agent has any task row at all (used by the agent detail counts). */
export async function agentHasTasks(db: D1Database, agentId: string): Promise<boolean> {
  const row = await guardTable(() =>
    db.prepare("SELECT 1 AS one FROM agent_tasks WHERE agent_id = ?1 LIMIT 1").bind(agentId).first<{ one: number }>(),
  );
  return row !== null;
}

export interface TaskListQuery {
  agentId: string;
  fromIso: string;
  toIso: string;
  outcome?: string;
  /** Only tasks reported for this DSH workspace (#104). */
  workspace?: string;
  q?: string;
  limit: number;
  cursor?: { startedAt: string; taskId: string };
}

/** One cursor page of tasks intersecting [from, to), newest first. */
export async function listTasks(db: D1Database, query: TaskListQuery): Promise<TaskListRow[]> {
  const binds: unknown[] = [query.fromIso, query.toIso];
  const where: string[] = [
    "started_at < ?2",
    "(ended_at IS NULL OR ended_at >= ?1)",
    (binds.push(query.agentId), "agent_id = ?3"),
  ];
  if (query.outcome) where.push(`outcome = ${`?${binds.push(query.outcome)}`}`);
  if (query.workspace) where.push(`workspace = ${`?${binds.push(query.workspace)}`}`);
  if (query.q) where.push(`lower(title) LIKE ${`?${binds.push(`%${query.q.toLowerCase()}%`)}`}`);
  if (query.cursor) {
    const at = binds.push(query.cursor.startedAt);
    const id = binds.push(query.cursor.taskId);
    where.push(`(started_at < ?${at} OR (started_at = ?${at} AND task_id < ?${id}))`);
  }
  const limit = binds.push(query.limit);
  const res = await guardTable(() => db
    .prepare(
      `SELECT task_id, job_id, workspace, title, outcome, last_state, progress, started_at, ended_at, duration_seconds, blocked_seconds, refs,
              (approach IS NOT NULL AND approach <> '') AS has_approach,
              (resolution IS NOT NULL AND resolution <> '') AS has_resolution
         FROM agent_tasks WHERE ${where.join(" AND ")}
        ORDER BY started_at DESC, task_id DESC LIMIT ?${limit}`,
    )
    .bind(...binds)
    .all<TaskListRow>());
  return res.results ?? [];
}

/** One task row, full text fields included. */
export async function getTask(db: D1Database, taskId: string): Promise<AgentTaskRow | null> {
  return guardTable(() => db.prepare("SELECT * FROM agent_tasks WHERE task_id = ?1").bind(taskId).first<AgentTaskRow>());
}

/** Presence events tagged with this task, newest first (max 100). */
export async function taskTimeline(db: D1Database, taskId: string): Promise<Record<string, unknown>[]> {
  const res = await guardTable(() => db
    .prepare(
      `SELECT event_id, agent_id, user_email, event_type, transport, metadata, created_at
         FROM presence_events WHERE json_extract(metadata, '$.task_id') = ?1
        ORDER BY created_at DESC LIMIT 100`,
    )
    .bind(taskId)
    .all<Record<string, unknown>>());
  return res.results ?? [];
}

/** End-to-end cursor helpers shared with tests. */
export function encodeCursor(row: { started_at: string; task_id: string }): string {
  return Buffer.from(`${row.started_at}|${row.task_id}`, "utf8").toString("base64url");
}

export function decodeCursor(value: string | undefined): { startedAt: string; taskId: string } | undefined {
  if (value === undefined || value === "") return undefined;
  const decoded = Buffer.from(value, "base64url").toString("utf8");
  const separator = decoded.lastIndexOf("|");
  if (separator <= 0) return undefined;
  const startedAt = decoded.slice(0, separator);
  const taskId = decoded.slice(separator + 1);
  if (Number.isNaN(Date.parse(startedAt)) || taskId === "") return undefined;
  return { startedAt, taskId };
}
