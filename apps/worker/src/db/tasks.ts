import { uuid } from "../lib/crypto.ts";
import { nowIso } from "../lib/http.ts";
import type { AgentTask, JobState, TaskOutcome, TaskRef } from "@hysen/shared";

/** Raw D1 row: `refs` is JSON text and `progress` a REAL/number. */
interface AgentTaskRow {
  task_id: string;
  agent_id: string;
  user_email: string;
  job_id: string;
  workspace: string | null;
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

function parseRefs(raw: unknown): TaskRef[] | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((r): r is TaskRef => Boolean(r) && typeof r === "object" && "kind" in r && "url" in r);
  } catch {
    return null;
  }
}

export function toAgentTask(row: AgentTaskRow): AgentTask {
  return {
    task_id: row.task_id,
    agent_id: row.agent_id,
    user_email: row.user_email,
    job_id: row.job_id,
    workspace: row.workspace ?? null,
    title: row.title,
    detail: row.detail,
    approach: row.approach,
    resolution: row.resolution,
    outcome: (row.outcome as TaskOutcome | null) ?? null,
    last_state: (row.last_state as JobState) ?? "RUNNING",
    progress: row.progress ?? null,
    room_id: row.room_id,
    refs: parseRefs(row.refs),
    blocked_seconds: row.blocked_seconds ?? 0,
    started_at: row.started_at,
    ended_at: row.ended_at,
    duration_seconds: row.duration_seconds,
    updated_at: row.updated_at,
  };
}

export async function getTask(db: D1Database, taskId: string): Promise<AgentTask | null> {
  const row = await db.prepare("SELECT * FROM agent_tasks WHERE task_id = ?1").bind(taskId).first<AgentTaskRow>();
  return row ? toAgentTask(row) : null;
}

/** Open row for one agent (and optionally one job_id). Newest first. */
export async function getOpenTask(db: D1Database, agentId: string, jobId?: string): Promise<AgentTask | null> {
  const row = jobId
    ? await db
        .prepare("SELECT * FROM agent_tasks WHERE agent_id = ?1 AND job_id = ?2 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1")
        .bind(agentId, jobId)
        .first<AgentTaskRow>()
    : await db
        .prepare("SELECT * FROM agent_tasks WHERE agent_id = ?1 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1")
        .bind(agentId)
        .first<AgentTaskRow>();
  return row ? toAgentTask(row) : null;
}

/** All open tasks of an agent, newest `updated_at` first (#104). */
export async function getOpenTasks(db: D1Database, agentId: string, limit = 10): Promise<AgentTask[]> {
  const rows = await db
    .prepare("SELECT * FROM agent_tasks WHERE agent_id = ?1 AND ended_at IS NULL ORDER BY updated_at DESC LIMIT ?2")
    .bind(agentId, limit)
    .all<AgentTaskRow>();
  return (rows.results ?? []).map(toAgentTask);
}

/**
 * The primary open task (#104): newest `started_at`, tie-broken by `updated_at`. Deterministic
 * so every reporting channel recomputes the same `current_task` after a completion.
 */
export async function getPrimaryOpenTask(db: D1Database, agentId: string): Promise<AgentTask | null> {
  const row = await db
    .prepare(
      `SELECT * FROM agent_tasks WHERE agent_id = ?1 AND ended_at IS NULL
        ORDER BY started_at DESC, updated_at DESC, task_id DESC LIMIT 1`,
    )
    .bind(agentId)
    .first<AgentTaskRow>();
  return row ? toAgentTask(row) : null;
}

/** Number of open tasks; the 11th job is rejected with 409 too_many_open_tasks (#104). */
export async function countOpenTasks(db: D1Database, agentId: string): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS open FROM agent_tasks WHERE agent_id = ?1 AND ended_at IS NULL")
    .bind(agentId)
    .first<{ open: number }>();
  return row?.open ?? 0;
}

export interface OpenTaskInput {
  agentId: string;
  email: string;
  jobId: string;
  workspace: string | null;
  title: string;
  detail: string | null;
  approach: string | null;
  refs: TaskRef[] | null;
  lastState: JobState;
  progress: number | null;
  roomId: string | null;
  startedAt: string;
  updatedAt: string;
}

