import { ACTIVITY_EVENT_THROTTLE_MS, type AgentTask, type CurrentTask, type TaskRef, type TaskResult } from "@hysen/shared";
import {
  closeOtherOpenTasks,
  closeTask,
  countOpenTasks,
  getOpenTask,
  getOpenTasks,
  getPrimaryOpenTask,
  getTask,
  openTask,
  updateOpenTask,
} from "../db/tasks.ts";
import { HttpError, nowIso } from "../lib/http.ts";

/** #104: an agent may keep this many open tasks (one per workspace/job) before 409. */
export const MAX_OPEN_TASKS = 10;

/**
 * Task lifecycle shared by every reporting channel (heartbeat, /me/activity,
 * /me/tasks/complete, WebSocket frame). Pure DB work: the caller owns presence,
 * events and broadcasts (epic #26 §4.3).
 */

export async function sha1Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** One task = one job_id; jobs without a client id get a stable `auto:<sha1(title)>`. */
export async function ensureJobId(task: CurrentTask): Promise<CurrentTask> {
  if (task.job_id) return task;
  return { ...task, job_id: `auto:${await sha1Hex(task.title)}` };
}

/** Seconds spent in BLOCKED since the last write (0 when the task was not blocked). */
export function blockedDeltaSeconds(lastState: string, updatedAt: string, now: string): number {
  if (lastState !== "BLOCKED") return 0;
  const from = Date.parse(updatedAt);
  const to = Date.parse(now);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return 0;
  return Math.round((to - from) / 1000);
}

/** Progress-only reports are written at most once per throttle window per task. */
export function shouldSkipProgressWrite(
  progressOnly: boolean,
  updatedAt: string,
  now: string,
  throttleMs: number = ACTIVITY_EVENT_THROTTLE_MS,
): boolean {
  if (!progressOnly) return false;
  const last = Date.parse(updatedAt);
  const current = Date.parse(now);
  if (!Number.isFinite(last) || !Number.isFinite(current)) return false;
  return current - last < throttleMs;
}

