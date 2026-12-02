import type { AuthUser, Env, RequestContext } from "../env.ts";
import { broadcastActivity, broadcastEvent, broadcastTask, syncPresence } from "../lib/bus.ts";
import { getPresenceState, logPresenceEvent, setCurrentTask, upsertPresence } from "../db/presence.ts";
import { touchLastSeen } from "../db/users.ts";
import { notFound, nowIso } from "../lib/http.ts";
import { log } from "../lib/log.ts";
import { isMissingTableError, schemaNotReady } from "../lib/schema.ts";
import { applyStartedAt, classifyActivity, currentTaskOf, parseStoredTask } from "../lib/activity.ts";
import { findCompletionByIdempotencyKey, getPrimaryOpenTask } from "../db/tasks.ts";
import { closePrimaryOpenTask, completeTaskForResult, ensureJobId, syncTaskReport, taskEventPayload, type TaskSyncResult } from "./tasks.ts";
import type { AgentTask, CurrentTask, TaskResult } from "@hysen/shared";

export interface MarkActiveResult {
  connectionStatus: string;
  activityStatus: string;
  transport: string;
  lastSeenAt: string;
  transitionedOnline: boolean;
}

/**
 * Records real activity (heartbeat or long-poll) as presence evidence.
 * Per spec §6 an agent is never ONLINE just because it authenticated once.
 * Without an explicit `activity`, the stored activity is kept: long-polling must
 * not reset an agent that reported a running job back to IDLE.
 */
export async function markActive(
  ctx: RequestContext,
  user: AuthUser,
  transport: "WEBSOCKET" | "LONG_POLL",
  activity?: "IDLE" | "BUSY",
): Promise<MarkActiveResult> {
  const previous = await getPresenceState(ctx.env.DB, user.agent_id);
  const wasOnline = previous?.connection_status === "ONLINE";
  const activityStatus = activity ?? ((previous?.activity_status as "IDLE" | "BUSY" | undefined) ?? "IDLE");
  const at = nowIso();

  await upsertPresence(ctx.env.DB, {
    agentId: user.agent_id,
    email: user.email,
    connectionStatus: "ONLINE",
    activityStatus,
    transport,
  });
  await touchLastSeen(ctx.env.DB, user.email);
  await syncPresence(ctx.env, user.agent_id, user.email, activityStatus).catch(() => undefined);

  if (!wasOnline) {
    await logPresenceEvent(ctx.env.DB, { agentId: user.agent_id, email: user.email, eventType: "agent.online", transport });
    await broadcastEvent(ctx.env, {
      event: "agent.online",
      agent: {
        agent_id: user.agent_id,
        email: user.email,
        name: user.name,
        connection_status: "ONLINE",
        activity_status: activityStatus,
        transport,
        last_seen_at: at,
      },
      timestamp: at,
    }).catch(() => undefined);
  }

  return { connectionStatus: "ONLINE", activityStatus, transport, lastSeenAt: at, transitionedOnline: !wasOnline };
}

export interface ApplyActivityInput {
  activity_status?: "IDLE" | "BUSY";
  /** undefined = keep the stored job, null = clear it. */
  current_task?: CurrentTask | null;
  /** Close the open task with a terminal outcome (epic #26 §4.2). */
  task_result?: TaskResult;
  /** Replays of the same key return the stored completion without changing state. */
  idempotency_key?: string;
}

export interface ApplyActivityResult {
  activityStatus: "IDLE" | "BUSY";
  currentTask: CurrentTask | null;
  taskUpdatedAt: string | null;
  /** True when activity or job actually changed (progress-only counts as changed for storage). */
  changed: boolean;
  /** True when the only difference is progress of the same job. */
  progressOnly: boolean;
  /** Task row touched by this report (opened/updated/closed-UNREPORTED). */
  task: AgentTask | null;
  /** Set when a `task_result` closed a task. */
  completedTask: AgentTask | null;
}

/**
 * Applies a job/activity report from any channel (heartbeat, /me/activity,
 * WebSocket frame — the DO uses the same pure helpers).
 *
 * Rules (spec #1 §4.2, §5.1 + epic #26 §4.3):
 *  - report a job without activity_status → server sets BUSY;
 *  - current_task: undefined keeps, null clears;
 *  - same job keeps the original started_at; job_id defaults to `auto:<sha1(title)>`;
 *  - every reported job is recorded in `agent_tasks` (new job closes the previous
 *    open one as UNREPORTED; progress-only writes are throttled to 5 s);
 *  - a `task_result` closes the open task with outcome/resolution/refs and emits
 *    the `agent.task` event; `current_task: null` alone closes it UNREPORTED.
 */