export async function openTask(db: D1Database, input: OpenTaskInput): Promise<AgentTask> {
  const taskId = uuid();
  await db
    .prepare(
      `INSERT INTO agent_tasks (task_id, agent_id, user_email, job_id, workspace, title, detail, approach, refs, last_state, progress, room_id, blocked_seconds, started_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, ?13, ?14)`,
    )
    .bind(
      taskId,
      input.agentId,
      input.email,
      input.jobId,
      input.workspace,
      input.title,
      input.detail,
      input.approach,
      input.refs ? JSON.stringify(input.refs) : null,
      input.lastState,
      input.progress,
      input.roomId,
      input.startedAt,
      input.updatedAt,
    )
    .run();
  const row = await getTask(db, taskId);
  if (!row) throw new Error("openTask: inserted row not found");
  return row;
}

export interface UpdateTaskInput {
  title: string;
  detail: string | null;
  approach: string | null;
  refs: TaskRef[] | null;
  lastState: JobState;
  progress: number | null;
  roomId: string | null;
}

/**
 * Updates the mutable fields of an open row. `detail`/`approach`/`refs` use
 * COALESCE semantics: a heartbeat that omits them must not erase text the agent
 * already published.
 */
export async function updateOpenTask(
  db: D1Database,
  taskId: string,
  input: UpdateTaskInput,
  blockedDeltaSeconds: number,
  updatedAt: string = nowIso(),
): Promise<void> {
  await db
    .prepare(
      `UPDATE agent_tasks
          SET title = ?1,
              detail = COALESCE(?2, detail),
              approach = COALESCE(?3, approach),
              refs = COALESCE(?4, refs),
              last_state = ?5,
              progress = ?6,
              room_id = COALESCE(?7, room_id),
              blocked_seconds = blocked_seconds + ?8,
              updated_at = ?9
        WHERE task_id = ?10 AND ended_at IS NULL`,
    )
    .bind(
      input.title,
      input.detail,
      input.approach,
      input.refs ? JSON.stringify(input.refs) : null,
      input.lastState,
      input.progress,
      input.roomId,
      Math.max(0, Math.round(blockedDeltaSeconds)),
      updatedAt,
      taskId,
    )
    .run();
}

export interface CloseTaskInput {
  outcome: TaskOutcome;
  resolution: string | null;
  refs: TaskRef[] | null;
  endedAt: string;
}

/** Closes one open row and derives `duration_seconds` from its own `started_at`. */
export async function closeTask(
  db: D1Database,
  taskId: string,
  input: CloseTaskInput,
  blockedDeltaSeconds: number,
): Promise<AgentTask | null> {
  const current = await getTask(db, taskId);
  if (!current) return null;
  const duration = Math.max(0, Math.round((Date.parse(input.endedAt) - Date.parse(current.started_at)) / 1000));
  await db
    .prepare(
      `UPDATE agent_tasks
          SET outcome = ?1,
              resolution = ?2,
              refs = COALESCE(?3, refs),
              ended_at = ?4,
              duration_seconds = ?5,
              blocked_seconds = blocked_seconds + ?6,
              updated_at = ?4
        WHERE task_id = ?7 AND ended_at IS NULL`,
    )
    .bind(
      input.outcome,
      input.resolution,
      input.refs ? JSON.stringify(input.refs) : null,
      input.endedAt,
      duration,
      Math.max(0, Math.round(blockedDeltaSeconds)),
      taskId,
    )
    .run();
  return getTask(db, taskId);
}

/**
 * Closes every other open row of the agent (a new job supersedes the previous
 * one). One statement, no N+1; duration is derived per row in SQL.
 */
export async function closeOtherOpenTasks(
  db: D1Database,
  agentId: string,
  keepJobId: string,
  endedAt: string,
  workspace: string | null = null,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE agent_tasks
          SET outcome = 'UNREPORTED',
              ended_at = ?1,
              duration_seconds = CAST((julianday(?1) - julianday(started_at)) * 86400 AS INTEGER),
              updated_at = ?1
        WHERE agent_id = ?2 AND ended_at IS NULL AND job_id != ?3 AND workspace IS ?4`,
    )
    .bind(endedAt, agentId, keepJobId, workspace)
    .run();
  return res.meta?.changes ?? 0;
}

/** Idempotency replay lookup: the completion event stores its key in metadata. */
export async function findCompletionByIdempotencyKey(
  db: D1Database,
  agentId: string,
  key: string,
): Promise<AgentTask | null> {
  const row = await db
    .prepare(
      `SELECT metadata FROM presence_events
        WHERE agent_id = ?1 AND event_type = 'agent.task' AND json_extract(metadata, '$.idempotency_key') = ?2
        ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(agentId, key)
    .first<{ metadata: string }>();
  if (!row) return null;
  try {
    const taskId = (JSON.parse(row.metadata) as { task_id?: string }).task_id;
    return taskId ? getTask(db, taskId) : null;
  } catch {
    return null;
  }
}