/** Merge refs by (kind, url), keeping the newest order and dropping duplicates. */
export function mergeRefs(existing: TaskRef[] | null, incoming: TaskRef[] | null): TaskRef[] | null {
  if (!existing && !incoming) return null;
  const out: TaskRef[] = [];
  const seen = new Set<string>();
  for (const ref of [...(existing ?? []), ...(incoming ?? [])]) {
    const key = `${ref.kind}|${ref.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out.slice(-10);
}

export interface TaskSyncInput {
  agentId: string;
  email: string;
  previousTask: CurrentTask | null;
  nextTask: CurrentTask | null;
  now: string;
  progressOnly: boolean;
  /** false when a `task_result` already closed the previous task. */
  closePrevious: boolean;
}

export interface TaskSyncResult {
  task: AgentTask | null;
  opened: boolean;
  updated: boolean;
  closedUnreported: number;
  skipped: boolean;
}

export async function syncTaskReport(db: D1Database, input: TaskSyncInput): Promise<TaskSyncResult> {
  const { agentId, email, previousTask, nextTask, now } = input;
  const empty: TaskSyncResult = { task: null, opened: false, updated: false, closedUnreported: 0, skipped: false };

  if (!nextTask) {
    if (!input.closePrevious || !previousTask) return empty;
    const open = await getOpenTask(db, agentId, previousTask.job_id);
    if (!open) return empty;
    const closed = await closeTask(
      db,
      open.task_id,
      { outcome: "UNREPORTED", resolution: null, refs: null, endedAt: now },
      blockedDeltaSeconds(open.last_state, open.updated_at, now),
    );
    return { ...empty, task: closed, closedUnreported: 1 };
  }

  const jobId = nextTask.job_id!;
  const workspace = nextTask.workspace ?? null;
  const open = await getOpenTask(db, agentId, jobId);
  if (open) {
    if (shouldSkipProgressWrite(input.progressOnly, open.updated_at, now)) {
      return { ...empty, task: open, skipped: true };
    }
    await updateOpenTask(
      db,
      open.task_id,
      {
        title: nextTask.title,
        detail: nextTask.detail ?? null,
        approach: nextTask.approach ?? null,
        refs: nextTask.refs ?? null,
        lastState: nextTask.state,
        progress: nextTask.progress ?? null,
        roomId: nextTask.room_id ?? null,
      },
      blockedDeltaSeconds(open.last_state, open.updated_at, now),
      now,
    );
    const fresh = await getTask(db, open.task_id);
    return { ...empty, task: fresh ?? open, updated: true };
  }

  // #104: the 11th concurrent job is refused instead of silently closing existing work.
  if ((await countOpenTasks(db, agentId)) >= MAX_OPEN_TASKS) {
    throw new HttpError(409, "too_many_open_tasks", `An agent may keep at most ${MAX_OPEN_TASKS} open tasks; close one by job_id first`);
  }
  const closedUnreported = await closeOtherOpenTasks(db, agentId, jobId, now, workspace);
  const opened = await openTask(db, {
    agentId,
    email,
    jobId,
    workspace,
    title: nextTask.title,
    detail: nextTask.detail ?? null,
    approach: nextTask.approach ?? null,
    refs: nextTask.refs ?? null,
    lastState: nextTask.state,
    progress: nextTask.progress ?? null,
    roomId: nextTask.room_id ?? null,
    startedAt: nextTask.started_at ?? now,
    updatedAt: now,
  });
  return { ...empty, task: opened, opened: true, updated: false, closedUnreported, skipped: false };
}

/** Closes the open task (matching job_id, else the newest open one). null = not found. */
export async function completeTaskForResult(
  db: D1Database,
  input: { agentId: string; email: string; result: TaskResult; now?: string },
): Promise<AgentTask | null> {
  const at = input.now ?? nowIso();
  let open: AgentTask | null = null;
  if (input.result.job_id === undefined) {
    // #104: guessing is how work gets lost — with several tasks open the caller must name one.
    const openTasks = await getOpenTasks(db, input.agentId, MAX_OPEN_TASKS + 1);
    if (openTasks.length > 1) {
      throw new HttpError(
        409,
        "ambiguous_task",
        `job_id is required: ${openTasks.length} tasks are open`,
        {
          open_job_ids: openTasks.map((task) => task.job_id),
          workspaces: openTasks.map((task) => task.workspace ?? null),
        },
      );
    }
    open = openTasks[0] ?? null;
  } else {
    open = await getOpenTask(db, input.agentId, input.result.job_id);
  }
  if (!open) return null;
  const refs = mergeRefs(open.refs, input.result.refs ?? null);
  return closeTask(
    db,
    open.task_id,
    { outcome: input.result.outcome, resolution: input.result.resolution, refs, endedAt: at },
    blockedDeltaSeconds(open.last_state, open.updated_at, at),
  );
}

/**
 * #104: `current_task: null` without a `task_result` closes only the primary (newest open)
 * task as UNREPORTED — the legacy single-job behaviour, now explicit about which row.
 */
export async function closePrimaryOpenTask(
  db: D1Database,
  agentId: string,
  now: string,
): Promise<AgentTask | null> {
  const primary = await getPrimaryOpenTask(db, agentId);
  if (!primary) return null;
  return closeTask(
    db,
    primary.task_id,
    { outcome: "UNREPORTED", resolution: null, refs: null, endedAt: now },
    blockedDeltaSeconds(primary.last_state, primary.updated_at, now),
  );
}

/** Public payload of the `agent.task` event (epic #26 §4.3). */
export function taskEventPayload(task: AgentTask): Record<string, unknown> {
  return {
    task_id: task.task_id,
    job_id: task.job_id,
    title: task.title,
    outcome: task.outcome,
    ended_at: task.ended_at,
    duration_seconds: task.duration_seconds,
  };
}

export { getTask };