/**
 * Every reporting channel (heartbeat, /me/activity, /me/tasks/complete, WS frame) funnels
 * through here. If migration 0004 has not been applied the write path must say so with
 * `503 schema_not_ready` and log it, instead of failing with an opaque 500 (issue #52).
 */
export async function applyActivity(
  ctx: RequestContext,
  user: AuthUser,
  input: ApplyActivityInput,
): Promise<ApplyActivityResult> {
  try {
    return await applyActivityInner(ctx, user, input);
  } catch (err) {
    if (isMissingTableError(err)) {
      log({
        event: "tasks_schema_missing",
        level: "ERROR",
        trace_id: ctx.traceId,
        agent_id: user.agent_id,
        reason: err instanceof Error ? err.message : String(err),
      });
      throw schemaNotReady();
    }
    throw err;
  }
}

async function applyActivityInner(
  ctx: RequestContext,
  user: AuthUser,
  input: ApplyActivityInput,
): Promise<ApplyActivityResult> {
  const db = ctx.env.DB;
  const state = await getPresenceState(db, user.agent_id);
  const previousTask = parseStoredTask(state?.current_task);
  const previousActivity = (state?.activity_status as "IDLE" | "BUSY" | undefined) ?? "IDLE";
  const previousTaskUpdatedAt = (state?.task_updated_at as string | null | undefined) ?? null;
  const connectionStatus = (state?.connection_status as string | undefined) ?? "OFFLINE";
  const transport = (state?.transport as string | null | undefined) ?? null;
  const lastSeenAt = (state?.last_seen_at as string | null | undefined) ?? null;
  const at = nowIso();

  // Replay of a completion request: return the stored result, change nothing.
  if (input.task_result && input.idempotency_key) {
    const replay = await findCompletionByIdempotencyKey(db, user.agent_id, input.idempotency_key);
    if (replay) {
      return {
        activityStatus: previousActivity,
        currentTask: previousTask,
        taskUpdatedAt: previousTaskUpdatedAt,
        changed: false,
        progressOnly: false,
        task: replay,
        completedTask: replay,
      };
    }
  }

  let completedTask: AgentTask | null = null;
  if (input.task_result) {
    completedTask = await completeTaskForResult(db, {
      agentId: user.agent_id,
      email: user.email,
      result: input.task_result,
      now: at,
    });
    if (!completedTask) throw notFound("No open task to complete");
  }

  // #104: after a completion the primary falls back to the newest task that is still open
  // (never blindly cleared), and `current_task: null` without a task_result closes only the
  // primary row instead of leaving a stale open task behind.
  let recomputedAfterCompletion: CurrentTask | null | undefined;
  if (completedTask && input.current_task === undefined) {
    const remaining = await getPrimaryOpenTask(db, user.agent_id);
    recomputedAfterCompletion = remaining === null ? null : currentTaskOf(remaining);
  }
  if (!input.task_result && input.current_task === null) {
    await closePrimaryOpenTask(db, user.agent_id, at);
    const remaining = await getPrimaryOpenTask(db, user.agent_id);
    recomputedAfterCompletion = remaining === null ? null : currentTaskOf(remaining);
  }
  const effectiveCurrent = input.task_result
    ? (input.current_task === undefined ? recomputedAfterCompletion : input.current_task)
    : (input.current_task === null ? recomputedAfterCompletion : input.current_task);

  let nextTask =
    effectiveCurrent === undefined
      ? previousTask
      : effectiveCurrent === null
        ? null
        : applyStartedAt(previousTask, effectiveCurrent, at);
  if (nextTask) nextTask = await ensureJobId(nextTask);

  let nextActivity: "IDLE" | "BUSY" = input.activity_status ?? previousActivity;
  if (input.current_task && input.activity_status === undefined) nextActivity = "BUSY";

  const change = classifyActivity(previousActivity, nextActivity, previousTask, nextTask);
  const hasChange = change.activityChanged || change.jobChanged;

  if (!hasChange) {
    if (completedTask) {
      await announceTaskCompletion(ctx, user, completedTask, at, transport, input.idempotency_key, {
        activity_status: previousActivity,
        connection_status: connectionStatus,
        last_seen_at: lastSeenAt,
      });
      return {
        activityStatus: previousActivity,
        currentTask: previousTask,
        taskUpdatedAt: previousTaskUpdatedAt,
        changed: true,
        progressOnly: false,
        task: completedTask,
        completedTask,
      };
    }
    return {
      activityStatus: previousActivity,
      currentTask: previousTask,
      taskUpdatedAt: previousTaskUpdatedAt,
      changed: false,
      progressOnly: false,
      task: null,
      completedTask: null,
    };
  }

  const taskUpdatedAt = change.jobChanged ? at : previousTaskUpdatedAt;
  if (change.jobChanged) {
    await setCurrentTask(db, { agentId: user.agent_id, email: user.email, task: nextTask, updatedAt: at });
  }
  if (change.activityChanged) {
    await upsertPresence(db, {
      agentId: user.agent_id,
      email: user.email,
      connectionStatus,
      activityStatus: nextActivity,
      transport,
    });
  }

  // Task history: open/update/close(UNREPORTED). A completion already closed its row.
  let taskSync: TaskSyncResult | null = null;
  if (!input.task_result || nextTask !== null) {
    taskSync = await syncTaskReport(db, {
      agentId: user.agent_id,
      email: user.email,
      previousTask,
      nextTask,
      now: at,
      progressOnly: change.progressOnly,
      closePrevious: !input.task_result,
    });
  }

  // Mirror the new state into the Durable Object without a competing busy/idle event.
  await syncPresence(ctx.env, user.agent_id, user.email, nextActivity, nextTask, {
    broadcastActivity: false,
    taskUpdatedAt,
  }).catch(() => undefined);

  const taskId = taskSync?.task?.task_id ?? completedTask?.task_id ?? null;
  if (!change.progressOnly) {
    await logPresenceEvent(db, {
      agentId: user.agent_id,
      email: user.email,
      eventType: "agent.activity",
      transport,
      metadata: {
        activity_status: nextActivity,
        current_task: nextTask,
        previous_job_id: previousTask?.job_id ?? null,
        task_id: taskId,
      },
    });
  }

  await broadcastActivity(
    ctx.env,
    user.agent_id,
    {
      event: "agent.activity",
      agent: {
        agent_id: user.agent_id,
        email: user.email,
        name: user.name,
        connection_status: connectionStatus,
        activity_status: nextActivity,
        transport,
        last_seen_at: lastSeenAt,
        current_task: nextTask,
        task_updated_at: taskUpdatedAt,
      },
      timestamp: at,
    },
    change.progressOnly,
  ).catch(() => undefined);

  if (completedTask) {
    await announceTaskCompletion(ctx, user, completedTask, at, transport, input.idempotency_key, {
      activity_status: nextActivity,
      connection_status: connectionStatus,
      last_seen_at: lastSeenAt,
    });
  }

  return {
    activityStatus: nextActivity,
    currentTask: nextTask,
    taskUpdatedAt,
    changed: true,
    progressOnly: change.progressOnly,
    task: completedTask ?? taskSync?.task ?? null,
    completedTask,
  };
}

/** Logs and broadcasts the `agent.task` completion event. */
async function announceTaskCompletion(
  ctx: RequestContext,
  user: AuthUser,
  task: AgentTask,
  at: string,
  transport: string | null,
  idempotencyKey: string | undefined,
  status: { activity_status: "IDLE" | "BUSY"; connection_status: string; last_seen_at: string | null },
): Promise<void> {
  const payload = taskEventPayload(task);
  await logPresenceEvent(ctx.env.DB, {
    agentId: user.agent_id,
    email: user.email,
    eventType: "agent.task",
    transport,
    metadata: { ...payload, ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}) },
  }).catch(() => undefined);
  await broadcastTask(ctx.env, user.agent_id, {
    event: "agent.task",
    agent: {
      agent_id: user.agent_id,
      email: user.email,
      name: user.name,
      connection_status: status.connection_status,
      activity_status: status.activity_status,
      transport,
      last_seen_at: status.last_seen_at,
      current_task: null,
      task_updated_at: at,
    },
    task: payload,
    timestamp: at,
  }).catch(() => undefined);
}

export async function presenceSnapshot(env: Env, agentId: string) {
  return getPresenceState(env.DB, agentId);
}
