import { ACTIVITY_EVENT_THROTTLE_MS, currentTaskSchema, type AgentTask, type CurrentTask } from "@hysen/shared";

/**
 * Pure helpers shared by the REST activity service and the Bus Durable Object,
 * so every reporting channel (heartbeat, /me/activity, WebSocket frame) applies
 * the same started_at, auto-BUSY and change-detection rules (spec #1 §5.1).
 */

/** Project a stored task row back to the `current_task` shape (#104 primary recompute). */
export function currentTaskOf(task: AgentTask): CurrentTask {
  return {
    job_id: task.job_id,
    ...(task.workspace === null ? {} : { workspace: task.workspace }),
    title: task.title,
    ...(task.detail === null ? {} : { detail: task.detail }),
    state: task.last_state,
    ...(task.progress === null ? {} : { progress: task.progress }),
    ...(task.room_id === null ? {} : { room_id: task.room_id }),
    started_at: task.started_at,
    ...(task.approach === null ? {} : { approach: task.approach }),
    ...(task.refs === null ? {} : { refs: task.refs }),
  };
}

/** Parse `presence_state.current_task` (JSON text) defensively. */
export function parseStoredTask(raw: unknown): CurrentTask | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const parsed = currentTaskSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Same job = same job_id, or (when the client sends no job_id) the same title. */
function sameJob(previous: CurrentTask | null, next: CurrentTask): boolean {
  if (!previous) return false;
  if (next.job_id) return previous.job_id === next.job_id;
  return previous.title === next.title;
}

/**
 * Keep the original started_at while the agent keeps reporting the same job;
 * otherwise honour the client value, or fall back to "now".
 */
export function applyStartedAt(previous: CurrentTask | null, next: CurrentTask, now: string): CurrentTask {
  const startedAt = sameJob(previous, next)
    ? previous?.started_at ?? next.started_at ?? now
    : next.started_at ?? now;
  return { ...next, started_at: startedAt };
}

export interface ActivityChange {
  activityChanged: boolean;
  jobChanged: boolean;
  /** Same job, nothing changed but progress: broadcast throttled, do not log an event. */
  progressOnly: boolean;
  /** A change worth writing to presence_events. */
  meaningful: boolean;
}

/** Identity of a job, ignoring progress/started_at: changing any of these is a new job state. */
function jobCore(task: CurrentTask | null): string {
  if (!task) return "null";
  return JSON.stringify({
    job_id: task.job_id ?? null,
    title: task.title,
    detail: task.detail ?? null,
    state: task.state,
    room_id: task.room_id ?? null,
  });
}

export function classifyActivity(
  previousActivity: string,
  nextActivity: string,
  previousTask: CurrentTask | null,
  nextTask: CurrentTask | null,
): ActivityChange {
  const activityChanged = previousActivity !== nextActivity;
  const jobChanged = JSON.stringify(previousTask) !== JSON.stringify(nextTask);
  const progressOnly =
    jobChanged &&
    !activityChanged &&
    previousTask !== null &&
    nextTask !== null &&
    jobCore(previousTask) === jobCore(nextTask) &&
    previousTask.progress !== nextTask.progress;
  return { activityChanged, jobChanged, progressOnly, meaningful: activityChanged || (jobChanged && !progressOnly) };
}

/** Progress-only broadcasts are allowed at most once per window per agent. */
export function shouldBroadcastActivity(
  lastBroadcastAt: number | undefined,
  now: number,
  minIntervalMs: number = ACTIVITY_EVENT_THROTTLE_MS,
): boolean {
  return lastBroadcastAt === undefined || now - lastBroadcastAt >= minIntervalMs;
}
